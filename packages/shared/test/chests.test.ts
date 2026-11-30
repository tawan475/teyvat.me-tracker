import { describe, expect, it } from 'vitest'
import {
  CHEST_LIMITS,
  CHEST_STORE_FORMAT,
  chestScenes,
  chestsFingerprint,
  decodeChestStore,
  encodeChestStore,
  fitChestScene,
  handChest,
  handRecord,
  joinChest,
  keepChestScenes,
  mergeChests,
  normalizeChests,
  normalizeGood,
  openedRecord,
  readDrops,
  resolveChestScenes,
  seenRecord,
  type ChestRecord,
  type ChestStore,
  type NormalizedChests,
} from '../src'
import { deflate, inflateLimited } from '../src/codec/deflate'
import fixture from './fixtures/gi-chests-fixture.json'
import realIds from './fixtures/gi-chests-real-ids.json'

// gi_chests, contract v1 + addition 1 (E:/gdt-playground/refs/map-p2/contract):
// the reader's rules, the store's bytes and the merge. Made-up chests only.

const T = 1_796_000_000

/** Real-sized (9-digit) group ids for generated chests, made up. */
const REAL_GROUPS = [133_004_001, 511_002_004, 999_999_999] as const

/** A valid seen tuple of group `g`, config `c`. */
const seen = (g: number, c: number, more: unknown[] = []): unknown[] => [
  3,
  g,
  c,
  2,
  100.5,
  20,
  -30.25,
  0,
  ...more,
]
const opened = (g: number, c: number, time: number, more: unknown[] = []): unknown[] => [
  3,
  g,
  c,
  2,
  100.5,
  20,
  -30.25,
  time,
  ...more,
]

describe('the contract fixture', () => {
  it('reads `full`: a 9-number tuple keeps its first 8 (the 9th is the gadget), scene 0 waits', () => {
    const chests = normalizeChests(fixture.full.gi_chests)!
    expect(chests.seen).toHaveLength(4)
    expect(chests.opened).toHaveLength(2)
    expect(chests.seen![0]).toEqual({
      scene: 0,
      group: 133002011,
      config: 11003,
      tier: 2,
      x: 1203.5,
      y: 210.25,
      z: -4410.75,
      state: 101,
      gadget: 0,
    })
    // [3, 133001005, 5002, 4, …, 101, 7]: element 9 read as the gadget id.
    expect(chests.seen![2]).toMatchObject({ config: 5002, state: 101, gadget: 7 })
    expect(chests.opened![1]).toEqual({
      scene: 11,
      group: 511002004,
      config: 4002,
      tier: 3,
      x: 512.75,
      y: 12.5,
      z: 96.3,
      time: 1796000360,
      gadget: 0,
    })
  })

  it('reads `openedOnly` and leaves `switchedOff` without chests', () => {
    expect(normalizeChests(fixture.openedOnly.gi_chests)).toEqual({
      opened: [
        {
          scene: 3,
          group: 133001007,
          config: 7004,
          tier: 1,
          x: 2401,
          y: 240.1,
          z: -802.6,
          time: 1796000000,
          gadget: 0,
        },
      ],
    })
    const off = normalizeGood(fixture.switchedOff)
    expect(off.chests).toBeUndefined()
    expect(off.off).toEqual(['gi_chests'])
    // A file naming the switch off is not believed to carry chests either.
    expect(normalizeGood({ ...fixture.full, gi_off: ['gi_chests'] }).chests).toBeUndefined()
    expect(normalizeGood(fixture.full).chests).toEqual(normalizeChests(fixture.full.gi_chests))
  })

  it('reads `withDrops`: the gadget id and the drops array', () => {
    const chests = normalizeChests(fixture.withDrops.gi_chests)!
    expect(chests.seen![0]).toMatchObject({ config: 5001, gadget: 70210011 })
    expect(chests.opened![0]).toMatchObject({
      config: 7004,
      gadget: 70210011,
      drops: [201, 2, 202, 1234, 104002, 3],
    })
    // The second opening has its gadget and no drops (unknown, never "empty").
    expect(chests.opened![1]).toMatchObject({ config: 9001, gadget: 70210115 })
    expect(chests.opened![1]!.drops).toBeUndefined()
  })
})

