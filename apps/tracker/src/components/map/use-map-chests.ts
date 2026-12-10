import type { AccountResponse } from '@gdt/shared'
import { handChest, type ChestRecord } from '@gdt/shared/chests'
import { computed, onScopeDispose, shallowRef, watch } from 'vue'
import { api } from '@/api'
import { ApiRequestError } from '@/api/error'
import { afterFailedChange, dropItems, readChestScenes, type DropItem } from '@/data/map-chests'
import { t } from '@/i18n'
import { yieldToMain } from '@/lib/yield'
import { onMapChange } from '@/live/map-changes'
import { onPlannerChange } from '@/live/planner-changes'
import { updatesHeld } from '@/live/holds'
import { useFeedback } from '@/stores/feedback'

const NONE: ReadonlyMap<number, readonly ChestRecord[]> = new Map()

/**
 * The account's chest store (T5: what Capture saw, merged per scene), read
 * for the map (data/map-chests.ts matches it to the markers). Read when the
 * account is shown, again when its data version moves (an upload's merge
 * bumps it), when another tab or device changes a chest (the `planner`
 * live event) and when Capture's chests arrive (the `map` live event: a live
 * chest send, or an upload's merge). Each scene is decoded on its own in the decode worker (a
 * full scene is ~36 ms of work), yielding between scenes, so a big store
 * never holds the page for long. A scene this build can't
 * read is left out (and never changed), and `loaded` stays false for that
 * read (the store is not readable: the bulk mark waits). Signed out: empty.
 *
 * `setOpened` is the card's button on a stored chest: a hand opening (or its
 * undoing) through PATCH …/map-chests, shown at once and put back when the
 * write fails (read again instead when a newer read or change replaced it
 * meanwhile). `loaded`: the account's store has been read (the bulk mark
 * waits for it). `readOnly` (a viewer, staff Inspect): read only.
 */
export function useMapChests(options: {
  account: () => AccountResponse | null
  readOnly: () => boolean
}) {
  const feedback = useFeedback()
  const scenes = shallowRef<ReadonlyMap<number, readonly ChestRecord[]>>(NONE)
  /** The account whose store has been read (null: none yet; signed out needs none). */
  const loadedFor = shallowRef<number | null>(null)
  /** Whether every scene of that read decoded (a scene this build can't read keeps the bulk mark waiting). */
  const readable = shallowRef(true)
  let generation = 0
  /** Reads applied so far: a failed write puts its record back only when none came since. */
  let reads = 0

  const accountId = () => options.account()?.id ?? null

  async function load(id: number) {
    const mine = ++generation
    try {
      const answer = await api.mapChests(id)
      if (!Object.keys(answer.scenes).length) {
        if (mine === generation) apply(id, NONE, true)
        return
      }
      // The decoder's module (and its worker) only for an account with chests.
      const { decodeChestsOffThread } = await import('@/data/decode')
      if (mine !== generation) return
      const read = await readChestScenes(answer.scenes, decodeChestsOffThread, async () => {
        await yieldToMain()
        return mine === generation
      })
      if (read && mine === generation) apply(id, read.scenes, read.readable)
    } catch {
      // The map works without them: markers keep their hand marks until the next read.
    }
  }

  function apply(id: number, read: ReadonlyMap<number, readonly ChestRecord[]>, ok: boolean) {
    scenes.value = read
    loadedFor.value = id
    readable.value = ok
    reads++
  }

  watch(
    [accountId, () => options.account()?.dataVersion],
    ([id], old) => {
      if (id !== old?.[0]) {
        scenes.value = NONE
        loadedFor.value = null
      }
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

  /** Whether the account's store has any chest (the bulk mark's confirm says what Capture does). */
  const hasData = computed(() => scenes.value.size > 0)
  /**
   * Whether the shown account's store is read, every scene of it (always,
   * signed out: there is none). A scene that could not be decoded leaves it
   * false: the store is not readable, never a scene without chests.
   */
  const loaded = computed(
    () => accountId() === null || (loadedFor.value === accountId() && readable.value),
  )
  const canChange = computed(() => accountId() !== null && !options.readOnly())

  function replace(scene: number, record: ChestRecord) {
    const list = scenes.value.get(scene)
    if (!list) return
    const next = new Map(scenes.value)
    next.set(
      scene,
      list.map((r) => (r.group === record.group && r.config === record.config ? record : r)),
    )
    scenes.value = next
  }
  const held = (scene: number, record: ChestRecord) =>
    scenes.value.get(scene)?.find((r) => r.group === record.group && r.config === record.config)

  /** Opens a stored chest by hand (`opened`), or brings it back to not opened. */
  async function setOpened(scene: number, record: ChestRecord, opened: boolean) {
    const id = accountId()
    if (id === null || !canChange.value) return
    const changed = handChest(record, opened, Math.floor(Date.now() / 1000))
    if (!changed) return
    replace(scene, changed)
    const readsBefore = reads
    try {
      await api.updateMapChest(id, { scene, group: record.group, config: record.config, opened })
    } catch (error) {
      feedback.error(t('map.chestNotSaved'), error)
      // The store moved under it (a chest it no longer has, a newer format), or a newer
      // read or change replaced it meanwhile: read it again, never the old record over it.
      const moved =
        error instanceof ApiRequestError &&
        ['chest_unknown', 'chests_format', 'chests_busy'].includes(error.code)
      const action = afterFailedChange({
        moved,
        readSince: reads !== readsBefore,
        held: held(scene, record),
        shown: changed,
      })
      if (action === 'restore') replace(scene, record)
      else if (accountId() === id) void load(id)
    }
  }

  return { scenes, hasData, loaded, canChange, setOpened }
}

let dropItemsLoading: Promise<Map<number, DropItem>> | null = null

/**
 * Item id → GOOD key for "You got" (data/map-chests.ts `dropItems`): the
 * material index and the weapons' catalog, loaded once, when a card first
 * has drops. A failure resolves an empty table (every drop a plain count)
 * and the next card tries again.
 */
export function loadDropItems(): Promise<Map<number, DropItem>> {
  dropItemsLoading ??= Promise.all([
    import('@gdt/game-data/data/materials.json').then((m) => m.default ?? m),
    import('@gdt/game-data/icons'),
    import('@gdt/game-data/catalog'),
  ]).then(
    ([file, icons, catalog]) => {
      const { materials } = file as unknown as {
        materials: Record<string, Parameters<typeof icons.entryId>[0]>
      }
      return dropItems(
        Object.entries(materials).map(([key, entry]) => [key, icons.entryId(entry)]),
        catalog.WEAPON_KEYS.flatMap((key) => {
          const id = catalog.weaponInfo(key)?.id
          return id ? [[key, id] as [string, number]] : []
        }),
      )
    },
    () => {
      dropItemsLoading = null
      return new Map<number, DropItem>()
    },
  )
  return dropItemsLoading
}
