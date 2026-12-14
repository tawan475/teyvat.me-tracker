import { describe, expect, it } from 'vitest'
import {
  borderGeometry,
  borderSteps,
  edgeStride,
  edgeStrands,
  EDGE_CHUNK,
  EDGE_SHAPE,
  glowFeature,
  innerLine,
  INNER_SHAPE,
  insideRings,
  MAX_STRIDE,
  mapOnLeft,
  noiseTile,
  outsideRect,
  parseBorderFile,
  parseBorderIndex,
  resampleRing,
  ringChunks,
  ringNoise,
  ringToPx,
  smoothRing,
  softEdge,
  softenRing,
  starsInCell,
  twinkle,
  zoomPx,
  BORDER_LOOK,
  MAX_STARS_PER_CELL,
  STAR_FIELDS,
} from '../map-border'
import { BORDER_RETRY_MS, createBorderLoader } from '../map-border-data'
import { worldToPx } from '../map-model'
import type { MapInfo } from '../map-types'

// A made-up map (the shape of game data's map rows; the numbers are not a real map's).
const MAP = {
  id: 'teyvat',
  scene: 3,
  rev: 'aaaaaaaa',
  tile: 512,
  maxZoom: 7,
  ppu: 2,
  xOrigin: 12288,
  zOrigin: 16384,
  width: 45056,
  height: 38912,
} as unknown as MapInfo

const square = [0, 0, 100, 0, 100, 100, 0, 100]
const FILE = {
  v: 1,
  map: 'teyvat',
  edge: [square, [10, 10, 20, 10, 20, 20]],
  inner: [[5, 5, 95, 5, 95, 95]],
}

describe('parseBorderIndex', () => {
  it('reads the pointer', () => {
    expect(parseBorderIndex({ rev: 'ab12cd34', maps: ['teyvat', 'chasm', 'teyvat'] })).toEqual({
      rev: 'ab12cd34',
      maps: ['teyvat', 'chasm'],
    })
    expect(parseBorderIndex({ rev: 'x', maps: [] })).toEqual({ rev: 'x', maps: [] })
  })
  it('refuses bad shapes', () => {
    for (const bad of [
      null,
      [],
      'index',
      { maps: ['teyvat'] },
      { rev: '', maps: [] },
      { rev: '../x', maps: [] },
      { rev: 'a/b', maps: [] },
      { rev: 7, maps: [] },
      { rev: 'a', maps: 'teyvat' },
      { rev: 'a', maps: [1] },
      { rev: 'a', maps: ['../teyvat'] },
      { rev: 'a', maps: ['Teyvat'] },
    ]) {
      expect(parseBorderIndex(bad)).toBeNull()
    }
  })
})

describe('parseBorderFile', () => {
  it('reads a file into integer rings', () => {
    const file = parseBorderFile(FILE, 'teyvat')!
    expect(file.map).toBe('teyvat')
    expect(file.edge.map((r) => [...r])).toEqual(FILE.edge)
    expect(file.inner.map((r) => [...r])).toEqual(FILE.inner)
    expect(file.edge[0]).toBeInstanceOf(Int32Array)
  })
  it('takes a file without inner lines', () => {
    expect(parseBorderFile({ ...FILE, inner: [] }, 'teyvat')?.inner).toEqual([])
  })
  it('refuses bad shapes, other formats and other maps', () => {
    const bad: unknown[] = [
      null,
      [],
      { ...FILE, v: 2 },
      { ...FILE, v: '1' },
      { ...FILE, map: 'chasm' },
      { ...FILE, edge: [] },
      { ...FILE, edge: undefined },
      { ...FILE, inner: undefined },
      { ...FILE, edge: [[0, 0, 1, 1]] },
      { ...FILE, edge: [[0, 0, 1, 1, 2]] },
      { ...FILE, edge: [[0, 0, 1, 1, 2, 2.5]] },
      { ...FILE, edge: [[0, 0, 1, 1, 2, '2']] },
      { ...FILE, edge: [[0, 0, 1, 1, 2, null]] },
      { ...FILE, edge: [[0, 0, 1, 1, 2, 2e9]] },
      { ...FILE, edge: [{ 0: 1 }] },
      { ...FILE, inner: [[0, 0, 1, 1]] },
      { ...FILE, edge: Array.from({ length: 5001 }, () => square) },
    ]
    for (const b of bad) expect(parseBorderFile(b, 'teyvat')).toBeNull()
  })
})

