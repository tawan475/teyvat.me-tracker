<script setup lang="ts">
import { computed, ref, useTemplateRef } from 'vue'
import { ChevronsUpDown } from 'lucide-vue-next'
import UiPopover from '@/components/ui/UiPopover.vue'
import UiSegmented from '@/components/ui/UiSegmented.vue'
import { t } from '@/i18n'

/**
 * The map switcher in the bar (design E): from xl a segmented row of the
 * first maps plus "More" for the rest; below it one select-like button that
 * opens the list (E-phone). Both pick through the same list.
 */
const props = defineProps<{
  maps: readonly { id: string; name: string }[]
}>()
const model = defineModel<string>({ required: true })

/** Maps the segmented row shows; the rest sit behind "More". */
const ROW = 4
const MORE = '\u0000more'

const listOpen = ref(false)
const anchor = ref<HTMLElement | null>(null)
const row = useTemplateRef<HTMLElement>('row')
const button = useTemplateRef<HTMLElement>('button')
/** Which list the popover shows: every map (the button) or the rest (More). */
const listAll = ref(true)

const current = computed(() => props.maps.find((m) => m.id === model.value))
const rest = computed(() => props.maps.slice(ROW))
const restCurrent = computed(() => rest.value.find((m) => m.id === model.value))

const options = computed(() => [
  ...props.maps.slice(0, ROW).map((m) => ({ value: m.id, label: m.name })),
  ...(rest.value.length
    ? [{ value: MORE, label: restCurrent.value?.name ?? t('common.more') }]
    : []),
])

/** The segmented row's value: the current map, or More while one of the rest is shown. */
const rowValue = computed<string>({
  get: () => (restCurrent.value ? MORE : model.value),
  set: (value) => {
    if (value !== MORE) {
      model.value = value
      return
    }
    listAll.value = false
    anchor.value = row.value
    listOpen.value = true
  },
})

/** A click on More while it is already chosen (a map of the rest shown) opens the list again. */
function onRowClick(event: MouseEvent) {
  const radios = row.value?.querySelectorAll('[role="radio"]')
  const last = radios?.[radios.length - 1]
  if (
    !restCurrent.value ||
    !last ||
    !(event.target as Element).closest('[role="radio"]')?.isSameNode(last)
  )
    return
  listAll.value = false
  anchor.value = row.value
  listOpen.value = true
}

function openAll() {
  listAll.value = true
  anchor.value = button.value
  listOpen.value = true
}

function pick(id: string) {
  model.value = id
  listOpen.value = false
}
</script>

<template>
  <div class="flex min-w-0 items-center">
    <div
      ref="row"
      class="scroll-hide scroll-fade-x min-w-0 overflow-x-auto whitespace-nowrap max-xl:hidden"
      @click="onRowClick"
    >
      <UiSegmented v-model="rowValue" :label="$t('map.pickMap')" :options="options" />
    </div>
    <button
      ref="button"
      type="button"
      class="inline-flex min-h-9 min-w-0 items-center gap-1.5 rounded-lg border border-border-default bg-surface-raised px-2.5 text-sm font-medium text-text-primary shadow-sm hover:bg-surface-overlay xl:hidden"
      aria-haspopup="dialog"
      :aria-label="`${$t('map.pickMap')}: ${current?.name ?? ''}`"
      @click="openAll"
    >
      <span class="truncate">{{ current?.name }}</span>
      <ChevronsUpDown class="size-4 shrink-0 text-text-muted" aria-hidden="true" />
    </button>
    <UiPopover
      :open="listOpen"
      :anchor="anchor"
      :label="$t('map.pickMap')"
      :focus="false"
      @close="listOpen = false"
    >
      <div role="radiogroup" :aria-label="$t('map.pickMap')" class="flex min-w-56 flex-col gap-1">
        <button
          v-for="m in listAll ? maps : rest"
          :key="m.id"
          type="button"
          role="radio"
          :aria-checked="m.id === model"
          class="flex min-h-10 items-center rounded-md px-3 text-left text-sm"
          :class="
            m.id === model
              ? 'bg-surface-overlay font-semibold text-accent-text'
              : 'text-text-secondary hover:bg-surface-overlay hover:text-text-primary'
          "
          @click="pick(m.id)"
        >
          {{ m.name }}
        </button>
      </div>
    </UiPopover>
  </div>
</template>
