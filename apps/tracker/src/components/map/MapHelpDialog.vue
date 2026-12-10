<script setup lang="ts">
import { computed, ref, watch } from 'vue'
import { ArrowRight, Check, Download, Eye, ListChecks, Monitor } from 'lucide-vue-next'
import UiButton from '@/components/ui/UiButton.vue'
import UiModal from '@/components/ui/UiModal.vue'
import { CAPTURE_DOWNLOAD_URL } from '@/lib/capture-app'
import { formatNumber } from '@/lib/format'
import { helpStep, MAP_HELP_STEPS } from '@/data/map-help'

/**
 * The map's walk-through (T24, the user's pick B, about Teyvat.me Capture
 * marking and unmarking chests): four steps, a small drawing each (inline
 * SVG and the kit's own shapes, no game art), dots, Skip / Back / Next /
 * Got it. A bottom sheet on phones (UiModal `sheet`). Loaded only when it
 * opens (MapPage's `defineAsyncComponent`).
 */
const props = defineProps<{ open: boolean }>()
const emit = defineEmits<{ close: [] }>()

const step = ref(0)
// Every opening starts at step 1 (the "?" button too).
watch(
  () => props.open,
  (open) => {
    if (open) step.value = 0
  },
  { immediate: true },
)
const last = computed(() => step.value === MAP_HELP_STEPS - 1)
const go = (delta: number) => (step.value = helpStep(step.value, delta))
const steps = Array.from({ length: MAP_HELP_STEPS }, (_, i) => i)
</script>

