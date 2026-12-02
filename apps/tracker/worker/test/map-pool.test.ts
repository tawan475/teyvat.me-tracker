import {
  POOL_ARTIFACTS,
  POOL_MIN_PLAYERS,
  POOL_WEAPONS,
  type AccountCreatedResponse,
  type Good,
  type MapPoolChestResponse,
  type MapPoolResponse,
  type PartsResponse,
  addPoolDelta,
  emptyPoolDelta,
} from '@gdt/shared'
import { env } from 'cloudflare:test'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { sweepMapOrphans } from '../services/map-db'
import { isPoolConflict, poolStatements } from '../services/map-pool'
import { Client, ORIGIN, irminsulForm, sampleGood, signUp, withEnv } from './client'

// The chests' shared figures ("From players", @gdt/shared map-pool.ts,
// services/map-pool.ts): every write of a map_chests row applies the
// difference of its part in the same batch, so the pool always equals the
// sum over the pooled rows, and every path that changes a row brings the
// pool back exactly. Made-up chests (real-sized 9-digit group ids) and the
// placeholder UID only.

const T = 1_796_000_000_000
const MIN = 60_000
const s = (ms: number) => Math.floor(ms / 1000)
const G = 133_004_001

/** Each test its own scene: the pool tables are shared by every account. */
let nextScene = 40
const freshScene = () => ++nextScene

/** The Worker called directly, waiting for the work it does after answering. */
const direct = withEnv({})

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
    json: { name: 'Main', uid: '812345678', server: 'ASIA' },
  })
  return { client, userId: me.id, username, accountId: account.id, importKey }
}

const seen = (scene: number, config: number): unknown[] => [
  scene,
  G,
  config,
  2,
  100.5,
  20,
  -30.25,
  0,
  70210011,
]
const opened = (scene: number, config: number, time: number, drops?: number[]): unknown[] => [
  scene,
  G,
  config,
  2,
  100.5,
  20,
  -30.25,
  time,
  70210011,
  ...(drops ? [drops] : []),
]

let uploads = 0
/** One upload by import key, once its chests are merged (a new inventory each time). */
async function send(key: string, chests: unknown, at = T, mora = ++uploads): Promise<void> {
  const good = {
    ...sampleGood({ materials: { Mora: mora } }),
    gi_chests: chests,
    gi_off: [],
  } as Good & Record<string, unknown>
  const response = await direct(`${ORIGIN}/api/genshin-accounts-public/import-by-key`, {
    method: 'POST',
    headers: { 'x-import-key': key },
    body: irminsulForm(good, at),
  })
  expect(response.status, await response.clone().text()).toBeLessThan(300)
}

/** The scene's pool tables as stored. */
async function pool(scene: number) {
  const [chests, items] = await env.MAP_DB.batch<Record<string, unknown>>([
    env.MAP_DB.prepare(
      'SELECT chest, x, y, z, gadget, seen, opened FROM map_pool_chests WHERE scene = ?1 ORDER BY chest',
    ).bind(scene),
    env.MAP_DB.prepare(
      'SELECT chest, item, n, total, lo, hi FROM map_pool_items WHERE scene = ?1 ORDER BY chest, item',
    ).bind(scene),
  ])
  return { chests: chests!.results, items: items!.results }
}

async function pooledFlags(accountId: number): Promise<number[]> {
  const { results } = await env.MAP_DB.prepare(
    'SELECT pooled FROM map_chests WHERE account_id = ?1 ORDER BY scene',
  )
    .bind(accountId)
    .all<{ pooled: number }>()
  return results.map((r) => r.pooled)
}

async function setShare(p: Player, on: boolean): Promise<void> {
  const response = await p.client.fetch('/api/me/settings', {
    method: 'PATCH',
    json: { mapShare: on },
  })
  expect(response.status).toBe(200)
}

