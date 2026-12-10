import { describe, expect, it } from 'vitest'
import en from '@/i18n/locales/en'
import view from '@/views/PrivacyView.vue?raw'
import maintenance from '../../../worker/services/maintenance.ts?raw'
import { SESSION_KEEP_DAYS, TRASH_DAYS } from '../../../worker/services/maintenance'
import { REFRESH_TTL_S } from '../../../worker/lib/session'
import {
  GROUP_LABEL,
  groupCount,
  NOTE_TEXT,
  PRIVACY_GROUPS,
  PRIVACY_ROWS,
  visibleGroups,
} from '../privacy-page'
import { POOL_TYPE_MIN_OPENINGS, POOL_TYPE_MIN_PLAYERS } from '@gdt/shared/map-pool'

/** Every English message as `namespace.path` -> text. */
function flatten(value: unknown, prefix = '', out = new Map<string, string>()) {
  if (typeof value === 'string') out.set(prefix, value)
  else if (value && typeof value === 'object') {
    for (const [key, child] of Object.entries(value)) {
      flatten(child, prefix ? `${prefix}.${key}` : key, out)
    }
  }
  return out
}
const messages = flatten(en)
const text = (key: string) => {
  const value = messages.get(key)
  expect(value, key).toBeTypeOf('string')
  return value!
}

describe('the privacy table', () => {
  it('names only messages that exist', () => {
    const keys = [
      ...PRIVACY_ROWS.flatMap((row) => [
        row.name,
        row.what,
        row.keep.label,
        row.who,
        ...row.path,
        ...(row.or ?? []),
      ]),
      ...Object.values(GROUP_LABEL),
      ...Object.values(NOTE_TEXT).flatMap((note) => [note.label, note.title, note.body]),
    ]
    for (const key of keys) text(key)
  })

  it('names only messages that exist in the page itself', () => {
    const literal = [
      ...view.matchAll(/\$t\('([\w.]+)'\)/g),
      ...view.matchAll(/\bt\('([\w.]+)'\)/g),
      ...view.matchAll(/keypath="([\w.]+)"/g),
    ].map((m) => m[1]!)
    expect(literal.length).toBeGreaterThan(10)
    for (const key of literal) text(key)
  })

  it('has the rows the design shows, in its groups', () => {
    expect(PRIVACY_ROWS).toHaveLength(13)
    expect(groupCount('all')).toBe(13)
    expect(PRIVACY_GROUPS.map((group) => groupCount(group))).toEqual([8, 3, 1, 1])
    expect(new Set(PRIVACY_ROWS.map((row) => row.key)).size).toBe(PRIVACY_ROWS.length)
  })

  it('keeps the chosen group (and its heading) alone under a filter', () => {
    expect(visibleGroups('signIn')).toEqual([
      { group: 'signIn', rows: PRIVACY_ROWS.filter((row) => row.group === 'signIn') },
    ])
    expect(visibleGroups('all').map((g) => g.group)).toEqual([...PRIVACY_GROUPS])
  })
})

