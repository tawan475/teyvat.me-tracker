import {
  applyDelta,
  exportedOff,
  GOOD_LIMITS,
  goodDeltaSchema,
  normalizeGood,
  OFF_SWITCHES,
  rollValue,
  type LiveGood,
} from '@gdt/shared'
import { describe, expect, it } from 'vitest'
import { FORMAT_NAME } from '../format-name'
import {
  DELTA_EXAMPLE,
  DELTA_PATHS,
  FILE_EXAMPLE,
  FILE_LIMITS,
  KEY_DOCS,
  showJson,
} from '../reference'

/**
 * The developer page documents what the code does: every example it shows
 * must pass the tracker's own checks whole (normalizeGood keeps a part only
 * when all of it is in range), so a doc that drifts from the code fails here.
 */
const doc = (key: string) => KEY_DOCS.find((d) => d.key === key)!.example

describe('the developer page', () => {
  it('lists every gi_* key Teyvat.me Capture writes, once', () => {
    const keys = KEY_DOCS.flatMap((d) => d.key.split(', '))
    expect(new Set(keys).size).toBe(keys.length)
    expect([...keys].sort()).toEqual([
      'gi_achievement_counts',
      'gi_achievement_progress',
      'gi_achievement_times',
      'gi_achievements',
      'gi_anecdotes',
      'gi_capture',
      'gi_characters',
      'gi_chests',
      'gi_collections',
      'gi_endgame',
      'gi_events',
      'gi_exp',
      'gi_exploration',
      'gi_guid',
      'gi_miliastra',
      'gi_objects',
      'gi_off',
      'gi_player',
      'gi_rolls',
      'gi_tasks',
      'gi_teapot',
      'gi_wardrobe',
    ])
  })

  it('shows examples the tracker keeps whole', () => {
    // gi_off and gi_rolls have their own tests below: what a file leaves
    // out, and a key on each artifact.
    const top = Object.fromEntries(
      KEY_DOCS.filter(
        (d) => !d.key.includes(',') && d.key !== 'gi_off' && d.key !== 'gi_rolls',
      ).map((d) => [d.key, d.example]),
    )
    const good = normalizeGood({ ...FILE_EXAMPLE, ...top, weapons: [doc('gi_guid, gi_exp')] })
    expect(good.player).toEqual(doc('gi_player'))
    expect(good.achievements).toEqual(doc('gi_achievements'))
    expect(Object.fromEntries(good.achievementTimes!.map(([id, at]) => [String(id), at]))).toEqual(
      doc('gi_achievement_times'),
    )
    expect(good.achievementProgress).toEqual(doc('gi_achievement_progress'))
    expect(good.achievementCounts).toEqual(doc('gi_achievement_counts'))
    expect(Object.fromEntries(good.characterExtras!)).toEqual(doc('gi_characters'))
    expect(good.anecdotes).toEqual(doc('gi_anecdotes'))
    expect(good.tasks).toEqual(doc('gi_tasks'))
    expect(good.collections).toEqual(doc('gi_collections'))
    expect(good.wardrobe).toEqual(doc('gi_wardrobe'))
    expect(good.exploration).toEqual(doc('gi_exploration'))
    expect(good.events).toEqual(doc('gi_events'))
    expect(good.teapot).toEqual(doc('gi_teapot'))
    expect(good.miliastra).toEqual(doc('gi_miliastra'))
    expect(good.endgame).toEqual(doc('gi_endgame'))
    expect(good.capture).toEqual(doc('gi_capture'))
    // gi_chests is read into the map's chest store: every tuple kept, the
    // gadget and the drops as sent.
    expect(good.chests).toEqual({
      seen: [
        {
          scene: 3,
          group: 133001005,
          config: 5001,
          tier: 1,
          x: 2310.12,
          y: 250.5,
          z: -760.34,
          state: 0,
          gadget: 70210011,
        },
      ],
      opened: [
        {
          scene: 3,
          group: 133001007,
          config: 7004,
          tier: 1,
          x: 2401,
          y: 240.1,
          z: -802.6,
          time: 1796000000,
          gadget: 70210011,
          drops: [201, 2, 202, 1234, 104002, 3],
        },
        {
          scene: 3,
          group: 133001009,
          config: 9001,
          tier: 4,
          x: 2500.5,
          y: 231,
          z: -640.25,
          time: 1796000900,
          gadget: 70210115,
        },
      ],
    })
    expect(good.itemGuids).toEqual({ artifacts: [], weapons: ['3488998120056947072'] })
    // gi_objects is read into the map's object store: every tuple kept as sent.
    expect(good.objects).toEqual({
      seen: [
        {
          scene: 3,
          group: 133002011,
          config: 11001,
          gadget: 70710006,
          x: 1203.5,
          y: 210.25,
          z: -4410.75,
          state: 0,
          time: 1796000000,
          family: 1,
        },
        {
          scene: 3,
          group: 133002011,
          config: 11004,
          gadget: 70330227,
          x: 1212,
          y: 209,
          z: -4400.5,
          state: 203,
          time: 1796000120,
          family: 4,
        },
      ],
    })
  })

  it('names gi_off as the tracker reads it', () => {
    // The shape lists Capture's switches, all of them, in their fixed order.
    const shape = KEY_DOCS.find((d) => d.key === 'gi_off')!.shape
    const named = [...shape.matchAll(/^\s*\| '([^']+)'/gm)].map((match) => match[1])
    expect(named).toEqual([...OFF_SWITCHES])
    // The example is kept as sent, and takes the bag copies of its parts along.
    const off = doc('gi_off') as string[]
    for (const name of off) expect(OFF_SWITCHES).toContain(name)
    const good = normalizeGood({
      ...FILE_EXAMPLE,
      materials: { Mora: 1, OriginalResin: 160, RealmCurrency: 1800 },
      gi_off: off,
    })
    expect(good.off).toEqual(off)
    expect([...good.materials.keys()]).toEqual(['Mora'])
    // On an upload [] is "everything shared", and a file without the key has
    // none: an older Capture.
    expect(normalizeGood({ ...FILE_EXAMPLE, gi_off: [] }).off).toEqual([])
    expect(normalizeGood(FILE_EXAMPLE).off).toBeUndefined()
    // A file exported from the tracker carries the key only when it names a
    // part: both of those captures export without it.
    expect(exportedOff(off)).toEqual(off)
    expect(exportedOff([])).toBeUndefined()
    expect(exportedOff(undefined)).toBeUndefined()
  })

  it('shows a gi_rolls the tracker keeps, and reads per-substat rolls lists as the note says', () => {
    const shown = doc('gi_rolls') as Record<string, any>
    const artifact: Record<string, any> = {
      ...shown,
      mainStatKey: 'atk_',
      location: '',
      lock: false,
      astralMark: false,
      elixirCrafted: false,
      unactivatedSubstats: [],
    }
    const read = (a: unknown) => normalizeGood({ ...FILE_EXAMPLE, artifacts: [a] }).artifacts[0]!
    expect(read(artifact).rolls).toBe(shown.gi_rolls)
    // The same rolls as per-substat lists (display units): tiers per line, no order across.
    const pairs = (shown.gi_rolls as string).match(/../g)!.map((p) => [+p[0]!, +p[1]!])
    const { gi_rolls: _, ...listed } = artifact
    listed.substats = shown.substats.map((s: { key: string }, line: number) => ({
      ...s,
      rolls: pairs.filter(([l]) => l === line).map(([, t]) => rollValue(s.key, 5, t!)!),
    }))
    expect(read(listed).rolls).toMatch(/^~/)
  })

  it('quotes the file limits the tracker enforces', () => {
    const shown = Object.fromEntries(FILE_LIMITS)
    const n = (value: number) => value.toLocaleString('en-US')
    expect(shown.characters).toBe(n(GOOD_LIMITS.characters))
    expect(shown.weapons).toBe(n(GOOD_LIMITS.weapons))
    expect(shown.artifacts).toBe(n(GOOD_LIMITS.artifacts))
    expect(shown['material keys']).toBe(n(GOOD_LIMITS.materialKeys))
    expect(shown['gi_anecdotes entries']).toBe(n(GOOD_LIMITS.anecdotes))
    expect(shown['Substats per artifact']).toBe(String(GOOD_LIMITS.substats))
    expect(shown['Key length']).toBe(`${GOOD_LIMITS.keyLength} characters`)
  })

  it('shows a live batch the tracker accepts and applies', () => {
    expect(goodDeltaSchema.safeParse(DELTA_EXAMPLE).success).toBe(true)
    const base = {
      ...FILE_EXAMPLE,
      materials: { Mora: 1, MysticEnhancementOre: 3 },
      artifacts: [
        {
          setKey: 'GoldenTroupe',
          slotKey: 'plume',
          level: 16,
          rarity: 5,
          mainStatKey: 'atk',
          location: '',
          lock: false,
          substats: [],
          totalRolls: 8,
          astralMark: false,
          elixirCrafted: false,
          unactivatedSubstats: [],
          gi_guid: '3488998120056947072',
        },
      ],
    } as unknown as LiveGood
    const after = applyDelta(base, DELTA_EXAMPLE.changes as never)
    expect(after.materials).toEqual({ Mora: 48211930 })
    expect(after.characters[0]!.talent.burst).toBe(9)
    expect(after.artifacts[0]!.level).toBe(20)
    expect((after as unknown as Record<string, unknown>).gi_tasks).toEqual({
      resin: { value: 40, nextAt: 1792000540 },
    })
    // Every path the example uses is in the table.
    const heads = new Set(
      DELTA_PATHS.flatMap(([paths]) => paths.split(', ').map((path) => path.split('.')[0])),
    )
    for (const [, path] of DELTA_EXAMPLE.changes)
      expect(heads.has((path as string[])[0])).toBe(true)
  })

  it('keeps JSON that fits on one line, and is the same JSON', () => {
    expect(showJson({ a: [1, 2], b: { c: 1 } })).toBe('{ "a": [1, 2], "b": { "c": 1 } }')
    const long = { list: Array.from({ length: 20 }, (_, i) => i), deep: { x: 'y'.repeat(70) } }
    expect(showJson(long)).toContain('\n  "deep": {\n    "x": ')
    for (const value of [long, DELTA_EXAMPLE, FILE_EXAMPLE, ...KEY_DOCS.map((d) => d.example)]) {
      expect(JSON.parse(showJson(value))).toEqual(value)
    }
  })

  it('has a name', () => {
    expect(FORMAT_NAME.trim()).not.toBe('')
  })
})
