import { describe, expect, it } from 'vitest'
import {
  AREA_LABELS_UP_TO_LEVEL,
  areaLabelsUpTo,
  LabelBoxes,
  wrapLabel,
  LABEL_GAP,
  areaLabelsShownAt,
  clampLevel,
  clampView,
  coverShift,
  MAX_COVER_SHARE,
  DEFAULT_MAP_VIEW_SETTINGS,
  farthestLevel,
  levelStop,
  floorGroupInView,
  hoyolabCenter,
  hoyolabLang,
  hoyolabLink,
  HOYOLAB_LANGS,
  indexUrl,
  keepOnMap,
  kForLevel,
  floorsShownAt,
  kindShownAt,
  levelForScale,
  MAP_CATEGORIES,
  mapViewToSave,
  normalizeMapViewSettings,
  pointStates,
  pxToWorld,
  regionLabelsShownAt,
  scaleFor,
  searchPoints,
  sliderFor,
  stepLevel,
  stopLevel,
  tileIndex,
  tileLevel,
  tileUrl,
  toggleHideFound,
  screenUnit,
  uiUnit,
  visibleTiles,
  worldToPx,
  type MapView,
  shownFloors,
} from '../map-model'
import {
  MAX_MAP_AREAS,
  MAX_MAP_HIDE_FOUND,
  MAX_MAP_KINDS,
  MAX_MAP_TRACK,
  SITE_LANGUAGES,
} from '@gdt/shared/settings'
import { MAP_GROUPS } from '../map-page'
import enMap from '../../i18n/locales/en/map.json'
import type { LayerGroup, MapInfo, MapPoint, MapText } from '../map-types'
import fixture from './fixtures/map-fixture.json'

const maps = fixture.maps as MapInfo[]
const teyvat = maps.find((m) => m.id === 'teyvat')!
const enkanomiya = maps.find((m) => m.id === 'enkanomiya')!
const points = fixture.points as MapPoint[]
const groups = fixture.groups as LayerGroup[]
const text = fixture.text as MapText

const view = (over: Partial<MapView>): MapView => ({
  cx: 0,
  cy: 0,
  k: 1,
  width: 1000,
  height: 600,
  dpr: 1,
  ...over,
})

describe('projection', () => {
  it('puts game units on the maxZoom picture (right = −z, up = +x)', () => {
    const { px, py } = worldToPx(teyvat, 1993.7, -874.2)
    expect(px).toBeCloseTo(34516.4, 6)
    expect(py).toBeCloseTo(20588.6, 6)
  })

  it('round-trips', () => {
    for (const p of points) {
      const map = maps.find((m) => m.scene === p.scene)!
      const { px, py } = worldToPx(map, p.x, p.z)
      const back = pxToWorld(map, px, py)
      expect(back.x).toBeCloseTo(p.x, 9)
      expect(back.z).toBeCloseTo(p.z, 9)
    }
  })
})

