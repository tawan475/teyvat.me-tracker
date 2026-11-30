import { describe, expect, it } from 'vitest'
import {
  buildMarkerGrid,
  countByKind,
  DEFAULT_MARKER_FIT,
  forEachInView,
  isMarkerId,
  MARKER_ID_BASE,
  markerGroup,
  markerGroupCount,
  markerId,
  markerKindKey,
  markerKindName,
  markerKindOfKey,
  markerNumber,
  markerNumberBound,
  markerOnFloor,
  mergeMarkerNames,
  parseMarkerIndex,
  parseMarkerKinds,
  parseMarkerNames,
  parseMarkerPoints,
  searchMarkerKinds,
  type MarkerKinds,
} from '../map-markers'
import { createMarkerLoader, isMarkerNotFound, MARKER_RECHECK_MS } from '../map-marker-data'
// The contract's fixture, byte for byte (refs/map-p2/contract/markers-fixture in the playground).
import indexText from './fixtures/markers/index.json?raw'
import kindsText from './fixtures/markers/00000001/kinds.json?raw'
import namesEnText from './fixtures/markers/00000001/names-en.json?raw'
import namesThText from './fixtures/markers/00000001/names-th.json?raw'
import chestsText from './fixtures/markers/00000001/teyvat/chests.json?raw'
import enemiesText from './fixtures/markers/00000001/teyvat/enemies.json?raw'

const FILES: Record<string, string> = {
  'index.json': indexText,
  '00000001/kinds.json': kindsText,
  '00000001/names-en.json': namesEnText,
  '00000001/names-th.json': namesThText,
  '00000001/teyvat/chests.json': chestsText,
  '00000001/teyvat/enemies.json': enemiesText,
}

const kinds = (): MarkerKinds => parseMarkerKinds(JSON.parse(kindsText))!
const rows = (group: ReturnType<typeof parseMarkerPoints>) =>
  Array.from({ length: group!.length }, (_, i) => [
    group!.n[i],
    group!.kind[i],
    group!.x[i],
    group!.z[i],
    group!.floor[i],
    group!.area[i],
  ])

describe('the contract fixture', () => {
  it('reads the index', () => {
    expect(parseMarkerIndex(JSON.parse(indexText))).toEqual({
      rev: '00000001',
      built: '2026-11-30',
      idBase: 1000000000,
      langs: ['en', 'th'],
      maps: {
        teyvat: { scene: 3, groups: { chests: { n: 3, bytes: 0 }, enemies: { n: 2, bytes: 0 } } },
      },
    })
  })

  it('reads the kinds with their defaults', () => {
    const k = kinds()
    expect(k.groups).toHaveLength(13)
    expect(k.groups[0]).toBe('chests')
    expect(k.kinds.map((x) => x.id)).toEqual([1, 4, 5, 120, 300, 500])
    expect(k.byId.get(1)).toEqual({
      id: 1,
      group: 'chests',
      ref: 'chest.common',
      icon: 'UI_Icon_Chest_Normal',
      host: 'g',
      fit: 0.84,
      tier: 1,
      round: false,
      n: 2,
    })
    expect(k.byId.get(5)!.tier).toBeUndefined()
    expect(k.byId.get(120)).toMatchObject({ round: true, fit: DEFAULT_MARKER_FIT })
    expect(k.byId.get(120)!.host).toBeUndefined()
    expect(k.byId.get(300)).toMatchObject({ ref: 'NakuWeed', fit: 0.95 })
    expect(k.byId.get(500)!.icon).toBeUndefined()
  })

  it('reads the points in game units, ids from the base', () => {
    const chests = parseMarkerPoints(JSON.parse(chestsText), kinds())
    expect(rows(chests)).toEqual([
      [1, 1, Math.fround(2327.8), Math.fround(-748.2), 0, 1],
      [2, 1, Math.fround(2330.1), Math.fround(-751), 1010101, 1],
      [7, 4, Math.fround(-1000.5), Math.fround(2000.7), 10101, 2],
    ])
    expect(Array.from(chests!.n, markerId)).toEqual([1000000001, 1000000002, 1000000007])
    const enemies = parseMarkerPoints(JSON.parse(enemiesText), kinds())
    expect(rows(enemies)).toEqual([
      [3, 120, 2300, -740, 0, 1],
      [4, 120, Math.fround(2305), Math.fround(-740.5), -1, 0],
    ])
  })

  it('reads the names, Thai over English', () => {
    const en = parseMarkerNames(JSON.parse(namesEnText))!
    const th = parseMarkerNames(JSON.parse(namesThText))!
    expect(en.kinds.size).toBe(6)
    const merged = mergeMarkerNames(th, en)
    expect(merged.kinds.get(1)).toBe('หีบสมบัติธรรมดา')
    expect(merged.kinds.get(4)).toBe('Luxurious Chest')
    expect(merged.kinds.get(500)).toBe('Cave')
    expect(markerKindName(kinds().byId.get(300)!, merged, '?')).toBe('Naku Weed')
  })
})

