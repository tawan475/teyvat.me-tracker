import { describe, expect, it } from 'vitest'
import {
  borderGeometry,
  bubbleScale,
  fadeAlphas,
  fadeDarkness,
  fadeSteps,
  insideRings,
  outsideRect,
  parseBorderFile,
  parseBorderIndex,
  ringLengths,
  ringToPx,
  starsInCell,
  fadeWidth,
  twinkle,
  BORDER_LOOK,
  MAX_STARS_PER_CELL,
  STAR_FIELDS,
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
  it('measures the length along a ring, closing segment last', () => {
    const lengths = ringLengths([0, 0, 3, 0, 3, 4])
    expect([...lengths]).toEqual([0, 3, 7, 12])
  })
})

describe('the fade', () => {
  it('follows the zoom between its smallest and largest width', () => {
    const { units, min, max } = BORDER_LOOK.fade
    expect(fadeWidth(0)).toBe(min)
    expect(fadeWidth(0.2)).toBeCloseTo(units * 0.2)
    expect(fadeWidth(100)).toBe(max)
  })
  it('takes one stroke per device px, within its bounds', () => {
    const { minSteps, maxSteps } = BORDER_LOOK.fade
    expect(fadeSteps(10, 1)).toBe(10)
    expect(fadeSteps(10, 2)).toBe(20)
    expect(fadeSteps(1, 1)).toBe(minSteps)
    expect(fadeSteps(BORDER_LOOK.fade.max, 3)).toBe(maxSteps)
    expect(fadeSteps(BORDER_LOOK.fade.max, 2)).toBeGreaterThanOrEqual(BORDER_LOOK.fade.max * 2)
  })
  it('is fully dark on the edge, untouched at its far end, and only ever lighter inwards', () => {
    expect(fadeDarkness(0)).toBe(1)
    expect(fadeDarkness(1)).toBe(0)
    for (let u = 0; u < 1; u += 0.01) {
      expect(fadeDarkness(u + 0.01)).toBeLessThanOrEqual(fadeDarkness(u))
    }
  })
  it('gives stroke alphas that build up exactly the eased darkness, band by band', () => {
    for (const n of [6, 13, 36, 40]) {
      const alphas = fadeAlphas(n)
      expect(alphas[0]).toBe(1)
      for (let band = 0; band < n; band++) {
        // Band `band` is covered by strokes band..n-1.
        let through = 1
        for (let i = band; i < n; i++) {
          expect(alphas[i]).toBeGreaterThanOrEqual(0)
          expect(alphas[i]).toBeLessThanOrEqual(1)
          through *= 1 - alphas[i]!
        }
        expect(1 - through).toBeCloseTo(fadeDarkness(band / n), 9)
      }
      // No band steps by more than a few hundredths: no visible stair.
      for (let band = 1; band < n; band++) {
        expect(fadeDarkness((band - 1) / n) - fadeDarkness(band / n)).toBeLessThan(1.6 / n)
      }
    }
  })
})

describe('bubbleScale', () => {
  it('shrinks the bubbles at the narrowest fade and keeps them whole at the widest', () => {
    const { min, max } = BORDER_LOOK.fade
    expect(bubbleScale(min)).toBe(BORDER_LOOK.bubbles.far)
    expect(bubbleScale(0)).toBe(BORDER_LOOK.bubbles.far)
    expect(bubbleScale(max)).toBe(1)
    expect(bubbleScale(1000)).toBe(1)
    expect(bubbleScale((min + max) / 2)).toBeCloseTo((BORDER_LOOK.bubbles.far + 1) / 2)
  })
})

describe('insideRings', () => {
  const ring = [100, 100, 200, 100, 200, 200, 100, 200]
  const hole = [140, 140, 160, 140, 160, 160, 140, 160]
  it('is true on the map and false outside it', () => {
    expect(insideRings([ring], 150, 120)).toBe(true)
    expect(insideRings([ring], 50, 150)).toBe(false)
    expect(insideRings([ring], 250, 150)).toBe(false)
    expect(insideRings([ring], 150, 250)).toBe(false)
  })
  it('treats a hole as outside (even-odd)', () => {
    expect(insideRings([ring, hole], 150, 150)).toBe(false)
    expect(insideRings([ring, hole], 120, 150)).toBe(true)
  })
})

