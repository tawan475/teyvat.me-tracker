<script setup lang="ts">
/**
 * The interactive map's canvas (docs/plans/interactive-map.md, phase 1;
 * design E). Ported from the playground's renderer
 * (E:/gdt-playground/map/site/index.html): tiles with ancestor fallback,
 * the game's zoom and marks, floors over a dimmed surface, pan / pinch /
 * wheel / glide, keyboard pan and zoom. The maths lives in
 * `src/data/map-model.ts` (tested); this file only holds state and draws.
 *
 * Redraws only when something changed (one requestAnimationFrame while
 * dirty), sized by a ResizeObserver at the device pixel ratio.
 *
 * The parent owns the choices: which points to pass (kinds and Hide found
 * already applied, or `kinds` to hide a whole kind with the game's fade),
 * the picked floor (clear it when `floor-group` moves away), the selection
 * (`select` answers a click; `select(null)` = a click on no point) and the
 * zoom level (v-model `zoomLevel`, 1 = in .. 6 = out as in the game, and on
 * out until the whole map fits the box, `farthestLevel`; the +/− buttons set
 * it, the canvas clamps it).
 *
 * Area names (design R1) between the waypoints' level and
 * `areaLabelsUpTo` (about where one nation fills the view), the region names
 * farther out; names are placed in the order given and one that would meet
 * a name placed before it is left out (`LabelBoxes`). A drawn area name
 * answers a left-click (`area-pick`) and a right-click or a long press
 * (`area-filter`); the browser's own menu is held back only over a name.
 *
 * Markers (gi-cdn's marker files, T1's columns) draw as design E's pins
 * where waypoints do, fading like the points, above them, at most
 * MARKER_DRAW_CAP a frame (`markers-capped` says when more were left). Each
 * look (kind × found) is painted once at the pixel ratio (`map-pin-paint.ts`);
 * a frame walks only the grid cells in view and allocates nothing for them.
 * A click on a pin selects its public id (`idBase + n`), as for points.
 *
 * Accessibility: the canvas is one image with an aria-label. Every point is
 * also reachable without it, through the page's list and search (T3).
 */
import { computed, onBeforeUnmount, onMounted, shallowRef, useTemplateRef, watch } from 'vue'
import { useResizeObserver } from '@vueuse/core'
import { mapMarkUrl } from '@/data/map-host'
import { imageUrl, loadGameIcons } from '@/lib/assets'
import {
  markerId,
  markerNumber,
  markerOnFloor,
  type MarkerGroup,
  type MarkerKind,
  type MarkerKinds,
} from '@/data/map-markers'
import {
  buildMarkerScene,
  MARKER_DRAW_CAP,
  pinExtent,
  pinFill,
  pinGeometry,
  PIN_HEAD,
  pinHeadSize,
  pinIcon,
  PIN_FOUND_ALPHA,
  projectMarkerGroup,
  walkMarkers,
  type MarkerScene,
  type MarkerWalk,
  type PinGeometry,
  type ProjectedGroup,
} from '@/data/map-pins'
import {
  PinAtlas,
  pinPicture,
  type AtlasPicture,
  type PinLook,
  type PinPicture,
} from './map-pin-paint'
import {
  areaLabelsShownAt,
  clampLevel,
  farthestLevel,
  LabelBoxes,
  LABEL_WRAP_EMS,
  wrapLabel,
  floorDrawPlan,
  floorGroupInView,
  floorPictureBox,
  floorPictureUrl,
  floorsShownAt,
  FLOOR_DIM,
  GAME_ZOOM,
  coverShift,
  kForLevel,
  keepOnMap,
  kindShownAt,
  regionLabelsShownAt,
  MAP_MARKS,
  markSize,
  nearestHit,
  openView,
  POINT_KINDS,
  pxToWorld,
  screenUnit,
  stepFade,
  stepLevel,
  tileUrls,
  visibleTiles,
  wheelNotches,
  worldToPx,
  zoomAround,
  type KindFade,
  type MapViewChange,
  type PendingCentre,
  type PictureLoad,
  type PointState,
  type TileIndex,
} from '@/data/map-model'
import type {
  FloorShape,
  LayerFloor,
  LayerGroup,
  MapInfo,
  MapPoint,
  PointKind,
} from '@/data/map-types'
import { mapSea, type AreaLabel, type MapLine, type RegionLabel } from '@/data/map-page'
import { BORDER_LOOK, borderGeometry, fadeWidth, starDots } from '@/data/map-border'
import { loadMapBorder } from '@/data/map-border-data'
import { LONG_PRESS_MS, SecondaryPress } from './secondary-press'

const props = defineProps<{
  map: MapInfo
  index: TileIndex
  points: readonly MapPoint[]
  states: ReadonlyMap<number, PointState>
  groups: readonly LayerGroup[]
  floors: readonly LayerFloor[]
  floorShapes?: readonly FloorShape[]
  /** The floor picked (MapLayerFloor id), or null for the surface. */
  floor: number | null
  selected: number | null
  kinds: readonly PointKind[]
  /** Dotted lines in game units (the entrance lines to a selected point on a floor). */
  lines?: readonly MapLine[]
  /** The canvas's accessible name (translated by the page). */
  label: string
  /**
   * Region names drawn at their centres once zoomed out past the waypoints'
   * level (T4, design G2): white text with a dark shadow and a % pill when
   * `percent` is given. Not clickable: the region panel picks regions.
   */
  regionLabels?: readonly RegionLabel[]
  /** Level-1 area names at mid zoom (R1): T4's style, smaller; left-click centres, right-click filters. */
  areaLabels?: readonly AreaLabel[]
  /** This map's decoded marker groups to draw (`loadMarkerGroup`), with the kinds table they read. */
  markers?: readonly MarkerGroup[]
  markerKinds?: MarkerKinds | null
  /** Marker kind ids switched on (the rest fade out). */
  markerKindsOn?: ReadonlySet<number>
  /** Marker numbers found (opened chests, collected oculi). */
  markerFound?: ReadonlySet<number>
}>()

const emit = defineEmits<{
  select: [pointId: number | null]
  'floor-group': [groupId: number | null]
  view: [change: MapViewChange]
  'area-pick': [label: AreaLabel]
  'area-filter': [label: AreaLabel]
  /** True while more than MARKER_DRAW_CAP pins would draw (the page shows its zoom hint). */
  'markers-capped': [capped: boolean]
}>()

/** Zoom level, 1 (in) .. 6 (out), and farther while the map doesn't fit yet. */
const zoomLevel = defineModel<number>('zoomLevel', { default: GAME_ZOOM.openLevel })

const box = useTemplateRef<HTMLDivElement>('box')
const canvasRef = useTemplateRef<HTMLCanvasElement>('canvas')

/** The game zooms about the screen centre (measured); true would anchor the wheel at the cursor. */
const ANCHOR_AT_CURSOR = false
/** Points off the picked floor (design E). */
const OFF_FLOOR_ALPHA = 0.4
/** A tap's hit radius at least this (CSS px), so small marks stay easy to hit. */
const MIN_HIT = { mouse: 12, touch: 22 } as const
/** Arrow keys move the view by this share of its size. */
const KEY_PAN = 0.15
const LOCK_BADGE = '#334155'

// ---- view state (plain numbers, not reactive: read every frame) -----------------------------

let ctx: CanvasRenderingContext2D | null = null
let W = 0
let H = 0
let dpr = 1
let unit = 1
let cx = 0
let cy = 0
let level: number = GAME_ZOOM.openLevel
let accent = '#6366f1'
/** The page's font, read once (region labels). */
let fontFamily = ''

const kNow = () => kForLevel(props.map, level, unit)

/** The index is used only when it belongs to the map shown (it arrives after a map switch). */
const indexReady = () => props.index.mapId === props.map.id

/** Tile URLs, memoised for the map shown (remade on a map switch). */
let urlOf = tileUrls(props.map)

