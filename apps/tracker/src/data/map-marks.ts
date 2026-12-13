/**
 * Found marks on the map's markers (docs/plans/interactive-map.md phase 3,
 * "Hand marks"), the browser's side: the batching queue that saves an
 * account's marks lazily, the signed-out visitor's store in this browser,
 * and the counts and Hide found filter over a marker group. Pure (the tests'
 * project has no DOM): components/map/use-map-marks.ts runs it.
 */

import { MAP_MARK_LIMITS, decodeMarks, encodeMarks, isMarkNumber } from '@gdt/shared/map-marks'
import { fromBase64, toBase64 } from '@gdt/shared/base64'
import { countByKind, markerGroup, type MarkerGroup } from './map-markers'

// ---- in this browser ----------------------------------------------------------------------

/** Where the marks live without an account (`lib/storage`: localStorage, never throwing). */
export interface MarksStore {
  read(key: string): string | null
  write(key: string, value: string | null): void
}

/** A scene's key: `map:marks:<scene>`, holding the same base64 blob the server keeps. */
export const localMarksKey = (scene: number): string => `map:marks:${scene}`

/**
 * One scene's marks kept in this browser; null when the value there is of a
 * format this build can't read (it is then never overwritten).
 */
export function readLocalMarks(store: MarksStore, scene: number): Set<number> | null {
  const raw = store.read(localMarksKey(scene))
  if (raw === null) return new Set()
  const bytes = fromBase64(raw)
  const numbers = bytes ? decodeMarks(bytes) : null
  return numbers ? new Set(numbers) : null
}

/** Keeps one scene's marks (an empty set removes the key). */
export function writeLocalMarks(store: MarksStore, scene: number, marks: Iterable<number>): void {
  const list = [...marks]
  store.write(localMarksKey(scene), list.length ? toBase64(encodeMarks(list)) : null)
}

/**
 * Marks (`on`) or unmarks marker `n` over what the browser holds NOW (not
 * what this tab read at its start, so another tab's marks are never lost)
 * and keeps the result. Null, and nothing written, when the value there is
 * of a format this build can't read.
 */
export function changeLocalMark(
  store: MarksStore,
  scene: number,
  n: number,
  on: boolean,
): Set<number> | null {
  return changeLocalMarks(store, scene, [n], on)
}

/** As changeLocalMark, for many markers in one write (the bulk mark and its undo). */
export function changeLocalMarks(
  store: MarksStore,
  scene: number,
  ns: readonly number[],
  on: boolean,
): Set<number> | null {
  const marks = readLocalMarks(store, scene)
  if (marks === null) return null
  for (const n of ns) {
    if (on) marks.add(n)
    else marks.delete(n)
  }
  writeLocalMarks(store, scene, marks)
  return marks
}

/** The scene a `storage` event's key names (`gdt:map:marks:<scene>`), else null. */
export function localMarksScene(storageKey: string | null): number | null {
  const match = storageKey ? /^gdt:map:marks:(\d{1,5})$/.exec(storageKey) : null
  return match ? Number(match[1]) : null
}

// ---- changes kept for later ---------------------------------------------------------------

/**
 * Where an account's changes wait when they could not be saved before the
 * map left them (another account shown, the map closed): sessionStorage,
 * `map:marks:pending:<account>`, as `{scene: {n: found}}`. They are sent
 * when that account's marks are next read.
 */
export const pendingMarksKey = (accountId: number): string => `map:marks:pending:${accountId}`

/** Keeps `changes` for `accountId`, on top of those kept already (the newer wins). */
export function keepPendingMarks(store: MarksStore, accountId: number, changes: Changes): void {
  const all = readPending(store, accountId)
  for (const [scene, held] of changes) {
    const into = all.get(scene) ?? new Map<number, boolean>()
    for (const [n, found] of held) into.set(n, found)
    all.set(scene, into)
  }
  const json: Record<string, Record<string, boolean>> = {}
  for (const [scene, held] of all) json[scene] = Object.fromEntries(held)
  store.write(pendingMarksKey(accountId), all.size ? JSON.stringify(json) : null)
}

/** The changes kept for `accountId`, taken out (empty when none, or unreadable). */
export function takePendingMarks(store: MarksStore, accountId: number): Changes {
  const all = readPending(store, accountId)
  store.write(pendingMarksKey(accountId), null)
  return all
}

function readPending(store: MarksStore, accountId: number): Changes {
  const out: Changes = new Map()
  const raw = store.read(pendingMarksKey(accountId))
  if (raw === null) return out
  try {
    const json = JSON.parse(raw) as Record<string, Record<string, unknown>>
    for (const [scene, held] of Object.entries(json)) {
      const changes = new Map<number, boolean>()
      for (const [n, found] of Object.entries(held)) {
        if (isMarkNumber(Number(n)) && typeof found === 'boolean') changes.set(Number(n), found)
      }
      const id = Number(scene)
      if (Number.isInteger(id) && id >= 0 && changes.size) out.set(id, changes)
    }
  } catch {
    // Not ours to read: nothing kept.
  }
  return out
}

