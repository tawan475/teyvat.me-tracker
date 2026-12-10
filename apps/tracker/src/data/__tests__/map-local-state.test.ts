import { loadMap } from '@gdt/game-data/map'
import { describe, expect, it } from 'vitest'
import {
  decodeMapState,
  encodeMapState,
  FIRST_OPEN,
  MAP_STATE_MAX_CHARS,
  MAP_STATE_VERSION,
  mapStart,
  startAllowsHelp,
  startView,
  stateOn,
  type MapLocalState,
} from '../map-local-state'
import { regionCentre, REGION_ZOOM_LEVEL, TEYVAT_MAP_ID } from '../map-page'
import { worldToPx } from '../map-model'

const state = (over: Partial<MapLocalState> = {}): MapLocalState => ({
  map: 'teyvat',
  x: 1000,
  z: 500,
  level: 3.25,
  floor: null,
  flyout: 'chests',
  sheet: 'teleports',
  folded: false,
  region: 5,
  selected: null,
  ...over,
})

/** Teyvat's frame as the map data has it (7.2). */
const TEYVAT = {
  id: 'teyvat',
  width: 45056,
  height: 38912,
  xOrigin: 12288,
  zOrigin: 16384,
  ppu: 2,
}

describe('decodeMapState / encodeMapState', () => {
  it('round-trips a state', () => {
    const s = state({ floor: 12, selected: 1_000_123, folded: true })
    expect(decodeMapState(encodeMapState(s))).toEqual(s)
  })

  it('rounds the centre and zoom to two decimals', () => {
    const out = encodeMapState(state({ x: 1.23456, z: -9.87654, level: 4.00001 }))!
    expect([out.x, out.z, out.level]).toEqual([1.23, -9.88, 4])
  })

  it('reads nothing from another format, a bad map or a bad view', () => {
    const good = encodeMapState(state())!
    expect(decodeMapState({ ...good, v: MAP_STATE_VERSION + 1 })).toBeNull()
    expect(decodeMapState({ ...good, map: 'Not A Map!' })).toBeNull()
    expect(decodeMapState({ ...good, x: Number.NaN })).toBeNull()
    expect(decodeMapState({ ...good, z: '5' })).toBeNull()
    expect(decodeMapState({ ...good, level: 0.1 })).toBeNull()
    expect(decodeMapState({ ...good, level: 500 })).toBeNull()
    expect(decodeMapState({ ...good, x: 1e9 })).toBeNull()
    expect(decodeMapState(null)).toBeNull()
    expect(decodeMapState('x')).toBeNull()
    expect(decodeMapState([good])).toBeNull()
  })

  it('drops a bad field alone', () => {
    const good = encodeMapState(state())!
    const s = decodeMapState({
      ...good,
      floor: -1,
      flyout: 'Bad Pick',
      sheet: 7,
      folded: 'yes',
      region: 1.5,
      selected: '12',
    })!
    expect(s).toMatchObject({
      floor: null,
      flyout: null,
      sheet: null,
      folded: false,
      region: null,
      selected: null,
    })
    expect(s.x).toBe(1000)
  })

  it('writes nothing it could not read back', () => {
    expect(encodeMapState(state({ map: '' }))).toBeNull()
    expect(encodeMapState(state({ level: Number.POSITIVE_INFINITY }))).toBeNull()
  })

  it('stays far under its size cap', () => {
    const big = state({
      map: 'sea-of-bygone-eras',
      x: -123456.78,
      z: 123456.78,
      flyout: 'a'.repeat(32),
      sheet: 'b'.repeat(32),
      region: Number.MAX_SAFE_INTEGER,
      selected: Number.MAX_SAFE_INTEGER,
      floor: Number.MAX_SAFE_INTEGER,
    })
    expect(JSON.stringify(encodeMapState(big)).length).toBeLessThan(MAP_STATE_MAX_CHARS / 3)
  })
})