describe('reader rules', () => {
  const index = () => JSON.parse(indexText) as Record<string, unknown>

  it('ignores unknown keys everywhere', () => {
    const i = {
      ...index(),
      extra: 1,
      maps: { teyvat: { scene: 3, x: 1, groups: { chests: { n: 3, bytes: 0, y: 2 } } } },
    }
    expect(parseMarkerIndex(i)!.maps.teyvat!.groups.chests).toEqual({ n: 3, bytes: 0 })
    const k = JSON.parse(kindsText)
    k.more = true
    k.kinds[0].shiny = 'yes'
    expect(parseMarkerKinds(k)!.byId.get(1)).not.toHaveProperty('shiny')
    expect(parseMarkerNames({ v: 1, kinds: { 1: 'A' }, other: 2 })!.kinds.get(1)).toBe('A')
    expect(
      parseMarkerPoints({ v: 1, points: [1, 1, 0, 0, 0, 0], other: [] }, kinds())!.length,
    ).toBe(1)
  })

  it('skips every file with a newer v', () => {
    expect(parseMarkerIndex({ ...index(), v: 2 })).toBeNull()
    expect(parseMarkerKinds({ ...JSON.parse(kindsText), v: 2 })).toBeNull()
    expect(parseMarkerNames({ v: 2, kinds: {} })).toBeNull()
    expect(parseMarkerPoints({ v: 2, points: [] }, kinds())).toBeNull()
  })

  it('leaves out kinds of an unknown group and points of an unknown kind', () => {
    const k = JSON.parse(kindsText)
    k.kinds.push({ id: 9, group: 'future', ref: 'other.x', n: 0 })
    const read = parseMarkerKinds(k)!
    expect(read.byId.has(9)).toBe(false)
    const points = parseMarkerPoints(
      { v: 1, points: [1, 9, 10, 20, 0, 0, 2, 1, 30, 40, 0, 5] },
      read,
    )!
    expect(rows(points)).toEqual([[2, 1, 3, 4, 0, 5]])
  })

  it('reads a fit above 1 (an icon box wider than the head) up to 1.5', () => {
    const k = parseMarkerKinds({
      v: 1,
      groups: ['ores'],
      kinds: [
        { id: 1, group: 'ores', ref: 'a', fit: 1.15, n: 0 },
        { id: 2, group: 'ores', ref: 'b', fit: 1.5, n: 0 },
        { id: 3, group: 'ores', ref: 'c', fit: 1.51, n: 0 },
        { id: 4, group: 'ores', ref: 'd', fit: 0, n: 0 },
      ],
    })!
    expect([1, 2, 3, 4].map((id) => k.byId.get(id)!.fit)).toEqual([
      1.15,
      1.5,
      DEFAULT_MARKER_FIT,
      DEFAULT_MARKER_FIT,
    ])
  })

  it('ignores unknown or out-of-range kind fields', () => {
    const k = parseMarkerKinds({
      v: 1,
      groups: ['chests'],
      kinds: [
        { id: 2, group: 'chests', ref: 'chest.x', host: 'z', fit: 3, tier: 9, round: 'yes', n: 0 },
      ],
    })!
    expect(k.byId.get(2)).toEqual({
      id: 2,
      group: 'chests',
      ref: 'chest.x',
      fit: DEFAULT_MARKER_FIT,
      round: false,
      n: 0,
    })
  })

  it('reads malformed input as null, never throwing', () => {
    const bad: unknown[] = [null, undefined, 1, 'x', [], {}, { v: '1' }, { v: 0 }]
    for (const value of bad) {
      expect(parseMarkerIndex(value)).toBeNull()
      expect(parseMarkerKinds(value)).toBeNull()
      expect(parseMarkerNames(value)).toBeNull()
      expect(parseMarkerPoints(value, kinds())).toBeNull()
    }
    expect(parseMarkerIndex({ ...index(), rev: 'ABC' })).toBeNull()
    expect(parseMarkerIndex({ ...index(), idBase: 5 })).toBeNull()
    expect(parseMarkerIndex({ ...index(), langs: 'en' })).toBeNull()
    expect(
      parseMarkerIndex({
        ...index(),
        maps: { teyvat: { scene: 3, groups: { a: { n: -1, bytes: 0 } } } },
      }),
    ).toBeNull()
    expect(
      parseMarkerKinds({ v: 1, groups: ['a'], kinds: [{ id: 0, group: 'a', ref: 'x', n: 0 }] }),
    ).toBeNull()
    expect(
      parseMarkerKinds({ v: 1, groups: ['a'], kinds: [{ id: 70000, group: 'a', ref: 'x', n: 0 }] }),
    ).toBeNull()
    expect(
      parseMarkerKinds({
        v: 1,
        groups: ['a'],
        kinds: [
          { id: 1, group: 'a', ref: 'x', n: 0 },
          { id: 1, group: 'a', ref: 'y', n: 0 },
        ],
      }),
    ).toBeNull()
    expect(
      parseMarkerKinds({ v: 1, groups: ['a'], kinds: [{ id: 1, group: 'a', n: 0 }] }),
    ).toBeNull()
    expect(parseMarkerNames({ v: 1, kinds: { 1: 5 } })).toBeNull()
    expect(parseMarkerPoints({ v: 1, points: [1, 1, 0, 0, 0] }, kinds())).toBeNull()
    expect(parseMarkerPoints({ v: 1, points: [1, 1, 0.5, 0, 0, 0] }, kinds())).toBeNull()
    expect(parseMarkerPoints({ v: 1, points: [1, 1, '0', 0, 0, 0] }, kinds())).toBeNull()
    expect(parseMarkerPoints({ v: 1, points: [0, 1, 0, 0, 0, 0] }, kinds())).toBeNull()
    expect(parseMarkerPoints({ v: 1, points: [2 ** 31, 1, 0, 0, 0, 0] }, kinds())).toBeNull()
  })

  it('refuses points whose numbers are not strictly ascending', () => {
    const k = kinds()
    const point = (n: number) => [n, 1, 0, 0, 0, 0]
    expect(
      parseMarkerPoints({ v: 1, points: [...point(1), ...point(2), ...point(9)] }, k),
    ).not.toBeNull()
    expect(parseMarkerPoints({ v: 1, points: [...point(2), ...point(1)] }, k)).toBeNull()
    expect(parseMarkerPoints({ v: 1, points: [...point(2), ...point(2)] }, k)).toBeNull()
    // Checked over every point, the skipped kinds' too.
    const unknownKind = [3, 999, 0, 0, 0, 0]
    expect(parseMarkerPoints({ v: 1, points: [...point(5), ...unknownKind] }, k)).toBeNull()
  })

  it('reads map and group keys without the prototype, and ignores __proto__', () => {
    const text =
      '{"v":1,"rev":"00000001","idBase":1000000000,"langs":["en"],"maps":{' +
      '"__proto__":{"scene":9,"groups":{}},' +
      '"teyvat":{"scene":3,"groups":{"__proto__":{"n":1,"bytes":0},"chests":{"n":3,"bytes":0}}}}}'
    const index = parseMarkerIndex(JSON.parse(text))!
    expect(Object.keys(index.maps)).toEqual(['teyvat'])
    expect(Object.keys(index.maps.teyvat!.groups)).toEqual(['chests'])
    expect(Object.getPrototypeOf(index.maps)).toBeNull()
    // Lookups by a prototype's own names find nothing.
    expect(index.maps['toString']).toBeUndefined()
    expect(index.maps.teyvat!.groups['constructor']).toBeUndefined()
    expect(markerGroupCount(index, 'teyvat', 'hasOwnProperty')).toBe(0)
    expect(markerGroupCount(index, 'constructor', 'chests')).toBe(0)
  })

  it('ignores names keyed by anything but a kind id', () => {
    expect([...parseMarkerNames({ v: 1, kinds: { 1: 'A', x: 'B', '01': 'C' } })!.kinds]).toEqual([
      [1, 'A'],
    ])
  })

  it('checks column lengths', () => {
    expect(() => markerGroup(2, { n: new Int32Array(3) })).toThrow()
    expect(markerGroup(2).x).toHaveLength(2)
  })
})

