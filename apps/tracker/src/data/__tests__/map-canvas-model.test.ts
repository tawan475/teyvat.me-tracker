import { describe, expect, it } from 'vitest'
import {
  floorDrawPlan,
  floorPictureBox,
  floorPictureUrl,
  kForLevel,
  markSize,
  MAP_MARKS,
  MIN_SCREEN_UNIT,
  nearestHit,
  openView,
  POINT_FADE,
  screenUnit,
  stepFade,
  tileIndex,
  tileUrl,
  tileUrls,
  uiUnit,
  visibleTiles,
  wheelNotches,
  worldToPx,
  zoomAround,
  type KindFade,
  type PictureLoad,
} from '../map-model'
import type { FloorPicture, LayerFloor, MapInfo } from '../map-types'
import fixture from './fixtures/map-fixture.json'

const teyvat = (fixture.maps as MapInfo[]).find((m) => m.id === 'teyvat')!

describe('screen unit', () => {
  it('is the game stage for a landscape box', () => {
    expect(screenUnit(1440, 900)).toBe(uiUnit(1440, 900))
    expect(screenUnit(1920, 1080)).toBeCloseTo(1.2, 9)
  })

  it('reads a portrait box as the stage turned sideways', () => {
    // A tall tablet: the sideways stage is above the floor.
    expect(screenUnit(800, 1280)).toBe(uiUnit(1280, 800))
    expect(screenUnit(800, 1280)).toBeGreaterThan(MIN_SCREEN_UNIT)
  })

  it('never goes below 0.55 UI px a unit in a portrait box (D21)', () => {
    // 390 × 792: the sideways stage alone gives 390 / 900 = 0.433.
    expect(uiUnit(792, 390)).toBeCloseTo(390 / 900, 9)
    expect(screenUnit(390, 792)).toBe(0.55)
    // A waypoint is about 20 px there (the plain stage gives ~8.5 px).
    const w = markSize('waypoint', screenUnit(390, 792)).width
    expect(w).toBeGreaterThan(19)
    expect(w).toBeLessThan(21)
  })

  it('never goes below 0.55 in a landscape box either (D26a)', () => {
    // 600 × 340: the stage alone gives 340 / 900 = 0.378.
    expect(uiUnit(600, 340)).toBeLessThan(MIN_SCREEN_UNIT)
    expect(screenUnit(600, 340)).toBe(MIN_SCREEN_UNIT)
    // A narrow landscape map (1366 signed in, beside the sidebar): marks were 10-12 px.
    expect(uiUnit(1000, 300)).toBeLessThan(MIN_SCREEN_UNIT)
    expect(markSize('waypoint', screenUnit(1000, 300)).width).toBeGreaterThan(19)
    // A big landscape box keeps the stage.
    expect(screenUnit(1440, 900)).toBeGreaterThan(MIN_SCREEN_UNIT)
  })

  it('holds the floor for every box shape', () => {
    for (const [w, h] of [
      [320, 200],
      [200, 320],
      [390, 390],
      [1000, 400],
      [400, 1000],
      [2560, 300],
    ] as const) {
      expect(screenUnit(w, h)).toBeGreaterThanOrEqual(MIN_SCREEN_UNIT)
    }
  })
})

describe('marks', () => {
  it('draws every mark at 0.522 UI units per sprite px', () => {
    const { width, height } = markSize('waypoint', 1)
    expect(width).toBeCloseTo(68 * 0.521875, 9)
    expect(height).toBeCloseTo(87 * 0.521875, 9)
    expect(markSize('domain', 2).width).toBeCloseTo(90 * 0.521875 * 2, 9)
  })

  it('names the game sprites and is frozen', () => {
    expect(MAP_MARKS.statue.sprite).toBe('UI_MarkGoddess1')
    expect(Object.isFrozen(MAP_MARKS)).toBe(true)
    expect(Object.isFrozen(MAP_MARKS.waypoint)).toBe(true)
  })
})

describe('point fade', () => {
  const fade = (alpha: number, want: boolean): KindFade => ({ want, since: 0, at: 0, alpha })

  it('waits before fading in, then reaches 1', () => {
    const f = fade(0, false)
    expect(stepFade(f, true, 100)).toBe(true)
    expect(f.alpha).toBe(0)
    stepFade(f, true, 99 + POINT_FADE.showDelayMs)
    expect(f.alpha).toBe(0)
    stepFade(f, true, 159 + POINT_FADE.showDelayMs)
    expect(f.alpha).toBeCloseTo(0.5, 9)
    expect(stepFade(f, true, 1000)).toBe(false)
    expect(f.alpha).toBe(1)
  })

  it('fades out at once', () => {
    const f = fade(1, true)
    f.at = 1000
    stepFade(f, false, 1045)
    expect(f.alpha).toBeCloseTo(0.5, 9)
    expect(stepFade(f, false, 2000)).toBe(false)
    expect(f.alpha).toBe(0)
  })
})

