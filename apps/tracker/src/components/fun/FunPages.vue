<script setup lang="ts">
import { computed } from 'vue'
import { ArrowLeft } from 'lucide-vue-next'
import PageHeader from '@/components/ui/PageHeader.vue'
import UiIconButton from '@/components/ui/UiIconButton.vue'
import { t } from '@/i18n'
import FunCard from './FunCard.vue'
import { useFunHost } from './host'
import { FUN_TOOLS_ID } from './page-tools'
import { FUN_PAGES, funPage, isNewPage } from './pages'

/**
 * Fun inside the app's frame (docs/plans/fun.md): no `slug` is the hub, a
 * card per sub-page; a slug is that page, under the same back arrow and
 * title row as a Collections tab. A slug nothing has (an old link) shows the
 * hub. Links and the account come from the Fun host around it.
 */
const props = defineProps<{ slug?: string | null }>()
const host = useFunHost()

const page = computed(() => funPage(props.slug))
const title = computed(() =>
  page.value ? t(`fun.pages.${page.value.label}.title`) : t('fun.title'),
)
const now = Date.now()
</script>

<template>
  <div>
    <PageHeader :title="title" />

    <template v-if="page">
      <div class="mb-4 flex min-w-0 flex-wrap items-center gap-x-3 gap-y-3">
        <UiIconButton :label="$t('fun.title')" :to="host.hub">
          <ArrowLeft class="size-5" aria-hidden="true" />
        </UiIconButton>
        <h2 class="min-w-[8rem] flex-1 truncate text-lg font-semibold">{{ title }}</h2>
        <!-- A page's own controls (components/fun/page-tools.ts). -->
        <div
          :id="FUN_TOOLS_ID"
          class="flex min-w-0 flex-wrap items-center gap-2 empty:hidden max-sm:w-full"
        />
      </div>
      <!-- Per account too: a page keeps its own state (a roll, what was set). -->
      <component :is="page.component" :key="`${page.slug}:${host.accountId}`" />
    </template>

    <div
      v-else
      class="grid grid-cols-2 gap-2 sm:grid-cols-[repeat(auto-fill,minmax(15rem,1fr))] sm:gap-3"
    >
      <FunCard
        v-for="entry in FUN_PAGES"
        :key="entry.slug"
        :to="host.page(entry.slug)"
        :title="$t(`fun.pages.${entry.label}.title`)"
        :pitch="
          host.roster || entry.label !== 'teamRandomizer'
            ? $t(`fun.pages.${entry.label}.pitch`)
            : $t('fun.publicPitch')
        "
        :icon="entry.icon"
        :is-new="isNewPage(entry, now)"
      />
    </div>
  </div>
</template>
