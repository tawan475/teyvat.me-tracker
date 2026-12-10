import { describe, expect, it } from 'vitest'
import { encodeObjectStore, toBase64, type ObjectRecord } from '@gdt/shared'
import { markerGroup, type MarkerGroup } from '../map-markers'
import {
  FAMILY_KINDS,
  OBJECT_MATCH_DISTANCE,
  clearedLocally,
  kindFamilies,
  objectGroups,
  objectOverrides,
  readObjectScenes,
  withoutUnmarked,
} from '../map-objects'

// Synthetic layouts only: made-up positions, groups and configs.

/** The seed's kinds these families use (ids made up, refs as kinds.json has them). */
const KINDS = [
  { id: 7, group: 'puzzles', ref: 'puzzle.other' },
  { id: 9, group: 'puzzles', ref: 'puzzle.time-trial-challenge' },
  { id: 10, group: 'puzzles', ref: 'puzzle.seelie' },
  { id: 11, group: 'puzzles', ref: 'puzzle.elemental-monument' },
  { id: 14, group: 'puzzles', ref: 'puzzle.large-rock-pile' },
  { id: 16, group: 'puzzles', ref: 'puzzle.buried-chest' },
  { id: 17, group: 'puzzles', ref: 'puzzle.torch-puzzle' },
  { id: 19, group: 'puzzles', ref: 'puzzle.electro-seelie' },
  { id: 21, group: 'puzzles', ref: 'puzzle.sumeru-puzzles' },
  { id: 29, group: 'puzzles', ref: 'puzzle.buried-chest-sand' },
  { id: 30, group: 'puzzles', ref: 'puzzle.small-rock-pile' },
  { id: 538, group: 'other', ref: 'other.sand-pile' },
  { id: 1, group: 'chests', ref: 'chest.common' },
]

/** Markers: [n, kind, x, z, floor?]. */
function group(points: [number, number, number, number, number?][]): MarkerGroup {
  const g = markerGroup(points.length)
  points.forEach(([n, kind, x, z, floor], i) => {
    g.n[i] = n
    g.kind[i] = kind
    g.x[i] = x
    g.z[i] = z
    g.floor[i] = floor ?? 0
  })
  return g
}

const object = (
  config: number,
  family: number,
  x: number,
  z: number,
  over: Partial<ObjectRecord> = {},
): ObjectRecord => ({
  group: 133002011,
  config,
  family,
  gadget: 0,
  x,
  y: 200,
  z,
  state: 0,
  at: 1_796_000_000,
  hand: false,
  ...over,
})

const keys = (map: Map<number, unknown>) => [...map.keys()].sort((a, b) => a - b)

describe('which markers an object can be', () => {
  it('names each family by kind refs, never by English names', () => {
    const families = kindFamilies(KINDS)
    expect(families.get(10)).toEqual([1])
    expect(families.get(19)).toEqual([1])
    expect(families.get(11)).toEqual([2])
    expect(families.get(17)).toEqual([3])
    expect(families.get(7)).toEqual([4])
    expect(families.get(21)).toEqual([4])
    expect(families.get(9)).toEqual([5])
    expect(families.get(14)).toEqual([6])
    expect(families.get(30)).toEqual([6])
    expect([16, 29, 538].map((k) => families.get(k))).toEqual([[7], [7], [7]])
    expect(families.has(1)).toBe(false)
    for (const refs of Object.values(FAMILY_KINDS)) {
      for (const ref of refs) expect(ref).toMatch(/^(puzzle|other)\./)
    }
  })

  it('needs the groups of the families seen not done only', () => {
    expect([...objectGroups([object(1, 1, 0, 0)], KINDS)]).toEqual(['puzzles'])
    expect([...objectGroups([object(1, 7, 0, 0)], KINDS)].sort()).toEqual(['other', 'puzzles'])
    expect([...objectGroups([object(1, 1, 0, 0, { state: 203 })], KINDS)]).toEqual([])
    expect([...objectGroups([object(1, 99, 0, 0)], KINDS)]).toEqual([])
  })
})

