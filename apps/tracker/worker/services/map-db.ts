/**
 * The `gdt-map` database (binding MAP_DB, schema db/map-schema.ts;
 * docs/plans/database-growth.md): the map's found marks, Capture's chests and
 * world objects, the players' reports on points (by user id and the account
 * the map showed)
 * and the import id table. It has no foreign keys into `gdt`, so:
 * - every path that deletes accounts deletes their rows here by hand, after
 *   the main delete (an account delete, a user delete, staff deletes);
 * - the nightly maintenance sweeps rows whose account `gdt` no longer has
 *   (a delete whose second step failed), a bounded number per run.
 * A site without the binding (an old self-host config) has no map storage:
 * the map routes answer 503 `map_unavailable`, an upload's chests are not
 * merged, and nothing else changes (as a missing LIVE_DB turns live sync off).
 */

import { UPLOAD_SUPPORT, type UploadSupport } from '@gdt/shared'
import { ApiError } from '../lib/http'
import { listenerStatement } from './live'
import { deleteObjectRows } from './map-object-pool'
import { deleteChestRows } from './map-pool'

/** The `gdt-map` database, or null where it is not bound. */
export function mapDb(env: Env): D1Database | null {
  return (env as { MAP_DB?: D1Database }).MAP_DB ?? null
}

/**
 * What this site's snapshot routes announce (`upload` in verify-key, whoami
 * and the import answer): `liveChests` and `liveObjects` only where `gdt-map`
 * is bound, since `POST /api/irminsul/chests` answers 503 without it.
 */
export function uploadSupport(env: Env): UploadSupport {
  return mapDb(env) ? { ...UPLOAD_SUPPORT, liveChests: true, liveObjects: true } : UPLOAD_SUPPORT
}

const mapUnavailable = () =>
  new ApiError(503, 'map_unavailable', 'The map is not available on this site')

/** The `gdt-map` database, or 503 `map_unavailable` where it is not bound. */
export function requireMapDb(env: Env): D1Database {
  const map = mapDb(env)
  if (!map) throw mapUnavailable()
  return map
}

/**
 * Runs a map route's work: a failure of the database (`gdt-map` bound but
 * failing: its tables missing because the Worker went out before
 * `migrations-map`, or the database down) answers 503 `map_unavailable`
 * like a site without it. The ApiErrors the services throw on purpose (409,
 * 422, 404 …) pass as they are. The services catch their own `gdt` steps
 * (mapListeners), so what reaches here is the map's.
 */
export async function onMapDb<T>(work: () => Promise<T>): Promise<T> {
  try {
    return await work()
  } catch (error) {
    if (error instanceof ApiError) throw error
    console.warn('map_db_failed', String(error))
    throw mapUnavailable()
  }
}

/**
 * The listener read on `gdt` that goes beside a map write: its failure is
 * logged and read as no listeners (no live event), never as the write's
 * failure, since the map write is stored whatever happens here.
 */
export async function mapListeners(
  main: D1Database,
  accountId: number,
): Promise<D1Result | undefined> {
  try {
    return await listenerStatement(main, accountId).all()
  } catch (error) {
    console.warn('map_listeners_failed', JSON.stringify({ accountId }), String(error))
    return undefined
  }
}

/**
 * Everything `gdt-map` keeps for these accounts (accounts or their users
 * deleted): the marks, the reports made while the map showed one of them,
 * and the chest and world object rows with their part taken out of the
 * shared figures (services/map-pool.ts `deleteChestRows`,
 * services/map-object-pool.ts `deleteObjectRows`).
 */
export async function deleteMapData(map: D1Database | null, accountIds: number[]): Promise<void> {
  if (!map || accountIds.length === 0) return
  const ids = JSON.stringify(accountIds)
  // The marks and the object rows not counted in the shared list go in the first batch; the
  // pooled object rows then one at a time, each with its part out of the list.
  await deleteChestRows(map, accountIds, [
    map
      .prepare('DELETE FROM map_marks WHERE account_id IN (SELECT value FROM json_each(?1))')
      .bind(ids),
    map
      .prepare(
        'DELETE FROM map_objects WHERE account_id IN (SELECT value FROM json_each(?1)) AND pooled = 0',
      )
      .bind(ids),
    map
      .prepare('DELETE FROM map_reports WHERE account_id IN (SELECT value FROM json_each(?1))')
      .bind(ids),
  ])
  await deleteObjectRows(map, accountIds)
}

/**
 * The reports these users made (users deleted): by user id, whatever
 * account the map showed (one with none too). Their accounts' other rows go
 * by deleteMapData.
 */
export async function deleteMapReportsOfUsers(
  map: D1Database | null,
  userIds: number[],
): Promise<void> {
  if (!map || userIds.length === 0) return
  await map
    .prepare('DELETE FROM map_reports WHERE user_id IN (SELECT value FROM json_each(?1))')
    .bind(JSON.stringify(userIds))
    .run()
}

