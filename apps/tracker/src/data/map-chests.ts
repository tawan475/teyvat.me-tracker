/**
 * The chests Teyvat.me Capture saw on the map (`gi_chests`, merged into one
 * store per account and scene: `@gdt/shared/chests`), the browser's side:
 * each stored chest matched to a seed marker by position, what the map shows
 * per marker (the store decides where it has the chest, the hand marks
 * elsewhere: swarm-log D27), the chests no marker took ("own chests", drawn
 * as pins of their own), the card's facts and the bulk mark's selection.
 * Pure (the tests' project has no DOM): components/map/use-map-chests.ts and
 * MapPage run it.
 */

import { decodeChestStore, type ChestRecord } from '@gdt/shared/chests'
import { fromBase64 } from '@gdt/shared/base64'
import { REMARKABLE_LOOK, chestLook } from '@gdt/shared/map-pool'
import { markerGroup, type MarkerGroup, type MarkerKind, type MarkerKinds } from './map-markers'
import { matchChestColumns, type ChestCandidates, type ChestMatchColumns } from './chest-match'
import type { FloorOf } from './map-pin-floor'

// ---- the store ----------------------------------------------------------------------------

/** One scene's blob as answered (base64), decoded; null when unreadable (another format, damaged). */
export function decodeChestScene(data: string): ChestRecord[] | null {
  const bytes = fromBase64(data)
  return bytes ? decodeChestStore(bytes) : null
}

/**
 * The account's chest store as answered, every scene decoded by `decode`
 * (`between` runs after each scene; false stops: null). `readable` is false
 * when any scene could not be decoded: the store is then not readable as a
 * whole (the bulk mark waits), never a scene with no chests.
 */
export async function readChestScenes(
  scenes: Record<string, { data: string }>,
  decode: (bytes: Uint8Array) => Promise<ChestRecord[] | null>,
  between: () => Promise<boolean>,
): Promise<{ scenes: Map<number, readonly ChestRecord[]>; readable: boolean } | null> {
  const out = new Map<number, readonly ChestRecord[]>()
  let readable = true
  for (const [scene, row] of Object.entries(scenes)) {
    const bytes = fromBase64(row.data)
    const records = bytes ? await decode(bytes) : null
    if (!records) readable = false
    else if (records.length) out.set(Number(scene), records)
    if (!(await between())) return null
  }
  return { scenes: out, readable }
}

// ---- matching ---------------------------------------------------------------------------

export { CHEST_MATCH_DISTANCE, CHEST_MATCH_FAR, type ChestCandidates } from './chest-match'

/**
 * The marker groups a stored chest can be: the chests, and the puzzles
 * (HoYoLAB's "Puzzle Chest" group: every point of it marks a chest reached
 * by a puzzle, which is why its kinds draw the chest icon).
 */
export const CHEST_GROUPS: readonly string[] = ['chests', 'puzzles']

/**
 * Each seed chest kind's look (chestLook's numbers): `chest.remarkable` 5,
 * a `chests` kind with a tier 1..4 that tier. Kinds missing here (puzzles,
 * the Shrine of Depths) are no chest of a look: the second matching pass
 * never gives them a chest (chest-match.ts `matchChestColumns`).
 */
export function chestKindLooks(
  kinds: readonly Pick<MarkerKind, 'id' | 'group' | 'ref' | 'tier'>[],
): Map<number, number> {
  const out = new Map<number, number>()
  for (const kind of kinds) {
    if (kind.ref === 'chest.remarkable') out.set(kind.id, REMARKABLE_LOOK)
    else if (kind.group === 'chests' && kind.tier && kind.tier >= 1 && kind.tier <= 4) {
      out.set(kind.id, kind.tier)
    }
  }
  return out
}

/**
 * The markers a chest may be: every marker of `groups` (the map's loaded
 * chests and puzzles files), on every floor. The match never depends on the
 * floor picked (that only dims pins), so it is made once per scene. With
 * `looks` (`chestKindLooks`) each marker carries its kind's look, which the
 * second matching pass needs.
 */
export function chestCandidates(
  groups: readonly (MarkerGroup | undefined)[],
  looks?: ReadonlyMap<number, number>,
): ChestCandidates {
  let length = 0
  for (const group of groups) length += group?.length ?? 0
  const out: ChestCandidates = {
    n: new Int32Array(length),
    x: new Float32Array(length),
    z: new Float32Array(length),
    floor: new Int32Array(length),
  }
  let at = 0
  for (const group of groups) {
    if (!group) continue
    out.n.set(group.n, at)
    out.x.set(group.x, at)
    out.z.set(group.z, at)
    out.floor.set(group.floor, at)
    if (looks) {
      const look = (out.look ??= new Uint8Array(length))
      for (let i = 0; i < group.length; i++) look[at + i] = looks.get(group.kind[i]!) ?? 0
    }
    at += group.length
  }
  if (looks && !out.look) out.look = new Uint8Array(length)
  return out
}

