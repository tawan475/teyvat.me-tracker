/**
 * The chests Capture saw on the map (`gi_chests`, contract v1 + addition 1;
 * `@gdt/shared` chests.ts): ONE `map_chests` row per account and scene, in
 * the `gdt-map` database (services/map-db.ts), every upload that carries
 * `gi_chests` merged in. The merge never runs inside an import: once the
 * import has its answer, the route hands the upload's chests to
 * mergeChestsAfter, which reads the rows and writes what changed in its own
 * batch, through `waitUntil` and caught, so nothing in it can fail or slow an
 * upload; a site without `gdt-map` skips it. Every write is a compare-and-swap on the row's bytes:
 * when a concurrent write wins, the merge is read and done again. A row of a
 * format this Worker cannot read is never overwritten (the merge is skipped
 * and logged). Never live batches, never a snapshot.
 *
 * `last_key` (fingerprint + capture time) is written on every row a merge
 * changes: a re-upload of the same file finds it and skips the merge.
 */

import {
  addPoolDelta,
  chestScenes,
  chestsFingerprint,
  decodeChestStore,
  emptyPoolDelta,
  encodeChestStore,
  fitChestScene,
  handChest,
  keepChestScenes,
  knownGroupScenes,
  mergeChests,
  openedCount,
  resolveChestScenes,
  toBase64,
  type ChestRecord,
  type ChestStore,
  type MapChestsPatchResponse,
  type MapChestsResponse,
  type NormalizedChests,
} from '@gdt/shared'
import type { Context } from 'hono'
import type { AppEnv } from '../env'
import { ApiError } from '../lib/http'
import { dataVersionOf } from './accounts'
import { listenerOf, listenerStatement, notifyAccount, type Listener } from './live'
import { mapDb, mapListeners } from './map-db'
import { blobBytes } from './map-marks'
import {
  OWNER_SHARES_SQL,
  isPoolConflict,
  ownerShares,
  partOf,
  poolStatements,
  type PoolStatements,
} from './map-pool'

/** The account's rows (?1 the account). */
export const CHEST_ROWS_SQL = `SELECT scene, data, count, opened, last_key, updated_at, pooled
  FROM map_chests WHERE account_id = ?1 ORDER BY scene`

export interface ChestRow {
  scene: number
  data: unknown
  count: number
  opened: number
  last_key: string
  updated_at: number
  /** 1 while its part is counted in the shared figures (services/map-pool.ts). */
  pooled?: number
}

/** One row a merge writes: `data` null deletes it (nothing left in it). */
interface ChestWrite {
  scene: number
  /** The bytes read (null: there was no row). */
  before: Uint8Array | null
  data: Uint8Array | null
  count: number
  opened: number
  /** The records read (null: there was no row) and written (null: deleted): the pool's difference. */
  beforeRecords: readonly ChestRecord[] | null
  records: readonly ChestRecord[] | null
  /** The row's `pooled` as read (0 when there was no row). */
  pooled: number
}

export interface ChestPlan {
  key: string
  writes: ChestWrite[]
}

/** The upload's capture time in unix seconds (the snapshot's own `takenAt`, ms). */
export const chestTime = (takenAt: number) => Math.max(1, Math.floor(takenAt / 1000))

/**
 * The rows of `scenes` decoded into `into` (those not in it yet), with the
 * bytes read; null when one cannot be read (another format, damaged).
 */
function decodeRows(
  rows: readonly ChestRow[],
  scenes: Iterable<number>,
  into: ChestStore,
): Map<number, Uint8Array> | null {
  const bytes = new Map<number, Uint8Array>()
  const byScene = new Map(rows.map((row) => [row.scene, row]))
  for (const scene of scenes) {
    const row = byScene.get(scene)
    if (!row || into.has(scene)) continue
    const data = blobBytes(row.data)
    const records = decodeChestStore(data)
    if (records === null) return null
    into.set(scene, records)
    bytes.set(scene, data)
  }
  return bytes
}

