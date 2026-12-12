/**
 * The shared object list in gdt-map (`map_pool_objects`, from 1.21.20;
 * `@gdt/shared` map-objects.ts `objectContribution`; README "Map marks and
 * chests"): per scene and object, how many `map_objects` rows whose owner
 * shares (user setting `mapShare`, the chests' switch) saw it. Objects seen
 * by POOL_OBJECT_MIN_ACCOUNTS accounts become map pins for everyone.
 *
 * Counted like the chests' figures (services/map-pool.ts): a set
 * difference, never an event. Wherever a `map_objects` row is written or
 * deleted, `before` = the old row's part when it was pooled (`pooled` = 1),
 * `after` = the new row's part when the owner shares, and `after − before`
 * goes to the list IN THE SAME BATCH as the row's own write, with `pooled`
 * set to match: the list always equals the sum over the pooled rows. The
 * batch's first statement is the row guard of services/map-objects.ts (each
 * row's bytes AND `pooled` as read): a row changed meanwhile rolls the whole
 * batch back and the caller reads again.
 *
 * A Worker older than 1.21.20 writes and deletes `map_objects` rows without
 * this list (and leaves `pooled` as it was): after a rollback to one, run
 * `admin:pool --rebuild` (scripts/pool.ts).
 */

import {
  addObjectDelta,
  decodeObjectStore,
  objectContribution,
  type ObjectRecord,
  type PoolObject,
  type PoolObjectDelta,
} from '@gdt/shared'
import { blobBytes } from '../lib/blob-bytes'
import { jsonPieces } from './map-pool'

const GUARD_FAILED = 'NOT NULL constraint failed: map_objects'

/** Whether a batch failed on the object rows' guard (a row changed meanwhile): read again. */
export function isObjectGuardConflict(error: unknown): boolean {
  for (let e: unknown = error; e; e = (e as { cause?: unknown }).cause) {
    const message = e instanceof Error ? e.message : String(e)
    if (message.includes(GUARD_FAILED)) return true
  }
  return false
}

/** What a row was when its change was computed: the batch is guarded on it. */
export interface ObjectRowGuard {
  scene: number
  /** The bytes read; null: there was no row. */
  before: Uint8Array | null
  /** Its `pooled` as read (ignored when there was no row). */
  pooled: number
}

/**
 * The guard, a batch's first statement: when a row is no longer what was
 * read (bytes or `pooled`), it inserts a `map_objects` row without an
 * account, which fails the statement, and D1 rolls the whole batch back.
 */
export function objectGuardStatement(
  map: D1Database,
  accountId: number,
  guards: readonly ObjectRowGuard[],
): D1PreparedStatement {
  const blobs: Uint8Array[] = []
  const checks = guards.map((g) => {
    const scene = Math.trunc(g.scene)
    if (!g.before) {
      return `NOT EXISTS (SELECT 1 FROM map_objects WHERE account_id = ?1 AND scene = ${scene})`
    }
    blobs.push(g.before)
    return `EXISTS (SELECT 1 FROM map_objects WHERE account_id = ?1 AND scene = ${scene}
      AND pooled = ${g.pooled ? 1 : 0} AND data = ?${blobs.length + 1})`
  })
  return map
    .prepare(
      `INSERT INTO map_objects (account_id, scene, data, count, last_key, updated_at)
       SELECT NULL, 0, x'', 0, '', 0 WHERE NOT (${checks.length ? checks.join(' AND ') : 'true'})`,
    )
    .bind(accountId, ...blobs)
}

/** A row's part from its records (null: adds nothing). */
export function objectPartOf(
  scene: number,
  records: readonly ObjectRecord[] | null,
): Map<string, PoolObject> | null {
  const part = objectContribution(scene, records)
  return part.size ? part : null
}

/** The list's statements for `delta`: `head` before the rows' writes, `tail` (the rows that fell to 0) after. */
export function objectPoolStatements(
  map: D1Database,
  delta: readonly PoolObjectDelta[],
): { head: D1PreparedStatement[]; tail: D1PreparedStatement[] } {
  if (!delta.length) return { head: [], tail: [] }
  const rows = delta.map((d) => [d.s, d.k, d.f, d.g, d.x, d.y, d.z, d.seen])
  const head = jsonPieces(rows).map((piece) =>
    map
      .prepare(
        `INSERT INTO map_pool_objects (scene, object, family, gadget, x, y, z, seen)
         SELECT j.value ->> 0, j.value ->> 1, j.value ->> 2, j.value ->> 3, j.value ->> 4,
                j.value ->> 5, j.value ->> 6, j.value ->> 7
           FROM json_each(?1) AS j WHERE true
         ON CONFLICT (scene, object) DO UPDATE SET seen = seen + excluded.seen`,
      )
      .bind(piece),
  )
  const leaving = delta.filter((d) => d.seen < 0).map((d) => [d.s, d.k])
  const tail = leaving.length
    ? jsonPieces(leaving).map((piece) =>
        map
          .prepare(
            `DELETE FROM map_pool_objects WHERE seen <= 0 AND (scene, object) IN
               (SELECT j.value ->> 0, j.value ->> 1 FROM json_each(?1) AS j)`,
          )
          .bind(piece),
      )
    : []
  return { head, tail }
}

/** The difference of one row going from `before` (when `wasPooled`) to `after` (when `nowPooled`). */
export function rowObjectDelta(
  into: PoolObjectDelta[],
  scene: number,
  before: readonly ObjectRecord[] | null,
  wasPooled: boolean,
  after: readonly ObjectRecord[] | null,
  nowPooled: boolean,
): PoolObjectDelta[] {
  return addObjectDelta(
    into,
    scene,
    wasPooled ? objectPartOf(scene, before) : null,
    nowPooled ? objectPartOf(scene, after) : null,
  )
}

