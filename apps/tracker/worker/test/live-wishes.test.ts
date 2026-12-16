import {
  decodeWishChunk,
  fromBase64,
  type AccountCreatedResponse,
  type ImportKeyResponse,
  type LiveWishesResponse,
  type WishCursorResponse,
  type WishHistoryResponse,
  type WishImportResponse,
  type WishRecord,
} from '@gdt/shared'
import { env, SELF } from 'cloudflare:test'
import { describe, expect, it } from 'vitest'
import { decodeWishHistory } from '../../src/data/wish-history'
import fixture from '../../../../packages/shared/test/fixtures/live-wishes.json'
import { ORIGIN, signUp } from './client'

const UID = fixture.request.uid
const DIAG = 'test-diag-key-test-diag-key-test-diag-key'
const [ten, single] = fixture.request.wishes as [
  { time: number; gacha_type: number; items: number[]; radiance?: boolean },
  { time: number; gacha_type: number; items: number[]; radiance?: boolean },
]
const NAMES: Record<number, [string, string, string]> = {
  14302: ['Thrilling Tales of Dragon Slayers', 'Weapon', '3'],
  15401: ['Favonius Warbow', 'Weapon', '4'],
  12305: ['Debate Club', 'Weapon', '3'],
  10000089: ['Furina', 'Character', '5'],
  15301: ['Raven Bow', 'Weapon', '3'],
  11301: ['Cool Steel', 'Weapon', '3'],
  15302: ['Sharpshooter’s Oath', 'Weapon', '3'],
  13303: ['Black Tassel', 'Weapon', '3'],
}

async function setup(uid: string | null = UID) {
  const { client } = await signUp()
  const { account, importKey } = await client.json<AccountCreatedResponse>('/api/accounts', {
    method: 'POST',
    json: { name: 'Main', uid, server: 'ASIA' },
  })
  const history = async () => client.json<WishHistoryResponse>(`/api/accounts/${account.id}/wishes`)
  return { client, id: account.id, key: importKey, history }
}

const post = (key: string, path: string, body: unknown) =>
  SELF.fetch(`${ORIGIN}/api/wishes/${path}`, {
    method: 'POST',
    headers: { 'x-import-key': key, 'x-diag-key': DIAG, 'content-type': 'application/json' },
    body: JSON.stringify(body),
  })
const send = async (key: string, wishes: unknown[], uid = UID) => {
  const response = await post(key, 'live', { uid, wishes })
  expect(response.status).toBe(200)
  return (await response.json()) as LiveWishesResponse
}

/** A wish as the official history lists it (item ids given, names in any case). */
function records(wish: { time: number; gacha_type: number; items: number[] }, late = 1) {
  const time = new Date((wish.time + late + 8 * 3600) * 1000)
    .toISOString()
    .slice(0, 19)
    .replace('T', ' ')
  return wish.items.map(
    (item, i): WishRecord => ({
      id: (BigInt(wish.time) * 1_000_000_000n + BigInt(i)).toString(),
      uid: UID,
      gacha_type: String(wish.gacha_type),
      time,
      name: NAMES[item]![0],
      item_type: NAMES[item]![1],
      rank_type: NAMES[item]![2],
      item_id: String(item),
    }),
  )
}
const sync = async (key: string, list: WishRecord[]) => {
  const response = await post(key, 'import', { uid: UID, timezone: 8, records: list })
  expect(response.status).toBe(200)
  return (await response.json()) as WishImportResponse
}

