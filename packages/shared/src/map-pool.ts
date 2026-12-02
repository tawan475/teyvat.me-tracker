/**
 * The chests' shared figures ("From players" on the map's chest card;
 * README "Map marks and chests"): how many players' Capture saw a chest and
 * opened it, and what the openings gave, summed over every account whose
 * owner shares (user setting `mapShare`, on by default). Kept in gdt-map's
 * `map_pool_chests` / `map_pool_items` as totals only: no account, no time,
 * nothing per player.
 *
 * Counting is a set difference, never an event: what one account's scene
 * row adds to the pool is a pure function of that row (sceneContribution),
 * and every write of the row applies `after − before` (poolDelta) in the
 * row's own batch, so the pool always equals the sum over the pooled rows.
 * No zod here: the map page imports this file (`@gdt/shared/map-pool`).
 */

import type { ChestRecord } from './chests'

/** A chest (and its drops) is shown only once at least this many players reported it. */
export const POOL_MIN_PLAYERS = 3

/** The pooled item every artifact of an opening is counted as (item ids 20000-99999). */
export const POOL_ARTIFACTS = -1
/** The pooled item every weapon of an opening is counted as (item ids 10000-19999). */
export const POOL_WEAPONS = -2

/** Weapon item ids: 10000-19999 (the catalog's weapon ids; a test checks it against game data). */
export const WEAPON_IDS = { min: 10_000, max: 19_999 } as const
/** Artifact piece item ids: 20000-99999 (no material or virtual item id falls here). */
export const ARTIFACT_IDS = { min: 20_000, max: 99_999 } as const

/**
 * Pooled items one opening contributes at most (after grouping, the lowest
 * item ids kept): a chest gives a handful, so a longer list is not a chest's.
 */
export const POOL_MAX_ITEMS = 16
/** An item with more than this in one opening is left out of the contribution (the store keeps it). */
export const POOL_MAX_AMOUNT = 100_000

/** The pooled item an item id counts as: weapons and artifacts each one item, the rest themselves. */
export function poolItem(id: number): number {
  if (id >= WEAPON_IDS.min && id <= WEAPON_IDS.max) return POOL_WEAPONS
  if (id >= ARTIFACT_IDS.min && id <= ARTIFACT_IDS.max) return POOL_ARTIFACTS
  return id
}

/** A chest's key in the pool: the store's own key string, `group:config`. */
export const poolChestKey = (r: { group: number; config: number }) => `${r.group}:${r.config}`

/** What one account's record of a chest adds to the pool. */
export interface PoolChest {
  x: number
  y: number
  z: number
  gadget: number
  /** Capture saw it (closed, or opening it). */
  seen: 0 | 1
  /** Capture recorded the opening. */
  opened: 0 | 1
  /** The opening's drops, grouped (poolItem) and summed: pooled item → amount, ascending by item. */
  items: [item: number, amount: number][]
}

/**
 * One record's part, or null when it adds nothing. Seen: Capture saw it
 * closed (`seenAt`) or recorded opening it; a hand mark alone never counts.
 * Opened: the newest opening is Capture's (`openedAt` set, not `hand`). Its
 * drops only with that opening, when it had some: grouped and summed, an
 * item above POOL_MAX_AMOUNT left out, at most POOL_MAX_ITEMS (lowest ids).
 */
export function chestContribution(r: ChestRecord): PoolChest | null {
  const opened = r.status === 'opened' && r.openedAt > 0 && !r.hand
  const seen = r.seenAt > 0 || opened
  if (!seen) return null
  const sums = new Map<number, number>()
  if (opened) {
    for (let i = 0; i + 1 < r.drops.length; i += 2) {
      const item = poolItem(r.drops[i]!)
      sums.set(item, (sums.get(item) ?? 0) + r.drops[i + 1]!)
    }
  }
  return {
    x: Math.round(r.x),
    y: Math.round(r.y),
    z: Math.round(r.z),
    gadget: r.gadget,
    seen: 1,
    opened: opened ? 1 : 0,
    items: [...sums]
      .filter(([, amount]) => amount <= POOL_MAX_AMOUNT)
      .sort((a, b) => a[0] - b[0])
      .slice(0, POOL_MAX_ITEMS),
  }
}

