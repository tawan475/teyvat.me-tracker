import { describe, expect, it } from 'vitest'
import {
  EDGE_SIZES,
  HOVER_MS,
  HOVER_SCALE,
  TRACK_EDGE_PINS,
  clampToEdge,
  edgeLayout,
  edgeScratch,
  freeRect,
  hoverGrowth,
  inRect,
  keepsHover,
  layoutEdge,
  quarterOf,
  trackedKindIds,
  trackedMarkers,
  trackedPointKinds,
  trackedPoints,
  type Rect,
} from '../map-track'
import type { PointState } from '../map-model'
import type { PointKind } from '../map-types'

describe('the tracked set', () => {
  it('takes the tracked kinds’ markers not found, in index order', () => {
    const n = Int32Array.from([10, 11, 12, 13, 14])
    const kind = Uint16Array.from([1, 2, 1, 1, 3])
    const out = trackedMarkers(n, kind, 5, new Set([1, 3]), new Set([12]))
    expect(Array.from(out)).toEqual([0, 3, 4])
    expect(trackedMarkers(n, kind, 5, new Set(), new Set()).length).toBe(0)
    // Every marker found: none left.
    expect(trackedMarkers(n, kind, 5, new Set([1]), new Set([10, 12, 13])).length).toBe(0)
  })

  it('takes only locked points of the tracked kinds (unknown is not "left")', () => {
    const points: { id: number; kind: PointKind }[] = [
      { id: 1, kind: 'waypoint' },
      { id: 2, kind: 'waypoint' },
      { id: 3, kind: 'statue' },
      { id: 4, kind: 'domain' },
      { id: 5, kind: 'waypoint' },
    ]
    const states = new Map<number, PointState>([
      [1, 'locked'],
      [2, 'unlocked'],
      [3, 'locked'],
      [4, 'locked'],
      [5, 'unknown'],
    ])
    expect(Array.from(trackedPoints(points, new Set(['waypoint', 'statue']), states))).toEqual([
      0, 2,
    ])
    expect(trackedPoints(points, new Set(), states).length).toBe(0)
  })

  it('follows the kinds switched on in the categories Track left is on in', () => {
    const groups = new Map([
      [1, 'chests'],
      [2, 'oculi'],
      [3, 'chests'],
    ])
    const on = new Set([1, 2, 3, 99])
    expect([...trackedKindIds(on, (id) => groups.get(id), ['chests'])]).toEqual([1, 3])
    expect([...trackedKindIds(on, (id) => groups.get(id), ['newGroup'])]).toEqual([])
    expect([...trackedKindIds(on, (id) => groups.get(id), [])]).toEqual([])
    // A kind switched off is not tracked.
    expect([...trackedKindIds(new Set([2]), (id) => groups.get(id), ['chests'])]).toEqual([])
    expect(trackedPointKinds(['waypoint', 'domain'], ['teleports'])).toEqual(['waypoint', 'domain'])
    expect(trackedPointKinds(['waypoint'], ['chests'])).toEqual([])
  })
})