/** Each kind's mark size at the current unit (worked out again when the unit changes). */
const sizes = {} as Record<PointKind, { width: number; height: number }>
let sizesUnit = Number.NaN
function sizeOf(kind: PointKind): { width: number; height: number } {
  if (sizesUnit !== unit) {
    for (const k of POINT_KINDS) sizes[k] = markSize(k, unit)
    sizesUnit = unit
  }
  return sizes[kind]
}

// ---- images ---------------------------------------------------------------------------------

interface CachedImage {
  img: HTMLImageElement
  ok: boolean
  bad: boolean
  used: number
}

/** Tiles and floor pictures by URL; pruned like the playground's (900 → 700). */
const images = new Map<string, CachedImage>()
let frameNo = 0

function image(url: string, load: boolean): CachedImage | undefined {
  let entry = images.get(url)
  if (!entry && load) {
    const img = new Image()
    img.decoding = 'async'
    img.crossOrigin = 'anonymous'
    const made: CachedImage = { img, ok: false, bad: false, used: frameNo }
    img.onload = () => {
      img
        .decode()
        .catch(() => {})
        .then(() => {
          made.ok = true
          dirty()
        })
    }
    img.onerror = () => {
      made.bad = true
      dirty()
    }
    img.src = url
    images.set(url, made)
    entry = made
  }
  if (entry) entry.used = frameNo
  return entry
}

/** Prune at most once every this many frames (it sorts the cache). */
const PRUNE_EVERY = 30
let prunedAt = Number.NEGATIVE_INFINITY

function prune() {
  if (images.size < 900 || frameNo - prunedAt < PRUNE_EVERY) return
  prunedAt = frameNo
  const old = [...images.entries()]
    .filter(([, t]) => t.used < frameNo - 2)
    .sort((a, b) => a[1].used - b[1].used)
  for (const [url, t] of old.slice(0, images.size - 700)) {
    t.img.onload = null
    t.img.onerror = null
    images.delete(url)
  }
}

/** The game's marks, and a grey copy of each for locked points. */
interface Mark {
  img: HTMLImageElement
  ok: boolean
  /** The sprite failed: its points get a fallback dot. */
  bad: boolean
  grey: CanvasImageSource | null
}
const marks = {} as Record<PointKind, Mark>
for (const kind of POINT_KINDS) {
  const img = new Image()
  img.crossOrigin = 'anonymous'
  const mark: Mark = { img, ok: false, bad: false, grey: null }
  img.onload = () => {
    mark.ok = true
    mark.grey = greyCopy(img)
    dirty()
  }
  img.onerror = () => {
    mark.bad = true
    dirty()
  }
  img.src = mapMarkUrl(MAP_MARKS[kind].sprite)
  marks[kind] = mark
}

/** The sprite in grey at 80% brightness (design E's locked look); null if the pixels can't be read. */
function greyCopy(img: HTMLImageElement): HTMLCanvasElement | null {
  try {
    const c = document.createElement('canvas')
    c.width = img.naturalWidth
    c.height = img.naturalHeight
    const g = c.getContext('2d')
    if (!g) return null
    g.drawImage(img, 0, 0)
    const data = g.getImageData(0, 0, c.width, c.height)
    const p = data.data
    for (let i = 0; i < p.length; i += 4) {
      const y = (0.2126 * p[i]! + 0.7152 * p[i + 1]! + 0.0722 * p[i + 2]!) * 0.8
      p[i] = p[i + 1] = p[i + 2] = y
    }
    g.putImageData(data, 0, 0)
    return c
  } catch {
    return null
  }
}

// ---- the map's points (projected once per map or list) ---------------------------------------

const scene = computed(() => {
  const list = props.points.filter((p) => p.scene === props.map.scene)
  const px = new Float64Array(list.length)
  const py = new Float64Array(list.length)
  list.forEach((p, i) => {
    const at = worldToPx(props.map, p.x, p.z)
    px[i] = at.px
    py[i] = at.py
  })
  return { list, px, py }
})

/**
 * Hit test buffers: screen x, y, radius and what was drawn: the index into
 * `scene.list` of a point, or −(index into the marker scene + 2) of a pin.
 * They grow when a frame draws more than they hold, and are kept.
 */
let hitX = new Float64Array(256)
let hitY = new Float64Array(256)
let hitR = new Float64Array(256)
let hitI = new Int32Array(256)
let hitN = 0
function pushHit(x: number, y: number, r: number, i: number) {
  if (hitN === hitX.length) {
    const size = hitX.length * 2
    const x2 = new Float64Array(size)
    const y2 = new Float64Array(size)
    const r2 = new Float64Array(size)
    const i2 = new Int32Array(size)
    x2.set(hitX)
    y2.set(hitY)
    r2.set(hitR)
    i2.set(hitI)
    hitX = x2
    hitY = y2
    hitR = r2
    hitI = i2
  }
  hitX[hitN] = x
  hitY[hitN] = y
  hitR[hitN] = r
  hitI[hitN] = i
  hitN++
}

const fades = {} as Record<PointKind, KindFade>
for (const kind of POINT_KINDS) fades[kind] = { want: true, since: 0, at: 0, alpha: 1 }

const floorById = computed(() => new Map(props.floors.map((f) => [f.id, f])))
const shapeByFloor = computed(() => new Map((props.floorShapes ?? []).map((s) => [s.floor, s])))

// ---- the frame loop -------------------------------------------------------------------------

let needs = false
let raf = 0
let lastT = 0
let glide: { vx: number; vy: number } | null = null
let shownGroup: number | null | undefined
let viewMoved = false

function dirty() {
  if (needs || !ctx) return
  needs = true
  raf = requestAnimationFrame(frame)
}

function frame(now: number) {
  needs = false
  if (!ctx || !W || !H) return
  const dt = Math.min(100, now - lastT)
  lastT = now
  if (glide && !pointers.size) {
    const k = kNow()
    const f = Math.exp(-dt / 1000 / GAME_ZOOM.panGlideTau)
    cx -= (glide.vx * dt) / 1000 / k
    cy -= (glide.vy * dt) / 1000 / k
    glide.vx *= f
    glide.vy *= f
    if (Math.hypot(glide.vx, glide.vy) < 5) glide = null
    else dirty()
  }
  let fading = false
  for (const kind of POINT_KINDS) {
    const want = props.kinds.includes(kind) && kindShownAt(kind, level)
    if (stepFade(fades[kind], want, now)) fading = true
  }
  if (stepMarkerFades(now)) fading = true
  if (fading) dirty()
  const kept = keepOnMap(props.map, { cx, cy, k: kNow(), width: W, height: H, level })
  cx = kept.cx
  cy = kept.cy
  // Past the game's level 6 no floor group is in view (D37).
  const group = floorsShownAt(level)
    ? (floorGroupInView(props.map, props.groups, { cx, cy })?.id ?? null)
    : null
  if (group !== shownGroup) {
    shownGroup = group
    emit('floor-group', group)
  }
  const t0 = import.meta.env.DEV ? performance.now() : 0
  draw()
  if (import.meta.env.DEV) {
    // The marker harness (dev/map-markers/) reads the draw times here.
    ;(globalThis as { __mapDrawMs?: number[] }).__mapDrawMs?.push(performance.now() - t0)
  }
  if (viewMoved && !glide && !pointers.size) {
    viewMoved = false
    const at = pxToWorld(props.map, cx, cy)
    emit('view', { x: at.x, z: at.z, level })
  }
}

