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

/** `GET /api/map/pool/:scene` lists every chest seen by at least this many players. */
export const POOL_LIST_MIN_SEEN = 1
/** `GET /api/map/pool/:scene/:chest` answers the items once at least this many opened it. */
export const POOL_ITEMS_MIN_OPENED = 1

/**
 * A chest type's figures (`GET /api/map/pool/types`) are answered only from
 * this many openings: shares come in steps of at most 10%, and a type's
 * figures are never a handful of chests.
 */
export const POOL_TYPE_MIN_OPENINGS = 10
/**
 * … and from at least this many players (a lower bound, PoolType.players):
 * a type-wide figure is never one or two players' drops.
 */
export const POOL_TYPE_MIN_PLAYERS = 3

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

// ------------------------------------------------------------------ looks

/** A chest's looks: the seed's four tiers, then Remarkable. */
export const REMARKABLE_LOOK = 5

/**
 * Gadget ids whose level-4 model the game calls something other than
 * Precious (GadgetExcelConfigData's interact name, 7.2): the two older
 * Remarkable models and the 7.0 models, where level 4 is Luxurious or
 * Remarkable. A later version's new models are not here until added: the
 * lasting fix is a gadget → kind table in the game data.
 */
const REMARKABLE_GADGETS: ReadonlySet<number> = new Set([
  70211150, 70211151, 73174106, 73174107, 73174133, 73174134,
])
const LUXURIOUS_LV4_GADGETS: ReadonlySet<number> = new Set([73174104, 73174105, 73174131, 73174132])

/**
 * What the game calls a chest: 1 Common, 2 Exquisite, 3 Precious,
 * 4 Luxurious, 5 Remarkable. Capture's `tier` is only the model's level, and
 * the game's names do not follow it: on every model but the 7.0 ones level 4
 * is a Precious Chest and level 5 the Luxurious one (a level-4 chest used to
 * be shown as Luxurious: the user's report of 2026-12-09). The map's own
 * chest pins and the chest types' figures both use it.
 */
export function chestLook(record: Pick<ChestRecord, 'tier' | 'gadget'>): number {
  if (REMARKABLE_GADGETS.has(record.gadget)) return REMARKABLE_LOOK
  if (record.tier >= 5) return 4
  if (record.tier === 4) return LUXURIOUS_LV4_GADGETS.has(record.gadget) ? 4 : 3
  return Math.max(record.tier, 1)
}

/**
 * A chest's look from its gadget alone (the pool's chests carry no model
 * level): 5 for a Remarkable gadget, 4 for a 7.0 model whose level 4 is
 * Luxurious, else 0 (unknown: `chestLook` needs the level).
 */
export function gadgetLook(gadget: number): number {
  if (REMARKABLE_GADGETS.has(gadget)) return REMARKABLE_LOOK
  if (LUXURIOUS_LV4_GADGETS.has(gadget)) return 4
  return 0
}

// ------------------------------------------------------------------ parts