// ---- the account's queue ------------------------------------------------------------------

/** Ordinary changes wait at most this long, so marking is about one request a minute. */
export const MARK_FLUSH_MS = 60_000
/** A press of the card's button is saved within this. */
export const MARK_PRESS_MS = 2_000
/** A failed save is tried again after this. */
export const MARK_RETRY_MS = 60_000

export interface MarkTimers {
  now(): number
  set(run: () => void, ms: number): unknown
  clear(handle: unknown): void
}

export const browserTimers: MarkTimers = {
  now: () => Date.now(),
  set: (run, ms) => setTimeout(run, ms),
  clear: (handle) => clearTimeout(handle as ReturnType<typeof setTimeout>),
}

/** A save made while the page is being left goes out as `keepalive` (it outlives the page). */
export interface MarkSendOptions {
  keepalive: boolean
}

/** Sends one request: marker numbers added and removed on a scene (together within the request limit). */
export type MarkSend = (
  scene: number,
  add: number[],
  remove: number[],
  options: MarkSendOptions,
) => Promise<unknown>

/** `flush`'s options: `keepalive` (the page is being left); `progress`: markers sent of all, after each request. */
export interface MarkFlushOptions {
  keepalive?: boolean
  progress?: (done: number, total: number) => void
}

/** Changes by scene, then marker number: found or not. */
export type Changes = Map<number, Map<number, boolean>>

/**
 * Marker numbers in one `keepalive` request: browsers cap the bodies of
 * such requests in flight at 64 KiB together, and a number with its comma
 * takes at most 11 bytes of JSON, so a part stays under 12 KB.
 */
export const KEEPALIVE_PART = 1_000

/**
 * The changes not yet saved, by scene and marker number (the last change of
 * a marker wins). They are sent together when the timer runs: a minute after
 * the first change, 2 s after a press of the card's button (`urgent`), at
 * once on `flush()` (the page hidden: `keepalive`). One request runs at a
 * time (a `keepalive` flush sends its parts at once); a failed one goes back
 * under the newer changes and is tried again a minute later. Once the queue
 * is disposed, what it could not save goes to `keep`, never dropped.
 */
export class MarkQueue {
  private queued: Changes = new Map()
  private sending: Changes | null = null
  private running: Promise<boolean> | null = null
  private timer: unknown = null
  private due = Infinity
  private failing = false
  private closed = false

  constructor(
    private readonly send: MarkSend,
    private readonly timers: MarkTimers = browserTimers,
    /** Called once when saving starts failing (not again until a save works). */
    private readonly onError: (cause: unknown) => void = () => {},
    /** Changes left unsaved once the queue is disposed (kept for later). */
    private readonly keep: (changes: Changes) => void = () => {},
  ) {}

  /** Marks (`found`) or unmarks marker `n` of `scene`. */
  change(scene: number, n: number, found: boolean, urgent = false): void {
    let held = this.queued.get(scene)
    if (!held) this.queued.set(scene, (held = new Map()))
    held.set(n, found)
    this.schedule(urgent ? MARK_PRESS_MS : MARK_FLUSH_MS)
  }

  /** Marks (`found`) or unmarks many markers of `scene` (a bulk mark), saved with the next flush. */
  changeMany(scene: number, ns: readonly number[], found: boolean): void {
    if (!ns.length) return
    let held = this.queued.get(scene)
    if (!held) this.queued.set(scene, (held = new Map()))
    for (const n of ns) held.set(n, found)
    this.schedule(MARK_FLUSH_MS)
  }

  /** Whether anything waits or is on its way. */
  get busy(): boolean {
    return this.queued.size > 0 || this.sending !== null
  }

  /**
   * `marks` (a scene's as last read) with the changes not yet saved on top:
   * what the page shows, so a re-read never undoes a press still on its way.
   */
  overlay(scene: number, marks: ReadonlySet<number>): Set<number> {
    const out = new Set(marks)
    for (const changes of [this.sending?.get(scene), this.queued.get(scene)]) {
      if (!changes) continue
      for (const [n, found] of changes) {
        if (found) out.add(n)
        else out.delete(n)
      }
    }
    return out
  }

  /** The scenes with changes not yet saved. */
  scenes(): number[] {
    return [...new Set([...(this.sending?.keys() ?? []), ...this.queued.keys()])]
  }

