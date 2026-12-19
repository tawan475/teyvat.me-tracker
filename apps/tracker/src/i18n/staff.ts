import { i18n, onLocaleLoad } from './index'
import { locale, type Locale } from './locale'

/**
 * The staff pages' text (locales/<code>/staff.json): 900 lines a visitor never
 * sees, so it is no part of the app's startup. The router loads it before a
 * staff page (StaffLayout's route); from then on a language brings its own with
 * it. What other pages show of it is in staff-shared.json, loaded with the rest.
 */
const files = import.meta.glob<{ default: object }>('./locales/*/staff.json')
const loaded = new Map<Locale, Promise<void>>()

function load(target: Locale): Promise<void> {
  let loading = loaded.get(target)
  if (!loading) {
    loading = files[`./locales/${target}/staff.json`]!().then((module) => {
      i18n.global.mergeLocaleMessage(target, { staff: module.default })
    })
    loaded.set(target, loading)
    // A failed load (offline, a deploy in between) is tried again next time.
    loading.catch(() => loaded.delete(target))
  }
  return loading
}

let following = false

/** The staff text in the language on screen, and English, its fallback. */
export async function loadStaffMessages(): Promise<void> {
  if (!following) {
    following = true
    onLocaleLoad(load)
  }
  await Promise.all([load('en'), load(locale.value)])
}