describe('geometry', () => {
  it('turns a ring into picture px with worldToPx', () => {
    const px = ringToPx(MAP, [100, -200, 300, 400])
    const a = worldToPx(MAP, 100, -200)
    const b = worldToPx(MAP, 300, 400)
    expect([...px]).toEqual([a.px, a.py, b.px, b.py])
  })
  it('grows the outside rectangle far past the map on every side', () => {
    const r = outsideRect(MAP)
    expect(r.x).toBeLessThan(-MAP.width * 5)
    expect(r.y).toBeLessThan(-MAP.height * 5)
    expect(r.x + r.w).toBeGreaterThan(MAP.width * 6)
    expect(r.y + r.h).toBeGreaterThan(MAP.height * 6)
  })
  it('builds every ring of a file', () => {
    const geo = borderGeometry(MAP, parseBorderFile(FILE, 'teyvat')!)
    expect(geo.mapId).toBe('teyvat')
    expect(geo.edge).toHaveLength(2)
    expect(geo.inner).toHaveLength(1)
    expect([...geo.edge[0]!]).toEqual([...ringToPx(MAP, square)])
    expect(geo.strands).toHaveLength(2)
    const left = mapOnLeft(FILE.edge)[0]!
    const brushed = edgeStrands(softEdge(FILE.edge)[0]!, left, 0)
    expect([...geo.strands[0]!.middle]).toEqual([...ringToPx(MAP, brushed.middle)])
    expect([...geo.strands[0]!.outer]).toEqual([...ringToPx(MAP, brushed.outer)])
    expect([...geo.strands[0]!.inner]).toEqual([...ringToPx(MAP, brushed.inner)])
    expect([...geo.inner[0]!]).toEqual([...ringToPx(MAP, innerLine(FILE.inner)[0]!)])
  })
  it('gives the same geometry built in steps as at once', () => {
    const file = parseBorderFile(FILE, 'teyvat')!
    const steps = borderSteps(MAP, file)
    let n = 0
    let step = steps.next()
    while (!step.done) {
      n++
      step = steps.next()
    }
    // Two steps per edge ring.
    expect(n).toBe(4)
    const once = borderGeometry(MAP, file)
    expect(step.value.strands.map((s) => [...s.middle])).toEqual(
      once.strands.map((s) => [...s.middle]),
    )
    expect(step.value.inner.map((r) => [...r])).toEqual(once.inner.map((r) => [...r]))
  })
})

/** A made-up coast: a 2,000-unit square with a notch and a spike, sharp corners both ways, anticlockwise. */
const COAST = [
  0, 0, 2000, 0, 2000, 900, 1500, 900, 1500, 1100, 2000, 1100, 2000, 2000, 1200, 2000, 1000, 2200,
  800, 2000, 0, 2000,
]
const distanceTo = (r: number[], x: number, y: number) => {
  let best = Infinity
  const n = r.length / 2
  for (let i = 0; i < n; i++) {
    const a = i * 2
    const b = ((i + 1) % n) * 2
    const dx = r[b]! - r[a]!
    const dy = r[b + 1]! - r[a + 1]!
    const t = Math.max(
      0,
      Math.min(1, ((x - r[a]!) * dx + (y - r[a + 1]!) * dy) / (dx * dx + dy * dy)),
    )
    best = Math.min(best, Math.hypot(x - r[a]! - t * dx, y - r[a + 1]! - t * dy))
  }
  return best
}
const reversed = (r: number[]) => {
  const out: number[] = []
  for (let i = r.length - 2; i >= 0; i -= 2) out.push(r[i]!, r[i + 1]!)
  return out
}

/** The edge without the outward move, for the shape's other rules. */
const NO_GROW = { ...EDGE_SHAPE, grow: 0 } as unknown as typeof EDGE_SHAPE