describe("the reader's rules", () => {
  const one = (list: 'seen' | 'opened', tuple: unknown) =>
    normalizeChests({ [list]: [tuple], ...(list === 'seen' ? { opened: [opened(9, 9, T)] } : {}) })

  it('drops a list for one bad entry, never the other list', () => {
    const bad: unknown[] = [
      [3, 1, 1, 2, 0, 0, 0], // shorter than 8
      [3, 1, 1, 2, 0, 0, '0', 0], // a string among the first 8
      [3.5, 1, 1, 2, 0, 0, 0, 0], // scene not an integer
      [-1, 1, 1, 2, 0, 0, 0, 0],
      [2 ** 31, 1, 1, 2, 0, 0, 0, 0],
      [3, 0, 1, 2, 0, 0, 0, 0], // group 0
      [3, 1, 2 ** 31, 2, 0, 0, 0, 0],
      [3, 1, 1, 0, 0, 0, 0, 0], // tier 0
      [3, 1, 1, 6, 0, 0, 0, 0],
      [3, 1, 1, 2, Number.NaN, 0, 0, 0],
      [3, 1, 1, 2, 0, Number.POSITIVE_INFINITY, 0, 0],
      [3, 1, 1, 2, 0, 0, 2e9, 0], // past the position bound
      [3, 1, 1, 2, 0, 0, 0, 102], // an opened state in `seen`
      [3, 1, 1, 2, 0, 0, 0, -1],
      [3, 1, 1, 2, 0, 0, 0, 65_536],
      [3, 1, 1, 2, 0, 0, 0, 1.5],
      'not a tuple',
      null,
    ]
    for (const tuple of bad) {
      const read = normalizeChests({ seen: [seen(1, 2), tuple], opened: [opened(9, 9, T)] })
      expect(read, JSON.stringify(tuple)).toEqual({
        opened: [expect.objectContaining({ group: 9 })],
      })
    }
    for (const time of [0, -5, 2 ** 32 + 1, 1.5]) {
      expect(one('opened', opened(1, 1, time))).toBeNull()
    }
    expect(one('opened', opened(1, 1, 2 ** 32))).not.toBeNull()
    expect(one('seen', [3, 1, 1, 2, 0, 0, 0, 65_535])!.seen).toHaveLength(1)
  })

  it('rounds positions to 2 decimals and keeps more numbers past 8 out', () => {
    const read = normalizeChests({ seen: [[5, 7, 8, 5, 1.234, -2.345, 3.006, 104, 11, 12, 13]] })!
    expect(read.seen![0]).toEqual({
      scene: 5,
      group: 7,
      config: 8,
      tier: 5,
      x: 1.23,
      y: -2.35,
      z: 3.01,
      state: 104,
      gadget: 11,
    })
  })

  it('skips an element 9 or 10 of an unexpected type, never the tuple', () => {
    const read = normalizeChests({
      seen: [seen(1, 1, ['x']), seen(1, 2, [0]), seen(1, 3, [2 ** 31])],
      opened: [
        opened(2, 1, T, [{}, [1, 1]]),
        opened(2, 2, T, [5, 'drops']),
        opened(2, 3, T, [5, [1, 2, 3]]),
      ],
    })!
    expect(read.seen!.map((s) => s.gadget)).toEqual([0, 0, 0])
    expect(read.opened!.map((o) => [o.gadget, o.drops])).toEqual([
      [0, [1, 1]],
      [5, undefined],
      [5, undefined],
    ])
  })

  it('ignores a malformed drops array as a whole', () => {
    expect(readDrops([1, 2, 3])).toBeUndefined() // odd
    expect(readDrops([1, 0])).toBeUndefined() // count below 1
    expect(readDrops([1.5, 2])).toBeUndefined()
    expect(readDrops([0, 2])).toBeUndefined()
    expect(readDrops([1, 2, 1, 3])).toBeUndefined() // one id twice
    expect(readDrops([1, 1_000_000_001])).toBeUndefined()
    expect(readDrops([])).toBeUndefined()
    expect(readDrops(Array.from({ length: 66 }, (_, i) => i + 1))).toBeUndefined()
    expect(readDrops(Array.from({ length: 64 }, (_, i) => i + 1))).toHaveLength(64)
    // Sorted by item id.
    expect(readDrops([300, 1, 100, 2])).toEqual([100, 2, 300, 1])
  })

  it('holds the limits: 5,000 seen, 2,000 opened', () => {
    const many = (n: number) => Array.from({ length: n }, (_, i) => seen(1, i + 1))
    expect(normalizeChests({ seen: many(CHEST_LIMITS.seen) })!.seen).toHaveLength(5_000)
    expect(normalizeChests({ seen: many(CHEST_LIMITS.seen + 1) })).toBeNull()
    const opens = (n: number) => Array.from({ length: n }, (_, i) => opened(1, i + 1, T))
    expect(normalizeChests({ opened: opens(2_000) })!.opened).toHaveLength(2_000)
    expect(normalizeChests({ opened: opens(2_001) })).toBeNull()
  })

  it('keeps one entry per chest: opened wins over seen, and duplicates go', () => {
    const read = normalizeChests({
      seen: [seen(1, 1), seen(1, 2), seen(1, 2, [44])],
      opened: [opened(1, 1, T), opened(1, 3, T + 5), opened(1, 3, T)],
    })!
    expect(read.seen!.map((s) => [s.config, s.gadget])).toEqual([[2, 44]])
    expect(read.opened!.map((o) => [o.config, o.time])).toEqual([
      [1, T],
      [3, T + 5],
    ])
  })

  it('never throws, and is null when nothing valid is left', () => {
    for (const input of [null, 1, 'x', [], {}, { seen: [] }, { seen: 'x', opened: {} }]) {
      expect(normalizeChests(input)).toBeNull()
    }
    const hostile = {
      get seen() {
        throw new Error('boom')
      },
    }
    expect(normalizeChests(hostile)).toBeNull()
  })

  it('resolves scene 0 from the same upload first, then the store', () => {
    const lists: NormalizedChests = normalizeChests({
      seen: [
        [0, 10, 1, 1, 0, 0, 0, 0],
        [0, 20, 1, 1, 0, 0, 0, 0],
        [0, 30, 1, 1, 0, 0, 0, 0],
      ],
      opened: [[7, 10, 2, 1, 0, 0, 0, T]],
    })!
    const resolved = resolveChestScenes(
      lists,
      new Map([
        [20, 5],
        [10, 99],
      ]),
    )
    expect(resolved.seen!.map((s) => s.scene)).toEqual([7, 5, 0])
  })
})

