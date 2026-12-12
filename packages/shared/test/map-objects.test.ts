import { describe, expect, it } from 'vitest'
import {
  OBJECT_FAMILIES,
  OBJECT_LIMITS,
  OBJECT_STORE_FORMAT,
  clearObject,
  decodeObjectStore,
  encodeObjectStore,
  fitObjectScene,
  joinObject,
  mergeObjects,
  normalizeGood,
  normalizeObjects,
  objectNotDone,
  objectRecord,
  POOL_OBJECT_MIN_ACCOUNTS,
  addObjectDelta,
  handObject,
  objectContribution,
  recordFound,
  unclearObject,
  objectScenesRead,
  objectsFingerprint,
  readObjects,
  recordUnmarks,
  type ObjectRecord,
  type ObjectStore,
} from '../src'
import { deflate } from '../src/codec/deflate'
import fixture from './fixtures/gi-objects-fixture.json'

// gi_objects, contract v1 (E:/gdt-playground/refs/map-p2/contract/gi-objects.md):
// the reader's rules, the families' "not done" states, the store's bytes and
// the merge. Made-up objects only.

const T = 1_796_000_000
const G = 133_002_011

/** A valid tuple: scene 3, group G, `config`, family, state, time. */
const tuple = (
  config: number,
  family: number,
  state = 0,
  time = T,
  more: unknown[] = [],
  scene = 3,
  group = G,
): unknown[] => [
  scene,
  group,
  config,
  70710006,
  1203.5,
  210.25,
  -4410.75,
  state,
  time,
  family,
  ...more,
]

describe('the reader', () => {
  it('reads the first 10 numbers of a tuple and skips what follows', () => {
    const read = readObjects({ seen: [tuple(1, 1, 0, T, [99, 'later', [1, 2]])] })!
    expect(read.seen).toEqual([
      {
        scene: 3,
        group: G,
        config: 1,
        gadget: 70710006,
        x: 1203.5,
        y: 210.25,
        z: -4410.75,
        state: 0,
        time: T,
        family: 1,
      },
    ])
  })

  it('refuses the whole list for one bad tuple, and never throws', () => {
    const bad: unknown[] = [
      tuple(1, 1).slice(0, 9), // fewer than 10
      [3, G, 1, 0, 0, 0, 0, 0, T, '1'], // a string among the first 10
      [3.5, G, 1, 0, 0, 0, 0, 0, T, 1],
      [-1, G, 1, 0, 0, 0, 0, 0, T, 1],
      [3, 0, 1, 0, 0, 0, 0, 0, T, 1], // group 0
      [3, G, 0, 0, 0, 0, 0, 0, T, 1], // config 0
      [3, G, 1, -1, 0, 0, 0, 0, T, 1], // gadget below 0
      [3, G, 1, 0, Number.NaN, 0, 0, 0, T, 1],
      [3, G, 1, 0, 0, Number.POSITIVE_INFINITY, 0, 0, T, 1],
      [3, G, 1, 0, 0, 0, 2e9, 0, T, 1], // past the position bound
      [3, G, 1, 0, 0, 0, 0, 65_536, T, 1], // state past 65535
      [3, G, 1, 0, 0, 0, 0, 0, 0, 1], // time 0
      [3, G, 1, 0, 0, 0, 0, 0, T, 0], // family 0
      [3, G, 1, 0, 0, 0, 0, 0, T, 1.5],
      'not a tuple',
    ]
    for (const entry of bad) {
      expect(readObjects({ seen: [tuple(2, 1), entry] }), JSON.stringify(entry)).toBeNull()
    }
    expect(readObjects([])).toBeNull()
    expect(readObjects({ seen: 'no' })).toBeNull()
    expect(readObjects(null)).toBeNull()
    expect(readObjects({})).toEqual({ seen: [] })
  })

  it('skips a family it does not know, without dropping the list', () => {
    const read = readObjects({ seen: [tuple(1, 99), tuple(2, 3)] })!
    expect(read.seen.map((o) => o.config)).toEqual([2])
    // Only unknown families: valid, but nothing kept (the import's reader: absent).
    expect(readObjects({ seen: [tuple(1, 99)] })).toEqual({ seen: [] })
    expect(normalizeObjects({ seen: [tuple(1, 99)] })).toBeNull()
  })

  it('takes at most 4,000 tuples', () => {
    expect(OBJECT_LIMITS.seen).toBe(4_000)
    const full = Array.from({ length: 4_000 }, (_, i) => tuple(i + 1, 6))
    expect(readObjects({ seen: full })!.seen).toHaveLength(4_000)
    expect(readObjects({ seen: [...full, tuple(5_000, 6)] })).toBeNull()
  })

  it('keeps the newest sighting of an object sent twice', () => {
    const read = readObjects({ seen: [tuple(1, 2, 0, T + 5), tuple(1, 2, 201, T)] })!
    expect(read.seen).toHaveLength(1)
    expect(read.seen[0]).toMatchObject({ state: 0, time: T + 5 })
  })

  it('is read by normalizeGood, and not when gi_off names it', () => {
    const file = {
      format: 'GOOD',
      version: 2,
      source: 'Teyvat.me',
      gi_objects: { seen: [tuple(1, 1)] },
    }
    expect(normalizeGood(file).objects?.seen).toHaveLength(1)
    const off = normalizeGood({ ...file, gi_off: ['gi_objects'] })
    expect(off.objects).toBeUndefined()
    expect(off.off).toEqual(['gi_objects'])
    // A bad list drops the key, never the upload.
    expect(normalizeGood({ ...file, gi_objects: { seen: [[1, 2]] } }).objects).toBeUndefined()
  })
})

