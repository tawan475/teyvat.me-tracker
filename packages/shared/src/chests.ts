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
 * (varint), then the rest: a flags byte (bit 0 = opened), tier, x, y, z
 * (×100, zigzag varints), state, seenAt, openedAt (unix s, 0 = none),
 * gadget (0 = unknown), the drop pairs' count and the pairs (item id,
 * count). A reader takes the fields it knows and skips to the record's end:
 * fields appended later need no new format. A blob of another format, or a
 * damaged one, reads as null: never overwrite it.
 */

import { deflate, inflate } from './codec/deflate'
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
  /** Records one account keeps on one scene; past it the oldest seen-only ones go. */
  perScene: 20_000,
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

/** One chest of the store. */
export interface ChestRecord {
  group: number
  config: number
  tier: number
  x: number
  y: number
  z: number
  /** Opened: an opening stands (`openedAt` > 0). */
  status: 'seen' | 'opened'
  /** The gadget state of the newest capture that saw it closed (0 when none did). */
  state: number
  /** Unix s of the newest capture that saw it closed, 0 if none did. */
  seenAt: number
  /** Unix s of the opening that stands, 0 when it is not opened. */
  openedAt: number
  /** The gadget id, 0 = unknown. */
  gadget: number
  /** That opening's drops, item id / count pairs; empty = unknown. */
  drops: number[]
}

export const CHEST_STORE_FORMAT = 1

/** A scene's records, sorted by (group, config): what one blob holds. */
export type ChestScene = ChestRecord[]

const chestKey = (r: { group: number; config: number }) => r.group * 2 ** 31 + r.config

function writeVarint(out: number[], value: number): void {
  let v = value
  while (v >= 0x80) {
    out.push((v % 0x80) | 0x80)
    v = Math.floor(v / 0x80)
  }
  out.push(v)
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
    const rest: number[] = [r.status === 'opened' ? 1 : 0]
    writeVarint(rest, r.tier)
    writeVarint(rest, zigzag(Math.round(r.x * 100)))
    writeVarint(rest, zigzag(Math.round(r.y * 100)))
    writeVarint(rest, zigzag(Math.round(r.z * 100)))
    writeVarint(rest, r.state)
    writeVarint(rest, r.seenAt)
    writeVarint(rest, r.openedAt)
    writeVarint(rest, r.gadget)
    writeVarint(rest, r.drops.length / 2)
    for (const n of r.drops) writeVarint(rest, n)
    writeVarint(body, rest.length)
    for (const b of rest) body.push(b)
  }
  const packed = deflate(Uint8Array.from(body))
  const out = new Uint8Array(1 + packed.length)
  out[0] = CHEST_STORE_FORMAT
  out.set(packed, 1)
  return out
}