describe('the game zoom', () => {
  it('runs from level 6 (slider 0) to level 1 (slider 1), opening at 3.5', () => {
    expect(levelForScale(scaleFor(0))).toBeCloseTo(6, 9)
    expect(levelForScale(scaleFor(1))).toBeCloseTo(1, 9)
    expect(levelForScale(scaleFor(0.5))).toBeCloseTo(3.5, 9)
    expect(sliderFor(scaleFor(0.3))).toBeCloseTo(0.3, 9)
  })

  it('hides waypoints past level 4.4, never Statues or domains', () => {
    expect(kindShownAt('waypoint', 4.4)).toBe(true)
    expect(kindShownAt('waypoint', 4.5)).toBe(false)
    expect(kindShownAt('statue', 6)).toBe(true)
    expect(kindShownAt('domain', 6)).toBe(true)
  })

  it('past level 6 draws no marks and has no floors (D37)', () => {
    for (const kind of ['waypoint', 'statue', 'domain'] as const) {
      expect(kindShownAt(kind, 6.01)).toBe(false)
      expect(kindShownAt(kind, 12)).toBe(false)
    }
    expect(floorsShownAt(1)).toBe(true)
    expect(floorsShownAt(6)).toBe(true)
    expect(floorsShownAt(6.01)).toBe(false)
    // Farther out the nation names stay.
    expect(regionLabelsShownAt(19)).toBe(true)
  })

  it('shows area names past the waypoints, then the region names farther out (R1)', () => {
    expect(AREA_LABELS_UP_TO_LEVEL).toBe(18)
    expect(areaLabelsShownAt(4.4)).toBe(false)
    expect(regionLabelsShownAt(4.4)).toBe(false)
    expect(areaLabelsShownAt(4.5)).toBe(true)
    expect(areaLabelsShownAt(6)).toBe(true)
    expect(areaLabelsShownAt(12)).toBe(true)
    expect(areaLabelsShownAt(18)).toBe(true)
    expect(regionLabelsShownAt(18)).toBe(false)
    expect(areaLabelsShownAt(18.1)).toBe(false)
    expect(regionLabelsShownAt(18.1)).toBe(true)
    expect(regionLabelsShownAt(45)).toBe(true)
  })

  it('switches to nation names between one nation filling the view and the whole map', () => {
    // The user's report: Fontaine filling the view is about level 12, the whole of Teyvat ~40.
    for (const [w, h] of [
      [1366, 704],
      [1750, 950],
      [1920, 1000],
      [390, 780],
      [1000, 900],
    ] as const) {
      const far = farthestLevel(teyvat, w, h, screenUnit(w, h))
      expect(far).toBeGreaterThan(27)
      expect(areaLabelsShownAt(12, far)).toBe(true)
      expect(regionLabelsShownAt(12, far)).toBe(false)
      expect(regionLabelsShownAt(far, far)).toBe(true)
      expect(areaLabelsShownAt(far, far)).toBe(false)
    }
    // Desktop and phone boxes switch at 18 (Teyvat fits at about 42 and 62 there).
    expect(areaLabelsUpTo(farthestLevel(teyvat, 1750, 950, screenUnit(1750, 950)))).toBe(18)
    expect(areaLabelsUpTo(farthestLevel(teyvat, 390, 780, screenUnit(390, 780)))).toBe(18)
    // A squarish box where Teyvat fits at about 27 switches a little nearer.
    const near = farthestLevel(teyvat, 1000, 900, screenUnit(1000, 900))
    expect(areaLabelsUpTo(near)).toBeCloseTo(0.6 * near, 9)
    expect(areaLabelsUpTo(near)).toBeGreaterThan(12)
    // A map that fits sooner still shows its nation names when all in view.
    expect(areaLabelsUpTo(20)).toBe(12)
    expect(regionLabelsShownAt(20, 20)).toBe(true)
    // The small maps (which stop at 6) keep their area names out to 6.
    expect(areaLabelsUpTo(6)).toBe(7)
    expect(areaLabelsShownAt(6, 6)).toBe(true)
    expect(areaLabelsUpTo()).toBe(18)
  })

  it('places names in the order offered, leaving out one that would meet another', () => {
    const boxes = new LabelBoxes()
    expect(boxes.place(100, 100, 40, 10)).toBe(true)
    // The same spot: the first stays, the second is left out.
    expect(boxes.place(100, 100, 40, 10)).toBe(false)
    // Closer than the 4 px gap: left out; just past it: placed.
    expect(boxes.place(100 + 80 + LABEL_GAP - 0.5, 100, 40, 10)).toBe(false)
    expect(boxes.place(100 + 80 + LABEL_GAP, 100, 40, 10)).toBe(true)
    expect(boxes.place(100, 100 + 20 + LABEL_GAP, 40, 10)).toBe(true)
    expect(boxes.count).toBe(3)
    // Many boxes grow the buffers; a new frame starts empty.
    for (let i = 0; i < 100; i++) expect(boxes.place(1000 + i * 100, 0, 10, 10)).toBe(true)
    expect(boxes.count).toBe(103)
    boxes.clear()
    expect(boxes.count).toBe(0)
    expect(boxes.place(100, 100, 40, 10)).toBe(true)
    // The same order every frame places the same names.
    const frame = () => {
      boxes.clear()
      return [
        [0, 0],
        [30, 5],
        [200, 0],
        [210, 8],
      ].map(([x, y]) => boxes.place(x!, y!, 40, 10))
    }
    expect(frame()).toEqual([true, false, true, false])
    expect(frame()).toEqual([true, false, true, false])
  })

  it('goes out until the whole map fits, never short of the game level 6 (D36)', () => {
    const unit = uiUnit(1366, 704)
    const far = farthestLevel(teyvat, 1366, 704, unit)
    const k = kForLevel(teyvat, far, unit)
    // At the farthest level the map just fits: as tall as the box (Teyvat is taller than wide here).
    expect(teyvat.height * k).toBeCloseTo(704, 6)
    expect(teyvat.width * k).toBeLessThanOrEqual(1366 + 1e-6)
    expect(far).toBeGreaterThan(6)
    // A map that already fits at 6 keeps the game range; a box with no size too.
    expect(farthestLevel({ ...teyvat, width: 100, height: 100 }, 1366, 704, unit)).toBe(6)
    expect(farthestLevel(teyvat, 0, 0, unit)).toBe(6)
    expect(clampLevel(30)).toBe(6)
    expect(clampLevel(30, far)).toBe(30)
    expect(clampLevel(far + 5, far)).toBe(far)
    expect(clampLevel(0.2, far)).toBe(0.25)
    expect(clampLevel(0.6, far)).toBe(0.6)
    // A farthest level nearer than 6 never shrinks the game range.
    expect(clampLevel(5.5, 3)).toBe(5.5)
  })

  it('keeps a map that fits wholly in view, only past level 6', () => {
    const box = { width: 1000, height: 600 }
    // Past 6, the map 400 px wide and 800 px tall in the box: x stays where the whole width shows
    // (centre between 40000 - 50000 and 50000), y only on the map.
    const far = { cx: 10, cy: -50, k: 0.01, ...box, level: 20 }
    expect(keepOnMap({ width: 40000, height: 80000 }, far)).toEqual({ cx: 10, cy: 0 })
    expect(keepOnMap({ width: 40000, height: 80000 }, { ...far, cx: -20000 }).cx).toBe(-10000)
    expect(keepOnMap({ width: 40000, height: 80000 }, { ...far, cx: 70000 }).cx).toBe(50000)
    // Just fitting (the farthest level): centred.
    expect(keepOnMap({ width: 100000, height: 80000 }, { ...far, cx: 3 }).cx).toBe(50000)
    // Inside the game's range nothing is centred, the centre just stays on the map.
    expect(keepOnMap({ width: 40000, height: 80000 }, { ...far, level: 6 })).toEqual({
      cx: 10,
      cy: 0,
    })
    expect(keepOnMap({ width: 100, height: 100 }, { ...far, cx: 500, cy: 50, level: 3 })).toEqual({
      cx: 100,
      cy: 50,
    })
  })

  it('steps like the game up to 6, by a factor past it', () => {
    expect(stepLevel(3.5, 1)).toBe(4.5)
    expect(stepLevel(5, 1)).toBe(6)
    // Nearer than the game's level 1 a step multiplies, down to our own limit.
    expect(stepLevel(1.5, -1)).toBeCloseTo(Math.exp(-0.25), 9)
    expect(stepLevel(1, -1)).toBeCloseTo(Math.exp(-0.5), 9)
    expect(stepLevel(stepLevel(1, -1), 1)).toBeCloseTo(1, 9)
    expect(stepLevel(0.3, -1)).toBe(0.25)
    expect(stepLevel(6, 1)).toBeCloseTo(6 * Math.exp(0.5), 9)
    expect(stepLevel(stepLevel(6, 1), -1)).toBeCloseTo(6, 9)
    expect(stepLevel(stepLevel(20, 1 / 12), -1 / 12)).toBeCloseTo(20, 9)
    for (const level of [1, 3.5, 6, 9, 45])
      expect(stopLevel(levelStop(level))).toBeCloseTo(level, 9)
    // Teyvat's far end in a 1366 px window is a few presses past 6.
    const far = farthestLevel(teyvat, 1366, 704, uiUnit(1366, 704))
    expect(levelStop(far) - 6).toBeLessThan(5)
  })

  it('measures the screen like the game (1.2 px a UI unit at 1080p)', () => {
    expect(uiUnit(1920, 1080)).toBeCloseTo(1.2, 9)
    expect(uiUnit(1080, 1920)).toBeCloseTo(1080 / 1600, 9)
    // 3.118 / 1.6 / 2 UI units a game unit at level 2, two picture px a unit on Teyvat
    expect(kForLevel(teyvat, 2, 1.2)).toBeCloseTo(0.584625, 9)
  })
})