function draw() {
  const g = ctx!
  frameNo++
  const map = props.map
  const k = kNow()
  g.setTransform(dpr, 0, 0, dpr, 0, 0)
  g.globalAlpha = 1
  g.globalCompositeOperation = 'source-over'
  g.fillStyle = mapSea(map.id)
  g.fillRect(0, 0, W, H)
  g.imageSmoothingEnabled = true
  g.imageSmoothingQuality = 'high'

  // An index of another map (the new map's is still on its way) draws no tiles: wait for it.
  const tiles = indexReady()
    ? visibleTiles(map, { cx, cy, k, width: W, height: H, dpr }, props.index).tiles
    : []
  for (const t of tiles) {
    const own = image(urlOf(t.z, t.x, t.y), true)
    if (own?.ok) {
      g.drawImage(own.img, t.dx, t.dy, t.size, t.size)
      continue
    }
    // Not here yet: the nearest loaded ancestor's piece, then any loaded children on top.
    for (const f of t.fallbacks) {
      const a = image(urlOf(f.z, f.x, f.y), f.load)
      if (a?.ok) {
        g.drawImage(a.img, f.sx, f.sy, f.sw, f.sw, t.dx, t.dy, t.size, t.size)
        break
      }
    }
    for (const c of t.children) {
      const child = image(urlOf(c.z, c.x, c.y), false)
      if (child?.ok) g.drawImage(child.img, c.dx, c.dy, c.size, c.size)
    }
  }
  if (tiles.length && borderAsked !== map.id) askBorder(map)

  const sx = (px: number) => (px - cx) * k + W / 2
  const sy = (py: number) => (py - cy) * k + H / 2
  const picked = props.floor != null ? floorById.value.get(props.floor) : undefined
  if (props.floor != null) drawFloor(g, picked, k, sx, sy)
  drawBorder(g, k)
  if (props.lines?.length) drawLines(g, props.lines, sx, sy)
  const selectedPoint = drawPoints(g, sx, sy)
  const selectedPin = drawMarkers(g, k)
  if (selectedPoint >= 0) drawSelectedPoint(g, selectedPoint, sx, sy)
  labelN = 0
  if (props.areaLabels?.length && areaLabelsShownAt(level, farthest)) {
    drawRegionLabels(g, props.areaLabels, sx, sy, AREA_LABEL_SIZES)
  } else if (props.regionLabels?.length && regionLabelsShownAt(level, farthest)) {
    drawRegionLabels(g, props.regionLabels, sx, sy, REGION_LABEL_SIZES)
  }
  // The selected pin above everything.
  if (selectedPin >= 0) {
    pinAlpha = Number.NaN
    drawPin(g, markerScene.value!, selectedPin, k, true)
  }
  g.globalAlpha = 1
  prune()
}

// ---- the border (design A: outside the open world dark and starry, a glowing edge) ----------

/** A map's border as paths in its picture px, built once per loaded file. */
interface BuiltBorder {
  /** The big rectangle plus the edge rings: filled even-odd, it is everything outside. */
  outside: Path2D
  edge: Path2D
  inner: Path2D | null
}
const borders = new Map<string, BuiltBorder>()
/** The map whose border was last asked for (asked once its first tiles are). */
let borderAsked: string | null = null

function ringsPath(path: Path2D, rings: readonly Float64Array[]) {
  for (const r of rings) {
    path.moveTo(r[0]!, r[1]!)
    for (let i = 2; i + 1 < r.length; i += 2) path.lineTo(r[i]!, r[i + 1]!)
    path.closePath()
  }
}

function askBorder(map: MapInfo) {
  borderAsked = map.id
  if (borders.has(map.id)) return
  void loadMapBorder(map.id).then((file) => {
    if (!file || borders.has(map.id)) return
    const geo = borderGeometry(map, file)
    const outside = new Path2D()
    outside.rect(geo.rect.x, geo.rect.y, geo.rect.w, geo.rect.h)
    ringsPath(outside, geo.edge)
    const edge = new Path2D()
    ringsPath(edge, geo.edge)
    let inner: Path2D | null = null
    if (geo.inner.length) ringsPath((inner = new Path2D()), geo.inner)
    borders.set(map.id, { outside, edge, inner })
    dirty()
  })
}

/** A repeating tile of star dots at the pixel ratio it was painted for; `ground` paints the dark under them. */
function starTile(
  g: CanvasRenderingContext2D,
  look: { tile: number; color: string; count: number; seed?: number },
  ground: string | null,
): CanvasPattern | null {
  const c = document.createElement('canvas')
  c.width = c.height = Math.round(look.tile * dpr)
  const t = c.getContext('2d')
  if (!t) return null
  if (ground) {
    t.fillStyle = ground
    t.fillRect(0, 0, c.width, c.height)
  }
  t.fillStyle = look.color
  const dots = starDots(look.tile, look.count, look.seed)
  for (let i = 0; i < look.count; i++) {
    t.beginPath()
    t.arc(dots[i * 3]! * dpr, dots[i * 3 + 1]! * dpr, dots[i * 3 + 2]! * dpr, 0, Math.PI * 2)
    t.fill()
  }
  return g.createPattern(c, 'repeat')
}

/** The star tiles (the dark one first, then one per twinkling layer), remade when the pixel ratio changes. */
let tiles3: { dpr: number; patterns: (CanvasPattern | null)[] } | null = null
function starTiles(g: CanvasRenderingContext2D): (CanvasPattern | null)[] {
  if (tiles3?.dpr === dpr) return tiles3.patterns
  const patterns = [
    starTile(g, BORDER_LOOK.stars, BORDER_LOOK.outside),
    ...BORDER_LOOK.twinkle.map((look) => starTile(g, look, null)),
  ]
  tiles3 = { dpr, patterns }
  return patterns
}
/** The patterns' transform, one object reused every frame (it keeps the stars fixed to the screen). */
let starMatrix: DOMMatrix | null = null

/** The dark outside is painted here first, so its edge can be faded before it goes over the tiles. */
let shade: HTMLCanvasElement | null = null
const twinkleRefs = [
  useTemplateRef<HTMLCanvasElement>('twinkleA'),
  useTemplateRef<HTMLCanvasElement>('twinkleB'),
]
const twinkleStyle = BORDER_LOOK.twinkle.map((look, i) => ({
  animationDuration: `${look.period}s`,
  animationDelay: `${-i * 2.3}s`,
}))
/** Whether the twinkle layers hold a picture (so a map without a border clears them once). */
let twinkleDrawn = false

function sized(c: HTMLCanvasElement) {
  const w = Math.round(W * dpr)
  const h = Math.round(H * dpr)
  if (c.width !== w || c.height !== h) {
    c.width = w
    c.height = h
    return true
  }
  return false
}

/**
 * One layer of the outside: the pattern filled over everything outside the
 * edge, then rubbed out along the edge so it fades in over `fade` picture px
 * (`steps` bands; 1 = a clean gap as wide as the fade).
 */
function paintOutside(
  t: CanvasRenderingContext2D,
  b: BuiltBorder,
  pattern: CanvasPattern | string,
  k: number,
  e: number,
  f: number,
  fade: number,
  steps: number,
) {
  t.setTransform(1, 0, 0, 1, 0, 0)
  t.globalCompositeOperation = 'source-over'
  t.clearRect(0, 0, t.canvas.width, t.canvas.height)
  t.setTransform(dpr * k, 0, 0, dpr * k, dpr * e, dpr * f)
  if (typeof pattern !== 'string') {
    const m = (starMatrix ??= new DOMMatrix())
    m.a = m.d = 1 / (dpr * k)
    m.b = m.c = 0
    m.e = -e / k
    m.f = -f / k
    pattern.setTransform(m)
  }
  t.fillStyle = pattern
  t.fill(b.outside, 'evenodd')
  t.globalCompositeOperation = 'destination-out'
  t.lineJoin = 'round'
  t.strokeStyle = steps > 1 ? 'rgba(0, 0, 0, 0.36)' : '#000'
  for (let i = 1; i <= steps; i++) {
    t.lineWidth = (2 * fade * i) / steps
    t.stroke(b.edge)
  }
  t.globalCompositeOperation = 'source-over'
}

/**
 * Over the tiles and floor pictures, under everything else: the outside dark
 * with steady stars, fading in from the edge; then the edge's glow, the edge
 * and the inner line, all in CSS px whatever the zoom. The twinkling stars are
 * two canvases over the map whose opacity CSS animates, so an idle map draws
 * nothing. No shadows or filters.
 */