/** A scene's records from its blob; null for another format or damaged bytes. */
export function decodeChestStore(bytes: Uint8Array): ChestRecord[] | null {
  if (bytes.length < 1 || bytes[0] !== CHEST_STORE_FORMAT) return null
  try {
    const body = inflate(bytes.subarray(1))
    const reader = new Reader(body)
    const count = reader.varint()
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
      const seenAt = reader.varint(end)
      const openedAt = reader.varint(end)
      const gadget = reader.varint(end)
      const pairs = reader.varint(end)
      if (pairs > CHEST_LIMITS.dropPairs) return null
      const drops: number[] = []
      for (let p = 0; p < pairs * 2; p++) drops.push(reader.varint(end))
      // Fields a later writer appended: skipped.
      reader.at = end
      const opened = (flags & 1) === 1
      if (opened !== openedAt > 0 || group < 1 || config < 1) return null
      out.push({
        group,
        config,
        tier,
        x,
        y,
        z,
        status: opened ? 'opened' : 'seen',
        state,
        seenAt,
        openedAt,
        gadget,
        drops,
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

/** The position fields compared for a tie (any fixed order makes the merge order-free). */
function comparePlace(a: ChestRecord, b: ChestRecord): number {
  return a.tier - b.tier || a.x - b.x || a.y - b.y || a.z - b.z
}

/**
 * Two records of one chest as one (both are sets of observations; this is
 * their union, so merging is commutative, associative and idempotent):
 * - seenAt: the newest capture that saw it closed;
 * - an opening stands when no capture after it saw the chest closed again
 *   (openedAt ≥ seenAt; an opening and a closed sighting in the same second:
 *   the opening), the newest such opening; else it is forgotten;
 * - its drops: those of that opening (known ones win a tie);
 * - place and tier: the newest observation's; state: the newest sighting's;
 * - gadget: once known it is kept (the larger id on a disagreement).
 */
export function joinChest(a: ChestRecord, b: ChestRecord): ChestRecord {
  const seenAt = Math.max(a.seenAt, b.seenAt)
  const newest = Math.max(a.openedAt, b.openedAt)
  const openedAt = newest > 0 && newest >= seenAt ? newest : 0
  let drops: number[] = []
  if (openedAt > 0) {
    const from = [a, b].filter((r) => r.openedAt === openedAt)
    drops = from.reduce<number[]>(
      (best, r) => (compareDrops(r.drops, best) > 0 ? r.drops : best),
      [],
    )
  }
  const latestA = Math.max(a.seenAt, a.openedAt)
  const latestB = Math.max(b.seenAt, b.openedAt)
  const place = latestA !== latestB ? (latestA > latestB ? a : b) : comparePlace(a, b) >= 0 ? a : b
  const sighting =
    a.seenAt !== b.seenAt ? (a.seenAt > b.seenAt ? a : b) : a.state >= b.state ? a : b
  return {
    group: a.group,
    config: a.config,
    tier: place.tier,
    x: place.x,
    y: place.y,
    z: place.z,
    status: openedAt > 0 ? 'opened' : 'seen',
    state: sighting.seenAt > 0 ? sighting.state : 0,
    seenAt,
    openedAt,
    gadget: Math.max(a.gadget, b.gadget),
    drops: [...drops],
  }
}

/** A `seen` entry of a capture taken at `takenAt` (unix s) as a record. */
export const seenRecord = (entry: ChestSeen, takenAt: number): ChestRecord => ({
  group: entry.group,
  config: entry.config,
  tier: entry.tier,
  x: entry.x,
  y: entry.y,
  z: entry.z,
  status: 'seen',
  state: entry.state,
  seenAt: takenAt,
  openedAt: 0,
  gadget: entry.gadget,
  drops: [],
})

/** An `opened` entry as a record. */
export const openedRecord = (entry: ChestOpened): ChestRecord => ({
  group: entry.group,
  config: entry.config,
  tier: entry.tier,
  x: entry.x,
  y: entry.y,
  z: entry.z,
  status: 'opened',
  state: 0,
  seenAt: 0,
  openedAt: entry.time,
  gadget: entry.gadget,
  drops: entry.drops ? [...entry.drops] : [],
})

/** Scene → its records: an account's whole store. */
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

/** Past CHEST_LIMITS.perScene: the oldest seen-only records go first, then the oldest openings. */
function capped(records: ChestRecord[]): ChestRecord[] {
  if (records.length <= CHEST_LIMITS.perScene) return records
  const order = [...records].sort((a, b) => {
    const openA = a.openedAt > 0 ? 1 : 0
    const openB = b.openedAt > 0 ? 1 : 0
    return (
      openA - openB ||
      Math.max(a.seenAt, a.openedAt) - Math.max(b.seenAt, b.openedAt) ||
      a.group - b.group ||
      a.config - b.config
    )
  })
  const gone = new Set(order.slice(0, records.length - CHEST_LIMITS.perScene).map(chestKey))
  return records.filter((r) => !gone.has(chestKey(r)))
}

/**
 * `store` with an upload taken at `takenAt` (unix s, the snapshot's own
 * capture time) merged in: scene 0 entries resolved first
 * (resolveChestScenes), each entry joined into its chest (joinChest), and
 * records waiting on scene 0 moved to their scene once a record of their
 * group has one. Returns the new store; the input is not changed. Merging
 * the same upload twice changes nothing, and uploads of different capture
 * times give the same store in any order (below the per-scene cap).
 */
export function mergeChests(
  store: ChestStore,
  upload: NormalizedChests,
  takenAt: number,
): ChestStore {
  const resolved = resolveChestScenes(upload, knownGroupScenes(store))
  const scenes = new Map<number, Map<number, ChestRecord>>()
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
  for (const entry of resolved.seen ?? []) put(entry.scene, seenRecord(entry, takenAt))
  for (const entry of resolved.opened ?? []) put(entry.scene, openedRecord(entry))

  // Records waiting on scene 0 whose group now has a scene.
  const waiting = scenes.get(0) ?? (store.has(0) ? sceneOf(0) : null)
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
  for (const [scene, held] of scenes) out.set(scene, sortScene(capped([...held.values()])))
  return out
}

/**
 * A hand change to one stored chest (the map card's button): `opened`
 * records an opening now (`now` unix s; it keeps an opening that stands, and
 * it is never before the newest sighting), `!opened` brings it back to seen
 * as if a capture now saw it closed (so no older file re-opens it). Null when
 * nothing changes.
 */
export function handChest(record: ChestRecord, opened: boolean, now: number): ChestRecord | null {
  if (opened) {
    if (record.openedAt > 0) return null
    return {
      ...record,
      status: 'opened',
      openedAt: Math.max(now, record.seenAt, 1),
      drops: [],
    }
  }
  if (record.openedAt === 0) return null
  return {
    ...record,
    status: 'seen',
    seenAt: Math.max(now, record.openedAt + 1, record.seenAt),
    openedAt: 0,
    drops: [],
  }
}

/** How many records of a scene are opened. */
export const openedCount = (records: readonly ChestRecord[]): number =>
  records.reduce((n, r) => n + (r.openedAt > 0 ? 1 : 0), 0)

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

/** What an upload's answer says of the store after its merge (`ImportResponse.chests`). */
export interface ImportChests {
  seen: number
  opened: number
}
