/**
 * A player's own marks from HoYoLAB's map (README "Map marks and chests"):
 * the browser sends (HoYoLAB map id, point id) pairs, read from the files the
 * player saved; they are looked up in the `map_import_ids` table
 * (`gdt-map`, migrations-map/0000, filled from self-host/map-import-ids.json) and the numbers found are
 * merged into `map_marks` per scene like the PATCH (services/map-marks.ts:
 * compare-and-swap, the per-scene cap). Every touched scene is read and
 * checked before anything is written, so a refusal (the cap, a newer format)
 * writes nothing. Nothing of what was posted is kept beyond the marks
 * themselves, and no point id is ever logged.
 */

import {
  MAP_MARK_LIMITS,
  decodeMarks,
  encodeMarks,
  mergeMarks,
  type MapMarksImportResponse,
} from '@gdt/shared'
import { ApiError } from '../lib/http'
import { listenerOf, type Listener } from './live'
import { mapListeners } from './map-db'
import { blobBytes, changeMapMarks, sameBytes } from './map-marks'

/** Pairs one lookup statement carries (one JSON parameter). */
export const IMPORT_LOOKUP_CHUNK = 4_000

/**
 * The pairs drive the lookup: CROSS JOIN keeps `json_each` as SQLite's outer
 * loop, so each pair is one primary-key search (`SCAN j`, then `SEARCH i
 * USING PRIMARY KEY (source=? AND map=? AND point=?)`). A plain JOIN let the
 * planner scan the whole id table once per pair.
 */
export const LOOKUP_SQL = `SELECT i.map AS map, i.point AS point, i.n AS n, i.scene AS scene
  FROM json_each(?2) AS j
  CROSS JOIN map_import_ids AS i
    ON i.source = ?1 AND i.map = json_extract(j.value, '$[0]') AND i.point = json_extract(j.value, '$[1]')`

interface SceneRow {
  scene: number
  data: unknown
}

/** One scene's planned write: the numbers found, the row read (null: none) and the merged marks. */
interface ScenePlan {
  scene: number
  ns: number[]
  before: Uint8Array | null
  existing: number
  next: number[]
}

/**
 * Looks the pairs up (one batch: a chunked lookup per `IMPORT_LOOKUP_CHUNK`
 * pairs, plus whether the table has any row at all), reads every touched
 * scene (one statement), refuses before writing when one would pass the
 * per-scene cap (422) or holds a newer format (409), then writes every scene
 * in one batch, with the listener read on `main` (gdt) beside it. All of it
 * but the listener read is on `d1` (gdt-map): three round trips' time, as
 * before the split (four calls). A scene whose compare-and-swap lost is
 * merged again like the PATCH; if that still fails it is listed in `failed`
 * (answer 200). 503 `import_unavailable` when the table is empty (a site
 * without the id map).
 */