describe('the smooth edge', () => {
  it('resamples a ring evenly, every point on the segment it names', () => {
    const { points, segment } = resampleRing([0, 0, 100, 0, 100, 100, 0, 100], 10)
    expect(points.length / 2).toBe(40)
    for (let k = 0; k < 40; k++) {
      const s = segment[k]!
      const x = points[k * 2]!
      const y = points[k * 2 + 1]!
      // Point k is k*10 along: on side s.
      expect(s).toBe(Math.floor(k / 10))
      expect(Math.hypot(x - [0, 100, 100, 0][s]!, y - [0, 0, 100, 100][s]!)).toBeCloseTo(
        (k % 10) * 10,
        9,
      )
    }
  })

  it('smooths a ring without moving a circle', () => {
    const circle = new Float64Array(400)
    for (let k = 0; k < 200; k++) {
      circle[k * 2] = 1000 * Math.cos((2 * Math.PI * k) / 200)
      circle[k * 2 + 1] = 1000 * Math.sin((2 * Math.PI * k) / 200)
    }
    const out = smoothRing(circle, 2)
    for (let k = 0; k < 200; k++) {
      expect(Math.hypot(out[k * 2]!, out[k * 2 + 1]!)).toBeGreaterThan(997)
    }
  })

  it('knows which side of each ring the map is on, holes included', () => {
    expect(mapOnLeft([COAST])).toEqual([true])
    expect(mapOnLeft([reversed(COAST)])).toEqual([false])
    const hole = [300, 300, 600, 300, 600, 600, 300, 600]
    expect(mapOnLeft([COAST, hole])).toEqual([true, false])
  })

  it('stays inside the edge and close to it, and has no sharp turn (no grow)', () => {
    for (const ring of [COAST, reversed(COAST)]) {
      const left = mapOnLeft([ring])[0]!
      const { ring: soft, slip } = softenRing(ring, left, 0, NO_GROW)
      expect(slip).toBeGreaterThan(0)
      expect(slip).toBeLessThan(EDGE_SHAPE.sigma)
      const m = soft.length / 2
      let outside = 0
      let worstTurn = 0
      for (let k = 0; k < m; k++) {
        const x = soft[k * 2]!
        const y = soft[k * 2 + 1]!
        if (!insideRings([ring], x, y)) {
          outside++
          expect(distanceTo(ring, x, y)).toBeLessThan(3)
        }
        const a = ((k - 1 + m) % m) * 2
        const b = ((k + 1) % m) * 2
        const t1 = Math.atan2(y - soft[a + 1]!, x - soft[a]!)
        const t2 = Math.atan2(soft[b + 1]! - y, soft[b]! - x)
        let turn = Math.abs(t2 - t1)
        if (turn > Math.PI) turn = 2 * Math.PI - turn
        worstTurn = Math.max(worstTurn, turn)
      }
      // At most a point or two at the spike's tip pokes out, by under 3 units.
      expect(outside / m).toBeLessThan(0.01)
      // A polygon corner turns 90 degrees or more; the smooth edge turns a little per point.
      expect(worstTurn).toBeLessThan(0.6)
      // Within the slip and the wobble of the edge: the corner (2000, 0) is close by.
      let nearest = Infinity
      for (let k = 0; k < m; k++)
        nearest = Math.min(nearest, Math.hypot(soft[k * 2]! - 2000, soft[k * 2 + 1]!))
      expect(nearest).toBeLessThan(slip + 2 * EDGE_SHAPE.wobble + 2 * EDGE_SHAPE.sigma)
    }
  })

  it('moves out by about `grow`, less in a tight bay, and never crosses itself', () => {
    for (const ring of [COAST, reversed(COAST)]) {
      const left = mapOnLeft([ring])[0]!
      const soft = softenRing(ring, left, 0).ring
      const m = soft.length / 2
      let outside = 0
      let farthest = 0
      for (let k = 0; k < m; k++) {
        const x = soft[k * 2]!
        const y = soft[k * 2 + 1]!
        if (insideRings([ring], x, y)) continue
        outside++
        farthest = Math.max(farthest, distanceTo(ring, x, y))
      }
      // Most of the edge is now past the file's line, by up to `grow`.
      expect(outside / m).toBeGreaterThan(0.6)
      expect(farthest).toBeLessThanOrEqual(EDGE_SHAPE.grow + 1)
      expect(farthest).toBeGreaterThan(EDGE_SHAPE.grow * 0.6)
      expect(selfCrossings(soft)).toBe(0)
    }
    // A bay 20 units wide: both sides moving out 30 would cross; the clamp keeps them apart.
    const bay = [0, 0, 1000, 0, 1000, 1000, 520, 1000, 520, 400, 500, 400, 500, 1000, 0, 1000]
    for (const ring of [bay, reversed(bay)]) {
      const left = mapOnLeft([ring])[0]!
      expect(selfCrossings(softenRing(ring, left, 0).ring)).toBe(0)
    }
  })

  it('is the same every time', () => {
    expect([...softEdge([COAST])[0]!]).toEqual([...softEdge([COAST])[0]!])
  })

  it('keeps points at most the gap apart when far out', () => {
    // Points 4 units apart.
    expect(edgeStride(2, 2)).toBe(1)
    expect(edgeStride(0.25, 2)).toBe(2)
    expect(edgeStride(0.1, 2)).toBe(4)
    expect(edgeStride(0.046, 2)).toBe(8)
    expect(edgeStride(0.046, 6)).toBe(32)
    expect(edgeStride(0.001, 2)).toBe(MAX_STRIDE)
    expect(edgeStride(0, 2)).toBe(MAX_STRIDE)
    // Another spacing (the inner line's).
    expect(edgeStride(0.25, 2, 8)).toBe(1)
    for (const perUnit of [0.01, 0.05, 0.2, 1, 3]) {
      const stride = edgeStride(perUnit, 3)
      expect(EDGE_CHUNK % stride).toBe(0)
      if (stride > 1 && stride < MAX_STRIDE)
        expect(stride * EDGE_SHAPE.spacing * perUnit).toBeLessThanOrEqual(3)
    }
  })

  it('boxes every chunk of a ring with its neighbours', () => {
    const m = 70
    const ring = new Float64Array(m * 2)
    for (let i = 0; i < m; i++) {
      ring[i * 2] = i
      ring[i * 2 + 1] = 100 - i
    }
    const boxes = ringChunks(ring)
    expect(boxes.length).toBe(Math.ceil(m / EDGE_CHUNK) * 4)
    // Chunk 1 holds points 32..63 and touches 31 and 64.
    expect([...boxes.slice(4, 8)]).toEqual([31, 36, 64, 69])
    // The last chunk (64..69) wraps to point 0 after it.
    expect([...boxes.slice(8, 12)]).toEqual([0, 31, 69, 100])
  })
})

