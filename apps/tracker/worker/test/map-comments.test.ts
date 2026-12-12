import {
  MAP_COMMENT_LIMITS,
  type AccountCreatedResponse,
  type MapCommentResponse,
  type MapCommentsResponse,
  type StaffMapCommentsResponse,
  keyPointId,
} from '@gdt/shared'
import { env } from 'cloudflare:test'
import { describe, expect, it } from 'vitest'
import { Client, signUp } from './client'

/** Comments on map points (worker/routes/map-comments.ts). */

const DAY_MS = 86_400_000
let points = 300_000

const point = () => ++points

/** A user who may comment: signed up over a week ago, with a wish history. */
async function player() {
  const user = await signUp()
  await env.DB.prepare('UPDATE users SET created_at = ?2 WHERE id = ?1')
    .bind(user.me.id, Date.now() - 8 * DAY_MS)
    .run()
  const account = await user.client.json<AccountCreatedResponse>('/api/accounts', {
    method: 'POST',
    json: { name: 'Main', uid: '812345678', server: 'ASIA' },
  })
  await env.DB.prepare(
    'INSERT INTO wish_histories (account_id, timezone, version, updated_at) VALUES (?1, 8, 1, ?2)',
  )
    .bind(account.account.id, Date.now())
    .run()
  return user
}

const read = (client: Client, id: number, sort = '') =>
  client.json<MapCommentsResponse>(`/api/map/points/${id}/comments${sort}`)

const post = (client: Client, id: number, body: string) =>
  client.fetch(`/api/map/points/${id}/comments`, { method: 'POST', json: { body } })

async function posted(client: Client, id: number, body: string): Promise<MapCommentResponse> {
  const response = await post(client, id, body)
  expect(response.status).toBe(201)
  return response.json()
}

const vote = (client: Client, id: number, value: number) =>
  client.fetch(`/api/map/comments/${id}/vote`, { method: 'PUT', json: { value } })

const report = (client: Client, id: number) =>
  client.fetch(`/api/map/comments/${id}/report`, { method: 'POST' })

const code = async (response: Response) =>
  ((await response.json()) as { error: { code: string } }).error.code

async function staff() {
  const user = await signUp()
  await env.DB.prepare(
    `INSERT INTO roles (name, color, position, permissions, created_at)
     SELECT 'Comments', '#64748b', (SELECT min(position) - 1 FROM roles), ?1, ?2
     WHERE NOT EXISTS (SELECT 1 FROM roles WHERE name = 'Comments')`,
  )
    .bind(JSON.stringify(['staff.view', 'map.comments']), Date.now())
    .run()
  await env.DB.prepare(
    `INSERT INTO user_roles (user_id, role_id, assigned_at)
     SELECT ?1, id, ?2 FROM roles WHERE name = 'Comments'`,
  )
    .bind(user.me.id, Date.now())
    .run()
  return user
}

