import { describe, expect, it } from 'vitest'
import {
  floorPictureBox,
  floorPictureUrl,
  kForLevel,
  markSize,
  MAP_MARKS,
  nearestHit,
  POINT_FADE,
  screenUnit,
  stepFade,
  uiUnit,
  wheelNotches,
  worldToPx,
  zoomAround,
  type KindFade,
} from '../map-model'
import type { MapInfo } from '../map-types'
import fixture from './fixtures/map-fixture.json'

const teyvat = (fixture.maps as MapInfo[]).find((m) => m.id === 'teyvat')!

describe('screen unit', () => {
  it('is the game stage for a landscape box', () => {
    expect(screenUnit(1440, 900)).toBe(uiUnit(1440, 900))
    expect(screenUnit(1920, 1080)).toBeCloseTo(1.2, 9)
  })

  it('reads a portrait box as the stage turned sideways', () => {
    expect(screenUnit(390, 792)).toBeCloseTo(390 / 900, 9)
    expect(screenUnit(390, 792)).toBe(uiUnit(792, 390))
    // A waypoint stays usable at phone width (the plain stage gives ~8.5 px).
    expect(markSize('waypoint', screenUnit(390, 792)).width).toBeGreaterThan(14)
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
    const picture = fixture.floors[0]!.picture!
    const box = floorPictureBox(teyvat, picture)
    const c = worldToPx(teyvat, picture.x, picture.z)
    expect(box.width).toBe(290 * teyvat.ppu)
    expect(box.height).toBe(301 * teyvat.ppu)
    expect(box.px + box.width / 2).toBeCloseTo(c.px, 9)
    expect(box.py + box.height / 2).toBeCloseTo(c.py, 9)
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