/** Which stored chests are which markers. */
export interface ChestMatch {
  /** Marker number → the index of its chest in the scene's records. */
  byMarker: Map<number, number>
  /** Indices of the records no marker took, in the store's order: the own chests. */
  own: number[]
}

/** The records' positions as the matcher's columns, and each one's look (`chestLook`, for the second pass). */
export function chestPositions(
  records: readonly (Pick<ChestRecord, 'x' | 'z'> &
    Partial<Pick<ChestRecord, 'tier' | 'gadget'>>)[],
): {
  x: Float64Array
  z: Float64Array
  look: Uint8Array
} {
  const x = new Float64Array(records.length)
  const z = new Float64Array(records.length)
  const look = new Uint8Array(records.length)
  records.forEach((r, i) => {
    x[i] = r.x
    z[i] = r.z
    look[i] = r.tier === undefined ? 0 : chestLook({ tier: r.tier, gadget: r.gadget ?? 0 })
  })
  return { x, z, look }
}

/** The matcher's columns as a ChestMatch. */
export function chestMatchOf(columns: ChestMatchColumns): ChestMatch {
  const byMarker = new Map<number, number>()
  for (let i = 0; i < columns.marker.length; i++)
    byMarker.set(columns.marker[i]!, columns.chest[i]!)
  return { byMarker, own: Array.from(columns.own) }
}

/**
 * Matches a scene's stored chests to markers by position (chest-match.ts
 * `matchChestColumns`: over every floor, stacked markers on other floors
 * never in the way; the second, far pass by look when `markers` carry
 * looks). On the calling thread: the page runs big stores in the decode
 * worker (data/decode.ts `matchChestsOffThread`).
 */
export function matchChests(
  records: readonly (Pick<ChestRecord, 'x' | 'z'> &
    Partial<Pick<ChestRecord, 'tier' | 'gadget'>>)[],
  markers: ChestCandidates,
): ChestMatch {
  const { x, z, look } = chestPositions(records)
  return chestMatchOf(matchChestColumns(x, z, markers, undefined, look))
}

/**
 * Whether two lists of records have the same chests at the same places in
 * the same order (a hand change replaced one record): their match is the same.
 */
export function samePlaces(
  a: readonly Pick<ChestRecord, 'group' | 'config' | 'x' | 'z'>[],
  b: readonly Pick<ChestRecord, 'group' | 'config' | 'x' | 'z'>[],
): boolean {
  if (a === b) return true
  if (a.length !== b.length) return false
  for (let i = 0; i < a.length; i++) {
    const r = a[i]!
    const s = b[i]!
    if (r.group !== s.group || r.config !== s.config || r.x !== s.x || r.z !== s.z) return false
  }
  return true
}

// ---- own chests ---------------------------------------------------------------------------

/**
 * Own chests take marker numbers from here up (never a marker file's: those
 * stay far below; the public id 10^9 + n stays a positive int32). They have
 * no public id: never in a link, never commented on.
 */
export const OWN_CHEST_BASE = 1_100_000_000

/** An own chest's identity: its scene and its (group, config), whatever its pin number. */
export interface OwnChestKey {
  scene: number
  group: number
  config: number
}

/** The own chest pin `n` stands for in `match` (null when `n` is no own chest's there). */
export function ownChestKeyOf(
  n: number | null,
  scene: number,
  records: readonly ChestRecord[],
  match: ChestMatch,
): OwnChestKey | null {
  if (!isOwnChest(n)) return null
  const c = match.own[n - OWN_CHEST_BASE]
  const r = c === undefined ? undefined : records[c]
  return r ? { scene, group: r.group, config: r.config } : null
}

/**
 * Where own chest `key` is now: its record and its pin number in `match`
 * (null when the scene shown is another or the chest is no own chest there
 * any more: a reload matched it to a marker, or the store lost it).
 */
