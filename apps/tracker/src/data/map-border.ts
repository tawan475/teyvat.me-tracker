/**
 * The map's border (design A, "like the game"): gi-cdn's border files
 * (`<host>/border/index.json` = `{rev, maps}`, `<host>/border/<rev>/<map>.json`
 * = `{v: 1, map, edge, inner}`), read and checked here; drawn by MapCanvas.
 *
 * A ring is a flat `[x0, z0, x1, z1, …]` in game units (integers), closed
 * implicitly. `edge` rings bound the open world (holes are rings too: the
 * outside is filled even-odd), `inner` rings are the thin second line.
 * Anything malformed is refused here (null), so nothing unreadable reaches
 * the draw loop.
 */
import { worldToPx } from './map-model'
import type { MapInfo } from './map-types'

/** The border files' format this build reads. */
export const BORDER_FORMAT = 1
/** A ring needs at least three points; files past these caps are refused. */
const MIN_RING = 6
const MAX_RINGS = 5_000
const MAX_NUMBERS = 2_000_000
/** Game units are within this of zero on every map (Teyvat spans about ±40,000). */
const MAX_COORD = 1_000_000

export interface BorderIndex {
  rev: string
  /** Map ids with a border file. */
  maps: string[]
}

export interface BorderFile {
  map: string
  edge: Int32Array[]
  inner: Int32Array[]
}

type Json = Record<string, unknown>
const isObject = (value: unknown): value is Json =>
  typeof value === 'object' && value !== null && !Array.isArray(value)

const REV = /^[0-9A-Za-z_-]{1,64}$/
const MAP_ID = /^[a-z0-9-]{1,64}$/

/** `index.json`, or null when malformed. */
export function parseBorderIndex(json: unknown): BorderIndex | null {
  if (!isObject(json)) return null
  const { rev, maps } = json
  if (typeof rev !== 'string' || !REV.test(rev)) return null
  if (!Array.isArray(maps) || maps.length > 1000) return null
  if (!maps.every((m) => typeof m === 'string' && MAP_ID.test(m))) return null
  return { rev, maps: [...new Set(maps as string[])] }
}

function readRings(value: unknown, budget: { numbers: number }): Int32Array[] | null {
  if (!Array.isArray(value) || value.length > MAX_RINGS) return null
  const out: Int32Array[] = []
  for (const ring of value) {
    if (!Array.isArray(ring) || ring.length < MIN_RING || ring.length % 2) return null
    budget.numbers += ring.length
    if (budget.numbers > MAX_NUMBERS) return null
    const nums = new Int32Array(ring.length)
    for (let i = 0; i < ring.length; i++) {
      const n: unknown = ring[i]
      if (!Number.isInteger(n) || Math.abs(n as number) > MAX_COORD) return null
      nums[i] = n as number
    }
    out.push(nums)
  }
  return out
}

/** A map's border file, or null when malformed, of another format, or of another map than `mapId`. */
export function parseBorderFile(json: unknown, mapId: string): BorderFile | null {
  if (!isObject(json) || json.v !== BORDER_FORMAT || json.map !== mapId) return null
  const budget = { numbers: 0 }
  const edge = readRings(json.edge, budget)
  const inner = readRings(json.inner, budget)
  if (!edge || !inner || !edge.length) return null
  return { map: mapId, edge, inner }
}

/** A ring in the map's picture px (`worldToPx`), as flat `[px0, py0, px1, py1, …]`. */
export function ringToPx(map: MapInfo, ring: ArrayLike<number>): Float64Array {
  const out = new Float64Array(ring.length)
  for (let i = 0; i + 1 < ring.length; i += 2) {
    const at = worldToPx(map, ring[i]!, ring[i + 1]!)
    out[i] = at.px
    out[i + 1] = at.py
  }
  return out
}

/**
 * The rectangle the outside fill starts from: the map's picture grown by ten
 * times its larger side on every side, so no view (the farthest zoom
 * included, with the centre at a corner) ever sees its edge.
 */
export function outsideRect(map: Pick<MapInfo, 'width' | 'height'>): {
  x: number
  y: number
  w: number
  h: number
} {
  const grow = 10 * Math.max(map.width, map.height)
  return { x: -grow, y: -grow, w: map.width + 2 * grow, h: map.height + 2 * grow }
}

