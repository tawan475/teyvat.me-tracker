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
  /** The edge's brushed line (`edgeStrands`): its middle is what is cut and drawn, the two others widen it. */
  strands: EdgeStrands<Float64Array>[]
  /** The file's inner rings made smooth (`innerLine`), or none. */
  inner: Float64Array[]
}

export function borderGeometry(map: MapInfo, file: BorderFile): BorderGeometry {
  const steps = borderSteps(map, file)
  for (;;) {
    const step = steps.next()
    if (step.done) return step.value
  }
}

/**
 * `borderGeometry` in steps (one ring's smoothing, its brushing, the inner
 * line): the page runs one per task, so building a big map's border (tens of
 * ms, more on a slow phone) never holds a frame.
 */
export function* borderSteps(map: MapInfo, file: BorderFile): Generator<void, BorderGeometry> {
  const left = mapOnLeft(file.edge)
  const strands: EdgeStrands<Float64Array>[] = []
  for (let i = 0; i < file.edge.length; i++) {
    const soft = softenRing(file.edge[i]!, left[i]!, i).ring
    yield
    const s = edgeStrands(soft, left[i]!, i)
    strands.push({
      middle: ringToPx(map, s.middle),
      outer: ringToPx(map, s.outer),
      inner: ringToPx(map, s.inner),
    })
    yield
  }
  return {
    mapId: map.id,
    rect: outsideRect(map),
    edge: file.edge.map((r) => ringToPx(map, r)),
    strands,
    inner: innerLine(file.inner).map((r) => ringToPx(map, r)),
  }
}

/**
 * How the edge is drawn (game units): the ring is resampled every `spacing`,
 * smoothed with a Gaussian of `sigma` (no polygon corner shows at the nearest
 * zoom), moved into the map by the farthest the smoothing pushed it outside
 * the file's edge (`slip`; so the cut never shows anything past the edge),
 * then by a gentle wobble of 0 to 2 × `wobble` made of `waves` (wavelength,
 * share), each a whole number of times around the ring. `edgeStrands` then
 * brushes it: `crinkle` (`units` deep, from `waves` of noise plus a `nick`
 * here and there), and the line's two other strands `outer` and `inner`,
 * moved off the middle by noise up to `units` with `wavelength`, shaped by
 * `from`..`to` (a smoothstep of the noise, so long stretches stay thin).
 */
export const EDGE_SHAPE = {
  spacing: 4,
  /**
   * Then out of the map by `grow` (1.21.26, the user's pick "small move"): on a
   * Fontaine screenshot registered to ours the game's line ran ~20 screen px
   * (~30 game units) outside the fog's 0.5 contour. Where the edge bends round
   * the outside (a bay) tighter than `grow / FOLD`, it moves less, so the curve
   * never folds over itself.
   */
  grow: 30,
  sigma: 11,
  wobble: 2.5,
  waves: [
    [160, 0.5],
    [90, 0.33],
    [50, 0.17],
  ],
  crinkle: {
    units: 11,
    gain: 2,
    /** [wavelength, share, sharp]. */
    waves: [
      [16, 0.22, true],
      [44, 0.38, false],
      [130, 0.4, false],
    ],
    /** A nick every `every` units on average (one chance per cell), `depth` and `half` width ranges. */
    nick: { every: 200, chance: 0.5, depth: [2.5, 7], half: [3, 8] },
  },
  outer: { units: 5, wavelength: 110, from: 0.3, to: 0.95 },
  inner: { units: 2.4, wavelength: 70, from: 0.4, to: 1 },
} as const

/** How the file's inner rings are drawn: resampled every `spacing`, smoothed with a Gaussian of `sigma` (game units). */
export const INNER_SHAPE = { spacing: 8, sigma: 30 } as const

/** A closed ring resampled every `spacing` along it, and the ring's segment each new point lies on. */
export function resampleRing(
  ring: ArrayLike<number>,
  spacing: number,
): { points: Float64Array; segment: Int32Array } {
  const n = ring.length / 2
  const along = new Float64Array(n + 1)
  for (let i = 1; i <= n; i++) {
    const a = (i - 1) * 2
    const b = (i % n) * 2
    along[i] = along[i - 1]! + Math.hypot(ring[b]! - ring[a]!, ring[b + 1]! - ring[a + 1]!)
  }
  const length = along[n]!
  const m = Math.max(n, Math.round(length / spacing))
  const points = new Float64Array(m * 2)
  const segment = new Int32Array(m)
  let s = 0
  for (let k = 0; k < m; k++) {
    const d = (k * length) / m
    while (s < n - 1 && along[s + 1]! <= d) s++
    const a = s * 2
    const b = ((s + 1) % n) * 2
    const span = along[s + 1]! - along[s]!
    const t = span > 0 ? (d - along[s]!) / span : 0
    points[k * 2] = ring[a]! + (ring[b]! - ring[a]!) * t
    points[k * 2 + 1] = ring[a + 1]! + (ring[b + 1]! - ring[a + 1]!) * t
    segment[k] = s
  }
  return { points, segment }
}