export function findOwnChest(
  key: OwnChestKey,
  scene: number | undefined,
  records: readonly ChestRecord[],
  match: ChestMatch,
): { record: ChestRecord; n: number } | null {
  if (scene !== key.scene) return null
  for (let i = 0; i < match.own.length; i++) {
    const r = records[match.own[i]!]
    if (r && r.group === key.group && r.config === key.config) {
      return { record: r, n: OWN_CHEST_BASE + i }
    }
  }
  return null
}

/** Whether marker number `n` is an own chest's. */
export const isOwnChest = (n: number | null): n is number =>
  n !== null && n >= OWN_CHEST_BASE && n <= MAX_OWN

const MAX_OWN = 1_147_483_647

/** The own chests' kinds: ids from here (kinds.json's ids stay far below), one per look 1..5. */
export const OWN_KIND_BASE = 0xff00

/**
 * An own chest's look (1 Common … 4 Luxurious, 5 Remarkable) from its model
 * level and gadget: `@gdt/shared/map-pool`, where the server's per-type
 * chest figures group by the same look.
 */
export { REMARKABLE_LOOK, chestLook }

/**
 * One drawable kind per look (1..5, `chestLook`), each a copy of the seed
 * chest kind of that look (its icon, host and fit; group `chests`, a
 * `chest.` ref so an opened one draws the open chest; Remarkable copies the
 * seed's `chest.remarkable`), and which seed kind it copies (its name).
 * Empty when the seed has no such chest kinds.
 */
export function ownChestKinds(kinds: Pick<MarkerKinds, 'kinds'>): {
  kinds: MarkerKind[]
  seedOf: Map<number, MarkerKind>
} {
  const out: MarkerKind[] = []
  const seedOf = new Map<number, MarkerKind>()
  for (let look = 1; look <= REMARKABLE_LOOK; look++) {
    const seed =
      look === REMARKABLE_LOOK
        ? kinds.kinds.find((k) => k.ref === 'chest.remarkable')
        : kinds.kinds.find((k) => k.group === 'chests' && k.tier === look)
    if (!seed) continue
    const id = OWN_KIND_BASE + look
    out.push({ ...seed, id, ref: `chest.own-${look}`, n: 0 })
    seedOf.set(id, seed)
  }
  return { kinds: out, seedOf }
}

/**
 * The own chests as a marker group the canvas draws like the others:
 * numbers OWN_CHEST_BASE + i (i into `own`), the kind of their look, their
 * exact position, the floor `place` puts it on (data/map-pin-floor.ts; the
 * surface without it), no area (so a region filter keeps them). Records of a
 * look with no kind are left out.
 */
export function ownChestGroup(
  records: readonly ChestRecord[],
  own: readonly number[],
  kinds: readonly MarkerKind[],
  place?: { scene: number; floorOf: FloorOf },
): MarkerGroup {
  const has = new Set(kinds.map((k) => k.id))
  const keep = own.filter((c) => has.has(OWN_KIND_BASE + chestLook(records[c]!)))
  const group = markerGroup(keep.length)
  // Numbers by position in `own`, so they ascend (findMarker searches by halves).
  let at = 0
  for (let i = 0; i < own.length; i++) {
    const r = records[own[i]!]!
    if (!has.has(OWN_KIND_BASE + chestLook(r))) continue
    group.n[at] = OWN_CHEST_BASE + i
    group.kind[at] = OWN_KIND_BASE + chestLook(r)
    group.x[at] = r.x
    group.z[at] = r.z
    group.floor[at] = place ? place.floorOf(place.scene, r.x, r.y, r.z) : 0
    at++
  }
  return group
}

// ---- what the map shows -------------------------------------------------------------------

/**
 * Found markers as the map shows them: the hand marks, except that a marker
 * matched to a stored chest takes the store's state (opened = found, seen =
 * not found, whatever its hand mark: Capture saw it closed after), plus the
 * opened own chests. `marks` itself when the store changes nothing.
 */
export function shownFound(
  marks: ReadonlySet<number>,
  records: readonly ChestRecord[],
  match: ChestMatch,
): ReadonlySet<number> {
  if (!match.byMarker.size && !match.own.some((c) => records[c]!.status === 'opened')) {
    return marks
  }
  const out = new Set(marks)
  for (const [n, c] of match.byMarker) {
    if (records[c]!.status === 'opened') out.add(n)
    else out.delete(n)
  }
  match.own.forEach((c, i) => {
    if (records[c]!.status === 'opened') out.add(OWN_CHEST_BASE + i)
  })
  return out
}

/**
 * Markers matched to a chest the store has closed (seen by Capture, or "not
 * opened" by hand): a bulk mark leaves them alone.
 */
