<script setup lang="ts">
import { computed, ref } from 'vue'
import type { EventBanner } from '@/data/wish-history'
import { t } from '@/i18n'
import { bannerTitle } from '@/data/wish-banner-names'
import { bannerArt, bannerArtFallback } from './banner-card'

/**
 * A banner's official art (both banners of a double run), each opening in
 * its own tab (the user's ask, 2026-11-04). Shown on an opened banner with
 * or without wishes (BannerRunStats, WishBannerHistory). Nothing is drawn
 * for a banner whose art gi-cdn doesn't have, or when every picture fails.
 */
const props = defineProps<{ banner: EventBanner }>()

const arts = computed(() => {
  const b = props.banner
  const second = b.kind === 'character' && b.name400
  // '' = art gi-cdn doesn't have yet: left out, like art that fails.
  return [
    {
      src: bannerArt(b),
      alt: b.kind === 'weapon' ? t('wishes.banners.weapon.title') : bannerTitle(b.name),
    },
    ...(second ? [{ src: bannerArt(b, true), alt: bannerTitle(b.name400) }] : []),
  ].filter((art) => art.src)
})
/** Art that failed to load (a banner the CDN doesn't have yet) is left out. */
const failed = ref<ReadonlySet<string>>(new Set())
const shown = computed(() => arts.value.filter((art) => !failed.value.has(art.src)))
/**
 * The language's art that failed shows the English one instead (`@error`);
 * English failing leaves the art out.
 */
function fail(event: Event, src: string) {
  const img = event.target as HTMLImageElement
  const english = bannerArtFallback(img.src)
  if (english) {
    // The English art loads in this <img>: it shows the loading look again (lib/image-loading).
    delete img.dataset.loaded
    img.src = english
  } else failed.value = new Set([...failed.value, src])
}
</script>

<template>
  <div v-if="shown.length > 0" class="flex min-w-0 flex-wrap gap-3">
    <a
      v-for="art in shown"
      :key="art.src"
      :href="art.src"
      target="_blank"
      rel="noopener"
      :title="art.alt"
      class="aspect-[16/9] min-w-0 flex-[1_1_16rem] overflow-hidden rounded-xl shadow-sm"
    >
      <img
        :src="art.src"
        :alt="art.alt"
        class="size-full object-cover object-left"
        @error="fail($event, art.src)"
      />
    </a>
  </div>
</template>