/** Whether two segments cross (not at a shared end). */
const cross = (r: ArrayLike<number>, i: number, k: number) => {
  const n = r.length / 2
  const p = (j: number) => [r[(j % n) * 2]!, r[(j % n) * 2 + 1]!] as const
  const [ax, ay] = p(i)
  const [bx, by] = p(i + 1)
  const [cx, cy] = p(k)
  const [dx, dy] = p(k + 1)
  const d1 = (bx - ax) * (cy - ay) - (by - ay) * (cx - ax)
  const d2 = (bx - ax) * (dy - ay) - (by - ay) * (dx - ax)
  const d3 = (dx - cx) * (ay - cy) - (dy - cy) * (ax - cx)
  const d4 = (dx - cx) * (by - cy) - (dy - cy) * (bx - cx)
  return d1 * d2 < 0 && d3 * d4 < 0
}
const selfCrossings = (r: ArrayLike<number>) => {
  const n = r.length / 2
  let count = 0
  for (let i = 0; i < n; i++)
    for (let k = i + 2; k < n; k++) if (!(i === 0 && k === n - 1) && cross(r, i, k)) count++
  return count
}

describe('the brushed edge', () => {
  it('takes noise that stays in 0..1, is the same every time and closes with no seam', () => {
    const a = ringNoise(500, 4, 40, 9)
    expect(a).toEqual(ringNoise(500, 4, 40, 9))
    expect(a).not.toEqual(ringNoise(500, 4, 40, 10))
    let step = 0
    for (let k = 0; k < 500; k++) {
      expect(a[k]).toBeGreaterThanOrEqual(0)
      expect(a[k]).toBeLessThanOrEqual(1)
      if (k) step = Math.max(step, Math.abs(a[k]! - a[k - 1]!))
    }
    expect(Math.abs(a[0]! - a[499]!)).toBeLessThanOrEqual(step + 1e-9)
    // It varies: not flat.
    expect(Math.max(...a) - Math.min(...a)).toBeGreaterThan(0.3)
    // Sharp noise is straight between its lattice points.
    const sharp = ringNoise(500, 4, 40, 9, true)
    expect(sharp[0]! + sharp[10]!).toBeCloseTo(2 * sharp[5]!, 9)
  })

  for (const [name, ring] of [
    ['anticlockwise', COAST],
    ['clockwise', reversed(COAST)],
  ] as const) {
    it(`crinkles into the map only, widens both ways within bounds, and never crosses itself (${name})`, () => {
      const left = mapOnLeft([ring])[0]!
      const soft = softenRing(ring, left, 0, NO_GROW).ring
      const s = edgeStrands(soft, left, 0)
      const m = soft.length / 2
      expect(s.middle.length).toBe(soft.length)
      let thinOut = 0
      let deep = 0
      for (let k = 0; k < m; k++) {
        const x = s.middle[k * 2]!
        const y = s.middle[k * 2 + 1]!
        const d = Math.hypot(x - soft[k * 2]!, y - soft[k * 2 + 1]!)
        // At most the crinkle and the deepest nick.
        expect(d).toBeLessThanOrEqual(
          EDGE_SHAPE.crinkle.units + EDGE_SHAPE.crinkle.nick.depth[1] + 1e-9,
        )
        deep = Math.max(deep, d)
        const o = Math.hypot(s.outer[k * 2]! - x, s.outer[k * 2 + 1]! - y)
        const i = Math.hypot(s.inner[k * 2]! - x, s.inner[k * 2 + 1]! - y)
        expect(o).toBeLessThanOrEqual(EDGE_SHAPE.outer.units + 1e-9)
        expect(i).toBeLessThanOrEqual(EDGE_SHAPE.inner.units + 1e-9)
        if (o < 0.05) thinOut++
        // The outer strand lies to the outside of the middle, the inner one to the map side.
        const a = ((k - 1 + m) % m) * 2
        const b = ((k + 1) % m) * 2
        const tx = soft[b]! - soft[a]!
        const ty = soft[b + 1]! - soft[a + 1]!
        const nx = left ? -ty : ty
        const ny = left ? tx : -tx
        if (o > 0.01)
          expect((s.outer[k * 2]! - x) * nx + (s.outer[k * 2 + 1]! - y) * ny).toBeLessThan(0)
        if (i > 0.01)
          expect((s.inner[k * 2]! - x) * nx + (s.inner[k * 2 + 1]! - y) * ny).toBeGreaterThan(0)
      }
      expect(deep).toBeGreaterThan(1)
      // Long stretches stay thin: the width comes and goes.
      expect(thinOut / m).toBeGreaterThan(0.1)
      expect(thinOut / m).toBeLessThan(0.7)
      // Nothing past the file's edge but at the spike's tip.
      let outside = 0
      for (let k = 0; k < m; k++)
        if (!insideRings([ring], s.middle[k * 2]!, s.middle[k * 2 + 1]!)) outside++
      expect(outside / m).toBeLessThan(0.01)
      for (const r of [s.middle, s.outer, s.inner]) expect(selfCrossings(r)).toBe(0)
    })
  }

  it('is the same every time, and differs between rings', () => {
    const left = mapOnLeft([COAST])[0]!
    const soft = softenRing(COAST, left, 0).ring
    expect([...edgeStrands(soft, left, 0).middle]).toEqual([...edgeStrands(soft, left, 0).middle])
    expect([...edgeStrands(soft, left, 1).middle]).not.toEqual([
      ...edgeStrands(soft, left, 0).middle,
    ])
  })

  it('makes the inner line smooth, round-cornered and uncrossed', () => {
    const inner = [100, 100, 1900, 100, 1900, 1900, 100, 1900]
    const [line] = innerLine([inner])
    const m = line!.length / 2
    expect(m).toBe(Math.round(7200 / INNER_SHAPE.spacing))
    let worstTurn = 0
    for (let k = 0; k < m; k++) {
      const a = ((k - 1 + m) % m) * 2
      const b = ((k + 1) % m) * 2
      const t1 = Math.atan2(line![k * 2 + 1]! - line![a + 1]!, line![k * 2]! - line![a]!)
      const t2 = Math.atan2(line![b + 1]! - line![k * 2 + 1]!, line![b]! - line![k * 2]!)
      let turn = Math.abs(t2 - t1)
      if (turn > Math.PI) turn = 2 * Math.PI - turn
      worstTurn = Math.max(worstTurn, turn)
    }
    expect(worstTurn).toBeLessThan(0.3)
    expect(selfCrossings(line!)).toBe(0)
    // The corner is rounded off, the sides stay where they were.
    let corner = Infinity
    for (let k = 0; k < m; k++)
      corner = Math.min(corner, Math.hypot(line![k * 2]! - 1900, line![k * 2 + 1]! - 100))
    expect(corner).toBeGreaterThan(5)
    expect(corner).toBeLessThan(INNER_SHAPE.sigma)
    expect(innerLine([])).toEqual([])
  })
})

