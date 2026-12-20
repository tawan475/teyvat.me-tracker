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
  unknownPins,
  withMore,
  withObjectPins,
} from '../map-object-pins'
import { OWN_CHEST_BASE, bulkPick, bulkUnpick } from '../map-chests'
import { markersNotFound } from '../map-marks'
import { trackedMarkers } from '../map-track'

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

const row = (config: number, family: number, x: number, z: number, group = G): PoolObjectRow => [
  `${group}:${config}`,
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
    const made = pins([row(1, 2, 200, 200), row(2, 2, 10, 5, G + 1)])
    // Object 2 (another puzzle) sits 11 units from the seed monument (within 20): no pin.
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

  it("makes one pin of a puzzle's objects (one family, one group id) at their centre (T29a)", () => {
    // Six made-up monument tablets of one group, up to 30 units apart (past OBJECT_PIN_MERGE).
    const P = 133_309_999
    const tablet = (config: number, x: number, z: number): PoolObjectRow => [
      `${P}:${config}`,
      2,
      x,
      1,
      z,
    ]
    const six = [
      tablet(5, 300, 300),
      tablet(15, 310, 300),
      tablet(16, 320, 300),
      tablet(17, 330, 300),
      tablet(18, 300, 330),
      tablet(24, 310, 330),
    ]
    const before = six.map(([key]) => {
      const [g, c] = key.split(':').map(Number) as [number, number]
      return objectPinNumber(SCENE, g, c)
    })
    const made = pins(six)
    expect(made).toHaveLength(1)
    expect(made[0]).toMatchObject({ family: 2, kind: 10, x: 311.67, z: 310 })
    expect(made[0]!.keys).toEqual([5, 15, 16, 17, 18, 24].map((c) => [P, c]))
    expect([...made[0]!.pool.keys()]).toEqual(six.map(([key]) => key))
    // Numbered from the lowest key: the pin of tablet 5 keeps its number, the other five go.
    expect(made[0]!.n).toBe(before[0])
    // Another family in the same group is its own pin; another group further than a few units too.
    const more = pins([...six, [`${P}:40`, 1, 3000, 1, 3000]])
    expect(more).toHaveLength(2)
    expect(more.map((p) => p.family).sort()).toEqual([1, 2])
    const other = pins([...six, [`${P + 1}:1`, 2, 900, 1, 900]])
    expect(other).toHaveLength(2)
  })

  it('makes no pin of a puzzle one of whose objects is on a seed marker', () => {
    // Tablet 2 is 11 units from the seed monument at (0, 0); tablet 1 is 40 away.
    const made = pins([row(1, 2, 40, 0), row(2, 2, 10, 5)])
    expect(made).toEqual([])
    // The far tablet alone still makes its pin.
    expect(pins([row(1, 2, 40, 0)])).toHaveLength(1)
  })

  it('keeps the number and place of a one-object pin', () => {
    const made = pins([row(7, 2, 200.5, 199.25)])
    expect(made[0]).toMatchObject({ n: objectPinNumber(SCENE, G, 7), x: 200.5, z: 199.25 })
    const own = pins([], [rec(7, { x: 123.45, z: -67.89 })])
    expect(own[0]).toMatchObject({ n: objectPinNumber(SCENE, G, 7), x: 123.45, z: -67.89 })
  })

  it("pins the account's own sightings without the list, never its hand records", () => {
    expect(pins([], [rec(1)])).toHaveLength(1)
    const made = handObject({ group: G, config: 2, family: 2, gadget: 0, x: 900, y: 0, z: 900 }, 1)
    expect(pins([], [made])).toEqual([])
  })

  it("puts the pins into their kind's file after the seed points, on the surface, with an area", () => {
    const files = seeds()
    const made = pins([row(1, 2, 20, 30), row(2, 2, 600, 600, G + 1)])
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
    expect(puzzles.area[byN.get(objectPinNumber(SCENE, G + 1, 2))!]).toBe(8)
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
      unknown: false,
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
    expect(state([], [pin.n])).toMatchObject({ found: true, byHand: true, unknown: false })
    expect(pinStates([pin as never], [], new Set()).get(pin.n)).toMatchObject({ found: false })
  })

  it('is unknown with no own record of any object and no browser mark (T29a)', () => {
    expect(state([])).toEqual({
      found: false,
      byCapture: false,
      byHand: false,
      seenNotDone: false,
      unknown: true,
    })
    // Any own record or a browser mark makes it known: today's rules.
    expect(state([rec(1)])).toMatchObject({ found: false, unknown: false, seenNotDone: true })
    expect(state([rec(1, { state: 1 })])).toMatchObject({ found: true, unknown: false })
    expect(state([], [pin.n])).toMatchObject({ found: true, unknown: false })
    const made = handObject({ group: G, config: 1, family: 2, gadget: 0, x: 0, y: 0, z: 0 }, 5)
    expect(state([made])).toMatchObject({ found: true, byHand: true, unknown: false })
    // A record of another object says nothing about this pin.
    expect(state([rec(9, { state: 1 })])).toMatchObject({ unknown: true })
  })

  it("a puzzle's pin: found when every object with a record is done and one has one", () => {
    const six = {
      n: objectPinNumber(SCENE, G, 5),
      keys: [5, 15, 16].map((c) => [G, c]) as [number, number][],
    }
    const of = (own: ObjectRecord[], local: number[] = []) =>
      pinState(six, recordsByKey(own), new Set(local))
    expect(of([])).toMatchObject({ found: false, unknown: true })
    expect(of([rec(15, { state: 1 })])).toMatchObject({
      found: true,
      byCapture: true,
      unknown: false,
    })
    expect(of([rec(15, { state: 1 }), rec(16)])).toMatchObject({ found: false, seenNotDone: true })
    // A hand "Mark found" names every object of the pin.
    expect(pinChangeKeys(six, true, recordsByKey([]))).toEqual(six.keys)
    const marked = six.keys.map(([g, c]) =>
      handObject({ group: g, config: c, family: 2, gadget: 0, x: 0, y: 0, z: 0 }, 5),
    )
    expect(of(marked)).toMatchObject({ found: true, byHand: true, unknown: false })
  })

  it('unknown pins are settled for Track left, Hide found and the bulk mark, never shown found', () => {
    const states = new Map([
      [1, { found: false, byCapture: false, byHand: false, seenNotDone: false, unknown: true }],
      [2, { found: false, byCapture: false, byHand: false, seenNotDone: true, unknown: false }],
      [3, { found: true, byCapture: true, byHand: false, seenNotDone: false, unknown: false }],
    ])
    const unknown = unknownPins(states)
    expect([...unknown]).toEqual([1])
    const shown = new Set([3, 100])
    const settled = withMore(shown, unknown)
    expect([...settled].sort((a, b) => a - b)).toEqual([1, 3, 100])
    expect(shown.has(1)).toBe(false)
    expect(withMore(shown, new Set([3]))).toBe(shown)
    // Track left: a tracked kind's unknown pin is not "left".
    const n = Int32Array.from([1, 2, 3])
    const kinds = Uint16Array.from([10, 10, 10])
    expect([...trackedMarkers(n, kinds, 3, new Set([10]), settled)]).toEqual([1])
    const file = markerGroup(3)
    file.n.set([1, 2, 3])
    file.kind.set([10, 10, 10])
    // Hide found: the found and the unknown pin go, the one seen not done stays; a selected one too.
    expect([...markersNotFound(file, settled, null).n]).toEqual([2])
    expect([...markersNotFound(file, settled, 1).n]).toEqual([1, 2])
    // The bulk mark: "found" offers only the known not-found pin, "not found" takes none.
    expect(bulkPick(file, new Set([10]), null, settled, new Set()).ns).toEqual([2])
    expect(bulkPick(file, new Set([10]), null, settled, new Set()).skipped).toBe(0)
    expect(bulkUnpick(file, new Set([10]), null, new Set(), settled, new Set()).ns).toEqual([])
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
