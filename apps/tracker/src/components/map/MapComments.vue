<script setup lang="ts">
import {
  MAP_COMMENT_LIMITS,
  type MapCommentResponse,
  type MapCommentSort,
  type MapCommentsResponse,
} from '@gdt/shared/map-comments'
import { computed, reactive, ref, watch } from 'vue'
import { useRoute } from 'vue-router'
import {
  ArrowBigDown,
  ArrowBigUp,
  ChevronRight,
  Flag,
  Image as ImageIcon,
  Info,
} from 'lucide-vue-next'
import { ApiRequestError } from '@/api/error'
import { requestJson } from '@/api/http'
import UiButton from '@/components/ui/UiButton.vue'
import UiSegmented from '@/components/ui/UiSegmented.vue'
import UiSpinner from '@/components/ui/UiSpinner.vue'
import { readComment, shortLink } from '@/data/comment-links'
import { t } from '@/i18n'
import { formatDate, formatFullDateTime, formatNumber, formatRelative } from '@/lib/format'
import { useFeedback } from '@/stores/feedback'

/**
 * The comments of one map point, under the point's header in its card
 * (design E, docs/plans/interactive-map.md): the box to write one, Popular |
 * New, then each comment with its votes. Plain text; links are highlighted,
 * a YouTube link plays in place and a picture link shows the picture
 * (data/comment-links.ts). Who may write, the limits and the order are the
 * server's (worker/routes/map-comments.ts); this shows what it answers.
 */
const props = defineProps<{ point: number }>()

const SORT_KEY = 'map:comment-sort'
function storedSort(): MapCommentSort {
  try {
    return localStorage.getItem(SORT_KEY) === 'new' ? 'new' : 'popular'
  } catch {
    return 'popular'
  }
}

const route = useRoute()
const feedback = useFeedback()

const sort = ref<MapCommentSort>(storedSort())
const list = ref<MapCommentsResponse | null>(null)
const failed = ref(false)
const draft = ref('')
const busy = ref(false)
/** The reader's own comment being rewritten in the box. */
const editing = ref<number | null>(null)
/** Voted-down comments the reader opened, and pictures they asked for. */
const opened = reactive(new Set<number>())
const loaded = reactive(new Set<string>())
const reported = reactive(new Set<number>())

let asked = 0
async function load() {
  const mine = ++asked
  failed.value = false
  try {
    const answer = await requestJson<MapCommentsResponse>(
      `/api/map/points/${props.point}/comments${sort.value === 'new' ? '?sort=new' : ''}`,
    )
    if (mine === asked) list.value = answer
  } catch {
    if (mine === asked) failed.value = true
  }
}

watch(
  () => props.point,
  () => {
    list.value = null
    draft.value = ''
    editing.value = null
    opened.clear()
    reported.clear()
    void load()
  },
  { immediate: true },
)
watch(sort, (next) => {
  try {
    localStorage.setItem(SORT_KEY, next)
  } catch {
    // Private mode: the choice lasts for this page.
  }
  void load()
})

const sortOptions = computed(() => [
  { value: 'popular' as const, label: t('map.comments.popular') },
  { value: 'new' as const, label: t('map.comments.new') },
])

const rows = computed(() =>
  (list.value?.comments ?? []).map((comment) => ({
    comment,
    ...readComment(comment.body),
    folded: comment.score < MAP_COMMENT_LIMITS.foldBelow && !comment.own && !opened.has(comment.id),
  })),
)
const own = computed(() => list.value?.comments.find((comment) => comment.own) ?? null)
const length = computed(() => [...draft.value.trim()].length)
const canWrite = computed(() => list.value?.bar === null)
/** The box: for a first comment here, or while rewriting one's own. */
const showBox = computed(
  () => canWrite.value && (editing.value !== null || (!own.value && (list.value?.left ?? 0) > 0)),
)
const barText = computed(() => {
  const state = list.value
  if (!state) return ''
  if (state.bar === 'too_new') {
    return t('map.comments.tooNew', { date: formatDate(state.opensAt ?? Date.now()) })
  }
  if (state.bar === 'no_data') return t('map.comments.noData')
  if (state.bar === 'blocked') return t('map.comments.blocked')
  if (state.bar === null && !own.value && state.left <= 0) {
    return t('map.comments.limit', { n: MAP_COMMENT_LIMITS.perDay })
  }
  return ''
})

const score = (value: number) =>
  value < 0 ? `−${formatNumber(Math.abs(value))}` : formatNumber(value)

