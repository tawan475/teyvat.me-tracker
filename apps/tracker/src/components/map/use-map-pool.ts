import type { MapPoolChestResponse } from '@gdt/shared/map-pool'
import type { PoolObjectRow } from '@gdt/shared/map-objects'
import { shallowRef, watch } from 'vue'
import { api } from '@/api'
import { chestCandidates, chestMatchOf, type ChestMatch } from '@/data/map-chests'
import type { MarkerGroup } from '@/data/map-markers'
import { poolPositions, poolScene, type PoolScene } from '@/data/map-pool'

/**
 * The chests' shared figures for the map's chest card ("From players";
 * data/map-pool.ts). A scene's list is asked for once, when the first chest
 * card of that scene opens (`want`; never at page load, never per pin), and
 * kept in memory; its chests are tied to the markers by position, over the
 * chests' and puzzles' files, in the decode worker like the account's own
 * chests. One chest's items are asked for once, when its card shows them.
 * The figures are public: signed out and in guest mode alike. A failed read
 * shows nothing (the card has no empty state) and is tried again on the
 * next card.
 */
const sameFiles = (a: readonly unknown[], b: readonly unknown[]) =>
  a.length === b.length && a.every((file, i) => file === b[i])

export function useMapPool(options: {
  scene: () => number | undefined
  files: () => readonly (MarkerGroup | undefined)[]
  /** The seed chest kinds' looks (map-chests.ts `chestKindLooks`). */
  looks?: () => ReadonlyMap<number, number>
}) {
  const scenes = shallowRef<ReadonlyMap<number, PoolScene>>(new Map())
  const asked = new Set<number>()

  /** The scene's list, asked for once (the first chest card of the scene). */
  function want(scene: number) {
    if (asked.has(scene)) return
    asked.add(scene)
    api.mapPool(scene).then(
      (answer) => {
        const next = new Map(scenes.value)
        next.set(scene, poolScene(answer.chests))
        scenes.value = next
      },
      () => asked.delete(scene),
    )
  }

  /** The shown scene's pool chests tied to markers (null until matched). */
  const match = shallowRef<{
    scene: number
    pool: PoolScene
    files: readonly (MarkerGroup | undefined)[]
    match: ChestMatch
  } | null>(null)
  let generation = 0
  watch(
    [
      () => {
        const scene = options.scene()
        return scene === undefined ? undefined : scenes.value.get(scene)
      },
      options.files,
    ],
    async ([pool, files]) => {
      const scene = options.scene()
      // Another marker file loaded (a kind turned on): the chests' and puzzles' files are
      // the same ones, so the match stands (like the account's chests' watcher).
      const held = match.value
      if (
        held &&
        pool &&
        held.scene === scene &&
        held.pool === pool &&
        sameFiles(held.files, files)
      ) {
        return
      }
      const mine = ++generation
      if (!pool || scene === undefined || !pool.rows.length) {
        match.value = null
        return
      }
      const { x, z, seen, look } = poolPositions(pool.rows)
      const { matchChestsOffThread } = await import('@/data/decode')
      const candidates = chestCandidates(files, options.looks?.())
      const columns = await matchChestsOffThread(x, z, candidates, seen, look)
      if (mine !== generation) return
      match.value = { scene, pool, files, match: chestMatchOf(columns) }
    },
  )

  const chests = shallowRef<ReadonlyMap<string, MapPoolChestResponse>>(new Map())
  const askedChests = new Set<string>()

  /** One chest's figures and items, asked for once. */
  function wantChest(scene: number, chest: string) {
    const id = `${scene}/${chest}`
    if (askedChests.has(id)) return
    askedChests.add(id)
    api.mapPoolChest(scene, chest).then(
      (answer) => {
        const next = new Map(chests.value)
        next.set(id, answer)
        chests.value = next
      },
      () => askedChests.delete(id),
    )
  }

  return { scenes, match, want, chests, wantChest }
}

/**
 * The world objects players' Capture saw (1.21.20; GET /api/map/objects/:scene,
 * public, cached an hour): by scene, each asked for once (`want`: the map
 * shows a group that could hold their pins, data/map-object-pins.ts). A
 * failed read is tried again on the next `want`.
 */
export function useMapPoolObjects() {
  const objects = shallowRef<ReadonlyMap<number, readonly PoolObjectRow[]>>(new Map())
  const asked = new Set<number>()

  function want(scene: number) {
    if (asked.has(scene)) return
    asked.add(scene)
    api.mapPoolObjects(scene).then(
      (answer) => {
        const next = new Map(objects.value)
        next.set(scene, Array.isArray(answer.objects) ? answer.objects : [])
        objects.value = next
      },
      () => asked.delete(scene),
    )
  }

  return { objects, want }
}
