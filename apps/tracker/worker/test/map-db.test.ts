import {
  encodeMarks,
  normalizeChests,
  type AccountCreatedResponse,
  type MapChestsResponse,
  type MapMarksResponse,
  type PartsResponse,
} from '@gdt/shared'
import { env } from 'cloudflare:test'
import { describe, expect, it } from 'vitest'
import { D1Meter } from '../lib/meter'
import { runMaintenance } from '../services/maintenance'
import { changeMapChest, mergeChestsAlone } from '../services/map-chests'
import { sweepMapOrphans } from '../services/map-db'
import { changeMapMarks } from '../services/map-marks'
import { importMapMarks } from '../services/map-marks-import'
import { countAccountParts, removeAccountPart } from '../services/remove-part'
import { Client, ORIGIN, irminsulForm, sampleGood, signUp, withEnv } from './client'

// The map's tables live in their own database, gdt-map (binding MAP_DB;
// docs/plans/database-growth.md). No foreign keys into gdt: every delete
// path clears them by hand and the nightly maintenance sweeps leftovers. A
// site without the binding answers 503 on the map routes and nothing else
// changes. Made-up data and the placeholder UID only.

const T = 1_796_000_000_000
const G = 133_004_001
const seen = (group: number, config: number, scene = 3): unknown[] => [
  scene,
  group,
  config,
  2,
  1,
  2,
  3,
  0,
  70210011,
]

async function createAccount(client: Client) {
  return client.json<AccountCreatedResponse>('/api/accounts', {
    method: 'POST',
    // No UID: one user holds several accounts here.
    json: { name: 'Main' },
  })
}

/** A found mark and a stored chest for the account, written straight into gdt-map. */
async function seedMap(accountId: number): Promise<void> {
  await env.MAP_DB.batch([
    env.MAP_DB.prepare(
      'INSERT INTO map_marks (account_id, scene, data, count, updated_at) VALUES (?1, 3, ?2, 1, 1)',
    ).bind(accountId, encodeMarks([7])),
    env.MAP_DB.prepare(
      `INSERT INTO map_chests (account_id, scene, data, count, opened, updated_at)
       VALUES (?1, 3, x'00', 0, 0, 1)`,
    ).bind(accountId),
  ])
}

/** gdt-map rows the account still has (marks + chests). */
async function mapRows(accountId: number): Promise<number> {
  const row = await env.MAP_DB.prepare(
    `SELECT (SELECT count(*) FROM map_marks WHERE account_id = ?1)
          + (SELECT count(*) FROM map_chests WHERE account_id = ?1) AS n`,
  )
    .bind(accountId)
    .first<{ n: number }>()
  return row!.n
}

async function grantOwner(userId: number): Promise<void> {
  await env.DB.prepare(
    `INSERT INTO user_roles (user_id, role_id, assigned_at)
     VALUES (?1, (SELECT id FROM roles WHERE name = 'Owner'), ?2)`,
  )
    .bind(userId, Date.now())
    .run()
}

describe('deleting accounts and users clears gdt-map', () => {
  it('on an account delete', async () => {
    const { client } = await signUp()
    const { account } = await createAccount(client)
    const other = (await createAccount(client)).account
    await seedMap(account.id)
    await seedMap(other.id)
    expect(await mapRows(account.id)).toBe(2)
    const gone = await client.fetch(`/api/accounts/${account.id}`, { method: 'DELETE' })
    expect(gone.status).toBe(204)
    expect(await mapRows(account.id)).toBe(0)
    // The user's other account keeps its rows.
    expect(await mapRows(other.id)).toBe(2)
  })

  it('on a user deleting themselves', async () => {
    const user = await signUp()
    const first = (await createAccount(user.client)).account
    const second = (await createAccount(user.client)).account
    const bystander = await signUp()
    const theirs = (await createAccount(bystander.client)).account
    for (const id of [first.id, second.id, theirs.id]) await seedMap(id)
    const response = await user.client.fetch('/api/auth/account', {
      method: 'DELETE',
      json: { username: user.username },
    })
    expect(response.status).toBe(204)
    expect(await mapRows(first.id)).toBe(0)
    expect(await mapRows(second.id)).toBe(0)
    expect(await mapRows(theirs.id)).toBe(2)
  })

  it('on staff deleting a user, and staff deleting an account', async () => {
    const staff = await signUp()
    await grantOwner(staff.me.id)
    const target = await signUp()
    const account = (await createAccount(target.client)).account
    await seedMap(account.id)
    const deleted = await staff.client.fetch(`/api/staff/users/${target.me.id}`, {
      method: 'DELETE',
      json: { username: target.username },
    })
    expect(deleted.status).toBe(204)
    expect(await mapRows(account.id)).toBe(0)

    const owner = await signUp()
    const kept = (await createAccount(owner.client)).account
    const dropped = (await createAccount(owner.client)).account
    await seedMap(kept.id)
    await seedMap(dropped.id)
    const gone = await staff.client.fetch(`/api/staff/accounts/${dropped.id}`, {
      method: 'DELETE',
    })
    expect(gone.status).toBe(204)
    expect(await mapRows(dropped.id)).toBe(0)
    expect(await mapRows(kept.id)).toBe(2)
  })

  it('keeps an account, its marks and its chests through a staff purge of its snapshots', async () => {
    // A purge deletes snapshots, not the account: the map's rows are the account's, not a snapshot's.
    const staff = await signUp()
    await grantOwner(staff.me.id)
    const owner = await signUp()
    const { account, importKey } = await createAccount(owner.client)
    await SELF_import(importKey)
    await seedMap(account.id)
    const purged = await staff.client.fetch(`/api/staff/accounts/${account.id}/purge`, {
      method: 'POST',
      json: { kind: 'range', from: 0, to: T + 1 },
    })
    expect(purged.status).toBe(200)
    expect(((await purged.json()) as { deleted: number }).deleted).toBe(1)
    expect(await mapRows(account.id)).toBe(2)
  })
})

