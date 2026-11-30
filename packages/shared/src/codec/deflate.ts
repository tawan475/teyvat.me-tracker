/**
 * Synchronous raw DEFLATE (fflate) for the v2 storage formats. Unlike the
 * platform's CompressionStream, it takes a preset dictionary, which is what
 * lets a small section be compressed against the bytes of its base. The same
 * code runs in the Worker and the browser.
 */

import { deflateSync, Inflate, inflateSync } from 'fflate'
import { CorruptDataError } from './bytes'

/**
 * Level 6, not 9: on the Worker these loops run in a cold isolate (little
 * traffic per colo, so V8 rarely tiers them up), and fflate's level 9 took
 * 5–20× the CPU of level 6 on real sections for under 1% smaller output
 * (measured 2026-11-04: an upload spent ~1.2 s of CPU, mostly here). The
 * output is still raw DEFLATE: nothing stored changes shape, only its bytes.
 */
export const DEFLATE_LEVEL = 6
export function deflate(data: Uint8Array, dictionary?: Uint8Array): Uint8Array {
  return deflateSync(
    data,
    dictionary ? { level: DEFLATE_LEVEL, mem: 12, dictionary } : { level: DEFLATE_LEVEL, mem: 12 },
  )
}

export function inflate(data: Uint8Array, dictionary?: Uint8Array): Uint8Array {
  try {
    return inflateSync(data, dictionary ? { dictionary } : {})
  } catch (error) {
    throw new CorruptDataError(`Invalid deflate data: ${(error as Error).message}`)
  }
}

/**
 * `inflate` that refuses output past `max` bytes (null), fed in small pieces
 * so a small blob that would inflate to gigabytes never gets the room for
 * it: at most `max` plus about one piece's worth is ever held. Throws
 * CorruptDataError for damaged data, like `inflate`.
 */
export function inflateLimited(data: Uint8Array, max: number): Uint8Array | null {
  const parts: Uint8Array[] = []
  let total = 0
  let over = false
  const stream = new Inflate((chunk) => {
    if (over) return
    total += chunk.length
    if (total > max) over = true
    else parts.push(chunk)
  })
  try {
    // Raw DEFLATE inflates at most ~1,032× its input: a 1 KB piece stays near 1 MB out.
    const PIECE = 1024
    for (let at = 0; at < data.length && !over; at += PIECE) {
      const end = Math.min(at + PIECE, data.length)
      stream.push(data.subarray(at, end), end === data.length)
    }
    if (data.length === 0) stream.push(data, true)
  } catch (error) {
    throw new CorruptDataError(`Invalid deflate data: ${(error as Error).message}`)
  }
  if (over) return null
  const out = new Uint8Array(total)
  let at = 0
  for (const part of parts) {
    out.set(part, at)
    at += part.length
  }
  return out
}