describe('mapStart: what wins', () => {
  const saved = state({ selected: 42 })

  it('a plain open restores the remembered state, or is plain without one', () => {
    expect(mapStart({}, saved)).toEqual({ kind: 'restore', state: saved })
    expect(mapStart({}, null)).toEqual({ kind: 'plain' })
  })

  it("the page's own address (a reload) restores", () => {
    expect(mapStart({ m: 'teyvat', p: '42' }, saved)).toEqual({ kind: 'restore', state: saved })
    expect(mapStart({ m: 'teyvat' }, state())).toEqual({ kind: 'restore', state: state() })
  })

  it('a link to another point or map wins', () => {
    expect(mapStart({ m: 'teyvat', p: '43' }, saved)).toEqual({
      kind: 'link',
      point: 43,
      map: 'teyvat',
    })
    expect(mapStart({ m: 'enkanomiya' }, saved)).toEqual({
      kind: 'link',
      point: null,
      map: 'enkanomiya',
    })
    expect(mapStart({ p: '7' }, null)).toEqual({ kind: 'link', point: 7, map: null })
    // A remembered state without a selection never makes a point link its own.
    expect(mapStart({ m: 'teyvat', p: '42' }, state())).toMatchObject({ kind: 'link', point: 42 })
  })

  it('reads the first of repeated query values and ignores junk', () => {
    expect(mapStart({ m: ['teyvat', 'chasm'] }, saved).kind).toBe('restore')
    expect(mapStart({ p: 'abc', m: '' }, null)).toEqual({ kind: 'plain' })
  })

  it('the walk-through waits when a link names a point', () => {
    expect(startAllowsHelp(mapStart({ p: '7' }, null))).toBe(false)
    expect(startAllowsHelp(mapStart({ m: 'chasm' }, null))).toBe(true)
    expect(startAllowsHelp(mapStart({ m: 'teyvat', p: '42' }, saved))).toBe(true)
    expect(startAllowsHelp(mapStart({}, null))).toBe(true)
  })
})

describe('startView', () => {
  it('opens at Mondstadt with nothing remembered', () => {
    expect(startView({ kind: 'plain' }, TEYVAT)).toEqual({
      x: FIRST_OPEN.x,
      z: FIRST_OPEN.z,
      level: FIRST_OPEN.level,
    })
    // Other maps keep the canvas's own default.
    expect(startView({ kind: 'plain' }, { ...TEYVAT, id: 'chasm' })).toBeNull()
  })

  it('restores the remembered view on its own map only', () => {
    const s = state()
    expect(startView({ kind: 'restore', state: s }, TEYVAT)).toEqual({
      x: s.x,
      z: s.z,
      level: s.level,
    })
    expect(startView({ kind: 'restore', state: s }, { ...TEYVAT, id: 'chasm' })).toBeNull()
    expect(stateOn({ kind: 'restore', state: s }, 'teyvat')).toBe(s)
    expect(stateOn({ kind: 'restore', state: s }, 'chasm')).toBeNull()
    expect(stateOn({ kind: 'plain' }, 'teyvat')).toBeNull()
  })

  it('a remembered centre off the map falls back to Mondstadt', () => {
    const off = state({ x: TEYVAT.xOrigin + 10, z: 0 }) // above the picture's top edge
    expect(worldToPx(TEYVAT as never, off.x, off.z).py).toBeLessThan(0)
    expect(startView({ kind: 'restore', state: off }, TEYVAT)).toMatchObject({ x: FIRST_OPEN.x })
  })

  it("leaves a point link's view to the link; a map-only link opens like a plain open", () => {
    expect(startView({ kind: 'link', point: 7, map: null }, TEYVAT)).toBeNull()
    expect(startView({ kind: 'link', point: null, map: 'teyvat' }, TEYVAT)).toMatchObject({
      x: FIRST_OPEN.x,
    })
  })
})

describe('FIRST_OPEN', () => {
  it("is the game's own Mondstadt spot on Teyvat, at the region zoom", async () => {
    const data = await loadMap()
    const teyvat = data.maps.find((m) => m.id === TEYVAT_MAP_ID)!
    expect(FIRST_OPEN.map).toBe(teyvat.id)
    // MapRegion 4 is Mondstadt (CityConfigData id 1's region).
    const region = data.regions.find((r) => r.id === 4)!
    expect(region.scenes[0]).toBe(teyvat.scene)
    const pointById = new Map(data.points.map((p) => [p.id, p]))
    expect(regionCentre(region, pointById)).toEqual({ x: FIRST_OPEN.x, z: FIRST_OPEN.z })
    expect(FIRST_OPEN.level).toBe(REGION_ZOOM_LEVEL)
    const at = worldToPx(teyvat, FIRST_OPEN.x, FIRST_OPEN.z)
    expect(at.px).toBeGreaterThan(0)
    expect(at.px).toBeLessThan(teyvat.width)
    expect(at.py).toBeGreaterThan(0)
    expect(at.py).toBeLessThan(teyvat.height)
  })
})
