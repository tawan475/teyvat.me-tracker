import { MAX_MAP_HIDE_FOUND, MAX_MAP_KINDS, MAX_MAP_TRACK } from '@gdt/shared/settings'
import {
  USER_SETTINGS_DEFAULTS,
  deepMerge,
  userSettingsPatch,
  type MeResponse,
  type UserSettings,
  type UserSettingsPatch,
} from '@gdt/shared'
import { env } from 'cloudflare:test'
import { describe, expect, it } from 'vitest'
import { nullPaths, patchUserSettingsStatement } from '../services/me'
import { signUp } from './client'

/**
 * PATCH /api/me/settings merges in the UPDATE itself (issue 12 follow-up):
 * two tabs saving different keys never lose one, and a null is stored as a
 * null whatever the key's default is.
 */

const GRAPHS = [{ figure: 'artifacts', from: 'zero', to: 'bag', delta: true }] as const
const MAP_VIEW = { map: 'chasm', kinds: ['statue', 'waypoint'], hideFound: true }

/** The row as stored (no defaults laid under it). */
async function stored(userId: number): Promise<Record<string, unknown>> {
  const row = await env.DB.prepare('SELECT settings FROM users WHERE id = ?1')
    .bind(userId)
    .first<{ settings: string }>()
  return JSON.parse(row!.settings) as Record<string, unknown>
}

/** What a reader makes of the stored row: the defaults with it laid over. */
const read = (row: Record<string, unknown>) =>
  deepMerge(USER_SETTINGS_DEFAULTS, row) as unknown as Record<string, unknown>

describe('the nulls of a settings patch', () => {
  it('are named by path, objects walked, lists and absent keys left alone', () => {
    expect(nullPaths({})).toEqual([])
    expect(nullPaths({ theme: 'dark', tabBar: ['overview'] })).toEqual([])
    expect(nullPaths({ progressionGraphs: null, theme: 'dark' })).toEqual(['$.progressionGraphs'])
    expect(nullPaths({ a: { b: null, c: { d: null, e: 1 } }, f: null, g: undefined })).toEqual([
      '$.a.b',
      '$.a.c.d',
      '$.f',
    ])
    // A list is a value: it replaces the stored one whole, nulls and all.
    expect(nullPaths({ list: [null, { x: null }] })).toEqual([])
  })

  it('refuse a key that is no plain name (the schema sends none)', () => {
    expect(() => nullPaths({ 'a.b': null })).toThrow(/settings key/)
    expect(() => nullPaths({ 'a"]': 1 })).toThrow(/settings key/)
    expect(() => nullPaths({ ok: { $: null } })).toThrow(/settings key/)
  })
})

