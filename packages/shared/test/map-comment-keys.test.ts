import { describe, expect, it } from 'vitest'
import { KEY_POINT_BASE, isCommentPointId, keyPointId, parseKeyPoint } from '../src/map-comments'

// Keyed pin ids (1.21.20): comments and links on Capture chests and object pins
// that have no marker number, derived from the game's own (group, config).

describe('keyed pin ids', () => {
  it('derive the same id from the same key, chests below objects', () => {
    expect(keyPointId('chest', 133_002_011, 7)).toBe(1_133_002_011_000_007)
    expect(keyPointId('object', 133_002_011, 7)).toBe(2_133_002_011_000_007)
    expect(keyPointId('chest', 1, 1)).toBe(KEY_POINT_BASE.chest + 1_000_001)
  })

  it('refuse a key that does not fit: config of a million or more, group past 10^9, non-integers', () => {
    expect(keyPointId('chest', 133_002_011, 1_000_000)).toBeNull()
    expect(keyPointId('chest', 1_000_000_000, 1)).toBeNull()
    expect(keyPointId('object', 0, 1)).toBeNull()
    expect(keyPointId('object', 1, 0)).toBeNull()
    expect(keyPointId('object', 1.5, 1)).toBeNull()
    // The largest stays a safe integer.
    expect(Number.isSafeInteger(keyPointId('object', 999_999_999, 999_999)!)).toBe(true)
  })

  it('read back what they name; marker and point ids are none', () => {
    expect(parseKeyPoint(1_133_002_011_000_007)).toEqual({
      kind: 'chest',
      group: 133_002_011,
      config: 7,
    })
    expect(parseKeyPoint(2_133_002_011_000_007)).toEqual({
      kind: 'object',
      group: 133_002_011,
      config: 7,
    })
    expect(parseKeyPoint(1_133_002_011_000_000)).toBeNull()
    expect(parseKeyPoint(1_000_300_001)).toBeNull()
    expect(parseKeyPoint(3e15)).toBeNull()
  })

  it('are comment points beside marker and point ids', () => {
    expect(isCommentPointId(300_001)).toBe(true)
    expect(isCommentPointId(0x7fffffff)).toBe(true)
    expect(isCommentPointId(0x80000000)).toBe(false)
    expect(isCommentPointId(1_133_002_011_000_007)).toBe(true)
    expect(isCommentPointId(0)).toBe(false)
    expect(isCommentPointId(2 ** 53)).toBe(false)
  })
})
