import { describe, expect, it } from 'vitest'
import { withPoints } from '@/data/overview'

const FIGURES = {
  characters: 90,
  weapons: 300,
  artifacts: 1800,
  materials: 1400,
  mora: 1_000_000,
  primogem: 16_000,
  artifact3: 10,
  artifact4: 30,
}
const MIN = 60_000

describe('withPoints', () => {
  it('merges points between captures, dropping those within a minute of one', () => {
    const captures = [
      { at: 0, summary: FIGURES },
      { at: 60 * MIN, summary: { ...FIGURES, mora: 2 } },
    ]
    const merged = withPoints(captures, [
      { at: 30 * MIN, figures: { ...FIGURES, mora: 1 } },
      { at: 60 * MIN - 30_000, figures: { ...FIGURES, mora: 9 } },
      { at: 90 * MIN, figures: { ...FIGURES, mora: 3 } },
      { at: 95 * MIN, figures: { ...FIGURES, mora: 0, primogem: 0 } },
    ])
    expect(merged.map((c) => [c.at / MIN, c.summary.mora])).toEqual([
      [0, FIGURES.mora],
      [30, 1],
      [60, 2],
      [90, 3],
    ])
  })
})