describe('wheel notches', () => {
  it('counts pixel steps in notches of 100 and carries the rest', () => {
    let r = wheelNotches(0, 40, 0)
    expect(r).toEqual({ notches: 0, rest: 40 })
    r = wheelNotches(r.rest, 70, 0)
    expect(r.notches).toBe(1)
    expect(r.rest).toBeCloseTo(10, 9)
    expect(wheelNotches(0, -250, 0)).toEqual({ notches: -2, rest: -50 })
  })

  it('reads lines and pages', () => {
    expect(wheelNotches(0, 3, 1).notches).toBe(0)
    expect(wheelNotches(0, 4, 1).notches).toBe(1)
    expect(wheelNotches(0, 1, 2).notches).toBe(1)
  })
})

describe('zoom around', () => {
  it('keeps the centre when anchored at the box centre', () => {
    expect(zoomAround(500, 300, 1, 2, 400, 300, 800, 600)).toEqual({ cx: 500, cy: 300 })
  })

  it('keeps the map point under the anchor still', () => {
    const k0 = kForLevel(teyvat, 3.5, 0.9)
    const k1 = kForLevel(teyvat, 2, 0.9)
    const c = zoomAround(20000, 15000, k0, k1, 100, 50, 1440, 900)
    const before = 20000 + (100 - 720) / k0
    const after = c.cx + (100 - 720) / k1
    expect(after).toBeCloseTo(before, 6)
    expect(c.cy + (50 - 450) / k1).toBeCloseTo(15000 + (50 - 450) / k0, 6)
  })
})

describe('floor pictures', () => {
  it('builds the gi-cdn url', () => {
    expect(floorPictureUrl(3110101, 'https://h/map/', 'abc')).toBe(
      'https://h/map/floors/abc/3110101.webp',
    )
  })

  it('places the picture centred on its spot, sized in game units', () => {
    const picture = fixture.floors[0]!.pictures![0]!
    const box = floorPictureBox(teyvat, picture)
    const c = worldToPx(teyvat, picture.x, picture.z)
    expect(box.width).toBe(290 * teyvat.ppu)
    expect(box.height).toBe(301 * teyvat.ppu)
    expect(box.px + box.width / 2).toBeCloseTo(c.px, 9)
    expect(box.py + box.height / 2).toBeCloseTo(c.py, 9)
  })
})

describe('floor draw plan', () => {
  const pic = (layer: number): FloorPicture => ({ layer, x: 0, z: 0, w: 10, h: 10 })
  const floor: LayerFloor = { id: 1, group: 1, level: -1, pictures: [pic(11), pic(12), pic(13)] }
  const states =
    (m: Record<number, PictureLoad>) =>
    (p: FloorPicture): PictureLoad =>
      m[p.layer] ?? 'loading'

  it('draws every loaded picture in layer order, without the outline', () => {
    const plan = floorDrawPlan(floor, states({ 11: 'ok', 12: 'ok', 13: 'ok' }))
    expect(plan.pictures.map((p) => p.layer)).toEqual([11, 12, 13])
    expect(plan.outline).toBe(false)
  })

  it('keeps the outline away while some still load or only some failed', () => {
    expect(floorDrawPlan(floor, states({ 12: 'ok' }))).toEqual({
      pictures: [pic(12)],
      outline: false,
    })
    expect(floorDrawPlan(floor, states({}))).toEqual({ pictures: [], outline: false })
    expect(floorDrawPlan(floor, states({ 11: 'bad', 12: 'bad' })).outline).toBe(false)
    expect(floorDrawPlan(floor, states({ 11: 'bad', 12: 'bad', 13: 'ok' })).pictures).toEqual([
      pic(13),
    ])
  })

  it('shows the outline when every picture failed, or there is none', () => {
    expect(floorDrawPlan(floor, states({ 11: 'bad', 12: 'bad', 13: 'bad' }))).toEqual({
      pictures: [],
      outline: true,
    })
    expect(floorDrawPlan({ id: 2, group: 1, level: -2 }, states({})).outline).toBe(true)
    expect(floorDrawPlan({ ...floor, pictures: [] }, states({})).outline).toBe(true)
    expect(floorDrawPlan(undefined, states({})).outline).toBe(true)
  })

  it('reads the fixture: a floor with pictures and one without', () => {
    const [withPics, without] = fixture.floors as LayerFloor[]
    expect(floorDrawPlan(withPics, () => 'ok').pictures).toHaveLength(1)
    expect(floorDrawPlan(without, () => 'ok')).toEqual({ pictures: [], outline: true })
  })
})