/** A closed ring of `points` smoothed with a Gaussian `sigma` points wide (wrapping round). */
export function smoothRing(points: Float64Array, sigma: number): Float64Array {
  const m = points.length / 2
  const reach = Math.ceil(3 * sigma)
  const weights = new Float64Array(2 * reach + 1)
  let sum = 0
  for (let i = -reach; i <= reach; i++)
    sum += weights[i + reach] = Math.exp(-(i * i) / (2 * sigma * sigma))
  const out = new Float64Array(m * 2)
  for (let k = 0; k < m; k++) {
    let x = 0
    let y = 0
    for (let i = -reach; i <= reach; i++) {
      const q = (((k + i) % m) + m) % m
      const w = weights[i + reach]!
      x += points[q * 2]! * w
      y += points[q * 2 + 1]! * w
    }
    out[k * 2] = x / sum
    out[k * 2 + 1] = y / sum
  }
  return out
}

/** Whether the map lies to the left of each ring (walking its points in order), even-odd over all of them. */
export function mapOnLeft(rings: readonly ArrayLike<number>[]): boolean[] {
  return rings.map((r) => {
    for (let i = 0; i + 3 < r.length; i += 2) {
      const dx = r[i + 2]! - r[i]!
      const dy = r[i + 3]! - r[i + 1]!
      const len = Math.hypot(dx, dy)
      if (!len) continue
      const e = Math.min(0.01, len / 100) / len
      return insideRings(
        rings,
        (r[i]! + r[i + 2]!) / 2 - dy * e,
        (r[i + 1]! + r[i + 3]!) / 2 + dx * e,
      )
    }
    return true
  })
}

/** A 32-bit hash of an integer cell and a salt (murmur3's finaliser over a mix). */
function cellHash(cx: number, cy: number, salt: number): number {
  let h = Math.imul(cx | 0, 0x27d4eb2d) ^ Math.imul(cy | 0, 0x165667b1) ^ salt
  h = Math.imul(h ^ (h >>> 15), 0x85ebca6b)
  h = Math.imul(h ^ (h >>> 13), 0xc2b2ae35)
  return (h ^ (h >>> 16)) >>> 0
}

/**
 * Which side of the corner after segment `s` of `ring` the point (`x`, `y`)
 * is: positive on the left, by the sum of the two segments' unit normals.
 */
function cornerSide(ring: ArrayLike<number>, s: number, x: number, y: number): number {
  const n = ring.length / 2
  const a = s * 2
  const v = ((s + 1) % n) * 2
  const b = ((s + 2) % n) * 2
  const ux = ring[v]! - ring[a]!
  const uy = ring[v + 1]! - ring[a + 1]!
  const wx = ring[b]! - ring[v]!
  const wy = ring[b + 1]! - ring[v + 1]!
  const ul = Math.hypot(ux, uy) || 1
  const wl = Math.hypot(wx, wy) || 1
  const nx = -uy / ul - wy / wl
  const ny = ux / ul + wx / wl
  return (x - ring[v]!) * nx + (y - ring[v + 1]!) * ny
}

/**
 * One edge ring (game units) made smooth (`EDGE_SHAPE`): resampled, smoothed,
 * moved into the map (`mapLeft`: the map is left of the ring's direction) by
 * `slip`, the farthest any smoothed point lay outside the ring, and by the
 * wobble. `index` picks the wobble's phases.
 */
