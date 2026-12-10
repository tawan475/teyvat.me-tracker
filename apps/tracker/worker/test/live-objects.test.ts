/**
 * World objects (gi-objects contract v1): `POST /api/irminsul/chests` takes
 * `gi_objects` beside `gi_chests`, an upload's `gi_objects` is merged after
 * its answer, both into ONE `map_objects` row per account and scene (the
 * newest sighting wins), read back by `GET /api/accounts/:id/map-objects`
 * and cleared by hand by its PATCH. Made-up objects and the placeholder UID
 * only.
 */
import {
  decodeObjectStore,
  fromBase64,
  recordUnmarks,
  type AccountCreatedResponse,
  type ImportKeyResponse,
  type ImportResponse,
  type LiveEvent,
  type MapObjectsPatchResponse,
  type MapObjectsResponse,
  type ObjectRecord,
} from '@gdt/shared'
import { env } from 'cloudflare:test'
import { describe, expect, it } from 'vitest'
import {
  Client,
  ORIGIN,
  inOneWindow,
  irminsulForm,
  liveMessage,
  sampleGood,
  signUp,
  withEnv,
} from './client'
import fixture from '../../../../packages/shared/test/fixtures/gi-objects-fixture.json'

const UID = 812345678
const T = 1_796_000_000
const G = 133_002_011

/** The Worker called directly, waiting for the work it does after answering. */
const direct = withEnv({})

/** A valid object tuple (scene 3 unless given). */
const object = (config: number, family: number, state = 0, time = T, scene = 3): unknown[] => [
  scene,
  G,
  config,
  70710006,
  1203.5,
  210.25,
  -4410.75,
  state,
  time,
  family,
]
const chest = (config: number): unknown[] => [3, G, config, 2, 100.5, 20, -30.25, 0, 70210011]

async function setup() {
  const user = await signUp()
  const { account, importKey } = await user.client.json<AccountCreatedResponse>('/api/accounts', {
    method: 'POST',
    json: { name: 'Main', uid: String(UID), server: 'ASIA' },
  })
  return { ...user, account, importKey }
}

async function send(key: string, body: unknown): Promise<Response> {
  return direct(`${ORIGIN}/api/irminsul/chests`, {
    method: 'POST',
    headers: { 'x-import-key': key, 'content-type': 'application/json' },
    body: JSON.stringify(body),
  })
}

async function stored(key: string, body: unknown): Promise<number> {
  const response = await send(key, body)
  expect(response.status, await response.clone().text()).toBe(200)
  return ((await response.json()) as { stored: number }).stored
}

async function errorCode(response: Response): Promise<string> {
  return ((await response.json()) as { error: { code: string } }).error.code
}

async function rows(accountId: number) {
  return (
    await env.MAP_DB.prepare(
      'SELECT scene, count, last_key, updated_at, hex(data) AS data FROM map_objects WHERE account_id = ?1 ORDER BY scene',
    )
      .bind(accountId)
      .all<Record<string, unknown>>()
  ).results
}

async function storeOf(client: Client, id: number): Promise<Map<number, ObjectRecord[]>> {
  const { scenes } = await client.json<MapObjectsResponse>(`/api/accounts/${id}/map-objects`)
  return new Map(
    Object.entries(scenes).map(([scene, row]) => [
      Number(scene),
      decodeObjectStore(fromBase64(row.data)!)!,
    ]),
  )
}

/** A snapshot upload by import key, once its objects are merged. */
async function upload(key: string, extra: Record<string, unknown>, at: number) {
  const response = await direct(`${ORIGIN}/api/genshin-accounts-public/import-by-key`, {
    method: 'POST',
    headers: { 'x-import-key': key },
    body: irminsulForm({ ...sampleGood(), gi_off: [], ...extra }, at),
  })
  expect(response.status, await response.clone().text()).toBeLessThan(300)
  return (await response.json()) as ImportResponse
}

