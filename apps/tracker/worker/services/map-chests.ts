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
  chestScenes,
  chestsFingerprint,
  decodeChestStore,
  encodeChestStore,
  fitChestScene,
  handChest,
  keepChestScenes,
  knownGroupScenes,
  mergeChests,
  openedCount,
  resolveChestScenes,
  toBase64,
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

/** The account's rows (?1 the account). */
export const CHEST_ROWS_SQL = `SELECT scene, data, count, opened, last_key, updated_at
  FROM map_chests WHERE account_id = ?1 ORDER BY scene`

export interface ChestRow {
  scene: number
  data: unknown
  count: number
  opened: number
  last_key: string
  updated_at: number
}

/** One row a merge writes: `data` null deletes it (nothing left in it). */
interface ChestWrite {
  scene: number
  /** The bytes read (null: there was no row). */
  before: Uint8Array | null
  data: Uint8Array | null
  count: number
  opened: number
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
    if (records.length === 0) {
      if (was) writes.push({ scene, before: was, data: null, count: 0, opened: 0 })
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
 * The plan's writes, each only over the row it read (or where there was
 * none); `meta.changes` 0 on any of them means another write came first.
 */
function chestStatements(
  d1: D1Database,
  accountId: number,
  plan: ChestPlan,
  now: number,
): D1PreparedStatement[] {
  return plan.writes.map((write) => {
    if (write.data === null) {
      return d1
        .prepare('DELETE FROM map_chests WHERE account_id = ?1 AND scene = ?2 AND data = ?3')
        .bind(accountId, write.scene, write.before)
    }
    if (write.before) {
      return d1
        .prepare(
          `UPDATE map_chests SET data = ?3, count = ?4, opened = ?5, last_key = ?6, updated_at = ?7
           WHERE account_id = ?1 AND scene = ?2 AND data = ?8`,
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
        )
    }
    return d1
      .prepare(
        `INSERT INTO map_chests (account_id, scene, data, count, opened, last_key, updated_at)
         VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7) ON CONFLICT (account_id, scene) DO NOTHING`,
      )
      .bind(accountId, write.scene, write.data, write.count, write.opened, plan.key, now)
  })
}

/** Whether every write of a batch's results (the first `count`) went through. */
function chestsWritten(results: readonly D1Result[], count: number): boolean {
  for (let i = 0; i < count; i++) {
    if ((results[i]?.meta.changes ?? 0) === 0) return false
  }
  return true
}

/** Tries before a merge that keeps meeting another write gives up. */
const TRIES = 3

export interface ChestsMerged {
  /** The account's data version when the merge changed something (null: nothing written). */
  dataVersion: number | null
  listener?: Listener[]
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
    return { dataVersion: dataVersionOf(bumped) ?? null, listener: listenerOf(listening) }
  } catch (error) {
    console.warn('chests_bump_failed', JSON.stringify({ accountId }), String(error))
    missedBumps.delete(accountId)
    missedBumps.add(accountId)
    if (missedBumps.size > MISSED_BUMPS_KEPT) {
      missedBumps.delete(missedBumps.values().next().value!)
    }
    return { dataVersion: null }
  }
}

/**
 * The merge on its own, never inside an import's batches: one read of `d1`
 * (gdt-map), one batch there with the writes (compare-and-swap on each row's
 * bytes), then, once every write went through, one batch on `main` (gdt)
 * with the data version's bump and the listener read (the map re-reads on
 * the live `data` event): three round trips (two while both tables were in
 * gdt), all after the upload's answer. Read and planned again when another
 * write came first. The writes are the outcome: a failed bump is logged
 * and made up by the account's next merge in this isolate (missedBumps).
 */
export async function mergeChestsAlone(
  d1: D1Database,
  main: D1Database,
  accountId: number,
  chests: NormalizedChests,
  takenAt: number,
): Promise<ChestsMerged> {
  for (let attempt = 0; attempt < TRIES; attempt++) {
    const { results } = await d1.prepare(CHEST_ROWS_SQL).bind(accountId).all<ChestRow>()
    const plan = await planChests(results, chests, takenAt, accountId)
    if (!plan) {
      console.warn('chests_unreadable', JSON.stringify({ accountId }))
      return { dataVersion: null }
    }
    if (plan.writes.length === 0) {
      return missedBumps.has(accountId) ? bumpAfterMerge(main, accountId) : { dataVersion: null }
    }
    const statements = chestStatements(d1, accountId, plan, Date.now())
    const written = await d1.batch(statements)
    if (chestsWritten(written, statements.length)) return bumpAfterMerge(main, accountId)
  }
  console.warn('chests_busy', JSON.stringify({ accountId }))
  return { dataVersion: null }
}

/**
 * An upload's chests merged after its answer, once the import has done all
 * of its own work: through `waitUntil`, so the answer never waits for it,
 * and caught, so nothing in it (a missing table, a refused write) reaches
 * the upload. An upload without chests, or on a site without `gdt-map`,
 * runs none of it. The live `data`
 * event goes out when the merge changed something, unless `quiet` (a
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
 * store (PATCH …/map-chests): one read of `d1` (gdt-map), then the
 * compare-and-swap write there and the listener read on `main` (gdt) side by
 * side (two round trips' time, three calls); read again when another write
 * came first. 404 `chest_unknown` when the scene's row has no such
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
    const row = await d1
      .prepare(
        'SELECT data, count, opened, updated_at FROM map_chests WHERE account_id = ?1 AND scene = ?2',
      )
      .bind(accountId, body.scene)
      .first<{ data: unknown; count: number; opened: number; updated_at: number }>()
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
    // The write is the outcome: a failed listener read only costs the live event.
    const listening = mapListeners(main, accountId)
    const [written] = await d1.batch([
      d1
        .prepare(
          `UPDATE map_chests SET data = ?3, count = ?4, opened = ?5, updated_at = ?6
           WHERE account_id = ?1 AND scene = ?2 AND data = ?7`,
        )
        .bind(accountId, body.scene, data, next.length, opened, now, before),
    ])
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
