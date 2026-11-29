<script setup lang="ts">
import { floorTag, type FloorChoice } from '@/data/map-page'
import { t } from '@/i18n'

/**
 * D's floor picker (design E): shown while a layer group is in view, the
 * surface and the group's floors by level (B1, B2… below, 1F, 2F… above),
 * each floor's full name from map text ("Araumi Ruins: B1") as its tooltip
 * and accessible name (D26d). Picking one sets the floor.
 */
const props = defineProps<{
  choices: readonly FloorChoice[]
  /** The group's name (its area's), '' when the game data has none. */
  name: string
}>()
const model = defineModel<number | null>({ required: true })

function label(choice: FloorChoice): string {
  if (choice.floor === null) return t('map.surface')
  const tag = floorTag(choice.level)
  return tag.below ? t('map.floorBelow', { n: tag.n }) : t('map.floorAbove', { n: tag.n })
}

function move(event: KeyboardEvent, index: number) {
  const by =
    event.key === 'ArrowDown' || event.key === 'ArrowRight'
      ? 1
      : event.key === 'ArrowUp' || event.key === 'ArrowLeft'
        ? -1
        : 0
  if (!by) return
  event.preventDefault()
  const next = props.choices[(index + by + props.choices.length) % props.choices.length]!
  model.value = next.floor
  const group = (event.currentTarget as HTMLElement).parentElement
  group?.querySelectorAll<HTMLElement>('[role="radio"]')[props.choices.indexOf(next)]?.focus()
}
</script>

<template>
  <div
    role="radiogroup"
    :aria-label="name ? $t('map.floorsOf', { name }) : $t('map.floors')"
    class="flex max-h-full max-w-[9rem] min-w-[4.5rem] flex-col gap-1 overflow-y-auto rounded-xl bg-surface-raised p-1.5 shadow-lg"
  >
    <span
      v-if="name"
      class="line-clamp-2 px-0.5 pb-0.5 text-center text-xs break-words text-text-muted"
      :title="name"
      >{{ name }}</span
    >
    <button
      v-for="(choice, index) in choices"
      :key="choice.floor ?? 'surface'"
      type="button"
      role="radio"
      :aria-checked="model === choice.floor"
      :tabindex="model === choice.floor ? 0 : -1"
      :title="choice.name || label(choice)"
      :aria-label="choice.name || undefined"
      class="inline-flex min-h-9 items-center justify-center rounded-md px-1.5 text-sm font-medium transition-[color,background-color,box-shadow] duration-150"
      :class="
        model === choice.floor
          ? 'bg-surface-overlay text-text-primary shadow-sm ring-1 ring-accent-text'
          : 'text-text-secondary hover:bg-surface-overlay/60 hover:text-text-primary'
      "
      @click="model = choice.floor"
      @keydown="move($event, index)"
    >
      <span class="truncate">{{ label(choice) }}</span>
    </button>
  </div>
</template>