function problem(error: unknown, fallback: string) {
  const code = error instanceof ApiRequestError ? error.code : ''
  const title =
    code === 'already_commented'
      ? t('map.comments.already')
      : code === 'invalid_comment'
        ? t('map.comments.invalid', { n: MAP_COMMENT_LIMITS.length })
        : code === 'daily_comment_limit'
          ? t('map.comments.limit', { n: MAP_COMMENT_LIMITS.perDay })
          : fallback
  if (title === fallback) feedback.error(title, error)
  else feedback.toast({ tone: 'danger', title })
}

async function submit() {
  if (busy.value || length.value === 0 || length.value > MAP_COMMENT_LIMITS.length) return
  busy.value = true
  try {
    if (editing.value !== null) {
      await requestJson(`/api/map/comments/${editing.value}`, {
        method: 'PATCH',
        json: { body: draft.value },
      })
    } else {
      await requestJson(`/api/map/points/${props.point}/comments`, {
        method: 'POST',
        json: { body: draft.value },
      })
    }
    draft.value = ''
    editing.value = null
    await load()
  } catch (error) {
    problem(error, t('map.comments.postFailed'))
  } finally {
    busy.value = false
  }
}

function startEdit(comment: MapCommentResponse) {
  editing.value = comment.id
  draft.value = comment.body
}
function stopEdit() {
  editing.value = null
  draft.value = ''
}

async function vote(comment: MapCommentResponse, value: 1 | -1) {
  if (!canWrite.value || comment.own) return
  const next = comment.vote === value ? 0 : value
  const before = { score: comment.score, vote: comment.vote }
  // Shown at once; the answer is the truth.
  comment.score += next - comment.vote
  comment.vote = next
  try {
    const answer = await requestJson<{ score: number; vote: -1 | 0 | 1 }>(
      `/api/map/comments/${comment.id}/vote`,
      { method: 'PUT', json: { value: next } },
    )
    comment.score = answer.score
    comment.vote = answer.vote
  } catch (error) {
    Object.assign(comment, before)
    problem(error, t('map.comments.voteFailed'))
  }
}

async function report(comment: MapCommentResponse) {
  const ok = await feedback.confirm({
    title: t('map.comments.reportTitle'),
    detail: t('map.comments.reportDetail'),
    confirmLabel: t('map.comments.report'),
    tone: 'danger',
  })
  if (!ok) return
  try {
    await requestJson(`/api/map/comments/${comment.id}/report`, { method: 'POST' })
    reported.add(comment.id)
    await load()
  } catch (error) {
    problem(error, t('map.comments.reportFailed'))
  }
}

async function remove(comment: MapCommentResponse) {
  const ok = await feedback.confirm({
    title: t('map.comments.deleteTitle'),
    detail: t('map.comments.deleteDetail'),
    confirmLabel: t('map.comments.delete'),
    tone: 'danger',
  })
  if (!ok) return
  try {
    await requestJson(`/api/map/comments/${comment.id}`, { method: 'DELETE' })
    if (editing.value === comment.id) stopEdit()
    await load()
  } catch (error) {
    problem(error, t('map.comments.deleteFailed'))
  }
}

async function restore(comment: MapCommentResponse) {
  try {
    await requestJson(`/api/map/comments/${comment.id}/restore`, { method: 'POST' })
    await load()
  } catch (error) {
    problem(error, t('map.comments.restoreFailed'))
  }
}

const voteTitle = (comment: MapCommentResponse, up: boolean) =>
  comment.own
    ? t('map.comments.ownVote')
    : canWrite.value
      ? t(up ? 'map.comments.voteUp' : 'map.comments.voteDown')
      : list.value?.bar === 'signed_out'
        ? t('map.comments.signIn')
        : barText.value
</script>

