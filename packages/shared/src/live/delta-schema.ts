/**
 * The schema of a GOOD-X delta (./delta). Apart from it: every page that shows
 * an account applies deltas, and only the Worker checks them.
 */

import { z } from 'zod'
import { DELTA_FORMAT, MAX_DELTA_CHANGES } from './delta'

/**
 * A path part: GOOD keys (some material keys the game data names are 90+
 * characters, past GOOD_LIMITS.keyLength), guids, ids.
 */
const pathPart = z.union([z.string().max(256), z.number().int()])
const path = z.array(pathPart).min(1).max(5)
const hint = z.record(z.string(), z.unknown())
const count = z.number().int().min(0).max(Number.MAX_SAFE_INTEGER)

export const snapshotSummarySchema = z.object({
  characters: count,
  weapons: count,
  artifacts: count,
  materials: count,
  mora: count,
  primogem: count,
  artifact3: count,
  artifact4: count,
})

export const goodDeltaSchema = z.object({
  format: z.literal(DELTA_FORMAT),
  v: z.literal(1),
  uid: z.number().int().positive().max(0xffff_ffff),
  session: z.string().min(8).max(64),
  seq: z.number().int().min(1).max(Number.MAX_SAFE_INTEGER),
  base: z.string().min(1).max(32),
  at: z.number().int().positive(),
  changes: z
    .array(
      z.union([
        z.tuple([z.literal('set'), path, z.unknown()]),
        z.tuple([z.literal('add'), path, hint]),
        z.tuple([z.literal('del'), path]),
        z.tuple([z.literal('del'), path, hint]),
      ]),
    )
    .max(MAX_DELTA_CHANGES),
  sum: snapshotSummarySchema.optional(),
  end: z.literal(true).optional(),
})