/**
 * What merging `chests` (captured at `takenAt`, ms) into `rows` writes. Only
 * the rows the upload touches are decoded and encoded again: its scenes,
 * scene 0 when chests wait there, and every row only when one of its scene-0
 * entries has to be resolved from the store. Entries past the account's
 * limits are dropped (keepChestScenes), a scene is trimmed to fit
 * (fitChestScene) or, if it cannot, not written; each is logged once. Null
 * when a row it needs cannot be read: nothing is merged.
 */
export async function planChests(
  rows: readonly ChestRow[],
  chests: NormalizedChests,
  takenAt: number,
  accountId = 0,
): Promise<ChestPlan | null> {
  const time = chestTime(takenAt)
  const key = `${await chestsFingerprint(chests)}:${time}`
  if (rows.some((row) => row.last_key === key)) return { key, writes: [] }
  const rowScenes = new Set(rows.map((row) => row.scene))
  const store: ChestStore = new Map()
  const before = new Map<number, Uint8Array>()
  const read = (scenes: Iterable<number>): boolean => {
    const bytes = decodeRows(rows, scenes, store)
    if (bytes === null) return false
    for (const [scene, data] of bytes) before.set(scene, data)
    return true
  }
  // Scene 0 entries the upload itself cannot place need every row's groups.
  let lists = resolveChestScenes(chests, new Map())
  if (chestScenes(lists).has(0) && rows.length > 0) {
    if (!read(rowScenes)) return null
    lists = resolveChestScenes(lists, knownGroupScenes(store))
  }
  const { kept, dropped } = keepChestScenes(lists, rowScenes)
  if (dropped > 0) console.warn('chests_scenes_dropped', JSON.stringify({ accountId, dropped }))
  const scenes = chestScenes(kept)
  if (scenes.size === 0) return { key, writes: [] }
  if (!read([...scenes, 0])) return null
  const merged = mergeChests(store, kept, time)
  const writes: ChestWrite[] = []
  for (const [scene, records] of merged) {
    if (records === store.get(scene)) continue
    const was = before.get(scene) ?? null
    const pooled = Number(rows.find((row) => row.scene === scene)?.pooled ?? 0)
    const beforeRecords = was ? (store.get(scene) ?? null) : null
    if (records.length === 0) {
      if (was) {
        writes.push({
          scene,
          before: was,
          data: null,
          count: 0,
          opened: 0,
          beforeRecords,
          records: null,
          pooled,
        })
      }
      continue
    }
    const fitted = fitChestScene(records)
    if (!fitted) {
      console.warn('chests_scene_too_big', JSON.stringify({ accountId, scene }))
      continue
    }
    if (fitted.trimmed > 0) {
      console.warn(
        'chests_scene_trimmed',
        JSON.stringify({ accountId, scene, trimmed: fitted.trimmed }),
      )
    }
    if (was && sameBytes(was, fitted.bytes)) continue
    writes.push({
      scene,
      before: was,
      data: fitted.bytes,
      count: fitted.records.length,
      opened: openedCount(fitted.records),
      beforeRecords,
      records: fitted.records,
      pooled,
    })
  }
  return { key, writes }
}

function sameBytes(a: Uint8Array, b: Uint8Array): boolean {
  if (a.length !== b.length) return false
  for (let i = 0; i < a.length; i++) if (a[i] !== b[i]) return false
  return true
}

/**
 * The plan's writes, each only over the row it read (its bytes AND its
 * `pooled`, or where there was none), each setting `pooled` to `pooled[i]`;
 * `meta.changes` 0 on any of them means another write came first (a switch
 * reconcile included: a write with no difference to count has no pool
 * statement to guard it, so the row's own write must).
 */