describe('the families', () => {
  it('says "not done" only for the contract states', () => {
    const {
      seelieCourt,
      elementalMonument,
      torchPuzzle,
      desertHourglass,
      timeTrial,
      rockPile,
      sandPile,
    } = OBJECT_FAMILIES
    expect(objectNotDone(seelieCourt, 0)).toBe(true)
    expect(objectNotDone(seelieCourt, 201)).toBe(false) // in between: ignored
    expect(objectNotDone(seelieCourt, 203)).toBe(false)
    expect(objectNotDone(elementalMonument, 0)).toBe(true)
    expect(objectNotDone(elementalMonument, 201)).toBe(false)
    expect(objectNotDone(elementalMonument, 202)).toBe(false)
    for (const state of [0, 901, 902, 903]) expect(objectNotDone(torchPuzzle, state)).toBe(true)
    for (const state of [201, 900, 904]) expect(objectNotDone(torchPuzzle, state)).toBe(false)
    for (const state of [0, 201, 202]) expect(objectNotDone(desertHourglass, state)).toBe(true)
    expect(objectNotDone(desertHourglass, 203)).toBe(false)
    expect(objectNotDone(timeTrial, 0)).toBe(true)
    expect(objectNotDone(timeTrial, 202)).toBe(false)
    for (const state of [0, 1, 65_535]) {
      expect(objectNotDone(rockPile, state)).toBe(true)
      expect(objectNotDone(sandPile, state)).toBe(true)
    }
    expect(objectNotDone(99, 0)).toBe(false)
  })

  it('a hand clear stops a record from unmarking', () => {
    const record = objectRecord(readObjects({ seen: [tuple(1, 1)] })!.seen[0]!)
    expect(recordUnmarks(record)).toBe(true)
    const cleared = clearObject(record, T + 100)!
    expect(cleared).toMatchObject({ dismissed: true, at: T + 100, state: 0 })
    expect(recordUnmarks(cleared)).toBe(false)
    expect(clearObject(cleared, T + 200)).toBeNull()
    // A clock behind the sighting: the clear still comes after it.
    expect(clearObject(record, T - 50)!.at).toBe(T + 1)
  })
})