describe('tile level', () => {
  it('picks the level whose pixels are at least as fine as the screen', () => {
    expect(tileLevel(teyvat, 1, 1)).toBe(7)
    expect(tileLevel(teyvat, 0.6, 1)).toBe(7)
    expect(tileLevel(teyvat, 0.57, 1)).toBe(6)
    expect(tileLevel(teyvat, 0.5, 1)).toBe(6)
    expect(tileLevel(teyvat, 0.5, 2)).toBe(7)
    expect(tileLevel(teyvat, 0.1, 1)).toBe(4)
    expect(tileLevel(teyvat, 0.1, 3)).toBe(6)
  })

  it('clamps to 0..maxZoom', () => {
    expect(tileLevel(teyvat, 4, 2)).toBe(7)
    expect(tileLevel(teyvat, 0.001, 1)).toBe(0)
    expect(tileLevel(enkanomiya, 2, 1)).toBe(3)
  })
})

describe('tiles', () => {
  const keys = ['0,0', '1,0', '2,3', '5,5']
  const index = tileIndex(enkanomiya, keys)

  it('knows which tiles exist at every level', () => {
    expect(index.has(3, 2, 3)).toBe(true)
    expect(index.has(3, 1, 1)).toBe(false)
    expect(index.has(2, 1, 1)).toBe(true)
    expect(index.has(1, 0, 0)).toBe(true)
    expect(index.has(1, 1, 1)).toBe(true)
    expect(index.has(0, 0, 0)).toBe(true)
    expect(index.has(4, 0, 0)).toBe(false)
    expect(index.has(3, -1, 0)).toBe(false)
  })

  it('lists only tiles the index has', () => {
    const { z, tiles } = visibleTiles(
      enkanomiya,
      view({ cx: 1024, cy: 1024, width: 2048, height: 2048 }),
      index,
    )
    expect(z).toBe(3)
    expect(tiles.map((t) => `${t.x},${t.y}`).sort()).toEqual(['0,0', '1,0', '2,3'])
    for (const t of tiles) {
      expect(index.has(t.z, t.x, t.y)).toBe(true)
      for (const f of t.fallbacks) expect(index.has(f.z, f.x, f.y)).toBe(true)
      for (const c of t.children) expect(index.has(c.z, c.x, c.y)).toBe(true)
    }
  })

  it('never lists anything for an empty index', () => {
    const v = view({ cx: 1024, cy: 1024, width: 2048, height: 2048 })
    expect(visibleTiles(enkanomiya, v, tileIndex(enkanomiya, new Set(keys))).tiles).toHaveLength(3)
    expect(visibleTiles(enkanomiya, v, tileIndex(enkanomiya, [])).tiles).toEqual([])
  })

  it("ignores keys outside the map's columns and rows", () => {
    // 2^32 would wrap to column 0 under the coarser levels' >> 1
    const odd = tileIndex(enkanomiya, ['4294967296,0', '0,4294967296', '6,0', '0,6', 'x,1'])
    for (let z = 0; z <= enkanomiya.maxZoom; z++) {
      expect(odd.has(z, 0, 0)).toBe(false)
    }
    expect(odd.has(3, 6, 0)).toBe(false)
    expect(tileIndex(enkanomiya, ['5,5']).has(3, 5, 5)).toBe(true)
  })

  it('places a tile on screen', () => {
    const { tiles } = visibleTiles(
      enkanomiya,
      view({ cx: 1024, cy: 1024, width: 2048, height: 2048 }),
      index,
    )
    const t = tiles.find((t) => t.x === 1 && t.y === 0)!
    expect(t.dx).toBeCloseTo(512 - 0.5, 9)
    expect(t.dy).toBeCloseTo(-0.5, 9)
    expect(t.size).toBeCloseTo(513, 9)
  })

  it('falls back to the nearest ancestors, with the piece of each to draw', () => {
    const { tiles } = visibleTiles(
      enkanomiya,
      view({ cx: 1024, cy: 1536, width: 2048, height: 2048 }),
      index,
    )
    const t = tiles.find((t) => t.x === 2 && t.y === 3)!
    expect(t.fallbacks).toEqual([
      { z: 2, x: 1, y: 1, load: true, sx: 0, sy: 256, sw: 256 },
      { z: 1, x: 0, y: 0, load: true, sx: 256, sy: 384, sw: 128 },
      { z: 0, x: 0, y: 0, load: true, sx: 128, sy: 192, sw: 64 },
    ])
  })

  it('loads only the two nearest ancestors and levels 0..2', () => {
    const top = tileIndex(teyvat, ['40,30'])
    const { px, py } = { px: 40 * 512 + 256, py: 30 * 512 + 256 }
    const { z, tiles } = visibleTiles(
      teyvat,
      view({ cx: px, cy: py, width: 100, height: 100 }),
      top,
    )
    expect(z).toBe(7)
    expect(tiles).toHaveLength(1)
    expect(tiles[0]!.fallbacks.map((f) => [f.z, f.load])).toEqual([
      [6, true],
      [5, true],
      [4, false],
      [3, false],
      [2, true],
      [1, true],
      [0, true],
    ])
  })

  it('lists the existing children to draw over a coarse tile', () => {
    const { z, tiles } = visibleTiles(
      enkanomiya,
      view({ cx: 1536, cy: 1536, width: 1536, height: 1536, k: 0.5 }),
      index,
    )
    expect(z).toBe(2)
    const first = tiles.find((t) => t.x === 0 && t.y === 0)!
    expect(first.children.map((c) => `${c.z}/${c.x},${c.y}`)).toEqual(['3/0,0', '3/1,0'])
    expect(tiles.find((t) => t.x === 1 && t.y === 1)!.children.map((c) => `${c.x},${c.y}`)).toEqual(
      ['2,3'],
    )
  })

  it('builds gi-cdn addresses', () => {
    expect(tileUrl(teyvat, 7, 40, 30)).toBe(
      'https://gi-cdn.ley-courier.workers.dev/map/teyvat/7.2/tiles/7/40/30.webp',
    )
    expect(indexUrl(teyvat, 'https://example.test/map/')).toBe(
      'https://example.test/map/teyvat/7.2/index.json',
    )
  })
})

