/**
 * The map's marker pins (design E, `MapViewE`): their look and geometry, and
 * the frame's walk over the markers in view. Pure: the canvas
 * (`components/map/MapCanvas.vue`, `map-pin-paint.ts`) draws from these.
 *
 * A pin is a round head with the game's icon inside, a ring, a tip under it
 * whose end sits on the marker's position, tier dots above chests and a
 * check badge once found. Sizes are CSS px.
 */
import type { MapInfo } from './map-types'
import { buildMarkerGrid, type MarkerGrid, type MarkerGroup, type MarkerKind } from './map-markers'
import { worldToPx } from './map-model'

/** The pin head's size (CSS px), and on a canvas narrower than PIN_NARROW_BELOW. */
export const PIN_HEAD = { wide: 30, narrow: 26 } as const
export const PIN_NARROW_BELOW = 640

/** The head's colour by default, by chest tier (1..4) and for two groups. */
export const PIN_FILL = '#2b3242'
export const PIN_TIER_FILL: readonly string[] = ['', '#5b6170', '#2f6fb3', '#7a45b8', '#c98a1c']
export const PIN_GROUP_FILL: Readonly<Record<string, string>> = {
  oculi: '#4a2f7a',
  specialties: '#2f5a3a',
}

/** Ring, tip and dot colours. */
export const PIN_LIGHT = '#f8fafc'
export const PIN_WHITE = '#ffffff'
export const PIN_BADGE = '#0f172a'
export const PIN_PIP_EDGE = 'rgba(15, 23, 42, 0.85)'
export const PIN_SHADOW = { color: 'rgba(0, 0, 0, 0.45)', y: 2, blur: 2 } as const

/** A found marker's pin opacity; a marker off the picked floor gets the points' dimming. */
export const PIN_FOUND_ALPHA = 0.3

/** At most this many pins a frame (the rest wait for a closer zoom). */
export const MARKER_DRAW_CAP = 4000

/** The head's size for a canvas `width` CSS px wide. */
export const pinHeadSize = (width: number): number =>
  width < PIN_NARROW_BELOW ? PIN_HEAD.narrow : PIN_HEAD.wide

/** A pin's head fill: chests by tier, oculi and specialties by group, else the default. */
export function pinFill(kind: Pick<MarkerKind, 'group' | 'tier'>): string {
  if (kind.tier && kind.tier >= 1 && kind.tier <= 4) return PIN_TIER_FILL[kind.tier]!
  return PIN_GROUP_FILL[kind.group] ?? PIN_FILL
}

/** Tier dots per row, top row first: 1 dot, 2 side by side, 3 as a triangle, 4 as a 2×2 square. */
export function pipRows(tier: number | undefined): readonly number[] {
  switch (tier) {
    case 1:
      return [1]
    case 2:
      return [2]
    case 3:
      return [1, 2]
    case 4:
      return [2, 2]
    default:
      return []
  }
}

/**
 * The icon a pin shows: the kind's own, except a found chest (`ref`
 * `chest.*`), which shows the open chest (`_Normal` → `_Open`). Undefined
 * for a kind with no icon (the plain dot pin).
 */
export function pinIcon(
  kind: Pick<MarkerKind, 'ref' | 'icon'>,
  found: boolean,
): string | undefined {
  if (!kind.icon) return undefined
  if (found && kind.ref.startsWith('chest.')) return kind.icon.replace('_Normal', '_Open')
  return kind.icon
}

/**
 * A pin's geometry for head size `d`, relative to the tip's end (0, 0), y
 * down: as `MapViewE` lays it out (the tip under the head, 1 px into it; the
 * dots 3 px over the head; the badge at the head's top right).
 */
export interface PinGeometry {
  d: number
  r: number
  /** The tip's height and half width. */
  tip: number
  tipHalf: number
  /** The head's centre y (negative: above the position). */
  headY: number
  /** The head's top y. */
  top: number
  /** The dots: size, gap, and the bottom of the lowest row. */
  pip: number
  pipGap: number
  pipBottom: number
  /** The found badge's centre and radius. */
  badgeX: number
  badgeY: number
  badgeR: number
  /** The hit circle: centred on the head, the head and its ring. */
  hitY: number
  hitR: number
}

