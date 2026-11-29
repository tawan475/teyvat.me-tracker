<script setup lang="ts">
import { Search } from 'lucide-vue-next'
import { mapMarkUrl } from '@/data/map-host'
import { MAP_MARKS } from '@/data/map-model'
import { kindsOn, type MapGroupId, type MenuGroup } from '@/data/map-page'
import type { PointKind } from '@/data/map-types'
import { formatNumber } from '@/lib/format'

/**
 * The kinds' icon rail (design G2): Search, a divider, then one button per
 * kind group with the game's mark of its first kind, the group's name and a
 * badge with how many of its kinds are on. Built from the groups the page
 * gives it, so it takes any number. `sideways` is the phone sheet's row
 * (H-phone). `open` names the button whose flyout is open.
 */
export type RailPick = MapGroupId | 'search'

defineProps<{
  groups: readonly MenuGroup[]
  kinds: readonly PointKind[]
  open: RailPick | null
  sideways?: boolean
}>()
defineEmits<{ pick: [pick: RailPick] }>()

const markOf = (kind: PointKind) => mapMarkUrl(MAP_MARKS[kind].sprite)
</script>

<template>
  <div class="flex gap-0.5" :class="sideways ? 'scroll-hide overflow-x-auto' : 'flex-col'">
    <button
      type="button"
      class="rail-btn"
      :aria-pressed="open === 'search'"
      @click="$emit('pick', 'search')"
    >
      <Search class="size-5" aria-hidden="true" />
      <span class="rail-name">{{ $t('map.search') }}</span>
    </button>
    <span
      class="shrink-0 bg-border-subtle"
      :class="sideways ? 'mx-0.5 my-1.5 w-px' : 'mx-1.5 my-0.5 h-px'"
      aria-hidden="true"
    />
    <button
      v-for="g in groups"
      :key="g.id"
      type="button"
      class="rail-btn"
      :aria-pressed="open === g.id"
      @click="$emit('pick', g.id)"
    >
      <img
        v-if="g.kinds[0]"
        :src="markOf(g.kinds[0].kind)"
        alt=""
        class="size-7.5 object-contain"
        data-skeleton="off"
      />
      <span class="rail-name">{{ $t(`map.groups.${g.id}`) }}</span>
      <span
        v-if="kindsOn(g, kinds) > 0"
        class="tabular absolute top-1 right-1.5 min-w-4 rounded-full bg-accent px-1 text-[0.625rem] leading-4 font-bold text-white"
        :title="$t('map.kindsOn', { n: formatNumber(kindsOn(g, kinds)) })"
        >{{ formatNumber(kindsOn(g, kinds)) }}</span
      >
    </button>
  </div>
</template>

<style scoped>
.rail-btn {
  position: relative;
  display: flex;
  flex-shrink: 0;
  flex-direction: column;
  align-items: center;
  gap: 0.2rem;
  width: 4rem;
  min-height: 3.5rem;
  padding: 0.45rem 0.125rem;
  border-radius: 0.7rem;
  color: var(--color-text-secondary);
  text-align: center;
  font-size: 0.6875rem;
  line-height: 1.15;
}
.rail-btn:hover {
  background: var(--color-surface-overlay);
  color: var(--color-text-primary);
}
.rail-btn[aria-pressed='true'] {
  background: var(--color-surface-overlay);
  color: var(--color-text-primary);
  box-shadow: inset 0 0 0 1px var(--color-accent-text);
}
.rail-btn:focus-visible {
  outline: 2px solid var(--color-focus-ring);
  outline-offset: 1px;
}
/* A group's name is the game's word: long in some languages, so it wraps and breaks. */
.rail-name {
  max-width: 100%;
  overflow-wrap: break-word;
}
</style>