describe('point states', () => {
  it('marks unlocked and locked points; a scene the exploration lacks is all locked', () => {
    const states = pointStates(points, { scenes: { '3': { points: [5, 1], areas: [] } } })
    expect(Object.fromEntries(states)).toEqual({
      300005: 'unlocked',
      300001: 'unlocked',
      300003: 'locked',
      300900: 'locked',
      500010: 'locked',
    })
    const none = pointStates(points, { scenes: {} })
    expect([...none.values()].every((s) => s === 'locked')).toBe(true)
  })

  it('gives unknown without an account or when gi_off left exploration out', () => {
    for (const exploration of [undefined, null, {}, { statues: {} }]) {
      const states = pointStates(points, exploration)
      expect([...states.values()].every((s) => s === 'unknown')).toBe(true)
      expect(states.size).toBe(points.length)
    }
  })
})

describe('clamp view', () => {
  it('keeps the centre on the map', () => {
    const v = view({ cx: 100, cy: 200 })
    expect(clampView(enkanomiya, v)).toBe(v)
    expect(clampView(enkanomiya, view({ cx: -5, cy: 4000 }))).toEqual(view({ cx: 0, cy: 3072 }))
    expect(clampView(teyvat, { cx: 50000, cy: -1 })).toEqual({ cx: 45056, cy: 0 })
  })
})

