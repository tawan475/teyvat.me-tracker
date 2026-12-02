import { describe, expect, it } from 'vitest'
import {
  POOL_ARTIFACTS,
  POOL_MAX_AMOUNT,
  POOL_MAX_ITEMS,
  POOL_NO_HI,
  POOL_NO_LO,
  POOL_WEAPONS,
  addPoolDelta,
  chestContribution,
  emptyPoolDelta,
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
