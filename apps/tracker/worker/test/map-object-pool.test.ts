/**
 * The shared object list (1.21.20; services/map-object-pool.ts): every write
 * of a `map_objects` row applies the difference of its part to
 * `map_pool_objects` in the same batch, so the list always equals the sum
 * over the pooled rows; objects seen by POOL_OBJECT_MIN_ACCOUNTS accounts are
 * answered by GET /api/map/objects/:scene. The owner's switch, account
 * deletes and the admin repair bring it back exactly; a hand mark on a pin
 * of the list makes a hand record that never counts. Made-up objects and the
 * placeholder UID only.
 */
import {
  POOL_OBJECT_MIN_ACCOUNTS,
  decodeObjectStore,
  fromBase64,
  type AccountCreatedResponse,
  type MapObjectsPatchResponse,
  type MapObjectsResponse,
  type MapPoolObjectsResponse,
} from '@gdt/shared'
import { env } from 'cloudflare:test'
import { describe, expect, it } from 'vitest'
import { Client, ORIGIN, signUp, withEnv } from './client'
import { rebuildObjectPool, reconcileObjectPool } from '../services/map-pool-admin'

const UID = 812345678
const T = 1_796_000_000
const G = 133_002_011

/** The Worker called directly, waiting for the work it does after answering. */
const direct = withEnv({})

/** Each test its own scene: the list is shared by every account. */
let nextScene = 300
const freshScene = () => ++nextScene

/** A valid object tuple: monument (family 2) unless given. */
const object = (scene: number, config: number, family = 2, state = 0, time = T): unknown[] => [
  scene,
  G,
  config,
  70710006,
  1203.4,
  210.6,
  -4410.75,
  state,
  time,
  family,
]

interface Player {
  client: Client
  userId: number
  username: string
  accountId: number
  importKey: string
}

async function player(): Promise<Player> {
  const { client, me, username } = await signUp(direct)
  const { account, importKey } = await client.json<AccountCreatedResponse>('/api/accounts', {
    method: 'POST',
    json: { name: 'Main', uid: String(UID), server: 'ASIA' },
  })
  return { client, userId: me.id, username, accountId: account.id, importKey }
}

async function send(key: string, seen: unknown[][]): Promise<void> {
  const response = await direct(`${ORIGIN}/api/irminsul/chests`, {
    method: 'POST',
    headers: { 'x-import-key': key, 'content-type': 'application/json' },
    body: JSON.stringify({ gi_objects: { seen } }),
  })
  expect(response.status, await response.clone().text()).toBe(200)
}

/** The list's rows of a scene: key → seen. */
async function list(scene: number): Promise<Record<string, number>> {
  const { results } = await env.MAP_DB.prepare(
    'SELECT object, seen FROM map_pool_objects WHERE scene = ?1 ORDER BY object',
  )
    .bind(scene)
    .all<{ object: string; seen: number }>()
  return Object.fromEntries(results.map((r) => [r.object, r.seen]))
}

async function setShare(p: Player, on: boolean): Promise<void> {
  const response = await p.client.fetch('/api/me/settings', {
    method: 'PATCH',
    json: { mapShare: on },
  })
  expect(response.status).toBe(200)
}

let reads = 0
async function publicList(
  scene: number,
): Promise<{ status: number; body: MapPoolObjectsResponse }> {
  const response = await direct(`${ORIGIN}/api/map/objects/${scene}`, {
    headers: { 'cf-connecting-ip': `2001:db8:7::${(++reads).toString(16)}` },
  })
  return { status: response.status, body: (await response.json()) as MapPoolObjectsResponse }
}

const key = (config: number) => `${G}:${config}`