function drawBorder(g: CanvasRenderingContext2D, k: number) {
  const b =
    import.meta.env.DEV && (globalThis as { __mapNoBorder?: boolean }).__mapNoBorder
      ? undefined
      : borders.get(props.map.id)
  if (!b) {
    if (twinkleDrawn) {
      for (const ref of twinkleRefs) {
        const c = ref.value
        c?.getContext('2d')?.clearRect(0, 0, c.width, c.height)
      }
      twinkleDrawn = false
    }
    return
  }
  const e = W / 2 - cx * k
  const f = H / 2 - cy * k
  const fade = fadeWidth(props.map.ppu * k) / k
  const patterns = starTiles(g)

  shade ??= document.createElement('canvas')
  sized(shade)
  const s = shade.getContext('2d')
  if (s) {
    paintOutside(s, b, patterns[0] ?? BORDER_LOOK.outside, k, e, f, fade, BORDER_LOOK.fade.steps)
    g.setTransform(1, 0, 0, 1, 0, 0)
    g.globalAlpha = 1
    g.drawImage(shade, 0, 0)
  }
  for (let i = 0; i < twinkleRefs.length; i++) {
    const c = twinkleRefs[i]!.value
    const pattern = patterns[i + 1]
    const t = c?.getContext('2d')
    if (!c || !t || !pattern) continue
    sized(c)
    paintOutside(t, b, pattern, k, e, f, fade, 1)
    twinkleDrawn = true
  }

  g.setTransform(dpr * k, 0, 0, dpr * k, dpr * e, dpr * f)
  g.lineJoin = 'round'
  g.lineCap = 'round'
  g.strokeStyle = BORDER_LOOK.glow.color
  g.lineWidth = BORDER_LOOK.glow.width / k
  g.stroke(b.edge)
  g.strokeStyle = BORDER_LOOK.edge.color
  g.lineWidth = BORDER_LOOK.edge.width / k
  g.stroke(b.edge)
  if (b.inner) {
    g.strokeStyle = BORDER_LOOK.inner.color
    g.lineWidth = BORDER_LOOK.inner.width / k
    g.stroke(b.inner)
  }
  g.lineJoin = 'miter'
  g.lineCap = 'butt'
  g.setTransform(dpr, 0, 0, dpr, 0, 0)
}

/** Name and % sizes (CSS px) of the region names and the smaller area names, wide and small boxes. */
interface LabelSizes {
  name: readonly [wide: number, small: number]
  pct: readonly [wide: number, small: number]
}
const REGION_LABEL_SIZES: LabelSizes = { name: [20, 15], pct: [13, 11.5] }
const AREA_LABEL_SIZES: LabelSizes = { name: [15, 13], pct: [11.5, 10.5] }

/** The area names drawn last frame, for clicks: centre, half width, half height (CSS px). */
let labelX = new Float64Array(0)
let labelY = new Float64Array(0)
let labelW = new Float64Array(0)
let labelH = new Float64Array(0)
let labelOf: AreaLabel[] = []
let labelN = 0
function keepLabel(label: AreaLabel, x: number, y: number, w: number, h: number) {
  if (labelN === labelX.length) {
    const grow = (a: Float64Array) => {
      const b = new Float64Array(Math.max(16, a.length * 2))
      b.set(a)
      return b
    }
    labelX = grow(labelX)
    labelY = grow(labelY)
    labelW = grow(labelW)
    labelH = grow(labelH)
  }
  labelX[labelN] = x
  labelY[labelN] = y
  labelW[labelN] = w
  labelH[labelN] = h
  labelOf[labelN] = label
  labelN++
}
/** The area name under a spot (CSS px), the one drawn last (on top) first. */
function labelAt(x: number, y: number): AreaLabel | null {
  for (let i = labelN - 1; i >= 0; i--) {
    if (Math.abs(x - labelX[i]!) <= labelW[i]! && Math.abs(y - labelY[i]!) <= labelH[i]!) {
      return labelOf[i] ?? null
    }
  }
  return null
}

/** The names placed this frame, so none is drawn over another. */
const placed = new LabelBoxes()

/** A name's lines per font, measured once (names and sizes are few). */
const wrapped = new Map<string, string[]>()
function nameLines(g: CanvasRenderingContext2D, name: string, font: string, size: number) {
  const key = `${font}|${name}`
  let lines = wrapped.get(key)
  if (!lines) {
    if (wrapped.size > 4000) wrapped.clear()
    lines = wrapLabel(name, size * LABEL_WRAP_EMS, (text) => g.measureText(text).width)
    wrapped.set(key, lines)
  }
  return lines
}

/**
 * Region and area names (design G2, R1): bold white with a dark shadow, the
 * % in a dark pill under it, placed in the order given; a name whose box
 * (name and pill) would meet one placed before it is left out. Drawn area
 * names (those with `area`) are kept for clicks.
 */
function drawRegionLabels(
  g: CanvasRenderingContext2D,
  labels: readonly (RegionLabel | AreaLabel)[],
  sx: (px: number) => number,
  sy: (py: number) => number,
  sizes: LabelSizes,
) {
  const small = W < 640
  const nameSize = sizes.name[small ? 1 : 0]
  const pctSize = sizes.pct[small ? 1 : 0]
  fontFamily ||= getComputedStyle(canvasRef.value!).fontFamily || 'sans-serif'
  const family = fontFamily
  const nameFont = `700 ${nameSize}px ${family}`
  const pctFont = `600 ${pctSize}px ${family}`
  placed.clear()
  g.save()
  g.textAlign = 'center'
  g.textBaseline = 'middle'
  for (const label of labels) {
    const at = worldToPx(props.map, label.x, label.z)
    const x = sx(at.px)
    const y = sy(at.py)
    if (x < -200 || y < -60 || x > W + 200 || y > H + 60) continue
    const nameY = label.percent ? y - pctSize * 0.75 : y
    g.font = nameFont
    const lines = nameLines(g, label.name, nameFont, nameSize)
    let nameW = 0
    for (const line of lines) nameW = Math.max(nameW, g.measureText(line).width)
    const lineH = nameSize * 1.15
    const firstY = nameY - ((lines.length - 1) * lineH) / 2
    const lastY = firstY + (lines.length - 1) * lineH
    const area = 'area' in label ? label : null
    if (!label.percent) {
      const halfH = (lastY - firstY + nameSize) / 2
      if (!placed.place(x, nameY, nameW / 2, halfH)) continue
      g.shadowColor = 'rgba(0, 0, 0, 0.85)'
      g.shadowBlur = 4
      g.shadowOffsetY = 1
      g.fillStyle = '#ffffff'
      for (let i = 0; i < lines.length; i++) g.fillText(lines[i]!, x, firstY + i * lineH)
      if (area) keepLabel(area, x, nameY, nameW / 2 + 4, halfH + 4)
      continue
    }
    g.font = pctFont
    const w = g.measureText(label.percent).width + 16
    const h = pctSize + 6
    const py = lastY + nameSize * 0.6 + 2 + h / 2
    const top = firstY - nameSize / 2
    const bottom = py + h / 2
    const half = Math.max(nameW, w) / 2
    if (!placed.place(x, (top + bottom) / 2, half, (bottom - top) / 2)) continue
    if (area) keepLabel(area, x, (top - 4 + bottom + 2) / 2, half + 4, (bottom + 2 - top + 4) / 2)
    g.font = nameFont
    g.shadowColor = 'rgba(0, 0, 0, 0.85)'
    g.shadowBlur = 4
    g.shadowOffsetY = 1
    g.fillStyle = '#ffffff'
    for (let i = 0; i < lines.length; i++) g.fillText(lines[i]!, x, firstY + i * lineH)
    g.font = pctFont
    g.shadowColor = 'transparent'
    g.fillStyle = 'rgba(15, 23, 42, 0.62)'
    g.beginPath()
    g.roundRect(x - w / 2, py - h / 2, w, h, h / 2)
    g.fill()
    g.shadowColor = 'rgba(0, 0, 0, 0.85)'
    g.shadowBlur = 3
    g.fillStyle = '#ffffff'
    g.fillText(label.percent, x, py + 0.5)
  }
  g.restore()
}

