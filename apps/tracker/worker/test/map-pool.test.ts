import {
  POOL_ARTIFACTS,
  POOL_ITEMS_MIN_OPENED,
  POOL_LIST_MIN_SEEN,
  POOL_WEAPONS,
  type AccountCreatedResponse,
  type Good,
  type MapPoolChestResponse,
  type MapPoolResponse,
  type MapPoolTypesResponse,
  type PartsResponse,
  POOL_MAX_AMOUNT,
  addPoolDelta,
  decodeChestStore,
  emptyPoolDelta,
  poolTypesAnswer,
  sceneContribution,
  typeSums,
  type PoolAmountRow,
  type PoolTypeRow,
} from '@gdt/shared'
import { env } from 'cloudflare:test'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { sweepMapOrphans } from '../services/map-db'
import { POOL_PIECE_BYTES, isPoolConflict, jsonPieces, poolStatements } from '../services/map-pool'
import { rebuildPool, reconcilePool } from '../services/map-pool-admin'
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

/** The scene's pool tables as stored (per chest and per chest type). */
async function pool(scene: number) {
  const [chests, items, types, amounts] = await env.MAP_DB.batch<Record<string, unknown>>([
    env.MAP_DB.prepare(
      'SELECT chest, x, y, z, gadget, seen, opened FROM map_pool_chests WHERE scene = ?1 ORDER BY chest',
    ).bind(scene),
    env.MAP_DB.prepare(
      'SELECT chest, item, n, total, lo, hi FROM map_pool_items WHERE scene = ?1 ORDER BY chest, item',
    ).bind(scene),
    env.MAP_DB.prepare(
      'SELECT gadget, look, openings, players FROM map_pool_types WHERE scene = ?1 ORDER BY gadget, look',
    ).bind(scene),
    env.MAP_DB.prepare(
      `SELECT gadget, look, item, bucket, n, total FROM map_pool_amounts WHERE scene = ?1
        ORDER BY gadget, look, item, bucket`,
    ).bind(scene),
  ])
  return {
    chests: chests!.results,
    items: items!.results,
    types: types!.results,
    amounts: amounts!.results,
  }
}