/** What one account's record of a chest adds to the pool. */
export interface PoolChest {
  x: number
  y: number
  z: number
  gadget: number
  /** Its look (chestLook): the chest types' figures group by gadget and look. */
  look: number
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
    look: chestLook(r),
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

/** A change to one chest type of a scene (`map_pool_types`): `o` openings, `p` players. */
export interface PoolTypeDelta {
  s: number
  g: number
  l: number
  o: number
  p: number
}

/** A change to one amount bucket of a chest type's item (`map_pool_amounts`): `n` openings, `t` amount. */
export interface PoolAmountDelta {
  s: number
  g: number
  l: number
  i: number
  b: number
  n: number
  t: number
}

export interface PoolDelta {
  chests: PoolChestDelta[]
  items: PoolItemDelta[]
  /** A chest's part left entirely (its pool row may fall to 0 and must be deleted). */
  chestLeaves: boolean
  /** An item's opening left (its pool row may fall to 0 and must be deleted). */
  itemLeaves: boolean
  types: PoolTypeDelta[]
  amounts: PoolAmountDelta[]
  /** A row's last opening of a type left (the type's row may fall to 0 and must be deleted). */
  typeLeaves: boolean
  /** A row's last opening in an amount bucket left (likewise). */
  amountLeaves: boolean
}

/** Sent as `lo` / `hi` of a leaving report: never narrows the stored range. */
export const POOL_NO_LO = 2_147_483_647
export const POOL_NO_HI = 0

export const emptyPoolDelta = (): PoolDelta => ({
  chests: [],
  items: [],
  chestLeaves: false,
  itemLeaves: false,
  types: [],
  amounts: [],
  typeLeaves: false,
  amountLeaves: false,
})

// ------------------------------------------------------------------ chest types

/**
 * The bucket an amount is counted in: amounts under 100 exactly (artifacts
 * 1 / 2 / 3, Primogems 2 / 5 / 10, Adventure EXP 30), larger ones by their
 * first two digits (Mora 1,700-1,799 is bucket 1,700; 350 is 350-359).
 */
export function poolBucket(amount: number): number {
  if (amount < 100) return amount
  let step = 10
  while (amount >= step * 100) step *= 10
  return Math.floor(amount / step) * step
}

/** The highest amount bucket `bucket` holds (itself under 100). */
export function poolBucketTop(bucket: number): number {
  if (bucket < 100) return bucket
  let step = 10
  while (bucket >= step * 100) step *= 10
  return bucket + step - 1
}

/** A chest type: its gadget id (0 = not sent) and look. */
export const poolTypeKey = (gadget: number, look: number) => `${gadget}:${look}`

/** What one row's openings add to one chest type. */
export interface PoolTypeSum {
  gadget: number
  look: number
  openings: number
  /** `item:bucket` → [openings, amount summed]. */
  amounts: Map<string, [n: number, total: number]>
}

/**
 * One row's part per chest type: its Capture openings that gave something
 * (an opening without drops is left out: Capture did not see them, and
 * counting it would read as "nothing"), each item's amount in its bucket.
 */
export function typeSums(part: ReadonlyMap<string, PoolChest> | null): Map<string, PoolTypeSum> {
  const out = new Map<string, PoolTypeSum>()
  if (!part) return out
  for (const chest of part.values()) {
    if (!chest.opened || chest.items.length === 0) continue
    const key = poolTypeKey(chest.gadget, chest.look)
    let sum = out.get(key)
    if (!sum) {
      sum = { gadget: chest.gadget, look: chest.look, openings: 0, amounts: new Map() }
      out.set(key, sum)
    }
    sum.openings++
    for (const [item, amount] of chest.items) {
      const k = `${item}:${poolBucket(amount)}`
      const got = sum.amounts.get(k)
      if (got) {
        got[0]++
        got[1] += amount
      } else sum.amounts.set(k, [1, amount])
    }
  }
  return out
}

/** `after − before` of one scene row's chest types, added to `into`. */
function addTypeDelta(
  into: PoolDelta,
  scene: number,
  before: ReadonlyMap<string, PoolChest> | null,
  after: ReadonlyMap<string, PoolChest> | null,
): void {
  const was = typeSums(before)
  const now = typeSums(after)
  for (const key of new Set([...was.keys(), ...now.keys()])) {
    const a = was.get(key)
    const b = now.get(key)
    const { gadget: g, look: l } = (b ?? a)!
    const o = (b?.openings ?? 0) - (a?.openings ?? 0)
    const p = (b ? 1 : 0) - (a ? 1 : 0)
    if (o !== 0 || p !== 0) {
      into.types.push({ s: scene, g, l, o, p })
      if (!b) into.typeLeaves = true
    }
    const old = a?.amounts ?? new Map<string, [number, number]>()
    const fresh = b?.amounts ?? new Map<string, [number, number]>()
    for (const k of new Set([...old.keys(), ...fresh.keys()])) {
      const x = old.get(k)
      const y = fresh.get(k)
      const n = (y?.[0] ?? 0) - (x?.[0] ?? 0)
      const t = (y?.[1] ?? 0) - (x?.[1] ?? 0)
      if (n === 0 && t === 0) continue
      const at = k.indexOf(':')
      into.amounts.push({
        s: scene,
        g,
        l,
        i: Number(k.slice(0, at)),
        b: Number(k.slice(at + 1)),
        n,
        t,
      })
      if (!y) into.amountLeaves = true
    }
  }
}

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
  addTypeDelta(into, scene, before, after)
  return into
}

export const poolDeltaEmpty = (d: PoolDelta) =>
  d.chests.length === 0 && d.items.length === 0 && d.types.length === 0 && d.amounts.length === 0

// ------------------------------------------------------------------ answers

/**
 * One chest of `GET /api/map/pool/:scene`: [chest key, x, y, z, seen,
 * opened, gadget]. `gadget` (0 = not sent) was appended with the chest
 * types' figures: an answer cached before has six elements.
 */
export type PoolChestRow = [
  chest: string,
  x: number,
  y: number,
  z: number,
  seen: number,
  opened: number,
  gadget?: number,
]

/** `GET /api/map/pool/:scene`: every chest of the scene seen by at least POOL_LIST_MIN_SEEN. */
export interface MapPoolResponse {
  chests: PoolChestRow[]
}