describe('ids and settings keys', () => {
  it('maps numbers to ids and back', () => {
    expect(MARKER_ID_BASE).toBe(1_000_000_000)
    expect(markerId(1)).toBe(1000000001)
    expect(markerNumber(1000000001)).toBe(1)
    expect(isMarkerId(1000000001)).toBe(true)
    expect(isMarkerId(MARKER_ID_BASE)).toBe(false)
    expect(isMarkerId(300012)).toBe(false)
    expect(isMarkerId(2 ** 31)).toBe(false)
    expect(isMarkerId(1000000001.5)).toBe(false)
    expect(markerNumber(300012)).toBeNull()
    expect(markerNumber(2 ** 31 - 1)).toBe(2 ** 31 - 1 - MARKER_ID_BASE)
  })

  it('names a kind in the saved settings', () => {
    expect(markerKindKey(120)).toBe('m120')
    expect(markerKindOfKey('m120')).toBe(120)
    expect(markerKindOfKey('m65535')).toBe(65535)
    for (const key of ['waypoint', 'm', 'm0', 'm012', 'm65536', 'm1x', 'M1']) {
      expect(markerKindOfKey(key)).toBeNull()
    }
    // Fits the saved settings' kind key pattern.
    expect(/^[a-z][a-zA-Z0-9]{0,31}$/.test(markerKindKey(65535))).toBe(true)
  })
})