const rec = (config: number, more: Partial<ObjectRecord> = {}): ObjectRecord => ({
  group: G,
  config,
  family: 1,
  gadget: 70710006,
  x: 1203.5,
  y: -210.25,
  z: -4410.75,
  state: 0,
  at: T,
  dismissed: false,
  ...more,
})

describe('the store', () => {
  it('round-trips its records, sorted, and reads another format or damage as null', () => {
    const records = [rec(3, { dismissed: true }), rec(1, { group: G + 9, family: 7 }), rec(2)]
    const bytes = encodeObjectStore(records)
    expect(bytes[0]).toBe(OBJECT_STORE_FORMAT)
    expect(decodeObjectStore(bytes)).toEqual([
      rec(2),
      rec(3, { dismissed: true }),
      rec(1, { group: G + 9, family: 7 }),
    ])
    expect(decodeObjectStore(Uint8Array.of(2, ...bytes.subarray(1)))).toBeNull()
    expect(decodeObjectStore(bytes.subarray(0, bytes.length - 3))).toBeNull()
    expect(decodeObjectStore(new Uint8Array())).toBeNull()
  })

  it('skips fields a later writer appended to a record', () => {
    // count 1, group gap, config 1, length, then the known fields and two more bytes.
    const rest = [0, 1, 7, 0, 0, 0, 0, 1, 1, 5, 6]
    const body = Uint8Array.of(1, 10, 1, rest.length, ...rest)
    const read = decodeObjectStore(Uint8Array.of(OBJECT_STORE_FORMAT, ...deflate(body)))
    expect(read).toEqual([
      {
        group: 10,
        config: 1,
        family: 1,
        gadget: 7,
        x: 0,
        y: 0,
        z: 0,
        state: 0,
        at: 1,
        dismissed: false,
      },
    ])
  })

  it('fits a scene past its record limit by dropping the oldest', () => {
    const many = Array.from({ length: OBJECT_LIMITS.perScene + 3 }, (_, i) =>
      rec(i + 1, { at: T + i }),
    )
    const fitted = fitObjectScene(many)!
    expect(fitted.trimmed).toBe(3)
    expect(fitted.records).toHaveLength(OBJECT_LIMITS.perScene)
    expect(fitted.records[0]!.config).toBe(4)
  })
})

