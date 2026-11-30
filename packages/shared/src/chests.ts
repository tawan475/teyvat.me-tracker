/**
 * Teyvat.me Capture's `gi_chests` (contract v1 + addition 1, frozen
 * 2026-11-30; docs/plans/interactive-map.md): the tiered chests one login's
 * packets showed in the player's own world, still closed (`seen`) or opened
 * while Capture ran (`opened`). The tracker never stores it in a snapshot:
 * each upload is merged into ONE store per account and scene (`map_chests`,
 * one blob per row in the format here), latest wins per chest. No zod here:
 * the map page imports this file (`@gdt/shared/chests`).
 *
 * Store format 1: byte 0 = 1, then the raw DEFLATE (codec/deflate.ts, the
 * fflate helper every v2 codec uses) of: the record count (varint), then per
 * record, sorted by (group, config): the group's gap from the record before
 * (varint; the first as is), the config (varint), the length of the rest
 * (varint), then the rest: a flags byte (bit 0 = opened, bit 1 = the
 * status set by hand), tier, x, y, z (×100, zigzag varints), state, at,
 * seenAt, openedAt, dropsAt (unix s, 0 = none; see ChestRecord), gadget
 * (0 = unknown), the drop pairs' count and the pairs (item id, count), then
 * closedAt (unix s). A reader takes the fields it knows and skips to the record's end:
 * fields appended later need no new format. A blob of another format, or a
 * damaged one, reads as null: never overwrite it.
 */

import { deflate, inflateLimited } from './codec/deflate'
import { sha256Hex128 } from './hash'
import { GOOD_LIMITS } from './import'

/** A chest still closed when the file was made (contract `ChestSeen`). */
export interface ChestSeen {
  /** 0: Capture did not know the scene. */
  scene: number
  group: number
  config: number
  /** The gadget's model level (`_Lv1`..`_Lv5`), NOT always the reward tier. */
  tier: number
  /** Game units, 2 decimals (y is height). */
  x: number
  y: number
  z: number
  /** The gadget state last seen (0 closed, 101 locked, …; never 102). */
  state: number
  /** The chest's gadget id (addition 1); 0 = not sent. */
  gadget: number
}

/** A chest opened in the player's own world this login (contract `ChestOpened`). */
export interface ChestOpened {
  scene: number
  group: number
  config: number
  tier: number
  x: number
  y: number
  z: number
  /** Whole unix seconds of the packet that carried the opening. */
  time: number
  gadget: number
  /** Item id / count pairs, flat and sorted by item id; absent = unknown (never "empty"). */
  drops?: number[]
}

/** An upload's `gi_chests` after the reader's rules; never an empty list. */
export interface NormalizedChests {
  seen?: ChestSeen[]
  opened?: ChestOpened[]
}

/** The reader's limits (contract "Rules for the writer" 8 and addition 1). */
export const CHEST_LIMITS = {
  seen: GOOD_LIMITS.chestsSeen,
  opened: GOOD_LIMITS.chestsOpened,
  dropPairs: GOOD_LIMITS.chestDropPairs,
  /** Records one account keeps on one scene; past it the oldest seen-only ones go (fitChestScene). */
  perScene: 12_000,
  /** A scene's blob at most (fitChestScene trims to it). */
  sceneBytes: 1_000_000,
  /** A blob's body is never inflated past this (decodeChestStore reads it as null). */
  inflated: 8_000_000,
  /** `map_chests` rows one account has at most; entries of a scene past them are dropped. */
  scenes: 64,
  /** The highest scene id kept (as `map_marks`); entries of a larger one are dropped. */
  maxScene: 99_999,
  /**
   * A position's largest size in game units: the store keeps it as a
   * fixed-point varint (×100). Real maps stay within ±20,000; a value past
   * this is not a position (the entry is bad, like a non-finite one).
   */
  position: 1_000_000_000,
} as const

const MAX_ID = 2 ** 31 - 1
const MAX_TIME = 2 ** 32
const MAX_STATE = 65_535
/** The gadget state of an opened chest: never sent in `seen` (contract). */
const OPENED_STATE = 102
const MAX_DROP_COUNT = 1_000_000_000

