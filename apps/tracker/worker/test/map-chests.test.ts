import {
  decodeChestStore,
  fromBase64,
  type AccountCreatedResponse,
  type ChestRecord,
  type Good,
  type GoodDelta,
  type ImportResponse,
  type LiveJournalResponse,
  type MapChestsPatchResponse,
  type MapChestsResponse,
  type PartsResponse,
  type RemovePartResponse,
} from '@gdt/shared'
import { env, SELF } from 'cloudflare:test'
import { describe, expect, it, vi } from 'vitest'
import { Client, ORIGIN, irminsulForm, sampleGood, signUp, withEnv } from './client'
import { chestCandidates, chestFacts, matchChests, shownFound } from '../../src/data/map-chests'
import { markerGroup } from '../../src/data/map-markers'

// Capture's gi_chests (contract v1 + addition 1): every upload that carries
// it is merged into the account's chest store (map_chests), never a snapshot,
// after the upload is answered (waitUntil: `send` waits for that work).
// Made-up chests and the placeholder UID only.

const DIAG = 'test-diag-key-test-diag-key-test-diag-key'
const T = 1_796_000_000_000
const MIN = 60_000
const s = (ms: number) => Math.floor(ms / 1000)

type Loose = Good & Record<string, unknown>

async function setup() {
  const { client, me } = await signUp()
  const { account, importKey } = await client.json<AccountCreatedResponse>('/api/accounts', {
    method: 'POST',
    json: { name: 'Main', uid: '812345678', server: 'ASIA' },
  })
  return { client, me, account, importKey }
}

/** The Worker called directly, waiting for the work it does after answering (the merge). */
const direct = withEnv({})

