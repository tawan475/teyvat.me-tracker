/**
 * Teyvat.me Capture's `gi_objects` (contract v1, 2026-12-10;
 * E:/gdt-playground/refs/map-p2/contract/gi-objects.md): the allow-listed
 * world objects one login showed in the player's own world (Seelie courts,
 * elemental monuments, torch puzzles, desert hourglasses, time trial
 * starters, rock piles, sand piles), each with the raw gadget state last
 * seen. The map uses them to UNMARK only (the user's rulings, 2026-12-10:
 * "Unmark only, all kinds"; Seelies by "Nearest Seelie marker"): an object
 * seen not done takes a wrong Found mark off its marker; nothing here ever
 * marks a marker found. Like `gi_chests` it is never stored in a snapshot:
 * each upload (or live send) is merged into ONE store per account and scene
 * (`map_objects` in gdt-map, one blob per row in the format here), the
 * newest sighting of each object winning. No zod here: the map page imports
 * this file (`@gdt/shared/map-objects`).
 *
 * Store format 1: byte 0 = 1, then the raw DEFLATE (codec/deflate.ts) of: the
 * record count (varint), then per record, sorted by (group, config): the
 * group's gap from the record before (varint; the first as is), the config
 * (varint), the length of the rest (varint), then the rest: a flags byte
 * (bit 0 = dismissed by hand, ObjectRecord.dismissed; bit 1 = made by hand,
 * ObjectRecord.hand, from 1.21.20; the other bits 0),
 * family, gadget (0 = unknown), x, y, z (×100, zigzag varints), state, at
 * (unix s). A reader takes the fields it knows and skips to the record's
 * end: fields appended later need no new format. But a Worker that does not
 * know an appended field (or a flag bit) drops it whenever it re-encodes a
 * scene (every merge does): once a Worker writes one, never roll back to a
 * Worker older than it.
 * A blob of another format, or a damaged one, reads as null: never
 * overwrite it.
 */

import { deflate, inflateLimited } from './codec/deflate'
import { sha256Hex128 } from './hash'
import { GOOD_LIMITS } from './import'

/**
 * The object families the contract names (element 10). A family this reader
 * does not know is skipped (a newer Capture may send more).
 */
export const OBJECT_FAMILIES = {
  seelieCourt: 1,
  elementalMonument: 2,
  torchPuzzle: 3,
  desertHourglass: 4,
  timeTrial: 5,
  rockPile: 6,
  sandPile: 7,
} as const
export type ObjectFamily = (typeof OBJECT_FAMILIES)[keyof typeof OBJECT_FAMILIES]

const KNOWN_FAMILIES: ReadonlySet<number> = new Set(Object.values(OBJECT_FAMILIES))

/** Whether `family` is one this reader knows. */
export const isObjectFamily = (family: number): family is ObjectFamily => KNOWN_FAMILIES.has(family)

/**
 * The raw gadget states that mean "not done", per family (contract
 * "Meaning"): a Seelie court that is empty (201, in between, is ignored), an
 * unlit monument, an unlit torch (or 901-903), an hourglass not turned
 * (0, 201, 202), a time trial not run; a rock pile or a sand pile is not done
 * whatever its state (it is gone once done). Every other state says nothing.
 */
export function objectNotDone(family: number, state: number): boolean {
  switch (family) {
    case OBJECT_FAMILIES.seelieCourt:
    case OBJECT_FAMILIES.elementalMonument:
    case OBJECT_FAMILIES.timeTrial:
      return state === 0
    case OBJECT_FAMILIES.torchPuzzle:
      return state === 0 || (state >= 901 && state <= 903)
    case OBJECT_FAMILIES.desertHourglass:
      return state === 0 || state === 201 || state === 202
    case OBJECT_FAMILIES.rockPile:
    case OBJECT_FAMILIES.sandPile:
      return true
    default:
      return false
  }
}

