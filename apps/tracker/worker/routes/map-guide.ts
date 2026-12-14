/**
 * `GET /api/map/guide/:scene/:n?lang=`: a map point's guide from HoYoLAB's
 * interactive map, for the point card (1.21.26; `@gdt/shared` map-guide.ts).
 * Public, signed out too, like the map. HoYoLAB's API answers browsers only
 * on its own site, so this forwards ONE request per card and keeps nothing:
 * no database row, no Workers cache, `no-store` both ways, and nothing of the
 * answer is logged (the user's legal call). The picture URL goes back to the
 * browser, which loads it from HoYoverse's own host.
 *
 * Our marker number is turned into HoYoLAB's point by the private
 * `map_import_ids` table (gdt-map, index from migrations-map/0006); their
 * point id never reaches the browser. Not an open proxy: one host, one path,
 * the ids from our own table, a language from a fixed list. A rate limit per
 * IP like the other public map routes; 503 `map_unavailable` without gdt-map.
 */

import { guideInfoUrl, readGuide, type MapGuideResponse } from '@gdt/shared'
import { Hono } from 'hono'
import type { AppEnv } from '../env'
import { ApiError, clientIp, notFound, rateLimit } from '../lib/http'
import { onMapDb, requireMapDb } from '../services/map-db'

/** How long HoYoLAB may take. */
const UPSTREAM_TIMEOUT_MS = 6_000
const MAX_SCENE = 99_999
const MAX_N = 2 ** 31 - 1

export const GUIDE_LOOKUP_SQL =
  "SELECT map, point FROM map_import_ids WHERE source = 'h' AND scene = ?1 AND n = ?2 LIMIT 1"

const noStore = (body: MapGuideResponse, status = 200): Response =>
  new Response(JSON.stringify(body), {
    status,
    headers: { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' },
  })

export const mapGuide = new Hono<AppEnv>().get('/guide/:scene/:n', async (c) => {
  const scene = /^[1-9]\d{0,4}$/.test(c.req.param('scene')) ? Number(c.req.param('scene')) : 0
  const n = /^[1-9]\d{0,9}$/.test(c.req.param('n')) ? Number(c.req.param('n')) : 0
  if (!scene || scene > MAX_SCENE || !n || n > MAX_N) throw notFound('Point')
  await rateLimit(c.env.RL_60, `mapg:${clientIp(c)}`)
  const map = requireMapDb(c.env)
  const row = await onMapDb(() =>
    map.prepare(GUIDE_LOOKUP_SQL).bind(scene, n).first<{ map: number; point: number }>(),
  )
  // A point HoYoLAB doesn't have (Capture pins, own chests, retired numbers): no guide.
  if (!row) return noStore({ guide: null })
  let response: Response
  try {
    response = await fetch(guideInfoUrl(row.map, row.point, c.req.query('lang') ?? 'en-us'), {
      headers: { accept: 'application/json' },
      redirect: 'manual',
      cache: 'no-store',
      signal: AbortSignal.timeout(UPSTREAM_TIMEOUT_MS),
    })
  } catch (error) {
    console.warn('map_guide_failed', error instanceof Error ? error.name : 'unknown')
    throw new ApiError(502, 'upstream_unreachable', 'HoYoLAB did not answer')
  }
  if (!response.ok) {
    console.warn('map_guide_status', response.status)
    throw new ApiError(502, 'upstream_status', `HoYoLAB answered ${response.status}`)
  }
  let answer: unknown
  try {
    answer = await response.json()
  } catch {
    throw new ApiError(502, 'upstream_invalid', 'HoYoLAB answered something else')
  }
  return noStore({ guide: readGuide(answer) })
})