describe('the store blob', () => {
  const record = (over: Partial<ChestRecord> = {}): ChestRecord => ({
    group: 133001005,
    config: 5001,
    tier: 4,
    x: 2310.12,
    y: -250.5,
    z: 0,
    status: 'seen',
    at: T,
    seenAt: T,
    closedAt: T,
    hand: false,
    state: 101,
    openedAt: 0,
    gadget: 70210011,
    drops: [],
    dropsAt: 0,
    ...over,
  })

  it('round-trips records, drops included, sorted by group and config', () => {
    const records = [
      record({
        group: 9,
        config: 2,
        status: 'opened',
        at: T + 5,
        openedAt: T - 40,
        drops: [201, 2, 104002, 3],
        dropsAt: T + 5,
      }),
      record(),
      record({ group: 9, config: 1, x: -99_999.99, y: 0.01, z: 1e6, gadget: 0 }),
    ]
    const bytes = encodeChestStore(records)
    expect(bytes[0]).toBe(CHEST_STORE_FORMAT)
    const back = decodeChestStore(bytes)!
    expect(back.map((r) => [r.group, r.config])).toEqual([
      [9, 1],
      [9, 2],
      [133001005, 5001],
    ])
    expect(back).toEqual([...records].sort((a, b) => a.group - b.group || a.config - b.config))
    expect(decodeChestStore(encodeChestStore([]))).toEqual([])
  })

  it('reads another format byte, damaged bytes or a record that breaks the rules as null', () => {
    const bytes = encodeChestStore([record()])
    expect(decodeChestStore(Uint8Array.of(2, ...bytes.subarray(1)))).toBeNull()
    expect(decodeChestStore(new Uint8Array())).toBeNull()
    expect(decodeChestStore(bytes.subarray(0, bytes.length - 2))).toBeNull()
    expect(decodeChestStore(Uint8Array.of(1, 0xff, 0xff))).toBeNull()
    // Seen with drops, opened without a time, drops without their T.
    for (const bad of [
      record({ drops: [1, 1], dropsAt: T }),
      record({ status: 'opened' }),
      record({ status: 'opened', openedAt: T, drops: [1, 1] }),
      record({ at: T + 1 }),
    ]) {
      expect(decodeChestStore(encodeChestStore([bad])), JSON.stringify(bad)).toBeNull()
    }
  })

  it('skips fields a later writer appends to a record', () => {
    // One record (group 5, config 6, seen at 100) whose rest has two more
    // bytes than format 1 writes: flags, tier, x, y, z, state, at, seenAt,
    // openedAt, dropsAt, gadget, pairs, closedAt, then 7 and 9.
    const rest = [0, 1, 0, 0, 0, 0, 100, 100, 0, 0, 0, 0, 100, 7, 9]
    const body = Uint8Array.from([1, 5, 6, rest.length, ...rest])
    expect(decodeChestStore(Uint8Array.of(1, ...deflate(body)))).toEqual([
      record({
        group: 5,
        config: 6,
        tier: 1,
        x: 0,
        y: 0,
        z: 0,
        at: 100,
        seenAt: 100,
        closedAt: 100,
        state: 0,
        gadget: 0,
      }),
    ])
  })

  it('never inflates a body past 8 MB (a small blob of zeros reads as null, quickly)', () => {
    const packed = deflate(new Uint8Array(50_000_000))
    expect(packed.length).toBeLessThan(100_000)
    const started = performance.now()
    expect(decodeChestStore(Uint8Array.of(1, ...packed))).toBeNull()
    expect(performance.now() - started).toBeLessThan(5_000)
    // The limited inflate gives the same bytes as the whole one below the limit.
    const body = Uint8Array.from({ length: 300_000 }, (_, i) => (i * 7919) % 251)
    expect(inflateLimited(deflate(body), CHEST_LIMITS.inflated)).toEqual(body)
    expect(inflateLimited(deflate(body), 299_999)).toBeNull()
    expect(() => inflateLimited(Uint8Array.of(0xff, 0xff, 0xff), 10)).toThrow()
  })
})