export function softenRing(
  ring: ArrayLike<number>,
  mapLeft: boolean,
  index: number,
  shape: typeof EDGE_SHAPE = EDGE_SHAPE,
): { ring: Float64Array; slip: number } {
  const { points, segment } = resampleRing(ring, shape.spacing)
  const smooth = smoothRing(points, shape.sigma / shape.spacing)
  const m = smooth.length / 2
  const n = ring.length / 2
  // The farthest a smoothed point lies outside the ring, against the segments near where it came from.
  const window = Math.ceil((3 * shape.sigma) / shape.spacing) + 1
  let slip = 0
  for (let k = 0; k < m; k++) {
    const px = smooth[k * 2]!
    const py = smooth[k * 2 + 1]!
    const first = segment[(((k - window) % m) + m) % m]!
    const last = segment[(k + window) % m]!
    const count = Math.min(n, ((((last - first) % n) + n) % n) + 1)
    let best = Infinity
    let side = 0
    for (let j = 0; j < count; j++) {
      const s = (first + j) % n
      const ax = ring[s * 2]!
      const ay = ring[s * 2 + 1]!
      const bx = ring[((s + 1) % n) * 2]!
      const by = ring[((s + 1) % n) * 2 + 1]!
      const dx = bx - ax
      const dy = by - ay
      const l2 = dx * dx + dy * dy
      const t = l2 ? Math.min(1, Math.max(0, ((px - ax) * dx + (py - ay) * dy) / l2)) : 0
      const d = Math.hypot(px - ax - t * dx, py - ay - t * dy)
      if (d < best) {
        best = d
        // Nearest to a corner: which side by the two segments' normals together (else a reflex corner reads wrong).
        side =
          t > 0 && t < 1
            ? dx * (py - ay) - dy * (px - ax)
            : t === 0
              ? cornerSide(ring, (s - 1 + n) % n, px, py)
              : cornerSide(ring, s, px, py)
      }
    }
    if (best < Infinity && side !== 0 && side > 0 !== mapLeft && best > slip) slip = best
  }
  // Inwards: the slip and the wobble, along each point's normal on the map's side.
  const out = new Float64Array(m * 2)
  const length = m * shape.spacing
  const turn = mapLeft ? 1 : -1
  const waves = shape.waves.map(([wavelength, share], w) => ({
    cycles: Math.max(1, Math.round(length / wavelength)),
    share,
    phase: (cellHash(index, w, 0x51ed27) / 0x1_0000_0000) * 2 * Math.PI,
  }))
  // Where the edge bends round the map (a cape), moving in by more than the bend's radius
  // would fold the curve over itself: there the inset stops at most `fold` of that radius.
  // (A cape's smoothed edge lies inside the file's edge already, so the slip isn't needed there.)
  const inset = new Float64Array(m)
  for (let k = 0; k < m; k++) {
    let w = 0
    for (const wave of waves)
      w += wave.share * Math.sin((2 * Math.PI * wave.cycles * k) / m + wave.phase)
    let most = slip + shape.wobble * (1 + w)
    const a = ((k - 1 + m) % m) * 2
    const b = ((k + 1) % m) * 2
    const ux = smooth[k * 2]! - smooth[a]!
    const uy = smooth[k * 2 + 1]! - smooth[a + 1]!
    const vx = smooth[b]! - smooth[k * 2]!
    const vy = smooth[b + 1]! - smooth[k * 2 + 1]!
    const cross = ux * vy - uy * vx
    if (cross !== 0 && cross > 0 === mapLeft) {
      const angle = Math.abs(Math.atan2(cross, ux * vx + uy * vy))
      const radius = (0.5 * (Math.hypot(ux, uy) + Math.hypot(vx, vy))) / angle
      most = Math.min(most, FOLD * radius)
    }
    inset[k] = most
  }
  // Outwards by `grow`, at a bay at most FOLD of its bend radius.
  const outward = new Float64Array(m)
  for (let k = 0; k < m; k++) {
    let most: number = shape.grow
    const a = ((k - 1 + m) % m) * 2
    const b = ((k + 1) % m) * 2
    const ux = smooth[k * 2]! - smooth[a]!
    const uy = smooth[k * 2 + 1]! - smooth[a + 1]!
    const vx = smooth[b]! - smooth[k * 2]!
    const vy = smooth[b + 1]! - smooth[k * 2 + 1]!
    const cross = ux * vy - uy * vx
    if (cross !== 0 && cross > 0 !== mapLeft) {
      const angle = Math.abs(Math.atan2(cross, ux * vx + uy * vy))
      const radius = (0.5 * (Math.hypot(ux, uy) + Math.hypot(vx, vy))) / angle
      most = Math.min(most, FOLD * radius)
    }
    outward[k] = most
  }
  clampToClearance(smooth, outward, mapLeft, shape.grow, shape.spacing)
  // The smallest inset (and outward move) nearby, so a clamp comes in gently and the curve never kinks.
  const reach = Math.ceil(shape.sigma / shape.spacing)
  for (let k = 0; k < m; k++) {
    const a = ((k - 1 + m) % m) * 2
    const b = ((k + 1) % m) * 2
    const tx = smooth[b]! - smooth[a]!
    const ty = smooth[b + 1]! - smooth[a + 1]!
    const tl = Math.hypot(tx, ty) || 1
    let d = 0
    let weight = 0
    for (let i = -reach; i <= reach; i++) {
      let low = Infinity
      let far = Infinity
      for (let j = -reach; j <= reach; j++) {
        const q = (((k + i + j) % m) + m) % m
        low = Math.min(low, inset[q]!)
        far = Math.min(far, outward[q]!)
      }
      const w = reach + 1 - Math.abs(i)
      d += (low - far) * w
      weight += w
    }
    d /= weight
    out[k * 2] = smooth[k * 2]! + (-ty / tl) * d * turn
    out[k * 2 + 1] = smooth[k * 2 + 1]! + (tx / tl) * d * turn
  }
  return { ring: out, slip }
}