describe('floor group in view', () => {
  const centreAt = (x: number, z: number) => {
    const { px, py } = worldToPx(teyvat, x, z)
    return { cx: px, cy: py }
  }

  it('finds the group within 300 units of the centre', () => {
    expect(floorGroupInView(teyvat, groups, centreAt(-2300, -4280))?.id).toBe(31101)
    expect(floorGroupInView(teyvat, groups, centreAt(-2060.1 + 250, -4280))?.id).toBe(31101)
    expect(floorGroupInView(teyvat, groups, centreAt(-2060.1 + 350, -4280))).toBeNull()
  })

  it("picks the smallest, of this map's scene only", () => {
    const big: LayerGroup = { ...groups[0]!, id: 1, x0: -3000, z0: -5000, x1: -1000, z1: -3000 }
    const other: LayerGroup = {
      ...groups[0]!,
      id: 2,
      scene: 5,
      x0: -2310,
      x1: -2290,
      z0: -4290,
      z1: -4270,
    }
    expect(floorGroupInView(teyvat, [big, ...groups, other], centreAt(-2300, -4280))?.id).toBe(
      31101,
    )
    expect(floorGroupInView(teyvat, [big, other], centreAt(-2300, -4280))?.id).toBe(1)
  })

  it('picks the group under the centre over a smaller neighbour whose margin reaches it', () => {
    const under: LayerGroup = { ...groups[0]!, id: 1, x0: 0, x1: 600, z0: 0, z1: 600 }
    const small: LayerGroup = { ...groups[0]!, id: 2, x0: -300, x1: -100, z0: 100, z1: 300 }
    // 150 units from the small one's edge (inside its 300), inside the other's bounds.
    expect(floorGroupInView(teyvat, [under, small], centreAt(50, 200))?.id).toBe(1)
    expect(floorGroupInView(teyvat, [small, under], centreAt(50, 200))?.id).toBe(1)
    // Between the two, outside both: the nearer one.
    expect(floorGroupInView(teyvat, [under, small], centreAt(-30, 200))?.id).toBe(1)
    expect(floorGroupInView(teyvat, [under, small], centreAt(-80, 200))?.id).toBe(2)
  })
})

describe('floors drawn with the picked one (shownFloors)', () => {
  // Made-up groups: 100 links 200 (one way only), 300 stands alone.
  const groups = [
    { id: 100, floors: [10001, 10002, 10003], links: [200] },
    { id: 200, floors: [20001, 20002] },
    { id: 300, floors: [30001, 30002] },
  ]
  const floors = groups.flatMap((g) =>
    g.floors.map((id, i) => ({ id, group: g.id, level: -(i + 1) })),
  )
  it("draws the group's other floors and the linked group's, nearest level first", () => {
    expect(shownFloors(10001, groups, floors)).toEqual([10001, 20001, 10002, 20002, 10003])
    expect(shownFloors(10002, groups, floors)).toEqual([10002, 20002, 10001, 10003, 20001])
  })
  it('reads a link listed one way only, and keeps unlinked groups out', () => {
    expect(shownFloors(20001, groups, floors)).toEqual([20001, 10001, 20002, 10002, 10003])
    expect(shownFloors(30002, groups, floors)).toEqual([30002, 30001])
    expect(shownFloors(null, groups, floors)).toEqual([])
    expect(shownFloors(999, groups, floors)).toEqual([999])
  })
})