describe('the free map', () => {
  it('is the box less a margin with no panels', () => {
    expect(freeRect(1000, 600, [])).toEqual({ x0: 8, y0: 8, x1: 992, y1: 592 })
  })

  it('cuts a full-height flyout from its side and a card from the foot', () => {
    // Desktop: the rail and flyout on the left, the card on the right.
    const r = freeRect(1366, 700, [
      { x0: 16, y0: 16, x1: 420, y1: 684 },
      { x0: 986, y0: 0, x1: 1366, y1: 700 },
    ])
    expect(r).toEqual({ x0: 428, y0: 8, x1: 978, y1: 692 })
    // Phone: the card sheet over the foot.
    expect(freeRect(390, 700, [{ x0: 0, y0: 400, x1: 390, y1: 700 }])).toEqual({
      x0: 8,
      y0: 8,
      x1: 382,
      y1: 392,
    })
  })

  it('cuts a short flyout beside the rail from the left, not the top (the edge stays at the screen’s top)', () => {
    const r = freeRect(1356, 728, [
      { x0: 16, y0: 18, x1: 103, y1: 710 },
      { x0: 116, y0: 18, x1: 500, y1: 292 },
      { x0: 996, y0: 18, x1: 1340, y1: 350 },
    ])
    expect(r).toEqual({ x0: 508, y0: 8, x1: 988, y1: 720 })
    // A phone's floor picker at the right: from the right.
    const phone = freeRect(390, 772, [
      { x0: 12, y0: 12, x1: 52, y1: 52 },
      { x0: 338, y0: 12, x1: 378, y1: 100 },
      { x0: 286, y0: 108, x1: 378, y1: 258 },
    ])
    expect(phone.x1).toBe(278)
    expect(phone.y0).toBe(60)
  })

  it('cuts a corner panel from its narrower side', () => {
    // Zoom buttons at the top right of a wide map: a cut from the right loses less.
    const r = freeRect(1366, 700, [{ x0: 1310, y0: 16, x1: 1350, y1: 110 }])
    expect(r.x1).toBe(1302)
    expect(r.y0).toBe(8)
    // A wide strip at the top: from the top.
    expect(freeRect(1366, 700, [{ x0: 300, y0: 0, x1: 1000, y1: 40 }]).y0).toBe(48)
  })

  it('never shrinks below a usable size, and skips panels outside it', () => {
    const r = freeRect(390, 300, [{ x0: 0, y0: 0, x1: 390, y1: 280 }])
    expect(r.y1 - r.y0).toBeGreaterThanOrEqual(96)
    expect(freeRect(400, 400, [{ x0: 500, y0: 0, x1: 600, y1: 100 }])).toEqual({
      x0: 8,
      y0: 8,
      x1: 392,
      y1: 392,
    })
  })
})

