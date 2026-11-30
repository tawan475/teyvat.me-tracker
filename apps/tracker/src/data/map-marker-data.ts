/**
 * The map's marker files from gi-cdn (`MARKER_HOST`, contract v1), each a
 * cached promise: the same key answers the same promise, and a failed load
 * is dropped so the next call fetches again (a failure never breaks the map:
 * the game's own points still show). A file the readers refuse (malformed or
 * of a newer format) is a failure too.
 */
import type { SiteLanguage } from '@gdt/shared/settings'
import { MARKER_HOST } from './map-host'
import { cachedLoad } from './map-page'
import {
  markerGroup,
  mergeMarkerNames,
  parseMarkerIndex,
  parseMarkerKinds,
  parseMarkerNames,
  parseMarkerPoints,
  type MarkerGroup,
  type MarkerIndex,
  type MarkerKinds,
  type MarkerNames,
} from './map-markers'

export interface MarkerLoader {
  /** `index.json`: the live revision. */
  loadMarkerIndex: () => Promise<MarkerIndex>
  /** A revision's kinds. */
  loadMarkerKinds: (rev: string) => Promise<MarkerKinds>
  /** Kind names in a site language merged over English (English alone for a language the index doesn't list). */
  loadMarkerNames: (rev: string, lang: SiteLanguage | string) => Promise<MarkerNames>
  /** One map's points of one group; empty, with nothing fetched, when the index lists no such file. */
  loadMarkerGroup: (rev: string, mapId: string, group: string) => Promise<MarkerGroup>
}

/** A loader over `host` (ends with `/`) and `fetch`; the page uses `markerLoader`. */
export function createMarkerLoader(
  host: string,
  get: (url: string) => Promise<Response> = (url) => fetch(url),
): MarkerLoader {
  const json = async (path: string): Promise<unknown> => {
    const response = await get(`${host}${path}`)
    if (!response.ok) throw new Error(`Markers ${path}: ${response.status}`)
    return response.json()
  }
  const read = <T>(value: T | null, path: string): T => {
    if (value === null) throw new Error(`Markers ${path}: not readable`)
    return value
  }

  const index = cachedLoad<'', MarkerIndex>(async () =>
    read(parseMarkerIndex(await json('index.json')), 'index.json'),
  )
  const loadMarkerIndex = () => index('')

  const loadMarkerKinds = cachedLoad<string, MarkerKinds>(async (rev) => {
    const path = `${rev}/kinds.json`
    return read(parseMarkerKinds(await json(path)), path)
  })

  const namesFile = cachedLoad<string, MarkerNames>(async (key) => {
    const [rev, lang] = key.split('\n')
    const path = `${rev}/names-${lang}.json`
    return read(parseMarkerNames(await json(path)), path)
  })

  const names = cachedLoad<string, MarkerNames>(async (key) => {
    const [rev, lang] = key.split('\n') as [string, string]
    const english = namesFile(`${rev}\nen`)
    if (lang === 'en' || !(await loadMarkerIndex()).langs.includes(lang)) return english
    const [own, en] = await Promise.all([namesFile(`${rev}\n${lang}`), english])
    return mergeMarkerNames(own, en)
  })
  const loadMarkerNames = (rev: string, lang: string) => names(`${rev}\n${lang}`)

  const groups = cachedLoad<string, MarkerGroup>(async (key) => {
    const [rev, mapId, group] = key.split('\n') as [string, string, string]
    const listed = (await loadMarkerIndex()).maps[mapId]?.groups[group]
    if (!listed) return markerGroup(0)
    const path = `${rev}/${mapId}/${group}.json`
    const [file, kinds] = await Promise.all([json(path), loadMarkerKinds(rev)])
    return read(parseMarkerPoints(file, kinds), path)
  })
  const loadMarkerGroup = (rev: string, mapId: string, group: string) =>
    groups(`${rev}\n${mapId}\n${group}`)

  return { loadMarkerIndex, loadMarkerKinds, loadMarkerNames, loadMarkerGroup }
}

/** The page's loader, on gi-cdn. */
export const markerLoader: MarkerLoader = createMarkerLoader(MARKER_HOST)

export const { loadMarkerIndex, loadMarkerKinds, loadMarkerNames, loadMarkerGroup } = markerLoader
