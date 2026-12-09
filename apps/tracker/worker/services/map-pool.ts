/**
 * The chests' shared figures in gdt-map (`map_pool_chests`, `map_pool_items`
 * per chest; `map_pool_types`, `map_pool_amounts` per chest type and scene;
 * `@gdt/shared` map-pool.ts; README "Map marks and chests"): totals over
 * every `map_chests` row whose owner shares (user setting `mapShare`).
 *
 * Counting is a set difference, never an event. Wherever a `map_chests`
 * row is written or deleted, `before` = the old row's part when it was
 * pooled (`pooled` = 1), `after` = the new row's part when the owner shares,
 * and `after − before` goes to the pool IN THE SAME BATCH as the row's own
 * write, with `pooled` set to match: the pool always equals the sum over the
 * pooled rows. The deltas are ONE statement per table (json_each), the head
 * of the batch; the rows whose counts fell to 0 go in one DELETE per table
 * at its end, only when something left.
 *
 * The chests statement also guards the batch: when a row it was computed
 * from is no longer what was read (another write came first), it inserts a
 * row without a key, which fails the statement, and D1 rolls the whole batch
 * back (a batch is one transaction): nothing is counted, nothing written,
 * and the caller reads again (`isPoolConflict`).
 */

import {
  addPoolDelta,
  decodeChestStore,
  emptyPoolDelta,
  poolDeltaEmpty,
  sceneContribution,
  type ChestRecord,
  type PoolChest,
  type PoolDelta,
} from '@gdt/shared'
import { blobBytes } from '../lib/blob-bytes'

/** The owner's switch for an account (?1): 1 shares (the default), 0 not; no row: the account is gone. */
export const OWNER_SHARES_SQL = `SELECT COALESCE(json_extract(u.settings, '$.mapShare'), 1) AS share
  FROM genshin_accounts AS a JOIN users AS u ON u.id = a.user_id WHERE a.id = ?1`

/**
 * Whether the account's owner shares (gdt), or null when it cannot be read
 * (gdt failing): the caller then keeps each row's `pooled` as it is. An
 * account gdt no longer has shares nothing.
 */
export async function ownerShares(main: D1Database, accountId: number): Promise<boolean | null> {
  try {
    const row = await main.prepare(OWNER_SHARES_SQL).bind(accountId).first<{ share: number }>()
    return row ? Number(row.share) === 1 : false
  } catch (error) {
    console.warn('pool_share_failed', JSON.stringify({ accountId }), String(error))
    return null
  }
}

/** A row's part from its records (null: adds nothing). */
export function partOf(
  scene: number,
  records: readonly ChestRecord[] | null,
): Map<string, PoolChest> | null {
  if (!records) return null
  const part = sceneContribution(scene, records)
  return part.size ? part : null
}

/** A row's part from its bytes; `undefined` when they cannot be read. */
export function partOfBytes(
  scene: number,
  data: Uint8Array,
): Map<string, PoolChest> | null | undefined {
  const records = decodeChestStore(data)
  if (records === null) return undefined
  return partOf(scene, records)
}

/** What a row was when its change was computed: the batch is guarded on it. */
export interface RowGuard {
  scene: number
  /** The bytes read; null: there was no row. */
  before: Uint8Array | null
  /** Its `pooled` as read (ignored when there was no row). */
  pooled: number
}

const MISSING_KEY = 'NOT NULL constraint failed: map_pool_chests'

/** Whether a batch failed on the pool's guard (a row changed meanwhile): read again. */
export function isPoolConflict(error: unknown): boolean {
  for (let e: unknown = error; e; e = (e as { cause?: unknown }).cause) {
    const message = e instanceof Error ? e.message : String(e)
    if (message.includes(MISSING_KEY)) return true
  }
  return false
}

/** The batch's pool statements: `head` before the rows' writes, `tail` after them. */
export interface PoolStatements {
  head: D1PreparedStatement[]
  tail: D1PreparedStatement[]
}

const NONE: PoolStatements = { head: [], tail: [] }

/**
 * JSON characters one `json_each` statement binds at most: a bigger
 * difference (a row of thousands of openings leaving) is cut into pieces of
 * this size, one statement each, all in the same batch (still atomic). One
 * bound value past a few MB fails with SQLITE_TOOBIG.
 */