const isInt = (v: unknown, min: number, max: number): v is number =>
  typeof v === 'number' && Number.isInteger(v) && v >= min && v <= max

/** A position number rounded to 2 decimals; null when not a finite one in range. */
function position(v: unknown): number | null {
  if (typeof v !== 'number' || !Number.isFinite(v) || Math.abs(v) > CHEST_LIMITS.position) {
    return null
  }
  return Math.round(v * 100) / 100
}

/** The first 8 numbers shared by both tuple kinds, or null when one is bad. */
function head(tuple: unknown): { values: number[]; rest: unknown[] } | null {
  if (!Array.isArray(tuple) || tuple.length < 8) return null
  const values = tuple.slice(0, 8)
  if (!values.every((v) => typeof v === 'number')) return null
  const [scene, group, config, tier] = values as number[]
  if (!isInt(scene, 0, MAX_ID) || !isInt(group, 1, MAX_ID) || !isInt(config, 1, MAX_ID)) {
    return null
  }
  if (!isInt(tier, 1, 5)) return null
  const x = position(values[4])
  const y = position(values[5])
  const z = position(values[6])
  if (x === null || y === null || z === null) return null
  return {
    values: [scene, group, config, tier, x, y, z, values[7] as number],
    rest: tuple.slice(8),
  }
}

/** Element 9: the gadget id, 0 when absent or not one (skipped, never a reason to drop). */
const gadgetOf = (rest: unknown[]): number => (isInt(rest[0], 1, MAX_ID) ? rest[0] : 0)

/**
 * Element 10 of an opened tuple: ONE array of item / count pairs. A
 * malformed one (a non-integer, an odd length, a count below 1, more than 32
 * pairs, an item id twice) is ignored as a whole. Sorted by item id.
 */
export function readDrops(value: unknown): number[] | undefined {
  if (!Array.isArray(value) || value.length === 0 || value.length % 2 !== 0) return undefined
  if (value.length / 2 > CHEST_LIMITS.dropPairs) return undefined
  const pairs: [number, number][] = []
  for (let i = 0; i < value.length; i += 2) {
    const id = value[i]
    const count = value[i + 1]
    if (!isInt(id, 1, MAX_ID) || !isInt(count, 1, MAX_DROP_COUNT)) return undefined
    pairs.push([id, count])
  }
  pairs.sort((a, b) => a[0] - b[0])
  for (let i = 1; i < pairs.length; i++) if (pairs[i]![0] === pairs[i - 1]![0]) return undefined
  return pairs.flat()
}

function readSeen(list: unknown): ChestSeen[] | null {
  if (!Array.isArray(list) || list.length > CHEST_LIMITS.seen) return null
  const out = new Map<string, ChestSeen>()
  for (const tuple of list) {
    const read = head(tuple)
    if (!read) return null
    const [scene, group, config, tier, x, y, z, state] = read.values as [
      number,
      number,
      number,
      number,
      number,
      number,
      number,
      number,
    ]
    // A 102 (opened) in `seen` breaks the contract: the list is not believed.
    if (!isInt(state, 0, MAX_STATE) || state === OPENED_STATE) return null
    // The same chest twice: the later one (the writer keeps the newest appearance).
    const key = `${group}:${config}`
    out.delete(key)
    out.set(key, { scene, group, config, tier, x, y, z, state, gadget: gadgetOf(read.rest) })
  }
  return [...out.values()]
}

function readOpened(list: unknown): ChestOpened[] | null {
  if (!Array.isArray(list) || list.length > CHEST_LIMITS.opened) return null
  const out = new Map<string, ChestOpened>()
  for (const tuple of list) {
    const read = head(tuple)
    if (!read) return null
    const [scene, group, config, tier, x, y, z, time] = read.values as [
      number,
      number,
      number,
      number,
      number,
      number,
      number,
      number,
    ]
    if (!isInt(time, 1, MAX_TIME)) return null
    const drops = readDrops(read.rest[1])
    const entry: ChestOpened = {
      scene,
      group,
      config,
      tier,
      x,
      y,
      z,
      time,
      gadget: gadgetOf(read.rest),
      ...(drops ? { drops } : {}),
    }
    // The same chest twice: its latest opening.
    const key = `${group}:${config}`
    const held = out.get(key)
    if (!held || time >= held.time) {
      out.delete(key)
      out.set(key, entry)
    }
  }
  return [...out.values()]
}

