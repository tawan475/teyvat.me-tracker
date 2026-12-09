import { describe, expect, it } from 'vitest'
import { markerGroup, type MarkerKind } from '../map-markers'
import { nearestHit } from '../map-model'
import {
  AtlasPacker,
  buildMarkerScene,
  MARKER_DRAW_CAP,
  PIN_FILL,
  pinExtent,
  pinFill,
  pinGeometry,
  pinHeadSize,
  pinIcon,
  pipCentres,
  pipRows,
  walkMarkers,
  type MarkerWalk,
  type ProjectedGroup,
} from '../map-pins'

const kind = (fields: Partial<MarkerKind>): MarkerKind => ({
  id: 1,
  group: 'other',
  ref: 'other.x',
  fit: 0.72,
  round: false,
  n: 0,
  ...fields,
})

/** A projected group from (n, kind, px, py, floor) rows. */
function projected(rows: [number, number, number, number, number?][]): ProjectedGroup {
  const group = markerGroup(rows.length)
  const px = new Float32Array(rows.length)
  const py = new Float32Array(rows.length)
  rows.forEach(([n, k, x, y, floor], i) => {
    group.n[i] = n
    group.kind[i] = k
    group.floor[i] = floor ?? 0
    px[i] = x
    py[i] = y
  })
  return { group, px, py }
}

describe('pin look', () => {
  it('is 30 px, 26 below 640 px wide', () => {
    expect(pinHeadSize(1440)).toBe(30)
    expect(pinHeadSize(640)).toBe(30)
    expect(pinHeadSize(639)).toBe(26)
    expect(pinHeadSize(390)).toBe(26)
  })

  it('fills chests by tier, oculi and specialties by group, the rest by default', () => {
    expect(pinFill(kind({ group: 'chests', tier: 1 }))).toBe('#5b6170')
    expect(pinFill(kind({ group: 'chests', tier: 2 }))).toBe('#2f6fb3')
    expect(pinFill(kind({ group: 'chests', tier: 3 }))).toBe('#7a45b8')
    expect(pinFill(kind({ group: 'chests', tier: 4 }))).toBe('#c98a1c')
    expect(pinFill(kind({ group: 'chests' }))).toBe(PIN_FILL)
    expect(pinFill(kind({ group: 'oculi' }))).toBe('#4a2f7a')
    expect(pinFill(kind({ group: 'specialties' }))).toBe('#2f5a3a')
    expect(pinFill(kind({ group: 'enemies' }))).toBe('#2b3242')
  })

  it('puts the tier dots in rows: 1, 2, a triangle, a square', () => {
    expect(pipRows(1)).toEqual([1])
    expect(pipRows(2)).toEqual([2])
    expect(pipRows(3)).toEqual([1, 2])
    expect(pipRows(4)).toEqual([2, 2])
    expect(pipRows(undefined)).toEqual([])
    expect(pipRows(5)).toEqual([])
  })

  it('shows the open chest only for a found chest', () => {
    const chest = kind({ ref: 'chest.common', icon: 'UI_Icon_Chest_Normal' })
    expect(pinIcon(chest, false)).toBe('UI_Icon_Chest_Normal')
    expect(pinIcon(chest, true)).toBe('UI_Icon_Chest_Open')
    const puzzle = kind({ ref: 'puzzle.seelie', icon: 'UI_Icon_Chest_Normal' })
    expect(pinIcon(puzzle, true)).toBe('UI_Icon_Chest_Normal')
    expect(pinIcon(kind({ ref: 'chest.common' }), true)).toBeUndefined()
    expect(pinIcon(kind({ ref: 'Dendroculus', icon: 'UI_ItemIcon_107017' }), true)).toBe(
      'UI_ItemIcon_107017',
    )
  })
})

