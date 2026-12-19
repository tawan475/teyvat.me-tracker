import { decodeBag } from '@gdt/game-data/bag'
import bagJson from '@gdt/game-data/data/bag.json'
import materialsJson from '@gdt/game-data/data/materials.json'
import type { BagFile, MaterialIndexFile } from '@gdt/game-data/format'
import { entryId } from '@gdt/game-data/icons'
import { describe, expect, it } from 'vitest'
import {
  buildItems,
  detailItemFor,
  listedKeys,
  materialItem,
  notSharedNow,
} from '../material-items'
import {
  WALLET_KEYS,
  bagTabs,
  collectedElsewhere,
  compareInGame,
  loadCatalogKeys,
  loadMaterialMeta,
  materialMeta,
  metaFor,
  tabsHolding,
  walletKeys,
  type MaterialMeta,
  type TabKey,
} from '../material-meta'

const indexFile = materialsJson as unknown as MaterialIndexFile
const bag = decodeBag(bagJson as unknown as BagFile, indexFile)
const index = {
  id: (key: string) => {
    const entry = Object.hasOwn(indexFile.materials, key) ? indexFile.materials[key] : undefined
    return entry === undefined ? undefined : entryId(entry)
  },
}
const meta = (key: string) => metaFor(bag, index, key)
const item = (key: string, m: MaterialMeta = meta(key)) => ({ key, name: key, ...m })

/** The game's tab keys left to right, then Other. */
const TAB_ORDER: TabKey[] = [...bag.tabs.map((t) => t.key), 'other']

describe('materials in the in-game Inventory tabs', () => {
  it('puts each material in the tab the game shows it in', () => {
    const tabOf = (key: string) => meta(key).tab
    // The game keeps enhancement ores with the weapons and Sanctifying items with the artifacts.
    expect(['MysticEnhancementOre', 'FineEnhancementOre', 'EnhancementOre'].map(tabOf)).toEqual([
      'weapon',
      'weapon',
      'weapon',
    ])
    expect(['SanctifyingEssence', 'SanctifyingUnction'].map(tabOf)).toEqual([
      'artifact',
      'artifact',
    ])
    for (const key of [
      'HerosWit',
      'TeachingsOfFreedom',
      'CrownOfInsight',
      'AgnidusAgateSliver',
      'DvalinsPlume',
      'SlimeCondensate',
    ]) {
      expect(tabOf(key), key).toBe('development')
    }
    expect(tabOf('AdeptusTemptation')).toBe('food')
    for (const key of ['Cecilia', 'IronChunk', 'CrystalChunk', 'RawMeat', 'Medaka']) {
      expect(tabOf(key), key).toBe('material')
    }
    expect(tabOf('WindCatcher')).toBe('gadget')
    expect(tabOf('AncientForgingBlueprint')).toBe('quest')
    expect(tabOf('IntertwinedFate')).toBe('precious')
    // A furnishing blueprint: the game lists blueprints with the precious items.
    expect(tabOf('AdventurerCamp')).toBe('precious')
  })

  it('sends keys in no tab, and keys newer than the data, to Other', () => {
    for (const key of ['Mora', 'Primogem', 'GenesisCrystal', 'OriginalResin', 'CeciliaSeed']) {
      expect(meta(key).tab, key).toBe('other')
    }
    const unknown = meta('SomethingFromAFuturePatch')
    expect(unknown).toEqual({
      tab: 'other',
      order: Number.MAX_SAFE_INTEGER,
      id: Number.MAX_SAFE_INTEGER,
    })
    // Before the data loads, everything is Other (nothing is dropped).
    const fake = { tab: () => null, sortKey: () => 7 }
    expect(metaFor(fake, { id: () => 42 }, 'Mora')).toEqual({ tab: 'other', order: 7, id: 42 })
  })

  it('lists the tabs an account fills, in the game order, Other last', () => {
    const items = ['Mora', 'Cecilia', 'HerosWit', 'MysticEnhancementOre', 'Cecilia'].map((key) =>
      item(key),
    )
    expect(tabsHolding(bag.tabs, items)).toEqual(['weapon', 'development', 'material', 'other'])
    expect(tabsHolding(bag.tabs, [])).toEqual([])
    // Furnishings holds no material a capture can have.
    expect(bag.tabs.find((t) => t.key === 'furnishing')?.size).toBe(0)
  })
})