/**
 * An uploaded `gi_chests` after the contract's reader rules: tuples of at
 * least 8 numbers (the first 8 taken, element 9 the gadget id, element 10 of
 * an opening its drops; an element of another type is skipped), integers and
 * ranges as the contract says, at most 5,000 seen and 2,000 opened. One bad
 * entry drops its list (never the upload). A chest in both lists is opened
 * (an opening's time is the only time the file holds). Null when nothing
 * valid remains. Never throws.
 */
export function normalizeChests(input: unknown): NormalizedChests | null {
  try {
    if (input === null || typeof input !== 'object' || Array.isArray(input)) return null
    const raw = input as Record<string, unknown>
    const opened = raw.opened === undefined ? null : readOpened(raw.opened)
    let seen = raw.seen === undefined ? null : readSeen(raw.seen)
    if (seen && opened) {
      const open = new Set(opened.map((o) => `${o.group}:${o.config}`))
      seen = seen.filter((s) => !open.has(`${s.group}:${s.config}`))
    }
    const out: NormalizedChests = {}
    if (seen && seen.length > 0) out.seen = seen
    if (opened && opened.length > 0) out.opened = opened
    return out.seen || out.opened ? out : null
  } catch {
    return null
  }
}

/**
 * Scene 0 entries (Capture did not know the scene) take the scene of another
 * entry of the same group in this upload, else `knownGroupScenes` (group →
 * scene, from the store); else they stay 0 (they wait in the scene-0 row).
 */
export function resolveChestScenes(
  lists: NormalizedChests,
  knownGroupScenes: ReadonlyMap<number, number>,
): NormalizedChests {
  const own = new Map<number, number>()
  for (const entry of [...(lists.opened ?? []), ...(lists.seen ?? [])]) {
    if (entry.scene !== 0 && !own.has(entry.group)) own.set(entry.group, entry.scene)
  }
  const fix = <T extends { scene: number; group: number }>(entry: T): T => {
    if (entry.scene !== 0) return entry
    const scene = own.get(entry.group) ?? knownGroupScenes.get(entry.group) ?? 0
    return scene === 0 ? entry : { ...entry, scene }
  }
  const out: NormalizedChests = {}
  if (lists.seen) out.seen = lists.seen.map(fix)
  if (lists.opened) out.opened = lists.opened.map(fix)
  return out
}

/** A short stable hash of an upload's normalized part (what `map_chests.last_key` names). */
export const chestsFingerprint = (chests: NormalizedChests): Promise<string> =>
  sha256Hex128(`chests:1:${JSON.stringify(chests)}`)

// ------------------------------------------------------------------ the store

/**
 * One chest of the store. Its order is decided by ONE clock, `T`: the capture
 * time of the upload that mentioned it (the snapshot's own time, the PC's
 * clock), or the Worker's now for a hand change. Within one upload a chest is
 * in exactly one list, so its status is that of the newest upload that
 * mentions it (at equal `T`, opened). The opening's own packet time (the
 * server's clock) is kept for display only and never compared with a `T`.
 */
export interface ChestRecord {
  group: number
  config: number
  /** Place and tier: the newest observation's. */
  tier: number
  x: number
  y: number
  z: number
  /** The newest observation's status (at equal `T`, opened). */
  status: 'seen' | 'opened'
  /** `T` (unix s) of the newest observation. */
  at: number
  /**
   * Whether the newest observation of the current status was a hand change
   * (the map card's button): a chest "not opened" by hand is not a sighting.
   * A newer upload that mentions the chest clears it.
   */
  hand: boolean
  /** `T` of the newest Capture sighting of it closed, 0 when none (never written by a hand change). */
  seenAt: number
  /** That sighting's gadget state (0 when none). */
  state: number
  /**
   * `T` of the newest observation of it closed: a Capture sighting or a hand
   * "not opened" (at least `seenAt`), 0 when none. What decides the status
   * against the newest opening.
   */
  closedAt: number
  /** Opened: the opening's own time (unix s, display only); 0 when not opened. */
  openedAt: number
  /** The gadget id, 0 = unknown. */
  gadget: number
  /**
   * Opened: the item / count pairs of the newest opening observation that had
   * some, whatever opened it since (a hand opening keeps them); empty =
   * unknown, and always empty once it is seen closed again.
   */
  drops: number[]
  /** `T` of the observation those drops came with, 0 when there are none. */
  dropsAt: number
}

