import type { AccountCreatedResponse, Good } from '@gdt/shared'
import { env } from 'cloudflare:test'
import { describe, expect, it } from 'vitest'
import { ORIGIN, irminsulForm, sampleGood, signUp, withEnv } from './client'

// The chests' merge can neither fail nor change an upload (the review of
// 2026-11-30): it runs after the answer, on its own. A refused write and a
// missing table stand in for anything that goes wrong in it. Made-up chests
// and the placeholder UID only. The table is dropped by this file's last test.

const T = 1_796_000_000_000
const MIN = 60_000
const direct = withEnv({})

async function setup() {
  const { client } = await signUp()
  const { account, importKey } = await client.json<AccountCreatedResponse>('/api/accounts', {
    method: 'POST',
    json: { name: 'Main', uid: '812345678', server: 'ASIA' },
  })
  return { account, importKey }
}

/** An upload by import key, waiting for the work after its answer. */
async function send(key: string, good: unknown, at: number, transport = direct) {
  const response = await transport(`${ORIGIN}/api/genshin-accounts-public/import-by-key`, {
    method: 'POST',
    headers: { 'x-import-key': key },
    body: irminsulForm(good, at),
  })
  const body = (await response.json()) as Record<string, unknown>
  // What two uploads that differ only by their chests must share.
  return {
    code: response.status,
    status: body.status,
    storedSize: body.storedSize,
    contentKey: body.contentKey,
    keys: Object.keys(body).sort(),
  }
}

const seen = (group: number, config: number) => [3, group, config, 2, 1, 2, 3, 0, 70210011]
// No artifacts: their catalog ids are the site's own sequence, which the
// content key follows, so two accounts would differ whatever the upload.
const plain = (over: Partial<Good> = {}) => ({
  ...sampleGood({ artifacts: [], ...over }),
  gi_off: [],
})
const chesty = (chests: unknown, over: Partial<Good> = {}) => ({
  ...plain(over),
  gi_chests: chests,
})

async function snapshots(id: number): Promise<number> {
  return (await env.DB.prepare('SELECT count(*) AS n FROM snapshots WHERE account_id = ?1')
    .bind(id)
    .first<{ n: number }>())!.n
}

/** The same four uploads with and without chests: created, seen again, re-upload, created. */
async function sideBySide(transport = direct) {
  const a = await setup()
  const b = await setup()
  const answers: [unknown, unknown][] = []
  const steps: [Partial<Good>, number][] = [
    [{}, T],
    [{}, T + MIN],
    [{}, T + MIN],
    [{ materials: { Mora: 999 } }, T + 2 * MIN],
  ]
  for (const [i, [over, at]] of steps.entries()) {
    answers.push([
      await send(a.importKey, plain(over), at, transport),
      await send(b.importKey, chesty({ seen: [seen(133_004_001, i + 1)] }, over), at, transport),
    ])
  }
  return { a, b, answers }
}

describe('a chest merge that goes wrong', () => {
  it('leaves uploads as they are when every write to the store is refused', async () => {
    await env.MAP_DB.prepare(
      "CREATE TRIGGER zz_refuse_insert BEFORE INSERT ON map_chests BEGIN SELECT RAISE(ABORT, 'refused'); END",
    ).run()
    await env.MAP_DB.prepare(
      "CREATE TRIGGER zz_refuse_update BEFORE UPDATE ON map_chests BEGIN SELECT RAISE(ABORT, 'refused'); END",
    ).run()
    try {
      const { a, b, answers } = await sideBySide()
      for (const [without, withChests] of answers) expect(withChests).toEqual(without)
      expect(answers.map(([x]) => (x as { status: string }).status)).toEqual([
        'created',
        'unchanged',
        'unchanged',
        'created',
      ])
      expect(await snapshots(b.account.id)).toBe(await snapshots(a.account.id))
      expect(await snapshots(b.account.id)).toBe(2)
    } finally {
      await env.MAP_DB.prepare('DROP TRIGGER zz_refuse_insert').run()
      await env.MAP_DB.prepare('DROP TRIGGER zz_refuse_update').run()
    }
  })

  it('leaves uploads as they are on a site without gdt-map, and merges nothing', async () => {
    const { a, b, answers } = await sideBySide(withEnv({ MAP_DB: undefined }))
    for (const [without, withChests] of answers) expect(withChests).toEqual(without)
    expect(await snapshots(b.account.id)).toBe(await snapshots(a.account.id))
    expect(await snapshots(b.account.id)).toBe(2)
    const stored = await env.MAP_DB.prepare(
      'SELECT count(*) AS n FROM map_chests WHERE account_id = ?1',
    )
      .bind(b.account.id)
      .first<{ n: number }>()
    expect(stored!.n).toBe(0)
  })

  it('leaves uploads as they are without the table at all', async () => {
    await env.MAP_DB.prepare('DROP TABLE map_chests').run()
    const { a, b, answers } = await sideBySide()
    for (const [without, withChests] of answers) expect(withChests).toEqual(without)
    expect(await snapshots(b.account.id)).toBe(await snapshots(a.account.id))
    expect(await snapshots(b.account.id)).toBe(2)
  })
})
