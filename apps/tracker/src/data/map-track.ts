/**
 * Track left on /map (map-p2 T18, the user's ask of 2026-12-09; picks edge A
 * and ring 2 on the design page): the points of a tracked category not
 * found yet show at every zoom with a white-and-red ring, and those out of
 * view are pinned to the edge of the free map (the map less the floating
 * panels), each in its true direction, the nearest TRACK_EDGE_PINS as pins
 * and the rest counted in one chip per corner. Pure: the canvas
 * (components/map/MapCanvas.vue) draws from these. Sizes are CSS px.
 *
 * Every function here is called per frame or per change of marks, kinds or
 * the switch: they allocate nothing per call where it says so, and walk
 * only the tracked points, never every marker.
 */
import type { PointKind } from './map-types'
import type { PointState } from './map-model'
import { KIND_GROUP } from './map-page'

/** Off-screen tracked points drawn as their own edge pins at most (the nearest). */
export const TRACK_EDGE_PINS = 24

/** A tracked pin's size against a normal one; the selected and hovered pins' (the user: 1.3x). */
export const TRACK_SCALE = 1.15
export const SELECTED_SCALE = 1.3
export const HOVER_SCALE = 1.3
/** An edge pin's size against a normal pin (the design's 0.8, a touch bigger to tap). */
export const EDGE_PIN_SCALE = 0.85
/** How long a hovered pin takes to grow (ms); at once under reduced motion. */
export const HOVER_MS = 110

/**
 * Ring 2 (the user's pick): a red ring with a thin white ring outside it, so
 * it reads on land, sea, desert and dark whatever the red looks like (the
 * white ring and the size are the cue that is not hue).
 */
export const TRACK_RING = { red: '#dc2626', white: '#ffffff', redWidth: 3, whiteWidth: 1.5 } as const

// ---- the tracked set (rebuilt when marks, kinds or the switch change) ------------------------

/**
 * The marker kinds Track left follows: those switched on (`on`) whose group
 * (`groupOf`: kinds.json's group, 'chests' for the account's own chests) it
 * is on in (`trackIn`).
 */
export function trackedKindIds(
  on: ReadonlySet<number>,
  groupOf: (id: number) => string | undefined,
  trackIn: readonly string[],
): ReadonlySet<number> {
  const out = new Set<number>()
  if (!trackIn.length) return out
  for (const id of on) {
    const group = groupOf(id)
    if (group !== undefined && trackIn.includes(group)) out.add(id)
  }
  return out
}

/** The point kinds Track left follows: those switched on (`kinds`) whose menu group it is on in. */
export function trackedPointKinds(
  kinds: readonly PointKind[],
  trackIn: readonly string[],
): PointKind[] {
  return trackIn.length ? kinds.filter((kind) => trackIn.includes(KIND_GROUP[kind])) : []
}

/**
 * The marker indices (0 .. `length` − 1) of a tracked kind (`kinds`) not
 * found (`found` holds marker numbers: a chest Capture saw closed is not in
 * it, whatever its hand mark), in index order.
 */
export function trackedMarkers(
  n: ArrayLike<number>,
  kind: ArrayLike<number>,
  length: number,
  kinds: ReadonlySet<number>,
  found: ReadonlySet<number>,
): Int32Array {
  if (!kinds.size || !length) return new Int32Array(0)
  let count = 0
  const out = new Int32Array(length)
  for (let i = 0; i < length; i++) {
    if (kinds.has(kind[i]!) && !found.has(n[i]!)) out[count++] = i
  }
  return out.slice(0, count)
}

/** The point indices of a tracked kind that the account has not unlocked (`locked` only: unknown is not "left"). */
export function trackedPoints(
  points: readonly { id: number; kind: PointKind }[],
  kinds: ReadonlySet<PointKind>,
  states: ReadonlyMap<number, PointState>,
): Int32Array {
  if (!kinds.size || !points.length) return new Int32Array(0)
  const out = new Int32Array(points.length)
  let count = 0
  points.forEach((p, i) => {
    if (kinds.has(p.kind) && states.get(p.id) === 'locked') out[count++] = i
  })
  return out.slice(0, count)
}

/** A rectangle in CSS px of the canvas: left, top, right, bottom. */
export interface Rect {
  x0: number
  y0: number
  x1: number
  y1: number
}

/** The free map below this size (CSS px) is not shrunk further by an obstacle. */
const MIN_FREE = 96