describe('the privacy page says what the code does', () => {
  const P = 'landing.privacyPage'
  const days = (n: number) => `${n} days`

  it('deleted snapshots: purged after TRASH_DAYS', () => {
    expect(text(`${P}.notes.purged.label`)).toContain(days(TRASH_DAYS))
    expect(text(`${P}.notes.purged.days`)).toBe(days(TRASH_DAYS))
  })

  it('devices: signed out after the refresh lifetime, rows gone SESSION_KEEP_DAYS later', () => {
    const idle = REFRESH_TTL_S / 86_400
    expect(text(`${P}.kept.afterSignOut`)).toContain(days(SESSION_KEEP_DAYS))
    expect(text(`${P}.notes.idle.label`)).toContain(days(idle))
    expect(text(`${P}.notes.idle.body`)).toContain(days(idle))
    expect(text(`${P}.notes.idle.body`)).toContain(days(SESSION_KEEP_DAYS))
  })

  it('API tokens: removed as long after revoking as maintenance waits', () => {
    const match = /API tokens[^\n]*\n[\s\S]*?\.bind\(now - (\d+) \* 86_400_000\)/.exec(maintenance)
    const kept = Number(match?.[1])
    expect(kept).toBeGreaterThan(0)
    expect(text(`${P}.notes.revoked.label`)).toContain(days(kept))
    expect(text(`${P}.notes.revoked.body`)).toContain(days(kept))
  })

  it('this browser: names the map marks made while signed out (localStorage map:marks:<scene>)', () => {
    expect(PRIVACY_ROWS.find((row) => row.key === 'local')?.what).toBe(`${P}.what.local`)
    expect(text(`${P}.what.local`)).toContain('map points you mark found while signed out')
    // Every language says it too: none still has the old text.
    for (const [path, module] of Object.entries(locales)) {
      const what = (module.default as { landing: { privacyPage: { what: { local: string } } } })
        .landing.privacyPage.what.local
      const lang = path.split('/')[4]!
      expect(lang in OLD_LOCAL || /^[a-z]{2}(-[A-Z]{2})?$/.test(lang), path).toBe(true)
      expect(what, path).not.toBe(OLD_LOCAL[lang])
    }
    expect(Object.keys(locales)).toHaveLength(15)
  })
})

/** The row's text before map marks existed, per language. */
const OLD_LOCAL: Record<string, string> = {
  en: 'Guest mode, card art you add, cached pages, preferences',
  de: 'Gastmodus, eigene Kartenbilder, zwischengespeicherte Seiten, Einstellungen',
  ja: 'ゲストモード、追加したカードの画像、キャッシュしたページ、各種設定',
  'zh-CN': '访客模式、你添加的卡片图片、缓存的页面、偏好设置',
}
const locales = import.meta.glob<{ default: unknown }>('../../i18n/locales/*/index.ts', {
  eager: true,
})

describe('the world objects row', () => {
  it('sits next to the chests and says what the world objects keep', () => {
    const P = 'landing.privacyPage'
    const keys = PRIVACY_ROWS.map((r) => r.key)
    expect(keys.indexOf('objects')).toBe(keys.indexOf('chests') + 1)
    const row = PRIVACY_ROWS.find((r) => r.key === 'objects')!
    expect(row.what).toBe(`${P}.what.objects`)
    expect(text(row.what)).toContain('your own world')
    expect(text(row.what)).toContain('removed with the Genshin account')
    for (const [path, module] of Object.entries(locales)) {
      const what = (module.default as { landing: { privacyPage: { what: { objects?: string } } } })
        .landing.privacyPage.what.objects
      expect(what, path).toBeTypeOf('string')
    }
  })
})

describe('the map chest totals row', () => {
  it('names the floors and the switch from the code, and says what it counts', () => {
    const P = 'landing.privacyPage'
    const row = PRIVACY_ROWS.find((r) => r.key === 'mapPool')!
    expect(row.keep.label).toBe(`${P}.kept.mapPool`)
    expect(text(row.what)).toContain('{min}')
    expect(text(row.what)).toContain('{openings}')
    expect(text(row.what)).not.toMatch(/\b(3|10)\b/)
    // A chest's own card shows from the first player (T21): one player's drops can show.
    expect(text(row.what)).toContain('from the first player')
    expect(text(row.what)).toContain('two hours')
    expect(text(row.what)).toContain('counts accounts')
    expect(text(row.keep.label)).toContain('{switch}')
    expect(text('settings.mapShare.tooltip')).toContain('{min}')
    expect(text('settings.mapShare.tooltip')).toContain('{openings}')
    expect(view).toContain('min: POOL_TYPE_MIN_PLAYERS')
    expect(view).toContain('openings: POOL_TYPE_MIN_OPENINGS')
    expect(view).toContain("switch: t('settings.mapShare.label')")
    expect(POOL_TYPE_MIN_PLAYERS).toBe(3)
    expect(POOL_TYPE_MIN_OPENINGS).toBe(10)
  })
})