describe('markerOnFloor', () => {
  const surface = 0
  const floor = 1010101
  const group = 10101
  const unknown = -1

  it('with the surface shown, only surface points draw normally', () => {
    expect(markerOnFloor(surface, null, null)).toBe(true)
    expect(markerOnFloor(floor, null, null)).toBe(false)
    expect(markerOnFloor(group, null, null)).toBe(false)
    expect(markerOnFloor(unknown, null, null)).toBe(false)
  })

  it('with floor F of group G, points on F or of G draw normally', () => {
    expect(markerOnFloor(surface, floor, group)).toBe(false)
    expect(markerOnFloor(floor, floor, group)).toBe(true)
    expect(markerOnFloor(1010102, floor, group)).toBe(false)
    expect(markerOnFloor(group, floor, group)).toBe(true)
    expect(markerOnFloor(10102, floor, group)).toBe(false)
    expect(markerOnFloor(unknown, floor, group)).toBe(false)
    expect(markerOnFloor(group, floor, null)).toBe(false)
  })
})

describe('marker grid', () => {
  /** A small seeded generator, so a failure repeats. */
  function random(seed: number) {
    return () => {
      seed = (seed * 1664525 + 1013904223) >>> 0
      return seed / 2 ** 32
    }
  }

  it('finds exactly the points inside a rectangle', () => {
    const next = random(7)
    const count = 5000
    const px = new Float64Array(count)
    const py = new Float64Array(count)
    for (let i = 0; i < count; i++) {
      px[i] = next() * 20000 - 3000
      py[i] = next() * 15000 - 1000
    }
    px[0] = NaN
    const grid = buildMarkerGrid(px, py, 512)
    for (let round = 0; round < 200; round++) {
      const a = next() * 26000 - 5000
      const b = next() * 26000 - 5000
      const c = next() * 20000 - 3000
      const d = next() * 20000 - 3000
      const [x0, x1] = round % 10 === 0 ? [a, a] : [Math.min(a, b), Math.max(a, b)]
      const [y0, y1] = [Math.min(c, d), Math.max(c, d)]
      const found: number[] = []
      forEachInView(grid, x0, y0, x1, y1, (i) => found.push(i))
      const expected: number[] = []
      for (let i = 0; i < count; i++) {
        if (px[i]! >= x0 && px[i]! <= x1 && py[i]! >= y0 && py[i]! <= y1) expected.push(i)
      }
      expect(found.sort((p, q) => p - q)).toEqual(expected)
    }
    // A point exactly on the edges and the whole picture.
    const all: number[] = []
    forEachInView(grid, -1e9, -1e9, 1e9, 1e9, (i) => all.push(i))
    expect(all).toHaveLength(count - 1)
    const edge: number[] = []
    forEachInView(grid, px[1]!, py[1]!, px[1]!, py[1]!, (i) => edge.push(i))
    expect(edge).toEqual([1])
  })

  it('handles no points and empty rectangles', () => {
    const grid = buildMarkerGrid(new Float32Array(0), new Float32Array(0))
    const seen: number[] = []
    forEachInView(grid, 0, 0, 100, 100, (i) => seen.push(i))
    const one = buildMarkerGrid([5], [5])
    forEachInView(one, 10, 0, 0, 10, (i) => seen.push(i))
    expect(seen).toEqual([])
  })
})