describe('the in-game order', () => {
  it('orders a tab as the game does', () => {
    const sorted = (keys: string[]) =>
      keys
        .map((key) => item(key))
        .sort(compareInGame)
        .map((i) => i.key)
    // EXP books and ores: highest rarity first.
    expect(sorted(['WanderersAdvice', 'HerosWit', 'AdventurersExperience'])).toEqual([
      'HerosWit',
      'AdventurersExperience',
      'WanderersAdvice',
    ])
    expect(sorted(['EnhancementOre', 'MysticEnhancementOre', 'FineEnhancementOre'])).toEqual([
      'MysticEnhancementOre',
      'FineEnhancementOre',
      'EnhancementOre',
    ])
    // Exactly the data's order inside a tab, so a data fix flows through.
    const development = [
      'AgnidusAgateChunk',
      'TeachingsOfFreedom',
      'HerosWit',
      'DvalinsPlume',
      'SlimeCondensate',
      'SlimeSecretions',
      'CrownOfInsight',
      'PhilosophiesOfFreedom',
    ]
    expect(sorted(development)).toEqual([...development].sort(bag.order))
  })

  it('orders All tab by tab, then the tab order, Other (wallet first, then by id) and unknown keys last', () => {
    const keys = [
      'SomethingFromAFuturePatch',
      'CeciliaSeed',
      'Primogem',
      'IntertwinedFate',
      'AncientForgingBlueprint',
      'WindCatcher',
      'Cecilia',
      'AdeptusTemptation',
      'Mora',
      'HerosWit',
      'SanctifyingEssence',
      'ConquestTalisman',
      'MysticEnhancementOre',
      'AgnidusAgateSliver',
    ]
    const sorted = keys.map((key) => item(key)).sort(compareInGame)
    expect(sorted.map((i) => i.key)).toEqual([
      'MysticEnhancementOre',
      'SanctifyingEssence',
      // Development: EXP books before gems, as in game.
      'HerosWit',
      'AgnidusAgateSliver',
      'AdeptusTemptation',
      'Cecilia',
      'WindCatcher',
      'AncientForgingBlueprint',
      'IntertwinedFate',
      // Other: the wallet's order, then item id, then keys the data doesn't know.
      'Mora',
      'Primogem',
      'ConquestTalisman',
      'CeciliaSeed',
      'SomethingFromAFuturePatch',
    ])
    // Tab by tab, never back.
    const ranks = sorted.map((i) => TAB_ORDER.indexOf(i.tab))
    expect(ranks).toEqual([...ranks].sort((a, b) => a - b))
  })

  it('keeps every material of a whole tab in the data order across All', () => {
    const all = Object.keys(indexFile.materials)
    const shuffled = [...all].sort((a, b) => (a.length % 7) - (b.length % 7) || b.localeCompare(a))
    const sorted = shuffled.map((key) => item(key)).sort(compareInGame)
    const inTabs = sorted.filter((i) => i.tab !== 'other').map((i) => i.key)
    expect(inTabs).toEqual(all.filter((key) => bag.tab(key)).sort(bag.order))
    const ranks = sorted.map((i) => TAB_ORDER.indexOf(i.tab))
    expect(ranks).toEqual([...ranks].sort((a, b) => a - b))
  })
})

describe('the page loader', () => {
  it('places keys once the bag and the index are in', async () => {
    expect(materialMeta('HerosWit').tab).toBe('other')
    await loadMaterialMeta()
    expect(bagTabs().map((t) => t.key)).toEqual(bag.tabs.map((t) => t.key))
    expect(materialMeta('HerosWit')).toEqual(meta('HerosWit'))
    const ore = materialItem('MysticEnhancementOre', 12)
    expect(ore).toMatchObject({ tab: 'weapon', count: 12, wallet: false })
    expect(materialItem('IntertwinedFate', 3)).toMatchObject({ tab: 'precious', wallet: true })
    expect(materialItem('Mora', 1)).toMatchObject({ tab: 'other', wallet: true })
  })
})

