import { describe, expect, it } from 'vitest'
import { ARTIFACT_IDS, POOL_ARTIFACTS, POOL_WEAPONS, WEAPON_IDS, poolItem } from '@gdt/shared'
import { WEAPON_KEYS, weaponInfo } from '@gdt/game-data/catalog'
import { entryId } from '@gdt/game-data/icons'
import file from '@gdt/game-data/data/materials.json'

// The shared chest figures count every weapon of an opening as one item and
// every artifact as another (@gdt/shared map-pool.ts poolItem). The ranges
// are proven against game data: every weapon id the catalog knows is in the
// weapon range, and no material or virtual item id (the material index holds
// both: Mora, Primogems, EXP…) falls in either range. Game data has no
// artifact piece ids (only set ids), so the artifact range is shown by what
// it leaves out: nothing game data names as another kind of item is in it.

const materials = Object.entries(
  (file as unknown as { materials: Record<string, Parameters<typeof entryId>[0]> }).materials,
).map(([key, entry]) => [key, entryId(entry)] as const)

describe('the pooled item ranges against game data', () => {
  it('holds every weapon the catalog knows in the weapon range', () => {
    const ids = WEAPON_KEYS.map((key) => weaponInfo(key)?.id ?? 0)
    expect(ids.length).toBeGreaterThan(200)
    const outside = WEAPON_KEYS.filter(
      (_, i) => ids[i]! < WEAPON_IDS.min || ids[i]! > WEAPON_IDS.max,
    )
    expect(outside).toEqual([])
    expect(new Set(ids.map(poolItem))).toEqual(new Set([POOL_WEAPONS]))
  })

  it('has no material or virtual item in the weapon or artifact range', () => {
    expect(materials.length).toBeGreaterThan(1000)
    const inRange = materials.filter(([, id]) => id >= WEAPON_IDS.min && id <= ARTIFACT_IDS.max)
    expect(inRange).toEqual([])
    for (const [, id] of materials) expect(poolItem(id)).toBe(id)
    // The ranges meet: nothing between them.
    expect(ARTIFACT_IDS.min).toBe(WEAPON_IDS.max + 1)
    expect(poolItem(ARTIFACT_IDS.min)).toBe(POOL_ARTIFACTS)
  })
})