<template>
  <UiModal :open="open" :title="$t('map.help.title')" sheet @close="emit('close')">
    <template #heading>
      <h2 class="mr-auto min-w-0 flex-1 truncate text-lg font-semibold">
        {{ $t('map.help.title') }}
      </h2>
      <span class="tabular mx-1 text-sm text-text-muted">
        {{
          $t('map.help.stepOf', { n: formatNumber(step + 1), total: formatNumber(MAP_HELP_STEPS) })
        }}
      </span>
    </template>

    <div class="grid gap-3" aria-live="polite">
      <!-- The drawing: decoration only, the text below says it all. -->
      <div
        class="grid h-40 place-items-center overflow-hidden rounded-xl bg-surface-overlay px-3"
        aria-hidden="true"
      >
        <!-- 1: a chest opened in game turns Opened on the map, with what you got. -->
        <div v-if="step === 0" class="flex items-center gap-3">
          <div class="grid justify-items-center gap-1 text-xs text-text-secondary">
            <span class="relative grid size-16 place-items-center text-text-primary">
              <Monitor class="size-16" stroke-width="1.5" />
              <svg viewBox="0 0 24 24" class="absolute top-[0.9rem] size-6 help-ic">
                <path d="M4 11h16v8H4z" />
                <path d="M4 11 6 5h12l2 6" />
                <path d="M10 14h4v2h-4z" />
              </svg>
            </span>
            {{ $t('map.help.inGame') }}
          </div>
          <ArrowRight class="size-6 shrink-0 text-text-muted" />
          <div class="grid justify-items-center gap-1.5 text-xs text-text-secondary">
            <span class="help-pin">
              <svg viewBox="0 0 24 24" class="size-4 help-ic">
                <path d="M3 10h18v10H3z" />
                <path d="M3 10V9a5 5 0 0 1 5-5h8a5 5 0 0 1 5 5v1" />
                <path d="M10 13h4v3h-4z" />
              </svg>
              <span class="help-badge"><Check class="size-3" stroke-width="3.5" /></span>
            </span>
            <span class="help-chip font-semibold text-text-primary">
              <Check class="size-3.5" stroke-width="3" />{{ $t('map.markState.opened') }}
            </span>
            <span class="flex gap-1">
              <span v-for="i in 3" :key="i" class="help-drop" />
            </span>
          </div>
        </div>

        <!-- 2: Capture sees it still closed: back to not opened, whatever the hand mark. -->
        <div v-else-if="step === 1" class="flex items-center gap-2.5">
          <div class="grid justify-items-center gap-1.5 text-xs text-text-secondary">
            <span class="help-pin">
              <svg viewBox="0 0 24 24" class="size-4 help-ic">
                <path d="M3 10h18v10H3z" />
                <path d="M3 10V9a5 5 0 0 1 5-5h8a5 5 0 0 1 5 5v1" />
                <path d="M10 13h4v3h-4z" />
              </svg>
              <span class="help-badge"><Check class="size-3" stroke-width="3.5" /></span>
            </span>
            <span class="help-chip">
              <Check class="size-3.5" stroke-width="3" />{{ $t('map.markState.opened') }}
            </span>
          </div>
          <div class="grid justify-items-center gap-1 text-text-muted">
            <Eye class="size-6 text-text-primary" />
            <ArrowRight class="size-6" />
          </div>
          <div class="grid justify-items-center gap-1.5 text-xs text-text-secondary">
            <span class="help-pin">
              <svg viewBox="0 0 24 24" class="size-4 help-ic">
                <path d="M3 10h18v10H3z" />
                <path d="M3 10V9a5 5 0 0 1 5-5h8a5 5 0 0 1 5 5v1" />
                <path d="M10 13h4v3h-4z" />
              </svg>
            </span>
            <span class="help-chip help-dashed font-semibold text-text-primary">
              {{ $t('map.markState.notOpened') }}
            </span>
          </div>
        </div>

        <!-- 3: what Capture doesn't see: Mark found on a point, Mark all shown…, the HoYoLAB import. -->
        <div
          v-else-if="step === 2"
          class="grid w-full max-w-64 gap-1.5 rounded-lg border border-border-default bg-surface-raised p-2.5 text-xs shadow-sm"
        >
          <span class="h-2 w-24 rounded-full bg-border-strong" />
          <span
            class="inline-flex min-h-7 items-center justify-center gap-1 rounded-md bg-accent px-2 font-semibold text-accent-ink"
          >
            <Check class="size-3.5" stroke-width="3" />
            <span class="truncate">{{ $t('map.markFound') }}</span>
          </span>
          <span class="flex gap-1.5">
            <span class="help-chip min-w-0 flex-1 justify-center">
              <ListChecks class="size-3.5 shrink-0" />
              <span class="truncate">{{ $t('map.bulk.button') }}</span>
            </span>
            <span class="help-chip shrink-0">
              <Download class="size-3.5" />
              HoYoLAB
            </span>
          </span>
        </div>

        <!-- 4: Hide found and Track left per category; tracked points ringed, the far ones as edge pins. -->
        <div v-else class="flex items-center gap-4">
          <div
            class="grid gap-2 rounded-lg border border-border-default bg-surface-raised p-2.5 text-xs shadow-sm"
          >
            <span
              v-for="key in ['map.hideFound', 'map.track']"
              :key="key"
              class="flex items-center gap-2"
            >
              <span class="help-switch" />
              <span class="max-w-28 truncate">{{ $t(key) }}</span>
            </span>
          </div>
          <div
            class="relative h-24 w-28 shrink-0 rounded-lg border-2 border-dashed border-border-strong"
          >
            <span class="help-pin help-ring absolute top-8 left-6">
              <svg viewBox="0 0 24 24" class="size-4 help-ic">
                <path d="M3 10h18v10H3z" />
                <path d="M3 10V9a5 5 0 0 1 5-5h8a5 5 0 0 1 5 5v1" />
                <path d="M10 13h4v3h-4z" />
              </svg>
            </span>
            <span
              class="absolute top-4 -right-3.5 grid size-6 place-items-center rounded-full border-2 border-text-primary bg-surface-raised text-text-primary"
            >
              <ArrowRight class="size-3.5" stroke-width="3" />
            </span>
          </div>
        </div>
      </div>

      <div>
        <h3 class="text-base font-semibold">{{ $t(`map.help.s${step + 1}.title`) }}</h3>
        <p class="mt-0.5 text-sm text-text-secondary">
          <i18n-t :keypath="`map.help.s${step + 1}.text`" scope="global">
            <template #opened
              ><b class="font-semibold text-text-primary">{{
                $t('map.markState.opened')
              }}</b></template
            >
            <template #notOpened
              ><b class="font-semibold text-text-primary">{{
                $t('map.markState.notOpened')
              }}</b></template
            >
            <template #mark
              ><b class="font-semibold text-text-primary">{{ $t('map.markFound') }}</b></template
            >
            <template #all
              ><b class="font-semibold text-text-primary">{{ $t('map.bulk.button') }}</b></template
            >
            <template #hide
              ><b class="font-semibold text-text-primary">{{ $t('map.hideFound') }}</b></template
            >
            <template #track
              ><b class="font-semibold text-text-primary">{{ $t('map.track') }}</b></template
            >
          </i18n-t>
        </p>
        <a
          v-if="last"
          :href="CAPTURE_DOWNLOAD_URL"
          target="_blank"
          rel="noopener noreferrer"
          class="mt-2 inline-flex items-center gap-1 text-sm font-semibold text-accent-text hover:underline"
        >
          {{ $t('map.help.capture') }}
          <ArrowRight class="size-4" aria-hidden="true" />
        </a>
      </div>
    </div>

    <template #footer>
      <span class="mr-auto flex items-center gap-1.5 self-center" aria-hidden="true">
        <span
          v-for="i in steps"
          :key="i"
          class="h-2 rounded-full border-[1.5px]"
          :class="i === step ? 'w-5 border-accent bg-accent' : 'w-2 border-text-muted'"
        />
      </span>
      <UiButton v-if="!last" variant="ghost" @click="emit('close')">
        {{ $t('map.help.skip') }}
      </UiButton>
      <UiButton v-if="step > 0" @click="go(-1)">{{ $t('map.help.back') }}</UiButton>
      <!-- One button for Next and Got it, so the focus stays on it from step to step. -->
      <UiButton variant="primary" autofocus @click="last ? emit('close') : go(1)">
        {{ last ? $t('map.help.done') : $t('map.help.next') }}
      </UiButton>
    </template>
  </UiModal>