// ------------------------------------------------------------------ deletes

const TRIES = 3

/**
 * Deletes every `map_objects` row of these accounts, the pooled ones with
 * their part taken out of the list (each in its own guarded batch; a row
 * changed meanwhile is read again, a few times; anything left stays for the
 * nightly sweep). `first`: the caller's own statements, run in the first
 * batch. A pooled row that cannot be read is deleted without its part
 * (logged: a Worker pools only rows it reads).
 */
export async function deleteObjectRows(
  map: D1Database,
  accountIds: number[],
  first: D1PreparedStatement[] = [],
): Promise<void> {
  if (accountIds.length === 0) return
  const ids = JSON.stringify(accountIds)
  let extra = first
  for (let attempt = 0; attempt < TRIES; attempt++) {
    const results = await map.batch<Record<string, unknown>>([
      ...extra,
      map
        .prepare(
          'DELETE FROM map_objects WHERE account_id IN (SELECT value FROM json_each(?1)) AND pooled = 0',
        )
        .bind(ids),
      map
        .prepare(
          `SELECT account_id, scene, data FROM map_objects
            WHERE account_id IN (SELECT value FROM json_each(?1)) AND pooled = 1`,
        )
        .bind(ids),
    ])
    extra = []
    const pooled = results[results.length - 1]!.results
    if (pooled.length === 0) return
    let lost = false
    for (const row of pooled) {
      const accountId = Number(row.account_id)
      try {
        if (!(await deletePooledObjects(map, accountId, Number(row.scene), blobBytes(row.data)))) {
          lost = true
        }
      } catch (error) {
        // This row stays (the sweep tries it again); the others still go.
        console.warn('object_pool_delete_failed', JSON.stringify({ accountId }), String(error))
      }
    }
    if (!lost) return
  }
}

/** One pooled row deleted with its part out of the list, in one guarded batch (false when it lost). */
async function deletePooledObjects(
  map: D1Database,
  accountId: number,
  scene: number,
  data: Uint8Array,
): Promise<boolean> {
  const records = decodeObjectStore(data)
  if (records === null) console.warn('object_pool_unreadable', JSON.stringify({ accountId }))
  const delta = rowObjectDelta([], scene, records, true, null, false)
  const pool = objectPoolStatements(map, delta)
  try {
    await map.batch([
      objectGuardStatement(map, accountId, [{ scene, before: data, pooled: 1 }]),
      ...pool.head,
      map
        .prepare('DELETE FROM map_objects WHERE account_id = ?1 AND scene = ?2')
        .bind(accountId, scene),
      ...pool.tail,
    ])
    return true
  } catch (error) {
    if (isObjectGuardConflict(error)) return false
    throw error
  }
}

// ------------------------------------------------------------------ the switch

/**
 * One row brought to `want` (1: pooled, 0: not): its part added or taken
 * out and `pooled` set, in one guarded batch; read again when another write
 * came first (a few times). A row that cannot be read is left as it is. The
 * switch and `admin:pool` both use it.
 */
export async function reconcileObjectRow(
  map: D1Database,
  accountId: number,
  scene: number,
  want: 0 | 1,
): Promise<'changed' | 'same' | 'unreadable' | 'busy'> {
  for (let attempt = 0; attempt < TRIES; attempt++) {
    const row = await map
      .prepare('SELECT data, pooled FROM map_objects WHERE account_id = ?1 AND scene = ?2')
      .bind(accountId, scene)
      .first<{ data: unknown; pooled: number }>()
    if (!row || Number(row.pooled) === want) return 'same'
    const data = blobBytes(row.data)
    const records = decodeObjectStore(data)
    if (records === null) {
      console.warn('object_pool_unreadable', JSON.stringify({ accountId }))
      return 'unreadable'
    }
    const was = Number(row.pooled) === 1
    const delta = rowObjectDelta([], scene, records, was, records, want === 1)
    const pool = objectPoolStatements(map, delta)
    try {
      await map.batch([
        objectGuardStatement(map, accountId, [{ scene, before: data, pooled: was ? 1 : 0 }]),
        ...pool.head,
        map
          .prepare('UPDATE map_objects SET pooled = ?3 WHERE account_id = ?1 AND scene = ?2')
          .bind(accountId, scene, want),
        ...pool.tail,
      ])
      return 'changed'
    } catch (error) {
      if (!isObjectGuardConflict(error)) throw error
    }
  }
  console.warn('object_pool_row_busy', JSON.stringify({ accountId }))
  return 'busy'
}

/**
 * The user's switch applied to every object row of the accounts they own (a
 * shared account follows its owner), like the chests' reconcileUserPool:
 * row by row, the switch read again at the end and the work repeated when it
 * moved meanwhile.
 */
export async function reconcileUserObjects(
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
          `SELECT account_id, scene FROM map_objects
            WHERE account_id IN (SELECT value FROM json_each(?1)) AND pooled != ?2`,
        )
        .bind(JSON.stringify(state.ids), state.want)
        .all<{ account_id: number; scene: number }>()
      for (const row of results) {
        const accountId = Number(row.account_id)
        try {
          await reconcileObjectRow(map, accountId, Number(row.scene), state.want)
        } catch (error) {
          console.warn('object_pool_switch_failed', JSON.stringify({ accountId }), String(error))
        }
      }
    }
    const now = await read()
    if (now.want === state.want) return
    state = now
  }
}

// ------------------------------------------------------------------ reads

/** The scene's objects seen by at least `min` accounts (GET /api/map/objects/:scene). */
export const POOL_OBJECTS_SQL = `SELECT object, family, x, y, z FROM map_pool_objects
  WHERE scene = ?1 AND seen >= ?2 ORDER BY object`
