import { env, SELF } from 'cloudflare:test'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { GUIDE_LOOKUP_SQL } from '../routes/map-guide'

const ORIGIN = 'https://example.com'

/** HoYoLAB's point info API, faked: records every URL asked for. */
let asked: URL[] = []
let answer: () => Response
beforeEach(async () => {
  asked = []
  answer = () =>
    Response.json({
      retcode: 0,
      message: 'OK',
      data: {
        info: {
          id: 777,
          content: 'Defeat 2 crabs.',
          img: 'https://webstatic.hoyoverse.com/upload/wiki-ys-map/a.png',
          author_name: 'Writer',
          ctime: '2023-08-16 10:24:52',
        },
        correct_user_list: [],
        last_update_time: '2023-08-18 08:40:57',
      },
    })
  vi.spyOn(globalThis, 'fetch').mockImplementation(async (input) => {
    asked.push(new URL(input instanceof Request ? input.url : String(input)))
    return answer()
  })
  await env.MAP_DB.prepare('DELETE FROM map_import_ids').run()
  await env.MAP_DB.prepare(
    "INSERT INTO map_import_ids (source, map, point, n, scene) VALUES ('h', 2, 777, 41, 3)",
  ).run()
})
afterEach(() => vi.restoreAllMocks())

const ask = (path: string) => SELF.fetch(`${ORIGIN}/api/map/guide/${path}`)

describe("a point's HoYoLAB guide", () => {
  it('forwards one request for our number and stores nothing', async () => {
    const response = await ask('3/41?lang=ja-jp')
    expect(response.status).toBe(200)
    expect(response.headers.get('cache-control')).toBe('no-store')
    const body = (await response.json()) as { guide: Record<string, unknown> }
    expect(body.guide).toEqual({
      text: 'Defeat 2 crabs.',
      picture: 'https://webstatic.hoyoverse.com/upload/wiki-ys-map/a.png',
      author: 'Writer',
      updated: '2023-08-18',
    })
    // HoYoLAB's own point id never goes back to the browser.
    expect(JSON.stringify(body)).not.toContain('777')
    expect(asked).toHaveLength(1)
    expect(asked[0]!.hostname).toBe('sg-public-api-static.hoyolab.com')
    expect(asked[0]!.searchParams.get('point_id')).toBe('777')
    expect(asked[0]!.searchParams.get('map_id')).toBe('2')
    expect(asked[0]!.searchParams.get('lang')).toBe('ja-jp')
    // Asked again: asked again (no cache of ours).
    await ask('3/41')
    expect(asked).toHaveLength(2)
    expect(asked[1]!.searchParams.get('lang')).toBe('en-us')
  })

  it('answers no guide for a point HoYoLAB lacks, without asking it', async () => {
    const response = await ask('3/42')
    expect(response.status).toBe(200)
    expect(await response.json()).toEqual({ guide: null })
    expect(asked).toHaveLength(0)
  })

  it('refuses odd ids and says when HoYoLAB fails', async () => {
    expect((await ask('3/abc')).status).toBe(404)
    expect((await ask('0/41')).status).toBe(404)
    answer = () => new Response('busy', { status: 503 })
    expect((await ask('3/41')).status).toBe(502)
    answer = () => Response.json({ retcode: -1, message: 'no', data: null })
    expect(await (await ask('3/41')).json()).toEqual({ guide: null })
  })

  it('looks the number up by the index, not a scan', async () => {
    const plan = await env.MAP_DB.prepare(`EXPLAIN QUERY PLAN ${GUIDE_LOOKUP_SQL}`)
      .bind(3, 41)
      .all<{ detail: string }>()
    expect(plan.results.map((r) => r.detail).join(' ')).toContain('map_import_ids_n_idx')
  })
})
