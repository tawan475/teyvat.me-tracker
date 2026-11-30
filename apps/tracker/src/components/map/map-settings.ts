import { computed, ref, type ComputedRef } from 'vue'
import { mapViewToSave, normalizeMapViewSettings, type MapViewSettings } from '@/data/map-model'
import { readJson, writeJson } from '@/lib/storage'
import { t } from '@/i18n'
import { useFeedback } from '@/stores/feedback'
import { useSession } from '@/stores/session'

/** Where a signed-out visitor's map view lives (this browser only): `gdt:map:view`. */
const LOCAL_KEY = 'map:view'

/**
 * The map's saved view (D11): the map shown, the kinds of points on and
 * Hide found. Signed in, the user's settings (`mapView`, every device);
 * signed out (guest mode too), this browser. Read through the normaliser,
 * so a value saved by another build never breaks the page.
 */
export function useMapSettings(): {
  settings: ComputedRef<MapViewSettings>
  save: (next: MapViewSettings) => void
  /** True once it is known whose view this is (the session answered): a one-time upgrade waits for it. */
  ready: ComputedRef<boolean>
} {
  const session = useSession()
  const feedback = useFeedback()
  const signedIn = computed(() => session.status === 'signed-in')
  const local = ref<unknown>(readJson<unknown>(LOCAL_KEY, null))

  const raw = computed(() => (signedIn.value ? session.settings.mapView : local.value))
  const settings = computed(() => normalizeMapViewSettings(raw.value))

  function save(next: MapViewSettings) {
    // Kinds a newer build saved stay saved (mapViewToSave).
    const value = mapViewToSave(next, raw.value)
    if (!signedIn.value) {
      local.value = value
      writeJson(LOCAL_KEY, value)
      return
    }
    // The session shows it at once and rolls back a refused save.
    session.updateSettings({ mapView: value }).catch((error: unknown) => {
      feedback.error(t('map.notSaved'), error)
    })
  }

  const ready = computed(() => session.status !== 'unknown')

  return { settings, save, ready }
}