export const POOL_PIECE_BYTES = 400_000

/** `rows` as JSON arrays of at most `max` characters each; at least one (`[]` for none). */
export function jsonPieces(rows: readonly unknown[][], max = POOL_PIECE_BYTES): string[] {
  const pieces: string[] = []
  let current: string[] = []
  let size = 2
  for (const row of rows) {
    const text = JSON.stringify(row)
    if (current.length && size + text.length + 1 > max) {
      pieces.push(`[${current.join(',')}]`)
      current = []
      size = 2
    }
    current.push(text)
    size += text.length + 1
  }
  if (current.length || pieces.length === 0) pieces.push(`[${current.join(',')}]`)
  return pieces
}

/**
 * `delta` (one or several rows of `accountId`) as statements, guarded on
 * `guards`. Nothing when the delta is empty (the rows' writes then carry
 * only `pooled`, and their own guard on it). Counts as one statement per pool
 * table with a difference (the chests one always: it carries the guard),
 * plus one DELETE per table only when a chest's, an item's, a type's or an
 * amount bucket's part left; more only when a table's difference is past POOL_PIECE_BYTES (one
 * statement per piece). The first chests statement carries the guard.
 */
export function poolStatements(
  map: D1Database,
  accountId: number,
  guards: readonly RowGuard[],
  delta: PoolDelta,
): PoolStatements {
  if (poolDeltaEmpty(delta)) return NONE
  const blobs: Uint8Array[] = []
  const checks = guards.map((g) => {
    const scene = Math.trunc(g.scene)
    if (!g.before) {
      return `NOT EXISTS (SELECT 1 FROM map_chests WHERE account_id = ?2 AND scene = ${scene})`
    }
    blobs.push(g.before)
    return `EXISTS (SELECT 1 FROM map_chests WHERE account_id = ?2 AND scene = ${scene}
      AND pooled = ${g.pooled ? 1 : 0} AND data = ?${blobs.length + 2})`
  })
  const guard = checks.length ? checks.join(' AND ') : 'true'
  const chestPieces = jsonPieces(
    delta.chests.map((d) => [d.s, d.c, d.x, d.y, d.z, d.g, d.seen, d.opened]),
  )
  const head: D1PreparedStatement[] = [
    map
      .prepare(
        `INSERT INTO map_pool_chests (scene, chest, x, y, z, gadget, seen, opened)
         SELECT j.value ->> 0, j.value ->> 1, j.value ->> 2, j.value ->> 3, j.value ->> 4,
                j.value ->> 5, j.value ->> 6, j.value ->> 7
           FROM json_each(?1) AS j WHERE true
         UNION ALL
         SELECT NULL, NULL, NULL, NULL, NULL, NULL, 0, 0 WHERE NOT (${guard})
         ON CONFLICT (scene, chest) DO UPDATE SET seen = seen + excluded.seen,
           opened = opened + excluded.opened`,
      )
      .bind(chestPieces[0]!, accountId, ...blobs),
  ]
  for (const piece of chestPieces.slice(1)) head.push(chestsUpsert(map, piece))
  if (delta.items.length) {
    const rows = delta.items.map((d) => [d.s, d.c, d.i, d.n, d.t, d.lo, d.hi])
    for (const piece of jsonPieces(rows)) {
      head.push(
        map
          .prepare(
            `INSERT INTO map_pool_items (scene, chest, item, n, total, lo, hi)
             SELECT j.value ->> 0, j.value ->> 1, j.value ->> 2, j.value ->> 3, j.value ->> 4,
                    j.value ->> 5, j.value ->> 6
               FROM json_each(?1) AS j WHERE true
             ON CONFLICT (scene, chest, item) DO UPDATE SET n = n + excluded.n,
               total = total + excluded.total, lo = min(lo, excluded.lo), hi = max(hi, excluded.hi)`,
          )
          .bind(piece),
      )
    }
  }
  if (delta.types.length) {
    const rows = delta.types.map((d) => [d.s, d.g, d.l, d.o, d.p])
    for (const piece of jsonPieces(rows)) {
      head.push(
        map
          .prepare(
            `INSERT INTO map_pool_types (scene, gadget, look, openings, players)
             SELECT j.value ->> 0, j.value ->> 1, j.value ->> 2, j.value ->> 3, j.value ->> 4
               FROM json_each(?1) AS j WHERE true
             ON CONFLICT (scene, gadget, look) DO UPDATE SET openings = openings + excluded.openings,
               players = players + excluded.players`,
          )
          .bind(piece),
      )
    }
  }
  if (delta.amounts.length) {
    const rows = delta.amounts.map((d) => [d.s, d.g, d.l, d.i, d.b, d.n, d.t])
    for (const piece of jsonPieces(rows)) {
      head.push(
        map
          .prepare(
            `INSERT INTO map_pool_amounts (scene, gadget, look, item, bucket, n, total)
             SELECT j.value ->> 0, j.value ->> 1, j.value ->> 2, j.value ->> 3, j.value ->> 4,
                    j.value ->> 5, j.value ->> 6
               FROM json_each(?1) AS j WHERE true
             ON CONFLICT (scene, gadget, look, item, bucket) DO UPDATE SET n = n + excluded.n,
               total = total + excluded.total`,
          )
          .bind(piece),
      )
    }
  }
  const tail: D1PreparedStatement[] = []
  if (delta.typeLeaves) {
    const keys = delta.types.filter((d) => d.p < 0).map((d) => [d.s, d.g, d.l])
    for (const piece of jsonPieces(keys)) {
      tail.push(
        map
          .prepare(
            `DELETE FROM map_pool_types WHERE openings <= 0 AND (scene, gadget, look) IN
               (SELECT j.value ->> 0, j.value ->> 1, j.value ->> 2 FROM json_each(?1) AS j)`,
          )
          .bind(piece),
      )
    }
  }
  if (delta.amountLeaves) {
    const keys = delta.amounts.filter((d) => d.n < 0).map((d) => [d.s, d.g, d.l, d.i, d.b])
    for (const piece of jsonPieces(keys)) {
      tail.push(
        map
          .prepare(
            `DELETE FROM map_pool_amounts WHERE n <= 0 AND (scene, gadget, look, item, bucket) IN
               (SELECT j.value ->> 0, j.value ->> 1, j.value ->> 2, j.value ->> 3, j.value ->> 4
                  FROM json_each(?1) AS j)`,
          )
          .bind(piece),
      )
    }
  }
  if (delta.itemLeaves) {
    const keys = delta.items.filter((d) => d.n < 0).map((d) => [d.s, d.c, d.i])
    for (const piece of jsonPieces(keys)) {
      tail.push(
        map
          .prepare(
            `DELETE FROM map_pool_items WHERE n <= 0 AND (scene, chest, item) IN
               (SELECT j.value ->> 0, j.value ->> 1, j.value ->> 2 FROM json_each(?1) AS j)`,
          )
          .bind(piece),
      )
    }
  }
  if (delta.chestLeaves) {
    const keys = delta.chests.filter((d) => d.seen < 0).map((d) => [d.s, d.c])
    for (const piece of jsonPieces(keys)) {
      tail.push(
        map
          .prepare(
            `DELETE FROM map_pool_chests WHERE seen <= 0 AND opened <= 0 AND (scene, chest) IN
               (SELECT j.value ->> 0, j.value ->> 1 FROM json_each(?1) AS j)`,
          )
          .bind(piece),
      )
    }
  }
  return { head, tail }
}

