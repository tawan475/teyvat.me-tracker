<script setup lang="ts">
import { computed, nextTick, onMounted, ref, useTemplateRef, watch } from 'vue'
import { Funnel, Import, Search, X } from 'lucide-vue-next'
import FilterChip from '@/components/ui/FilterChip.vue'
import UiButton from '@/components/ui/UiButton.vue'
import UiIconButton from '@/components/ui/UiIconButton.vue'
import UiSpinner from '@/components/ui/UiSpinner.vue'
import UiSegmented from '@/components/ui/UiSegmented.vue'
import {
  bulkDirection,
  markBatch,
  type BulkBlock,
  type BulkMark,
  type BulkUnmarkBlock,
} from '@/data/map-chests'
import { mapMarkUrl } from '@/data/map-host'
import { foldText, MAP_MARKS } from '@/data/map-model'
import { groupFound, type HideFoundBlock, type MenuGroup } from '@/data/map-page'
import { pipRows } from '@/data/map-pins'
import type { PointKind } from '@/data/map-types'
import { formatNumber } from '@/lib/format'
import { t } from '@/i18n'
import { locale } from '@/i18n/locale'

/**
 * The rail's flyout (design G2), also the phone sheet's body (H-phone):
 * one kind group's tiles in two columns (the game's mark, name, count),
 * "All", Hide found, Track left and the group's found count, and under them the
 * import of a player's own HoYoLAB marks (`importable`); or, for Search, the search
 * field and its results. `closable` adds the × (the desktop flyout).
 * Counts are the page's, taken over the points it passes (the region
 * filter narrows them there). While a filter is on, `only` names it on an
 * "Only in …" line with × (`clear`), design R1.
 *
 * A marker group (map-p2, `markerGroup`) shows its kinds the same way, as
 * pin-coloured discs (G2's `.g-ico`), the most numerous first, with the
 * search box over the tiles of a big group, and the chests' tier legend
 * under them. While markers can't load, a quiet line offers Try again.
 * Search lists kinds (`kindResults`) before places; picking one emits `kind-pick`.
 */
export interface SearchResult {
  id: number
  kind: PointKind
  name: string
  /** Where it is ("Starfell Valley · Mondstadt", or another map's name). */
  place: string
}

/** A marker kind as a tile, a legend row or a search result: its look and name. */
export interface MarkerTile {
  id: number
  name: string
  /** The icon's URL; '' for the plain dot. */
  icon: string
  /** The pin head's colour (map-pins.ts `pinFill`). */
  fill: string
  round: boolean
  tier?: number
}

/** A marker group's flyout: its key, its tiles (null while its file loads), whether it gets the search box. */
export interface MarkerFlyout {
  id: string
  /** `found`: how many of the kind are marked found, once any of the group's are (else absent). */
  rows: readonly (MarkerTile & { total: number; on: boolean; found?: number })[] | null
  search: boolean
  /** Its tiered kinds, by tier: the legend line. */
  tiers: readonly MarkerTile[]
  /** Marked found / total over the group (the foot), once any of its markers is marked. */
  found?: { have: number; total: number } | null
}

/** A kind the search found: its look, name and group's word. */
export interface KindResult extends MarkerTile {
  group: string
}

const props = defineProps<{
  /** The group shown; null shows the search. */
  group: MenuGroup | null
  kinds: readonly PointKind[]
  kindName: (kind: PointKind) => string
  hideFound: boolean
  /** Track left on in this group (T18): what is left shows at every zoom, ringed, with edge pins. */
  track?: boolean
  /** What stops Hide found and Track left (its hint names it); null when the account's progress is known. */
  block: HideFoundBlock | null
  results: readonly SearchResult[]
  /** Results beyond those listed. */
  more: number
  closable?: boolean
  /** The region filter's names (the first few) and how many more; null without a filter. */
  only?: { names: readonly string[]; more: number } | null
  /** A marker group to show in place of `group`. */
  markerGroup?: MarkerFlyout | null
  /** Marker kinds the search found (listed before the places). */
  kindResults?: readonly KindResult[]
  /** Kinds found beyond those listed. */
  kindMore?: number
  /** Markers could not load: the quiet Try again line. */
  failed?: boolean
  /** The open marker group's bulk mark; null hides its button (read only, or no group). */
  bulk?: BulkMark | null
  /** The map's marks can be changed here, so HoYoLAB's can be imported. */
  importable?: boolean
}>()
const query = defineModel<string>('query', { default: '' })
const emit = defineEmits<{
  kind: [kind: PointKind]
  all: [kinds: PointKind[]]
  /** Every kind of the group off (the same button once all are on). */
  none: [kinds: PointKind[]]
  hide: []
  /** Track left on or off in this group. */
  track: []
  pick: [id: number]
  close: []
  clear: []
  marker: [id: number]
  'marker-all': [ids: number[]]
  'marker-none': [ids: number[]]
  'kind-pick': [id: number]
  retry: []
  /** The confirm box's "import from HoYoLAB's map" line. */
  import: []
}>()

