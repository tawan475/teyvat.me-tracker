import {
  MAP_REPORT_LIMITS,
  type AccountCreatedResponse,
  type MapReportResponse,
  type StaffMapReport,
  type StaffMapReportsResponse,
  keyPointId,
} from '@gdt/shared'
import { env } from 'cloudflare:test'
import { describe, expect, it } from 'vitest'
import { runMaintenance } from '../services/maintenance'
import { sweepReportOrphans } from '../services/map-db'
import { Client, signUp, withEnv } from './client'

/** Reports on map points (worker/routes/map-reports.ts). Made-up points and users only. */

let points = 500_000
const point = () => ++points

const report = (overrides: Record<string, unknown> = {}) => ({
  scene: 3,
  pointId: point(),
  source: 'marker',
  kind: 'm12',
  x: 1234.4,
  z: -567.6,
  floor: null,
  reason: 'wrong_place',
  note: '',
  context: {
    name: 'Common Chest',
    map: 'teyvat',
    shown: 'not_found',
    from: 'none',
    app: '1.21.23',
  },
  ...overrides,
})

const send = (client: Client, body: unknown) =>
  client.fetch('/api/map/reports', { method: 'POST', json: body })

const code = async (response: Response) =>
  ((await response.json()) as { error: { code: string } }).error.code

async function stored(id: number) {
  return env.MAP_DB.prepare('SELECT * FROM map_reports WHERE id = ?1')
    .bind(id)
    .first<Record<string, unknown>>()
}

/** A user with a role holding `nodes` (staff.view and map.comments by default). */
async function staffWith(nodes: string[] = ['staff.view', 'map.comments']) {
  const user = await signUp()
  const name = `Role ${crypto.randomUUID().slice(0, 8)}`
  await env.DB.prepare(
    `INSERT INTO roles (name, color, position, permissions, created_at)
     SELECT ?1, '#64748b', (SELECT min(position) - 1 FROM roles), ?2, ?3`,
  )
    .bind(name, JSON.stringify(nodes), Date.now())
    .run()
  await env.DB.prepare(
    `INSERT INTO user_roles (user_id, role_id, assigned_at)
     SELECT ?1, id, ?2 FROM roles WHERE name = ?3`,
  )
    .bind(user.me.id, Date.now(), name)
    .run()
  return user
}