export function pinGeometry(d: number): PinGeometry {
  const r = d / 2
  const tip = Math.round(d * 0.3)
  const headY = -(tip - 1) - r
  const top = headY - r
  return {
    d,
    r,
    tip,
    tipHalf: 6,
    headY,
    top,
    pip: 5,
    pipGap: 2,
    pipBottom: top - 3,
    // `.pin-badge`: 15 px, right -8 px and top -7 px of the head's box.
    badgeX: r + 8 - 7.5,
    badgeY: top - 7 + 7.5,
    badgeR: 7.5,
    hitY: headY,
    hitR: r + 2,
  }
}

/**
 * The underground badge (T28, after the game's pins): a round badge at the
 * head's bottom right with a white "stacked layers" glyph and a thin dark
 * outline, grey (`other`: the map shows another floor) or the accent
 * (`here`: the point's own floor), the grey darker than the accent so the
 * two differ in lightness too. Its diameter is `share` of the head, never
 * under `min` CSS px.
 */
export const UNDERGROUND_BADGE = {
  other: '#374151',
  outline: '#0f172a',
  glyph: '#ffffff',
  share: 0.4,
  min: 11,
} as const

/** The badge's radius (CSS px) on a mark `size` px across. */
export const undergroundRadius = (size: number): number =>
  Math.max(size * UNDERGROUND_BADGE.share, UNDERGROUND_BADGE.min) / 2

/** The badge's centre relative to the tip's end: on the head's rim, down and to the right. */
export function undergroundSpot(geo: PinGeometry): { x: number; y: number } {
  const o = geo.r * Math.SQRT1_2
  return { x: o, y: geo.headY + o }
}

/** The centres of the tier dots (x, y pairs) relative to the tip's end. */
export function pipCentres(tier: number | undefined, geo: PinGeometry): number[] {
  const rows = pipRows(tier)
  const out: number[] = []
  const step = geo.pip + geo.pipGap
  const height = rows.length * step - geo.pipGap
  rows.forEach((count, row) => {
    const y = geo.pipBottom - height + row * step + geo.pip / 2
    const width = count * step - geo.pipGap
    for (let j = 0; j < count; j++) out.push(-width / 2 + geo.pip / 2 + j * step, y)
  })
  return out
}

/**
 * How far a pin reaches from its position (CSS px): left/right, up and down,
 * with room for the ring, a wide icon (fit up to 1.5), the dots, the badge and
 * the shadow. The canvas sizes its pin pictures and its view margin by it.
 */
export function pinExtent(geo: PinGeometry): { side: number; up: number; down: number } {
  const icon = (geo.d * 1.5) / 2
  const side = Math.ceil(Math.max(geo.r + 5, geo.badgeX + geo.badgeR, icon) + 4)
  const above = Math.max(15, 7, 5, icon - geo.r)
  return { side, up: Math.ceil(-geo.top + above + 4), down: 6 }
}

// ---- the pin atlas's boxes ------------------------------------------------------------------

/** Atlas pages' side (device px): ~300 looks a page at a pixel ratio of 2. */
export const ATLAS_PAGE = 2048

/** A box in the atlas: its page and top-left corner (device px). */
export interface AtlasBox {
  page: number
  x: number
  y: number
  w: number
  h: number
}

/**
 * Where pictures go in the atlas: rows left to right on pages of `side`
 * px, a new page when one is full. A look painted again (its icon came)
 * keeps its box when the size is the same (`reuse`), so repaints never grow
 * the atlas. Pure (no canvas), so it can be tested.
 */
export class AtlasPacker {
  pages = 0
  private x = 0
  private y = 0
  private row = 0

  constructor(readonly side = ATLAS_PAGE) {}

  clear(): void {
    this.pages = 0
    this.x = this.y = this.row = 0
  }

  /** A box for a `w` × `h` picture (`reuse` when it is the same size), or null when it cannot fit a page. */
  place(w: number, h: number, reuse?: AtlasBox | null): AtlasBox | null {
    if (reuse && reuse.w === w && reuse.h === h && reuse.page < this.pages) return reuse
    if (w > this.side || h > this.side) return null
    if (this.x + w > this.side) {
      this.x = 0
      this.y += this.row
      this.row = 0
    }
    if (!this.pages || this.y + h > this.side) {
      this.pages++
      this.x = this.y = this.row = 0
    }
    const box = { page: this.pages - 1, x: this.x, y: this.y, w, h }
    this.x += w
    this.row = Math.max(this.row, h)
    return box
  }
}

// ---- the markers of a map, projected ---------------------------------------------------------