/** One object of an upload (contract tuple, its first 10 numbers). */
export interface ObjectSeen {
  /** 0: Capture did not know the scene. */
  scene: number
  group: number
  config: number
  /** 0 = unknown. */
  gadget: number
  /** Game units, 2 decimals (y is height). */
  x: number
  y: number
  z: number
  /** The raw gadget state last seen, 0-65535. */
  state: number
  /** Unix s of that sighting or change. */
  time: number
  family: ObjectFamily
}

/** An upload's `gi_objects` after the reader's rules; never an empty list. */
export interface NormalizedObjects {
  seen: ObjectSeen[]
}

/** The reader's and the store's limits. */
export const OBJECT_LIMITS = {
  /** Tuples one upload may hold (the contract's cap); past it the list is dropped. */
  seen: GOOD_LIMITS.objects,
  /** Records one account keeps on one scene; past it the oldest go (fitObjectScene). */
  perScene: 12_000,
  /** A scene's blob at most. */
  sceneBytes: 1_000_000,
  /** A blob's body is never inflated past this (decodeObjectStore reads it as null). */
  inflated: 4_000_000,
  /** `map_objects` rows one account has at most; entries of a scene past them are dropped. */
  scenes: 64,
  /** The highest scene id kept (as `map_chests`). */
  maxScene: 99_999,
  /** A position's largest size in game units (stored ×100 as a varint). */
  position: 1_000_000_000,
} as const

const MAX_ID = 2 ** 31 - 1
const MAX_TIME = 2 ** 32
const MAX_STATE = 65_535
const MAX_FAMILY = 65_535

const isInt = (v: unknown, min: number, max: number): v is number =>
  typeof v === 'number' && Number.isInteger(v) && v >= min && v <= max

function position(v: unknown): number | null {
  if (typeof v !== 'number' || !Number.isFinite(v) || Math.abs(v) > OBJECT_LIMITS.position) {
    return null
  }
  return Math.round(v * 100) / 100
}

/**
 * One tuple: its first 10 numbers (fewer, or a non-number among them, is
 * bad: null); later elements are skipped. `skip` when it is valid but of a
 * family this reader does not know.
 */
function readTuple(tuple: unknown): ObjectSeen | 'skip' | null {
  if (!Array.isArray(tuple) || tuple.length < 10) return null
  const values = tuple.slice(0, 10)
  if (!values.every((v) => typeof v === 'number')) return null
  const [scene, group, config, gadget, , , , state, time, family] = values as number[]
  if (!isInt(scene, 0, MAX_ID) || !isInt(group, 1, MAX_ID) || !isInt(config, 1, MAX_ID)) {
    return null
  }
  if (!isInt(gadget, 0, MAX_ID) || !isInt(state, 0, MAX_STATE) || !isInt(time, 1, MAX_TIME)) {
    return null
  }
  if (!isInt(family, 1, MAX_FAMILY)) return null
  const x = position(values[4])
  const y = position(values[5])
  const z = position(values[6])
  if (x === null || y === null || z === null) return null
  if (!isObjectFamily(family)) return 'skip'
  return { scene, group, config, gadget, x, y, z, state, time, family }
}

/**
 * An uploaded `gi_objects` after the contract's reader rules: `{seen}` of at
 * most 4,000 tuples of at least 10 numbers each (integers and ranges as the
 * contract says, x/y/z finite). A tuple of a family this reader does not
 * know is skipped; one bad tuple drops the list (the key, never the upload).
 * The same object twice: its newest sighting. Null when the value is bad;
 * `{seen: []}` when it is valid but holds nothing this reader keeps. Never
 * throws.
 */
