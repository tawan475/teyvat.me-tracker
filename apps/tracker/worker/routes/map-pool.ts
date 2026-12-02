/**
 * The chests' shared figures, public (signed out too): "From players" on the
 * map's chest card (`@gdt/shared` map-pool.ts, services/map-pool.ts). Only
 * totals over at least POOL_MIN_PLAYERS players ever leave: no account id,
 * no time, nothing per player. Both answers are cached an hour, in the
 * browser and in the Workers cache (caches.default), so gdt-map is read at
 * most once an hour per scene and per chest at each data centre. A rate
 * limit per IP like the other public map routes; 503 `map_unavailable`
 * without gdt-map.
 */

import {
  POOL_CHEST_KEY,
  POOL_MIN_PLAYERS,
  type MapPoolChestResponse,
  type MapPoolResponse,
  type PoolChestRow,
  type PoolItemRow,
} from '@gdt/shared'
import { Hono, type Context } from 'hono'
import type { AppEnv } from '../env'
import { clientIp, notFound, rateLimit } from '../lib/http'
import { onMapDb, requireMapDb } from '../services/map-db'
import { POOL_CHEST_SQL, POOL_ITEMS_SQL, POOL_LIST_SQL } from '../services/map-pool'

const MAX_AGE = 3600
/** How long a browser keeps an answer: with the hour above, a change shows within two hours. */
const BROWSER_AGE = 600

const answer = (text: string, age: number): Response =>
  new Response(text, {
    headers: { 'Content-Type': 'application/json', 'Cache-Control': `public, max-age=${age}` },
  })
const MAX_SCENE = 99_999

function sceneParam(c: Context<AppEnv>): number {
  const raw = c.req.param('scene') ?? ''
  const scene = /^[1-9]\d{0,4}$/.test(raw) ? Number(raw) : 0
  if (!scene || scene > MAX_SCENE) throw notFound('Scene')
  return scene
}

/** The Workers cache, where the runtime has one. */
const workersCache = (): Cache | null =>
  (globalThis as { caches?: { default?: Cache } }).caches?.default ?? null

/**
 * The answer from the Workers cache, else `read` from gdt-map, stored there
 * for an hour (after the answer). The key is the URL without its query.
 */
async function cachedAnswer(
  c: Context<AppEnv>,
  read: (map: D1Database) => Promise<object>,
): Promise<Response> {
  await rateLimit(c.env.RL_60, `mapp-read:${clientIp(c)}`)
  const map = requireMapDb(c.env)
  const url = new URL(c.req.url)
  const key = new Request(`${url.origin}${url.pathname}`, { method: 'GET' })
  const cache = workersCache()
  const hit = await cache?.match(key).catch(() => undefined)
  // The stored copy's own headers are not passed on: the zone's browser cache
  // setting rewrites them on a hit (it answered max-age=14400), which would
  // keep a figure in a browser long after the pool changed.
  if (hit) return answer(await hit.text(), BROWSER_AGE)
  const text = JSON.stringify(await onMapDb(() => read(map)))
  if (cache) {
    const stored = cache.put(key, answer(text, MAX_AGE)).catch(() => {})
    try {
      c.executionCtx.waitUntil(stored)
    } catch {
      // No execution context (a direct app.fetch in a test): the promise still runs.
    }
  }
  return answer(text, BROWSER_AGE)
}

export const mapPool = new Hono<AppEnv>()

  /** Every chest of the scene seen by at least POOL_MIN_PLAYERS players: [chest, x, y, z, seen, opened]. */
  .get('/pool/:scene', async (c) => {
    const scene = sceneParam(c)
    return cachedAnswer(c, async (map) => {
      const { results } = await map
        .prepare(POOL_LIST_SQL)
        .bind(scene, POOL_MIN_PLAYERS)
        .all<Record<string, unknown>>()
      return {
        chests: results.map(
          (r): PoolChestRow => [
            String(r.chest),
            Number(r.x ?? 0),
            Number(r.y ?? 0),
            Number(r.z ?? 0),
            Number(r.seen),
            Number(r.opened),
          ],
        ),
      } satisfies MapPoolResponse
    })
  })

  /**
   * One chest: its two figures (zero below POOL_MIN_PLAYERS sightings) and
   * what the openings gave, only once at least POOL_MIN_PLAYERS opened it:
   * [item, openings that had it, lowest, highest]. Two queries, one batch.
   */
  .get('/pool/:scene/:chest', async (c) => {
    const scene = sceneParam(c)
    const chest = c.req.param('chest') ?? ''
    if (!POOL_CHEST_KEY.test(chest)) throw notFound('Chest')
    return cachedAnswer(c, async (map) => {
      const [head, items] = await map.batch<Record<string, unknown>>([
        map.prepare(POOL_CHEST_SQL).bind(scene, chest),
        map.prepare(POOL_ITEMS_SQL).bind(scene, chest),
      ])
      const row = head!.results[0]
      const seen = Number(row?.seen ?? 0)
      const opened = Number(row?.opened ?? 0)
      if (seen < POOL_MIN_PLAYERS)
        return { seen: 0, opened: 0, items: [] } satisfies MapPoolChestResponse
      return {
        seen,
        opened,
        items:
          opened >= POOL_MIN_PLAYERS
            ? items!.results.map(
                (r): PoolItemRow => [Number(r.item), Number(r.n), Number(r.lo), Number(r.hi)],
              )
            : [],
      } satisfies MapPoolChestResponse
    })
  })
