/**
 * The world objects Capture saw on the map (`gi_objects`, gi-objects contract
 * v1; `@gdt/shared` map-objects.ts): ONE `map_objects` row per account and
 * scene, in the `gdt-map` database (services/map-db.ts), every upload or
 * live send that carries `gi_objects` merged in, the newest sighting of each
 * object winning. They only ever take a wrong Found mark off a marker (the
 * browser matches them, data/map-objects.ts). Like the chests
 * (services/map-chests.ts) the merge never runs inside an import: the route
 * hands the upload's objects to mergeObjectsAfter once it has its answer,
 * through `waitUntil` and caught, so nothing in it can fail or slow an
 * upload; a site without `gdt-map` skips it. Every write is a
 * compare-and-swap on the row's bytes, read and done again when another
 * write came first. A row of a format this Worker cannot read is never
 * overwritten. No data version bump: the map's ETag names the store's newest
 * change, and the `map` live event tells open maps to read again.
 */

import {
  clearObject,
  decodeObjectStore,
  encodeObjectStore,
  fitObjectScene,
  mergeObjects,
  objectsFingerprint,
  toBase64,
  type MapObjectsPatchResponse,
  type MapObjectsResponse,
  type NormalizedObjects,
  type ObjectRecord,
  type ObjectStore,
} from '@gdt/shared'
import type { Context } from 'hono'
import type { AppEnv } from '../env'
import { ApiError } from '../lib/http'
import { listenerOf, notifyAccount, type Listener } from './live'
import { mapDb, mapListeners } from './map-db'
import { blobBytes } from './map-marks'

/** The account's rows (?1 the account). */
export const OBJECT_ROWS_SQL = `SELECT scene, data, count, last_key, updated_at
  FROM map_objects WHERE account_id = ?1 ORDER BY scene`

export interface ObjectRow {
  scene: number
  data: unknown
  count: number
  last_key: string
  updated_at: number
}

/** One row a merge writes: `data` null deletes it (nothing left in it). */
interface ObjectWrite {
  scene: number
  /** The bytes read (null: there was no row). */
  before: Uint8Array | null
  data: Uint8Array | null
  count: number
}

export interface ObjectPlan {
  key: string
  writes: ObjectWrite[]
}

function sameBytes(a: Uint8Array, b: Uint8Array): boolean {
  if (a.length !== b.length) return false
  for (let i = 0; i < a.length; i++) if (a[i] !== b[i]) return false
  return true
}

/**
 * What merging `objects` into `rows` writes; null when a row cannot be read
 * (another format, damaged): nothing is merged. A re-send of the same
 * objects (a row's `last_key`) writes nothing. Entries past the account's
 * limits are dropped and a scene is trimmed to fit (fitObjectScene), each
 * logged once.
 */
export async function planObjects(
  rows: readonly ObjectRow[],
  objects: NormalizedObjects,
  accountId = 0,
): Promise<ObjectPlan | null> {
  const key = await objectsFingerprint(objects)
  if (rows.some((row) => row.last_key === key)) return { key, writes: [] }
  const store: ObjectStore = new Map()
  const before = new Map<number, Uint8Array>()
  for (const row of rows) {
    const data = blobBytes(row.data)
    const records = decodeObjectStore(data)
    if (records === null) return null
    store.set(row.scene, records)
    before.set(row.scene, data)
  }
  const merged = mergeObjects(store, objects)
  if (merged.dropped > 0) {
    console.warn('objects_scenes_dropped', JSON.stringify({ accountId, dropped: merged.dropped }))
  }
  const writes: ObjectWrite[] = []
  for (const [scene, records] of merged.store) {
    if (records === store.get(scene)) continue
    const was = before.get(scene) ?? null
    if (records.length === 0) {
      if (was) writes.push({ scene, before: was, data: null, count: 0 })
      continue
    }
    const fitted = fitObjectScene(records)
    if (!fitted) {
      console.warn('objects_scene_too_big', JSON.stringify({ accountId, scene }))
      continue
    }
    if (fitted.trimmed > 0) {
      console.warn(
        'objects_scene_trimmed',
        JSON.stringify({ accountId, scene, trimmed: fitted.trimmed }),
      )
    }
    if (was && sameBytes(was, fitted.bytes)) continue
    writes.push({ scene, before: was, data: fitted.bytes, count: fitted.records.length })
  }
  return { key, writes }
}

