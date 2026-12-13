/**
 * What a marker's card said when it was reported (the Report button, T30;
 * `@gdt/shared` map-reports.ts `MapReportContext`): found or not, and where
 * that came from, in the order the map decides it (MapPage `shownMarks`):
 * the account's Capture chest first, then a pin made from players'
 * sightings, then a world object Capture saw not done, then a hand mark.
 */

import type { MapReportStatusFrom } from '@gdt/shared/map-reports'

export interface MarkerReportFacts {
  /** The card shows it found (opened). */
  found: boolean
  /** The account's Capture has this chest. */
  storedChest: boolean
  /** A pin made from players' Capture sightings. */
  objectPin: boolean
  /** That pin's state is unknown to the account ("Not seen by your Capture yet"). */
  unknown: boolean
  /** A world object Capture saw not done keeps the marker unmarked. */
  unmarkedByObject: boolean
  /** The account (or this browser) marked it found by hand. */
  handMark: boolean
}

export function markerReportStatus(facts: MarkerReportFacts): {
  shown: 'found' | 'not_found' | 'unknown'
  from: MapReportStatusFrom
} {
  const shown = facts.found ? 'found' : facts.objectPin && facts.unknown ? 'unknown' : 'not_found'
  const from: MapReportStatusFrom = facts.storedChest
    ? 'capture_chest'
    : facts.objectPin
      ? 'shared'
      : facts.unmarkedByObject
        ? 'capture_object'
        : facts.handMark
          ? 'hand'
          : 'none'
  return { shown, from }
}