export function closedByCapture(
  records: readonly ChestRecord[],
  match: ChestMatch,
): ReadonlySet<number> {
  const out = new Set<number>()
  for (const [n, c] of match.byMarker) if (records[c]!.status === 'seen') out.add(n)
  return out
}

/**
 * What a failed hand change (the card's button) does to the store shown: put
 * back the record it replaced (`restore`) only while the store still holds
 * what the change showed and no read came since; else read it again
 * (`reread`): a newer read or change is never undone by the old record. A
 * store that moved under the change (`moved`: a chest it no longer has, a
 * newer format) is read again too.
 */
export function afterFailedChange(state: {
  moved: boolean
  readSince: boolean
  held: ChestRecord | undefined
  shown: ChestRecord
}): 'restore' | 'reread' {
  return !state.moved && !state.readSince && state.held === state.shown ? 'restore' : 'reread'
}

// ---- the card -----------------------------------------------------------------------------

/**
 * Which words a marker card's found mark takes: `chest` (Opened / Not
 * opened, Mark opened) for a chest kind, or any marker the account's store
 * has a chest on whose kind is a chest's; `reward` when a stored chest is
 * tied to a marker of another kind (a puzzle's reward chest: "Reward chest
 * not opened", "Mark chest opened", so the puzzle's own state is not read
 * into the chest's: the user's report of 2026-12-12); else `found`.
 */
export type FoundWords = 'chest' | 'reward' | 'found'

export function foundWords(group: string | undefined, stored: boolean): FoundWords {
  if (group === 'chests') return 'chest'
  return stored ? 'reward' : 'found'
}

/** What a stored chest's card says. */
export interface ChestFacts {
  opened: boolean
  /**
   * When the capture that last saw it closed was taken (ms): "Your Capture saw
   * it"; null when no capture ever did (only reported opened, or opened or
   * "not opened" by hand: a hand change is never a sighting).
   */
  seenAt: number | null
  /** The opening's own time (ms) while opened, else null. */
  openedAt: number | null
  /** Item / count pairs of the opening; empty = unknown (never "it was empty"). */
  drops: readonly number[]
}

export function chestFacts(record: ChestRecord): ChestFacts {
  const opened = record.status === 'opened'
  return {
    opened,
    seenAt: record.seenAt > 0 ? record.seenAt * 1000 : null,
    openedAt: opened && record.openedAt > 0 ? record.openedAt * 1000 : null,
    drops: opened ? record.drops : [],
  }
}

/** Mora and Primogems lead "You got" (the game's own order of the chest's credits). */
export const MORA_ID = 202
export const PRIMOGEM_ID = 201

/** One item of "You got": its id, count and, when game data knows the id, its key and rarity. */
export interface DropRow {
  id: number
  count: number
  known: boolean
  rarity: number
}

/**
 * The drops in the card's order: Mora, then Primogems, then by rarity
 * (highest first), then by item id; an id game data does not know (`rarity`
 * answers undefined) is kept, last, as a plain count.
 */
export function orderDrops(
  pairs: readonly number[],
  rarity: (id: number) => number | undefined,
): DropRow[] {
  const rows: DropRow[] = []
  for (let i = 0; i + 1 < pairs.length; i += 2) {
    const id = pairs[i]!
    const r = rarity(id)
    rows.push({ id, count: pairs[i + 1]!, known: r !== undefined, rarity: r ?? 0 })
  }
  const lead = (id: number) => (id === MORA_ID ? 0 : id === PRIMOGEM_ID ? 1 : 2)
  return rows.sort(
    (a, b) =>
      lead(a.id) - lead(b.id) ||
      Number(b.known) - Number(a.known) ||
      b.rarity - a.rarity ||
      a.id - b.id,
  )
}

/** What game data says an item id is: a material's or a weapon's GOOD key. */
export interface DropItem {
  key: string
  weapon: boolean
}

/**
 * Item id → GOOD key, from the material index (its entries' ids) and the
 * weapons' catalog ids. A chest can also give artifacts: game data has no
 * piece ids, so those stay unknown (a plain count).
 */
export function dropItems(
  materials: Iterable<[key: string, id: number]>,
  weapons: Iterable<[key: string, id: number]>,
): Map<number, DropItem> {
  const out = new Map<number, DropItem>()
  for (const [key, id] of materials) if (!out.has(id)) out.set(id, { key, weapon: false })
  for (const [key, id] of weapons) if (!out.has(id)) out.set(id, { key, weapon: true })
  return out
}

