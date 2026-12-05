<script setup lang="ts">
import { computed, ref, watch } from 'vue'
import { CheckCheck, IdCard, Image, SquareUser } from 'lucide-vue-next'
import HaveFilter, { type HaveFilterValue } from './HaveFilter.vue'
import NamecardGallery, { type NamecardView } from './NamecardGallery.vue'
import UiEmpty from '@/components/ui/UiEmpty.vue'
import UiPanel from '@/components/ui/UiPanel.vue'
import UiSegmented, { type SegmentedOption } from '@/components/ui/UiSegmented.vue'
import type { CapturedCollections } from '@/data/collections'
import { entriesOf, wikiGuide, type CollectionCatalog } from '@/data/collection-names'
import { t } from '@/i18n'
import { readStorage, writeStorage } from '@/lib/storage'

/**
 * Namecards, their own collection (the user's call; they were a Wardrobe
 * kind): each card as its picture, owned or missing. The list is the newest
 * capture's that has one, since the game sends it only from the namecard
 * picker and Capture uploads it with the next snapshot (logout).
 */
const props = defineProps<{ captured: CapturedCollections; catalog: CollectionCatalog }>()

const FILTER_KEY = 'collections:namecards-filter'
const stored = readStorage(FILTER_KEY) as HaveFilterValue | null
const filter = ref<HaveFilterValue>(stored === 'missing' || stored === 'have' ? stored : 'all')
watch(filter, (value) => writeStorage(FILTER_KEY, value === 'all' ? null : value))

/**
 * Which of a card's two pictures to show: the background (the wide art on a
 * profile) or the icon (what the game's Namecard Showcase shows). Some cards
 * differ between the two, so players asked for both. Kept per device.
 */
const VIEW_KEY = 'collections:namecards-view'
const view = ref<NamecardView>(readStorage(VIEW_KEY) === 'icon' ? 'icon' : 'background')
watch(view, (value) => writeStorage(VIEW_KEY, value === 'background' ? null : value))
const views = computed<SegmentedOption<NamecardView>[]>(() => [
  { value: 'background', label: t('collections.wardrobe.namecardBackground'), icon: Image },
  { value: 'icon', label: t('collections.wardrobe.namecardIcon'), icon: SquareUser },
])

const owned = computed(() => props.captured.namecards?.value ?? null)
// Only what the game data has, like the other collections: an id it lacks would be a bare code.
const entries = computed(() => {
  const have = new Set(owned.value ?? [])
  return entriesOf(props.catalog, 'namecards', view.value === 'icon' ? 'icon' : 'picture').map(
    (entry) => ({
      ...entry,
      have: have.has(entry.id),
      href: wikiGuide(props.catalog, 'namecards', entry.id),
    }),
  )
})
const have = computed(() => entries.value.filter((entry) => entry.have).length)
const shown = computed(() =>
  entries.value.filter(
    (entry) => filter.value === 'all' || entry.have === (filter.value === 'have'),
  ),
)
</script>

<template>
  <UiPanel flush :sticky="!!owned">
    <template v-if="owned" #header>
      <HaveFilter
        v-model="filter"
        :have="have"
        :total="entries.length"
        :label="$t('collections.archive.show')"
      />
    </template>
    <template v-if="owned" #actions>
      <UiSegmented
        v-model="view"
        :options="views"
        :label="$t('collections.wardrobe.namecardView')"
        compact
      />
    </template>
    <UiEmpty
      v-if="!owned"
      :title="$t('collections.notCapturedPart')"
      :body="$t('collections.wardrobe.namecardsHow')"
    >
      <template #icon><IdCard aria-hidden="true" /></template>
    </UiEmpty>
    <div v-else class="p-3 sm:p-5">
      <NamecardGallery
        v-if="shown.length > 0"
        :entries="shown"
        :view="view"
        :label="$t('collections.tabs.namecards')"
      />
      <UiEmpty
        v-else-if="filter === 'missing'"
        :title="$t('collections.spincrystals.allCollected')"
      >
        <template #icon><CheckCheck class="text-success-text" aria-hidden="true" /></template>
      </UiEmpty>
      <UiEmpty v-else :title="$t('collections.spincrystals.noneCollected')" />
    </div>
  </UiPanel>
</template>
