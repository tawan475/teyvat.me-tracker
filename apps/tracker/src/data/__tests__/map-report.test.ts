import { describe, expect, it } from 'vitest'
import { markerReportStatus, type MarkerReportFacts } from '../map-report'

const none: MarkerReportFacts = {
  found: false,
  storedChest: false,
  objectPin: false,
  unknown: false,
  unmarkedByObject: false,
  handMark: false,
}

describe('markerReportStatus', () => {
  it('says not found from nothing on a plain marker', () => {
    expect(markerReportStatus(none)).toEqual({ shown: 'not_found', from: 'none' })
  })

  it('names a hand mark, a Capture chest and an object that kept it unmarked', () => {
    expect(markerReportStatus({ ...none, found: true, handMark: true })).toEqual({
      shown: 'found',
      from: 'hand',
    })
    expect(markerReportStatus({ ...none, found: true, storedChest: true, handMark: true })).toEqual(
      { shown: 'found', from: 'capture_chest' },
    )
    expect(markerReportStatus({ ...none, unmarkedByObject: true, handMark: true })).toEqual({
      shown: 'not_found',
      from: 'capture_object',
    })
  })

  it('says unknown only on a players’ pin the account has not seen', () => {
    expect(markerReportStatus({ ...none, objectPin: true, unknown: true })).toEqual({
      shown: 'unknown',
      from: 'shared',
    })
    expect(markerReportStatus({ ...none, objectPin: true, unknown: true, found: true })).toEqual({
      shown: 'found',
      from: 'shared',
    })
    expect(markerReportStatus({ ...none, unknown: true })).toEqual({
      shown: 'not_found',
      from: 'none',
    })
  })
})