// ---- bulk mark ----------------------------------------------------------------------------

/** What "Mark all shown…" would mark, and how many it leaves to Capture. */
export interface BulkPick {
  /** Marker numbers to mark found, ascending. */
  ns: number[]
  /** Markers left out because the store has their chest closed (by Capture or by hand). */
  skipped: number
  /** Whether any of the group's kinds is switched on. */
  anyOn: boolean
}

/** Why the bulk mark's button is off; null when it can mark. */
export type BulkBlock = 'loading' | 'off' | 'marked' | 'closed'

/**
 * Why there is nothing to mark: the account's chest store is still loading
 * (`loading`: for a chest group, so it never marks a chest the store has
 * closed), no kind of the group is switched on (`off`), the rest is closed
 * in the store (`closed`), or everything shown is marked already (`marked`).
 */
export function bulkBlock(pick: BulkPick, storeLoading: boolean): BulkBlock | null {
  if (storeLoading) return 'loading'
  if (pick.ns.length) return null
  if (!pick.anyOn) return 'off'
  return pick.skipped ? 'closed' : 'marked'
}

/**
 * The bulk mark's press: the batch is picked, handed to `keep` BEFORE it is
 * sent (so Undo can take back exactly it even when a request fails part
 * way: those changes stay shown and queued), then sent. Resolves the batch
 * and whether every request went through; an empty batch sends nothing.
 */
export async function markBatch(
  pick: () => readonly number[],
  keep: (batch: readonly number[]) => void,
  send: (batch: readonly number[]) => Promise<boolean>,
): Promise<{ batch: readonly number[]; ok: boolean }> {
  const batch = pick()
  if (!batch.length) return { batch, ok: true }
  keep(batch)
  let ok = false
  try {
    ok = await send(batch)
  } catch {
    ok = false
  }
  return { batch, ok }
}

/**
 * The bulk mark's markers (design M-A): one group's markers of the kinds
 * switched on, inside the region filter (null = the whole map; as the
 * canvas, markers with no area stay), not found as the map shows them; a
 * marker whose matched chest the store has closed (Capture saw it, or it
 * was "not opened" by hand) is counted in `skipped`, never marked.
 */
export function bulkPick(
  group: MarkerGroup,
  on: ReadonlySet<number>,
  areas: ReadonlySet<number> | null,
  found: ReadonlySet<number>,
  closed: ReadonlySet<number>,
): BulkPick {
  const ns: number[] = []
  let skipped = 0
  let anyOn = false
  for (let i = 0; i < group.length; i++) {
    if (!on.has(group.kind[i]!)) continue
    anyOn = true
    const area = group.area[i]!
    if (areas && area !== 0 && !areas.has(area)) continue
    const n = group.n[i]!
    if (found.has(n)) continue
    if (closed.has(n)) skipped++
    else ns.push(n)
  }
  return { ns, skipped, anyOn }
}

// ---- bulk mark as not found (T26) -----------------------------------------------------------

/**
 * Markers the store holds opened (Capture saw them opened, or a hand
 * "opened" on the card): shown found whatever their hand mark, so a bulk
 * "not found" leaves them alone.
 */
export function openedInStore(
  records: readonly ChestRecord[],
  match: ChestMatch,
): ReadonlySet<number> {
  const out = new Set<number>()
  for (const [n, c] of match.byMarker) if (records[c]!.status === 'opened') out.add(n)
  return out
}

/**
 * What "Mark all shown…" would mark as not found: the same scope as
 * `bulkPick` (the group's kinds switched on, inside the region filter),
 * markers the map shows found (`shown`) by a hand mark or the HoYoLAB
 * import (`hand`). A marker the store holds opened (`opened`) stays found
 * and is counted in `skipped`.
 */
export function bulkUnpick(
  group: MarkerGroup,
  on: ReadonlySet<number>,
  areas: ReadonlySet<number> | null,
  hand: ReadonlySet<number>,
  shown: ReadonlySet<number>,
  opened: ReadonlySet<number>,
): BulkPick {
  const ns: number[] = []
  let skipped = 0
  let anyOn = false
  for (let i = 0; i < group.length; i++) {
    if (!on.has(group.kind[i]!)) continue
    anyOn = true
    const area = group.area[i]!
    if (areas && area !== 0 && !areas.has(area)) continue
    const n = group.n[i]!
    if (!shown.has(n)) continue
    if (opened.has(n)) skipped++
    else if (hand.has(n)) ns.push(n)
  }
  return { ns, skipped, anyOn }
}

