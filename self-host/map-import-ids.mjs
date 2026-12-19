// HoYoLAB's map points to our marker numbers, for "Import from HoYoLAB's map"
// and the point cards' HoYoLAB guides: reads map-import-ids.json and prints the
// SQL that fills `map_import_ids` in gdt-map. self-host/start.sh runs it when
// the file changed; by hand for another database:
//
//   node self-host/map-import-ids.mjs > ids.sql
//   wrangler d1 execute MAP_DB --local --file ids.sql   (from apps/tracker)
//
// The file is written by gi-cdn (`pnpm run markers-import-ids --public`) after
// a marker build adds numbers; numbers are never reused, so an older file only
// lacks the newest points.

import { readFileSync, realpathSync } from 'node:fs'
import { fileURLToPath } from 'node:url'

const ROWS_PER_STATEMENT = 500

/** `[map, point, n, scene]` for every point. */
export function importIdRows(table) {
  if (table.v !== 1) throw new Error(`map-import-ids.json has version ${table.v}, not 1`)
  const rows = []
  for (const [map, scene, first, points] of table.runs) {
    let point = 0
    points.split(',').forEach((step, i) => {
      point += Number(step)
      rows.push([map, point, first + i, scene])
    })
  }
  const bad = rows.find((row) => !row.every((x) => Number.isSafeInteger(x) && x > 0))
  if (bad) throw new Error(`map-import-ids.json holds a bad point: ${bad}`)
  if (rows.length !== table.rows) {
    throw new Error(`map-import-ids.json holds ${rows.length} points, not ${table.rows}`)
  }
  return rows
}

export function importIdSql(table) {
  if (!/^[a-z]$/.test(table.source)) throw new Error(`unknown source ${table.source}`)
  const rows = importIdRows(table)
  const statements = []
  for (let i = 0; i < rows.length; i += ROWS_PER_STATEMENT) {
    const values = rows
      .slice(i, i + ROWS_PER_STATEMENT)
      .map((row) => `('${table.source}',${row.join()})`)
    statements.push(
      `INSERT OR REPLACE INTO map_import_ids (source, map, point, n, scene) VALUES\n${values.join(',\n')};\n`,
    )
  }
  return statements.join('')
}

if (process.argv[1] && realpathSync(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const file = new URL('map-import-ids.json', import.meta.url)
  process.stdout.write(importIdSql(JSON.parse(readFileSync(file, 'utf8'))))
}