describe('HoYoLAB', () => {
  it("puts a Teyvat spot on HoYoLAB's map", () => {
    expect(hoyolabCenter(teyvat, 1993.7, -874.2)).toEqual({ hx: 126, hy: 334.1 })
    expect(hoyolabLink(teyvat, 1993.7, -874.2)).toBe(
      'https://act.hoyolab.com/ys/app/interactive-map/index.html?lang=en-us#/map/2?center=334.1,126.0&zoom=0',
    )
  })

  it("speaks the site's language, en-us by default", () => {
    const lang = (site?: string | null) =>
      new URL(hoyolabLink(teyvat, 0, 0, site)!).searchParams.get('lang')
    expect(lang()).toBe('en-us')
    expect(lang(null)).toBe('en-us')
    expect(lang('xx')).toBe('en-us')
    expect(lang('toString')).toBe('en-us')
    expect(lang('ja')).toBe('ja-jp')
    expect(lang('zh-TW')).toBe('zh-tw')
    expect(lang('pt')).toBe('pt-pt')
    expect(Object.keys(HOYOLAB_LANGS).sort()).toEqual([...SITE_LANGUAGES].sort())
    for (const site of SITE_LANGUAGES) expect(hoyolabLang(site)).toMatch(/^[a-z]{2}-[a-z]{2}$/)
    expect(hoyolabLink(teyvat, 1993.7, -874.2, 'ko')).toBe(
      'https://act.hoyolab.com/ys/app/interactive-map/index.html?lang=ko-kr#/map/2?center=334.1,126.0&zoom=0',
    )
  })

  it('has no link for a map without a HoYoLAB twin', () => {
    expect(hoyolabCenter(enkanomiya, 0, 0)).toBeNull()
    expect(hoyolabLink(enkanomiya, 0, 0)).toBeNull()
  })
})

describe('search', () => {
  const ids = (query: string) => searchPoints(points, text, query).map((p) => p.id)

  it('finds names whatever the case and accents, waypoints by their label', () => {
    expect(ids('temple')).toEqual([300001])
    expect(ids('TEMPLÉ  of')).toEqual([300001])
    expect(ids('wolf')).toEqual([300001])
    expect(ids('waypoint')).toEqual([300005, 300900, 500010])
    expect(ids('Statue')).toEqual([300003])
  })

  it('lists names that start with the query first', () => {
    expect(ids('t')).toEqual([300005, 300001, 300900, 500010, 300003])
  })

  it('reads symbols between words as a space', () => {
    const named: MapText = { ...text, points: { ...text.points, '300003': 'Courtyard—Ruins' } }
    const found = (query: string) => searchPoints(points, named, query).map((p) => p.id)
    expect(found('courtyard ruins')).toEqual([300003])
    expect(found('Courtyard-Ruins')).toEqual([300003])
    expect(found('courtyardruins')).toEqual([])
  })

  it('finds nothing for an empty query', () => {
    expect(ids('')).toEqual([])
    expect(ids('  ')).toEqual([])
    expect(ids('no such place')).toEqual([])
  })
})