describe('POST /api/irminsul/chests with gi_objects', () => {
  it('takes chests and objects together, or objects alone, counting both', async () => {
    const { client, account, importKey } = await setup()
    expect(
      await stored(importKey, {
        gi_chests: { seen: [chest(1)] },
        gi_objects: { seen: [object(1, 1), object(2, 4, 203)] },
      }),
    ).toBe(3)
    expect(await stored(importKey, { gi_objects: { seen: [object(3, 6)] } })).toBe(1)
    const store = (await storeOf(client, account.id)).get(3)!
    expect(store.map((r) => [r.config, r.family, r.state])).toEqual([
      [1, 1, 0],
      [2, 4, 203],
      [3, 6, 0],
    ])
    const chests = await env.MAP_DB.prepare('SELECT count FROM map_chests WHERE account_id = ?1')
      .bind(account.id)
      .first<{ count: number }>()
    expect(chests?.count).toBe(1)
  })

  it('refuses a bad gi_objects list with 400 invalid_objects, merging nothing', async () => {
    const { account, importKey } = await setup()
    for (const bad of [{ seen: [[3, G, 1]] }, { seen: 'no' }, [object(1, 1)], 'objects']) {
      const response = await send(importKey, {
        gi_chests: { seen: [chest(1)] },
        gi_objects: bad,
      })
      expect(response.status, JSON.stringify(bad)).toBe(400)
      expect(await errorCode(response)).toBe('invalid_objects')
    }
    expect(await rows(account.id)).toEqual([])
    const chests = await env.MAP_DB.prepare('SELECT 1 FROM map_chests WHERE account_id = ?1')
      .bind(account.id)
      .all()
    expect(chests.results).toEqual([])
    // Only families this tracker does not know: valid, nothing kept.
    expect(await stored(importKey, { gi_objects: { seen: [object(1, 99)] } })).toBe(0)
    expect(await stored(importKey, { gi_objects: {} })).toBe(0)
    expect(await rows(account.id)).toEqual([])
  })

  it('never makes an account: 404 for a UID it has none for', async () => {
    const { client } = await setup()
    const key = (await client.json<ImportKeyResponse>('/api/me/import-key', { method: 'POST' }))
      .importKey
    const unknown = await send(key, { uid: 712345678, gi_objects: { seen: [object(1, 1)] } })
    expect(unknown.status).toBe(404)
    expect(await errorCode(unknown)).toBe('no_account')
    const without = await send(key, { gi_objects: { seen: [object(1, 1)] } })
    expect(without.status).toBe(422)
    expect(await errorCode(without)).toBe('uid_required')
    expect(await stored(key, { uid: UID, gi_objects: { seen: [object(1, 1)] } })).toBe(1)
  })

  it('shares the chests limiter: 20 a minute, never eating the live batches budget', async () => {
    const statuses = await inOneWindow(async () => {
      const { importKey } = await setup()
      const out: number[] = []
      for (let i = 0; i < 21; i++) {
        const body = i % 2 ? { gi_objects: { seen: [object(1, 6, 0, T + i)] } } : { gi_chests: {} }
        out.push((await send(importKey, body)).status)
      }
      const batch = await direct(`${ORIGIN}/api/irminsul/changes`, {
        method: 'POST',
        headers: { 'x-import-key': importKey, 'content-type': 'application/json' },
        body: JSON.stringify({
          format: 'GOOD-X-delta',
          v: 1,
          uid: 712345678,
          session: 'S1',
          seq: 1,
          base: 'b',
          at: T * 1000,
          changes: [],
        }),
      })
      out.push(batch.status)
      return out
    })
    expect(statuses.slice(0, 20).every((status) => status === 200)).toBe(true)
    expect(statuses[20]).toBe(429)
    expect(statuses[21]).not.toBe(429)
  })

  it('answers 503 without the map database', async () => {
    const { importKey } = await setup()
    const response = await withEnv({ MAP_DB: undefined })(`${ORIGIN}/api/irminsul/chests`, {
      method: 'POST',
      headers: { 'x-import-key': importKey, 'content-type': 'application/json' },
      body: JSON.stringify({ gi_objects: { seen: [object(1, 1)] } }),
    })
    expect(response.status).toBe(503)
  })
})