describe('objectOverrides', () => {
  it('unmarks the marker of each family within its distance, and no further', () => {
    const markers = group([
      [100, 11, 0, 0], // monument
      [101, 17, 1000, 0], // torch puzzle
      [102, 7, 2000, 0], // other puzzles (hourglass)
      [103, 9, 3000, 0], // time trial
      [104, 14, 4000, 0], // rock pile
      [105, 16, 5000, 0], // buried chest
      [106, 30, 6000, 0], // small rock pile
    ])
    const records = [
      object(1, 2, OBJECT_MATCH_DISTANCE[2], 0), // at the edge: in
      object(2, 3, 1000 + OBJECT_MATCH_DISTANCE[3] + 0.5, 0), // just past: out
      object(3, 4, 2000, OBJECT_MATCH_DISTANCE[4] - 1),
      object(4, 5, 3000, 5),
      object(5, 6, 4000, 0, { state: 7 }), // any state of a rock pile
      object(6, 7, 5000, 0),
      object(7, 6, 6010, 0),
    ]
    const out = objectOverrides(records, [markers], KINDS)
    expect(keys(out)).toEqual([100, 102, 103, 104, 105, 106])
    expect(out.get(100)).toEqual([[133002011, 1]])
  })

  it('takes the kinds of its own family only', () => {
    // A Seelie court beside a monument marker: only a Seelie marker can be it.
    const markers = group([
      [1, 11, 0, 0],
      [2, 10, 90, 0],
    ])
    expect(keys(objectOverrides([object(1, 1, 0, 0)], [markers], KINDS))).toEqual([2])
    // A monument by a Seelie marker only: nothing.
    expect(objectOverrides([object(1, 2, 90, 0)], [group([[2, 10, 90, 0]])], KINDS).size).toBe(0)
  })

  it('takes the NEAREST Seelie marker of two, within 120', () => {
    expect(OBJECT_MATCH_DISTANCE[1]).toBe(120)
    const markers = group([
      [10, 10, 100, 0],
      [11, 19, -60, 0], // an Electro Seelie, nearer
      [12, 10, 0, 121], // past the distance
    ])
    expect(keys(objectOverrides([object(1, 1, 0, 0)], [markers], KINDS))).toEqual([11])
    expect(objectOverrides([object(1, 1, 0, 0)], [group([[12, 10, 0, 121]])], KINDS).size).toBe(0)
  })

  it('at an equal distance takes the surface marker over one on a floor, then the lower number', () => {
    const stacked = group([
      [20, 11, 5, 0, 1234567], // underground, same spot
      [21, 11, 5, 0, 0],
    ])
    expect(keys(objectOverrides([object(1, 2, 0, 0)], [stacked], KINDS))).toEqual([21])
    const twins = group([
      [31, 11, 5, 0],
      [30, 11, -5, 0],
    ])
    expect(keys(objectOverrides([object(1, 2, 0, 0)], [twins], KINDS))).toEqual([30])
    // A nearer marker on a floor still wins over a farther surface one.
    const nearer = group([
      [40, 11, 2, 0, 1234567],
      [41, 11, 9, 0, 0],
    ])
    expect(keys(objectOverrides([object(1, 2, 0, 0)], [nearer], KINDS))).toEqual([40])
  })

  it('unmarks nothing for a done object, a hand clear or an unknown family', () => {
    const markers = group([[1, 10, 0, 0]])
    expect(objectOverrides([object(1, 1, 0, 0, { state: 203 })], [markers], KINDS).size).toBe(0)
    expect(objectOverrides([object(1, 1, 0, 0, { state: 201 })], [markers], KINDS).size).toBe(0)
    expect(objectOverrides([object(1, 1, 0, 0, { hand: true })], [markers], KINDS).size).toBe(0)
    expect(objectOverrides([object(1, 99, 0, 0)], [markers], KINDS).size).toBe(0)
  })

  it('lets several objects keep one marker (the torches of one puzzle)', () => {
    const markers = group([[5, 17, 0, 0]])
    const out = objectOverrides(
      [object(1, 3, 3, 0), object(2, 3, -4, 2, { state: 902 }), object(3, 3, 0, 5, { state: 201 })],
      [markers, undefined],
      KINDS,
    )
    expect(out.get(5)).toEqual([
      [133002011, 1],
      [133002011, 2],
    ])
  })
})

describe('what the map shows', () => {
  it('takes the kept markers out of the found ones, and keeps the set when none is', () => {
    const found = new Set([1, 2, 3])
    expect([...withoutUnmarked(found, new Map([[2, [[1, 1]]]]))]).toEqual([1, 3])
    expect(withoutUnmarked(found, new Map([[9, [[1, 1]]]]))).toBe(found)
    expect(withoutUnmarked(found, new Map())).toBe(found)
  })

  it('a hand clear shown at once ends the unmarking; a newer sighting brings it back', () => {
    const markers = group([[1, 10, 0, 0]])
    const records = [object(1, 1, 0, 0)]
    const cleared = clearedLocally(records, [[133002011, 1]], 1_796_000_100)
    expect(cleared[0]).toMatchObject({ hand: true, at: 1_796_000_100 })
    expect(objectOverrides(cleared, [markers], KINDS).size).toBe(0)
    // The store's newer not-done sighting replaces the clear (mergeObjects' rule).
    const later = [object(1, 1, 0, 0, { at: 1_796_000_200 })]
    expect(keys(objectOverrides(later, [markers], KINDS))).toEqual([1])
    // A newer done sighting ends it.
    const done = [object(1, 1, 0, 0, { at: 1_796_000_300, state: 203 })]
    expect(objectOverrides(done, [markers], KINDS).size).toBe(0)
  })

  it('reads the answered scenes, leaving out one it cannot read', () => {
    const data = toBase64(encodeObjectStore([object(1, 1, 0, 0)]))
    const read = readObjectScenes({ '3': { data }, '5': { data: toBase64(Uint8Array.of(9, 9)) } })
    expect([...read.scenes.keys()]).toEqual([3])
    expect(read.readable).toBe(false)
    expect(readObjectScenes({ '3': { data } }).readable).toBe(true)
  })
})
