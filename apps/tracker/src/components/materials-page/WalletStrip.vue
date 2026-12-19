<script setup lang="ts">
import UiStat from '@/components/ui/UiStat.vue'
import { formatCompact, formatNumber } from '@/lib/format'
import DeltaText from './DeltaText.vue'
import MaterialIcon from './MaterialIcon.vue'

export interface WalletItem {
  key: string
  label: string
  name: string
  count: number
  change: number | null
}

/**
 * Currency and wish items as stat tiles with their icon; a tile opens the
 * material. On a phone all of them show at once, icon over number, four a row
 * (the user's pick; a strip that scrolled sideways hid most of them): the name
 * and the change are in the material's dialog.
 */
defineProps<{
  items: WalletItem[]
  icon: (key: string) => string
  /** Tooltip end for the changes ("since Jul 12, 2026"). */
  hint: string
}>()
const emit = defineEmits<{ open: [key: string] }>()
</script>

<template>
  <ul
    class="grid grid-cols-4 gap-2 sm:flex sm:flex-wrap sm:[--per:4] lg:[--per:6]"
    :aria-label="$t('materials.wallet.label')"
  >
    <!-- Wider screens: rows of --per tiles; a short last row stretches to the full
         width, so the rows end even (the user's call: 11 tiles left a ragged row). -->
    <li
      v-for="item in items"
      :key="item.key"
      class="flex min-w-0 sm:grow sm:basis-[calc((100%-(var(--per)-1)*0.5rem)/var(--per))]"
    >
      <button
        type="button"
        class="flex w-full min-w-0 flex-col items-center gap-0.5 rounded-xl border border-border-default bg-surface-raised px-1 pt-2 pb-1.5 shadow-sm transition-colors active:bg-surface-overlay sm:hidden"
        :aria-label="$t('materials.bag.tile', { name: item.name, count: formatNumber(item.count) })"
        @click="emit('open', item.key)"
      >
        <span class="block size-9 text-xs" aria-hidden="true">
          <MaterialIcon :src="icon(item.key)" :name="item.name" />
        </span>
        <span class="tabular font-mono text-sm leading-5 font-semibold">{{
          formatCompact(item.count)
        }}</span>
      </button>
      <UiStat
        button
        class="max-sm:hidden"
        :label="item.label"
        :value="item.count"
        :hint="$t('materials.bag.tile', { name: item.name, count: formatNumber(item.count) })"
        @click="emit('open', item.key)"
      >
        <template #media>
          <span class="block size-10 text-xs">
            <MaterialIcon :src="icon(item.key)" :name="item.name" />
          </span>
        </template>
        <span class="min-h-4 text-xs leading-4">
          <DeltaText :value="item.change || null" :hint="hint" />
        </span>
      </UiStat>
    </li>
  </ul>
</template>
