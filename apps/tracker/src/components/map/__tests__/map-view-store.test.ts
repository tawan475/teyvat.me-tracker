import { describe, expect, it } from 'vitest'
import { nextTick, reactive } from 'vue'
import { MAP_CATEGORIES, MAP_VIEW_FORMAT, toggleHideFound } from '@/data/map-model'
import {
  createMapViewStore,
  LOCAL_SEEN_KEY,
  LOCAL_VIEW_KEY,
  type MapViewSource,
} from '../map-view-store'

/** The default kinds of a made-up kinds table: tiered chests 1-4, Remarkable 5, oculi 40 and 41. */
const DEFAULTS = [1, 2, 3, 4, 5, 40, 41]

/**
 * A session like the store's (stores/session.ts): `adopt` from the boot
 * cache (stale, `fresh` false) or from the server; `updateSettings` shows a
 * patch at once, as the store does. Saves are recorded.
 */
function fakeSession(local: Record<string, unknown> = {}) {
  const state = reactive({
    status: 'unknown' as 'unknown' | 'signed-in' | 'signed-out',
    fresh: false,
    settings: { mapView: null as unknown, mapMarkersSeen: 0 as unknown },
  })
  const saves: Record<string, unknown>[] = []
  const source: MapViewSource = {
    status: () => state.status,
    fresh: () => state.fresh,
    mapView: () => state.settings.mapView,
    markersSeen: () => state.settings.mapMarkersSeen,
    saveRemote: (patch) => {
      saves.push(patch)
      Object.assign(state.settings, patch)
    },
    readLocal: (key) => local[key] ?? null,
    writeLocal: (key, value) => (local[key] = value),
  }
  const adopt = (settings: Record<string, unknown>, from: 'cache' | 'server') => {
    state.status = 'signed-in'
    state.fresh = from === 'server'
    state.settings = { mapView: null, mapMarkersSeen: 0, ...settings }
  }
  return { state, source, saves, adopt, local }
}

describe('the map view’s one-time marker upgrade', () => {
  it('waits for the server’s answer, never writing from the boot cache’s stale copy', async () => {
    const session = fakeSession()
    // A repeat visit: this device kept an old view (Chasm, no marker kinds, not upgraded).
    session.adopt({ mapView: { map: 'chasm', kinds: ['statue'], hideFound: false } }, 'cache')
    const store = createMapViewStore(session.source)
    store.upgradeWith(() => DEFAULTS)
    await nextTick()
    expect(store.ready.value).toBe(false)
    expect(session.saves).toEqual([])

    // The server's answer: another device saved Teyvat with Common chests off, upgraded already.
    session.adopt(
      {
        mapView: { map: 'teyvat', kinds: ['waypoint', 'm2', 'm3'], hideFound: true, v: 2 },
        mapMarkersSeen: 2,
      },
      'server',
    )
    await nextTick()
    expect(store.ready.value).toBe(true)
    expect(session.saves).toEqual([])
    expect(store.settings.value.map).toBe('teyvat')
    expect(store.settings.value.markers).toEqual([2, 3])
  })

  it('upgrades from the fresh view, not the kept one, and records it beside the view', async () => {
    const session = fakeSession()
    session.adopt({ mapView: { map: 'chasm', kinds: ['statue'], hideFound: false } }, 'cache')
    const store = createMapViewStore(session.source)
    store.upgradeWith(() => DEFAULTS)
    await nextTick()
    session.adopt({ mapView: { map: 'teyvat', kinds: ['domain'], hideFound: true } }, 'server')
    await nextTick()
    expect(session.saves).toEqual([
      {
        mapView: {
          map: 'teyvat',
          kinds: ['domain', 'm1', 'm2', 'm3', 'm4', 'm5', 'm40', 'm41'],
          hideFound: true,
          hideFoundIn: [...MAP_CATEGORIES],
          trackIn: [],
          areas: [],
          v: MAP_VIEW_FORMAT,
        },
        mapMarkersSeen: MAP_VIEW_FORMAT,
      },
    ])
    // Once: nothing more however the view changes.
    store.save({ ...store.settings.value, markers: [] })
    await nextTick()
    expect(session.saves).toHaveLength(2)
    expect(session.saves[1]).not.toHaveProperty('mapMarkersSeen')
  })

  it('does not re-arm when an older build saved the view without v (the flag decides)', async () => {
    const session = fakeSession()
    // Upgraded before; then an older build saved the view, dropping `v` (Remarkable was switched off).
    session.adopt(
      {
        mapView: { map: 'teyvat', kinds: ['waypoint', 'm1', 'm2'], hideFound: false },
        mapMarkersSeen: 2,
      },
      'server',
    )
    const store = createMapViewStore(session.source)
    store.upgradeWith(() => DEFAULTS)
    await nextTick()
    expect(store.settings.value.v).toBe(0)
    expect(session.saves).toEqual([])
    expect(store.settings.value.markers).toEqual([1, 2])
  })

  it('waits for the kinds as well as the session', async () => {
    const session = fakeSession()
    session.adopt({}, 'server')
    const store = createMapViewStore(session.source)
    const defaults = reactive<{ list: number[] | null }>({ list: null })
    store.upgradeWith(() => defaults.list)
    await nextTick()
    expect(session.saves).toEqual([])
    defaults.list = DEFAULTS
    await nextTick()
    expect(session.saves).toHaveLength(1)
  })

  it('signed out: this browser’s view, with its own record beside it', async () => {
    const session = fakeSession()
    session.state.status = 'signed-out'
    const store = createMapViewStore(session.source)
    store.upgradeWith(() => DEFAULTS)
    await nextTick()
    expect(session.saves).toEqual([])
    expect(session.local[LOCAL_SEEN_KEY]).toBe(MAP_VIEW_FORMAT)
    expect((session.local[LOCAL_VIEW_KEY] as { kinds: string[] }).kinds).toContain('m40')

    // An older build then saves the view without `v` and without a kind: no upgrade again.
    const local = {
      [LOCAL_VIEW_KEY]: { map: 'teyvat', kinds: ['waypoint', 'm1'], hideFound: false },
      [LOCAL_SEEN_KEY]: MAP_VIEW_FORMAT,
    }
    const again = fakeSession(local)
    again.state.status = 'signed-out'
    const next = createMapViewStore(again.source)
    next.upgradeWith(() => DEFAULTS)
    await nextTick()
    expect(next.settings.value.markers).toEqual([1])
    expect(again.local[LOCAL_VIEW_KEY]).toEqual(local[LOCAL_VIEW_KEY])
  })

  it('does not run while the session is unknown', async () => {
    const session = fakeSession()
    const store = createMapViewStore(session.source)
    store.upgradeWith(() => DEFAULTS)
    await nextTick()
    expect(store.ready.value).toBe(false)
    expect(session.saves).toEqual([])
    expect(session.local[LOCAL_SEEN_KEY]).toBeUndefined()
  })
})

