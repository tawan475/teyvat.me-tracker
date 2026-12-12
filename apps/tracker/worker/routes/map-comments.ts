/**
 * Comments on map points (docs/plans/interactive-map.md, "Comments on every
 * point"; rules in @gdt/shared map-comments.ts). Everyone reads, signed out
 * too. Posting, voting and reporting need a real player whose account is a
 * week old: a user with a capture, an import or a wish history, not
 * suspended and not barred by staff. One comment per user per point, plain
 * text; a comment reported by three such users is hidden until staff look.
 * Staff with `map.comments` delete any comment, restore a hidden one and bar
 * a user; each of those is audited.
 */

import {
  MAP_COMMENT_LIMITS,
  STAFF_COMMENT_FILTERS,
  STAFF_PAGE_SIZE,
  cleanCommentBody,
  sortComments,
  type MapCommentBar,
  type MapCommentResponse,
  type MapCommentsResponse,
  type StaffCommentFilter,
  type StaffMapCommentsResponse,
  isCommentPointId,
} from '@gdt/shared'
import { Hono, type Context } from 'hono'
import { z } from 'zod'
import type { AppEnv } from '../env'
import {
  ApiError,
  clientIp,
  idParam,
  isUniqueViolation,
  notFound,
  parseJson,
  rateLimit,
} from '../lib/http'
import { readAccessSession, requireActiveSession, requireUser } from '../lib/session'
import { auditStatement } from '../services/audit'
import {
  assertOutranks,
  can,
  loadStanding,
  roleFromRow,
  standingOf,
  userRolesStatement,
  type Standing,
} from '../services/roles'

const DAY_MS = 86_400_000
/** Rows read for one point before sorting; the answer holds `perPoint` of them. */
const READ_ROWS = 500

const bodyInput = z.object({ body: z.string().max(4000) })
const voteInput = z.object({ value: z.union([z.literal(-1), z.literal(0), z.literal(1)]) })
const banInput = z.object({ blocked: z.boolean() })

interface Reader {
  userId: number
  username: string
  bar: MapCommentBar | null
  opensAt: number | null
  left: number
  standing: Standing
  staff: boolean
}

function readerStatement(d1: D1Database, userId: number, now: number): D1PreparedStatement {
  return d1
    .prepare(
      `SELECT u.username, u.created_at, u.suspended_at, u.comments_blocked_at,
              (EXISTS (SELECT 1 FROM snapshots AS s JOIN genshin_accounts AS a ON a.id = s.account_id
                        WHERE a.user_id = u.id)
               OR EXISTS (SELECT 1 FROM wish_histories AS w JOIN genshin_accounts AS a ON a.id = w.account_id
                           WHERE a.user_id = u.id)) AS player,
              (SELECT count(*) FROM map_comments AS m
                WHERE m.user_id = u.id AND m.created_at > ?2) AS today
         FROM users AS u WHERE u.id = ?1`,
    )
    .bind(userId, now - DAY_MS)
}

function readerOf(
  userId: number,
  row: Record<string, unknown> | undefined,
  roles: Record<string, unknown>[],
  now: number,
): Reader {
  if (!row) throw new ApiError(401, 'unauthenticated', 'Not signed in')
  const standing = standingOf(userId, roles.map(roleFromRow))
  const opens = Number(row.created_at) + MAP_COMMENT_LIMITS.accountAgeDays * DAY_MS
  const bar: MapCommentBar | null =
    row.suspended_at !== null || row.comments_blocked_at !== null
      ? 'blocked'
      : opens > now
        ? 'too_new'
        : Number(row.player) !== 1
          ? 'no_data'
          : null
  return {
    userId,
    username: String(row.username),
    bar,
    opensAt: bar === 'too_new' ? opens : null,
    left: Math.max(0, MAP_COMMENT_LIMITS.perDay - Number(row.today)),
    standing,
    staff: can(standing, 'map.comments'),
  }
}

async function loadReader(c: Context<AppEnv>): Promise<Reader> {
  const userId = c.get('userId')
  const now = Date.now()
  const [user, roles] = await c.env.DB.batch<Record<string, unknown>>([
    readerStatement(c.env.DB, userId, now),
    userRolesStatement(c.env.DB, userId),
  ])
  return readerOf(userId, user!.results[0], roles!.results, now)
}

