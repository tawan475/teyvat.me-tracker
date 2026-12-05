import { describe, expect, it } from 'vitest'
import {
  borderGeometry,
  outsideRect,
  parseBorderFile,
  parseBorderIndex,
  ringToPx,
  starDots,
  fadeWidth,
  BORDER_LOOK,
} from '../map-border'
import { BORDER_RETRY_MS, createBorderLoader } from '../map-border-data'
import { worldToPx } from '../map-model'
import type { MapInfo } from '../map-types'

// A made-up map (the shape of game data's map rows; the numbers are not a real map's).
const MAP = {
  id: 'teyvat',
  scene: 3,
  rev: 'aaaaaaaa',
  tile: 512,
  maxZoom: 7,
  ppu: 2,
  xOrigin: 12288,
  zOrigin: 16384,
  width: 45056,
  height: 38912,
} as unknown as MapInfo

const square = [0, 0, 100, 0, 100, 100, 0, 100]
const FILE = {
  v: 1,
  map: 'teyvat',
  edge: [square, [10, 10, 20, 10, 20, 20]],
  inner: [[5, 5, 95, 5, 95, 95]],
}

describe('parseBorderIndex', () => {
  it('reads the pointer', () => {
    expect(parseBorderIndex({ rev: 'ab12cd34', maps: ['teyvat', 'chasm', 'teyvat'] })).toEqual({
      rev: 'ab12cd34',
      maps: ['teyvat', 'chasm'],
    })
    expect(parseBorderIndex({ rev: 'x', maps: [] })).toEqual({ rev: 'x', maps: [] })
  })
  it('refuses bad shapes', () => {
    for (const bad of [
      null,
      [],
      'index',
      { maps: ['teyvat'] },
      { rev: '', maps: [] },
      { rev: '../x', maps: [] },
      { rev: 'a/b', maps: [] },
      { rev: 7, maps: [] },
      { rev: 'a', maps: 'teyvat' },
      { rev: 'a', maps: [1] },
      { rev: 'a', maps: ['../teyvat'] },
      { rev: 'a', maps: ['Teyvat'] },
    ]) {
      expect(parseBorderIndex(bad)).toBeNull()
    }
  })
})

describe('parseBorderFile', () => {
  it('reads a file into integer rings', () => {
    const file = parseBorderFile(FILE, 'teyvat')!
    expect(file.map).toBe('teyvat')
    expect(file.edge.map((r) => [...r])).toEqual(FILE.edge)
    expect(file.inner.map((r) => [...r])).toEqual(FILE.inner)
    expect(file.edge[0]).toBeInstanceOf(Int32Array)
  })
  it('takes a file without inner lines', () => {
    expect(parseBorderFile({ ...FILE, inner: [] }, 'teyvat')?.inner).toEqual([])
  })
  it('refuses bad shapes, other formats and other maps', () => {
    const bad: unknown[] = [
      null,
      [],
      { ...FILE, v: 2 },
      { ...FILE, v: '1' },
      { ...FILE, map: 'chasm' },
      { ...FILE, edge: [] },
      { ...FILE, edge: undefined },
      { ...FILE, inner: undefined },
      { ...FILE, edge: [[0, 0, 1, 1]] },
      { ...FILE, edge: [[0, 0, 1, 1, 2]] },
      { ...FILE, edge: [[0, 0, 1, 1, 2, 2.5]] },
      { ...FILE, edge: [[0, 0, 1, 1, 2, '2']] },
      { ...FILE, edge: [[0, 0, 1, 1, 2, null]] },
      { ...FILE, edge: [[0, 0, 1, 1, 2, 2e9]] },
      { ...FILE, edge: [{ 0: 1 }] },
      { ...FILE, inner: [[0, 0, 1, 1]] },
      { ...FILE, edge: Array.from({ length: 5001 }, () => square) },
    ]
    for (const b of bad) expect(parseBorderFile(b, 'teyvat')).toBeNull()
  })
})

describe('geometry', () => {
  it('turns a ring into picture px with worldToPx', () => {
    const px = ringToPx(MAP, [100, -200, 300, 400])
    const a = worldToPx(MAP, 100, -200)
    const b = worldToPx(MAP, 300, 400)
    expect([...px]).toEqual([a.px, a.py, b.px, b.py])
  })
  it('grows the outside rectangle far past the map on every side', () => {
    const r = outsideRect(MAP)
    expect(r.x).toBeLessThan(-MAP.width * 5)
    expect(r.y).toBeLessThan(-MAP.height * 5)
    expect(r.x + r.w).toBeGreaterThan(MAP.width * 6)
    expect(r.y + r.h).toBeGreaterThan(MAP.height * 6)
  })
  it('builds every ring of a file', () => {
    const geo = borderGeometry(MAP, parseBorderFile(FILE, 'teyvat')!)
    expect(geo.mapId).toBe('teyvat')
    expect(geo.edge).toHaveLength(2)
    expect(geo.inner).toHaveLength(1)
    expect([...geo.edge[0]!]).toEqual([...ringToPx(MAP, square)])
  })
  it('places the stars the same way every time, inside the tile', () => {
    const a = starDots(160, 14)
    expect([...a]).toEqual([...starDots(160, 14)])
    for (let i = 0; i < 14; i++) {
      expect(a[i * 3]).toBeGreaterThanOrEqual(0)
      expect(a[i * 3]).toBeLessThan(160)
      expect(a[i * 3 + 1]).toBeLessThan(160)
      expect(a[i * 3 + 2]).toBeGreaterThanOrEqual(0.5)
      expect(a[i * 3 + 2]).toBeLessThanOrEqual(0.75)
    }
  })
})

