import { describe, expect, it } from 'vitest'
import { POOL_ARTIFACTS, POOL_WEAPONS, type PoolChestRow } from '@gdt/shared/map-pool'
import {
  POOL_FOLD_KEY,
  foldOpen,
  foldStored,
  orderPoolItems,
  poolChestOf,
  poolItemsShown,
  poolPositions,
  poolScene,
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

// ---- the "This chest" box's fold state --------------------------------------------------------

describe('the box fold state', () => {
  it('starts open, stores only a fold, and reads nothing 1.21.14 left as folded', () => {
    expect(foldOpen(null)).toBe(true)
    expect(foldOpen('0')).toBe(false)
    expect(foldStored(true)).toBeNull()
    expect(foldStored(false)).toBe('0')
    expect(foldOpen(foldStored(false))).toBe(false)
    expect(foldOpen(foldStored(true))).toBe(true)
    // 1.21.14 stored '1' for an open box and nothing for a folded one: both read as open.
    expect(foldOpen('1')).toBe(true)
    expect(POOL_FOLD_KEY).toBe('map:pool-chest-open')
  })
})