function chestStatements(
  d1: D1Database,
  accountId: number,
  plan: ChestPlan,
  pooled: readonly number[],
  now: number,
): D1PreparedStatement[] {
  return plan.writes.map((write, i) => {
    if (write.data === null) {
      return d1
        .prepare(
          'DELETE FROM map_chests WHERE account_id = ?1 AND scene = ?2 AND data = ?3 AND pooled = ?4',
        )
        .bind(accountId, write.scene, write.before, write.pooled)
    }
    if (write.before) {
      return d1
        .prepare(
          `UPDATE map_chests SET data = ?3, count = ?4, opened = ?5, last_key = ?6, updated_at = ?7,
             pooled = ?9
           WHERE account_id = ?1 AND scene = ?2 AND data = ?8 AND pooled = ?10`,
        )
        .bind(
          accountId,
          write.scene,
          write.data,
          write.count,
          write.opened,
          plan.key,
          now,
          write.before,
          pooled[i] ?? 0,
          write.pooled,
        )
    }
    return d1
      .prepare(
        `INSERT INTO map_chests (account_id, scene, data, count, opened, last_key, updated_at, pooled)
         VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8) ON CONFLICT (account_id, scene) DO NOTHING`,
      )
      .bind(
        accountId,
        write.scene,
        write.data,
        write.count,
        write.opened,
        plan.key,
        now,
        pooled[i] ?? 0,
      )
  })
}

/**
 * The plan's pool work (services/map-pool.ts): each written row's `pooled`
 * after it (1 when the owner shares; kept as read when the switch could not
 * be read, `share` null) and the statements of `after − before` over every
 * written row, guarded on the rows as read.
 */
export function poolPlan(
  d1: D1Database,
  accountId: number,
  plan: ChestPlan,
  share: boolean | null,
): { pooled: number[]; pool: PoolStatements } {
  let delta = emptyPoolDelta()
  const pooled: number[] = []
  for (const write of plan.writes) {
    const was = write.before ? write.pooled : 0
    const now = write.data === null ? 0 : share === null ? was : share ? 1 : 0
    pooled.push(now)
    delta = addPoolDelta(
      delta,
      write.scene,
      was ? partOf(write.scene, write.beforeRecords) : null,
      now ? partOf(write.scene, write.records) : null,
    )
  }
  const guards = plan.writes.map((w) => ({ scene: w.scene, before: w.before, pooled: w.pooled }))
  return { pooled, pool: poolStatements(d1, accountId, guards, delta) }
}

/** Whether every write of a batch's results (`count` from `from` on) went through. */
function chestsWritten(results: readonly D1Result[], from: number, count: number): boolean {
  for (let i = from; i < from + count; i++) {
    if ((results[i]?.meta.changes ?? 0) === 0) return false
  }
  return true
}

/** Tries before a merge that keeps meeting another write gives up. */
const TRIES = 3

export interface ChestsMerged {
  /** The account's data version when the merge changed something (null: nothing written, or no bump). */
  dataVersion: number | null
  /** Whether the merge wrote to the store. */
  changed: boolean
  listener?: Listener[]
  /** The owner's map switch when the merge read it (a live send that wrote), for the objects' merge. */
  share?: boolean | null
}

/** The owner's map switch and the account's listeners, read on `main` (gdt) in one round trip. */
async function shareAndListeners(
  main: D1Database,
  accountId: number,
): Promise<{ share: boolean | null; listener: Listener[] | undefined }> {
  try {
    const [share, listening] = await main.batch([
      main.prepare(OWNER_SHARES_SQL).bind(accountId),
      listenerStatement(main, accountId),
    ])
    const row = share?.results[0] as { share?: unknown } | undefined
    return { share: row ? Number(row.share) === 1 : false, listener: listenerOf(listening) }
  } catch (error) {
    console.warn('chests_share_failed', JSON.stringify({ accountId }), String(error))
    return { share: null, listener: undefined }
  }
}

/**
 * Accounts whose merge wrote to gdt-map but whose data version bump on gdt
 * then failed, in this isolate: their next merge bumps even when it writes
 * nothing (an equal re-upload), so the missed bump is made up. Another
 * isolate does not know of it; the map's ETag also names the store's
 * newest change, so a page that reads again still gets the new chests.
 */