const EMPTY = { chests: [], items: [], types: [], amounts: [] }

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
      // One type (gadget 70210011, look 2): three openings, three players.
      types: [{ gadget: 70210011, look: 2, openings: 3, players: 3 }],
      amounts: [
        { gadget: 70210011, look: 2, item: POOL_WEAPONS, bucket: 1, n: 1, total: 1 },
        { gadget: 70210011, look: 2, item: POOL_ARTIFACTS, bucket: 1, n: 1, total: 1 },
        { gadget: 70210011, look: 2, item: POOL_ARTIFACTS, bucket: 2, n: 1, total: 2 },
        { gadget: 70210011, look: 2, item: 201, bucket: 10, n: 3, total: 30 },
        { gadget: 70210011, look: 2, item: 202, bucket: 4200, n: 1, total: 4200 },
        { gadget: 70210011, look: 2, item: 202, bucket: 4600, n: 1, total: 4600 },
        { gadget: 70210011, look: 2, item: 202, bucket: 5100, n: 1, total: 5100 },
      ],
    })
    // The list and a chest's items answer from the first sighting / opening.
    expect([POOL_LIST_MIN_SEEN, POOL_ITEMS_MIN_OPENED]).toEqual([1, 1])

    const list = await publicRead<MapPoolResponse>(`/api/map/pool/${scene}`)
    expect(list.status).toBe(200)
    expect(list.cache).toBe('public, max-age=600')
    // Every chest a shared Capture saw, with its gadget appended.
    expect(list.body).toEqual({
      chests: [
        [chestKey(1), 101, 20, -30, 4, 3, 70210011],
        [chestKey(2), 101, 20, -30, 2, 0, 70210011],
      ],
    })
    const one = await publicRead<MapPoolChestResponse>(`/api/map/pool/${scene}/${chestKey(1)}`)
    expect(one.cache).toBe('public, max-age=600')
    expect(one.body).toEqual({
      seen: 4,
      opened: 3,
      items: [
        [201, 3, 10, 10],
        [202, 3, 4200, 5100],
        [POOL_ARTIFACTS, 2, 1, 2],
        [POOL_WEAPONS, 1, 1, 1],
      ],
      gadget: 70210011,
    })
    // Seen by two, opened by none: its figures, no items.
    const two = await publicRead<MapPoolChestResponse>(`/api/map/pool/${scene}/${chestKey(2)}`)
    expect(two.body).toEqual({ seen: 2, opened: 0, items: [], gadget: 70210011 })
    const none = await publicRead<MapPoolChestResponse>(`/api/map/pool/${scene}/${chestKey(9)}`)
    expect(none.body).toEqual({ seen: 0, opened: 0, items: [], gadget: 0 })
    // Nothing in the answers but totals: no account, user or time.
    const text = JSON.stringify([list.body, one.body])
    expect(text).not.toMatch(/account|user|time|812345678/i)
    // Bad parameters: 404.
    expect((await publicRead(`/api/map/pool/0`)).status).toBe(404)
    expect((await publicRead(`/api/map/pool/${scene}/1:x`)).status).toBe(404)
  })

  it('answers a chest seen and opened by one player, with its items, from the first opening', async () => {
    const scene = freshScene()
    const only = await player()
    await send(only.importKey, { opened: [opened(scene, 1, s(T), [201, 5, 202, 1712])] })
    const list = await publicRead<MapPoolResponse>(`/api/map/pool/${scene}`)
    expect(list.body).toEqual({ chests: [[chestKey(1), 101, 20, -30, 1, 1, 70210011]] })
    const one = await publicRead<MapPoolChestResponse>(`/api/map/pool/${scene}/${chestKey(1)}`)
    expect(one.body).toEqual({
      seen: 1,
      opened: 1,
      items: [
        [201, 1, 5, 5],
        [202, 1, 1712, 1712],
      ],
      gadget: 70210011,
    })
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
    await send(owner.importKey, { opened: [opened(scene, 1, s(T), [201, 5])] })
    expect(await pool(scene)).toEqual(EMPTY)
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

  it('adds no statement to an upload that changes no chest, and at most 5 to one that does', async () => {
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
    // A new row: its insert + the chests, items, types and amounts statements: 5 for an
    // ordinary upload (more only when a difference is past POOL_PIECE_BYTES).
    await send(p.importKey, file)
    expect(batches).toEqual([5])
    batches.length = 0
    // The same file again (the same capture time): no batch at all.
    await send(p.importKey, file, T, uploads)
    expect(batches).toEqual([])
    // Seen again later: the row is rewritten, its part unchanged: no pool statement.
    await send(p.importKey, file, T + MIN)
    expect(batches).toEqual([1])
    batches.length = 0
    // A chest seen closed after its opening: its drops leave (the row's update,
    // the four upserts, the items', types' and amounts' DELETEs).
    await send(p.importKey, { seen: [seen(scene, 2)] }, T + 2 * MIN)
    expect(batches).toEqual([1 + 4 + 3])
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
        [
          chestKey(5),
          { x: 1, y: 2, z: 3, gadget: 0, look: 1, seen: 1, opened: 1, items: [[201, 5]] },
        ],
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
    expect(first.body.chests).toHaveLength(2)
    // A fifth player: the cached answer stands until it expires.
    const fifth = await player()
    await send(fifth.importKey, { seen: [seen(scene, 3)] })
    expect((await pool(scene)).chests.find((c) => c.chest === chestKey(3))).toMatchObject({
      seen: 1,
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

/** A Capture opening of a chest of `gadget` at model level `tier`. */
const openedAs = (
  scene: number,
  config: number,
  gadget: number,
  tier: number,
  drops: number[],
): unknown[] => [scene, G, config, tier, 100.5, 20, -30.25, s(T) - 60, gadget, drops]

describe('the chest types', () => {
  it('answers a type past both floors, per gadget and per look, cached, players as a lower bound', async () => {
    // Look 1 (model level 1) is used by no other test of this file: its figures are these.
    const X = 7_100_001
    const Y = 7_100_002
    const Z = 7_100_003
    const a = freshScene()
    const b = freshScene()
    // Gadget X: three players of scene a, four openings each: 12 openings, 3 players.
    const xs = [await player(), await player(), await player()]
    for (const [i, p] of xs.entries()) {
      const list = [1, 2, 3, 4].map((c) =>
        openedAs(a, c, X, 1, [
          201,
          2,
          202,
          1500 + i * 100 + c,
          81_524,
          1,
          ...(c === 4 ? [81_534, 1] : []),
        ]),
      )
      await send(p.importKey, { opened: list }, T + i * MIN)
    }
    // Gadget Y: two players of scene a and two of scene b, three openings each: 12
    // openings by four players, but at most two in one scene: not answered.
    const ys = [await player(), await player(), await player(), await player()]
    for (const [i, p] of ys.entries()) {
      const scene = i < 2 ? a : b
      const list = [11, 12, 13].map((c) => openedAs(scene, c, Y, 1, [201, 2, 202, 900]))
      await send(p.importKey, { opened: list }, T + i * MIN)
    }
    // Gadget Z: three players of scene a, one opening each: 3 openings, not answered. With
    // Y it makes look 1's rest outside X (15 openings, 3 players in one scene) pass both
    // floors, so X's own figures may be answered (complementary suppression otherwise).
    const zs = [await player(), await player(), await player()]
    for (const [i, p] of zs.entries()) {
      await send(p.importKey, { opened: [openedAs(a, 21, Z, 1, [201, 2, 202, 900])] }, T + i * MIN)
    }
    expect(await outOfSync(a)).toEqual([])
    expect(await outOfSync(b)).toEqual([])

    const first = await publicRead<MapPoolTypesResponse>('/api/map/pool/types')
    expect(first.status).toBe(200)
    expect(first.cache).toBe('public, max-age=600')
    const xType = first.body.gadgets.find((t) => t.gadget === X)
    expect(xType).toEqual({
      gadget: X,
      look: 1,
      openings: 12,
      players: 3,
      items: [
        {
          item: POOL_ARTIFACTS,
          n: 12,
          total: 15,
          amounts: [
            [1, 9],
            [2, 3],
          ],
        },
        { item: 201, n: 12, total: 24, amounts: [[2, 12]] },
        {
          item: 202,
          n: 12,
          // 1500 + 100 x player + chest, over three players and chests 1-4.
          total: 19_230,
          amounts: [
            [1500, 4],
            [1600, 4],
            [1700, 4],
          ],
        },
      ],
    })
    expect(first.body.gadgets.find((t) => t.gadget === Y)).toBeUndefined()
    expect(first.body.gadgets.find((t) => t.gadget === Z)).toBeUndefined()
    // The look: every gadget, 27 openings, players the most of one scene's row (3).
    expect(first.body.looks.find((t) => t.look === 1)).toMatchObject({
      gadget: 0,
      look: 1,
      openings: 27,
      players: 3,
    })
    const look1 = first.body.looks.find((t) => t.look === 1)!
    expect(look1.items.find((i) => i.item === 202)).toEqual({
      item: 202,
      n: 27,
      total: xType!.items[2]!.total + 15 * 900,
      amounts: [
        [900, 15],
        [1500, 4],
        [1600, 4],
        [1700, 4],
      ],
    })
    // Nothing but totals.
    expect(JSON.stringify(first.body)).not.toMatch(/account|user|time|scene|812345678/i)

    // A player switches off: the tables lose their part at once; the answer stays cached.
    await setShare(xs[0]!, false)
    expect((await pool(a)).types.find((t) => t.gadget === X)).toEqual({
      gadget: X,
      look: 1,
      openings: 8,
      players: 2,
    })
    expect(await outOfSync(a)).toEqual([])
    const second = await publicRead<MapPoolTypesResponse>('/api/map/pool/types')
    expect(second.body).toEqual(first.body)
    // Recomputed now, gadget X is under the players' floor.
    const { results: types } = await env.MAP_DB.prepare(
      'SELECT scene, gadget, look, openings, players FROM map_pool_types',
    ).all<PoolTypeRow>()
    const { results: amounts } = await env.MAP_DB.prepare(
      `SELECT gadget, look, item, bucket, sum(n) AS n, sum(total) AS total
         FROM map_pool_amounts GROUP BY gadget, look, item, bucket`,
    ).all<PoolAmountRow>()
    expect(poolTypesAnswer(types, amounts).gadgets.find((t) => t.gadget === X)).toBeUndefined()

    const without = withEnv({ MAP_DB: undefined })
    const response = await without(`${ORIGIN}/api/map/pool/types`, {
      headers: { 'cf-connecting-ip': '2001:db8:6::2' },
    })
    expect(response.status).toBe(503)
  })

  it(
    'any sequence of merges, re-uploads, hand marks, switches and deletes leaves the types equal to a rebuild',
    { timeout: 300_000 },
    async () => {
      const scene = freshScene()
      // A small seeded generator: the same sequence on every run.
      let seed = 0x5eed1234
      const rand = (n: number) => {
        seed = (seed + 0x6d2b79f5) | 0
        let t = Math.imul(seed ^ (seed >>> 15), 1 | seed)
        t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t
        return ((((t ^ (t >>> 14)) >>> 0) % n) + n) % n
      }
      const gadgets = [7_200_001, 7_200_002]
      const players: Player[] = [await player(), await player(), await player()]
      const files = new Map<number, unknown>()
      let clock = T
      let counted = 0
      const ops = new Set<number>()
      for (let step = 0; step < 30; step++) {
        const at = rand(players.length)
        const p = players[at]!
        const op = rand(6)
        ops.add(op)
        clock += MIN
        if (op <= 1) {
          // A merge: a few chests opened (or seen) with drops that vary.
          const opened: unknown[] = []
          const seenList: unknown[] = []
          for (let k = 0; k < 3; k++) {
            const config = 1 + rand(6)
            const gadget = gadgets[rand(2)]!
            if (rand(3) === 0) {
              seenList.push([scene, G, config, 3, 100.5, 20, -30.25, 0, gadget])
            } else {
              const drops = [201, 2 + rand(2) * 3, 202, 800 + rand(1500), 81_524 + rand(3), 1]
              if (rand(2)) drops.push(81_600, 1)
              if (rand(4) === 0) drops.push(11_301, 1)
              opened.push([scene, G, config, 3, 100.5, 20, -30.25, s(clock) - 30, gadget, drops])
            }
          }
          const file = { ...(seenList.length ? { seen: seenList } : {}), opened }
          files.set(at, file)
          await send(p.importKey, file, clock)
        } else if (op === 2 && files.has(at)) {
          // The same file again, later (a re-upload).
          await send(p.importKey, files.get(at), clock)
        } else if (op === 3) {
          // A hand mark: open or close a chest by hand (404 when the row has no such chest).
          await p.client.fetch(`/api/accounts/${p.accountId}/map-chests`, {
            method: 'PATCH',
            json: { scene, group: G, config: 1 + rand(6), opened: rand(2) === 0 },
          })
        } else if (op === 4) {
          await setShare(p, rand(2) === 0)
        } else {
          // The account deleted; a new player takes its place.
          expect(
            (await p.client.fetch(`/api/accounts/${p.accountId}`, { method: 'DELETE' })).status,
          ).toBe(204)
          files.delete(at)
          players[at] = await player()
        }
        expect(await outOfSync(scene), `step ${step} op ${op}`).toEqual([])
        // A rebuild finds nothing to change in the counts (an item's lo / hi may be wider
        // than the rows' after a report left, by design: outOfSync allows that).
        const dry = await rebuildPool(env.MAP_DB, { scenes: [scene] })
        expect(dry, `step ${step} op ${op}`).toMatchObject({ chests: 0, types: 0, amounts: 0 })
        counted = Math.max(counted, (await pool(scene)).amounts.length)
      }
      expect(counted).toBeGreaterThan(0)
      expect([...ops].sort()).toEqual([0, 1, 2, 3, 4, 5])
      // Something was counted along the way, and it all leaves with the players.
      for (const p of players) {
        await p.client.fetch(`/api/accounts/${p.accountId}`, { method: 'DELETE' })
      }
      expect(await pool(scene)).toEqual(EMPTY)
    },
  )
})

/**
 * The pool of `scene` recomputed from its `pooled = 1` rows, against the
 * tables: the differences (counts and totals exactly; a stored range may be
 * wider than the rows', never narrower). Empty when they agree.
 */
async function outOfSync(scene: number): Promise<string[]> {
  const { results: rows } = await env.MAP_DB.prepare(
    'SELECT data FROM map_chests WHERE scene = ?1 AND pooled = 1',
  )
    .bind(scene)
    .all<{ data: ArrayBuffer }>()
  const want = new Map<string, [number, number]>()
  const items = new Map<string, [number, number, number, number]>()
  const types = new Map<string, [number, number]>()
  const amounts = new Map<string, [number, number]>()
  for (const row of rows) {
    const records = decodeChestStore(new Uint8Array(row.data))
    if (!records) return ['unreadable row']
    const parts = sceneContribution(scene, records)
    for (const [key, sum] of typeSums(parts)) {
      const t = types.get(key) ?? [0, 0]
      types.set(key, [t[0] + sum.openings, t[1] + 1])
      for (const [k, [n, total]] of sum.amounts) {
        const a = amounts.get(`${key}:${k}`) ?? [0, 0]
        amounts.set(`${key}:${k}`, [a[0] + n, a[1] + total])
      }
    }
    for (const [chest, part] of parts) {
      const w = want.get(chest) ?? [0, 0]
      want.set(chest, [w[0] + part.seen, w[1] + part.opened])
      for (const [item, amount] of part.items) {
        const k = `${chest}|${item}`
        const i = items.get(k) ?? [0, 0, Infinity, -Infinity]
        items.set(k, [i[0] + 1, i[1] + amount, Math.min(i[2], amount), Math.max(i[3], amount)])
      }
    }
  }
  const table = await pool(scene)
  const out: string[] = []
  for (const c of table.chests) {
    const w = want.get(String(c.chest)) ?? [0, 0]
    if (Number(c.seen) !== w[0] || Number(c.opened) !== w[1]) {
      out.push(`chest ${c.chest} ${c.seen}/${c.opened} rows ${w[0]}/${w[1]}`)
    }
    want.delete(String(c.chest))
  }
  for (const [c, w] of want) out.push(`chest ${c} missing, rows ${w[0]}/${w[1]}`)
  for (const i of table.items) {
    const k = `${i.chest}|${i.item}`
    const w = items.get(k)
    if (!w) out.push(`item ${k} extra`)
    else if (Number(i.n) !== w[0] || Number(i.total) !== w[1]) out.push(`item ${k} differs`)
    else if (Number(i.lo) > w[2] || Number(i.hi) < w[3]) out.push(`item ${k} range too narrow`)
    items.delete(k)
  }
  for (const k of items.keys()) out.push(`item ${k} missing`)
  for (const t of table.types) {
    const k = `${t.gadget}:${t.look}`
    const w = types.get(k)
    if (!w) out.push(`type ${k} extra`)
    else if (Number(t.openings) !== w[0] || Number(t.players) !== w[1]) {
      out.push(`type ${k} ${t.openings}/${t.players} rows ${w[0]}/${w[1]}`)
    }
    types.delete(k)
  }
  for (const k of types.keys()) out.push(`type ${k} missing`)
  for (const a of table.amounts) {
    const k = `${a.gadget}:${a.look}:${a.item}:${a.bucket}`
    const w = amounts.get(k)
    if (!w) out.push(`amount ${k} extra`)
    else if (Number(a.n) !== w[0] || Number(a.total) !== w[1]) out.push(`amount ${k} differs`)
    amounts.delete(k)
  }
  for (const k of amounts.keys()) out.push(`amount ${k} missing`)
  return out
}

/** Runs `during` once, right before the first MAP_DB batch whose SQL matches `pattern` is sent. */
function before(pattern: RegExp, during: () => Promise<unknown>): () => boolean {
  const original = env.MAP_DB.batch.bind(env.MAP_DB)
  let fired = false
  const spy = vi
    .spyOn(env.MAP_DB, 'batch')
    .mockImplementation(async (statements: D1PreparedStatement[]) => {
      const sql = statements
        .map((st) => String((st as unknown as { statement?: string }).statement ?? ''))
        .join(';')
      if (!fired && pattern.test(sql)) {
        fired = true
        spy.mockRestore()
        await during()
      }
      return original(statements)
    })
  return () => fired
}

describe('the shared chest figures under races', () => {
  it('a switch-off reconcile between a hand change read and its write: the pool stays the rows', async () => {
    const scene = freshScene()
    for (const other of [await player(), await player()]) {
      await send(other.importKey, { seen: [seen(scene, 1)] })
    }
    const p = await player()
    await send(p.importKey, { seen: [seen(scene, 1)] })
    expect(await outOfSync(scene)).toEqual([])
    // The hand change's write (a hand opening: no difference to count) waits for the switch.
    const fired = before(
      /SET data = \?3, count = \?4, opened = \?5, updated_at = \?6, pooled = \?8/,
      () => setShare(p, false),
    )
    const patched = await p.client.fetch(`/api/accounts/${p.accountId}/map-chests`, {
      method: 'PATCH',
      json: { scene, group: G, config: 1, opened: true },
    })
    expect(fired()).toBe(true)
    expect(patched.status).toBe(200)
    expect(await pooledFlags(p.accountId)).toEqual([0])
    expect(await outOfSync(scene)).toEqual([])
    expect((await pool(scene)).chests).toMatchObject([{ seen: 2 }])
    // On and off again: still the rows.
    await setShare(p, true)
    expect(await outOfSync(scene)).toEqual([])
    expect((await pool(scene)).chests).toMatchObject([{ seen: 3 }])
    await setShare(p, false)
    expect(await outOfSync(scene)).toEqual([])
    expect((await pool(scene)).chests).toMatchObject([{ seen: 2 }])
  })

  it('a switch-on reconcile between an upload merge read and its write: the pool stays the rows', async () => {
    const scene = freshScene()
    const p = await player()
    await setShare(p, false)
    await send(p.importKey, { seen: [seen(scene, 1)] })
    // The same chest seen again later: the row changes, its part does not.
    const fired = before(/UPDATE map_chests SET data = \?3, count = \?4/, () => setShare(p, true))
    await send(p.importKey, { seen: [seen(scene, 1)] }, T + MIN)
    expect(fired()).toBe(true)
    expect(await pooledFlags(p.accountId)).toEqual([1])
    expect(await outOfSync(scene)).toEqual([])
    expect((await pool(scene)).chests).toMatchObject([{ seen: 1 }])
    // Off, then the account deleted: nothing of it stays counted.
    await setShare(p, false)
    expect(
      (await p.client.fetch(`/api/accounts/${p.accountId}`, { method: 'DELETE' })).status,
    ).toBe(204)
    expect(await pool(scene)).toEqual(EMPTY)
  })
})

/** `count` openings of `scene` from config `from` on, eight drops each (ordinary amounts). */
function bigOpenings(scene: number, from: number, count: number): unknown[] {
  const list: unknown[] = []
  for (let c = from; c < from + count; c++) {
    const drops = [102, 400, 201, 5, 202, 1500, 81_524 + (c % 9), 1, 104_003, 2, 104_011, 3]
    drops.push(104_301, 2, 104_302, 1)
    list.push([
      scene,
      133_000_000 + Math.floor(c / 40),
      100_000 + c,
      2,
      (c % 2000) * 3,
      20,
      -30,
      s(T),
      70210011,
      drops,
    ])
  }
  return list
}

describe('the shared chest figures at size', () => {
  it('cuts a difference into pieces of at most POOL_PIECE_BYTES', () => {
    const rows = Array.from({ length: 30_000 }, (_, i) => [
      41,
      `${G}:${i}`,
      i,
      -1,
      -1,
      2_147_483_647,
      0,
    ])
    const pieces = jsonPieces(rows)
    expect(pieces.length).toBeGreaterThan(1)
    for (const piece of pieces) expect(piece.length).toBeLessThanOrEqual(POOL_PIECE_BYTES)
    expect(pieces.flatMap((p) => JSON.parse(p) as unknown[])).toEqual(rows)
    expect(jsonPieces([])).toEqual(['[]'])
  })

  it(
    'a row of 8,000 openings x 8 drops leaves on switch off, account delete and the sweep',
    { timeout: 300_000 },
    async () => {
      const scene = freshScene()
      const empty = EMPTY
      const grow = async (p: Player) => {
        for (let k = 0; k < 4; k++) {
          await send(p.importKey, { opened: bigOpenings(scene, k * 2000, 2000) }, T + k * MIN)
        }
        const row = await env.MAP_DB.prepare(
          'SELECT count, pooled FROM map_chests WHERE account_id = ?1',
        )
          .bind(p.accountId)
          .first<{ count: number; pooled: number }>()
        expect(row).toEqual({ count: 8000, pooled: 1 })
        expect((await pool(scene)).items.length).toBeGreaterThan(30_000)
        expect(await outOfSync(scene)).toEqual([])
      }

      // Switch off: the pool exactly back (empty), in one batch of several pieces.
      const p = await player()
      await grow(p)
      const sizes: number[] = []
      const original = env.MAP_DB.batch.bind(env.MAP_DB)
      const spy = vi
        .spyOn(env.MAP_DB, 'batch')
        .mockImplementation(async (statements: D1PreparedStatement[]) => {
          sizes.push(statements.length)
          return original(statements)
        })
      await setShare(p, false)
      spy.mockRestore()
      expect(await pooledFlags(p.accountId)).toEqual([0])
      expect(await pool(scene)).toEqual(empty)
      expect(Math.max(...sizes)).toBeGreaterThan(5)

      // On again, then the account deleted: back to empty.
      await setShare(p, true)
      expect(await outOfSync(scene)).toEqual([])
      expect(
        (await p.client.fetch(`/api/accounts/${p.accountId}`, { method: 'DELETE' })).status,
      ).toBe(204)
      expect(await pool(scene)).toEqual(empty)
      expect(await pooledFlags(p.accountId)).toEqual([])

      // The sweep: an orphan of the same size goes, with its part.
      const q = await player()
      await grow(q)
      const orphan = 2_100_000_000 + scene
      await env.MAP_DB.prepare('UPDATE map_chests SET account_id = ?2 WHERE account_id = ?1')
        .bind(q.accountId, orphan)
        .run()
      expect(await sweepMapOrphans(env.DB, env.MAP_DB, { from: orphan })).toBe(1)
      expect(await pool(scene)).toEqual(empty)
    },
  )

  it(
    'stores a hostile upload (2,000 openings x 32 pairs) and counts none of its huge amounts',
    { timeout: 300_000 },
    async () => {
      const scene = freshScene()
      const p = await player()
      const list: unknown[] = []
      for (let c = 1; c <= 2000; c++) {
        const drops: number[] = []
        for (let i = 0; i < 32; i++) drops.push(100_000 + i * 1000 + c, 1_000_000_000)
        list.push([
          scene,
          2_000_000_000 + (c % 7),
          1_000_000 + c,
          2,
          100 + c,
          20,
          -30,
          s(T),
          70210011,
          drops,
        ])
      }
      await send(p.importKey, { opened: list })
      const row = await env.MAP_DB.prepare(
        'SELECT count, pooled FROM map_chests WHERE account_id = ?1',
      )
        .bind(p.accountId)
        .first<{ count: number; pooled: number }>()
      expect(row?.pooled).toBe(1)
      expect(row!.count).toBeGreaterThan(0)
      const stored = await pool(scene)
      expect(stored.chests.length).toBe(row!.count)
      // Every amount is above POOL_MAX_AMOUNT: no item is counted.
      expect(1_000_000_000).toBeGreaterThan(POOL_MAX_AMOUNT)
      expect(stored.items).toEqual([])
      expect(await outOfSync(scene)).toEqual([])
      await setShare(p, false)
      expect(await pool(scene)).toEqual(EMPTY)
    },
  )
})

describe('admin:pool', () => {
  const setSwitch = (userId: number, on: boolean) =>
    env.DB.prepare(
      `UPDATE users SET settings = json_set(COALESCE(settings, '{}'), '$.mapShare', json(?2))
        WHERE id = ?1`,
    )
      .bind(userId, on ? 'true' : 'false')
      .run()

  it('reconcile: rows whose pooled differs from the switch (1.21.2 rows) are brought to it', async () => {
    const scene = freshScene()
    await fourPlayers(scene)
    const four = await pool(scene)
    // A 1.21.2 row: written with pooled = 0 while its owner shares (the switch set here by
    // hand, without the Worker's reconcile).
    const old = await player()
    await setShare(old, false)
    await send(old.importKey, { opened: [opened(scene, 1, s(T), [201, 10, 202, 4600])] })
    await setSwitch(old.userId, true)
    // A row still pooled while its owner's switch is off (a reconcile that died).
    const quit = await player()
    await send(quit.importKey, { seen: [seen(scene, 2)] })
    await setSwitch(quit.userId, false)

    const dry = await reconcilePool(env.DB, env.MAP_DB)
    expect(dry).toMatchObject({ differ: 2, changed: 0 })
    expect(await pooledFlags(old.accountId)).toEqual([0])
    const applied = await reconcilePool(env.DB, env.MAP_DB, { apply: true })
    expect(applied).toMatchObject({ differ: 2, changed: 2, skipped: 0 })
    expect([await pooledFlags(old.accountId), await pooledFlags(quit.accountId)]).toEqual([
      [1],
      [0],
    ])
    expect(await outOfSync(scene)).toEqual([])
    expect((await pool(scene)).chests).toEqual([
      { ...four.chests[0], seen: 5, opened: 4 },
      four.chests[1],
    ])
    expect(await reconcilePool(env.DB, env.MAP_DB)).toMatchObject({ differ: 0 })
  })

  it('--rebuild: a corrupted pool comes back exactly, writing only the differences', async () => {
    const scene = freshScene()
    await fourPlayers(scene)
    const good = await pool(scene)
    expect(await rebuildPool(env.MAP_DB, { scenes: [scene] })).toEqual({
      scenes: 1,
      chests: 0,
      items: 0,
      types: 0,
      amounts: 0,
      skipped: [],
    })
    // Corrupted: a count and a position off, a chest gone, a stray chest, an item's
    // range and total off, an item gone, a stray item.
    await env.MAP_DB.batch([
      env.MAP_DB.prepare(
        'UPDATE map_pool_chests SET seen = 9, x = 5 WHERE scene = ?1 AND chest = ?2',
      ).bind(scene, chestKey(1)),
      env.MAP_DB.prepare('DELETE FROM map_pool_chests WHERE scene = ?1 AND chest = ?2').bind(
        scene,
        chestKey(2),
      ),
      env.MAP_DB.prepare(
        `INSERT INTO map_pool_chests (scene, chest, x, y, z, gadget, seen, opened)
         VALUES (?1, '1:1', 0, 0, 0, 0, 7, 7)`,
      ).bind(scene),
      env.MAP_DB.prepare(
        'UPDATE map_pool_items SET lo = 1, total = 3 WHERE scene = ?1 AND item = 202',
      ).bind(scene),
      env.MAP_DB.prepare('DELETE FROM map_pool_items WHERE scene = ?1 AND item = 201').bind(scene),
      env.MAP_DB.prepare(
        `INSERT INTO map_pool_items (scene, chest, item, n, total, lo, hi)
         VALUES (?1, ?2, 999, 4, 4, 1, 1)`,
      ).bind(scene, chestKey(1)),
      // The types: a count off, a stray type; an amount off, one gone, a stray one.
      env.MAP_DB.prepare('UPDATE map_pool_types SET players = 9 WHERE scene = ?1').bind(scene),
      env.MAP_DB.prepare(
        `INSERT INTO map_pool_types (scene, gadget, look, openings, players)
         VALUES (?1, 5, 1, 50, 50)`,
      ).bind(scene),
      env.MAP_DB.prepare(
        'UPDATE map_pool_amounts SET total = 7 WHERE scene = ?1 AND item = 201',
      ).bind(scene),
      env.MAP_DB.prepare(
        'DELETE FROM map_pool_amounts WHERE scene = ?1 AND item = 202 AND bucket = 4600',
      ).bind(scene),
      env.MAP_DB.prepare(
        `INSERT INTO map_pool_amounts (scene, gadget, look, item, bucket, n, total)
         VALUES (?1, 70210011, 2, 999, 1, 3, 3)`,
      ).bind(scene),
    ])
    expect(await pool(scene)).not.toEqual(good)
    const dry = await rebuildPool(env.MAP_DB, { scenes: [scene] })
    expect(dry).toEqual({ scenes: 1, chests: 3, items: 3, types: 2, amounts: 3, skipped: [] })
    expect(await pool(scene)).not.toEqual(good)
    const applied = await rebuildPool(env.MAP_DB, { scenes: [scene], apply: true })
    expect(applied).toEqual(dry)
    expect(await pool(scene)).toEqual(good)
    // A second run finds nothing.
    expect(await rebuildPool(env.MAP_DB, { scenes: [scene] })).toMatchObject({
      chests: 0,
      items: 0,
      types: 0,
      amounts: 0,
    })
  })

  it('--rebuild: a scene written meanwhile is rolled back and read again', async () => {
    const scene = freshScene()
    await fourPlayers(scene)
    const good = await pool(scene)
    await env.MAP_DB.prepare('UPDATE map_pool_chests SET seen = 1 WHERE scene = ?1')
      .bind(scene)
      .run()
    const late = await player()
    // A merge lands between the rebuild's read and its write: that write is refused.
    const fired = before(/FROM \(SELECT count\(\*\) AS count/, () =>
      send(late.importKey, { seen: [seen(scene, 2)] }, T + 9 * MIN),
    )
    const report = await rebuildPool(env.MAP_DB, { scenes: [scene], apply: true })
    expect(fired()).toBe(true)
    expect(report.skipped).toEqual([])
    expect(await outOfSync(scene)).toEqual([])
    expect((await pool(scene)).chests).toEqual([good.chests[0], { ...good.chests[1], seen: 3 }])
  })
})