export const CHEST_STORE_FORMAT = 1

/** A scene's records, sorted by (group, config): what one blob holds. */
export type ChestScene = ChestRecord[]

/**
 * A chest's key in the merge's and the fit's in-memory maps: exact for any
 * group and config up to MAX_ID (a number key `group * 2^31 + config` passed
 * 2^53 for real 9-digit group ids and lost the config). Never stored.
 */
const chestKey = (r: { group: number; config: number }) => `${r.group}:${r.config}`

function writeVarint(out: number[], value: number): void {
  let v = value
  while (v >= 0x80) {
    out.push((v % 0x80) | 0x80)
    v = Math.floor(v / 0x80)
  }
  out.push(v)
}

const varintSize = (value: number): number => {
  let size = 1
  for (let v = value; v >= 0x80; v = Math.floor(v / 0x80)) size++
  return size
}

const zigzag = (v: number) => (v >= 0 ? v * 2 : -v * 2 - 1)
const unzigzag = (v: number) => (v % 2 === 0 ? v / 2 : -(v + 1) / 2)

class Reader {
  at: number
  constructor(
    readonly bytes: Uint8Array,
    at = 0,
  ) {
    this.at = at
  }
  varint(end = this.bytes.length): number {
    let value = 0
    let scale = 1
    for (let i = 0; i < 8; i++) {
      if (this.at >= end) throw new RangeError('cut short')
      const byte = this.bytes[this.at++]!
      value += (byte & 0x7f) * scale
      if (byte < 0x80) return value
      scale *= 0x80
    }
    throw new RangeError('varint too long')
  }
}

const sortScene = (records: ChestRecord[]) =>
  records.sort((a, b) => a.group - b.group || a.config - b.config)

/** A record's fields after its (group, config) and length. */
function restOf(r: ChestRecord): number[] {
  const rest: number[] = [(r.status === 'opened' ? 1 : 0) | (r.hand ? 2 : 0)]
  writeVarint(rest, r.tier)
  writeVarint(rest, zigzag(Math.round(r.x * 100)))
  writeVarint(rest, zigzag(Math.round(r.y * 100)))
  writeVarint(rest, zigzag(Math.round(r.z * 100)))
  writeVarint(rest, r.state)
  writeVarint(rest, r.at)
  writeVarint(rest, r.seenAt)
  writeVarint(rest, r.openedAt)
  writeVarint(rest, r.dropsAt)
  writeVarint(rest, r.gadget)
  writeVarint(rest, r.drops.length / 2)
  for (const n of r.drops) writeVarint(rest, n)
  writeVarint(rest, r.closedAt)
  return rest
}

/** A scene's blob (any order of records; one per chest). */
export function encodeChestStore(records: readonly ChestRecord[]): Uint8Array {
  const sorted = sortScene([...records])
  const body: number[] = []
  writeVarint(body, sorted.length)
  let previous = 0
  for (const r of sorted) {
    writeVarint(body, r.group - previous)
    previous = r.group
    writeVarint(body, r.config)
    const rest = restOf(r)
    writeVarint(body, rest.length)
    for (const b of rest) body.push(b)
  }
  const packed = deflate(Uint8Array.from(body))
  const out = new Uint8Array(1 + packed.length)
  out[0] = CHEST_STORE_FORMAT
  out.set(packed, 1)
  return out
}

/**
 * A scene's records from its blob; null for another format, damaged bytes,
 * or a body that would inflate past CHEST_LIMITS.inflated (never inflated
 * whole).
 */