describe('the edge', () => {
  const free: Rect = { x0: 0, y0: 0, x1: 800, y1: 600 }

  it('clamps a direction to the free map’s edge, kept `pad` inside', () => {
    const at = [0, 0]
    expect(clampToEdge(400, 300, 2000, 300, free, 20, at)).toBe(1)
    expect(at).toEqual([780, 300])
    expect(clampToEdge(400, 300, 400, -900, free, 20, at)).toBe(0)
    expect(at).toEqual([400, 20])
    expect(clampToEdge(400, 300, -400, 300, free, 20, at)).toBe(3)
    expect(at).toEqual([20, 300])
    // Down and right at 45°: the nearer side (the foot) first.
    expect(clampToEdge(400, 300, 1400, 1300, free, 20, at)).toBe(2)
    expect(at[1]).toBe(580)
    expect(at[0]).toBeCloseTo(680)
  })

  it('names quarters clockwise from the top right (y down)', () => {
    expect(quarterOf(1, -1)).toBe(0)
    expect(quarterOf(1, 1)).toBe(1)
    expect(quarterOf(-1, 1)).toBe(2)
    expect(quarterOf(-1, -1)).toBe(3)
  })

  function run(points: [number, number][], rect = free, pins = TRACK_EDGE_PINS) {
    const sx = Float64Array.from(points.map((p) => p[0]))
    const sy = Float64Array.from(points.map((p) => p[1]))
    return layoutEdge(
      sx,
      sy,
      points.length,
      rect,
      EDGE_SIZES,
      edgeScratch(points.length, pins),
      edgeLayout(pins),
    )
  }

  it('gives each tracked point out of view its own pin in its direction, none for those in view', () => {
    const out = run([
      [400, 300],
      [1600, 300],
      [400, -500],
      [-300, 300],
    ])
    expect(out.offscreen).toBe(3)
    expect(out.count).toBe(3)
    const byIndex = new Map(Array.from(out.index.slice(0, out.count), (i, k) => [i, k]))
    expect(byIndex.has(0)).toBe(false)
    const right = byIndex.get(1)!
    expect(out.x[right]).toBe(780)
    expect(out.y[right]).toBe(300)
    expect(out.angle[right]).toBeCloseTo(0)
    const up = byIndex.get(2)!
    expect(out.y[up]).toBe(20)
    expect(out.angle[up]).toBeCloseTo(-Math.PI / 2)
    expect(Array.from(out.chipCount)).toEqual([0, 0, 0, 0])
  })

  it('keeps the nearest as pins, nearest first, and counts the rest in their quarter’s chip', () => {
    // 30 points to the right, further and further; 24 pins, 6 in chips.
    const points: [number, number][] = []
    for (let i = 0; i < 30; i++) points.push([900 + i * 50, i % 2 ? 250 : 350])
    const out = run(points)
    expect(out.offscreen).toBe(30)
    const pinned = Array.from(out.index.slice(0, out.count))
    const chips = out.chipCount.reduce((a, b) => a + b, 0)
    expect(pinned.length + chips).toBe(30)
    // The pins are nearer than everything in the chips.
    const far = Math.min(...[...Array(30).keys()].filter((i) => !pinned.includes(i)))
    expect(Math.max(...pinned)).toBeLessThan(far)
    // The chip goes to the nearest of its points.
    for (let q = 0; q < 4; q++) {
      if (!out.chipCount[q]) continue
      const target = out.chipTarget[q]!
      expect(pinned).not.toContain(target)
    }
  })

  it('nudges pins on a side apart and keeps them out of the corners', () => {
    // Five points straight up, a pixel apart: one spot each, at least `gap` apart.
    const points: [number, number][] = [0, 1, 2, 3, 4].map((i) => [400 + i, -1000])
    const out = run(points)
    expect(out.count).toBe(5)
    const xs = Array.from(out.x.slice(0, 5)).sort((a, b) => a - b)
    for (let i = 1; i < xs.length; i++) {
      expect(xs[i]! - xs[i - 1]!).toBeGreaterThanOrEqual(EDGE_SIZES.gap - 1e-9)
    }
    for (const y of out.y.slice(0, 5)) expect(y).toBe(20)
    // Far up-left: the pin stays clear of the corner chip's zone.
    const corner = run([[-5000, -5000]])
    expect(corner.x[0]).toBeGreaterThanOrEqual(EDGE_SIZES.chipHalfW * 2 + 6)
  })

  it('merges into a chip what does not fit on a short side', () => {
    // A narrow free map: few pins fit along its top.
    const narrow: Rect = { x0: 0, y0: 0, x1: 220, y1: 600 }
    const points: [number, number][] = [0, 1, 2, 3, 4, 5, 6, 7].map((i) => [100 + i, -3000 - i])
    const out = run(points, narrow)
    const fit = Math.floor((220 - 2 * (EDGE_SIZES.chipHalfW * 2 + 6)) / EDGE_SIZES.gap) + 1
    expect(out.count).toBe(fit)
    expect(out.chipCount.reduce((a, b) => a + b, 0)).toBe(8 - fit)
    for (let k = 0; k < out.count; k++) {
      expect(out.x[k]).toBeGreaterThanOrEqual(EDGE_SIZES.chipHalfW * 2 + 6 - 1e-9)
      expect(out.x[k]).toBeLessThanOrEqual(220 - (EDGE_SIZES.chipHalfW * 2 + 6) + 1e-9)
    }
  })

  it('places the chips in the free map’s corners, and is the same on a second run', () => {
    const points: [number, number][] = []
    for (let i = 0; i < 40; i++) points.push([-100 - i * 10, -100 - i * 7])
    const sx = Float64Array.from(points.map((p) => p[0]))
    const sy = Float64Array.from(points.map((p) => p[1]))
    const scratch = edgeScratch(40)
    const out = edgeLayout()
    layoutEdge(sx, sy, 40, free, EDGE_SIZES, scratch, out)
    expect(out.chipCount[3]).toBe(40 - out.count)
    expect(out.chipX[3]).toBe(EDGE_SIZES.chipHalfW)
    expect(out.chipY[3]).toBe(EDGE_SIZES.chipHalfH)
    const first = { count: out.count, x: Array.from(out.x), chips: Array.from(out.chipCount) }
    layoutEdge(sx, sy, 40, free, EDGE_SIZES, scratch, out)
    expect({ count: out.count, x: Array.from(out.x), chips: Array.from(out.chipCount) }).toEqual(
      first,
    )
    // The scratch's flags are cleared after each run.
    expect(scratch.chosen.every((v) => v === 0)).toBe(true)
  })

  it('handles 1,500 tracked points with nothing in view', () => {
    const points: [number, number][] = []
    for (let i = 0; i < 1500; i++) {
      const a = (i / 1500) * 2 * Math.PI
      points.push([400 + Math.cos(a) * (2000 + i), 300 + Math.sin(a) * (2000 + i)])
    }
    const out = run(points)
    expect(out.offscreen).toBe(1500)
    expect(out.count).toBeLessThanOrEqual(TRACK_EDGE_PINS)
    expect(out.count + out.chipCount.reduce((a, b) => a + b, 0)).toBe(1500)
    for (let k = 0; k < out.count; k++) expect(inRect(free, out.x[k]!, out.y[k]!)).toBe(true)
  })
})

