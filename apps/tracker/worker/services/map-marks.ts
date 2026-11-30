/**
 * Map markers marked found by hand (docs/plans/interactive-map.md phase 3,
 * "Hand marks"): one `map_marks` row per account and scene holding the
 * marker numbers' blob (`@gdt/shared` map-marks.ts), in the `gdt-map`
 * database (services/map-db.ts). A change is merged in the Worker: the row
 * is read, the change applied, and the new blob written only if the row is
 * still the one read (compare-and-swap on the bytes), so two tabs marking at
 * once never lose each other's marks. No history rows.
 */

import {
  MAP_MARK_LIMITS,
  decodeMarks,
  encodeMarks,
  mergeMarks,
  toBase64,
  type MapMarksPatchResponse,
  type MapMarksResponse,
} from '@gdt/shared'
import { ApiError } from '../lib/http'
import { listenerOf, type Listener } from './live'
import { mapListeners } from './map-db'

/** A blob column as D1 answers it (ArrayBuffer, or numbers in older runtimes). */
export function blobBytes(value: unknown): Uint8Array {
  if (value instanceof Uint8Array) return value
  if (value instanceof ArrayBuffer) return new Uint8Array(value)
  if (Array.isArray(value)) return Uint8Array.from(value as number[])
  return new Uint8Array()
}

interface MarkRow {
  scene: number
  data: unknown
  count: number
  updated_at: number
}

/** Every scene the account has marks on. */
export async function readMapMarks(d1: D1Database, accountId: number): Promise<MapMarksResponse> {
  const { results } = await d1
    .prepare(
      'SELECT scene, data, count, updated_at FROM map_marks WHERE account_id = ?1 ORDER BY scene',
    )
    .bind(accountId)
    .all<MarkRow>()
  const scenes: MapMarksResponse['scenes'] = {}
  for (const row of results) {
    scenes[String(row.scene)] = {
      marks: toBase64(blobBytes(row.data)),
      count: row.count,
      updatedAt: row.updated_at,
    }
  }
  return { scenes }
}

/** Tries before a change that keeps meeting another one gives up (409 `marks_busy`). */
const TRIES = 3

/**
 * Applies `add` then `remove` to the account's marks on `scene`: one read of
 * `map` (gdt-map), then the write there and the listener read on `main`
 * (gdt) side by side, so the change still takes two round trips' time (three
 * calls; one batch on one database before the split). 409 `marks_format`
 * when the stored blob is of a format this Worker can't read (it is never
 * overwritten), 422 `too_many_marks` past the per-scene limit. A change
 * that leaves the bytes as they are writes nothing (`changed` false: no
 * live event either). `added`: the count's growth (new count minus old).
 */
export async function changeMapMarks(
  d1: D1Database,
  main: D1Database,
  accountId: number,
  body: { scene: number; add: readonly number[]; remove: readonly number[] },
): Promise<{
  answer: MapMarksPatchResponse
  listeners: Listener[] | undefined
  changed: boolean
  added: number
}> {
  for (let attempt = 0; attempt < TRIES; attempt++) {
    const row = await d1
      .prepare('SELECT data, count, updated_at FROM map_marks WHERE account_id = ?1 AND scene = ?2')
      .bind(accountId, body.scene)
      .first<{ data: unknown; count: number; updated_at: number }>()
    const before = row ? blobBytes(row.data) : null
    const existing = before ? decodeMarks(before) : []
    if (existing === null) {
      throw new ApiError(409, 'marks_format', 'These marks were saved by a newer version')
    }
    const next = mergeMarks(existing, body.add, body.remove)
    if (next.length > MAP_MARK_LIMITS.perScene) {
      throw new ApiError(
        422,
        'too_many_marks',
        `At most ${MAP_MARK_LIMITS.perScene} marks on one map`,
      )
    }
    const data = encodeMarks(next)
    // Nothing to change (marks already there, or not there to remove).
    if (before ? sameBytes(before, data) : next.length === 0) {
      return {
        answer: { count: row?.count ?? 0, updatedAt: row?.updated_at ?? 0 },
        listeners: undefined,
        changed: false,
        added: 0,
      }
    }
    const now = Date.now()
    // Written only over the row read (or where there was none): else read again.
    const write = before
      ? d1
          .prepare(
            `UPDATE map_marks SET data = ?3, count = ?4, updated_at = ?5
             WHERE account_id = ?1 AND scene = ?2 AND data = ?6`,
          )
          .bind(accountId, body.scene, data, next.length, now, before)
      : d1
          .prepare(
            `INSERT INTO map_marks (account_id, scene, data, count, updated_at)
             VALUES (?1, ?2, ?3, ?4, ?5) ON CONFLICT (account_id, scene) DO NOTHING`,
          )
          .bind(accountId, body.scene, data, next.length, now)
    // The write is the outcome: a failed listener read only costs the live event.
    const listening = mapListeners(main, accountId)
    const [written] = await d1.batch([write])
    const listeners = await listening
    if ((written?.meta.changes ?? 0) > 0) {
      return {
        answer: { count: next.length, updatedAt: now },
        listeners: listenerOf(listeners),
        changed: true,
        added: next.length - existing.length,
      }
    }
  }
  throw new ApiError(409, 'marks_busy', 'The marks changed meanwhile. Try again')
}

export function sameBytes(a: Uint8Array, b: Uint8Array): boolean {
  if (a.length !== b.length) return false
  for (let i = 0; i < a.length; i++) if (a[i] !== b[i]) return false
  return true
}