/** At most this share of a cape's bend radius goes into the inset (`softenRing`). */
const FOLD = 0.6

/** At most this share of the clear way out goes into the outward move: the far side moves too. */
const CLEARANCE_SHARE = 0.45

/**
 * Where another stretch of the same ring faces a point across a narrow gap
 * (a channel between two coasts), the two sides moving out would meet: each
 * point's outward move is cut to `CLEARANCE_SHARE` of the distance to the
 * nearest point of the ring that lies outward of it, ignoring its own
 * stretch (points nearer than three moves along the ring). A grid of cells
 * `4 × grow` wide keeps it to the points around each one.
 */
function clampToClearance(
  smooth: Float64Array,
  outward: Float64Array,
  mapLeft: boolean,
  grow: number,
  spacing: number,
) {
  const m = smooth.length / 2
  if (!(grow > 0) || m < 8) return
  const reach = (2 * grow) / CLEARANCE_SHARE
  const cell = reach
  const cells = new Map<number, number[]>()
  const key = (cx: number, cy: number) => cx * 1_000_003 + cy
  for (let k = 0; k < m; k++) {
    const id = key(Math.floor(smooth[k * 2]! / cell), Math.floor(smooth[k * 2 + 1]! / cell))
    let list = cells.get(id)
    if (!list) cells.set(id, (list = []))
    list.push(k)
  }
  const own = Math.ceil((3 * grow) / spacing)
  const turn = mapLeft ? 1 : -1
  for (let k = 0; k < m; k++) {
    const x = smooth[k * 2]!
    const y = smooth[k * 2 + 1]!
    const a = ((k - 1 + m) % m) * 2
    const b = ((k + 1) % m) * 2
    const tx = smooth[b]! - smooth[a]!
    const ty = smooth[b + 1]! - smooth[a + 1]!
    const tl = Math.hypot(tx, ty) || 1
    // Outward: away from the map's side.
    const nx = (ty / tl) * turn
    const ny = (-tx / tl) * turn
    const cx = Math.floor(x / cell)
    const cy = Math.floor(y / cell)
    let clear = Infinity
    for (let i = -1; i <= 1; i++)
      for (let j = -1; j <= 1; j++) {
        const list = cells.get(key(cx + i, cy + j))
        if (!list) continue
        for (const q of list) {
          const along = Math.abs(q - k)
          if (Math.min(along, m - along) <= own) continue
          const dx = smooth[q * 2]! - x
          const dy = smooth[q * 2 + 1]! - y
          if (dx * nx + dy * ny <= 0) continue
          const d = Math.hypot(dx, dy)
          if (d < clear) clear = d
        }
      }
    if (clear < Infinity) outward[k] = Math.min(outward[k]!, CLEARANCE_SHARE * clear)
  }
}

/** Every edge ring of a file made smooth (`softenRing`), in game units. */
export function softEdge(rings: readonly ArrayLike<number>[]): Float64Array[] {
  const left = mapOnLeft(rings)
  return rings.map((r, i) => softenRing(r, left[i]!, i).ring)
}

/** Catmull-Rom between lattice values b and c (a before, d after) at t, kept in 0..1. */
function catmull(a: number, b: number, c: number, d: number, t: number): number {
  const v = b + 0.5 * t * (c - a + t * (2 * a - 5 * b + 4 * c - d + t * (3 * (b - c) + d - a)))
  return Math.min(1, Math.max(0, v))
}

/**
 * Smooth noise (0-1) at each of `m` points of a closed ring `spacing` apart:
 * random values on a lattice about `wavelength` apart (a whole number of cells
 * round the ring, so it closes with no seam), joined by Catmull-Rom curves,
 * or by straight lines when `sharp` (kinks, like a drawn outline).
 * Same `seed`, same noise.
 */
