<script setup lang="ts">
import { gameIcon } from '@/lib/assets'

export interface NamecardEntry {
  id: number
  name: string
  /** The card's picture (a game image name), '' for none. */
  icon: string
  have: boolean
  /** A page to open in a new tab (the wiki's page for the card). */
  href?: string
}

/**
 * Namecards as their pictures (the user's pick, design B): the name under
 * each; a dashed outline, a faded picture and the word "Missing" on the ones
 * not owned (no tick on the owned: the user's call), so the two never differ
 * by colour alone. The picture grows a little under the pointer and a card
 * with `href` opens it.
 */
defineProps<{ entries: readonly NamecardEntry[]; label: string }>()

const failed = (event: Event) => {
  ;(event.target as HTMLImageElement).hidden = true
}
</script>

<template>
  <ul
    class="grid gap-x-3 gap-y-4 [--card:9.5rem] sm:[--card:12rem]"
    style="grid-template-columns: repeat(auto-fill, minmax(min(100%, var(--card)), 1fr))"
    :aria-label="label"
  >
    <li
      v-for="entry in entries"
      :key="entry.id"
      class="min-w-0 [content-visibility:auto] [contain-intrinsic-size:auto_8rem]"
    >
      <component
        :is="entry.href ? 'a' : 'div'"
        :href="entry.href"
        :target="entry.href ? '_blank' : undefined"
        :rel="entry.href ? 'noopener noreferrer' : undefined"
        class="group flex min-w-0 flex-col gap-1.5 rounded-lg focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-accent"
        :title="entry.name"
      >
        <div
          class="relative aspect-[21/10] overflow-hidden rounded-lg bg-surface-sunken"
          :class="
            entry.have
              ? 'border border-border-default'
              : 'border-2 border-dashed border-border-strong'
          "
        >
          <img
            v-if="entry.icon && gameIcon(entry.icon)"
            :src="gameIcon(entry.icon)"
            alt=""
            loading="lazy"
            decoding="async"
            class="size-full object-cover transition-transform duration-200 ease-out group-hover:scale-110 group-focus-visible:scale-110 motion-reduce:transition-none"
            :class="!entry.have && 'opacity-35 grayscale'"
            @error="failed"
          />
          <span v-if="entry.have" class="sr-only">{{
            $t('collections.spincrystals.filters.have')
          }}</span>
          <span
            v-else
            class="absolute bottom-1.5 left-1.5 rounded-sm bg-surface-raised px-1.5 py-0.5 text-xs text-text-secondary"
            >{{ $t('collections.spincrystals.filters.missing') }}</span
          >
        </div>
        <span
          class="truncate text-sm"
          :class="entry.have ? 'font-medium text-text-primary' : 'text-text-muted'"
          >{{ entry.name }}</span
        >
      </component>
    </li>
  </ul>
</template>