export async function importMapMarks(
  d1: D1Database,
  main: D1Database,
  accountId: number,
  source: string,
  points: readonly (readonly [number, number])[],
): Promise<{ answer: MapMarksImportResponse; listeners: Listener[] | undefined }> {
  const unique = new Map<string, readonly [number, number]>()
  for (const pair of points) unique.set(`${pair[0]}:${pair[1]}`, pair)
  const pairs = [...unique.values()]
  const statements: D1PreparedStatement[] = [
    d1.prepare('SELECT 1 AS any FROM map_import_ids WHERE source = ?1 LIMIT 1').bind(source),
  ]
  for (let i = 0; i < pairs.length; i += IMPORT_LOOKUP_CHUNK) {
    statements.push(
      d1.prepare(LOOKUP_SQL).bind(source, JSON.stringify(pairs.slice(i, i + IMPORT_LOOKUP_CHUNK))),
    )
  }
  const [present, ...lookups] = await d1.batch<{ any?: number; n: number; scene: number }>(
    statements,
  )
  if (!present?.results.length) {
    throw new ApiError(503, 'import_unavailable', 'Importing marks is not available on this site')
  }
  const byScene = new Map<number, Set<number>>()
  let matched = 0
  for (const lookup of lookups) {
    for (const row of lookup.results) {
      matched++
      const set = byScene.get(row.scene) ?? new Set<number>()
      set.add(row.n)
      byScene.set(row.scene, set)
    }
  }
  const answer: MapMarksImportResponse = {
    matched,
    unknown: pairs.length - matched,
    alreadyMarked: 0,
    scenes: {},
  }
  if (!byScene.size) return { answer, listeners: undefined }

  // Every touched scene, read and checked before anything is written.
  const sceneIds = [...byScene.keys()].sort((a, b) => a - b)
  const { results: rows } = await d1
    .prepare(
      `SELECT scene, data FROM map_marks
       WHERE account_id = ?1 AND scene IN (SELECT value FROM json_each(?2))`,
    )
    .bind(accountId, JSON.stringify(sceneIds))
    .all<SceneRow>()
  const held = new Map(rows.map((row) => [row.scene, row]))
  const plans: ScenePlan[] = []
  for (const scene of sceneIds) {
    const ns = [...byScene.get(scene)!]
    const row = held.get(scene)
    const before = row ? blobBytes(row.data) : null
    const existing = before ? decodeMarks(before) : []
    if (existing === null) {
      throw new ApiError(409, 'marks_format', 'These marks were saved by a newer version')
    }
    const next = mergeMarks(existing, ns, [])
    if (next.length > MAP_MARK_LIMITS.perScene) {
      throw new ApiError(
        422,
        'too_many_marks',
        `At most ${MAP_MARK_LIMITS.perScene} marks on one map`,
      )
    }
    plans.push({ scene, ns, before, existing: existing.length, next })
  }

  // One batch: a compare-and-swap write per scene that changes, and the listeners.
  const now = Date.now()
  const writes: { scene: number; statement: D1PreparedStatement }[] = []
  for (const plan of plans) {
    const data = encodeMarks(plan.next)
    if (plan.before ? sameBytes(plan.before, data) : plan.next.length === 0) continue
    const statement = plan.before
      ? d1
          .prepare(
            `UPDATE map_marks SET data = ?3, count = ?4, updated_at = ?5
             WHERE account_id = ?1 AND scene = ?2 AND data = ?6`,
          )
          .bind(accountId, plan.scene, data, plan.next.length, now, plan.before)
      : d1
          .prepare(
            `INSERT INTO map_marks (account_id, scene, data, count, updated_at)
             VALUES (?1, ?2, ?3, ?4, ?5) ON CONFLICT (account_id, scene) DO NOTHING`,
          )
          .bind(accountId, plan.scene, data, plan.next.length, now)
    writes.push({ scene: plan.scene, statement })
  }
  const lost = new Set<number>()
  let listeners: Listener[] | undefined
  if (writes.length) {
    // The writes are the outcome: a failed listener read only costs the live event.
    const reading = mapListeners(main, accountId)
    const results = await d1.batch(writes.map((w) => w.statement))
    const listening = await reading
    writes.forEach((w, i) => {
      if ((results[i]?.meta.changes ?? 0) === 0) lost.add(w.scene)
    })
    if (lost.size < writes.length) listeners = listenerOf(listening)
  }

  const failed: number[] = []
  for (const plan of plans) {
    let added = plan.next.length - plan.existing
    if (lost.has(plan.scene)) {
      // Another change got there first: merge again like the PATCH (with its retries).
      try {
        const change = await changeMapMarks(d1, main, accountId, {
          scene: plan.scene,
          add: plan.ns,
          remove: [],
        })
        added = change.added
        if (change.changed) listeners = change.listeners
      } catch (error) {
        if (!(error instanceof ApiError)) throw error
        failed.push(plan.scene)
        continue
      }
    }
    answer.scenes[String(plan.scene)] = added
    // Distinct marker numbers there already (two points of one marker are one mark).
    answer.alreadyMarked += plan.ns.length - added
  }
  if (failed.length) answer.failed = failed
  return { answer, listeners }
}