const missedBumps = new Set<number>()

/** Past this many, the oldest missed bump is forgotten (a gdt outage). */
const MISSED_BUMPS_KEPT = 1_000

/**
 * The data version's bump and the listener read on `main` (gdt), after a
 * merge's writes are stored: a failure is logged and remembered (missedBumps),
 * never the merge's failure.
 */
async function bumpAfterMerge(main: D1Database, accountId: number): Promise<ChestsMerged> {
  try {
    const [bumped, listening] = await main.batch([
      main
        .prepare(
          `UPDATE genshin_accounts SET data_version = data_version + 1 WHERE id = ?1
           RETURNING data_version`,
        )
        .bind(accountId),
      listenerStatement(main, accountId),
    ])
    missedBumps.delete(accountId)
    return {
      dataVersion: dataVersionOf(bumped) ?? null,
      changed: true,
      listener: listenerOf(listening),
    }
  } catch (error) {
    console.warn('chests_bump_failed', JSON.stringify({ accountId }), String(error))
    missedBumps.delete(accountId)
    missedBumps.add(accountId)
    if (missedBumps.size > MISSED_BUMPS_KEPT) {
      missedBumps.delete(missedBumps.values().next().value!)
    }
    return { dataVersion: null, changed: true }
  }
}

/**
 * The merge on its own, never inside an import's batches: one read of `d1`
 * (gdt-map), one batch there with the writes (compare-and-swap on each row's
 * bytes), then, once every write went through, one batch on `main` (gdt)
 * with the data version's bump and the listener read (the map re-reads on
 * the live `data` event): three round trips (two while both tables were in
 * gdt), four when the store changes (the owner's `mapShare` is read on
 * `main` before the write batch, which also carries the chests' shared
 * figures' difference, map-pool.ts), all after the upload's answer. Read
 * and planned again when another write came first (or the figures' guard
 * found a row changed). The writes are the outcome: a failed bump is logged
 * and made up by the account's next merge in this isolate (missedBumps).
 *
 * `bump: false` (a live chest send, POST /api/irminsul/chests): no data
 * version bump (the map's ETag names the store's newest change, and nothing
 * else reads chests; a bump would make every open page re-read the account
 * list per chest): the owner's switch and the listeners are read in one
 * batch on `main` before the write, so a send that writes costs three round
 * trips (read, that batch, the write batch) and one that changes nothing one.
 *
 * `rows`: the account's rows as the caller read them (CHEST_ROWS_SQL, in a
 * batch beside its own read: a live send with world objects too), used in
 * place of the first read; a retry reads again.
 */
export async function mergeChestsAlone(
  d1: D1Database,
  main: D1Database,
  accountId: number,
  chests: NormalizedChests,
  takenAt: number,
  options: { bump?: boolean; rows?: ChestRow[] } = {},
): Promise<ChestsMerged> {
  const bump = options.bump ?? true
  for (let attempt = 0; attempt < TRIES; attempt++) {
    const results =
      attempt === 0 && options.rows
        ? options.rows
        : (await d1.prepare(CHEST_ROWS_SQL).bind(accountId).all<ChestRow>()).results
    const plan = await planChests(results, chests, takenAt, accountId)
    if (!plan) {
      console.warn('chests_unreadable', JSON.stringify({ accountId }))
      return { dataVersion: null, changed: false }
    }
    if (plan.writes.length === 0) {
      return bump && missedBumps.has(accountId)
        ? bumpAfterMerge(main, accountId)
        : { dataVersion: null, changed: false }
    }
    // The owner's switch only for a merge that writes: an upload that changes nothing reads none.
    const read = bump
      ? { share: await ownerShares(main, accountId), listener: undefined }
      : await shareAndListeners(main, accountId)
    const { pooled, pool } = poolPlan(d1, accountId, plan, read.share)
    const statements = chestStatements(d1, accountId, plan, pooled, Date.now())
    let written: D1Result[]
    try {
      written = await d1.batch([...pool.head, ...statements, ...pool.tail])
    } catch (error) {
      // A row changed since it was read: nothing was written; read and plan again.
      if (isPoolConflict(error)) continue
      throw error
    }
    if (chestsWritten(written, pool.head.length, statements.length)) {
      return bump
        ? bumpAfterMerge(main, accountId)
        : { dataVersion: null, changed: true, listener: read.listener, share: read.share }
    }
  }
  console.warn('chests_busy', JSON.stringify({ accountId }))
  return { dataVersion: null, changed: false }
}