describe('merging uploads into the store', () => {
  const upload = (chests: unknown) => normalizeChests(chests)!
  const scene3 = (store: ChestStore) => store.get(3) ?? []

  it('records seen and opened chests and is idempotent', () => {
    const first = upload({ seen: [seen(1, 1)], opened: [opened(1, 2, T - 10, [70, [201, 5]])] })
    const store = mergeChests(new Map(), first, T)
    expect(scene3(store).map((r) => [r.config, r.status, r.at, r.seenAt, r.openedAt])).toEqual([
      [1, 'seen', T, T, 0],
      [2, 'opened', T, 0, T - 10],
    ])
    expect(scene3(store)[1]).toMatchObject({ drops: [201, 5], dropsAt: T })
    const again = mergeChests(store, first, T)
    expect(encodeChestStore(scene3(again))).toEqual(encodeChestStore(scene3(store)))
  })

  it('does not un-open a chest for an older upload arriving late', () => {
    let store = mergeChests(new Map(), upload({ opened: [opened(1, 1, T)] }), T + 60)
    store = mergeChests(store, upload({ seen: [seen(1, 1)] }), T - 3600)
    expect(scene3(store)[0]).toMatchObject({
      status: 'opened',
      at: T + 60,
      openedAt: T,
      seenAt: T - 3600,
    })
  })

  it('orders by the uploads’ capture times only: a PC clock 30 s fast loses no opening', () => {
    // The login snapshot, taken on a PC clock 30 s ahead of the server's.
    const login = T + 30
    let store = mergeChests(new Map(), upload({ seen: [seen(1, 1)] }), login)
    // Opened 20 s after the login by the server's clock (before `login` as a
    // number), carried by the logout snapshot an hour later.
    store = mergeChests(store, upload({ opened: [opened(1, 1, T + 20)] }), login + 3600)
    expect(scene3(store)[0]).toMatchObject({
      status: 'opened',
      at: login + 3600,
      seenAt: login,
      openedAt: T + 20,
    })
    // And the other way: a clock far behind does not re-open anything either.
    store = mergeChests(store, upload({ seen: [seen(1, 1)] }), login + 7200)
    store = mergeChests(store, upload({ opened: [opened(1, 1, login + 99_999)] }), login + 5000)
    expect(scene3(store)[0]).toMatchObject({ status: 'seen', at: login + 7200, openedAt: 0 })
  })

  it('takes a respawn: seen closed by a later upload, its drops gone', () => {
    let store = mergeChests(new Map(), upload({ opened: [opened(1, 1, T, [0, [201, 1]])] }), T)
    store = mergeChests(store, upload({ seen: [seen(1, 1)] }), T + 86_400)
    expect(scene3(store)[0]).toMatchObject({
      status: 'seen',
      at: T + 86_400,
      openedAt: 0,
      seenAt: T + 86_400,
      drops: [],
      dropsAt: 0,
    })
    // An upload captured before that sighting is older, whatever its opening's own time.
    store = mergeChests(store, upload({ opened: [opened(1, 1, T + 90_000)] }), T + 20)
    expect(scene3(store)[0]).toMatchObject({ status: 'seen', openedAt: 0 })
    // At an equal capture time the opening wins.
    store = mergeChests(store, upload({ opened: [opened(1, 1, T + 5)] }), T + 86_400)
    expect(scene3(store)[0]).toMatchObject({ status: 'opened', openedAt: T + 5 })
  })

  it('keeps known drops through a later opening without them, and the gadget once known', () => {
    let store = mergeChests(
      new Map(),
      upload({ opened: [opened(1, 1, T, [70210011, [201, 2, 202, 9]])] }),
      T,
    )
    store = mergeChests(store, upload({ opened: [opened(1, 1, T)] }), T + 5)
    expect(scene3(store)[0]).toMatchObject({
      drops: [201, 2, 202, 9],
      dropsAt: T,
      at: T + 5,
      gadget: 70210011,
    })
    // A newer opening with pairs of its own replaces them.
    store = mergeChests(store, upload({ opened: [opened(1, 1, T, [0, [104002, 1]])] }), T + 9)
    expect(scene3(store)[0]).toMatchObject({ drops: [104002, 1], dropsAt: T + 9 })
  })

  it('keeps the drops of a Capture opening that lands behind a hand opening', () => {
    let store = mergeChests(new Map(), upload({ seen: [seen(1, 1)] }), 1000)
    const hand = handChest(scene3(store)[0]!, true, 2000)!
    store = new Map([[3, [hand]]])
    // Captured at 1500 (before the hand opening), uploaded after it.
    store = mergeChests(
      store,
      upload({ opened: [opened(1, 1, 1490, [70210011, [202, 500, 104002, 2]])] }),
      1500,
    )
    expect(scene3(store)[0]).toMatchObject({
      status: 'opened',
      at: 2000,
      openedAt: 2000,
      drops: [202, 500, 104002, 2],
      dropsAt: 1500,
    })
    // A hand opening never clears them; seen closed again does.
    expect(handChest(scene3(store)[0]!, true, 3000)).toBeNull()
    const closed = handChest(scene3(store)[0]!, false, 3000)!
    expect(closed).toMatchObject({ status: 'seen', drops: [], dropsAt: 0 })
  })

  it('moves a scene-0 chest to its scene once a later upload names the group', () => {
    const waiting = upload({ seen: [[0, 77, 1, 1, 5, 5, 5, 0]] })
    let store = mergeChests(new Map(), waiting, T)
    expect(store.get(0)).toHaveLength(1)
    store = mergeChests(store, upload({ opened: [[11, 77, 2, 1, 6, 6, 6, T + 1]] }), T + 2)
    expect(store.get(0)).toEqual([])
    expect(store.get(11)!.map((r) => r.config)).toEqual([1, 2])
    // Uploaded the other way round: the same store.
    let other = mergeChests(new Map(), upload({ opened: [[11, 77, 2, 1, 6, 6, 6, T + 1]] }), T + 2)
    other = mergeChests(other, waiting, T)
    expect(encodeChestStore(other.get(11)!)).toEqual(encodeChestStore(store.get(11)!))
  })

  it('leaves a scene the upload does not touch as the very same array', () => {
    const store: ChestStore = new Map([
      [5, mergeChests(new Map(), upload({ seen: [[5, 1, 1, 1, 0, 0, 0, 0]] }), T).get(5)!],
    ])
    const after = mergeChests(store, upload({ seen: [seen(2, 2)] }), T + 1)
    expect(after.get(5)).toBe(store.get(5))
    expect(after.get(3)).toHaveLength(1)
  })

  it('gives the same store for any order of uploads, clocks skewed (property)', () => {
    let seed = 12345
    const rand = (n: number) => {
      seed = (seed * 1_103_515_245 + 12_345) % 2 ** 31
      return seed % n
    }
    for (let run = 0; run < 60; run++) {
      const uploads: [NormalizedChests, number][] = []
      for (let u = 0; u < 6; u++) {
        // Few distinct capture times, so ties happen.
        const at = T + rand(6) * 60
        const tuples: { seen: unknown[][]; opened: unknown[][] } = { seen: [], opened: [] }
        for (let c = 1; c <= 8; c++) {
          const pick = rand(4)
          const scene = rand(3) === 0 ? 0 : 3
          const place = [scene, REAL_GROUPS[c % 3]!, c, 1 + rand(5), rand(9) / 4, rand(9), -rand(9)]
          if (pick === 1) tuples.seen.push([...place, rand(3) === 0 ? 101 : 0, rand(3)])
          if (pick === 2) {
            const drops = rand(2) === 0 ? [[200 + rand(3), 1 + rand(3)]] : []
            // The opening's own time on another clock: far before or after `at`.
            const skew = (rand(2) === 0 ? -1 : 1) * rand(7200)
            tuples.opened.push([...place, at + skew, rand(3), ...drops])
          }
        }
        const read = normalizeChests(tuples)
        if (read) uploads.push([read, at])
      }
      const apply = (order: [NormalizedChests, number][]) =>
        order.reduce<ChestStore>((store, [u, at]) => mergeChests(store, u, at), new Map())
      const blobs = (store: ChestStore) =>
        [...store]
          .filter(([, records]) => records.length > 0)
          .sort((a, b) => a[0] - b[0])
          .map(([scene, records]) => [scene, [...encodeChestStore(records)]])
      const expected = blobs(apply(uploads))
      for (let shuffle = 0; shuffle < 5; shuffle++) {
        const order = [...uploads].sort(() => rand(3) - 1)
        expect(blobs(apply(order)), `run ${run}`).toEqual(expected)
        // Twice over: nothing more changes.
        expect(blobs(apply([...order, ...order])), `run ${run} twice`).toEqual(expected)
      }
    }
  })

  it('stays a join with hand changes among the uploads (property)', () => {
    let seed = 4242
    const rand = (n: number) => {
      seed = (seed * 1_103_515_245 + 12_345) % 2 ** 31
      return seed % n
    }
    const place = seenRecord(
      { scene: 3, group: 1, config: 1, tier: 2, x: 1, y: 2, z: 3, state: 0, gadget: 0 },
      T,
    )
    for (let run = 0; run < 200; run++) {
      // One chest's observations: Capture sightings and openings, hand opens and closes.
      const observations: ChestRecord[] = []
      for (let o = 0; o < 6; o++) {
        // Few distinct times, so ties happen between every kind.
        const at = T + rand(5) * 60
        const kind = rand(4)
        const where = { ...place, x: rand(4), tier: 1 + rand(5) }
        if (kind === 0)
          observations.push({ ...where, at, seenAt: at, closedAt: at, state: rand(2) * 101 })
        if (kind === 1) {
          const drops = rand(2) ? [201, 1 + rand(3)] : []
          observations.push(
            openedRecord(
              {
                scene: 3,
                group: 1,
                config: 1,
                tier: where.tier,
                x: where.x,
                y: 2,
                z: 3,
                time: at - rand(7200),
                gadget: rand(3),
                ...(drops.length ? { drops } : {}),
              },
              at,
            ),
          )
        }
        if (kind === 2) observations.push(handRecord(where, true, at))
        if (kind === 3) observations.push(handRecord(where, false, at))
      }
      const fold = (list: ChestRecord[]) => list.slice(1).reduce(joinChest, list[0]!)
      const expected = fold(observations)
      for (let shuffle = 0; shuffle < 6; shuffle++) {
        const order = [...observations].sort(() => rand(3) - 1)
        expect(fold(order), `run ${run}`).toEqual(expected)
        // Joined in two halves first: the same.
        const half = rand(order.length - 1) + 1
        expect(
          joinChest(fold(order.slice(0, half)), fold(order.slice(half))),
          `run ${run} halves`,
        ).toEqual(expected)
      }
      expect(joinChest(expected, expected)).toEqual(expected)
      // Every result is a record the blob keeps as it is.
      expect(decodeChestStore(encodeChestStore([expected])), `run ${run} blob`).toEqual([expected])
      // A hand "not opened" never counts as a sighting.
      const sightings = observations.filter((r) => r.status === 'seen' && !r.hand).map((r) => r.at)
      expect(expected.seenAt).toBe(Math.max(0, ...sightings))
    }
  })

  it('joins records commutatively, associatively and idempotently', () => {
    const at = (r: ChestRecord, over: Partial<ChestRecord>): ChestRecord => ({ ...r, ...over })
    const base = openedRecord(
      {
        scene: 3,
        group: 1,
        config: 1,
        tier: 2,
        x: 1,
        y: 2,
        z: 3,
        time: T - 999,
        gadget: 5,
        drops: [1, 1],
      },
      T,
    )
    const seenOne: ChestRecord = at(base, {
      status: 'seen',
      at: T,
      seenAt: T,
      closedAt: T,
      state: 101,
      openedAt: 0,
      drops: [],
      dropsAt: 0,
      x: 9,
    })
    const later = at(base, { at: T + 9, openedAt: T + 3, drops: [], dropsAt: 0, x: 4 })
    const records = [base, seenOne, later]
    for (const a of records) {
      expect(joinChest(a, a)).toEqual(a)
      for (const b of records) {
        expect(joinChest(a, b)).toEqual(joinChest(b, a))
        for (const c of records) {
          expect(joinChest(joinChest(a, b), c)).toEqual(joinChest(a, joinChest(b, c)))
        }
      }
    }
    expect(joinChest(base, seenOne)).toMatchObject({
      status: 'opened',
      openedAt: T - 999,
      seenAt: T,
      state: 101,
      drops: [1, 1],
      x: 1,
    })
    expect(joinChest(joinChest(base, seenOne), later)).toMatchObject({
      status: 'opened',
      at: T + 9,
      openedAt: T + 3,
      drops: [1, 1],
      dropsAt: T,
      x: 4,
    })
  })
})

