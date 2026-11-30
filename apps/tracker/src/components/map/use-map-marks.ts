import type { AccountResponse } from '@gdt/shared'
import { decodeMarks } from '@gdt/shared/map-marks'
import { fromBase64 } from '@gdt/shared/base64'
import { computed, onScopeDispose, shallowRef, watch } from 'vue'
import { api } from '@/api'
import {
  MarkQueue,
  changeLocalMark,
  changeLocalMarks,
  keepPendingMarks,
  localMarksScene,
  readLocalMarks,
  takePendingMarks,
  type MarksStore,
} from '@/data/map-marks'
import { t } from '@/i18n'
import { readStorage, writeStorage } from '@/lib/storage'
import { onPlannerChange } from '@/live/planner-changes'
import { updatesHeld } from '@/live/holds'
import { useFeedback } from '@/stores/feedback'

const browserStore: MarksStore = { read: readStorage, write: writeStorage }

/** This tab's sessionStorage (never throwing): changes kept until an account's marks are read again. */
const sessionStore: MarksStore = {
  read: (key) => {
    try {
      return sessionStorage.getItem(`gdt:${key}`)
    } catch {
      return null
    }
  },
  write: (key, value) => {
    try {
      if (value === null) sessionStorage.removeItem(`gdt:${key}`)
      else sessionStorage.setItem(`gdt:${key}`, value)
    } catch {
      // Storage unavailable: nothing more can be done for them.
    }
  },
}

const NONE: ReadonlySet<number> = new Set()

/**
 * The map's found marks (data/map-marks.ts), for the scene shown: on the
 * account when there is one (the guest's is kept in this browser by
 * local/server.ts), else in this browser (`map:marks:<scene>`). Marking
 * shows at once; an account's changes are saved lazily by a MarkQueue (a
 * press within 2 s, at once as `keepalive` requests when the page is hidden
 * or left) and re-read when another tab or device changes them (the
 * `planner` live event). Changes that could not be saved when the map left
 * an account (another account shown, the map closed) are kept in this tab's
 * sessionStorage and sent when that account's marks are next read.
 * Signed out, every mark is made over what the browser holds at that moment
 * and other tabs follow it (`storage` events). `readOnly` (a viewer, staff
 * Inspect): read, never changed. A visitor who signs in later keeps the
 * browser's marks there: nothing is uploaded.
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
      async (scene, add, remove, { keepalive }) => {
        await api.updateMapMarks(id, { scene, add, remove }, { keepalive })
      },
      undefined,
      (cause) => feedback.error(t('map.marksNotSaved'), cause),
      (changes) => keepPendingMarks(sessionStore, id, changes),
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
      // Changes kept when the map last left this account: sent now.
      if (queue) {
        for (const [scene, changes] of takePendingMarks(sessionStore, id)) {
          for (const [n, found] of changes) queue.change(scene, n, found, true)
        }
      }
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
      // The changes made on the account left are still saved there (or kept).
      void queue?.close()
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
      setLocal(scene, readLocalMarks(browserStore, scene))
    },
    { immediate: true },
  )
  const localSet = (scene: number) => local.value.get(scene) ?? null
  function setLocal(scene: number, marks: ReadonlySet<number> | null) {
    const next = new Map(local.value)
    next.set(scene, marks)
    local.value = next
  }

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
      // Over what the browser holds now: another tab's marks stay.
      setLocal(scene, changeLocalMark(browserStore, scene, n, on))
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

  /**
   * Marks (`on`) or unmarks many markers at once (the bulk mark and its
   * undo): shown at once, then saved now in requests of the server's limit
   * (`progress` after each). Resolves false when a request failed: the
   * changes stay shown and queued, tried again a minute later.
   */
  async function setMany(
    ns: readonly number[],
    on: boolean,
    progress?: (done: number, total: number) => void,
  ): Promise<boolean> {
    const scene = options.scene()
    if (scene === null || !canMark.value) return false
    if (accountId() === null) {
      const next = changeLocalMarks(browserStore, scene, ns, on)
      if (next === null) return false
      setLocal(scene, next)
      progress?.(ns.length, ns.length)
      return true
    }
    if (!queue) return false
    const next = new Set(read.value?.get(scene) ?? NONE)
    for (const n of ns) {
      if (on) next.add(n)
      else next.delete(n)
    }
    const all = new Map(read.value ?? [])
    all.set(scene, next)
    read.value = all
    queue.changeMany(scene, ns, on)
    return queue.flush({ progress })
  }

  // Another tab marked while signed out: that scene is read again.
  function onStorage(event: StorageEvent) {
    const scene = localMarksScene(event.key)
    if (scene === null || !local.value.has(scene)) return
    setLocal(scene, readLocalMarks(browserStore, scene))
  }

  // Saved at once (keepalive) when the page is hidden or left; re-read when changed elsewhere.
  let stale = false
  function onVisibility() {
    if (document.visibilityState === 'hidden') {
      leaving()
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
  const leaving = () => void queue?.flush({ keepalive: true })
  const stopListening = onPlannerChange((changed) => {
    if (changed !== accountId()) return
    stale = true
    catchUp()
  })
  const stopWatching = watch(updatesHeld, catchUp)
  document.addEventListener('visibilitychange', onVisibility)
  window.addEventListener('pagehide', leaving)
  window.addEventListener('storage', onStorage)
  onScopeDispose(() => {
    stopListening()
    stopWatching()
    document.removeEventListener('visibilitychange', onVisibility)
    window.removeEventListener('pagehide', leaving)
    window.removeEventListener('storage', onStorage)
    void queue?.close()
    queue = null
  })

  /** Reads the account's marks again (after an import: the path a `planner` event takes). */
  function reload() {
    const id = accountId()
    if (id !== null) void load(id)
  }

  return { found, canMark, setFound, setMany, reload }
}
