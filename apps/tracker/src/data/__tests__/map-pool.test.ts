import { describe, expect, it } from 'vitest'
import {
  POOL_ARTIFACTS,
  POOL_WEAPONS,
  type MapPoolTypesResponse,
  type PoolChestRow,
  type PoolType,
} from '@gdt/shared/map-pool'
import {
  POOL_FOLD_KEY,
  foldOpen,
  foldStored,
  orderPoolItems,
  percentText,
  poolChestOf,
  poolItemsShown,
  poolPositions,
  poolScene,
  typicalFigure,
  typicalRow,
} from '../map-pool'
import type { ChestMatch } from '../map-chests'

// The card's side of the shared chest figures (data/map-pool.ts). Made-up chests.

const rows: PoolChestRow[] = [
  ['133004001:1', 100, 20, -30, 5, 4],
  ['133004001:2', 200, 20, -60, 3, 1],
  ['133004002:7', 300, 20, -90, 1, 0, 70211101],
  ['133004002:8', 400, 20, -120, 0, 0],
]
const pool = poolScene(rows)
const match: ChestMatch = {
  byMarker: new Map([
    [11, 0],
    [12, 1],
    [13, 2],
    [14, 3],
  ]),
  own: [],
}

describe('poolChestOf', () => {
  it('finds a chest by its key first, else by its marker', () => {
    expect(poolChestOf(pool, match, 12, '133004001:1')).toBe(rows[0])
    expect(poolChestOf(pool, match, 12, null)).toBe(rows[1])
    expect(poolChestOf(pool, null, 12, null)).toBeNull()
    expect(poolChestOf(undefined, match, 12, null)).toBeNull()
    expect(poolChestOf(pool, match, 99, null)).toBeNull()
  })

  it('shows a chest from its first sighting and its items from its first opening', () => {
    expect(poolChestOf(pool, match, 13, null)).toBe(rows[2])
    expect(poolChestOf(pool, match, 14, null)).toBeNull()
    expect(poolItemsShown(rows[0]!)).toBe(true)
    expect(poolItemsShown(rows[1]!)).toBe(true)
    expect(poolItemsShown(rows[2]!)).toBe(false)
  })
})

describe('poolPositions', () => {
  it('gives the matcher x and z', () => {
    const { x, z, seen } = poolPositions(rows)
    expect([...x]).toEqual([100, 200, 300, 400])
    expect([...z]).toEqual([-30, -60, -90, -120])
    // The matcher's weights: how many players saw each.
    expect([...seen]).toEqual([5, 3, 1, 0])
  })
})

describe('orderPoolItems', () => {
  it('lists Mora and Primogems first, then by rarity, weapons and artifacts last', () => {
    const rarity = (id: number) => ({ 202: 3, 201: 5, 104_013: 4, 101: 2 })[id]
    const items = orderPoolItems(
      [
        [POOL_ARTIFACTS, 3, 1, 3],
        [104_013, 4, 2, 2],
        [202, 4, 4200, 5100],
        [POOL_WEAPONS, 1, 1, 1],
        [201, 4, 10, 10],
        [101, 4, 60, 60],
      ],
      rarity,
    )
    expect(items.slice(0, 2).map((i) => i.id)).toEqual([202, 201])
    expect(
      items
        .slice(-2)
        .map((i) => i.pooled)
        .sort(),
    ).toEqual(['artifacts', 'weapons'])
    expect(items.find((i) => i.id === 202)).toEqual({
      id: 202,
      n: 4,
      lo: 4200,
      hi: 5100,
      pooled: null,
    })
  })
})

// ---- T21: "Typical", the fold state ---------------------------------------------------------

const type = (gadget: number, look: number, openings = 40, players = 5): PoolType => ({
  gadget,
  look,
  openings,
  players,
  items: [],
})
const types: MapPoolTypesResponse = {
  gadgets: [type(70211101, 1), type(70211111, 2, 12, 3), type(70211121, 3, 9, 4)],
  looks: [type(0, 1, 300, 30), type(0, 2, 120, 12), type(0, 3, 9, 2), type(0, 4, 15, 3)],
}

describe('typicalFigure', () => {
  it("takes the gadget's figure when it has one past the floors", () => {
    expect(typicalFigure(types, 70211101, 1)).toBe(types.gadgets[0])
    expect(typicalFigure(types, 70211111, 2)).toBe(types.gadgets[1])
  })

  it("falls back to the look's figure: no gadget, an unknown one, or one below the floors", () => {
    expect(typicalFigure(types, 0, 1)).toBe(types.looks[0])
    expect(typicalFigure(types, 70219999, 2)).toBe(types.looks[1])
    // The gadget has 9 openings: below POOL_TYPE_MIN_OPENINGS, so its look's (4: 15 openings).
    expect(typicalFigure(types, 70211121, 4)).toBe(types.looks[3])
  })

  it('gives none when neither passes, the look is unknown, or nothing is in yet', () => {
    expect(typicalFigure(types, 70211121, 3)).toBeNull()
    expect(typicalFigure(types, 0, 5)).toBeNull()
    expect(typicalFigure(types, 0, null)).toBeNull()
    expect(typicalFigure(null, 70211101, 1)).toBeNull()
  })
})

