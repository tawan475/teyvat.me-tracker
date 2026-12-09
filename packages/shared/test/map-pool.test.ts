import { describe, expect, it } from 'vitest'
import {
  POOL_ARTIFACTS,
  POOL_MAX_AMOUNT,
  POOL_MAX_ITEMS,
  POOL_NO_HI,
  POOL_NO_LO,
  POOL_TYPE_MAX_BUCKETS,
  POOL_TYPE_MAX_ITEMS,
  POOL_TYPE_MIN_OPENINGS,
  POOL_TYPE_MIN_PLAYERS,
  POOL_WEAPONS,
  REMARKABLE_LOOK,
  addPoolDelta,
  chestContribution,
  chestLook,
  emptyPoolDelta,
  poolBucket,
  poolBucketTop,
  poolTypesAnswer,
  typeSums,
  type PoolAmountRow,
  type PoolTypeRow,
  handChest,
  joinChest,
  openedRecord,
  poolItem,
  sceneContribution,
  seenRecord,
  type ChestRecord,
  type PoolChest,
} from '../src'

// The shared chest figures (map-pool.ts): what one account's record adds,
// and the difference between two parts. Made-up chests only.

const G = 133_004_001
const T = 1_796_000_000
const place = { scene: 3, group: G, tier: 2, x: 100.5, y: 20, z: -30.25, gadget: 70210011 }
const seenAt = (config: number, at = T): ChestRecord =>
  seenRecord({ ...place, config, state: 0 }, at)
const openedAt = (config: number, drops?: number[], at = T): ChestRecord =>
  openedRecord({ ...place, config, time: at - 5, ...(drops ? { drops } : {}) }, at)
/** [id, amount, …] ordered by id. */
const sortPairs = (pairs: number[]): number[] => {
  const list: [number, number][] = []
  for (let i = 0; i + 1 < pairs.length; i += 2) list.push([pairs[i]!, pairs[i + 1]!])
  return list.sort((a, b) => a[0] - b[0]).flat()
}

describe('poolItem', () => {
  it('counts weapons and artifacts each as one item, every other id as itself', () => {
    expect([10_000, 11_301, 15_516, 19_999].map(poolItem)).toEqual(Array(4).fill(POOL_WEAPONS))
    expect([20_000, 81_524, 99_999].map(poolItem)).toEqual(Array(3).fill(POOL_ARTIFACTS))
    expect([101, 201, 202, 9_999, 100_000, 104_013].map(poolItem)).toEqual([
      101, 201, 202, 9_999, 100_000, 104_013,
    ])
  })
})

