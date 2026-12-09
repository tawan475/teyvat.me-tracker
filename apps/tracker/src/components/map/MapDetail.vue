<script setup lang="ts">
import { computed } from 'vue'
import {
  Circle,
  CircleCheck,
  CircleHelp,
  Flower2,
  Lock,
  LockOpen,
  Share2,
  SquareArrowOutUpRight,
  Sword,
  X,
} from 'lucide-vue-next'
import GameIcon from '@/components/ui/GameIcon.vue'
import UiBadge from '@/components/ui/UiBadge.vue'
import UiButton from '@/components/ui/UiButton.vue'
import UiIconButton from '@/components/ui/UiIconButton.vue'
import UiProgress from '@/components/ui/UiProgress.vue'
import { mapMarkUrl } from '@/data/map-host'
import { MAP_MARKS, type PointState } from '@/data/map-model'
import type { PointKind } from '@/data/map-types'
import { formatDateTime, formatNumber } from '@/lib/format'
import { t } from '@/i18n'

/** One item of a chest's "You got": its picture and name ('' and '' for an id game data does not know). */
export interface ChestDrop {
  id: number
  count: number
  name: string
  icon: string
  rarity?: number
  /** Artifact pieces, counted as one tile: drawn with the bag tab's icon. */
  glyph?: 'artifacts'
}

/** What the account's Capture said of a chest (T6): the card's rows. */
export interface ChestCapture {
  /** The capture that last saw it closed (ms); null: none did (the row is not shown). */
  seenAt: number | null
  /** The opening's own time (ms), while opened. */
  openedAt: number | null
  /** Empty: the drops are unknown (nothing is shown). */
  drops: readonly ChestDrop[]
}

/** One item of "What the N got": what it is, how much each got, how many got it. */
export interface PoolGot {
  id: number
  /** Weapons (-2) or artifacts (-1), counted as one item each: drawn with the bag tab's icon. */
  glyph?: 'weapons' | 'artifacts'
  /** '' when game data does not know the id. */
  name: string
  icon: string
  rarity?: number
  /** The amount one opening gave: the least and the most. */
  lo: number
  hi: number
  /** How many of the openers got it. */
  n: number
}

/** The chest's shared figures (T10, design S-B): from POOL_MIN_PLAYERS players up. */
export interface ChestPool {
  seen: number
  opened: number
  /** The chest answer's own openers: the N of "What the N got" and the M of "n of M". */
  openers: number
  /**
   * The items; null: not shown (fewer openers than the threshold), undefined:
   * on their way (the box keeps their space).
   */
  got: readonly PoolGot[] | null | undefined
}

/**
 * C's detail sidebar (design E): the point's mark large, its name, where it
 * is, whether the account unlocked it (a word and an icon, never colour
 * alone), Share (the share sheet, else the link copied) and Open on HoYoLAB. A side panel on desktop, a bottom
 * sheet over the map on phones (`sheet`). No tips yet (phase 4).
 *
 * A marker (map-p2) opens the same card: `marker` in place of `kind` gives
 * the kind's icon (a portrait as a circle, the plain dot when it has none)
 * and, on tiered chests, the tier dots under the place line; no state badge.
 * Its `foundMark` (T4, design E) adds the found badge ("Not opened" / "Opened",
 * "Not found" / "Found": a word and an icon, never colour alone) and the
 * Mark opened / Mark found button, which reads Opened / Found once pressed
 * and undoes on a second press (`mark` event); on a phone sheet signed out,
 * E's "Saved in this browser" line under it.
 *
 * A chest the account's Capture saw (T6, `capture`) adds E's rows: "Your
 * Capture saw it" with that capture's date, "Opened" with the opening's own
 * time, and "You got" (the drops as small item icons with counts, names in
 * `title`). `noShare`: a chest of the account's own (no public id) has no
 * Share.
 *
 * A chest enough players' Capture saw (T10, `pool`, design S-B) adds the
 * "From players" box: how many saw it and opened it, then what the openers
 * got, each item with the amount (one number, or the least–most) and a thin
 * bar with its "N of M" beside it (the text is the value, the bar only
 * repeats it).
 */