describe('typicalRow', () => {
  it('writes every exact amount with its share of the openings, the rest as none', () => {
    // 200 openings; artifacts in 198: one piece 92, two 100, three 6.
    const row = typicalRow(
      {
        item: POOL_ARTIFACTS,
        n: 198,
        total: 92 + 200 + 18,
        amounts: [
          [1, 92],
          [2, 100],
          [3, 6],
        ],
      },
      200,
    )
    expect(row.bucketed).toBe(false)
    expect(row.segments.map((s) => [s.lo, s.hi, s.n, s.other ?? false])).toEqual([
      [1, 1, 92, false],
      [2, 2, 100, false],
      [3, 3, 6, false],
    ])
    expect(row.segments.map((s) => percentText(s.share))).toEqual(['46', '50', '3'])
    expect(percentText(row.share)).toBe('99')
    expect(percentText(row.none)).toBe('1')
    expect([row.lo, row.hi]).toEqual([1, 3])
  })

  it('folds amounts past the three commonest into one "other" segment, never just one', () => {
    const four = typicalRow(
      {
        item: 201,
        n: 40,
        total: 0,
        amounts: [
          [2, 10],
          [5, 10],
          [10, 10],
          [20, 10],
        ],
      },
      40,
    )
    expect(four.segments).toHaveLength(4)
    expect(four.segments.some((s) => s.other)).toBe(false)
    const five = typicalRow(
      {
        item: 201,
        n: 50,
        total: 0,
        amounts: [
          [1, 2],
          [2, 20],
          [5, 15],
          [10, 10],
          [20, 3],
        ],
      },
      50,
    )
    expect(five.segments.map((s) => [s.lo, s.hi, s.n, s.other ?? false])).toEqual([
      [2, 2, 20, false],
      [5, 5, 15, false],
      [10, 10, 10, false],
      [1, 20, 5, true],
    ])
  })

  it('reads buckets as their span: the common ones on their own, the rest folded', () => {
    // Mora: 1,200-1,299 in 60 of 100 openings, 1,300-1,399 in 30, a few elsewhere.
    const row = typicalRow(
      {
        item: 202,
        n: 100,
        total: 125_000,
        amounts: [
          [950, 4],
          [1200, 60],
          [1300, 30],
          [1700, 6],
        ],
      },
      100,
    )
    expect(row.bucketed).toBe(true)
    expect(row.segments.map((s) => [s.lo, s.hi, s.n, s.other ?? false])).toEqual([
      [1200, 1299, 60, false],
      [1300, 1399, 30, false],
      [950, 1799, 10, true],
    ])
    expect([row.lo, row.hi, row.mean]).toEqual([950, 1799, 1250])
  })

  it('folds the openings of buckets the answer left out into "other"', () => {
    // 100 openings had Mora; the answer listed buckets for 90 of them (POOL_TYPE_MAX_BUCKETS).
    const row = typicalRow(
      {
        item: 202,
        n: 100,
        total: 125_000,
        amounts: [
          [950, 4],
          [1200, 56],
          [1300, 30],
        ],
      },
      100,
    )
    expect(row.segments.map((s) => [s.lo, s.hi, s.n, s.other ?? false])).toEqual([
      [1200, 1299, 56, false],
      [1300, 1399, 30, false],
      [950, 959, 14, true],
    ])
    // The segments and the empty end still make the whole bar.
    expect(row.segments.reduce((sum, s) => sum + s.share, 0) + row.none).toBeCloseTo(1)
    expect([row.share, row.mean]).toEqual([1, 1250])
    // Nothing else folded: the left-out openings span the listed range.
    const exact = typicalRow(
      {
        item: 201,
        n: 30,
        total: 0,
        amounts: [
          [2, 10],
          [5, 10],
        ],
      },
      30,
    )
    expect(exact.segments.map((s) => [s.lo, s.hi, s.n, s.other ?? false])).toEqual([
      [2, 2, 10, false],
      [5, 5, 10, false],
      [2, 5, 10, true],
    ])
  })

  it('gives spread-out buckets one segment over the whole range', () => {
    const amounts: [number, number][] = [800, 850, 900, 950, 1000, 1100, 1200, 1300].map((b) => [
      b,
      5,
    ])
    const row = typicalRow({ item: 202, n: 40, total: 40_000, amounts }, 40)
    expect(row.segments).toEqual([{ lo: 800, hi: 1399, n: 40, share: 1 }])
  })
})

describe('percentText', () => {
  it('rounds to whole percents and never shows a share above 0 as 0', () => {
    expect(percentText(0)).toBe('0')
    expect(percentText(0.004)).toBe('<1')
    expect(percentText(0.455)).toBe('46')
    expect(percentText(1)).toBe('100')
  })
})

describe('the boxes fold state', () => {
  it('starts folded, stores only an open box, and keeps each box apart', () => {
    expect(foldOpen(null)).toBe(false)
    expect(foldOpen('1')).toBe(true)
    expect(foldOpen('0')).toBe(false)
    expect(foldStored(true)).toBe('1')
    expect(foldStored(false)).toBeNull()
    expect(foldOpen(foldStored(true))).toBe(true)
    expect(POOL_FOLD_KEY.chest).not.toBe(POOL_FOLD_KEY.typical)
  })
})