/** The plan's writes, each only over the row it read (or where there was none). */
function objectStatements(
  d1: D1Database,
  accountId: number,
  plan: ObjectPlan,
  now: number,
): D1PreparedStatement[] {
  return plan.writes.map((write) => {
    if (write.data === null) {
      return d1
        .prepare('DELETE FROM map_objects WHERE account_id = ?1 AND scene = ?2 AND data = ?3')
        .bind(accountId, write.scene, write.before)
    }
    if (write.before) {
      return d1
        .prepare(
          `UPDATE map_objects SET data = ?3, count = ?4, last_key = ?5, updated_at = ?6
           WHERE account_id = ?1 AND scene = ?2 AND data = ?7`,
        )
        .bind(accountId, write.scene, write.data, write.count, plan.key, now, write.before)
    }
    return d1
      .prepare(
        `INSERT INTO map_objects (account_id, scene, data, count, last_key, updated_at)
         VALUES (?1, ?2, ?3, ?4, ?5, ?6) ON CONFLICT (account_id, scene) DO NOTHING`,
      )
      .bind(accountId, write.scene, write.data, write.count, plan.key, now)
  })
}

/** Tries before a merge that keeps meeting another write gives up. */
const TRIES = 3

export interface ObjectsMerged {
  /** Whether the merge wrote to the store. */
  changed: boolean
  listener?: Listener[]
}

/**
 * The merge on its own, never inside an import's batches: one read of `d1`
 * (gdt-map); when something changes, one batch there with the writes
 * (compare-and-swap on each row's bytes) beside the listener read on `main`
 * (gdt; its failure only costs the live event). Read and planned again
 * when another write came first.
 */
export async function mergeObjectsAlone(
  d1: D1Database,
  main: D1Database,
  accountId: number,
  objects: NormalizedObjects,
): Promise<ObjectsMerged> {
  for (let attempt = 0; attempt < TRIES; attempt++) {
    const { results } = await d1.prepare(OBJECT_ROWS_SQL).bind(accountId).all<ObjectRow>()
    const plan = await planObjects(results, objects, accountId)
    if (!plan) {
      console.warn('objects_unreadable', JSON.stringify({ accountId }))
      return { changed: false }
    }
    if (plan.writes.length === 0) return { changed: false }
    const listening = mapListeners(main, accountId)
    const statements = objectStatements(d1, accountId, plan, Date.now())
    const written = await d1.batch(statements)
    const listener = listenerOf(await listening)
    if (written.every((result) => (result.meta.changes ?? 0) > 0)) {
      return { changed: true, listener }
    }
  }
  console.warn('objects_busy', JSON.stringify({ accountId }))
  return { changed: false }
}

/**
 * An upload's objects merged after its answer (like mergeChestsAfter):
 * through `waitUntil`, caught, nothing on a site without `gdt-map` or an
 * upload without objects. The live `map` event goes out when the merge
 * changed something, unless `quiet` (a website import run announces once at
 * its end, and the map reads the objects again on the data version). Returns
 * the work, or null.
 */
