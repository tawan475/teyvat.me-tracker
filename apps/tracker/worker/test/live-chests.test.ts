/**
 * Live chests (gi-chests contract, addition 2): `POST /api/irminsul/chests`
 * merges new and changed `gi_chests` entries into the account's chests on
 * the map between snapshots, and the account's open pages hear a `map`
 * event. Made-up chests and the placeholder UID only.
 */
import {
  decodeChestStore,
  fromBase64,
  toBase64Url,
  type AccountCreatedResponse,
  type ChestRecord,
  type ImportKeyResponse,
  type ImportResponse,
  type IrminsulTokenResponse,
  type IrminsulWhoami,
  type LiveEvent,
  type MapChestsResponse,
  type VerifyKeyResponse,
} from '@gdt/shared'
import { env, SELF } from 'cloudflare:test'
import { describe, expect, it } from 'vitest'
import { randomToken } from '../lib/crypto'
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

const DIAG = 'test-diag-key-test-diag-key-test-diag-key'
const UID = 812345678
const T = 1_796_000_000_000
const MIN = 60_000
const s = (ms: number) => Math.floor(ms / 1000)
const REDIRECT = 'http://127.0.0.1:53682/callback'
const STATE = 'state-0123456789abcdefghijklmnopqrstuvwxyz'

/** The Worker called directly, waiting for the work it does after answering. */
const direct = withEnv({})

const G = 133_004_001

const seen = (scene: number, config: number, group = G): unknown[] => [
  scene,
  group,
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

async function setup() {
  const user = await signUp()
  const { account, importKey } = await user.client.json<AccountCreatedResponse>('/api/accounts', {
    method: 'POST',
    json: { name: 'Main', uid: String(UID), server: 'ASIA' },
  })
  return { ...user, account, importKey }
}

async function userKey(client: Client): Promise<string> {
  return (await client.json<ImportKeyResponse>('/api/me/import-key', { method: 'POST' })).importKey
}

type Credential = { key: string } | { bearer: string }

const headersOf = (credential: Credential): Record<string, string> =>
  'key' in credential
    ? { 'x-import-key': credential.key }
    : { authorization: `Bearer ${credential.bearer}` }

/** A chest send, answered once the Worker's work after it is done. */
async function sendChests(
  credential: Credential,
  body: unknown,
  options: { transport?: typeof direct; gzip?: boolean } = {},
) {
  const text = JSON.stringify(body)
  const payload = options.gzip
    ? await new Response(
        new Blob([text]).stream().pipeThrough(new CompressionStream('gzip')),
      ).arrayBuffer()
    : text
  const response = await (options.transport ?? direct)(`${ORIGIN}/api/irminsul/chests`, {
    method: 'POST',
    headers: {
      ...headersOf(credential),
      'content-type': 'application/json',
      'x-diag-key': DIAG,
      ...(options.gzip ? { 'content-encoding': 'gzip' } : {}),
    },
    body: payload,
  })
  const header = response.headers.get('x-gdt-d1') ?? ''
  const cost = Object.fromEntries(
    header
      .split(';')
      .filter(Boolean)
      .map((part) => {
        const [k, v] = part.trim().split('=')
        return [k, Number(v)]
      }),
  )
  return { response, cost }
}

async function stored(credential: Credential, body: unknown): Promise<number> {
  const { response } = await sendChests(credential, body)
  expect(response.status, await response.clone().text()).toBe(200)
  return ((await response.json()) as { stored: number }).stored
}

/** A snapshot upload by import key, once its chests are merged. */
async function upload(key: string, chests: unknown, at: number) {
  const response = await direct(`${ORIGIN}/api/genshin-accounts-public/import-by-key`, {
    method: 'POST',
    headers: { 'x-import-key': key },
    body: irminsulForm({ ...sampleGood(), gi_chests: chests, gi_off: [] }, at),
  })
  expect(response.status, await response.clone().text()).toBeLessThan(300)
  return (await response.json()) as ImportResponse
}

async function errorCode(response: Response): Promise<string> {
  return ((await response.json()) as { error: { code: string } }).error.code
}

async function rows(accountId: number) {
  return (
    await env.MAP_DB.prepare(
      'SELECT scene, count, opened, last_key, updated_at, pooled, hex(data) AS data FROM map_chests WHERE account_id = ?1 ORDER BY scene',
    )
      .bind(accountId)
      .all<Record<string, unknown>>()
  ).results
}

/** The chests' shared figures of one scene, every table, in a fixed order. */
async function pool(scene: number) {
  const all = async (sql: string) =>
    (await env.MAP_DB.prepare(sql).bind(scene).all<Record<string, unknown>>()).results
  return {
    chests: await all('SELECT * FROM map_pool_chests WHERE scene = ?1 ORDER BY chest'),
    items: await all('SELECT * FROM map_pool_items WHERE scene = ?1 ORDER BY chest, item'),
    types: await all('SELECT * FROM map_pool_types WHERE scene = ?1 ORDER BY gadget, look'),
    amounts: await all(
      'SELECT * FROM map_pool_amounts WHERE scene = ?1 ORDER BY gadget, look, item, bucket',
    ),
  }
}

async function storeOf(client: Client, id: number): Promise<Map<number, ChestRecord[]>> {
  const { scenes } = await client.json<MapChestsResponse>(`/api/accounts/${id}/map-chests`)
  return new Map(
    Object.entries(scenes).map(([scene, row]) => [
      Number(scene),
      decodeChestStore(fromBase64(row.data)!)!,
    ]),
  )
}

async function signInCapture(client: Client, upload: unknown = { mode: 'uid' }): Promise<string> {
  const verifier = randomToken(32)
  const digest = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(verifier))
  const { redirect } = await client.json<{ redirect: string }>('/api/oauth/authorize', {
    method: 'POST',
    json: {
      client_id: 'irminsul',
      redirect_uri: REDIRECT,
      state: STATE,
      code_challenge: toBase64Url(new Uint8Array(digest)),
      code_challenge_method: 'S256',
      device: 'EXAMPLE1',
      upload,
    },
  })
  const response = await SELF.fetch(`${ORIGIN}/api/oauth/token`, {
    method: 'POST',
    headers: { 'content-type': 'application/json', 'cf-connecting-ip': '2001:db8:7::1' },
    body: JSON.stringify({
      grant_type: 'authorization_code',
      client_id: 'irminsul',
      code: new URL(redirect).searchParams.get('code'),
      code_verifier: verifier,
      redirect_uri: REDIRECT,
    }),
  })
  expect(response.status).toBe(200)
  return ((await response.json()) as IrminsulTokenResponse).access_token
}

