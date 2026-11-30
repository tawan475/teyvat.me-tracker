/**
 * Found marks on the map's markers (docs/plans/interactive-map.md phase 3,
 * "Hand marks"), the browser's side: the batching queue that saves an
 * account's marks lazily, the signed-out visitor's store in this browser,
 * and the counts and Hide found filter over a marker group. Pure (the tests'
 * project has no DOM): components/map/use-map-marks.ts runs it.
 */

import { MAP_MARK_LIMITS, decodeMarks, encodeMarks } from '@gdt/shared/map-marks'
import { fromBase64, toBase64 } from '@gdt/shared/base64'
import { markerGroup, type MarkerGroup } from './map-markers'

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

/** Sends one request: marker numbers added and removed on a scene (together within the request limit). */
export type MarkSend = (scene: number, add: number[], remove: number[]) => Promise<unknown>

type Changes = Map<number, Map<number, boolean>>

/**
 * The changes not yet saved, by scene and marker number (the last change of
 * a marker wins). They are sent together when the timer runs: a minute after
 * the first change, 2 s after a press of the card's button (`urgent`), at
 * once on `flush()` (the page hidden). One request runs at a time; a failed
 * one goes back under the newer changes and is tried again a minute later.
 */
export class MarkQueue {
  private queued: Changes = new Map()
  private sending: Changes | null = null
  private running: Promise<boolean> | null = null
  private timer: unknown = null
  private due = Infinity
  private failing = false

  constructor(
    private readonly send: MarkSend,
    private readonly timers: MarkTimers = browserTimers,
    /** Called once when saving starts failing (not again until a save works). */
    private readonly onError: (cause: unknown) => void = () => {},
  ) {}

  /** Marks (`found`) or unmarks marker `n` of `scene`. */
  change(scene: number, n: number, found: boolean, urgent = false): void {
    let held = this.queued.get(scene)
    if (!held) this.queued.set(scene, (held = new Map()))
    held.set(n, found)
    this.schedule(urgent ? MARK_PRESS_MS : MARK_FLUSH_MS)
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

  /** Sends what waits now; resolves false when a request failed (the changes stay queued). */
  flush(): Promise<boolean> {
    this.cancel()
    if (this.running) {
      // Behind the request on its way: then what came meanwhile (after a failure, the retry's timer).
      return this.running.then((ok) => (ok && this.queued.size ? this.flush() : ok))
    }
    if (!this.queued.size) return Promise.resolve(true)
    const batch = this.queued
    this.queued = new Map()
    this.sending = batch
    this.running = this.sendAll(batch).then(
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
        this.schedule(MARK_RETRY_MS)
        return false
      },
    )
    return this.running
  }

  /** Stops the timer (what waits stays: call `flush()` first to keep it). */
  dispose(): void {
    this.cancel()
  }

  private async sendAll(batch: Changes): Promise<void> {
    for (const [scene, changes] of batch) {
      const all = [...changes]
      for (let at = 0; at < all.length; at += MAP_MARK_LIMITS.perRequest) {
        const part = all.slice(at, at + MAP_MARK_LIMITS.perRequest)
        await this.send(
          scene,
          part.filter(([, found]) => found).map(([n]) => n),
          part.filter(([, found]) => !found).map(([n]) => n),
        )
      }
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
