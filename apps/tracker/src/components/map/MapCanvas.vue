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
 * zoom level (v-model `zoomLevel`, 1 = in .. 6 = out; the +/− buttons set it).
 *
 * Accessibility: the canvas is one image with an aria-label. Every point is
 * also reachable without it, through the page's list and search (T3).
 */
import { computed, onBeforeUnmount, onMounted, shallowRef, useTemplateRef, watch } from 'vue'
import { useResizeObserver } from '@vueuse/core'
import { giCdnArt } from '@/lib/assets'
import {
  clampLevel,
  floorGroupInView,
  floorPictureBox,
  floorPictureUrl,
  FLOOR_DIM,
  GAME_ZOOM,
  kForLevel,
  kindShownAt,
  MAP_MARKS,
  markSize,
  nearestHit,
  POINT_KINDS,
  pxToWorld,
  screenUnit,
  stepFade,
  tileUrl,
  visibleTiles,
  wheelNotches,
  worldToPx,
  zoomAround,
  type KindFade,
  type MapViewChange,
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
  /** The canvas's accessible name (translated by the page). */
  label: string
}>()

const emit = defineEmits<{
  select: [pointId: number | null]
  'floor-group': [groupId: number | null]
  view: [change: MapViewChange]
}>()

/** Zoom level, 1 (in) .. 6 (out). */
const zoomLevel = defineModel<number>('zoomLevel', { default: GAME_ZOOM.openLevel })

const box = useTemplateRef<HTMLDivElement>('box')
const canvasRef = useTemplateRef<HTMLCanvasElement>('canvas')

/** The game zooms about the screen centre (measured); true would anchor the wheel at the cursor. */
const ANCHOR_AT_CURSOR = false
const BACKGROUND = '#165466'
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

const kNow = () => kForLevel(props.map, level, unit)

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