export function decodeChestStore(bytes: Uint8Array): ChestRecord[] | null {
  if (bytes.length < 1 || bytes[0] !== CHEST_STORE_FORMAT) return null
  try {
    const body = inflateLimited(bytes.subarray(1), CHEST_LIMITS.inflated)
    if (body === null) return null
    const reader = new Reader(body)
    const count = reader.varint()
    // Every record takes at least 3 bytes: a larger count is not one.
    if (count > body.length) return null
    const out: ChestRecord[] = []
    let group = 0
    for (let i = 0; i < count; i++) {
      group += reader.varint()
      const config = reader.varint()
      const length = reader.varint()
      const end = reader.at + length
      if (end > body.length) return null
      const flags = body[reader.at++]
      if (flags === undefined || reader.at > end) return null
      const tier = reader.varint(end)
      const x = unzigzag(reader.varint(end)) / 100
      const y = unzigzag(reader.varint(end)) / 100
      const z = unzigzag(reader.varint(end)) / 100
      const state = reader.varint(end)
      const at = reader.varint(end)
      const seenAt = reader.varint(end)
      const openedAt = reader.varint(end)
      const dropsAt = reader.varint(end)
      const gadget = reader.varint(end)
      const pairs = reader.varint(end)
      if (pairs > CHEST_LIMITS.dropPairs) return null
      const drops: number[] = []
      for (let p = 0; p < pairs * 2; p++) drops.push(reader.varint(end))
      const closedAt = reader.varint(end)
      // Fields a later writer appended: skipped.
      reader.at = end
      const opened = (flags & 1) === 1
      const hand = (flags & 2) === 2
      if (group < 1 || config < 1 || at < 1) return null
      if (opened !== openedAt > 0 || (drops.length > 0) !== dropsAt > 0) return null
      if (closedAt < seenAt || at < closedAt) return null
      // Seen: its newest observation is the closed one, by hand exactly when no sighting is as new.
      if (!opened && (at !== closedAt || drops.length > 0 || hand !== closedAt > seenAt)) {
        return null
      }
      out.push({
        group,
        config,
        tier,
        x,
        y,
        z,
        status: opened ? 'opened' : 'seen',
        at,
        hand,
        seenAt,
        state,
        closedAt,
        openedAt,
        gadget,
        drops,
        dropsAt,
      })
    }
    if (reader.at !== body.length) return null
    return out
  } catch {
    return null
  }
}

/** Drops compared for a tie: known before unknown, then the larger list. */
function compareDrops(a: readonly number[], b: readonly number[]): number {
  if (a.length !== b.length) return a.length - b.length
  for (let i = 0; i < a.length; i++) if (a[i] !== b[i]) return a[i]! - b[i]!
  return 0
}

/** The newest observation first: `T`, then opened over seen, then a fixed order of the place. */
function compareNewest(a: ChestRecord, b: ChestRecord): number {
  return (
    a.at - b.at ||
    (a.status === 'opened' ? 1 : 0) - (b.status === 'opened' ? 1 : 0) ||
    a.tier - b.tier ||
    a.x - b.x ||
    a.y - b.y ||
    a.z - b.z
  )
}

/**
 * Two records of one chest as one. Each is a summary of observations
 * (uploads and hand changes), each picked by a total order, so the join is
 * commutative, associative and idempotent:
 * - status: opened when the newest opening's `T` is at least the newest
 *   closed observation's (`closedAt`; at equal `T`, opened); `at` the newest `T`;
 * - hand: opened, when every newest opening (at its `T`) was a hand one;
 *   seen, when no Capture sighting is as new as the newest closed
 *   observation (at an equal `T` the sighting wins);
 * - place and tier: the newest observation's;
 * - seenAt and state: the newest Capture sighting's;
 * - openedAt (display): the newest opening's own time (the larger at a tie);
 * - drops: while opened, those of the newest opening observation that had
 *   some and is not older than the newest closed observation (known pairs
 *   win a tie); closed after it, they are gone;
 * - gadget: once known it is kept (the larger id on a disagreement).
 */
