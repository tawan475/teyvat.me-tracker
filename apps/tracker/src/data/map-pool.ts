/**
 * The chests' shared figures on the map's chest card ("From players";
 * `@gdt/shared/map-pool`), the browser's side: a scene's pool chests tied to
 * markers by position (the account's chests' matcher, chest-match.ts) or to
 * the account's own Capture chests by their key, and what the card shows.
 * Pure (the tests' project has no DOM): components/map/use-map-pool.ts runs it.
 */

import {
  POOL_ARTIFACTS,
  POOL_ITEMS_MIN_OPENED,
  POOL_LIST_MIN_SEEN,
  POOL_TYPE_MIN_OPENINGS,
  POOL_TYPE_MIN_PLAYERS,
  POOL_WEAPONS,
  poolBucketTop,
  type MapPoolTypesResponse,
  type PoolChestRow,
  type PoolItemRow,
  type PoolType,
  type PoolTypeItem,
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
 * The pool chests' positions as the matcher's columns (x and z), and each
 * one's weight: how many players saw it (a marker takes the chest more
 * players saw, chest-match.ts `matchChestColumns`).
 */
export function poolPositions(rows: readonly PoolChestRow[]): {
  x: Float64Array
  z: Float64Array
  seen: Float64Array
} {
  const x = new Float64Array(rows.length)
  const z = new Float64Array(rows.length)
  const seen = new Float64Array(rows.length)
  rows.forEach((row, i) => {
    x[i] = row[1]
    z[i] = row[3]
    seen[i] = row[4]
  })
  return { x, z, seen }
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

// ---- "Typical" (T21, design A of scratch/D5): a chest type's figures -----------------------

/**
 * The figure a chest card's "Typical" box shows: its gadget's (when known
 * and past both floors), else its look's (1 Common … 5 Remarkable), else
 * none. The server answers only types past the floors; the check is kept
 * here too so an answer cached before a floor change never shows less.
 */
export function typicalFigure(
  types: MapPoolTypesResponse | null | undefined,
  gadget: number,
  look: number | null,
): PoolType | null {
  if (!types) return null
  const passes = (t: PoolType) =>
    t.openings >= POOL_TYPE_MIN_OPENINGS && t.players >= POOL_TYPE_MIN_PLAYERS
  if (gadget > 0) {
    // A gadget is one look; should two rows ever name it, the card's own look first.
    const rows = types.gadgets.filter((t) => t.gadget === gadget && passes(t))
    const hit = rows.find((t) => t.look === look) ?? rows[0]
    if (hit) return hit
  }
  if (look === null) return null
  return types.looks.find((t) => t.look === look && passes(t)) ?? null
}

/** One segment of an item's stacked bar: an amount (or a range of them) and its share. */
export interface AmountSegment {
  /** The least and most amount it holds (equal for one exact amount). */
  lo: number
  hi: number
  /** Openings that gave this amount. */
  n: number
  /** Share of the type's openings, 0..1 (the bar's whole width is every opening). */
  share: number
  /** The rest folded together (several amounts, `lo`..`hi` their span). */
  other?: boolean
}

/** An item of the "Typical" box: what it is, how often, and how much. */
export interface TypicalRow {
  item: number
  /** Openings that had it, and its share of the type's openings (0..1). */
  n: number
  share: number
  /** The least and the most one opening gave (bucket edges for large amounts). */
  lo: number
  hi: number
  /** The mean of the openings that had it. */
  mean: number
  /** Whether the amounts are buckets (large amounts: Mora and the like). */
  bucketed: boolean
  /** Ascending by amount; the folded rest last. */
  segments: AmountSegment[]
  /** Share of openings without it (the bar's empty end), 0..1. */
  none: number
}

/**
 * At most this many amounts get their own segment (exact amounts: Artifacts
 * 1 / 2 / 3; buckets of large ones: the commonest two), the rest is one
 * "other" segment. Shades of one colour tell the segments apart by
 * lightness, so few of them read.
 */
export const EXACT_SEGMENTS = 3
export const BUCKET_SEGMENTS = 2
/** A bucket's own segment needs this share of the item's openings; else it is in the rest. */
export const BUCKET_MIN_SHARE = 0.15

/**
 * An item's row: its share of the openings and its amounts as segments.
 * The commonest amounts keep their own segment (ties: the smaller amount),
 * shown in amount order; whatever is left is one "other" segment spanning
 * its amounts. Bucketed amounts (from 100 up, `poolBucket`) span their
 * bucket (1,200 is 1,200–1,299).
 *
 * The server lists at most POOL_TYPE_MAX_BUCKETS buckets of an item (the
 * commonest); the openings of the ones it left out are `n` minus the listed
 * buckets, and they join the "other" segment (its span is the listed rest's,
 * or the item's whole listed range when nothing else is folded: the left-out
 * amounts are not known).
 */
export function typicalRow(item: PoolTypeItem, openings: number): TypicalRow {
  const total = Math.max(openings, 1)
  const bucketed = item.amounts.some(([bucket]) => poolBucketTop(bucket) !== bucket)
  const limit = bucketed ? BUCKET_SEGMENTS : EXACT_SEGMENTS
  const all = item.amounts.map(([bucket, n]) => ({ lo: bucket, hi: poolBucketTop(bucket), n }))
  const ranked = [...all]
    .sort((a, b) => b.n - a.n || a.lo - b.lo)
    // A bucket keeps its own segment only when it is common: large amounts
    // (Mora) spread over many small buckets, and a 4% sliver says nothing.
    .filter((a) => !bucketed || a.n >= item.n * BUCKET_MIN_SHARE)
  // Folding one amount into "other" saves nothing: keep it as itself.
  const keep = new Set(ranked.slice(0, all.length === limit + 1 ? limit + 1 : limit))
  const segments: AmountSegment[] = all
    .filter((a) => keep.has(a))
    .map((a) => ({ ...a, share: a.n / total }))
  const rest = all.filter((a) => !keep.has(a))
  // Openings in buckets the answer left out (POOL_TYPE_MAX_BUCKETS).
  const unlisted = Math.max(0, item.n - all.reduce((sum, a) => sum + a.n, 0))
  if (rest.length || (unlisted > 0 && all.length)) {
    const span = rest.length ? rest : all
    const n = rest.reduce((sum, a) => sum + a.n, 0) + unlisted
    segments.push({
      lo: Math.min(...span.map((a) => a.lo)),
      hi: Math.max(...span.map((a) => a.hi)),
      n,
      share: n / total,
      // Nothing kept: the one segment is every amount, its span the whole range.
      ...(segments.length ? { other: true } : {}),
    })
  }
  return {
    item: item.item,
    n: item.n,
    share: item.n / total,
    lo: all.length ? Math.min(...all.map((a) => a.lo)) : 0,
    hi: all.length ? Math.max(...all.map((a) => a.hi)) : 0,
    mean: item.n ? item.total / item.n : 0,
    bucketed,
    segments,
    none: Math.max(0, 1 - item.n / total),
  }
}

/** A share as a whole percent for the card: "<1" for a share above 0 that rounds to 0. */
export function percentText(share: number): string {
  if (share <= 0) return '0'
  const pct = Math.round(share * 100)
  return pct === 0 ? '<1' : String(Math.min(pct, 100))
}

// ---- the two boxes' fold state (per device) ------------------------------------------------

/** The card's two boxes that fold: "This chest" and "Typical". */
export type PoolBox = 'chest' | 'typical'

/** Each box's own key in this device's storage (lib/storage.ts, read by MapDetail.vue). */
export const POOL_FOLD_KEY: Readonly<Record<PoolBox, string>> = {
  chest: 'map:pool-chest-open',
  typical: 'map:pool-typical-open',
}

/** Whether a stored value means open: folded until opened once (nothing stored). */
export const foldOpen = (stored: string | null): boolean => stored === '1'

/** The value a box's state is stored as: folded (the default) stores nothing. */
export const foldStored = (open: boolean): string | null => (open ? '1' : null)