describe('saved filters', () => {
  it('fills defaults', () => {
    expect(normalizeMapViewSettings(undefined)).toEqual(DEFAULT_MAP_VIEW_SETTINGS)
    expect(normalizeMapViewSettings('x')).toEqual(DEFAULT_MAP_VIEW_SETTINGS)
    expect(DEFAULT_MAP_VIEW_SETTINGS).toEqual({
      map: 'teyvat',
      kinds: ['waypoint', 'statue', 'domain'],
      markers: [],
      hideFoundIn: [],
      trackIn: [],
      areas: [],
      v: 0,
    })
  })

  it('keeps the defaults frozen all the way down', () => {
    expect(Object.isFrozen(DEFAULT_MAP_VIEW_SETTINGS)).toBe(true)
    expect(Object.isFrozen(DEFAULT_MAP_VIEW_SETTINGS.kinds)).toBe(true)
    const read = normalizeMapViewSettings(undefined)
    expect(read.kinds).not.toBe(DEFAULT_MAP_VIEW_SETTINGS.kinds)
    read.kinds.pop()
    expect(DEFAULT_MAP_VIEW_SETTINGS.kinds).toHaveLength(3)
  })

  it('drops unknown maps and kinds', () => {
    expect(
      normalizeMapViewSettings({
        map: 'simulanka',
        kinds: ['domain', 'chest', 'waypoint', 'domain'],
        hideFound: true,
      }),
    ).toEqual({
      map: 'teyvat',
      kinds: ['waypoint', 'domain'],
      markers: [],
      hideFoundIn: [...MAP_CATEGORIES],
      trackIn: [],
      areas: [],
      v: 0,
    })
    expect(normalizeMapViewSettings({ map: 'frost-moon', kinds: [], hideFound: 'yes' })).toEqual({
      map: 'frost-moon',
      kinds: [],
      markers: [],
      hideFoundIn: [],
      trackIn: [],
      areas: [],
      v: 0,
    })
  })

  it("keeps kinds this build doesn't know when saving (L2)", () => {
    const raw = {
      map: 'teyvat',
      kinds: ['chest', 'waypoint', 'Bad kind', 'oculus', 7, 'chest'],
      hideFound: false,
    }
    const read = normalizeMapViewSettings(raw)
    expect(read.kinds).toEqual(['waypoint'])
    expect(
      mapViewToSave({ ...read, kinds: ['waypoint', 'domain'], hideFoundIn: ['chests'] }, raw),
    ).toEqual({
      map: 'teyvat',
      kinds: ['waypoint', 'domain', 'chest', 'oculus'],
      hideFound: true,
      hideFoundIn: ['chests'],
      trackIn: [],
      areas: [],
    })
    // Turning a known kind off still turns it off.
    expect(mapViewToSave({ ...read, kinds: [] }, raw).kinds).toEqual(['chest', 'oculus'])
    // Nothing stored, or nothing to keep.
    expect(mapViewToSave(read, null)).toEqual({
      map: 'teyvat',
      kinds: ['waypoint'],
      hideFound: false,
      hideFoundIn: [],
      trackIn: [],
      areas: [],
    })
    expect(mapViewToSave(read, { kinds: 'x' }).kinds).toEqual(['waypoint'])
    // Never more than the server takes.
    const many = { kinds: Array.from({ length: MAX_MAP_KINDS + 80 }, (_, i) => `k${i}`) }
    expect(mapViewToSave(read, many).kinds).toHaveLength(MAX_MAP_KINDS)
  })

  it('reads and saves the region filter as area ids, in the order picked (R1)', () => {
    const raw = { map: 'teyvat', kinds: [], hideFound: false, areas: [9, 3, 3, -1, 2.5, '4', 0, 7] }
    const read = normalizeMapViewSettings(raw)
    // Whole positive ids, each once; ids this build's data lacks stay (a newer build's areas).
    expect(read.areas).toEqual([9, 3, 7])
    expect(mapViewToSave(read, raw)).toEqual({
      map: 'teyvat',
      kinds: [],
      hideFound: false,
      hideFoundIn: [],
      trackIn: [],
      areas: [9, 3, 7],
    })
    // No filter: an empty list, sent so the server's key-by-key merge clears a stored one.
    expect(mapViewToSave({ ...read, areas: [] }, raw).areas).toEqual([])
    expect(normalizeMapViewSettings({ map: 'teyvat' }).areas).toEqual([])
    expect(normalizeMapViewSettings({ areas: 'x' }).areas).toEqual([])
    // Never more than the server takes.
    const many = normalizeMapViewSettings({ areas: Array.from({ length: 600 }, (_, i) => i + 1) })
    expect(many.areas).toHaveLength(MAX_MAP_AREAS)
    expect(mapViewToSave(many, null).areas).toHaveLength(MAX_MAP_AREAS)
  })

  describe('Hide found per category', () => {
    it('reads an older view: hideFound true = every category, false or absent = none', () => {
      expect(normalizeMapViewSettings({ hideFound: true }).hideFoundIn).toEqual([...MAP_CATEGORIES])
      expect(normalizeMapViewSettings({ hideFound: false }).hideFoundIn).toEqual([])
      expect(normalizeMapViewSettings({ map: 'teyvat' }).hideFoundIn).toEqual([])
      expect(normalizeMapViewSettings({ hideFound: 'yes' }).hideFoundIn).toEqual([])
    })

    it('lets the list win over the flag when present', () => {
      expect(
        normalizeMapViewSettings({ hideFound: true, hideFoundIn: ['chests'] }).hideFoundIn,
      ).toEqual(['chests'])
      expect(normalizeMapViewSettings({ hideFound: true, hideFoundIn: [] }).hideFoundIn).toEqual([])
      expect(
        normalizeMapViewSettings({ hideFound: false, hideFoundIn: ['oculi', 'teleports'] })
          .hideFoundIn,
      ).toEqual(['oculi', 'teleports'])
      // A list that isn't one falls back to the flag.
      expect(normalizeMapViewSettings({ hideFound: true, hideFoundIn: 'x' }).hideFoundIn).toEqual([
        ...MAP_CATEGORIES,
      ])
    })

    it("keeps ids this build doesn't know, drops bad ones and repeats, caps the list", () => {
      const read = normalizeMapViewSettings({
        hideFoundIn: ['chests', 'newGroup', 'Bad id', 7, 'chests', '', 'teleports'],
      })
      expect(read.hideFoundIn).toEqual(['chests', 'newGroup', 'teleports'])
      expect(mapViewToSave(read, null).hideFoundIn).toEqual(['chests', 'newGroup', 'teleports'])
      const many = Array.from({ length: MAX_MAP_HIDE_FOUND + 20 }, (_, i) => `g${i}`)
      const capped = normalizeMapViewSettings({ hideFoundIn: many })
      expect(capped.hideFoundIn).toHaveLength(MAX_MAP_HIDE_FOUND)
      expect(mapViewToSave({ ...capped, hideFoundIn: many }, null).hideFoundIn).toHaveLength(
        MAX_MAP_HIDE_FOUND,
      )
    })

    it('always writes the list, and the flag as "any category hidden"', () => {
      const read = normalizeMapViewSettings({ hideFound: true })
      const saved = mapViewToSave({ ...read, hideFoundIn: ['chests'] }, { hideFound: true })
      expect(saved.hideFoundIn).toEqual(['chests'])
      expect(saved.hideFound).toBe(true)
      const none = mapViewToSave({ ...read, hideFoundIn: [] }, { hideFound: true })
      expect(none).toMatchObject({ hideFound: false, hideFoundIn: [] })
      // An old view saved untouched keeps meaning every category.
      expect(mapViewToSave(read, null)).toMatchObject({
        hideFound: true,
        hideFoundIn: [...MAP_CATEGORIES],
      })
      // What is written reads back the same.
      expect(normalizeMapViewSettings(saved).hideFoundIn).toEqual(['chests'])
    })

    it('switches one category at a time', () => {
      expect(toggleHideFound([], 'chests')).toEqual(['chests'])
      expect(toggleHideFound(['teleports', 'chests'], 'chests')).toEqual(['teleports'])
      expect(toggleHideFound(['teleports'], 'oculi')).toEqual(['teleports', 'oculi'])
    })

    it('reads and writes Track left’s categories beside Hide found’s (T18)', () => {
      // Absent (an older build's view) or not a list: none.
      expect(normalizeMapViewSettings({ hideFound: true }).trackIn).toEqual([])
      expect(normalizeMapViewSettings({ trackIn: 'chests' }).trackIn).toEqual([])
      // Unknown ids stay, bad ones and repeats go, capped.
      const read = normalizeMapViewSettings({
        trackIn: ['chests', 'newGroup', 'Bad id', 7, 'chests', '', 'teleports'],
      })
      expect(read.trackIn).toEqual(['chests', 'newGroup', 'teleports'])
      const many = Array.from({ length: MAX_MAP_TRACK + 20 }, (_, i) => `g${i}`)
      expect(normalizeMapViewSettings({ trackIn: many }).trackIn).toHaveLength(MAX_MAP_TRACK)
      expect(mapViewToSave({ ...read, trackIn: many }, null).trackIn).toHaveLength(MAX_MAP_TRACK)
      // Always written, [] for none; independent of Hide found.
      const saved = mapViewToSave({ ...read, hideFoundIn: [], trackIn: ['chests'] }, null)
      expect(saved).toMatchObject({ hideFound: false, hideFoundIn: [], trackIn: ['chests'] })
      expect(mapViewToSave({ ...read, trackIn: [] }, { trackIn: ['oculi'] }).trackIn).toEqual([])
      expect(normalizeMapViewSettings(saved).trackIn).toEqual(['chests'])
      // Switched one category at a time, like Hide found.
      expect(toggleHideFound(['teleports'], 'chests')).toEqual(['teleports', 'chests'])
    })

    it('knows every menu group and every worded marker group as a category', () => {
      const marker = Object.keys((enMap as { group: Record<string, string> }).group)
      expect([...MAP_CATEGORIES].sort()).toEqual([...MAP_GROUPS, ...marker].sort())
    })
  })

  it('checks the map against the maps loaded', () => {
    expect(normalizeMapViewSettings({ map: 'chasm' }, ['enkanomiya']).map).toBe('enkanomiya')
    expect(normalizeMapViewSettings({ map: 'enkanomiya' }, ['teyvat', 'enkanomiya']).map).toBe(
      'enkanomiya',
    )
  })
})