describe('the merge', () => {
  const upload = (...tuples: unknown[][]) => readObjects({ seen: tuples })!

  it('is idempotent, and the newest sighting wins in any order', () => {
    const older = upload(tuple(1, 1, 0, T), tuple(2, 3, 0, T))
    const newer = upload(tuple(1, 1, 203, T + 60))
    const a = mergeObjects(mergeObjects(new Map(), older).store, newer).store
    const b = mergeObjects(mergeObjects(new Map(), newer).store, older).store
    expect(a).toEqual(b)
    expect(a.get(3)!.map((r) => [r.config, r.state])).toEqual([
      [1, 203],
      [2, 0],
    ])
    expect(mergeObjects(a, newer).store).toEqual(a)
    expect(mergeObjects(a, older).store).toEqual(a)
  })

  it('a dismissal survives newer sightings in the same state; another state ends it', () => {
    const store: ObjectStore = mergeObjects(new Map(), upload(tuple(1, 1, 0, T))).store
    const cleared: ObjectStore = new Map([[3, [clearObject(store.get(3)![0]!, T + 100)!]]])
    const dismissed = (s: ObjectStore) => s.get(3)![0]!.dismissed
    // An older sighting: nothing changes.
    expect(dismissed(mergeObjects(cleared, upload(tuple(1, 1, 0, T + 50))).store)).toBe(true)
    // The next login sees it the same (state 0): still dismissed, never unmarks.
    const same = mergeObjects(cleared, upload(tuple(1, 1, 0, T + 200))).store
    expect(same.get(3)![0]).toMatchObject({ dismissed: true, at: T + 200, state: 0 })
    expect(recordUnmarks(same.get(3)![0]!)).toBe(false)
    // And again after that.
    const later = mergeObjects(same, upload(tuple(1, 1, 0, T + 400))).store
    expect(recordUnmarks(later.get(3)![0]!)).toBe(false)
    // Another state (the court in between) ends the dismissal…
    const moved = mergeObjects(later, upload(tuple(1, 1, 201, T + 500))).store
    expect(dismissed(moved)).toBe(false)
    // …so a later not-done sighting unmarks again.
    const reset = mergeObjects(moved, upload(tuple(1, 1, 0, T + 600))).store
    expect(recordUnmarks(reset.get(3)![0]!)).toBe(true)
  })

  it('joins by time: at an equal time a dismissal, then the higher state; same state keeps a dismissal', () => {
    const seen = rec(1)
    const hand = rec(1, { dismissed: true })
    expect(joinObject(seen, hand)).toBe(hand)
    expect(joinObject(hand, seen)).toBe(hand)
    expect(joinObject(rec(1, { state: 203 }), rec(1))).toEqual(rec(1, { state: 203 }))
    const newer = rec(1, { at: T + 5 })
    expect(joinObject(hand, newer)).toEqual(rec(1, { at: T + 5, dismissed: true }))
    expect(joinObject(newer, hand)).toEqual(rec(1, { at: T + 5, dismissed: true }))
    expect(joinObject(hand, rec(1, { at: T + 5, state: 203 })).dismissed).toBe(false)
  })

  it('reads only part of the store: the scene limit counts every row', () => {
    const part: ObjectStore = new Map([[3, [rec(1)]]])
    const upload5 = upload(tuple(1, 6, 0, T, [], 5))
    expect(mergeObjects(part, upload5, OBJECT_LIMITS.scenes).dropped).toBe(1)
    expect(mergeObjects(part, upload5, OBJECT_LIMITS.scenes - 1).store.has(5)).toBe(true)
    expect(objectScenesRead(upload(tuple(1, 6, 0, T, [], 7), tuple(2, 6, 0, T, [], 3)))).toEqual([
      0, 3, 7,
    ])
  })

  it('places scene 0 objects by their group, and moves waiting ones once known', () => {
    const first = mergeObjects(new Map(), upload(tuple(1, 6, 0, T, [], 0))).store
    expect([...first.keys()]).toEqual([0])
    const later = mergeObjects(first, upload(tuple(2, 6, 0, T, [], 3))).store
    expect(later.get(0)).toEqual([])
    expect(later.get(3)!.map((r) => r.config)).toEqual([1, 2])
    // The same upload's own group places it at once.
    const both = mergeObjects(new Map(), upload(tuple(1, 6, 0, T, [], 0), tuple(2, 6, 0, T, [], 3)))
    expect(both.store.get(3)!.map((r) => r.config)).toEqual([1, 2])
  })

  it('drops scenes past the limits and counts them', () => {
    const big = mergeObjects(new Map(), upload(tuple(1, 6, 0, T, [], OBJECT_LIMITS.maxScene + 1)))
    expect(big.dropped).toBe(1)
    expect(big.store.size).toBe(0)
    const store: ObjectStore = new Map(
      Array.from({ length: OBJECT_LIMITS.scenes }, (_, i) => [i + 1, [rec(1)]]),
    )
    const full = mergeObjects(store, upload(tuple(1, 6, 0, T, [], 500), tuple(2, 6, 0, T, [], 1)))
    expect(full.dropped).toBe(1)
    expect(full.store.has(500)).toBe(false)
    expect(full.store.get(1)).toHaveLength(2)
  })

  it('fingerprints the same upload the same way', async () => {
    const a = await objectsFingerprint(upload(tuple(1, 1)))
    expect(a).toBe(await objectsFingerprint(upload(tuple(1, 1))))
    expect(a).not.toBe(await objectsFingerprint(upload(tuple(1, 1, 203))))
  })
})

