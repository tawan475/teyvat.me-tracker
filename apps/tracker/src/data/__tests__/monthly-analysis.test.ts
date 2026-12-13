import type { SnapshotResponse } from '@gdt/shared'
import { describe, expect, it } from 'vitest'
import type { ArtifactRarityHistory, RarityCounts } from '../artifact-rarity-history'
import type { MaterialsHistory } from '../materials-history'
import { monthlyAnalysis } from '../monthly-analysis'

const DAY = 24 * 3_600_000
const T0 = new Date(2026, 11, 10, 12, 0).getTime()

function snapshot(id: number, at: number, artifact4: number, artifact3: number): SnapshotResponse {
  return {
    id,
    takenAt: at,
    lastSeenAt: at,
    createdAt: at,
    source: 'Teyvat.me',
    rawSize: 1,
    storedSize: 1,
    summary: {
      characters: 0,
      weapons: 0,
      artifacts: 0,
      materials: 0,
      mora: 1_000_000,
      primogem: 0,
      artifact3,
      artifact4,
    },
  }
}

const snapshots = [
  snapshot(1, T0, 12, 68),
  snapshot(2, T0 + DAY, 12, 68),
  snapshot(3, T0 + 2 * DAY, 0, 0),
]
const materials: MaterialsHistory = {
  times: snapshots.map((s) => s.takenAt),
  ids: snapshots.map((s) => s.id),
  lastSeenAt: T0 + 2 * DAY,
  series: new Map(),
  latest: new Map(),
} as MaterialsHistory

const counts = (c1: number, c2: number): RarityCounts => [c1, c2, 0, 0, 0]

describe('monthlyAnalysis artifact worth', () => {
  it('counts 4★ and 3★ alone without a rarity history', () => {
    const { rows } = monthlyAnalysis(snapshots, materials, 2026, 12)
    expect(rows[0]!.artifact).toMatchObject({ totalWorth: 115_920, total2: 0, total1: 0 })
  })

  it('adds the 2★ and 1★ pieces at their destroy value', () => {
    // Snapshot 2 has no count (its rows could not be read): it keeps snapshot 1's.
    const rarity: ArtifactRarityHistory = {
      counts: new Map([
        [1, counts(452, 342)],
        [3, counts(0, 0)],
      ]),
    }
    const { rows } = monthlyAnalysis(snapshots, materials, 2026, 12, rarity)
    // 12 × 2,520 + 68 × 1,260 + 342 × 840 + 452 × 420
    expect(rows[0]!.artifact).toMatchObject({
      totalWorth: 593_040,
      diffWorth: 593_040,
      total2: 342,
      total1: 452,
    })
    expect(rows[1]!.artifact).toMatchObject({
      totalWorth: 593_040,
      diffWorth: 0,
      diff2: 0,
      diff1: 0,
    })
    expect(rows[2]!.artifact).toMatchObject({
      totalWorth: 0,
      diffWorth: -593_040,
      diff2: -342,
      diff1: -452,
    })
  })
})