export function readObjects(input: unknown): NormalizedObjects | null {
  try {
    if (input === null || typeof input !== 'object' || Array.isArray(input)) return null
    const list = (input as Record<string, unknown>).seen
    if (list === undefined) return { seen: [] }
    if (!Array.isArray(list) || list.length > OBJECT_LIMITS.seen) return null
    const out = new Map<string, ObjectSeen>()
    for (const tuple of list) {
      const read = readTuple(tuple)
      if (read === null) return null
      if (read === 'skip') continue
      const key = `${read.scene}:${read.group}:${read.config}`
      const held = out.get(key)
      if (!held || read.time >= held.time) out.set(key, read)
    }
    return { seen: [...out.values()] }
  } catch {
    return null
  }
}

/** `readObjects`, null also when nothing is kept (the import's reader: absent = none). */
export function normalizeObjects(input: unknown): NormalizedObjects | null {
  const read = readObjects(input)
  return read && read.seen.length > 0 ? read : null
}

/** A short stable hash of an upload's normalized part (what `map_objects.last_key` names). */
export const objectsFingerprint = (objects: NormalizedObjects): Promise<string> =>
  sha256Hex128(`objects:1:${JSON.stringify(objects)}`)

// ------------------------------------------------------------------ the store

/** One object of the store: its newest observation (a Capture sighting, or a hand dismissal). */
export interface ObjectRecord {
  group: number
  config: number
  family: number
  gadget: number
  x: number
  y: number
  z: number
  /** The newest Capture sighting's state (a hand dismissal keeps it). */
  state: number
  /** Unix s of the newest observation. */
  at: number
  /**
   * Dismissed by hand ("Mark found" on the map while this object kept its
   * marker unmarked): it unmarks nothing. A newer sighting in the SAME state
   * keeps it dismissed (the next login sees the object as it was when the
   * player said it is done), a sighting in another state ends the dismissal
   * (joinObject). Flags bit 0 in the blob.
   */
  dismissed: boolean
  /**
   * Made by hand (from 1.21.20): "Mark found" on a map pin that players'
   * Capture saw (the shared object list) while this account's own Capture
   * never did. No sighting: never counted in the shared object list; a
   * Capture sighting newer than it replaces it, an older one goes under it
   * as a dismissed sighting (joinObject). Always
   * `dismissed` (found) while it exists; "Mark not found" deletes it. Flags
   * bit 1 in the blob; absent on every other record. A Worker older than
   * 1.21.20 drops the bit when it re-encodes the scene (the record then reads
   * as a dismissed sighting).
   */
  hand?: boolean
}

export const OBJECT_STORE_FORMAT = 1

/** Whether a stored object takes the Found mark off its marker now. */
export const recordUnmarks = (record: ObjectRecord): boolean =>
  !record.dismissed && objectNotDone(record.family, record.state)

const objectKey = (r: { group: number; config: number }) => `${r.group}:${r.config}`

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

function readVarint(bytes: Uint8Array, at: { i: number }, end: number): number {
  let value = 0
  let scale = 1
  for (let n = 0; n < 8; n++) {
    if (at.i >= end) throw new RangeError('cut short')
    const byte = bytes[at.i++]!
    value += (byte & 0x7f) * scale
    if (byte < 0x80) return value
    scale *= 0x80
  }
  throw new RangeError('varint too long')
}

const sortScene = (records: ObjectRecord[]) =>
  records.sort((a, b) => a.group - b.group || a.config - b.config)

function restOf(r: ObjectRecord): number[] {
  const rest: number[] = [(r.dismissed ? 1 : 0) | (r.hand ? 2 : 0)]
  writeVarint(rest, r.family)
  writeVarint(rest, r.gadget)
  writeVarint(rest, zigzag(Math.round(r.x * 100)))
  writeVarint(rest, zigzag(Math.round(r.y * 100)))
  writeVarint(rest, zigzag(Math.round(r.z * 100)))
  writeVarint(rest, r.state)
  writeVarint(rest, r.at)
  return rest
}

/** A scene's blob (any order of records; one per object). */
export function encodeObjectStore(records: readonly ObjectRecord[]): Uint8Array {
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
  out[0] = OBJECT_STORE_FORMAT
  out.set(packed, 1)
  return out
}

