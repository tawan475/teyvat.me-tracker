import { decodeBundle, type BundleSnapshot } from '@gdt/shared'
import { decodeChestStore, type ChestRecord } from '@gdt/shared/chests'
import { matchChestColumns, type ChestCandidates, type ChestMatchColumns } from './chest-match'
import type { DecodeReply, DecodeRequest } from './decode-protocol'

/**
 * Bundle decoding in a Web Worker (src/workers/decode.worker.ts), so
 * inflating hundreds of sections never freezes the page; the page gets the
 * same plain result back. Small bundles (one snapshot's sections) decode
 * here: the hand-off would cost more than it saves. Without workers, or if
 * the worker fails, everything decodes here as before.
 */

type Decoded = { snapshots: BundleSnapshot[]; texts: Map<string, string> }

/** Below this many bytes a bundle decodes on the main thread. */
const WORKER_MIN_BYTES = 16 * 1024

let worker: Worker | null | undefined
let nextId = 1
const waiting = new Map<
  number,
  { resolve: (reply: DecodeReply & { ok: true }) => void; reject: (e: Error) => void }
>()

function failAll(error: Error) {
  for (const { reject } of waiting.values()) reject(error)
  waiting.clear()
}

function start(): Worker | null {
  if (worker !== undefined) return worker
  try {
    worker = new Worker(new URL('../workers/decode.worker.ts', import.meta.url), { type: 'module' })
    worker.onmessage = ({ data }: MessageEvent<DecodeReply>) => {
      const job = waiting.get(data.id)
      if (!job) return
      waiting.delete(data.id)
      if (data.ok) job.resolve(data)
      else job.reject(new Error(data.error))
    }
    worker.onerror = () => {
      // The worker could not start (or crashed): decode here from now on.
      worker?.terminate()
      worker = null
      failAll(new Error('decode worker failed'))
    }
  } catch {
    worker = null
  }
  return worker
}

/** Starts the worker ahead of the first bundle (idle time at an account's opening). */
export function warmDecoder(): void {
  start()
}

/** The decoded bundle, off the main thread when it is worth it. */
export async function decodeBundleOffThread(buffer: ArrayBuffer): Promise<Decoded> {
  const target = buffer.byteLength >= WORKER_MIN_BYTES ? start() : null
  if (!target) return decodeBundle(buffer)
  // The worker gets a copy: the caller's bytes stay usable (the IndexedDB
  // store may still be writing them).
  const copy = buffer.slice(0)
  try {
    const reply = await ask(target, { buffer: copy }, [copy])
    if ('bundle' in reply) return reply.bundle
  } catch {
    // Decoded here below.
  }
  return decodeBundle(buffer)
}

type WithoutId<T> = T extends unknown ? Omit<T, 'id'> : never

function ask(target: Worker, request: WithoutId<DecodeRequest>, transfer: Transferable[]) {
  return new Promise<DecodeReply & { ok: true }>((resolve, reject) => {
    const id = nextId++
    waiting.set(id, { resolve, reject })
    const message = { id, ...request } as DecodeRequest
    target.postMessage(message, transfer)
  })
}

/**
 * One scene of the map's chest store (`@gdt/shared/chests`; null when
 * unreadable), off the main thread when it is worth it: a full scene is
 * 12,000 records, ~36 ms to inflate and parse. The bytes are moved.
 */
export async function decodeChestsOffThread(bytes: Uint8Array): Promise<ChestRecord[] | null> {
  const target = bytes.byteLength >= WORKER_MIN_BYTES ? start() : null
  if (target) {
    const buffer = bytes.slice().buffer
    try {
      const reply = await ask(target, { buffer, kind: 'chests' }, [buffer])
      if ('chests' in reply) return reply.chests
    } catch {
      // Decoded here below.
    }
  }
  return decodeChestStore(bytes)
}

/** Below this many chests a scene is matched on the main thread (a few ms at most). */
const MATCH_WORKER_MIN = 1_000

/**
 * A scene's chests (their positions, `chest-match.ts`) matched to the
 * markers, in the decode worker for a big store: 12,000 chests are ~20 ms
 * of work, a long task on the page. The columns are moved there. Without
 * the worker, here. `weight` as in `matchChestColumns` (the pool chests' seen).
 */
export async function matchChestsOffThread(
  x: Float64Array,
  z: Float64Array,
  markers: ChestCandidates,
  weight?: Float64Array,
  look?: Uint8Array,
): Promise<ChestMatchColumns> {
  const target = x.length >= MATCH_WORKER_MIN ? start() : null
  if (target) {
    // Copies are moved: the caller's columns stay usable for the fallback below.
    const request = {
      kind: 'match' as const,
      x: x.slice(),
      z: z.slice(),
      markers: {
        n: markers.n.slice(),
        x: markers.x.slice(),
        z: markers.z.slice(),
        floor: markers.floor.slice(),
        ...(markers.look ? { look: markers.look.slice() } : {}),
      },
      ...(weight ? { weight: weight.slice() } : {}),
      ...(look ? { look: look.slice() } : {}),
    }
    const m = request.markers
    try {
      const reply = await ask(target, request, [
        request.x.buffer,
        request.z.buffer,
        m.n.buffer,
        m.x.buffer,
        m.z.buffer,
        m.floor.buffer,
        ...(m.look ? [m.look.buffer] : []),
        ...(request.weight ? [request.weight.buffer] : []),
        ...(request.look ? [request.look.buffer] : []),
      ])
      if ('match' in reply) return reply.match
    } catch {
      // Matched here below.
    }
  }
  return matchChestColumns(x, z, markers, weight, look)
}
