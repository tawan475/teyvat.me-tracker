/**
 * Comments on a map point (docs/plans/interactive-map.md, "Comments on every
 * point"): the limits, the order and the wire types. No zod here: the map
 * page imports this file (`@gdt/shared/map-comments`).
 */

export const MAP_COMMENT_LIMITS = {
  /** Characters in one comment, after trimming. */
  length: 500,
  /** Line breaks kept in one comment. */
  lines: 12,
  /** New comments by one user in 24 hours. */
  perDay: 10,
  /** Comments one read of a point answers. */
  perPoint: 100,
  /** Days after sign-up before a user may comment, vote or report. */
  accountAgeDays: 7,
  /** Reports by different users that hide a comment until staff look. */
  reportsToHide: 3,
  /** A comment scored under this is folded. */
  foldBelow: 0,
} as const

const DAY_MS = 86_400_000

/** Points a brand-new comment is ahead by in the Popular order; it fades with `FRESH_DAYS`. */
const FRESH_BOOST = 3
const FRESH_DAYS = 7

/**
 * The Popular order's rank: the score, plus a head start for a new comment
 * that fades over a few weeks. A voted-up comment stays on top for good; a
 * new one is seen before it is buried.
 */
export function commentRank(score: number, createdAt: number, now: number): number {
  const ageDays = Math.max(0, now - createdAt) / DAY_MS
  return score + FRESH_BOOST * Math.exp(-ageDays / FRESH_DAYS)
}

export type MapCommentSort = 'popular' | 'new'

/** Sorts in place: Popular (rank, then newest) or New (newest first). */
export function sortComments<T extends { score: number; createdAt: number }>(
  comments: T[],
  sort: MapCommentSort,
  now: number,
): T[] {
  if (sort === 'new') return comments.sort((a, b) => b.createdAt - a.createdAt)
  return comments.sort(
    (a, b) =>
      commentRank(b.score, b.createdAt, now) - commentRank(a.score, a.createdAt, now) ||
      b.createdAt - a.createdAt,
  )
}

/**
 * A comment's text as stored: trimmed, line ends as `\n`, spaces at line
 * ends cut, runs of blank lines folded to one, at most `lines` line breaks.
 * Null when nothing is left or it is too long.
 */
export function cleanCommentBody(input: string): string | null {
  const lines = input
    .replace(/\r\n?/g, '\n')
    // Control characters (not the line feed) and the direction overrides are dropped.
    .replace(/[\u0000-\u0009\u000b-\u001f\u007f‪-‮⁦-⁩]/g, '')
    .split('\n')
    .map((line) => line.trimEnd())
  const kept: string[] = []
  for (const line of lines) {
    if (line === '' && (kept.length === 0 || kept.at(-1) === '')) continue
    kept.push(line)
  }
  while (kept.at(-1) === '') kept.pop()
  const body = kept
    .slice(0, MAP_COMMENT_LIMITS.lines + 1)
    .join('\n')
    .trim()
  if (body === '' || [...body].length > MAP_COMMENT_LIMITS.length) return null
  return body
}

/** Why the reader cannot post, vote or report (null: they can). */
export type MapCommentBar = 'signed_out' | 'too_new' | 'no_data' | 'blocked'

export interface MapCommentResponse {
  id: number
  /** The writer's username. */
  user: string
  body: string
  createdAt: number
  editedAt: number | null
  /** Votes up minus votes down. */
  score: number
  /** The reader's own vote. */
  vote: -1 | 0 | 1
  /** The reader wrote it. */
  own: boolean
  /** Hidden by reports: only its writer and staff are sent it. */
  hidden: boolean
}

export interface MapCommentsResponse {
  comments: MapCommentResponse[]
  /** Comments on the point that the reader may see. */
  total: number
  bar: MapCommentBar | null
  /** With `too_new`: when the reader may start (epoch ms). */
  opensAt: number | null
  /** New comments the reader may still post today. */
  left: number
  /** The reader may delete any comment and restore a hidden one. */
  staff: boolean
}

/** Which comments the staff list shows. */
export const STAFF_COMMENT_FILTERS = ['hidden', 'reported', 'all'] as const
export type StaffCommentFilter = (typeof STAFF_COMMENT_FILTERS)[number]

/** One row of the staff Comments page. */
export interface StaffMapComment {
  id: number
  pointId: number
  user: { id: number; username: string; blocked: boolean }
  body: string
  createdAt: number
  /** When reports hid it, null while it shows. */
  hiddenAt: number | null
  reports: number
  score: number
}

export interface StaffMapCommentsResponse {
  rows: StaffMapComment[]
  total: number
  page: number
  pageSize: number
}

// ---- points without a marker number (1.21.20) ---------------------------------------------

/**
 * Comment (and link) ids of map pins that have no marker number of their own,
 * derived by everyone the same way from the game's own key (group, config):
 * a Capture chest no seed marker took (`chest`) and a pin made from world
 * objects (`object`). Chests 1e15 + group·1e6 + config, objects 2e15 + …;
 * marker and point ids stay below 2^31, so the ranges never meet.
 */
export const KEY_POINT_BASE = { chest: 1e15, object: 2e15 } as const
export type KeyPointKind = keyof typeof KEY_POINT_BASE

/** A config below this fits the id; a group below KEY_POINT_GROUPS. */
export const KEY_POINT_CONFIGS = 1_000_000
export const KEY_POINT_GROUPS = 1_000_000_000

/** The id of a keyed pin, or null when its key does not fit (no comments, no keyed link). */
export function keyPointId(kind: KeyPointKind, group: number, config: number): number | null {
  if (!Number.isInteger(group) || !Number.isInteger(config)) return null
  if (group < 1 || group >= KEY_POINT_GROUPS || config < 1 || config >= KEY_POINT_CONFIGS) {
    return null
  }
  return KEY_POINT_BASE[kind] + group * KEY_POINT_CONFIGS + config
}

/** What a keyed id names, or null when `id` is none (a marker or point id, or out of range). */
export function parseKeyPoint(
  id: number,
): { kind: KeyPointKind; group: number; config: number } | null {
  if (!Number.isSafeInteger(id)) return null
  for (const kind of ['chest', 'object'] as const) {
    const rest = id - KEY_POINT_BASE[kind]
    if (rest < 0 || rest >= KEY_POINT_GROUPS * KEY_POINT_CONFIGS) continue
    const group = Math.floor(rest / KEY_POINT_CONFIGS)
    const config = rest % KEY_POINT_CONFIGS
    if (group < 1 || config < 1) return null
    return { kind, group, config }
  }
  return null
}

/** A point id comments accept: a marker or built-in point (1..2^31-1), or a keyed pin's. */
export const isCommentPointId = (id: number): boolean =>
  Number.isSafeInteger(id) && ((id > 0 && id <= 0x7fffffff) || parseKeyPoint(id) !== null)