/** One item of `GET /api/map/pool/:scene/:chest`: [pooled item, openings that had it, lowest, highest]. */
export type PoolItemRow = [item: number, n: number, lo: number, hi: number]

/**
 * `GET /api/map/pool/:scene/:chest`: the items once at least
 * POOL_ITEMS_MIN_OPENED opened it (from one opening: one player's drops).
 * All zero and no items for a chest no shared Capture saw.
 */
export interface MapPoolChestResponse {
  seen: number
  opened: number
  items: PoolItemRow[]
  /** The chest's gadget id (0 = not sent or no such chest): its type in `GET /api/map/pool/types`. Appended. */
  gadget?: number
}

/** One item of a chest type: the openings that had it and how much. */
export interface PoolTypeItem {
  /** The pooled item (POOL_ARTIFACTS, POOL_WEAPONS or the item id; 102 Adventure EXP, 202 Mora as stored). */
  item: number
  /** Openings that had it: its share is n / the type's openings. */
  n: number
  /** Its amounts summed over those openings (the mean is total / n). */
  total: number
  /**
   * How the amounts fall: [bucket, openings], ascending. A bucket is the
   * lowest amount it holds (poolBucket); poolBucketTop gives its highest.
   * Under 100 a bucket is one exact amount ("Artifacts: 1 in 51%, 2 in 48%").
   */
  amounts: [bucket: number, n: number][]
}

/**
 * One chest type's figures over every scene: what the pooled Capture
 * openings of chests of that gadget (or, in `looks`, of every gadget of that
 * look) gave. Fields may be appended (an optional converted Mora figure once
 * Capture keeps the AR 60 conversion apart), never changed.
 */
export interface PoolType {
  /** The gadget id; 0 in `looks`. */
  gadget: number
  /** chestLook: 1 Common, 2 Exquisite, 3 Precious, 4 Luxurious, 5 Remarkable. */
  look: number
  /** Openings counted (with drops): at least POOL_TYPE_MIN_OPENINGS. */
  openings: number
  /**
   * At least this many players opened them: the most any one scene had
   * (players of different scenes cannot be told apart, so this is a lower
   * bound); at least POOL_TYPE_MIN_PLAYERS.
   */
  players: number
  /** By openings that had it, most first. */
  items: PoolTypeItem[]
}

/** `GET /api/map/pool/types`: every chest type past the floor, per gadget and per look. */
export interface MapPoolTypesResponse {
  gadgets: PoolType[]
  looks: PoolType[]
}

/** A `map_pool_types` row (one scene's part of a type). */
export interface PoolTypeRow {
  scene: number
  gadget: number
  look: number
  openings: number
  players: number
}

/** A `map_pool_amounts` row summed over the scenes (GROUP BY gadget, look, item, bucket). */
export interface PoolAmountRow {
  gadget: number
  look: number
  item: number
  bucket: number
  n: number
  total: number
}

/**
 * The most items one chest type lists in the types answer (most openings
 * first): a chest gives a handful of kinds, so a longer list is one-off
 * drops that would only grow the answer. POOL_TYPE_KEPT_ITEMS are listed
 * whatever their place, inside this count.
 */
export const POOL_TYPE_MAX_ITEMS = 24
/** Listed in a type's items always: artifacts, weapons, Mora (202), Primogems (201), Adventure EXP (102). */
export const POOL_TYPE_KEPT_ITEMS: ReadonlySet<number> = new Set([
  POOL_ARTIFACTS,
  POOL_WEAPONS,
  202,
  201,
  102,
])
/**
 * The most amount buckets one item of a type lists (commonest first, then
 * the smaller bucket). The rest stay counted in the item's `n` and `total`
 * only, so its share and mean stay right; the card reads `n` minus the
 * listed buckets as part of its folded "other" segment.
 */
export const POOL_TYPE_MAX_BUCKETS = 40

/** What the caps above left out of one types answer (the route logs it). */
export interface PoolTypesCut {
  /** Items left out (summed over every listed type). */
  items: number
  /** Buckets left out (summed over every listed item). */
  buckets: number
}

/**
 * The types answer from the stored rows: per gadget (gadget 0 only in the
 * looks) and per look, openings summed, players the most of one scene's row,
 * only types past both floors.
 *
 * Complementary suppression: a look's openings outside its listed gadgets
 * (gadgets under the floor, gadget 0) could be read as the look's figure
 * minus the listed gadgets'. When that rest has openings and does not
 * itself pass both floors (players by the same lower-bound rule), the look
 * lists none of its gadgets: the look's figure alone.
 *
 * Capped by POOL_TYPE_MAX_ITEMS and POOL_TYPE_MAX_BUCKETS; `onCut` hears
 * what was left out, when anything was.
 */
