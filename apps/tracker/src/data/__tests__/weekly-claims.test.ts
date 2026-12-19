import { describe, expect, it } from 'vitest'
import { withLiveMaterials, type MaterialsHistory } from '../materials-history'
import { bossCosts, claimedBosses, weeklyClaimCount, type Talents } from '../weekly-claims'

const MONDAY = Date.UTC(2026, 11, 14, 20)
const HOUR = 3_600_000
const BOSSES = [
  { key: 'Knave', items: [{ key: 'A' }, { key: 'B' }, { key: 'C' }] },
  { key: 'Narwhal', items: [{ key: 'X' }, { key: 'Y' }, { key: 'Z' }] },
]

const level = (key: string, count: number) => ({ items: [{ material: { key }, count }] })
const FREE = { items: [] }
/** Levels 1-4; 2 takes one drop, 3 one, 4 two. */
const talent = (key: string) => [FREE, level(key, 1), level(key, 1), level(key, 2)]
const character = (key: string, drop: string) => ({
  key,
  talents: { normal: talent(drop), skill: talent(drop), burst: talent(drop) },
})
const COSTS = bossCosts(BOSSES, [character('Clorinde', 'A'), character('TravelerHydro', 'X')])
const roster = (key: string, burst: number): ReadonlyMap<string, Talents> =>
  new Map([[key, { auto: 1, skill: 1, burst }]])

/** Bags as [hours from the reset, counts]: each confirmed when taken. */
function week(bags: [number, Record<string, number>][]) {
  const series: MaterialsHistory['series'] = new Map()
  bags.forEach(([, counts], i) => {
    for (const key of ['A', 'B', 'C', 'X', 'Y', 'Z']) {
      const entry = series.get(key) ?? { at: [], value: [] }
      if ((entry.value.at(-1) ?? 0) === (counts[key] ?? 0)) continue
      entry.at.push(i)
      entry.value.push(counts[key] ?? 0)
      series.set(key, entry)
    }
  })
  const times = bags.map(([h]) => MONDAY + h * HOUR)
  const history: MaterialsHistory = {
    times,
    ids: bags.map((_, i) => i + 1),
    lastSeenAt: times.at(-1)!,
    series,
    latest: new Map(Object.entries(bags.at(-1)![1])),
  }
  return { history, seen: times, talents: times.map(() => null) }
}
const claimed = (bags: [number, Record<string, number>][]) => [
  ...claimedBosses(week(bags), BOSSES, COSTS, MONDAY),
]

describe('claimedBosses', () => {
  it('marks the boss whose materials rose between two bags of this week', () => {
    expect(
      claimed([
        [1, { A: 3, X: 5 }],
        [2, { A: 3, X: 5 }],
        [3, { A: 3, B: 2, X: 5 }],
      ]),
    ).toEqual(['Knave'])
  })

  it('keeps it marked after the materials are spent', () => {
    expect(
      claimed([
        [1, { A: 3 }],
        [2, { A: 5 }],
        [3, { A: 0 }],
      ]),
    ).toEqual(['Knave'])
  })

  it('reads no claim from a Dream Solvent swap or spent materials', () => {
    expect(
      claimed([
        [1, { A: 3, B: 1, X: 4 }],
        [2, { A: 1, B: 3, X: 2 }],
      ]),
    ).toEqual([])
  })

  it('sees a claim whose drops went into a talent before the next capture', () => {
    const bags = week([
      [1, { A: 1 }],
      [2, { A: 0 }],
    ])
    const at = (from: number, to: number, key = 'Clorinde') => [
      ...claimedBosses(
        { ...bags, talents: [roster(key, from), roster(key, to)] },
        BOSSES,
        COSTS,
        MONDAY,
      ),
    ]
    // Level 3 took two, one was held: the other came from the boss.
    expect(at(1, 3)).toEqual(['Knave'])
    // The one held paid for the level: nothing new.
    expect(at(1, 2)).toEqual([])
    // Switching the Traveler's element is no claim.
    expect(at(1, 4, 'TravelerHydro')).toEqual([])
  })

  it("does not count a rise across the reset: it may be last week's claim", () => {
    expect(
      claimed([
        [-5, { A: 3 }],
        [1, { A: 6 }],
      ]),
    ).toEqual([])
    expect(
      claimed([
        [-5, { A: 3 }],
        [1, { A: 6 }],
        [2, { A: 6, X: 3 }],
      ]),
    ).toEqual(['Narwhal'])
  })

  it('counts a rise across the reset when the login says that many claims were used', () => {
    const bags = week([
      [-5, { A: 3, X: 4 }],
      [1, { A: 6, X: 6 }],
    ])
    const at = (claimsAtLogin: number) => [
      ...claimedBosses({ ...bags, claimsAtLogin }, BOSSES, COSTS, MONDAY),
    ]
    expect(at(2)).toEqual(['Knave', 'Narwhal'])
    expect(at(3)).toEqual(['Knave', 'Narwhal'])
    // One of the two is last week's, and nothing says which.
    expect(at(1)).toEqual([])
  })

  it('counts from a bag of last week that a login after the reset confirmed', () => {
    const bags = week([
      [-5, { A: 3 }],
      [3, { A: 6 }],
    ])
    expect([
      ...claimedBosses({ ...bags, seen: [MONDAY + HOUR, bags.seen[1]!] }, BOSSES, COSTS, MONDAY),
    ]).toEqual(['Knave'])
  })

  it('reads no claim after an incomplete bag', () => {
    expect(
      claimed([
        [1, {}],
        [2, { A: 20, X: 14 }],
      ]),
    ).toEqual([])
  })

  it('sees a claim live sync sent since the newest capture', () => {
    const bags = week([[1, { A: 3 }]])
    const history = withLiveMaterials(bags.history, {
      open: true,
      base: { snapshotId: 1, takenAt: bags.history.times[0]! },
      updatedAt: MONDAY + 2 * HOUR,
      changes: [['set', ['materials', 'Y'], 3]],
    })
    expect([
      ...claimedBosses(
        { history, seen: [...bags.seen, MONDAY + 2 * HOUR], talents: [null, null] },
        BOSSES,
        COSTS,
        MONDAY,
      ),
    ]).toEqual(['Narwhal'])
  })
})

describe('weeklyClaimCount', () => {
  it('reads the claims, also where Capture took them for the limit', () => {
    expect(weeklyClaimCount({ left: 1, used: 2, limit: 3 })).toEqual({ claims: 2, limit: 3 })
    expect(weeklyClaimCount({ left: 2, limit: 3 })).toEqual({ claims: 2, limit: 3 })
    expect(weeklyClaimCount({ left: 2, used: 3, limit: 5 })).toEqual({ claims: 5, limit: 3 })
  })
})
