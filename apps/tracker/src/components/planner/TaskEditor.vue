<script setup lang="ts">
import type { CustomTask, TaskMode } from '@gdt/shared'
import { computed, ref, watch } from 'vue'
import { Trash2 } from 'lucide-vue-next'
import UiButton from '@/components/ui/UiButton.vue'
import UiField from '@/components/ui/UiField.vue'
import UiInput from '@/components/ui/UiInput.vue'
import UiModal from '@/components/ui/UiModal.vue'
import UiSegmented from '@/components/ui/UiSegmented.vue'
import UiSelect from '@/components/ui/UiSelect.vue'
import { t } from '@/i18n'
import { weekdayShort } from './farm-format'
import NoteInput from './NoteInput.vue'
import { weekdayOf } from './tasks'

/**
 * A task of the player's own (Seelie's custom tasks): name, every 1–7 days,
 * the day it is next due (today or the next six), whether it repeats from
 * that rhythm or from the day it was done, and a note. Or a timer: back so
 * many hours and minutes after it was done. Saved by its button;
 * an existing one can be deleted.
 */
const props = defineProps<{
  open: boolean
  /** The task to edit; null adds one. */
  task: CustomTask | null
  /** Its due day (a day number); for a new one, ignored. */
  due: number | null
  /** Today's game day (a day number). */
  today: number
}>()
const emit = defineEmits<{
  close: []
  save: [task: CustomTask, due: number]
  remove: []
}>()

const name = ref('')
const every = ref(1)
const start = ref(0)
const mode = ref<TaskMode>('original')
const note = ref('')
const nameInvalid = ref(false)
const kind = ref<'days' | 'timer'>('days')
const hours = ref('')
const minutes = ref('')
const timeInvalid = ref(false)
/** The longest timer, as the API takes it: 30 days. */
const MAX_MINUTES = 43_200

watch(
  () => props.open,
  (open) => {
    if (!open) return
    name.value = props.task?.name ?? ''
    every.value = props.task?.every ?? 1
    mode.value = props.task?.mode ?? 'original'
    note.value = props.task?.note ?? ''
    // An overdue task starts today again; a later one keeps its day (up to six days out).
    start.value = props.due === null ? 0 : Math.max(0, Math.min(6, props.due - props.today))
    nameInvalid.value = false
    timeInvalid.value = false
    const timer = props.task?.minutes
    kind.value = timer ? 'timer' : 'days'
    hours.value = timer ? String(Math.floor(timer / 60)) : '23'
    minutes.value = timer ? String(timer % 60) : '0'
  },
  { immediate: true },
)

const KINDS = computed(() => [
  { value: 'days' as const, label: t('planner.taskEditor.days') },
  { value: 'timer' as const, label: t('planner.taskEditor.timer') },
])
/** Digits only; an empty box counts as 0, anything else is not a time. */
const whole = (text: string) => (/^\d*$/.test(text.trim()) ? Number(text.trim()) : NaN)

const everyOptions = computed(() =>
  Array.from({ length: 7 }, (_, i) => ({
    value: i + 1,
    label:
      i === 0 ? t('planner.taskEditor.everyDay') : t('planner.taskEditor.everyDays', { n: i + 1 }),
  })),
)
const startOptions = computed(() =>
  Array.from({ length: 7 }, (_, i) => ({
    value: i,
    label:
      i === 0
        ? t('planner.taskEditor.today', { day: weekdayShort(weekdayOf(props.today)) })
        : i === 1
          ? t('planner.taskEditor.tomorrow', { day: weekdayShort(weekdayOf(props.today + 1)) })
          : weekdayShort(weekdayOf(props.today + i)),
  })),
)
const MODES = computed(() => [
  {
    value: 'original' as const,
    label: t('planner.taskEditor.startDay'),
    title: t('planner.taskEditor.startDayTitle'),
  },
  {
    value: 'completed' as const,
    label: t('planner.taskEditor.doneDay'),
    title: t('planner.taskEditor.doneDayTitle'),
  },
])

