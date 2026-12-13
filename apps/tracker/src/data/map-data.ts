import { loadFloorRanges, loadFloorShapes, loadMap, mapText } from '@gdt/game-data/map'
import { pinFloors, type PinFloors } from './map-pin-floor'
import { collectionText, loadCollections } from '@gdt/game-data/collections'
import { indexUrl, tileIndex, type TileIndex } from './map-model'
import { areaPlaces, cachedLoad as cached, type AreaPlace, type ExploreAreaRow } from './map-page'
import type { FloorShape, MapData, MapInfo, MapText } from './map-types'
import type { SiteLanguage } from '@gdt/shared/settings'

/**
 * The /map page's data, each a cached promise (a failed load is dropped, so
 * the next try fetches again): the map section, the floor outlines (a chunk
 * of their own), the map's text per language, each map's tile index from
 * gi-cdn, and the area names for the detail card (the collections' world
 * topic).
 */
const data = cached<'', MapData>(() => loadMap())
export const loadMapData = (): Promise<MapData> => data('')

const shapes = cached<'', FloorShape[]>(() => loadFloorShapes())
export const loadMapFloorShapes = (): Promise<FloorShape[]> => shapes('')

/**
 * What places Capture's own pins on floors (data/map-pin-floor.ts): the map
 * section, the outlines and the outline-less floors' heights (the outlines'
 * file). Loaded only once such a pin is to be placed.
 */
const pinFloorData = cached<'', PinFloors>(async () => {
  const [map, outlines, ranges] = await Promise.all([
    loadMapData(),
    loadMapFloorShapes(),
    loadFloorRanges(),
  ])
  return pinFloors(map, outlines, ranges)
})
export const loadPinFloors = (): Promise<PinFloors> => pinFloorData('')

export const loadMapText: (lang: SiteLanguage) => Promise<MapText> = cached((lang) => mapText(lang))

const indexes = cached<string, TileIndex>(async (key) => {
  const [id] = key.split('\n')
  const map = (await loadMapData()).maps.find((m) => m.id === id)
  if (!map) throw new Error(`No map ${id}`)
  const response = await fetch(indexUrl(map))
  if (!response.ok) throw new Error(`Tile index ${response.status}`)
  const keys = (await response.json()) as unknown
  return tileIndex(map, Array.isArray(keys) ? keys.filter((k) => typeof k === 'string') : [])
})
/** A map's tile index (`index.json` on gi-cdn, per map and tile revision). */
export const loadTileIndex = (map: MapInfo): Promise<TileIndex> => indexes(`${map.id}\n${map.rev}`)

/** Level-1 areas by `area1`, with their names and their region's, in a language (English where it has none). */
export const loadAreaPlaces: (lang: SiteLanguage) => Promise<Map<number, AreaPlace>> = cached(
  async (lang) => {
    const [rows, own, english] = await Promise.all([
      loadCollections(['world']),
      collectionText(lang, ['world']),
      lang === 'en' ? null : collectionText('en', ['world']),
    ])
    const name = (section: 'areas' | 'cities', id: number) =>
      own[section].get(id)?.name || english?.[section].get(id)?.name || ''
    return areaPlaces(
      rows.areas as unknown as { id: number; area1: unknown; level: unknown; city: unknown }[],
      (id) => name('areas', id),
      (id) => name('cities', id),
    )
  },
)

/** The world areas' rows (scene, area1, level, city, exploreTotal): the region panel's exploration. */
const exploreAreas = cached<'', ExploreAreaRow[]>(
  async () => (await loadCollections(['world'])).areas as unknown as ExploreAreaRow[],
)
export const loadExploreAreas = (): Promise<ExploreAreaRow[]> => exploreAreas('')
