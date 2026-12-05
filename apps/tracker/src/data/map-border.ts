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

/**
 * The border's look (CSS px, not scaled by the zoom). Design A, reworked on
 * the user's review: no bright line; the map fades into the dark over a band
 * inside the edge, and the stars outside twinkle.
 */
export const BORDER_LOOK = {
  // 0.97: at 0.9 the unreleased placeholder land still showed as faint blocks.
  outside: 'rgba(7, 10, 26, 0.97)',
  /** One faint line where the map ends. */
  edge: { color: 'rgba(150, 225, 220, 0.22)', width: 1 },
  /**
   * The map fades out over `units` game units inside the edge, shown between
   * `min` and `max` CSS px wide: `steps` strokes of `color`, wider ones
   * reaching further in, so the dark builds up towards the edge.
   */
  fade: { units: 150, min: 10, max: 72, steps: 10, color: 'rgba(7, 10, 26, 0.26)' },
  /** The steady star tile (CSS px), its dot colour and dots per tile. */
  stars: { tile: 160, color: 'rgba(210, 255, 250, 0.3)', count: 10 },
  /**
   * The twinkling stars: two more layers of larger dots (own tile sizes and
   * seeds, so they never line up), each breathing between nearly nothing and
   * full strength over its own period (seconds).
   */
  twinkle: [
    {
      tile: 170,
      count: 12,
      seed: 0x51c3a7,
      size: 1.5,
      color: 'rgba(230, 255, 252, 0.9)',
      period: 2.3,
    },
    {
      tile: 210,
      count: 12,
      seed: 0x9d27e1,
      size: 1.8,
      color: 'rgba(230, 255, 252, 0.9)',
      period: 3.7,
    },
  ],
} as const

/** The fade's width in CSS px at `screenPerUnit` screen px per game unit. */
export function fadeWidth(screenPerUnit: number): number {
  const { units, min, max } = BORDER_LOOK.fade
  return Math.min(max, Math.max(min, units * screenPerUnit))
}

/**
 * The star tile's dots: `count` (x, y, radius) in a `tile`-px square from a
 * fixed seed, so every build and visit paints the same sky. Radii 0.5-0.75
 * (1-1.5 px across).
 */
export function starDots(tile: number, count: number, seed = 0x2f6b1d, size = 1): Float64Array {
  const out = new Float64Array(count * 3)
  let s = seed >>> 0
  const next = () => {
    // xorshift32
    s ^= s << 13
    s >>>= 0
    s ^= s >>> 17
    s ^= s << 5
    s >>>= 0
    return s / 0x1_0000_0000
  }
  for (let i = 0; i < count; i++) {
    out[i * 3] = next() * tile
    out[i * 3 + 1] = next() * tile
    out[i * 3 + 2] = (0.5 + next() * 0.25) * size
  }
  return out
}