/** Sides this much nearer (CSS px) lose to the ones the panel's shape points to. */
const SIDE_TIE = 6

/**
 * The map the floating panels leave free, in CSS px of a `width` × `height`
 * canvas: the whole box less `margin`, then each panel (`obstacles`, those
 * nearest an edge first) still inside it is cut away from the side of the
 * free map it is nearest (the rail from the left, then the flyout beside
 * it; the card and the zoom buttons from the right; a phone's card sheet
 * from the foot), a near tie settled by its shape (taller than wide against
 * the box: left or right; else top or foot). A cut that would leave less
 * than MIN_FREE either way is not made; the next nearest side is tried.
 */
export function freeRect(
  width: number,
  height: number,
  obstacles: readonly Rect[],
  margin = 8,
): Rect {
  const r: Rect = { x0: margin, y0: margin, x1: width - margin, y1: height - margin }
  if (!(r.x1 - r.x0 > MIN_FREE && r.y1 - r.y0 > MIN_FREE)) return r
  const gaps = (o: Rect): [keyof Rect, number, number][] => [
    ['x0', Math.max(0, o.x0 - r.x0), o.x1 + margin],
    ['x1', Math.max(0, r.x1 - o.x1), o.x0 - margin],
    ['y0', Math.max(0, o.y0 - r.y0), o.y1 + margin],
    ['y1', Math.max(0, r.y1 - o.y1), o.y0 - margin],
  ]
  const nearest = (o: Rect) => Math.min(...gaps(o).map((g) => g[1]))
  const list = obstacles
    .filter((o) => o.x1 > o.x0 && o.y1 > o.y0)
    .map((o) => ({ o, near: nearest(o) }))
    .sort((a, b) => a.near - b.near)
  for (const { o } of list) {
    if (o.x1 <= r.x0 || o.x0 >= r.x1 || o.y1 <= r.y0 || o.y0 >= r.y1) continue
    const tall = (o.y1 - o.y0) / height >= (o.x1 - o.x0) / width
    const sideways = (side: keyof Rect) => side === 'x0' || side === 'x1'
    // The sides its shape points to count SIDE_TIE nearer.
    const order = gaps(o)
      .map(([side, gap, to]) => [side, gap - (sideways(side) === tall ? SIDE_TIE : 0), to] as const)
      .sort((a, b) => a[1] - b[1])
    for (const [side, , to] of order) {
      const next = { ...r, [side]: to }
      if (next.x1 - next.x0 < MIN_FREE || next.y1 - next.y0 < MIN_FREE) continue
      r[side] = to
      break
    }
  }
  return r
}

// ---- the edge (per frame) -------------------------------------------------------------------

/** A corner chip's quarter: 0 top right, 1 bottom right, 2 bottom left, 3 top left (y down). */
export function quarterOf(dx: number, dy: number): number {
  if (dx >= 0) return dy < 0 ? 0 : 1
  return dy >= 0 ? 2 : 3
}

/**
 * The edge's layout, filled per frame into arrays made once (`edgeLayout`):
 * the pins (`count` of them: the tracked index, the spot on the edge, the
 * true direction as an angle, y down, 0 = right) and one chip per quarter
 * (`chipCount` 0 = none; `chipTarget` the nearest of its points).
 */
export interface EdgeLayout {
  count: number
  index: Int32Array
  x: Float64Array
  y: Float64Array
  angle: Float64Array
  chipCount: Int32Array
  chipTarget: Int32Array
  chipX: Float64Array
  chipY: Float64Array
  /** Off-screen tracked points this frame (pins + chips). */
  offscreen: number
}

export function edgeLayout(pins = TRACK_EDGE_PINS): EdgeLayout {
  return {
    count: 0,
    index: new Int32Array(pins),
    x: new Float64Array(pins),
    y: new Float64Array(pins),
    angle: new Float64Array(pins),
    chipCount: new Int32Array(4),
    chipTarget: new Int32Array(4),
    chipX: new Float64Array(4),
    chipY: new Float64Array(4),
    offscreen: 0,
  }
}

/** The edge's sizes: a pin's radius on the edge, the space between pins, a chip's half size. */
export interface EdgeSizes {
  /** How far a pin's centre stays inside the free map. */
  pad: number
  /** Centre to centre along the edge at least. */
  gap: number
  chipHalfW: number
  chipHalfH: number
}