describe('POST /api/map/reports', () => {
  it('stores a report with what the card showed', async () => {
    const user = await signUp()
    const { account } = await user.client.json<AccountCreatedResponse>('/api/accounts', {
      method: 'POST',
      json: { name: 'Main', uid: '812345678', server: 'ASIA' },
    })
    const body = report({
      accountId: account.id,
      floor: 4,
      reason: 'not_in_game',
      note: '  Nothing here,\r\nonly rocks.  ',
    })
    const response = await send(user.client, body)
    expect(response.status).toBe(201)
    const answer = (await response.json()) as MapReportResponse
    expect(answer.replaced).toBe(false)
    const row = await stored(answer.id)
    expect(row).toMatchObject({
      user_id: user.me.id,
      account_id: account.id,
      scene: 3,
      point_id: body.pointId,
      source: 'marker',
      kind: 'm12',
      x: 1234,
      z: -568,
      floor: 4,
      reason: 'not_in_game',
      note: 'Nothing here,\nonly rocks.',
      status: 'open',
      done_by: null,
      done_at: null,
    })
    expect(JSON.parse(String(row!.context))).toEqual(body.context)
  })

  it('takes keyed ids for chests and objects, and refuses an id of another source', async () => {
    const user = await signUp()
    const chest = keyPointId('chest', 133_004_001, 7)!
    const object = keyPointId('object', 133_004_001, 8)!
    expect((await send(user.client, report({ source: 'chest', pointId: chest }))).status).toBe(201)
    expect(
      (
        await send(
          user.client,
          report({ source: 'object', pointId: object, context: { key: '133004001:8' } }),
        )
      ).status,
    ).toBe(201)
    expect((await send(user.client, report({ source: 'point', kind: 'waypoint' }))).status).toBe(
      201,
    )
    for (const bad of [
      report({ source: 'marker', pointId: chest }),
      report({ source: 'chest', pointId: object }),
      report({ source: 'chest' }),
    ]) {
      const response = await send(user.client, bad)
      expect(response.status).toBe(400)
      expect(await code(response)).toBe('invalid_request')
    }
  })

  it('refuses signed-out callers, bad bodies and long notes', async () => {
    expect((await send(new Client(), report())).status).toBe(401)
    // Six sends a minute per user (the comment post's limiter): a user per send here.
    for (const bad of [
      report({ reason: 'ugly' }),
      report({ source: 'pin' }),
      report({ pointId: 0 }),
      report({ kind: 'has space' }),
      report({ extra: 1 }),
      report({ context: { name: 'x', secret: 'y' } }),
      report({ context: { name: 'x'.repeat(121) } }),
      report({ x: 'far' }),
    ]) {
      const response = await send((await signUp()).client, bad)
      expect(response.status, JSON.stringify(bad)).toBe(400)
      expect(await code(response)).toBe('invalid_request')
    }
    const user = await signUp()
    const long = await send(user.client, report({ note: 'n'.repeat(MAP_REPORT_LIMITS.note + 1) }))
    expect(long.status).toBe(400)
    expect(await code(long)).toBe('invalid_report')
    const fits = await send(user.client, report({ note: 'n'.repeat(MAP_REPORT_LIMITS.note) }))
    expect(fits.status).toBe(201)
  })

  it('replaces the same user’s open report of the point within 24 hours', async () => {
    const user = await signUp()
    const other = await signUp()
    const first = report()
    const a = (await (await send(user.client, first)).json()) as MapReportResponse
    const again = await send(user.client, { ...first, reason: 'wrong_type', note: 'A torch' })
    expect(again.status).toBe(200)
    const b = (await again.json()) as MapReportResponse
    expect(b).toEqual({ id: a.id, replaced: true })
    expect(await stored(a.id)).toMatchObject({ reason: 'wrong_type', note: 'A torch' })
    // Another user's report of the same point is its own.
    const theirs = await send(other.client, first)
    expect(theirs.status).toBe(201)
    // Past 24 hours: a new report.
    await env.MAP_DB.prepare('UPDATE map_reports SET created_at = ?2 WHERE id = ?1')
      .bind(a.id, Date.now() - MAP_REPORT_LIMITS.replaceMs - 1000)
      .run()
    const later = await send(user.client, first)
    expect(later.status).toBe(201)
    const c = (await later.json()) as MapReportResponse
    expect(c.id).not.toBe(a.id)
    // A report staff closed is never replaced: a new one.
    await env.MAP_DB.prepare("UPDATE map_reports SET status = 'done' WHERE id = ?1")
      .bind(c.id)
      .run()
    const afterDone = await send(user.client, first)
    expect(afterDone.status).toBe(201)
  })

  it('keeps no account the reporter cannot see', async () => {
    const owner = await signUp()
    const { account } = await owner.client.json<AccountCreatedResponse>('/api/accounts', {
      method: 'POST',
      json: { name: 'Main' },
    })
    const stranger = await signUp()
    const response = await send(stranger.client, report({ accountId: account.id }))
    expect(response.status).toBe(201)
    const { id } = (await response.json()) as MapReportResponse
    expect((await stored(id))!.account_id).toBeNull()
  })

  it('refuses suspended users and users barred from comments', async () => {
    const user = await signUp()
    await env.DB.prepare('UPDATE users SET comments_blocked_at = 1 WHERE id = ?1')
      .bind(user.me.id)
      .run()
    const barred = await send(user.client, report())
    expect(barred.status).toBe(403)
    expect(await code(barred)).toBe('reports_blocked')
    await env.DB.prepare(
      'UPDATE users SET comments_blocked_at = NULL, suspended_at = 1 WHERE id = ?1',
    )
      .bind(user.me.id)
      .run()
    expect(await code(await send(user.client, report()))).toBe('reports_blocked')
  })

  it('answers 503 map_unavailable without gdt-map', async () => {
    const user = await signUp(withEnv({ MAP_DB: undefined }))
    const response = await send(user.client, report())
    expect(response.status).toBe(503)
    expect(await code(response)).toBe('map_unavailable')
  })
})

