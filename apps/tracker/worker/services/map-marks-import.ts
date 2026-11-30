/**
 * A player's own marks from HoYoLAB's map (README "Map marks and chests"):
 * the browser sends (HoYoLAB map id, point id) pairs, read from the files the
 * player saved; they are looked up in the private `map_import_ids` table
 * (migration 0047, filled from gi-cdn's id map) and the numbers found are
 * merged into `map_marks` per scene by the same code as the PATCH
 * (services/map-marks.ts: compare-and-swap, the per-scene cap). Nothing of
 * what was posted is kept beyond the marks themselves, and no point id is
 * ever logged.
 */

import type { MapMarksImportResponse } from '@gdt/shared'
import { ApiError } from '../lib/http'
import type { Listener } from './live'
import { changeMapMarks } from './map-marks'

/** Pairs one lookup statement carries (one JSON parameter). */
export const IMPORT_LOOKUP_CHUNK = 4_000

const LOOKUP_SQL = `SELECT i.map AS map, i.point AS point, i.n AS n, i.scene AS scene
  FROM json_each(?2) AS j
  JOIN map_import_ids AS i
    ON i.source = ?1 AND i.map = json_extract(j.value, '$[0]') AND i.point = json_extract(j.value, '$[1]')`

/**
 * Looks the pairs up (one batch: a chunked lookup per `IMPORT_LOOKUP_CHUNK`
 * pairs, plus whether the table has any row at all) and merges what was found.
 * 503 `import_unavailable` when the table is empty (a site without the id map).
 */
export async function importMapMarks(
  d1: D1Database,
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
  const byScene = new Map<number, number[]>()
  let matched = 0
  for (const lookup of lookups) {
    for (const row of lookup.results) {
      matched++
      const list = byScene.get(row.scene) ?? []
      list.push(row.n)
      byScene.set(row.scene, list)
    }
  }
  const scenes: Record<string, number> = {}
  let added = 0
  let listeners: Listener[] | undefined
  for (const [scene, ns] of [...byScene].sort((a, b) => a[0] - b[0])) {
    const change = await changeMapMarks(d1, accountId, { scene, add: ns, remove: [] })
    const sceneAdded = change.added
    scenes[String(scene)] = sceneAdded
    added += sceneAdded
    if (change.changed) listeners = change.listeners
  }
  return {
    answer: {
      matched,
      unknown: pairs.length - matched,
      alreadyMarked: matched - added,
      scenes,
    },
    listeners,
  }
}
