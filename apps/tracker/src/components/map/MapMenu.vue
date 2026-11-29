<script setup lang="ts">
import { Search } from 'lucide-vue-next'
import FilterChip from '@/components/ui/FilterChip.vue'
import { mapMarkUrl } from '@/data/map-host'
import { MAP_MARKS } from '@/data/map-model'
import type { HideFoundBlock, MenuGroup } from '@/data/map-page'
import type { PointKind } from '@/data/map-types'
import { formatNumber } from '@/lib/format'

/**
 * What the map shows (design E's floating top-left menu, A's): search, the
 * kinds by group with the game's mark and their counts (unlocked / total
 * when the account's progress is known, else the total), and Hide found.
 * While the search has text its results take the groups' place.
 */
export interface SearchResult {
  id: number
  kind: PointKind
  name: string
  /** Where it is ("Starfell Valley · Mondstadt", or another map's name). */
  place: string
}

defineProps<{
  groups: readonly MenuGroup[]
  kinds: readonly PointKind[]
  kindName: (kind: PointKind) => string
  hideFound: boolean
  /** What stops Hide found (its hint names it); null when the account's progress is known. */
  block: HideFoundBlock | null
  results: readonly SearchResult[]
  /** Results beyond those listed. */
  more: number
}>()
const query = defineModel<string>('query', { default: '' })
defineEmits<{ kind: [kind: PointKind]; hide: []; pick: [id: number] }>()

const markOf = (kind: PointKind) => mapMarkUrl(MAP_MARKS[kind].sprite)
</script>

<template>
  <div class="flex min-h-0 flex-col gap-3">
    <label class="relative block">
      <span class="sr-only">{{ $t('map.search') }}</span>
      <Search
        class="pointer-events-none absolute top-1/2 left-3 size-4 -translate-y-1/2 text-text-muted"
        aria-hidden="true"
      />
      <input
        v-model="query"
        type="search"
        class="min-h-10 w-full rounded-md border border-border-strong bg-surface-raised pr-3 pl-9 text-sm text-text-primary shadow-sm placeholder:text-text-muted focus:border-accent focus:ring-2 focus:ring-accent/20 focus:outline-none"
        :placeholder="$t('map.searchPlaceholder')"
        enterkeyhint="search"
      />
    </label>

    <template v-if="query.trim()">
      <p v-if="!results.length" class="px-1 text-sm text-text-muted">{{ $t('map.noResults') }}</p>
      <ul
        v-else
        class="-mx-1 flex min-h-0 flex-col gap-0.5 overflow-y-auto"
        :aria-label="$t('map.results')"
      >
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

    <template v-else>
      <section v-for="group in groups" :key="group.id" class="flex flex-col gap-1.5">
        <h3 class="px-0.5 text-xs font-semibold tracking-wide text-text-muted uppercase">
          {{ $t(`map.groups.${group.id}`) }}
        </h3>
        <div class="flex flex-col gap-1.5">
          <FilterChip
            v-for="row in group.kinds"
            :key="row.kind"
            :pressed="kinds.includes(row.kind)"
            class="kind w-full justify-start! pl-1.5"
            :title="
              row.unlocked === null
                ? $t('map.totalTitle', { n: formatNumber(row.total) })
                : $t('map.unlockedTitle', {
                    have: formatNumber(row.unlocked),
                    total: formatNumber(row.total),
                  })
            "
            @toggle="$emit('kind', row.kind)"
          >
            <img
              :src="markOf(row.kind)"
              alt=""
              class="size-7 shrink-0 object-contain transition-[opacity,filter]"
              :class="kinds.includes(row.kind) ? '' : 'opacity-45 grayscale'"
              data-skeleton="off"
            />
            <span class="min-w-0 flex-1 truncate text-left">{{ kindName(row.kind) }}</span>
            <span class="tabular shrink-0 font-mono text-xs text-text-muted">
              <template v-if="row.unlocked === null">{{ formatNumber(row.total) }}</template>
              <template v-else
                >{{ formatNumber(row.unlocked) }}/{{ formatNumber(row.total) }}</template
              >
            </span>
          </FilterChip>
        </div>
      </section>
    </template>

    <div class="flex items-center gap-2 border-t border-border-subtle pt-3">
      <FilterChip
        :pressed="hideFound"
        :disabled="!!block"
        :title="block ? $t(`map.hideFoundNone.${block}`) : $t('map.hideFoundTitle')"
        @toggle="$emit('hide')"
      >
        {{ $t('map.hideFound') }}
      </FilterChip>
    </div>
  </div>
</template>

<style scoped>
/* A kind row's text is the game's name: long in some languages, so it wraps to the box. */
.kind {
  white-space: normal;
}
</style>