export function ringNoise(
  m: number,
  spacing: number,
  wavelength: number,
  seed: number,
  sharp = false,
): Float64Array {
  const cells = Math.max(3, Math.round((m * spacing) / wavelength))
  const at = (i: number) => cellHash(((i % cells) + cells) % cells, 0, seed) / 0x1_0000_0000
  const out = new Float64Array(m)
  for (let k = 0; k < m; k++) {
    const f = (k * cells) / m
    const i = Math.floor(f)
    out[k] = sharp
      ? at(i) + (at(i + 1) - at(i)) * (f - i)
      : catmull(at(i - 1), at(i), at(i + 1), at(i + 2), f - i)
  }
  return out
}

/** The three strands of the edge's line, as flat `[x0, y0, …]` rings. */
export interface EdgeStrands<T> {
  /** The brushed edge itself: the cut, and the line's middle. */
  middle: T
  /** The middle moved outwards by noise: where it is away from the middle, the line is wider out. */
  outer: T
  /** The middle moved inwards by noise. */
  inner: T
}

/**
 * The bend at point k of a closed ring: its radius (the two neighbours'
 * spacing over the turn) and whether the curve turns towards the left of its
 * direction. Infinity when straight.
 */
function bendAt(ring: Float64Array, k: number): { radius: number; left: boolean } {
  const m = ring.length / 2
  const a = ((k - 1 + m) % m) * 2
  const b = ((k + 1) % m) * 2
  const ux = ring[k * 2]! - ring[a]!
  const uy = ring[k * 2 + 1]! - ring[a + 1]!
  const vx = ring[b]! - ring[k * 2]!
  const vy = ring[b + 1]! - ring[k * 2 + 1]!
  const cross = ux * vy - uy * vx
  if (cross === 0) return { radius: Infinity, left: true }
  const angle = Math.abs(Math.atan2(cross, ux * vx + uy * vy))
  return { radius: (0.5 * (Math.hypot(ux, uy) + Math.hypot(vx, vy))) / angle, left: cross > 0 }
}

/**
 * A smooth edge ring (`softenRing`, game units, points `EDGE_SHAPE.spacing`
 * apart) brushed like the game's edge: the middle moved into the map by a
 * fine noise (`crinkle`: two waves and a few nicks; never out, so the cut
 * still hides nothing past the edge), and two strands moved off it along the
 * smooth curve's normals, out (`outer`) and in (`inner`), by slow noise that
 * is zero over long stretches: stroked together they make one line whose
 * width comes and goes like a brush stroke. Where the curve bends towards a
 * side by less than a few units, the moves towards that side stop at a share
 * of the bend's radius, so nothing folds. `index` picks the noise.
 */
