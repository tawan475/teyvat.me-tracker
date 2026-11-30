import { describe, expect, it } from 'vitest'
import {
  MAP_MARK_LIMITS,
  MAP_MARKS_FORMAT,
  decodeMarks,
  encodeMarks,
  mapMarksPatch,
  mergeMarks,
  normalizeMarks,
} from '../src'

/** A small seeded generator, so a failure repeats. */
function random(seed: number): () => number {
  let s = seed >>> 0
  return () => {
    s = (s * 1664525 + 1013904223) >>> 0
    return s / 2 ** 32
  }
}

const randomSet = (next: () => number, size: number, max: number): number[] =>
  Array.from({ length: size }, () => 1 + Math.floor(next() * max))

describe('map marks codec', () => {
  it('round-trips random sets, sorted and without duplicates', () => {
    const next = random(7)
    for (let round = 0; round < 200; round++) {
      const size = Math.floor(next() * 300)
      const max = round % 3 === 0 ? 1000 : MAP_MARK_LIMITS.maxNumber
      const numbers = randomSet(next, size, max)
      const bytes = encodeMarks(numbers)
      expect(bytes[0]).toBe(MAP_MARKS_FORMAT)
      expect(decodeMarks(bytes)).toEqual(normalizeMarks(numbers))
    }
  })

  it('normalises order and duplicates to the same bytes', () => {
    expect(encodeMarks([5, 1, 5, 3, 1])).toEqual(encodeMarks([1, 3, 5]))
    expect([...encodeMarks([1, 3, 5])]).toEqual([1, 1, 2, 2])
  })

  it('keeps an empty set as the format byte alone', () => {
    expect([...encodeMarks([])]).toEqual([MAP_MARKS_FORMAT])
    expect(decodeMarks(encodeMarks([]))).toEqual([])
  })

  it('keeps the range ends and big gaps', () => {
    const ends = [1, 127, 128, 16_384, MAP_MARK_LIMITS.maxNumber]
    expect(decodeMarks(encodeMarks(ends))).toEqual(ends)
    expect(() => encodeMarks([0])).toThrow(RangeError)
    expect(() => encodeMarks([MAP_MARK_LIMITS.maxNumber + 1])).toThrow(RangeError)
    expect(() => encodeMarks([1.5])).toThrow(RangeError)
  })

  it('carries 100,000 numbers in a few bytes each', () => {
    const next = random(42)
    const numbers = normalizeMarks(randomSet(next, 100_000, 5_000_000))
    const bytes = encodeMarks(numbers)
    expect(decodeMarks(bytes)).toEqual(numbers)
    expect(bytes.length).toBeLessThan(numbers.length * 3)
  })

  it('reads another format, or damaged bytes, as null', () => {
    expect(decodeMarks(new Uint8Array([]))).toBeNull()
    expect(decodeMarks(new Uint8Array([2, 1]))).toBeNull()
    // Cut inside a varint.
    expect(decodeMarks(new Uint8Array([1, 0x80]))).toBeNull()
    // A zero gap (a duplicate).
    expect(decodeMarks(new Uint8Array([1, 3, 0]))).toBeNull()
    // Past the highest number.
    expect(decodeMarks(new Uint8Array([1, 0xff, 0xff, 0xff, 0xff, 0x0f]))).toBeNull()
  })

  it('merges: add before remove, idempotent repeats', () => {
    expect(mergeMarks([1, 5], [3, 5, 9], [9, 1])).toEqual([3, 5])
    expect(mergeMarks([3, 5], [3, 5], [])).toEqual([3, 5])
    expect(mergeMarks([3, 5], [], [7])).toEqual([3, 5])
    expect(mergeMarks(new Uint32Array([10, 2]), [2], [])).toEqual([2, 10])
  })
})

describe('map marks patch', () => {
  it('checks the range and the request limit', () => {
    expect(mapMarksPatch.safeParse({ scene: 3, add: [1] }).success).toBe(true)
    expect(mapMarksPatch.parse({ scene: 3, add: [1] })).toEqual({ scene: 3, add: [1], remove: [] })
    expect(mapMarksPatch.safeParse({ scene: 3 }).success).toBe(false)
    expect(mapMarksPatch.safeParse({ scene: 3, add: [0] }).success).toBe(false)
    expect(
      mapMarksPatch.safeParse({ scene: 3, add: [MAP_MARK_LIMITS.maxNumber + 1] }).success,
    ).toBe(false)
    const half = Array.from({ length: 2_501 }, (_, i) => i + 1)
    expect(mapMarksPatch.safeParse({ scene: 3, add: half, remove: half }).success).toBe(false)
    expect(
      mapMarksPatch.safeParse({ scene: 3, add: half.slice(0, 2_500), remove: half.slice(0, 2_500) })
        .success,
    ).toBe(true)
  })
})
