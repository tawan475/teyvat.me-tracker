import { describe, expect, it } from 'vitest'
import { fillAreas, markersInAreas } from '../map-marker-view'
import { markerGroup } from '../map-markers'

/** A group from [x, z, area] rows, numbered from `base`. */
function group(rows: [number, number, number][], base = 1) {
  const g = markerGroup(rows.length)
  rows.forEach(([x, z, area], i) => {
    g.n[i] = base + i
    g.kind[i] = 1
    g.x[i] = x
    g.z[i] = z
    g.area[i] = area
  })
  return g
}

describe('fillAreas', () => {
  it('gives a point without an area its nearest neighbour\'s', () => {
    const g = group([
      [0, 0, 5],
      [1000, 0, 9],
      [100, 10, 0],
      [900, -10, 0],
    ])
    fillAreas([g])
    expect([...g.area]).toEqual([5, 9, 5, 9])
  })

  it('never passes a guess on: only points that came with an area are references', () => {
    // The middle point is nearer the other filled point than any real one.
    const g = group([
      [0, 0, 5],
      [600, 0, 0],
      [700, 0, 0],
      [1500, 0, 9],
    ])
    fillAreas([g])
    expect([...g.area]).toEqual([5, 5, 5, 9])
  })

  it('reads the references of other groups (Capture\'s own chests have none of their own)', () => {
    const own = group([[40, 40, 0]], 9000)
    fillAreas([own], [group([[0, 0, 7]])])
    expect(own.area[0]).toBe(7)
  })

  it('leaves 0 where nothing with an area is near or the map has no areas', () => {
    const far = group([
      [0, 0, 5],
      [50000, 50000, 0],
    ])
    fillAreas([far])
    expect(far.area[1]).toBe(0)
    const none = group([[0, 0, 0]])
    fillAreas([none])
    expect(none.area[0]).toBe(0)
  })

  it('lets a region filter leave such points out', () => {
    const g = group([
      [0, 0, 5],
      [1000, 0, 9],
      [990, 0, 0],
    ])
    fillAreas([g])
    expect([...markersInAreas(g, new Set([5]), null).n]).toEqual([1])
  })
})
