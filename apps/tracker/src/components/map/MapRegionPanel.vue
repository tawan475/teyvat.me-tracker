<script setup lang="ts">
import { computed } from 'vue'
import UiSegmented from '@/components/ui/UiSegmented.vue'
import type { RegionCard } from '@/data/map-page'
import { formatNumber } from '@/lib/format'
import { t } from '@/i18n'

/**
 * The region panel's body (design G2; the phone sheet's too): "Teyvat |
 * Other maps" and the tab's regions as cards (name, exploration % with a
 * bar when the account's exploration is known). Picking one is the page's
 * (`pick`: the map moves to the region's centre, like the game).
 *
 * Each card is its own block so a later step can expand it in place (its
 * sub-regions) and take a second gesture (a region filter) without a new
 * layout: the `after` slot (with `card`) sits under each card's button.
 */
const props = defineProps<{
  teyvat: readonly RegionCard[]
  other: readonly RegionCard[]
  /** The Teyvat tab's label (the map's own name). */
  teyvatName: string
  current: number | null
}>()
const tab = defineModel<'teyvat' | 'other'>('tab', { required: true })
defineEmits<{ pick: [card: RegionCard] }>()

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
          :title="
            card.percent === null
              ? card.name
              : $t('map.exploredTitle', { name: card.name, n: pct(card.percent) })
          "
          @click="$emit('pick', card)"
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
/* The current region: an accent outline and bold name (not colour alone). */
.card[aria-current='true'] {
  border-color: var(--color-accent-text);
  box-shadow: inset 0 0 0 1px var(--color-accent-text);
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