const props = defineProps<{
  kind?: PointKind
  marker?: { icon: string; fill: string; round: boolean; tier?: number }
  name: string
  place: string
  state?: PointState
  /** HoYoLAB's map at this spot, null when the map has no twin there. */
  hoyolab: string | null
  sheet?: boolean
  /** A marker's found mark: whether it is marked, whether it is a chest, whether it can be changed here, signed out. */
  foundMark?: { found: boolean; chest: boolean; canMark: boolean; savedHere: boolean } | null
  capture?: ChestCapture | null
  pool?: ChestPool | null
  noShare?: boolean
}>()
defineEmits<{ close: []; copy: [event: MouseEvent]; mark: [found: boolean] }>()

const mark = computed(() =>
  props.marker ? props.marker.icon : props.kind ? mapMarkUrl(MAP_MARKS[props.kind].sprite) : '',
)
/** The found mark's words: a chest is opened, anything else found. */
const markWords = computed(() => {
  const m = props.foundMark
  if (!m) return null
  return m.chest
    ? { state: m.found ? 'opened' : 'notOpened', press: 'markOpened' }
    : { state: m.found ? 'found' : 'notFound', press: 'markFound' }
})
const GLYPHS = { weapons: Sword, artifacts: Flower2 } as const
const shareText = (got: PoolGot) =>
  t('map.pool.share', {
    n: formatNumber(got.n),
    total: formatNumber(props.pool?.openers ?? got.n),
  })
const amount = (got: PoolGot) =>
  got.lo === got.hi ? formatNumber(got.lo) : `${formatNumber(got.lo)}–${formatNumber(got.hi)}`
const stateIcon = computed(() =>
  props.state ? { unlocked: LockOpen, locked: Lock, unknown: CircleHelp }[props.state] : null,
)
</script>