/** An upload by import key, with the D1 meter's figures, once its chests are merged. */
async function send(key: string, good: unknown, at: number) {
  const response = await direct(`${ORIGIN}/api/genshin-accounts-public/import-by-key`, {
    method: 'POST',
    headers: { 'x-import-key': key, 'x-diag-key': DIAG },
    body: irminsulForm(good, at),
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
  expect(response.status, await response.clone().text()).toBeLessThan(300)
  return { body: (await response.json()) as ImportResponse, cost }
}

/** Real-sized (9-digit) group ids, made up: a number key of (group, config) once lost the config at this size. */
const G = 133_004_001
const G2 = 999_999_999

const seen = (group: number, config: number, scene = 3, state = 0): unknown[] => [
  scene,
  group,
  config,
  2,
  100.5,
  20,
  -30.25,
  state,
  70210011,
]
const opened = (group: number, config: number, time: number, drops?: number[]): unknown[] => [
  3,
  group,
  config,
  2,
  100.5,
  20,
  -30.25,
  time,
  70210011,
  ...(drops ? [drops] : []),
]

const withChests = (chests: unknown, overrides: Partial<Good> = {}): Loose =>
  ({ ...sampleGood(overrides), gi_chests: chests, gi_off: [] }) as Loose

const path = (id: number) => `/api/accounts/${id}/map-chests`

/** The store as the GET answers it, decoded: scene -> records. */
async function storeOf(client: Client, id: number): Promise<Map<number, ChestRecord[]>> {
  const { scenes } = await client.json<MapChestsResponse>(path(id))
  return new Map(
    Object.entries(scenes).map(([scene, row]) => [
      Number(scene),
      decodeChestStore(fromBase64(row.data)!)!,
    ]),
  )
}

async function rows(accountId: number) {
  return (
    await env.MAP_DB.prepare(
      'SELECT scene, count, opened, last_key, updated_at, hex(data) AS data FROM map_chests WHERE account_id = ?1 ORDER BY scene',
    )
      .bind(accountId)
      .all<Record<string, unknown>>()
  ).results
}

async function dataVersion(accountId: number): Promise<number> {
  return (await env.DB.prepare('SELECT data_version FROM genshin_accounts WHERE id = ?1')
    .bind(accountId)
    .first<{ data_version: number }>())!.data_version
}

async function errorCode(response: Response): Promise<string> {
  return ((await response.json()) as { error: { code: string } }).error.code
}

describe('chests merged from uploads', () => {
  it('keeps every chest of one real-sized group apart (9 configs, and configs 1 and 65)', async () => {
    const { client, account, importKey } = await setup()
    const configs = [1, 2, 3, 4, 5, 6, 7, 8, 9]
    await send(
      importKey,
      withChests({ seen: [...configs.map((c) => seen(G, c)), seen(G2, 1), seen(G2, 65)] }),
      T,
    )
    const store = await storeOf(client, account.id)
    expect(store.get(3)!.map((r) => [r.group, r.config])).toEqual([
      ...configs.map((c) => [G, c]),
      [G2, 1],
      [G2, 65],
    ])
  })

  it('merges a stored upload, then a later unchanged one (the logout snapshot)', async () => {
    const { client, account, importKey } = await setup()
    const first = await send(
      importKey,
      withChests({ seen: [seen(G, 1), seen(G, 2)], opened: [opened(G, 3, s(T) - 5, [201, 2])] }),
      T,
    )
    expect(first.body.status).toBe('created')
    let store = await storeOf(client, account.id)
    expect(store.get(3)!.map((r) => [r.config, r.status, r.at, r.openedAt])).toEqual([
      [1, 'seen', s(T), 0],
      [2, 'seen', s(T), 0],
      [3, 'opened', s(T), s(T) - 5],
    ])
    expect(store.get(3)![2]!.drops).toEqual([201, 2])

    // Same inventory an hour later (answered unchanged), with an opening.
    const version = await dataVersion(account.id)
    const later = await send(
      importKey,
      withChests({ seen: [seen(G, 2)], opened: [opened(G, 1, s(T + 30 * MIN))] }),
      T + 60 * MIN,
    )
    expect(later.body.status).toBe('unchanged')
    expect(await dataVersion(account.id)).toBeGreaterThan(version)
    store = await storeOf(client, account.id)
    expect(store.get(3)!.map((r) => [r.config, r.status])).toEqual([
      [1, 'opened'],
      [2, 'seen'],
      [3, 'opened'],
    ])
    expect(store.get(3)![1]!.seenAt).toBe(s(T + 60 * MIN))
  })

  it('writes nothing for a re-upload of the same file', async () => {
    const { account, importKey } = await setup()
    const file = withChests({ seen: [seen(G, 1)], opened: [opened(G, 2, s(T))] })
    await send(importKey, file, T)
    const before = await rows(account.id)
    expect(before).toHaveLength(1)
    const version = await dataVersion(account.id)
    const again = await send(importKey, file, T)
    expect(again.body.status).toBe('unchanged')
    expect(await rows(account.id)).toEqual(before)
    expect(await dataVersion(account.id)).toBe(version)
    // The row names the upload it merged last.
    expect(String(before[0]!.last_key)).toMatch(/^[0-9a-f]{32}:\d+$/)
  })

  it('merges a re-upload of a stored capture time whose chests changed, in a batch of its own', async () => {
    const { client, account, importKey } = await setup()
    await send(importKey, withChests({ seen: [seen(G, 1)] }), T)
    const version = await dataVersion(account.id)
    const again = await send(importKey, withChests({ seen: [seen(G, 1), seen(G, 9)] }), T)
    expect(again.body.status).toBe('unchanged')
    expect(await dataVersion(account.id)).toBe(version + 1)
    expect((await storeOf(client, account.id)).get(3)).toHaveLength(2)
  })

  it('does not un-open a chest for an older upload arriving late, and takes a respawn', async () => {
    const { client, account, importKey } = await setup()
    await send(importKey, withChests({ opened: [opened(G, 1, s(T))] }), T + MIN)
    // Captured before the opening, uploaded after it.
    await send(
      importKey,
      withChests({ seen: [seen(G, 1)] }, { materials: { Mora: 5 } }),
      T - 60 * MIN,
    )
    let chest = (await storeOf(client, account.id)).get(3)![0]!
    expect(chest).toMatchObject({
      status: 'opened',
      at: s(T + MIN),
      openedAt: s(T),
      seenAt: s(T - 60 * MIN),
    })
    // A capture a day later sees it closed again.
    await send(importKey, withChests({ seen: [seen(G, 1)] }), T + 24 * 60 * MIN)
    chest = (await storeOf(client, account.id)).get(3)![0]!
    expect(chest).toMatchObject({ status: 'seen', openedAt: 0, seenAt: s(T + 24 * 60 * MIN) })
  })

  it('keeps scene 0 chests apart until a later upload names their group', async () => {
    const { client, account, importKey } = await setup()
    await send(importKey, withChests({ seen: [seen(G2, 1, 0)] }), T)
    let store = await storeOf(client, account.id)
    expect([...store.keys()]).toEqual([0])
    await send(importKey, withChests({ opened: [[11, G2, 2, 1, 6, 6, 6, s(T) + 60]] }), T + MIN)
    store = await storeOf(client, account.id)
    // The scene-0 row is gone; both chests are on scene 11.
    expect([...store.keys()]).toEqual([11])
    expect(store.get(11)!.map((r) => [r.config, r.status])).toEqual([
      [1, 'seen'],
      [2, 'opened'],
    ])
  })

  it('leaves the store alone when the switch is off or the part is malformed', async () => {
    const { client, account, importKey } = await setup()
    await send(importKey, withChests({ seen: [seen(G, 1)] }), T)
    const before = await rows(account.id)
    // The switch off: gi_off names it and the key is absent.
    const off = { ...sampleGood({ materials: { Mora: 2 } }), gi_off: ['gi_chests'] }
    const answer = await send(importKey, off, T + MIN)
    expect(answer.body.status).toBe('created')
    // Malformed: one bad entry drops the list; nothing valid left.
    for (const [i, bad] of [
      { seen: [[3, G, 1, 9, 0, 0, 0, 0]] },
      { seen: 'all of them' },
      'chests',
      { opened: [[3, G, 1, 1, 0, 0, 0, -1]] },
    ].entries()) {
      const upload = await send(
        importKey,
        withChests(bad, { materials: { Mora: 10 + i } }),
        T + (2 + i) * MIN,
      )
      expect(upload.body.status).toBe('created')
    }
    expect(await rows(account.id)).toEqual(before)
    expect((await storeOf(client, account.id)).get(3)).toHaveLength(1)
  })

  it('never overwrites a row it cannot read, and the upload still goes through', async () => {
    const { client, account, importKey } = await setup()
    await env.MAP_DB.prepare(
      `INSERT INTO map_chests (account_id, scene, data, count, opened, updated_at)
       VALUES (?1, 3, ?2, 5, 0, 1)`,
    )
      .bind(account.id, Uint8Array.of(9, 1, 2, 3))
      .run()
    const upload = await send(importKey, withChests({ seen: [seen(G, 1)] }), T)
    expect(upload.body.status).toBe('created')
    expect((await rows(account.id))[0]).toMatchObject({ count: 5, data: '09010203' })
    const refused = await client.fetch(path(account.id), {
      method: 'PATCH',
      json: { scene: 3, group: G, config: 1, opened: true },
    })
    expect(refused.status).toBe(409)
    expect(await errorCode(refused)).toBe('chests_format')
  })

  it('merges a website import (an editor of a shared account too)', async () => {
    const owner = await setup()
    const editor = await signUp()
    const viewer = await signUp()
    for (const [who, role] of [
      [editor, 'editor'],
      [viewer, 'viewer'],
    ] as const) {
      const invited = await owner.client.fetch(`/api/accounts/${owner.account.id}/members`, {
        method: 'POST',
        json: { username: who.username, role },
      })
      expect(invited.status).toBe(201)
      await who.client.fetch(`/api/invitations/${owner.account.id}/accept`, { method: 'POST' })
    }
    const imported = await editor.client.fetch(`/api/accounts/${owner.account.id}/import`, {
      method: 'POST',
      body: irminsulForm(withChests({ seen: [seen(G, 1)] }), T),
    })
    expect(imported.status).toBe(201)
    expect(((await imported.json()) as Record<string, unknown>).chests).toBeUndefined()
    // Merged after the answer (SELF does not wait for it).
    await vi.waitFor(async () =>
      expect((await storeOf(owner.client, owner.account.id)).get(3)).toHaveLength(1),
    )
    // Everyone who can view reads it; the editor may open it by hand, a viewer not.
    for (const who of [owner, editor, viewer]) {
      expect((await storeOf(who.client, owner.account.id)).get(3)).toHaveLength(1)
    }
    const body = { scene: 3, group: G, config: 1, opened: true }
    const refused = await viewer.client.fetch(path(owner.account.id), {
      method: 'PATCH',
      json: body,
    })
    expect(refused.status).toBe(403)
    const done = await editor.client.json<MapChestsPatchResponse>(path(owner.account.id), {
      method: 'PATCH',
      json: body,
    })
    expect(done).toMatchObject({ scene: 3, count: 1, opened: 1 })
  })
})

describe('the read and the hand change', () => {
  it('gives the map card the hand opening after a re-read (T6)', async () => {
    const { client, account, importKey } = await setup()
    await send(importKey, withChests({ seen: [seen(G, 1)] }), T)
    // A seed marker on the chest's spot (made up), marked found by hand before.
    const marker = markerGroup(1)
    marker.n[0] = 77
    marker.kind[0] = 1
    marker.x[0] = 100.5
    marker.z[0] = -30.25
    const cardOf = async () => {
      const records = (await storeOf(client, account.id)).get(3)!
      const match = matchChests(records, chestCandidates([marker]))
      const c = match.byMarker.get(77)!
      return { facts: chestFacts(records[c]!), found: shownFound(new Set([77]), records, match) }
    }
    // Capture saw it closed: not opened, and the hand mark gives way (D27).
    const before = await cardOf()
    expect(before.facts.opened).toBe(false)
    expect(before.found.has(77)).toBe(false)

    const opened = await client.fetch(path(account.id), {
      method: 'PATCH',
      json: { scene: 3, group: G, config: 1, opened: true },
    })
    expect(opened.status).toBe(200)
    const after = await cardOf()
    expect(after.facts.opened).toBe(true)
    expect(after.facts.openedAt).not.toBeNull()
    expect(after.facts.drops).toEqual([])
    expect(after.found.has(77)).toBe(true)
  })

  it('answers the store to those who can view it, with an ETag', async () => {
    const { client, account, importKey } = await setup()
    expect(await client.json<MapChestsResponse>(path(account.id))).toEqual({ scenes: {} })
    await send(importKey, withChests({ seen: [seen(G, 1)], opened: [opened(G, 2, s(T))] }), T)
    const first = await client.fetch(path(account.id))
    expect(first.status).toBe(200)
    const answer = (await first.json()) as MapChestsResponse
    expect(answer.scenes['3']).toMatchObject({ count: 2, opened: 1 })
    const etag = first.headers.get('etag')!
    const cached = await client.fetch(path(account.id), { headers: { 'if-none-match': etag } })
    expect(cached.status).toBe(304)
    // A hand change moves the ETag (no data version bump for it).
    await client.json(path(account.id), {
      method: 'PATCH',
      json: { scene: 3, group: G, config: 1, opened: true },
    })
    const moved = await client.fetch(path(account.id), { headers: { 'if-none-match': etag } })
    expect(moved.status).toBe(200)

    const stranger = await signUp()
    expect((await stranger.client.fetch(path(account.id))).status).toBe(404)
    expect((await SELF.fetch(`${ORIGIN}${path(account.id)}`)).status).toBe(401)
  })

  it('opens a chest Capture has seen, brings it back, and refuses one it has not', async () => {
    const { client, account, importKey } = await setup()
    await send(importKey, withChests({ seen: [seen(G, 1)] }), T)
    const patch = (body: unknown) => client.fetch(path(account.id), { method: 'PATCH', json: body })

    const open = await patch({ scene: 3, group: G, config: 1, opened: true })
    expect(open.status).toBe(200)
    expect(await open.json()).toMatchObject({ count: 1, opened: 1 })
    let chest = (await storeOf(client, account.id)).get(3)![0]!
    expect(chest.status).toBe('opened')
    expect(chest.openedAt).toBeGreaterThanOrEqual(s(T))
    // Again: nothing changes.
    expect(
      await (await patch({ scene: 3, group: G, config: 1, opened: true })).json(),
    ).toMatchObject({ opened: 1 })
    const closed = await patch({ scene: 3, group: G, config: 1, opened: false })
    expect(await closed.json()).toMatchObject({ count: 1, opened: 0 })
    chest = (await storeOf(client, account.id)).get(3)![0]!
    // Closed by hand: no Capture sighting of its own (the last one stays the upload's).
    expect(chest).toMatchObject({ status: 'seen', openedAt: 0, seenAt: s(T), hand: true })
    expect(chestFacts(chest).seenAt).toBe(s(T) * 1000)

    for (const body of [
      { scene: 3, group: G, config: 2, opened: true },
      { scene: 5, group: G, config: 1, opened: true },
    ]) {
      const unknown = await patch(body)
      expect(unknown.status).toBe(404)
      expect(await errorCode(unknown)).toBe('chest_unknown')
    }
    expect((await patch({ scene: 3, group: 0, config: 1, opened: true })).status).toBe(400)
    expect((await patch({ scene: 3, group: G, config: 1 })).status).toBe(400)
  })
})

describe('removing the chests', () => {
  it('counts the store as a part and deletes it, the snapshots untouched', async () => {
    const { client, account, importKey } = await setup()
    await send(importKey, withChests({ seen: [seen(G, 1), seen(G, 2)] }), T)
    const counts = await client.json<PartsResponse>(`/api/accounts/${account.id}/parts`)
    const chests = counts.parts.find((p) => p.part === 'chests')!
    expect(chests).toMatchObject({ snapshots: 0, records: 2, liveChanges: 0 })
    expect(chests.bytes).toBeGreaterThan(0)
    const removed = await client.json<RemovePartResponse>(
      `/api/accounts/${account.id}/parts/remove`,
      { method: 'POST', json: { part: 'chests', confirm: 'REMOVE', guard: counts.guard } },
    )
    expect(removed).toMatchObject({ part: 'chests', snapshots: 0, freed: chests.bytes })
    expect(await rows(account.id)).toEqual([])
    const snapshots = await client.json<unknown[]>(`/api/accounts/${account.id}/snapshots`)
    expect(snapshots).toHaveLength(1)
    // No "removed from history" mark: an equal upload is still the same capture.
    const again = await send(importKey, { ...sampleGood(), gi_off: [] }, T + MIN)
    expect(again.body.status).toBe('unchanged')
  })

  it('goes with the account', async () => {
    const { client, account, importKey } = await setup()
    await send(importKey, withChests({ seen: [seen(G, 1)] }), T)
    expect(await rows(account.id)).toHaveLength(1)
    expect((await client.fetch(`/api/accounts/${account.id}`, { method: 'DELETE' })).status).toBe(
      204,
    )
    // The rows go after the answer (a pooled row's part leaves the shared figures first).
    await vi.waitUntil(async () => (await rows(account.id)).length === 0)
    expect(await rows(account.id)).toEqual([])
  })
})

describe('live batches', () => {
  it('never merge chests nor hold them: they ride on snapshots only', async () => {
    const { client, account, importKey } = await setup()
    const session = '01J9ZK5Q8W3E7R2T'
    const answer = await send(
      importKey,
      {
        ...withChests({ seen: [seen(G, 1)] }, { artifacts: [] }),
        gi_player: { uid: 812345678 },
        gi_capture: { v: 1, reason: 'login', session, world: 1, journal: { seq: 0 } },
      },
      T,
    )
    const base = answer.body.live!.base
    const before = await rows(account.id)
    const delta: GoodDelta = {
      format: 'GOOD-X-delta',
      v: 1,
      uid: 812345678,
      session,
      seq: 1,
      base,
      at: T + MIN,
      changes: [
        ['set', ['materials', 'Mora'], 7],
        ['set', ['gi_chests', 'opened'], [opened(G, 1, s(T) + 30)]],
      ],
    }
    const response = await SELF.fetch(`${ORIGIN}/api/irminsul/changes`, {
      method: 'POST',
      headers: { 'x-import-key': importKey, 'content-type': 'application/json' },
      body: JSON.stringify(delta),
    })
    expect(response.status, await response.clone().text()).toBe(200)
    expect(await rows(account.id)).toEqual(before)
    expect((await storeOf(client, account.id)).get(3)![0]!.status).toBe('seen')
    // Dropped like gi_events: the journal holds the Mora change alone.
    const journal = await client.json<LiveJournalResponse>(`/api/accounts/${account.id}/live`)
    expect(journal.changes).toEqual([['set', ['materials', 'Mora'], 7]])
  })
})

describe('what chests cost an upload', () => {
  it('adds nothing to the import itself: the same D1 work with or without them', async () => {
    const plain = await setup()
    const chesty = await setup()
    const chests = { seen: [seen(G, 1)], opened: [opened(G, 2, s(T))] }
    // Round trips and rows written (rows read follow the table's other rows).
    const work = (u: { cost: Record<string, number> }) => [
      u.cost['round-trips'],
      u.cost['rows-written'],
    ]
    const created = [
      await send(plain.importKey, sampleGood(), T),
      await send(chesty.importKey, withChests(chests), T),
    ]
    expect(created.map((u) => u.body.status)).toEqual(['created', 'created'])
    expect(work(created[1]!)).toEqual(work(created[0]!))
    // A later capture of the same inventory ("seen again").
    const later = [
      await send(plain.importKey, sampleGood(), T + MIN),
      await send(chesty.importKey, withChests({ seen: [seen(G, 3)] }), T + MIN),
    ]
    expect(later.map((u) => u.body.status)).toEqual(['unchanged', 'unchanged'])
    expect(work(later[1]!)).toEqual(work(later[0]!))
    // A re-upload of a stored capture time.
    const again = [
      await send(plain.importKey, sampleGood(), T + MIN),
      await send(chesty.importKey, withChests({ seen: [seen(G, 4)] }), T + MIN),
    ]
    expect(again.map((u) => u.body.status)).toEqual(['unchanged', 'unchanged'])
    expect(work(again[1]!)).toEqual(work(again[0]!))
    expect((await storeOf(chesty.client, chesty.account.id)).get(3)).toHaveLength(4)
  })

  it('stores the same snapshot with or without them', async () => {
    const a = await setup()
    const b = await setup()
    // No artifacts: their catalog ids are the site's own sequence, so they
    // would differ between two accounts whatever the upload.
    await send(a.importKey, { ...sampleGood({ artifacts: [] }), gi_off: [] }, T)
    await send(b.importKey, withChests({ seen: [seen(G, 1)] }, { artifacts: [] }), T)
    const of = async (id: number) => ({
      blobs: (
        await env.DB.prepare(
          'SELECT kind, hex(hash) AS hash, hex(data) AS data FROM section_blobs WHERE account_id = ?1 ORDER BY id',
        )
          .bind(id)
          .all()
      ).results,
      snapshot: await env.DB.prepare(
        'SELECT content_key, hex(meta) AS meta, stored_size, off_sections FROM snapshots WHERE account_id = ?1',
      )
        .bind(id)
        .first(),
    })
    const [left, right] = [await of(a.account.id), await of(b.account.id)]
    expect(right.blobs).toEqual(left.blobs)
    expect(right.snapshot).toEqual(left.snapshot)
  })
})

describe('the limits of one account', () => {
  it('keeps at most 64 maps from one upload spread over 5,000 of them', async () => {
    const { account, importKey } = await setup()
    const many = Array.from({ length: 5000 }, (_, i) => [100 + i, G + i, 1, 2, 1, 2, 3, 0])
    const upload = await send(importKey, withChests({ seen: many }), T)
    expect(upload.body.status).toBe('created')
    const held = await rows(account.id)
    expect(held).toHaveLength(64)
    expect(held.map((row) => row.scene)).toEqual(Array.from({ length: 64 }, (_, i) => 100 + i))
    // Scene 100,000 and up is no map: dropped, the rest kept.
    const other = await setup()
    await send(
      other.importKey,
      withChests({ seen: [[100_000, 5, 1, 2, 1, 2, 3, 0], seen(G, 1)] }),
      T,
    )
    expect((await rows(other.account.id)).map((row) => row.scene)).toEqual([3])
  })
})