/** One more piece of a chests difference (the first piece's statement carries the guard). */
const chestsUpsert = (map: D1Database, piece: string) =>
  map
    .prepare(
      `INSERT INTO map_pool_chests (scene, chest, x, y, z, gadget, seen, opened)
       SELECT j.value ->> 0, j.value ->> 1, j.value ->> 2, j.value ->> 3, j.value ->> 4,
              j.value ->> 5, j.value ->> 6, j.value ->> 7
         FROM json_each(?1) AS j WHERE true
       ON CONFLICT (scene, chest) DO UPDATE SET seen = seen + excluded.seen,
         opened = opened + excluded.opened`,
    )
    .bind(piece)

// ------------------------------------------------------------------ deletes

/** Rounds a delete or a switch makes before leaving the rest to a later run. */
const TRIES = 3

/**
 * Deletes every `map_chests` row of these accounts. One batch deletes the
 * unpooled rows (and runs `first`, the caller's own deletes) and reads the
 * pooled ones; then the pooled rows go one at a time, each in its own batch
 * taking its part out of the pool (guarded: when a row changed meanwhile the
 * batch is rolled back and the rows read again). A row whose batch fails
 * otherwise is logged and left (the others still go; the nightly orphan
 * sweep tries it again). A pooled row that cannot be read is deleted without
 * its part (logged: a Worker pools only rows it reads). What a merge wrote
 * meanwhile is tried again a few times; anything still left stays for the
 * sweep. One round trip when no row is pooled. Answers the bytes deleted.
 */