describe('the look', () => {
  it('sizes things by the zoom between their smallest and largest', () => {
    const { units, min, max } = BORDER_LOOK.line
    expect(zoomPx(BORDER_LOOK.line, 0)).toBe(min)
    expect(zoomPx(BORDER_LOOK.line, 1)).toBeCloseTo(units)
    expect(zoomPx(BORDER_LOOK.line, 100)).toBe(max)
    expect(zoomPx(BORDER_LOOK.line, Number.NaN)).toBe(min)
    // The glow grows slower than the zoom: a base plus a share.
    const glow = BORDER_LOOK.glow
    expect(zoomPx(glow, 1)).toBeCloseTo(glow.base + glow.units)
    expect(zoomPx(glow, 0)).toBe(Math.max(glow.min, glow.base))
    expect(zoomPx(glow, 1000)).toBe(glow.max)
  })
})

describe('insideRings', () => {
  const ring = [100, 100, 200, 100, 200, 200, 100, 200]
  const hole = [140, 140, 160, 140, 160, 160, 140, 160]
  it('is true on the map and false outside it', () => {
    expect(insideRings([ring], 150, 120)).toBe(true)
    expect(insideRings([ring], 50, 150)).toBe(false)
    expect(insideRings([ring], 250, 150)).toBe(false)
    expect(insideRings([ring], 150, 250)).toBe(false)
  })
  it('treats a hole as outside (even-odd)', () => {
    expect(insideRings([ring, hole], 150, 150)).toBe(false)
    expect(insideRings([ring, hole], 120, 150)).toBe(true)
  })
})

