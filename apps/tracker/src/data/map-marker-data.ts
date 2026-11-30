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
  /**
   * Kind names in a site language merged over English (English alone for a
   * language the index doesn't list, or whose file is missing or unreadable;
   * no names at all when English's is too: the page then leaves unnamed kinds
   * out of its menus). Never fails.
   */
  loadMarkerNames: (rev: string, lang: SiteLanguage | string) => Promise<MarkerNames>
  /** One map's points of one group; empty, with nothing fetched, when the index lists no such file. */
  loadMarkerGroup: (rev: string, mapId: string, group: string) => Promise<MarkerGroup>
  /**
   * Reads index.json again past the kept answer (a marker file answered 404:
   * a long-lived tab may hold a revision no longer deployed). At most once
   * per MARKER_RECHECK_MS; true when the revision changed (`loadMarkerIndex`
   * then answers the new index), false otherwise or on any failure.
   */
  recheckMarkerIndex: () => Promise<boolean>
}

/** How often a 404 may make the loader read index.json again. */
export const MARKER_RECHECK_MS = 5 * 60_000

/** A marker file's failed answer: `status` is the HTTP status. */
export class MarkerFileError extends Error {
  constructor(
    path: string,
    readonly status: number,
  ) {
    super(`Markers ${path}: ${status}`)
  }
}

/** True for a marker file that answered 404 (the revision may be gone). */
export const isMarkerNotFound = (error: unknown): boolean =>
  error instanceof MarkerFileError && error.status === 404

const NO_NAMES: MarkerNames = { kinds: new Map() }

/** A loader over `host` (ends with `/`) and `fetch`; the page uses `markerLoader`. */
export function createMarkerLoader(
  host: string,
  get: (url: string, init?: RequestInit) => Promise<Response> = (url, init) => fetch(url, init),
  now: () => number = Date.now,
): MarkerLoader {
  const json = async (path: string, init?: RequestInit): Promise<unknown> => {
    const response = await get(`${host}${path}`, init)
    if (!response.ok) throw new MarkerFileError(path, response.status)
    return response.json()
  }
  const read = <T>(value: T | null, path: string): T => {
    if (value === null) throw new Error(`Markers ${path}: not readable`)
    return value
  }

  const readIndex = async (init?: RequestInit) =>
    read(parseMarkerIndex(await json('index.json', init)), 'index.json')
  let index = cachedLoad<'', MarkerIndex>(() => readIndex())
  const loadMarkerIndex = () => index('')

  let rechecked = -Infinity
  async function recheckMarkerIndex(): Promise<boolean> {
    const at = now()
    if (at - rechecked < MARKER_RECHECK_MS) return false
    rechecked = at
    try {
      const before = await loadMarkerIndex().catch(() => null)
      // Past the browser's own max-age: the kept index is what may be stale.
      const fresh = await readIndex({ cache: 'no-cache' })
      if (fresh.rev === before?.rev) return false
      const answer = Promise.resolve(fresh)
      index = () => answer
      return true
    } catch {
      return false
    }
  }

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
    const english = namesFile(`${rev}\nen`).catch(() => NO_NAMES)
    const listed = await loadMarkerIndex().then(
      (live) => live.langs.includes(lang),
      () => false,
    )
    if (lang === 'en' || !listed) return english
    const [own, en] = await Promise.all([namesFile(`${rev}\n${lang}`).catch(() => null), english])
    return own ? mergeMarkerNames(own, en) : en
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

  return { loadMarkerIndex, loadMarkerKinds, loadMarkerNames, loadMarkerGroup, recheckMarkerIndex }
}

/** The page's loader, on gi-cdn. */
export const markerLoader: MarkerLoader = createMarkerLoader(MARKER_HOST)

export const {
  loadMarkerIndex,
  loadMarkerKinds,
  loadMarkerNames,
  loadMarkerGroup,
  recheckMarkerIndex,
} = markerLoader
