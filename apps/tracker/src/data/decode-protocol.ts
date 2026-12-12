import type { BundleSnapshot } from '@gdt/shared'
import type { ChestRecord } from '@gdt/shared/chests'
import type { ChestCandidates, ChestMatchColumns } from './chest-match'

/** A bundle (or, `chests`, a scene of the map's chest store) to decode (its bytes are moved to the worker). */
export interface DecodeBytesRequest {
  id: number
  buffer: ArrayBuffer
  kind?: 'bundle' | 'chests'
}

/** A scene's chests (their positions) to match to the markers (every column is moved to the worker). */
export interface MatchRequest {
  id: number
  kind: 'match'
  x: Float64Array
  z: Float64Array
  markers: ChestCandidates
  /** Each chest's weight (chest-match.ts `matchChestColumns`), when the match is weighted. */
  weight?: Float64Array
  /** Each chest's look, for the second pass (chest-match.ts `matchChestColumns`). */
  look?: Uint8Array
}

export type DecodeRequest = DecodeBytesRequest | MatchRequest

export type DecodeReply =
  | { id: number; ok: true; bundle: { snapshots: BundleSnapshot[]; texts: Map<string, string> } }
  | { id: number; ok: true; chests: ChestRecord[] | null }
  | { id: number; ok: true; match: ChestMatchColumns }
  | { id: number; ok: false; error: string }