function prune() {
  if (images.size < 900) return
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
  grey: CanvasImageSource | null
}
const marks = {} as Record<PointKind, Mark>
for (const kind of POINT_KINDS) {
  const img = new Image()
  img.crossOrigin = 'anonymous'
  const mark: Mark = { img, ok: false, grey: null }
  img.onload = () => {
    mark.ok = true
    mark.grey = greyCopy(img)
    dirty()
  }
  img.src = giCdnArt(MAP_MARKS[kind].sprite)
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

/** Hit test buffers: screen x, y, radius and the index into `scene.list` of each drawn point. */
let hitX = new Float64Array(0)
let hitY = new Float64Array(0)
let hitR = new Float64Array(0)
let hitI = new Int32Array(0)
let hitN = 0
watch(
  () => scene.value.list.length,
  (n) => {
    hitX = new Float64Array(n)
    hitY = new Float64Array(n)
    hitR = new Float64Array(n)
    hitI = new Int32Array(n)
    hitN = 0
  },
  { immediate: true },
)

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
  if (fading) dirty()
  cx = Math.min(props.map.width, Math.max(0, cx))
  cy = Math.min(props.map.height, Math.max(0, cy))
  const group = floorGroupInView(props.map, props.groups, { cx, cy })?.id ?? null
  if (group !== shownGroup) {
    shownGroup = group
    emit('floor-group', group)
  }
  draw()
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
  g.fillStyle = BACKGROUND
  g.fillRect(0, 0, W, H)
  g.imageSmoothingEnabled = true
  g.imageSmoothingQuality = 'high'

  const { tiles } = visibleTiles(map, { cx, cy, k, width: W, height: H, dpr }, props.index)
  for (const t of tiles) {
    const own = image(tileUrl(map, t.z, t.x, t.y), true)
    if (own?.ok) {
      g.drawImage(own.img, t.dx, t.dy, t.size, t.size)
      continue
    }
    // Not here yet: the nearest loaded ancestor's piece, then any loaded children on top.
    for (const f of t.fallbacks) {
      const a = image(tileUrl(map, f.z, f.x, f.y), f.load)
      if (a?.ok) {
        g.drawImage(a.img, f.sx, f.sy, f.sw, f.sw, t.dx, t.dy, t.size, t.size)
        break
      }
    }
    for (const c of t.children) {
      const child = image(tileUrl(map, c.z, c.x, c.y), false)
      if (child?.ok) g.drawImage(child.img, c.dx, c.dy, c.size, c.size)
    }
  }

  const sx = (px: number) => (px - cx) * k + W / 2
  const sy = (py: number) => (py - cy) * k + H / 2
  const picked = props.floor != null ? floorById.value.get(props.floor) : undefined
  if (props.floor != null) drawFloor(g, picked, k, sx, sy)
  drawPoints(g, sx, sy)
  prune()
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
  // The floor's picture where it has one (three floors have none, and a
  // picture that fails to load counts as none): else its outline.
  if (floor?.picture) {
    const pic = image(floorPictureUrl(floor.picture.layer), true)
    if (pic?.ok) {
      const b = floorPictureBox(props.map, floor.picture)
      g.drawImage(pic.img, sx(b.px), sy(b.py), b.width * k, b.height * k)
      return
    }
    if (!pic?.bad) return // still loading
  }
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

function drawPoints(
  g: CanvasRenderingContext2D,
  sx: (px: number) => number,
  sy: (py: number) => number,
) {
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
  // The selected point on top, ringed in the accent colour.
  if (selectedAt >= 0) {
    const p = list[selectedAt]!
    const x = sx(px[selectedAt]!)
    const y = sy(py[selectedAt]!)
    if (drawPoint(g, p, x, y, selectedAt, floor)) {
      const { width, height } = markSize(p.kind, unit)
      const r = Math.max(width, height) * 0.62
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
  }
  g.globalAlpha = 1
}

/** One mark; returns false when it was not drawn (faded out or off screen). */
function drawPoint(
  g: CanvasRenderingContext2D,
  p: MapPoint,
  x: number,
  y: number,
  i: number,
  floor: number | null,
): boolean {
  const alpha = fades[p.kind].alpha
  if (alpha <= 0) return false
  const { width: w, height: h } = markSize(p.kind, unit)
  if (x < -w || y < -h || x > W + w || y > H + h) return false
  const mark = marks[p.kind]
  const locked = props.states.get(p.id) === 'locked'
  g.globalAlpha = alpha * (floor != null && p.floor !== floor ? OFF_FLOOR_ALPHA : 1)
  if (mark.ok) {
    const source = locked ? (mark.grey ?? mark.img) : mark.img
    g.drawImage(source, x - w / 2, y - h / 2, w, h)
  }
  if (locked) drawLock(g, x + w * 0.32, y + h * 0.36, w * 0.29)
  hitX[hitN] = x
  hitY[hitN] = y
  hitR[hitN] = Math.max(w, h) / 2
  hitI[hitN] = i
  hitN++
  return true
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

// ---- view changes -------------------------------------------------------------------------

function setLevel(next: number, ax = W / 2, ay = H / 2) {
  const to = clampLevel(next)
  if (to === level) return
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

/** Centres the view on game units (x, z), optionally at a zoom level. */
function centreOn(x: number, z: number, atLevel?: number) {
  const at = worldToPx(props.map, x, z)
  cx = at.px
  cy = at.py
  glide = null
  viewMoved = true
  if (atLevel != null) setLevel(atLevel)
  dirty()
}

/** A newly opened map: the middle of its points at the game's opening zoom. */
function openMap() {
  const { px, py } = scene.value
  if (px.length) {
    let x0 = Infinity
    let x1 = -Infinity
    let y0 = Infinity
    let y1 = -Infinity
    for (let i = 0; i < px.length; i++) {
      x0 = Math.min(x0, px[i]!)
      x1 = Math.max(x1, px[i]!)
      y0 = Math.min(y0, py[i]!)
      y1 = Math.max(y1, py[i]!)
    }
    cx = (x0 + x1) / 2
    cy = (y0 + y1) / 2
  } else {
    cx = props.map.width / 2
    cy = props.map.height / 2
  }
  glide = null
  shownGroup = undefined
  level = GAME_ZOOM.openLevel
  if (zoomLevel.value !== level) zoomLevel.value = level
  viewMoved = true
  // The coarse levels first: the fallback under everything.
  for (let z = 0; z <= Math.min(2, props.map.maxZoom); z++) {
    const n = 2 ** z
    for (let c = 0; c < n; c++) {
      for (let r = 0; r < n; r++) {
        if (props.index.has(z, c, r)) image(tileUrl(props.map, z, c, r), true)
      }
    }
  }
  dirty()
}

watch(
  () => props.map.id,
  () => openMap(),
)
watch(
  () => [
    props.index,
    props.points,
    props.states,
    props.groups,
    props.floors,
    props.floorShapes,
    props.floor,
    props.kinds,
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
  dirty()
}
useResizeObserver(box, resize)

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

function hitAt(x: number, y: number, touch: boolean): MapPoint | null {
  const i = nearestHit(hitX, hitY, hitR, hitI, hitN, x, y, touch ? MIN_HIT.touch : MIN_HIT.mouse)
  return i >= 0 ? (scene.value.list[i] ?? null) : null
}

function onWheel(e: WheelEvent) {
  e.preventDefault()
  const step = wheelNotches(wheelRest, e.deltaY, e.deltaMode)
  wheelRest = step.rest
  if (!step.notches) return
  const at = ANCHOR_AT_CURSOR ? local(e) : { x: W / 2, y: H / 2 }
  setLevel(level + step.notches * GAME_ZOOM.wheelLevelPerNotch, at.x, at.y)
}

function onPointerDown(e: PointerEvent) {
  canvasRef.value!.setPointerCapture(e.pointerId)
  pointers.set(e.pointerId, local(e))
  moved = 0
  glide = null
  trail.length = 0
  if (pointers.size === 2) {
    const [a, b] = [...pointers.values()] as [{ x: number; y: number }, { x: number; y: number }]
    pinch = { d: Math.hypot(a.x - b.x, a.y - b.y) || 1, level }
  }
  dragging.value = true
}

function onPointerMove(e: PointerEvent) {
  const p = local(e)
  const last = pointers.get(e.pointerId)
  if (!last) {
    if (e.pointerType === 'mouse') hot.value = !!hitAt(p.x, p.y, false)
    return
  }
  pointers.set(e.pointerId, p)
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
  if (e.type === 'pointerup' && moved < 4 && !pointers.size) {
    emit('select', hitAt(p.x, p.y, e.pointerType !== 'mouse')?.id ?? null)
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
      setLevel(level - GAME_ZOOM.buttonLevelStep)
      break
    case '-':
    case '_':
      setLevel(level + GAME_ZOOM.buttonLevelStep)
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
  const start = zoomLevel.value
  openMap()
  if (start !== level) setLevel(start)
})

onBeforeUnmount(() => {
  cancelAnimationFrame(raf)
  canvasRef.value?.removeEventListener('wheel', onWheel)
  ctx = null
  for (const t of images.values()) {
    t.img.onload = null
    t.img.onerror = null
  }
  images.clear()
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
      class="absolute inset-0 block h-full w-full touch-none select-none outline-none focus-visible:ring-2 focus-visible:ring-accent focus-visible:ring-inset"
      :class="dragging ? 'cursor-grabbing' : hot ? 'cursor-pointer' : 'cursor-grab'"
      @pointerdown="onPointerDown"
      @pointermove="onPointerMove"
      @pointerup="onPointerUp"
      @pointercancel="onPointerUp"
      @keydown="onKey"
    />
  </div>
</template>