describe('the shared object list', () => {
  it('lists an object once 3 accounts saw it, never 2; positions rounded, no state or count', async () => {
    const three = freshScene()
    const two = freshScene()
    const players = [await player(), await player(), await player()]
    for (const [i, p] of players.entries()) {
      // Done or not: a state is one player's progress, never counted.
      await send(p.importKey, [object(three, 1, 2, i === 0 ? 1 : 0), object(three, 2, 4)])
      if (i < 2) await send(p.importKey, [object(two, 1)])
    }
    expect(POOL_OBJECT_MIN_ACCOUNTS).toBe(3)
    // The hourglass (family 4) has no kind: never counted.
    expect(await list(three)).toEqual({ [key(1)]: 3 })
    expect(await list(two)).toEqual({ [key(1)]: 2 })
    const shown = await publicList(three)
    expect(shown.status).toBe(200)
    expect(shown.body).toEqual({ objects: [[key(1), 2, 1203, 211, -4411]] })
    expect((await publicList(two)).body).toEqual({ objects: [] })
    expect((await publicList(0)).status).toBe(404)
  })

  it('counts a re-send once, follows the switch, and drops an account deleted', async () => {
    const scene = freshScene()
    const players = [await player(), await player(), await player()]
    for (const p of players) await send(p.importKey, [object(scene, 1)])
    await send(players[0]!.importKey, [object(scene, 1, 2, 1, T + 10)])
    expect(await list(scene)).toEqual({ [key(1)]: 3 })

    await setShare(players[2]!, false)
    expect(await list(scene)).toEqual({ [key(1)]: 2 })
    // While off, its sightings are not counted.
    await send(players[2]!.importKey, [object(scene, 2)])
    expect(await list(scene)).toEqual({ [key(1)]: 2 })
    await setShare(players[2]!, true)
    expect(await list(scene)).toEqual({ [key(1)]: 3, [key(2)]: 1 })

    const gone = await players[1]!.client.fetch(`/api/accounts/${players[1]!.accountId}`, {
      method: 'DELETE',
    })
    expect(gone.status).toBe(204)
    expect(await list(scene)).toEqual({ [key(1)]: 2, [key(2)]: 1 })

    const self = await players[0]!.client.fetch('/api/auth/account', {
      method: 'DELETE',
      json: { username: players[0]!.username },
    })
    expect(self.status).toBe(204)
    expect(await list(scene)).toEqual({ [key(1)]: 1, [key(2)]: 1 })
    expect(
      (
        await env.MAP_DB.prepare('SELECT count(*) AS n FROM map_objects WHERE account_id = ?1')
          .bind(players[0]!.accountId)
          .first<{ n: number }>()
      )?.n,
    ).toBe(0)
  })

  it('a hand mark on a pin of the list makes a hand record, never counted; found false takes it back', async () => {
    const scene = freshScene()
    for (let i = 0; i < 3; i++) await send((await player()).importKey, [object(scene, 1)])
    const me = await player()
    const patch = (found: boolean, config = 1) =>
      me.client.json<MapObjectsPatchResponse>(`/api/accounts/${me.accountId}/map-objects`, {
        method: 'PATCH',
        json: { scene, objects: [[G, config]], found },
      })
    // An object the list does not have: nothing made.
    expect(await patch(true, 9)).toMatchObject({ cleared: 0, count: 0 })
    expect(await patch(true)).toMatchObject({ cleared: 1, count: 1 })
    const read = async () => {
      const { scenes } = await me.client.json<MapObjectsResponse>(
        `/api/accounts/${me.accountId}/map-objects`,
      )
      const row = scenes[String(scene)]
      return row ? decodeObjectStore(fromBase64(row.data)!)! : []
    }
    expect(await read()).toEqual([
      expect.objectContaining({ config: 1, family: 2, hand: true, dismissed: true, x: 1203 }),
    ])
    expect(await list(scene)).toEqual({ [key(1)]: 3 })
    // Its own Capture's sighting replaces the hand record, and counts.
    await send(me.importKey, [object(scene, 1, 2, 0, T - 5)])
    const after = await read()
    expect(after).toHaveLength(1)
    expect(after[0]).toMatchObject({ dismissed: false, state: 0, at: T - 5 })
    expect('hand' in after[0]!).toBe(false)
    expect(await list(scene)).toEqual({ [key(1)]: 4 })
    // Mark found (dismissed), then not found again; a done sighting stays found.
    expect(await patch(true)).toMatchObject({ cleared: 1 })
    expect((await read())[0]).toMatchObject({ dismissed: true })
    expect(await patch(false)).toMatchObject({ cleared: 1 })
    expect((await read())[0]).toMatchObject({ dismissed: false })
    await send(me.importKey, [object(scene, 1, 2, 1, T + 100)])
    expect(await patch(false)).toMatchObject({ cleared: 0 })
    expect(await list(scene)).toEqual({ [key(1)]: 4 })
  })
})

describe('admin:pool for the objects', () => {
  it('reconcile counts rows written before 1.21.20 (pooled 0); rebuild brings a broken list back', async () => {
    const scene = freshScene()
    const players = [await player(), await player(), await player()]
    for (const p of players) await send(p.importKey, [object(scene, 1), object(scene, 2, 6)])
    expect(await list(scene)).toEqual({ [key(1)]: 3, [key(2)]: 3 })
    // As a Worker older than 1.21.20 left them: not pooled, the list empty.
    await env.MAP_DB.prepare('UPDATE map_objects SET pooled = 0 WHERE account_id IN (?1, ?2, ?3)')
      .bind(...players.map((p) => p.accountId))
      .run()
    await env.MAP_DB.prepare('DELETE FROM map_pool_objects WHERE scene = ?1').bind(scene).run()

    const dry = await reconcileObjectPool(env.DB, env.MAP_DB)
    expect(dry.differ).toBeGreaterThanOrEqual(3)
    expect(await list(scene)).toEqual({})
    const applied = await reconcileObjectPool(env.DB, env.MAP_DB, { apply: true })
    expect(applied.changed).toBe(applied.differ)
    expect(await list(scene)).toEqual({ [key(1)]: 3, [key(2)]: 3 })
    expect((await reconcileObjectPool(env.DB, env.MAP_DB)).differ).toBe(0)

    // A broken list: a wrong count, a missing row, an extra row.
    await env.MAP_DB.batch([
      env.MAP_DB.prepare(
        'UPDATE map_pool_objects SET seen = 7 WHERE scene = ?1 AND object = ?2',
      ).bind(scene, key(1)),
      env.MAP_DB.prepare('DELETE FROM map_pool_objects WHERE scene = ?1 AND object = ?2').bind(
        scene,
        key(2),
      ),
      env.MAP_DB.prepare(
        `INSERT INTO map_pool_objects (scene, object, family, gadget, x, y, z, seen)
         VALUES (?1, ?2, 2, 0, 0, 0, 0, 5)`,
      ).bind(scene, key(9)),
    ])
    const check = await rebuildObjectPool(env.MAP_DB, { scenes: [scene] })
    expect(check).toEqual({ scenes: 1, objects: 3, skipped: [] })
    const fixed = await rebuildObjectPool(env.MAP_DB, { scenes: [scene], apply: true })
    expect(fixed.objects).toBe(3)
    expect(await list(scene)).toEqual({ [key(1)]: 3, [key(2)]: 3 })
    expect(await rebuildObjectPool(env.MAP_DB, { scenes: [scene] })).toEqual({
      scenes: 1,
      objects: 0,
      skipped: [],
    })
  })
})
