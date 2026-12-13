/**
 * Reports on map points (`@gdt/shared` map-reports.ts): the Report button on
 * every point card. A signed-in user who is not suspended or barred from
 * comments sends one reason, an optional note and what their card showed;
 * a second report of the same point by the same user within 24 hours
 * replaces their open one. Stored in `gdt-map` (`map_reports`), never read
 * back by players. Staff with `map.comments` list them, mark them done and
 * reopen them, each change audited (`staffMapReports`, mounted under
 * /api/staff/map/reports by routes/staff.ts).
 */

import {
  MAP_REPORT_LIMITS,
  STAFF_PAGE_SIZE,
  STAFF_REPORT_FILTERS,
  cleanReportNote,
  mapReportPost,
  type MapReportContext,
  type MapReportReason,
  type MapReportResponse,
  type MapReportSource,
  type MapReportStatus,
  type StaffMapReport,
  type StaffMapReportsResponse,
  type StaffReportFilter,
} from '@gdt/shared'
import { Hono, type Context } from 'hono'
import type { AppEnv } from '../env'
import { ApiError, idParam, notFound, parseJson, rateLimit } from '../lib/http'
import { requireUser } from '../lib/session'
import { need } from '../lib/staff'
import { auditStatement } from '../services/audit'
import { onMapDb, requireMapDb } from '../services/map-db'

/** The open report of this user and point made in the last 24 hours (replaced by a new one). */
const RECENT_OPEN = `SELECT id FROM map_reports
  WHERE user_id = ?1 AND scene = ?2 AND point_id = ?3 AND status = 'open' AND created_at > ?4`

export const mapReports = new Hono<AppEnv>()
  /** Sends a report on a point; replaces the user's open one on it from the last 24 hours. */
  .post('/reports', requireUser, async (c) => {
    const userId = c.get('userId')
    await rateLimit(c.env.RL_6, `mapr-write:${userId}`)
    const input = await parseJson(c, mapReportPost)
    const note = cleanReportNote(input.note)
    if ([...note].length > MAP_REPORT_LIMITS.note) {
      throw new ApiError(
        400,
        'invalid_report',
        `A note is at most ${MAP_REPORT_LIMITS.note} characters`,
      )
    }
    const map = requireMapDb(c.env)
    // The reporter, and whether they may see the account the map showed (owner or member).
    const [user, account] = await c.env.DB.batch<Record<string, unknown>>([
      c.env.DB.prepare('SELECT suspended_at, comments_blocked_at FROM users WHERE id = ?1').bind(
        userId,
      ),
      c.env.DB.prepare(
        `SELECT a.id FROM genshin_accounts AS a
          WHERE a.id = ?1 AND (a.user_id = ?2 OR EXISTS
            (SELECT 1 FROM account_members AS m
              WHERE m.account_id = a.id AND m.user_id = ?2 AND m.accepted_at IS NOT NULL))`,
      ).bind(input.accountId ?? 0, userId),
    ])
    const row = user!.results[0]
    if (!row) throw new ApiError(401, 'unauthenticated', 'Not signed in')
    if (row.suspended_at !== null || row.comments_blocked_at !== null) {
      throw new ApiError(403, 'reports_blocked', 'This account cannot report map points')
    }
    // An account the user cannot see is not kept: the report stands without it.
    const accountId = account!.results.length > 0 ? input.accountId : null
    const now = Date.now()
    const since = now - MAP_REPORT_LIMITS.replaceMs
    const values = [
      now,
      accountId,
      input.source,
      input.kind,
      Math.round(input.x),
      Math.round(input.z),
      input.floor,
      input.reason,
      note,
      JSON.stringify(input.context),
    ] as const
    const [replaced, inserted] = await onMapDb(() =>
      map.batch<{ id: number }>([
        map
          .prepare(
            `UPDATE map_reports
                SET created_at = ?5, account_id = ?6, source = ?7, kind = ?8, x = ?9, z = ?10,
                    floor = ?11, reason = ?12, note = ?13, context = ?14
              WHERE id = (${RECENT_OPEN} ORDER BY id DESC LIMIT 1)
             RETURNING id`,
          )
          .bind(userId, input.scene, input.pointId, since, ...values),
        // In the same batch: nothing to replace (the update above moved created_at to now).
        map
          .prepare(
            `INSERT INTO map_reports (user_id, scene, point_id, created_at, account_id, source, kind,
                                      x, z, floor, reason, note, context)
             SELECT ?1, ?2, ?3, ?5, ?6, ?7, ?8, ?9, ?10, ?11, ?12, ?13, ?14
              WHERE NOT EXISTS (${RECENT_OPEN})
             RETURNING id`,
          )
          .bind(userId, input.scene, input.pointId, since, ...values),
      ]),
    )
    const old = replaced!.results[0]
    if (old) return c.json<MapReportResponse>({ id: Number(old.id), replaced: true })
    return c.json<MapReportResponse>({ id: Number(inserted!.results[0]!.id), replaced: false }, 201)
  })

const STAFF_WHERE: Record<StaffReportFilter, string> = {
  open: "status = 'open'",
  done: "status = 'done'",
  all: '1 = 1',
}

