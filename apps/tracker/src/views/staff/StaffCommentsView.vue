<script setup lang="ts">
import {
  STAFF_COMMENT_FILTERS,
  type StaffCommentFilter,
  type StaffMapComment,
  type StaffMapCommentsResponse,
} from '@gdt/shared/map-comments'
import { computed, ref, watch } from 'vue'
import { useRoute, useRouter } from 'vue-router'
import { MessageSquare } from 'lucide-vue-next'
import { requestJson } from '@/api/http'
import StaffMapReports from '@/components/staff/StaffMapReports.vue'
import PageHeader from '@/components/ui/PageHeader.vue'
import UiBadge from '@/components/ui/UiBadge.vue'
import UiButton from '@/components/ui/UiButton.vue'
import UiEmpty from '@/components/ui/UiEmpty.vue'
import UiError from '@/components/ui/UiError.vue'
import UiPager from '@/components/ui/UiPager.vue'
import UiPanel from '@/components/ui/UiPanel.vue'
import UiSegmented from '@/components/ui/UiSegmented.vue'
import UiSkeleton from '@/components/ui/UiSkeleton.vue'
import UiToolbar from '@/components/ui/UiToolbar.vue'
import { useResource } from '@/data/use-resource'
import { t } from '@/i18n'
import { formatDateTime, formatFullDateTime, formatNumber } from '@/lib/format'
import { useFeedback } from '@/stores/feedback'

/**
 * Staff › Comments (node `map.comments`): the comments on map points that
 * reports hid (the default), the reported ones, or all, newest first. Each
 * row restores a hidden comment, deletes it, or bars its writer from
 * comments; the Worker audits each (worker/routes/map-comments.ts).
 * Comments | Reports switches to players' reports on map points
 * (components/staff/StaffMapReports.vue, `?view=reports`).
 */
const route = useRoute()
const router = useRouter()
const feedback = useFeedback()

const asked = String(route.query.filter)
const filter = ref<StaffCommentFilter>(
  (STAFF_COMMENT_FILTERS as readonly string[]).includes(asked)
    ? (asked as StaffCommentFilter)
    : 'hidden',
)
const page = ref(Math.max(1, Number(route.query.page) || 1))
const view = ref<'comments' | 'reports'>(route.query.view === 'reports' ? 'reports' : 'comments')
const viewOptions = computed(() => [
  { value: 'comments' as const, label: t('staff.reports.comments') },
  { value: 'reports' as const, label: t('staff.reports.reports') },
])

watch(filter, () => (page.value = 1))
watch([filter, page, view], () => {
  void router.replace({
    query:
      view.value === 'reports'
        ? { view: 'reports' }
        : {
            ...(filter.value !== 'hidden' ? { filter: filter.value } : {}),
            ...(page.value > 1 ? { page: String(page.value) } : {}),
          },
  })
})

const { data, error, loading, reload } = useResource(
  () => ({ filter: filter.value, page: page.value }),
  (params) =>
    requestJson<StaffMapCommentsResponse>(
      `/api/map/staff/comments?filter=${params.filter}&page=${params.page}`,
    ),
)

const filterOptions = computed(() =>
  STAFF_COMMENT_FILTERS.map((value) => ({ value, label: t(`staff.comments.${value}`) })),
)
const pageCount = computed(() =>
  data.value ? Math.max(1, Math.ceil(data.value.total / data.value.pageSize)) : 1,
)

const score = (value: number) =>
  value < 0 ? `−${formatNumber(Math.abs(value))}` : formatNumber(value)

async function act(run: () => Promise<unknown>) {
  try {
    await run()
    reload()
  } catch (cause) {
    feedback.error(t('staff.common.notSaved'), cause)
  }
}

const restore = (row: StaffMapComment) =>
  act(() => requestJson(`/api/map/comments/${row.id}/restore`, { method: 'POST' }))

async function remove(row: StaffMapComment) {
  const ok = await feedback.confirm({
    title: t('staff.comments.deleteTitle'),
    detail: t('staff.comments.deleteDetail', { user: row.user.username }),
    confirmLabel: t('staff.common.delete'),
    tone: 'danger',
  })
  if (ok) await act(() => requestJson(`/api/map/comments/${row.id}`, { method: 'DELETE' }))
}

async function bar(row: StaffMapComment) {
  const blocked = !row.user.blocked
  if (blocked) {
    const ok = await feedback.confirm({
      title: t('staff.comments.barTitle', { user: row.user.username }),
      detail: t('staff.comments.barDetail'),
      confirmLabel: t('staff.comments.bar'),
      tone: 'danger',
    })
    if (!ok) return
  }
  await act(() =>
    requestJson(`/api/map/comment-bans/${row.user.id}`, { method: 'PUT', json: { blocked } }),
  )
}
</script>

