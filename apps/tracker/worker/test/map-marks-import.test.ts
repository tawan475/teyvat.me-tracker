import {
  MAP_MARK_LIMITS,
  decodeMarks,
  encodeMarks,
  fromBase64,
  type AccountCreatedResponse,
  type MapMarksImportResponse,
  type MapMarksResponse,
} from '@gdt/shared'
import { env } from 'cloudflare:test'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { Client, signUp } from './client'
import { LOOKUP_SQL, importMapMarks } from '../services/map-marks-import'

/** A player's own marks from HoYoLAB's map, translated by `map_import_ids` (gdt-map). */

const DIAG = 'test-diag-key-test-diag-key-test-diag-key'

async function createAccount(client: Client) {
  return (
    await client.json<AccountCreatedResponse>('/api/accounts', {
      method: 'POST',
      json: { name: 'Main', uid: '812345678', server: 'ASIA' },
    })
  ).account
}

const path = (id: number) => `/api/accounts/${id}/map-marks/import`

function post(client: Client, id: number, body: unknown, headers: HeadersInit = {}) {
  return client.fetch(path(id), { method: 'POST', json: body, headers })
}

/** A synthetic translation table: HoYoLAB (map, point) → our n, scene. */
async function seed(rows: [map: number, point: number, n: number, scene: number][]) {
  await env.MAP_DB.prepare('DELETE FROM map_import_ids').run()
  for (const [map, point, n, scene] of rows) {
    await env.MAP_DB.prepare(
      "INSERT INTO map_import_ids (source, map, point, n, scene) VALUES ('h', ?1, ?2, ?3, ?4)",
    )
      .bind(map, point, n, scene)
      .run()
  }
}

async function marksOf(client: Client, id: number, scene: number): Promise<number[]> {
  const { scenes } = await client.json<MapMarksResponse>(`/api/accounts/${id}/map-marks`)
  const row = scenes[String(scene)]
  return row ? decodeMarks(fromBase64(row.marks)!)! : []
}

async function errorCode(response: Response): Promise<string> {
  return ((await response.json()) as { error: { code: string } }).error.code
}

const TABLE: [number, number, number, number][] = [
  [2, 7770001, 10, 3],
  [2, 7770002, 11, 3],
  [2, 7770003, 12, 3],
  [7, 7770004, 20, 5],
]

afterEach(() => vi.restoreAllMocks())