describe('staff map reports', () => {
  it('lists open reports, marks one done and reopens it, each audited', async () => {
    const staff = await staffWith()
    const reporter = await signUp()
    const body = report({ reason: 'wrong_status', note: 'Opened it already' })
    const { id } = (await (await send(reporter.client, body)).json()) as MapReportResponse

    const open = await staff.client.json<StaffMapReportsResponse>('/api/staff/map/reports')
    const row = open.rows.find((r) => r.id === id)
    expect(row).toMatchObject({
      user: { id: reporter.me.id, username: reporter.username },
      pointId: body.pointId,
      source: 'marker',
      reason: 'wrong_status',
      note: 'Opened it already',
      status: 'open',
      doneBy: null,
      context: body.context,
    })
    expect(open.pageSize).toBeGreaterThan(0)

    const done = await staff.client.fetch(`/api/staff/map/reports/${id}/done`, { method: 'POST' })
    expect(done.status).toBe(200)
    const doneRow = (await done.json()) as StaffMapReport
    expect(doneRow).toMatchObject({
      status: 'done',
      doneBy: { id: staff.me.id, username: staff.username },
    })
    expect(doneRow.doneAt).toBeGreaterThan(0)
    // Done again changes nothing and writes no second audit row.
    expect(
      (await staff.client.fetch(`/api/staff/map/reports/${id}/done`, { method: 'POST' })).status,
    ).toBe(200)
    const after = await staff.client.json<StaffMapReportsResponse>('/api/staff/map/reports')
    expect(after.rows.some((r) => r.id === id)).toBe(false)
    const doneList = await staff.client.json<StaffMapReportsResponse>(
      '/api/staff/map/reports?status=done',
    )
    expect(doneList.rows.some((r) => r.id === id)).toBe(true)

    const reopened = await staff.client.fetch(`/api/staff/map/reports/${id}/reopen`, {
      method: 'POST',
    })
    expect(reopened.status).toBe(200)
    expect((await reopened.json()) as StaffMapReport).toMatchObject({
      status: 'open',
      doneBy: null,
      doneAt: null,
    })

    // All: the open ones first.
    const other = (await (await send(reporter.client, report())).json()) as MapReportResponse
    await staff.client.fetch(`/api/staff/map/reports/${other.id}/done`, { method: 'POST' })
    const all = await staff.client.json<StaffMapReportsResponse>(
      '/api/staff/map/reports?status=all',
    )
    const statuses = all.rows.map((r) => r.status)
    expect(statuses.indexOf('done')).toBeGreaterThan(statuses.lastIndexOf('open'))

    const { results } = await env.DB.prepare(
      `SELECT action, target_user_id, detail FROM admin_audit
        WHERE actor_user_id = ?1 AND action LIKE 'map.report_%' ORDER BY id`,
    )
      .bind(staff.me.id)
      .all<{ action: string; target_user_id: number; detail: string }>()
    expect(results.map((r) => r.action)).toEqual([
      'map.report_done',
      'map.report_reopen',
      'map.report_done',
    ])
    expect(results[0]!.target_user_id).toBe(reporter.me.id)
    expect(JSON.parse(results[0]!.detail)).toMatchObject({ report: id, point: body.pointId })
  })

  it('is a 404 without the node, for a report that is not there, and 401 signed out', async () => {
    const plain = await signUp()
    const viewer = await staffWith(['staff.view'])
    const staff = await staffWith()
    const reporter = await signUp()
    const { id } = (await (await send(reporter.client, report())).json()) as MapReportResponse
    for (const client of [plain.client, viewer.client]) {
      expect((await client.fetch('/api/staff/map/reports')).status).toBe(404)
      expect(
        (await client.fetch(`/api/staff/map/reports/${id}/done`, { method: 'POST' })).status,
      ).toBe(404)
      expect(
        (await client.fetch(`/api/staff/map/reports/${id}/reopen`, { method: 'POST' })).status,
      ).toBe(404)
    }
    expect((await stored(id))!.status).toBe('open')
    expect((await new Client().fetch('/api/staff/map/reports')).status).toBe(401)
    expect(
      (await staff.client.fetch('/api/staff/map/reports/999999999/done', { method: 'POST' }))
        .status,
    ).toBe(404)
  })
})