<template>
  <PageHeader :title="$t('staff.comments.title')" />

  <div class="flex flex-col gap-4">
    <UiSegmented v-model="view" :options="viewOptions" :label="$t('staff.reports.view')" />

    <StaffMapReports v-if="view === 'reports'" />

    <template v-else>
      <UiToolbar :label="$t('staff.comments.filter')">
        <UiSegmented
          v-model="filter"
          :options="filterOptions"
          :label="$t('staff.comments.filter')"
        />
      </UiToolbar>

      <UiError
        v-if="error && !data"
        :error="error"
        :title="$t('staff.common.couldNotLoad')"
        @retry="reload"
      />

      <div v-else-if="!data" class="flex flex-col gap-2" aria-busy="true">
        <UiSkeleton v-for="n in 6" :key="n" class="h-11" />
      </div>

      <UiPanel v-else-if="data.rows.length === 0" flush>
        <UiEmpty :title="$t('staff.comments.empty')">
          <template #icon><MessageSquare aria-hidden="true" /></template>
        </UiEmpty>
      </UiPanel>

      <div
        v-else
        class="overflow-x-auto rounded-xl border border-border-default bg-surface-raised shadow-sm"
        :aria-busy="loading"
      >
        <table class="w-full min-w-[56rem] text-sm">
          <thead class="border-b border-border-default bg-surface-overlay/50 text-text-secondary">
            <tr>
              <th scope="col" class="px-3 py-2 text-left font-medium">
                {{ $t('staff.common.id') }}
              </th>
              <th scope="col" class="px-3 py-2 text-left font-medium">
                {{ $t('staff.common.user') }}
              </th>
              <th scope="col" class="px-3 py-2 text-left font-medium">
                {{ $t('staff.comments.comment') }}
              </th>
              <th scope="col" class="px-3 py-2 text-left font-medium">
                {{ $t('staff.comments.point') }}
              </th>
              <th scope="col" class="px-3 py-2 text-right font-medium">
                {{ $t('staff.comments.reports') }}
              </th>
              <th scope="col" class="px-3 py-2 text-right font-medium">
                {{ $t('staff.comments.score') }}
              </th>
              <th scope="col" class="px-3 py-2 text-left font-medium">
                {{ $t('staff.comments.when') }}
              </th>
              <th scope="col" class="px-3 py-2 text-right font-medium">
                {{ $t('staff.common.actions') }}
              </th>
            </tr>
          </thead>
          <tbody class="divide-y divide-border-subtle">
            <tr v-for="row in data.rows" :key="row.id" class="align-top">
              <td class="tabular px-3 py-2 text-text-muted">{{ row.id }}</td>
              <td class="px-3 py-2">
                <RouterLink
                  :to="{ name: 'staff-user', params: { userId: row.user.id } }"
                  class="font-medium text-accent-text hover:underline"
                  >{{ row.user.username }}</RouterLink
                >
                <div v-if="row.user.blocked" class="mt-1">
                  <UiBadge tone="danger">{{ $t('staff.comments.barred') }}</UiBadge>
                </div>
              </td>
              <td class="max-w-[26rem] min-w-[14rem] px-3 py-2">
                <p class="line-clamp-4 break-words whitespace-pre-line" :title="row.body">
                  {{ row.body }}
                </p>
                <div v-if="row.hiddenAt" class="mt-1">
                  <UiBadge tone="warning" :title="formatFullDateTime(row.hiddenAt)">
                    {{ $t('staff.comments.hidden') }}
                  </UiBadge>
                </div>
              </td>
              <td class="px-3 py-2">
                <RouterLink
                  :to="{ name: 'map-public', query: { p: String(row.pointId) } }"
                  class="tabular text-accent-text hover:underline"
                  :title="$t('staff.comments.openPoint')"
                  >{{ row.pointId }}</RouterLink
                >
              </td>
              <td class="tabular px-3 py-2 text-right" :class="row.reports ? 'font-semibold' : ''">
                {{ formatNumber(row.reports) }}
              </td>
              <td class="tabular px-3 py-2 text-right">{{ score(row.score) }}</td>
              <td
                class="tabular px-3 py-2 whitespace-nowrap text-text-secondary"
                :title="formatFullDateTime(row.createdAt)"
              >
                {{ formatDateTime(row.createdAt) }}
              </td>
              <td class="px-3 py-2">
                <div class="flex justify-end gap-1.5">
                  <UiButton v-if="row.hiddenAt" size="sm" @click="restore(row)">
                    {{ $t('staff.comments.restore') }}
                  </UiButton>
                  <UiButton size="sm" variant="danger" @click="remove(row)">
                    {{ $t('staff.common.delete') }}
                  </UiButton>
                  <UiButton size="sm" variant="ghost" @click="bar(row)">
                    {{ row.user.blocked ? $t('staff.comments.unbar') : $t('staff.comments.bar') }}
                  </UiButton>
                </div>
              </td>
            </tr>
          </tbody>
        </table>
      </div>

      <UiPager
        v-if="data"
        v-model="page"
        :page-count="pageCount"
        :total="data.total"
        :page-size="data.pageSize"
      />
    </template>
  </div>
</template>
