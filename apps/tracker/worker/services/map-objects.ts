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
 *
 * From 1.21.20 every write also carries the row's change in the shared
 * object list (services/map-object-pool.ts), in the same guarded batch.
 */

import {
  OBJECT_LIMITS,
  POOL_OBJECT_MIN_ACCOUNTS,
  clearObject,
  decodeObjectStore,
  handObject,
  unclearObject,
  type PoolObjectDelta,
  encodeObjectStore,
  fitObjectScene,
  mergeObjects,
  objectScenesRead,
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
import { listenerOf, listenerStatement, notifyAccount, type Listener } from './live'
import { mapDb, mapListeners } from './map-db'
import { blobBytes } from './map-marks'
import {
  isObjectGuardConflict,
  objectGuardStatement,
  objectPoolStatements,
  rowObjectDelta,
} from './map-object-pool'
import { OWNER_SHARES_SQL, ownerShares } from './map-pool'

/** The account's rows (?1 the account). */
export const OBJECT_ROWS_SQL = `SELECT scene, data, count, last_key, updated_at
  FROM map_objects WHERE account_id = ?1 ORDER BY scene`

/**
 * What a merge reads (?1 the account, ?2 a JSON list of scenes): those
 * scenes' rows only, and one more row of scene -1 whose `count` is how many
 * rows the account has in all (the scene limit), never their bytes.
 */
export const OBJECT_SCENES_SQL = `SELECT scene, data, count, last_key, updated_at, pooled
  FROM map_objects WHERE account_id = ?1 AND scene IN (SELECT value FROM json_each(?2))
  UNION ALL SELECT -1, NULL, count(*), '', 0, 0 FROM map_objects WHERE account_id = ?1`

export interface ObjectRow {
  scene: number
  data: unknown
  count: number
  last_key: string
  updated_at: number
  /** 1 while its part is counted in the shared object list (services/map-object-pool.ts). */
  pooled?: number
}

/** The read a merge of `objects` makes (OBJECT_SCENES_SQL): the scenes it names and scene 0. */
export function objectRowsStatement(
  d1: D1Database,
  accountId: number,
  objects: NormalizedObjects,
): D1PreparedStatement {
  return d1.prepare(OBJECT_SCENES_SQL).bind(accountId, JSON.stringify(objectScenesRead(objects)))
}

/** OBJECT_SCENES_SQL's answer as the rows read and the account's row count. */
export function objectRowsRead(results: readonly ObjectRow[]): {
  rows: ObjectRow[]
  total: number
} {
  const rows = results.filter((row) => row.scene !== -1).sort((a, b) => a.scene - b.scene)
  const total = Number(results.find((row) => row.scene === -1)?.count ?? rows.length)
  return { rows, total: Math.max(total, rows.length) }
}

/** One row a merge writes: `data` null deletes it (nothing left in it). */
interface ObjectWrite {
  scene: number
  /** The bytes read (null: there was no row). */
  before: Uint8Array | null
  /** Their records (null: there was no row). */
  beforeRecords: ObjectRecord[] | null
  /** The row's `pooled` as read (0 when there was no row). */
  pooled: number
  data: Uint8Array | null
  /** The records written (null: deleted). */
  records: ObjectRecord[] | null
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
 * logged once. `rows` may be part of the account's rows (objectRowsRead);
 * `total` is then how many it has in all.
 */
export async function planObjects(
  rows: readonly ObjectRow[],
  objects: NormalizedObjects,
  accountId = 0,
  total = rows.length,
): Promise<ObjectPlan | null> {
  const key = await objectsFingerprint(objects)
  if (rows.some((row) => row.last_key === key)) return { key, writes: [] }
  const store: ObjectStore = new Map()
  const before = new Map<number, Uint8Array>()
  const pooled = new Map<number, number>()
  for (const row of rows) {
    const data = blobBytes(row.data)
    const records = decodeObjectStore(data)
    if (records === null) return null
    store.set(row.scene, records)
    before.set(row.scene, data)
    pooled.set(row.scene, Number(row.pooled ?? 0) === 1 ? 1 : 0)
  }
  const merged = mergeObjects(store, objects, total)
  if (merged.dropped > 0) {
    console.warn('objects_scenes_dropped', JSON.stringify({ accountId, dropped: merged.dropped }))
  }
  const writes: ObjectWrite[] = []
  for (const [scene, records] of merged.store) {
    if (records === store.get(scene)) continue
    const was = before.get(scene) ?? null
    const head = {
      scene,
      before: was,
      beforeRecords: store.get(scene) ?? null,
      pooled: pooled.get(scene) ?? 0,
    }
    if (records.length === 0) {
      if (was) writes.push({ ...head, data: null, records: null, count: 0 })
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
    writes.push({
      ...head,
      data: fitted.bytes,
      records: fitted.records,
      count: fitted.records.length,
    })
  }
  return { key, writes }
}

/** Whether a merge's batch failed on its guard (a row changed meanwhile): read again. */
export const isObjectsConflict = isObjectGuardConflict

/**
 * Each written row's `pooled` after it (1 when the owner shares; kept as
 * read when the switch could not be read, `share` null; 0 for a deleted
 * row) and the shared list's difference over every written row.
 */
export function objectPoolPlan(
  plan: ObjectPlan,
  share: boolean | null,
): { pooled: number[]; delta: PoolObjectDelta[] } {
  let delta: PoolObjectDelta[] = []
  const pooled: number[] = []
  for (const write of plan.writes) {
    const was = write.before ? write.pooled : 0
    const now = write.data === null ? 0 : share === null ? was : share ? 1 : 0
    pooled.push(now)
    delta = rowObjectDelta(
      delta,
      write.scene,
      write.beforeRecords,
      was === 1,
      write.records,
      now === 1,
    )
  }
  return { pooled, delta }
}

/**
 * The plan's writes behind their guard (services/map-object-pool.ts: when
 * a row the plan was made from is no longer what was read, bytes or
 * `pooled`, the whole batch is rolled back, as the chests' figures do:
 * never half a merge, records moving from scene 0 deleted there but not
 * written to their scene), with the shared list's difference in the same
 * batch. Each write also only over the row it read (or where there was none).
 */
function objectStatements(
  d1: D1Database,
  accountId: number,
  plan: ObjectPlan,
  share: boolean | null,
  now: number,
): D1PreparedStatement[] {
  const { pooled, delta } = objectPoolPlan(plan, share)
  const pool = objectPoolStatements(d1, delta)
  const writes = plan.writes.map((write, i) => {
    if (write.data === null) {
      return d1
        .prepare('DELETE FROM map_objects WHERE account_id = ?1 AND scene = ?2 AND data = ?3')
        .bind(accountId, write.scene, write.before)
    }
    if (write.before) {
      return d1
        .prepare(
          `UPDATE map_objects SET data = ?3, count = ?4, last_key = ?5, updated_at = ?6, pooled = ?8
           WHERE account_id = ?1 AND scene = ?2 AND data = ?7`,
        )
        .bind(
          accountId,
          write.scene,
          write.data,
          write.count,
          plan.key,
          now,
          write.before,
          pooled[i] ?? 0,
        )
    }
    return d1
      .prepare(
        `INSERT INTO map_objects (account_id, scene, data, count, last_key, updated_at, pooled)
         VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7) ON CONFLICT (account_id, scene) DO NOTHING`,
      )
      .bind(accountId, write.scene, write.data, write.count, plan.key, now, pooled[i] ?? 0)
  })
  const guards = plan.writes.map((w) => ({ scene: w.scene, before: w.before, pooled: w.pooled }))
  return [objectGuardStatement(d1, accountId, guards), ...pool.head, ...writes, ...pool.tail]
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
    console.warn('objects_share_failed', JSON.stringify({ accountId }), String(error))
    return { share: null, listener: undefined }
  }
}

/** Tries before a merge that keeps meeting another write gives up. */
const TRIES = 3

export interface ObjectsMerged {
  /** Whether the merge wrote to the store. */
  changed: boolean
  listener?: Listener[]
}

/** What the caller already read on `main`: the listeners, and the owner's switch when known. */
export interface ObjectsReadAlready {
  listener: Listener[] | undefined
  /** Undefined: not read (the merge reads it alone). */
  share?: boolean | null
}

/**
 * The merge on its own, never inside an import's batches: one read of `d1`
 * (gdt-map: only the scenes the objects name and scene 0, objectRowsStatement);
 * when something changes, one batch there with the writes behind their guard
 * (objectGuardStatement: a row changed since it was read rolls the whole batch
 * back) beside the listener read on `main` (gdt; its failure only costs the
 * live event; read once however many tries). Read and planned again when
 * another write came first.
 *
 * `rows`: the caller's own read of objectRowsStatement (in a batch beside
 * the chests' read: a live send with both), used in place of the first
 * read. `listener`: the account's listeners (and the owner's switch) when
 * the caller read them already (the chests' merge of the same send), so
 * they are not read again. A merge that writes reads the owner's switch
 * (`mapShare`) before its batch, beside the listeners, in one round trip,
 * and again on each retry (also when the caller gave it): a switch turned
 * off meanwhile reconciled the row, and the retry must not count it again.
 */
export async function mergeObjectsAlone(
  d1: D1Database,
  main: D1Database,
  accountId: number,
  objects: NormalizedObjects,
  options: { rows?: ObjectRow[]; listener?: ObjectsReadAlready } = {},
): Promise<ObjectsMerged> {
  let known: { share: boolean | null; listener: Listener[] | undefined } | undefined
  for (let attempt = 0; attempt < TRIES; attempt++) {
    const read =
      attempt === 0 && options.rows
        ? options.rows
        : (await objectRowsStatement(d1, accountId, objects).all<ObjectRow>()).results
    const { rows, total } = objectRowsRead(read)
    const plan = await planObjects(rows, objects, accountId, total)
    if (!plan) {
      console.warn('objects_unreadable', JSON.stringify({ accountId }))
      return { changed: false }
    }
    if (plan.writes.length === 0) return { changed: false }
    if (!known) {
      const given = options.listener
      known =
        given && given.share !== undefined
          ? { share: given.share, listener: given.listener }
          : given
            ? { share: await ownerShares(main, accountId), listener: given.listener }
            : await shareAndListeners(main, accountId)
    } else if (attempt > 0) {
      // A retry: the switch may have changed (and reconciled the row) since it was read.
      known = { ...known, share: await ownerShares(main, accountId) }
    }
    try {
      await d1.batch(objectStatements(d1, accountId, plan, known.share, Date.now()))
    } catch (error) {
      // A row changed since it was read: nothing was written; read and plan again.
      if (isObjectsConflict(error)) continue
      throw error
    }
    return { changed: true, listener: known.listener }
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
 * How many of the new hand records `made` fit beside the scene's `kept`
 * records within the store's limits (as fitObjectScene: OBJECT_LIMITS.perScene
 * records, OBJECT_LIMITS.sceneBytes bytes), and the blob with them. Hand
 * records go first: `kept` (Capture's sightings among them) is never trimmed
 * for them. Null when none fits.
 */
export function fitHandRecords(
  kept: readonly ObjectRecord[],
  made: readonly ObjectRecord[],
): { made: number; bytes: Uint8Array } | null {
  let n = Math.min(made.length, Math.max(0, OBJECT_LIMITS.perScene - kept.length))
  for (let round = 0; n > 0 && round < 16; round++) {
    const bytes = encodeObjectStore([...kept, ...made.slice(0, n)])
    if (bytes.length <= OBJECT_LIMITS.sceneBytes) return { made: n, bytes }
    n = Math.min(n - 1, Math.floor(n * (OBJECT_LIMITS.sceneBytes / bytes.length) * 0.95))
  }
  return null
}

/**
 * A hand change of some objects of one scene (PATCH …/map-objects):
 *
 * - `found` true (the default; "Mark found"): an object the row has is kept
 *   and dismissed (clearObject), so the next sighting in the same state does
 *   not unmark it again; an object it does not have is made by hand
 *   (handObject, from 1.21.20) when the shared object list shows it (seen by
 *   POOL_OBJECT_MIN_ACCOUNTS accounts; its family and place come from there;
 *   a pin of players' Capture), else skipped; also skipped past the store's
 *   limits (a new row past OBJECT_LIMITS.scenes, a scene past its size:
 *   fitHandRecords, never trimming a sighting for a hand record).
 * - `found` false ("Mark not found", from 1.21.20): a hand-made record goes,
 *   a dismissed sighting is no longer dismissed (unclearObject); a sighting
 *   Capture saw done stays.
 *
 * Neither changes the row's part in the shared list (a hand record is never
 * counted, a dismissal is no state), so the write carries no list change and
 * keeps `pooled`. One read of `d1` (gdt-map), then the compare-and-swap write
 * beside the listener read on `main` (gdt); read again when another write
 * came first. A change that changes nothing writes nothing. 409
 * `objects_format` for a row of a format this Worker cannot read (never
 * overwritten), 409 `objects_busy` after three lost swaps.
 */
export async function clearMapObjects(
  d1: D1Database,
  main: D1Database,
  accountId: number,
  body: { scene: number; objects: [number, number][]; found?: boolean },
): Promise<{ answer: MapObjectsPatchResponse; listeners: Listener[] | undefined }> {
  const found = body.found ?? true
  const wanted = new Set(body.objects.map(([group, config]) => `${group}:${config}`))
  for (let attempt = 0; attempt < TRIES; attempt++) {
    const [rowRead, poolRead, rowsRead] = await d1.batch<Record<string, unknown>>([
      d1
        .prepare(
          'SELECT data, count, updated_at FROM map_objects WHERE account_id = ?1 AND scene = ?2',
        )
        .bind(accountId, body.scene),
      // Only objects the public list shows (POOL_OBJECT_MIN_ACCOUNTS): a pin the map can draw.
      d1
        .prepare(
          `SELECT object, family, gadget, x, y, z FROM map_pool_objects
            WHERE scene = ?1 AND object IN (SELECT value FROM json_each(?2)) AND seen >= ?3
            ORDER BY object`,
        )
        .bind(
          body.scene,
          JSON.stringify(found && body.scene > 0 ? [...wanted] : []),
          POOL_OBJECT_MIN_ACCOUNTS,
        ),
      // The account's rows in all: a hand record never makes a row past OBJECT_LIMITS.scenes.
      d1.prepare('SELECT count(*) AS n FROM map_objects WHERE account_id = ?1').bind(accountId),
    ])
    const row = rowRead!.results[0] as
      | { data: unknown; count: number; updated_at: number }
      | undefined
    const before = row ? blobBytes(row.data) : null
    const records = before ? decodeObjectStore(before) : []
    if (records === null) {
      throw new ApiError(409, 'objects_format', 'These objects were saved by a newer version')
    }
    const nowMs = Date.now()
    const now = Math.floor(nowMs / 1000)
    let cleared = 0
    const next: ObjectRecord[] = []
    const have = new Set<string>()
    for (const record of records) {
      const key = `${record.group}:${record.config}`
      have.add(key)
      if (!wanted.has(key)) {
        next.push(record)
        continue
      }
      const changed = found ? clearObject(record, now) : unclearObject(record, now)
      if (changed === undefined || (found && changed === null)) {
        next.push(record)
        continue
      }
      cleared++
      if (changed) next.push(changed)
    }
    const made: ObjectRecord[] = []
    if (found) {
      for (const pooled of poolRead!.results) {
        const key = String(pooled.object)
        if (have.has(key) || !wanted.has(key)) continue
        const [group, config] = key.split(':').map(Number) as [number, number]
        made.push(
          handObject(
            {
              group,
              config,
              family: Number(pooled.family),
              gadget: Number(pooled.gadget ?? 0),
              x: Number(pooled.x),
              y: Number(pooled.y),
              z: Number(pooled.z),
            },
            now,
          ),
        )
      }
    }
    let data: Uint8Array | null = null
    if (made.length > 0) {
      const rows = Number((rowsRead!.results[0] as { n?: unknown } | undefined)?.n ?? 0)
      const room =
        before !== null || (body.scene <= OBJECT_LIMITS.maxScene && rows < OBJECT_LIMITS.scenes)
      const fitted = room ? fitHandRecords(next, made) : null
      if (fitted) {
        cleared += fitted.made
        next.push(...made.slice(0, fitted.made))
        data = fitted.bytes
      }
      if (!fitted || fitted.made < made.length) {
        console.warn(
          'objects_hand_dropped',
          JSON.stringify({
            accountId,
            scene: body.scene,
            dropped: made.length - (fitted?.made ?? 0),
          }),
        )
      }
    }
    if (cleared === 0) {
      return {
        answer: {
          scene: body.scene,
          count: row?.count ?? 0,
          cleared: 0,
          updatedAt: row?.updated_at ?? 0,
        },
        listeners: undefined,
      }
    }
    const listening = mapListeners(main, accountId)
    data ??= encodeObjectStore(next)
    const written = before
      ? await d1
          .prepare(
            `UPDATE map_objects SET data = ?3, count = ?4, updated_at = ?5
             WHERE account_id = ?1 AND scene = ?2 AND data = ?6`,
          )
          .bind(accountId, body.scene, data, next.length, nowMs, before)
          .run()
      : await d1
          .prepare(
            `INSERT INTO map_objects (account_id, scene, data, count, last_key, updated_at, pooled)
             VALUES (?1, ?2, ?3, ?4, '', ?5, 0) ON CONFLICT (account_id, scene) DO NOTHING`,
          )
          .bind(accountId, body.scene, data, next.length, nowMs)
          .run()
    const listeners = listenerOf(await listening)
    if ((written.meta.changes ?? 0) > 0) {
      return {
        answer: { scene: body.scene, count: next.length, cleared, updatedAt: nowMs },
        listeners,
      }
    }
  }
  throw new ApiError(409, 'objects_busy', 'The objects changed meanwhile. Try again')
}