describe('hover', () => {
  it('grows eased over HOVER_MS, at once under reduced motion', () => {
    expect(hoverGrowth(0, false)).toBe(0)
    expect(hoverGrowth(HOVER_MS / 2, false)).toBeGreaterThan(0.5)
    expect(hoverGrowth(HOVER_MS, false)).toBe(1)
    expect(hoverGrowth(0, true)).toBe(1)
  })

  it('enters at the normal size and leaves past the grown one', () => {
    expect(keepsHover(10, 0, 10)).toBe(true)
    expect(keepsHover(10 * HOVER_SCALE - 0.1, 0, 10)).toBe(true)
    expect(keepsHover(10 * HOVER_SCALE + 0.1, 0, 10)).toBe(false)
  })
})

describe('the edge along the panels’ outline', () => {
  // A 1000 × 800 canvas: a rail down the left (0-80), a panel beside it (90-400 wide, 10-350 tall).
  const view = { x0: 8, y0: 8, x1: 992, y1: 792 }
  const rail = { x0: 10, y0: 10, x1: 80, y1: 790 }
  const panel = { x0: 90, y0: 10, x1: 400, y1: 350 }
  const obstacles = [rail, panel]
  const free = freeRect(1000, 800, obstacles)
  const run = (points: [number, number][]) => {
    const sx = Float64Array.from(points.map((p) => p[0]))
    const sy = Float64Array.from(points.map((p) => p[1]))
    const out = edgeLayout()
    layoutEdge(
      sx,
      sy,
      points.length,
      free,
      EDGE_SIZES,
      edgeScratch(points.length),
      out,
      view,
      obstacles,
    )
    return out
  }

  it('keeps a pin beside the panel at the panel’s height and beside the rail below it', () => {
    expect(free.x0).toBe(408)
    const out = run([
      [-500, 200],
      [-500, 600],
    ])
    expect(out.count).toBe(2)
    const at = (i: number) => {
      const k = Array.from(out.index.slice(0, out.count)).indexOf(i)
      return [out.x[k]!, out.y[k]!]
    }
    expect(at(0)[0]).toBe(panel.x1 + 8 + EDGE_SIZES.pad)
    expect(at(1)[0]).toBe(rail.x1 + 8 + EDGE_SIZES.pad)
  })

  it('counts a point on the map below the panel as seen, and one under the panel as not', () => {
    expect(run([[200, 600]]).offscreen).toBe(0)
    const under = run([[200, 200]])
    expect(under.offscreen).toBe(1)
    expect(under.count).toBe(1)
  })

  it('slides to the view’s edge where no panel is', () => {
    const out = run([[5000, 400]])
    expect(out.x[0]).toBe(view.x1 - EDGE_SIZES.pad)
  })
})
