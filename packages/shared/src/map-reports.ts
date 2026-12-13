/**
 * Reports on map points (the Report button on every point card): a player
 * says a pin is wrong (wrong place, not in the game, wrong type, wrong
 * status, other), staff come back later and check. The limits, the words'
 * keys and the wire types. No zod here: the map page imports this file
 * (`@gdt/shared/map-reports`); the request schema is `mapReportPost` in
 * api.ts.
 */

import { isCommentPointId, parseKeyPoint } from './map-comments'

/** Why a point is reported (one each). */
export const MAP_REPORT_REASONS = [
  'wrong_place',
  'not_in_game',
  'wrong_type',
  'wrong_status',
  'other',
] as const
export type MapReportReason = (typeof MAP_REPORT_REASONS)[number]

/**
 * What the point is: a seed marker (`marker`), the account's own Capture
 * chest (`chest`, a `keyPointId` chest id), a pin made from players' world
 * object sightings (`object`, a `keyPointId` object id), or one of the
 * game's own points (`point`: waypoints, statues, domains).
 */
export const MAP_REPORT_SOURCES = ['marker', 'chest', 'object', 'point'] as const
export type MapReportSource = (typeof MAP_REPORT_SOURCES)[number]

export const MAP_REPORT_STATUSES = ['open', 'done'] as const
export type MapReportStatus = (typeof MAP_REPORT_STATUSES)[number]

export const MAP_REPORT_LIMITS = {
  /** Characters in the optional note, after trimming. */
  note: 500,
  /** Bytes of the context JSON as stored. */
  context: 2048,
  /** A report by the same user on the same point within this many ms replaces their open one. */
  replaceMs: 86_400_000,
} as const

/** Where the card's found / not found came from. */
export const MAP_REPORT_STATUS_FROM = [
  'hand',
  'capture_chest',
  'capture_object',
  'shared',
  'exploration',
  'none',
] as const
export type MapReportStatusFrom = (typeof MAP_REPORT_STATUS_FROM)[number]

/** What the reporter's card showed, built by the browser (at most `context` bytes as JSON). */
export interface MapReportContext {
  /** The card's title, in the reporter's language. */
  name?: string
  /** The map's id (the link's `m=`). */
  map?: string
  /** Found / not found / unknown as the card showed it, or the game point's lock state. */
  shown?: 'found' | 'not_found' | 'unknown' | 'unlocked' | 'locked'
  from?: MapReportStatusFrom
  /** The chest's or object's key, `group:config`, when the pin has one. */
  key?: string
  /** The marker files' revision. */
  rev?: string
  /** The site's version. */
  app?: string
}

/** True when `id` names a point of `source` (the id spaces comments use). */
export function isReportPointId(source: MapReportSource, id: number): boolean {
  if (!isCommentPointId(id)) return false
  const keyed = parseKeyPoint(id)
  if (source === 'chest') return keyed?.kind === 'chest'
  if (source === 'object') return keyed?.kind === 'object'
  return keyed === null
}

/** The note as stored: trimmed, line ends as `\n`, control characters dropped; '' when none. */
export function cleanReportNote(input: string): string {
  return input
    .replace(/\r\n?/g, '\n')
    .replace(/[\u0000-\u0009\u000b-\u001f\u007f‪-‮⁦-⁩]/g, '')
    .trim()
}

/** `POST /api/map/reports`: the report's id, and whether it replaced the user's open one. */
export interface MapReportResponse {
  id: number
  replaced: boolean
}

/** Which reports the staff list shows. */
export const STAFF_REPORT_FILTERS = ['open', 'done', 'all'] as const
export type StaffReportFilter = (typeof STAFF_REPORT_FILTERS)[number]

/** One row of the staff Reports view. */
export interface StaffMapReport {
  id: number
  createdAt: number
  /** The reporter (null when the user is gone). */
  user: { id: number; username: string } | null
  accountId: number | null
  scene: number
  pointId: number
  source: MapReportSource
  kind: string
  x: number
  z: number
  floor: number | null
  reason: MapReportReason
  note: string
  context: MapReportContext
  status: MapReportStatus
  doneBy: { id: number; username: string } | null
  doneAt: number | null
}

export interface StaffMapReportsResponse {
  rows: StaffMapReport[]
  total: number
  page: number
  pageSize: number
}
