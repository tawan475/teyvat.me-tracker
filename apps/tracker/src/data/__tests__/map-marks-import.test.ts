import { describe, expect, it } from 'vitest'
import {
  HOYOLAB_MAP_IDS,
  MAP_IMPORT_LIMITS,
  combineMarkImports,
  looksLikeCredential,
  markListUrl,
  readMarkImport,
  type MarkImportPart,
} from '../map-marks-import'

/** A body of HoYoLAB's mark list, with made-up ids. */
const body = (map: number, rows: [point: number, label: number][]) => ({
  retcode: 0,
  message: 'OK',
  data: {
    list: rows.map(([point, label], i) => ({
      point_id: point,
      map_id: map,
      id: 900000 + i,
      fresh_end_time: 2288912640,
      label_id: label,
    })),
  },
})

const part = (text: string): MarkImportPart => {
  const read = readMarkImport(text)
  if (!read.ok) throw new Error(`refused: ${read.refused.code}`)
  return read.part
}

describe('readMarkImport', () => {
  it('keeps the pairs, leaves waypoints and statues out, drops repeats', () => {
    const text = JSON.stringify(
      body(2, [
        [101, 46],
        [102, 7],
        [101, 46],
        [103, 2],
        [104, 3],
      ]),
    )
    expect(part(text)).toEqual({
      points: [
        [2, 101],
        [2, 102],
      ],
      leftOut: ['2:103', '2:104'],
    })
  })

  it('reads several bodies pasted one after another, and an array of them', () => {
    const one = JSON.stringify(body(2, [[11, 46]]))
    const two = JSON.stringify(body(7, [[12, 46]]), null, 2)
    expect(part(`${one}\n\n${two}`).points).toEqual([
      [2, 11],
      [7, 12],
    ])
    expect(part(JSON.stringify([body(9, [[5, 1]]), body(40, [[6, 1]])])).points).toEqual([
      [9, 5],
      [40, 6],
    ])
  })

  it("reads a browser's saved JSON viewer page and its copied text", () => {
    const json = JSON.stringify(body(34, [[21, 46]]))
    const escaped = json.replace(/&/g, '&amp;').replace(/"/g, '&quot;')
    const html = `<html><head><meta name="color-scheme" content="light dark"></head><body><pre style="word-wrap: break-word; white-space: pre-wrap;">${escaped}</pre><div class="json-formatter-container"></div></body></html>`
    expect(part(html).points).toEqual([[34, 21]])
    expect(part(`Pretty-print ☐\n${json}`).points).toEqual([[34, 21]])
    expect(part(`﻿${json}`).points).toEqual([[34, 21]])
  })

  it('refuses anything that looks like a credential, whole', () => {
    const json = JSON.stringify(body(2, [[1, 46]]))
    for (const leak of [
      'ltoken_v2=v2_abc',
      'ltuid=812345678',
      'cookie_token=abc',
      'account_id_v2=812345678',
      'Cookie: mi18nLang=en-us',
      'Authorization: Bearer abc',
    ]) {
      expect(looksLikeCredential(leak)).toBe(true)
      expect(readMarkImport(`${json}\n${leak}`)).toEqual({
        ok: false,
        refused: { code: 'credential' },
      })
    }
    expect(looksLikeCredential(json)).toBe(false)
  })

  it("refuses HoYoLAB's error answer with its own message", () => {
    const text = JSON.stringify({ retcode: -100, message: 'Please log in', data: null })
    expect(readMarkImport(text)).toEqual({
      ok: false,
      refused: { code: 'retcode', retcode: -100, message: 'Please log in' },
    })
  })

  it('refuses what is not a mark list', () => {
    expect(readMarkImport('hello')).toEqual({ ok: false, refused: { code: 'unknown' } })
    expect(readMarkImport('{"a":1}')).toEqual({ ok: false, refused: { code: 'unknown' } })
    expect(readMarkImport('{"retcode":0,"data":{}}')).toEqual({
      ok: false,
      refused: { code: 'unknown' },
    })
  })

  it('skips rows without valid ids and accepts an empty list', () => {
    const text = JSON.stringify({
      retcode: 0,
      data: {
        list: [
          { map_id: 2, point_id: -1 },
          { map_id: 'x', point_id: 3 },
          { map_id: 2.5, point_id: 3 },
        ],
      },
    })
    expect(part(text)).toEqual({ points: [], leftOut: [] })
  })

  it('refuses past the limits', () => {
    expect(readMarkImport(' '.repeat(MAP_IMPORT_LIMITS.fileBytes + 1))).toEqual({
      ok: false,
      refused: { code: 'tooBig' },
    })
    const many = body(
      2,
      Array.from(
        { length: MAP_IMPORT_LIMITS.marks + 1 },
        (_, i) => [i + 1, 46] as [number, number],
      ),
    )
    expect(readMarkImport(JSON.stringify(many))).toEqual({
      ok: false,
      refused: { code: 'tooMany' },
    })
  })
})

describe('combineMarkImports', () => {
  it('deduplicates across inputs and counts per map', () => {
    const a = part(
      JSON.stringify(
        body(2, [
          [1, 46],
          [2, 46],
          [3, 3],
        ]),
      ),
    )
    const b = part(
      JSON.stringify([
        body(2, [
          [2, 46],
          [3, 3],
        ]),
        body(7, [[1, 46]]),
      ]),
    )
    const plan = combineMarkImports([a, b])!
    expect(plan.points).toEqual([
      [2, 1],
      [2, 2],
      [7, 1],
    ])
    expect([...plan.perMap]).toEqual([
      [2, 2],
      [7, 1],
    ])
    expect(plan.leftOut).toBe(1)
  })

  it('refuses past the marks limit', () => {
    const half = (map: number) =>
      part(
        JSON.stringify(
          body(
            map,
            Array.from(
              { length: MAP_IMPORT_LIMITS.marks / 2 + 1 },
              (_, i) => [i + 1, 46] as [number, number],
            ),
          ),
        ),
      )
    expect(combineMarkImports([half(2), half(7)])).toBeNull()
  })
})

it('links every HoYoLAB map', () => {
  expect(HOYOLAB_MAP_IDS.map(markListUrl)[0]).toBe(
    'https://sg-public-api.hoyolab.com/common/map_user/ys_obc/v1/map/point/mark_map_point_list?map_id=2&app_sn=ys_obc&lang=en-us',
  )
})