describe('chestContribution', () => {
  it('counts a Capture sighting as seen', () => {
    expect(chestContribution(seenAt(1))).toEqual({
      x: 101,
      y: 20,
      z: -30,
      gadget: 70210011,
      look: 2,
      seen: 1,
      opened: 0,
      items: [],
    })
  })

  it('counts a Capture opening as seen and opened, its drops grouped and summed', () => {
    const part = chestContribution(
      openedAt(1, [201, 10, 202, 4200, 11_301, 1, 81_524, 1, 81_534, 2]),
    )
    expect(part).toMatchObject({ seen: 1, opened: 1 })
    expect(part!.items).toEqual([
      [POOL_WEAPONS, 1],
      [POOL_ARTIFACTS, 3],
      [201, 10],
      [202, 4200],
    ])
    // Without drops: opened, nothing given.
    expect(chestContribution(openedAt(2))).toMatchObject({ seen: 1, opened: 1, items: [] })
  })

  it('keeps at most POOL_MAX_ITEMS items (lowest ids) and leaves out amounts above POOL_MAX_AMOUNT', () => {
    expect([POOL_MAX_ITEMS, POOL_MAX_AMOUNT]).toEqual([16, 100_000])
    // 20 materials, a weapon, two artifacts; one material above the cap.
    const drops: number[] = [11_301, 1, 81_524, 1, 81_534, 1]
    for (let i = 0; i < 20; i++) drops.push(104_000 + i, i === 0 ? POOL_MAX_AMOUNT + 1 : 2)
    drops.push(202, POOL_MAX_AMOUNT)
    const part = chestContribution(openedAt(1, sortPairs(drops)))!
    expect(part.items).toHaveLength(POOL_MAX_ITEMS)
    expect(part.items.slice(0, 3)).toEqual([
      [POOL_WEAPONS, 1],
      [POOL_ARTIFACTS, 2],
      [202, POOL_MAX_AMOUNT],
    ])
    // 104000 (above the cap) is left out; then the lowest ids up to 16 in all.
    expect(part.items.map(([i]) => i)).not.toContain(104_000)
    expect(part.items.at(-1)).toEqual([104_013, 2])
    // The weapons' sum counts as one amount: above the cap it is left out too.
    const many = chestContribution(openedAt(2, [11_301, 60_000, 11_302, 60_000]))!
    expect(many.items).toEqual([])
    expect(many).toMatchObject({ seen: 1, opened: 1 })
  })

  it('counts nothing for hand marks', () => {
    // Opened by hand after Capture saw it closed: still only seen.
    const handOpened = handChest(seenAt(1), true, T + 60)!
    expect(chestContribution(handOpened)).toMatchObject({ seen: 1, opened: 0, items: [] })
    // Closed by hand after a Capture opening it never saw closed: nothing at all.
    const handClosed = handChest(openedAt(1, [201, 10]), false, T + 60)!
    expect(chestContribution(handClosed)).toBeNull()
    // Opened by hand again: its old drops stay in the record, never in the pool.
    const reopened = handChest(handClosed, true, T + 120)!
    expect(chestContribution(reopened)).toBeNull()
  })

  it('takes the drops of the newest opening, and none once seen closed again', () => {
    const later = joinChest(openedAt(1, [201, 10]), seenAt(1, T + 3600))
    expect(chestContribution(later)).toMatchObject({ seen: 1, opened: 0, items: [] })
  })

  it('leaves scene 0 out (the scene is not known)', () => {
    expect(sceneContribution(0, [seenAt(1)]).size).toBe(0)
    expect([...sceneContribution(3, [seenAt(1), openedAt(2)]).keys()]).toEqual([`${G}:1`, `${G}:2`])
  })
})

describe('addPoolDelta', () => {
  const part = (records: ChestRecord[]) => sceneContribution(3, records)

  it('adds a whole part, and takes it out again', () => {
    const p = part([seenAt(1), openedAt(2, [201, 10, 202, 4200])])
    const add = addPoolDelta(emptyPoolDelta(), 3, null, p)
    expect(add.chests.map((d) => [d.c, d.seen, d.opened])).toEqual([
      [`${G}:1`, 1, 0],
      [`${G}:2`, 1, 1],
    ])
    expect(add.items.map((d) => [d.i, d.n, d.t, d.lo, d.hi])).toEqual([
      [201, 1, 10, 10, 10],
      [202, 1, 4200, 4200, 4200],
    ])
    expect([add.chestLeaves, add.itemLeaves]).toEqual([false, false])
    const remove = addPoolDelta(emptyPoolDelta(), 3, p, null)
    expect(remove.chests.map((d) => [d.c, d.seen, d.opened])).toEqual([
      [`${G}:1`, -1, 0],
      [`${G}:2`, -1, -1],
    ])
    expect(remove.items.map((d) => [d.i, d.n, d.t, d.lo, d.hi])).toEqual([
      [201, -1, -10, POOL_NO_LO, POOL_NO_HI],
      [202, -1, -4200, POOL_NO_LO, POOL_NO_HI],
    ])
    expect([remove.chestLeaves, remove.itemLeaves]).toEqual([true, true])
  })

  it('sends only what changed', () => {
    const before = part([seenAt(1), openedAt(2, [201, 10, 202, 4200])])
    const after = part([seenAt(1, T + 60), openedAt(2, [201, 10, 202, 5100], T + 60)])
    const delta = addPoolDelta(emptyPoolDelta(), 3, before, after)
    expect(delta.chests).toEqual([])
    expect(delta.items.map((d) => [d.i, d.n, d.t, d.lo, d.hi])).toEqual([[202, 0, 900, 5100, 5100]])
    expect(addPoolDelta(emptyPoolDelta(), 3, before, before)).toEqual(emptyPoolDelta())
  })

  it('sums to nothing over any add and remove of the same parts', () => {
    const parts: Map<string, PoolChest>[] = [
      part([seenAt(1)]),
      part([openedAt(1, [201, 5])]),
      part([seenAt(1), openedAt(2, [202, 100, 81_524, 1])]),
    ]
    const totals = new Map<string, number>()
    let held: Map<string, PoolChest> | null = null
    for (const next of [...parts, null, parts[1]!, null]) {
      const d = addPoolDelta(emptyPoolDelta(), 3, held, next)
      for (const c of d.chests) {
        totals.set(`s ${c.c}`, (totals.get(`s ${c.c}`) ?? 0) + c.seen)
        totals.set(`o ${c.c}`, (totals.get(`o ${c.c}`) ?? 0) + c.opened)
      }
      for (const i of d.items) {
        totals.set(`n ${i.c} ${i.i}`, (totals.get(`n ${i.c} ${i.i}`) ?? 0) + i.n)
        totals.set(`t ${i.c} ${i.i}`, (totals.get(`t ${i.c} ${i.i}`) ?? 0) + i.t)
      }
      held = next
    }
    expect([...totals.values()].every((v) => v === 0)).toBe(true)
  })
})