const markOf = (kind: PointKind) => mapMarkUrl(MAP_MARKS[kind].sprite)
const found = computed(() =>
  props.markerGroup
    ? (props.markerGroup.found ?? null)
    : props.group
      ? groupFound(props.group)
      : null,
)
const allOn = computed(() =>
  props.markerGroup
    ? !!props.markerGroup.rows?.every((row) => row.on)
    : !!props.group?.kinds.every((row) => props.kinds.includes(row.kind)),
)
/** The search box over a big marker group's tiles: its own text, cleared with the group. */
const tileQuery = ref('')
watch(
  () => props.markerGroup?.id,
  () => (tileQuery.value = ''),
)
const tiles = computed(() => {
  const rows = props.markerGroup?.rows ?? []
  const q = foldText(tileQuery.value)
  return q ? rows.filter((row) => foldText(row.name).includes(q)) : rows
})
const listed = computed(() => (props.kindResults?.length ?? 0) + props.results.length)
const field = useTemplateRef<HTMLInputElement>('field')
const onlyText = computed(() => {
  if (!props.only) return ''
  const names = props.only.names.join(t('map.listSeparator'))
  const line = t('map.onlyIn', { names })
  return props.only.more ? `${line} ${t('map.onlyInMore', { n: props.only.more })}` : line
})

/** All on; pressed again once everything is on, all off. */
function all() {
  const off = allOn.value
  if (props.markerGroup?.rows) {
    const ids = props.markerGroup.rows.map((row) => row.id)
    if (off) emit('marker-none', ids)
    else emit('marker-all', ids)
    return
  }
  if (props.group) {
    const kinds = props.group.kinds.map((row) => row.kind)
    if (off) emit('none', kinds)
    else emit('all', kinds)
  }
}

// ---- bulk mark (M-A): the confirm box inside the flyout, then Undo until it closes ----------

