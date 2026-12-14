<script setup lang="ts">
import type { MapGuide, MapGuideResponse } from '@gdt/shared/map-guide'
import { computed, ref, watch } from 'vue'
import { ExternalLink } from 'lucide-vue-next'
import { requestJson } from '@/api/http'
import { t } from '@/i18n'
import { locale } from '@/i18n/locale'
import { formatDate } from '@/lib/format'
import { hoyolabLang } from '@/data/map-model'

/**
 * A seed marker's guide from HoYoLAB's map, under the point card (1.21.26,
 * the user's pick B on https://claude.ai/artifact/6nQ7G4zuiEfT5GtEJt95iG):
 * the picture, the text and who wrote it, asked for whenever the card opens.
 * The Worker forwards the request and keeps nothing (routes/map-guide.ts);
 * the picture comes straight from HoYoverse's host. A point HoYoLAB has no
 * guide for, a failure or a slow answer shows nothing at all.
 */
const props = defineProps<{
  scene: number
  n: number
  /** "Open on HoYoLAB" for this spot (map-model.ts hoyolabLink), null when the map has no twin. */
  hoyolab: string | null
}>()

const guide = ref<MapGuide | null>(null)
const loading = ref(false)
const pictureFailed = ref(false)

let asked = 0
async function load() {
  const mine = ++asked
  guide.value = null
  pictureFailed.value = false
  loading.value = true
  try {
    const answer = await requestJson<MapGuideResponse>(
      `/api/map/guide/${props.scene}/${props.n}?lang=${hoyolabLang(locale.value)}`,
    )
    if (mine === asked) guide.value = answer.guide
  } catch {
    // Nothing shown: the card stays as it was.
  } finally {
    if (mine === asked) loading.value = false
  }
}

watch(() => [props.scene, props.n, locale.value] as const, load, { immediate: true })

const creditTitle = computed(() => {
  const g = guide.value
  if (!g) return ''
  return [
    g.credits?.length ? t('map.guide.credits', { names: g.credits.join(', ') }) : '',
    g.updated
      ? t('map.guide.updated', { date: formatDate(Date.parse(`${g.updated}T00:00:00Z`)) })
      : '',
    t('map.guide.notSaved'),
  ]
    .filter(Boolean)
    .join('\n')
})
const showPicture = computed(() => !!guide.value?.picture && !pictureFailed.value)
</script>

<template>
  <section
    v-if="loading || guide"
    :aria-label="$t('map.guide.title')"
    class="flex min-w-0 flex-col gap-2.5 border-t border-border-default px-5 py-3.5 max-lg:px-4"
    :aria-busy="loading"
  >
    <div class="flex min-w-0 items-center justify-between gap-2">
      <h3 class="font-semibold">{{ $t('map.guide.title') }}</h3>
      <a
        v-if="hoyolab"
        :href="hoyolab"
        target="_blank"
        rel="noopener noreferrer"
        class="flex items-center gap-1 text-sm text-accent-text hover:underline"
      >
        {{ $t('map.guide.from') }}
        <ExternalLink class="size-3.5" aria-hidden="true" />
      </a>
    </div>

    <template v-if="loading">
      <div class="aspect-video w-full animate-pulse rounded-lg bg-surface-sunken" />
      <div class="h-4 w-2/3 animate-pulse rounded bg-surface-sunken" />
    </template>

    <template v-else-if="guide">
      <a
        v-if="showPicture"
        :href="guide.picture"
        target="_blank"
        rel="noopener noreferrer"
        :title="$t('map.guide.picture')"
        class="block overflow-hidden rounded-lg border border-border-default"
      >
        <img
          :src="guide.picture"
          alt=""
          loading="lazy"
          referrerpolicy="no-referrer"
          class="aspect-video w-full object-cover"
          @error="pictureFailed = true"
        />
      </a>
      <p v-if="guide.text" class="text-sm break-words whitespace-pre-line text-text-primary">
        {{ guide.text }}
      </p>
      <p class="text-xs text-text-muted" :title="creditTitle">
        {{ guide.author ? $t('map.guide.by', { name: guide.author }) : $t('map.guide.from') }}
      </p>
    </template>
  </section>
</template>