describe('map comments', () => {
  it('is read signed out, and says the reader must sign in', async () => {
    const id = point()
    const writer = await player()
    await posted(writer.client, id, 'Glide from the east ledge.')
    const list = await read(new Client(), id)
    expect(list.comments.map((c) => c.body)).toEqual(['Glide from the east ledge.'])
    expect(list.comments[0]).toMatchObject({ user: writer.username, own: false, vote: 0, score: 0 })
    expect(list).toMatchObject({ bar: 'signed_out', staff: false, total: 1 })
    expect((await post(new Client(), id, 'Hi')).status).toBe(401)
  })

  it('lets only a week-old user with game data post', async () => {
    const id = point()
    const fresh = await signUp()
    const young = await read(fresh.client, id)
    expect(young.bar).toBe('too_new')
    expect(young.opensAt).toBeGreaterThan(Date.now() + 6 * DAY_MS)
    const refused = await post(fresh.client, id, 'Hello')
    expect(refused.status).toBe(403)
    expect(await code(refused)).toBe('comments_too_new')

    await env.DB.prepare('UPDATE users SET created_at = ?2 WHERE id = ?1')
      .bind(fresh.me.id, Date.now() - 8 * DAY_MS)
      .run()
    expect((await read(fresh.client, id)).bar).toBe('no_data')
    expect(await code(await post(fresh.client, id, 'Hello'))).toBe('comments_no_data')

    const ok = await player()
    expect(await read(ok.client, id)).toMatchObject({ bar: null, left: MAP_COMMENT_LIMITS.perDay })
    const mine = await posted(ok.client, id, '  First line  \r\n\r\n\r\n\r\nSecond line  ')
    expect(mine.body).toBe('First line\n\nSecond line')
    expect(mine.own).toBe(true)
  })

  it('takes one comment per user per point, of 1 to 500 characters', async () => {
    const id = point()
    const user = await player()
    expect(await code(await post(user.client, id, '   '))).toBe('invalid_comment')
    expect(await code(await post(user.client, id, 'x'.repeat(501)))).toBe('invalid_comment')
    const first = await posted(user.client, id, 'x'.repeat(500))
    const again = await post(user.client, id, 'Another')
    expect(again.status).toBe(409)
    expect(await code(again)).toBe('already_commented')

    const edited = await user.client.json<MapCommentResponse>(`/api/map/comments/${first.id}`, {
      method: 'PATCH',
      json: { body: 'Shorter' },
    })
    expect(edited.body).toBe('Shorter')
    expect(edited.editedAt).not.toBeNull()

    const other = await player()
    const notMine = await other.client.fetch(`/api/map/comments/${first.id}`, {
      method: 'PATCH',
      json: { body: 'Taken over' },
    })
    expect(notMine.status).toBe(404)
    expect(
      (await other.client.fetch(`/api/map/comments/${first.id}`, { method: 'DELETE' })).status,
    ).toBe(404)
    expect(
      (await user.client.fetch(`/api/map/comments/${first.id}`, { method: 'DELETE' })).status,
    ).toBe(204)
    expect((await read(user.client, id)).comments).toEqual([])
    await posted(user.client, id, 'After deleting, one more is fine')
  })

  it('stops at the daily limit', async () => {
    const user = await player()
    const now = Date.now()
    await env.DB.batch(
      Array.from({ length: MAP_COMMENT_LIMITS.perDay }, (_, i) =>
        env.DB.prepare(
          'INSERT INTO map_comments (point_id, user_id, body, created_at) VALUES (?1, ?2, ?3, ?4)',
        ).bind(point(), user.me.id, 'Earlier today', now - i * 1000),
      ),
    )
    const id = point()
    expect((await read(user.client, id)).left).toBe(0)
    const refused = await post(user.client, id, 'One too many')
    expect(refused.status).toBe(429)
    expect(await code(refused)).toBe('daily_comment_limit')
  })

  it('counts votes, never on your own comment, and orders by them', async () => {
    const id = point()
    const [a, b, c] = [await player(), await player(), await player()]
    const old = await posted(a.client, id, 'Old and useful')
    const newer = await posted(b.client, id, 'Newer')
    // The old one was written three weeks ago: its head start is gone.
    await env.DB.prepare('UPDATE map_comments SET created_at = ?2 WHERE id = ?1')
      .bind(old.id, Date.now() - 21 * DAY_MS)
      .run()

    expect((await read(c.client, id)).comments.map((x) => x.id)).toEqual([newer.id, old.id])
    expect(await code(await vote(a.client, old.id, 1))).toBe('own_comment')
    expect(await (await vote(b.client, old.id, 1)).json()).toEqual({ score: 1, vote: 1 })
    expect(await (await vote(c.client, old.id, 1)).json()).toEqual({ score: 2, vote: 1 })
    expect(await (await vote(c.client, old.id, 1)).json()).toEqual({ score: 2, vote: 1 })
    for (const voter of [await player(), await player(), await player()]) {
      await vote(voter.client, old.id, 1)
    }
    const popular = await read(c.client, id)
    expect(popular.comments.map((x) => x.id)).toEqual([old.id, newer.id])
    expect(popular.comments[0]).toMatchObject({ score: 5, vote: 1 })
    expect((await read(c.client, id, '?sort=new')).comments.map((x) => x.id)).toEqual([
      newer.id,
      old.id,
    ])

    expect(await (await vote(c.client, old.id, -1)).json()).toEqual({ score: 3, vote: -1 })
    expect(await (await vote(c.client, old.id, 0)).json()).toEqual({ score: 4, vote: 0 })
    expect((await vote(c.client, old.id, 2)).status).toBe(400)
    expect((await vote(c.client, 999_999_999, 1)).status).toBe(404)
    const fresh = await signUp()
    expect(await code(await vote(fresh.client, old.id, 1))).toBe('comments_too_new')
  })

  it('hides a comment after three reports until staff restore it', async () => {
    const id = point()
    const writer = await player()
    const comment = await posted(writer.client, id, 'Join my server for free gems')
    expect(await code(await report(writer.client, comment.id))).toBe('own_comment')
    const reporters = [await player(), await player(), await player()]
    expect(await (await report(reporters[0]!.client, comment.id)).json()).toEqual({ hidden: false })
    // The same user reporting twice counts once.
    expect(await (await report(reporters[0]!.client, comment.id)).json()).toEqual({ hidden: false })
    expect(await (await report(reporters[1]!.client, comment.id)).json()).toEqual({ hidden: false })
    expect(await (await report(reporters[2]!.client, comment.id)).json()).toEqual({ hidden: true })

    expect((await read(reporters[0]!.client, id)).comments).toEqual([])
    expect((await read(new Client(), id)).total).toBe(0)
    // Its writer still sees it, marked.
    expect((await read(writer.client, id)).comments[0]).toMatchObject({ hidden: true, own: true })

    const mod = await staff()
    const seen = await read(mod.client, id)
    expect(seen.staff).toBe(true)
    expect(seen.comments[0]).toMatchObject({ id: comment.id, hidden: true })
    expect(
      (
        await reporters[0]!.client.fetch(`/api/map/comments/${comment.id}/restore`, {
          method: 'POST',
        })
      ).status,
    ).toBe(404)
    expect(
      (await mod.client.fetch(`/api/map/comments/${comment.id}/restore`, { method: 'POST' }))
        .status,
    ).toBe(204)
    expect((await read(new Client(), id)).total).toBe(1)

    // Kept by staff: reports no longer hide it.
    for (const reporter of reporters) await report(reporter.client, comment.id)
    expect((await read(new Client(), id)).total).toBe(1)

    expect(
      (await mod.client.fetch(`/api/map/comments/${comment.id}`, { method: 'DELETE' })).status,
    ).toBe(204)
    expect((await read(new Client(), id)).total).toBe(0)
    const audit = await env.DB.prepare(
      `SELECT action FROM admin_audit WHERE actor_user_id = ?1 ORDER BY id`,
    )
      .bind(mod.me.id)
      .all<{ action: string }>()
    expect(audit.results.map((row) => row.action)).toEqual([
      'map.comment_restore',
      'map.comment_delete',
    ])
  })

  it('lets staff bar a user: their comments go, and they cannot write', async () => {
    const id = point()
    const writer = await player()
    await posted(writer.client, id, 'Spam')
    const mod = await staff()
    const bar = (client: Client, blocked: boolean) =>
      client.fetch(`/api/map/comment-bans/${writer.me.id}`, { method: 'PUT', json: { blocked } })
    expect((await bar(writer.client, true)).status).toBe(404)
    expect((await bar(mod.client, true)).status).toBe(200)
    expect((await read(new Client(), id)).total).toBe(0)
    expect((await read(writer.client, id)).bar).toBe('blocked')
    expect(await code(await post(writer.client, point(), 'More'))).toBe('comments_blocked')
    expect((await bar(mod.client, false)).status).toBe(200)
    expect((await read(new Client(), id)).total).toBe(1)
  })

  it('drops comments, votes and reports with their user', async () => {
    const id = point()
    const [writer, voter] = [await player(), await player()]
    const comment = await posted(writer.client, id, 'Soon gone')
    await vote(voter.client, comment.id, 1)
    await report(voter.client, comment.id)
    await env.DB.prepare('DELETE FROM users WHERE id = ?1').bind(writer.me.id).run()
    const left = await env.DB.prepare(
      `SELECT (SELECT count(*) FROM map_comments WHERE id = ?1) +
              (SELECT count(*) FROM map_comment_votes WHERE comment_id = ?1) +
              (SELECT count(*) FROM map_comment_reports WHERE comment_id = ?1) AS n`,
    )
      .bind(comment.id)
      .first<{ n: number }>()
    expect(left!.n).toBe(0)
  })
})

