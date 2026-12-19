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
 * Track left (T18, edge A + ring 2): the tracked kinds' points not found
 * (`trackKinds`, `trackPointKinds`) are drawn in their own pass at every
 * zoom, past the cap, ringed white and red and a little bigger; those out of
 * the free map (the canvas less the page's floating panels, the elements
 * marked `data-map-obstacle`, measured only when they change) are pinned to
 * its edge in their true direction, the nearest TRACK_EDGE_PINS as pins and
 * the rest in one "+N" chip per corner (`layoutEdge`, map-track.ts). A
 * click on one emits `edge-pick` (the page selects it and calls `flyTo`).
 * The edge's pins are also buttons for the keyboard and screen readers.
 * The selected pin is drawn 1.3x and unfaded; the pin under the mouse grows
 * to 1.3x over HOVER_MS (one short run of frames, none while nothing moves).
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
  PIN_FILL,
  PIN_LIGHT,
  PIN_SHADOW,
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
  UNDERGROUND_BADGE,
  undergroundRadius,
  undergroundSpot,
} from '@/data/map-pins'
import {
  markerBadge,
  pointBadge,
  undergroundMarkers,
  type UndergroundBadge,
} from '@/data/map-marker-view'
import {
  PinAtlas,
  paintUndergroundBadge,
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
  OTHER_FLOOR_ALPHA,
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
import {
  BORDER_LOOK,
  MAX_STARS_PER_CELL,
  STAR_FIELDS,
  EDGE_SHAPE,
  INNER_SHAPE,
  borderSteps,
  edgeStride,
  glowFeature,
  insideRings,
  noiseTile,
  ringChunks,
  starsInCell,
  twinkle,
  zoomPx,
  type BorderFile,
} from '@/data/map-border'
import { loadMapBorder } from '@/data/map-border-data'
import { yieldToMain } from '@/lib/yield'
import {
  EDGE_PIN_SCALE,
  EDGE_SIZES,
  HOVER_SCALE,
  SELECTED_SCALE,
  TRACK_RING,
  TRACK_SCALE,
  edgeLayout,
  edgeScratch,
  freeRect,
  hoverGrowth,
  keepsHover,
  layoutEdge,
  trackedMarkers,
  trackedPoints,
  type Rect,
} from '@/data/map-track'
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
  /**
   * Every floor drawn, the picked one first (map-model.ts `shownFloors`: its
   * group's other floors and its linked groups', drawn dimmer). Absent: the picked one alone.
   */
  shownFloors?: readonly number[]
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
  /** Marker numbers Track left never counts as left (`markerFound` and pins of unknown state); `markerFound` when absent. */
  trackFound?: ReadonlySet<number>
  /** Track left: marker kind ids tracked (their markers not found show at every zoom, ringed, with edge pins). */
  trackKinds?: ReadonlySet<number>
  /** Track left: point kinds tracked (their locked points, the same way). */
  trackPointKinds?: readonly PointKind[]
  /** The edge's words for its buttons: the list, a pin by its public id, a chip by its count and quarter (0 top right, clockwise). */
  trackWords?: {
    list: string
    pin: (id: number) => string
    chip: (n: number, quarter: number) => string
  } | null
}>()

const emit = defineEmits<{
  select: [pointId: number | null]
  'floor-group': [groupId: number | null]
  /** A click, not on a point, while a floor is picked: on another floor drawn dimmer, that floor; beside every floor drawn, the surface (null). */
  'floor-pick': [floorId: number | null]
  view: [change: MapViewChange]
  'area-pick': [label: AreaLabel]
  'area-filter': [label: AreaLabel]
  /** True while more than MARKER_DRAW_CAP pins would draw (the page shows its zoom hint). */
  'markers-capped': [capped: boolean]
  /** An edge pin or chip was picked: the public id of the tracked point to go to (the page selects it and calls `flyTo`). */
  'edge-pick': [pointId: number]
}>()

/** Zoom level, 1 (in) .. 6 (out), and farther while the map doesn't fit yet. */
const zoomLevel = defineModel<number>('zoomLevel', { default: GAME_ZOOM.openLevel })

const box = useTemplateRef<HTMLDivElement>('box')
const canvasRef = useTemplateRef<HTMLCanvasElement>('canvas')