const floorUrls = new Map<number, string>()
function floorUrl(layer: number): string {
  let url = floorUrls.get(layer)
  if (url === undefined) floorUrls.set(layer, (url = floorPictureUrl(layer)))
  return url
}

/** Starts loading a floor picture if it isn't, and says how far it got. */
function pictureLoad(pic: { layer: number }): PictureLoad {
  const entry = image(floorUrl(pic.layer), true)
  return entry?.ok ? 'ok' : entry?.bad ? 'bad' : 'loading'
}

function drawFloor(
  g: CanvasRenderingContext2D,
  floor: LayerFloor | undefined,
  k: number,
  sx: (px: number) => number,
  sy: (py: number) => number,
) {
  g.save()
  g.globalCompositeOperation = 'multiply'
  g.globalAlpha = FLOOR_DIM.alpha
  g.fillStyle = FLOOR_DIM.color
  g.fillRect(0, 0, W, H)
  g.restore()
  // Every picture of the floor in layer order; its outline only when it has
  // no picture at all or every one failed (a few floors have none).
  const plan = floorDrawPlan(floor, pictureLoad)
  for (const pic of plan.pictures) {
    const loaded = images.get(floorUrl(pic.layer))
    if (!loaded?.ok) continue
    const b = floorPictureBox(props.map, pic)
    g.drawImage(loaded.img, sx(b.px), sy(b.py), b.width * k, b.height * k)
  }
  if (!plan.outline) return
  const shape = props.floor != null ? shapeByFloor.value.get(props.floor) : undefined
  if (!shape) return
  g.save()
  g.beginPath()
  for (const poly of shape.polys) {
    poly.pts.forEach(([x, z], i) => {
      const at = worldToPx(props.map, x, z)
      if (i) g.lineTo(sx(at.px), sy(at.py))
      else g.moveTo(sx(at.px), sy(at.py))
    })
    g.closePath()
  }
  g.fillStyle = 'rgba(255, 244, 214, .28)'
  g.fill('nonzero')
  g.lineWidth = 1.5 * unit
  g.strokeStyle = 'rgba(255, 238, 190, .9)'
  g.stroke()
  g.restore()
}

/** Design E's entrance lines: white dashes over a dark edge, so they read on any picture. */
function drawLines(
  g: CanvasRenderingContext2D,
  lines: readonly MapLine[],
  sx: (px: number) => number,
  sy: (py: number) => number,
) {
  g.save()
  g.globalAlpha = 1
  g.lineCap = 'round'
  g.beginPath()
  for (const line of lines) {
    const a = worldToPx(props.map, line.x0, line.z0)
    const b = worldToPx(props.map, line.x1, line.z1)
    g.moveTo(sx(a.px), sy(a.py))
    g.lineTo(sx(b.px), sy(b.py))
  }
  g.setLineDash([])
  g.lineWidth = 4.5
  g.strokeStyle = 'rgba(15, 23, 42, .55)'
  g.stroke()
  g.setLineDash([5, 6])
  g.lineWidth = 2.5
  g.strokeStyle = '#ffffff'
  g.stroke()
  g.restore()
}

/** Every point but the selected one; returns the selected point's index (drawn after the pins), or -1. */
function drawPoints(
  g: CanvasRenderingContext2D,
  sx: (px: number) => number,
  sy: (py: number) => number,
): number {
  const { list, px, py } = scene.value
  const floor = props.floor
  hitN = 0
  let selectedAt = -1
  for (let i = 0; i < list.length; i++) {
    const p = list[i]!
    if (p.id === props.selected) {
      selectedAt = i
      continue
    }
    drawPoint(g, p, sx(px[i]!), sy(py[i]!), i, floor)
  }
  g.globalAlpha = 1
  return selectedAt
}

/** The selected point above the pins, ringed in the accent colour. */
function drawSelectedPoint(
  g: CanvasRenderingContext2D,
  selectedAt: number,
  sx: (px: number) => number,
  sy: (py: number) => number,
) {
  const { list, px, py } = scene.value
  const p = list[selectedAt]!
  const x = sx(px[selectedAt]!)
  const y = sy(py[selectedAt]!)
  const r = drawPoint(g, p, x, y, selectedAt, props.floor)
  if (r > 0) {
    g.globalAlpha = 1
    g.beginPath()
    g.arc(x, y, r, 0, 2 * Math.PI)
    g.lineWidth = 5
    g.strokeStyle = '#ffffff'
    g.stroke()
    g.lineWidth = 3
    g.strokeStyle = accent
    g.stroke()
  }
  g.globalAlpha = 1
}

/**
 * One mark. Returns the selection ring's radius, or 0 when nothing was drawn
 * (faded out, off screen, or its sprite still loading): only drawn points
 * can be hit. A point whose sprite failed gets a fallback dot.
 */
function drawPoint(
  g: CanvasRenderingContext2D,
  p: MapPoint,
  x: number,
  y: number,
  i: number,
  floor: number | null,
): number {
  const alpha = fades[p.kind].alpha
  if (alpha <= 0) return 0
  const { width: w, height: h } = sizeOf(p.kind)
  if (x < -w || y < -h || x > W + w || y > H + h) return 0
  const mark = marks[p.kind]
  if (!mark.ok && !mark.bad) return 0
  const locked = props.states.get(p.id) === 'locked'
  g.globalAlpha = alpha * (floor != null && p.floor !== floor ? OFF_FLOOR_ALPHA : 1)
  let hit: number
  let ring: number
  if (mark.ok) {
    const source = locked ? (mark.grey ?? mark.img) : mark.img
    g.drawImage(source, x - w / 2, y - h / 2, w, h)
    if (locked) drawLock(g, x + w * 0.32, y + h * 0.36, w * 0.29)
    hit = Math.max(w, h) / 2
    ring = Math.max(w, h) * 0.62
  } else {
    const r = Math.min(w, h) * 0.28
    drawFallbackDot(g, p.kind, x, y, r, locked)
    if (locked) drawLock(g, x + r, y + r, r * 0.8)
    hit = r
    ring = r + 5
  }
  pushHit(x, y, hit, i)
  return ring
}

/** A small white mark with a dark ring in the kind's shape (circle, diamond, square), grey when locked. */
function drawFallbackDot(
  g: CanvasRenderingContext2D,
  kind: PointKind,
  x: number,
  y: number,
  r: number,
  locked: boolean,
) {
  g.beginPath()
  if (kind === 'statue') {
    g.moveTo(x, y - r * 1.25)
    g.lineTo(x + r, y)
    g.lineTo(x, y + r * 1.25)
    g.lineTo(x - r, y)
    g.closePath()
  } else if (kind === 'domain') {
    g.rect(x - r * 0.85, y - r * 0.85, r * 1.7, r * 1.7)
  } else {
    g.arc(x, y, r, 0, 2 * Math.PI)
  }
  g.fillStyle = locked ? '#cbd5e1' : '#ffffff'
  g.fill()
  g.lineWidth = 2
  g.strokeStyle = '#1e293b'
  g.stroke()
}

/** Design E's lock badge: a dark disc with a white padlock. */
function drawLock(g: CanvasRenderingContext2D, x: number, y: number, r: number) {
  g.beginPath()
  g.arc(x, y, r, 0, 2 * Math.PI)
  g.fillStyle = LOCK_BADGE
  g.fill()
  const s = r / 12
  g.fillStyle = '#ffffff'
  g.fillRect(x - 5 * s, y - 1 * s, 10 * s, 7 * s)
  g.beginPath()
  g.arc(x, y - 1 * s, 3.4 * s, Math.PI, 0)
  g.lineWidth = 1.8 * s
  g.strokeStyle = '#ffffff'
  g.stroke()
}

// ---- markers (design E's pins) ----------------------------------------------------------------

/** Each marker group projected once per map; all of them as one scene with its grid. */
const projected = new WeakMap<MarkerGroup, ProjectedGroup & { mapId: string }>()
const markerScene = computed<MarkerScene | null>(() => {
  const list = props.markers
  if (!list?.length) return null
  const map = props.map
  return buildMarkerScene(
    list.map((group) => {
      let p = projected.get(group)
      if (!p || p.mapId !== map.id) {
        p = { ...projectMarkerGroup(map, group), mapId: map.id }
        projected.set(group, p)
      }
      return p
    }),
  )
})