/** A public read, signed out, from a fresh address (the rate limit is per IP). */
let reads = 0
async function publicRead<T>(path: string): Promise<{ status: number; body: T; cache: string }> {
  const response = await direct(`${ORIGIN}${path}`, {
    headers: { 'cf-connecting-ip': `2001:db8:5::${(++reads).toString(16)}` },
  })
  return {
    status: response.status,
    body: (await response.json()) as T,
    cache: response.headers.get('cache-control') ?? '',
  }
}

/**
 * Four players of four users on one scene: chest 1 seen by all four and
 * opened by three (Primogems, Mora that varies, artifacts on two, a weapon
 * on one), chest 2 seen by two only.
 */
async function fourPlayers(scene: number) {
  const players = [await player(), await player(), await player(), await player()]
  const drops: number[][] = [
    [201, 10, 202, 4200, 81_524, 1, 81_534, 1],
    [201, 10, 202, 5100, 81_524, 1, 11_301, 1],
    [201, 10, 202, 4600],
  ]
  for (const [i, p] of players.entries()) {
    const list: unknown[] = []
    if (i < 3) list.push(opened(scene, 1, s(T) - 60, drops[i]))
    await send(
      p.importKey,
      {
        seen: [...(i === 3 ? [seen(scene, 1)] : []), ...(i < 2 ? [seen(scene, 2)] : [])],
        ...(list.length ? { opened: list } : {}),
      },
      T + i * MIN,
    )
  }
  return players
}

const chestKey = (config: number) => `${G}:${config}`

afterEach(() => {
  vi.restoreAllMocks()
})

