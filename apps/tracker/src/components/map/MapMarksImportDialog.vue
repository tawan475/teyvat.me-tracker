<script setup lang="ts">
import { computed, ref, shallowRef, watch } from 'vue'
import { useRoute } from 'vue-router'
import { ExternalLink, FileJson, FileUp } from 'lucide-vue-next'
import type { AccountResponse, MapMarksImportResponse } from '@gdt/shared'
import { api } from '@/api'
import { ApiRequestError } from '@/api/error'
import { isDemoAccount } from '@/api/inspect'
import UiButton from '@/components/ui/UiButton.vue'
import UiModal from '@/components/ui/UiModal.vue'
import {
  HOYOLAB_MAP_IDS,
  MAP_IMPORT_LIMITS,
  combineMarkImports,
  importedCount,
  markListUrl,
  readMarkImport,
  type MarkImportPart,
  type MarkImportRefusal,
} from '@/data/map-marks-import'
import { t } from '@/i18n'
import { formatNumber } from '@/lib/format'
import { isGuestAccount } from '@/local/guest-id'

/**
 * Imports the player's own marks from HoYoLAB's interactive map (README "Map
 * marks and chests"): the steps with one link per map, then the saved files
 * or copied text, dropped, picked or pasted (several at once). Read in the
 * browser (data/map-marks-import.ts): only the (map id, point id) pairs are
 * sent, and the server matches them to our markers. An input that looks like
 * a sign-in credential is refused whole and kept nowhere. Signed out, as a
 * guest or on the demo it says an account is needed (the matching runs on
 * our server).
 */
const props = defineProps<{
  open: boolean
  account: AccountResponse | null
  /** Our names of HoYoLAB's maps, by their map id (missing ones show the id). */
  mapNames: ReadonlyMap<number, string>
}>()
const emit = defineEmits<{ close: []; imported: [] }>()

const route = useRoute()
const needsAccount = computed(
  () => !props.account || isGuestAccount(props.account.id) || isDemoAccount(props.account.id),
)
const links = computed(() =>
  HOYOLAB_MAP_IDS.map((id) => ({
    id,
    name: props.mapNames.get(id) ?? `HoYoLAB ${id}`,
    url: markListUrl(id),
  })),
)

interface Input {
  name: string
  part: MarkImportPart
}
const input = ref<HTMLInputElement>()
const dragging = ref(false)
const inputs = shallowRef<Input[]>([])
const failure = ref('')
const saving = ref(false)
const result = ref<MapMarksImportResponse | null>(null)
let pasted = 0

const plan = computed(() => combineMarkImports(inputs.value.map((i) => i.part)))
const marksText = (n: number) => t('map.import.marks', { n: formatNumber(n) }, n)

function reset() {
  inputs.value = []
  failure.value = ''
  result.value = null
  dragging.value = false
  pasted = 0
}
// Cleared on open and on close: the parsed pairs and file names are kept no longer than the dialog.
watch(
  () => props.open,
  () => reset(),
)

function refusal(name: string, refused: MarkImportRefusal): string {
  const why =
    refused.code === 'credential'
      ? t('map.import.refused.credential')
      : refused.code === 'retcode'
        ? t('map.import.refused.retcode', { message: refused.message || String(refused.retcode) })
        : refused.code === 'tooBig'
          ? t('map.import.refused.tooBig', {
              mb: formatNumber(MAP_IMPORT_LIMITS.fileBytes / 1024 / 1024),
            })
          : refused.code === 'tooMany'
            ? t('map.import.refused.tooMany', { n: formatNumber(MAP_IMPORT_LIMITS.marks) })
            : t('map.import.refused.unknown')
  return `${name}: ${why}`
}

/** Reads one input; a refused one is dropped (never kept, never sent). */
function add(name: string, text: string) {
  result.value = null
  const read = readMarkImport(text)
  if (!read.ok) {
    failure.value = refusal(name, read.refused)
    return
  }
  const next = [...inputs.value, { name, part: read.part }]
  if (!combineMarkImports(next.map((i) => i.part))) {
    failure.value = refusal(name, { code: 'tooMany' })
    return
  }
  failure.value = ''
  inputs.value = next
}

async function addFiles(files: FileList | undefined | null) {
  // Taken now: the picker's list empties when its input is cleared.
  for (const file of [...(files ?? [])]) {
    // A file over the limit is refused unread.
    if (file.size > MAP_IMPORT_LIMITS.fileBytes) {
      failure.value = refusal(file.name, { code: 'tooBig' })
      continue
    }
    add(file.name, await file.text())
  }
}

function onPick(event: Event) {
  const target = event.target as HTMLInputElement
  void addFiles(target.files)
  target.value = ''
}
function onDrop(event: DragEvent) {
  dragging.value = false
  void addFiles(event.dataTransfer?.files)
}
function onPaste(event: ClipboardEvent) {
  event.preventDefault()
  const text = event.clipboardData?.getData('text') ?? ''
  if (text.trim()) add(t('map.import.pasted', { n: ++pasted }), text)
}