/** Opens the live socket; `next` waits for the next event, `quiet` for none. */
async function listen(client: Client) {
  const response = await client.fetch('/api/live', {
    headers: { upgrade: 'websocket', origin: ORIGIN },
  })
  expect(response.status).toBe(101)
  const socket = response.webSocket!
  socket.accept()
  const messages: LiveEvent[] = []
  socket.addEventListener('message', (event) => {
    messages.push(liveMessage(String(event.data)))
  })
  const waitFor = async (count: number) => {
    const until = Date.now() + 2000
    while (messages.length < count && Date.now() < until) {
      await new Promise((resolve) => setTimeout(resolve, 25))
    }
  }
  await waitFor(1)
  expect(messages.shift()?.type).toBe('hello')
  return {
    socket,
    /** The events that arrive within a short while. */
    async take(count: number): Promise<LiveEvent[]> {
      await waitFor(count)
      await new Promise((resolve) => setTimeout(resolve, 100))
      return messages.splice(0)
    },
  }
}

describe('POST /api/irminsul/chests: who sends', () => {
  it('takes an account key, a user key by uid and a signed-in Capture, gzip too', async () => {
    const { client, account, importKey } = await setup()
    expect(await stored({ key: importKey }, { gi_chests: { seen: [seen(3, 1)] } })).toBe(1)
    // A user key routes by uid.
    const key = await userKey(client)
    expect(
      await stored({ key }, { uid: UID, session: 'S1', gi_chests: { seen: [seen(3, 2)] } }),
    ).toBe(1)
    // A Bearer token in UID mode, and the uid as text.
    const bearer = await signInCapture(client)
    expect(await stored({ bearer }, { uid: String(UID), gi_chests: { seen: [seen(3, 3)] } })).toBe(
      1,
    )
    // Gzip, as uploads take it.
    const zipped = await sendChests(
      { key: importKey },
      { gi_chests: { opened: [opened(3, 4, s(T))] } },
      { gzip: true },
    )
    expect(zipped.response.status, await zipped.response.clone().text()).toBe(200)
    expect((await storeOf(client, account.id)).get(3)!.map((r) => [r.config, r.status])).toEqual([
      [1, 'seen'],
      [2, 'seen'],
      [3, 'seen'],
      [4, 'opened'],
    ])
  })

  it('never makes an account: 422 without uid in UID mode, 404 for a UID it has none for', async () => {
    const { client } = await setup()
    const key = await userKey(client)
    const without = await sendChests({ key }, { gi_chests: { seen: [seen(3, 1)] } })
    expect(without.response.status).toBe(422)
    expect(await errorCode(without.response)).toBe('uid_required')
    const unknown = await sendChests({ key }, { uid: 712345678, gi_chests: { seen: [seen(3, 1)] } })
    expect(unknown.response.status).toBe(404)
    expect(await errorCode(unknown.response)).toBe('no_account')
    expect(await client.json<unknown[]>('/api/accounts')).toHaveLength(1)
    const bad = await sendChests({ key }, { uid: 'player01', gi_chests: {} })
    expect(bad.response.status).toBe(400)
    expect(await errorCode(bad.response)).toBe('invalid_uid')
    // An account key: that account, whatever uid says.
    const { account, importKey } = await setup()
    expect(
      await stored({ key: importKey }, { uid: 712345678, gi_chests: { seen: [seen(3, 1)] } }),
    ).toBe(1)
    expect(await rows(account.id)).toHaveLength(1)
  })

  it('refuses a stopped user, a bad key and a body that is not one', async () => {
    const { me, importKey } = await setup()
    const notJson = await direct(`${ORIGIN}/api/irminsul/chests`, {
      method: 'POST',
      headers: { 'x-import-key': importKey },
      body: '{',
    })
    expect(notJson.status).toBe(400)
    expect(await errorCode(notJson)).toBe('invalid_json')
    const list = await sendChests({ key: importKey }, [1, 2])
    expect(list.response.status).toBe(400)
    expect(await errorCode(list.response)).toBe('invalid_chests')
    const wrong = await sendChests({ key: 'gdt_import_1_00' }, { gi_chests: {} })
    expect(wrong.response.status).toBe(401)
    await env.DB.prepare('UPDATE users SET uploads_blocked_at = 1 WHERE id = ?1').bind(me.id).run()
    const blocked = await sendChests({ key: importKey }, { gi_chests: { seen: [seen(3, 1)] } })
    expect(blocked.response.status).toBe(403)
    expect(await errorCode(blocked.response)).toBe('uploads_blocked')
  })

  it('drops a bad list, never the request; nothing valid stores 0', async () => {
    const { client, account, importKey } = await setup()
    expect(
      await stored(
        { key: importKey },
        {
          gi_chests: {
            seen: [seen(3, 1), seen(3, 2)],
            // One bad entry (tier 9) drops the opened list.
            opened: [opened(3, 3, s(T)), [3, G, 4, 9, 1, 2, 3, s(T)]],
          },
        },
      ),
    ).toBe(2)
    expect((await storeOf(client, account.id)).get(3)!.map((r) => r.config)).toEqual([1, 2])
    expect(await stored({ key: importKey }, { gi_chests: { seen: 'no' } })).toBe(0)
    expect(await stored({ key: importKey }, {})).toBe(0)
  })

  it('answers 503 map_unavailable on a site without the map database, and announces nothing', async () => {
    const { client, importKey } = await setup()
    const noMap = withEnv({ MAP_DB: undefined })
    const refused = await sendChests(
      { key: importKey },
      { gi_chests: { seen: [seen(3, 1)] } },
      { transport: noMap },
    )
    expect(refused.response.status).toBe(503)
    expect(await errorCode(refused.response)).toBe('map_unavailable')
    // The flag: verify-key, whoami and the import answer, only with the map database.
    const verify = (transport: typeof direct) =>
      transport(`${ORIGIN}/api/genshin-accounts-public/verify-key`, {
        method: 'GET',
        headers: { 'x-import-key': importKey },
      }).then((r) => r.json() as Promise<VerifyKeyResponse>)
    expect((await verify(direct)).upload).toEqual({
      gzip: true,
      liveWishes: true,
      liveChests: true,
      liveObjects: true,
    })
    expect((await verify(noMap)).upload).toEqual({ gzip: true, liveWishes: true })
    const bearer = await signInCapture(client)
    const whoami = (transport: typeof direct) =>
      transport(`${ORIGIN}/api/irminsul/whoami`, {
        method: 'GET',
        headers: { authorization: `Bearer ${bearer}` },
      }).then((r) => r.json() as Promise<IrminsulWhoami>)
    expect((await whoami(direct)).upload).toEqual({
      gzip: true,
      liveWishes: true,
      liveChests: true,
      liveObjects: true,
    })
    expect((await whoami(noMap)).upload).toEqual({ gzip: true, liveWishes: true })
    const imported = await upload(importKey, { seen: [seen(3, 1)] }, T)
    expect(imported.upload).toEqual({
      gzip: true,
      liveWishes: true,
      liveChests: true,
      liveObjects: true,
    })
  })

  it('is limited to 20 a minute per credential, never eating the live batches budget', async () => {
    const statuses = await inOneWindow(async () => {
      const { importKey } = await setup()
      const out: number[] = []
      for (let i = 0; i < 21; i++) {
        const { response } = await sendChests({ key: importKey }, { gi_chests: {} })
        out.push(response.status)
      }
      // A live batch on the same key right after: its own budget (409 resync: no snapshot yet).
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
          at: T,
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

  it('refuses a body past 2 MB', async () => {
    const { importKey } = await setup()
    const big = { gi_chests: { seen: [] }, pad: 'x'.repeat(2_000_001) }
    const { response } = await sendChests({ key: importKey }, big)
    expect(response.status).toBe(413)
    expect(await errorCode(response)).toBe('chests_too_large')
  })
})

describe('POST /api/irminsul/chests: the merge', () => {
  it('writes nothing for a resend of the same body', async () => {
    const { account, importKey } = await setup()
    const body = {
      uid: UID,
      gi_chests: { seen: [seen(11, 1)], opened: [opened(11, 2, s(T), [201, 50])] },
    }
    expect(await stored({ key: importKey }, body)).toBe(2)
    const [before, figures] = [await rows(account.id), await pool(11)]
    expect(before).toHaveLength(1)
    expect(await stored({ key: importKey }, body)).toBe(2)
    expect(await rows(account.id)).toEqual(before)
    expect(await pool(11)).toEqual(figures)
  })

  it('counts nothing twice when the snapshot after it repeats the opening', async () => {
    const { client, account, importKey } = await setup()
    const entry = opened(12, 1, s(T), [201, 50, 104002, 3])
    await stored({ key: importKey }, { gi_chests: { opened: [entry] } })
    const [afterPost, figures] = [await storeOf(client, account.id), await pool(12)]
    expect(figures.chests).toHaveLength(1)
    expect(figures.items).toHaveLength(2)
    // The logout snapshot, captured after the opening, carries the same entry.
    await upload(importKey, { opened: [entry] }, T + 10 * MIN)
    expect(await pool(12)).toEqual(figures)
    const after = (await storeOf(client, account.id)).get(12)!
    const was = afterPost.get(12)!
    // The chest is as the send left it; only the newest observation's time moved.
    const facts = (r: ChestRecord) => [r.status, r.openedAt, r.drops, r.gadget, r.hand, r.seenAt]
    expect(after.map(facts)).toEqual(was.map(facts))
    expect(after[0]!.at).toBe(s(T + 10 * MIN))
    expect(was[0]!.at).toBe(s(T))
  })

  it('changes nothing when the send repeats what a snapshot already brought', async () => {
    const { account, importKey } = await setup()
    const entry = opened(13, 1, s(T), [201, 50])
    await upload(importKey, { seen: [seen(13, 2)], opened: [entry] }, T + 10 * MIN)
    const [before, figures] = [await rows(account.id), await pool(13)]
    expect(
      await stored({ key: importKey }, { gi_chests: { seen: [seen(13, 2)], opened: [entry] } }),
    ).toBe(2)
    expect(await rows(account.id)).toEqual(before)
    expect(await pool(13)).toEqual(figures)
  })

  it('costs three round trips when it writes and one when it does not', async () => {
    const { importKey } = await setup()
    const body = { gi_chests: { opened: [opened(14, 1, s(T), [201, 50])] } }
    const first = await sendChests({ key: importKey }, body)
    expect(first.response.status).toBe(200)
    expect(first.cost['round-trips']).toBe(3)
    const again = await sendChests({ key: importKey }, body)
    expect(again.cost['round-trips']).toBe(1)
    expect(again.cost['rows-written']).toBe(0)
  })
})

describe('POST /api/irminsul/chests: the live event', () => {
  async function shared() {
    const owner = await setup()
    const editor = await signUp()
    const invited = await owner.client.fetch(`/api/accounts/${owner.account.id}/members`, {
      method: 'POST',
      json: { username: editor.username, role: 'editor' },
    })
    expect(invited.status).toBe(201)
    const accepted = await editor.client.fetch(`/api/invitations/${owner.account.id}/accept`, {
      method: 'POST',
    })
    expect(accepted.status).toBe(204)
    return { owner, editor }
  }

  it('tells the owner and the members, and says nothing when nothing changed', async () => {
    const { owner, editor } = await shared()
    const id = owner.account.id
    const [mine, theirs] = [await listen(owner.client), await listen(editor.client)]
    const body = { gi_chests: { opened: [opened(15, 1, s(T), [201, 50])] } }
    expect(await stored({ key: owner.importKey }, body)).toBe(1)
    const map: LiveEvent = { type: 'map', accountId: id }
    expect(await mine.take(1)).toEqual([map])
    expect(await theirs.take(1)).toEqual([map])
    // A resend changes nothing: no event.
    expect(await stored({ key: owner.importKey }, body)).toBe(1)
    expect(await mine.take(0)).toEqual([])
    expect(await theirs.take(0)).toEqual([])
    // A snapshot whose chests change the store: the map hears it too.
    await upload(owner.importKey, { seen: [seen(15, 2)] }, T + MIN)
    for (const socket of [mine, theirs]) {
      const events = await socket.take(2)
      expect(events.filter((e) => e.type === 'map')).toEqual([map])
      expect(events.some((e) => e.type === 'data')).toBe(true)
    }
    mine.socket.close(1000)
    theirs.socket.close(1000)
  })
})