/** The context as stored, or {} when it does not read (never fails a list). */
function contextOf(raw: unknown): MapReportContext {
  try {
    const value: unknown = JSON.parse(String(raw))
    return value && typeof value === 'object' && !Array.isArray(value)
      ? (value as MapReportContext)
      : {}
  } catch {
    return {}
  }
}

/** Usernames of these users, from `gdt` (one read; a user who is gone is absent). */
async function usernames(c: Context<AppEnv>, ids: number[]): Promise<Map<number, string>> {
  if (ids.length === 0) return new Map()
  const { results } = await c.env.DB.prepare(
    'SELECT id, username FROM users WHERE id IN (SELECT value FROM json_each(?1))',
  )
    .bind(JSON.stringify([...new Set(ids)]))
    .all<{ id: number; username: string }>()
  return new Map(results.map((row) => [Number(row.id), String(row.username)]))
}

/** Marks a report done or open again, audited; answers its row as staff see it. */
async function setStatus(c: Context<AppEnv>, status: MapReportStatus) {
  const id = idParam(c, 'id')
  const map = requireMapDb(c.env)
  const staff = c.get('staff')
  const now = Date.now()
  const [changed, row] = await onMapDb(() =>
    map.batch<Record<string, unknown>>([
      map
        .prepare(
          `UPDATE map_reports SET status = ?2, done_by = ?3, done_at = ?4
            WHERE id = ?1 AND status <> ?2 RETURNING id`,
        )
        .bind(id, status, status === 'done' ? staff.userId : null, status === 'done' ? now : null),
      map.prepare('SELECT * FROM map_reports WHERE id = ?1').bind(id),
    ]),
  )
  const report = row!.results[0]
  if (!report) throw notFound('Report')
  const names = await usernames(c, [Number(report.user_id), Number(report.done_by ?? 0)])
  if (changed!.results.length > 0) {
    await auditStatement(
      c.env.DB,
      { userId: staff.userId, username: staff.username },
      {
        action: status === 'done' ? 'map.report_done' : 'map.report_reopen',
        target: {
          id: Number(report.user_id),
          label: names.get(Number(report.user_id)) ?? `#${Number(report.user_id)}`,
        },
        detail: {
          report: id,
          scene: Number(report.scene),
          point: Number(report.point_id),
          reason: String(report.reason),
        },
      },
      now,
    ).run()
  }
  return c.json<StaffMapReport>(reportOf(report, names))
}

function reportOf(row: Record<string, unknown>, names: Map<number, string>): StaffMapReport {
  const userId = Number(row.user_id)
  const doneBy = row.done_by == null ? null : Number(row.done_by)
  const user = names.get(userId)
  const doer = doneBy === null ? undefined : names.get(doneBy)
  return {
    id: Number(row.id),
    createdAt: Number(row.created_at),
    user: user === undefined ? null : { id: userId, username: user },
    accountId: row.account_id == null ? null : Number(row.account_id),
    scene: Number(row.scene),
    pointId: Number(row.point_id),
    source: String(row.source) as MapReportSource,
    kind: String(row.kind),
    x: Number(row.x),
    z: Number(row.z),
    floor: row.floor == null ? null : Number(row.floor),
    reason: String(row.reason) as MapReportReason,
    note: String(row.note ?? ''),
    context: contextOf(row.context),
    status: String(row.status) as MapReportStatus,
    doneBy: doneBy === null || doer === undefined ? null : { id: doneBy, username: doer },
    doneAt: row.done_at == null ? null : Number(row.done_at),
  }
}

/**
 * Staff (behind routes/staff.ts's live session + staff check): the reports,
 * open (the default), done or all with the open ones first, newest first, a
 * page at a time; Done and Reopen.
 */
export const staffMapReports = new Hono<AppEnv>()
  .use(need('map.comments'))

  .get('/', async (c) => {
    const asked = c.req.query('status')
    const filter = (STAFF_REPORT_FILTERS as readonly string[]).includes(asked ?? '')
      ? (asked as StaffReportFilter)
      : 'open'
    const number = Number(c.req.query('page'))
    const page = Number.isSafeInteger(number) && number > 0 ? number : 1
    const map = requireMapDb(c.env)
    const [rows, count] = await onMapDb(() =>
      map.batch<Record<string, unknown>>([
        map
          .prepare(
            `SELECT * FROM map_reports WHERE ${STAFF_WHERE[filter]}
              ORDER BY status = 'done', created_at DESC, id DESC LIMIT ?1 OFFSET ?2`,
          )
          .bind(STAFF_PAGE_SIZE, (page - 1) * STAFF_PAGE_SIZE),
        map.prepare(`SELECT count(*) AS n FROM map_reports WHERE ${STAFF_WHERE[filter]}`),
      ]),
    )
    const found = rows!.results
    const names = await usernames(
      c,
      found.flatMap((row) => [
        Number(row.user_id),
        ...(row.done_by == null ? [] : [Number(row.done_by)]),
      ]),
    )
    return c.json<StaffMapReportsResponse>({
      rows: found.map((row) => reportOf(row, names)),
      total: Number(count!.results[0]?.n ?? 0),
      page,
      pageSize: STAFF_PAGE_SIZE,
    })
  })

  .post('/:id/done', (c) => setStatus(c, 'done'))
  .post('/:id/reopen', (c) => setStatus(c, 'open'))
