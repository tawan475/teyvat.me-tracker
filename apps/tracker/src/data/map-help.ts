/**
 * The map's first-open walk-through (T24, the user's pick B: about how
 * Teyvat.me Capture marks and unmarks chests): shown by itself once per
 * device, on the next visit to the map, existing visitors too. This
 * browser keeps the version it showed (`gdt:map:help`); a later rewrite
 * raises MAP_HELP_VERSION to show again. Without storage (a private window
 * that refuses it) it still shows, but at most once per page load.
 */

/** This browser's record of the walk-through shown (`gdt:map:help`, lib/storage.ts). */
export const MAP_HELP_KEY = 'map:help'
/** The walk-through's version: raise it to show a rewritten one to everyone once more. */
export const MAP_HELP_VERSION = 1
/** Its steps (components/map/MapHelpDialog.vue draws one picture each). */
export const MAP_HELP_STEPS = 4

/** Whether this browser has seen this version (a stored number at least MAP_HELP_VERSION). */
export const helpSeen = (stored: unknown): boolean =>
  typeof stored === 'number' && Number.isFinite(stored) && stored >= MAP_HELP_VERSION

/**
 * Whether the walk-through opens by itself now: not seen on this device,
 * not already shown in this page load, the page not opened by a link to a
 * point (it shows on the next plain open instead), and no other dialog open.
 */
export function shouldShowHelp(state: {
  stored: unknown
  shownThisLoad: boolean
  linkToPoint: boolean
  dialogOpen: boolean
}): boolean {
  return !helpSeen(state.stored) && !state.shownThisLoad && !state.linkToPoint && !state.dialogOpen
}

/** The step after a press, inside 0 .. MAP_HELP_STEPS − 1. */
export const helpStep = (step: number, delta: number): number =>
  Math.min(MAP_HELP_STEPS - 1, Math.max(0, step + delta))

let shownThisLoad = false
/** Shown by itself in this page load already (the private-window guard). */
export const helpShownThisLoad = (): boolean => shownThisLoad
/** Notes the walk-through shown by itself in this page load. */
export function noteHelpShown(): void {
  shownThisLoad = true
}
