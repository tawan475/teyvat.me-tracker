import {
  MAP_MARK_LIMITS,
  decodeMarks,
  fromBase64,
  type AccountCreatedResponse,
  type MapMarksPatchResponse,
  type MapMarksResponse,
} from '@gdt/shared'
import { env } from 'cloudflare:test'
import { describe, expect, it } from 'vitest'
import { Client, signUp } from './client'

/** Found marks on the map's markers (docs/plans/interactive-map.md phase 3). */

const DIAG = 'test-diag-key-test-diag-key-test-diag-key'

async function createAccount(client: Client) {
  return (
    await client.json<AccountCreatedResponse>('/api/accounts', {
      method: 'POST',
      json: { name: 'Main', uid: '812345678', server: 'ASIA' },
    })
  ).account
}

const path = (id: number) => `/api/accounts/${id}/map-marks`

function patch(client: Client, id: number, body: unknown, headers: HeadersInit = {}) {
  return client.fetch(path(id), { method: 'PATCH', json: body, headers })
}

/** The scene's marks as the GET answers them, decoded. */
async function marksOf(client: Client, id: number, scene: number): Promise<number[]> {
  const { scenes } = await client.json<MapMarksResponse>(path(id))
  const row = scenes[String(scene)]
  return row ? decodeMarks(fromBase64(row.marks)!)! : []
}

async function errorCode(response: Response): Promise<string> {
  return ((await response.json()) as { error: { code: string } }).error.code
}