describe('Hide found per category in the saved view', () => {
  it('signed out: one category saved in this browser and read back after a reload', () => {
    const session = fakeSession()
    session.state.status = 'signed-out'
    const store = createMapViewStore(session.source)
    store.save({ ...store.settings.value, hideFoundIn: toggleHideFound([], 'chests') })
    expect(session.local[LOCAL_VIEW_KEY]).toMatchObject({
      hideFound: true,
      hideFoundIn: ['chests'],
    })
    const again = fakeSession(session.local)
    again.state.status = 'signed-out'
    expect(createMapViewStore(again.source).settings.value.hideFoundIn).toEqual(['chests'])
  })

  it('reads an older build’s hideFound: true as every category hidden', () => {
    const session = fakeSession({
      [LOCAL_VIEW_KEY]: { map: 'teyvat', kinds: ['waypoint'], hideFound: true },
    })
    session.state.status = 'signed-out'
    const store = createMapViewStore(session.source)
    expect(store.settings.value.hideFoundIn).toEqual([...MAP_CATEGORIES])
    // Turning it off in one category leaves the others on.
    store.save({
      ...store.settings.value,
      hideFoundIn: toggleHideFound(store.settings.value.hideFoundIn, 'teleports'),
    })
    expect(store.settings.value.hideFoundIn).not.toContain('teleports')
    expect(store.settings.value.hideFoundIn).toContain('chests')
  })

  it('signed in: the list goes to the user setting with the flag beside it', () => {
    const session = fakeSession()
    session.adopt({ mapView: { map: 'teyvat', kinds: ['waypoint'], hideFound: false } }, 'server')
    const store = createMapViewStore(session.source)
    store.save({ ...store.settings.value, hideFoundIn: ['oculi'] })
    expect(session.saves).toEqual([
      {
        mapView: {
          map: 'teyvat',
          kinds: ['waypoint'],
          hideFound: true,
          hideFoundIn: ['oculi'],
          trackIn: [],
          areas: [],
        },
      },
    ])
  })
})

describe('Track left in the saved view (T18)', () => {
  it('signed out: saved in this browser and read back after a reload', () => {
    const session = fakeSession()
    session.state.status = 'signed-out'
    const store = createMapViewStore(session.source)
    store.save({ ...store.settings.value, trackIn: toggleHideFound([], 'chests') })
    expect(session.local[LOCAL_VIEW_KEY]).toMatchObject({ trackIn: ['chests'], hideFoundIn: [] })
    const again = fakeSession(session.local)
    again.state.status = 'signed-out'
    expect(createMapViewStore(again.source).settings.value.trackIn).toEqual(['chests'])
  })

  it('signed in: the list goes to the user setting, Hide found untouched', () => {
    const session = fakeSession()
    session.adopt(
      { mapView: { map: 'teyvat', kinds: ['waypoint'], hideFound: false, hideFoundIn: ['oculi'] } },
      'server',
    )
    const store = createMapViewStore(session.source)
    store.save({ ...store.settings.value, trackIn: ['teleports', 'chests'] })
    expect(session.saves).toEqual([
      {
        mapView: {
          map: 'teyvat',
          kinds: ['waypoint'],
          hideFound: true,
          hideFoundIn: ['oculi'],
          trackIn: ['teleports', 'chests'],
          areas: [],
        },
      },
    ])
  })
})