describe('the contract fixture (Capture writes it, byte for byte here)', () => {
  it('reads `upload`: every tuple, the 11th element skipped, scene 0 kept for the store', () => {
    const good = normalizeGood(fixture.upload)
    const seen = good.objects!.seen
    expect(seen.map((o) => [o.scene, o.config, o.family, o.state])).toEqual([
      [0, 11007, 6, 0],
      [3, 5011, 1, 0],
      [3, 5012, 2, 201],
      [3, 7009, 3, 902],
      [3, 755001, 4, 202],
      [3, 755004, 5, 0],
      [3, 756002, 7, 0],
    ])
    expect(seen[4]).toEqual({
      scene: 3,
      group: 133309755,
      config: 755001,
      gadget: 70330228,
      x: -1840.25,
      y: 96,
      z: 3120.5,
      state: 202,
      time: 1796000040,
      family: 4,
    })
    // Not done: all but the lit monument (201).
    expect(seen.map((o) => objectNotDone(o.family, o.state))).toEqual([
      true,
      true,
      false,
      true,
      true,
      true,
      true,
    ])
    // The scene 0 rock pile waits on scene 0 (no other entry of its group has a scene).
    const { store } = mergeObjects(new Map(), good.objects!)
    expect(store.get(0)!.map((r) => r.config)).toEqual([11007])
    expect(store.get(3)).toHaveLength(6)
  })

  it('reads `live`: the court brought home later ends its unmarking', () => {
    const first = mergeObjects(new Map(), normalizeGood(fixture.upload).objects!).store
    const live = readObjects(fixture.live.gi_objects)!
    expect(live.seen).toHaveLength(1)
    const after = mergeObjects(first, live).store
    const court = after.get(3)!.find((r) => r.config === 5011)!
    expect(court).toMatchObject({ state: 203, at: 1796000300 })
    expect(recordUnmarks(court)).toBe(false)
  })

  it('leaves `off` without objects, and refuses `tooShort` (9 elements)', () => {
    const off = normalizeGood(fixture.off)
    expect(off.objects).toBeUndefined()
    expect(off.off).toEqual(['gi_objects'])
    expect(readObjects(fixture.tooShort.gi_objects)).toBeNull()
    const short = normalizeGood(fixture.tooShort)
    expect(short.objects).toBeUndefined()
    expect(short.off).toEqual([])
  })
})

