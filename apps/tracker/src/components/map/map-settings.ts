import { readJson, writeJson } from '@/lib/storage'
import { t } from '@/i18n'
import { useFeedback } from '@/stores/feedback'
import { useSession } from '@/stores/session'
import { createMapViewStore, type MapViewStore } from './map-view-store'

/**
 * The map's saved view over the session and this browser's storage (the
 * logic is map-view-store.ts). A refused save is rolled back by the session
 * and said in a toast.
 */
export function useMapSettings(): MapViewStore {
  const session = useSession()
  const feedback = useFeedback()
  return createMapViewStore({
    status: () => session.status,
    fresh: () => session.fresh,
    mapView: () => session.settings.mapView,
    markersSeen: () => session.settings.mapMarkersSeen,
    saveRemote: (patch) => {
      session.updateSettings(patch).catch((error: unknown) => {
        feedback.error(t('map.notSaved'), error)
      })
    },
    readLocal: (key) => readJson<unknown>(key, null),
    writeLocal: (key, value) => writeJson(key, value),
  })
}