export function joinChest(a: ChestRecord, b: ChestRecord): ChestRecord {
  const seenAt = Math.max(a.seenAt, b.seenAt)
  const closedAt = Math.max(a.closedAt, b.closedAt)
  const openAt = Math.max(a.status === 'opened' ? a.at : 0, b.status === 'opened' ? b.at : 0)
  const opened = openAt > 0 && openAt >= closedAt
  let hand = closedAt > seenAt
  let openedAt = 0
  let drops: readonly number[] = []
  let dropsAt = 0
  if (opened) {
    hand = true
    for (const r of [a, b]) {
      if (r.status === 'opened' && r.at === openAt) {
        openedAt = Math.max(openedAt, r.openedAt)
        hand &&= r.hand
      }
      if (r.dropsAt === 0 || r.dropsAt < closedAt) continue
      if (r.dropsAt > dropsAt || (r.dropsAt === dropsAt && compareDrops(r.drops, drops) > 0)) {
        drops = r.drops
        dropsAt = r.dropsAt
      }
    }
  }
  const place = compareNewest(a, b) >= 0 ? a : b
  const sighting =
    a.seenAt !== b.seenAt ? (a.seenAt > b.seenAt ? a : b) : a.state >= b.state ? a : b
  return {
    group: a.group,
    config: a.config,
    tier: place.tier,
    x: place.x,
    y: place.y,
    z: place.z,
    status: opened ? 'opened' : 'seen',
    at: Math.max(a.at, b.at),
    hand,
    seenAt,
    state: seenAt > 0 ? sighting.state : 0,
    closedAt,
    openedAt,
    gadget: Math.max(a.gadget, b.gadget),
    drops: [...drops],
    dropsAt,
  }
}

/** A `seen` entry of an upload captured at `T` (unix s) as a record. */
export const seenRecord = (entry: ChestSeen, T: number): ChestRecord => ({
  group: entry.group,
  config: entry.config,
  tier: entry.tier,
  x: entry.x,
  y: entry.y,
  z: entry.z,
  status: 'seen',
  at: T,
  hand: false,
  seenAt: T,
  state: entry.state,
  closedAt: T,
  openedAt: 0,
  gadget: entry.gadget,
  drops: [],
  dropsAt: 0,
})

/** An `opened` entry of an upload captured at `T` (unix s) as a record. */
export const openedRecord = (entry: ChestOpened, T: number): ChestRecord => ({
  group: entry.group,
  config: entry.config,
  tier: entry.tier,
  x: entry.x,
  y: entry.y,
  z: entry.z,
  status: 'opened',
  at: T,
  hand: false,
  seenAt: 0,
  state: 0,
  closedAt: 0,
  openedAt: entry.time,
  gadget: entry.gadget,
  drops: entry.drops ? [...entry.drops] : [],
  dropsAt: entry.drops ? T : 0,
})

/** Scene → its records: an account's whole store (or the part of it read). */
export type ChestStore = Map<number, ChestScene>

/** group → scene, from every record stored on a known scene. */
export function knownGroupScenes(store: ChestStore): Map<number, number> {
  const out = new Map<number, number>()
  for (const [scene, records] of [...store].sort((a, b) => a[0] - b[0])) {
    if (scene === 0) continue
    for (const r of records) if (!out.has(r.group)) out.set(r.group, scene)
  }
  return out
}

/** Scenes an upload's entries name (after resolution). */
export function chestScenes(lists: NormalizedChests): Set<number> {
  const out = new Set<number>()
  for (const entry of [...(lists.seen ?? []), ...(lists.opened ?? [])]) out.add(entry.scene)
  return out
}

/**
 * The entries an account may keep: scenes 0..CHEST_LIMITS.maxScene, and at
 * most CHEST_LIMITS.scenes rows with the ones it has (`rows`); new scenes are
 * taken in ascending order while there is room. `dropped` counts the entries
 * left out.
 */
export function keepChestScenes(
  lists: NormalizedChests,
  rows: ReadonlySet<number>,
): { kept: NormalizedChests; dropped: number } {
  const allowed = new Set<number>()
  let room = CHEST_LIMITS.scenes - rows.size
  for (const scene of [...chestScenes(lists)].sort((a, b) => a - b)) {
    if (scene > CHEST_LIMITS.maxScene) continue
    if (rows.has(scene)) allowed.add(scene)
    else if (room > 0) {
      allowed.add(scene)
      room--
    }
  }
  let dropped = 0
  const keep = <T extends { scene: number }>(list: T[] | undefined): T[] | undefined => {
    if (!list) return undefined
    const out = list.filter((entry) => allowed.has(entry.scene))
    dropped += list.length - out.length
    return out.length > 0 ? out : undefined
  }
  const kept: NormalizedChests = {}
  const seen = keep(lists.seen)
  const opened = keep(lists.opened)
  if (seen) kept.seen = seen
  if (opened) kept.opened = opened
  return { kept, dropped }
}