/**
 * The reader as staff with `map.comments`, on a live session (a signed-out
 * device gets no further in its token's last minutes); a 404 for anyone else.
 */
async function loadStaff(c: Context<AppEnv>, what: string): Promise<Reader> {
  const reader = await loadReader(c)
  if (!reader.staff) throw notFound(what)
  let live = false
  await requireActiveSession(c, async () => {
    live = true
  })
  if (!live) throw notFound(what)
  return reader
}

const STAFF_WHERE: Record<StaffCommentFilter, string> = {
  hidden: 'm.hidden_at IS NOT NULL',
  reported: 'EXISTS (SELECT 1 FROM map_comment_reports AS r WHERE r.comment_id = m.id)',
  all: '1 = 1',
}
const STAFF_ORDER: Record<StaffCommentFilter, string> = {
  hidden: 'm.hidden_at DESC, m.id DESC',
  reported: 'reports DESC, m.created_at DESC, m.id DESC',
  all: 'm.created_at DESC, m.id DESC',
}

const BAR_MESSAGE: Record<MapCommentBar, string> = {
  signed_out: 'Sign in to comment',
  too_new: 'Comments open a week after sign-up',
  no_data: 'Comments need an account with a capture or an import',
  blocked: 'This account cannot comment',
}

/** The reader may post, vote and report, or a 403 `comments_<bar>`. */
function assertCan(reader: Reader): void {
  if (reader.bar) throw new ApiError(403, `comments_${reader.bar}`, BAR_MESSAGE[reader.bar])
}

/**
 * A point id: a marker or built-in point (up to 2^31-1), or a keyed pin's
 * (a Capture chest or an object pin, `keyPointId`, from 1.21.20).
 */
function pointParam(c: Context<AppEnv>): number {
  const id = idParam(c, 'point')
  if (!isCommentPointId(id)) throw notFound('Point')
  return id
}

function cleanBody(input: string): string {
  const body = cleanCommentBody(input)
  if (body === null) {
    throw new ApiError(
      400,
      'invalid_comment',
      `A comment is 1 to ${MAP_COMMENT_LIMITS.length} characters`,
    )
  }
  return body
}

function commentOf(row: Record<string, unknown>, userId: number | null): MapCommentResponse {
  const vote = Number(row.vote ?? 0)
  return {
    id: Number(row.id),
    user: String(row.username),
    body: String(row.body),
    createdAt: Number(row.created_at),
    editedAt: row.edited_at == null ? null : Number(row.edited_at),
    score: Number(row.score ?? 0),
    vote: vote > 0 ? 1 : vote < 0 ? -1 : 0,
    own: userId !== null && Number(row.user_id) === userId,
    hidden: row.hidden_at != null,
  }
}

const SELECT_COMMENT = `SELECT m.id, m.user_id, u.username, m.body, m.created_at, m.edited_at, m.hidden_at,
              (u.suspended_at IS NOT NULL OR u.comments_blocked_at IS NOT NULL) AS barred,
              COALESCE((SELECT sum(v.value) FROM map_comment_votes AS v WHERE v.comment_id = m.id), 0) AS score,
              COALESCE((SELECT v.value FROM map_comment_votes AS v
                         WHERE v.comment_id = m.id AND v.user_id = ?2), 0) AS vote
         FROM map_comments AS m JOIN users AS u ON u.id = m.user_id`