describe('the wallet strip', () => {
  // Issue 12: Original Resin is covered by Capture's Account numbers switch,
  // Realm Currency by its Serenitea Pot switch (the history's `hidden`).
  it('has a tile per currency, at 0 too, while every count is shared', () => {
    expect(walletKeys()).toEqual(WALLET_KEYS)
    expect(walletKeys([])).toEqual(WALLET_KEYS)
    expect(walletKeys()).toHaveLength(12)
    expect(walletKeys()).toContain('OriginalResin')
    expect(walletKeys()).toContain('RealmCurrency')
  })

  it("leaves out the tile of a count the newest capture's switches cover", () => {
    const without = (keys: string[]) => WALLET_KEYS.filter((key) => !keys.includes(key))
    expect(walletKeys(['OriginalResin'])).toEqual(without(['OriginalResin']))
    expect(walletKeys(['RealmCurrency'])).toEqual(without(['RealmCurrency']))
    expect(walletKeys(['OriginalResin', 'RealmCurrency'])).toEqual(
      without(['OriginalResin', 'RealmCurrency']),
    )
    // The order of the rest stays, and the other resin tiles with it.
    expect(walletKeys(['OriginalResin']).slice(-4)).toEqual([
      'FragileResin',
      'TransientResin',
      'CondensedResin',
      'RealmCurrency',
    ])
    expect(WALLET_KEYS).toHaveLength(12)
  })

  it('and the bag lists none of them, held, at 0 or as spent', () => {
    const series = (value: number[]) => ({ at: value.map((_, i) => i), value })
    const history = {
      times: [0, 1],
      ids: [1, 2],
      lastSeenAt: 1,
      series: new Map([
        ['Mora', series([5, 6])],
        ['OriginalResin', series([160, 0])],
        ['RealmCurrency', series([900, 950])],
      ]),
      latest: new Map([
        ['Mora', 6],
        ['RealmCurrency', 950],
      ]),
    }
    const keys = (hidden?: string[]) =>
      buildItems({ ...history, ...(hidden ? { hidden } : {}) }).map((i) => [i.key, i.count])
    expect(keys()).toEqual([
      ['Mora', 6],
      ['OriginalResin', 0],
      ['RealmCurrency', 950],
    ])
    expect(keys(['OriginalResin'])).toEqual([
      ['Mora', 6],
      ['RealmCurrency', 950],
    ])
    expect(keys(['OriginalResin', 'RealmCurrency'])).toEqual([['Mora', 6]])
  })
})

