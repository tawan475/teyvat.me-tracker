<script setup lang="ts">
import { Search } from 'lucide-vue-next'
import { mapMarkUrl } from '@/data/map-host'
import { MAP_MARKS } from '@/data/map-model'
import { kindsOn, railLabelSize, type MapGroupId, type MenuGroup } from '@/data/map-page'
import type { PointKind } from '@/data/map-types'
import { formatNumber } from '@/lib/format'

/**
 * The kinds' icon rail (design G2): Search, a divider, then one button per
 * kind group with the game's mark of its first kind, the group's name and a
 * badge with how many of its kinds are on; then the marker groups (map-p2)
 * the same way, each with its most numerous kind's icon (`markers`, in the
 * contract's group order). Built from the groups the page gives it, so it
 * takes any number. `sideways` is the phone sheet's row (H-phone). `open`
 * names the button whose flyout is open.
 */
export type RailPick = MapGroupId | 'search' | (string & {})

/** A marker group's rail button: its key (`map.group.<id>`), icon (a URL, '' for the plain dot) and kinds on. */
export interface RailMarkerGroup {
  id: string
  icon: string
  /** The icon is a portrait: cropped to a circle. */
  round: boolean
  /** The head's fill for the plain dot. */
  fill: string
  on: number
}

defineProps<{
  groups: readonly MenuGroup[]
  kinds: readonly PointKind[]
  markers?: readonly RailMarkerGroup[]
  open: RailPick | null
  sideways?: boolean
}>()
defineEmits<{ pick: [pick: RailPick] }>()

const markOf = (kind: PointKind) => mapMarkUrl(MAP_MARKS[kind].sprite)

/** The label's class: smaller for a long word (`railLabelSize`); its title says a long one whole. */
const nameClass = (label: string) => {
  const size = railLabelSize(label)
  return size === 'normal' ? 'rail-name' : `rail-name ${size}`
}
const nameTitle = (label: string) => (railLabelSize(label) === 'normal' ? undefined : label)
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
      <span :class="nameClass($t('map.search'))" :title="nameTitle($t('map.search'))">{{
        $t('map.search')
      }}</span>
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
      <span
        :class="nameClass($t(`map.groups.${g.id}`))"
        :title="nameTitle($t(`map.groups.${g.id}`))"
        >{{ $t(`map.groups.${g.id}`) }}</span
      >
      <span
        v-if="kindsOn(g, kinds) > 0"
        class="tabular absolute top-1 right-1.5 min-w-4 rounded-full bg-accent px-1 text-[0.625rem] leading-4 font-bold text-white"
        :title="$t('map.kindsOn', { n: formatNumber(kindsOn(g, kinds)) })"
        >{{ formatNumber(kindsOn(g, kinds)) }}</span
      >
    </button>
    <button
      v-for="g in markers ?? []"
      :key="g.id"
      type="button"
      class="rail-btn"
      :aria-pressed="open === g.id"
      @click="$emit('pick', g.id)"
    >
      <img
        v-if="g.icon"
        :src="g.icon"
        alt=""
        class="size-7.5 object-contain"
        :class="g.round ? 'rounded-full object-cover' : ''"
        data-skeleton="off"
      />
      <span v-else class="dot-pin" :style="{ background: g.fill }" aria-hidden="true">
        <span />
      </span>
      <span
        :class="nameClass($t(`map.group.${g.id}`))"
        :title="nameTitle($t(`map.group.${g.id}`))"
        >{{ $t(`map.group.${g.id}`) }}</span
      >
      <span
        v-if="g.on > 0"
        class="tabular absolute top-1 right-1.5 min-w-4 rounded-full bg-accent px-1 text-[0.625rem] leading-4 font-bold text-white"
        :title="$t('map.kindsOn', { n: formatNumber(g.on) })"
        >{{ formatNumber(g.on) }}</span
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
/* A kind with no icon: the pin's plain head with a dot (as drawn on the map). */
.dot-pin {
  display: flex;
  width: 1.875rem;
  height: 1.875rem;
  align-items: center;
  justify-content: center;
  border-radius: 9999px;
  box-shadow: 0 0 0 1.5px #f8fafc;
}
.dot-pin > span {
  width: 6px;
  height: 6px;
  border-radius: 9999px;
  background: #f8fafc;
}
/*
 * A group's name is the game's word: long in some languages. It wraps only
 * between words (or at a soft hyphen), never inside one; a long word is set
 * smaller (`nameClass`), and one still too wide is cut with an ellipsis.
 */
.rail-name {
  max-width: 100%;
  overflow: hidden;
  overflow-wrap: normal;
  word-break: normal;
  hyphens: manual;
  text-overflow: ellipsis;
}
.rail-name.small {
  font-size: 0.625rem;
}
.rail-name.smaller {
  font-size: 0.5rem;
  letter-spacing: -0.01em;
}
</style>