/** `confirm`: asked; `done`: marked, Undo offered for that batch. */
const bulkState = ref<'closed' | 'confirm' | 'done'>('closed')
/** The box's choice (T26): mark found, or mark not found. */
const bulkDir = ref<'mark' | 'unmark'>('mark')
/** The direction the batch Undo offers was written in. */
const doneDir = ref<'mark' | 'unmark'>('mark')
const bulkBusy = ref(false)
const bulkFailed = ref(false)
const bulkProgress = ref<{ done: number; total: number } | null>(null)
let bulkBatch: readonly number[] = []
const bulkDone = ref(0)
watch(
  () => props.markerGroup?.id,
  () => {
    bulkState.value = 'closed'
    bulkFailed.value = false
    bulkBatch = []
  },
)
/** The chosen direction's side of the bulk mark. */
const sideOf = (bulk: BulkMark, dir: 'mark' | 'unmark') => (dir === 'unmark' ? bulk.unmark : bulk)
const bulkSide = computed(() => (props.bulk ? sideOf(props.bulk, bulkDir.value) : null))
/** Off only when neither direction has anything to do. */
const bulkOff = computed(() => !!props.bulk && bulkDirection(props.bulk) === null)
function toggleBulk() {
  if (bulkState.value === 'confirm') {
    bulkState.value = 'closed'
  } else {
    // Opens on "not found" when everything shown is marked already.
    bulkDir.value = (props.bulk && bulkDirection(props.bulk)) ?? 'mark'
    bulkState.value = 'confirm'
  }
  bulkFailed.value = false
}
const onProgress = (done: number, total: number) => (bulkProgress.value = { done, total })
async function confirmBulk() {
  if (!props.bulk || bulkBusy.value) return
  bulkBusy.value = true
  bulkFailed.value = false
  bulkProgress.value = null
  const dir = bulkDir.value
  const side = sideOf(props.bulk, dir)
  try {
    // The batch is kept before it is sent: Undo takes back exactly it, even after a failure.
    const { batch, ok } = await markBatch(
      side.pick,
      (batch) => {
        bulkBatch = batch
        bulkDone.value = batch.length
        doneDir.value = dir
      },
      (batch) => side.run(batch, onProgress),
    )
    if (batch.length) bulkState.value = 'done'
    bulkFailed.value = !ok
  } finally {
    bulkBusy.value = false
    bulkProgress.value = null
  }
}
async function undoBulk() {
  if (!props.bulk || bulkBusy.value) return
  bulkBusy.value = true
  bulkFailed.value = false
  try {
    if (await sideOf(props.bulk, doneDir.value).undo(bulkBatch, onProgress)) {
      bulkState.value = 'closed'
      bulkBatch = []
    } else {
      bulkFailed.value = true
    }
  } finally {
    bulkBusy.value = false
    bulkProgress.value = null
  }
}
/** The confirm's small text: the filter it keeps to, then (marking) what Capture does with chests. */
const bulkScope = computed(() => {
  const only = props.only
  const scope = only?.names.length
    ? t('map.bulk.scopeIn', {
        names:
          only.names.join(t('map.listSeparator')) +
          (only.more ? ` ${t('map.onlyInMore', { n: only.more })}` : ''),
      })
    : t('map.bulk.scope')
  return props.bulk?.capture && bulkDir.value === 'mark'
    ? `${scope} ${t('map.bulk.capture')}`
    : scope
})
/** The group's word mid-sentence: lower case, but in German (its nouns keep their capital). */
const bulkWord = computed(() => {
  const id = props.markerGroup?.id
  if (!id) return ''
  const word = t(`map.group.${id}`)
  return locale.value === 'de' ? word : word.toLocaleLowerCase(locale.value)
})
const showBulk = computed(() => !!props.bulk && !!props.markerGroup?.rows)
/** Found / Not found (Opened / Not opened for chests): the box's choice. */
const bulkChoices = computed(() => {
  const chests = !!props.bulk?.chests
  return [
    { value: 'mark' as const, label: t(chests ? 'map.markState.opened' : 'map.markState.found') },
    {
      value: 'unmark' as const,
      label: t(chests ? 'map.markState.notOpened' : 'map.markState.notFound'),
    },
  ]
})
/** The box's words for the chosen direction. */
const bulkWords = computed(() => {
  const chests = !!props.bulk?.chests
  if (bulkDir.value === 'unmark') {
    return {
      title: chests ? 'map.bulk.titleNotOpened' : 'map.bulk.titleNotFound',
      confirm: chests ? 'map.bulk.markNotOpened' : 'map.bulk.markNotFound',
      skipped: 'map.bulk.skippedOpened',
    }
  }
  return {
    title: chests ? 'map.bulk.titleOpened' : 'map.bulk.titleFound',
    confirm: chests ? 'map.markOpened' : 'map.markFound',
    skipped: 'map.bulk.skipped',
  }
})
const doneWord = computed(() => {
  const chests = !!props.bulk?.chests
  if (doneDir.value === 'unmark') return chests ? 'map.bulk.doneNotOpened' : 'map.bulk.doneNotFound'
  return chests ? 'map.bulk.doneOpened' : 'map.bulk.doneFound'
})
/** Why a direction is off, in words (the button's `title`); undefined when it can mark. */
const BLOCK_WORDS: Record<BulkBlock | BulkUnmarkBlock, string> = {
  loading: 'map.bulk.loading',
  off: 'map.bulk.off',
  marked: 'map.bulk.none',
  closed: 'map.bulk.closed',
  unmarked: 'map.bulk.noneFound',
  opened: 'map.bulk.allOpened',
}
const blockText = (block: BulkBlock | BulkUnmarkBlock | null | undefined) =>
  block ? t(BLOCK_WORDS[block]) : undefined