<template>
  <section
    :aria-label="$t('map.comments.title')"
    class="flex min-w-0 flex-col border-t border-border-default"
  >
    <div class="flex min-w-0 flex-col gap-2.5 px-5 pt-3.5 pb-3.5 max-lg:px-4">
      <div class="flex min-w-0 flex-wrap items-center justify-between gap-2">
        <h3 class="font-semibold">
          {{ $t('map.comments.title') }}
          <span v-if="list" class="tabular font-normal text-text-muted">
            {{ formatNumber(list.total) }}
          </span>
        </h3>
        <UiSegmented v-model="sort" :options="sortOptions" :label="$t('map.comments.sort')" />
      </div>

      <form v-if="showBox" class="flex flex-col gap-2" @submit.prevent="submit">
        <textarea
          v-model="draft"
          rows="3"
          :aria-label="$t('map.comments.placeholder')"
          :placeholder="$t('map.comments.placeholder')"
          class="min-h-20 w-full resize-y rounded-md border border-border-strong bg-surface-sunken px-2.5 py-2 text-sm text-text-primary placeholder:text-text-muted"
        />
        <div class="flex items-center justify-between gap-2">
          <span
            class="tabular text-sm"
            :class="
              length > MAP_COMMENT_LIMITS.length
                ? 'font-semibold text-danger-text'
                : 'text-text-muted'
            "
          >
            {{ formatNumber(length) }} / {{ formatNumber(MAP_COMMENT_LIMITS.length) }}
          </span>
          <span class="flex items-center gap-2">
            <UiButton v-if="editing !== null" size="sm" variant="ghost" @click="stopEdit">
              {{ $t('map.comments.cancel') }}
            </UiButton>
            <UiButton
              type="submit"
              size="sm"
              variant="primary"
              :loading="busy"
              :disabled="length === 0 || length > MAP_COMMENT_LIMITS.length"
            >
              {{ editing !== null ? $t('map.comments.save') : $t('map.comments.post') }}
            </UiButton>
          </span>
        </div>
      </form>
      <UiButton
        v-else-if="list?.bar === 'signed_out'"
        block
        size="sm"
        :to="{ name: 'login', query: { next: route.fullPath } }"
      >
        {{ $t('map.comments.signIn') }}
      </UiButton>
      <p
        v-else-if="barText"
        class="flex items-start gap-2 rounded-lg border border-dashed border-border-strong px-3 py-2.5 text-sm text-text-secondary"
      >
        <Info class="mt-0.5 size-4 shrink-0" aria-hidden="true" />
        <span>{{ barText }}</span>
      </p>
    </div>

    <div v-if="failed" class="flex flex-col items-start gap-2 px-5 pb-5 text-sm max-lg:px-4">
      <span class="text-text-secondary">{{ $t('map.comments.failed') }}</span>
      <UiButton size="sm" @click="load">{{ $t('map.comments.retry') }}</UiButton>
    </div>
    <div v-else-if="!list" class="grid place-items-center pb-6">
      <UiSpinner class="size-5 text-text-muted" />
    </div>
    <p v-else-if="rows.length === 0" class="px-5 pb-5 text-sm text-text-muted max-lg:px-4">
      {{ $t('map.comments.empty') }}
    </p>
    <ul v-else class="flex min-w-0 flex-col gap-2.5 px-5 pb-5 max-lg:px-4 max-lg:pb-4">
      <li
        v-for="{ comment, parts, media, folded } in rows"
        :key="comment.id"
        class="min-w-0 rounded-xl border border-border-default bg-surface-base p-3 shadow-sm"
      >
        <!-- Voted below zero: one line until opened. -->
        <div v-if="folded" class="flex min-w-0 items-center gap-2 text-sm text-text-muted">
          <ChevronRight class="size-4 shrink-0" aria-hidden="true" />
          <span class="min-w-0 truncate">
            {{ comment.user }} · <span class="tabular">{{ score(comment.score) }}</span> ·
            {{ $t('map.comments.votedDown') }}
          </span>
          <button
            type="button"
            class="ml-auto min-h-8 shrink-0 rounded-md px-2 text-text-secondary hover:bg-surface-overlay hover:text-text-primary"
            @click="opened.add(comment.id)"
          >
            {{ $t('map.comments.show') }}
          </button>
        </div>

        <div v-else class="flex min-w-0 flex-col gap-1.5">
          <div class="flex min-w-0 flex-wrap items-baseline gap-x-2 text-sm">
            <span class="min-w-0 truncate font-semibold">{{ comment.user }}</span>
            <time
              class="text-text-muted"
              :datetime="new Date(comment.createdAt).toISOString()"
              :title="formatFullDateTime(comment.createdAt)"
            >
              {{ formatRelative(comment.createdAt) }}
            </time>
            <span
              v-if="comment.editedAt"
              class="text-text-muted"
              :title="formatFullDateTime(comment.editedAt)"
            >
              {{ $t('map.comments.edited') }}
            </span>
          </div>
          <p
            v-if="comment.hidden"
            class="flex items-center gap-1.5 text-sm font-medium text-warning-text"
          >
            <Flag class="size-4 shrink-0" aria-hidden="true" />
            {{ $t('map.comments.hidden') }}
          </p>
          <p class="min-w-0 text-[0.9375rem] break-words whitespace-pre-line">
            <template v-for="(part, i) in parts" :key="i">
              <a
                v-if="part.type === 'link'"
                :href="part.url"
                target="_blank"
                rel="noopener noreferrer nofollow ugc"
                class="text-accent-text underline decoration-1 underline-offset-2 hover:text-text-primary"
                :title="part.url"
                >{{ shortLink(part.text) }}</a
              >
              <template v-else>{{ part.text }}</template>
            </template>
          </p>

          <template v-for="item in media" :key="item.url">
            <iframe
              v-if="item.kind === 'video'"
              :src="`https://www.youtube-nocookie.com/embed/${item.id}`"
              :title="$t('map.comments.video')"
              loading="lazy"
              referrerpolicy="strict-origin-when-cross-origin"
              allow="encrypted-media; picture-in-picture; fullscreen"
              sandbox="allow-scripts allow-same-origin allow-presentation allow-popups"
              class="aspect-video w-full rounded-lg border border-border-default bg-surface-sunken"
            />
            <a
              v-else-if="item.auto || loaded.has(item.url)"
              :href="item.url"
              target="_blank"
              rel="noopener noreferrer nofollow ugc"
              class="block"
            >
              <img
                :src="item.url"
                :alt="$t('map.comments.picture')"
                loading="lazy"
                referrerpolicy="no-referrer"
                class="max-h-72 w-full rounded-lg border border-border-default bg-surface-sunken object-contain"
              />
            </a>
            <button
              v-else
              type="button"
              class="inline-flex min-h-9 max-w-full items-center gap-1.5 self-start rounded-md border border-border-strong bg-surface-sunken px-2.5 text-sm text-text-primary hover:bg-surface-overlay"
              @click="loaded.add(item.url)"
            >
              <ImageIcon class="size-4 shrink-0" aria-hidden="true" />
              <span class="truncate">{{ $t('map.comments.loadPicture') }} · {{ item.host }}</span>
            </button>
          </template>

          <div class="flex min-w-0 flex-wrap items-center justify-between gap-x-2 gap-y-1">
            <span
              class="inline-flex items-center gap-0.5 rounded-full border border-border-default bg-surface-raised px-0.5"
            >
              <button
                type="button"
                class="grid size-8 place-items-center rounded-full border text-text-muted enabled:hover:text-text-primary disabled:opacity-50"
                :class="
                  comment.vote === 1
                    ? 'border-accent-text bg-surface-overlay text-accent-text'
                    : 'border-transparent'
                "
                :aria-label="$t('map.comments.voteUp')"
                :aria-pressed="comment.vote === 1"
                :title="voteTitle(comment, true)"
                :disabled="!canWrite || comment.own"
                @click="vote(comment, 1)"
              >
                <ArrowBigUp
                  class="size-5"
                  :fill="comment.vote === 1 ? 'currentColor' : 'none'"
                  aria-hidden="true"
                />
              </button>
              <span class="tabular min-w-6 text-center text-sm font-semibold">
                {{ score(comment.score) }}
              </span>
              <button
                type="button"
                class="grid size-8 place-items-center rounded-full border text-text-muted enabled:hover:text-text-primary disabled:opacity-50"
                :class="
                  comment.vote === -1
                    ? 'border-accent-text bg-surface-overlay text-accent-text'
                    : 'border-transparent'
                "
                :aria-label="$t('map.comments.voteDown')"
                :aria-pressed="comment.vote === -1"
                :title="voteTitle(comment, false)"
                :disabled="!canWrite || comment.own"
                @click="vote(comment, -1)"
              >
                <ArrowBigDown
                  class="size-5"
                  :fill="comment.vote === -1 ? 'currentColor' : 'none'"
                  aria-hidden="true"
                />
              </button>
            </span>
            <span class="flex flex-wrap items-center gap-1 text-sm">
              <template v-if="comment.own">
                <button type="button" class="comment-act" @click="startEdit(comment)">
                  {{ $t('map.comments.edit') }}
                </button>
                <button type="button" class="comment-act" @click="remove(comment)">
                  {{ $t('map.comments.delete') }}
                </button>
              </template>
              <template v-else>
                <span v-if="reported.has(comment.id)" class="px-1.5 text-text-muted">
                  {{ $t('map.comments.reported') }}
                </span>
                <button
                  v-else-if="canWrite"
                  type="button"
                  class="comment-act"
                  @click="report(comment)"
                >
                  {{ $t('map.comments.report') }}
                </button>
                <template v-if="list?.staff">
                  <button
                    v-if="comment.hidden"
                    type="button"
                    class="comment-act"
                    @click="restore(comment)"
                  >
                    {{ $t('map.comments.restore') }}
                  </button>
                  <button type="button" class="comment-act" @click="remove(comment)">
                    {{ $t('map.comments.delete') }}
                  </button>
                </template>
              </template>
            </span>
          </div>
        </div>
      </li>
    </ul>
  </section>
</template>

<style scoped>
.comment-act {
  min-height: 2rem;
  border-radius: 0.375rem;
  padding: 0 0.375rem;
  color: var(--text-secondary);
}
.comment-act:hover {
  background: var(--surface-overlay);
  color: var(--text-primary);
}
</style>