/** Border geometry in picture px, ready to become paths (once per file). */
export interface BorderGeometry {
  mapId: string
  rect: { x: number; y: number; w: number; h: number }
  edge: Float64Array[]
  inner: Float64Array[]
}

export function borderGeometry(map: MapInfo, file: BorderFile): BorderGeometry {
  return {
    mapId: map.id,
    rect: outsideRect(map),
    edge: file.edge.map((r) => ringToPx(map, r)),
    inner: file.inner.map((r) => ringToPx(map, r)),
  }
}

/** Whether the edge is drawn as slowly wobbling bubbles (one switch: false = a plain soft edge). */
export const BORDER_BUBBLES = true

/**
 * The border's look (CSS px, not scaled by the zoom). Design A, third round
 * of the user's review: the outside is opaque (nothing of the tiles shows),
 * the map fades into it over a narrow, smooth band inside the edge, the edge
 * is a row of soft wobbling bubbles, and the stars outside twinkle one by one.
 */
export const BORDER_LOOK = {
  outside: 'rgb(7, 10, 26)',
  /**
   * The map fades out over `units` game units inside the edge, shown between
   * `min` and `max` CSS px wide: one stroke per device px at most `maxSteps`
   * (at least `minSteps`), alphas from `fadeAlphas` so the dark follows
   * `fadeDarkness` with no visible step.
   */
  fade: { units: 40, min: 3, max: 18, minSteps: 6, maxSteps: 40 },
  /**
   * The bubbles: rows of dark discs centred on the edge (so they reach
   * `radius` into the map), every `spacing` px along it, drifting `speed` px a
   * second (the rows opposite ways, so their union wobbles). Each disc gets
   * the fade's soft rim. Redrawn `fps` times a second while the edge is in view.
   */
  bubbles: {
    rows: [
      { radius: 6, spacing: 23, speed: 2.2 },
      { radius: 9.5, spacing: 37, speed: -1.5 },
    ],
    fps: 15,
    /** Their size at the farthest zoom (`bubbleScale`). */
    far: 0.55,
  },
  /**
   * The stars: `starsInCell` per `cell`-px square of the sky, drawn `fps`
   * times a second; the sky moves `parallax` of the map's pan.
   */
  stars: { cell: 60, fps: 24, parallax: 0.04, color: 'rgb(220, 245, 255)' },
} as const

/** The fade's width in CSS px at `screenPerUnit` screen px per game unit. */
export function fadeWidth(screenPerUnit: number): number {
  const { units, min, max } = BORDER_LOOK.fade
  return Math.min(max, Math.max(min, units * screenPerUnit))
}

/**
 * The bubbles' size (radius, spacing and drift alike) for a fade `width` CSS
 * px wide: `far` of their size at the narrowest fade (the map far out, where
 * full-size bubbles would eat the coasts), all of it at the widest.
 */
export function bubbleScale(width: number): number {
  const { min, max } = BORDER_LOOK.fade
  const { far } = BORDER_LOOK.bubbles
  const u = Math.min(1, Math.max(0, (width - min) / (max - min)))
  return far + (1 - far) * u
}

/** How many strokes draw a fade `width` CSS px wide at `dpr` (one per device px, clamped). */
export function fadeSteps(width: number, dpr: number): number {
  const { minSteps, maxSteps } = BORDER_LOOK.fade
  return Math.min(maxSteps, Math.max(minSteps, Math.ceil(width * dpr)))
}

/** The fade's darkness at `u` (0 on the edge, 1 where the map is untouched): 1 at the edge, eased to 0 with no slope at either end. */
export function fadeDarkness(u: number): number {
  const t = Math.min(1, Math.max(0, u))
  return 1 - t * t * (3 - 2 * t)
}

/**
 * The alphas of `n` strokes of one colour along the edge, stroke `i` (0-based)
 * reaching `(i + 1) / n` of the fade's width in: drawn over each other they
 * leave the band `i` (between `i / n` and `(i + 1) / n`) at
 * `fadeDarkness(i / n)`, so it is fully dark on the edge. The innermost
 * stroke is opaque.
 */
export function fadeAlphas(n: number): Float64Array {
  const out = new Float64Array(n)
  // Light let through by the strokes wider than the current one.
  let after = 1
  for (let i = n - 1; i >= 0; i--) {
    const through = 1 - fadeDarkness(i / n)
    out[i] = after > 0 ? 1 - through / after : 0
    after = through
  }
  return out
}