export const EDGE_SIZES: EdgeSizes = { pad: 20, gap: 36, chipHalfW: 27, chipHalfH: 13 }

/** Scratch for `layoutEdge`, made once per size (allocation-free frames). */
export interface EdgeScratch {
  /** The chosen: tracked index and squared distance, nearest first. */
  pick: Int32Array
  pickD: Float64Array
  /** Per tracked point: 1 while chosen this frame (cleared after). */
  chosen: Uint8Array
  /** Per chosen pin: its side (0 top, 1 right, 2 bottom, 3 left) and place along it. */
  side: Uint8Array
  along: Float64Array
  /** Per chosen pin: 1 once it is merged into a chip. */
  merged: Uint8Array
  order: Int32Array
  /** Per quarter: the squared distance of its chip's nearest point. */
  chipD: Float64Array
}

export function edgeScratch(tracked: number, pins = TRACK_EDGE_PINS): EdgeScratch {
  return {
    pick: new Int32Array(pins),
    pickD: new Float64Array(pins),
    chosen: new Uint8Array(tracked),
    side: new Uint8Array(pins),
    along: new Float64Array(pins),
    merged: new Uint8Array(pins),
    order: new Int32Array(pins),
    chipD: new Float64Array(4),
  }
}

/**
 * Where a ray from (cx, cy) towards (tx, ty) leaves `r` shrunk by `pad`:
 * writes the spot into `out` ([x, y]) and returns its side (0 top, 1 right,
 * 2 bottom, 3 left).
 */
export function clampToEdge(
  cx: number,
  cy: number,
  tx: number,
  ty: number,
  r: Rect,
  pad: number,
  out: Float64Array | number[],
): number {
  const x0 = r.x0 + pad
  const x1 = Math.max(x0, r.x1 - pad)
  const y0 = r.y0 + pad
  const y1 = Math.max(y0, r.y1 - pad)
  const dx = tx - cx
  const dy = ty - cy
  let t = Infinity
  let side = 0
  if (dx > 0) {
    const s = (x1 - cx) / dx
    if (s < t) ((t = s), (side = 1))
  } else if (dx < 0) {
    const s = (x0 - cx) / dx
    if (s < t) ((t = s), (side = 3))
  }
  if (dy > 0) {
    const s = (y1 - cy) / dy
    if (s < t) ((t = s), (side = 2))
  } else if (dy < 0) {
    const s = (y0 - cy) / dy
    if (s < t) ((t = s), (side = 0))
  }
  if (!Number.isFinite(t)) t = 0
  t = Math.max(0, t)
  out[0] = Math.min(x1, Math.max(x0, cx + dx * t))
  out[1] = Math.min(y1, Math.max(y0, cy + dy * t))
  return side
}

const spot = new Float64Array(2)

/** The space kept between an edge pin or chip and a panel (CSS px), as `freeRect`'s margin. */
const EDGE_CLEAR = 8

/** Whether a spot can be seen: inside `view` and under none of the panels. */
function seen(x: number, y: number, view: Rect, obstacles: readonly Rect[]): boolean {
  if (x < view.x0 || x > view.x1 || y < view.y0 || y > view.y1) return false
  for (let k = 0; k < obstacles.length; k++) {
    const o = obstacles[k]!
    if (x >= o.x0 && x <= o.x1 && y >= o.y0 && y <= o.y1) return false
  }
  return true
}

/**
 * A pin or chip on side `s` (0 top, 1 right, 2 bottom, 3 left) of the free
 * rectangle, at `a` along that side and `c` across it, slid outwards as far
 * as the view and the panels beside it let it go: the free rectangle is the
 * largest plain box, but a panel shorter than the side leaves map beside it
 * (below the kinds panel, the map runs on to the rail), and the edge follows
 * that outline. `half` is its size across the side, `reach` along it.
 */