/**
 * `store` with an upload captured at `T` (unix s, the snapshot's own capture
 * time) merged in: scene 0 entries resolved first (resolveChestScenes), each
 * entry joined into its chest (joinChest), and records waiting on scene 0
 * moved to their scene once a record of their group has one. Returns the
 * new store; the input is not changed, and a scene the merge did not touch
 * keeps its very array. Merging the same upload twice changes nothing, and
 * uploads give the same store in any order (no limit is applied here:
 * fitChestScene does that when a scene is written).
 */
export function mergeChests(store: ChestStore, upload: NormalizedChests, T: number): ChestStore {
  const resolved = resolveChestScenes(upload, knownGroupScenes(store))
  const scenes = new Map<number, Map<string, ChestRecord>>()
  const sceneOf = (scene: number) => {
    let held = scenes.get(scene)
    if (!held) {
      held = new Map((store.get(scene) ?? []).map((r) => [chestKey(r), r]))
      scenes.set(scene, held)
    }
    return held
  }
  const put = (scene: number, record: ChestRecord) => {
    const held = sceneOf(scene)
    const key = chestKey(record)
    const was = held.get(key)
    held.set(key, was ? joinChest(was, record) : record)
  }
  for (const entry of resolved.seen ?? []) put(entry.scene, seenRecord(entry, T))
  for (const entry of resolved.opened ?? []) put(entry.scene, openedRecord(entry, T))

  // Records waiting on scene 0 whose group now has a scene.
  const waiting = scenes.get(0) ?? (store.has(0) && scenes.size > 0 ? sceneOf(0) : null)
  if (waiting && waiting.size > 0) {
    const out = new Map(store)
    for (const [scene, held] of scenes) out.set(scene, [...held.values()])
    const groups = knownGroupScenes(out)
    for (const [key, record] of [...waiting]) {
      const scene = groups.get(record.group)
      if (scene === undefined) continue
      waiting.delete(key)
      put(scene, record)
    }
  }

  const out: ChestStore = new Map(store)
  for (const [scene, held] of scenes) out.set(scene, sortScene([...held.values()]))
  return out
}

/** Oldest observation first (then a fixed order). */
const byAge = (a: ChestRecord, b: ChestRecord) =>
  a.at - b.at || a.group - b.group || a.config - b.config

/** Bytes a record's drops take in the body (an estimate's part). */
const dropsSize = (r: ChestRecord) =>
  r.drops.reduce((n, v) => n + varintSize(v), 0) + varintSize(r.drops.length / 2) - 1

/** Bytes a record takes in the body before compression (its group gap counted as 2). */
function recordSize(r: ChestRecord): number {
  const rest = restOf(r).length
  return 2 + varintSize(r.config) + varintSize(rest) + rest
}

export interface FittedChestScene {
  records: ChestRecord[]
  /** Their blob. */
  bytes: Uint8Array
  /** Records left out and drops lists emptied to fit. */
  trimmed: number
}

/**
 * A scene's records within the store's limits, with their blob: at most
 * CHEST_LIMITS.perScene records (the oldest seen-only records go first, then
 * the oldest openings) and a blob of at most CHEST_LIMITS.sceneBytes, for
 * which this order goes until it fits: seen-only records oldest `at` first,
 * then the drops of the oldest openings, then the oldest openings. Null when
 * it still does not fit after a few rounds (the scene is not written).
 */