<template>
  <section
    :aria-label="$t('map.selected')"
    class="flex min-w-0 flex-col gap-3.5"
    :class="sheet ? 'p-4 pt-2.5' : 'p-5'"
  >
    <span
      v-if="sheet"
      aria-hidden="true"
      class="h-1 w-9 self-center rounded-full bg-border-strong"
    />
    <div class="flex min-w-0 items-start gap-3.5">
      <div
        class="grid shrink-0 place-items-center rounded-xl bg-surface-overlay"
        :class="sheet ? 'size-13' : 'size-16'"
      >
        <img
          v-if="mark"
          :src="mark"
          alt=""
          :class="[
            sheet ? 'size-10' : 'size-12',
            marker?.round ? 'rounded-full object-cover object-top' : 'object-contain',
          ]"
          data-skeleton="off"
        />
        <span
          v-else-if="marker"
          class="grid size-8 place-items-center rounded-full"
          :style="{ background: marker.fill, boxShadow: '0 0 0 1.5px #f8fafc' }"
          aria-hidden="true"
        >
          <span class="size-1.5 rounded-full bg-[#f8fafc]" />
        </span>
      </div>
      <div class="min-w-0 flex-1">
        <h2 class="text-lg font-semibold break-words sm:text-xl">{{ name }}</h2>
        <p v-if="place" class="text-sm break-words text-text-secondary">{{ place }}</p>
        <!-- A tiered chest's dots (E): the tier in dots and words, never colour alone. -->
        <p
          v-if="marker?.tier"
          class="mt-1.5 flex gap-[3px]"
          :title="$t('map.tierTitle', { n: marker.tier })"
        >
          <span
            v-for="n in marker.tier"
            :key="n"
            class="size-2 rounded-full bg-text-primary"
            aria-hidden="true"
          />
          <span class="sr-only">{{ $t('map.tierTitle', { n: marker.tier }) }}</span>
        </p>
      </div>
      <UiIconButton :label="$t('common.close')" class="-mt-1 -mr-1.5" @click="$emit('close')">
        <X class="size-5" aria-hidden="true" />
      </UiIconButton>
    </div>
    <div v-if="foundMark && markWords" class="flex flex-wrap gap-1.5">
      <UiBadge :tone="foundMark.found ? 'success' : 'neutral'">
        <span class="inline-flex items-center gap-1">
          <component
            :is="foundMark.found ? CircleCheck : Circle"
            class="size-3.5"
            aria-hidden="true"
          />
          {{ $t(`map.markState.${markWords.state}`) }}
        </span>
      </UiBadge>
    </div>
    <dl v-if="capture" class="grid gap-1.5 text-sm">
      <div v-if="capture.seenAt !== null" class="flex justify-between gap-2">
        <dt class="text-text-secondary">{{ $t('map.chest.seen') }}</dt>
        <dd class="tabular text-right font-semibold">{{ formatDateTime(capture.seenAt) }}</dd>
      </div>
      <div v-if="capture.openedAt !== null" class="flex justify-between gap-2">
        <dt class="text-text-secondary">{{ $t('map.markState.opened') }}</dt>
        <dd class="tabular text-right font-semibold">{{ formatDateTime(capture.openedAt) }}</dd>
      </div>
      <div v-if="capture.drops.length" class="flex flex-col gap-1.5">
        <dt class="text-text-secondary">{{ $t('map.chest.got') }}</dt>
        <dd class="flex flex-wrap gap-x-3 gap-y-1.5">
          <span
            v-for="drop in capture.drops"
            :key="drop.id"
            class="inline-flex items-center gap-1"
            :title="
              drop.name
                ? `${drop.name} ×${formatNumber(drop.count)}`
                : $t('map.chest.unknownItem', { id: drop.id })
            "
          >
            <span
              v-if="drop.glyph"
              class="inline-flex size-7 shrink-0 items-center justify-center rounded-lg bg-surface-sunken ring-1 ring-border-strong"
              aria-hidden="true"
            >
              <component :is="GLYPHS[drop.glyph]" class="size-4 text-text-secondary" />
            </span>
            <GameIcon
              v-else
              :src="drop.icon"
              :name="drop.name"
              :rarity="drop.rarity"
              size="xs"
              :class="
                drop.name
                  ? undefined
                  : 'bg-linear-to-br from-surface-overlay to-surface-sunken ring-1 ring-border-strong'
              "
            />
            <span class="tabular font-semibold">{{ formatNumber(drop.count) }}</span>
          </span>
        </dd>
      </div>
    </dl>
    <section
      v-if="pool"
      :aria-label="$t('map.pool.title')"
      class="grid gap-[9px] rounded-xl bg-surface-overlay p-[11px] text-sm"
    >
      <div class="flex items-baseline justify-between gap-2">
        <h3 class="font-semibold">{{ $t('map.pool.title') }}</h3>
        <span class="text-xs text-text-secondary">{{ $t('map.pool.source') }}</span>
      </div>
      <div class="grid grid-cols-2 gap-[9px]">
        <div class="grid">
          <b class="tabular text-xl leading-tight font-semibold">{{ formatNumber(pool.seen) }}</b>
          <span class="text-xs text-text-secondary">{{ $t('map.pool.saw') }}</span>
        </div>
        <div class="grid">
          <b class="tabular text-xl leading-tight font-semibold">{{ formatNumber(pool.opened) }}</b>
          <span class="text-xs text-text-secondary">{{ $t('map.pool.opened') }}</span>
        </div>
      </div>
      <template v-if="pool.got?.length">
        <div class="h-px bg-border-default" aria-hidden="true" />
        <span class="text-xs text-text-secondary">
          {{ $t('map.pool.got', { n: formatNumber(pool.openers) }) }}
        </span>
        <!-- Past 8 items the list scrolls inside the box. -->
        <div class="-mr-1 grid max-h-[26.5rem] gap-[9px] overflow-y-auto pr-1">
          <div
            v-for="got in pool.got"
            :key="got.id"
            class="grid grid-cols-[30px_minmax(0,1fr)_7rem] items-center gap-x-[9px] gap-y-0.5"
          >
            <!-- Weapons and artifacts counted as one each: the Materials bag's tab icons. -->
            <span
              v-if="got.glyph"
              class="inline-flex size-7 shrink-0 items-center justify-center rounded-lg bg-surface-sunken ring-1 ring-border-strong"
              aria-hidden="true"
            >
              <component :is="GLYPHS[got.glyph]" class="size-4 text-text-secondary" />
            </span>
            <!-- Like "You got": the item's icon, or the placeholder for an item game data lacks. -->
            <GameIcon
              v-else
              :src="got.icon"
              :name="got.name"
              :rarity="got.rarity"
              size="xs"
              :class="
                got.name
                  ? undefined
                  : 'bg-linear-to-br from-surface-overlay to-surface-sunken ring-1 ring-border-strong'
              "
            />
            <span class="truncate" :title="got.name || $t('map.chest.unknownItem', { id: got.id })">
              {{ got.name || $t('map.chest.unknownItem', { id: got.id }) }}
            </span>
            <span class="tabular text-right font-semibold whitespace-nowrap">{{
              amount(got)
            }}</span>
            <!-- Every bar the same length: the "n of M" sits in the fixed column on its right. -->
            <UiProgress
              :value="got.n"
              :max="pool.openers"
              :label="shareText(got)"
              class="col-start-2 h-1! bg-border-strong!"
            />
            <span class="tabular text-right text-xs whitespace-nowrap text-text-secondary">
              {{ shareText(got) }}
            </span>
          </div>
        </div>
      </template>
      <div v-else-if="pool.got === undefined" class="h-[11.5rem]" aria-hidden="true">
        <!-- One chest's items on their way: their space (about three rows) kept empty, so the
             card does not jump when they come. -->
      </div>
    </section>
    <div v-if="state && stateIcon" class="flex flex-wrap gap-1.5">
      <UiBadge
        :tone="state === 'unlocked' ? 'success' : 'neutral'"
        :title="$t(`map.stateTitle.${state}`)"
      >
        <span class="inline-flex items-center gap-1">
          <component :is="stateIcon" class="size-3.5" aria-hidden="true" />
          {{ $t(`map.state.${state}`) }}
        </span>
      </UiBadge>
    </div>
    <div class="flex flex-wrap gap-2">
      <UiButton
        v-if="foundMark?.canMark && markWords"
        size="sm"
        variant="secondary"
        :aria-pressed="foundMark.found"
        :title="foundMark.found ? $t('map.markUndo') : undefined"
        @click="$emit('mark', !foundMark.found)"
      >
        <CircleCheck v-if="foundMark.found" class="size-4" aria-hidden="true" />
        {{
          foundMark.found ? $t(`map.markState.${markWords.state}`) : $t(`map.${markWords.press}`)
        }}
      </UiButton>
      <UiButton v-if="!noShare" size="sm" variant="secondary" @click="$emit('copy', $event)">
        <Share2 class="size-4" aria-hidden="true" />
        {{ $t('share.export.share') }}
      </UiButton>
      <UiButton v-if="hoyolab" size="sm" variant="ghost" :href="hoyolab">
        <SquareArrowOutUpRight class="size-4" aria-hidden="true" />
        {{ $t('map.openHoyolab') }}
      </UiButton>
    </div>
    <p v-if="sheet && foundMark?.savedHere" class="text-sm text-text-secondary">
      {{ $t('map.savedHereCard') }}
    </p>
  </section>
</template>