/** A scene's records from its blob; null for another format, damaged bytes or a body past the limit. */
export function decodeObjectStore(bytes: Uint8Array): ObjectRecord[] | null {
  if (bytes.length < 1 || bytes[0] !== OBJECT_STORE_FORMAT) return null
  try {
    const body = inflateLimited(bytes.subarray(1), OBJECT_LIMITS.inflated)
    if (body === null) return null
    const at = { i: 0 }
    const count = readVarint(body, at, body.length)
    if (count > body.length) return null
    const out: ObjectRecord[] = []
    let group = 0
    for (let n = 0; n < count; n++) {
      group += readVarint(body, at, body.length)
      const config = readVarint(body, at, body.length)
      const length = readVarint(body, at, body.length)
      const end = at.i + length
      if (end > body.length || length < 1) return null
      const flags = body[at.i++]!
      const family = readVarint(body, at, end)
      const gadget = readVarint(body, at, end)
      const x = unzigzag(readVarint(body, at, end)) / 100
      const y = unzigzag(readVarint(body, at, end)) / 100
      const z = unzigzag(readVarint(body, at, end)) / 100
      const state = readVarint(body, at, end)
      const time = readVarint(body, at, end)
      // Fields a later writer appended: skipped.
      at.i = end
      if (group < 1 || config < 1 || time < 1) return null
      out.push({
        group,
        config,
        family,
        gadget,
        x,
        y,
        z,
        state,
        at: time,
        dismissed: (flags & 1) === 1,
        ...((flags & 2) === 2 ? { hand: true } : {}),
      })
    }
    if (at.i !== body.length) return null
    return out
  } catch {
    return null
  }
}

/**
 * The newer of two observations of one object: the later `at`; at an equal
 * `at` a dismissal, then the higher state, then a fixed order of the rest.
 */
function compareObservations(a: ObjectRecord, b: ObjectRecord): number {
  return (
    a.at - b.at ||
    Number(a.dismissed) - Number(b.dismissed) ||
    a.state - b.state ||
    a.family - b.family ||
    a.gadget - b.gadget ||
    a.x - b.x ||
    a.y - b.y ||
    a.z - b.z
  )
}

/**
 * Two records of one object as one: the newest observation
 * (compareObservations), kept dismissed when the older one was dismissed and
 * the newer one shows the same state (the object as it was when the player
 * dismissed it); a sighting in another state ends the dismissal.
 * Commutative and idempotent. The store keeps only the newest observation,
 * so a state change that arrives after a newer same-state sighting no
 * longer ends a dismissal that sighting kept.
 *
 * A record made by hand (`hand`: no sighting) gives way to a Capture
 * sighting NEWER than it (a later `at`): the sighting then decides (seen not
 * done, the pin is not found again). A sighting as old or older keeps the
 * hand mark: the record becomes that sighting dismissed at the mark's time
 * (no longer `hand`), as if the sighting came first and the player marked it
 * found after.
 */
export function joinObject(a: ObjectRecord, b: ObjectRecord): ObjectRecord {
  if (!!a.hand !== !!b.hand) {
    const [made, seen] = a.hand ? [a, b] : [b, a]
    if (seen.at > made.at) return seen
    return { ...seen, at: made.at, dismissed: true }
  }
  const [newer, older] = compareObservations(a, b) >= 0 ? [a, b] : [b, a]
  if (newer.dismissed || !older.dismissed || older.state !== newer.state) return newer
  return { ...newer, dismissed: true }
}

/** An upload's object as a record. */
export const objectRecord = (entry: ObjectSeen): ObjectRecord => ({
  group: entry.group,
  config: entry.config,
  family: entry.family,
  gadget: entry.gadget,
  x: entry.x,
  y: entry.y,
  z: entry.z,
  state: entry.state,
  at: entry.time,
  dismissed: false,
})