describe('pin geometry', () => {
  it('lays the pin out as MapViewE: tip under the head, its end on the position', () => {
    const g = pinGeometry(30)
    expect(g.tip).toBe(9)
    // The tip overlaps the head by 1 px: the head's bottom is 8 px above the position.
    expect(g.headY + g.r).toBe(-8)
    expect(g.headY).toBe(-23)
    expect(g.top).toBe(-38)
    expect(g.pipBottom).toBe(-41)
    // The badge's 15 px box: right −8 px, top −7 px of the head's box.
    expect(g.badgeX + g.badgeR).toBe(g.r + 8)
    expect(g.badgeY - g.badgeR).toBe(g.top - 7)
    const small = pinGeometry(26)
    expect(small.tip).toBe(8)
    expect(small.headY + small.r).toBe(-7)
  })

  it('places the dots 3 px over the head, 5 px with 2 px gaps', () => {
    const g = pinGeometry(30)
    expect(pipCentres(1, g)).toEqual([0, -43.5])
    expect(pipCentres(2, g)).toEqual([-3.5, -43.5, 3.5, -43.5])
    // A triangle: one on top, two under it.
    expect(pipCentres(3, g)).toEqual([0, -50.5, -3.5, -43.5, 3.5, -43.5])
    expect(pipCentres(4, g)).toEqual([-3.5, -50.5, 3.5, -50.5, -3.5, -43.5, 3.5, -43.5])
    expect(pipCentres(undefined, g)).toEqual([])
  })

  it('reaches far enough for the ring, a wide icon, the dots and the badge', () => {
    const g = pinGeometry(30)
    const e = pinExtent(g)
    expect(e.side).toBeGreaterThanOrEqual(g.r + 5)
    expect(e.side).toBeGreaterThanOrEqual((30 * 1.5) / 2)
    expect(e.side).toBeGreaterThanOrEqual(g.badgeX + g.badgeR)
    expect(e.up).toBeGreaterThanOrEqual(-g.top + 15)
    expect(e.down).toBeGreaterThanOrEqual(4)
  })

  it('hits on the head, not on the position', () => {
    const g = pinGeometry(30)
    // One pin at (100, 200): its hit circle is centred on the head.
    const xs = [100]
    const ys = [200 + g.hitY]
    const rs = [g.hitR]
    const ids = [-2]
    expect(nearestHit(xs, ys, rs, ids, 1, 100, 200 + g.headY)).toBe(-2)
    expect(nearestHit(xs, ys, rs, ids, 1, 100 + g.r + 1.5, 200 + g.headY)).toBe(-2)
    expect(nearestHit(xs, ys, rs, ids, 1, 100, 200 + g.headY - g.r - 3)).toBe(-1)
    // A point under the pointer nearer than the pin wins; farther, the pin wins.
    const both = (x: number, y: number) =>
      nearestHit([100, 100], [210, 200 + g.hitY], [12, g.hitR], [7, -2], 2, x, y)
    expect(both(100, 209)).toBe(7)
    expect(both(100, 200 + g.headY)).toBe(-2)
  })
})