describe('map comments: the staff list', () => {
  it('lists hidden, reported or all comments for staff only', async () => {
    const id = point()
    const [writer, other] = [await player(), await player()]
    const flagged = await posted(writer.client, id, 'Reported three times')
    const plain = await posted(other.client, id, 'A plain comment')
    for (const reporter of [await player(), await player(), await player()]) {
      await report(reporter.client, flagged.id)
    }
    const mod = await staff()
    const list = (filter: string) =>
      mod.client.json<StaffMapCommentsResponse>(`/api/map/staff/comments?filter=${filter}`)

    const hidden = await list('hidden')
    const row = hidden.rows.find((r) => r.id === flagged.id)!
    expect(row).toMatchObject({
      pointId: id,
      body: 'Reported three times',
      reports: 3,
      user: { id: writer.me.id, username: writer.username, blocked: false },
    })
    expect(row.hiddenAt).not.toBeNull()
    expect(hidden.rows.some((r) => r.id === plain.id)).toBe(false)
    expect((await list('reported')).rows.some((r) => r.id === flagged.id)).toBe(true)
    const all = await list('all')
    expect(all.rows.some((r) => r.id === plain.id)).toBe(true)
    expect(all.total).toBeGreaterThanOrEqual(2)
    expect(all.pageSize).toBeGreaterThan(0)

    expect((await writer.client.fetch('/api/map/staff/comments')).status).toBe(404)
    expect((await new Client().fetch('/api/map/staff/comments')).status).toBe(401)
  })

  it('refuses staff actions from a device that was signed out', async () => {
    const mod = await staff()
    await env.DB.prepare('UPDATE user_sessions SET revoked_at = ?2 WHERE user_id = ?1')
      .bind(mod.me.id, Date.now())
      .run()
    expect((await mod.client.fetch('/api/map/staff/comments')).status).toBe(401)
  })
})

describe('comments on keyed pins (1.21.20)', () => {
  it('take a Capture chest or an object pin by its key id, and refuse ids that are neither', async () => {
    const chest = keyPointId('chest', 133_002_011, 7)!
    const object = keyPointId('object', 133_002_011, 7)!
    const writer = await player()
    await posted(writer.client, chest, 'Behind the waterfall.')
    await posted(writer.client, object, 'Light the far torch first.')
    expect((await read(writer.client, chest)).comments.map((c) => c.body)).toEqual([
      'Behind the waterfall.',
    ])
    expect((await read(writer.client, object)).comments.map((c) => c.body)).toEqual([
      'Light the far torch first.',
    ])
    // Past 2^31 and not a keyed pin's id (config 0, or past the object range): not found.
    for (const bad of [0x80000000, 1e15 + 133_002_011 * 1e6, 3e15 + 1, 9_007_199_254_740_993]) {
      expect((await writer.client.fetch(`/api/map/points/${bad}/comments`)).status).toBe(404)
    }
  })
})