/** One upload by import key (the purge test needs a snapshot to purge). */
async function SELF_import(importKey: string): Promise<void> {
  const response = await withEnv({})(`${ORIGIN}/api/genshin-accounts-public/import-by-key`, {
    method: 'POST',
    headers: { 'x-import-key': importKey },
    body: irminsulForm({ ...sampleGood(), gi_off: [] }, T),
  })
  expect(response.status).toBe(201)
}

describe('the nightly sweep of gdt-map', () => {
  it('deletes the rows of accounts gdt no longer has, and keeps the rest', async () => {
    const { client } = await signUp()
    const { account } = await createAccount(client)
    await seedMap(account.id)
    // Accounts no delete reached (as if gdt-map was down when they went).
    const ghosts = [9_000_001, 9_000_002, 9_000_003]
    for (const id of ghosts) await seedMap(id)
    const result = await runMaintenance(env.DB, Date.now(), { map: env.MAP_DB })
    expect(result.mapOrphans).toBeGreaterThanOrEqual(ghosts.length)
    expect(result.mapError).toBeUndefined()
    for (const id of ghosts) expect(await mapRows(id)).toBe(0)
    expect(await mapRows(account.id)).toBe(2)
    // Without gdt-map it does nothing and says so with a 0.
    expect((await runMaintenance(env.DB, Date.now(), { map: null })).mapOrphans).toBe(0)
  })

  it('reads a bounded number of accounts a run, wrapping round from where it starts', async () => {
    const ghosts = [9_100_001, 9_100_002, 9_100_003, 9_100_004]
    for (const id of ghosts) await seedMap(id)
    // Two at a time from the third: the third and fourth go first.
    await sweepMapOrphans(env.DB, env.MAP_DB, { limit: 2, from: 9_100_003 })
    expect(await Promise.all(ghosts.map(mapRows))).toEqual([2, 2, 0, 0])
    // From past the end: wraps round to the lowest ids.
    await sweepMapOrphans(env.DB, env.MAP_DB, { limit: 10, from: 9_900_000 })
    expect(await Promise.all(ghosts.map(mapRows))).toEqual([0, 0, 0, 0])
  })

  it('records the run as failed when gdt-map fails, with the rest done', async () => {
    const failing = {
      prepare: () => {
        throw new Error('gdt-map is down')
      },
      batch: () => Promise.reject(new Error('gdt-map is down')),
    } as unknown as D1Database
    const result = await runMaintenance(env.DB, Date.now(), { map: failing })
    expect(result.mapError).toContain('gdt-map is down')
    expect(result.blobsError).toBeUndefined()
  })
})

