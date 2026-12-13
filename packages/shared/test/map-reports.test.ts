import { describe, expect, it } from 'vitest'
import { mapReportPost } from '../src/api'
import { keyPointId } from '../src/map-comments'
import { MAP_REPORT_LIMITS, cleanReportNote, isReportPointId } from '../src/map-reports'

// Reports on map points (T30): which ids each source takes, the note as stored, the body.

const chest = keyPointId('chest', 133_004_001, 7)!
const object = keyPointId('object', 133_004_001, 7)!

describe('isReportPointId', () => {
  it('takes plain ids for markers and game points, keyed ids for chests and objects', () => {
    expect(isReportPointId('marker', 1_000_123)).toBe(true)
    expect(isReportPointId('point', 42)).toBe(true)
    expect(isReportPointId('chest', chest)).toBe(true)
    expect(isReportPointId('object', object)).toBe(true)
  })

  it('refuses an id of another source and ids comments refuse', () => {
    expect(isReportPointId('marker', chest)).toBe(false)
    expect(isReportPointId('chest', object)).toBe(false)
    expect(isReportPointId('object', 42)).toBe(false)
    expect(isReportPointId('point', 0)).toBe(false)
    expect(isReportPointId('marker', 2 ** 31)).toBe(false)
  })
})

describe('cleanReportNote', () => {
  it('trims, keeps line breaks as \\n and drops control characters', () => {
    expect(cleanReportNote('  a\r\nb\u0007  ')).toBe('a\nb')
    expect(cleanReportNote('   ')).toBe('')
  })
})

describe('mapReportPost', () => {
  const body = {
    scene: 3,
    pointId: chest,
    source: 'chest',
    kind: 'm900001',
    x: 1.5,
    z: -2,
    reason: 'wrong_status',
    context: { key: '133004001:7', shown: 'found', from: 'capture_chest' },
  }

  it('fills the optional fields', () => {
    expect(mapReportPost.parse(body)).toMatchObject({
      accountId: null,
      floor: null,
      note: '',
    })
  })

  it('refuses unknown fields; the fields’ own caps keep a context under its size', () => {
    const big = { ...body, context: { name: 'n'.repeat(120), rev: 'r'.repeat(40) } }
    expect(mapReportPost.safeParse(big).success).toBe(true)
    expect(mapReportPost.safeParse({ ...body, context: { other: 1 } }).success).toBe(false)
    expect(mapReportPost.safeParse({ ...body, extra: true }).success).toBe(false)
    // Wide characters at every cap still fit the 2 KB the size check (a backstop) allows.
    const wide = {
      ...body,
      context: { name: '🗺'.repeat(60), rev: '漢'.repeat(40), app: '漢'.repeat(40) },
    }
    expect(new TextEncoder().encode(JSON.stringify(wide.context)).length).toBeLessThan(
      MAP_REPORT_LIMITS.context,
    )
    expect(mapReportPost.safeParse(wide).success).toBe(true)
  })
})
