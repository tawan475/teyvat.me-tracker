import { describe, expect, it } from 'vitest'
import { loadFloorRanges, loadFloorShapes, loadMap } from '@gdt/game-data/map'
import type { ChestRecord } from '@gdt/shared/chests'
import type { ObjectRecord, PoolObjectRow } from '@gdt/shared/map-objects'
import { BELOW_OUTLINES, pinFloorAt, pinFloors, type FloorOf } from '../map-pin-floor'
import { objectPins, withObjectPins } from '../map-object-pins'
import {
  OWN_CHEST_BASE,
  OWN_KIND_BASE,
  chestCandidates,
  matchChests,
  ownChestGroup,
} from '../map-chests'
import { flyoutCounts } from '../map-marks'
import { markerGroup, type MarkerGroup, type MarkerKind } from '../map-markers'
import { markerFloorToShow, pointBadge, undergroundMarkers } from '../map-marker-view'

// T29b: Capture's own pins stand on their floor. Made-up map, groups and objects, except
// the last block, which reads the game data the tracker pins.

const SCENE = 3
/** One layer group (box 0..100 × 0..100) with two floors; outlines end at y 40 (upper) and 20 (lower). */
const MAP = {
  groups: [{ id: 50, scene: SCENE, x0: 0, z0: 0, x1: 100, z1: 100, floors: [5001, 5002] }],
  floors: [
    { id: 5001, group: 50, level: -1 },
    { id: 5002, group: 50, level: -2 },
  ],
}
const square = (a: number, b: number): [number, number][] => [
  [a, a],
  [b, a],
  [b, b],
  [a, b],
]
const SHAPES = [
  { floor: 5001, polys: [{ y0: 40, y1: 60, pts: square(10, 30) }] },
  { floor: 5002, polys: [{ y0: 20, y1: 35, pts: square(60, 90) }] },
]
const FLOORS = pinFloors(MAP, SHAPES)
const floorOf: FloorOf = (scene, x, y, z) => pinFloorAt(FLOORS, scene, x, y, z)

describe('pinFloorAt', () => {
  it('takes the floor whose outline holds the place', () => {
    expect(pinFloorAt(FLOORS, SCENE, 20, 50, 20)).toBe(5001)
    expect(pinFloorAt(FLOORS, SCENE, 70, 25, 70)).toBe(5002)
  })

  it('puts a place far below every outline of a group on its deepest floor', () => {
    // Lowest outline bottom 20: more than BELOW_OUTLINES under it, anywhere in the box.
    expect(pinFloorAt(FLOORS, SCENE, 45, 20 - BELOW_OUTLINES - 0.1, 45)).toBe(5002)
    expect(pinFloorAt(FLOORS, SCENE, 45, -300, 5)).toBe(5002)
    // Within BELOW_OUTLINES of the bottom: not below everything known.
    expect(pinFloorAt(FLOORS, SCENE, 45, 20 - BELOW_OUTLINES, 45)).toBe(0)
  })

  it('is the surface outside every group, and inside the box at surface height', () => {
    expect(pinFloorAt(FLOORS, SCENE, 200, -300, 200)).toBe(0)
    expect(pinFloorAt(FLOORS, SCENE + 1, 45, -300, 45)).toBe(0)
    expect(pinFloorAt(FLOORS, SCENE, 45, 200, 45)).toBe(0)
    expect(pinFloorAt(FLOORS, SCENE, 20, 120, 20)).toBe(0)
  })

  it('skips a group without a box or without outlines', () => {
    const floors = pinFloors(
      {
        groups: [
          { id: 60, scene: SCENE, x0: 0, z0: 0, x1: 0, z1: 0, floors: [6001] },
          { id: 61, scene: SCENE, x0: 0, z0: 0, x1: 100, z1: 100, floors: [6101] },
        ],
        floors: [
          { id: 6001, group: 60, level: -1 },
          { id: 6101, group: 61, level: -1 },
        ],
      },
      [],
    )
    expect(pinFloorAt(floors, SCENE, 50, -500, 50)).toBe(0)
  })
})

// ---- object pins and own chests ----------------------------------------------------------

const kind = (id: number, group: string, ref: string, tier?: number): MarkerKind => ({
  id,
  group,
  ref,
  fit: 0.72,
  round: false,
  n: 0,
  ...(tier === undefined ? {} : { tier }),
})
const KINDS = [
  kind(10, 'puzzles', 'puzzle.elemental-monument'),
  kind(20, 'chests', 'chest.common', 1),
]

function file(points: [number, number, number, number, number?][]): MarkerGroup {
  const g = markerGroup(points.length)
  points.forEach(([n, k, x, z, floor], i) => {
    g.n[i] = n
    g.kind[i] = k
    g.x[i] = x
    g.z[i] = z
    g.floor[i] = floor ?? 0
  })
  return g
}