describe('real-sized chest ids', () => {
  const keys = (records: readonly ChestRecord[]) => records.map((r) => `${r.group}:${r.config}`)
  const want = [
    ...[1, 2, 3, 4, 5, 6, 7, 8, 9].map((c) => `133004001:${c}`),
    '999999999:1',
    '999999999:65',
  ]

  it('keeps every chest of a group apart: normalise, merge, encode, decode, fit', () => {
    const upload = normalizeChests(realIds.gi_chests)!
    expect(upload.seen).toHaveLength(8)
    expect(upload.opened).toHaveLength(3)
    const store = mergeChests(new Map(), upload, T)
    const merged = store.get(3)!
    expect(keys(merged)).toEqual(want)
    const back = decodeChestStore(encodeChestStore(merged))!
    expect(back).toEqual(merged)
    const fitted = fitChestScene(back)!
    expect(fitted.trimmed).toBe(0)
    expect(keys(fitted.records)).toEqual(want)
    expect(decodeChestStore(fitted.bytes)).toEqual(merged)
    // Merged again (and once more through the stored records): still 11.
    const again = mergeChests(new Map([[3, back]]), upload, T + 60)
    expect(keys(again.get(3)!)).toEqual(want)
    expect(again.get(3)!.filter((r) => r.status === 'opened')).toHaveLength(3)
  })

  it('keeps configs 1 and 65 of one group apart, through a merge from scene 0', () => {
    const waiting = normalizeChests({
      seen: [
        [0, 999_999_999, 1, 1, 1, 1, 1, 0],
        [0, 999_999_999, 65, 1, 2, 2, 2, 0],
      ],
    })!
    let store = mergeChests(new Map(), waiting, T)
    expect(keys(store.get(0)!)).toEqual(['999999999:1', '999999999:65'])
    store = mergeChests(
      store,
      normalizeChests({ opened: [[3, 999_999_999, 65, 1, 2, 2, 2, T]] })!,
      T + 1,
    )
    expect(store.get(0) ?? []).toEqual([])
    expect(store.get(3)!.map((r) => [r.config, r.status])).toEqual([
      [1, 'seen'],
      [65, 'opened'],
    ])
  })

  it('trims by chest, not by group, when a real-sized scene is over the limit', () => {
    const records = Array.from(
      { length: CHEST_LIMITS.perScene + 3 },
      (_, i): ChestRecord => ({
        group: REAL_GROUPS[1],
        config: 1 + i,
        tier: 1,
        x: 0,
        y: 0,
        z: 0,
        status: 'seen',
        at: T + i,
        seenAt: T + i,
        closedAt: T + i,
        hand: false,
        state: 0,
        openedAt: 0,
        gadget: 0,
        drops: [],
        dropsAt: 0,
      }),
    )
    const fitted = fitChestScene(records)!
    expect(fitted.trimmed).toBe(3)
    expect(fitted.records).toHaveLength(CHEST_LIMITS.perScene)
    expect(fitted.records[0]!.config).toBe(4)
  })
})