/** The game zooms about the screen centre (measured); true would anchor the wheel at the cursor. */
const ANCHOR_AT_CURSOR = false
/** Points off the picked floor (design E); a tracked one (Track left) dims less. */
const OFF_FLOOR_ALPHA = 0.4
const TRACK_OFF_FLOOR_ALPHA = 0.75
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
/** The floors drawn, the picked one first (`shownFloors`). */
const shown = computed(() => (props.floor == null ? [] : (props.shownFloors ?? [props.floor])))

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
  if (flight && !pointers.size) {
    const t = Math.min(1, (now - flight.t0) / FLY_MS)
    // Ease in and out.
    const e = t < 0.5 ? 4 * t * t * t : 1 - (-2 * t + 2) ** 3 / 2
    cx = flight.x0 + (flight.x1 - flight.x0) * e
    cy = flight.y0 + (flight.y1 - flight.y0) * e
    if (t >= 1) flight = null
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
  // Not while flying to an edge pick: the groups passed over would drop the floor it picked.
  if (group !== shownGroup && !flight) {
    shownGroup = group
    emit('floor-group', group)
  }
  const t0 = import.meta.env.DEV ? performance.now() : 0
  draw()
  if (import.meta.env.DEV) {
    // The marker harness (dev/map-markers/) reads the draw times here.
    ;(globalThis as { __mapDrawMs?: number[] }).__mapDrawMs?.push(performance.now() - t0)
  }
  if (viewMoved && !glide && !flight && !pointers.size) {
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
  if (props.floor != null) drawFloors(g, k, sx, sy)
  drawBorder(g, k)
  if (props.lines?.length) drawLines(g, props.lines, sx, sy)
  const selectedPoint = drawPoints(g, sx, sy)
  const selectedPin = drawMarkers(g, k)
  drawTracked(g, k, sx, sy)
  if (selectedPoint >= 0) drawSelectedPoint(g, selectedPoint, sx, sy)
  labelN = 0
  if (props.areaLabels?.length && areaLabelsShownAt(level, farthest)) {
    drawRegionLabels(g, props.areaLabels, sx, sy, AREA_LABEL_SIZES)
  } else if (props.regionLabels?.length && regionLabelsShownAt(level, farthest)) {
    drawRegionLabels(g, props.regionLabels, sx, sy, REGION_LABEL_SIZES)
  }
  // The selected pin above everything, then the one under the mouse, then the edge.
  if (selectedPin >= 0) {
    pinAlpha = Number.NaN
    drawPin(g, markerScene.value!, selectedPin, k, true)
  }
  drawHovered(g, k, sx, sy)
  const t0 = import.meta.env.DEV ? performance.now() : 0
  drawEdge(g)
  if (import.meta.env.DEV) {
    // The perf scripts read the edge's times here (projection is in drawTracked's).
    ;(globalThis as { __mapEdgeMs?: number[] }).__mapEdgeMs?.push(performance.now() - t0)
  }
  g.globalAlpha = 1
  prune()
}

// ---- the border (design A, after the game's own edge: dark starry outside, a brushed bright line with a patchy glow, a pale inner line) ----

/** The rings kept at every `stride`-th point (`edgeStride`): their paths, one per stride. */
const EDGE_STRIDES = [1, 2, 4, 8, 16, 32] as const
const strideIndex = (stride: number) =>
  EDGE_STRIDES.indexOf(stride as (typeof EDGE_STRIDES)[number])

/** A map's border in its picture px, built once per loaded file. Every `Path2D[]` holds one path per EDGE_STRIDES. */
interface BuiltBorder {
  /** The big rectangle plus the brushed edge, filled even-odd: everything outside. */
  outside: Path2D[]
  /** The brushed edge alone, closed: the line's middle (stroked whole: built once, it costs far less than tracing the part in view every frame). */
  middle: Path2D[]
  /** The line's body: its outer and inner strands (`edgeStrands`) as two closed rings, filled even-odd (the band between). */
  band: Path2D[]
  /** The pale inner line (none when the file has no inner rings). */
  innerLine: Path2D[] | null
  /** The brushed edge rings' chunks' boxes (`ringChunks`): whether the edge is near the view. */
  chunks: Float64Array[]
  /** The file's own edge rings (far fewer points: whether the view's centre is on the map). */
  raw: Float64Array[]
}
const borders = new Map<string, BuiltBorder>()
/** The map whose border was last asked for (asked once its first tiles are). */
let borderAsked: string | null = null

/**
 * Points `from` to `to` (in steps of `stride`, wrapping) of a ring as quadratic
 * curves through the midpoints between them: smooth however near the view is.
 */
function traceStretch(p: Path2D, r: Float64Array, stride: number, from: number, to: number) {
  const n = Math.ceil(r.length / 2 / stride)
  const at = (i: number) => (((i % n) + n) % n) * stride * 2
  let a = at(from - 1)
  let b = at(from)
  p.moveTo((r[a]! + r[b]!) / 2, (r[a + 1]! + r[b + 1]!) / 2)
  for (let i = from; i <= to; i++) {
    a = at(i)
    b = at(i + 1)
    p.quadraticCurveTo(r[a]!, r[a + 1]!, (r[a]! + r[b]!) / 2, (r[a + 1]! + r[b + 1]!) / 2)
  }
}

/** Closed rings as one path at `stride`. */
function ringsPath(rings: readonly Float64Array[], stride: number): Path2D {
  const path = new Path2D()
  for (const r of rings) {
    traceStretch(path, r, stride, 0, Math.ceil(r.length / 2 / stride) - 1)
    path.closePath()
  }
  return path
}

/** The file's border built in steps, one per task (`borderSteps`, then the paths a stride at a time), then drawn. */
async function buildBorder(map: MapInfo, file: BorderFile) {
  const t0 = performance.now()
  const steps = borderSteps(map, file)
  let step = steps.next()
  while (!step.done) {
    await yieldToMain()
    step = steps.next()
  }
  const geo = step.value
  const middles = geo.strands.map((s) => s.middle)
  const built: BuiltBorder = {
    outside: [],
    middle: [],
    band: [],
    innerLine: geo.inner.length ? [] : null,
    chunks: middles.map(ringChunks),
    raw: geo.edge,
  }
  for (const stride of EDGE_STRIDES) {
    await yieldToMain()
    const middle = ringsPath(middles, stride)
    built.middle.push(middle)
    const outside = new Path2D()
    outside.rect(geo.rect.x, geo.rect.y, geo.rect.w, geo.rect.h)
    outside.addPath(middle)
    built.outside.push(outside)
    built.band.push(
      ringsPath(
        geo.strands.flatMap((s) => [s.outer, s.inner]),
        stride,
      ),
    )
    built.innerLine?.push(ringsPath(geo.inner, stride))
  }
  if (import.meta.env.DEV) {
    // The perf scripts read the build's time here (its tasks' sum, yields included).
    ;(globalThis as { __mapBorderBuildMs?: number }).__mapBorderBuildMs = performance.now() - t0
  }
  if (borders.has(map.id)) return
  borders.set(map.id, built)
  dirty()
}

function askBorder(map: MapInfo) {
  borderAsked = map.id
  if (borders.has(map.id)) return
  void loadMapBorder(map.id).then((file) => {
    if (!file || borders.has(map.id)) return
    return buildBorder(map, file)
  })
}

/** Whether the stars may twinkle: off under reduced motion. */
let motionQuery: MediaQueryList | null = null
const motion = () => !motionQuery?.matches

/** Whether any chunk of the brushed edge (`ringChunks`) touches the box (picture px). */
function edgeNear(b: BuiltBorder, x0: number, y0: number, x1: number, y1: number): boolean {
  for (const box of b.chunks) {
    for (let c = 0; c < box.length; c += 4) {
      if (box[c + 2]! >= x0 && box[c]! <= x1 && box[c + 3]! >= y0 && box[c + 1]! <= y1) return true
    }
  }
  return false
}

/** A noise picture (`noiseTile`) in `rgb`, its alpha from `low` to `high` (0-1), as a repeating pattern on `g`; null where canvases can't. */
function noisePattern(
  g: CanvasRenderingContext2D,
  size: number,
  cells: number,
  seed: number,
  rgb: readonly number[],
  low: number,
  high: number,
): CanvasPattern | null {
  const alpha = noiseTile(size, cells, seed)
  const tile = document.createElement('canvas')
  tile.width = tile.height = size
  const t = tile.getContext('2d')
  if (!t) return null
  const pixels = t.createImageData(size, size)
  for (let i = 0; i < alpha.length; i++) {
    pixels.data[i * 4] = rgb[0]!
    pixels.data[i * 4 + 1] = rgb[1]!
    pixels.data[i * 4 + 2] = rgb[2]!
    pixels.data[i * 4 + 3] = Math.round(255 * (low + ((high - low) * alpha[i]!) / 255))
  }
  t.putImageData(pixels, 0, 0)
  return g.createPattern(tile, 'repeat')
}

/** The glow's paint: the glow colour with a noise in its alpha, fixed to the map, made once. */
let glowPattern: CanvasPattern | null = null
let glowTried = false
const glowMatrix = typeof DOMMatrix === 'function' ? new DOMMatrix() : null
function glowPaint(g: CanvasRenderingContext2D): CanvasPattern | null {
  if (!glowTried) {
    glowTried = true
    const { size, cells, color, low } = BORDER_LOOK.glow
    glowPattern = noisePattern(g, size, cells, 0x7f4a7c15, color, low, 1)
  }
  return glowPattern
}
const GLOW_FLAT = `rgb(${BORDER_LOOK.glow.color.join(', ')})`

/** Whether canvases blur what they draw (`ctx.filter`); without it the glow is a few stacked strokes. */
const CAN_BLUR =
  typeof CanvasRenderingContext2D === 'function' && 'filter' in CanvasRenderingContext2D.prototype
/** `blur(<n>px)` strings by half px, made once each. */
const blurs = new Map<number, string>()
function blurOf(px: number): string {
  const key = Math.max(0.5, Math.round(px * 2) / 2)
  let found = blurs.get(key)
  if (!found) blurs.set(key, (found = `blur(${key}px)`))
  return found
}

/**
 * One stroke of the glow along `edge` (the transform is the view's at `k`):
 * `half` CSS px each side, blurred by `soft` CSS px, at `alpha`. Without
 * canvas blur, four strokes out to `half + soft`, each fainter.
 */
function glowStroke(
  g: CanvasRenderingContext2D,
  edge: Path2D,
  k: number,
  half: number,
  soft: number,
  alpha: number,
) {
  if (CAN_BLUR) {
    g.filter = blurOf(soft * dpr)
    g.globalAlpha = alpha
    g.lineWidth = (2 * half) / k
    g.stroke(edge)
    g.filter = 'none'
    return
  }
  for (let i = 1; i <= 4; i++) {
    g.globalAlpha = alpha * 0.3
    g.lineWidth = (2 * (half + (soft * (i - 1)) / 3)) / k
    g.stroke(edge)
  }
}

/**
 * Over the tiles and floor pictures, under everything else: the outside cut
 * out of this canvas (nothing of the tiles shows past the edge; the stars'
 * canvases under it and the dark behind both show there), then the glow (a
 * blurred stroke laid behind what is left, so it lands only in the cut-away
 * outside: the map keeps its colours up to the line), the pale inner line, and
 * the brushed line on top: the band between its two strands and its middle
 * stroked (so it is never thinner than the line's width), one opaque colour,
 * under the names and pins drawn after. The map itself is not shaded. Only
 * drawn while the edge is near the view, with fewer points far out
 * (`edgeStride`).
 */
function drawBorder(g: CanvasRenderingContext2D, k: number) {
  const b =
    import.meta.env.DEV && (globalThis as { __mapNoBorder?: boolean }).__mapNoBorder
      ? undefined
      : borders.get(props.map.id)
  if (!b) {
    clearStars()
    return
  }
  const e = W / 2 - cx * k
  const f = H / 2 - cy * k
  const perUnit = props.map.ppu * k
  const reach = zoomPx(BORDER_LOOK.glow, perUnit)
  const lineWidth = zoomPx(BORDER_LOOK.line, perUnit)
  const { wide, soft } = BORDER_LOOK.glow
  // The view in picture px, grown by what a stroke can reach, and by the inner line's distance from the edge.
  const grow = (reach * (wide + 2 * soft) + lineWidth * 3 + 2) / k + INNER_REACH * props.map.ppu
  const near = edgeNear(b, -e / k - grow, -f / k - grow, (W - e) / k + grow, (H - f) / k + grow)
  const stride = strideIndex(edgeStride(perUnit, BORDER_LOOK.line.gap))
  g.setTransform(dpr * k, 0, 0, dpr * k, dpr * e, dpr * f)
  g.globalAlpha = 1
  g.globalCompositeOperation = 'destination-out'
  g.fillStyle = '#000'
  g.fill(b.outside[stride]!, 'evenodd')
  g.globalCompositeOperation = 'source-over'
  if (near) {
    g.lineJoin = 'round'
    g.lineCap = 'round'
    const glow = BORDER_LOOK.glow
    const pattern = glowPaint(g)
    if (pattern && glowMatrix) {
      // Texture px → picture px: one lattice cell is `glowFeature` game units.
      const c = (glow.cells * glowFeature(reach / perUnit) * props.map.ppu) / glow.size
      glowMatrix.a = Math.cos(glow.turn) * c
      glowMatrix.b = Math.sin(glow.turn) * c
      glowMatrix.c = -Math.sin(glow.turn) * c
      glowMatrix.d = Math.cos(glow.turn) * c
      // The patches flow along the texture's own turn (picture px), still under reduced motion.
      const flow = motion()
        ? (performance.now() / 1000) * BORDER_LOOK.motion.flow * props.map.ppu
        : 0
      const period = glow.size * c
      glowMatrix.e = (flow * Math.cos(glow.turn)) % period
      glowMatrix.f = (flow * Math.sin(glow.turn)) % period
      pattern.setTransform(glowMatrix)
    }
    g.strokeStyle = pattern ?? GLOW_FLAT
    const glowEdge = b.middle[strideIndex(edgeStride(perUnit, glow.gap))]!
    // Behind what is left of the map: only in the cut-away outside.
    g.globalCompositeOperation = 'destination-over'
    glowStroke(g, glowEdge, k, reach * glow.wide, reach * glow.soft, glow.alpha)
    g.globalCompositeOperation = 'source-over'
    if (b.innerLine) {
      const inner = BORDER_LOOK.inner
      const width = zoomPx(inner, perUnit)
      const path = b.innerLine[strideIndex(edgeStride(perUnit, inner.gap, INNER_SHAPE.spacing))]!
      g.strokeStyle = inner.color
      if (width < INNER_SOFT_FROM) {
        // Too thin for a soft edge to show: one stroke at the strokes' middle strength.
        g.globalAlpha = INNER_THIN_ALPHA
        g.lineWidth = width / k
        g.stroke(path)
      } else {
        for (const [share, alpha] of inner.strokes) {
          g.globalAlpha = alpha
          g.lineWidth = (width * share) / k
          g.stroke(path)
        }
      }
    }
    g.globalAlpha = 1
    g.fillStyle = BORDER_LOOK.line.color
    // The strands lie at most this far off the middle: under half a px they add nothing to see.
    if (EDGE_SHAPE.outer.units * perUnit >= 0.5) g.fill(b.band[stride]!, 'evenodd')
    g.strokeStyle = BORDER_LOOK.line.color
    g.lineWidth = lineWidth / k
    g.stroke(b.middle[stride]!)
    if (motion()) {
      // Lights running along the line.
      const light = BORDER_LOOK.motion.light
      // In picture px, never under the look's CSS px minimums (far out the lights would vanish).
      const dash = Math.max(light.dash * perUnit, light.minDash) / k
      const gap = Math.max(light.gap * perUnit, light.minGap) / k
      const speed = Math.max(light.speed * perUnit, light.minSpeed) / k
      g.setLineDash([dash, gap])
      g.lineDashOffset = -(((performance.now() / 1000) * speed) % (dash + gap))
      g.strokeStyle = light.color
      g.globalAlpha = light.alpha
      g.lineWidth = Math.max(lineWidth * light.width, light.minWidth) / k
      g.stroke(b.middle[stride]!)
      g.setLineDash([])
      g.lineDashOffset = 0
      g.globalAlpha = 1
    }
    g.lineJoin = 'miter'
    g.lineCap = 'butt'
  }
  g.setTransform(dpr, 0, 0, dpr, 0, 0)
  edgeInView = near
  outsideInView = near || !insideRings(b.raw, cx, cy)
  skyAfterDraw()
}

/** The inner line is drawn with its soft strokes from this many CSS px wide; thinner, one stroke at this alpha. */
const INNER_SOFT_FROM = 3
const INNER_THIN_ALPHA = 0.26

/** How far inside the edge the inner line can be (game units; the files put it about 105-126 in). */
const INNER_REACH = 160

// The stars: two canvases under the map's (which is cut away outside the
// edge), on the dark of the box behind them, so they show only outside: the
// large soft clouds and the steady stars on one, painted when laid out
// (`paintNebula`), and the twinkling ones on the
// other, repainted on every tick. Laid out from `starsInCell` for the sky's
// cells in view plus a margin, and moved by a CSS translate as the sky
// follows the pans (`parallax`), laid out again only when it has moved past
// the margin. One loop of animation frames repaints the twinkling ones (and
// only them: the map is never redrawn on a timer) only while the outside is
// in view, the tab is visible and motion is allowed; under reduced motion
// they are painted once per layout, steady.

const starsRef = useTemplateRef<HTMLCanvasElement>('stars')
const starsStillRef = useTemplateRef<HTMLCanvasElement>('starsStill')
/** The box holding both, moved as one with the sky. */
const skyRef = useTemplateRef<HTMLDivElement>('sky')
/** The stars' canvases reach this far (CSS px) past the view on every side. */
const STAR_MARGIN = 64
/** Stars that dim by at least this share twinkle (on the repainted canvas); the rest stay on the still one. */
const TWINKLE_DEPTH = 0.3
/** Whether anything outside the edge was in view at the last draw. */
let outsideInView = false
/** Whether the edge itself was near the view at the last draw (its motion redraws the map canvas). */
let edgeInView = false
let lastEdgeT = 0
let lastDriftT = 0
/** The map and size the stars were laid out for, and the sky's shift then. */
let skyMap = ''
let skyW = 0
let skyH = 0
let skyDpr = 0
let laidX = 0
let laidY = 0
/** The view the sky's shift was last moved for. */
let skyCx = 0
let skyCy = 0
/** The sky's shift (CSS px): `parallax` of every pan since the map opened. */
let skyX = 0
let skyY = 0
let starsDrawn = false
let starRaf = 0
let lastStarT = Number.NEGATIVE_INFINITY
const starBuf = new Float64Array(STAR_FIELDS * MAX_STARS_PER_CELL)
/**
 * The laid-out stars, in the canvases' CSS px: x, y, radius and
 * `starsInCell`'s twinkle numbers. The twinkling ones are at 0..twinkleN-1,
 * the steady ones at stillFrom..starCap-1.
 */
let starCap = 0
let twinkleN = 0
let stillFrom = 0
let starX = new Float64Array(0)
let starY = new Float64Array(0)
let starR = new Float64Array(0)
let starB = new Float64Array(0)
let starP = new Float64Array(0)
let starPh = new Float64Array(0)
let starD = new Float64Array(0)
let starLevel = new Uint8Array(0)
/** Stars sorted by brightness step (`paintStars`), and where each step starts. */
let starOrder = new Int32Array(0)
/** Brightness is painted in this many steps, one filled path each (a draw call per star costs far more). */
const STAR_LEVELS = 20
const levelStart = new Int32Array(STAR_LEVELS + 2)

function clearStars() {
  outsideInView = false
  edgeInView = false
  skyMap = ''
  twinkleN = 0
  stillFrom = starCap
  if (!starsDrawn) return
  for (const c of [starsRef.value, starsStillRef.value]) {
    c?.getContext('2d')?.clearRect(0, 0, c.width, c.height)
  }
  starsDrawn = false
}

/** After the map's border is drawn: follow the pan with the sky, lay it out again when needed, keep the loop going. */
function skyAfterDraw() {
  const c = starsRef.value
  const still = starsStillRef.value
  const sky = skyRef.value
  if (!c || !still || !sky) return
  const sameMap = skyMap === props.map.id
  if (sameMap) {
    const k = kNow()
    skyX += (skyCx - cx) * k * BORDER_LOOK.stars.parallax
    skyY += (skyCy - cy) * k * BORDER_LOOK.stars.parallax
  } else {
    skyX = skyY = 0
  }
  skyCx = cx
  skyCy = cy
  settleSky(c, still, sky, sameMap)
  kickStars()
}

/** Lays the sky out again when its shift left the margin (or the map or size changed), else moves it by CSS. */
function settleSky(
  c: HTMLCanvasElement,
  still: HTMLCanvasElement,
  sky: HTMLDivElement,
  sameMap: boolean,
) {
  const dx = skyX - laidX
  const dy = skyY - laidY
  if (
    !sameMap ||
    W !== skyW ||
    H !== skyH ||
    dpr !== skyDpr ||
    Math.abs(dx) > STAR_MARGIN / 2 ||
    Math.abs(dy) > STAR_MARGIN / 2
  ) {
    skyMap = props.map.id
    skyW = W
    skyH = H
    skyDpr = dpr
    laidX = skyX
    laidY = skyY
    sky.style.left = sky.style.top = `${-STAR_MARGIN}px`
    sky.style.width = `${W + 2 * STAR_MARGIN}px`
    sky.style.height = `${H + 2 * STAR_MARGIN}px`
    layoutStars(c)
    layoutStars(still)
    placeStars()
    lastStarT = performance.now()
    paintStars(still, stillFrom, starCap, null, true)
    paintStars(c, 0, twinkleN, motion() ? lastStarT / 1000 : null)
    starsDrawn = true
    sky.style.transform = ''
  } else if (dx || dy) {
    sky.style.transform = `translate(${dx}px, ${dy}px)`
  }
}

/** A stars' canvas as big as the view plus STAR_MARGIN on every side, sized here. */
function layoutStars(c: HTMLCanvasElement) {
  const cw = W + 2 * STAR_MARGIN
  const ch = H + 2 * STAR_MARGIN
  c.style.width = `${cw}px`
  c.style.height = `${ch}px`
  const w = Math.round(cw * dpr)
  const h = Math.round(ch * dpr)
  if (c.width !== w || c.height !== h) {
    c.width = w
    c.height = h
  }
}

/** The stars of the sky's cells over the canvases: twinkling ones from the front, steady ones from the back. */
function placeStars() {
  const cw = W + 2 * STAR_MARGIN
  const ch = H + 2 * STAR_MARGIN
  // Canvas x = sky x + laidX + STAR_MARGIN.
  const ox = laidX + STAR_MARGIN
  const oy = laidY + STAR_MARGIN
  const { cell } = BORDER_LOOK.stars
  const gx0 = Math.floor(-ox / cell)
  const gx1 = Math.floor((cw - ox) / cell)
  const gy0 = Math.floor(-oy / cell)
  const gy1 = Math.floor((ch - oy) / cell)
  const most = (gx1 - gx0 + 1) * (gy1 - gy0 + 1) * MAX_STARS_PER_CELL
  if (starCap < most) {
    starCap = most
    starX = new Float64Array(most)
    starY = new Float64Array(most)
    starR = new Float64Array(most)
    starB = new Float64Array(most)
    starP = new Float64Array(most)
    starPh = new Float64Array(most)
    starD = new Float64Array(most)
    starLevel = new Uint8Array(most)
    starOrder = new Int32Array(most)
  }
  twinkleN = 0
  stillFrom = starCap
  for (let gy = gy0; gy <= gy1; gy++) {
    for (let gx = gx0; gx <= gx1; gx++) {
      const count = starsInCell(gx, gy, cell, starBuf)
      for (let i = 0; i < count; i++) {
        const o = i * STAR_FIELDS
        const x = gx * cell + starBuf[o]! + ox
        const y = gy * cell + starBuf[o + 1]! + oy
        if (x < 0 || y < 0 || x >= cw || y >= ch) continue
        const at = starBuf[o + 6]! >= TWINKLE_DEPTH ? twinkleN++ : --stillFrom
        starX[at] = x
        starY[at] = y
        starR[at] = starBuf[o + 2]!
        starB[at] = starBuf[o + 3]!
        starP[at] = starBuf[o + 4]!
        starPh[at] = starBuf[o + 5]!
        starD[at] = starBuf[o + 6]!
      }
    }
  }
}

/**
 * Stars `from` to `to - 1` on canvas `c` at `t` seconds (null: steady, for
 * reduced motion and the still canvas), one filled path per brightness step;
 * the small ones are squares of the same area (far cheaper than arcs, the
 * same at that size).
 */
function paintStars(
  c: HTMLCanvasElement,
  from: number,
  to: number,
  t: number | null,
  clouds = false,
) {
  const s = c.getContext('2d')
  if (!s) return
  s.setTransform(1, 0, 0, 1, 0, 0)
  s.clearRect(0, 0, c.width, c.height)
  if (clouds) paintNebula(s, c.width, c.height)
  if (to <= from) return
  levelStart.fill(0)
  for (let i = from; i < to; i++) {
    const v =
      t === null
        ? starB[i]! * (1 - starD[i]! * 0.5)
        : twinkle(starB[i]!, starP[i]!, starPh[i]!, starD[i]!, t)
    const level = Math.min(STAR_LEVELS, Math.max(1, Math.round(v * STAR_LEVELS)))
    starLevel[i] = level
    levelStart[level + 1]!++
  }
  for (let level = 1; level <= STAR_LEVELS; level++) levelStart[level + 1]! += levelStart[level]!
  // levelStart[level] is now where that step's stars begin in starOrder; fill, moving each start on.
  for (let i = from; i < to; i++) starOrder[levelStart[starLevel[i]!]!++] = i
  s.setTransform(dpr, 0, 0, dpr, 0, 0)
  s.fillStyle = BORDER_LOOK.stars.color
  let at = 0
  for (let level = 1; level <= STAR_LEVELS; level++) {
    const end = levelStart[level]!
    if (end === at) continue
    s.beginPath()
    for (; at < end; at++) {
      const i = starOrder[at]!
      const x = starX[i]!
      const y = starY[i]!
      const r = starR[i]!
      if (r < 1.05) {
        const half = r * 0.886
        s.rect(x - half, y - half, 2 * half, 2 * half)
      } else {
        s.moveTo(x + r, y)
        s.arc(x, y, r, 0, 2 * Math.PI)
      }
    }
    s.globalAlpha = level / STAR_LEVELS
    s.fill()
  }
  s.globalAlpha = 1
}

/** The clouds' paints (`nebula` layers), made once on the still stars' canvas. */
let nebulaPatterns: (CanvasPattern | null)[] | null = null
const nebulaMatrix = typeof DOMMatrix === 'function' ? new DOMMatrix() : null

/**
 * The large soft clouds of the outside, under the steady stars, painted with
 * them (once per layout, never on a tick): each `nebula` layer a noise
 * picture filling the canvas, fixed to the sky (it follows the parallax like
 * the stars). Two layers of other sizes and turns, so no repeat shows.
 */
function paintNebula(s: CanvasRenderingContext2D, w: number, h: number) {
  const { size, cells, color, layers } = BORDER_LOOK.nebula
  nebulaPatterns ??= layers.map((_, i) =>
    noisePattern(s, size, cells, 0x2545f491 + i * 0x9e37, color, 0, 1),
  )
  // Canvas px of sky point 0: the stars' `ox`, `oy` (placeStars) in device px.
  const ox = (laidX + STAR_MARGIN) * dpr
  const oy = (laidY + STAR_MARGIN) * dpr
  layers.forEach(([cellPx, turn, alpha], i) => {
    const pattern = nebulaPatterns![i]
    if (!pattern || !nebulaMatrix) return
    const c = (cellPx * cells * dpr) / size
    nebulaMatrix.a = Math.cos(turn) * c
    nebulaMatrix.b = Math.sin(turn) * c
    nebulaMatrix.c = -Math.sin(turn) * c
    nebulaMatrix.d = Math.cos(turn) * c
    nebulaMatrix.e = ox
    nebulaMatrix.f = oy
    pattern.setTransform(nebulaMatrix)
    s.globalAlpha = alpha
    s.fillStyle = pattern
    s.fillRect(0, 0, w, h)
  })
  s.globalAlpha = 1
}

/** Starts the animation loop when it may run: outside in view, tab visible, motion allowed. */
function kickStars() {
  if (starRaf || !outsideInView || !motion() || document.hidden || !ctx) return
  starRaf = requestAnimationFrame(starTick)
}

function starTick(now: number) {
  starRaf = 0
  if (!outsideInView || !motion() || document.hidden || !ctx || !borders.has(props.map.id)) return
  const c = starsRef.value
  const still = starsStillRef.value
  const sky = skyRef.value
  // The sky's own slow move, every frame (a CSS shift; a new layout once it leaves the margin).
  const dt = Math.min(0.1, Math.max(0, (now - lastDriftT) / 1000))
  lastDriftT = now
  if (c && still && sky && skyMap === props.map.id) {
    skyX += BORDER_LOOK.stars.drift[0] * dt
    skyY += BORDER_LOOK.stars.drift[1] * dt
    settleSky(c, still, sky, true)
  }
  // The edge's motion is on the map canvas: redraw it while the edge is in view.
  if (edgeInView && now - lastEdgeT >= 1000 / BORDER_LOOK.motion.fps - 2) {
    lastEdgeT = now
    dirty()
  }
  if (c && now - lastStarT >= 1000 / BORDER_LOOK.stars.fps - 2) {
    lastStarT = now
    const t0 = import.meta.env.DEV ? performance.now() : 0
    paintStars(c, 0, twinkleN, now / 1000)
    if (import.meta.env.DEV) {
      // The perf scripts read the stars' tick times here, like `__mapDrawMs`.
      ;(globalThis as { __mapStarMs?: number[] }).__mapStarMs?.push(performance.now() - t0)
    }
  }
  starRaf = requestAnimationFrame(starTick)
}

function onVisibility() {
  if (document.hidden) {
    cancelAnimationFrame(starRaf)
    starRaf = 0
  } else kickStars()
}
function onMotionChange() {
  skyMap = ''
  dirty()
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

/** The surface dimmed, then every shown floor: the others dimmer, farthest level first, the picked one on top. */
function drawFloors(
  g: CanvasRenderingContext2D,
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
  const list = shown.value
  for (let i = list.length - 1; i >= 0; i--) {
    g.globalAlpha = i ? OTHER_FLOOR_ALPHA : 1
    drawFloor(g, list[i]!, k, sx, sy)
  }
  g.globalAlpha = 1
}

function drawFloor(
  g: CanvasRenderingContext2D,
  id: number,
  k: number,
  sx: (px: number) => number,
  sy: (py: number) => number,
) {
  const floor = floorById.value.get(id)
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
  const shape = shapeByFloor.value.get(id)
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

/** Every point but the selected and the tracked ones; returns the selected point's index (drawn after the pins), or -1. */
function drawPoints(
  g: CanvasRenderingContext2D,
  sx: (px: number) => number,
  sy: (py: number) => number,
): number {
  const { list, px, py } = scene.value
  const floor = props.floor
  const tracked = pointTracking.value.mask
  hitN = 0
  frameHover = hover.on && !hover.edge ? (markerNumber(hover.id) ?? -1) : -1
  let selectedAt = -1
  for (let i = 0; i < list.length; i++) {
    const p = list[i]!
    if (p.id === props.selected) {
      selectedAt = i
      continue
    }
    if (tracked?.[i] || hovered(p.id)) continue
    drawPoint(g, p, sx(px[i]!), sy(py[i]!), i, floor)
  }
  g.globalAlpha = 1
  return selectedAt
}

/** The selected point above the pins, 1.3x, ringed in the accent colour. */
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
  const tracked = !!pointTracking.value.mask?.[selectedAt]
  const r = drawPoint(g, p, x, y, selectedAt, props.floor, SELECTED_SCALE, tracked, false)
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
 * One mark, `scale` times its size. Returns the selection ring's radius, or
 * 0 when nothing was drawn (faded out, off screen, or its sprite still
 * loading): only drawn points can be hit. A point whose sprite failed gets
 * a fallback dot. A tracked one (Track left) shows at every zoom, with ring
 * 2 when `ringed`; a `lit` one (hovered) is not dimmed off its floor.
 */
function drawPoint(
  g: CanvasRenderingContext2D,
  p: MapPoint,
  x: number,
  y: number,
  i: number,
  floor: number | null,
  scale = 1,
  tracked = false,
  ringed = tracked,
  lit = false,
): number {
  const alpha = tracked ? 1 : fades[p.kind].alpha
  if (alpha <= 0) return 0
  const size = sizeOf(p.kind)
  const w = size.width * scale
  const h = size.height * scale
  if (x < -w || y < -h || x > W + w || y > H + h) return 0
  const mark = marks[p.kind]
  if (!mark.ok && !mark.bad) return 0
  const locked = props.states.get(p.id) === 'locked'
  const offFloor = !lit && floor != null && p.floor !== floor
  g.globalAlpha = alpha * (offFloor ? (tracked ? TRACK_OFF_FLOOR_ALPHA : OFF_FLOOR_ALPHA) : 1)
  if (ringed) trackRing(g, x, y, (mark.ok ? Math.max(w, h) : Math.min(w, h) * 0.56) * 0.5)
  let hit: number
  let ring: number
  // A point on a floor (T28): the underground badge at the bottom right, bottom left beside a lock.
  const badge = pointBadge(p.floor, floor)
  if (mark.ok) {
    const source = locked ? (mark.grey ?? mark.img) : mark.img
    g.drawImage(source, x - w / 2, y - h / 2, w, h)
    if (locked) drawLock(g, x + w * 0.32, y + h * 0.36, w * 0.29)
    if (badge) {
      const side = locked ? -1 : 1
      drawBadge(g, badge, x + side * w * 0.32, y + h * 0.36, undergroundRadius(Math.min(w, h)))
    }
    hit = Math.max(w, h) / 2
    ring = Math.max(w, h) * 0.62
  } else {
    const r = Math.min(w, h) * 0.28
    drawFallbackDot(g, p.kind, x, y, r, locked)
    if (locked) drawLock(g, x + r, y + r, r * 0.8)
    if (badge) drawBadge(g, badge, x + (locked ? -r : r), y + r, undergroundRadius(r * 2))
    hit = r
    ring = r + 5
  }
  pushHit(x, y, hit, i)
  return ring
}

/** Ring 2 (Track left) around a mark of radius `r`: 3 px red, then 2 px white outside it. */
function trackRing(g: CanvasRenderingContext2D, x: number, y: number, r: number) {
  const red = TRACK_RING.redWidth
  const white = TRACK_RING.whiteWidth
  g.beginPath()
  g.arc(x, y, r + red + white / 2, 0, 2 * Math.PI)
  g.lineWidth = white
  g.strokeStyle = TRACK_RING.white
  g.stroke()
  g.beginPath()
  g.arc(x, y, r + red / 2, 0, 2 * Math.PI)
  g.lineWidth = red
  g.strokeStyle = TRACK_RING.red
  g.stroke()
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

// ---- the underground badge (T28) ------------------------------------------------------------

/** The badge's pictures by state and radius (half px steps), for the pixel ratio and accent they were painted at. */
const badgeSprites = new Map<number, HTMLCanvasElement | null>()
let badgesFor = { dpr: 0, accent: '' }

/**
 * The underground badge centred on (x, y) CSS px, its disc `r` px in
 * radius: one unscaled drawImage on whole device pixels. Each size is
 * painted once (a pin's three sizes, a point's, the hover's few steps).
 */
function drawBadge(
  g: CanvasRenderingContext2D,
  state: UndergroundBadge,
  x: number,
  y: number,
  r: number,
) {
  if (badgesFor.dpr !== dpr || badgesFor.accent !== accent || badgeSprites.size > 48) {
    badgesFor = { dpr, accent }
    badgeSprites.clear()
  }
  const half = Math.round(r * 2) / 2
  const key = half * 4 + (state === 'here' ? 1 : 0)
  let sprite = badgeSprites.get(key)
  if (sprite === undefined) {
    sprite = paintUndergroundBadge(state === 'here' ? accent : UNDERGROUND_BADGE.other, dpr, half)
    badgeSprites.set(key, sprite)
  }
  if (!sprite) return
  const side = sprite.width
  g.drawImage(
    sprite,
    (Math.round(x * dpr) - side / 2) / dpr,
    (Math.round(y * dpr) - side / 2) / dpr,
    side / dpr,
    side / dpr,
  )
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
  tracked = false,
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
    tracked,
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
/** Track left's pictures by kind id (never found), TRACK_SCALE big, in the same atlas. */
let trackPictures: (PinEntry | undefined)[] = []
const pinAtlas = new PinAtlas()
let pinsFor = { d: 0, dpr: 0 }
let pinGeo: PinGeometry = pinGeometry(PIN_HEAD.wide)
let pinExt = pinExtent(pinGeo)
/** The underground badge on a pin (T28): its centre from the tip's end and its radius, for `pinGeo`. */
let badgeSpot = undergroundSpot(pinGeo)
let badgeR = undergroundRadius(pinGeo.d)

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

/** A tracked kind's picture (ring 2, TRACK_SCALE), painted again once its icon comes. */
function trackPictureOf(kind: MarkerKind): PinPicture | null {
  let entry = trackPictures[kind.id]
  if (entry?.final) return entry.picture
  const icon = entry?.icon ?? pinIconOf(kind, false)
  if (entry && !settled(icon) && icon === entry.icon) return entry.picture
  const picture = pinAtlas.picture(
    pinGeo,
    pinLook(kind, false, false, icon, true),
    accent,
    dpr,
    entry?.picture,
    TRACK_SCALE,
  )
  if (!picture) return null
  entry = { picture, icon, final: settled(icon) }
  trackPictures[kind.id] = entry
  return picture
}

/** A pin picture of its own (the selected or hovered pin), painted again only when what it shows changes. */
interface OnePicture {
  picture: PinPicture | null
  key: number
  accent: string
  final: boolean
}
const onePicture = (): OnePicture => ({ picture: null, key: -1, accent: '', final: false })
function onePictureOf(
  held: OnePicture,
  kind: MarkerKind,
  found: boolean,
  selected: boolean,
  tracked: boolean,
  scale: number,
): PinPicture | null {
  const key = kind.id * 4 + (found ? 1 : 0) + (tracked ? 2 : 0)
  if (held.picture && held.key === key && held.accent === accent && held.final) return held.picture
  const icon = pinIconOf(kind, found)
  const picture = pinPicture(
    pinGeo,
    pinLook(kind, found, selected, icon, tracked && !selected),
    accent,
    dpr,
    held.picture ?? undefined,
    scale,
  )
  held.picture = picture
  held.key = key
  held.accent = accent
  held.final = settled(icon)
  return picture
}
/** The selected pin's picture: 1.3x, its found tick kept (the user, 2026-12-09). */
const selectedPin = onePicture()
const selectedPictureOf = (kind: MarkerKind, found: boolean) =>
  onePictureOf(selectedPin, kind, found, true, false, SELECTED_SCALE)
/** The hovered pin's picture at its grown size (drawn smaller while it grows). */
const hoverPin = onePicture()

/** The markers under the surface (1), by the scene's floor values: made per scene and floor list (T28). */
const underground = computed(() => {
  const sc = markerScene.value
  return sc ? undergroundMarkers(sc.floor, props.floors, props.groups) : null
})

/** A pin's underground badge (T28) drawn over it, `s` times the normal size, with the pin's alpha. */
function pinBadge(
  g: CanvasRenderingContext2D,
  i: number,
  x: number,
  y: number,
  s: number,
  onFloor: boolean,
) {
  const state = markerBadge(frameUnder?.[i] === 1, onFloor)
  if (state) drawBadge(g, state, x + badgeSpot.x * s, y + badgeSpot.y * s, badgeR * s)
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
/** The marker number under the mouse this frame, -1 for none: `drawHovered` draws it. */
let frameHover = -1
/** Which markers of the scene are under the surface (T28), read per pin. */
let frameUnder: Uint8Array | null = null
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
    badgeSpot = undergroundSpot(pinGeo)
    badgeR = undergroundRadius(d)
    pinPictures = []
    trackPictures = []
    pinAtlas.clear()
    edgeHeads.clear()
    selectedPin.final = false
    hoverPin.final = false
  }
  frameKinds = kindsById.value
  frameFound = props.markerFound ?? NO_FOUND
  frameFloor = props.floor
  frameGroup = frameFloor != null ? (floorById.value.get(frameFloor)?.group ?? null) : null
  frameUnder = underground.value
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
    MARKER_DRAW_CAP,
    pinTracking.value.mask,
  )
  setCapped(walk.capped)
  pinAlpha = Number.NaN
  for (let j = 0; j < walk.count; j++) drawPin(g, sc, walkOut[j]!, k, false)
  g.globalAlpha = 1
  return selN >= 0 ? (sc.at.get(selN) ?? -1) : -1
}

/**
 * One pin with its tip's end on the marker, entered in the hit buffers. A
 * tracked one (Track left) shows at every zoom with its ring, TRACK_SCALE
 * big; the selected one 1.3x and unfaded (found or not).
 */
function drawPin(
  g: CanvasRenderingContext2D,
  sc: MarkerScene,
  i: number,
  k: number,
  selected: boolean,
) {
  const kindId = sc.kind[i]!
  const tracked = !!pinTracking.value.mask?.[i]
  const fade = tracked ? 1 : kindAlpha[kindId]!
  if (!(fade > 0)) return
  const kind = frameKinds[kindId]
  if (!kind) return
  const found = frameFound!.has(sc.n[i]!)
  // The one under the mouse is drawn once, grown and on top (drawHovered).
  if (!selected && sc.n[i] === frameHover) return
  const picture = selected
    ? selectedPictureOf(kind, found)
    : tracked
      ? trackPictureOf(kind)
      : pinPictureOf(kind, found)
  if (!picture) return
  const x = (sc.px[i]! - cx) * k + W / 2
  const y = (sc.py[i]! - cy) * k + H / 2
  // The selected pin is never faded (found, or on another floor): it must stand out.
  // A tracked one off the floor shown dims less: it must stay easy to see.
  const onFloor = markerOnFloor(sc.floor[i]!, frameFloor, frameGroup)
  const alpha = selected
    ? fade
    : fade *
      (onFloor ? 1 : tracked ? TRACK_OFF_FLOOR_ALPHA : OFF_FLOOR_ALPHA) *
      (found ? PIN_FOUND_ALPHA : 1)
  if (alpha !== pinAlpha) g.globalAlpha = pinAlpha = alpha
  stampPicture(g, picture, x, y, 1)
  const scale = selected ? SELECTED_SCALE : tracked ? TRACK_SCALE : 1
  if (frameUnder?.[i]) pinBadge(g, i, x, y, scale, onFloor)
  pushHit(x, y + pinGeo.hitY * scale, pinGeo.hitR * scale, -(i + 2))
}

/** A pin picture with its anchor on (x, y) CSS px, `f` times its painted size (1: on whole device pixels, sharp). */
function stampPicture(
  g: CanvasRenderingContext2D,
  picture: PinPicture,
  x: number,
  y: number,
  f: number,
) {
  if (f === 1) {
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
    return
  }
  g.drawImage(
    picture.canvas,
    picture.sx,
    picture.sy,
    picture.w,
    picture.h,
    x - (picture.ax * f) / dpr,
    y - (picture.ay * f) / dpr,
    (picture.w * f) / dpr,
    (picture.h * f) / dpr,
  )
}

// ---- Track left (T18: edge A, ring 2) ----------------------------------------------------------

const NO_KINDS: ReadonlySet<number> = new Set()

/** The tracked points (indices into `scene.list`) and their flags, rebuilt when points, states or kinds change. */
const pointTracking = computed(() => {
  const list = scene.value.list
  const kinds = props.trackPointKinds
  if (!kinds?.length) return { idx: new Int32Array(0), mask: null as Uint8Array | null }
  const idx = trackedPoints(list, new Set(kinds), props.states)
  const mask = idx.length ? new Uint8Array(list.length) : null
  for (const i of idx) mask![i] = 1
  return { idx, mask }
})

/** The tracked markers (indices into the marker scene) and their flags, rebuilt when the scene, marks or kinds change. */
const pinTracking = computed(() => {
  const sc = markerScene.value
  const kinds = props.trackKinds ?? NO_KINDS
  if (!sc || !kinds.size) return { idx: new Int32Array(0), mask: null as Uint8Array | null }
  const found = props.trackFound ?? props.markerFound ?? NO_FOUND
  const idx = trackedMarkers(sc.n, sc.kind, sc.length, kinds, found)
  const mask = idx.length ? new Uint8Array(sc.length) : null
  for (const i of idx) mask![i] = 1
  return { idx, mask }
})

/** The tracked points' screen spots this frame: points first, then markers (`trackN` in all). */
let trackSx = new Float64Array(0)
let trackSy = new Float64Array(0)
let trackN = 0
let trackP = 0

/**
 * The tracked points and markers in view, at every zoom and past the cap,
 * above the other pins (the selected one is drawn later); every tracked
 * one's screen spot is kept for the edge.
 */
function drawTracked(
  g: CanvasRenderingContext2D,
  k: number,
  sx: (px: number) => number,
  sy: (py: number) => number,
) {
  const t0 = import.meta.env.DEV ? performance.now() : 0
  const pts = pointTracking.value.idx
  const pins = pinTracking.value.idx
  const sc = markerScene.value
  const usePins = !!sc && !!props.markerKinds && pins.length > 0
  trackP = pts.length
  trackN = trackP + (usePins ? pins.length : 0)
  if (!trackN) return
  if (trackSx.length < trackN) {
    trackSx = new Float64Array(trackN * 2)
    trackSy = new Float64Array(trackN * 2)
  }
  if (edgeScr.chosen.length < trackN) edgeScr = edgeScratch(trackN * 2)
  const { list, px, py } = scene.value
  const floor = props.floor
  for (let j = 0; j < trackP; j++) {
    const i = pts[j]!
    const x = sx(px[i]!)
    const y = sy(py[i]!)
    trackSx[j] = x
    trackSy[j] = y
    if (list[i]!.id === props.selected || hovered(list[i]!.id)) continue
    drawPoint(g, list[i]!, x, y, i, floor, TRACK_SCALE, true)
  }
  if (!usePins) return
  const selN = props.selected != null ? (markerNumber(props.selected) ?? -1) : -1
  const side = (pinExt.side + 2) * TRACK_SCALE
  const up = pinExt.up * TRACK_SCALE
  pinAlpha = Number.NaN
  for (let j = 0; j < pins.length; j++) {
    const i = pins[j]!
    const x = (sc!.px[i]! - cx) * k + W / 2
    const y = (sc!.py[i]! - cy) * k + H / 2
    trackSx[trackP + j] = x
    trackSy[trackP + j] = y
    if (sc!.n[i] === selN) continue
    if (x < -side || x > W + side || y < -pinExt.down || y > H + up) continue
    drawPin(g, sc!, i, k, false)
  }
  g.globalAlpha = 1
  if (import.meta.env.DEV) {
    ;(globalThis as { __mapTrackMs?: number[] }).__mapTrackMs?.push(performance.now() - t0)
  }
}

/** A tracked point's public id (j: points first, then markers). */
function trackedId(j: number): number | null {
  if (j < trackP) return scene.value.list[pointTracking.value.idx[j]!]?.id ?? null
  const i = pinTracking.value.idx[j - trackP]
  const n = i === undefined ? undefined : markerScene.value?.n[i]
  return n === undefined ? null : markerId(n)
}

// ---- the free map (the canvas less the page's floating panels) ----------------------------------

/** The page's panels over the map (`data-map-obstacle`), measured when they change, not per frame. */
let free: Rect = { x0: 0, y0: 0, x1: 0, y1: 0 }
/** The canvas less its margin, and the panels measured with `free`: the edge follows their outline. */
let freeView: Rect = { x0: 0, y0: 0, x1: 0, y1: 0 }
let freeObstacles: Rect[] = []
let freeStale = true
let freeFor = { w: 0, h: 0 }
const observed = new Set<Element>()
let obstacleMutations: MutationObserver | null = null
let obstacleSizes: ResizeObserver | null = null

function staleFree() {
  freeStale = true
  if (trackN) dirty()
}

/** The free rectangle for this frame: measured again only after a panel changed or the box did. */
function freeNow(): Rect {
  if (!freeStale && freeFor.w === W && freeFor.h === H) return free
  freeStale = false
  freeFor = { w: W, h: H }
  const el = box.value
  const parent = el?.parentElement
  const rects: Rect[] = []
  if (el && parent) {
    const b = el.getBoundingClientRect()
    const now = new Set<Element>()
    const found: Element[] = []
    for (const o of parent.querySelectorAll('[data-map-obstacle]')) {
      if (el.contains(o)) continue
      // A column of panels ("group") is as tall as the map: its panels are the obstacles, so the
      // edge runs on past a short one (below the kinds panel, out to the rail).
      if (o.getAttribute('data-map-obstacle') === 'group') found.push(...o.children)
      else found.push(o)
    }
    for (const o of found) {
      now.add(o)
      const r = o.getBoundingClientRect()
      if (r.width > 0 && r.height > 0) {
        rects.push({
          x0: r.left - b.left,
          y0: r.top - b.top,
          x1: r.right - b.left,
          y1: r.bottom - b.top,
        })
      }
    }
    // Only the newly found are observed (an observer fires once for each one it starts on).
    for (const o of observed) if (!now.has(o)) (obstacleSizes?.unobserve(o), observed.delete(o))
    for (const o of now) if (!observed.has(o)) (obstacleSizes?.observe(o), observed.add(o))
  }
  free = freeRect(W, H, rects)
  freeView = { x0: 8, y0: 8, x1: W - 8, y1: H - 8 }
  freeObstacles = rects
  return free
}

function watchObstacles() {
  const el = box.value
  const parent = el?.parentElement
  if (!el || !parent || typeof MutationObserver !== 'function') return
  obstacleMutations = new MutationObserver((records) => {
    // The canvas's own changes (its cursor, the edge's buttons) move no panel.
    if (records.some((r) => !el.contains(r.target))) staleFree()
  })
  obstacleMutations.observe(parent, {
    childList: true,
    subtree: true,
    attributes: true,
    attributeFilter: ['class', 'style'],
  })
  if (typeof ResizeObserver === 'function') obstacleSizes = new ResizeObserver(staleFree)
}

// ---- the edge ----------------------------------------------------------------------------------

const edge = edgeLayout()
let edgeScr = edgeScratch(0)
/** The edge's hit circles this frame: its pins, then its chips; each with the tracked index it goes to and its key. */
const EDGE_HITS = edge.index.length + 4
const edgeHitX = new Float64Array(EDGE_HITS)
const edgeHitY = new Float64Array(EDGE_HITS)
const edgeHitR = new Float64Array(EDGE_HITS)
const edgeHitTo = new Int32Array(EDGE_HITS)
/** A pin's key is its public id; a chip's −(quarter + 1). */
const edgeHitKey = new Float64Array(EDGE_HITS)
let edgeHitN = 0
const EDGE_PIN_R = 19
const CHIP = { w: EDGE_SIZES.chipHalfW * 2, h: EDGE_SIZES.chipHalfH * 2 }

/** The edge's buttons (keyboard, screen readers), remade only when what the edge shows changes. */
interface EdgeItem {
  key: string
  to: number
  label: string
}
const edgeItems = shallowRef<EdgeItem[]>([])
let edgeSig = new Float64Array(0)
/** The edge item the keyboard is on (its key), ringed on the canvas. */
let edgeFocus: number | null = null

function drawEdge(g: CanvasRenderingContext2D) {
  edgeHitN = 0
  if (!trackN) {
    if (edgeItems.value.length) syncEdgeItems(true)
    return
  }
  const t0 = import.meta.env.DEV ? performance.now() : 0
  const freeBox = freeNow()
  layoutEdge(trackSx, trackSy, trackN, freeBox, EDGE_SIZES, edgeScr, edge, freeView, freeObstacles)
  if (import.meta.env.DEV) {
    // The perf scripts read the edge's layout (the nearest-N choice, clamping, grouping) here.
    ;(globalThis as { __mapEdgeLayoutMs?: number[] }).__mapEdgeLayoutMs?.push(
      performance.now() - t0,
    )
  }
  const now = performance.now()
  g.save()
  for (let e = 0; e < edge.count; e++) {
    const j = edge.index[e]!
    const id = trackedId(j)
    if (id === null) continue
    const grow = hover.on && hover.edge && hover.id === id ? hoverScale(now) : 1
    drawEdgePin(g, j, edge.x[e]!, edge.y[e]!, edge.angle[e]!, grow, edgeFocus === id)
    pushEdgeHit(edge.x[e]!, edge.y[e]!, EDGE_PIN_R * grow, j, id)
  }
  for (let q = 0; q < 4; q++) {
    const n = edge.chipCount[q]!
    if (!n) continue
    const key = -(q + 1)
    const grow = hover.on && hover.edge && hover.id === key ? hoverScale(now) : 1
    drawChip(g, edge.chipX[q]!, edge.chipY[q]!, n, q, grow, edgeFocus === key)
    pushEdgeHit(
      edge.chipX[q]!,
      edge.chipY[q]!,
      EDGE_SIZES.chipHalfW * grow,
      edge.chipTarget[q]!,
      key,
    )
  }
  g.restore()
  syncEdgeItems(false)
}

function pushEdgeHit(x: number, y: number, r: number, to: number, key: number) {
  edgeHitX[edgeHitN] = x
  edgeHitY[edgeHitN] = y
  edgeHitR[edgeHitN] = r
  edgeHitTo[edgeHitN] = to
  edgeHitKey[edgeHitN] = key
  edgeHitN++
}

/** The edge item under a spot (CSS px): its index in the hit lists, or −1. */
function edgeAt(x: number, y: number, minR: number): number {
  let best = -1
  let bestD = Infinity
  for (let e = 0; e < edgeHitN; e++) {
    const dx = edgeHitX[e]! - x
    const dy = edgeHitY[e]! - y
    const d = dx * dx + dy * dy
    const r = Math.max(edgeHitR[e]!, minR)
    if (d <= r * r && d < bestD) {
      best = e
      bestD = d
    }
  }
  return best
}

/** An arrow at `dist` from (x, y) pointing along `angle` (outwards), white with a dark edge. */
function edgeArrow(
  g: CanvasRenderingContext2D,
  x: number,
  y: number,
  angle: number,
  dist: number,
  s: number,
) {
  const c = Math.cos(angle)
  const si = Math.sin(angle)
  const ax = x + c * dist
  const ay = y + si * dist
  const tip = 10 * s
  const half = 7.5 * s
  g.beginPath()
  g.moveTo(ax + c * tip, ay + si * tip)
  g.lineTo(ax - si * half, ay + c * half)
  g.lineTo(ax + si * half, ay - c * half)
  g.closePath()
  g.fillStyle = '#ffffff'
  g.fill()
  g.lineWidth = 1.2
  g.strokeStyle = '#1e293b'
  g.stroke()
}

/** The keyboard's ring around an edge item. */
function focusRing(g: CanvasRenderingContext2D, x: number, y: number, r: number) {
  g.beginPath()
  g.arc(x, y, r, 0, 2 * Math.PI)
  g.lineWidth = 3
  g.strokeStyle = '#ffffff'
  g.stroke()
  g.lineWidth = 2
  g.strokeStyle = accent
  g.stroke()
}

/**
 * The edge pins' heads, painted once per kind at the pixel ratio and at the
 * hovered size (drawn smaller when not hovered): a frame draws each with one
 * `drawImage`, never a full-size icon scaled down. A head painted before its
 * icon came is painted again once it has. Keys: a marker kind's id, or
 * −(point kind's place + 1).
 */
const edgeHeads = new Map<number, { canvas: HTMLCanvasElement; final: boolean }>()
let edgeHeadsFor = { r: 0, dpr: 0 }

function edgeHead(key: number, paint: (h: CanvasRenderingContext2D, r: number) => boolean) {
  const r = pinGeo.r * EDGE_PIN_SCALE * HOVER_SCALE
  if (edgeHeadsFor.r !== r || edgeHeadsFor.dpr !== dpr) {
    edgeHeads.clear()
    edgeHeadsFor = { r, dpr }
  }
  const had = edgeHeads.get(key)
  if (had?.final) return had.canvas
  const outer = r + 1 + TRACK_RING.redWidth + TRACK_RING.whiteWidth + 2
  const canvas = had?.canvas ?? document.createElement('canvas')
  const side = Math.ceil(outer * 2 * dpr)
  canvas.width = canvas.height = side
  const h = canvas.getContext('2d')
  if (!h) return null
  h.setTransform(dpr, 0, 0, dpr, side / 2, side / 2)
  h.imageSmoothingEnabled = true
  h.imageSmoothingQuality = 'high'
  // A dark rim for the shadow, ring 2, the light ring, the head.
  disc(h, 0, 0.75, outer - 0.75, PIN_SHADOW.color)
  disc(h, 0, 0, r + 1 + TRACK_RING.redWidth + TRACK_RING.whiteWidth, TRACK_RING.white)
  disc(h, 0, 0, r + 1 + TRACK_RING.redWidth, TRACK_RING.red)
  disc(h, 0, 0, r + 1, PIN_LIGHT)
  const final = paint(h, r)
  edgeHeads.set(key, { canvas, final })
  return canvas
}

/** One edge pin: a round head (no tip: it is not on its spot) with ring 2, the arrow outwards. */
function drawEdgePin(
  g: CanvasRenderingContext2D,
  j: number,
  x: number,
  y: number,
  angle: number,
  grow: number,
  focused: boolean,
) {
  let head: HTMLCanvasElement | null
  if (j < trackP) {
    const kind = scene.value.list[pointTracking.value.idx[j]!]!.kind
    head = edgeHead(-(POINT_KINDS.indexOf(kind) + 1), (h, r) => {
      disc(h, 0, 0, r, PIN_FILL)
      const mark = marks[kind]
      if (mark.ok) {
        const size = sizeOf(kind)
        const f = (r * 1.7) / Math.max(size.width, size.height)
        const w = size.width * f
        const ht = size.height * f
        h.drawImage(mark.grey ?? mark.img, -w / 2, -ht / 2, w, ht)
      }
      return mark.ok || mark.bad
    })
  } else {
    const sc = markerScene.value
    const i = pinTracking.value.idx[j - trackP]
    const kind = sc && i !== undefined ? frameKinds[sc.kind[i]!] : undefined
    if (!kind) return
    head = edgeHead(kind.id, (h, r) => {
      disc(h, 0, 0, r, pinFill(kind))
      const icon = pinIconOf(kind, false)
      if (icon?.ok && icon.img.naturalWidth > 0) {
        const w = icon.img.naturalWidth
        const ht = icon.img.naturalHeight
        if (kind.round) {
          const side = 2 * r - 3
          const f = Math.max(side / w, side / ht)
          h.save()
          h.beginPath()
          h.arc(0, 0, side / 2, 0, 2 * Math.PI)
          h.clip()
          h.drawImage(icon.img, -(w * f) / 2, -side / 2, w * f, ht * f)
          h.restore()
        } else {
          const box = 2 * r * kind.fit
          const f = Math.min(box / w, box / ht)
          h.drawImage(icon.img, -(w * f) / 2, -(ht * f) / 2, w * f, ht * f)
        }
      } else if (icon !== undefined) {
        disc(h, 0, 0, 2.5, PIN_LIGHT)
      }
      return settled(icon)
    })
  }
  if (!head) return
  // Painted at the hovered size: drawn at `grow` / HOVER_SCALE of it.
  const size = (head.width / dpr) * (grow / HOVER_SCALE)
  g.globalAlpha = 1
  g.drawImage(head, x - size / 2, y - size / 2, size, size)
  const outer = pinGeo.r * EDGE_PIN_SCALE * grow + 1 + TRACK_RING.redWidth + TRACK_RING.whiteWidth
  edgeArrow(g, x, y, angle, outer + 1, grow)
  if (focused) focusRing(g, x, y, outer + 13)
}

function disc(g: CanvasRenderingContext2D, x: number, y: number, r: number, fill: string) {
  g.beginPath()
  g.arc(x, y, r, 0, 2 * Math.PI)
  g.fillStyle = fill
  g.fill()
}

/** A "+N" chip in a corner: dark, white edge, an arrow to the corner, the count. */
function drawChip(
  g: CanvasRenderingContext2D,
  x: number,
  y: number,
  n: number,
  quarter: number,
  grow: number,
  focused: boolean,
) {
  const w = CHIP.w * grow
  const h = CHIP.h * grow
  g.globalAlpha = 1
  g.beginPath()
  g.roundRect(x - w / 2, y - h / 2, w, h, h / 2)
  g.fillStyle = '#1e293b'
  g.fill()
  g.lineWidth = 1.5
  g.strokeStyle = '#ffffff'
  g.stroke()
  // Up-right, down-right, down-left, up-left (y down).
  const angle = [-Math.PI / 4, Math.PI / 4, (3 * Math.PI) / 4, (-3 * Math.PI) / 4][quarter]!
  edgeArrow(g, x - w / 2 + 12 * grow, y, angle, -3 * grow, 0.75 * grow)
  fontFamily ||= getComputedStyle(canvasRef.value!).fontFamily || 'sans-serif'
  g.font = `700 ${Math.round(13 * grow)}px ${fontFamily}`
  g.textAlign = 'center'
  g.textBaseline = 'middle'
  g.fillStyle = '#f1f5f9'
  g.fillText(`+${n > 999 ? '999' : n}`, x + 8 * grow, y + 0.5)
  if (focused) {
    g.beginPath()
    g.roundRect(x - w / 2 - 4, y - h / 2 - 4, w + 8, h + 8, h / 2 + 4)
    g.lineWidth = 2
    g.strokeStyle = accent
    g.stroke()
  }
}

/**
 * Notes in the frame whether the edge's pins or chips changed (`force`:
 * none left); the buttons are remade off the frame, at most every
 * EDGE_ITEMS_MS (their labels read the page's names).
 */
const EDGE_ITEMS_MS = 250
let edgeItemsTimer: ReturnType<typeof setTimeout> | undefined
function syncEdgeItems(force: boolean) {
  const len = force ? 1 : 1 + edge.count + 8
  if (edgeSig.length < len) edgeSig = new Float64Array(len * 2)
  let same = edgeSig[0] === (force ? -1 : edge.count)
  const sig = (at: number, v: number) => {
    if (edgeSig[at] !== v) ((same = false), (edgeSig[at] = v))
  }
  sig(0, force ? -1 : edge.count)
  if (!force) {
    for (let e = 0; e < edge.count; e++) sig(1 + e, trackedId(edge.index[e]!) ?? -1)
    for (let q = 0; q < 4; q++) {
      sig(1 + edge.count + q * 2, edge.chipCount[q]!)
      sig(2 + edge.count + q * 2, edge.chipTarget[q]!)
    }
  }
  if (same || edgeItemsTimer !== undefined) return
  edgeItemsTimer = setTimeout(makeEdgeItems, EDGE_ITEMS_MS)
}

/** The edge's buttons from the last frame's layout. */
function makeEdgeItems() {
  edgeItemsTimer = undefined
  const words = props.trackWords
  if (!trackN || !words) {
    if (edgeItems.value.length) edgeItems.value = []
    return
  }
  const items: EdgeItem[] = []
  for (let e = 0; e < edge.count; e++) {
    const id = trackedId(edge.index[e]!)
    if (id !== null) items.push({ key: `p${id}`, to: id, label: words.pin(id) })
  }
  for (let q = 0; q < 4; q++) {
    const n = edge.chipCount[q]!
    const to = n ? trackedId(edge.chipTarget[q]!) : null
    if (to !== null) items.push({ key: `c${q}`, to, label: words.chip(n, q) })
  }
  edgeItems.value = items
}

function pickEdge(id: number) {
  emit('edge-pick', id)
}
function focusEdge(item: EdgeItem | null) {
  edgeFocus = item ? (item.key[0] === 'c' ? -(Number(item.key.slice(1)) + 1) : item.to) : null
  dirty()
}

// ---- hover (the pin under the mouse grows to 1.3x; touch has none) ------------------------------

/** What is under the mouse: a pin or point of the map (its public id) or an edge item (its key), since when. */
const hover = { on: false, edge: false, id: 0, since: 0, x: 0, y: 0, r: 0 }

/** The hovered item's size now (1 .. HOVER_SCALE); asks for the next frame while it grows. */
function hoverScale(now: number): number {
  const grown = hoverGrowth(now - hover.since, !motion())
  if (grown < 1) dirty()
  return 1 + (HOVER_SCALE - 1) * grown
}

function setHover(edgeItem: boolean, id: number, x: number, y: number, r: number) {
  if (hover.on && hover.edge === edgeItem && hover.id === id) return
  hover.on = true
  hover.edge = edgeItem
  hover.id = id
  hover.since = performance.now()
  hover.x = x
  hover.y = y
  hover.r = r
  dirty()
}
function clearHover() {
  if (!hover.on) return
  hover.on = false
  dirty()
}

/** The mouse at (x, y): keeps what it holds until it leaves the grown size, else what it enters. */
function hoverAt(x: number, y: number) {
  if (hover.on && keepsHover(x - hover.x, y - hover.y, hover.r)) return
  const e = edgeAt(x, y, MIN_HIT.mouse)
  if (e >= 0) {
    setHover(
      true,
      edgeHitKey[e]!,
      edgeHitX[e]!,
      edgeHitY[e]!,
      Math.max(edgeHitR[e]!, MIN_HIT.mouse),
    )
    return
  }
  const i = nearestHit(hitX, hitY, hitR, hitI, hitN, x, y, MIN_HIT.mouse)
  const id = i >= 0 ? scene.value.list[i]?.id : i <= -2 ? markerScene.value?.n[-i - 2] : undefined
  if (id === undefined) return clearHover()
  // Its own hit circle (the first entry: the normal size).
  for (let h = 0; h < hitN; h++) {
    if (hitI[h] !== i) continue
    setHover(
      false,
      i >= 0 ? id : markerId(id),
      hitX[h]!,
      hitY[h]!,
      Math.max(hitR[h]!, MIN_HIT.mouse),
    )
    return
  }
}

/** Whether a point is the one under the mouse, drawn by `drawHovered` alone. */
const hovered = (id: number) => hover.on && !hover.edge && hover.id === id

/**
 * The hovered pin or point, on top, growing to 1.3x and in full, on another
 * floor too (the selected one is big already). Nothing else draws it: a
 * smaller copy under a see-through one showed two sets of rings (the user,
 * 2026-12-20).
 */
function drawHovered(
  g: CanvasRenderingContext2D,
  k: number,
  sx: (px: number) => number,
  sy: (py: number) => number,
) {
  if (!hover.on || hover.edge || hover.id === props.selected) return
  const grow = hoverScale(performance.now())
  const n = markerNumber(hover.id)
  if (n === null) {
    const { list, px, py } = scene.value
    const i = list.findIndex((p) => p.id === hover.id)
    if (i < 0) return
    const tracked = !!pointTracking.value.mask?.[i]
    const x = sx(px[i]!)
    const y = sy(py[i]!)
    hover.x = x
    hover.y = y
    const scale = (tracked ? TRACK_SCALE : 1) * grow
    drawPoint(g, list[i]!, x, y, i, props.floor, scale, tracked, tracked, true)
    g.globalAlpha = 1
    return
  }
  const sc = markerScene.value
  const i = sc?.at.get(n)
  if (!sc || i === undefined) return
  const tracked = !!pinTracking.value.mask?.[i]
  const fade = tracked ? 1 : kindAlpha[sc.kind[i]!]!
  const kind = frameKinds[sc.kind[i]!]
  if (!(fade > 0) || !kind) return
  const found = frameFound!.has(n)
  const base = tracked ? TRACK_SCALE : 1
  const picture = onePictureOf(hoverPin, kind, found, false, tracked, base * HOVER_SCALE)
  if (!picture) return
  const x = (sc.px[i]! - cx) * k + W / 2
  const y = (sc.py[i]! - cy) * k + H / 2
  hover.x = x
  hover.y = y + pinGeo.hitY * base
  // Unfaded while hovered: found or not, on this floor or another.
  const onFloor = markerOnFloor(sc.floor[i]!, frameFloor, frameGroup)
  g.globalAlpha = fade
  stampPicture(g, picture, x, y, grow / HOVER_SCALE)
  if (frameUnder?.[i]) pinBadge(g, i, x, y, base * grow, onFloor)
  pushHit(x, y + pinGeo.hitY * base * grow, pinGeo.hitR * base * grow, -(i + 2))
  g.globalAlpha = 1
}

// ---- flying to a point (an edge pick) ----------------------------------------------------------

const FLY_MS = 450
let flight: { x0: number; y0: number; x1: number; y1: number; t0: number } | null = null

/** A point's or marker's spot in picture px on this map, by its public id; null when not here. */
function pictureSpot(id: number): { px: number; py: number } | null {
  const n = markerNumber(id)
  if (n !== null) {
    const sc = markerScene.value
    const i = sc?.at.get(n)
    return sc && i !== undefined ? { px: sc.px[i]!, py: sc.py[i]! } : null
  }
  const { list, px, py } = scene.value
  const i = list.findIndex((p) => p.id === id)
  return i < 0 ? null : { px: px[i]!, py: py[i]! }
}

/**
 * Glides the view to a point or marker of this map (its public id) at the
 * zoom it is at, at once under reduced motion; `below` as for `centreOn`.
 */
function flyTo(id: number, below = 0) {
  const at = pictureSpot(id)
  if (!at) return
  const x1 = at.px
  const y1 = at.py + coverShift(below, H, kNow())
  glide = null
  viewMoved = true
  if (!motion()) {
    flight = null
    cx = x1
    cy = y1
  } else {
    flight = { x0: cx, y0: cy, x1, y1, t0: performance.now() }
  }
  dirty()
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
  flight = null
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
    props.trackFound,
    props.trackKinds,
    props.trackPointKinds,
  ],
  () => dirty(),
)
// New words (another language): the edge's buttons are made again.
watch(
  () => props.trackWords,
  () => {
    edgeSig = new Float64Array(0)
    dirty()
  },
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
  // Setting the size cleared the canvas, and a frame asked for now would be drawn only after this
  // one is shown: while the sidebar slides, every frame would be an empty map. Draw it at once.
  if (ctx && W && H) {
    if (needs) cancelAnimationFrame(raf)
    needs = false
    frame(performance.now())
  } else {
    dirty()
  }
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
  flight = null
  clearHover()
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
    if (e.pointerType === 'mouse') {
      hoverAt(p.x, p.y)
      hot.value = hover.on || !!labelAt(p.x, p.y) || hitAt(p.x, p.y, false) !== null
    }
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
    const touch = e.pointerType !== 'mouse'
    // The edge's pins and chips lie over everything.
    const edgeHit = edgeAt(p.x, p.y, touch ? MIN_HIT.touch : MIN_HIT.mouse)
    const to = edgeHit >= 0 ? trackedId(edgeHitTo[edgeHit]!) : null
    const label = to === null ? labelAt(p.x, p.y) : null
    if (to !== null) emit('edge-pick', to)
    else if (label) emit('area-pick', label)
    else {
      const id = hitAt(p.x, p.y, touch)
      emit('select', id)
      // Empty ground: another floor drawn dimmer is picked, and beside them all the surface.
      const under = id === null ? floorUnder(p.x, p.y, touch) : undefined
      if (under !== undefined) emit('floor-pick', under)
    }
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

/**
 * The floor a click on empty ground at screen point (x, y) picks: the one
 * drawn dimmer there, nearest level first; null, the surface, beside every
 * floor drawn; undefined to stay (over the picked floor, or not known yet).
 */
function floorUnder(x: number, y: number, touch: boolean): number | null | undefined {
  const list = shown.value
  let known = true
  for (const id of list) {
    const on = onFloor(id, x, y, touch ? MIN_HIT.touch : MIN_HIT.mouse)
    if (on) return id === list[0] ? undefined : id
    if (on === null) known = false
  }
  return list.length && known ? null : undefined
}

/**
 * Whether a floor lies under screen point (x, y): inside its outline, or on
 * its picture within `slack` px. The picture counts because outlines are the
 * game's trigger areas: on half the floors they leave out a quarter or more
 * of the cave drawn. Null while a picture that may cover the point loads.
 */
function onFloor(id: number, x: number, y: number, slack: number): boolean | null {
  const k = kNow()
  const px = (x - W / 2) / k + cx
  const py = (y - H / 2) / k + cy
  const at = pxToWorld(props.map, px, py)
  if (shapeByFloor.value.get(id)?.polys.some((poly) => inPolygon(poly.pts, at.x, at.z))) return true
  const near = slack / k
  let waiting = false
  for (const pic of floorById.value.get(id)?.pictures ?? []) {
    const b = floorPictureBox(props.map, pic)
    const u = px - b.px
    const v = py - b.py
    if (u < -near || u > b.width + near || v < -near || v > b.height + near) continue
    const loaded = images.get(floorUrl(pic.layer))
    if (loaded?.bad) continue
    if (!loaded?.ok) waiting = true
    else if (drawnAt(loaded.img, u / b.width, v / b.height, near / b.width, near / b.height))
      return true
  }
  return waiting ? null : false
}

/** Side of the sample `drawnAt` reads, and the alpha (0-255) from which a pixel counts as drawn. */
const SAMPLE = 9
const DRAWN_ALPHA = 64
let sampler: CanvasRenderingContext2D | null = null

/** Whether a picture has anything drawn within (ru, rv) of (u, v), all as shares of its size. */
function drawnAt(img: HTMLImageElement, u: number, v: number, ru: number, rv: number): boolean {
  if (!sampler) {
    const c = document.createElement('canvas')
    c.width = c.height = SAMPLE
    sampler = c.getContext('2d', { willReadFrequently: true })
  }
  if (!sampler) return true
  const w = img.naturalWidth
  const h = img.naturalHeight
  sampler.clearRect(0, 0, SAMPLE, SAMPLE)
  sampler.drawImage(img, (u - ru) * w, (v - rv) * h, 2 * ru * w, 2 * rv * h, 0, 0, SAMPLE, SAMPLE)
  const { data } = sampler.getImageData(0, 0, SAMPLE, SAMPLE)
  for (let i = 3; i < data.length; i += 4) if (data[i]! >= DRAWN_ALPHA) return true
  return false
}

/** Whether (x, z) lies inside a closed polygon of [x, z] points (even-odd). */
function inPolygon(pts: readonly (readonly [number, number])[], x: number, z: number): boolean {
  let inside = false
  for (let i = 0, j = pts.length - 1; i < pts.length; j = i++) {
    const [xi, zi] = pts[i]!
    const [xj, zj] = pts[j]!
    if (zi > z !== zj > z && x < ((xj - xi) * (z - zi)) / (zj - zi) + xi) inside = !inside
  }
  return inside
}

function onPointerLeave() {
  clearHover()
  hot.value = false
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
  motionQuery =
    typeof matchMedia === 'function' ? matchMedia('(prefers-reduced-motion: reduce)') : null
  motionQuery?.addEventListener('change', onMotionChange)
  document.addEventListener('visibilitychange', onVisibility)
  watchObstacles()
  openMap()
  if (import.meta.env.DEV) {
    // The QA scripts read the edge's spots and ids and the frame's hit circles here.
    ;(globalThis as { __mapEdge?: unknown }).__mapEdge = () => ({
      pins: Array.from({ length: edge.count }, (_, e) => ({
        x: edge.x[e],
        y: edge.y[e],
        id: trackedId(edge.index[e]!),
      })),
      chips: [0, 1, 2, 3].map((q) => ({
        n: edge.chipCount[q],
        x: edge.chipX[q],
        y: edge.chipY[q],
      })),
      free,
      tracked: trackN,
      view: { cx, cy, level, W, H, k: kNow(), flying: !!flight },
      hits: Array.from({ length: hitN }, (_, h) => [hitX[h], hitY[h], hitR[h], hitI[h]]),
    })
  }
})

onBeforeUnmount(() => {
  cancelAnimationFrame(raf)
  cancelAnimationFrame(starRaf)
  starRaf = 0
  motionQuery?.removeEventListener('change', onMotionChange)
  motionQuery = null
  document.removeEventListener('visibilitychange', onVisibility)
  stopPress()
  clearTimeout(edgeItemsTimer)
  canvasRef.value?.removeEventListener('wheel', onWheel)
  dprQuery?.removeEventListener('change', onDprChange)
  dprQuery = null
  themeWatch?.disconnect()
  themeWatch = null
  obstacleMutations?.disconnect()
  obstacleSizes?.disconnect()
  observed.clear()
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

defineExpose({ centreOn, flyTo })
</script>

<template>
  <div
    ref="box"
    class="relative h-full w-full overflow-hidden"
    :style="{ background: BORDER_LOOK.outside }"
  >
    <!-- The border's clouds and stars (steady, then twinkling), under the map's canvas: they show where it is cut away outside the edge. -->
    <div ref="sky" aria-hidden="true" class="pointer-events-none absolute top-0 left-0">
      <canvas ref="starsStill" class="absolute top-0 left-0 block" />
      <canvas ref="stars" class="absolute top-0 left-0 block" />
    </div>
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
      @pointerleave="onPointerLeave"
      @contextmenu="onContextMenu"
      @keydown="onKey"
    />
    <!-- Track left's edge as buttons (keyboard, screen readers): the canvas rings the one in focus. -->
    <ul v-if="edgeItems.length" class="sr-only" :aria-label="trackWords?.list">
      <li v-for="item in edgeItems" :key="item.key">
        <button
          type="button"
          @click="pickEdge(item.to)"
          @focus="focusEdge(item)"
          @blur="focusEdge(null)"
        >
          {{ item.label }}
        </button>
      </li>
    </ul>
  </div>
</template>