describe('a site without gdt-map', () => {
  const without = () => withEnv({ MAP_DB: undefined })

  it('answers 503 map_unavailable on the map routes, and nothing else changes', async () => {
    const { client } = await signUp(without())
    const { account, importKey } = await createAccount(client)
    const id = account.id
    const calls: [string, RequestInit & { json?: unknown }][] = [
      [`/api/accounts/${id}/map-marks`, {}],
      [`/api/accounts/${id}/map-marks`, { method: 'PATCH', json: { scene: 3, add: [1] } }],
      [
        `/api/accounts/${id}/map-marks/import`,
        { method: 'POST', json: { source: 'h', points: [[2, 1]] } },
      ],
      [`/api/accounts/${id}/map-chests`, {}],
      [
        `/api/accounts/${id}/map-chests`,
        { method: 'PATCH', json: { scene: 3, group: G, config: 1, opened: true } },
      ],
    ]
    for (const [path, init] of calls) {
      const response = await client.fetch(path, init)
      expect(response.status, path).toBe(503)
      expect(((await response.json()) as { error: { code: string } }).error.code).toBe(
        'map_unavailable',
      )
    }
    // An upload with chests is stored as ever; the chests go nowhere.
    const upload = await without()(`${ORIGIN}/api/genshin-accounts-public/import-by-key`, {
      method: 'POST',
      headers: { 'x-import-key': importKey },
      body: irminsulForm({ ...sampleGood(), gi_off: [], gi_chests: { seen: [seen(G, 1)] } }, T),
    })
    expect(upload.status).toBe(201)
    expect(((await upload.json()) as { status: string }).status).toBe('created')
    expect(await mapRows(id)).toBe(0)
    // The parts list still answers (no chests), and the account reads as ever.
    const parts = await client.json<PartsResponse>(`/api/accounts/${id}/parts`)
    expect(parts.parts.find((p) => p.part === 'chests')).toMatchObject({ snapshots: 0 })
    expect((await client.fetch(`/api/accounts/${id}`)).status).toBe(200)
    // Deleting the account still works.
    expect((await client.fetch(`/api/accounts/${id}`, { method: 'DELETE' })).status).toBe(204)
  })
})

describe('round trips per map route after the split', () => {
  /** Separate meters on gdt and gdt-map, to count each database's calls. */
  function meters() {
    const main = new D1Meter()
    const map = new D1Meter()
    return { main, map, db: main.wrap(env.DB), mapDb: map.wrap(env.MAP_DB) }
  }

  it('marks: one read and one write on gdt-map, the listener read on gdt beside the write', async () => {
    const { client } = await signUp()
    const { account } = await createAccount(client)
    const m = meters()
    const change = await changeMapMarks(m.mapDb, m.db, account.id, {
      scene: 3,
      add: [1],
      remove: [],
    })
    expect(change.changed).toBe(true)
    expect([m.map.roundTrips, m.main.roundTrips]).toEqual([2, 1])
    // A change that changes nothing: the read alone.
    const n = meters()
    await changeMapMarks(n.mapDb, n.db, account.id, { scene: 3, add: [1], remove: [] })
    expect([n.map.roundTrips, n.main.roundTrips]).toEqual([1, 0])
  })

  it('marks import: lookup, scene read and write on gdt-map, the listener read on gdt', async () => {
    const { client } = await signUp()
    const { account } = await createAccount(client)
    await env.MAP_DB.prepare(
      "INSERT OR REPLACE INTO map_import_ids (source, map, point, n, scene) VALUES ('h', 2, 1, 12, 3)",
    ).run()
    const m = meters()
    const { answer } = await importMapMarks(m.mapDb, m.db, account.id, 'h', [[2, 1]])
    expect(answer.matched).toBe(1)
    expect([m.map.roundTrips, m.main.roundTrips]).toEqual([3, 1])
  })

  it('chests: the merge after an upload, a hand opening and the part removal', async () => {
    const { client } = await signUp()
    const { account } = await createAccount(client)
    const chests = normalizeChests({ seen: [seen(G, 1)] })!
    // Merge: read + write batch on gdt-map, then the version bump + listener read on gdt.
    const m = meters()
    const merged = await mergeChestsAlone(m.mapDb, m.db, account.id, chests, T)
    expect(merged.dataVersion).not.toBeNull()
    expect([m.map.roundTrips, m.main.roundTrips]).toEqual([2, 1])
    // The same upload again: only the read.
    const again = meters()
    expect((await mergeChestsAlone(again.mapDb, again.db, account.id, chests, T)).dataVersion).toBe(
      null,
    )
    expect([again.map.roundTrips, again.main.roundTrips]).toEqual([1, 0])
    // A hand opening: read + write on gdt-map, the listener read on gdt beside the write.
    const hand = meters()
    const opened = await changeMapChest(hand.mapDb, hand.db, account.id, {
      scene: 3,
      group: G,
      config: 1,
      opened: true,
    })
    expect(opened.answer.opened).toBe(1)
    expect([hand.map.roundTrips, hand.main.roundTrips]).toEqual([2, 1])
    // Counting and removing the part: the store's read / delete on gdt-map beside gdt's work.
    const { guard } = await countAccountParts(env.DB, null, env.MAP_DB, account.id)
    const gone = meters()
    const removed = await removeAccountPart(
      gone.db,
      null,
      gone.mapDb,
      { id: account.id },
      'chests',
      guard,
    )
    expect(removed.response.freed).toBeGreaterThan(0)
    expect([gone.map.roundTrips, gone.main.roundTrips]).toEqual([1, 1])
    expect(await client.json<MapChestsResponse>(`/api/accounts/${account.id}/map-chests`)).toEqual({
      scenes: {},
    })
    expect(await client.json<MapMarksResponse>(`/api/accounts/${account.id}/map-marks`)).toEqual({
      scenes: {},
    })
  })
})