export function fitChestScene(records: readonly ChestRecord[]): FittedChestScene | null {
  let kept = sortScene([...records])
  let trimmed = 0
  if (kept.length > CHEST_LIMITS.perScene) {
    const order = [
      ...kept.filter((r) => r.status === 'seen').sort(byAge),
      ...kept.filter((r) => r.status === 'opened').sort(byAge),
    ]
    const gone = new Set(order.slice(0, kept.length - CHEST_LIMITS.perScene).map(chestKey))
    kept = kept.filter((r) => !gone.has(chestKey(r)))
    trimmed += gone.size
  }
  let bytes = encodeChestStore(kept)
  if (bytes.length <= CHEST_LIMITS.sceneBytes) return { records: kept, bytes, trimmed }

  const openings = kept.filter((r) => r.status === 'opened').sort(byAge)
  const steps: { record: ChestRecord; strip: boolean }[] = [
    ...kept.filter((r) => r.status === 'seen').sort(byAge).map((record) => ({ record, strip: false })),
    ...openings.filter((r) => r.drops.length > 0).map((record) => ({ record, strip: true })),
    ...openings.map((record) => ({ record, strip: false })),
  ]
  let raw = kept.reduce((n, r) => n + recordSize(r), 0)
  let applied = 0
  const gone = new Set<string>()
  const stripped = new Set<string>()
  for (let round = 0; round < 8 && applied < steps.length; round++) {
    // Compressed bytes per raw byte, as the last blob had them.
    const target = (CHEST_LIMITS.sceneBytes * raw) / bytes.length
    do {
      const { record, strip } = steps[applied++]!
      const key = chestKey(record)
      if (strip) {
        stripped.add(key)
        raw -= dropsSize(record)
      } else {
        gone.add(key)
        raw -= stripped.has(key) ? recordSize(record) - dropsSize(record) : recordSize(record)
      }
    } while (applied < steps.length && raw > target * 0.97)
    const next = kept
      .filter((r) => !gone.has(chestKey(r)))
      .map((r) => (stripped.has(chestKey(r)) ? { ...r, drops: [], dropsAt: 0 } : r))
    bytes = encodeChestStore(next)
    if (bytes.length <= CHEST_LIMITS.sceneBytes) {
      return { records: next, bytes, trimmed: trimmed + applied }
    }
  }
  return null
}

/**
 * A hand change to one stored chest (the map card's button), as an
 * observation at the Worker's `now` (unix s) joined in, marked `hand`:
 * `opened` = an opening without drops (drops already known stay), `!opened`
 * = closed by hand (drops go; never a Capture sighting: `seenAt` and `state`
 * stay those of the last one). Its `T` is moved past the record's newest
 * observation when a clock ahead put that later than `now`, so the change
 * always takes. Null when nothing changes.
 */
export function handChest(record: ChestRecord, opened: boolean, now: number): ChestRecord | null {
  if (opened) {
    if (record.status === 'opened') return null
    return joinChest(record, handRecord(record, true, Math.max(now, record.at, 1)))
  }
  if (record.status === 'seen') return null
  return joinChest(record, handRecord(record, false, Math.max(now, record.at + 1)))
}

/**
 * A hand change at `T` = `at` as an observation of its own (what handChest
 * joins in), with the place, tier and gadget of `record`: an opening without
 * drops, or a close that is no sighting.
 */
export const handRecord = (record: ChestRecord, opened: boolean, at: number): ChestRecord => ({
  ...record,
  status: opened ? 'opened' : 'seen',
  at,
  hand: true,
  seenAt: 0,
  state: 0,
  closedAt: opened ? 0 : at,
  openedAt: opened ? at : 0,
  drops: [],
  dropsAt: 0,
})

/** How many records of a scene are opened. */
export const openedCount = (records: readonly ChestRecord[]): number =>
  records.reduce((n, r) => n + (r.status === 'opened' ? 1 : 0), 0)

// ------------------------------------------------------------------ answers

/** One scene of the store as answered: the blob in base64, its counts, when last changed (ms). */
export interface MapChestsScene {
  data: string
  count: number
  opened: number
  updatedAt: number
}

/** `GET /api/accounts/:id/map-chests`: every scene the account's store has, by scene id. */
export interface MapChestsResponse {
  scenes: Record<string, MapChestsScene>
}

/** `PATCH /api/accounts/:id/map-chests`: the scene's counts after the change. */
export interface MapChestsPatchResponse {
  scene: number
  count: number
  opened: number
  updatedAt: number
}
