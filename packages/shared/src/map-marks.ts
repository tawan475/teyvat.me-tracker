/**
 * Found marks on the map's markers (docs/plans/interactive-map.md, phase 3
 * "Hand marks"): which markers of one scene an account marked found (a
 * chest opened, an oculus taken). Stored as ONE blob per account and scene
 * (`map_marks`), never a row per marker, in the format here; a signed-out
 * visitor keeps the same blob in the browser. No zod here: the map page
 * imports this file (`@gdt/shared/map-marks`).
 *
 * Format 1: byte 0 = 1, then the marker numbers (`n` of the marker files,
 * not the public ids) ascending, each as an unsigned LEB128 varint of its
 * gap from the one before (the first as is). An empty list is the format
 * byte alone. A blob of another format reads as null: never overwrite it.
 */

export const MAP_MARKS_FORMAT = 1

export const MAP_MARK_LIMITS = {
  /** Marks one account keeps on one scene. */
  perScene: 200_000,
  /** Marker numbers one request adds and removes, together. */
  perRequest: 5_000,
  /** The highest marker number (its public id, 10^9 + n, stays a positive int32). */
  maxNumber: 1_147_483_647,
} as const

/** A marker number the marks accept: an integer in 1..maxNumber. */
export const isMarkNumber = (n: unknown): n is number =>
  Number.isInteger(n) && (n as number) >= 1 && (n as number) <= MAP_MARK_LIMITS.maxNumber

/** The numbers sorted ascending, duplicates dropped. */
export function normalizeMarks(numbers: ArrayLike<number>): number[] {
  const out = Array.from(numbers).sort((a, b) => a - b)
  let kept = 0
  for (let i = 0; i < out.length; i++) {
    if (kept === 0 || out[i] !== out[kept - 1]) out[kept++] = out[i]!
  }
  out.length = kept
  return out
}

/** The blob of a set of marker numbers (any order, duplicates allowed). */
export function encodeMarks(numbers: ArrayLike<number>): Uint8Array {
  const sorted = normalizeMarks(numbers)
  // A gap below 2^28 takes at most 4 bytes, larger ones 5.
  const out = new Uint8Array(1 + sorted.length * 5)
  out[0] = MAP_MARKS_FORMAT
  let at = 1
  let previous = 0
  for (const n of sorted) {
    if (!isMarkNumber(n)) throw new RangeError(`Not a marker number: ${n}`)
    let gap = n - previous
    previous = n
    while (gap >= 0x80) {
      out[at++] = (gap & 0x7f) | 0x80
      gap >>>= 7
    }
    out[at++] = gap
  }
  return out.slice(0, at)
}

/**
 * The marker numbers of a blob, ascending; null when it is of an unknown
 * format or damaged (cut short, a zero gap, a number out of range).
 */
export function decodeMarks(bytes: Uint8Array): number[] | null {
  if (bytes.length === 0 || bytes[0] !== MAP_MARKS_FORMAT) return null
  const out: number[] = []
  let previous = 0
  let at = 1
  while (at < bytes.length) {
    let gap = 0
    let shift = 0
    for (;;) {
      if (at >= bytes.length || shift > 28) return null
      const byte = bytes[at++]!
      gap += (byte & 0x7f) * 2 ** shift
      shift += 7
      if (byte < 0x80) break
    }
    if (gap === 0) return null
    previous += gap
    if (previous > MAP_MARK_LIMITS.maxNumber) return null
    out.push(previous)
  }
  return out
}

/**
 * `existing` with `add` marked and `remove` unmarked, ascending. `add` is
 * applied before `remove`, so a number in both ends up unmarked (as the
 * other hand marks do).
 */
export function mergeMarks(
  existing: ArrayLike<number>,
  add: ArrayLike<number>,
  remove: ArrayLike<number>,
): number[] {
  const set = new Set<number>(Array.from(existing))
  for (let i = 0; i < add.length; i++) set.add(add[i]!)
  for (let i = 0; i < remove.length; i++) set.delete(remove[i]!)
  return normalizeMarks([...set])
}

/** One scene's marks as answered: the blob in base64, how many, when last changed (ms). */
export interface MapMarksScene {
  marks: string
  count: number
  updatedAt: number
}

/** `GET /api/accounts/:id/map-marks`: every scene the account has marks on, by scene id. */
export interface MapMarksResponse {
  scenes: Record<string, MapMarksScene>
}

/** `PATCH /api/accounts/:id/map-marks`: the scene's count and time after the change. */
export interface MapMarksPatchResponse {
  count: number
  updatedAt: number
}