describe('the limits of a store', () => {
  const records = (n: number, over: (i: number) => Partial<ChestRecord> = () => ({})) =>
    Array.from(
      { length: n },
      (_, i): ChestRecord => ({
        group: REAL_GROUPS[0] + Math.floor(i / 16),
        config: 1 + (i % 16),
        tier: 1,
        x: 0,
        y: 0,
        z: 0,
        status: 'seen',
        at: T + i,
        seenAt: T + i,
        closedAt: T + i,
        hand: false,
        state: 0,
        openedAt: 0,
        gadget: 0,
        drops: [],
        dropsAt: 0,
        ...over(i),
      }),
    )

  it('keeps at most 12,000 records a scene, the oldest seen-only ones going first', () => {
    const all = [
      ...records(CHEST_LIMITS.perScene),
      ...records(2, (i) => ({
        group: REAL_GROUPS[2],
        status: 'opened',
        at: T - 50 + i,
        seenAt: 0,
        closedAt: 0,
        openedAt: T,
      })),
    ]
    const fitted = fitChestScene(all)!
    expect(fitted.records).toHaveLength(12_000)
    expect(fitted.trimmed).toBe(2)
    // The two oldest seen-only went; the older openings stayed.
    expect(fitted.records.some((r) => r.group === REAL_GROUPS[0] && r.config <= 2)).toBe(false)
    expect(fitted.records.filter((r) => r.group === REAL_GROUPS[2])).toHaveLength(2)
    expect(decodeChestStore(fitted.bytes)).toEqual(fitted.records)
  })

  it('trims a scene past 1,000,000 bytes: seen-only, then drops of the oldest openings', () => {
    let seed = 7
    const rand = () => (seed = (seed * 1_103_515_245 + 12_345) % 2 ** 31)
    // 20,000 openings with 32 random pairs each (the review's store): about 5 MB as one blob.
    const heavy = records(20_000, (i) => ({
      status: 'opened',
      at: T + i,
      seenAt: 0,
      closedAt: 0,
      openedAt: T + i,
      drops: Array.from({ length: 64 }, (_, k) => (k % 2 === 0 ? 1 + rand() : 1 + (rand() % 1e9))),
      dropsAt: T + i,
    }))
    const withSeen = [...heavy, ...records(10, (i) => ({ group: 900_000_000 + i }))]
    expect(encodeChestStore(withSeen).length).toBeGreaterThan(4_500_000)
    const fitted = fitChestScene(withSeen)!
    expect(fitted.bytes.length).toBeLessThanOrEqual(CHEST_LIMITS.sceneBytes)
    // 12,000 records at most (the seen-only went first, then the oldest
    // openings), then openings lost their drops, oldest first.
    expect(fitted.records.filter((r) => r.status === 'seen')).toHaveLength(0)
    expect(fitted.records.filter((r) => r.status === 'opened')).toHaveLength(12_000)
    const kept = fitted.records.filter((r) => r.drops.length > 0)
    expect(kept.length).toBeGreaterThan(0)
    expect(kept.length).toBeLessThan(12_000)
    const oldestKept = Math.min(...kept.map((r) => r.at))
    expect(fitted.records.every((r) => r.drops.length > 0 || r.at < oldestKept)).toBe(true)
    expect(decodeChestStore(fitted.bytes)).toEqual(fitted.records)
  })

  it('keeps a realistic scene whole and quickly', () => {
    const real = records(12_000, (i) => ({
      group: 133_000_000 + Math.floor(i / 8) * 7,
      config: 1 + (i % 8) * 3,
      x: Math.round((-4000 + (i % 997) * 7.31) * 100) / 100,
      ...(i % 2
        ? {
            status: 'opened' as const,
            seenAt: 0,
            closedAt: 0,
            openedAt: T + i * 17,
            drops: [202, 300 + (i % 700), 104002, 1 + (i % 3)],
            dropsAt: T + i,
          }
        : {}),
    }))
    const fitted = fitChestScene(real)!
    expect(fitted.trimmed).toBe(0)
    expect(fitted.records).toHaveLength(12_000)
    expect(fitted.bytes.length).toBeLessThan(400_000)
  })

  it('keeps scenes 0..99,999 and at most 64 rows an account', () => {
    const tuple = (scene: number, group: number) => [scene, group, 1, 1, 0, 0, 0, 0]
    const lists = normalizeChests({
      seen: [tuple(100_000, 1), tuple(3, 2), ...Array.from({ length: 70 }, (_, i) => tuple(200 + i, 10 + i))],
    })!
    const { kept, dropped } = keepChestScenes(lists, new Set([3, 5000]))
    // 62 new scenes beside the 2 rows held: 200..261; 100,000 and 262..269 dropped.
    expect(dropped).toBe(9)
    expect(chestScenes(kept)).toEqual(new Set([3, ...Array.from({ length: 62 }, (_, i) => 200 + i)]))
    // 5,000 scenes at once (the review's probe): 64 kept.
    const many = normalizeChests({
      seen: Array.from({ length: 5000 }, (_, i) => tuple(100 + i, 10 + i)),
    })!
    expect(chestScenes(keepChestScenes(many, new Set()).kept).size).toBe(64)
  })
})