/** Account ids one maintenance run checks at most. */
export const MAP_SWEEP_ACCOUNTS = 5_000

/**
 * Deletes `gdt-map` rows whose account is gone from `gdt`: reads up to
 * `limit` account ids from `gdt-map` (from `from` on, wrapping round to the
 * lowest; by default a random point, so runs cover every account over time
 * once there are more than `limit`), asks `gdt` which of them still exist
 * (one primary-key search each), and deletes the rest, one account at a
 * time (deleteMapData; each pooled chest row in a batch of its own). Three
 * round trips (the random point's read, the ids, gdt's answer) plus the
 * deletes, never a join across the two databases. Answers the accounts
 * whose rows went. (Reports of users who are gone: sweepReportOrphans.)
 */
export async function sweepMapOrphans(
  main: D1Database,
  map: D1Database | null,
  options: { limit?: number; from?: number } = {},
): Promise<number> {
  if (!map) return 0
  const limit = options.limit ?? MAP_SWEEP_ACCOUNTS
  let from = options.from
  if (from === undefined) {
    const top = await map
      .prepare(
        `SELECT max(a) AS top FROM (SELECT max(account_id) AS a FROM map_marks
           UNION ALL SELECT max(account_id) FROM map_chests
           UNION ALL SELECT max(account_id) FROM map_objects
           UNION ALL SELECT max(account_id) FROM map_reports)`,
      )
      .first<{ top: number | null }>()
    from = Math.floor(Math.random() * ((top?.top ?? 0) + 1))
  }
  // UNION: each account once, whichever table holds it.
  const ids = `SELECT account_id FROM map_marks UNION SELECT account_id FROM map_chests
    UNION SELECT account_id FROM map_objects
    UNION SELECT account_id FROM map_reports WHERE account_id IS NOT NULL`
  const [after, before] = await map.batch<{ account_id: number }>([
    map
      .prepare(`SELECT account_id FROM (${ids}) WHERE account_id >= ?1 ORDER BY 1 LIMIT ?2`)
      .bind(from, limit),
    map
      .prepare(`SELECT account_id FROM (${ids}) WHERE account_id < ?1 ORDER BY 1 LIMIT ?2`)
      .bind(from, limit),
  ])
  const seen = [...after!.results, ...before!.results]
    .slice(0, limit)
    .map((row) => Number(row.account_id))
  if (seen.length === 0) return 0
  const { results } = await main
    .prepare(
      `SELECT j.value AS id FROM json_each(?1) AS j
       WHERE NOT EXISTS (SELECT 1 FROM genshin_accounts AS g WHERE g.id = j.value)`,
    )
    .bind(JSON.stringify(seen))
    .all<{ id: number }>()
  const gone = results.map((row) => Number(row.id))
  // One account at a time (and each pooled row in a batch of its own): one that fails is
  // logged and left for the next run, never stopping the others.
  let swept = 0
  for (const id of gone) {
    try {
      await deleteMapData(map, [id])
      swept++
    } catch (error) {
      console.warn('map_sweep_failed', JSON.stringify({ accountId: id }), String(error))
    }
  }
  return swept
}

/**
 * Deletes the reports of users `gdt` no longer has (a user delete whose
 * second step failed), like sweepMapOrphans does by account: up to `limit`
 * reporters from `from` on (by default a random point), wrapping round, one
 * question to `gdt`, one delete. Answers the users whose reports went.
 */
export async function sweepReportOrphans(
  main: D1Database,
  map: D1Database | null,
  options: { limit?: number; from?: number } = {},
): Promise<number> {
  if (!map) return 0
  const limit = options.limit ?? MAP_SWEEP_ACCOUNTS
  let from = options.from
  if (from === undefined) {
    const top = await map
      .prepare('SELECT max(user_id) AS top FROM map_reports')
      .first<{ top: number | null }>()
    if (top?.top == null) return 0
    from = Math.floor(Math.random() * (top.top + 1))
  }
  const ids = 'SELECT DISTINCT user_id FROM map_reports'
  const [after, before] = await map.batch<{ user_id: number }>([
    map
      .prepare(`SELECT user_id FROM (${ids}) WHERE user_id >= ?1 ORDER BY 1 LIMIT ?2`)
      .bind(from, limit),
    map
      .prepare(`SELECT user_id FROM (${ids}) WHERE user_id < ?1 ORDER BY 1 LIMIT ?2`)
      .bind(from, limit),
  ])
  const seen = [...after!.results, ...before!.results]
    .slice(0, limit)
    .map((row) => Number(row.user_id))
  if (seen.length === 0) return 0
  const { results } = await main
    .prepare(
      `SELECT j.value AS id FROM json_each(?1) AS j
       WHERE NOT EXISTS (SELECT 1 FROM users AS u WHERE u.id = j.value)`,
    )
    .bind(JSON.stringify(seen))
    .all<{ id: number }>()
  const gone = results.map((row) => Number(row.id))
  await deleteMapReportsOfUsers(map, gone)
  return gone.length
}