describe('open view', () => {
  const enkanomiya = (fixture.maps as MapInfo[]).find((m) => m.id === 'enkanomiya')!

  it("starts at the parent's level (clamped), the middle of the points", () => {
    expect(openView(teyvat, [100, 300], [50, 250], 2)).toEqual({ cx: 200, cy: 150, level: 2 })
    expect(openView(teyvat, [100], [50], 9).level).toBe(6)
    expect(openView(teyvat, [], [], 3.5)).toEqual({
      cx: teyvat.width / 2,
      cy: teyvat.height / 2,
      level: 3.5,
    })
  })

  it('lands on a pending centre for this map, at its level', () => {
    const at = worldToPx(teyvat, -2300, -4300)
    const v = openView(teyvat, [100], [50], 3.5, {
      mapId: 'teyvat',
      x: -2300,
      z: -4300,
      level: 1.5,
    })
    expect(v).toEqual({ cx: at.px, cy: at.py, level: 1.5 })
    expect(openView(teyvat, [100], [50], 3, { mapId: 'teyvat', x: -2300, z: -4300 }).level).toBe(3)
  })

  it('ignores a pending centre of another map', () => {
    const v = openView(enkanomiya, [10, 30], [10, 30], 3.5, {
      mapId: 'teyvat',
      x: 0,
      z: 0,
      level: 1,
    })
    expect(v).toEqual({ cx: 20, cy: 20, level: 3.5 })
  })
})

describe('tile caches', () => {
  it('memoises tile URLs per map, equal to tileUrl', () => {
    const urlOf = tileUrls(teyvat)
    const a = urlOf(7, 40, 30)
    expect(a).toBe(tileUrl(teyvat, 7, 40, 30))
    expect(urlOf(7, 40, 30)).toBe(a)
    expect(urlOf(7, 30, 40)).toBe(tileUrl(teyvat, 7, 30, 40))
    expect(urlOf(6, 40, 30)).toBe(tileUrl(teyvat, 6, 40, 30))
  })

  it('names the map an index was built for', () => {
    expect(tileIndex(teyvat, []).mapId).toBe('teyvat')
  })

  it('builds fallbacks and children once, when first read', () => {
    const index = tileIndex(teyvat, ['40,30', '41,30'])
    const view = { cx: 40 * 512 + 256, cy: 30 * 512 + 256, k: 1, width: 100, height: 100, dpr: 1 }
    const [t] = visibleTiles(teyvat, view, index).tiles
    expect(t!.fallbacks).toBe(t!.fallbacks)
    expect(t!.children).toBe(t!.children)
    expect(t!.fallbacks.length).toBe(7)
  })
})

describe('nearest hit', () => {
  const xs = [10, 20, 100]
  const ys = [10, 10, 100]
  const rs = [8, 8, 8]
  const ids = [7, 8, 9]

  it('picks the nearest point inside its radius', () => {
    expect(nearestHit(xs, ys, rs, ids, 3, 13, 10)).toBe(7)
    expect(nearestHit(xs, ys, rs, ids, 3, 18, 11)).toBe(8)
    expect(nearestHit(xs, ys, rs, ids, 3, 60, 60)).toBe(-1)
  })

  it('reads only the first `count` entries', () => {
    expect(nearestHit(xs, ys, rs, ids, 2, 100, 100)).toBe(-1)
  })

  it('lets a later point win a tie and widens small radii', () => {
    expect(nearestHit(xs, ys, rs, ids, 3, 15, 10)).toBe(8)
    expect(nearestHit(xs, ys, rs, ids, 3, 100, 120)).toBe(-1)
    expect(nearestHit(xs, ys, rs, ids, 3, 100, 120, 24)).toBe(9)
    expect(nearestHit(new Float64Array(xs), ys, rs, new Int32Array(ids), 3, 13, 10)).toBe(7)
  })
})