describe('PATCH /api/me/settings', () => {
  it('keeps the keys another save wrote meanwhile', async () => {
    const { client, me } = await signUp()
    const patch = (json: UserSettingsPatch) =>
      client.fetch('/api/me/settings', { method: 'PATCH', json })
    // Several tabs, each saving its own key, none waiting for another.
    const answers = await Promise.all([
      patch({ theme: 'dark' }),
      patch({ language: 'ja' }),
      patch({ tabBar: ['wishes', 'overview'] }),
      patch({ progressionGraphs: [...GRAPHS] }),
      patch({ use24Hour: true }),
      patch({ mapView: MAP_VIEW }),
      patch({ mapMarkersSeen: 2 }),
      patch({ mapShare: false }),
    ])
    expect(answers.map((r) => r.status)).toEqual([200, 200, 200, 200, 200, 200, 200, 200])
    const expected: UserSettings = {
      theme: 'dark',
      use24Hour: true,
      language: 'ja',
      tabBar: ['wishes', 'overview'],
      progressionGraphs: [...GRAPHS],
      mapView: MAP_VIEW,
      mapMarkersSeen: 2,
      mapShare: false,
    }
    expect((await client.json<MeResponse>('/api/auth/me')).settings).toEqual(expected)
    expect(await stored(me.id)).toEqual(expected)
  })

  it('writes only the keys sent, over the row as stored at that moment', async () => {
    const { client, me } = await signUp()
    // Two saves in one batch: the second sees the first's key, whatever either tab had read.
    await env.DB.batch([
      patchUserSettingsStatement(env.DB, me.id, { theme: 'light' }),
      patchUserSettingsStatement(env.DB, me.id, { language: 'th' }),
    ])
    expect(await stored(me.id)).toEqual({ theme: 'light', language: 'th' })
    // The answer is the row as written, with the other tab's key in it.
    const answer = await client.json<MeResponse>('/api/me/settings', {
      method: 'PATCH',
      json: { use24Hour: true },
    })
    expect(answer.settings).toMatchObject({ theme: 'light', language: 'th', use24Hour: true })
    expect(answer.id).toBe(me.id)
    // A key a newer build stored is kept by a save from this one.
    await env.DB.prepare(
      `UPDATE users SET settings = json_set(settings, '$.later', json('{"a":1}')) WHERE id = ?1`,
    )
      .bind(me.id)
      .run()
    await client.json('/api/me/settings', { method: 'PATCH', json: { theme: 'dark' } })
    expect(await stored(me.id)).toEqual({
      theme: 'dark',
      language: 'th',
      use24Hour: true,
      later: { a: 1 },
    })
  })

  it('replaces a list whole and answers an empty save with the settings as they are', async () => {
    const { client, me } = await signUp()
    const patch = (json: UserSettingsPatch) =>
      client.json<MeResponse>('/api/me/settings', { method: 'PATCH', json })
    await patch({ tabBar: ['wishes', 'overview', 'planner'], progressionGraphs: [...GRAPHS] })
    const { settings } = await patch({ tabBar: ['planner'] })
    expect(settings.tabBar).toEqual(['planner'])
    expect(settings.progressionGraphs).toEqual(GRAPHS)
    expect((await patch({})).settings).toEqual(settings)
    expect(await stored(me.id)).toEqual({ tabBar: ['planner'], progressionGraphs: [...GRAPHS] })
  })

  it('stores a null as a null: every setting that can be null reads back as null', async () => {
    const { client, me } = await signUp()
    const nullable = Object.keys(userSettingsPatch.shape).filter(
      (key) => userSettingsPatch.safeParse({ [key]: null }).success,
    )
    // The Overview's graphs today; a later nullable setting joins this check by itself.
    expect(nullable).toContain('progressionGraphs')
    await client.json('/api/me/settings', {
      method: 'PATCH',
      json: { progressionGraphs: [...GRAPHS], theme: 'dark' },
    })
    for (const key of nullable) {
      const answer = await client.json<MeResponse>('/api/me/settings', {
        method: 'PATCH',
        json: { [key]: null },
      })
      expect((answer.settings as unknown as Record<string, unknown>)[key]).toBeNull()
      const row = await stored(me.id)
      expect(row).toHaveProperty(key, null)
      expect(read(row)[key]).toBeNull()
    }
    // The other keys stay, and a value saved after the null replaces it.
    expect(await stored(me.id)).toMatchObject({ theme: 'dark' })
    const again = await client.json<MeResponse>('/api/me/settings', {
      method: 'PATCH',
      json: { progressionGraphs: [...GRAPHS] },
    })
    expect(again.settings.progressionGraphs).toEqual(GRAPHS)
  })

  it('keeps a null apart from the default where the default is not null', async () => {
    const { me } = await signUp()
    // No user setting is like this today (the schema lets only the graphs be
    // null, whose default is null); the write is checked on keys whose
    // defaults are a string and a list. Removing the key, as a bare merge
    // patch does, would read back as the default.
    expect(USER_SETTINGS_DEFAULTS.theme).not.toBeNull()
    expect(USER_SETTINGS_DEFAULTS.tabBar).not.toBeNull()
    const save = (patch: object) =>
      patchUserSettingsStatement(env.DB, me.id, patch as UserSettingsPatch).run()
    await save({ theme: 'dark', tabBar: ['wishes'], language: 'ja' })
    await save({ theme: null, tabBar: null, use24Hour: true })
    const row = await stored(me.id)
    expect(row).toEqual({ theme: null, tabBar: null, language: 'ja', use24Hour: true })
    expect(read(row)).toMatchObject({ theme: null, tabBar: null, language: 'ja' })
    // A null where nothing was stored is stored too (not left to the default).
    await save({ progressionGraphs: null, later: { inner: null, kept: 1 } })
    expect(await stored(me.id)).toMatchObject({
      progressionGraphs: null,
      later: { inner: null, kept: 1 },
    })
  })

  it('refuses what it refused before, and heals a row that is not JSON', async () => {
    const { client, me } = await signUp()
    const patch = (json: unknown) => client.fetch('/api/me/settings', { method: 'PATCH', json })
    expect((await patch({ theme: 'blue' })).status).toBe(400)
    expect((await patch({ unknown: 1 })).status).toBe(400)
    expect((await patch({ theme: null })).status).toBe(400)
    expect(await stored(me.id)).toEqual({})
    await env.DB.prepare(`UPDATE users SET settings = 'not json' WHERE id = ?1`).bind(me.id).run()
    const saved = await patch({ theme: 'dark' })
    expect(saved.status).toBe(200)
    expect(await stored(me.id)).toEqual({ theme: 'dark' })
  })

  it('answers 401 when the user is gone', async () => {
    const { client, me } = await signUp()
    await env.DB.prepare('DELETE FROM users WHERE id = ?1').bind(me.id).run()
    const answer = await client.fetch('/api/me/settings', {
      method: 'PATCH',
      json: { theme: 'dark' },
    })
    expect(answer.status).toBe(401)
  })
})