describe('chest types', () => {
  const part = (records: ChestRecord[]) => sceneContribution(3, records)

  it('names a look like the map does', () => {
    expect(chestLook({ tier: 2, gadget: 70210011 })).toBe(2)
    expect(chestLook({ tier: 4, gadget: 70211121 })).toBe(3)
    expect(chestLook({ tier: 5, gadget: 70211131 })).toBe(4)
    expect(chestLook({ tier: 4, gadget: 73174104 })).toBe(4)
    expect(chestLook({ tier: 4, gadget: 70211150 })).toBe(REMARKABLE_LOOK)
  })

  it('buckets amounts exactly under 100, else by their first two digits', () => {
    expect([0, 1, 2, 3, 30, 80, 99].map(poolBucket)).toEqual([0, 1, 2, 3, 30, 80, 99])
    expect([100, 109, 350, 999, 1000, 1799, 26_445, 100_000].map(poolBucket)).toEqual([
      100, 100, 350, 990, 1000, 1700, 26_000, 100_000,
    ])
    expect([5, 100, 990, 1700, 26_000].map(poolBucketTop)).toEqual([5, 109, 999, 1799, 26_999])
    // Every amount lies in its bucket.
    for (const a of [1, 57, 100, 123, 999, 1000, 4321, 99_999, 100_000]) {
      expect(poolBucket(a)).toBeLessThanOrEqual(a)
      expect(poolBucketTop(poolBucket(a))).toBeGreaterThanOrEqual(a)
    }
  })

  it('counts a row Capture openings with drops per type, never a sighting or an empty opening', () => {
    const sums = typeSums(
      part([
        seenAt(1),
        openedAt(2),
        openedAt(3, [201, 5, 202, 1712, 81_524, 1, 81_534, 1]),
        openedAt(4, [201, 5, 202, 1745, 81_524, 1]),
      ]),
    )
    expect([...sums.keys()]).toEqual(['70210011:2'])
    const sum = sums.get('70210011:2')!
    expect(sum.openings).toBe(2)
    expect([...sum.amounts].sort()).toEqual([
      ['-1:1', [1, 1]],
      ['-1:2', [1, 2]],
      ['201:5', [2, 10]],
      ['202:1700', [2, 3457]],
    ])
  })

  it('sends a row as one player of a type, and takes it out with its last opening', () => {
    const one = part([openedAt(1, [201, 5])])
    const two = part([openedAt(1, [201, 5]), openedAt(2, [201, 2])])
    const add = addPoolDelta(emptyPoolDelta(), 3, null, one)
    expect(add.types).toEqual([{ s: 3, g: 70210011, l: 2, o: 1, p: 1 }])
    expect(add.amounts).toEqual([{ s: 3, g: 70210011, l: 2, i: 201, b: 5, n: 1, t: 5 }])
    const more = addPoolDelta(emptyPoolDelta(), 3, one, two)
    expect(more.types).toEqual([{ s: 3, g: 70210011, l: 2, o: 1, p: 0 }])
    expect(more.amounts).toEqual([{ s: 3, g: 70210011, l: 2, i: 201, b: 2, n: 1, t: 2 }])
    expect([more.typeLeaves, more.amountLeaves]).toEqual([false, false])
    const gone = addPoolDelta(emptyPoolDelta(), 3, two, null)
    expect(gone.types).toEqual([{ s: 3, g: 70210011, l: 2, o: -2, p: -1 }])
    expect([gone.typeLeaves, gone.amountLeaves]).toEqual([true, true])
    // A sighting changes no type.
    expect(addPoolDelta(emptyPoolDelta(), 3, null, part([seenAt(1)])).types).toEqual([])
  })

  it('answers a type only past both floors, players as the most of one scene', () => {
    expect([POOL_TYPE_MIN_OPENINGS, POOL_TYPE_MIN_PLAYERS]).toEqual([10, 3])
    const types: PoolTypeRow[] = [
      // Gadget 7001 (look 1): 12 openings, at most 2 players in one scene: not shown.
      { scene: 3, gadget: 7001, look: 1, openings: 8, players: 2 },
      { scene: 6, gadget: 7001, look: 1, openings: 4, players: 2 },
      // Gadget 7002 (look 1): 10 openings by 3 players: shown.
      { scene: 3, gadget: 7002, look: 1, openings: 10, players: 3 },
      // Gadget 0 (not sent): only in its look. With 7001 the rest outside 7002 is 17
      // openings by 3 players: past both floors, so 7002's own figures are answered.
      { scene: 3, gadget: 0, look: 1, openings: 5, players: 3 },
      // Look 2: 9 openings: not shown.
      { scene: 3, gadget: 7003, look: 2, openings: 9, players: 4 },
    ]
    const amounts: PoolAmountRow[] = [
      { gadget: 7001, look: 1, item: POOL_ARTIFACTS, bucket: 1, n: 7, total: 7 },
      { gadget: 7002, look: 1, item: POOL_ARTIFACTS, bucket: 1, n: 4, total: 4 },
      { gadget: 7002, look: 1, item: POOL_ARTIFACTS, bucket: 2, n: 6, total: 12 },
      { gadget: 7002, look: 1, item: 202, bucket: 1700, n: 10, total: 17_450 },
      { gadget: 0, look: 1, item: 202, bucket: 1500, n: 5, total: 7600 },
      { gadget: 7003, look: 2, item: 201, bucket: 5, n: 9, total: 45 },
    ]
    expect(poolTypesAnswer(types, amounts)).toEqual({
      gadgets: [
        {
          gadget: 7002,
          look: 1,
          openings: 10,
          players: 3,
          items: [
            {
              item: POOL_ARTIFACTS,
              n: 10,
              total: 16,
              amounts: [
                [1, 4],
                [2, 6],
              ],
            },
            { item: 202, n: 10, total: 17_450, amounts: [[1700, 10]] },
          ],
        },
      ],
      looks: [
        {
          gadget: 0,
          look: 1,
          openings: 27,
          players: 3,
          items: [
            {
              item: POOL_ARTIFACTS,
              n: 17,
              total: 23,
              amounts: [
                [1, 11],
                [2, 6],
              ],
            },
            {
              item: 202,
              n: 15,
              total: 25_050,
              amounts: [
                [1500, 5],
                [1700, 10],
              ],
            },
          ],
        },
      ],
    })
  })

  it('gives the look alone when the rest outside its listed gadgets is under the floor', () => {
    // Look 5: one gadget 12 openings by 4 players, another 2 openings by 1 player.
    // Listing the first would give the second as the look minus it.
    const types: PoolTypeRow[] = [
      { scene: 3, gadget: 7101, look: 5, openings: 12, players: 4 },
      { scene: 3, gadget: 7102, look: 5, openings: 2, players: 1 },
    ]
    const amounts: PoolAmountRow[] = [
      { gadget: 7101, look: 5, item: 201, bucket: 40, n: 12, total: 480 },
      { gadget: 7102, look: 5, item: 201, bucket: 40, n: 2, total: 80 },
    ]
    const answer = poolTypesAnswer(types, amounts)
    expect(answer.gadgets).toEqual([])
    expect(answer.looks).toEqual([
      {
        gadget: 0,
        look: 5,
        openings: 14,
        players: 4,
        items: [{ item: 201, n: 14, total: 560, amounts: [[40, 14]] }],
      },
    ])
  })

  it('keeps the listed gadgets when the rest is empty or itself past the floor', () => {
    const one = { gadget: 7101, look: 5, item: 201, bucket: 40, n: 12, total: 480 }
    // Empty: every opening of the look is the listed gadget's.
    const alone = poolTypesAnswer(
      [{ scene: 3, gadget: 7101, look: 5, openings: 12, players: 4 }],
      [one],
    )
    expect(alone.gadgets.map((t) => t.gadget)).toEqual([7101])
    expect(alone.looks.map((t) => t.openings)).toEqual([12])
    // Two listed gadgets: the rest is empty too.
    const two = poolTypesAnswer(
      [
        { scene: 3, gadget: 7101, look: 5, openings: 12, players: 4 },
        { scene: 6, gadget: 7102, look: 5, openings: 10, players: 3 },
      ],
      [one, { ...one, gadget: 7102, n: 10, total: 400 }],
    )
    expect(two.gadgets.map((t) => t.gadget)).toEqual([7101, 7102])
    // The rest past both floors (a gadget under the floor and gadget 0, 3 players in one row).
    const past = poolTypesAnswer(
      [
        { scene: 3, gadget: 7101, look: 5, openings: 12, players: 4 },
        { scene: 3, gadget: 7102, look: 5, openings: 6, players: 2 },
        { scene: 3, gadget: 0, look: 5, openings: 4, players: 3 },
      ],
      [one],
    )
    expect(past.gadgets.map((t) => t.gadget)).toEqual([7101])
    // The rest with 10 openings but its players at most 2 in one row: under the floor.
    const few = poolTypesAnswer(
      [
        { scene: 3, gadget: 7101, look: 5, openings: 12, players: 4 },
        { scene: 3, gadget: 7102, look: 5, openings: 6, players: 2 },
        { scene: 6, gadget: 0, look: 5, openings: 4, players: 2 },
      ],
      [one],
    )
    expect(few.gadgets).toEqual([])
    expect(few.looks.map((t) => t.openings)).toEqual([22])
  })

  it('caps the items per type and the buckets per item, the rest kept in n and total', () => {
    expect([POOL_TYPE_MAX_ITEMS, POOL_TYPE_MAX_BUCKETS]).toEqual([24, 40])
    const types: PoolTypeRow[] = [{ scene: 3, gadget: 7101, look: 2, openings: 200, players: 5 }]
    const amounts: PoolAmountRow[] = []
    // 30 materials, the commonest first (n 100 down to 71).
    for (let k = 0; k < 30; k++) {
      amounts.push({
        gadget: 7101,
        look: 2,
        item: 104_000 + k,
        bucket: 1,
        n: 100 - k,
        total: 100 - k,
      })
    }
    // The always-kept items, each rarer than every material.
    for (const item of [POOL_ARTIFACTS, POOL_WEAPONS, 201, 102]) {
      amounts.push({ gadget: 7101, look: 2, item, bucket: 1, n: 1, total: 1 })
    }
    // Mora over 50 buckets: bucket 1000 + 10k with k + 1 openings (the commonest highest).
    for (let k = 0; k < 50; k++) {
      amounts.push({
        gadget: 7101,
        look: 2,
        item: 202,
        bucket: 1000 + 10 * k,
        n: k + 1,
        total: (k + 1) * (1000 + 10 * k),
      })
    }
    const cuts: unknown[] = []
    const answer = poolTypesAnswer(types, amounts, (cut) => cuts.push(cut))
    const items = answer.gadgets[0]!.items
    expect(items).toHaveLength(24)
    // Mora (202), artifacts, weapons, Primogems and Adventure EXP kept; 19 materials beside them.
    for (const kept of [202, POOL_ARTIFACTS, POOL_WEAPONS, 201, 102]) {
      expect(items.some((i) => i.item === kept)).toBe(true)
    }
    const materials = items.filter((i) => i.item >= 104_000).map((i) => i.item)
    expect(materials).toEqual(Array.from({ length: 19 }, (_, k) => 104_000 + k))
    // Mora: 40 buckets listed (the commonest: k 10..49), ascending; n and total count all 50.
    const mora = items.find((i) => i.item === 202)!
    expect(mora.amounts).toHaveLength(40)
    expect(mora.amounts[0]).toEqual([1100, 11])
    expect(mora.amounts.at(-1)).toEqual([1490, 50])
    expect(mora.n).toBe((50 * 51) / 2)
    expect(mora.n - mora.amounts.reduce((sum, [, n]) => sum + n, 0)).toBe((10 * 11) / 2)
    // The look the same; what was cut heard once.
    expect(answer.looks[0]!.items).toEqual(items)
    expect(cuts).toEqual([{ items: 22, buckets: 20 }])
    // Nothing cut: not heard.
    poolTypesAnswer(types, amounts.slice(0, 3), (cut) => cuts.push(cut))
    expect(cuts).toHaveLength(1)
  })
})