/** One scene row's part: chest key → its part. Scene 0 (scene unknown) adds nothing. */
export function sceneContribution(
  scene: number,
  records: readonly ChestRecord[],
): Map<string, PoolChest> {
  const out = new Map<string, PoolChest>()
  if (scene === 0) return out
  for (const r of records) {
    const part = chestContribution(r)
    if (part) out.set(poolChestKey(r), part)
  }
  return out
}

/** A change to one pool chest (`map_pool_chests`): position and gadget are used only when it is new. */
export interface PoolChestDelta {
  s: number
  c: string
  x: number
  y: number
  z: number
  g: number
  seen: number
  opened: number
}

/**
 * A change to one pool item (`map_pool_items`): `n` openings, `t` amount;
 * `lo` / `hi` widen the range only (a leaving report sends lo above and hi
 * below any amount, so the range never shrinks back).
 */
export interface PoolItemDelta {
  s: number
  c: string
  i: number
  n: number
  t: number
  lo: number
  hi: number
}

export interface PoolDelta {
  chests: PoolChestDelta[]
  items: PoolItemDelta[]
  /** A chest's part left entirely (its pool row may fall to 0 and must be deleted). */
  chestLeaves: boolean
  /** An item's opening left (its pool row may fall to 0 and must be deleted). */
  itemLeaves: boolean
}

/** Sent as `lo` / `hi` of a leaving report: never narrows the stored range. */
export const POOL_NO_LO = 2_147_483_647
export const POOL_NO_HI = 0

export const emptyPoolDelta = (): PoolDelta => ({
  chests: [],
  items: [],
  chestLeaves: false,
  itemLeaves: false,
})

/**
 * `after − before` for one scene row, added to `into` (several rows' deltas
 * go in one statement). Either side may be null (nothing: no row, or a row
 * not pooled / not shared).
 */
export function addPoolDelta(
  into: PoolDelta,
  scene: number,
  before: ReadonlyMap<string, PoolChest> | null,
  after: ReadonlyMap<string, PoolChest> | null,
): PoolDelta {
  const keys = new Set([...(before?.keys() ?? []), ...(after?.keys() ?? [])])
  for (const c of keys) {
    const a = before?.get(c)
    const b = after?.get(c)
    const place = b ?? a!
    const seen = (b?.seen ?? 0) - (a?.seen ?? 0)
    const opened = (b?.opened ?? 0) - (a?.opened ?? 0)
    if (seen !== 0 || opened !== 0) {
      into.chests.push({
        s: scene,
        c,
        x: place.x,
        y: place.y,
        z: place.z,
        g: place.gadget,
        seen,
        opened,
      })
      if (!b) into.chestLeaves = true
    }
    const was = new Map(a?.items ?? [])
    const now = new Map(b?.items ?? [])
    for (const i of new Set([...was.keys(), ...now.keys()])) {
      const old = was.get(i)
      const amount = now.get(i)
      if (old === amount) continue
      if (amount === undefined) {
        into.items.push({ s: scene, c, i, n: -1, t: -old!, lo: POOL_NO_LO, hi: POOL_NO_HI })
        into.itemLeaves = true
      } else {
        into.items.push({
          s: scene,
          c,
          i,
          n: old === undefined ? 1 : 0,
          t: amount - (old ?? 0),
          lo: amount,
          hi: amount,
        })
      }
    }
  }
  return into
}

export const poolDeltaEmpty = (d: PoolDelta) => d.chests.length === 0 && d.items.length === 0

// ------------------------------------------------------------------ answers

/** One chest of `GET /api/map/pool/:scene`: [chest key, x, y, z, seen, opened]. */
export type PoolChestRow = [
  chest: string,
  x: number,
  y: number,
  z: number,
  seen: number,
  opened: number,
]

/** `GET /api/map/pool/:scene`: every chest of the scene seen by at least POOL_MIN_PLAYERS. */
export interface MapPoolResponse {
  chests: PoolChestRow[]
}

/** One item of `GET /api/map/pool/:scene/:chest`: [pooled item, openings that had it, lowest, highest]. */
export type PoolItemRow = [item: number, n: number, lo: number, hi: number]

/** `GET /api/map/pool/:scene/:chest`: the items only when at least POOL_MIN_PLAYERS opened it. */
export interface MapPoolChestResponse {
  seen: number
  opened: number
  items: PoolItemRow[]
}

/** A chest key as the routes take it (`group:config`). */
export const POOL_CHEST_KEY = /^[1-9]\d{0,9}:[1-9]\d{0,9}$/