describe('search and counts', () => {
  it('searches kind names, folded, names starting with the query first', () => {
    const names = mergeMarkerNames(
      { kinds: new Map([[120, 'Hilichurl']]) },
      parseMarkerNames(JSON.parse(namesEnText))!,
    )
    const k = kinds()
    expect(searchMarkerKinds(k.kinds, names, 'chest').map((x) => x.id)).toEqual([1, 4, 5])
    expect(searchMarkerKinds(k.kinds, names, 'LUX').map((x) => x.id)).toEqual([4])
    expect(searchMarkerKinds(k.kinds, names, 'c').map((x) => x.id)).toEqual([1, 500, 4, 5, 120])
    expect(searchMarkerKinds(k.kinds, names, '  ')).toEqual([])
    expect(
      searchMarkerKinds(k.kinds, { kinds: new Map([[300, 'Nàku']]) }, 'naku').map((x) => x.id),
    ).toEqual([300])
  })

  it('counts points per kind and per group', () => {
    const chests = parseMarkerPoints(JSON.parse(chestsText), kinds())!
    expect([...countByKind(chests)]).toEqual([
      [1, 2],
      [4, 1],
    ])
    const index = parseMarkerIndex(JSON.parse(indexText))!
    expect(markerGroupCount(index, 'teyvat', 'chests')).toBe(3)
    expect(markerGroupCount(index, 'teyvat', 'ores')).toBe(0)
    expect(markerGroupCount(index, 'chasm', 'chests')).toBe(0)
  })
})