describe('map marks', () => {
  it('starts empty, merges add before remove, and repeats change nothing', async () => {
    const { client } = await signUp()
    const account = await createAccount(client)
    expect(await client.json<MapMarksResponse>(path(account.id))).toEqual({ scenes: {} })

    const first = await patch(client, account.id, { scene: 3, add: [30, 10, 20, 10] })
    expect(first.status).toBe(200)
    expect(((await first.json()) as MapMarksPatchResponse).count).toBe(3)
    expect(await marksOf(client, account.id, 3)).toEqual([10, 20, 30])

    // Add and remove in one call: a number in both ends up unmarked.
    const both = await client.json<MapMarksPatchResponse>(path(account.id), {
      method: 'PATCH',
      json: { scene: 3, add: [40, 50], remove: [10, 50, 999] },
    })
    expect(both.count).toBe(3)
    expect(await marksOf(client, account.id, 3)).toEqual([20, 30, 40])

    // The same call again: the same marks.
    await patch(client, account.id, { scene: 3, add: [40, 50], remove: [10, 50, 999] })
    expect(await marksOf(client, account.id, 3)).toEqual([20, 30, 40])

    // Another scene is its own row.
    await patch(client, account.id, { scene: 7, add: [1] })
    const all = await client.json<MapMarksResponse>(path(account.id))
    expect(Object.keys(all.scenes)).toEqual(['3', '7'])
    expect(all.scenes['7']!.count).toBe(1)
    const rows = await env.MAP_DB.prepare(
      'SELECT count(*) AS n FROM map_marks WHERE account_id = ?1',
    )
      .bind(account.id)
      .first<{ n: number }>()
    expect(rows!.n).toBe(2)

    // Removing the last mark keeps the row, with nothing in it.
    await patch(client, account.id, { scene: 7, remove: [1] })
    expect((await client.json<MapMarksResponse>(path(account.id))).scenes['7']!.count).toBe(0)
  })

  it('answers a 304 while nothing changed', async () => {
    const { client } = await signUp()
    const account = await createAccount(client)
    await patch(client, account.id, { scene: 3, add: [5] })
    const first = await client.fetch(path(account.id))
    const etag = first.headers.get('etag')!
    expect(etag).toMatch(/^W\/"mm\.[0-9a-f]{24}"$/)
    expect(
      (await client.fetch(path(account.id), { headers: { 'if-none-match': etag } })).status,
    ).toBe(304)
    await patch(client, account.id, { scene: 3, add: [6] })
    expect(
      (await client.fetch(path(account.id), { headers: { 'if-none-match': etag } })).status,
    ).toBe(200)
  })

  it('checks the range and the limits', async () => {
    const { client } = await signUp()
    const account = await createAccount(client)
    for (const body of [
      { scene: 3 },
      { scene: 3, add: [] },
      { scene: 3, add: [0] },
      { scene: 3, add: [MAP_MARK_LIMITS.maxNumber + 1] },
      { scene: 3, add: [1.5] },
      { scene: -1, add: [1] },
      { scene: 3, add: Array.from({ length: MAP_MARK_LIMITS.perRequest + 1 }, (_, i) => i + 1) },
      {
        scene: 3,
        add: Array.from({ length: 3000 }, (_, i) => i + 1),
        remove: Array.from({ length: 3000 }, (_, i) => i + 1),
      },
    ]) {
      expect(
        (await patch(client, account.id, body)).status,
        JSON.stringify(body).slice(0, 60),
      ).toBe(400)
    }
    // The highest number and an unknown one are taken: only the range is checked.
    expect(
      (await patch(client, account.id, { scene: 3, add: [MAP_MARK_LIMITS.maxNumber] })).status,
    ).toBe(200)
  })

  it('refuses more marks on a scene than the limit', async () => {
    const { client } = await signUp()
    const account = await createAccount(client)
    // A stored row at the limit, written as the server writes one.
    const { encodeMarks } = await import('@gdt/shared')
    const full = Array.from({ length: MAP_MARK_LIMITS.perScene }, (_, i) => i + 1)
    await env.MAP_DB.prepare(
      'INSERT INTO map_marks (account_id, scene, data, count, updated_at) VALUES (?1, 3, ?2, ?3, 1)',
    )
      .bind(account.id, encodeMarks(full), full.length)
      .run()
    const over = await patch(client, account.id, { scene: 3, add: [MAP_MARK_LIMITS.perScene + 1] })
    expect(over.status).toBe(422)
    expect(await errorCode(over)).toBe('too_many_marks')
    // Unmarking still works.
    expect((await patch(client, account.id, { scene: 3, remove: [1] })).status).toBe(200)
  })

  it('never overwrites marks of an unknown format', async () => {
    const { client } = await signUp()
    const account = await createAccount(client)
    const newer = new Uint8Array([2, 9, 9])
    await env.MAP_DB.prepare(
      'INSERT INTO map_marks (account_id, scene, data, count, updated_at) VALUES (?1, 3, ?2, 2, 1)',
    )
      .bind(account.id, newer)
      .run()
    const refused = await patch(client, account.id, { scene: 3, add: [1] })
    expect(refused.status).toBe(409)
    expect(await errorCode(refused)).toBe('marks_format')
    const row = await env.MAP_DB.prepare(
      'SELECT data FROM map_marks WHERE account_id = ?1 AND scene = 3',
    )
      .bind(account.id)
      .first<{ data: ArrayBuffer }>()
    expect([...new Uint8Array(row!.data)]).toEqual([2, 9, 9])
  })

  it("reads in one round trip and changes in two round trips' time, besides the access check", async () => {
    const { client } = await signUp()
    const account = await createAccount(client)
    const cost = (response: Response) =>
      Object.fromEntries(
        response.headers
          .get('x-gdt-d1')!
          .split(';')
          .map((part) => part.trim().split('='))
          .filter((pair) => pair.length === 2)
          .map(([k, v]) => [k, Number(v)]),
      ) as Record<string, number>
    const changed = await patch(
      client,
      account.id,
      { scene: 3, add: [1, 2] },
      { 'x-diag-key': DIAG },
    )
    expect(changed.status).toBe(200)
    // The row's read on gdt-map, then the write there and the listener read on
    // gdt side by side: three calls, two round trips' time (two calls before
    // the split; the access check is not metered).
    expect(cost(changed)['round-trips']).toBe(3)
    const read = await client.fetch(path(account.id), { headers: { 'x-diag-key': DIAG } })
    // The read.
    expect(cost(read)['round-trips']).toBe(1)
  })

  it('writes nothing, and tells nobody, for a change that changes nothing', async () => {
    const { client } = await signUp()
    const account = await createAccount(client)
    await patch(client, account.id, { scene: 3, add: [1, 2] })
    const row = () =>
      env.MAP_DB.prepare(
        'SELECT hex(data) AS data, count, updated_at FROM map_marks WHERE account_id = ?1',
      )
        .bind(account.id)
        .all()
    const before = (await row()).results
    for (const body of [
      { scene: 3, add: [2, 1] },
      { scene: 3, remove: [9] },
      { scene: 5, remove: [1] },
    ]) {
      const same = await patch(client, account.id, body, { 'x-diag-key': DIAG })
      expect(same.status).toBe(200)
      // Only the row's read: no write, so no listener read and no event.
      expect(same.headers.get('x-gdt-d1')).toMatch(/round-trips=1;/)
      expect(same.headers.get('x-gdt-d1')).toMatch(/rows-written=0;/)
      expect(await same.json()).toEqual(
        body.scene === 3
          ? { count: 2, updatedAt: (before[0] as { updated_at: number }).updated_at }
          : { count: 0, updatedAt: 0 },
      )
    }
    expect((await row()).results).toEqual(before)
  })

  it('goes with the account when it is deleted', async () => {
    const { client } = await signUp()
    const account = await createAccount(client)
    await patch(client, account.id, { scene: 3, add: [1] })
    expect((await client.fetch(`/api/accounts/${account.id}`, { method: 'DELETE' })).status).toBe(
      204,
    )
    const left = await env.MAP_DB.prepare(
      'SELECT count(*) AS n FROM map_marks WHERE account_id = ?1',
    )
      .bind(account.id)
      .first<{ n: number }>()
    expect(left!.n).toBe(0)
  })

  it("is the owner's and editors' to change, viewers' to read, nobody else's", async () => {
    const owner = await signUp()
    const viewer = await signUp()
    const editor = await signUp()
    const stranger = await signUp()
    const account = await createAccount(owner.client)
    for (const [member, role] of [
      [viewer, 'viewer'],
      [editor, 'editor'],
    ] as const) {
      const invited = await owner.client.fetch(`/api/accounts/${account.id}/members`, {
        method: 'POST',
        json: { username: member.username, role },
      })
      expect(invited.status).toBe(201)
      expect(
        (await member.client.fetch(`/api/invitations/${account.id}/accept`, { method: 'POST' }))
          .status,
      ).toBe(204)
    }
    expect((await patch(owner.client, account.id, { scene: 3, add: [1] })).status).toBe(200)
    expect((await patch(editor.client, account.id, { scene: 3, add: [2] })).status).toBe(200)
    const refused = await patch(viewer.client, account.id, { scene: 3, add: [3] })
    expect(refused.status).toBe(403)
    expect((await patch(stranger.client, account.id, { scene: 3, add: [4] })).status).toBe(404)
    for (const who of [owner, viewer, editor]) {
      expect(await marksOf(who.client, account.id, 3)).toEqual([1, 2])
    }
    expect((await stranger.client.fetch(path(account.id))).status).toBe(404)
    // Signed out: nothing.
    expect((await new Client().fetch(path(account.id))).status).toBe(401)
  })
})
