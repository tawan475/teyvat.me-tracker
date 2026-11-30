import type { BundleSnapshot } from '@gdt/shared'
import type { ChestRecord } from '@gdt/shared/chests'

/** A bundle (or, `chests`, a scene of the map's chest store) to decode (its bytes are moved to the worker). */
export interface DecodeRequest {
  id: number
  buffer: ArrayBuffer
  kind?: 'bundle' | 'chests'
}

export type DecodeReply =
  | { id: number; ok: true; bundle: { snapshots: BundleSnapshot[]; texts: Map<string, string> } }
  | { id: number; ok: true; chests: ChestRecord[] | null }
  | { id: number; ok: false; error: string }
