/// <reference types="vite/client" />
import { describe, expect, it } from 'vitest'
import en from '../locales/en'
import { LOCALES } from '../locale'

/** Every language's messages (locales/<code>/index.ts), English included. */
const modules = import.meta.glob<{ default: unknown }>('../locales/*/index.ts', { eager: true })
/** The staff pages' text, which loads with them (i18n/staff.ts). */
const staffFiles = import.meta.glob<{ default: unknown }>('../locales/*/staff.json', {
  eager: true,
})
const byLocale = new Map(
  Object.entries(modules).map(([path, module]) => [path.split('/').at(-2)!, module.default]),
)
const staffByLocale = new Map(
  Object.entries(staffFiles).map(([path, module]) => [path.split('/').at(-2)!, module.default]),
)

/** Every message as `namespace.path` -> text. */
function flatten(value: unknown, prefix = '', out = new Map<string, string>()) {
  if (typeof value === 'string') {
    out.set(prefix, value)
  } else if (value && typeof value === 'object') {
    for (const [key, child] of Object.entries(value)) {
      flatten(child, prefix ? `${prefix}.${key}` : key, out)
    }
  }
  return out
}

/** Named placeholders (`{n}`, `{name}`), sorted; vue-i18n's literal `{'@'}` excluded. */
const placeholders = (text: string) =>
  [...new Set([...text.matchAll(/\{\s*([A-Za-z_][\w]*)\s*\}/g)].map((m) => m[1]))].sort()

/** A language's messages, the staff pages' included. */
const all = (code: string) => flatten(staffByLocale.get(code), 'staff', flatten(byLocale.get(code)))

const english = all('en')

it('keeps the staff text out of startup, and no key in both files', () => {
  const staff = [...flatten(staffByLocale.get('en'), 'staff').keys()]
  expect(staff.length).toBeGreaterThan(500)
  const startup = flatten(en)
  expect(staff.filter((key) => startup.has(key))).toEqual([])
})

it('has a messages folder for every language, and only those', () => {
  expect([...byLocale.keys()].sort()).toEqual([...LOCALES].sort())
})

describe.each(LOCALES.filter((code) => code !== 'en'))('%s messages', (code) => {
  const messages = all(code)

  it('has exactly the English keys', () => {
    expect([...messages.keys()].filter((key) => !english.has(key))).toEqual([])
    expect([...english.keys()].filter((key) => !messages.has(key))).toEqual([])
  })

  it('keeps every placeholder and is never empty', () => {
    const wrong: string[] = []
    for (const [key, text] of messages) {
      const source = english.get(key)
      if (source === undefined) continue
      if (!text.trim() && source.trim()) wrong.push(`${key}: empty`)
      if (placeholders(text).join() !== placeholders(source).join()) {
        wrong.push(`${key}: ${placeholders(source).join()} -> ${placeholders(text).join()}`)
      }
    }
    expect(wrong).toEqual([])
  })

  it('is not a copy of the English (left untranslated)', () => {
    // Text without letters (numbers, symbols, names kept as is) may match.
    const same = [...messages].filter(
      ([key, text]) =>
        /[a-z]{3}/i.test(text) && text === english.get(key) && !/^[A-Z0-9 .+%/×-]+$/.test(text),
    )
    // A few English-only tokens are allowed (brand names, game abbreviations),
    // and words Latin-script languages share with English (German "Status",
    // "Build"); the Indonesian game itself keeps most game terms in English.
    const share = code === 'id' ? 0.1 : 0.05
    expect(same.length).toBeLessThanOrEqual(Math.max(10, english.size * share))
  })
})

describe('source files', () => {
  const sources = import.meta.glob<string>(['/src/**/*.ts', '/src/**/*.vue', '!**/__tests__/**'], {
    query: '?raw',
    import: 'default',
    eager: true,
  })

  it('never translate at module top level (that text would stay in one language)', () => {
    const frozen: string[] = []
    for (const [path, text] of Object.entries(sources)) {
      // In a .vue file only its <script> blocks count; `<script setup>` runs per component.
      const blocks = path.endsWith('.vue')
        ? [...text.matchAll(/<script(?![^>]*\bsetup\b)[^>]*>([\s\S]*?)<\/script>/g)].map(
            (m) => m[1]!,
          )
        : [text]
      for (const block of blocks) {
        block.split('\n').forEach((line, i) => {
          // A top-level binding whose value calls t( directly, not inside a function.
          const call = /(?<![\w.$])t\(\s*['"`]/.exec(line)
          if (!call || !/^(export\s+)?(const|let|var)\s[^=]*=/.test(line)) return
          const before = line.slice(0, call.index)
          if (!/=>|\bfunction\b/.test(before)) frozen.push(`${path}:${i + 1}`)
        })
      }
    }
    expect(frozen).toEqual([])
  })
})

describe('English messages', () => {
  it('are never empty', () => {
    expect([...english].filter(([, text]) => !text.trim()).map(([key]) => key)).toEqual([])
  })
})