/** Why "not found" has nothing to do: as `bulkBlock`, `unmarked` (nothing shown is found) or `opened` (the rest is opened in the store). */
export type BulkUnmarkBlock = 'loading' | 'off' | 'unmarked' | 'opened'

export function bulkUnmarkBlock(pick: BulkPick, storeLoading: boolean): BulkUnmarkBlock | null {
  if (storeLoading) return 'loading'
  if (pick.ns.length) return null
  if (!pick.anyOn) return 'off'
  return pick.skipped ? 'opened' : 'unmarked'
}

/** One direction of the bulk mark: its count, what it skips, why it is off, and its writes. */
export interface BulkSide<B extends string> {
  count: number
  skipped: number
  /** Why it has nothing to do; null when it can. */
  block: B | null
  /** Takes the batch at the press (the map may have moved since the box opened). */
  pick: () => readonly number[]
  /** Writes the batch (false when a request failed: the rest stays shown and queued). */
  run: (
    batch: readonly number[],
    progress: (done: number, total: number) => void,
  ) => Promise<boolean>
  /** Takes that batch back. */
  undo: (
    batch: readonly number[],
    progress: (done: number, total: number) => void,
  ) => Promise<boolean>
}

/**
 * "Mark all shown…" for the open marker group (design M-A): marking found
 * (the box's first choice; its fields at the top level, as before) and
 * `unmark`, marking not found. `chests`: the words say opened;
 * `capture`: say what Capture does with chests.
 */
export interface BulkMark extends BulkSide<BulkBlock> {
  chests: boolean
  capture: boolean
  unmark: BulkSide<BulkUnmarkBlock>
}

/** The map as the bulk mark reads it, at the moment asked. */
export interface BulkView {
  on: ReadonlySet<number>
  areas: ReadonlySet<number> | null
  /** The hand marks (and the HoYoLAB import's). */
  hand: ReadonlySet<number>
  /** Found as the map shows it. */
  shown: ReadonlySet<number>
  /** Markers a found mark must leave alone (closed in the store, kept unmarked by objects). */
  closed: ReadonlySet<number>
  /** Markers the store holds opened. */
  opened: ReadonlySet<number>
}

/**
 * The bulk mark offered for one marker group, or null where marks can't be
 * changed (`canMark` false: a viewer, staff Inspect) or the group's markers
 * aren't loaded. `loading`: a chest group waits for the account's store
 * (both directions pick nothing meanwhile). `setMany` marks (true) or
 * unmarks (false); each direction's undo is the other.
 */
export function bulkOffer(input: {
  file: MarkerGroup | undefined
  canMark: boolean
  chests: boolean
  capture: boolean
  loading: () => boolean
  view: () => BulkView
  setMany: (
    ns: readonly number[],
    on: boolean,
    progress: (done: number, total: number) => void,
  ) => Promise<boolean>
}): BulkMark | null {
  const { file, setMany, loading, view } = input
  if (!file || !input.canMark) return null
  const markPick = (v: BulkView) => bulkPick(file, v.on, v.areas, v.shown, v.closed)
  const unmarkPick = (v: BulkView) => bulkUnpick(file, v.on, v.areas, v.hand, v.shown, v.opened)
  const now = view()
  const wait = loading()
  const mark = markPick(now)
  const unmark = unmarkPick(now)
  const found = (batch: readonly number[], progress: (done: number, total: number) => void) =>
    setMany(batch, true, progress)
  const notFound = (batch: readonly number[], progress: (done: number, total: number) => void) =>
    setMany(batch, false, progress)
  return {
    count: mark.ns.length,
    skipped: mark.skipped,
    block: bulkBlock(mark, wait),
    chests: input.chests,
    capture: input.capture,
    pick: () => (loading() ? [] : markPick(view()).ns),
    run: found,
    undo: notFound,
    unmark: {
      count: unmark.ns.length,
      skipped: unmark.skipped,
      block: bulkUnmarkBlock(unmark, wait),
      pick: () => (loading() ? [] : unmarkPick(view()).ns),
      run: notFound,
      undo: found,
    },
  }
}

/**
 * The direction the confirm box opens on: marking found, unless that has
 * nothing to do and marking not found has (everything shown is marked).
 * Null when neither has anything to do: the button is off.
 */
export function bulkDirection(bulk: Pick<BulkMark, 'block' | 'unmark'>): 'mark' | 'unmark' | null {
  if (!bulk.block) return 'mark'
  if (!bulk.unmark.block) return 'unmark'
  return null
}
