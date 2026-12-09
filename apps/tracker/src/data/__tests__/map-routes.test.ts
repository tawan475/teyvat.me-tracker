import { describe, expect, it } from 'vitest'
import routes from '../map-routes.json'
import { farmingRouteUrl } from '../map-routes'

// The hand-kept farming routes (data/map-routes.json): ids only, one per kind.

describe('farmingRouteUrl', () => {
  it("links a mapped kind's route on Qiqi's Notebook and nothing for the rest", () => {
    const [kind, entry] = Object.entries(routes).find(([key]) => key !== '$source')!
    expect(farmingRouteUrl(Number(kind))).toBe(
      `https://qiqis-notebook.com/route/${(entry as { route: string }).route}`,
    )
    // Kind 1 is the Common Chest: chests have no route.
    expect(farmingRouteUrl(1)).toBeNull()
    expect(farmingRouteUrl(-1)).toBeNull()
    // Slimes (56): their pick was neither verified nor featured, held back for review.
    expect(farmingRouteUrl(56)).toBeNull()
  })

  it('holds only kind ids with a 24-hex route id, and a dated source note', () => {
    const { $source, ...kinds } = routes as Record<string, unknown>
    expect($source).toMatch(/\d{4}-\d{2}-\d{2}/)
    for (const [kind, entry] of Object.entries(kinds)) {
      expect(kind).toMatch(/^[1-9]\d*$/)
      expect(entry).toEqual({ route: expect.stringMatching(/^[0-9a-f]{24}$/) })
    }
  })
})
