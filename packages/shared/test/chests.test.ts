import { describe, expect, it } from 'vitest'
import {
  CHEST_LIMITS,
  CHEST_STORE_FORMAT,
  chestsFingerprint,
  decodeChestStore,
  encodeChestStore,
  handChest,
  joinChest,
  mergeChests,
  normalizeChests,
  normalizeGood,
  openedRecord,
  readDrops,
  resolveChestScenes,
  type ChestRecord,
  type ChestStore,
  type NormalizedChests,
} from '../src'
import fixture from './fixtures/gi-chests-fixture.json'

// gi_chests, contract v1 + addition 1 (E:/gdt-playground/refs/map-p2/contract):
// the reader's rules, the store's bytes and the merge. Made-up chests only.

const T = 1_796_000_000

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
    state: 101,
    seenAt: T,
    openedAt: 0,
    gadget: 70210011,
    drops: [],
    ...over,
  })

  it('round-trips records, drops included, sorted by group and config', () => {
    const records = [
      record({
        group: 9,
        config: 2,
        status: 'opened',
        openedAt: T + 1,
        drops: [201, 2, 104002, 3],
      }),
      record(),
      record({ group: 9, config: 1, x: -99_999.99, y: 0.01, z: 1e6, seenAt: 0, gadget: 0 }),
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

  it('reads another format byte, or damaged bytes, as null', () => {
    const bytes = encodeChestStore([record()])
    expect(decodeChestStore(Uint8Array.of(2, ...bytes.subarray(1)))).toBeNull()
    expect(decodeChestStore(new Uint8Array())).toBeNull()
    expect(decodeChestStore(bytes.subarray(0, bytes.length - 2))).toBeNull()
    expect(decodeChestStore(Uint8Array.of(1, 0xff, 0xff))).toBeNull()
  })

  it('skips fields a later writer appends to a record', async () => {
    const { deflate } = await import('../src/codec/deflate')
    // One record (group 5, config 6, seen at 100) whose rest has two more
    // bytes than format 1 writes: flags, tier, x, y, z, state, seenAt,
    // openedAt, gadget, pairs, then 7 and 9.
    const rest = [0, 1, 0, 0, 0, 0, 100, 0, 0, 0, 7, 9]
    const body = Uint8Array.from([1, 5, 6, rest.length, ...rest])
    expect(decodeChestStore(Uint8Array.of(1, ...deflate(body)))).toEqual([
      {
        group: 5,
        config: 6,
        tier: 1,
        x: 0,
        y: 0,
        z: 0,
        status: 'seen',
        state: 0,
        seenAt: 100,
        openedAt: 0,
        gadget: 0,
        drops: [],
      },
    ])
  })
})

describe('merging uploads into the store', () => {
  const upload = (chests: unknown) => normalizeChests(chests)!
  const scene3 = (store: ChestStore) => store.get(3) ?? []

  it('records seen and opened chests and is idempotent', () => {
    const first = upload({ seen: [seen(1, 1)], opened: [opened(1, 2, T - 10, [70, [201, 5]])] })
    const store = mergeChests(new Map(), first, T)
    expect(scene3(store).map((r) => [r.config, r.status, r.seenAt, r.openedAt])).toEqual([
      [1, 'seen', T, 0],
      [2, 'opened', 0, T - 10],
    ])
    expect(scene3(store)[1]!.drops).toEqual([201, 5])
    const again = mergeChests(store, first, T)
    expect(encodeChestStore(scene3(again))).toEqual(encodeChestStore(scene3(store)))
  })

  it('does not un-open a chest for an older upload arriving late', () => {
    let store = mergeChests(new Map(), upload({ opened: [opened(1, 1, T)] }), T + 60)
    store = mergeChests(store, upload({ seen: [seen(1, 1)] }), T - 3600)
    expect(scene3(store)[0]).toMatchObject({ status: 'opened', openedAt: T, seenAt: T - 3600 })
  })

  it('takes a respawn: seen closed after the opening', () => {
    let store = mergeChests(new Map(), upload({ opened: [opened(1, 1, T, [0, [201, 1]])] }), T)
    store = mergeChests(store, upload({ seen: [seen(1, 1)] }), T + 86_400)
    expect(scene3(store)[0]).toMatchObject({
      status: 'seen',
      openedAt: 0,
      seenAt: T + 86_400,
      drops: [],
    })
    // An opening older than that sighting is forgotten.
    store = mergeChests(store, upload({ opened: [opened(1, 1, T + 10)] }), T + 20)
    expect(scene3(store)[0]).toMatchObject({ status: 'seen', openedAt: 0 })
  })

  it('keeps known drops through a re-upload without them, and the gadget once known', () => {
    let store = mergeChests(
      new Map(),
      upload({ opened: [opened(1, 1, T, [70210011, [201, 2, 202, 9]])] }),
      T,
    )
    store = mergeChests(store, upload({ opened: [opened(1, 1, T)] }), T + 5)
    expect(scene3(store)[0]).toMatchObject({ drops: [201, 2, 202, 9], gadget: 70210011 })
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

  it('gives the same store for any order of uploads (property)', () => {
    let seed = 12345
    const rand = (n: number) => {
      seed = (seed * 1_103_515_245 + 12_345) % 2 ** 31
      return seed % n
    }
    for (let run = 0; run < 40; run++) {
      const uploads: [NormalizedChests, number][] = []
      for (let u = 0; u < 6; u++) {
        const at = T + rand(50) * 60
        const tuples: { seen: unknown[][]; opened: unknown[][] } = { seen: [], opened: [] }
        for (let c = 1; c <= 8; c++) {
          const pick = rand(4)
          const scene = rand(3) === 0 ? 0 : 3
          const place = [scene, 1 + (c % 3), c, 1 + rand(5), rand(9) / 4, rand(9), -rand(9)]
          if (pick === 1) tuples.seen.push([...place, rand(3) === 0 ? 101 : 0, rand(3)])
          if (pick === 2) {
            const drops = rand(2) === 0 ? [[200 + rand(3), 1 + rand(3)]] : []
            tuples.opened.push([...place, at - rand(120), rand(3), ...drops])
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

  it('joins records commutatively', () => {
    const a = openedRecord({
      scene: 3,
      group: 1,
      config: 1,
      tier: 2,
      x: 1,
      y: 2,
      z: 3,
      time: T,
      gadget: 5,
      drops: [1, 1],
    })
    const b: ChestRecord = {
      ...a,
      status: 'seen',
      state: 101,
      seenAt: T,
      openedAt: 0,
      drops: [],
      x: 9,
    }
    expect(joinChest(a, b)).toEqual(joinChest(b, a))
    expect(joinChest(a, b)).toMatchObject({
      status: 'opened',
      openedAt: T,
      seenAt: T,
      drops: [1, 1],
    })
    expect(joinChest(a, a)).toEqual(a)
  })

  it('caps a scene at 20,000, the oldest seen-only chests going first', () => {
    const big: ChestStore = new Map([
      [
        3,
        Array.from({ length: CHEST_LIMITS.perScene }, (_, i) => ({
          group: 1,
          config: i + 1,
          tier: 1,
          x: 0,
          y: 0,
          z: 0,
          status: 'seen' as const,
          state: 0,
          seenAt: T + i,
          openedAt: 0,
          gadget: 0,
          drops: [],
        })),
      ],
    ])
    const after = mergeChests(big, upload({ seen: [seen(2, 1)] }), T + 99_999)
    const records = after.get(3)!
    expect(records).toHaveLength(CHEST_LIMITS.perScene)
    expect(records.some((r) => r.group === 1 && r.config === 1)).toBe(false)
    expect(records.some((r) => r.group === 2)).toBe(true)
  })
})

describe('a hand change', () => {
  const base = mergeChests(new Map(), normalizeChests({ seen: [seen(1, 1)] })!, T).get(3)![0]!

  it('opens a seen chest now, and brings it back to seen after', () => {
    const open = handChest(base, true, T + 100)!
    expect(open).toMatchObject({ status: 'opened', openedAt: T + 100, seenAt: T })
    expect(handChest(open, true, T + 200)).toBeNull()
    const closed = handChest(open, false, T + 300)!
    expect(closed).toMatchObject({ status: 'seen', openedAt: 0, seenAt: T + 300 })
    expect(handChest(closed, false, T + 400)).toBeNull()
    // A late file with the older opening does not re-open it.
    expect(joinChest(closed, { ...open, openedAt: T + 100, seenAt: 0 })).toMatchObject({
      status: 'seen',
    })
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
