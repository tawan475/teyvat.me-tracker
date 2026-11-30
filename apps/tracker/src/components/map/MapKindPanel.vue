<script setup lang="ts">
import { computed, nextTick, onMounted, useTemplateRef, watch } from 'vue'
import { Funnel, Search, X } from 'lucide-vue-next'
import FilterChip from '@/components/ui/FilterChip.vue'
import UiButton from '@/components/ui/UiButton.vue'
import UiIconButton from '@/components/ui/UiIconButton.vue'
import { mapMarkUrl } from '@/data/map-host'
import { MAP_MARKS } from '@/data/map-model'
import { groupFound, type HideFoundBlock, type MenuGroup } from '@/data/map-page'
import type { PointKind } from '@/data/map-types'
import { formatNumber } from '@/lib/format'
import { t } from '@/i18n'

/**
 * The rail's flyout (design G2), also the phone sheet's body (H-phone):
 * one kind group's tiles in two columns (the game's mark, name, count),
 * "All", Hide found and the group's found count; or, for Search, the search
 * field and its results. `closable` adds the × (the desktop flyout).
 * Counts are the page's, taken over the points it passes (the region
 * filter narrows them there). While a filter is on, `only` names it on an
 * "Only in …" line with × (`clear`), design R1.
 */
export interface SearchResult {
  id: number
  kind: PointKind
  name: string
  /** Where it is ("Starfell Valley · Mondstadt", or another map's name). */
  place: string
}

const props = defineProps<{
  /** The group shown; null shows the search. */
  group: MenuGroup | null
  kinds: readonly PointKind[]
  kindName: (kind: PointKind) => string
  hideFound: boolean
  /** What stops Hide found (its hint names it); null when the account's progress is known. */
  block: HideFoundBlock | null
  results: readonly SearchResult[]
  /** Results beyond those listed. */
  more: number
  closable?: boolean
  /** The region filter's names (the first few) and how many more; null without a filter. */
  only?: { names: readonly string[]; more: number } | null
}>()
const query = defineModel<string>('query', { default: '' })
const emit = defineEmits<{
  kind: [kind: PointKind]
  all: [kinds: PointKind[]]
  hide: []
  pick: [id: number]
  close: []
  clear: []
}>()

const markOf = (kind: PointKind) => mapMarkUrl(MAP_MARKS[kind].sprite)
const found = computed(() => (props.group ? groupFound(props.group) : null))
const allOn = computed(() => !!props.group?.kinds.every((row) => props.kinds.includes(row.kind)))
const field = useTemplateRef<HTMLInputElement>('field')
const onlyText = computed(() => {
  if (!props.only) return ''
  const names = props.only.names.join(t('map.listSeparator'))
  const line = t('map.onlyIn', { names })
  return props.only.more ? `${line} ${t('map.onlyInMore', { n: props.only.more })}` : line
})

function all() {
  if (props.group)
    emit(
      'all',
      props.group.kinds.map((row) => row.kind),
    )
}

/** Search takes the focus when it opens (the rail's Search button). */
async function focusField() {
  if (props.group) return
  await nextTick()
  field.value?.focus()
}
onMounted(focusField)
watch(() => props.group === null, focusField)
</script>

<template>
  <div class="flex min-h-0 flex-col gap-2.5">
    <div v-if="group || closable" class="flex items-center gap-2">
      <h2 class="min-w-0 flex-1 truncate text-base font-semibold">
        {{ group ? $t(`map.groups.${group.id}`) : $t('map.search') }}
      </h2>
      <UiButton
        v-if="group"
        variant="ghost"
        size="sm"
        :disabled="allOn"
        :title="$t('map.allTitle')"
        @click="all"
      >
        {{ $t('map.all') }}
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

    <template v-if="!group">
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
    </template>

    <template v-else>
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

    <div class="flex items-center gap-2 border-t border-border-subtle pt-2.5">
      <FilterChip
        :pressed="hideFound"
        :disabled="!!block"
        :title="block ? $t(`map.hideFoundNone.${block}`) : $t('map.hideFoundTitle')"
        @toggle="$emit('hide')"
      >
        {{ $t('map.hideFound') }}
      </FilterChip>
      <span v-if="found" class="tabular ml-auto text-xs text-text-muted">
        {{
          $t('map.groupFound', { have: formatNumber(found.have), total: formatNumber(found.total) })
        }}
      </span>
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
/* A kind's name is the game's: long in some languages, so it wraps to two lines. */
.name {
  min-width: 0;
  font-size: 0.78rem;
  line-height: 1.2;
  overflow-wrap: break-word;
}
</style>