describe('the object store', () => {
  it('is idempotent: a resend of the same body writes nothing', async () => {
    const { account, importKey } = await setup()
    const body = { gi_objects: { seen: [object(1, 1), object(2, 3, 901)] } }
    expect(await stored(importKey, body)).toBe(2)
    const before = await rows(account.id)
    expect(before).toHaveLength(1)
    expect(await stored(importKey, body)).toBe(2)
    expect(await rows(account.id)).toEqual(before)
  })

  it('keeps the newest sighting, whatever order they arrive in', async () => {
    const { client, account, importKey } = await setup()
    await stored(importKey, { gi_objects: { seen: [object(1, 1, 203, T + 60)] } })
    await stored(importKey, { gi_objects: { seen: [object(1, 1, 0, T)] } })
    const [record] = (await storeOf(client, account.id)).get(3)!
    expect(record).toMatchObject({ state: 203, at: T + 60 })
    expect(recordUnmarks(record!)).toBe(false)
  })

  it('is merged from an upload after its answer, and not when gi_off names it', async () => {
    const { client, account, importKey } = await setup()
    await upload(importKey, { gi_objects: { seen: [object(1, 2)] } }, T * 1000)
    expect((await storeOf(client, account.id)).get(3)!.map((r) => r.config)).toEqual([1])
    await upload(
      importKey,
      { gi_off: ['gi_objects'], gi_objects: { seen: [object(2, 2)] } },
      T * 1000 + 60_000,
    )
    expect((await storeOf(client, account.id)).get(3)!.map((r) => r.config)).toEqual([1])
  })

  it('a hand clear stops the unmarking until a newer not-done sighting; a done one ends it', async () => {
    const { client, account, importKey } = await setup()
    await stored(importKey, { gi_objects: { seen: [object(1, 1), object(2, 7)] } })
    const cleared = await client.json<MapObjectsPatchResponse>(
      `/api/accounts/${account.id}/map-objects`,
      {
        method: 'PATCH',
        json: {
          scene: 3,
          objects: [
            [G, 1],
            [G, 99],
          ],
        },
      },
    )
    expect(cleared).toMatchObject({ scene: 3, count: 2, cleared: 1 })
    let store = (await storeOf(client, account.id)).get(3)!
    expect(store.map((r) => recordUnmarks(r))).toEqual([false, true])
    // Clearing again clears nothing and writes nothing.
    const before = await rows(account.id)
    const again = await client.json<MapObjectsPatchResponse>(
      `/api/accounts/${account.id}/map-objects`,
      { method: 'PATCH', json: { scene: 3, objects: [[G, 1]] } },
    )
    expect(again.cleared).toBe(0)
    expect(await rows(account.id)).toEqual(before)
    // A later sighting still not done: it unmarks again.
    const later = Math.floor(Date.now() / 1000) + 120
    await stored(importKey, { gi_objects: { seen: [object(1, 1, 0, later)] } })
    store = (await storeOf(client, account.id)).get(3)!
    expect(recordUnmarks(store[0]!)).toBe(true)
    // A later one done: the unmarking ends.
    await stored(importKey, { gi_objects: { seen: [object(1, 1, 203, later + 10)] } })
    store = (await storeOf(client, account.id)).get(3)!
    expect(recordUnmarks(store[0]!)).toBe(false)
    // A scene with no row clears nothing.
    expect(
      await client.json<MapObjectsPatchResponse>(`/api/accounts/${account.id}/map-objects`, {
        method: 'PATCH',
        json: { scene: 5, objects: [[G, 1]] },
      }),
    ).toEqual({ scene: 5, count: 0, cleared: 0, updatedAt: 0 })
    const bad = await client.fetch(`/api/accounts/${account.id}/map-objects`, {
      method: 'PATCH',
      json: { scene: 3, objects: [] },
    })
    expect(bad.status).toBe(400)
  })

  it('answers the read by ETag, and 304 while nothing changed', async () => {
    const { client, account, importKey } = await setup()
    await stored(importKey, { gi_objects: { seen: [object(1, 5)] } })
    const first = await client.fetch(`/api/accounts/${account.id}/map-objects`)
    const etag = first.headers.get('etag')
    expect(etag).toBeTruthy()
    const same = await client.fetch(`/api/accounts/${account.id}/map-objects`, {
      headers: { 'if-none-match': etag! },
    })
    expect(same.status).toBe(304)
    await stored(importKey, { gi_objects: { seen: [object(2, 5)] } })
    const moved = await client.fetch(`/api/accounts/${account.id}/map-objects`, {
      headers: { 'if-none-match': etag! },
    })
    expect(moved.status).toBe(200)
  })

  it('is gone with the account', async () => {
    const { client, account, importKey } = await setup()
    await stored(importKey, { gi_objects: { seen: [object(1, 6)] } })
    expect(await rows(account.id)).toHaveLength(1)
    expect((await client.fetch(`/api/accounts/${account.id}`, { method: 'DELETE' })).status).toBe(
      204,
    )
    // The map rows go after the answer: wait for them.
    for (let i = 0; i < 40 && (await rows(account.id)).length; i++) {
      await new Promise((resolve) => setTimeout(resolve, 25))
    }
    expect(await rows(account.id)).toEqual([])
  })
})

