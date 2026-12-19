import { env, SELF } from 'cloudflare:test'
import type {
  AccountCreatedResponse,
  AchievementMarksResponse,
  PlannerTargetsResponse,
} from '@gdt/shared'
import { describe, expect, it } from 'vitest'
import { MAX_ROWS } from '../routes/progress'
import { ACCOUNT_LIMIT } from '../services/accounts'
import { HISTORY_KEPT, historyStatements } from '../services/progress-history'
import { Client, ORIGIN, signUp, withEnv } from './client'

// What one signed-in user, or a visitor, can make the Worker store or read
// (the 2026-12-19 security review).

const create = (client: Client) =>
  client.json<AccountCreatedResponse>('/api/accounts', { method: 'POST', json: {} })

const code = async (response: Response) =>
  ((await response.json()) as { error?: { code?: string } }).error?.code

const need = (key: string, note = '') => ({ kind: 'item', key, target: { count: 1, note } })

describe('rows an account may have', () => {
  it('stores no new goal past the cap, still changes those there', async () => {
    const { client } = await signUp()
    const { account } = await create(client)
    await env.DB.prepare(
      `WITH RECURSIVE n(i) AS (SELECT 1 UNION ALL SELECT i + 1 FROM n WHERE i < ?2)
       INSERT INTO planner_targets (account_id, kind, key, owner, target, updated_at)
       SELECT ?1, 'item', 'Filler' || i, '', '{"count":1}', 0 FROM n`,
    )
      .bind(account.id, MAX_ROWS.planner_targets)
      .run()
    const { targets } = await client.json<PlannerTargetsResponse>(
      `/api/accounts/${account.id}/planner-targets`,
      {
        method: 'PATCH',
        json: {
          upsert: [need('OneMore'), { kind: 'item', key: 'Filler7', target: { count: 99 } }],
        },
      },
    )
    expect(targets).toHaveLength(MAX_ROWS.planner_targets)
    expect(targets.some((t) => t.key === 'OneMore')).toBe(false)
    expect(targets.find((t) => t.key === 'Filler7')?.target).toMatchObject({ count: 99 })
  })

  it('marks no more achievements past the cap', async () => {
    const { client } = await signUp()
    const { account } = await create(client)
    const mark = (from: number) =>
      client.json<AchievementMarksResponse>(`/api/accounts/${account.id}/achievement-marks`, {
        method: 'PATCH',
        json: { done: Array.from({ length: 5_000 }, (_, i) => from + i) },
      })
    for (let i = 0; i < MAX_ROWS.achievement_marks / 5_000; i++) await mark(1 + i * 5_000)
    expect((await mark(1_000_000)).done).toHaveLength(MAX_ROWS.achievement_marks)
  })

  it('keeps the newest versions of the history and every open one', async () => {
    const { client } = await signUp()
    const { account } = await create(client)
    await client.json(`/api/accounts/${account.id}/planner-targets`, {
      method: 'PATCH',
      json: { upsert: [need('Kept')] },
    })
    await env.DB.prepare(
      `WITH RECURSIVE n(i) AS (SELECT 1 UNION ALL SELECT i + 1 FROM n WHERE i < ?2)
       INSERT INTO progress_history (account_id, area, item, value, valid_from, valid_to)
       SELECT ?1, 'target', 'old' || i, '{}', i, i + 1 FROM n`,
    )
      .bind(account.id, HISTORY_KEPT.target + 50)
      .run()
    await env.DB.batch(historyStatements(env.DB, account.id, Date.now(), ['target']))
    const row = await env.DB.prepare(
      `SELECT count(*) AS n, sum(valid_to IS NULL) AS open, min(valid_from) AS oldest
       FROM progress_history WHERE account_id = ?1`,
    )
      .bind(account.id)
      .first<{ n: number; open: number; oldest: number }>()
    expect(row!.n).toBe(HISTORY_KEPT.target)
    expect(row!.open).toBe(1)
    // The open version counts among the newest, so 51 of the old ones went.
    expect(row!.oldest).toBe(52)
  })

  it('makes at most ACCOUNT_LIMIT accounts a user', async () => {
    const { client, me } = await signUp()
    await env.DB.prepare(
      `WITH RECURSIVE n(i) AS (SELECT 1 UNION ALL SELECT i + 1 FROM n WHERE i < ?2)
       INSERT INTO genshin_accounts (user_id, import_key_hash, settings, created_at)
       SELECT ?1, 'limit-test-' || ?1 || '-' || i, '{}', 0 FROM n`,
    )
      .bind(me.id, ACCOUNT_LIMIT)
      .run()
    const response = await client.fetch('/api/accounts', { method: 'POST', json: {} })
    expect(response.status).toBe(409)
    expect(await code(response)).toBe('account_limit')
  })

  it('refuses writes past the limiter, not reads', async () => {
    const { client: owner, me } = await signUp()
    const { account } = await create(owner)
    const asked: string[] = []
    const limited = withEnv({
      WRITE_LIMITER: {
        limit: async ({ key }: { key: string }) => {
          asked.push(key)
          return { success: false }
        },
      },
    })
    const client = new Client(limited)
    for (const name of ['gdt_at', '__Host-gdt_at']) {
      const value = owner.cookie(name)
      if (value) client.setCookie(name, value)
    }
    const path = `/api/accounts/${account.id}/achievement-marks`
    expect((await client.fetch(path)).status).toBe(200)
    expect(asked).toEqual([])
    const refused = await client.fetch(path, { method: 'PATCH', json: { done: [1] } })
    expect(refused.status).toBe(429)
    expect(asked).toEqual([`progress:${me.id}`])
  })
})

describe('request bodies', () => {
  /** A body without a Content-Length, as a chunked request has. */
  const chunked = (size: number) =>
    new ReadableStream<Uint8Array>({
      start(controller) {
        const part = new Uint8Array(64 * 1024).fill(32)
        for (let sent = 0; sent < size; sent += part.length) controller.enqueue(part)
        controller.close()
      },
    })

  it('refuses a JSON body over the limit, with or without its length', async () => {
    const { client } = await signUp()
    const { account } = await create(client)
    const path = `/api/accounts/${account.id}/achievement-marks`
    const whole = await client.fetch(path, { method: 'PATCH', body: ' '.repeat(1_100_000) })
    expect(whole.status).toBe(413)
    const stream = await client.fetch(path, {
      method: 'PATCH',
      body: chunked(1_200_000),
      duplex: 'half',
    } as RequestInit)
    expect(stream.status).toBe(413)
    expect(await code(stream)).toBe('too_large')
  })

  it('lists at most 20 problems', async () => {
    const { client } = await signUp()
    const { account } = await create(client)
    const response = await client.fetch(`/api/accounts/${account.id}/achievement-marks`, {
      method: 'PATCH',
      json: { done: Array.from({ length: 4_000 }, () => -1) },
    })
    expect(response.status).toBe(400)
    const { error } = (await response.json()) as { error: { issues: unknown[] } }
    expect(error.issues).toHaveLength(20)
  })
})

describe('sign-in from another site', () => {
  it.each(['/api/auth/register', '/api/auth/login', '/api/auth/logout'])(
    '%s needs the CSRF header and sets no cookie without it',
    async (path) => {
      const response = await SELF.fetch(ORIGIN + path, {
        method: 'POST',
        headers: { 'content-type': 'text/plain', origin: 'https://example.com' },
        body: JSON.stringify({ login: 'someone', password: 'correct horse battery staple' }),
      })
      expect(response.status).toBe(403)
      expect(await code(response)).toBe('csrf')
      expect(response.headers.getSetCookie()).toEqual([])
    },
  )
})