export function mergeObjectsAfter(
  c: Context<AppEnv>,
  accountId: number,
  objects: NormalizedObjects | undefined,
  options: { userId: number; quiet?: boolean },
): Promise<void> | null {
  const map = mapDb(c.env)
  if (!objects || !map) return null
  const work = (async () => {
    try {
      const merged = await mergeObjectsAlone(map, c.env.DB, accountId, objects)
      if (merged.changed && !options.quiet) {
        notifyAccount(c, merged.listener, { type: 'map', accountId }, options.userId)
      }
    } catch (error) {
      console.warn('objects_failed', JSON.stringify({ accountId }), String(error))
    }
  })()
  try {
    c.executionCtx.waitUntil(work)
  } catch {
    // No execution context (a direct app.fetch in a test): the promise still runs.
  }
  return work
}

/** Every scene of the account's store (GET …/map-objects). */
export async function readMapObjects(
  d1: D1Database,
  accountId: number,
): Promise<MapObjectsResponse> {
  const { results } = await d1.prepare(OBJECT_ROWS_SQL).bind(accountId).all<ObjectRow>()
  const scenes: MapObjectsResponse['scenes'] = {}
  for (const row of results) {
    scenes[String(row.scene)] = {
      data: toBase64(blobBytes(row.data)),
      count: row.count,
      updatedAt: row.updated_at,
    }
  }
  return { scenes }
}

/** The newest change of the store (ms, 0 when empty): the GET's ETag names it. */
export const objectsUpdatedAt = (answer: MapObjectsResponse): number =>
  Object.values(answer.scenes).reduce((max, scene) => Math.max(max, scene.updatedAt), 0)

/**
 * A hand clear of some objects of one scene (PATCH …/map-objects: "Mark
 * found" on a marker they kept unmarked): one read of `d1` (gdt-map), then
 * the compare-and-swap write beside the listener read on `main` (gdt); read
 * again when another write came first. Objects the row does not have (or
 * cleared already) are skipped; a clear that clears nothing writes nothing.
 * 409 `objects_format` for a row of a format this Worker cannot read (never
 * overwritten), 409 `objects_busy` after three lost swaps.
 */
export async function clearMapObjects(
  d1: D1Database,
  main: D1Database,
  accountId: number,
  body: { scene: number; objects: [number, number][] },
): Promise<{ answer: MapObjectsPatchResponse; listeners: Listener[] | undefined }> {
  const wanted = new Set(body.objects.map(([group, config]) => `${group}:${config}`))
  for (let attempt = 0; attempt < TRIES; attempt++) {
    const row = await d1
      .prepare(
        'SELECT data, count, updated_at FROM map_objects WHERE account_id = ?1 AND scene = ?2',
      )
      .bind(accountId, body.scene)
      .first<{ data: unknown; count: number; updated_at: number }>()
    if (!row) {
      return {
        answer: { scene: body.scene, count: 0, cleared: 0, updatedAt: 0 },
        listeners: undefined,
      }
    }
    const before = blobBytes(row.data)
    const records = decodeObjectStore(before)
    if (records === null) {
      throw new ApiError(409, 'objects_format', 'These objects were saved by a newer version')
    }
    const now = Date.now()
    let cleared = 0
    const next: ObjectRecord[] = records.map((record) => {
      if (!wanted.has(`${record.group}:${record.config}`)) return record
      const changed = clearObject(record, Math.floor(now / 1000))
      if (!changed) return record
      cleared++
      return changed
    })
    if (cleared === 0) {
      return {
        answer: { scene: body.scene, count: row.count, cleared: 0, updatedAt: row.updated_at },
        listeners: undefined,
      }
    }
    const listening = mapListeners(main, accountId)
    const written = await d1
      .prepare(
        `UPDATE map_objects SET data = ?3, updated_at = ?4
         WHERE account_id = ?1 AND scene = ?2 AND data = ?5`,
      )
      .bind(accountId, body.scene, encodeObjectStore(next), now, before)
      .run()
    const listeners = listenerOf(await listening)
    if ((written.meta.changes ?? 0) > 0) {
      return {
        answer: { scene: body.scene, count: next.length, cleared, updatedAt: now },
        listeners,
      }
    }
  }
  throw new ApiError(409, 'objects_busy', 'The objects changed meanwhile. Try again')
}
