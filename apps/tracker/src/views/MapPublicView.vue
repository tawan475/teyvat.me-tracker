<script setup lang="ts">
import { computed, defineAsyncComponent, ref } from 'vue'
import { useRoute } from 'vue-router'
import { Globe, Moon, Sun } from 'lucide-vue-next'
import MapPage from '@/components/map/MapPage.vue'
import AppearanceControls from '@/components/settings/AppearanceControls.vue'
import UiButton from '@/components/ui/UiButton.vue'
import UiIconButton from '@/components/ui/UiIconButton.vue'
import UiModal from '@/components/ui/UiModal.vue'
import { LANGUAGE_NAMES } from '@/i18n/language-names'
import { locale } from '@/i18n/locale'
import { applyTheme, resolvedTheme } from '@/lib/theme'
import { useSession } from '@/stores/session'

/**
 * The interactive map at `/map` (docs/plans/interactive-map.md, phase 1;
 * design E), open signed out, built like the public Fun pages: signed out,
 * the whole window under one slim solid bar in the app's own look (brand,
 * "/ Map", the map switcher, "Saved in this browser", language, theme,
 * Sign in; on a phone Sign in sits in the menu sheet), the visitor's theme; signed in, the same address inside the
 * app's frame over the account last opened (MapAppFrame, whose code loads
 * only then). Never the landing's look.
 */
const MapAppFrame = defineAsyncComponent(() => import('./MapAppFrame.vue'))
const route = useRoute()
const session = useSession()
const languageOpen = ref(false)

const signedIn = computed(() => session.status === 'signed-in')
const signIn = computed(() => ({ path: '/login', query: { next: route.fullPath } }))
const languageName = computed(() => LANGUAGE_NAMES[locale.value])
const theme = resolvedTheme
const toggleTheme = () => applyTheme(theme.value === 'dark' ? 'light' : 'dark')
</script>

<template>
  <MapAppFrame v-if="signedIn" />
  <div v-else>
    <MapPage :account="null" frame="public">
      <template #start>
        <RouterLink
          to="/"
          class="flex shrink-0 items-center gap-2 rounded-md text-lg font-bold whitespace-nowrap"
          :aria-label="'Teyvat.me'"
        >
          <span class="brand-spark text-paimon" aria-hidden="true">✦</span>
          <span class="max-sm:hidden">Teyvat.me</span>
        </RouterLink>
        <span class="text-text-muted max-md:hidden" aria-hidden="true">/</span>
        <span class="shrink-0 font-semibold max-md:hidden">{{ $t('shell.page.map') }}</span>
      </template>
      <template #end>
        <button
          type="button"
          class="inline-flex min-h-10 shrink-0 items-center gap-2 rounded-md px-2.5 text-sm font-medium text-text-secondary transition-colors hover:bg-surface-overlay hover:text-text-primary"
          aria-haspopup="dialog"
          :aria-label="`${$t('settings.appearance.language')}: ${languageName}`"
          :title="$t('settings.appearance.language')"
          @click="languageOpen = true"
        >
          <Globe class="size-5 shrink-0" aria-hidden="true" />
        </button>
        <UiIconButton
          :label="theme === 'dark' ? $t('shell.lightTheme') : $t('shell.darkTheme')"
          @click="toggleTheme"
        >
          <Moon v-if="theme === 'dark'" class="size-5" aria-hidden="true" />
          <Sun v-else class="size-5" aria-hidden="true" />
        </UiIconButton>
        <!-- Below sm, Sign in moves into the menu sheet (MapPage), as on the Fun pages. -->
        <UiButton :to="signIn" variant="primary" size="sm" class="max-sm:hidden">{{
          $t('common.signIn')
        }}</UiButton>
      </template>
    </MapPage>

    <UiModal
      :open="languageOpen"
      :title="$t('settings.appearance.language')"
      @close="languageOpen = false"
    >
      <AppearanceControls language-only />
    </UiModal>
  </div>
</template>

<style scoped>
.brand-spark {
  filter: drop-shadow(0 0 8px var(--color-paimon-glow));
}
</style>