function slideOut(
  s: number,
  a: number,
  c: number,
  half: number,
  reach: number,
  view: Rect,
  obstacles: readonly Rect[],
): number {
  let lim =
    s === 0 ? view.y0 + half : s === 1 ? view.x1 - half : s === 2 ? view.y1 - half : view.x0 + half
  for (let k = 0; k < obstacles.length; k++) {
    const o = obstacles[k]!
    if (s % 2 === 0) {
      if (a + reach <= o.x0 || a - reach >= o.x1) continue
      const at = s === 0 ? o.y1 + EDGE_CLEAR + half : o.y0 - EDGE_CLEAR - half
      if (s === 0 ? at <= c + 0.5 && at > lim : at >= c - 0.5 && at < lim) lim = at
    } else {
      if (a + reach <= o.y0 || a - reach >= o.y1) continue
      const at = s === 3 ? o.x1 + EDGE_CLEAR + half : o.x0 - EDGE_CLEAR - half
      if (s === 3 ? at <= c + 0.5 && at > lim : at >= c - 0.5 && at < lim) lim = at
    }
  }
  // Never inwards of where the free rectangle put it.
  return s === 0 || s === 3 ? Math.min(lim, c) : Math.max(lim, c)
}

/**
 * The frame's edge: of the tracked points at screen (sx[i], sy[i]) for i in
 * 0 .. count − 1, those outside `free`; the nearest `out.index.length` to
 * the free map's centre become pins on its edge (nudged apart along their
 * side, at least `sizes.gap` apart, kept out of the corners the chips take;
 * a side with more than fit keeps its nearest), the rest are counted in
 * their quarter's chip, whose target is the nearest of them. Walks the
 * points twice and allocates nothing.
 *
 * With `view` (the canvas less its margin) and `obstacles` (the panels), a
 * point counts as off screen only when it is outside the view or under a
 * panel, and each pin and chip is then slid outwards from the free
 * rectangle's edge to the view's edge or the panel beside it (`slideOut`),
 * so the edge follows the panels' outline.
 */