/**
 * A hand dismissal of one stored object (the map's "Mark found" on a marker
 * it kept unmarked), as an observation at the Worker's `now` (unix s): moved
 * past the record's own time when a clock ahead put that later, so it always
 * takes. The record and its state stay, so later sightings in that state
 * stay dismissed (joinObject). Null when it is dismissed already.
 */
export function clearObject(record: ObjectRecord, now: number): ObjectRecord | null {
  if (record.dismissed) return null
  return { ...record, dismissed: true, at: Math.max(now, record.at + 1) }
}

/**
 * Whether the account's own record shows its object found on a map pin of
 * its own (an object no marker of the seed has, from 1.21.20): a hand record
 * while it is dismissed; a sighting dismissed by hand, or seen in a state that
 * is not "not done" (objectNotDone). A rock or sand pile is never done by its
 * state: only by hand.
 */
export const recordFound = (record: ObjectRecord): boolean =>
  record.dismissed || (!record.hand && !objectNotDone(record.family, record.state))

/**
 * "Mark found" on a pin of an object the account has no record of: a record
 * made by hand at `now` (unix s) with the shared list's family and place.
 */
export const handObject = (
  object: Pick<ObjectRecord, 'group' | 'config' | 'family' | 'gadget' | 'x' | 'y' | 'z'>,
  now: number,
): ObjectRecord => ({
  group: object.group,
  config: object.config,
  family: object.family,
  gadget: object.gadget,
  x: object.x,
  y: object.y,
  z: object.z,
  state: 0,
  at: Math.max(1, now),
  dismissed: true,
  hand: true,
})

/**
 * "Mark not found" on a pin of `record` by hand: a hand record goes (null),
 * a sighting dismissed by hand is no longer dismissed (moved past its own
 * time like clearObject). Undefined when there is nothing to take back: a
 * record Capture saw done stays found (as a chest Capture saw opened).
 */
export function unclearObject(record: ObjectRecord, now: number): ObjectRecord | null | undefined {
  if (record.hand) return null
  if (!record.dismissed) return undefined
  return { ...record, dismissed: false, at: Math.max(now, record.at + 1) }
}

/** Scene → its records: an account's whole store (or the part read). */
export type ObjectStore = Map<number, ObjectRecord[]>

/** group → scene, from every record on a known scene (the lowest scene first). */
export function objectGroupScenes(store: ObjectStore): Map<number, number> {
  const out = new Map<number, number>()
  for (const [scene, records] of [...store].sort((a, b) => a[0] - b[0])) {
    if (scene === 0) continue
    for (const r of records) if (!out.has(r.group)) out.set(r.group, scene)
  }
  return out
}

/**
 * `store` with an upload merged in: scene 0 entries take the scene of
 * another entry of their group in the upload, else the store's; the rest
 * wait on scene 0 and move once their group has a scene. Each entry is
 * joined into its object (joinObject). Scenes past OBJECT_LIMITS (above
 * maxScene, or new ones past `scenes` rows) are dropped and counted. Returns
 * the new store (the input unchanged; a scene not touched keeps its array).
 *
 * `store` may be only part of the account's rows (the Worker reads only the
 * scenes the upload names and scene 0: objectScenesRead); `rows` is then how
 * many rows the account has in all, for the scene limit. A scene 0 entry
 * whose group's scene was not read waits on scene 0 until it is.
 */