/** Cumulative length (picture px) along a flat ring at each point, closing segment last: `out[i]` at point i, `out[n]` the whole ring. */
export function ringLengths(ring: ArrayLike<number>): Float64Array {
  const n = ring.length / 2
  const out = new Float64Array(n + 1)
  for (let i = 1; i <= n; i++) {
    const a = (i - 1) * 2
    const b = (i % n) * 2
    out[i] = out[i - 1]! + Math.hypot(ring[b]! - ring[a]!, ring[b + 1]! - ring[a + 1]!)
  }
  return out
}

/** Whether picture px (`x`, `y`) is on the map: inside the edge rings, even-odd (a hole is outside). */
export function insideRings(rings: readonly ArrayLike<number>[], x: number, y: number): boolean {
  let inside = false
  for (const r of rings) {
    const n = r.length / 2
    for (let i = 0, j = n - 1; i < n; j = i++) {
      const yi = r[i * 2 + 1]!
      const yj = r[j * 2 + 1]!
      if (yi > y !== yj > y) {
        const xi = r[i * 2]!
        const xj = r[j * 2]!
        if (x < xi + ((y - yi) * (xj - xi)) / (yj - yi)) inside = !inside
      }
    }
  }
  return inside
}

/** Numbers per star in `starsInCell`'s output: x, y, radius, brightness, period (s), phase (0-1), depth. */
export const STAR_FIELDS = 7
/** At most this many stars in one cell. */
export const MAX_STARS_PER_CELL = 2

/** A 32-bit hash of an integer cell and a salt (murmur3's finaliser over a mix). */
function cellHash(cx: number, cy: number, salt: number): number {
  let h = Math.imul(cx | 0, 0x27d4eb2d) ^ Math.imul(cy | 0, 0x165667b1) ^ salt
  h = Math.imul(h ^ (h >>> 15), 0x85ebca6b)
  h = Math.imul(h ^ (h >>> 13), 0xc2b2ae35)
  return (h ^ (h >>> 16)) >>> 0
}

/** `starsInCell`'s random state: xorshift32 from the cell's hash (a module variable, so a call allocates nothing). */
let starSeed = 1
function next(): number {
  let s = starSeed
  s ^= s << 13
  s >>>= 0
  s ^= s >>> 17
  s ^= s << 5
  s >>>= 0
  starSeed = s
  return s / 0x1_0000_0000
}

/**
 * The stars of the sky's cell (`cx`, `cy`), each a square `cell` px wide:
 * 0-2 stars from a hash of the cell, so the sky is the same on every visit
 * and repeats nowhere. Writes `STAR_FIELDS` numbers per star into `out`
 * (x and y inside the cell, radius 0.5-1.4 px, brightness 0.3-1, twinkle
 * period 2-7 s, phase, depth: about a third twinkle clearly (0.55-0.85), the
 * rest barely (0-0.15)) and answers how many.
 */
export function starsInCell(cx: number, cy: number, cell: number, out: Float64Array): number {
  starSeed = cellHash(cx, cy, 0x2f6b1d) || 1
  const roll = next()
  const count = roll < 0.3 ? 0 : roll < 0.82 ? 1 : 2
  for (let i = 0; i < count; i++) {
    const o = i * STAR_FIELDS
    // Two stars of one cell keep to its two halves, so they never sit on each other.
    out[o] = count === 2 ? (i + next()) * (cell / 2) : next() * cell
    out[o + 1] = next() * cell
    const bright = next() < 0.07
    const size = next()
    out[o + 2] = bright ? 1.1 + size * 0.3 : 0.5 + size * size * size * 0.7
    out[o + 3] = bright ? 0.9 + next() * 0.1 : 0.3 + next() * 0.45
    out[o + 4] = 2 + next() * 5
    out[o + 5] = next()
    out[o + 6] = next() < 0.34 ? 0.55 + next() * 0.3 : next() * 0.15
  }
  return count
}

/**
 * A star's brightness at `t` seconds: its own period and phase, a short
 * bright peak and a longer dim stretch, never below `1 - depth` of it.
 */
export function twinkle(
  brightness: number,
  period: number,
  phase: number,
  depth: number,
  t: number,
): number {
  const c = 0.5 + 0.5 * Math.cos(2 * Math.PI * (t / period + phase))
  return brightness * (1 - depth * (1 - c * c * c))
}