describe('live wishes', () => {
  it('answers the fixture, shows the wishes, and takes them once', async () => {
    const { id, key, history } = await setup()
    expect(await send(key, fixture.request.wishes)).toEqual({
      ...fixture.answers.new,
      accountId: id,
    })
    const first = await history()
    expect(await send(key, fixture.request.wishes)).toEqual({
      ...fixture.answers.again,
      accountId: id,
    })
    const again = await history()
    expect(again.version).toBe(first.version)
    expect(again.chunks).toEqual([])
    const read = decodeWishHistory(again)
    expect(read.total).toBe(11)
    expect(read.banners.get(301)!.find((p) => p.item.rank === 5)).toMatchObject({
      item: { key: 'Furina' },
      reply: { radiance: true },
      live: true,
    })
  })

  it('never moves the sync cursor', async () => {
    const { key } = await setup()
    await send(key, fixture.request.wishes)
    const cursor = (await (
      await SELF.fetch(`${ORIGIN}/api/wishes/cursor?uid=${UID}`, {
        headers: { 'x-import-key': key },
      })
    ).json()) as WishCursorResponse
    expect(Object.values(cursor.newest).every((v) => v === null)).toBe(true)
    expect(Object.values(cursor.newestTime).every((v) => v === null)).toBe(true)
  })

  it('lets the official records replace them and keeps the Radiance', async () => {
    const { client, id, key, history } = await setup()
    await send(key, fixture.request.wishes)
    expect((await sync(key, records(ten))).added).toBe(10)
    const response = await history()
    expect(response.live!.wishes).toHaveLength(1)
    expect(response.live!.marks).toHaveLength(1)
    const read = decodeWishHistory(response)
    expect(read.total).toBe(11)
    const furina = read.banners.get(301)!.find((p) => p.item.rank === 5)!
    expect(furina.live).toBeUndefined()
    expect(furina.reply).toEqual({ radiance: true })
    // Sent late, after its record: known, and stored no second time.
    expect(await send(key, [ten])).toMatchObject({ stored: 0, known: 1 })
    expect((await history()).version).toBe(response.version)
    // The stored chunks are the official records alone.
    const chunk = (await history()).chunks.find((c) => c.banner === 301)!
    expect(decodeWishChunk(301, fromBase64(chunk.data)!)).toHaveLength(10)
    // Deleting the history takes them too.
    await client.json(`/api/accounts/${id}/wishes`, { method: 'DELETE' })
    expect((await history()).live).toBeUndefined()
    const row = await env.DB.prepare('SELECT count(*) AS n FROM wish_live WHERE account_id = ?1')
      .bind(id)
      .first<{ n: number }>()
    expect(row!.n).toBe(0)
  })

  it('marks an official 5★ from a reply that arrives after its record', async () => {
    const { key, history } = await setup()
    await sync(key, records(ten))
    expect(await send(key, [ten])).toMatchObject({ stored: 0, known: 1 })
    const response = await history()
    expect(response.live!.wishes).toEqual([])
    expect(response.live!.marks).toHaveLength(1)
  })

  it('drops a wish the full sync shows was never made, not one a file leaves out', async () => {
    const { client, id, key, history } = await setup()
    await send(key, [{ ...ten, gacha_type: 302, items: [11301] }])
    const around = [
      ...records({ time: ten.time - 600, gacha_type: 302, items: [12305] }),
      ...records({ time: ten.time + 600, gacha_type: 302, items: [12305] }),
    ]
    await client.json(`/api/accounts/${id}/wishes/import`, {
      method: 'POST',
      json: { uid: UID, timezone: 8, records: [around[0]!] },
    })
    expect((await history()).live!.wishes).toHaveLength(1)
    await sync(key, [
      ...records({ time: ten.time - 300, gacha_type: 302, items: [12305] }),
      around[1]!,
    ])
    expect((await history()).live!.wishes).toHaveLength(0)
  })

  it('counts wishes it cannot read and keeps the others', async () => {
    const { key, history } = await setup()
    const answer = await send(key, [
      single,
      { ...single, items: [1074] },
      { ...single, gacha_type: 999 },
      { ...single, time: Math.floor(Date.now() / 1000) + 9 * 86_400 },
      'nonsense',
    ])
    expect(answer).toMatchObject({ stored: 1, known: 0, rejected: 4 })
    expect((await history()).live!.wishes).toHaveLength(1)
    expect(await send(key, ['nonsense'])).toMatchObject({ stored: 0, known: 0, rejected: 1 })
  })

  it('keeps the flag only where Radiance exists', async () => {
    const { key, history } = await setup()
    await send(key, [{ ...single, radiance: true }])
    expect((await history()).live!.wishes[0]![3]).toBeNull()
  })

  it('routes by UID and never makes an account', async () => {
    const { client, history } = await setup()
    const { importKey } = await client.json<ImportKeyResponse>('/api/me/import-key', {
      method: 'POST',
    })
    expect((await post(importKey, 'live', { uid: '899999999', wishes: [single] })).status).toBe(404)
    expect(await send(importKey, [single])).toMatchObject({ stored: 1 })
    expect((await history()).live!.wishes).toHaveLength(1)
    expect((await post('gdt_import_nope', 'live', fixture.request)).status).toBe(401)
    expect((await post(importKey, 'live', { uid: 'x', wishes: [] })).status).toBe(400)
  })

  it('costs one read and one write, and a repeat only the read', async () => {
    const { key } = await setup()
    const cost = async () =>
      (await post(key, 'live', { uid: UID, wishes: [single] })).headers.get('x-gdt-d1')
    expect(await cost()).toContain('round-trips=2;')
    expect(await cost()).toContain('round-trips=1; ')
    expect(await cost()).toContain('rows-written=0;')
  })
})
