import { describe, expect, it } from 'vitest'
import {
  helpSeen,
  helpShownThisLoad,
  helpStep,
  MAP_HELP_STEPS,
  MAP_HELP_VERSION,
  noteHelpShown,
  shouldShowHelp,
} from '../map-help'

const fresh = { stored: null, shownThisLoad: false, linkToPoint: false, dialogOpen: false }

describe('the walk-through, once per device', () => {
  it('shows on a device that has not seen this version', () => {
    expect(shouldShowHelp(fresh)).toBe(true)
    expect(shouldShowHelp({ ...fresh, stored: MAP_HELP_VERSION - 1 })).toBe(true)
    expect(shouldShowHelp({ ...fresh, stored: 'junk' })).toBe(true)
  })

  it('never again once this version (or a later one) was shown', () => {
    expect(helpSeen(MAP_HELP_VERSION)).toBe(true)
    expect(helpSeen(MAP_HELP_VERSION + 1)).toBe(true)
    expect(shouldShowHelp({ ...fresh, stored: MAP_HELP_VERSION })).toBe(false)
  })

  it('without storage: at most once per page load', () => {
    expect(shouldShowHelp({ ...fresh, shownThisLoad: true })).toBe(false)
    expect(helpShownThisLoad()).toBe(false)
    noteHelpShown()
    expect(helpShownThisLoad()).toBe(true)
  })

  it('not over a link to a point, nor over another dialog', () => {
    expect(shouldShowHelp({ ...fresh, linkToPoint: true })).toBe(false)
    expect(shouldShowHelp({ ...fresh, dialogOpen: true })).toBe(false)
  })

  it('steps stay inside the walk-through', () => {
    expect(helpStep(0, -1)).toBe(0)
    expect(helpStep(0, 1)).toBe(1)
    expect(helpStep(MAP_HELP_STEPS - 1, 1)).toBe(MAP_HELP_STEPS - 1)
  })
})