describe('the stars', () => {
  const cell = BORDER_LOOK.stars.cell
  const buf = new Float64Array(STAR_FIELDS * MAX_STARS_PER_CELL)
  const cellOf = (cx: number, cy: number) => {
    const n = starsInCell(cx, cy, cell, buf)
    return [...buf.slice(0, n * STAR_FIELDS)]
  }

  it('are the same in a cell every time, and in range', () => {
    for (let cy = -40; cy < 40; cy++) {
      for (let cx = -40; cx < 40; cx++) {
        const a = cellOf(cx, cy)
        expect(cellOf(cx, cy)).toEqual(a)
        expect(a.length % STAR_FIELDS).toBe(0)
        expect(a.length / STAR_FIELDS).toBeLessThanOrEqual(2)
        for (let o = 0; o < a.length; o += STAR_FIELDS) {
          const [x, y, r, b, period, phase, depth] = a.slice(o, o + STAR_FIELDS) as number[]
          expect(x).toBeGreaterThanOrEqual(0)
          expect(x).toBeLessThan(cell)
          expect(y).toBeGreaterThanOrEqual(0)
          expect(y).toBeLessThan(cell)
          expect(r).toBeGreaterThanOrEqual(0.5)
          expect(r).toBeLessThanOrEqual(1.4)
          expect(b).toBeGreaterThanOrEqual(0.3)
          expect(b).toBeLessThanOrEqual(1)
          expect(period).toBeGreaterThanOrEqual(2)
          expect(period).toBeLessThanOrEqual(7)
          expect(phase).toBeGreaterThanOrEqual(0)
          expect(phase).toBeLessThan(1)
          expect(depth).toBeGreaterThanOrEqual(0)
          expect(depth).toBeLessThanOrEqual(0.85)
        }
      }
    }
  })

  it('differ between neighbours and mix counts, sizes and twinkles', () => {
    const counts = [0, 0, 0]
    let clear = 0
    let stars = 0
    let same = 0
    for (let cy = 0; cy < 60; cy++) {
      for (let cx = 0; cx < 60; cx++) {
        const a = cellOf(cx, cy)
        counts[a.length / STAR_FIELDS]!++
        for (let o = 0; o < a.length; o += STAR_FIELDS) {
          stars++
          if (a[o + 6]! >= 0.55) clear++
        }
        if (a.length && JSON.stringify(a) === JSON.stringify(cellOf(cx + 1, cy))) same++
      }
    }
    expect(same).toBe(0)
    for (const c of counts) expect(c).toBeGreaterThan(300)
    // About a third twinkle clearly.
    expect(clear / stars).toBeGreaterThan(0.25)
    expect(clear / stars).toBeLessThan(0.42)
  })

  it('never repeat with a period inside a large window', () => {
    const key = (cx: number, cy: number) => cellOf(cx, cy).join(',')
    const row = Array.from({ length: 400 }, (_, i) => key(i, 7))
    const column = Array.from({ length: 400 }, (_, i) => key(3, i))
    for (const line of [row, column]) {
      for (let period = 1; period < 200; period++) {
        let equal = 0
        for (let i = 0; i + period < line.length; i++) if (line[i] === line[i + period]) equal++
        // Empty cells match each other; a period would make (nearly) all of them match.
        expect(equal / (line.length - period)).toBeLessThan(0.3)
      }
    }
  })

  it('twinkle between dim and bright, each on its own clock', () => {
    let low = 1
    let high = 0
    for (let t = 0; t < 10; t += 0.01) {
      const v = twinkle(0.8, 4, 0.2, 0.7, t)
      low = Math.min(low, v)
      high = Math.max(high, v)
    }
    expect(high).toBeCloseTo(0.8, 2)
    expect(low).toBeCloseTo(0.8 * 0.3, 2)
    // Short peak, long dim: above half its range under a third of the time.
    let bright = 0
    for (let t = 0; t < 4; t += 0.001) if (twinkle(1, 4, 0, 1, t) > 0.5) bright++
    expect(bright / 4000).toBeLessThan(0.33)
    // Another phase is at another brightness at the same moment.
    expect(twinkle(1, 4, 0, 1, 0)).not.toBeCloseTo(twinkle(1, 4, 0.5, 1, 0), 2)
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
