import { describe, expect, it } from 'vitest'
import table from '../../../../../self-host/map-import-ids.json'
import {
  importIdRows,
  importIdSql,
  type ImportIdsTable,
} from '../../../../../self-host/map-import-ids.mjs'

/** What a self-hosted site fills `map_import_ids` from (self-host/start.sh). */
describe('the public HoYoLAB id table', () => {
  const small: ImportIdsTable = {
    v: 1,
    source: 'h',
    rows: 4,
    runs: [
      [2, 3, 1, '12,-2'],
      [2, 3, 4, '99'],
      [7, 5, 5, '5'],
    ],
  }

  it('reads runs of neighbouring numbers', () => {
    expect(importIdRows(small)).toEqual([
      [2, 12, 1, 3],
      [2, 10, 2, 3],
      [2, 99, 4, 3],
      [7, 5, 5, 5],
    ])
    expect(importIdSql(small)).toBe(
      'INSERT OR REPLACE INTO map_import_ids (source, map, point, n, scene) VALUES\n' +
        "('h',2,12,1,3),\n('h',2,10,2,3),\n('h',2,99,4,3),\n('h',7,5,5,5);\n",
    )
  })

  it('refuses a damaged file instead of filling the table wrong', () => {
    expect(() => importIdRows({ ...small, rows: 5 })).toThrow(/4 points, not 5/)
    expect(() => importIdRows({ ...small, v: 2 })).toThrow(/version 2/)
    expect(() => importIdRows({ ...small, runs: [[2, 3, 1, '12,x']] })).toThrow(/bad point/)
    expect(() => importIdSql({ ...small, source: "h'" })).toThrow(/unknown source/)
  })

  it('holds every point and every number once', () => {
    const rows = importIdRows(table as unknown as ImportIdsTable)
    expect(rows.length).toBeGreaterThan(90_000)
    expect(new Set(rows.map((r) => `${r[0]}:${r[1]}`)).size).toBe(rows.length)
    expect(new Set(rows.map((r) => r[2])).size).toBe(rows.length)
    // One scene per HoYoLAB map.
    expect(new Set(rows.map((r) => `${r[0]}:${r[3]}`)).size).toBe(
      new Set(rows.map((r) => r[0])).size,
    )
  })
})