describe('map marks import', () => {
  it('translates the pairs and merges them per scene like the PATCH', async () => {
    await seed(TABLE)
    const { client } = await signUp()
    const account = await createAccount(client)
    await client.fetch(`/api/accounts/${account.id}/map-marks`, {
      method: 'PATCH',
      json: { scene: 3, add: [11, 99] },
    })
    const answer = await client.json<MapMarksImportResponse>(path(account.id), {
      method: 'POST',
      json: {
        source: 'h',
        points: [
          [2, 7770001],
          [2, 7770002],
          [2, 7770002],
          [7, 7770004],
          [2, 8880000],
          [9, 7770001],
        ],
      },
    })
    expect(answer).toEqual({ matched: 3, unknown: 2, alreadyMarked: 1, scenes: { '3': 1, '5': 1 } })
    expect(await marksOf(client, account.id, 3)).toEqual([10, 11, 99])
    expect(await marksOf(client, account.id, 5)).toEqual([20])

    // Again: nothing more to add.
    const again = await client.json<MapMarksImportResponse>(path(account.id), {
      method: 'POST',
      json: { source: 'h', points: [[2, 7770001]] },
    })
    expect(again).toEqual({ matched: 1, unknown: 0, alreadyMarked: 1, scenes: { '3': 0 } })
  })

  it('answers 503 on a site whose table is empty', async () => {
    await seed([])
    const { client } = await signUp()
    const account = await createAccount(client)
    const refused = await post(client, account.id, { source: 'h', points: [[2, 1]] })
    expect(refused.status).toBe(503)
    expect(await errorCode(refused)).toBe('import_unavailable')
  })

  it('checks the body: source, ids, the pair limit and the size', async () => {
    await seed(TABLE)
    const { client } = await signUp()
    const account = await createAccount(client)
    for (const body of [
      { source: 'x', points: [[2, 1]] },
      { source: 'h', points: [] },
      { source: 'h', points: [[0, 1]] },
      { source: 'h', points: [[2, 1.5]] },
      { source: 'h', points: [[2, 1, 3]] },
      { source: 'h', points: [[10_000, 1]] },
      { source: 'h', points: Array.from({ length: 20_001 }, (_, i) => [2, i + 1]) },
    ]) {
      const refused = await post(client, account.id, body)
      expect(refused.status, JSON.stringify(body).slice(0, 60)).toBe(400)
    }
    const big = await client.fetch(path(account.id), {
      method: 'POST',
      body: JSON.stringify({ source: 'h', points: [], pad: 'x'.repeat(600 * 1024) }),
      headers: { 'content-type': 'application/json' },
    })
    expect(big.status).toBe(413)
    // 20,000 pairs pass.
    const most = await post(client, account.id, {
      source: 'h',
      points: Array.from({ length: 20_000 }, (_, i) => [40, 2_000_000_000 + i]),
    })
    expect(most.status).toBe(200)
    expect(await most.json()).toEqual({ matched: 0, unknown: 20_000, alreadyMarked: 0, scenes: {} })
  })

  it('keeps to the per-scene limit', async () => {
    await seed(TABLE)
    const { client } = await signUp()
    const account = await createAccount(client)
    const full = Array.from({ length: MAP_MARK_LIMITS.perScene }, (_, i) => i + 1000)
    await env.MAP_DB.prepare(
      'INSERT INTO map_marks (account_id, scene, data, count, updated_at) VALUES (?1, 3, ?2, ?3, 1)',
    )
      .bind(account.id, encodeMarks(full), full.length)
      .run()
    const over = await post(client, account.id, { source: 'h', points: [[2, 7770001]] })
    expect(over.status).toBe(422)
    expect(await errorCode(over)).toBe('too_many_marks')
  })

  it('writes nothing when one scene would pass the limit', async () => {
    await seed(TABLE)
    const { client } = await signUp()
    const account = await createAccount(client)
    const full = Array.from({ length: MAP_MARK_LIMITS.perScene }, (_, i) => i + 1000)
    await env.MAP_DB.prepare(
      'INSERT INTO map_marks (account_id, scene, data, count, updated_at) VALUES (?1, 5, ?2, ?3, 1)',
    )
      .bind(account.id, encodeMarks(full), full.length)
      .run()
    const over = await post(client, account.id, {
      source: 'h',
      points: [
        [2, 7770001],
        [7, 7770004],
      ],
    })
    expect(over.status).toBe(422)
    // Scene 3 comes first and would have been written: it is not.
    expect(await marksOf(client, account.id, 3)).toEqual([])
  })

  it('counts a marker two points share once as already marked', async () => {
    await seed([...TABLE, [2, 7770005, 10, 3]])
    const { client } = await signUp()
    const account = await createAccount(client)
    await client.fetch(`/api/accounts/${account.id}/map-marks`, {
      method: 'PATCH',
      json: { scene: 3, add: [10] },
    })
    const answer = await client.json<MapMarksImportResponse>(path(account.id), {
      method: 'POST',
      json: {
        source: 'h',
        points: [
          [2, 7770001],
          [2, 7770005],
          [2, 7770002],
        ],
      },
    })
    expect(answer).toEqual({ matched: 3, unknown: 0, alreadyMarked: 1, scenes: { '3': 1 } })
  })

  it('merges a scene again when another change won its swap, else lists it as failed', async () => {
    await seed([...TABLE, [7, 7770006, 21, 5]])
    const { client } = await signUp()
    const account = await createAccount(client)
    for (const [scene, n] of [
      [3, 99],
      [5, 500],
    ] as const) {
      await client.fetch(`/api/accounts/${account.id}/map-marks`, {
        method: 'PATCH',
        json: { scene, add: [n] },
      })
    }
    let extra = 600
    /** Another tab marks one more on scene 5 just before each of the next `times` writes. */
    const racing = (times: number): D1Database => {
      let batches = 0
      return {
        prepare: (sql: string) => env.MAP_DB.prepare(sql),
        batch: async (statements: D1PreparedStatement[]) => {
          if (++batches > 1 && times-- > 0) {
            const row = await env.MAP_DB.prepare(
              'SELECT data FROM map_marks WHERE account_id = ?1 AND scene = 5',
            )
              .bind(account.id)
              .first<{ data: ArrayBuffer }>()
            const next = [...decodeMarks(new Uint8Array(row!.data))!, extra++]
            await env.MAP_DB.prepare(
              'UPDATE map_marks SET data = ?2, count = ?3 WHERE account_id = ?1 AND scene = 5',
            )
              .bind(account.id, encodeMarks(next), next.length)
              .run()
          }
          return env.MAP_DB.batch(statements)
        },
      } as unknown as D1Database
    }
    const points = [
      [2, 7770001],
      [7, 7770004],
    ] as const

    // Lost once: merged again, nothing failed.
    const once = await importMapMarks(racing(1), env.DB, account.id, 'h', points)
    expect(once.answer).toEqual({
      matched: 2,
      unknown: 0,
      alreadyMarked: 0,
      scenes: { '3': 1, '5': 1 },
    })
    expect(once.listeners).toBeDefined()
    expect(await marksOf(client, account.id, 5)).toEqual([20, 500, 600])

    // Lost every time on scene 5: scene 3 saved, scene 5 listed as failed, still 200.
    const always = await importMapMarks(racing(Infinity), env.DB, account.id, 'h', [
      [2, 7770002],
      [7, 7770006],
      [7, 9990000],
    ])
    expect(always.answer.failed).toEqual([5])
    expect(always.answer.scenes).toEqual({ '3': 1 })
    expect(always.listeners).toBeDefined()
    expect(await marksOf(client, account.id, 3)).toEqual([10, 11, 99])
    expect(await marksOf(client, account.id, 5)).not.toContain(21)
  })

  it('allows about six imports a minute per user', async () => {
    await seed(TABLE)
    const { client } = await signUp()
    const account = await createAccount(client)
    const statuses: number[] = []
    // Fourteen in a row: even when a slow run crosses the limiter's minute
    // once, at least two are refused, and the first is always let through.
    for (let i = 0; i < 14; i++) {
      statuses.push(
        (await post(client, account.id, { source: 'h', points: [[2, 7770001]] })).status,
      )
    }
    expect(statuses[0]).toBe(200)
    expect(statuses.filter((s) => s === 429).length).toBeGreaterThanOrEqual(2)
    expect(statuses.filter((s) => s === 200).length).toBeLessThanOrEqual(12)
  })

  it('lets the pairs drive the lookup: one key search each, never a table scan', async () => {
    const plan = await env.MAP_DB.prepare('EXPLAIN QUERY PLAN ' + LOOKUP_SQL)
      .bind('h', '[]')
      .all<{ detail: string }>()
    const details = plan.results.map((row) => row.detail)
    expect(details).toHaveLength(2)
    expect(details[0]).toMatch(/^SCAN j( |$)/)
    expect(details[1]).toBe('SEARCH i USING PRIMARY KEY (source=? AND map=? AND point=?)')
  })

  it('reads about one row per pair on a large table', { timeout: 180_000 }, async () => {
    // 50,000 synthetic rows: map 2, points 100000.., numbers 1.., scene 3.
    await env.MAP_DB.prepare('DELETE FROM map_import_ids').run()
    const inserts: D1PreparedStatement[] = []
    for (let i = 0; i < 50_000; i += 500) {
      const rows: string[] = []
      for (let k = i; k < i + 500; k++) rows.push(`('h', 2, ${100_000 + k}, ${k + 1}, 3)`)
      inserts.push(
        env.MAP_DB.prepare(
          `INSERT INTO map_import_ids (source, map, point, n, scene) VALUES ${rows.join(',')}`,
        ),
      )
    }
    for (let i = 0; i < inserts.length; i += 25) await env.MAP_DB.batch(inserts.slice(i, i + 25))
    const { client } = await signUp()
    const account = await createAccount(client)
    const pairs = 4_000
    const started = Date.now()
    const response = await post(
      client,
      account.id,
      // Half of the pairs are in the table.
      { source: 'h', points: Array.from({ length: pairs }, (_, i) => [2, 100_000 + i * 25]) },
      { 'x-diag-key': DIAG },
    )
    const took = Date.now() - started
    expect(response.status).toBe(200)
    const answer = (await response.json()) as MapMarksImportResponse
    expect(answer).toMatchObject({ matched: 2_000, unknown: 2_000, scenes: { '3': 2_000 } })
    const read = Number(/rows-read=(\d+)/.exec(response.headers.get('x-gdt-d1') ?? '')?.[1])
    expect(read).toBeLessThanOrEqual(2 * pairs + 50)
    expect(took).toBeLessThan(10_000)
  })

  it('looks up in one round trip, then the PATCH merge per scene', async () => {
    await seed(TABLE)
    const { client } = await signUp()
    const account = await createAccount(client)
    const response = await post(
      client,
      account.id,
      {
        source: 'h',
        points: [
          [2, 7770001],
          [7, 7770004],
          ...Array.from({ length: 9_000 }, (_, i) => [34, i + 1]),
        ],
      },
      { 'x-diag-key': DIAG },
    )
    expect(response.status).toBe(200)
    // On gdt-map: the lookup batch (three chunks + the table check), one read
    // of every touched scene, one write batch; beside the write, the listener
    // read on gdt. Four calls, three round trips' time (three before the split).
    expect(response.headers.get('x-gdt-d1')).toMatch(/round-trips=4;/)
    expect((await response.json()) as MapMarksImportResponse).toMatchObject({
      matched: 2,
      unknown: 9_000,
    })
  })

  it('stores nothing but the marks and logs no point id', async () => {
    await seed(TABLE)
    const { client } = await signUp()
    const account = await createAccount(client)
    const logged: string[] = []
    for (const method of ['log', 'info', 'warn', 'error', 'debug'] as const) {
      vi.spyOn(console, method).mockImplementation((...args: unknown[]) => {
        logged.push(args.map(String).join(' '))
      })
    }
    const before = await env.MAP_DB.prepare('SELECT count(*) AS n FROM map_import_ids').first<{
      n: number
    }>()
    await post(client, account.id, {
      source: 'h',
      points: [
        [2, 7770003],
        [2, 6660666],
      ],
    })
    await post(client, account.id, {
      source: 'h',
      points: [
        [2, 6660666],
        [2, 'x'],
      ],
    })
    expect(logged.filter((line) => /7770003|6660666/.test(line))).toEqual([])
    const after = await env.MAP_DB.prepare('SELECT count(*) AS n FROM map_import_ids').first<{
      n: number
    }>()
    expect(after!.n).toBe(before!.n)
    expect(await marksOf(client, account.id, 3)).toEqual([12])
  })

  it("is the owner's and editors' to run, nobody else's", async () => {
    await seed(TABLE)
    const owner = await signUp()
    const viewer = await signUp()
    const editor = await signUp()
    const stranger = await signUp()
    const account = await createAccount(owner.client)
    for (const [member, role] of [
      [viewer, 'viewer'],
      [editor, 'editor'],
    ] as const) {
      await owner.client.fetch(`/api/accounts/${account.id}/members`, {
        method: 'POST',
        json: { username: member.username, role },
      })
      await member.client.fetch(`/api/invitations/${account.id}/accept`, { method: 'POST' })
    }
    const body = { source: 'h', points: [[2, 7770001]] }
    expect((await post(owner.client, account.id, body)).status).toBe(200)
    expect((await post(editor.client, account.id, body)).status).toBe(200)
    expect((await post(viewer.client, account.id, body)).status).toBe(403)
    expect((await post(stranger.client, account.id, body)).status).toBe(404)
    expect((await post(new Client(), account.id, body)).status).toBe(401)
  })
})