export function edgeStrands(
  soft: Float64Array,
  mapLeft: boolean,
  index: number,
  shape: typeof EDGE_SHAPE = EDGE_SHAPE,
): EdgeStrands<Float64Array> {
  const m = soft.length / 2
  const { spacing, crinkle, outer, inner } = shape
  const seed = Math.imul(index + 1, 0x9e3779b1)
  // The crinkle: noise waves, then nicks.
  // The waves summed about zero (-1..1), spread by `gain` (a sum of noises keeps near its middle), then 0..units.
  const sum = new Float64Array(m)
  crinkle.waves.forEach(([wavelength, share, sharp], w) => {
    const noise = ringNoise(m, spacing, wavelength, seed ^ (0x3c6ef372 + w), sharp)
    for (let k = 0; k < m; k++) sum[k]! += share * (2 * noise[k]! - 1)
  })
  const depth = new Float64Array(m)
  for (let k = 0; k < m; k++)
    depth[k] = (crinkle.units * (1 + Math.min(1, Math.max(-1, crinkle.gain * sum[k]!)))) / 2
  const { every, chance, depth: deep, half } = crinkle.nick
  const nickCells = Math.max(1, Math.round((m * spacing) / every))
  for (let c = 0; c < nickCells; c++) {
    const h = (salt: number) => cellHash(c, index, seed ^ salt) / 0x1_0000_0000
    if (h(0x11) >= chance) continue
    const centre = ((c + h(0x22)) * m) / nickCells
    const d = deep[0] + (deep[1] - deep[0]) * h(0x33)
    const w = (half[0] + (half[1] - half[0]) * h(0x44)) / spacing
    for (let i = Math.floor(centre - w); i <= Math.ceil(centre + w); i++) {
      const u = (i - centre) / w
      if (Math.abs(u) >= 1) continue
      const bump = Math.cos((u * Math.PI) / 2)
      depth[((i % m) + m) % m]! += d * bump * bump
    }
  }
  const out = ringNoise(m, spacing, outer.wavelength, seed ^ 0x5bd1e995)
  const ins = ringNoise(m, spacing, inner.wavelength, seed ^ 0x1b873593)
  const ease = (from: number, to: number, v: number) => {
    const t = Math.min(1, Math.max(0, (v - from) / (to - from)))
    return t * t * (3 - 2 * t)
  }
  // How far a move may go into the map (inCap) and out (outCap) at each point: a share of the
  // bend's radius where the curve bends towards that side, the least over the points nearby
  // (so the cap comes in over a stretch and the moved curve never kinks or folds).
  const bendIn = new Float64Array(m).fill(Infinity)
  const bendOut = new Float64Array(m).fill(Infinity)
  for (let k = 0; k < m; k++) {
    const bend = bendAt(soft, k)
    // Bending towards the map (a cape): moves inwards are what could fold; towards the outside, moves out.
    if (bend.left === mapLeft) bendIn[k] = BEND_SHARE * bend.radius
    else bendOut[k] = BEND_SHARE * bend.radius
  }
  const near = Math.ceil(BEND_REACH / spacing)
  const leastNear = (v: Float64Array, k: number) => {
    let low = Infinity
    for (let j = -near; j <= near; j++) low = Math.min(low, v[(((k + j) % m) + m) % m]!)
    return low
  }
  const middle = new Float64Array(m * 2)
  const outerRing = new Float64Array(m * 2)
  const innerRing = new Float64Array(m * 2)
  // The map side's normal is the left one when the map is on the left.
  const turn = mapLeft ? 1 : -1
  for (let k = 0; k < m; k++) {
    const a = ((k - 1 + m) % m) * 2
    const b = ((k + 1) % m) * 2
    const tx = soft[b]! - soft[a]!
    const ty = soft[b + 1]! - soft[a + 1]!
    const tl = Math.hypot(tx, ty) || 1
    // Unit normal into the map.
    const nx = (-ty / tl) * turn
    const ny = (tx / tl) * turn
    const inCap = leastNear(bendIn, k)
    const outCap = leastNear(bendOut, k)
    const d = Math.min(depth[k]!, inCap)
    const x = soft[k * 2]! + nx * d
    const y = soft[k * 2 + 1]! + ny * d
    middle[k * 2] = x
    middle[k * 2 + 1] = y
    const o = Math.min(outer.units * ease(outer.from, outer.to, out[k]!), outCap)
    outerRing[k * 2] = x - nx * o
    outerRing[k * 2 + 1] = y - ny * o
    const i = Math.min(inner.units * ease(inner.from, inner.to, ins[k]!), Math.max(0, inCap - d))
    innerRing[k * 2] = x + nx * i
    innerRing[k * 2 + 1] = y + ny * i
  }
  return { middle, outer: outerRing, inner: innerRing }
}

/** Moves off the smooth edge stop at this share of a bend's radius towards their side, the least within `BEND_REACH` game units. */
const BEND_SHARE = 0.3
const BEND_REACH = 24

/**
 * The file's inner rings (the game's second line, at a steady distance
 * inside the edge) made smooth: resampled every `INNER_SHAPE.spacing` and
 * smoothed with a Gaussian of `sigma`, so its corners are round like the
 * game's. Game units.
 */
export function innerLine(rings: readonly ArrayLike<number>[]): Float64Array[] {
  const { spacing, sigma } = INNER_SHAPE
  return rings.map((r) => smoothRing(resampleRing(r, spacing).points, sigma / spacing))
}

/** The most points a stride (`edgeStride`) skips. */
export const MAX_STRIDE = 32

/**
 * Which point of the smooth edge to keep (every `stride`-th, a power of two
 * up to `MAX_STRIDE`) at `screenPerUnit` CSS px per game unit for points
 * `spacing` units apart: points at most `gap` CSS px apart (curves through
 * their midpoints stay smooth), so the far views stroke and fill far fewer.
 */
export function edgeStride(
  screenPerUnit: number,
  gap: number,
  spacing: number = EDGE_SHAPE.spacing,
): number {
  const apart = spacing * screenPerUnit
  if (!(apart > 0)) return MAX_STRIDE
  return Math.min(MAX_STRIDE, Math.max(1, 2 ** Math.floor(Math.log2(gap / apart))))
}

/** Points per chunk of a smooth ring in `ringChunks` (a multiple of every stride). */
export const EDGE_CHUNK = 32

/**
 * The bounding box of every `EDGE_CHUNK` points of a closed ring, the point
 * before and the point after included (a curve through midpoints near the
 * chunk stays inside it): `[minX, minY, maxX, maxY]` per chunk, so a view
 * finds the stretches near it without looking at every point.
 */