describe('the stars', () => {
  const cell = BORDER_LOOK.stars.cell
  const buf = new Float64Array(STAR_FIELDS * MAX_STARS_PER_CELL)
  const cellOf = (cx: number, cy: number) => {
    const n = starsInCell(cx, cy, cell, buf)
    return [...buf.slice(0, n * STAR_FIELDS)]
  }

  it('are the same in a cell every time, and in range', () => {
    for (let cy = -40; cy < 40; cy++) {
      for (let cx = -40; cx < 40; cx++) {
        const a = cellOf(cx, cy)
        expect(cellOf(cx, cy)).toEqual(a)
        expect(a.length % STAR_FIELDS).toBe(0)
        expect(a.length / STAR_FIELDS).toBeLessThanOrEqual(MAX_STARS_PER_CELL)
        for (let o = 0; o < a.length; o += STAR_FIELDS) {
          const [x, y, r, b, period, phase, depth] = a.slice(o, o + STAR_FIELDS) as number[]
          expect(x).toBeGreaterThanOrEqual(0)
          expect(x).toBeLessThan(cell)
          expect(y).toBeGreaterThanOrEqual(0)
          expect(y).toBeLessThan(cell)
          expect(r).toBeGreaterThanOrEqual(0.7)
          expect(r).toBeLessThanOrEqual(2)
          expect(b).toBeGreaterThanOrEqual(0.5)
          expect(b).toBeLessThanOrEqual(1)
          expect(period).toBeGreaterThanOrEqual(0.9)
          expect(period).toBeLessThanOrEqual(2.8)
          expect(phase).toBeGreaterThanOrEqual(0)
          expect(phase).toBeLessThan(1)
          expect(depth).toBeGreaterThanOrEqual(0)
          expect(depth).toBeLessThanOrEqual(1)
        }
      }
    }
  })

  it('differ between neighbours and mix counts, sizes and twinkles', () => {
    const counts = [0, 0, 0, 0]
    let clear = 0
    let stars = 0
    let same = 0
    for (let cy = 0; cy < 60; cy++) {
      for (let cx = 0; cx < 60; cx++) {
        const a = cellOf(cx, cy)
        counts[a.length / STAR_FIELDS]!++
        for (let o = 0; o < a.length; o += STAR_FIELDS) {
          stars++
          if (a[o + 6]! >= 0.7) clear++
        }
        if (a.length && JSON.stringify(a) === JSON.stringify(cellOf(cx + 1, cy))) same++
      }
    }
    expect(same).toBe(0)
    for (const c of counts) expect(c).toBeGreaterThan(300)
    // Most twinkle clearly.
    expect(clear / stars).toBeGreaterThan(0.62)
    expect(clear / stars).toBeLessThan(0.78)
  })

  it('never repeat with a period inside a large window', () => {
    const key = (cx: number, cy: number) => cellOf(cx, cy).join(',')
    const row = Array.from({ length: 400 }, (_, i) => key(i, 7))
    const column = Array.from({ length: 400 }, (_, i) => key(3, i))
    for (const line of [row, column]) {
      for (let period = 1; period < 200; period++) {
        let equal = 0
        for (let i = 0; i + period < line.length; i++) if (line[i] === line[i + period]) equal++
        // Empty cells match each other; a period would make (nearly) all of them match.
        expect(equal / (line.length - period)).toBeLessThan(0.3)
      }
    }
  })

  it('twinkle between dim and bright, each on its own clock', () => {
    let low = 1
    let high = 0
    for (let t = 0; t < 10; t += 0.01) {
      const v = twinkle(0.8, 4, 0.2, 0.7, t)
      low = Math.min(low, v)
      high = Math.max(high, v)
    }
    expect(high).toBeCloseTo(0.8, 2)
    expect(low).toBeCloseTo(0.8 * 0.3, 2)
    // A little shorter bright than dim: above half its range between a third and two fifths of the time.
    let bright = 0
    for (let t = 0; t < 4; t += 0.001) if (twinkle(1, 4, 0, 1, t) > 0.5) bright++
    expect(bright / 4000).toBeGreaterThan(0.3)
    expect(bright / 4000).toBeLessThan(0.4)
    // Another phase is at another brightness at the same moment.
    expect(twinkle(1, 4, 0, 1, 0)).not.toBeCloseTo(twinkle(1, 4, 0.5, 1, 0), 2)
  })
})