describe('a count the newest capture did not share', () => {
  const HIDDEN = { hidden: ['OriginalResin'] }
  const BOTH = { hidden: ['OriginalResin', 'RealmCurrency'] }
  const byKey = new Map([
    ['Mora', materialItem('Mora', 6)],
    ['RealmCurrency', materialItem('RealmCurrency', 950)],
  ])

  it('is told from the history, and only while it is not shared', () => {
    expect(notSharedNow(HIDDEN, 'OriginalResin')).toBe(true)
    expect(notSharedNow(HIDDEN, 'RealmCurrency')).toBe(false)
    expect(notSharedNow(HIDDEN, 'FragileResin')).toBe(false)
    expect(notSharedNow(BOTH, 'RealmCurrency')).toBe(true)
    // Everything shared (no `hidden`), or the history not loaded yet.
    expect(notSharedNow({}, 'OriginalResin')).toBe(false)
    expect(notSharedNow({ hidden: [] }, 'OriginalResin')).toBe(false)
    expect(notSharedNow(null, 'OriginalResin')).toBe(false)
    expect(notSharedNow(undefined, 'OriginalResin')).toBe(false)
  })

  it('is in no list of the bag, and the list given is not touched', () => {
    // ("Don't have". A chart pinned on it keeps its tile: trackedTiles,
    // material-stats.test.)
    const keys = ['Mora', 'OriginalResin', 'Primogem', 'RealmCurrency']
    expect(listedKeys(keys, HIDDEN)).toEqual(['Mora', 'Primogem', 'RealmCurrency'])
    expect(listedKeys(keys, BOTH)).toEqual(['Mora', 'Primogem'])
    expect(keys).toEqual(['Mora', 'OriginalResin', 'Primogem', 'RealmCurrency'])
    expect(listedKeys(keys, {})).toBe(keys)
    expect(listedKeys(keys, null)).toBe(keys)
    expect(listedKeys(keys, { hidden: [] })).toBe(keys)
    // None of them in it: the same list.
    const others = ['Mora', 'Primogem']
    expect(listedKeys(others, BOTH)).toBe(others)
    expect(listedKeys(['OriginalResin'], HIDDEN)).toEqual([])
  })

  it('is not offered by the Track picker, whose list is the bag', () => {
    // The picker lists `buildItems`: a count that is not shared now cannot
    // be newly pinned. One pinned before keeps its tile and its slot.
    const history = {
      times: [1],
      ids: [1],
      lastSeenAt: 1,
      series: new Map([
        ['Mora', { at: [0], value: [6] }],
        ['OriginalResin', { at: [0], value: [160] }],
        ['RealmCurrency', { at: [0], value: [950] }],
      ]),
      latest: new Map([
        ['Mora', 6],
        ['RealmCurrency', 950],
      ]),
    }
    expect(buildItems({ ...history, ...HIDDEN }).map((item) => item.key)).toEqual([
      'Mora',
      'RealmCurrency',
    ])
    expect(buildItems({ ...history, ...BOTH }).map((item) => item.key)).toEqual(['Mora'])
  })

  it('opens no detail, whichever way it is asked for', () => {
    expect(detailItemFor('OriginalResin', byKey, HIDDEN)).toBeNull()
    expect(detailItemFor('RealmCurrency', byKey, BOTH)).toBeNull()
    expect(detailItemFor(null, byKey, HIDDEN)).toBeNull()
    expect(detailItemFor('', byKey, HIDDEN)).toBeNull()
  })

  it('while every other key opens as before: held, or at 0 when never held', () => {
    expect(detailItemFor('Mora', byKey, HIDDEN)).toBe(byKey.get('Mora'))
    expect(detailItemFor('RealmCurrency', byKey, HIDDEN)).toMatchObject({
      key: 'RealmCurrency',
      count: 950,
    })
    expect(detailItemFor('FragileResin', byKey, BOTH)).toMatchObject({
      key: 'FragileResin',
      count: 0,
      wallet: true,
    })
    // Before the history is in nothing is known to be left out.
    expect(detailItemFor('OriginalResin', byKey, undefined)).toMatchObject({
      key: 'OriginalResin',
      count: 0,
    })
  })

  it('and opens again once a newer capture shares it', () => {
    const held = new Map([...byKey, ['OriginalResin', materialItem('OriginalResin', 160)]])
    expect(detailItemFor('OriginalResin', held, HIDDEN)).toBeNull()
    expect(detailItemFor('OriginalResin', held, {})).toMatchObject({ count: 160 })
  })
})

describe("Don't have", () => {
  it('leaves out what Collections tracks: blueprints, recipes, diagrams, spincrystals', () => {
    expect(collectedElsewhere('RadiantSpincrystal12', 141012)).toBe(true)
    expect(collectedElsewhere('RecipeZharkoye', 109655)).toBe(true)
    expect(collectedElsewhere('DiagramAnemoTreasureCompass', 221009)).toBe(true)
    expect(collectedElsewhere('WineOClock', 350013)).toBe(true)
    expect(collectedElsewhere('AlchemistsCraftingBench', 394306)).toBe(true)
    expect(collectedElsewhere('SilkenFeather', 113061)).toBe(false)
    expect(collectedElsewhere('IntertwinedFate', 223)).toBe(false)
  })

  it('lists the bag catalog without them', async () => {
    const keys = await loadCatalogKeys()
    expect(keys).toContain('SilkenFeather')
    expect(keys.some((key) => key.startsWith('RadiantSpincrystal'))).toBe(false)
    expect(keys.length).toBeLessThan(2500)
  })
})
