import type { AccountResponse } from '@gdt/shared'
import {
  MAX_OBJECT_CLEARS,
  clearObject,
  handObject,
  unclearObject,
  type ObjectRecord,
} from '@gdt/shared/map-objects'
import { computed, onScopeDispose, shallowRef, watch } from 'vue'
import { api } from '@/api'
import { clearedLocally, readObjectScenes, type ObjectKey } from '@/data/map-objects'
import { t } from '@/i18n'
import { onMapChange } from '@/live/map-changes'
import { onPlannerChange } from '@/live/planner-changes'
import { updatesHeld } from '@/live/holds'
import { useFeedback } from '@/stores/feedback'

const NONE: ReadonlyMap<number, readonly ObjectRecord[]> = new Map()

/**
 * The account's world objects (`gi_objects`: what Capture saw, merged per
 * scene), read for the map (data/map-objects.ts matches them to the
 * markers they keep unmarked). Read when the account is shown, again when
 * its data version moves, when another tab or device clears one (the
 * `planner` live event) and when Capture's objects arrive (the `map` live
 * event). A scene this build can't read is left out. Signed out: empty.
 *
 * `clear` is "Mark found" on a marker objects kept unmarked: the objects'
 * hand dismissal through PATCH …/map-objects (they stay dismissed while
 * Capture sees them in the same state), shown at once and read again when
 * the write fails. `readOnly` (a viewer, staff Inspect): read only.
 */
export function useMapObjects(options: {
  account: () => AccountResponse | null
  readOnly: () => boolean
}) {
  const feedback = useFeedback()
  const scenes = shallowRef<ReadonlyMap<number, readonly ObjectRecord[]>>(NONE)
  /** The account the store was last answered (or refused) for: a link waits for it. */
  const answeredFor = shallowRef<number | null>(null)
  let generation = 0

  const accountId = () => options.account()?.id ?? null

  async function load(id: number) {
    const mine = ++generation
    try {
      const answer = await api.mapObjects(id)
      if (mine === generation) scenes.value = readObjectScenes(answer.scenes).scenes
    } catch {
      // The map works without them: markers keep their hand marks until the next read.
    }
    if (mine === generation) answeredFor.value = id
  }

  watch(
    [accountId, () => options.account()?.dataVersion],
    ([id], old) => {
      if (id !== old?.[0]) scenes.value = NONE
      if (id === null) {
        generation++
        return
      }
      void load(id)
    },
    { immediate: true },
  )

  // Changed in another tab or on another device: read again once this tab is in view.
  let stale = false
  function catchUp() {
    const id = accountId()
    if (!stale || id === null || updatesHeld.value || document.visibilityState !== 'visible') {
      return
    }
    stale = false
    void load(id)
  }
  const changed = (id: number) => {
    if (id !== accountId()) return
    stale = true
    catchUp()
  }
  const stopListening = onPlannerChange(changed)
  const stopMapListening = onMapChange(changed)
  const stopWatching = watch(updatesHeld, catchUp)
  document.addEventListener('visibilitychange', catchUp)
  onScopeDispose(() => {
    stopListening()
    stopMapListening()
    stopWatching()
    document.removeEventListener('visibilitychange', catchUp)
  })

  /** Clears `keys` of `scene` by hand (they stop unmarking their marker). */
  async function clear(scene: number, keys: readonly ObjectKey[]) {
    const id = accountId()
    if (id === null || options.readOnly() || !keys.length) return
    const list = scenes.value.get(scene)
    if (list) {
      const next = new Map(scenes.value)
      next.set(scene, clearedLocally(list, keys, Math.floor(Date.now() / 1000)))
      scenes.value = next
    }
    try {
      await api.clearMapObjects(id, { scene, objects: keys.slice(0, 64) as [number, number][] })
    } catch (error) {
      feedback.error(t('map.marksNotSaved'), error)
      if (accountId() === id) void load(id)
    }
  }

  /**
   * A hand change of an object pin (1.21.20): found = its objects dismissed,
   * or made by hand from the public list's `copies` where the store has none;
   * not found = hand records gone, dismissals taken back (a record Capture
   * saw done stays). Shown at once, then saved in requests of the server's
   * limit; read again when one fails. Resolves whether every request went.
   */
  async function change(
    scene: number,
    keys: readonly ObjectKey[],
    found: boolean,
    copies: ReadonlyMap<string, { family: number; x: number; y: number; z: number }>,
  ): Promise<boolean> {
    const id = accountId()
    if (id === null || options.readOnly() || !keys.length) return false
    const now = Math.floor(Date.now() / 1000)
    const wanted = new Set(keys.map(([g, c]) => `${g}:${c}`))
    const list = scenes.value.get(scene) ?? []
    const next: ObjectRecord[] = []
    const have = new Set<string>()
    for (const r of list) {
      const key = `${r.group}:${r.config}`
      have.add(key)
      if (!wanted.has(key)) {
        next.push(r)
        continue
      }
      const changed = found ? clearObject(r, now) : unclearObject(r, now)
      if (changed === null && found) next.push(r)
      else if (changed === undefined) next.push(r)
      else if (changed) next.push(changed)
    }
    if (found) {
      for (const [g, c] of keys) {
        const key = `${g}:${c}`
        const copy = copies.get(key)
        if (have.has(key) || !copy) continue
        next.push(handObject({ group: g, config: c, gadget: 0, ...copy }, now))
      }
    }
    const all = new Map(scenes.value)
    all.set(scene, next)
    scenes.value = all
    try {
      for (let i = 0; i < keys.length; i += MAX_OBJECT_CLEARS) {
        const objects = keys.slice(i, i + MAX_OBJECT_CLEARS) as [number, number][]
        await api.clearMapObjects(id, { scene, objects, found })
      }
      return true
    } catch (error) {
      feedback.error(t('map.marksNotSaved'), error)
      if (accountId() === id) void load(id)
      return false
    }
  }

  /** Whether the shown account's store has been answered once (signed out: at once). */
  const loaded = computed(() => accountId() === null || answeredFor.value === accountId())

  return { scenes, clear, change, loaded }
}