export function ringChunks(ring: Float64Array): Float64Array {
  const m = ring.length / 2
  const chunks = Math.ceil(m / EDGE_CHUNK)
  const out = new Float64Array(chunks * 4)
  for (let c = 0; c < chunks; c++) {
    let x0 = Infinity
    let y0 = Infinity
    let x1 = -Infinity
    let y1 = -Infinity
    const last = Math.min(m, (c + 1) * EDGE_CHUNK)
    for (let i = c * EDGE_CHUNK - 1; i <= last; i++) {
      const q = ((i % m) + m) % m
      const x = ring[q * 2]!
      const y = ring[q * 2 + 1]!
      if (x < x0) x0 = x
      if (x > x1) x1 = x
      if (y < y0) y0 = y
      if (y > y1) y1 = y
    }
    out[c * 4] = x0
    out[c * 4 + 1] = y0
    out[c * 4 + 2] = x1
    out[c * 4 + 3] = y1
  }
  return out
}

/**
 * The border's look, after the game's own edge (the user's video of it,
 * 2026-12-09). The map keeps its full colour up to the edge (no fade). The
 * edge is one bright line that looks brushed: its middle crinkles, its width
 * comes and goes (`edgeStrands`), and it grows with the zoom between `min`
 * and `max` CSS px (`units` game units). Around it a soft teal glow reaching
 * mostly out into the dark, stronger in some stretches than others (a noise
 * picture fixed to the map). A pale second line follows the file's inner
 * rings, smooth. The outside is a dark navy with large soft clouds and stars
 * that twinkle one by one.
 */
export const BORDER_LOOK = {
  outside: 'rgb(15, 20, 32)',
  /** The line, through points at most `gap` CSS px apart: its middle this wide, the band between its strands filled. */
  line: {
    color: 'rgb(78, 212, 214)',
    units: 3.4,
    min: 1.4,
    max: 9,
    gap: 5,
  },
  /**
   * The glow, `base` CSS px plus `units` game units (`min`-`max` CSS px; the
   * game's own glow grows slower than its zoom) out from the line,
   * through points at most `gap` CSS px apart: a stroke `wide` of that each
   * side of the line, blurred by `soft` of it, at `alpha`, laid only where
   * the map is cut away (so it is all outside), painted with a noise picture
   * (`size` px, `cells` lattice cells a side, alpha `low` to 1, turned `turn`
   * radians, each lattice cell `feature` game units or `reach` times the
   * glow's width in game units, whichever is more), so it is patchy along
   * the edge.
   */
  glow: {
    color: [44, 200, 214],
    // 1.21.26 (the user's pick): wider and steadier, read like the game's bright band.
    base: 20,
    units: 115,
    min: 24,
    max: 340,
    gap: 8,
    wide: 0.36,
    soft: 0.45,
    alpha: 1,
    size: 256,
    cells: 16,
    feature: 150,
    reach: 3,
    low: 0.3,
    turn: 0.5,
  },
  /** The inner line: `units` game units wide (`min`-`max` CSS px), soft strokes [share of that width, alpha]. */
  inner: {
    color: 'rgb(228, 236, 242)',
    units: 9,
    min: 1.3,
    max: 22,
    gap: 6,
    strokes: [
      [1, 0.13],
      [0.5, 0.18],
    ],
  },
  /**
   * The clouds outside: noise pictures (`size` px, `cells` cells a side) in
   * `color`, each layer [cell CSS px, turn, alpha], fixed to the sky (they
   * move with the stars' parallax).
   */
  nebula: {
    color: [50, 68, 88],
    size: 256,
    cells: 8,
    layers: [
      [230, 0.4, 0.5],
      [520, -0.9, 0.4],
    ],
  },
  /**
   * The stars: `starsInCell` per `cell`-px square of the sky, drawn `fps`
   * times a second; the sky moves `parallax` of the map's pan.
   */
  stars: {
    cell: 56,
    fps: 20,
    parallax: 0.04,
    color: 'rgb(220, 245, 255)',
    /** The sky's own slow move, CSS px a second (the user, 2026-12-10). */
    drift: [2.6, -1.1],
  },
  /**
   * The edge's motion (the user, 2026-12-10: "map border is static"): the
   * glow's patches flow `flow` game units a second along `turn`, and lights
   * `dash` game units long, `gap` apart, run along the line at `speed` game
   * units a second, `width` of the line wide, at `alpha` (each with a CSS px floor). The map canvas is
   * redrawn `fps` times a second while the edge is in view and motion is allowed.
   */
  motion: {
    fps: 20,
    flow: 22,
    light: {
      color: 'rgb(236, 255, 253)',
      dash: 60,
      gap: 420,
      speed: 55,
      width: 0.7,
      alpha: 0.9,
      /** CSS px floors: dash, gap, speed a second, width. */
      minDash: 22,
      minGap: 150,
      minSpeed: 26,
      minWidth: 2.2,
    },
  },
} as const