describe('the clouds', () => {
  it('are a fixed picture with clear gaps and thick patches', () => {
    const a = noiseTile(64, 8, 7)
    expect(a).toEqual(noiseTile(64, 8, 7))
    expect(a).not.toEqual(noiseTile(64, 8, 8))
    expect(Math.min(...a)).toBe(0)
    expect(Math.max(...a)).toBe(255)
  })
  it('tile with no seam: across the wrap no bigger a step than inside', () => {
    const size = 64
    const a = noiseTile(size, 8, 3)
    let inside = 0
    let wrap = 0
    for (let y = 0; y < size; y++) {
      for (let x = 0; x + 1 < size; x++)
        inside = Math.max(inside, Math.abs(a[y * size + x + 1]! - a[y * size + x]!))
      wrap = Math.max(wrap, Math.abs(a[y * size]! - a[y * size + size - 1]!))
    }
    expect(wrap).toBeLessThanOrEqual(inside)
  })
  it('grow with a wide glow and keep their size otherwise', () => {
    const { feature, reach } = BORDER_LOOK.glow
    expect(glowFeature(10)).toBe(feature)
    expect(glowFeature(1000)).toBe(1000 * reach)
  })
})

describe('createBorderLoader', () => {
  const host = 'https://cdn.example/border/'
  const answer = (body: unknown, status = 200) =>
    new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } })

  function setup(files: Record<string, () => Response>) {
    let t = 1_000_000
    const asked: string[] = []
    const loader = createBorderLoader(
      host,
      async (url) => {
        const path = url.slice(host.length)
        asked.push(path)
        const make = files[path]
        if (!make) return new Response('', { status: 404 })
        return make()
      },
      () => t,
    )
    return { loader, asked, wait: (ms: number) => (t += ms) }
  }

  it('reads the pointer once and each map file once', async () => {
    const { loader, asked } = setup({
      'index.json': () => answer({ rev: 'r1', maps: ['teyvat'] }),
      'r1/teyvat.json': () => answer(FILE),
    })
    const a = await loader.loadMapBorder('teyvat')
    const b = await loader.loadMapBorder('teyvat')
    expect(a?.edge).toHaveLength(2)
    expect(b).toBe(a)
    expect(asked).toEqual(['index.json', 'r1/teyvat.json'])
  })

  it('answers null without a fetch for a map the pointer does not list', async () => {
    const { loader, asked } = setup({ 'index.json': () => answer({ rev: 'r1', maps: ['teyvat'] }) })
    expect(await loader.loadMapBorder('chasm')).toBeNull()
    expect(asked).toEqual(['index.json'])
  })

  it('answers null for an unreadable file and asks again only after the wait', async () => {
    const { loader, asked, wait } = setup({
      'index.json': () => answer({ rev: 'r1', maps: ['teyvat'] }),
      'r1/teyvat.json': () => answer({ ...FILE, v: 9 }),
    })
    expect(await loader.loadMapBorder('teyvat')).toBeNull()
    expect(await loader.loadMapBorder('teyvat')).toBeNull()
    expect(asked).toEqual(['index.json', 'r1/teyvat.json'])
    wait(BORDER_RETRY_MS)
    expect(await loader.loadMapBorder('teyvat')).toBeNull()
    expect(asked).toEqual(['index.json', 'r1/teyvat.json', 'r1/teyvat.json'])
  })

  it('never rejects when the pointer fails', async () => {
    const { loader, asked, wait } = setup({ 'index.json': () => answer('nope', 500) })
    expect(await loader.loadMapBorder('teyvat')).toBeNull()
    expect(await loader.loadMapBorder('teyvat')).toBeNull()
    expect(asked).toEqual(['index.json'])
    wait(BORDER_RETRY_MS)
    expect(await loader.loadMapBorder('teyvat')).toBeNull()
    expect(asked).toEqual(['index.json', 'index.json'])
  })

  it('reads the pointer again when a file of its revision is gone (404)', async () => {
    let rev = 'r1'
    const { loader, asked, wait } = setup({
      'index.json': () => answer({ rev, maps: ['teyvat'] }),
      'r2/teyvat.json': () => answer(FILE),
    })
    expect(await loader.loadMapBorder('teyvat')).toBeNull()
    // Right after the first read the pointer is not read again.
    expect(asked).toEqual(['index.json', 'r1/teyvat.json'])
    rev = 'r2'
    wait(BORDER_RETRY_MS)
    expect((await loader.loadMapBorder('teyvat'))?.map).toBe('teyvat')
    expect(asked).toEqual([
      'index.json',
      'r1/teyvat.json',
      'r1/teyvat.json',
      'index.json',
      'r2/teyvat.json',
    ])
  })
})
