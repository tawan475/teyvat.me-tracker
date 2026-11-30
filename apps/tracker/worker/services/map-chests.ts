/**
 * The chests Capture saw on the map (`gi_chests`, contract v1 + addition 1;
 * `@gdt/shared` chests.ts): ONE `map_chests` row per account and scene, every
 * upload that carries `gi_chests` merged in. The import (services/import.ts)
 * reads the rows inside its lookup batch and writes the changed ones inside
 * the batch it sends anyway (the store batch, or the "seen again" one); an
 * upload answered `unchanged` without a batch of its own gets one small
 * batch here. Every write is a compare-and-swap on the row's bytes: when a
 * concurrent write wins, the merge is read and done again on its own
 * (mergeChestsAlone). A row of a format this Worker cannot read is never
 * overwritten (the merge is skipped and logged). Never live batches, never a
 * snapshot, never a reason for an upload to fail.
 *
 * `last_key` (fingerprint + capture time) is written on every row a merge
 * changes: a re-upload of the same file finds it and skips the merge unread.
 */

import {
  chestsFingerprint,
  decodeChestStore,
  encodeChestStore,
  handChest,
  mergeChests,
  openedCount,
  toBase64,
  type ChestStore,
  type ImportChests,
  type MapChestsPatchResponse,
  type MapChestsResponse,
  type NormalizedChests,
} from '@gdt/shared'
import { ApiError } from '../lib/http'
import { dataVersionOf } from './accounts'
import { listenerOf, listenerStatement, type Listener } from './live'
import { blobBytes } from './map-marks'

/** The account's rows, for the import's lookup batch (?1 the account). */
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
  /** The store after the merge, as the upload's answer gives it. */
  answer: ImportChests
}

/** The upload's capture time in unix seconds (the snapshot's own `takenAt`, ms). */
export const chestTime = (takenAt: number) => Math.max(1, Math.floor(takenAt / 1000))

function answerOf(store: ChestStore): ImportChests {
  let count = 0
  let opened = 0
  for (const records of store.values()) {
    count += records.length
    opened += openedCount(records)
  }
  return { seen: count - opened, opened }
}

/**
 * What merging `chests` (captured at `takenAt`, ms) into `rows` writes. Null
 * when a row cannot be read (another format, damaged): nothing is merged.
 */
export async function planChests(
  rows: readonly ChestRow[],
  chests: NormalizedChests,
  takenAt: number,
): Promise<ChestPlan | null> {
  const time = chestTime(takenAt)
  const key = `${await chestsFingerprint(chests)}:${time}`
  if (rows.some((row) => row.last_key === key)) {
    const opened = rows.reduce((n, row) => n + row.opened, 0)
    const count = rows.reduce((n, row) => n + row.count, 0)
    return { key, writes: [], answer: { seen: count - opened, opened } }
  }
  const store: ChestStore = new Map()
  const before = new Map<number, Uint8Array>()
  for (const row of rows) {
    const bytes = blobBytes(row.data)
    const records = decodeChestStore(bytes)
    if (records === null) return null
    store.set(row.scene, records)
    before.set(row.scene, bytes)
  }
  const merged = mergeChests(store, chests, time)
  const writes: ChestWrite[] = []
  for (const [scene, records] of merged) {
    const was = before.get(scene) ?? null
    if (records.length === 0) {
      if (was) writes.push({ scene, before: was, data: null, count: 0, opened: 0 })
      continue
    }
    const data = encodeChestStore(records)
    if (was && sameBytes(was, data)) continue
    writes.push({ scene, before: was, data, count: records.length, opened: openedCount(records) })
  }
  return { key, writes, answer: answerOf(merged) }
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
export function chestStatements(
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

/** Whether every write of a batch's results (`from`, `count` of them) went through. */
export function chestsWritten(results: readonly D1Result[], from: number, count: number): boolean {
  for (let i = from; i < from + count; i++) {
    if ((results[i]?.meta.changes ?? 0) === 0) return false
  }
  return true
}

/** Tries before a merge that keeps meeting another write gives up. */
const TRIES = 3

export interface ChestsAlone {
  answer: ImportChests | null
  /** The account's data version when the merge changed something (null: nothing written). */
  dataVersion: number | null
  listener?: Listener[]
}

/**
 * The merge in batches of its own: one read, then one batch with the writes,
 * the data version's bump and the listener read (the map re-reads on the
 * live `data` event). For an upload whose own batch could not carry it.
 */
export async function mergeChestsAlone(
  d1: D1Database,
  accountId: number,
  chests: NormalizedChests,
  takenAt: number,
): Promise<ChestsAlone> {
  for (let attempt = 0; attempt < TRIES; attempt++) {
    const { results } = await d1.prepare(CHEST_ROWS_SQL).bind(accountId).all<ChestRow>()
    const plan = await planChests(results, chests, takenAt)
    if (!plan) {
      console.warn('chests_unreadable', JSON.stringify({ accountId }))
      return { answer: null, dataVersion: null }
    }
    if (plan.writes.length === 0) return { answer: plan.answer, dataVersion: null }
    const statements = chestStatements(d1, accountId, plan, Date.now())
    const written = await d1.batch([
      ...statements,
      d1
        .prepare(
          `UPDATE genshin_accounts SET data_version = data_version + 1 WHERE id = ?1
           RETURNING data_version`,
        )
        .bind(accountId),
      listenerStatement(d1, accountId),
    ])
    if (chestsWritten(written, 0, statements.length)) {
      return {
        answer: plan.answer,
        dataVersion: dataVersionOf(written.at(-2)) ?? null,
        listener: listenerOf(written.at(-1)),
      }
    }
  }
  console.warn('chests_busy', JSON.stringify({ accountId }))
  return { answer: null, dataVersion: null }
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
 * store (PATCH …/map-chests): one read, then one batch with the
 * compare-and-swap write and the listener read; read again when another
 * write came first. 404 `chest_unknown` when the scene's row has no such
 * chest, 409 `chests_format` when the row is of a format this Worker cannot
 * read (never overwritten), 409 `chests_busy` after three lost swaps. A
 * change that changes nothing writes nothing.
 */
export async function changeMapChest(
  d1: D1Database,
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
    const [written, listeners] = await d1.batch([
      d1
        .prepare(
          `UPDATE map_chests SET data = ?3, count = ?4, opened = ?5, updated_at = ?6
           WHERE account_id = ?1 AND scene = ?2 AND data = ?7`,
        )
        .bind(accountId, body.scene, data, next.length, opened, now, before),
      listenerStatement(d1, accountId),
    ])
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