/** A size of `base` CSS px plus `units` game units at `screenPerUnit` CSS px per game unit, kept between `min` and `max` CSS px. */
export function zoomPx(
  look: { base?: number; units: number; min: number; max: number },
  screenPerUnit: number,
): number {
  const v = (look.base ?? 0) + look.units * screenPerUnit
  return Math.min(look.max, Math.max(look.min, Number.isFinite(v) ? v : look.min))
}

/** The glow's lattice cell in game units for a glow `reachUnits` game units wide. */
export function glowFeature(reachUnits: number): number {
  const { feature, reach } = BORDER_LOOK.glow
  return Math.max(feature, reach * reachUnits)
}

/**
 * A noise picture (the glow's patches and the clouds outside): `size` × `size` alphas (0-255) of value noise on a
 * `cells` × `cells` lattice plus one at twice that, wrapping at the picture's
 * edges (so it tiles with no seam), softened at both ends so there are clear
 * gaps and thick patches. Same `seed`, same picture.
 */
export function noiseTile(size: number, cells: number, seed: number): Uint8ClampedArray {
  const lattice = (c: number, salt: number) => {
    const v = new Float64Array(c * c)
    for (let y = 0; y < c; y++) {
      for (let x = 0; x < c; x++) v[y * c + x] = cellHash(x, y, seed ^ salt) / 0x1_0000_0000
    }
    return v
  }
  const octaves = [
    { c: cells, v: lattice(cells, 0x1b873593), w: 0.7 },
    { c: cells * 2, v: lattice(cells * 2, 0x6b43a9b5), w: 0.3 },
  ]
  const ease = (t: number) => t * t * (3 - 2 * t)
  const out = new Uint8ClampedArray(size * size)
  for (let y = 0; y < size; y++) {
    for (let x = 0; x < size; x++) {
      let value = 0
      for (const { c, v, w } of octaves) {
        const fx = (x / size) * c
        const fy = (y / size) * c
        const x0 = Math.floor(fx)
        const y0 = Math.floor(fy)
        const tx = ease(fx - x0)
        const ty = ease(fy - y0)
        const x1 = (x0 + 1) % c
        const y1 = (y0 + 1) % c
        const top = v[y0 * c + x0]! + (v[y0 * c + x1]! - v[y0 * c + x0]!) * tx
        const bottom = v[y1 * c + x0]! + (v[y1 * c + x1]! - v[y1 * c + x0]!) * tx
        value += w * (top + (bottom - top) * ty)
      }
      // 0.25..0.75 stretched to the whole range, eased.
      out[y * size + x] = Math.round(255 * ease(Math.min(1, Math.max(0, (value - 0.25) * 2))))
    }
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
export const MAX_STARS_PER_CELL = 3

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
 * 0-3 stars from a hash of the cell, so the sky is the same on every visit
 * and repeats nowhere. Writes `STAR_FIELDS` numbers per star into `out`
 * (x and y inside the cell, radius 0.7-2 px, brightness 0.5-1, twinkle
 * period 0.9-2.8 s, phase, depth: most twinkle clearly (0.7-1), the
 * rest barely (0-0.15)) and answers how many.
 */
export function starsInCell(cx: number, cy: number, cell: number, out: Float64Array): number {
  starSeed = cellHash(cx, cy, 0x2f6b1d) || 1
  const roll = next()
  const count = roll < 0.15 ? 0 : roll < 0.5 ? 1 : roll < 0.85 ? 2 : 3
  for (let i = 0; i < count; i++) {
    const o = i * STAR_FIELDS
    // Stars of one cell keep to their own column of it, so they never sit on each other.
    out[o] = (i + next()) * (cell / count)
    out[o + 1] = next() * cell
    const bright = next() < 0.08
    const size = next()
    out[o + 2] = bright ? 1.5 + size * 0.5 : 0.7 + size * size * 0.8
    out[o + 3] = bright ? 0.9 + next() * 0.1 : 0.5 + next() * 0.4
    out[o + 4] = 0.9 + next() * 1.9
    out[o + 5] = next()
    out[o + 6] = next() < 0.7 ? 0.7 + next() * 0.3 : next() * 0.15
  }
  return count
}

/**
 * A star's brightness at `t` seconds: its own period and phase, a little
 * shorter bright than dim, never below `1 - depth` of it.
 */
export function twinkle(
  brightness: number,
  period: number,
  phase: number,
  depth: number,
  t: number,
): number {
  const c = 0.5 + 0.5 * Math.cos(2 * Math.PI * (t / period + phase))
  return brightness * (1 - depth * (1 - c * c))
}