describe('object pins', () => {
  const seeds = new Map([['puzzles', file([[1, 10, 5000, 5000]])]])
  const G = 133_002_011
  const pool: PoolObjectRow[] = [
    [`${G}:2`, 2, 70, -300, 70],
    [`${G}:1`, 2, 72, 25, 72],
    [`${G + 1}:1`, 2, 300, 10, 300],
  ]

  it('stand on the floor of their lowest key, in the floor column the map reads', () => {
    const pins = objectPins({
      scene: SCENE,
      pool,
      own: [],
      seeds,
      kinds: KINDS,
      rail: new Set(['puzzles']),
      floorOf,
    })
    expect(pins.map((p) => [p.keys.length, p.floor])).toEqual(
      expect.arrayContaining([
        [2, 5002],
        [1, 0],
      ]),
    )
    const placed = withObjectPins(seeds, pins).get('puzzles')!
    const at = [...placed.n].indexOf(pins.find((p) => p.floor === 5002)!.n)
    expect(placed.floor[at]).toBe(5002)
    // The badge, the floor picker and opening it read the column like a seed marker's.
    expect(undergroundMarkers(placed.floor, MAP.floors, MAP.groups)[at]).toBe(1)
    expect(markerFloorToShow(placed.floor[at]!, MAP.floors)).toBe(5002)
  })

  it("take the account's own sighting's height", () => {
    const own: ObjectRecord = {
      group: G + 5,
      config: 1,
      family: 2,
      gadget: 0,
      x: 20,
      y: 45,
      z: 20,
      state: 0,
      at: 1_796_000_000,
      dismissed: false,
      hand: false,
    } as ObjectRecord
    const pins = objectPins({
      scene: SCENE,
      pool: [],
      own: [own],
      seeds,
      kinds: KINDS,
      rail: new Set(['puzzles']),
      floorOf,
    })
    expect(pins.map((p) => p.floor)).toEqual([5001])
  })

  it('are on the surface without the floor data', () => {
    const pins = objectPins({
      scene: SCENE,
      pool,
      own: [],
      seeds,
      kinds: KINDS,
      rail: new Set(['puzzles']),
    })
    expect(pins.every((p) => p.floor === 0)).toBe(true)
  })
})

describe('own chests', () => {
  const record = (x: number, y: number, z: number): ChestRecord =>
    ({
      group: 1,
      config: Math.round(x),
      tier: 1,
      x,
      y,
      z,
      status: 'seen',
      at: 1_796_000_000,
      seenAt: 1_796_000_000,
      closedAt: 1_796_000_000,
      hand: false,
      state: 0,
      openedAt: 0,
      gadget: 0,
      drops: [],
      dropsAt: 0,
    }) as ChestRecord
  const ownKind: MarkerKind = { ...KINDS[1]!, id: OWN_KIND_BASE + 1, ref: 'chest.own-1' }

  it('get the floor of their spot; a chest matched to a marker keeps the marker floor', () => {
    const markers = file([[7, 20, 20, 20, 5001]])
    const records = [record(20, -300, 20), record(70, -300, 70), record(400, 0, 400)]
    const match = matchChests(records, chestCandidates([markers]))
    // The first is on marker 7 (drawn as the marker, floor 5001 from its file), the others are own.
    expect([...match.byMarker]).toEqual([[7, 0]])
    expect(match.own).toEqual([1, 2])
    const g = ownChestGroup(records, match.own, [ownKind], { scene: SCENE, floorOf })
    expect([...g.n]).toEqual([OWN_CHEST_BASE, OWN_CHEST_BASE + 1])
    expect([...g.floor]).toEqual([5002, 0])
    expect(markers.floor[0]).toBe(5001)
    // Without the floor data: the surface.
    expect([...ownChestGroup(records, match.own, [ownKind]).floor]).toEqual([0, 0])
  })
})

// ---- the flyout's counts -------------------------------------------------------------------

describe('flyoutCounts', () => {
  it('leaves pins of unknown state out of found and total', () => {
    const g = file([
      [1, 10, 0, 0],
      [2, 10, 1, 1],
      [3, 10, 2, 2],
      [4, 11, 3, 3],
    ])
    const plain = flyoutCounts(g, new Set([1]), new Set())
    expect([...plain.total]).toEqual([
      [10, 3],
      [11, 1],
    ])
    expect([...plain.found]).toEqual([[10, 1]])
    const counted = flyoutCounts(g, new Set([1]), new Set([2, 4]))
    expect([...counted.total]).toEqual([[10, 2]])
    expect([...counted.found]).toEqual([[10, 1]])
  })
})

// ---- the game data ---------------------------------------------------------------------------

describe('with the game data', () => {
  it('gives Teleport Waypoint 877 its floor, so it wears the underground badge', async () => {
    const data = await loadMap()
    const point = data.points.find((p) => p.id === 300_877)!
    expect(point.floor).toBe(3_340_301)
    expect(pointBadge(point.floor, null)).toBe('other')
    expect(pointBadge(point.floor, 3_340_301)).toBe('here')
  })

  it('puts a place far under Beryl Region on its layer group’s deepest floor', async () => {
    const [data, shapes, ranges] = await Promise.all([
      loadMap(),
      loadFloorShapes(),
      loadFloorRanges(),
    ])
    const floors = pinFloors(data, shapes, ranges)
    expect(pinFloorAt(floors, 3, 2425.7, 243.5, 4898.3)).toBe(3_340_301)
    expect(pinFloorAt(floors, 3, 2413.1, -349.5, 4855.1)).toBe(3_340_302)
  })
})
