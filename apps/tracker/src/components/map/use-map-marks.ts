import type { AccountResponse } from '@gdt/shared'
import { decodeMarks } from '@gdt/shared/map-marks'
import { fromBase64 } from '@gdt/shared/base64'
import { computed, onScopeDispose, shallowRef, watch } from 'vue'
import { api } from '@/api'
import { MarkQueue, readLocalMarks, writeLocalMarks, type MarksStore } from '@/data/map-marks'
import { t } from '@/i18n'
import { readStorage, writeStorage } from '@/lib/storage'
import { onPlannerChange } from '@/live/planner-changes'
import { updatesHeld } from '@/live/holds'
import { useFeedback } from '@/stores/feedback'

const browserStore: MarksStore = { read: readStorage, write: writeStorage }

const NONE: ReadonlySet<number> = new Set()

/**
 * The map's found marks (data/map-marks.ts), for the scene shown: on the
 * account when there is one (the guest's is kept in this browser by
 * local/server.ts), else in this browser (`map:marks:<scene>`). Marking
 * shows at once; an account's changes are saved lazily by a MarkQueue (a
 * press within 2 s, at once when the page is hidden) and re-read when
 * another tab or device changes them (the `planner` live event).
 * `readOnly` (a viewer, staff Inspect): read, never changed. A visitor who
 * signs in later keeps the browser's marks there: nothing is uploaded.
 */
export function useMapMarks(options: {
  account: () => AccountResponse | null
  scene: () => number | null
  readOnly: () => boolean
}) {
  const feedback = useFeedback()
  /** The account's marks as last read, by scene; null while none are read. */
  const read = shallowRef<Map<number, ReadonlySet<number>> | null>(null)
  /** The browser's marks by scene, read when first shown. */
  const local = shallowRef<Map<number, ReadonlySet<number> | null>>(new Map())
  /** Scenes whose stored marks this build can't read (a newer format): never changed. */
  const unreadable = shallowRef<ReadonlySet<number>>(NONE)
  let queue: MarkQueue | null = null
  let generation = 0

  const accountId = () => options.account()?.id ?? null

  function newQueue(id: number): MarkQueue {
    return new MarkQueue(
      async (scene, add, remove) => {
        await api.updateMapMarks(id, { scene, add, remove })
      },
      undefined,
      (cause) => feedback.error(t('map.marksNotSaved'), cause),
    )
  }

  async function load(id: number) {
    const mine = ++generation
    try {
      const { scenes } = await api.mapMarks(id)
      if (mine !== generation) return
      const out = new Map<number, ReadonlySet<number>>()
      const newer = new Set<number>()
      for (const [scene, row] of Object.entries(scenes)) {
        const list = decodeMarks(fromBase64(row.marks) ?? new Uint8Array())
        if (!list) newer.add(Number(scene))
        out.set(Number(scene), new Set(list ?? []))
      }
      unreadable.value = newer
      // Changes not saved yet stay on top: a re-read never undoes a press on its way.
      for (const scene of queue?.scenes() ?? []) {
        out.set(scene, queue!.overlay(scene, out.get(scene) ?? NONE))
      }
      read.value = out
    } catch {
      // The map works without them: shown unmarked until the next read.
      if (mine === generation) read.value = new Map()
    }
  }

  watch(
    accountId,
    (id) => {
      if (queue) {
        // The changes made on the account left are still saved there.
        const leaving = queue
        void leaving.flush().finally(() => leaving.dispose())
      }
      queue = id !== null && !options.readOnly() ? newQueue(id) : null
      read.value = null
      if (id !== null) void load(id)
    },
    { immediate: true },
  )

  // The browser's marks of a scene are read when it is first shown.
  watch(
    [options.scene, accountId],
    ([scene, id]) => {
      if (scene === null || id !== null || local.value.has(scene)) return
      const next = new Map(local.value)
      next.set(scene, readLocalMarks(browserStore, scene))
      local.value = next
    },
    { immediate: true },
  )
  const localSet = (scene: number) => local.value.get(scene) ?? null

  /** The scene's marks as shown. */
  const found = computed<ReadonlySet<number>>(() => {
    const scene = options.scene()
    if (scene === null) return NONE
    if (accountId() === null) return localSet(scene) ?? NONE
    return read.value?.get(scene) ?? NONE
  })

  /** Whether marks can be changed here: not read-only, and the browser's are readable. */
  const canMark = computed(() => {
    const scene = options.scene()
    if (scene === null || options.readOnly()) return false
    if (accountId() === null) return localSet(scene) !== null
    return read.value !== null && !unreadable.value.has(scene)
  })

  /** Marks marker `n` found, or unmarks it (the card's button). */
  function setFound(n: number, on: boolean) {
    const scene = options.scene()
    if (scene === null || !canMark.value) return
    if (accountId() === null) {
      const next = new Set(localSet(scene) ?? [])
      if (on) next.add(n)
      else next.delete(n)
      writeLocalMarks(browserStore, scene, next)
      const all = new Map(local.value)
      all.set(scene, next)
      local.value = all
      return
    }
    const next = new Set(read.value?.get(scene) ?? NONE)
    if (on) next.add(n)
    else next.delete(n)
    const all = new Map(read.value ?? [])
    all.set(scene, next)
    read.value = all
    queue?.change(scene, n, on, true)
  }

  // Saved at once when the page is hidden; re-read when changed elsewhere.
  let stale = false
  function onVisibility() {
    if (document.visibilityState === 'hidden') {
      void queue?.flush()
      return
    }
    catchUp()
  }
  function catchUp() {
    const id = accountId()
    if (!stale || id === null || updatesHeld.value || document.visibilityState !== 'visible') {
      return
    }
    stale = false
    void load(id)
  }
  const flushNow = () => void queue?.flush()
  const stopListening = onPlannerChange((changed) => {
    if (changed !== accountId()) return
    stale = true
    catchUp()
  })
  const stopWatching = watch(updatesHeld, catchUp)
  document.addEventListener('visibilitychange', onVisibility)
  window.addEventListener('pagehide', flushNow)
  onScopeDispose(() => {
    stopListening()
    stopWatching()
    document.removeEventListener('visibilitychange', onVisibility)
    window.removeEventListener('pagehide', flushNow)
    if (queue) {
      const leaving = queue
      void leaving.flush().finally(() => leaving.dispose())
    }
  })

  return { found, canMark, setFound }
}
