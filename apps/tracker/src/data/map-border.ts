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
  /** The edge made smooth (`softEdge`): what is drawn and cut. */
  soft: Float64Array[]
  inner: Float64Array[]
}

export function borderGeometry(map: MapInfo, file: BorderFile): BorderGeometry {
  return {
    mapId: map.id,
    rect: outsideRect(map),
    edge: file.edge.map((r) => ringToPx(map, r)),
    soft: softEdge(file.edge).map((r) => ringToPx(map, r)),
    inner: file.inner.map((r) => ringToPx(map, r)),
  }
}

/**
 * How the edge is drawn smooth (game units): the ring is resampled every
 * `spacing`, smoothed with a Gaussian of `sigma` (no polygon corner shows at
 * the nearest zoom), moved into the map by the farthest the smoothing pushed
 * it outside the file's edge (`slip`; so the cut never shows anything past
 * the edge), then by a gentle wobble of 0 to 2 × `wobble` made of `waves`
 * (wavelength, share), each a whole number of times around the ring.
 */
export const EDGE_SHAPE = {
  spacing: 8,
  sigma: 16,
  wobble: 2.5,
  waves: [
    [160, 0.5],
    [90, 0.33],
    [50, 0.17],
  ],
} as const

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
  // The smallest inset nearby, so a cape's clamp comes in gently and the curve never kinks.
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
      for (let j = -reach; j <= reach; j++) low = Math.min(low, inset[(((k + i + j) % m) + m) % m]!)
      const w = reach + 1 - Math.abs(i)
      d += low * w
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

/** Every edge ring of a file made smooth (`softenRing`), in game units. */
export function softEdge(rings: readonly ArrayLike<number>[]): Float64Array[] {
  const left = mapOnLeft(rings)
  return rings.map((r, i) => softenRing(r, left[i]!, i).ring)
}

/**
 * Which point of the smooth edge to keep (every `stride`-th, a power of two
 * up to 16) at `screenPerUnit` CSS px per game unit: points at most `gap` CSS
 * px apart (curves through their midpoints stay smooth), so the far views
 * stroke and fill far fewer.
 */
export function edgeStride(screenPerUnit: number, gap: number): number {
  const apart = EDGE_SHAPE.spacing * screenPerUnit
  if (!(apart > 0)) return 16
  return Math.min(16, Math.max(1, 2 ** Math.floor(Math.log2(gap / apart))))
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
 * The border's look (CSS px, not scaled by the zoom). Design A, fourth round
 * of the user's review: the outside is opaque (nothing of the tiles shows),
 * the edge is a smooth curve with a thin pale line on it, the map fades
 * into the dark like soft cloud over a wide band inside the edge, and the
 * stars outside twinkle one by one.
 */
export const BORDER_LOOK = {
  outside: 'rgb(7, 10, 26)',
  /** `outside` as numbers (the clouds' picture is painted in it). */
  outsideRgb: [7, 10, 26],
  /**
   * The fade: `units` game units inside the edge, shown between `min` and
   * `max` CSS px wide (the width), through edge points at most `gap` CSS px
   * apart. One stroke painted with the clouds, `body` of the width each side
   * of the edge, blurred by `soft` of the width; then one in the plain
   * outside colour, `core` of the width, blurred by `coreSoft`, so it is dark
   * right at the edge. Where canvases can't blur, each is stacked thin
   * strokes instead, one per `step` CSS px (`minSteps`-`maxSteps`), alphas
   * from `fadeAlphas`.
   */
  fade: {
    units: 95,
    min: 10,
    max: 48,
    gap: 6,
    body: 0.6,
    soft: 0.4,
    core: 0.3,
    coreSoft: 0.15,
    step: 3,
    minSteps: 4,
    maxSteps: 24,
  },
  /**
   * The clouds: a tiling noise picture (`size` px, `cells` lattice cells a
   * side), its alpha between `low` and 1, laid over the map turned by `turn`
   * radians, each lattice cell `feature` game units or `reach` times the
   * fade's width in game units, whichever is more.
   */
  clouds: { size: 256, cells: 16, feature: 110, reach: 1.2, low: 0.5, turn: 0.5 },
  /**
   * The line on the edge, through edge points at most `gap` CSS px apart:
   * strokes from the widest (glow) to the line itself, [CSS px, alpha].
   */
  line: {
    color: 'rgb(86, 206, 176)',
    gap: 3,
    strokes: [
      [8, 0.07],
      [1.5, 0.6],
    ],
  },
  /**
   * The stars: `starsInCell` per `cell`-px square of the sky, drawn `fps`
   * times a second; the sky moves `parallax` of the map's pan.
   */
  stars: { cell: 56, fps: 15, parallax: 0.04, color: 'rgb(220, 245, 255)' },
} as const

/** The fade's width in CSS px at `screenPerUnit` screen px per game unit. */
export function fadeWidth(screenPerUnit: number): number {
  const { units, min, max } = BORDER_LOOK.fade
  return Math.min(max, Math.max(min, units * screenPerUnit))
}

/** How many strokes draw a fade `width` CSS px wide at `perPx` px per CSS px (one per px, clamped). */
export function fadeSteps(width: number, perPx: number): number {
  const { minSteps, maxSteps } = BORDER_LOOK.fade
  return Math.min(maxSteps, Math.max(minSteps, Math.ceil(width * perPx)))
}

/**
 * The fade's darkness at `u` (0 on the edge, 1 where the map is untouched):
 * 1 at the edge, eased to 0 with no slope at either end, and light over its
 * inner half (a quarter dark at the middle).
 */
export function fadeDarkness(u: number): number {
  const t = Math.min(1, Math.max(0, u))
  const light = 1 - t * t * (3 - 2 * t)
  return light * light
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

/** The clouds' lattice cell in game units for a fade `reachUnits` game units wide. */
export function cloudFeature(reachUnits: number): number {
  const { feature, reach } = BORDER_LOOK.clouds
  return Math.max(feature, reach * reachUnits)
}

/**
 * The clouds' picture: `size` × `size` alphas (0-255) of value noise on a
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
 * period 2.5-6 s, phase, depth: about half twinkle clearly (0.55-0.9), the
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
    out[o + 4] = 2.5 + next() * 3.5
    out[o + 5] = next()
    out[o + 6] = next() < 0.5 ? 0.55 + next() * 0.35 : next() * 0.15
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
