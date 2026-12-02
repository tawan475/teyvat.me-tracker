/**
 * The chests' shared figures on the map's chest card ("From players";
 * `@gdt/shared/map-pool`), the browser's side: a scene's pool chests tied to
 * markers by position (the account's chests' matcher, chest-match.ts) or to
 * the account's own Capture chests by their key, and what the card shows.
 * Pure (the tests' project has no DOM): components/map/use-map-pool.ts runs it.
 */

import {
  POOL_ARTIFACTS,
  POOL_MIN_PLAYERS,
  POOL_WEAPONS,
  type PoolChestRow,
  type PoolItemRow,
} from '@gdt/shared/map-pool'
import { orderDrops, type ChestMatch } from './map-chests'

/** One scene's pool as answered: the chests seen by at least POOL_MIN_PLAYERS players. */
export interface PoolScene {
  rows: readonly PoolChestRow[]
  /** Chest key (`group:config`) → its index in `rows`. */
  byKey: ReadonlyMap<string, number>
}

export function poolScene(rows: readonly PoolChestRow[]): PoolScene {
  return { rows, byKey: new Map(rows.map((row, i) => [row[0], i])) }
}

/** The pool chests' positions as the matcher's columns (x and z). */
export function poolPositions(rows: readonly PoolChestRow[]): { x: Float64Array; z: Float64Array } {
  const x = new Float64Array(rows.length)
  const z = new Float64Array(rows.length)
  rows.forEach((row, i) => {
    x[i] = row[1]
    z[i] = row[3]
  })
  return { x, z }
}

/**
 * The pool chest a card shows: the account's own Capture chest by its key
 * (`key`), else the marker's (`marker`, through the position match). Null
 * when none, or when it is below the threshold (nothing is shown then).
 */
export function poolChestOf(
  pool: PoolScene | undefined,
  match: ChestMatch | null,
  marker: number | null,
  key: string | null,
): PoolChestRow | null {
  if (!pool) return null
  let i: number | undefined
  if (key !== null) i = pool.byKey.get(key)
  else if (marker !== null) i = match?.byMarker.get(marker)
  const row = i === undefined ? undefined : pool.rows[i]
  return row && row[4] >= POOL_MIN_PLAYERS ? row : null
}

/** Whether a pool chest's items are shown ("What the N got"): opened by at least POOL_MIN_PLAYERS. */
export const poolItemsShown = (row: PoolChestRow): boolean => row[5] >= POOL_MIN_PLAYERS

/** The pooled items as the card lists them. */
export interface PoolItemRowView {
  id: number
  n: number
  lo: number
  hi: number
  /** Artifacts (-1) or weapons (-2): the site's word, no picture. */
  pooled: 'artifacts' | 'weapons' | null
}

/**
 * The items in "You got"'s order (map-chests.ts `orderDrops`: Mora, then
 * Primogems, then by rarity, then by id; what game data does not know
 * last), the pooled weapons and artifacts among those last.
 */
export function orderPoolItems(
  items: readonly PoolItemRow[],
  rarity: (id: number) => number | undefined,
): PoolItemRowView[] {
  const byId = new Map(items.map((row) => [row[0], row]))
  const known = (id: number) =>
    id === POOL_ARTIFACTS || id === POOL_WEAPONS ? undefined : rarity(id)
  return orderDrops(
    items.flatMap(([id, n]) => [id, n]),
    known,
  ).map((drop) => {
    const [id, n, lo, hi] = byId.get(drop.id)!
    return {
      id,
      n,
      lo,
      hi,
      pooled: id === POOL_ARTIFACTS ? 'artifacts' : id === POOL_WEAPONS ? 'weapons' : null,
    }
  })
}
