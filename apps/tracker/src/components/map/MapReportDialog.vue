<script setup lang="ts">
import {
  MAP_REPORT_LIMITS,
  MAP_REPORT_REASONS,
  type MapReportContext,
  type MapReportReason,
  type MapReportSource,
} from '@gdt/shared/map-reports'
import { computed, ref, watch } from 'vue'
import { Check } from 'lucide-vue-next'
import { ApiRequestError } from '@/api/error'
import { requestJson } from '@/api/http'
import FilterChip from '@/components/ui/FilterChip.vue'
import UiButton from '@/components/ui/UiButton.vue'
import UiModal from '@/components/ui/UiModal.vue'
import { t } from '@/i18n'
import { formatNumber } from '@/lib/format'
import { useFeedback } from '@/stores/feedback'

/** The point a report names and what its card showed (MapPage builds it from the selection). */
export interface MapReportSubject {
  accountId: number | null
  scene: number
  pointId: number
  source: MapReportSource
  kind: string
  x: number
  z: number
  floor: number | null
  context: MapReportContext
}

/**
 * "Report this point" (the card's Report button, signed in): one reason as
 * chips (a tick on the picked one, never colour alone), an optional note with
 * its counter like the comment box, Cancel / Send. After Send a toast says
 * it went; the server keeps one open report per user and point a day
 * (worker/routes/map-reports.ts). The subject is copied when the dialog opens.
 */
const props = defineProps<{ open: boolean; subject: MapReportSubject | null }>()
const emit = defineEmits<{ close: [] }>()

const feedback = useFeedback()
const reason = ref<MapReportReason | null>(null)
const note = ref('')
const busy = ref(false)
let held: MapReportSubject | null = null

watch(
  () => props.open,
  (open) => {
    if (!open) return
    held = props.subject
    reason.value = null
    note.value = ''
  },
  { immediate: true },
)

const length = computed(() => [...note.value.trim()].length)
const tooLong = computed(() => length.value > MAP_REPORT_LIMITS.note)

async function send() {
  if (busy.value || !held || !reason.value || tooLong.value) return
  busy.value = true
  try {
    await requestJson('/api/map/reports', {
      method: 'POST',
      json: { ...held, reason: reason.value, note: note.value },
    })
    feedback.toast({ tone: 'success', title: t('map.report.sent') })
    emit('close')
  } catch (error) {
    const code = error instanceof ApiRequestError ? error.code : ''
    if (code === 'reports_blocked') {
      feedback.toast({ tone: 'danger', title: t('map.report.blocked') })
    } else if (code === 'invalid_report') {
      feedback.toast({
        tone: 'danger',
        title: t('map.report.tooLong', { n: MAP_REPORT_LIMITS.note }),
      })
    } else {
      feedback.error(t('map.report.failed'), error)
    }
  } finally {
    busy.value = false
  }
}
</script>

<template>
  <UiModal :open="open" :title="$t('map.report.title')" size="md" @close="emit('close')">
    <form id="map-report" class="flex flex-col gap-4" @submit.prevent="send">
      <fieldset class="flex flex-col gap-2">
        <legend class="mb-2 text-sm font-medium">{{ $t('map.report.reason') }}</legend>
        <div role="radiogroup" :aria-label="$t('map.report.reason')" class="flex flex-wrap gap-2">
          <FilterChip
            v-for="value in MAP_REPORT_REASONS"
            :key="value"
            radio
            :pressed="reason === value"
            @toggle="reason = value"
          >
            <Check v-if="reason === value" class="size-4" aria-hidden="true" />
            {{ $t(`map.report.reasons.${value}`) }}
          </FilterChip>
        </div>
      </fieldset>
      <label class="flex flex-col gap-2">
        <span class="text-sm font-medium">{{ $t('map.report.note') }}</span>
        <textarea
          v-model="note"
          rows="3"
          :placeholder="$t('map.report.notePlaceholder')"
          class="min-h-20 w-full resize-y rounded-md border border-border-strong bg-surface-sunken px-2.5 py-2 text-sm text-text-primary placeholder:text-text-muted"
        />
        <span
          class="tabular self-start text-sm"
          :class="tooLong ? 'font-semibold text-danger-text' : 'text-text-muted'"
        >
          {{ formatNumber(length) }} / {{ formatNumber(MAP_REPORT_LIMITS.note) }}
        </span>
      </label>
    </form>

    <template #footer>
      <UiButton variant="ghost" @click="emit('close')">{{ $t('map.report.cancel') }}</UiButton>
      <UiButton
        type="submit"
        form="map-report"
        variant="primary"
        :loading="busy"
        :disabled="!reason || tooLong"
      >
        {{ $t('map.report.send') }}
      </UiButton>
    </template>
  </UiModal>
</template>