export const mapComments = new Hono<AppEnv>()

  /** A point's comments, Popular (the default) or New, for anyone. */
  .get('/points/:point/comments', async (c) => {
    const point = pointParam(c)
    const sort = c.req.query('sort') === 'new' ? 'new' : 'popular'
    await rateLimit(c.env.RL_60, `mapc-read:${clientIp(c)}`)
    const session = await readAccessSession(c)
    const now = Date.now()
    const list = c.env.DB.prepare(
      `${SELECT_COMMENT} WHERE m.point_id = ?1 ORDER BY m.created_at DESC LIMIT ${READ_ROWS}`,
    ).bind(point, session?.userId ?? 0)
    let reader: Reader | null = null
    let rows: Record<string, unknown>[]
    if (session) {
      const [found, user, roles] = await c.env.DB.batch<Record<string, unknown>>([
        list,
        readerStatement(c.env.DB, session.userId, now),
        userRolesStatement(c.env.DB, session.userId),
      ])
      rows = found!.results
      // A cookie for a user who is gone reads as signed out.
      if (user!.results[0]) reader = readerOf(session.userId, user!.results[0], roles!.results, now)
    } else {
      rows = (await list.all<Record<string, unknown>>()).results
    }
    const userId = reader?.userId ?? null
    const staff = reader?.staff ?? false
    // Hidden by reports, or written by a barred user: its writer and staff only.
    const seen = rows.filter(
      (row) =>
        staff ||
        Number(row.user_id) === userId ||
        (row.hidden_at == null && Number(row.barred) !== 1),
    )
    const comments = sortComments(
      seen.map((row) => commentOf(row, userId)),
      sort,
      now,
    )
    c.header('Cache-Control', 'no-store')
    return c.json<MapCommentsResponse>({
      comments: comments.slice(0, MAP_COMMENT_LIMITS.perPoint),
      total: comments.length,
      bar: reader ? reader.bar : 'signed_out',
      opensAt: reader?.opensAt ?? null,
      left: reader?.left ?? 0,
      staff,
    })
  })

  /** Posts the user's comment on a point (one each). */
  .post('/points/:point/comments', requireUser, async (c) => {
    const point = pointParam(c)
    await rateLimit(c.env.RL_6, `mapc-write:${c.get('userId')}`)
    const input = await parseJson(c, bodyInput)
    const reader = await loadReader(c)
    assertCan(reader)
    const body = cleanBody(input.body)
    if (reader.left <= 0) {
      throw new ApiError(
        429,
        'daily_comment_limit',
        `At most ${MAP_COMMENT_LIMITS.perDay} comments a day`,
      )
    }
    const now = Date.now()
    try {
      const row = await c.env.DB.prepare(
        `INSERT INTO map_comments (point_id, user_id, body, created_at) VALUES (?1, ?2, ?3, ?4)
         RETURNING id`,
      )
        .bind(point, reader.userId, body, now)
        .first<{ id: number }>()
      return c.json<MapCommentResponse>(
        {
          id: Number(row!.id),
          user: reader.username,
          body,
          createdAt: now,
          editedAt: null,
          score: 0,
          vote: 0,
          own: true,
          hidden: false,
        },
        201,
      )
    } catch (error) {
      if (isUniqueViolation(error, 'map_comments')) {
        throw new ApiError(409, 'already_commented', 'You already commented on this point')
      }
      throw error
    }
  })

  /** Rewrites the user's own comment. */
  .patch('/comments/:id', requireUser, async (c) => {
    const id = idParam(c, 'id')
    await rateLimit(c.env.RL_6, `mapc-write:${c.get('userId')}`)
    const input = await parseJson(c, bodyInput)
    const reader = await loadReader(c)
    assertCan(reader)
    const body = cleanBody(input.body)
    const row = await c.env.DB.prepare(
      `UPDATE map_comments SET body = ?3, edited_at = ?4 WHERE id = ?1 AND user_id = ?2
       RETURNING id`,
    )
      .bind(id, reader.userId, body, Date.now())
      .first()
    if (!row) throw notFound('Comment')
    const fresh = await c.env.DB.prepare(`${SELECT_COMMENT} WHERE m.id = ?1`)
      .bind(id, reader.userId)
      .first<Record<string, unknown>>()
    if (!fresh) throw notFound('Comment')
    return c.json<MapCommentResponse>(commentOf(fresh, reader.userId))
  })

  /** Deletes the user's own comment, or any comment for staff with `map.comments`. */
  .delete('/comments/:id', requireUser, async (c) => {
    const id = idParam(c, 'id')
    const userId = c.get('userId')
    const own = await c.env.DB.prepare(
      'DELETE FROM map_comments WHERE id = ?1 AND user_id = ?2 RETURNING id',
    )
      .bind(id, userId)
      .first()
    if (own) return c.body(null, 204)
    const reader = await loadStaff(c, 'Comment')
    const target = await c.env.DB.prepare(
      `SELECT m.user_id, m.point_id, m.body, u.username
         FROM map_comments AS m JOIN users AS u ON u.id = m.user_id WHERE m.id = ?1`,
    )
      .bind(id)
      .first<Record<string, unknown>>()
    if (!target) throw notFound('Comment')
    await c.env.DB.batch([
      auditStatement(
        c.env.DB,
        { userId, username: reader.username },
        {
          action: 'map.comment_delete',
          target: { id: Number(target.user_id), label: String(target.username) },
          detail: { comment: id, point: Number(target.point_id), body: String(target.body) },
        },
      ),
      c.env.DB.prepare('DELETE FROM map_comments WHERE id = ?1').bind(id),
    ])
    return c.body(null, 204)
  })

  /** The user's vote on someone else's comment: 1, -1, or 0 to take it back. */
  .put('/comments/:id/vote', requireUser, async (c) => {
    const id = idParam(c, 'id')
    const userId = c.get('userId')
    await rateLimit(c.env.RL_60, `mapc-vote:${userId}`)
    const { value } = await parseJson(c, voteInput)
    const reader = await loadReader(c)
    assertCan(reader)
    const write =
      value === 0
        ? c.env.DB.prepare(
            'DELETE FROM map_comment_votes WHERE comment_id = ?1 AND user_id = ?2',
          ).bind(id, userId)
        : c.env.DB.prepare(
            `INSERT INTO map_comment_votes (comment_id, user_id, value)
             SELECT ?1, ?2, ?3 WHERE EXISTS
               (SELECT 1 FROM map_comments WHERE id = ?1 AND user_id <> ?2)
             ON CONFLICT (comment_id, user_id) DO UPDATE SET value = excluded.value`,
          ).bind(id, userId, value)
    const [, after] = await c.env.DB.batch<Record<string, unknown>>([
      write,
      c.env.DB.prepare(
        `SELECT m.user_id,
                COALESCE((SELECT sum(v.value) FROM map_comment_votes AS v WHERE v.comment_id = m.id), 0) AS score,
                COALESCE((SELECT v.value FROM map_comment_votes AS v
                           WHERE v.comment_id = m.id AND v.user_id = ?2), 0) AS vote
           FROM map_comments AS m WHERE m.id = ?1`,
      ).bind(id, userId),
    ])
    const row = after!.results[0]
    if (!row) throw notFound('Comment')
    if (Number(row.user_id) === userId) {
      throw new ApiError(403, 'own_comment', "You can't vote on your own comment")
    }
    return c.json({ score: Number(row.score), vote: Number(row.vote) })
  })

  /** Reports someone else's comment; enough reports hide it until staff look. */
  .post('/comments/:id/report', requireUser, async (c) => {
    const id = idParam(c, 'id')
    const userId = c.get('userId')
    await rateLimit(c.env.RL_6, `mapc-report:${userId}`)
    const reader = await loadReader(c)
    assertCan(reader)
    const now = Date.now()
    const [, hidden, exists] = await c.env.DB.batch<Record<string, unknown>>([
      c.env.DB.prepare(
        `INSERT OR IGNORE INTO map_comment_reports (comment_id, user_id, created_at)
         SELECT ?1, ?2, ?3 WHERE EXISTS
           (SELECT 1 FROM map_comments WHERE id = ?1 AND user_id <> ?2)`,
      ).bind(id, userId, now),
      // A comment staff kept (cleared_at) is not hidden by reports again.
      c.env.DB.prepare(
        `UPDATE map_comments SET hidden_at = ?2
          WHERE id = ?1 AND hidden_at IS NULL AND cleared_at IS NULL
            AND (SELECT count(*) FROM map_comment_reports WHERE comment_id = ?1) >= ?3
        RETURNING id`,
      ).bind(id, now, MAP_COMMENT_LIMITS.reportsToHide),
      c.env.DB.prepare('SELECT user_id FROM map_comments WHERE id = ?1').bind(id),
    ])
    const row = exists!.results[0]
    if (!row) throw notFound('Comment')
    if (Number(row.user_id) === userId) {
      throw new ApiError(403, 'own_comment', "You can't report your own comment")
    }
    return c.json({ hidden: hidden!.results.length > 0 })
  })

  /** Staff: shows a hidden comment again and drops its reports. */
  .post('/comments/:id/restore', requireUser, async (c) => {
    const id = idParam(c, 'id')
    const reader = await loadStaff(c, 'Comment')
    const target = await c.env.DB.prepare(
      `SELECT m.user_id, m.point_id, u.username
         FROM map_comments AS m JOIN users AS u ON u.id = m.user_id WHERE m.id = ?1`,
    )
      .bind(id)
      .first<Record<string, unknown>>()
    if (!target) throw notFound('Comment')
    const now = Date.now()
    await c.env.DB.batch([
      auditStatement(
        c.env.DB,
        { userId: reader.userId, username: reader.username },
        {
          action: 'map.comment_restore',
          target: { id: Number(target.user_id), label: String(target.username) },
          detail: { comment: id, point: Number(target.point_id) },
        },
        now,
      ),
      c.env.DB.prepare(
        'UPDATE map_comments SET hidden_at = NULL, cleared_at = ?2 WHERE id = ?1',
      ).bind(id, now),
      c.env.DB.prepare('DELETE FROM map_comment_reports WHERE comment_id = ?1').bind(id),
    ])
    return c.body(null, 204)
  })

  /** Staff: bars a user from comments (theirs are no longer shown), or lifts it. */
  .put('/comment-bans/:user', requireUser, async (c) => {
    const target = idParam(c, 'user')
    const { blocked } = await parseJson(c, banInput)
    const reader = await loadStaff(c, 'User')
    const [user, standing] = await Promise.all([
      c.env.DB.prepare('SELECT username FROM users WHERE id = ?1')
        .bind(target)
        .first<{ username: string }>(),
      loadStanding(c.env.DB, target),
    ])
    if (!user) throw notFound('User')
    assertOutranks(reader.standing, standing)
    const now = Date.now()
    await c.env.DB.batch([
      auditStatement(
        c.env.DB,
        { userId: reader.userId, username: reader.username },
        {
          action: blocked ? 'map.comment_ban' : 'map.comment_unban',
          target: { id: target, label: user.username },
        },
        now,
      ),
      c.env.DB.prepare('UPDATE users SET comments_blocked_at = ?2 WHERE id = ?1').bind(
        target,
        blocked ? now : null,
      ),
    ])
    return c.json({ blocked })
  })

  /** Staff: comments hidden by reports (the default), reported, or all, a page at a time. */
  .get('/staff/comments', requireUser, async (c) => {
    await loadStaff(c, 'Page')
    const asked = c.req.query('filter')
    const filter = (STAFF_COMMENT_FILTERS as readonly string[]).includes(asked ?? '')
      ? (asked as StaffCommentFilter)
      : 'hidden'
    const number = Number(c.req.query('page'))
    const page = Number.isSafeInteger(number) && number > 0 ? number : 1
    const [rows, count] = await c.env.DB.batch<Record<string, unknown>>([
      c.env.DB.prepare(
        `SELECT m.id, m.point_id, m.user_id, u.username, u.comments_blocked_at, m.body,
                m.created_at, m.hidden_at,
                (SELECT count(*) FROM map_comment_reports AS r WHERE r.comment_id = m.id) AS reports,
                COALESCE((SELECT sum(v.value) FROM map_comment_votes AS v WHERE v.comment_id = m.id), 0) AS score
           FROM map_comments AS m JOIN users AS u ON u.id = m.user_id
          WHERE ${STAFF_WHERE[filter]}
          ORDER BY ${STAFF_ORDER[filter]} LIMIT ?1 OFFSET ?2`,
      ).bind(STAFF_PAGE_SIZE, (page - 1) * STAFF_PAGE_SIZE),
      c.env.DB.prepare(`SELECT count(*) AS n FROM map_comments AS m WHERE ${STAFF_WHERE[filter]}`),
    ])
    c.header('Cache-Control', 'no-store')
    return c.json<StaffMapCommentsResponse>({
      rows: rows!.results.map((row) => ({
        id: Number(row.id),
        pointId: Number(row.point_id),
        user: {
          id: Number(row.user_id),
          username: String(row.username),
          blocked: row.comments_blocked_at != null,
        },
        body: String(row.body),
        createdAt: Number(row.created_at),
        hiddenAt: row.hidden_at == null ? null : Number(row.hidden_at),
        reports: Number(row.reports),
        score: Number(row.score),
      })),
      total: Number(count!.results[0]?.n ?? 0),
      page,
      pageSize: STAFF_PAGE_SIZE,
    })
  })