/**
 * Each marker kind's fade (as the points' kinds): shown while switched on
 * and zoomed in as far as the waypoints. `kindAlpha` is read per pin; only
 * kinds that were ever on have a fade, and one switched off is dropped once
 * it has faded out.
 */
const kindAlpha = new Float32Array(0x10000)
const markerFades: (KindFade | undefined)[] = []
const fadingKinds: number[] = []
watch(
  () => props.markerKindsOn,
  (on) => {
    for (const id of on ?? []) {
      if (markerFades[id] || id < 1 || id > 0xffff) continue
      markerFades[id] = { want: false, since: 0, at: 0, alpha: 0 }
      fadingKinds.push(id)
    }
    dirty()
  },
  { immediate: true },
)

/** Steps the marker kinds' fades; true while one is still moving. */
function stepMarkerFades(now: number): boolean {
  const shown = kindShownAt('waypoint', level)
  const on = props.markerKindsOn
  let moving = false
  for (let j = fadingKinds.length - 1; j >= 0; j--) {
    const id = fadingKinds[j]!
    const fade = markerFades[id]!
    const listed = !!on?.has(id)
    if (stepFade(fade, shown && listed, now)) moving = true
    kindAlpha[id] = fade.alpha
    if (!listed && fade.alpha <= 0) {
      markerFades[id] = undefined
      fadingKinds.splice(j, 1)
    }
  }
  return moving
}

/** The pins' icons by name, loaded when a pin first needs one. */
interface PinIcon {
  img: HTMLImageElement
  ok: boolean
  bad: boolean
}
const pinIcons = new Map<string, PinIcon>()
/** Which names the image host lacks (`loadGameIcons`): icons wait for it, so none is asked of the wrong host. */
let iconHosts: 'unknown' | 'loading' | 'known' = 'unknown'

/** A kind's icon (found: a chest's open one); undefined while it can't be asked for yet, null for none. */
function pinIconOf(kind: MarkerKind, found: boolean): PinIcon | null | undefined {
  const name = pinIcon(kind, found)
  if (!name) return null
  const had = pinIcons.get(name)
  if (had) return had
  if (kind.host !== 'g' && iconHosts !== 'known') {
    if (iconHosts === 'unknown') {
      iconHosts = 'loading'
      loadGameIcons()
        .catch(() => {})
        .then(() => {
          iconHosts = 'known'
          dirty()
        })
    }
    return undefined
  }
  const img = new Image()
  img.decoding = 'async'
  img.crossOrigin = 'anonymous'
  const icon: PinIcon = { img, ok: false, bad: false }
  img.onload = () => {
    icon.ok = true
    dirty()
  }
  img.onerror = () => {
    icon.bad = true
    dirty()
  }
  const url = kind.host === 'g' ? mapMarkUrl(name) : imageUrl(name)
  if (url) img.src = url
  else icon.bad = true
  pinIcons.set(name, icon)
  return icon
}

/** A pin's look; `icon` undefined = still to come (an empty head). */
function pinLook(
  kind: MarkerKind,
  found: boolean,
  selected: boolean,
  icon: PinIcon | null | undefined,
): PinLook {
  const ok = !!icon?.ok
  return {
    fill: pinFill(kind),
    tier: kind.tier,
    round: kind.round,
    fit: kind.fit,
    icon: ok ? icon!.img : null,
    iconWidth: ok ? icon!.img.naturalWidth : 0,
    iconHeight: ok ? icon!.img.naturalHeight : 0,
    dot: icon === null || !!icon?.bad,
    found,
    selected,
  }
}

/** A painted look and whether it is final (its icon came, or there is none to wait for). */
interface PinEntry {
  picture: AtlasPicture
  icon: PinIcon | null | undefined
  final: boolean
}
/** Pictures by kind id × 2 + found, for one head size and pixel ratio, packed in one atlas. */
let pinPictures: (PinEntry | undefined)[] = []
const pinAtlas = new PinAtlas()
let pinsFor = { d: 0, dpr: 0 }
let pinGeo: PinGeometry = pinGeometry(PIN_HEAD.wide)
let pinExt = pinExtent(pinGeo)

const settled = (icon: PinIcon | null | undefined) => icon === null || !!icon?.ok || !!icon?.bad

function pinPictureOf(kind: MarkerKind, found: boolean): PinPicture | null {
  const key = kind.id * 2 + (found ? 1 : 0)
  let entry = pinPictures[key]
  if (entry?.final) return entry.picture
  // A look painted before its icon came is painted again once it has.
  const icon = entry?.icon ?? pinIconOf(kind, found)
  if (entry && !settled(icon) && icon === entry.icon) return entry.picture
  // A repaint keeps the look's box (same size): the atlas never grows with repaints.
  const picture = pinAtlas.picture(
    pinGeo,
    pinLook(kind, found, false, icon),
    accent,
    dpr,
    entry?.picture,
  )
  if (!picture) return null
  entry = { picture, icon, final: settled(icon) }
  pinPictures[key] = entry
  return picture
}

/** The selected pin's picture, painted again only when what it shows changes. */
const selectedPin: { picture: PinPicture | null; key: number; accent: string; final: boolean } = {
  picture: null,
  key: -1,
  accent: '',
  final: false,
}
function selectedPictureOf(kind: MarkerKind, found: boolean): PinPicture | null {
  const key = kind.id * 2 + (found ? 1 : 0)
  if (
    selectedPin.picture &&
    selectedPin.key === key &&
    selectedPin.accent === accent &&
    selectedPin.final
  ) {
    return selectedPin.picture
  }
  const icon = pinIconOf(kind, found)
  const picture = pinPicture(
    pinGeo,
    pinLook(kind, found, true, icon),
    accent,
    dpr,
    selectedPin.picture ?? undefined,
  )
  selectedPin.picture = picture
  selectedPin.key = key
  selectedPin.accent = accent
  selectedPin.final = settled(icon)
  return picture
}

/** The kinds table by id (an array: read per pin). */
const kindsById = computed(() => {
  const list: (MarkerKind | undefined)[] = []
  for (const kind of props.markerKinds?.kinds ?? []) list[kind.id] = kind
  return list
})

/** The frame's pins in view (indices into the marker scene), reused. */
const walkOut = new Int32Array(MARKER_DRAW_CAP)
const walk: MarkerWalk = { count: 0, capped: false }
let capped = false
function setCapped(value: boolean) {
  if (value === capped) return
  capped = value
  emit('markers-capped', value)
}

/** What every pin of a frame reads, taken once per frame (props are proxies). */
let frameKinds: (MarkerKind | undefined)[] = []
let frameFound: ReadonlySet<number> | undefined
let frameFloor: number | null = null
let frameGroup: number | null = null
const NO_FOUND: ReadonlySet<number> = new Set()
/** The alpha last set by a pin (NaN: unknown, set it). */
let pinAlpha = Number.NaN

/**
 * The pins in view but the selected one, above the points; returns the
 * selected pin's index in the marker scene (drawn last by `draw`), or -1.
 */
function drawMarkers(g: CanvasRenderingContext2D, k: number): number {
  const sc = markerScene.value
  if (!sc || !props.markerKinds) {
    setCapped(false)
    return -1
  }
  const d = pinHeadSize(W)
  if (d !== pinsFor.d || dpr !== pinsFor.dpr) {
    pinsFor = { d, dpr }
    pinGeo = pinGeometry(d)
    pinExt = pinExtent(pinGeo)
    pinPictures = []
    pinAtlas.clear()
    selectedPin.final = false
  }
  frameKinds = kindsById.value
  frameFound = props.markerFound ?? NO_FOUND
  frameFloor = props.floor
  frameGroup = frameFloor != null ? (floorById.value.get(frameFloor)?.group ?? null) : null
  const selN = props.selected != null ? (markerNumber(props.selected) ?? -1) : -1
  // The view in picture px, widened by how far a pin reaches from its position.
  walkMarkers(
    sc,
    cx - (W / 2 + pinExt.side) / k,
    cy - (H / 2 + pinExt.down) / k,
    cx + (W / 2 + pinExt.side) / k,
    cy + (H / 2 + pinExt.up) / k,
    kindAlpha,
    selN,
    walkOut,
    walk,
  )
  setCapped(walk.capped)
  pinAlpha = Number.NaN
  for (let j = 0; j < walk.count; j++) drawPin(g, sc, walkOut[j]!, k, false)
  g.globalAlpha = 1
  return selN >= 0 ? (sc.at.get(selN) ?? -1) : -1
}