export async function deleteChestRows(
  map: D1Database,
  accountIds: number[],
  first: D1PreparedStatement[] = [],
): Promise<number> {
  if (accountIds.length === 0) return 0
  const ids = JSON.stringify(accountIds)
  let freed = 0
  let extra = first
  for (let attempt = 0; attempt < TRIES; attempt++) {
    const results = await map.batch<Record<string, unknown>>([
      ...extra,
      map
        .prepare(
          `DELETE FROM map_chests WHERE account_id IN (SELECT value FROM json_each(?1)) AND pooled = 0
           RETURNING length(data) AS size`,
        )
        .bind(ids),
      map
        .prepare(
          `SELECT account_id, scene, data FROM map_chests
            WHERE account_id IN (SELECT value FROM json_each(?1)) AND pooled = 1`,
        )
        .bind(ids),
    ])
    const gone = results[extra.length]!.results as { size: number }[]
    freed += gone.reduce((sum, row) => sum + Number(row.size), 0)
    extra = []
    const pooled = results[results.length - 1]!.results
    if (pooled.length === 0) return freed
    let lost = false
    for (const row of pooled) {
      const accountId = Number(row.account_id)
      try {
        const done = await deletePooled(map, accountId, Number(row.scene), blobBytes(row.data))
        if (done === null) lost = true
        else freed += done
      } catch (error) {
        // This row stays (the sweep tries it again); the others still go.
        console.warn('pool_delete_failed', JSON.stringify({ accountId }), String(error))
      }
    }
    // Every pooled row went: rows a merge wrote meanwhile are the next delete's (or the sweep's).
    if (!lost) return freed
  }
  return freed
}

/** One pooled row deleted with its part out of the pool, in one guarded batch (null when it lost). */
async function deletePooled(
  map: D1Database,
  accountId: number,
  scene: number,
  data: Uint8Array,
): Promise<number | null> {
  const part = partOfBytes(scene, data)
  if (part === undefined) console.warn('pool_unreadable', JSON.stringify({ accountId }))
  const delta = addPoolDelta(emptyPoolDelta(), scene, part ?? null, null)
  const pool = poolStatements(map, accountId, [{ scene, before: data, pooled: 1 }], delta)
  try {
    const results = await map.batch<{ size: number }>([
      ...pool.head,
      map
        .prepare(
          `DELETE FROM map_chests WHERE account_id = ?1 AND scene = ?2 AND data = ?3 AND pooled = 1
           RETURNING length(data) AS size`,
        )
        .bind(accountId, scene, data),
      ...pool.tail,
    ])
    // A row without a part to take out has no guard: its delete alone tells.
    const gone = results[pool.head.length]?.results ?? []
    if (!gone.length) return null
    return Number(gone[0]?.size ?? 0)
  } catch (error) {
    if (isPoolConflict(error)) return null
    throw error
  }
}

// ------------------------------------------------------------------ the switch

/**
 * One row brought to `want` (1: pooled, 0: not): its part added or taken
 * out and `pooled` set, in one guarded batch; read again when another write
 * came first (a few times). A row that cannot be read is left as it is.
 * The switch and `admin:pool` (scripts/pool.ts) both use it.
 */