  /**
   * Sends what waits now; resolves false when a request failed (the changes
   * stay queued). `keepalive`: the page is being left (hidden, closed), so
   * the requests are made to outlive it.
   */
  flush(options: MarkFlushOptions = {}): Promise<boolean> {
    this.cancel()
    if (this.running) {
      // Behind the request on its way: then what came meanwhile (after a failure, the retry's timer).
      return this.running.then((ok) => (ok && this.queued.size ? this.flush(options) : ok))
    }
    if (!this.queued.size) return Promise.resolve(true)
    const batch = this.queued
    this.queued = new Map()
    this.sending = batch
    this.running = this.sendAll(batch, options.keepalive === true, options.progress).then(
      () => {
        this.sending = null
        this.running = null
        this.failing = false
        return true
      },
      (cause: unknown) => {
        // Back under anything newer, which wins.
        for (const [scene, changes] of batch) {
          const newer = this.queued.get(scene)
          if (newer) for (const [n, found] of newer) changes.set(n, found)
          this.queued.set(scene, changes)
        }
        this.sending = null
        this.running = null
        if (!this.failing) this.onError(cause)
        this.failing = true
        if (this.closed) this.keepQueued()
        else this.schedule(MARK_RETRY_MS)
        return false
      },
    )
    return this.running
  }

  /**
   * Saves what waits, then disposes: what could not be saved goes to `keep`.
   * For the account the map leaves (another one shown, the map closed).
   */
  close(): Promise<void> {
    return this.flush().then(() => this.dispose())
  }

  /**
   * Stops the queue: no timer, no retry. Anything not saved (waiting now, or
   * a request on its way that fails) goes to `keep`, never dropped.
   */
  dispose(): void {
    this.closed = true
    this.cancel()
    this.keepQueued()
  }

  private keepQueued(): void {
    if (!this.queued.size) return
    const left = this.queued
    this.queued = new Map()
    this.keep(left)
  }

  private async sendAll(
    batch: Changes,
    keepalive: boolean,
    progress?: (done: number, total: number) => void,
  ): Promise<void> {
    const size = keepalive ? KEEPALIVE_PART : MAP_MARK_LIMITS.perRequest
    const parts: [number, [number, boolean][]][] = []
    for (const [scene, changes] of batch) {
      const all = [...changes]
      for (let at = 0; at < all.length; at += size) parts.push([scene, all.slice(at, at + size)])
    }
    const one = ([scene, part]: [number, [number, boolean][]]) =>
      this.send(
        scene,
        part.filter(([, found]) => found).map(([n]) => n),
        part.filter(([, found]) => !found).map(([n]) => n),
        { keepalive },
      )
    // Leaving the page: every part at once (a later one might never start).
    if (keepalive) {
      await Promise.all(parts.map(one))
      return
    }
    const total = parts.reduce((sum, [, part]) => sum + part.length, 0)
    let done = 0
    for (const part of parts) {
      await one(part)
      done += part[1].length
      progress?.(done, total)
    }
  }

  /** Runs `flush` within `ms`: an earlier time replaces a later one, never the other way. */
  private schedule(ms: number): void {
    const at = this.timers.now() + ms
    if (this.timer !== null && this.due <= at) return
    this.cancel()
    this.due = at
    this.timer = this.timers.set(() => {
      this.timer = null
      this.due = Infinity
      void this.flush()
    }, ms)
  }

  private cancel(): void {
    if (this.timer !== null) this.timers.clear(this.timer)
    this.timer = null
    this.due = Infinity
  }
}

// ---- counts and Hide found ----------------------------------------------------------------

/** How many points of each kind are marked found in a group. */
export function foundByKind(group: MarkerGroup, found: ReadonlySet<number>): Map<number, number> {
  const out = new Map<number, number>()
  if (!found.size) return out
  for (let i = 0; i < group.length; i++) {
    if (!found.has(group.n[i]!)) continue
    const kind = group.kind[i]!
    out.set(kind, (out.get(kind) ?? 0) + 1)
  }
  return out
}

/**
 * The flyout's found / total per kind of a group: points in `leaveOut`
 * (object pins of unknown state, T29a: the map cannot know them) count in
 * neither.
 */
export function flyoutCounts(
  group: MarkerGroup,
  found: ReadonlySet<number>,
  leaveOut: ReadonlySet<number>,
): { total: Map<number, number>; found: Map<number, number> } {
  const counted = markersNotFound(group, leaveOut, null)
  return { total: countByKind(counted), found: foundByKind(counted, found) }
}

/**
 * A group's points without the found ones (Hide found), except marker
 * `keepN` (the selected one stays, as points do). The group itself when
 * nothing is left out.
 */
export function markersNotFound(
  group: MarkerGroup,
  found: ReadonlySet<number>,
  keepN: number | null,
): MarkerGroup {
  if (!found.size) return group
  const keep = (i: number) => !found.has(group.n[i]!) || group.n[i] === keepN
  let kept = 0
  for (let i = 0; i < group.length; i++) if (keep(i)) kept++
  if (kept === group.length) return group
  const out = markerGroup(kept)
  let at = 0
  for (let i = 0; i < group.length; i++) {
    if (!keep(i)) continue
    out.n[at] = group.n[i]!
    out.kind[at] = group.kind[i]!
    out.x[at] = group.x[i]!
    out.z[at] = group.z[i]!
    out.floor[at] = group.floor[i]!
    out.area[at] = group.area[i]!
    at++
  }
  return out
}