function save() {
  const n = name.value.trim().slice(0, 80)
  if (!n) {
    nameInvalid.value = true
    return
  }
  const text = note.value.trim().slice(0, 1000)
  if (kind.value === 'timer') {
    const total = whole(hours.value) * 60 + whole(minutes.value)
    if (!(total >= 1 && total <= MAX_MINUTES)) {
      timeInvalid.value = true
      return
    }
    emit(
      'save',
      { name: n, every: 1, mode: 'completed', minutes: total, ...(text ? { note: text } : {}) },
      props.today,
    )
    return
  }
  emit(
    'save',
    { name: n, every: every.value, mode: mode.value, ...(text ? { note: text } : {}) },
    // Unchanged day pick on an overdue task: leave it where it is.
    props.due !== null && props.due < props.today && start.value === 0
      ? props.due
      : props.today + start.value,
  )
}
</script>

<template>
  <UiModal
    :open="open"
    :title="task ? $t('planner.taskEditor.task') : $t('planner.taskEditor.newTask')"
    @close="emit('close')"
  >
    <form id="task-form" class="flex flex-col gap-4" @submit.prevent="save">
      <UiField
        :label="$t('planner.custom.name')"
        :error="nameInvalid ? $t('planner.taskEditor.nameIt') : undefined"
      >
        <template #default="{ id, describedBy }">
          <UiInput
            :id="id"
            v-model="name"
            maxlength="80"
            autofocus
            autocomplete="off"
            :invalid="nameInvalid"
            :aria-describedby="describedBy"
          />
        </template>
      </UiField>
      <UiSegmented
        v-model="kind"
        class="self-start"
        :options="KINDS"
        :label="$t('planner.taskEditor.repeats')"
      />
      <div v-if="kind === 'timer'" class="flex flex-col gap-1">
        <div class="grid grid-cols-2 gap-3">
          <label class="flex min-w-0 flex-col gap-1">
            <span class="text-sm text-text-secondary">{{ $t('planner.taskEditor.hours') }}</span>
            <UiInput
              v-model="hours"
              inputmode="numeric"
              maxlength="3"
              autocomplete="off"
              :invalid="timeInvalid"
              @update:model-value="timeInvalid = false"
            />
          </label>
          <label class="flex min-w-0 flex-col gap-1">
            <span class="text-sm text-text-secondary">{{ $t('planner.taskEditor.minutes') }}</span>
            <UiInput
              v-model="minutes"
              inputmode="numeric"
              maxlength="4"
              autocomplete="off"
              :invalid="timeInvalid"
              @update:model-value="timeInvalid = false"
            />
          </label>
        </div>
        <p v-if="timeInvalid" class="text-sm text-danger-text" role="alert">
          {{ $t('planner.taskEditor.timeIt') }}
        </p>
      </div>
      <div v-else class="grid grid-cols-2 gap-3">
        <label class="flex min-w-0 flex-col gap-1">
          <span class="text-sm text-text-secondary">{{ $t('planner.taskEditor.repeats') }}</span>
          <UiSelect v-model="every" :options="everyOptions" />
        </label>
        <label class="flex min-w-0 flex-col gap-1">
          <span class="text-sm text-text-secondary">{{
            task ? $t('planner.taskEditor.next') : $t('planner.taskEditor.starts')
          }}</span>
          <UiSelect v-model="start" :options="startOptions" />
        </label>
      </div>
      <div v-if="kind === 'days'" class="flex flex-wrap items-center justify-between gap-2">
        <span class="text-sm text-text-secondary">{{ $t('planner.taskEditor.countsFrom') }}</span>
        <UiSegmented v-model="mode" :options="MODES" :label="$t('planner.taskEditor.countsFrom')" />
      </div>
      <NoteInput v-model="note" />
    </form>
    <template #footer>
      <UiButton
        v-if="task"
        variant="ghost"
        class="mr-auto text-danger-text"
        @click="emit('remove')"
      >
        <Trash2 class="size-4" aria-hidden="true" />
        {{ $t('planner.common.delete') }}
      </UiButton>
      <UiButton @click="emit('close')">{{ $t('planner.common.cancel') }}</UiButton>
      <UiButton variant="primary" type="submit" form="task-form">{{
        $t('planner.common.save')
      }}</UiButton>
    </template>
  </UiModal>
</template>