describe('centring above a card (the phone sheet)', () => {
  it('moves the centre down by half the covered height, in picture px', () => {
    // 300 CSS px covered on a 700 px canvas at 2 CSS px per picture px: 75 picture px.
    expect(coverShift(300, 700, 2)).toBe(75)
    expect(coverShift(300, 700, 0.5)).toBe(300)
  })

  it('never more than the sheet can cover, and nothing without a card', () => {
    expect(coverShift(1000, 700, 1)).toBe((700 * MAX_COVER_SHARE) / 2)
    expect(coverShift(0, 700, 1)).toBe(0)
    expect(coverShift(300, 0, 1)).toBe(0)
    expect(coverShift(300, 700, 0)).toBe(0)
    expect(coverShift(Number.NaN, 700, 1)).toBe(0)
  })
})

describe('wrapLabel', () => {
  const width = (text: string) => text.length * 10
  it('keeps a short name on one line', () => {
    expect(wrapLabel('Erinnyes Forest', 200, width)).toEqual(['Erinnyes Forest'])
  })
  it('breaks a long name at spaces, every line within the width', () => {
    const lines = wrapLabel(
      'Fontaine Research Institute of Kinetic Energy Engineering Region',
      200,
      width,
    )
    expect(lines).toEqual([
      'Fontaine Research',
      'Institute of Kinetic',
      'Energy Engineering',
      'Region',
    ])
  })
  it('breaks a name without spaces between characters', () => {
    expect(wrapLabel('枫丹动能工程科学研究院区', 60, width)).toEqual([
      '枫丹动能工程',
      '科学研究院区',
    ])
  })
  it('leaves a word wider than the width whole', () => {
    expect(wrapLabel('Supercalifragilistic Region', 100, width)).toEqual([
      'Supercalifragilistic',
      'Region',
    ])
  })
})