describe('the map view setting', () => {
  it('takes a map id, kinds and Hide found, or null', () => {
    expect(userSettingsPatch.safeParse({ mapView: MAP_VIEW }).success).toBe(true)
    expect(userSettingsPatch.safeParse({ mapView: { ...MAP_VIEW, kinds: [] } }).success).toBe(true)
    expect(userSettingsPatch.safeParse({ mapView: null }).success).toBe(true)
  })

  it('refuses anything else', () => {
    const bad = [
      { ...MAP_VIEW, map: 'Teyvat' },
      { ...MAP_VIEW, map: '' },
      { ...MAP_VIEW, kinds: ['waypoint', 'waypoint'] },
      { ...MAP_VIEW, kinds: ['not a kind'] },
      { ...MAP_VIEW, kinds: Array.from({ length: MAX_MAP_KINDS + 1 }, (_, i) => `m${i + 1}`) },
      { ...MAP_VIEW, v: 1.5 },
      { ...MAP_VIEW, v: '2' },
      { ...MAP_VIEW, hideFound: 'yes' },
      { ...MAP_VIEW, extra: 1 },
      { map: 'teyvat' },
    ]
    for (const mapView of bad) expect(userSettingsPatch.safeParse({ mapView }).success).toBe(false)
  })

  it('takes marker kinds (m<id>) up to MAX_MAP_KINDS and the optional format v', () => {
    const kinds = Array.from({ length: MAX_MAP_KINDS }, (_, i) => `m${i + 1}`)
    expect(userSettingsPatch.safeParse({ mapView: { ...MAP_VIEW, kinds } }).success).toBe(true)
    expect(userSettingsPatch.safeParse({ mapView: { ...MAP_VIEW, v: 2 } }).success).toBe(true)
  })

  it('takes the upgrade flag mapMarkersSeen beside the view, a whole number', () => {
    expect(userSettingsPatch.safeParse({ mapMarkersSeen: 2 }).success).toBe(true)
    expect(userSettingsPatch.safeParse({ mapView: MAP_VIEW, mapMarkersSeen: 2 }).success).toBe(true)
    for (const bad of [-1, 1.5, '2', null, 1001]) {
      expect(userSettingsPatch.safeParse({ mapMarkersSeen: bad }).success).toBe(false)
    }
    expect(USER_SETTINGS_DEFAULTS.mapMarkersSeen).toBe(0)
  })

  it('takes the map share switch as a boolean, on by default', () => {
    expect(userSettingsPatch.safeParse({ mapShare: false }).success).toBe(true)
    for (const bad of [0, 1, 'false', null]) {
      expect(userSettingsPatch.safeParse({ mapShare: bad }).success).toBe(false)
    }
    expect(USER_SETTINGS_DEFAULTS.mapShare).toBe(true)
  })

  it('takes an optional region filter of area ids (R1)', () => {
    const ok = [[], [3], [9, 3, 7], Array.from({ length: 500 }, (_, i) => i + 1)]
    for (const areas of ok) {
      expect(userSettingsPatch.safeParse({ mapView: { ...MAP_VIEW, areas } }).success).toBe(true)
    }
    const bad = [[3, 3], [0], [-1], [1.5], ['3'], 'x', Array.from({ length: 501 }, (_, i) => i + 1)]
    for (const areas of bad) {
      expect(userSettingsPatch.safeParse({ mapView: { ...MAP_VIEW, areas } }).success).toBe(false)
    }
  })

  it('takes an optional per-category Hide found list beside the flag', () => {
    const ok = [
      [],
      ['chests'],
      ['teleports', 'chests', 'aNewerGroup'],
      Array.from({ length: MAX_MAP_HIDE_FOUND }, (_, i) => `g${i}`),
    ]
    for (const hideFoundIn of ok) {
      expect(userSettingsPatch.safeParse({ mapView: { ...MAP_VIEW, hideFoundIn } }).success).toBe(
        true,
      )
    }
    const bad = [
      ['chests', 'chests'],
      ['Chests'],
      ['not a group'],
      [''],
      [7],
      'chests',
      Array.from({ length: MAX_MAP_HIDE_FOUND + 1 }, (_, i) => `g${i}`),
    ]
    for (const hideFoundIn of bad) {
      expect(userSettingsPatch.safeParse({ mapView: { ...MAP_VIEW, hideFoundIn } }).success).toBe(
        false,
      )
    }
  })

  it('takes an optional Track left list beside Hide found’s (T18)', () => {
    const ok = [
      [],
      ['chests'],
      ['teleports', 'chests', 'aNewerGroup'],
      Array.from({ length: MAX_MAP_TRACK }, (_, i) => `g${i}`),
    ]
    for (const trackIn of ok) {
      expect(userSettingsPatch.safeParse({ mapView: { ...MAP_VIEW, trackIn } }).success).toBe(true)
    }
    const bad = [
      ['chests', 'chests'],
      ['Chests'],
      ['not a group'],
      [''],
      [7],
      'chests',
      Array.from({ length: MAX_MAP_TRACK + 1 }, (_, i) => `g${i}`),
    ]
    for (const trackIn of bad) {
      expect(userSettingsPatch.safeParse({ mapView: { ...MAP_VIEW, trackIn } }).success).toBe(false)
    }
  })
})