describe('the live event', () => {
  it('tells the owner when objects change, and nothing when they do not', async () => {
    const { client, account, importKey } = await setup()
    const response = await client.fetch('/api/live', {
      headers: { upgrade: 'websocket', origin: ORIGIN },
    })
    expect(response.status).toBe(101)
    const socket = response.webSocket!
    socket.accept()
    const messages: LiveEvent[] = []
    socket.addEventListener('message', (event) => messages.push(liveMessage(String(event.data))))
    const settle = async (count: number) => {
      const until = Date.now() + 2000
      while (messages.length < count && Date.now() < until) {
        await new Promise((resolve) => setTimeout(resolve, 25))
      }
      await new Promise((resolve) => setTimeout(resolve, 100))
      return messages.splice(0)
    }
    expect((await settle(1))[0]?.type).toBe('hello')
    const body = { gi_objects: { seen: [object(1, 3)] } }
    await stored(importKey, body)
    expect(await settle(1)).toEqual([{ type: 'map', accountId: account.id }])
    await stored(importKey, body)
    expect(await settle(0)).toEqual([])
    socket.close(1000)
  })
})

describe('the contract fixture', () => {
  it('stores `upload` from a snapshot, takes `live` as a chest send, refuses `tooShort` live', async () => {
    const { client, account, importKey } = await setup()
    await upload(importKey, { gi_objects: fixture.upload.gi_objects }, 1_796_000_100_000)
    let store = await storeOf(client, account.id)
    expect(store.get(0)!.map((r) => r.config)).toEqual([11007])
    expect(store.get(3)!.map((r) => r.config)).toEqual([5011, 5012, 7009, 755001, 755004, 756002])
    expect(recordUnmarks(store.get(3)!.find((r) => r.config === 5011)!)).toBe(true)
    // `live`: gi_objects alone, no gi_chests.
    expect(await stored(importKey, fixture.live)).toBe(1)
    store = await storeOf(client, account.id)
    const court = store.get(3)!.find((r) => r.config === 5011)!
    expect(court).toMatchObject({ state: 203, at: 1796000300 })
    expect(recordUnmarks(court)).toBe(false)
    const short = await send(importKey, { gi_objects: fixture.tooShort.gi_objects })
    expect(short.status).toBe(400)
    expect(await errorCode(short)).toBe('invalid_objects')
  })

  it('merges nothing from `off`', async () => {
    const { account, importKey } = await setup()
    const { gi_player: _player, ...off } = fixture.off
    await upload(importKey, { ...off, gi_objects: fixture.upload.gi_objects }, 1_796_000_100_000)
    expect(await rows(account.id)).toEqual([])
  })
})