/**
 * An upload's chests merged after its answer, once the import has done all
 * of its own work: through `waitUntil`, so the answer never waits for it,
 * and caught, so nothing in it (a missing table, a refused write) reaches
 * the upload. An upload without chests, or on a site without `gdt-map`,
 * runs none of it. The live `data` and `map`
 * events go out when the merge changed something, unless `quiet` (a
 * website import run announces once at its end). Returns the work, or null.
 */
export function mergeChestsAfter(
  c: Context<AppEnv>,
  accountId: number,
  chests: NormalizedChests | undefined,
  takenAt: number,
  options: { userId: number; quiet?: boolean },
): Promise<void> | null {
  const map = mapDb(c.env)
  if (!chests || !map) return null
  const work = (async () => {
    try {
      const merged = await mergeChestsAlone(map, c.env.DB, accountId, chests, takenAt)
      if (merged.dataVersion !== null && !options.quiet) {
        notifyAccount(
          c,
          merged.listener,
          { type: 'data', accountId, dataVersion: merged.dataVersion, takenAt },
          options.userId,
        )
      }
      // An open map re-reads the chests at once (a logout snapshot's too).
      if (merged.changed && !options.quiet) {
        notifyAccount(c, merged.listener, { type: 'map', accountId }, options.userId)
      }
    } catch (error) {
      console.warn('chests_failed', JSON.stringify({ accountId }), String(error))
    }
  })()
  try {
    c.executionCtx.waitUntil(work)
  } catch {
    // No execution context (a direct app.fetch in a test): the promise still runs.
  }
  return work
}

/** Every scene of the account's store (GET …/map-chests). */
export async function readMapChests(d1: D1Database, accountId: number): Promise<MapChestsResponse> {
  const { results } = await d1.prepare(CHEST_ROWS_SQL).bind(accountId).all<ChestRow>()
  const scenes: MapChestsResponse['scenes'] = {}
  for (const row of results) {
    scenes[String(row.scene)] = {
      data: toBase64(blobBytes(row.data)),
      count: row.count,
      opened: row.opened,
      updatedAt: row.updated_at,
    }
  }
  return { scenes }
}

/** The newest change of the store (ms, 0 when empty): the GET's ETag names it. */
export const chestsUpdatedAt = (answer: MapChestsResponse): number =>
  Object.values(answer.scenes).reduce((max, scene) => Math.max(max, scene.updatedAt), 0)

/**
 * A hand opening (`opened`) or its undoing for ONE chest already in the
 * store (PATCH …/map-chests): one read of `d1` (gdt-map) beside the
 * owner's `mapShare` on `main`, then the compare-and-swap write there (with
 * the shared figures' difference, map-pool.ts) and the listener read on
 * `main` (gdt) side by side (two round trips' time, four calls); read again
 * when another write came first. 404 `chest_unknown` when the scene's row has no such
 * chest, 409 `chests_format` when the row is of a format this Worker cannot
 * read (never overwritten), 409 `chests_busy` after three lost swaps. A
 * change that changes nothing writes nothing.
 */