describe('the marker number bound', () => {
  it('is twice the points over every map and group', () => {
    const index = parseMarkerIndex(JSON.parse(indexText))!
    expect(markerNumberBound(index)).toBe(10)
    expect(markerNumberBound({ ...index, maps: {} })).toBe(0)
  })
})

describe('the loader', () => {
  const HOST = 'https://cdn.example/markers/'

  function fake(files: Record<string, string> = FILES) {
    const asked: string[] = []
    const modes: (string | undefined)[] = []
    let down = false
    let clock = 1_000_000
    const get = async (url: string, init?: RequestInit) => {
      asked.push(url.slice(HOST.length))
      modes.push(init?.cache)
      if (down) throw new TypeError('offline')
      const body = files[url.slice(HOST.length)]
      return body === undefined ? new Response('no', { status: 404 }) : new Response(body)
    }
    return {
      loader: createMarkerLoader(HOST, get, () => clock),
      asked,
      modes,
      setDown: (value: boolean) => (down = value),
      tick: (ms: number) => (clock += ms),
    }
  }

  it('loads each file once and answers the same promise', async () => {
    const { loader, asked } = fake()
    expect(loader.loadMarkerIndex()).toBe(loader.loadMarkerIndex())
    const index = await loader.loadMarkerIndex()
    expect(index.rev).toBe('00000001')
    const a = loader.loadMarkerGroup('00000001', 'teyvat', 'chests')
    expect(loader.loadMarkerGroup('00000001', 'teyvat', 'chests')).toBe(a)
    expect((await a).length).toBe(3)
    expect((await loader.loadMarkerGroup('00000001', 'teyvat', 'enemies')).length).toBe(2)
    expect(loader.loadMarkerKinds('00000001')).toBe(loader.loadMarkerKinds('00000001'))
    expect(asked.sort()).toEqual([
      '00000001/kinds.json',
      '00000001/teyvat/chests.json',
      '00000001/teyvat/enemies.json',
      'index.json',
    ])
  })

  it('asks for no group file the index does not list', async () => {
    const { loader, asked } = fake()
    expect((await loader.loadMarkerGroup('00000001', 'teyvat', 'ores')).length).toBe(0)
    expect((await loader.loadMarkerGroup('00000001', 'chasm', 'chests')).length).toBe(0)
    expect(asked).toEqual(['index.json'])
  })

  it('merges a listed language over English, and reads English alone for another', async () => {
    const { loader, asked } = fake()
    const th = await loader.loadMarkerNames('00000001', 'th')
    expect(th.kinds.get(1)).toBe('หีบสมบัติธรรมดา')
    expect(th.kinds.get(4)).toBe('Luxurious Chest')
    const ja = await loader.loadMarkerNames('00000001', 'ja')
    expect(ja.kinds.get(1)).toBe('Common Chest')
    expect(await loader.loadMarkerNames('00000001', 'en')).toBe(ja)
    expect(asked.filter((p) => p.includes('names')).sort()).toEqual([
      '00000001/names-en.json',
      '00000001/names-th.json',
    ])
  })

  it('does not keep a failure: the next call fetches again', async () => {
    const { loader, asked, setDown } = fake()
    setDown(true)
    await expect(loader.loadMarkerIndex()).rejects.toThrow()
    setDown(false)
    expect((await loader.loadMarkerIndex()).rev).toBe('00000001')
    expect(asked).toEqual(['index.json', 'index.json'])
  })

  it('fails on an error answer or a file it cannot read, and retries', async () => {
    const files: Record<string, string> = {
      ...FILES,
      'index.json': JSON.stringify({ ...JSON.parse(indexText), v: 2 }),
    }
    const { loader } = fake(files)
    await expect(loader.loadMarkerIndex()).rejects.toThrow(/not readable/)
    files['index.json'] = indexText
    expect((await loader.loadMarkerIndex()).rev).toBe('00000001')
    delete files['00000001/kinds.json']
    await expect(loader.loadMarkerKinds('00000001')).rejects.toThrow(/404/)
    await expect(loader.loadMarkerGroup('00000001', 'teyvat', 'chests')).rejects.toThrow()
    files['00000001/kinds.json'] = kindsText
    expect((await loader.loadMarkerGroup('00000001', 'teyvat', 'chests')).length).toBe(3)
  })

  it('falls back to English when a language file is missing or unreadable', async () => {
    const files = { ...FILES }
    delete files['00000001/names-th.json']
    const { loader } = fake(files)
    const th = await loader.loadMarkerNames('00000001', 'th')
    expect(th.kinds.get(1)).toBe('Common Chest')
    const broken = fake({ ...FILES, '00000001/names-th.json': '{"v":1,"kinds":[' })
    expect((await broken.loader.loadMarkerNames('00000001', 'th')).kinds.get(1)).toBe(
      'Common Chest',
    )
    const newer = fake({ ...FILES, '00000001/names-th.json': '{"v":2,"kinds":{}}' })
    expect((await newer.loader.loadMarkerNames('00000001', 'th')).kinds.get(1)).toBe('Common Chest')
  })

  it('reads no names, without failing, when names-en.json is missing too', async () => {
    const files = { ...FILES }
    delete files['00000001/names-en.json']
    const { loader } = fake(files)
    expect((await loader.loadMarkerNames('00000001', 'en')).kinds.size).toBe(0)
    // Thai still reads its own names, with no English under them.
    const th = await loader.loadMarkerNames('00000001', 'th')
    expect(th.kinds.get(1)).toBe('หีบสมบัติธรรมดา')
    expect(th.kinds.get(4)).toBeUndefined()
    // The kinds and points still load.
    expect((await loader.loadMarkerGroup('00000001', 'teyvat', 'chests')).length).toBe(3)
  })

  it('says a 404 is a 404', async () => {
    const files = { ...FILES }
    delete files['00000001/teyvat/chests.json']
    const { loader } = fake(files)
    const error = await loader.loadMarkerGroup('00000001', 'teyvat', 'chests').catch((e) => e)
    expect(isMarkerNotFound(error)).toBe(true)
    expect(isMarkerNotFound(new Error('x'))).toBe(false)
  })

  it('re-reads the index past the kept answer, at most every 5 minutes', async () => {
    const files: Record<string, string> = { ...FILES }
    const { loader, asked, modes, tick } = fake(files)
    expect((await loader.loadMarkerIndex()).rev).toBe('00000001')
    // Same revision: nothing changes.
    expect(await loader.recheckMarkerIndex()).toBe(false)
    expect(modes.at(-1)).toBe('no-cache')
    // A new revision is live, but a second re-read within 5 minutes asks nothing.
    files['index.json'] = JSON.stringify({ ...JSON.parse(indexText), rev: '00000002' })
    const before = asked.length
    expect(await loader.recheckMarkerIndex()).toBe(false)
    expect(asked.length).toBe(before)
    expect((await loader.loadMarkerIndex()).rev).toBe('00000001')
    tick(MARKER_RECHECK_MS)
    expect(await loader.recheckMarkerIndex()).toBe(true)
    expect((await loader.loadMarkerIndex()).rev).toBe('00000002')
    expect(asked.filter((p) => p === 'index.json')).toHaveLength(3)
  })

  it('counts a failed re-read as one, and answers false', async () => {
    const { loader, asked, setDown, tick } = fake()
    await loader.loadMarkerIndex()
    setDown(true)
    expect(await loader.recheckMarkerIndex()).toBe(false)
    setDown(false)
    expect(await loader.recheckMarkerIndex()).toBe(false)
    expect(asked.filter((p) => p === 'index.json')).toHaveLength(2)
    tick(MARKER_RECHECK_MS)
    expect(await loader.recheckMarkerIndex()).toBe(false)
    expect(asked.filter((p) => p === 'index.json')).toHaveLength(3)
  })
})
