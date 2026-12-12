import { describe, expect, it } from 'vitest'
import { handObject, type ObjectRecord, type PoolObjectRow } from '@gdt/shared/map-objects'
import { markerGroup, type MarkerGroup, type MarkerKind } from '../map-markers'
import {
  OBJECT_PIN_BASE,
  OBJECT_PIN_SPAN,
  isObjectPin,
  objectPinNumber,
  objectPins,
  pinChangeKeys,
  pinState,
  pinStates,
  recordsByKey,
  withObjectPins,
} from '../map-object-pins'
import { OWN_CHEST_BASE } from '../map-chests'

// Object pins (T27): made-up kinds, markers and objects only.

const kind = (id: number, group: string, ref: string): MarkerKind => ({
  id,
  group,
  ref,
  fit: 0.72,
  round: false,
  n: 0,
})
const KINDS: MarkerKind[] = [
  kind(10, 'puzzles', 'puzzle.elemental-monument'),
  kind(11, 'puzzles', 'puzzle.seelie'),
  kind(12, 'puzzles', 'puzzle.large-rock-pile'),
  kind(13, 'puzzles', 'puzzle.small-rock-pile'),
  kind(14, 'other', 'other.stone-pile-mora-chest'),
  kind(20, 'chests', 'chest.common'),
]
const RAIL = new Set(['puzzles', 'other', 'chests'])
const SCENE = 3
const G = 133_002_011

/** A seed file: [n, kind, x, z, area] per point, numbers ascending. */
function file(points: [number, number, number, number, number?][]): MarkerGroup {
  const g = markerGroup(points.length)
  points.forEach(([n, k, x, z, area], i) => {
    g.n[i] = n
    g.kind[i] = k
    g.x[i] = x
    g.z[i] = z
    g.area[i] = area ?? 0
  })
  return g
}

const seeds = (extra: Record<string, MarkerGroup> = {}) =>
  new Map<string, MarkerGroup>([
    [
      'puzzles',
      file([
        [1, 10, 0, 0, 7],
        [2, 12, 500, 500, 8],
      ]),
    ],
    ['other', file([[3, 14, 1000, 1000, 9]])],
    ...Object.entries(extra),
  ])

const row = (config: number, family: number, x: number, z: number): PoolObjectRow => [
  `${G}:${config}`,
  family,
  x,
  1,
  z,
]

const rec = (config: number, more: Partial<ObjectRecord> = {}): ObjectRecord => ({
  group: G,
  config,
  family: 2,
  gadget: 0,
  x: 200,
  y: 1,
  z: 200,
  state: 0,
  at: 1_796_000_000,
  dismissed: false,
  ...more,
})

const pins = (pool: PoolObjectRow[], own: ObjectRecord[] = [], files = seeds()) =>
  objectPins({ scene: SCENE, pool, own, seeds: files, kinds: KINDS, rail: RAIL })

describe('object pin numbers', () => {
  it('are stable, between the marker files and the own chests', () => {
    const n = objectPinNumber(SCENE, G, 1)
    expect(objectPinNumber(SCENE, G, 1)).toBe(n)
    expect(objectPinNumber(SCENE + 1, G, 1)).not.toBe(n)
    expect(isObjectPin(n)).toBe(true)
    expect(isObjectPin(OBJECT_PIN_BASE - 1)).toBe(false)
    expect(isObjectPin(null)).toBe(false)
    expect(OBJECT_PIN_BASE + OBJECT_PIN_SPAN).toBeLessThan(OWN_CHEST_BASE)
  })
})