/** A group's points in picture px of one map (made once per group and map). */
export interface ProjectedGroup {
  group: MarkerGroup
  px: Float32Array
  py: Float32Array
}

export function projectMarkerGroup(map: MapInfo, group: MarkerGroup): ProjectedGroup {
  const px = new Float32Array(group.length)
  const py = new Float32Array(group.length)
  for (let i = 0; i < group.length; i++) {
    const at = worldToPx(map, group.x[i]!, group.z[i]!)
    px[i] = at.px
    py[i] = at.py
  }
  return { group, px, py }
}

/**
 * Every drawn group of a map as one list (so pins sort by y across groups),
 * with a grid whose cells list their points top to bottom, and where each
 * marker number sits.
 */
export interface MarkerScene {
  length: number
  n: Int32Array
  kind: Uint16Array
  floor: Int32Array
  px: Float32Array
  py: Float32Array
  grid: MarkerGrid
  /** Marker number → index. */
  at: Map<number, number>
}

export function buildMarkerScene(groups: readonly ProjectedGroup[]): MarkerScene {
  let length = 0
  for (const g of groups) length += g.group.length
  const n = new Int32Array(length)
  const kind = new Uint16Array(length)
  const floor = new Int32Array(length)
  const px = new Float32Array(length)
  const py = new Float32Array(length)
  let o = 0
  for (const g of groups) {
    n.set(g.group.n, o)
    kind.set(g.group.kind, o)
    floor.set(g.group.floor, o)
    px.set(g.px, o)
    py.set(g.py, o)
    o += g.group.length
  }
  const grid = buildMarkerGrid(px, py)
  // Each cell top to bottom, once: a frame then draws lower pins over higher ones without sorting.
  const { start, items } = grid
  for (let c = 0; c + 1 < start.length; c++) {
    const cell = items.subarray(start[c]!, start[c + 1]!)
    if (cell.length > 1) {
      const sorted = Array.from(cell).sort((a, b) => py[a]! - py[b]! || a - b)
      cell.set(sorted)
    }
  }
  const at = new Map<number, number>()
  for (let i = 0; i < length; i++) at.set(n[i]!, i)
  return { length, n, kind, floor, px, py, grid, at }
}

/** The frame's walk: how many indices it wrote, and whether it stopped at the cap. */
export interface MarkerWalk {
  count: number
  capped: boolean
}

/**
 * Writes into `out` the indices of the markers inside the picture-px
 * rectangle whose kind is showing (`alpha[kind] > 0`), cell by cell in grid
 * order (each cell top to bottom), leaving out marker number `skipN` (the
 * selected one, drawn last) and those `skip` flags (Track left's, drawn in
 * their own pass at every zoom). Stops at `cap` (or `out`'s length) and says
 * so when more were left. Allocates nothing.
 */
export function walkMarkers(
  scene: MarkerScene,
  x0: number,
  y0: number,
  x1: number,
  y1: number,
  alpha: ArrayLike<number>,
  skipN: number,
  out: Int32Array,
  result: MarkerWalk,
  cap = MARKER_DRAW_CAP,
  skip?: Uint8Array | null,
): MarkerWalk {
  const limit = Math.min(cap, out.length)
  result.count = 0
  result.capped = false
  const grid = scene.grid
  if (!(x0 <= x1 && y0 <= y1) || grid.cols === 0) return result
  const c0 = Math.max(0, Math.floor((x0 - grid.x0) / grid.cell))
  const c1 = Math.min(grid.cols - 1, Math.floor((x1 - grid.x0) / grid.cell))
  const r0 = Math.max(0, Math.floor((y0 - grid.y0) / grid.cell))
  const r1 = Math.min(grid.rows - 1, Math.floor((y1 - grid.y0) / grid.cell))
  const { start, items } = grid
  const { px, py, kind, n } = scene
  let count = 0
  for (let r = r0; r <= r1; r++) {
    for (let c = c0; c <= c1; c++) {
      const cell = r * grid.cols + c
      for (let k = start[cell]!, end = start[cell + 1]!; k < end; k++) {
        const i = items[k]!
        const x = px[i]!
        const y = py[i]!
        if (x < x0 || x > x1 || y < y0 || y > y1) continue
        if (!(alpha[kind[i]!]! > 0) || n[i] === skipN || skip?.[i]) continue
        if (count === limit) {
          result.count = count
          result.capped = true
          return result
        }
        out[count++] = i
      }
    }
  }
  result.count = count
  return result
}
