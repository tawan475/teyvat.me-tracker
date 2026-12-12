/**
 * The chests' shared figures, public (signed out too): "From players" on the
 * map's chest card (`@gdt/shared` map-pool.ts, services/map-pool.ts). Only
 * totals leave: no account id, no time. A chest's items are answered from
 * its first opening (the user's pick "Both", swarm-log D91: one player's
 * drops then), a chest type's figures only past POOL_TYPE_MIN_OPENINGS
 * openings and POOL_TYPE_MIN_PLAYERS players. Every answer is cached an
 * hour in the Workers cache (caches.default) and ten minutes in browsers, so
 * gdt-map is read at most once an hour per scene, per chest and for the
 * types at each data centre. A rate limit per IP like the other public map
 * routes; 503 `map_unavailable` without gdt-map.
 */

import {
  POOL_OBJECT_MIN_ACCOUNTS,
  POOL_CHEST_KEY,
  POOL_ITEMS_MIN_OPENED,
  POOL_LIST_MIN_SEEN,
  poolTypesAnswer,
  type MapPoolChestResponse,
  type MapPoolObjectsResponse,
  type PoolObjectRow,
  type MapPoolResponse,
  type MapPoolTypesResponse,
  type PoolAmountRow,
  type PoolChestRow,
  type PoolItemRow,
  type PoolTypeRow,
} from '@gdt/shared'
import { Hono, type Context } from 'hono'
import type { AppEnv } from '../env'
import { clientIp, notFound, rateLimit } from '../lib/http'
import { onMapDb, requireMapDb } from '../services/map-db'
import { POOL_OBJECTS_SQL } from '../services/map-object-pool'
import {
  POOL_AMOUNTS_SQL,
  POOL_CHEST_SQL,
  POOL_ITEMS_SQL,
  POOL_LIST_SQL,
  POOL_TYPES_SQL,
} from '../services/map-pool'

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

  /**
   * Every chest type's figures, per gadget and per look, over every scene
   * (registered before `/pool/:scene`, which would refuse "types"). Two
   * queries, one batch; the rows are bounded by scenes x gadgets x items x
   * buckets, never by players.
   */
  .get('/pool/types', async (c) =>
    cachedAnswer(c, async (map) => {
      const [types, amounts] = await map.batch<Record<string, unknown>>([
        map.prepare(POOL_TYPES_SQL),
        map.prepare(POOL_AMOUNTS_SQL),
      ])
      return poolTypesAnswer(
        types!.results.map(
          (r): PoolTypeRow => ({
            scene: Number(r.scene),
            gadget: Number(r.gadget),
            look: Number(r.look),
            openings: Number(r.openings),
            players: Number(r.players),
          }),
        ),
        amounts!.results.map(
          (r): PoolAmountRow => ({
            gadget: Number(r.gadget),
            look: Number(r.look),
            item: Number(r.item),
            bucket: Number(r.bucket),
            n: Number(r.n),
            total: Number(r.total),
          }),
        ),
        // The answer's caps (POOL_TYPE_MAX_ITEMS / _BUCKETS): what they left out, numbers only.
        (cut) => console.log(JSON.stringify({ map_pool_types_cut: cut })),
      ) satisfies MapPoolTypesResponse
    }),
  )

  /**
   * The scene's world objects seen by at least POOL_OBJECT_MIN_ACCOUNTS
   * accounts (1.21.20; services/map-object-pool.ts): [key, family, x, y, z].
   * No count, no state, no account. The map asks for it once per scene, when
   * it shows a marker group that could hold such pins.
   */
  .get('/objects/:scene', async (c) => {
    const scene = sceneParam(c)
    return cachedAnswer(c, async (map) => {
      const { results } = await map
        .prepare(POOL_OBJECTS_SQL)
        .bind(scene, POOL_OBJECT_MIN_ACCOUNTS)
        .all<Record<string, unknown>>()
      return {
        objects: results.map(
          (r): PoolObjectRow => [
            String(r.object),
            Number(r.family),
            Number(r.x),
            Number(r.y),
            Number(r.z),
          ],
        ),
      } satisfies MapPoolObjectsResponse
    })
  })

  /** Every chest of the scene seen by at least POOL_LIST_MIN_SEEN players: [chest, x, y, z, seen, opened, gadget]. */
  .get('/pool/:scene', async (c) => {
    const scene = sceneParam(c)
    return cachedAnswer(c, async (map) => {
      const { results } = await map
        .prepare(POOL_LIST_SQL)
        .bind(scene, POOL_LIST_MIN_SEEN)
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
            Number(r.gadget ?? 0),
          ],
        ),
      } satisfies MapPoolResponse
    })
  })

  /**
   * One chest: its two figures, its gadget (its type in `/pool/types`) and
   * what the openings gave once at least POOL_ITEMS_MIN_OPENED opened it:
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
      const gadget = Number(row?.gadget ?? 0)
      if (seen < POOL_LIST_MIN_SEEN)
        return { seen: 0, opened: 0, items: [], gadget: 0 } satisfies MapPoolChestResponse
      return {
        seen,
        opened,
        items:
          opened >= POOL_ITEMS_MIN_OPENED
            ? items!.results.map(
                (r): PoolItemRow => [Number(r.item), Number(r.n), Number(r.lo), Number(r.hi)],
              )
            : [],
        gadget,
      } satisfies MapPoolChestResponse
    })
  })
