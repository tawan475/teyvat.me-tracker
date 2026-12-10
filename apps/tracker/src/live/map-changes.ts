/**
 * An account's chests on the map changed (a live chest send from Capture, or
 * an upload's `gi_chests` merge), as the live socket reports them (`map`
 * events): an open map showing that account re-reads its chests.
 */

type Listener = (accountId: number) => void

const listeners = new Set<Listener>()

export function emitMapChange(accountId: number): void {
  for (const listener of listeners) listener(accountId)
}

/** Listens until the returned function is called. */
export function onMapChange(listener: Listener): () => void {
  listeners.add(listener)
  return () => listeners.delete(listener)
}
