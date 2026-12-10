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
  readObjects,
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
import { mergeObjectsAlone } from '../services/map-objects'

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

  it('drops a bad gi_objects list with a warning, still merging the chests', async () => {
    const { account, importKey } = await setup()
    for (const [i, bad] of [
      { seen: [[3, G, 1]] },
      { seen: 'no' },
      [object(1, 1)],
      'objects',
    ].entries()) {
      const response = await send(importKey, {
        gi_chests: { seen: [chest(i + 1)] },
        gi_objects: bad,
      })
      expect(response.status, JSON.stringify(bad)).toBe(200)
      expect(await response.json()).toEqual({ stored: 1, warnings: ['invalid_objects'] })
    }
    expect(await rows(account.id)).toEqual([])
    const chests = await env.MAP_DB.prepare('SELECT count FROM map_chests WHERE account_id = ?1')
      .bind(account.id)
      .first<{ count: number }>()
    expect(chests?.count).toBe(4)
    // A send whose only list is a bad gi_objects: nothing stored, the warning.
    const alone = await send(importKey, { gi_objects: { seen: [[3, G, 1]] } })
    expect(alone.status).toBe(200)
    expect(await alone.json()).toEqual({ stored: 0, warnings: ['invalid_objects'] })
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

  it('a hand clear sticks through same-state sightings; another state ends it', async () => {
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
    // The next login sees it the same (state 0): it stays dismissed, the record kept.
    const later = Math.floor(Date.now() / 1000) + 120
    await stored(importKey, { gi_objects: { seen: [object(1, 1, 0, later)] } })
    store = (await storeOf(client, account.id)).get(3)!
    expect(store[0]).toMatchObject({ config: 1, at: later, state: 0, dismissed: true })
    expect(recordUnmarks(store[0]!)).toBe(false)
    // A sighting in another state ends the dismissal…
    await stored(importKey, { gi_objects: { seen: [object(1, 1, 201, later + 10)] } })
    store = (await storeOf(client, account.id)).get(3)!
    expect(store[0]!.dismissed).toBe(false)
    // …so a later not-done one unmarks again.
    await stored(importKey, { gi_objects: { seen: [object(1, 1, 0, later + 20)] } })
    store = (await storeOf(client, account.id)).get(3)!
    expect(recordUnmarks(store[0]!)).toBe(true)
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
  it('stores `upload` from a snapshot, takes `live` as a chest send, drops `tooShort` live', async () => {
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
    expect(short.status).toBe(200)
    expect(await short.json()).toEqual({ stored: 0, warnings: ['invalid_objects'] })
  })

  it('merges nothing from `off`', async () => {
    const { account, importKey } = await setup()
    const { gi_player: _player, ...off } = fixture.off
    await upload(importKey, { ...off, gi_objects: fixture.upload.gi_objects }, 1_796_000_100_000)
    expect(await rows(account.id)).toEqual([])
  })
})

/** `real` with every batch after the first `skip` ones preceded, once, by `race` (another write). */
function racing(real: D1Database, race: () => Promise<unknown>, skip = 0): D1Database {
  let batches = 0
  return new Proxy(real, {
    get(target, prop) {
      if (prop === 'batch') {
        return async (statements: D1PreparedStatement[]) => {
          if (batches++ === skip) await race()
          return target.batch(statements)
        }
      }
      const value = Reflect.get(target, prop) as unknown
      return typeof value === 'function' ? value.bind(target) : value
    },
  })
}

/** A send's objects as the merge takes them. */
const objectsOf = (...tuples: unknown[][]) => readObjects({ seen: tuples })!

describe('a merge that meets another write', () => {
  it('two scenes, one changed meanwhile: nothing half written, both merged on the retry', async () => {
    const { client, account, importKey } = await setup()
    await stored(importKey, {
      gi_objects: { seen: [object(1, 6, 0, T, 3), object(1, 6, 0, T, 5)] },
    })
    const race = () =>
      mergeObjectsAlone(env.MAP_DB, env.DB, account.id, objectsOf(object(50, 6, 0, T, 5)))
    const response = await withEnv({ MAP_DB: racing(env.MAP_DB, race) })(
      `${ORIGIN}/api/irminsul/chests`,
      {
        method: 'POST',
        headers: { 'x-import-key': importKey, 'content-type': 'application/json' },
        body: JSON.stringify({
          gi_objects: { seen: [object(2, 6, 0, T, 3), object(2, 6, 0, T, 5)] },
        }),
      },
    )
    expect(response.status).toBe(200)
    const store = await storeOf(client, account.id)
    expect(store.get(3)!.map((r) => r.config)).toEqual([1, 2])
    expect(store.get(5)!.map((r) => r.config)).toEqual([1, 2, 50])
  })

  it('scene 0 records moving to a scene that changed meanwhile are never lost', async () => {
    const { client, account, importKey } = await setup()
    const G2 = G - 1
    const waiting = [0, G2, 7, 0, 1, 2, 3, 0, T, 6]
    await stored(importKey, { gi_objects: { seen: [waiting] } })
    expect([...(await storeOf(client, account.id)).keys()]).toEqual([0])
    // Another write makes scene 7's row between this merge's read and its write.
    const race = () =>
      mergeObjectsAlone(env.MAP_DB, env.DB, account.id, objectsOf(object(9, 6, 0, T, 7)))
    const moving = [7, G2, 8, 0, 1, 2, 3, 0, T, 6]
    const response = await withEnv({ MAP_DB: racing(env.MAP_DB, race) })(
      `${ORIGIN}/api/irminsul/chests`,
      {
        method: 'POST',
        headers: { 'x-import-key': importKey, 'content-type': 'application/json' },
        body: JSON.stringify({ gi_objects: { seen: [moving] } }),
      },
    )
    expect(response.status).toBe(200)
    const store = await storeOf(client, account.id)
    expect(store.has(0)).toBe(false)
    expect(store.get(7)!.map((r) => [r.group, r.config])).toEqual([
      [G2, 7],
      [G2, 8],
      [G, 9],
    ])
  })
})

describe('what a send reads', () => {
  it('only the scenes it names and scene 0: a row it cannot read elsewhere does not stop it', async () => {
    const { client, account, importKey } = await setup()
    await stored(importKey, { gi_objects: { seen: [object(1, 6, 0, T, 5)] } })
    // Scene 6 holds bytes of a format this Worker does not know.
    await env.MAP_DB.prepare(
      `INSERT INTO map_objects (account_id, scene, data, count, last_key, updated_at)
       VALUES (?1, 6, x'0201', 1, '', 1)`,
    )
      .bind(account.id)
      .run()
    expect(await stored(importKey, { gi_objects: { seen: [object(2, 6, 0, T, 5)] } })).toBe(1)
    const store = await client.json<MapObjectsResponse>(`/api/accounts/${account.id}/map-objects`)
    const five = decodeObjectStore(fromBase64(store.scenes['5']!.data)!)!
    expect(five.map((r) => r.config)).toEqual([1, 2])
    // Never overwritten.
    const six = await env.MAP_DB.prepare(
      'SELECT hex(data) AS data FROM map_objects WHERE account_id = ?1 AND scene = 6',
    )
      .bind(account.id)
      .first<{ data: string }>()
    expect(six?.data).toBe('0201')
  })
})

describe('D1 cost', () => {
  /** `real` counting every round trip, and each statement's SQL as it runs. */
  function counting(real: D1Database) {
    const counter = { trips: 0, sql: [] as string[] }
    const unwrap = new WeakMap<object, D1PreparedStatement>()
    const queries = new WeakMap<object, string>()
    const wrap = (statement: D1PreparedStatement, query: string): D1PreparedStatement => {
      const run = <R>(work: () => R) => {
        counter.trips++
        counter.sql.push(query)
        return work()
      }
      const wrapped = {
        bind: (...values: unknown[]) => wrap(statement.bind(...values), query),
        first: (column?: string) =>
          run(() => (column === undefined ? statement.first() : statement.first(column))),
        all: () => run(() => statement.all()),
        run: () => run(() => statement.run()),
        raw: (options?: { columnNames?: boolean }) =>
          run(() => statement.raw(options as { columnNames: true })),
      }
      unwrap.set(wrapped, statement)
      queries.set(wrapped, query)
      return wrapped as unknown as D1PreparedStatement
    }
    const db = {
      prepare: (query: string) => wrap(real.prepare(query), query),
      batch: (statements: D1PreparedStatement[]) => {
        counter.trips++
        for (const s of statements) counter.sql.push(queries.get(s) ?? '')
        return real.batch(statements.map((s) => unwrap.get(s) ?? s))
      },
      exec: (query: string) => {
        counter.trips++
        return real.exec(query)
      },
      dump: () => real.dump(),
      withSession: () => ({ prepare: db.prepare, batch: db.batch, getBookmark: () => null }),
    }
    return { db: db as unknown as D1Database, counter }
  }

  it('chests and objects in one send: at most one round trip more than chests alone, listeners read once', async () => {
    const main = counting(env.DB)
    const map = counting(env.MAP_DB)
    const transport = withEnv({ DB: main.db, MAP_DB: map.db })
    const measure = async (key: string, body: unknown) => {
      main.counter.trips = 0
      map.counter.trips = 0
      main.counter.sql = []
      const response = await transport(`${ORIGIN}/api/irminsul/chests`, {
        method: 'POST',
        headers: { 'x-import-key': key, 'content-type': 'application/json' },
        body: JSON.stringify(body),
      })
      expect(response.status).toBe(200)
      return {
        trips: main.counter.trips + map.counter.trips,
        listeners: main.counter.sql.filter((q) => q.includes('u.live_since')).length,
      }
    }
    const a = await setup()
    const b = await setup()
    // Warm both (the first send makes the rows), then measure sends that write.
    await measure(a.importKey, { gi_chests: { seen: [chest(1)] } })
    await measure(b.importKey, {
      gi_chests: { seen: [chest(1)] },
      gi_objects: { seen: [object(1, 6)] },
    })
    const chestsOnly = await measure(a.importKey, { gi_chests: { seen: [chest(2)] } })
    const both = await measure(b.importKey, {
      gi_chests: { seen: [chest(2)] },
      gi_objects: { seen: [object(2, 6)] },
    })
    expect(both.trips).toBeLessThanOrEqual(chestsOnly.trips + 1)
    expect(both.listeners).toBe(1)
    expect(chestsOnly.listeners).toBe(1)
    // Objects alone cost no more than chests alone.
    const objectsOnly = await measure(b.importKey, { gi_objects: { seen: [object(3, 6)] } })
    expect(objectsOnly.trips).toBeLessThanOrEqual(chestsOnly.trips)
    expect(objectsOnly.listeners).toBe(1)
  })
})