describe('deleting users clears their map reports', () => {
  it('on a user deleting themselves, with or without an account shown', async () => {
    const user = await signUp()
    const { account } = await user.client.json<AccountCreatedResponse>('/api/accounts', {
      method: 'POST',
      json: { name: 'Main' },
    })
    const withAccount = (await (
      await send(user.client, report({ accountId: account.id }))
    ).json()) as MapReportResponse
    const without = (await (await send(user.client, report())).json()) as MapReportResponse
    const bystander = await signUp()
    const kept = (await (await send(bystander.client, report())).json()) as MapReportResponse
    const gone = await user.client.fetch('/api/auth/account', {
      method: 'DELETE',
      json: { username: user.username },
    })
    expect(gone.status).toBe(204)
    expect(await stored(withAccount.id)).toBeNull()
    expect(await stored(without.id)).toBeNull()
    expect(await stored(kept.id)).not.toBeNull()
  })

  it('on an account delete, the reports made on its map', async () => {
    const user = await signUp()
    const { account } = await user.client.json<AccountCreatedResponse>('/api/accounts', {
      method: 'POST',
      json: { name: 'Main' },
    })
    const onIt = (await (
      await send(user.client, report({ accountId: account.id }))
    ).json()) as MapReportResponse
    const without = (await (await send(user.client, report())).json()) as MapReportResponse
    expect(
      (await user.client.fetch(`/api/accounts/${account.id}`, { method: 'DELETE' })).status,
    ).toBe(204)
    expect(await stored(onIt.id)).toBeNull()
    expect(await stored(without.id)).not.toBeNull()
  })

  it('in the nightly sweep, the reports of users gdt no longer has', async () => {
    const user = await signUp()
    const kept = (await (await send(user.client, report())).json()) as MapReportResponse
    const ghost = 9_400_001
    await env.MAP_DB.prepare(
      `INSERT INTO map_reports (created_at, user_id, scene, point_id, source, kind, x, z, reason)
       VALUES (1, ?1, 3, 7, 'marker', 'm1', 0, 0, 'other')`,
    )
      .bind(ghost)
      .run()
    expect(await sweepReportOrphans(env.DB, env.MAP_DB, { from: ghost })).toBe(1)
    const left = await env.MAP_DB.prepare(
      'SELECT count(*) AS n FROM map_reports WHERE user_id = ?1',
    )
      .bind(ghost)
      .first<{ n: number }>()
    expect(left!.n).toBe(0)
    expect(await stored(kept.id)).not.toBeNull()
    // The maintenance run calls it too.
    await env.MAP_DB.prepare(
      `INSERT INTO map_reports (created_at, user_id, scene, point_id, source, kind, x, z, reason)
       VALUES (1, ?1, 3, 7, 'marker', 'm1', 0, 0, 'other')`,
    )
      .bind(ghost + 1)
      .run()
    const result = await runMaintenance(env.DB, Date.now(), { map: env.MAP_DB })
    expect(result.mapError).toBeUndefined()
    const after = await env.MAP_DB.prepare(
      'SELECT count(*) AS n FROM map_reports WHERE user_id = ?1',
    )
      .bind(ghost + 1)
      .first<{ n: number }>()
    expect(after!.n).toBe(0)
  })
})