export async function reconcileRow(
  map: D1Database,
  accountId: number,
  scene: number,
  want: 0 | 1,
): Promise<'changed' | 'same' | 'unreadable' | 'busy'> {
  for (let attempt = 0; attempt < TRIES; attempt++) {
    const row = await map
      .prepare('SELECT data, pooled FROM map_chests WHERE account_id = ?1 AND scene = ?2')
      .bind(accountId, scene)
      .first<{ data: unknown; pooled: number }>()
    if (!row || Number(row.pooled) === want) return 'same'
    const data = blobBytes(row.data)
    const part = partOfBytes(scene, data)
    if (part === undefined) {
      console.warn('pool_unreadable', JSON.stringify({ accountId }))
      return 'unreadable'
    }
    const delta = addPoolDelta(
      emptyPoolDelta(),
      scene,
      row.pooled ? part : null,
      want ? part : null,
    )
    const pool = poolStatements(
      map,
      accountId,
      [{ scene, before: data, pooled: row.pooled }],
      delta,
    )
    try {
      const results = await map.batch([
        ...pool.head,
        map
          .prepare(
            `UPDATE map_chests SET pooled = ?4
              WHERE account_id = ?1 AND scene = ?2 AND data = ?3 AND pooled = ?5`,
          )
          .bind(accountId, scene, data, want, row.pooled),
        ...pool.tail,
      ])
      if ((results[pool.head.length]?.meta.changes ?? 0) > 0) return 'changed'
    } catch (error) {
      if (!isPoolConflict(error)) throw error
    }
  }
  console.warn('pool_row_busy', JSON.stringify({ accountId }))
  return 'busy'
}

/**
 * The user's switch applied to every chest row of the accounts they own (a
 * shared account follows its owner): each row whose `pooled` differs is
 * brought to it in its own atomic batch, row by row. The switch is read
 * again at the end and the work repeated when it moved meanwhile (a quick
 * off and on). A failure leaves `pooled` true to what was applied: the
 * next upload of that row, or the next turn of the switch, finishes it.
 * Runs after the settings' answer (waitUntil).
 */
export async function reconcileUserPool(
  main: D1Database,
  map: D1Database,
  userId: number,
): Promise<void> {
  const read = async () => {
    const [user, accounts] = await main.batch<Record<string, unknown>>([
      main
        .prepare(
          `SELECT COALESCE(json_extract(settings, '$.mapShare'), 1) AS share FROM users WHERE id = ?1`,
        )
        .bind(userId),
      main.prepare('SELECT id FROM genshin_accounts WHERE user_id = ?1').bind(userId),
    ])
    const row = user!.results[0]
    return {
      want: (row && Number(row.share) === 1 ? 1 : 0) as 0 | 1,
      ids: accounts!.results.map((r) => Number(r.id)),
    }
  }
  let state = await read()
  for (let round = 0; round < TRIES; round++) {
    if (state.ids.length) {
      const { results } = await map
        .prepare(
          `SELECT account_id, scene FROM map_chests
            WHERE account_id IN (SELECT value FROM json_each(?1)) AND pooled != ?2`,
        )
        .bind(JSON.stringify(state.ids), state.want)
        .all<{ account_id: number; scene: number }>()
      for (const row of results) {
        const accountId = Number(row.account_id)
        try {
          await reconcileRow(map, accountId, Number(row.scene), state.want)
        } catch (error) {
          // This row keeps its `pooled` (true to what was applied); the others still go.
          console.warn('pool_switch_row_failed', JSON.stringify({ accountId }), String(error))
        }
      }
    }
    const now = await read()
    if (now.want === state.want) return
    state = now
  }
}

// ------------------------------------------------------------------ reads

/** The scene's chests seen by at least `min` players (GET /api/map/pool/:scene). */
export const POOL_LIST_SQL = `SELECT chest, x, y, z, seen, opened, gadget FROM map_pool_chests
  WHERE scene = ?1 AND seen >= ?2 ORDER BY chest`

/** One chest's figures and items (GET /api/map/pool/:scene/:chest). */
export const POOL_CHEST_SQL =
  'SELECT seen, opened, gadget FROM map_pool_chests WHERE scene = ?1 AND chest = ?2'
export const POOL_ITEMS_SQL = `SELECT item, n, lo, hi FROM map_pool_items
  WHERE scene = ?1 AND chest = ?2 AND n > 0 ORDER BY n DESC, item`

/** Every scene's part of every chest type (GET /api/map/pool/types; one row per scene and type). */
export const POOL_TYPES_SQL =
  'SELECT scene, gadget, look, openings, players FROM map_pool_types WHERE openings > 0'
/** The chest types' amount buckets summed over the scenes. */
export const POOL_AMOUNTS_SQL = `SELECT gadget, look, item, bucket, sum(n) AS n, sum(total) AS total
  FROM map_pool_amounts GROUP BY gadget, look, item, bucket HAVING sum(n) > 0`