describe('making the pins', () => {
  it("pins an object no seed marker of its kinds is near, as the family's first kind", () => {
    const made = pins([row(1, 2, 200, 200), row(2, 2, 10, 5)])
    // Object 2 sits 11 units from the seed monument (within 20): no pin.
    expect(made).toHaveLength(1)
    expect(made[0]).toMatchObject({ kind: 10, group: 'puzzles', family: 2, x: 200, z: 200 })
    expect(made[0]!.keys).toEqual([[G, 1]])
    expect(made[0]!.n).toBe(objectPinNumber(SCENE, G, 1))
  })

  it('checks every kind of the family, in every group, and waits until all are loaded', () => {
    // A rock pile 5 units from the stone pile (Mora chest) marker in `other`.
    const rock = [row(1, 6, 1005, 1000)]
    expect(pins(rock)).toEqual([])
    const withoutOther = new Map(seeds())
    withoutOther.delete('other')
    expect(pins(rock, [], withoutOther)).toEqual([])
    // Far from every rock marker: a pin of the first rock kind.
    expect(pins([row(2, 6, 3000, 3000)])[0]).toMatchObject({ kind: 12 })
  })

  it('makes none for an hourglass, a family without a kind, or a group off the rail', () => {
    expect(pins([row(1, 4, 3000, 3000)])).toEqual([])
    expect(
      objectPins({
        scene: SCENE,
        pool: [row(1, 2, 3000, 3000)],
        own: [],
        seeds: seeds(),
        kinds: KINDS,
        rail: new Set(['chests']),
      }),
    ).toEqual([])
  })

  it('makes one pin of objects of a family within a few units, and of the own copy of a listed one', () => {
    const made = pins([row(1, 2, 200, 200), row(2, 2, 202, 201), row(3, 1, 201, 200)], [rec(1)])
    expect(made).toHaveLength(2)
    const monument = made.find((p) => p.family === 2)!
    expect(monument.keys).toEqual([
      [G, 1],
      [G, 2],
    ])
    expect([...monument.pool.keys()]).toEqual([`${G}:1`, `${G}:2`])
  })

  it("pins the account's own sightings without the list, never its hand records", () => {
    expect(pins([], [rec(1)])).toHaveLength(1)
    const made = handObject({ group: G, config: 2, family: 2, gadget: 0, x: 900, y: 0, z: 900 }, 1)
    expect(pins([], [made])).toEqual([])
  })

  it("puts the pins into their kind's file after the seed points, on the surface, with an area", () => {
    const files = seeds()
    const made = pins([row(1, 2, 20, 30), row(2, 2, 600, 600)])
    expect(made).toHaveLength(2)
    const joined = withObjectPins(files, made)
    expect(joined.get('other')).toBe(files.get('other'))
    const puzzles = joined.get('puzzles')!
    expect(puzzles.length).toBe(4)
    expect([...puzzles.n]).toEqual([1, 2, ...made.map((p) => p.n)])
    expect([...puzzles.kind].slice(2)).toEqual([10, 10])
    expect([...puzzles.floor].slice(2)).toEqual([0, 0])
    // The nearest seed point's area: (20, 30) is by point 1 (area 7), (600, 600) by point 2 (8).
    const byN = new Map(made.map((p, i) => [p.n, i + 2]))
    expect(puzzles.area[byN.get(objectPinNumber(SCENE, G, 1))!]).toBe(7)
    expect(puzzles.area[byN.get(objectPinNumber(SCENE, G, 2))!]).toBe(8)
    expect(files.get('puzzles')!.length).toBe(2)
  })
})

describe("a pin's found state", () => {
  const pin = { n: objectPinNumber(SCENE, G, 1), keys: [[G, 1]] as [number, number][] }
  const state = (own: ObjectRecord[], local: number[] = []) =>
    pinState(pin, recordsByKey(own), new Set(local))

  it('own sighting not done: not found; done: found by Capture; dismissed or by hand: found by hand', () => {
    expect(state([rec(1)])).toEqual({
      found: false,
      byCapture: false,
      byHand: false,
      seenNotDone: true,
    })
    expect(state([rec(1, { state: 1 })])).toMatchObject({ found: true, byCapture: true })
    expect(state([rec(1, { dismissed: true })])).toMatchObject({
      found: true,
      byHand: true,
      byCapture: false,
    })
    const made = handObject({ group: G, config: 1, family: 2, gadget: 0, x: 0, y: 0, z: 0 }, 5)
    expect(state([made])).toMatchObject({ found: true, byHand: true, byCapture: false })
    // A not-done sighting wins over a browser mark.
    expect(state([rec(1)], [pin.n])).toMatchObject({ found: false })
  })

  it("no record: the browser's found mark of its number decides", () => {
    expect(state([])).toMatchObject({ found: false })
    expect(state([], [pin.n])).toMatchObject({ found: true, byHand: true })
    expect(pinStates([pin as never], [], new Set()).get(pin.n)).toMatchObject({ found: false })
  })

  it('a hand change names every key to mark found, and only hand-made ones to take back', () => {
    const two = {
      keys: [
        [G, 1],
        [G, 2],
        [G, 3],
      ] as [number, number][],
    }
    const own = recordsByKey([
      rec(1, { dismissed: true }),
      rec(2, { state: 1 }),
      handObject({ group: G, config: 3, family: 2, gadget: 0, x: 0, y: 0, z: 0 }, 5),
    ])
    expect(pinChangeKeys(two, true, own)).toEqual(two.keys)
    expect(pinChangeKeys(two, false, own)).toEqual([
      [G, 1],
      [G, 3],
    ])
  })
})
