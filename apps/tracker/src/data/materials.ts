/**
 * Material history for an account, built once per data version.
 *
 * Only the materials sections of every snapshot are fetched (~1 KB per
 * snapshot once deltas kick in), then walked into per-key change points (see
 * materials-history.ts). The walk is cheap enough for the main thread:
 * measured at 8 ms for 151 snapshots and 22 ms for 1,208, so no worker.
 */

import {
  decodeCharacters,
  decodeTasks,
  type GoodCharacter,
  type KeyRef,
  type SnapshotResponse,
  type TasksSection,
} from '@gdt/shared'
import { sharesSection } from '@gdt/shared/off'
import {
  accountCacheKey,
  loadBundle,
  loadLatestInventory,
  loadLive,
  loadMaterialsDictionary,
  loadSnapshots,
  type AccountRef,
} from './account-data'
import { PACK_SIZE } from './bundle-packs'
import { historyOfCaptures, withLiveMaterials, type MaterialsHistory } from './materials-history'
import { weeklyClaimCount, type WeekCaptures } from './weekly-claims'

export * from './materials-history'

const cache = new Map<string, Promise<MaterialsHistory>>()
const MAX_ENTRIES = 4

export function loadMaterialsHistory(account: AccountRef): Promise<MaterialsHistory> {
  const key = accountCacheKey(account)
  let entry = cache.get(key)
  if (!entry) {
    entry = (async () => {
      const [bundle, dictionary, list] = await Promise.all([
        loadBundle(account, { sections: ['materials'] }),
        loadMaterialsDictionary(),
        loadSnapshots(account),
      ])
      // Which captures shared the bag, and which counts are shared now, by
      // each capture's gi_off (issue 12): historyOfCaptures.
      return historyOfCaptures(bundle.snapshots, bundle.texts, dictionary, list)
    })()
    entry.catch(() => cache.delete(key))
    cache.set(key, entry)
    while (cache.size > MAX_ENTRIES) cache.delete(cache.keys().next().value!)
  }
  return entry
}

/**
 * The captures confirmed since `since` (epoch ms) and the one before them,
 * oldest first, with the live journal's as the last: what `claimedBosses`
 * reads. Only those captures' sections are fetched (a week is a few of them;
 * past a pack's size the whole history is, which is kept in packs). Null
 * when nothing can have been claimed in them.
 */
export async function loadWeekCaptures(
  account: AccountRef & { latest: { id: number } | null },
  since: number,
): Promise<WeekCaptures | null> {
  const all = await loadSnapshots(account)
  const confirmed = (s: SnapshotResponse) => Math.max(s.lastSeenAt, s.takenAt)
  const before = all.filter((s) => confirmed(s) < since).sort((a, b) => b.takenAt - a.takenAt)
  const now = all.filter((s) => confirmed(s) >= since)
  const list = [...now, ...before.slice(0, 1)]
  if (now.length === 0 || (list.length === 1 && !account.liveSync)) return null
  const ids = list.map((s) => s.id).sort((a, b) => a - b)
  const [bundle, dictionary, live] = await Promise.all([
    loadBundle(account, {
      ...(ids.length <= PACK_SIZE ? { ids } : {}),
      sections: ['materials', 'characters', 'tasks'],
    }),
    loadMaterialsDictionary(),
    loadLive(account).catch(() => null),
  ])
  const wanted = new Set(ids)
  const stored = new Map(bundle.snapshots.filter((s) => wanted.has(s.id)).map((s) => [s.id, s]))
  const history = withLiveMaterials(
    historyOfCaptures([...stored.values()], bundle.texts, dictionary, list),
    live,
  )
  const byId = new Map(list.map((s) => [s.id, s]))
  const read = <T>(key: string | null | undefined): T | undefined => {
    const text = key ? bundle.texts.get(key) : undefined
    return text === undefined ? undefined : (JSON.parse(text) as T)
  }
  const roster = (characters: readonly GoodCharacter[]) =>
    new Map(characters.map((c) => [c.key, c.talent] as const))
  const rosters = new Map<string, ReturnType<typeof roster>>()
  const talentsOf = (id: number) => {
    const key = stored.get(id)?.characters
    if (!key || !sharesSection(byId.get(id)?.off, 'characters')) return null
    let held = rosters.get(key)
    if (!held) {
      held = roster(decodeCharacters(read<KeyRef[][]>(key) ?? []))
      rosters.set(key, held)
    }
    return held
  }
  // The live point (-1): the roster as the journal has it.
  const latest = history.ids.at(-1) === -1 ? await loadLatestInventory(account) : null
  const first = byId.get(history.ids[history.times.findIndex((at) => at >= since)] ?? -1)
  const counted =
    first?.capture?.reason === 'login'
      ? decodeTasks(read<TasksSection>(stored.get(first.id)?.tasks) ?? {}).weeklyBosses
      : undefined
  return {
    history,
    // The live point is confirmed when its last batch came.
    seen: history.ids.map((id, i) => {
      const s = byId.get(id)
      return s ? confirmed(s) : history.times[i]!
    }),
    talents: history.ids.map((id) =>
      id === -1 ? (latest ? roster(latest.good.characters) : null) : talentsOf(id),
    ),
    ...(counted ? { claimsAtLogin: weeklyClaimCount(counted).claims } : {}),
  }
}
