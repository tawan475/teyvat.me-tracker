import { loadFloorShapes, loadMap, mapText } from '@gdt/game-data/map'
import { collectionText, loadCollections } from '@gdt/game-data/collections'
import { indexUrl, tileIndex, type TileIndex } from './map-model'
import { areaPlaces, type AreaPlace } from './map-page'
import type { FloorShape, MapData, MapInfo, MapText } from './map-types'
import type { SiteLanguage } from '@gdt/shared/settings'

/**
 * The /map page's data, each a cached promise (a failed load is dropped, so
 * the next try fetches again): the map section, the floor outlines (a chunk
 * of their own), the map's text per language, each map's tile index from
 * gi-cdn, and the area names for the detail card (the collections' world
 * topic).
 */
function cached<K, V>(load: (key: K) => Promise<V>): (key: K) => Promise<V> {
  const made = new Map<K, Promise<V>>()
  return (key) => {
    let found = made.get(key)
    if (!found) {
      found = load(key)
      found.catch(() => made.delete(key))
      made.set(key, found)
    }
    return found
  }
}

const data = cached<'', MapData>(() => loadMap())
export const loadMapData = (): Promise<MapData> => data('')

const shapes = cached<'', FloorShape[]>(() => loadFloorShapes())
export const loadMapFloorShapes = (): Promise<FloorShape[]> => shapes('')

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