</template>

<style scoped>
.help-ic {
  fill: none;
  stroke: currentColor;
  stroke-width: 2;
  stroke-linecap: round;
  stroke-linejoin: round;
}
.help-pin {
  position: relative;
  display: grid;
  place-items: center;
  width: 2rem;
  height: 2rem;
  border-radius: 9999px;
  background: var(--color-surface-raised);
  border: 2px solid #fff;
  box-shadow: 0 1px 3px rgb(0 0 0 / 0.35);
  color: var(--color-text-primary);
}
.help-badge {
  position: absolute;
  top: -0.35rem;
  right: -0.45rem;
  display: grid;
  place-items: center;
  width: 1.05rem;
  height: 1.05rem;
  border-radius: 9999px;
  background: var(--color-accent);
  color: var(--color-accent-ink);
  border: 1.5px solid #fff;
}
.help-ring {
  box-shadow:
    0 0 0 3px #fff,
    0 0 0 5.5px var(--color-text-primary);
}
.help-chip {
  display: inline-flex;
  align-items: center;
  gap: 0.25rem;
  min-height: 1.5rem;
  padding: 0 0.5rem;
  border-radius: 9999px;
  border: 1px solid var(--color-border-strong);
  background: var(--color-surface-raised);
  white-space: nowrap;
}
.help-dashed {
  border-style: dashed;
}
.help-drop {
  width: 1.1rem;
  height: 1.3rem;
  border-radius: 0.25rem;
  background: var(--color-border-strong);
}
.help-switch {
  position: relative;
  flex: none;
  width: 1.9rem;
  height: 1.1rem;
  border-radius: 9999px;
  background: var(--color-accent);
}
.help-switch::after {
  content: '';
  position: absolute;
  top: 0.15rem;
  right: 0.15rem;
  width: 0.8rem;
  height: 0.8rem;
  border-radius: 9999px;
  background: #fff;
}
</style>
