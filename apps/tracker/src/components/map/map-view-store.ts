import { computed, ref, watch, type ComputedRef, type WatchStopHandle } from 'vue'
import {
  MAP_VIEW_FORMAT,
  mapViewToSave,
  normalizeMapViewSettings,
  upgradeMapView,
  type MapViewSettings,
  type SavedMapView,
} from '@/data/map-model'

/** Where a signed-out visitor's map view lives (this browser only): `gdt:map:view`. */
export const LOCAL_VIEW_KEY = 'map:view'
/** This browser's own record of the one-time marker upgrade, beside the view (`gdt:map:markers-seen`). */
export const LOCAL_SEEN_KEY = 'map:markers-seen'

/**
 * What the map's saved view is read from and written to: the session (the
 * user setting `mapView` and its sibling `mapMarkersSeen`) and this
 * browser's storage. map-settings.ts gives the real ones; tests give fakes.
 */
export interface MapViewSource {
  status: () => 'unknown' | 'signed-in' | 'signed-out'
  /** True once the session's user is the server's answer, not this device's kept copy. */
  fresh: () => boolean
  mapView: () => unknown
  markersSeen: () => unknown
  /** Saves user settings (the session shows them at once and rolls back a refused save). */
  saveRemote: (patch: { mapView: SavedMapView; mapMarkersSeen?: number }) => void
  readLocal: (key: string) => unknown
  writeLocal: (key: string, value: unknown) => void
}

export interface MapViewStore {
  settings: ComputedRef<MapViewSettings>
  save: (next: MapViewSettings) => void
  /**
   * True once a write from what is read is safe: signed out, or signed in
   * with the server's own answer in (a repeat visit first shows the kept
   * copy, which may be older than another device's save).
   */
  ready: ComputedRef<boolean>
  /** The one-time upgrade's record: MAP_VIEW_FORMAT once done, else 0. */
  seen: ComputedRef<number>
  /**
   * Adds the default marker kinds to the view once (`upgradeMapView`), when
   * `defaults` are known and the store is `ready`, from the view read then;
   * the record is saved with it. Tried at most once per store.
   */
  upgradeWith: (defaults: () => readonly number[] | null) => WatchStopHandle
}

const whole = (value: unknown): number =>
  Number.isSafeInteger(value) && (value as number) > 0 ? (value as number) : 0

/**
 * The map's saved view (D11): the map shown, the kinds of points on and
 * Hide found. Signed in, the user's settings (`mapView`, every device);
 * signed out (guest mode too), this browser. Read through the normaliser,
 * so a value saved by another build never breaks the page.
 */
export function createMapViewStore(source: MapViewSource): MapViewStore {
  const signedIn = computed(() => source.status() === 'signed-in')
  const local = ref<unknown>(source.readLocal(LOCAL_VIEW_KEY))
  const localSeen = ref<unknown>(source.readLocal(LOCAL_SEEN_KEY))

  const raw = computed(() => (signedIn.value ? source.mapView() : local.value))
  const settings = computed(() => normalizeMapViewSettings(raw.value))
  const seen = computed(() => whole(signedIn.value ? source.markersSeen() : localSeen.value))
  const ready = computed(() => {
    const status = source.status()
    return status === 'signed-out' || (status === 'signed-in' && source.fresh())
  })

  function write(next: MapViewSettings, upgraded: boolean) {
    // Kinds a newer build saved stay saved (mapViewToSave).
    const value = mapViewToSave(next, raw.value)
    if (!signedIn.value) {
      local.value = value
      source.writeLocal(LOCAL_VIEW_KEY, value)
      if (upgraded) {
        localSeen.value = MAP_VIEW_FORMAT
        source.writeLocal(LOCAL_SEEN_KEY, MAP_VIEW_FORMAT)
      }
      return
    }
    source.saveRemote(
      upgraded ? { mapView: value, mapMarkersSeen: MAP_VIEW_FORMAT } : { mapView: value },
    )
  }

  let tried = false
  function upgradeWith(defaults: () => readonly number[] | null): WatchStopHandle {
    return watch(
      [defaults, ready, seen],
      ([list, ok, done]) => {
        if (tried || !list || !ok) return
        // Read now, after the server's answer: never the kept copy's view.
        const next = upgradeMapView(settings.value, list, done)
        if (!next) return
        tried = true
        write(next, true)
      },
      { immediate: true },
    )
  }

  return { settings, save: (next) => write(next, false), ready, seen, upgradeWith }
}
