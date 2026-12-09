<script setup lang="ts">
import { computed, ref } from 'vue'
import {
  ChevronDown,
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
import {
  POOL_FOLD_KEY,
  foldOpen,
  foldStored,
  percentText,
  type AmountSegment,
  type PoolBox,
  type TypicalRow,
} from '@/data/map-pool'
import { ROUTE_SITE } from '@/data/map-routes'
import { readStorage, writeStorage } from '@/lib/storage'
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

/** This chest's shared figures (T10, design S-B; from the first player since T21). */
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

/** One item of "Typical": its figures (data/map-pool.ts `typicalRow`) and what it is. */
export interface TypicalItem extends TypicalRow {
  /** '' when game data does not know the id. */
  name: string
  icon: string
  rarity?: number
  glyph?: 'weapons' | 'artifacts'
}

/** What a chest of this type usually gives (T21, design A): one chest type's figures. */
export interface ChestTypical {
  /** The type's name (the look's: "Common Chest"). */
  chest: string
  openings: number
  players: number
  /** Undefined: the names on their way (the box keeps its header). */
  rows: readonly TypicalItem[] | undefined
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
 * A chest a shared Capture saw (T10, `pool`, design S-B) adds the "This
 * chest" box: how many saw it and opened it, then what the openers got: one
 * opening as tiles with its exact amounts, several as rows, each item with
 * the amount (one number, or the least–most) and a thin bar with its "N of M"
 * beside it (the text is the value, the bar only repeats it).
 *
 * A chest whose type has figures (T21, `typical`, design A of scratch/D5)
 * adds the "Typical" box: per item its share of the type's openings and a
 * stacked bar of its amounts, segments told apart by lightness and every
 * share written beside them. Both boxes fold to a one-line header that opens
 * on a press (`aria-expanded`), folded by default, each remembered per device.
 *
 * A resource kind with a farming route (`route`) adds the link out to it on
 * Qiqi's Notebook, under the buttons.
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
  typical?: ChestTypical | null
  /** The kind's farming route on Qiqi's Notebook (data/map-routes.ts). */
  route?: string | null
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
/** The two boxes' fold state, per device (data/map-pool.ts). */
const open = ref<Record<PoolBox, boolean>>({
  chest: foldOpen(readStorage(POOL_FOLD_KEY.chest)),
  typical: foldOpen(readStorage(POOL_FOLD_KEY.typical)),
})
function toggle(box: PoolBox) {
  open.value = { ...open.value, [box]: !open.value[box] }
  writeStorage(POOL_FOLD_KEY[box], foldStored(open.value[box]))
}
/** The "This chest" header's figure: how many opened it, else how many saw it. */
const chestFigure = computed(() => {
  const p = props.pool
  if (!p) return ''
  return p.opened > 0
    ? t('map.pool.openedBy', { n: formatNumber(p.opened) })
    : t('map.pool.sawBy', { n: formatNumber(p.seen) })
})
/** A segment's amount: one number, or its span (a bucket or the folded rest). */
const span = (lo: number, hi: number) =>
  lo === hi ? formatNumber(lo) : `${formatNumber(lo)}–${formatNumber(hi)}`
const pct = (share: number) => `${percentText(share)}%`
/**
 * Segments by lightness, one hue: the accent, the accent toward the text colour
 * (darker on light, lighter on dark), the accent toward the card (the other
 * way); the folded rest striped in the last shade, so it differs by more than
 * shade alone.
 */
const SHADES = [
  'var(--color-accent)',
  'color-mix(in oklab, var(--color-accent) 50%, var(--color-text-primary))',
  'color-mix(in oklab, var(--color-accent) 40%, var(--color-surface-raised))',
]
function segmentStyle(seg: AmountSegment, i: number) {
  const colour = seg.other ? SHADES[2]! : (SHADES[i] ?? SHADES[2]!)
  return seg.other
    ? {
        background: `repeating-linear-gradient(135deg, ${colour} 0 3px, var(--color-surface-raised) 3px 5px)`,
      }
    : { background: colour }
}
const segmentLabel = (seg: AmountSegment) =>
  seg.other ? `${t('map.pool.other')} ${span(seg.lo, seg.hi)}` : span(seg.lo, seg.hi)
const typicalAmount = (row: TypicalItem) => span(row.lo, row.hi)
const typicalBar = (row: TypicalItem) =>
  [
    ...row.segments.map((seg) => `${segmentLabel(seg)}: ${pct(seg.share)}`),
    ...(row.none > 0 ? [`${t('map.pool.none')}: ${pct(row.none)}`] : []),
  ].join(', ')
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
        <!-- Adventure EXP (item 102) is a material like any other here. At AR 60 the game
             turns it into Mora; once Capture sends that converted figure (gi_chests tuple
             element 11, optional; not in the store yet), its line goes under these tiles. -->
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
      :aria-label="$t('map.pool.thisChest')"
      class="grid gap-[9px] rounded-xl bg-surface-overlay p-[11px] text-sm"
    >
      <h3 class="-m-1 font-semibold">
        <button
          type="button"
          class="flex min-h-8 w-full min-w-0 items-center gap-2 rounded-md px-1 text-left hover:bg-surface-sunken/60"
          :aria-expanded="open.chest"
          aria-controls="map-pool-chest"
          :title="$t('map.pool.source')"
          @click="toggle('chest')"
        >
          <span class="min-w-0 truncate">{{ $t('map.pool.thisChest') }}</span>
          <span class="tabular ml-auto shrink-0 text-xs font-normal text-text-secondary">{{
            chestFigure
          }}</span>
          <ChevronDown
            class="size-4 shrink-0 text-text-secondary transition-transform"
            :class="open.chest && 'rotate-180'"
            aria-hidden="true"
          />
        </button>
      </h3>
      <div v-if="open.chest" id="map-pool-chest" class="grid gap-[9px]">
        <div class="grid grid-cols-2 gap-[9px]">
          <div class="grid">
            <b class="tabular text-xl leading-tight font-semibold">{{ formatNumber(pool.seen) }}</b>
            <span class="text-xs text-text-secondary">{{ $t('map.pool.saw') }}</span>
          </div>
          <div class="grid">
            <b class="tabular text-xl leading-tight font-semibold">{{
              formatNumber(pool.opened)
            }}</b>
            <span class="text-xs text-text-secondary">{{ $t('map.pool.opened') }}</span>
          </div>
        </div>
        <!-- One opening: what that player got, exact, as "You got"'s tiles. -->
        <template v-if="pool.got?.length && pool.openers === 1">
          <div class="h-px bg-border-default" aria-hidden="true" />
          <span class="text-xs text-text-secondary">{{ $t('map.pool.gotOne') }}</span>
          <div class="flex flex-wrap gap-x-3 gap-y-1.5">
            <span
              v-for="got in pool.got"
              :key="got.id"
              class="inline-flex items-center gap-1"
              :title="
                got.name
                  ? `${got.name} ×${formatNumber(got.lo)}`
                  : $t('map.chest.unknownItem', { id: got.id })
              "
            >
              <span
                v-if="got.glyph"
                class="inline-flex size-7 shrink-0 items-center justify-center rounded-lg bg-surface-sunken ring-1 ring-border-strong"
                aria-hidden="true"
              >
                <component :is="GLYPHS[got.glyph]" class="size-4 text-text-secondary" />
              </span>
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
              <span class="tabular font-semibold">{{ amount(got) }}</span>
            </span>
          </div>
        </template>
        <template v-else-if="pool.got?.length">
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
              <span
                class="truncate"
                :title="got.name || $t('map.chest.unknownItem', { id: got.id })"
              >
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
      </div>
    </section>
    <section
      v-if="typical"
      :aria-label="$t('map.pool.typical', { chest: typical.chest })"
      class="grid gap-[9px] rounded-xl bg-surface-overlay p-[11px] text-sm"
    >
      <h3 class="-m-1 font-semibold">
        <button
          type="button"
          class="flex min-h-8 w-full min-w-0 items-center gap-2 rounded-md px-1 text-left hover:bg-surface-sunken/60"
          :aria-expanded="open.typical"
          aria-controls="map-pool-typical"
          :title="
            $t('map.pool.typicalTitle', {
              n: formatNumber(typical.openings),
              players: formatNumber(typical.players),
            })
          "
          @click="toggle('typical')"
        >
          <span class="min-w-0 truncate">{{
            $t('map.pool.typical', { chest: typical.chest })
          }}</span>
          <span class="tabular ml-auto shrink-0 text-xs font-normal text-text-secondary">{{
            $t('map.pool.openings', { n: formatNumber(typical.openings) })
          }}</span>
          <ChevronDown
            class="size-4 shrink-0 text-text-secondary transition-transform"
            :class="open.typical && 'rotate-180'"
            aria-hidden="true"
          />
        </button>
      </h3>
      <div v-if="open.typical" id="map-pool-typical" class="grid gap-[9px]">
        <div class="h-px bg-border-default" aria-hidden="true" />
        <!-- Past 8 items the list scrolls inside the box. -->
        <div v-if="typical.rows" class="-mr-1 grid max-h-[30rem] gap-3 overflow-y-auto pr-1">
          <div
            v-for="row in typical.rows"
            :key="row.item"
            class="grid grid-cols-[30px_minmax(0,1fr)_auto] items-center gap-x-[9px] gap-y-1"
          >
            <span
              v-if="row.glyph"
              class="inline-flex size-7 shrink-0 items-center justify-center rounded-lg bg-surface-sunken ring-1 ring-border-strong"
              aria-hidden="true"
            >
              <component :is="GLYPHS[row.glyph]" class="size-4 text-text-secondary" />
            </span>
            <GameIcon
              v-else
              :src="row.icon"
              :name="row.name"
              :rarity="row.rarity"
              size="xs"
              :class="
                row.name
                  ? undefined
                  : 'bg-linear-to-br from-surface-overlay to-surface-sunken ring-1 ring-border-strong'
              "
            />
            <span
              class="truncate"
              :title="row.name || $t('map.chest.unknownItem', { id: row.item })"
            >
              {{ row.name || $t('map.chest.unknownItem', { id: row.item }) }}
            </span>
            <span
              class="tabular text-right whitespace-nowrap"
              :title="
                $t('map.pool.inShare', {
                  pct: pct(row.share),
                  n: formatNumber(typical.openings),
                })
              "
              ><b class="font-semibold">{{ typicalAmount(row) }}</b>
              <span class="text-text-secondary"> · {{ pct(row.share) }}</span></span
            >
            <div class="col-start-2 col-end-4 grid gap-1">
              <!-- The bar is every opening: one segment per amount, by lightness; the empty end
                   is the openings without it. The legend writes every share. -->
              <div
                class="flex h-2.5 overflow-hidden rounded bg-border-default"
                role="img"
                :aria-label="typicalBar(row)"
              >
                <i
                  v-for="(seg, i) in row.segments"
                  :key="i"
                  class="block h-full border-r-[1.5px] border-surface-overlay last:border-r-0"
                  :style="{ width: `${seg.share * 100}%`, ...segmentStyle(seg, i) }"
                />
              </div>
              <!-- One exact amount: the row's own "2 · 89%" says it all, so no legend. -->
              <div
                v-if="row.bucketed || row.segments.length > 1"
                class="tabular flex flex-wrap gap-x-2.5 gap-y-0.5 text-xs text-text-secondary"
                aria-hidden="true"
              >
                <span
                  v-for="(seg, i) in row.segments"
                  :key="i"
                  class="inline-flex items-center gap-1 whitespace-nowrap"
                >
                  <span
                    class="inline-block size-2.5 rounded-sm ring-1 ring-border-strong"
                    :style="segmentStyle(seg, i)"
                  />
                  <b class="font-semibold text-text-primary">{{ segmentLabel(seg) }}</b>
                  · {{ pct(seg.share) }}
                </span>
                <span v-if="row.none > 0" class="whitespace-nowrap text-text-muted">
                  {{ $t('map.pool.none') }} · {{ pct(row.none) }}
                </span>
                <span v-if="row.bucketed" class="whitespace-nowrap text-text-muted">
                  {{ $t('map.pool.mean', { n: formatNumber(Math.round(row.mean)) }) }}
                </span>
              </div>
            </div>
          </div>
        </div>
        <div v-else class="h-[11.5rem]" aria-hidden="true" />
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
    <!-- A resource kind's farming route (data/map-routes.json): a link out, credited. -->
    <p v-if="route" class="-mt-1 flex flex-wrap items-baseline gap-x-2.5 gap-y-0.5 text-sm">
      <a
        :href="route"
        target="_blank"
        rel="noopener"
        class="inline-flex items-center gap-1.5 self-center font-medium text-accent-text underline-offset-2 hover:underline"
        :title="$t('map.route.title', { site: ROUTE_SITE })"
      >
        <SquareArrowOutUpRight class="size-4" aria-hidden="true" />
        {{ $t('map.route.link') }}
      </a>
      <span class="text-xs text-text-secondary">{{ ROUTE_SITE }}</span>
    </p>
    <p v-if="sheet && foundMark?.savedHere" class="text-sm text-text-secondary">
      {{ $t('map.savedHereCard') }}
    </p>
  </section>
</template>