describe('a hand change', () => {
  const base = mergeChests(new Map(), normalizeChests({ seen: [seen(1, 1)] })!, T).get(3)![0]!

  it('opens a seen chest now, and brings it back to seen after', () => {
    const open = handChest(base, true, T + 100)!
    expect(open).toMatchObject({
      status: 'opened',
      at: T + 100,
      openedAt: T + 100,
      seenAt: T,
      hand: true,
    })
    expect(handChest(open, true, T + 200)).toBeNull()
    const closed = handChest(open, false, T + 300)!
    // Closed by hand: not a sighting (the last one stays Capture's own, with its state).
    expect(closed).toMatchObject({
      status: 'seen',
      at: T + 300,
      openedAt: 0,
      seenAt: T,
      closedAt: T + 300,
      hand: true,
    })
    expect(handChest(closed, false, T + 400)).toBeNull()
    // A late file with an older opening does not re-open it.
    expect(joinChest(closed, open)).toMatchObject({ status: 'seen' })
    // Through the blob: the same.
    expect(decodeChestStore(encodeChestStore([closed]))).toEqual([closed])
    expect(decodeChestStore(encodeChestStore([open]))).toEqual([open])
  })

  it('never makes a hand "not opened" a Capture sighting; a newer upload clears the hand mark', () => {
    // Only ever reported opened, then closed by hand: no sighting at all.
    let store = mergeChests(new Map(), normalizeChests({ opened: [opened(1, 1, T)] })!, T)
    const closed = handChest(store.get(3)![0]!, false, T + 50)!
    expect(closed).toMatchObject({ status: 'seen', seenAt: 0, state: 0, hand: true })
    store = new Map([[3, [closed]]])
    // An older upload changes nothing of it.
    store = mergeChests(store, normalizeChests({ seen: [seen(1, 1)] })!, T + 10)
    expect(store.get(3)![0]).toMatchObject({ status: 'seen', seenAt: T + 10, hand: true })
    // A newer sighting is Capture's: the hand mark goes.
    store = mergeChests(store, normalizeChests({ seen: [seen(1, 1, [101])] })!, T + 60)
    expect(store.get(3)![0]).toMatchObject({
      status: 'seen',
      seenAt: T + 60,
      closedAt: T + 60,
      hand: false,
    })
    // So does a newer opening, and a hand opening is marked as one.
    const handOpen = handChest(store.get(3)![0]!, true, T + 70)!
    expect(handOpen.hand).toBe(true)
    const captured = mergeChests(
      new Map([[3, [handOpen]]]),
      normalizeChests({ opened: [opened(1, 1, T + 80)] })!,
      T + 80,
    )
    expect(captured.get(3)![0]).toMatchObject({ status: 'opened', hand: false, openedAt: T + 80 })
  })

  it('drops the drops of an opening older than a hand "not opened", in any order', () => {
    const withDrops = normalizeChests({ opened: [opened(1, 1, T, [0, [201, 1]])] })!
    let store = mergeChests(new Map(), normalizeChests({ opened: [opened(1, 1, T)] })!, T)
    const closed = handChest(store.get(3)![0]!, false, T + 100)!
    const reopened = handChest(closed, true, T + 200)!
    store = mergeChests(new Map([[3, [reopened]]]), withDrops, T + 50)
    // Opened again by hand after the close: the older opening's drops stay gone.
    expect(store.get(3)![0]).toMatchObject({ status: 'opened', drops: [], dropsAt: 0 })
  })

  it('reads a blob whose seen record breaks the hand rule as null', () => {
    const r = handChest(
      mergeChests(new Map(), normalizeChests({ opened: [opened(1, 1, T)] })!, T).get(3)![0]!,
      false,
      T + 5,
    )!
    expect(decodeChestStore(encodeChestStore([r]))).toEqual([r])
    for (const bad of [
      { ...r, hand: false },
      { ...r, closedAt: T + 4 },
      { ...r, seenAt: T + 6 },
      { ...r, hand: false, seenAt: T + 5, closedAt: T + 4 },
    ]) {
      expect(decodeChestStore(encodeChestStore([bad])), JSON.stringify(bad)).toBeNull()
    }
  })

  it('takes even when an upload from a clock ahead is newer than now', () => {
    const ahead = mergeChests(new Map(), normalizeChests({ seen: [seen(1, 1)] })!, T + 500).get(
      3,
    )![0]!
    const open = handChest(ahead, true, T)!
    expect(open).toMatchObject({ status: 'opened', at: T + 500 })
    expect(handChest(open, false, T)).toMatchObject({ status: 'seen', at: T + 501 })
  })
})

describe('the fingerprint', () => {
  it('is stable and follows the content', async () => {
    const a = normalizeChests(fixture.full.gi_chests)!
    expect(await chestsFingerprint(a)).toBe(
      await chestsFingerprint(normalizeChests(fixture.full.gi_chests)!),
    )
    expect(await chestsFingerprint(a)).not.toBe(
      await chestsFingerprint(normalizeChests(fixture.openedOnly.gi_chests)!),
    )
    expect(await chestsFingerprint(a)).toMatch(/^[0-9a-f]{32}$/)
  })
})