/** One pin with its tip's end on the marker, entered in the hit buffers. */
function drawPin(
  g: CanvasRenderingContext2D,
  sc: MarkerScene,
  i: number,
  k: number,
  selected: boolean,
) {
  const kindId = sc.kind[i]!
  const fade = kindAlpha[kindId]!
  if (!(fade > 0)) return
  const kind = frameKinds[kindId]
  if (!kind) return
  const found = frameFound!.has(sc.n[i]!)
  const picture = selected ? selectedPictureOf(kind, found) : pinPictureOf(kind, found)
  if (!picture) return
  const x = (sc.px[i]! - cx) * k + W / 2
  const y = (sc.py[i]! - cy) * k + H / 2
  const alpha =
    fade *
    (markerOnFloor(sc.floor[i]!, frameFloor, frameGroup) ? 1 : OFF_FLOOR_ALPHA) *
    (found ? PIN_FOUND_ALPHA : 1)
  if (alpha !== pinAlpha) g.globalAlpha = pinAlpha = alpha
  // On whole device pixels, so the picture stays sharp.
  g.drawImage(
    picture.canvas,
    picture.sx,
    picture.sy,
    picture.w,
    picture.h,
    (Math.round(x * dpr) - picture.ax) / dpr,
    (Math.round(y * dpr) - picture.ay) / dpr,
    picture.w / dpr,
    picture.h / dpr,
  )
  pushHit(x, y + pinGeo.hitY, pinGeo.hitR, -(i + 2))
}

// ---- view changes -------------------------------------------------------------------------

/** The farthest level for this box and map: the game's 6, or out until the whole map fits. */
let farthest: number = GAME_ZOOM.maxLevel
function readFarthest() {
  farthest = farthestLevel(props.map, W, H, unit)
}

function setLevel(next: number, ax = W / 2, ay = H / 2) {
  const to = clampLevel(next, farthest)
  if (to === level) {
    // A level asked for past the end (the − button at the farthest) is put back.
    if (zoomLevel.value !== level) zoomLevel.value = level
    return
  }
  const k0 = kNow()
  level = to
  const c = zoomAround(cx, cy, k0, kNow(), ax, ay, W, H)
  cx = c.cx
  cy = c.cy
  viewMoved = true
  if (zoomLevel.value !== level) zoomLevel.value = level
  dirty()
}

watch(zoomLevel, (next) => {
  if (next !== level) setLevel(next)
})

/** A centre asked for on a map not open yet: `openMap` uses it when that map opens. */
let pending: PendingCentre | null = null

/**
 * Centres the view on game units (x, z), optionally at a zoom level. With
 * the id of a map not shown yet (search across maps), the centre waits
 * until the parent switches to that map. `below`: CSS px a card covers at
 * the canvas's foot (a phone's sheet): the point goes to the middle of the
 * part above it.
 */
function centreOn(x: number, z: number, atLevel?: number, mapId?: string, below = 0) {
  if (mapId != null && mapId !== props.map.id) {
    pending = { mapId, x, z, level: atLevel, below }
    return
  }
  pending = null
  const at = worldToPx(props.map, x, z)
  cx = at.px
  cy = at.py
  glide = null
  viewMoved = true
  // Zooms about the view's centre, so the point stays there; then moved above the card.
  if (atLevel != null) setLevel(atLevel)
  cy += coverShift(below, H, kNow())
  dirty()
}

/**
 * A newly opened map: a pending `centreOn` for it, else the middle of its
 * points; at the parent's zoom level (v-model), which is emitted back only
 * when it really changes (clamped, or the pending centre's level).
 */
function openMap() {
  urlOf = tileUrls(props.map)
  readFarthest()
  const { px, py } = scene.value
  const v = openView(props.map, px, py, zoomLevel.value, pending, farthest)
  const below = pending?.mapId === props.map.id ? (pending.below ?? 0) : 0
  pending = null
  cx = v.cx
  cy = v.cy
  level = v.level
  cy += coverShift(below, H, kNow())
  glide = null
  shownGroup = undefined
  if (zoomLevel.value !== level) zoomLevel.value = level
  viewMoved = true
  preloadCoarse()
  dirty()
}

/** The coarse levels first: the fallback under everything. Only with the map's own index. */
function preloadCoarse() {
  if (!indexReady()) return
  for (let z = 0; z <= Math.min(2, props.map.maxZoom); z++) {
    const n = 2 ** z
    for (let c = 0; c < n; c++) {
      for (let r = 0; r < n; r++) {
        if (props.index.has(z, c, r)) image(urlOf(z, c, r), true)
      }
    }
  }
}

watch(
  () => props.map.id,
  () => openMap(),
)
// The matching index often arrives after the map: preload then.
watch(
  () => props.index,
  () => {
    preloadCoarse()
    dirty()
  },
)
watch(
  () => [
    props.points,
    props.states,
    props.groups,
    props.floors,
    props.floorShapes,
    props.floor,
    props.kinds,
    props.lines,
    props.regionLabels,
    props.areaLabels,
    props.markers,
    props.markerKinds,
    props.markerFound,
  ],
  () => dirty(),
)
watch(
  () => props.selected,
  () => {
    readAccent()
    dirty()
  },
)

function readAccent() {
  const el = canvasRef.value
  if (!el) return
  const value = getComputedStyle(el).getPropertyValue('--color-accent').trim()
  if (value) accent = value
}

// ---- size -----------------------------------------------------------------------------------

function resize() {
  const el = box.value
  const c = canvasRef.value
  if (!el || !c) return
  W = el.clientWidth
  H = el.clientHeight
  dpr = window.devicePixelRatio || 1
  unit = screenUnit(W, H)
  c.width = Math.round(W * dpr)
  c.height = Math.round(H * dpr)
  readFarthest()
  // A smaller box can't go out as far: the level follows.
  if (level > farthest) setLevel(farthest)
  dirty()
}
useResizeObserver(box, resize)

/** A pixel ratio change alone (browser zoom, another screen) resizes no box: listen for it. */
let dprQuery: MediaQueryList | null = null
function watchDpr() {
  dprQuery?.removeEventListener('change', onDprChange)
  dprQuery =
    typeof matchMedia === 'function'
      ? matchMedia(`(resolution: ${window.devicePixelRatio || 1}dppx)`)
      : null
  dprQuery?.addEventListener('change', onDprChange)
}
function onDprChange() {
  resize()
  watchDpr()
}

/** The accent follows the theme. */
let themeWatch: MutationObserver | null = null

// ---- input ----------------------------------------------------------------------------------

const pointers = new Map<number, { x: number; y: number }>()
let moved = 0
let pinch: { d: number; level: number } | null = null
const trail: { x: number; y: number; t: number }[] = []
let wheelRest = 0
const dragging = shallowRef(false)
const hot = shallowRef(false)

function local(e: { clientX: number; clientY: number }) {
  const b = canvasRef.value!.getBoundingClientRect()
  return { x: e.clientX - b.left, y: e.clientY - b.top }
}

/** Long press on an area name (touch) = right-click; the browser's menu after it is that press's. */
const press = new SecondaryPress()
let pressTimer: ReturnType<typeof setTimeout> | undefined
function stopPress() {
  clearTimeout(pressTimer)
  pressTimer = undefined
}

