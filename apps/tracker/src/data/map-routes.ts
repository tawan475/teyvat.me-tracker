/**
 * Farming routes on Qiqi's Notebook (https://qiqis-notebook.com), one per
 * resource kind, linked from a resource point's card (the user's picks,
 * swarm-log D91/D92: "one link out to that route specifically, mapping is
 * kept manually because it rarely change"). `map-routes.json` is kept by
 * hand: marker kind id → `{route}` (the route's 24-hex id), picked from the
 * 2026-12-09 survey (the verified or featured route with the most views;
 * a kind whose pick is neither waits for the user's review, swarm-log
 * D93). Only ids here: no titles, no authors. Imported by
 * the map's page only, so it loads with the map's chunk.
 */

import routes from './map-routes.json'

/** The site's name: credited beside the link, never translated. */
export const ROUTE_SITE = "Qiqi's Notebook"

const ROUTE_ID = /^[0-9a-f]{24}$/

/** The kind's farming route on Qiqi's Notebook, or null when it has none. */
export function farmingRouteUrl(kind: number): string | null {
  const entry = (routes as Record<string, { route?: unknown } | string>)[String(kind)]
  const id = typeof entry === 'object' && entry ? entry.route : undefined
  return typeof id === 'string' && ROUTE_ID.test(id)
    ? `https://qiqis-notebook.com/route/${id}`
    : null
}