export function layoutEdge(
  sx: ArrayLike<number>,
  sy: ArrayLike<number>,
  count: number,
  free: Rect,
  sizes: EdgeSizes,
  scratch: EdgeScratch,
  out: EdgeLayout,
  view?: Rect,
  obstacles?: readonly Rect[],
): EdgeLayout {
  const outline = view !== undefined && obstacles !== undefined
  const cx = (free.x0 + free.x1) / 2
  const cy = (free.y0 + free.y1) / 2
  const cap = Math.min(out.index.length, scratch.pick.length)
  const { pick, pickD, chosen } = scratch
  out.count = 0
  out.offscreen = 0
  out.chipCount.fill(0)
  out.chipTarget.fill(-1)
  // 1. The nearest `cap` outside, kept sorted (insertion into a short list).
  let picked = 0
  for (let i = 0; i < count; i++) {
    const x = sx[i]!
    const y = sy[i]!
    if (outline ? seen(x, y, view, obstacles) : inRect(free, x, y)) continue
    out.offscreen++
    const dx = x - cx
    const dy = y - cy
    const d = dx * dx + dy * dy
    if (picked === cap && !(d < pickD[cap - 1]!)) continue
    let at = picked === cap ? cap - 1 : picked++
    while (at > 0 && pickD[at - 1]! > d) {
      pick[at] = pick[at - 1]!
      pickD[at] = pickD[at - 1]!
      at--
    }
    pick[at] = i
    pickD[at] = d
  }
  for (let j = 0; j < picked; j++) chosen[pick[j]!] = 1
  // 2. Each chosen on its side; sides laid out one by one.
  const { side, along, merged, order } = scratch
  for (let j = 0; j < picked; j++) {
    const i = pick[j]!
    side[j] = clampToEdge(cx, cy, sx[i]!, sy[i]!, free, sizes.pad, spot)
    along[j] = side[j]! % 2 === 0 ? spot[0]! : spot[1]!
    merged[j] = 0
  }
  const zoneX = sizes.chipHalfW * 2 + 6
  const zoneY = sizes.chipHalfH * 2 + 6
  for (let s = 0; s < 4; s++) {
    const horizontal = s % 2 === 0
    const lo = horizontal ? free.x0 + zoneX : free.y0 + zoneY
    const hi = horizontal ? free.x1 - zoneX : free.y1 - zoneY
    // This side's pins, nearest first (pick's order), then capped to what fits.
    let n = 0
    for (let j = 0; j < picked; j++) if (side[j] === s) order[n++] = j
    if (!n) continue
    const fit = hi >= lo ? Math.floor((hi - lo) / sizes.gap) + 1 : 0
    for (let m = fit; m < n; m++) merged[order[m]!] = 1
    n = Math.min(n, fit)
    if (!n) continue
    // Sorted along the side (a short insertion sort), clamped into [lo, hi].
    for (let a = 0; a < n; a++) along[order[a]!] = Math.min(hi, Math.max(lo, along[order[a]!]!))
    for (let a = 1; a < n; a++) {
      const j = order[a]!
      let b = a
      while (b > 0 && along[order[b - 1]!]! > along[j]!) {
        order[b] = order[b - 1]!
        b--
      }
      order[b] = j
    }
    // Pushed apart forward, then back from the far end when they ran past it.
    for (let a = 1; a < n; a++) {
      const j = order[a]!
      along[j] = Math.max(along[j]!, along[order[a - 1]!]! + sizes.gap)
    }
    if (along[order[n - 1]!]! > hi) {
      along[order[n - 1]!] = hi
      for (let a = n - 2; a >= 0; a--) {
        const j = order[a]!
        along[j] = Math.min(along[j]!, along[order[a + 1]!]! - sizes.gap)
      }
    }
  }
  // 3. Pins out, nearest first; the merged and the rest into their quarter's chip.
  const across = (s: number) =>
    s === 0
      ? free.y0 + sizes.pad
      : s === 1
        ? free.x1 - sizes.pad
        : s === 2
          ? free.y1 - sizes.pad
          : free.x0 + sizes.pad
  const chipD = scratch.chipD
  for (let q = 0; q < 4; q++) chipD[q] = Infinity
  for (let j = 0; j < picked; j++) {
    const i = pick[j]!
    if (merged[j]) continue
    const k = out.count++
    const s = side[j]!
    out.index[k] = i
    const c = outline
      ? slideOut(s, along[j]!, across(s), sizes.pad, sizes.pad, view, obstacles)
      : across(s)
    out.x[k] = s % 2 === 0 ? along[j]! : c
    out.y[k] = s % 2 === 0 ? c : along[j]!
    out.angle[k] = Math.atan2(sy[i]! - cy, sx[i]! - cx)
  }
  const toChip = (i: number) => {
    const dx = sx[i]! - cx
    const dy = sy[i]! - cy
    const q = quarterOf(dx, dy)
    out.chipCount[q]!++
    const d = dx * dx + dy * dy
    if (d < chipD[q]!) {
      chipD[q] = d
      out.chipTarget[q] = i
    }
  }
  for (let j = 0; j < picked; j++) if (merged[j]) toChip(pick[j]!)
  if (out.offscreen > picked) {
    for (let i = 0; i < count; i++) {
      if (chosen[i]) continue
      const x = sx[i]!
      const y = sy[i]!
      if (outline ? seen(x, y, view, obstacles) : inRect(free, x, y)) continue
      toChip(i)
    }
  }
  for (let j = 0; j < picked; j++) chosen[pick[j]!] = 0
  // The chips at the free map's corners.
  for (let q = 0; q < 4; q++) {
    out.chipX[q] = q === 0 || q === 1 ? free.x1 - sizes.chipHalfW : free.x0 + sizes.chipHalfW
    out.chipY[q] = q === 0 || q === 3 ? free.y0 + sizes.chipHalfH : free.y1 - sizes.chipHalfH
    if (outline) {
      out.chipX[q] = slideOut(
        q === 0 || q === 1 ? 1 : 3,
        out.chipY[q]!,
        out.chipX[q]!,
        sizes.chipHalfW,
        sizes.chipHalfH,
        view,
        obstacles,
      )
    }
  }
  return out
}

/** Whether a spot is inside a rectangle (edges included). */
export const inRect = (r: Rect, x: number, y: number): boolean =>
  x >= r.x0 && x <= r.x1 && y >= r.y0 && y <= r.y1

/**
 * The hover's grown share (0 .. 1) `ms` after it began: eased out, done at
 * HOVER_MS; at once (1) under reduced motion.
 */
export function hoverGrowth(ms: number, reduced: boolean): number {
  if (reduced || !(ms < HOVER_MS)) return 1
  const t = Math.max(0, ms / HOVER_MS)
  return 1 - (1 - t) * (1 - t) * (1 - t)
}

/**
 * Whether the pointer still holds the hovered pin: it entered within the
 * normal radius `r`, and leaves only past the grown one (`r * HOVER_SCALE`),
 * so a growing pin never flickers at its edge.
 */
export function keepsHover(dx: number, dy: number, r: number): boolean {
  const grown = r * HOVER_SCALE
  return dx * dx + dy * dy <= grown * grown
}