function onContextMenu(e: MouseEvent) {
  const p = local(e)
  const label = labelAt(p.x, p.y)
  if (!label) return
  e.preventDefault()
  stopPress()
  if (press.menu()) emit('area-filter', label)
}

/** The id of the point or pin under a spot (a pin's public id), or null. */
function hitAt(x: number, y: number, touch: boolean): number | null {
  const i = nearestHit(hitX, hitY, hitR, hitI, hitN, x, y, touch ? MIN_HIT.touch : MIN_HIT.mouse)
  if (i >= 0) return scene.value.list[i]?.id ?? null
  if (i <= -2) {
    const n = markerScene.value?.n[-i - 2]
    return n === undefined ? null : markerId(n)
  }
  return null
}

function onWheel(e: WheelEvent) {
  e.preventDefault()
  const step = wheelNotches(wheelRest, e.deltaY, e.deltaMode)
  wheelRest = step.rest
  if (!step.notches) return
  const at = ANCHOR_AT_CURSOR ? local(e) : { x: W / 2, y: H / 2 }
  setLevel(stepLevel(level, step.notches * GAME_ZOOM.wheelLevelPerNotch), at.x, at.y)
}

/** This gesture has had two pointers down at once: it never selects. */
let multi = false

function onPointerDown(e: PointerEvent) {
  // Only the primary button (a touch or pen contact is 0 too).
  if (e.button !== 0) return
  canvasRef.value!.setPointerCapture(e.pointerId)
  if (!pointers.size) multi = false
  pointers.set(e.pointerId, local(e))
  if (pointers.size >= 2) multi = true
  moved = 0
  glide = null
  trail.length = 0
  if (pointers.size === 2) {
    const [a, b] = [...pointers.values()] as [{ x: number; y: number }, { x: number; y: number }]
    pinch = { d: Math.hypot(a.x - b.x, a.y - b.y) || 1, level }
  }
  stopPress()
  const p = local(e)
  const label = pointers.size === 1 ? labelAt(p.x, p.y) : null
  if (label && press.down(p.x, p.y, e.pointerType)) {
    pressTimer = setTimeout(() => {
      pressTimer = undefined
      if (press.timeout()) emit('area-filter', label)
    }, LONG_PRESS_MS)
  } else press.up()
  dragging.value = true
}

function onPointerMove(e: PointerEvent) {
  const p = local(e)
  const last = pointers.get(e.pointerId)
  if (!last) {
    if (e.pointerType === 'mouse')
      hot.value = !!labelAt(p.x, p.y) || hitAt(p.x, p.y, false) !== null
    return
  }
  pointers.set(e.pointerId, p)
  if (press.move(p.x, p.y) || pointers.size > 1) {
    press.up()
    stopPress()
  }
  if (pinch && pointers.size === 2) {
    const [a, b] = [...pointers.values()] as [{ x: number; y: number }, { x: number; y: number }]
    // level = 2 / scale: the fingers' spread scales the map.
    setLevel((pinch.level * pinch.d) / (Math.hypot(a.x - b.x, a.y - b.y) || 1))
    moved += 10
    return
  }
  const k = kNow()
  cx -= (p.x - last.x) / k
  cy -= (p.y - last.y) / k
  moved += Math.abs(p.x - last.x) + Math.abs(p.y - last.y)
  trail.push({ x: p.x, y: p.y, t: performance.now() })
  if (trail.length > 8) trail.shift()
  viewMoved = true
  dirty()
}

function onPointerUp(e: PointerEvent) {
  if (!pointers.has(e.pointerId)) return
  const p = local(e)
  pointers.delete(e.pointerId)
  if (pointers.size < 2) pinch = null
  if (!pointers.size) dragging.value = false
  press.up()
  stopPress()
  // A long press already filtered: its release is not a click.
  const clicked = press.click()
  if (clicked && e.type === 'pointerup' && moved < 4 && !pointers.size && !multi) {
    const label = labelAt(p.x, p.y)
    if (label) emit('area-pick', label)
    else emit('select', hitAt(p.x, p.y, e.pointerType !== 'mouse'))
  }
  // Let go while moving: glide on at the drag's speed over its last ~60 ms (CSS px per second).
  const now = performance.now()
  const recent = trail.filter((s) => now - s.t < 60)
  if (!pointers.size && recent.length >= 2 && now - recent[recent.length - 1]!.t < 40) {
    const a = recent[0]!
    const b = recent[recent.length - 1]!
    const dt = (b.t - a.t) / 1000
    if (dt > 0) {
      glide = { vx: (b.x - a.x) / dt, vy: (b.y - a.y) / dt }
      lastT = now
    }
  }
  dirty()
}

function onKey(e: KeyboardEvent) {
  if (e.altKey || e.ctrlKey || e.metaKey) return
  const k = kNow()
  const dx = (W * KEY_PAN) / k
  const dy = (H * KEY_PAN) / k
  switch (e.key) {
    case 'ArrowLeft':
      cx -= dx
      break
    case 'ArrowRight':
      cx += dx
      break
    case 'ArrowUp':
      cy -= dy
      break
    case 'ArrowDown':
      cy += dy
      break
    case '+':
    case '=':
      setLevel(stepLevel(level, -GAME_ZOOM.buttonLevelStep))
      break
    case '-':
    case '_':
      setLevel(stepLevel(level, GAME_ZOOM.buttonLevelStep))
      break
    default:
      return
  }
  e.preventDefault()
  glide = null
  viewMoved = true
  dirty()
}

onMounted(() => {
  ctx = canvasRef.value!.getContext('2d')
  canvasRef.value!.addEventListener('wheel', onWheel, { passive: false })
  readAccent()
  resize()
  watchDpr()
  themeWatch = new MutationObserver(() => {
    readAccent()
    dirty()
  })
  themeWatch.observe(document.documentElement, {
    attributes: true,
    attributeFilter: ['data-theme'],
  })
  // The start level is the parent's v-model, emitted back only if clamped.
  openMap()
})

onBeforeUnmount(() => {
  cancelAnimationFrame(raf)
  stopPress()
  canvasRef.value?.removeEventListener('wheel', onWheel)
  dprQuery?.removeEventListener('change', onDprChange)
  dprQuery = null
  themeWatch?.disconnect()
  themeWatch = null
  ctx = null
  for (const t of images.values()) {
    t.img.onload = null
    t.img.onerror = null
  }
  images.clear()
  for (const icon of pinIcons.values()) {
    icon.img.onload = null
    icon.img.onerror = null
  }
  pinIcons.clear()
})

defineExpose({ centreOn })
</script>

<template>
  <div ref="box" class="relative h-full w-full overflow-hidden">
    <canvas
      ref="canvas"
      role="img"
      :aria-label="label"
      tabindex="0"
      class="absolute inset-0 block h-full w-full touch-none select-none focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-focus-ring focus-visible:outline-solid"
      :class="dragging ? 'cursor-grabbing' : hot ? 'cursor-pointer' : 'cursor-grab'"
      @pointerdown="onPointerDown"
      @pointermove="onPointerMove"
      @pointerup="onPointerUp"
      @pointercancel="onPointerUp"
      @contextmenu="onContextMenu"
      @keydown="onKey"
    />
    <!-- The border's twinkling stars: drawn with the map, their opacity animated by CSS. -->
    <canvas
      ref="twinkleA"
      aria-hidden="true"
      class="map-twinkle pointer-events-none absolute inset-0 block h-full w-full"
      :style="twinkleStyle[0]"
    />
    <canvas
      ref="twinkleB"
      aria-hidden="true"
      class="map-twinkle pointer-events-none absolute inset-0 block h-full w-full"
      :style="twinkleStyle[1]"
    />
  </div>
</template>

<style scoped>
.map-twinkle {
  opacity: 0.55;
}
@media (prefers-reduced-motion: no-preference) {
  .map-twinkle {
    animation: map-twinkle ease-in-out infinite alternate;
  }
}
@keyframes map-twinkle {
  from {
    opacity: 0.12;
  }
  to {
    opacity: 1;
  }
}
</style>