describe('fadeWidth', () => {
  it('follows the zoom between its smallest and largest width', () => {
    const { units, min, max } = BORDER_LOOK.fade
    expect(fadeWidth(0)).toBe(min)
    expect(fadeWidth(0.2)).toBeCloseTo(units * 0.2)
    expect(fadeWidth(100)).toBe(max)
  })
  it('gives the twinkling layers tiles and periods of their own', () => {
    const tiles = [BORDER_LOOK.stars.tile, ...BORDER_LOOK.twinkle.map((t) => t.tile)]
    expect(new Set(tiles).size).toBe(tiles.length)
    expect(new Set(BORDER_LOOK.twinkle.map((t) => t.period)).size).toBe(BORDER_LOOK.twinkle.length)
  })
})

describe('createBorderLoader', () => {
  const host = 'https://cdn.example/border/'
  const answer = (body: unknown, status = 200) =>
    new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } })

  function setup(files: Record<string, () => Response>) {
    let t = 1_000_000
    const asked: string[] = []
    const loader = createBorderLoader(
      host,
      async (url) => {
        const path = url.slice(host.length)
        asked.push(path)
        const make = files[path]
        if (!make) return new Response('', { status: 404 })
        return make()
      },
      () => t,
    )
    return { loader, asked, wait: (ms: number) => (t += ms) }
  }

  it('reads the pointer once and each map file once', async () => {
    const { loader, asked } = setup({
      'index.json': () => answer({ rev: 'r1', maps: ['teyvat'] }),
      'r1/teyvat.json': () => answer(FILE),
    })
    const a = await loader.loadMapBorder('teyvat')
    const b = await loader.loadMapBorder('teyvat')
    expect(a?.edge).toHaveLength(2)
    expect(b).toBe(a)
    expect(asked).toEqual(['index.json', 'r1/teyvat.json'])
  })

  it('answers null without a fetch for a map the pointer does not list', async () => {
    const { loader, asked } = setup({ 'index.json': () => answer({ rev: 'r1', maps: ['teyvat'] }) })
    expect(await loader.loadMapBorder('chasm')).toBeNull()
    expect(asked).toEqual(['index.json'])
  })

  it('answers null for an unreadable file and asks again only after the wait', async () => {
    const { loader, asked, wait } = setup({
      'index.json': () => answer({ rev: 'r1', maps: ['teyvat'] }),
      'r1/teyvat.json': () => answer({ ...FILE, v: 9 }),
    })
    expect(await loader.loadMapBorder('teyvat')).toBeNull()
    expect(await loader.loadMapBorder('teyvat')).toBeNull()
    expect(asked).toEqual(['index.json', 'r1/teyvat.json'])
    wait(BORDER_RETRY_MS)
    expect(await loader.loadMapBorder('teyvat')).toBeNull()
    expect(asked).toEqual(['index.json', 'r1/teyvat.json', 'r1/teyvat.json'])
  })

  it('never rejects when the pointer fails', async () => {
    const { loader, asked, wait } = setup({ 'index.json': () => answer('nope', 500) })
    expect(await loader.loadMapBorder('teyvat')).toBeNull()
    expect(await loader.loadMapBorder('teyvat')).toBeNull()
    expect(asked).toEqual(['index.json'])
    wait(BORDER_RETRY_MS)
    expect(await loader.loadMapBorder('teyvat')).toBeNull()
    expect(asked).toEqual(['index.json', 'index.json'])
  })

  it('reads the pointer again when a file of its revision is gone (404)', async () => {
    let rev = 'r1'
    const { loader, asked, wait } = setup({
      'index.json': () => answer({ rev, maps: ['teyvat'] }),
      'r2/teyvat.json': () => answer(FILE),
    })
    expect(await loader.loadMapBorder('teyvat')).toBeNull()
    // Right after the first read the pointer is not read again.
    expect(asked).toEqual(['index.json', 'r1/teyvat.json'])
    rev = 'r2'
    wait(BORDER_RETRY_MS)
    expect((await loader.loadMapBorder('teyvat'))?.map).toBe('teyvat')
    expect(asked).toEqual([
      'index.json',
      'r1/teyvat.json',
      'r1/teyvat.json',
      'index.json',
      'r2/teyvat.json',
    ])
  })
})