export function mergeObjects(
  store: ObjectStore,
  upload: NormalizedObjects,
  rows = store.size,
): { store: ObjectStore; dropped: number } {
  const known = objectGroupScenes(store)
  for (const entry of upload.seen) {
    if (entry.scene !== 0 && !known.has(entry.group)) known.set(entry.group, entry.scene)
  }
  const touched = new Map<number, Map<string, ObjectRecord>>()
  const sceneOf = (scene: number) => {
    let held = touched.get(scene)
    if (!held) {
      held = new Map((store.get(scene) ?? []).map((r) => [objectKey(r), r]))
      touched.set(scene, held)
    }
    return held
  }
  let held = Math.max(rows, store.size)
  let dropped = 0
  const allowed = (scene: number): boolean => {
    if (scene > OBJECT_LIMITS.maxScene) return false
    if (store.has(scene) || touched.has(scene)) return true
    if (held >= OBJECT_LIMITS.scenes) return false
    held++
    return true
  }
  const put = (scene: number, record: ObjectRecord): boolean => {
    if (!allowed(scene)) return false
    const held = sceneOf(scene)
    const key = objectKey(record)
    const was = held.get(key)
    held.set(key, was ? joinObject(was, record) : record)
    return true
  }
  const sorted = [...upload.seen].sort((a, b) => a.scene - b.scene)
  for (const entry of sorted) {
    const scene = entry.scene !== 0 ? entry.scene : (known.get(entry.group) ?? 0)
    if (!put(scene, objectRecord(entry))) dropped++
  }
  // Records waiting on scene 0 whose group now has a scene.
  if (store.has(0) || touched.has(0)) {
    const waiting = sceneOf(0)
    for (const [key, record] of [...waiting]) {
      const scene = known.get(record.group)
      if (scene === undefined) continue
      if (!put(scene, record)) continue
      waiting.delete(key)
    }
  }
  const out: ObjectStore = new Map(store)
  for (const [scene, held] of touched) out.set(scene, sortScene([...held.values()]))
  return { store: out, dropped }
}

/**
 * The scenes a merge of `upload` reads: every scene its entries name (up to
 * maxScene) and scene 0, where entries without one wait. Ascending.
 */
export function objectScenesRead(upload: NormalizedObjects): number[] {
  const scenes = new Set<number>([0])
  for (const entry of upload.seen) {
    if (entry.scene <= OBJECT_LIMITS.maxScene) scenes.add(entry.scene)
  }
  return [...scenes].sort((a, b) => a - b)
}

/**
 * A scene's records within the store's limits, with their blob: at most
 * OBJECT_LIMITS.perScene records and OBJECT_LIMITS.sceneBytes bytes, the
 * oldest observations going first. Null when it still does not fit.
 */
export function fitObjectScene(
  records: readonly ObjectRecord[],
): { records: ObjectRecord[]; bytes: Uint8Array; trimmed: number } | null {
  let kept = sortScene([...records])
  let trimmed = 0
  if (kept.length > OBJECT_LIMITS.perScene) {
    const byAge = [...kept].sort((a, b) => a.at - b.at || a.group - b.group || a.config - b.config)
    const gone = new Set(byAge.slice(0, kept.length - OBJECT_LIMITS.perScene).map(objectKey))
    kept = kept.filter((r) => !gone.has(objectKey(r)))
    trimmed = gone.size
  }
  for (let round = 0; round < 8; round++) {
    const bytes = encodeObjectStore(kept)
    if (bytes.length <= OBJECT_LIMITS.sceneBytes) return { records: kept, bytes, trimmed }
    const cut = Math.ceil(kept.length * (1 - (OBJECT_LIMITS.sceneBytes / bytes.length) * 0.95))
    const order = [...kept].sort((a, b) => a.at - b.at || a.group - b.group || a.config - b.config)
    const gone = new Set(order.slice(0, Math.max(1, cut)).map(objectKey))
    kept = kept.filter((r) => !gone.has(objectKey(r)))
    trimmed += gone.size
  }
  return null
}

// ------------------------------------------------------------------ answers

/** One scene of the store as answered: the blob in base64, its count, when last changed (ms). */
export interface MapObjectsScene {
  data: string
  count: number
  updatedAt: number
}

/** `GET /api/accounts/:id/map-objects`: every scene the account's store has, by scene id. */
export interface MapObjectsResponse {
  scenes: Record<string, MapObjectsScene>
}

/** At most this many objects one hand clear names. */
export const MAX_OBJECT_CLEARS = 64