/** The flyout button's title: only when it is off (neither direction has anything). */
const bulkBlockText = computed(() => (bulkOff.value ? blockText(props.bulk?.block) : undefined))
const sideBlockText = computed(() => blockText(bulkSide.value?.block))
const progressText = (p: { done: number; total: number }) =>
  t('map.bulk.progress', { done: formatNumber(p.done), total: formatNumber(p.total) })

/** Search takes the focus when it opens (the rail's Search button). */
async function focusField() {
  if (props.group || props.markerGroup) return
  await nextTick()
  field.value?.focus()
}
onMounted(focusField)
watch(() => !props.group && !props.markerGroup, focusField)
</script>

<template>
  <div class="flex min-h-0 flex-col gap-2.5">
    <div v-if="group || markerGroup || closable" class="flex items-center gap-2">
      <h2 class="min-w-0 flex-1 truncate text-base font-semibold">
        {{
          markerGroup
            ? $t(`map.group.${markerGroup.id}`)
            : group
              ? $t(`map.groups.${group.id}`)
              : $t('map.search')
        }}
      </h2>
      <UiButton
        v-if="group || markerGroup?.rows"
        variant="ghost"
        size="sm"
        :title="$t(allOn ? 'map.deselectAllTitle' : 'map.allTitle')"
        @click="all"
      >
        {{ $t(allOn ? 'map.deselectAll' : 'map.all') }}
      </UiButton>
      <UiIconButton v-if="closable" :label="$t('common.close')" @click="$emit('close')">
        <X class="size-4" aria-hidden="true" />
      </UiIconButton>
    </div>

    <p v-if="only" class="flex min-w-0 items-center gap-2 text-sm">
      <Funnel class="size-4 shrink-0 text-text-muted" aria-hidden="true" />
      <span class="min-w-0 flex-1 truncate" :title="onlyText">{{ onlyText }}</span>
      <UiIconButton :label="$t('map.clearFilter')" @click="$emit('clear')">
        <X class="size-4" aria-hidden="true" />
      </UiIconButton>
    </p>

    <template v-if="!group && !markerGroup">
      <label class="relative block">
        <span class="sr-only">{{ $t('map.search') }}</span>
        <Search
          class="pointer-events-none absolute top-1/2 left-3 size-4 -translate-y-1/2 text-text-muted"
          aria-hidden="true"
        />
        <input
          ref="field"
          v-model="query"
          type="search"
          class="min-h-10 w-full rounded-md border border-border-strong bg-surface-raised pr-3 pl-9 text-sm text-text-primary shadow-sm placeholder:text-text-muted focus:border-accent focus:ring-2 focus:ring-accent/20 focus:outline-none"
          :placeholder="$t('map.searchPlaceholder')"
          enterkeyhint="search"
        />
      </label>
      <template v-if="query.trim()">
        <p v-if="!listed" class="px-1 text-sm text-text-muted">{{ $t('map.noResults') }}</p>
        <ul
          v-else
          class="-mx-1 flex min-h-0 flex-col gap-0.5 overflow-y-auto"
          :aria-label="$t('map.results')"
        >
          <li v-for="r in kindResults ?? []" :key="`k${r.id}`">
            <button
              type="button"
              class="flex min-h-11 w-full min-w-0 items-center gap-2.5 rounded-md px-1.5 py-1 text-left hover:bg-surface-overlay"
              :title="r.name"
              @click="$emit('kind-pick', r.id)"
            >
              <span class="disc" :style="{ background: r.fill }">
                <img
                  v-if="r.icon"
                  :src="r.icon"
                  alt=""
                  :class="r.round ? 'portrait' : 'art'"
                  data-skeleton="off"
                />
                <span v-else class="dot" />
              </span>
              <span class="flex min-w-0 flex-col">
                <span class="truncate text-sm font-medium text-text-primary">{{ r.name }}</span>
                <span class="truncate text-xs text-text-muted">{{ r.group }}</span>
              </span>
            </button>
          </li>
          <li v-if="(kindMore ?? 0) > 0" class="px-1.5 py-1 text-xs text-text-muted">
            {{ $t('map.moreResults', { n: formatNumber(kindMore ?? 0) }) }}
          </li>
          <li v-for="r in results" :key="r.id">
            <button
              type="button"
              class="flex min-h-11 w-full min-w-0 items-center gap-2.5 rounded-md px-1.5 py-1 text-left hover:bg-surface-overlay"
              @click="$emit('pick', r.id)"
            >
              <img
                :src="markOf(r.kind)"
                alt=""
                class="size-7 shrink-0 object-contain"
                data-skeleton="off"
              />
              <span class="flex min-w-0 flex-col">
                <span class="truncate text-sm font-medium text-text-primary">{{ r.name }}</span>
                <span v-if="r.place" class="truncate text-xs text-text-muted">{{ r.place }}</span>
              </span>
            </button>
          </li>
          <li v-if="more > 0" class="px-1.5 py-1 text-xs text-text-muted">
            {{ $t('map.moreResults', { n: formatNumber(more) }) }}
          </li>
        </ul>
      </template>
    </template>

    <template v-else-if="markerGroup">
      <div v-if="!markerGroup.rows" class="flex min-h-11 items-center justify-center">
        <UiSpinner v-if="!failed" class="size-5 text-text-muted" />
      </div>
      <template v-else>
        <label v-if="markerGroup.search" class="relative block">
          <span class="sr-only">{{ $t('map.searchKinds') }}</span>
          <Search
            class="pointer-events-none absolute top-1/2 left-3 size-4 -translate-y-1/2 text-text-muted"
            aria-hidden="true"
          />
          <input
            v-model="tileQuery"
            type="search"
            class="min-h-10 w-full rounded-md border border-border-strong bg-surface-raised pr-3 pl-9 text-sm text-text-primary shadow-sm placeholder:text-text-muted focus:border-accent focus:ring-2 focus:ring-accent/20 focus:outline-none"
            :placeholder="$t('map.searchKinds')"
            enterkeyhint="search"
          />
        </label>
        <p v-if="!tiles.length" class="px-1 text-sm text-text-muted">{{ $t('map.noResults') }}</p>
        <div v-else class="grid grid-cols-2 gap-1">
          <button
            v-for="row in tiles"
            :key="row.id"
            type="button"
            class="tile"
            :aria-pressed="row.on"
            :title="`${row.name}: ${$t('map.totalTitle', { n: formatNumber(row.total) })}`"
            @click="$emit('marker', row.id)"
          >
            <!-- The pin's own head (G2 .g-ico): its fill, the icon or the plain dot. -->
            <span class="disc" :style="{ background: row.fill }">
              <img
                v-if="row.icon"
                :src="row.icon"
                alt=""
                class="transition-[opacity,filter]"
                :class="[row.round ? 'portrait' : 'art', row.on ? '' : 'opacity-50 grayscale']"
                data-skeleton="off"
              />
              <span v-else class="dot" />
            </span>
            <span class="flex min-w-0 flex-1 flex-col">
              <span class="truncate text-[0.78rem] leading-[1.2]">{{ row.name }}</span>
              <span class="tabular text-xs text-text-muted">
                <template v-if="row.found === undefined">{{ formatNumber(row.total) }}</template>
                <template v-else
                  >{{ formatNumber(row.found) }}/{{ formatNumber(row.total) }}</template
                >
              </span>
            </span>
          </button>
        </div>
        <!-- The chests' tiers (E): the pin's colour and its dots, so tier is never colour alone. -->
        <div
          v-if="markerGroup.tiers.length"
          class="flex flex-wrap gap-x-3 gap-y-1 text-xs text-text-secondary"
          role="list"
          :aria-label="$t('map.tiers')"
        >
          <span
            v-for="tier in markerGroup.tiers"
            :key="tier.id"
            role="listitem"
            class="flex min-w-0 items-center gap-1"
            :title="`${tier.name} · ${$t('map.tierTitle', { n: tier.tier })}`"
          >
            <span class="legend-disc" :style="{ background: tier.fill }" aria-hidden="true" />
            <span class="truncate">{{ tier.name }}</span>
            <span class="flex flex-col items-center gap-px" aria-hidden="true">
              <span v-for="(n, r) in pipRows(tier.tier)" :key="r" class="flex gap-px">
                <span v-for="j in n" :key="j" class="size-[3px] rounded-full bg-current" />
              </span>
            </span>
          </span>
        </div>
      </template>
    </template>

    <template v-else-if="group">
      <div class="grid grid-cols-2 gap-1">
        <button
          v-for="row in group.kinds"
          :key="row.kind"
          type="button"
          class="tile"
          :aria-pressed="kinds.includes(row.kind)"
          :title="
            row.unlocked === null
              ? `${kindName(row.kind)}: ${$t('map.totalTitle', { n: formatNumber(row.total) })}`
              : `${kindName(row.kind)}: ${$t('map.unlockedTitle', {
                  have: formatNumber(row.unlocked),
                  total: formatNumber(row.total),
                })}`
          "
          @click="$emit('kind', row.kind)"
        >
          <!-- The pin's own colour: phase 1's marks carry it in the sprite (later kinds may fill the disc). -->
          <span class="ico">
            <img
              :src="markOf(row.kind)"
              alt=""
              class="size-full object-contain transition-[opacity,filter]"
              :class="kinds.includes(row.kind) ? '' : 'opacity-50 grayscale'"
              data-skeleton="off"
            />
          </span>
          <!-- Name over count: the count under it leaves long names their width. -->
          <span class="flex min-w-0 flex-1 flex-col">
            <span class="name">{{ kindName(row.kind) }}</span>
            <span class="tabular text-xs text-text-muted">
              <template v-if="row.unlocked === null">{{ formatNumber(row.total) }}</template>
              <template v-else
                >{{ formatNumber(row.unlocked) }}/{{ formatNumber(row.total) }}</template
              >
            </span>
          </span>
        </button>
      </div>
    </template>

    <p v-if="failed" class="text-sm text-text-muted">
      {{ $t('map.markersFailed') }}
      <button
        type="button"
        class="font-medium text-accent-text underline underline-offset-2"
        @click="$emit('retry')"
      >
        {{ $t('map.tryAgain') }}
      </button>
    </p>

    <!-- M-A's confirm, inside the flyout over its foot; then the batch's Undo until the flyout closes. -->
    <div
      v-if="bulk && markerGroup && bulkState !== 'closed'"
      class="grid gap-2 rounded-xl border border-border-default bg-surface-overlay px-3 py-2.5 text-sm"
      role="group"
      :aria-label="$t('map.bulk.button')"
    >
      <template v-if="bulkState === 'done'">
        <span>
          {{ $t(doneWord, { n: formatNumber(bulkDone) }) }}
        </span>
        <p v-if="bulkFailed" class="text-xs text-danger-text">{{ $t('map.marksNotSaved') }}</p>
        <div class="flex gap-2">
          <UiButton size="sm" variant="ghost" :disabled="bulkBusy" @click="undoBulk">
            {{ bulkProgress ? progressText(bulkProgress) : $t('map.bulk.undo') }}
          </UiButton>
        </div>
      </template>
      <template v-else-if="bulkSide">
        <UiSegmented
          v-model="bulkDir"
          :options="bulkChoices"
          :label="$t('map.bulk.direction')"
          fill
        />
        <span class="font-semibold">
          {{ $t(bulkWords.title, { n: formatNumber(bulkSide.count), group: bulkWord }) }}
        </span>
        <span class="text-xs text-text-secondary">{{ bulkScope }}</span>
        <span v-if="bulkSide.skipped" class="text-xs text-text-secondary">
          {{ $t(bulkWords.skipped, { n: formatNumber(bulkSide.skipped) }) }}
        </span>
        <p v-if="bulkFailed" class="text-xs text-danger-text">{{ $t('map.marksNotSaved') }}</p>
        <div class="flex gap-2">
          <UiButton
            size="sm"
            variant="primary"
            :disabled="bulkBusy || !!bulkSide.block"
            :title="sideBlockText"
            @click="confirmBulk"
          >
            {{ bulkProgress ? progressText(bulkProgress) : $t(bulkWords.confirm) }}
          </UiButton>
          <UiButton size="sm" variant="ghost" :disabled="bulkBusy" @click="bulkState = 'closed'">
            {{ $t('map.bulk.cancel') }}
          </UiButton>
        </div>
      </template>
    </div>

    <div class="flex flex-wrap items-center gap-2 border-t border-border-subtle pt-2.5">
      <FilterChip
        :pressed="hideFound"
        :disabled="!!block"
        :title="
          block
            ? $t(`map.hideFoundNone.${block}`)
            : markerGroup
              ? $t('map.hideFoundMarkTitle')
              : $t('map.hideFoundTitle')
        "
        @toggle="$emit('hide')"
      >
        {{ $t('map.hideFound') }}
      </FilterChip>
      <FilterChip
        v-if="group || markerGroup"
        :pressed="!!track"
        :disabled="!!block"
        :title="block ? $t(`map.hideFoundNone.${block}`) : $t('map.trackTitle')"
        @toggle="$emit('track')"
      >
        {{ $t('map.track') }}
      </FilterChip>
      <!-- M-A: the bulk mark's button takes the count's place (the tiles keep found/total). -->
      <span v-if="found && !showBulk" class="tabular ml-auto text-xs text-text-muted">
        {{
          $t('map.groupFound', { have: formatNumber(found.have), total: formatNumber(found.total) })
        }}
      </span>
      <UiButton
        v-if="showBulk && bulk"
        size="sm"
        variant="secondary"
        class="ml-auto"
        :disabled="bulkOff && bulkState === 'closed'"
        :title="bulkBlockText"
        :aria-expanded="bulkState === 'confirm'"
        @click="toggleBulk"
      >
        {{ $t('map.bulk.button') }}
      </UiButton>
      <!-- In words in every category (the user's pick): nothing has to be switched on first. -->
      <UiButton
        v-if="importable && (group || markerGroup)"
        variant="secondary"
        class="w-full"
        aria-haspopup="dialog"
        @click="emit('import')"
      >
        <Import class="size-4 shrink-0" aria-hidden="true" />
        {{ $t('map.import.title') }}
      </UiButton>
    </div>
  </div>
</template>

<style scoped>
.tile {
  display: flex;
  min-width: 0;
  min-height: 2.75rem;
  align-items: center;
  gap: 0.4rem;
  padding: 0.25rem 0.5rem 0.25rem 0.25rem;
  border-radius: 0.55rem;
  border: 1px solid var(--color-border-default);
  background: var(--color-surface-raised);
  text-align: left;
}
.tile:hover {
  background: var(--color-surface-overlay);
}
.tile[aria-pressed='true'] {
  background: var(--color-surface-overlay);
  border-color: var(--color-accent-text);
  box-shadow: inset 0 0 0 1px var(--color-accent-text);
}
.tile:focus-visible {
  outline: 2px solid var(--color-focus-ring);
  outline-offset: 1px;
}
.ico {
  display: flex;
  width: 1.875rem;
  height: 1.875rem;
  flex-shrink: 0;
  align-items: center;
  justify-content: center;
}
/* A marker kind's pin head (G2 .g-ico): its fill, a light ring, the icon inside. */
.disc {
  display: flex;
  width: 1.875rem;
  height: 1.875rem;
  flex-shrink: 0;
  align-items: center;
  justify-content: center;
  overflow: hidden;
  border-radius: 9999px;
  box-shadow: 0 0 0 1.5px #f8fafc;
}
.disc .art {
  width: 1.375rem;
  height: 1.375rem;
  object-fit: contain;
}
.disc .portrait {
  width: 100%;
  height: 100%;
  object-fit: cover;
  object-position: top;
}
.disc .dot {
  width: 6px;
  height: 6px;
  border-radius: 9999px;
  background: #f8fafc;
}
.legend-disc {
  width: 12px;
  height: 12px;
  flex-shrink: 0;
  border-radius: 9999px;
  box-shadow:
    0 0 0 1.5px #f8fafc,
    0 0 0 2.5px var(--color-border-strong);
}
/* A kind's name is the game's: long in some languages, so it wraps to two lines. */
.name {
  min-width: 0;
  font-size: 0.78rem;
  line-height: 1.2;
  overflow-wrap: break-word;
}
</style>