describe("players' sightings (1.21.20)", () => {
  const hand = (config: number, more: Partial<ObjectRecord> = {}) =>
    handObject({ group: G, config, family: 2, gadget: 0, x: 10, y: 5, z: -20, ...more }, T + 50)

  it('keeps the hand flag in the bytes (bit 1), and only on hand records', () => {
    const records = [rec(1), hand(2), rec(3, { dismissed: true })]
    const read = decodeObjectStore(encodeObjectStore(records))!
    expect(read[1]).toMatchObject({ hand: true, dismissed: true, state: 0, at: T + 50 })
    expect('hand' in read[0]!).toBe(false)
    expect('hand' in read[2]!).toBe(false)
    expect(read).toEqual(records)
  })

  it('a Capture sighting newer than a hand record replaces it; an older one goes under the hand mark', () => {
    const made = hand(2)
    // Newer (a later `at`): the sighting decides, either order.
    const done = rec(2, { family: 2, at: T + 999, state: 1 })
    expect(joinObject(made, done)).toEqual(done)
    expect(joinObject(done, made)).toEqual(done)
    const newer = rec(2, { family: 2, at: T + 51, state: 0 })
    expect(joinObject(made, newer)).toEqual(newer)
    expect(joinObject(newer, made)).toEqual(newer)
    // Older or at the same time: the hand mark stays, over the sighting's facts
    // (as if the sighting came first and the player marked it found then).
    for (const at of [T - 1000, T + 50]) {
      const seen = rec(2, { family: 2, gadget: 7, x: 11, at, state: 0 })
      const under = { ...seen, at: T + 50, dismissed: true }
      expect(joinObject(made, seen)).toEqual(under)
      expect(joinObject(seen, made)).toEqual(under)
      expect('hand' in joinObject(made, seen)).toBe(false)
      // Idempotent: the same hand mark or sighting again changes nothing.
      expect(joinObject(under, made)).toEqual(under)
      expect(joinObject(under, seen)).toEqual(under)
    }
    // Two hand records: joined like any two observations (either order, one answer).
    const other = handObject({ group: G, config: 2, family: 2, gadget: 0, x: 10, y: 5, z: -20 }, T)
    expect(joinObject(made, other)).toEqual(made)
    expect(joinObject(other, made)).toEqual(made)
  })

  it('is found by its state, a dismissal or a hand mark; a pile only by hand', () => {
    expect(recordFound(rec(1, { family: 2, state: 0 }))).toBe(false)
    expect(recordFound(rec(1, { family: 2, state: 1 }))).toBe(true)
    expect(recordFound(rec(1, { family: 2, state: 0, dismissed: true }))).toBe(true)
    expect(recordFound(rec(1, { family: 6, state: 3 }))).toBe(false)
    expect(recordFound(hand(1))).toBe(true)
  })

  it('takes a hand mark back: a hand record goes, a dismissal ends, a done sighting stays', () => {
    expect(unclearObject(hand(1), T + 60)).toBeNull()
    expect(unclearObject(rec(1, { dismissed: true }), T + 60)).toMatchObject({
      dismissed: false,
      at: T + 60,
    })
    expect(unclearObject(rec(1, { state: 1 }), T + 60)).toBeUndefined()
    expect(unclearObject(rec(1), T + 60)).toBeUndefined()
  })

  it('counts every sighting of a known scene, done or not, never a hand record or an hourglass', () => {
    const records = [
      rec(1, { family: 1, x: 10.4, y: 2.6, z: -3.5 }),
      rec(2, { family: 2, state: 1 }),
      rec(3, { family: 4 }),
      hand(4),
      rec(5, { family: 6, dismissed: true }),
    ]
    const part = objectContribution(3, records)
    expect([...part.keys()]).toEqual([`${G}:1`, `${G}:2`, `${G}:5`])
    expect(part.get(`${G}:1`)).toEqual({ family: 1, gadget: 70710006, x: 10, y: 3, z: -3 })
    expect(objectContribution(0, records).size).toBe(0)
    expect(objectContribution(3, null).size).toBe(0)
  })

  it("a row's change is the set difference of its parts, summed over rows", () => {
    const a = objectContribution(3, [rec(1), rec(2)])
    const b = objectContribution(3, [rec(2), rec(3)])
    const delta = addObjectDelta([], 3, a, b)
    expect(delta.map((d) => [d.k, d.seen])).toEqual([
      [`${G}:3`, 1],
      [`${G}:1`, -1],
    ])
    // A second row taking object 3 as well: +2; one giving 3 back: 0 and gone.
    const twice = addObjectDelta(delta, 3, null, objectContribution(3, [rec(3)]))
    expect(twice.find((d) => d.k === `${G}:3`)?.seen).toBe(2)
    const back = addObjectDelta(delta, 3, objectContribution(3, [rec(3)]), null)
    expect(back.find((d) => d.k === `${G}:3`)).toBeUndefined()
    // The same part on both sides: nothing.
    expect(addObjectDelta([], 3, a, a)).toEqual([])
    expect(addObjectDelta([], 3, null, null)).toEqual([])
    expect(POOL_OBJECT_MIN_ACCOUNTS).toBe(3)
  })
})