export function poolTypesAnswer(
  types: readonly PoolTypeRow[],
  amounts: readonly PoolAmountRow[],
  onCut?: (cut: PoolTypesCut) => void,
): MapPoolTypesResponse {
  interface Acc {
    gadget: number
    look: number
    openings: number
    players: number
    items: Map<number, PoolTypeItem>
  }
  const gadgets = new Map<string, Acc>()
  const looks = new Map<string, Acc>()
  const acc = (map: Map<string, Acc>, key: string, gadget: number, look: number) => {
    let a = map.get(key)
    if (!a) {
      a = { gadget, look, openings: 0, players: 0, items: new Map() }
      map.set(key, a)
    }
    return a
  }
  for (const row of types) {
    if (row.openings <= 0) continue
    const targets = [acc(looks, String(row.look), 0, row.look)]
    if (row.gadget !== 0) {
      targets.push(acc(gadgets, poolTypeKey(row.gadget, row.look), row.gadget, row.look))
    }
    for (const a of targets) {
      a.openings += row.openings
      a.players = Math.max(a.players, row.players)
    }
  }
  for (const row of amounts) {
    if (row.n <= 0) continue
    const targets = [looks.get(String(row.look))]
    if (row.gadget !== 0) targets.push(gadgets.get(poolTypeKey(row.gadget, row.look)))
    for (const a of targets) {
      if (!a) continue
      let item = a.items.get(row.item)
      if (!item) {
        item = { item: row.item, n: 0, total: 0, amounts: [] }
        a.items.set(row.item, item)
      }
      item.n += row.n
      item.total += row.total
      const at = item.amounts.find((b) => b[0] === row.bucket)
      if (at) at[1] += row.n
      else item.amounts.push([row.bucket, row.n])
    }
  }
  const passes = (openings: number, players: number) =>
    openings >= POOL_TYPE_MIN_OPENINGS && players >= POOL_TYPE_MIN_PLAYERS
  const shown = (a: Acc) => passes(a.openings, a.players)
  // Each look's rest: its rows outside the gadgets that pass.
  const rest = new Map<number, { openings: number; players: number }>()
  for (const row of types) {
    if (row.openings <= 0) continue
    const g = row.gadget !== 0 ? gadgets.get(poolTypeKey(row.gadget, row.look)) : undefined
    if (g && shown(g)) continue
    const r = rest.get(row.look) ?? { openings: 0, players: 0 }
    r.openings += row.openings
    r.players = Math.max(r.players, row.players)
    rest.set(row.look, r)
  }
  const hiddenLooks = new Set(
    [...rest]
      .filter(([, r]) => r.openings > 0 && !passes(r.openings, r.players))
      .map(([look]) => look),
  )
  const cut: PoolTypesCut = { items: 0, buckets: 0 }
  const listItems = (a: Acc): PoolTypeItem[] => {
    const ranked = [...a.items.values()].sort((x, y) => y.n - x.n || x.item - y.item)
    const kept = ranked.filter((item) => POOL_TYPE_KEPT_ITEMS.has(item.item))
    const room = Math.max(0, POOL_TYPE_MAX_ITEMS - kept.length)
    const others = ranked.filter((item) => !POOL_TYPE_KEPT_ITEMS.has(item.item))
    cut.items += Math.max(0, others.length - room)
    const keep = new Set([...kept, ...others.slice(0, room)])
    return ranked
      .filter((item) => keep.has(item))
      .map((item) => {
        const buckets = [...item.amounts].sort((x, y) => y[1] - x[1] || x[0] - y[0])
        cut.buckets += Math.max(0, buckets.length - POOL_TYPE_MAX_BUCKETS)
        return {
          ...item,
          amounts: buckets.slice(0, POOL_TYPE_MAX_BUCKETS).sort((x, y) => x[0] - y[0]),
        }
      })
  }
  const out = (list: Iterable<Acc>): PoolType[] =>
    [...list]
      .filter(shown)
      .sort((a, b) => a.look - b.look || a.gadget - b.gadget)
      .map((a) => ({
        gadget: a.gadget,
        look: a.look,
        openings: a.openings,
        players: a.players,
        items: listItems(a),
      }))
  const answer = {
    gadgets: out([...gadgets.values()].filter((a) => !hiddenLooks.has(a.look))),
    looks: out(looks.values()),
  }
  if (onCut && (cut.items > 0 || cut.buckets > 0)) onCut(cut)
  return answer
}

/** A chest key as the routes take it (`group:config`). */
export const POOL_CHEST_KEY = /^[1-9]\d{0,9}:[1-9]\d{0,9}$/