// ------------------------------------------------------------------ the shared list (1.21.20)

/**
 * Accounts that must have seen an object before it shows on everyone's map
 * as a pin of its own (the user's rule, 2026-12-12: "3 different accounts").
 */
export const POOL_OBJECT_MIN_ACCOUNTS = 3

/** One object's part of the shared list, from one account's row: what it was and where (rounded). */
export interface PoolObject {
  family: number
  gadget: number
  x: number
  y: number
  z: number
}

/**
 * The families the shared list counts: every family a map pin can be made
 * for. The desert hourglass is left out: no marker kind holds hourglasses,
 * so the map could never draw one.
 */
export const POOL_OBJECT_FAMILIES: ReadonlySet<number> = new Set(
  Object.values(OBJECT_FAMILIES).filter((f) => f !== OBJECT_FAMILIES.desertHourglass),
)

/**
 * A row's part of the shared list (`map_pool_objects`): every object of a
 * known scene its account's own Capture saw (done or not: a state is one
 * player's progress and never counted), never a record made by hand, by key
 * `group:config`. Empty for scene 0.
 */
export function objectContribution(
  scene: number,
  records: readonly ObjectRecord[] | null,
): Map<string, PoolObject> {
  const out = new Map<string, PoolObject>()
  if (!records || scene <= 0) return out
  for (const r of records) {
    if (r.hand || !POOL_OBJECT_FAMILIES.has(r.family)) continue
    out.set(objectKey(r), {
      family: r.family,
      gadget: r.gadget,
      x: Math.round(r.x),
      y: Math.round(r.y),
      z: Math.round(r.z),
    })
  }
  return out
}

/** One object's change in the shared list: `seen` +1 (a row took it) or -1 (a row left it). */
export interface PoolObjectDelta {
  s: number
  k: string
  f: number
  g: number
  x: number
  y: number
  z: number
  seen: number
}

/**
 * The shared list's change when a row's part goes from `before` to `after`
 * (either null: no part, as a row not pooled), added to `into` (a new
 * list; `into` is left as it is): +1 for an object only `after` has, -1 for
 * one only `before` has. The same key twice (several rows of one batch) is
 * summed; a key whose sum is 0 is left out.
 */
export function addObjectDelta(
  into: PoolObjectDelta[],
  scene: number,
  before: ReadonlyMap<string, PoolObject> | null,
  after: ReadonlyMap<string, PoolObject> | null,
): PoolObjectDelta[] {
  const out = [...into]
  const at = new Map(out.map((d, i) => [`${d.s}|${d.k}`, i]))
  const add = (key: string, part: PoolObject, seen: number) => {
    const i = at.get(`${scene}|${key}`)
    if (i !== undefined) {
      out[i] = { ...out[i]!, seen: out[i]!.seen + seen }
      return
    }
    at.set(`${scene}|${key}`, out.length)
    out.push({
      s: scene,
      k: key,
      f: part.family,
      g: part.gadget,
      x: part.x,
      y: part.y,
      z: part.z,
      seen,
    })
  }
  for (const [key, part] of after ?? []) if (!before?.has(key)) add(key, part, 1)
  for (const [key, part] of before ?? []) if (!after?.has(key)) add(key, part, -1)
  return out.filter((d) => d.seen !== 0)
}

/** One object of the public list: [key `group:config`, family, x, y, z] (game units, rounded). */
export type PoolObjectRow = [key: string, family: number, x: number, y: number, z: number]

/**
 * `GET /api/map/objects/:scene`: the scene's objects seen by at least
 * POOL_OBJECT_MIN_ACCOUNTS accounts. Never an account, a state or a time.
 */
export interface MapPoolObjectsResponse {
  objects: PoolObjectRow[]
}

/** `PATCH /api/accounts/:id/map-objects`: the scene's count after the clear and how many it cleared. */
export interface MapObjectsPatchResponse {
  scene: number
  count: number
  cleared: number
  updatedAt: number
}