async function run() {
  const points = plan.value?.points
  if (!points?.length || !props.account || needsAccount.value) return
  saving.value = true
  failure.value = ''
  try {
    result.value = await api.importMapMarks(props.account.id, { source: 'h', points })
    inputs.value = []
    // Some maps' marks kept changing meanwhile: nothing written there.
    if (result.value.failed?.length) failure.value = t('map.import.partial')
    emit('imported')
  } catch (error) {
    failure.value =
      error instanceof ApiRequestError && error.code === 'import_unavailable'
        ? t('map.import.unavailable')
        : t('map.import.failed')
  } finally {
    saving.value = false
  }
}
</script>

<template>
  <UiModal :open="open" :title="$t('map.import.title')" @close="emit('close')">
    <div v-if="needsAccount" class="flex flex-col items-start gap-3">
      <p class="text-sm text-text-secondary">{{ $t('map.import.needsAccount') }}</p>
      <UiButton
        v-if="!account || isGuestAccount(account.id)"
        :to="{ path: '/login', query: { next: route.fullPath } }"
        variant="primary"
      >
        {{ $t('common.signIn') }}
      </UiButton>
    </div>

    <div v-else class="flex flex-col gap-4">
      <div class="flex flex-col gap-2">
        <p class="text-sm text-text-secondary">{{ $t('map.import.steps') }}</p>
        <ul class="grid gap-x-4 gap-y-1 text-sm sm:grid-cols-2">
          <li v-for="link in links" :key="link.id" class="min-w-0">
            <a
              :href="link.url"
              target="_blank"
              rel="noopener noreferrer"
              class="inline-flex max-w-full items-center gap-1.5 font-medium text-accent-text underline-offset-2 hover:underline"
            >
              <span class="truncate">{{ link.name }}</span>
              <ExternalLink class="size-3.5 shrink-0" aria-hidden="true" />
            </a>
          </li>
        </ul>
      </div>

      <div
        class="flex flex-col items-center justify-center gap-3 rounded-xl border-2 border-dashed px-5 py-5 text-center transition-colors"
        :class="dragging ? 'border-accent bg-surface-overlay' : 'border-border-strong'"
        @dragenter.prevent="dragging = true"
        @dragover.prevent
        @dragleave.self="dragging = false"
        @drop.prevent="onDrop"
      >
        <FileUp class="size-8 text-text-muted" aria-hidden="true" />
        <p class="text-sm font-medium">{{ $t('map.import.drop') }}</p>
        <UiButton @click="input?.click()">{{ $t('map.import.browse') }}</UiButton>
        <input
          ref="input"
          type="file"
          multiple
          accept=".json,.txt,.html,.htm,application/json,text/plain,text/html"
          class="hidden"
          tabindex="-1"
          aria-hidden="true"
          @change="onPick"
        />
        <textarea
          rows="2"
          :aria-label="$t('map.import.paste')"
          :placeholder="$t('map.import.paste')"
          class="min-h-14 w-full resize-none rounded-md border border-border-strong bg-surface-sunken px-2.5 py-2 text-sm text-text-primary placeholder:text-text-muted"
          :value="''"
          @paste="onPaste"
        />
      </div>

      <div aria-live="polite" class="flex flex-col gap-2">
        <p v-for="(item, i) in inputs" :key="i" class="flex min-w-0 items-center gap-2 text-sm">
          <FileJson class="size-4 shrink-0 text-text-muted" aria-hidden="true" />
          <span class="truncate font-medium">{{ item.name }}</span>
          <span class="shrink-0 text-text-secondary">{{ marksText(item.part.points.length) }}</span>
        </p>
        <p v-if="failure" class="text-sm text-danger-text" role="alert">{{ failure }}</p>
        <template v-if="plan && inputs.length">
          <p class="text-sm font-semibold">
            {{
              plan.points.length
                ? $t('map.import.preview', {
                    marks: marksText(plan.points.length),
                    maps: $t(
                      'map.import.maps',
                      { n: formatNumber(plan.perMap.size) },
                      plan.perMap.size,
                    ),
                  })
                : $t('map.import.none')
            }}
          </p>
          <p v-if="plan.leftOut" class="text-xs text-text-secondary">
            {{ $t('map.import.leftOut', { n: formatNumber(plan.leftOut) }) }}
          </p>
        </template>
        <p v-if="result" class="text-sm font-semibold">
          {{
            $t('map.import.result', {
              added: formatNumber(importedCount(result)),
              already: formatNumber(result.alreadyMarked),
              unknown: formatNumber(result.unknown),
            })
          }}
        </p>
      </div>
    </div>

    <template #footer>
      <UiButton variant="ghost" @click="emit('close')">{{
        result || needsAccount ? $t('map.import.close') : $t('map.bulk.cancel')
      }}</UiButton>
      <UiButton
        v-if="!needsAccount"
        variant="primary"
        :disabled="!plan?.points.length"
        :loading="saving"
        @click="run"
      >
        {{ $t('map.import.import') }}
      </UiButton>
    </template>
  </UiModal>
</template>
