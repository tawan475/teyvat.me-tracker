/**
 * The chests' shared figures on the map's chest card ("From players";
 * `@gdt/shared/map-pool`), the browser's side: a scene's pool chests tied to
 * markers by position (the account's chests' matcher, chest-match.ts) or to
 * the account's own Capture chests by their key, and what the card shows.
 * Pure (the tests' project has no DOM): components/map/use-map-pool.ts runs it.
 */

import {
  gadgetLook,
  POOL_ARTIFACTS,
  POOL_ITEMS_MIN_OPENED,
  POOL_LIST_MIN_SEEN,
  POOL_WEAPONS,
  type PoolChestRow,
  type PoolItemRow,
} from '@gdt/shared/map-pool'
import { orderDrops, type ChestMatch } from './map-chests'

/** One scene's pool as answered: the chests seen by at least POOL_LIST_MIN_SEEN players. */
export interface PoolScene {
  rows: readonly PoolChestRow[]
  /** Chest key (`group:config`) → its index in `rows`. */
  byKey: ReadonlyMap<string, number>
}

export function poolScene(rows: readonly PoolChestRow[]): PoolScene {
  return { rows, byKey: new Map(rows.map((row, i) => [row[0], i])) }
}

/**
 * The pool chests' positions as the matcher's columns (x and z), each
 * one's weight: how many players saw it (a marker takes the chest more
 * players saw, chest-match.ts `matchChestColumns`), and its look for the
 * second, far pass: only what the gadget alone tells (`gadgetLook`; a row
 * has no model level), 0 for the rest, which that pass skips.
 */
export function poolPositions(rows: readonly PoolChestRow[]): {
  x: Float64Array
  z: Float64Array
  seen: Float64Array
  look: Uint8Array
} {
  const x = new Float64Array(rows.length)
  const z = new Float64Array(rows.length)
  const seen = new Float64Array(rows.length)
  const look = new Uint8Array(rows.length)
  rows.forEach((row, i) => {
    x[i] = row[1]
    z[i] = row[3]
    seen[i] = row[4]
    look[i] = row[6] ? gadgetLook(row[6]) : 0
  })
  return { x, z, seen, look }
}

/**
 * The pool chest a card shows: the account's own Capture chest by its key
 * (`key`), else the marker's (`marker`, through the position match). Null
 * when none, or when no shared Capture saw it (POOL_LIST_MIN_SEEN).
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
  return row && row[4] >= POOL_LIST_MIN_SEEN ? row : null
}

/**
 * Whether a pool chest's items are shown: from its first opening
 * (POOL_ITEMS_MIN_OPENED; the user's pick "Both", swarm-log D91).
 */
export const poolItemsShown = (row: PoolChestRow): boolean => row[5] >= POOL_ITEMS_MIN_OPENED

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

// ---- the "This chest" box's fold state (per device) ----------------------------------------

/**
 * The box's key in this device's storage (lib/storage.ts, read by
 * MapDetail.vue). The same key 1.21.14 used: back then a folded box stored
 * nothing and an open one '1', so no value it left reads as folded now.
 */
export const POOL_FOLD_KEY = 'map:pool-chest-open'

/** Whether a stored value means open: open unless folded here ('0'). */
export const foldOpen = (stored: string | null): boolean => stored !== '0'

/** The value the box's state is stored as: open (the default) stores nothing, folded '0'. */
export const foldStored = (open: boolean): string | null => (open ? null : '0')