export async function changeMapChest(
  d1: D1Database,
  main: D1Database,
  accountId: number,
  body: { scene: number; group: number; config: number; opened: boolean },
): Promise<{ answer: MapChestsPatchResponse; listeners: Listener[] | undefined }> {
  for (let attempt = 0; attempt < TRIES; attempt++) {
    // The owner's switch beside the row: the change's part in the shared figures.
    const [row, share] = await Promise.all([
      d1
        .prepare(
          'SELECT data, count, opened, updated_at, pooled FROM map_chests WHERE account_id = ?1 AND scene = ?2',
        )
        .bind(accountId, body.scene)
        .first<{
          data: unknown
          count: number
          opened: number
          updated_at: number
          pooled: number
        }>(),
      ownerShares(main, accountId),
    ])
    if (!row) throw unknownChest()
    const before = blobBytes(row.data)
    const records = decodeChestStore(before)
    if (records === null) {
      throw new ApiError(409, 'chests_format', 'These chests were saved by a newer version')
    }
    const at = records.findIndex((r) => r.group === body.group && r.config === body.config)
    if (at < 0) throw unknownChest()
    const now = Date.now()
    const changed = handChest(records[at]!, body.opened, chestTime(now))
    if (!changed) {
      return {
        answer: {
          scene: body.scene,
          count: row.count,
          opened: row.opened,
          updatedAt: row.updated_at,
        },
        listeners: undefined,
      }
    }
    const next = records.map((r, i) => (i === at ? changed : r))
    const data = encodeChestStore(next)
    const opened = openedCount(next)
    const { pooled, pool } = poolPlan(
      d1,
      accountId,
      {
        key: '',
        writes: [
          {
            scene: body.scene,
            before,
            data,
            count: next.length,
            opened,
            beforeRecords: records,
            records: next,
            pooled: Number(row.pooled ?? 0),
          },
        ],
      },
      share,
    )
    // The write is the outcome: a failed listener read only costs the live event.
    const listening = mapListeners(main, accountId)
    let results: D1Result[]
    try {
      results = await d1.batch([
        ...pool.head,
        d1
          .prepare(
            `UPDATE map_chests SET data = ?3, count = ?4, opened = ?5, updated_at = ?6, pooled = ?8
             WHERE account_id = ?1 AND scene = ?2 AND data = ?7 AND pooled = ?9`,
          )
          .bind(
            accountId,
            body.scene,
            data,
            next.length,
            opened,
            now,
            before,
            pooled[0] ?? 0,
            Number(row.pooled ?? 0),
          ),
        ...pool.tail,
      ])
    } catch (error) {
      await listening
      // The row changed since it was read: nothing was written; read it again.
      if (isPoolConflict(error)) continue
      throw error
    }
    const written = results[pool.head.length]
    const listeners = await listening
    if ((written?.meta.changes ?? 0) > 0) {
      return {
        answer: { scene: body.scene, count: next.length, opened, updatedAt: now },
        listeners: listenerOf(listeners),
      }
    }
  }
  throw new ApiError(409, 'chests_busy', 'The chests changed meanwhile. Try again')
}

const unknownChest = () => new ApiError(404, 'chest_unknown', 'Capture has not seen this chest')

/** How far ahead of the Worker's clock a live send's opening time may be before the Worker's now stands in. */
const LIVE_AHEAD_S = 300

/**
 * The capture time (ms) a live chest send (POST /api/irminsul/chests) is
 * merged at: its newest opening's own time (the contract's `time`), so a
 * resend of the same body is the same upload (its `last_key` matches and
 * nothing is written), and a snapshot captured after it that repeats the
 * same entries joins nothing older into the pool (its part is the same). A
 * send without openings, or one dated more than five minutes ahead of the
 * Worker's clock, is merged at the Worker's now.
 */
export function liveChestsTakenAt(chests: NormalizedChests, now: number): number {
  const newest = Math.max(0, ...(chests.opened ?? []).map((entry) => entry.time))
  if (newest <= 0 || newest > Math.floor(now / 1000) + LIVE_AHEAD_S) return now
  return newest * 1000
}