describe('marker scene and walk', () => {
  it('joins groups, finds each number, sorts each cell top to bottom', () => {
    const scene = buildMarkerScene([
      projected([
        [5, 1, 10, 300],
        [6, 1, 20, 100],
      ]),
      projected([[9, 2, 30, 200, 7]]),
    ])
    expect(scene.length).toBe(3)
    expect([...scene.n]).toEqual([5, 6, 9])
    expect(scene.at.get(9)).toBe(2)
    expect(scene.floor[2]).toBe(7)
    expect([...scene.grid.items]).toEqual([1, 2, 0])
  })

  it('walks the view, skipping hidden kinds and the selected marker, in no more than the cap', () => {
    const rows: [number, number, number, number][] = []
    for (let i = 0; i < 100; i++)
      rows.push([i + 1, i % 2 ? 2 : 1, (i % 10) * 100, Math.floor(i / 10) * 100])
    const scene = buildMarkerScene([projected(rows)])
    const alpha = new Float32Array(3)
    alpha[1] = 1
    alpha[2] = 0
    const out = new Int32Array(MARKER_DRAW_CAP)
    const result: MarkerWalk = { count: 0, capped: false }
    walkMarkers(scene, 0, 0, 1000, 1000, alpha, -1, out, result)
    expect(result).toEqual({ count: 50, capped: false })
    walkMarkers(scene, 0, 0, 1000, 1000, alpha, 1, out, result)
    expect(result.count).toBe(49)
    expect([...out.subarray(0, result.count)].map((i) => scene.n[i])).not.toContain(1)
    walkMarkers(scene, 0, 0, 150, 150, alpha, -1, out, result)
    const seen = [...out.subarray(0, result.count)].map((i) => scene.n[i]!)
    expect(seen.sort((a, b) => a - b)).toEqual([1, 11])
    alpha[2] = 0.5
    walkMarkers(scene, 0, 0, 1000, 1000, alpha, -1, out, result, 30)
    expect(result).toEqual({ count: 30, capped: true })
    walkMarkers(scene, 0, 0, 1000, 1000, alpha, -1, out, result, 100)
    expect(result).toEqual({ count: 100, capped: false })
    walkMarkers(scene, 5000, 5000, 6000, 6000, alpha, -1, out, result)
    expect(result).toEqual({ count: 0, capped: false })
    // Track left's markers are drawn in their own pass: skipped, and not counted against the cap.
    const skip = new Uint8Array(scene.length)
    for (let i = 0; i < scene.length; i += 2) skip[i] = 1
    walkMarkers(scene, 0, 0, 1000, 1000, alpha, -1, out, result, 1000, skip)
    expect(result.count).toBe(scene.length / 2)
    expect([...out.subarray(0, result.count)].every((i) => !skip[i])).toBe(true)
  })

  it('caps a frame at 4,000 pins in grid order', () => {
    const rows: [number, number, number, number][] = []
    for (let i = 0; i < 5000; i++) rows.push([i + 1, 1, (i % 100) * 10, Math.floor(i / 100) * 10])
    const scene = buildMarkerScene([projected(rows)])
    const alpha = new Float32Array(2).fill(1)
    const out = new Int32Array(MARKER_DRAW_CAP)
    const result: MarkerWalk = { count: 0, capped: false }
    walkMarkers(scene, 0, 0, 1000, 1000, alpha, -1, out, result)
    expect(result).toEqual({ count: 4000, capped: true })
    expect(out[0]).toBe(scene.grid.items[0])
  })
})

describe('the pin atlas', () => {
  it('packs boxes in rows, then pages', () => {
    const atlas = new AtlasPacker(100)
    const a = atlas.place(40, 30)!
    const b = atlas.place(40, 20)!
    const c = atlas.place(40, 10)!
    expect([a.page, a.x, a.y]).toEqual([0, 0, 0])
    expect([b.page, b.x, b.y]).toEqual([0, 40, 0])
    // The row is full: the next row starts under its tallest box.
    expect([c.page, c.x, c.y]).toEqual([0, 0, 30])
    expect(atlas.place(101, 10)).toBeNull()
    const d = atlas.place(90, 80)!
    expect([d.page, d.x, d.y]).toEqual([1, 0, 0])
    expect(atlas.pages).toBe(2)
  })

  it('gives a repainted look its own box back when the size is the same', () => {
    const atlas = new AtlasPacker(100)
    const first = atlas.place(30, 30)!
    atlas.place(30, 30)
    for (let i = 0; i < 50; i++) expect(atlas.place(30, 30, first)).toBe(first)
    // The atlas did not grow: the next new look goes right after the second.
    expect(atlas.place(30, 30)).toMatchObject({ page: 0, x: 60, y: 0 })
    expect(atlas.pages).toBe(1)
    // Another size takes a new box; a box from before a clear is not reused.
    expect(atlas.place(20, 30, first)).not.toBe(first)
    atlas.clear()
    expect(atlas.place(30, 30, first)).not.toBe(first)
  })
})
