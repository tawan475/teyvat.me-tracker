/**
 * Inflates and decodes account bundles off the main thread (see
 * @/data/decode): a bundle of every snapshot's materials or achievements is
 * hundreds of small deflated sections, a long task on a phone. Also a scene
 * of the map's chest store (12,000 records inflate and parse in ~36 ms),
 * and the matching of a scene's chests to the markers (~20 ms for 12,000).
 *
 * Keep this module free of dynamic imports: production workers are bundled
 * as a single classic script.
 */

// The codec alone: the package's index would bring every API schema along.
import { decodeBundle } from '@gdt/shared/codec/bundle'
// The map's chest store (no schemas either).
import { decodeChestStore } from '@gdt/shared/chests'
// The chests' matching (plain columns, no imports).
import { matchChestColumns } from '@/data/chest-match'
import type { DecodeReply, DecodeRequest } from '@/data/decode-protocol'

/** The parts of DedicatedWorkerGlobalScope used here (the app compiles against the DOM lib). */
interface WorkerScope {
  postMessage(message: DecodeReply, transfer?: Transferable[]): void
  onmessage: ((event: MessageEvent<DecodeRequest>) => void) | null
}
const scope = self as unknown as WorkerScope

scope.onmessage = async ({ data }) => {
  try {
    if (data.kind === 'match') {
      const match = matchChestColumns(data.x, data.z, data.markers, data.weight, data.look)
      scope.postMessage({ id: data.id, ok: true, match }, [
        match.marker.buffer,
        match.chest.buffer,
        match.own.buffer,
      ])
      return
    }
    if (data.kind === 'chests') {
      scope.postMessage({
        id: data.id,
        ok: true,
        chests: decodeChestStore(new Uint8Array(data.buffer)),
      })
      return
    }
    scope.postMessage({ id: data.id, ok: true, bundle: await decodeBundle(data.buffer) })
  } catch (error) {
    scope.postMessage({ id: data.id, ok: false, error: String((error as Error)?.message ?? error) })
  }
}
