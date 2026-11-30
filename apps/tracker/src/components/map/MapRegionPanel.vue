<script setup lang="ts">
import { computed, onBeforeUnmount } from 'vue'
import UiSegmented from '@/components/ui/UiSegmented.vue'
import type { RegionCard } from '@/data/map-page'
import { formatNumber } from '@/lib/format'
import { t } from '@/i18n'
import { LONG_PRESS_MS, SecondaryPress } from './secondary-press'

/**
 * The region panel's body (design G2; the phone sheet's too): "Teyvat |
 * Other maps" and the tab's regions as cards (name, exploration % with a
 * bar when the account's exploration is known). Picking one is the page's
 * (`pick`: the map moves to the region's centre, like the game).
 *
 * Right-click (a long press on touch, the ContextMenu key or Shift+F10 on a
 * focused card) puts a region in the filter or takes it out (`filter`,
 * design R1); a filtered card has an accent ring outside a small gap (the
 * current card's outline is inside, so the two read apart and can meet).
 * The `after` slot (with `card`) sits under each card's button.
 */
const props = defineProps<{
  teyvat: readonly RegionCard[]
  other: readonly RegionCard[]
  /** The Teyvat tab's label (the map's own name). */
  teyvatName: string
  current: number | null
  /** The cards in the region filter (their ring). */
  filtered: ReadonlySet<number>
}>()
const tab = defineModel<'teyvat' | 'other'>('tab', { required: true })
const emit = defineEmits<{ pick: [card: RegionCard]; filter: [card: RegionCard] }>()

const press = new SecondaryPress()
let timer: ReturnType<typeof setTimeout> | undefined
function stopTimer() {
  clearTimeout(timer)
  timer = undefined
}
onBeforeUnmount(stopTimer)

function onDown(e: PointerEvent, card: RegionCard) {
  stopTimer()
  if (!press.down(e.clientX, e.clientY, e.pointerType)) return
  timer = setTimeout(() => {
    timer = undefined
    if (press.timeout()) emit('filter', card)
  }, LONG_PRESS_MS)
}
function onMove(e: PointerEvent) {
  if (press.move(e.clientX, e.clientY)) stopTimer()
}
function onUp() {
  press.up()
  stopTimer()
}
function onMenu(e: Event, card: RegionCard) {
  e.preventDefault()
  stopTimer()
  if (press.menu()) emit('filter', card)
}
function onKey(e: KeyboardEvent, card: RegionCard) {
  if (!press.key(e)) return
  e.preventDefault()
  emit('filter', card)
}
function onClick(card: RegionCard) {
  if (press.click()) emit('pick', card)
}

const options = computed(() => [
  { value: 'teyvat' as const, label: props.teyvatName },
  { value: 'other' as const, label: t('map.otherMaps'), disabled: !props.other.length },
])
const cards = computed(() => (tab.value === 'teyvat' ? props.teyvat : props.other))
const pct = (n: number) => `${formatNumber(n)}%`
</script>

<template>
  <div class="flex min-h-0 flex-col gap-2.5">
    <div class="flex items-center gap-2">
      <UiSegmented
        v-model="tab"
        :label="$t('map.regions')"
        :options="options"
        fill
        class="min-w-0 flex-1"
      />
      <slot name="end" />
    </div>
    <ul class="grid grid-cols-2 gap-1.5" :aria-label="$t('map.regions')">
      <li v-for="card in cards" :key="card.id" class="min-w-0">
        <button
          type="button"
          class="card"
          :aria-current="card.id === current ? 'true' : undefined"
          :data-filtered="filtered.has(card.id) ? 'true' : undefined"
          :title="
            card.percent === null
              ? card.name
              : $t('map.exploredTitle', { name: card.name, n: pct(card.percent) })
          "
          @click="onClick(card)"
          @contextmenu="onMenu($event, card)"
          @keydown="onKey($event, card)"
          @pointerdown="onDown($event, card)"
          @pointermove="onMove"
          @pointerup="onUp"
          @pointercancel="onUp"
          @pointerleave="onUp"
        >
          <span class="name">{{ card.name }}</span>
          <template v-if="card.percent !== null">
            <span class="tabular text-xs text-text-secondary">{{ pct(card.percent) }}</span>
            <span
              class="block h-1 w-full overflow-hidden rounded-full bg-surface-sunken"
              aria-hidden="true"
            >
              <span
                class="block h-full rounded-full bg-accent"
                :style="{ width: `${card.percent}%` }"
              />
            </span>
          </template>
        </button>
        <slot name="after" :card="card" />
      </li>
    </ul>
    <p class="text-xs text-text-muted">{{ $t('map.filterHint') }}</p>
  </div>
</template>

<style scoped>
.card {
  display: grid;
  width: 100%;
  min-height: 2.75rem;
  gap: 0.3rem;
  padding: 0.5rem 0.7rem;
  border-radius: 0.7rem;
  border: 1px solid var(--color-border-default);
  background: var(--color-surface-raised);
  text-align: left;
}
.card:hover {
  background: var(--color-surface-overlay);
}
/* A long press is the filter's gesture: no text selection or callout on touch. */
.card {
  -webkit-touch-callout: none;
  user-select: none;
}
/* In the filter (R1): an accent ring outside a gap, so it never reads as the current outline. */
.card[data-filtered='true'] {
  box-shadow:
    0 0 0 2.5px var(--color-surface-raised),
    0 0 0 5px var(--color-accent);
}
/* The current region: an accent outline and bold name (not colour alone). */
.card[aria-current='true'] {
  border-color: var(--color-accent-text);
  box-shadow: inset 0 0 0 1px var(--color-accent-text);
}
.card[aria-current='true'][data-filtered='true'] {
  box-shadow:
    inset 0 0 0 1px var(--color-accent-text),
    0 0 0 2.5px var(--color-surface-raised),
    0 0 0 5px var(--color-accent);
}
.card[aria-current='true'] .name {
  font-weight: 700;
}
.card:focus-visible {
  outline: 2px solid var(--color-focus-ring);
  outline-offset: 1px;
}
.name {
  min-width: 0;
  font-size: 0.875rem;
  font-weight: 600;
  line-height: 1.2;
  overflow-wrap: break-word;
}
</style>