describe('the shared chest figures', () => {
  it('counts four players, answers only past the threshold, and never names anyone', async () => {
    const scene = freshScene()
    await fourPlayers(scene)
    expect(await pool(scene)).toEqual({
      chests: [
        { chest: chestKey(1), x: 101, y: 20, z: -30, gadget: 70210011, seen: 4, opened: 3 },
        { chest: chestKey(2), x: 101, y: 20, z: -30, gadget: 70210011, seen: 2, opened: 0 },
      ],
      items: [
        { chest: chestKey(1), item: POOL_WEAPONS, n: 1, total: 1, lo: 1, hi: 1 },
        { chest: chestKey(1), item: POOL_ARTIFACTS, n: 2, total: 3, lo: 1, hi: 2 },
        { chest: chestKey(1), item: 201, n: 3, total: 30, lo: 10, hi: 10 },
        { chest: chestKey(1), item: 202, n: 3, total: 13_900, lo: 4200, hi: 5100 },
      ],
    })
    expect(POOL_MIN_PLAYERS).toBe(3)

    const list = await publicRead<MapPoolResponse>(`/api/map/pool/${scene}`)
    expect(list.status).toBe(200)
    expect(list.cache).toBe('public, max-age=3600')
    // Chest 2 (two players) is not listed.
    expect(list.body).toEqual({ chests: [[chestKey(1), 101, 20, -30, 4, 3]] })
    const one = await publicRead<MapPoolChestResponse>(`/api/map/pool/${scene}/${chestKey(1)}`)
    expect(one.cache).toBe('public, max-age=3600')
    expect(one.body).toEqual({
      seen: 4,
      opened: 3,
      items: [
        [201, 3, 10, 10],
        [202, 3, 4200, 5100],
        [POOL_ARTIFACTS, 2, 1, 2],
        [POOL_WEAPONS, 1, 1, 1],
      ],
    })
    // Under three players: nothing at all.
    const two = await publicRead<MapPoolChestResponse>(`/api/map/pool/${scene}/${chestKey(2)}`)
    expect(two.body).toEqual({ seen: 0, opened: 0, items: [] })
    const none = await publicRead<MapPoolChestResponse>(`/api/map/pool/${scene}/${chestKey(9)}`)
    expect(none.body).toEqual({ seen: 0, opened: 0, items: [] })
    // Nothing in the answers but totals: no account, user or time.
    const text = JSON.stringify([list.body, one.body])
    expect(text).not.toMatch(/account|user|time|812345678/i)
    // Bad parameters: 404.
    expect((await publicRead(`/api/map/pool/0`)).status).toBe(404)
    expect((await publicRead(`/api/map/pool/${scene}/1:x`)).status).toBe(404)
  })

  it('answers the items only once three players opened the chest', async () => {
    const scene = freshScene()
    const players = [await player(), await player(), await player()]
    await send(players[0]!.importKey, { opened: [opened(scene, 1, s(T), [201, 5])] })
    await send(players[1]!.importKey, { opened: [opened(scene, 1, s(T), [201, 5])] })
    await send(players[2]!.importKey, { seen: [seen(scene, 1)] })
    const one = await publicRead<MapPoolChestResponse>(`/api/map/pool/${scene}/${chestKey(1)}`)
    expect(one.body).toEqual({ seen: 3, opened: 2, items: [] })
  })

  it('takes a player out at once when the switch goes off, and back when it goes on', async () => {
    const scene = freshScene()
    const players = await fourPlayers(scene)
    const full = await pool(scene)
    const quitter = players[0]!
    await setShare(quitter, false)
    expect(await pooledFlags(quitter.accountId)).toEqual([0])
    const without = await pool(scene)
    expect(without.chests.map((c) => [c.chest, c.seen, c.opened])).toEqual([
      [chestKey(1), 3, 2],
      [chestKey(2), 1, 0],
    ])
    expect(without.items.find((i) => i.item === 202)).toMatchObject({ n: 2, total: 9700 })
    // An upload while off adds nothing.
    await send(quitter.importKey, { seen: [seen(scene, 3)] }, T + 60 * MIN)
    expect((await pool(scene)).chests.map((c) => c.chest)).not.toContain(chestKey(3))
    await setShare(quitter, true)
    expect(await pooledFlags(quitter.accountId)).toEqual([1])
    const back = await pool(scene)
    expect(back.items).toEqual(full.items)
    expect(back.chests).toEqual([
      ...full.chests,
      { chest: chestKey(3), x: 101, y: 20, z: -30, gadget: 70210011, seen: 1, opened: 0 },
    ])
  })

  it('adds nothing from an owner who does not share', async () => {
    const scene = freshScene()
    const owner = await player()
    await setShare(owner, false)
    await send(owner.importKey, { seen: [seen(scene, 1)] })
    expect(await pool(scene)).toEqual({ chests: [], items: [] })
    expect(await pooledFlags(owner.accountId)).toEqual([0])
  })

  it('comes back exactly on an account delete, a user delete and a staff delete', async () => {
    const scene = freshScene()
    await fourPlayers(scene)
    const before = await pool(scene)

    const leaver = await player()
    await send(leaver.importKey, { opened: [opened(scene, 1, s(T), [201, 10, 202, 4600])] })
    expect(await pool(scene)).not.toEqual(before)
    expect(
      (await leaver.client.fetch(`/api/accounts/${leaver.accountId}`, { method: 'DELETE' })).status,
    ).toBe(204)
    expect(await pool(scene)).toEqual(before)

    const selfDelete = await player()
    await send(selfDelete.importKey, { opened: [opened(scene, 1, s(T), [201, 10, 202, 4600])] })
    const gone = await selfDelete.client.fetch('/api/auth/account', {
      method: 'DELETE',
      json: { username: selfDelete.username },
    })
    expect(gone.status).toBe(204)
    expect(await pool(scene)).toEqual(before)

    const staff = await player()
    await env.DB.prepare(
      `INSERT INTO user_roles (user_id, role_id, assigned_at)
       VALUES (?1, (SELECT id FROM roles WHERE name = 'Owner'), ?2)`,
    )
      .bind(staff.userId, Date.now())
      .run()
    const target = await player()
    await send(target.importKey, { seen: [seen(scene, 7)], opened: [opened(scene, 1, s(T))] })
    expect(
      (await staff.client.fetch(`/api/staff/accounts/${target.accountId}`, { method: 'DELETE' }))
        .status,
    ).toBe(204)
    expect(await pool(scene)).toEqual(before)

    const targetUser = await player()
    await send(targetUser.importKey, { seen: [seen(scene, 7)] })
    const deleted = await staff.client.fetch(`/api/staff/users/${targetUser.userId}`, {
      method: 'DELETE',
      json: { username: targetUser.username },
    })
    expect(deleted.status).toBe(204)
    expect(await pool(scene)).toEqual(before)
  })

  it('comes back exactly when the chests part is removed, and on the nightly sweep', async () => {
    const scene = freshScene()
    await fourPlayers(scene)
    const before = await pool(scene)

    const p = await player()
    await send(p.importKey, { seen: [seen(scene, 2)], opened: [opened(scene, 1, s(T), [201, 10])] })
    expect(await pool(scene)).not.toEqual(before)
    const counts = await p.client.json<PartsResponse>(`/api/accounts/${p.accountId}/parts`)
    const removed = await p.client.fetch(`/api/accounts/${p.accountId}/parts/remove`, {
      method: 'POST',
      json: { part: 'chests', confirm: 'REMOVE', guard: counts.guard },
    })
    expect(removed.status).toBe(200)
    expect(await pool(scene)).toEqual(before)

    // An orphan (its account gone from gdt while gdt-map's delete failed).
    const orphan = await player()
    await send(orphan.importKey, { opened: [opened(scene, 1, s(T), [202, 4600])] })
    expect(await pool(scene)).not.toEqual(before)
    // gdt no longer has the account its row names.
    await env.MAP_DB.prepare('UPDATE map_chests SET account_id = ?2 WHERE account_id = ?1')
      .bind(orphan.accountId, 2_000_000_000 + scene)
      .run()
    expect(await sweepMapOrphans(env.DB, env.MAP_DB, { from: 0 })).toBeGreaterThan(0)
    expect(await pool(scene)).toEqual(before)
  })

  it('counts nothing for a hand mark, and comes back when a hand change takes an opening out', async () => {
    const scene = freshScene()
    await fourPlayers(scene)
    const before = await pool(scene)
    const p = await player()
    const patch = (config: number, isOpened: boolean) =>
      p.client.fetch(`/api/accounts/${p.accountId}/map-chests`, {
        method: 'PATCH',
        json: { scene, group: G, config, opened: isOpened },
      })

    // A chest Capture saw: seen counts; opening it by hand adds nothing more.
    await send(p.importKey, { seen: [seen(scene, 2)] })
    const seenOnly = await pool(scene)
    expect(seenOnly.chests.find((c) => c.chest === chestKey(2))).toMatchObject({ seen: 3 })
    expect((await patch(2, true)).status).toBe(200)
    expect(await pool(scene)).toEqual(seenOnly)

    // A Capture opening (never seen closed) taken out by hand: back to before it.
    await send(
      p.importKey,
      { opened: [opened(scene, 1, s(T) + 600, [201, 10, 202, 4600])] },
      T + 60 * MIN,
    )
    expect(await pool(scene)).not.toEqual(seenOnly)
    expect((await patch(1, false)).status).toBe(200)
    expect(await pool(scene)).toEqual(seenOnly)
    // Opened again by hand: still nothing.
    expect((await patch(1, true)).status).toBe(200)
    expect(await pool(scene)).toEqual(seenOnly)

    // And the whole account's part out: the four players' figures exactly.
    await setShare(p, false)
    expect(await pool(scene)).toEqual(before)
  })

  it('adds no statement to an upload that changes no chest, and at most 3 to one that does', async () => {
    const scene = freshScene()
    const p = await player()
    const batches: number[] = []
    const original = env.MAP_DB.batch.bind(env.MAP_DB)
    const spy = vi
      .spyOn(env.MAP_DB, 'batch')
      .mockImplementation(async (statements: D1PreparedStatement[]) => {
        batches.push(statements.length)
        return original(statements)
      })
    const file = { seen: [seen(scene, 1)], opened: [opened(scene, 2, s(T), [201, 10, 202, 4000])] }
    // A new row: its insert + the chests statement + the items statement.
    await send(p.importKey, file)
    expect(batches).toEqual([1 + 2])
    batches.length = 0
    // The same file again (the same capture time): no batch at all.
    await send(p.importKey, file, T, uploads)
    expect(batches).toEqual([])
    // Seen again later: the row is rewritten, its part unchanged: no pool statement.
    await send(p.importKey, file, T + MIN)
    expect(batches).toEqual([1])
    batches.length = 0
    // A chest seen closed after its opening: its drops leave (the row's update,
    // the two upserts, the items' DELETE).
    await send(p.importKey, { seen: [seen(scene, 2)] }, T + 2 * MIN)
    expect(batches).toEqual([1 + 3])
    spy.mockRestore()
  })

  it('rolls the whole batch back when a row changed since it was read', async () => {
    const scene = freshScene()
    const p = await player()
    await send(p.importKey, { seen: [seen(scene, 1)] })
    const before = await pool(scene)
    const row = await env.MAP_DB.prepare(
      'SELECT data FROM map_chests WHERE account_id = ?1 AND scene = ?2',
    )
      .bind(p.accountId, scene)
      .first<{ data: ArrayBuffer }>()
    const stale = new Uint8Array(row!.data)
    // Another write came first: the bytes the batch was computed from are gone.
    await send(p.importKey, { seen: [seen(scene, 1), seen(scene, 2)] }, T + MIN)
    const after = await pool(scene)
    const delta = addPoolDelta(
      emptyPoolDelta(),
      scene,
      null,
      new Map([
        [chestKey(5), { x: 1, y: 2, z: 3, gadget: 0, seen: 1, opened: 1, items: [[201, 5]] }],
      ]),
    )
    const statements = poolStatements(
      env.MAP_DB,
      p.accountId,
      [{ scene, before: stale, pooled: 1 }],
      delta,
    )
    const failure = await env.MAP_DB.batch([
      ...statements.head,
      env.MAP_DB.prepare('UPDATE map_chests SET pooled = 0 WHERE account_id = ?1').bind(
        p.accountId,
      ),
    ]).catch((error: unknown) => error)
    expect(isPoolConflict(failure)).toBe(true)
    // Nothing of it stayed: not the counts, not the row's flag.
    expect(await pool(scene)).toEqual(after)
    expect(after).not.toEqual(before)
    expect(await pooledFlags(p.accountId)).toEqual([1])
  })

  it('reads gdt-map at most once an hour per place, and answers 503 without it', async () => {
    const scene = freshScene()
    await fourPlayers(scene)
    const first = await publicRead<MapPoolResponse>(`/api/map/pool/${scene}`)
    expect(first.body.chests).toHaveLength(1)
    // A fifth player: the cached answer stands until it expires.
    const fifth = await player()
    await send(fifth.importKey, { seen: [seen(scene, 2)] })
    expect((await pool(scene)).chests.find((c) => c.chest === chestKey(2))).toMatchObject({
      seen: 3,
    })
    const second = await publicRead<MapPoolResponse>(`/api/map/pool/${scene}`)
    expect(second.body).toEqual(first.body)

    const without = withEnv({ MAP_DB: undefined })
    const response = await without(`${ORIGIN}/api/map/pool/${scene + 1000}`, {
      headers: { 'cf-connecting-ip': '2001:db8:6::1' },
    })
    expect(response.status).toBe(503)
    expect(((await response.json()) as { error: { code: string } }).error.code).toBe(
      'map_unavailable',
    )
  })
})
