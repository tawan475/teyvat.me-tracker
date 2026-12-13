<script setup lang="ts">
import {
  STAFF_REPORT_FILTERS,
  type StaffMapReport,
  type StaffMapReportsResponse,
  type StaffReportFilter,
} from '@gdt/shared/map-reports'
import { computed, ref, watch } from 'vue'
import { Flag } from 'lucide-vue-next'
import { requestJson } from '@/api/http'
import UserLink from '@/components/staff/UserLink.vue'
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
import { vStickyHead } from '@/lib/sticky-head'
import { useFeedback } from '@/stores/feedback'

/**
 * Staff › Comments › Reports (node `map.comments`): players' reports on map
 * points (worker/routes/map-reports.ts), open ones (the default), done ones
 * or all with the open first, newest first. Each row: ID, when, who, the
 * reason and note in words, the point (the card's title, a link that opens
 * the map at it like Share's, what the card showed in its tooltip), the
 * status in words, and Mark done / Reopen (audited by the Worker).
 */
const feedback = useFeedback()

const filter = ref<StaffReportFilter>('open')
const page = ref(1)
watch(filter, () => (page.value = 1))

const { data, error, loading, reload } = useResource(
  () => ({ filter: filter.value, page: page.value }),
  (params) =>
    requestJson<StaffMapReportsResponse>(
      `/api/staff/map/reports?status=${params.filter}&page=${params.page}`,
    ),
)

const filterOptions = computed(() =>
  STAFF_REPORT_FILTERS.map((value) => ({ value, label: t(`staff.reports.${value}`) })),
)
const pageCount = computed(() =>
  data.value ? Math.max(1, Math.ceil(data.value.total / data.value.pageSize)) : 1,
)

/** The map link Share copies for the point: its map, its id, and the place of a keyed pin. */
function pointLink(row: StaffMapReport) {
  const keyed = row.source === 'chest' || row.source === 'object'
  return {
    name: 'map-public',
    query: {
      ...(row.context.map ? { m: row.context.map } : {}),
      p: String(row.pointId),
      ...(keyed ? { at: `${Math.round(row.x)},${Math.round(row.z)}` } : {}),
    },
  }
}

/** What the reporter's card showed, as plain fields for the tooltip. */
function details(row: StaffMapReport): string {
  const c = row.context
  const lines = [
    `${row.source} · ${row.kind} · ${row.scene}`,
    `x ${formatNumber(row.x)} · z ${formatNumber(row.z)}${row.floor === null ? '' : ` · floor ${row.floor}`}`,
    c.shown ? `shown ${c.shown}${c.from ? ` (${c.from})` : ''}` : '',
    c.key ? `key ${c.key}` : '',
    row.accountId !== null ? `account ${row.accountId}` : '',
    [c.rev ? `markers ${c.rev}` : '', c.app ? `app ${c.app}` : ''].filter(Boolean).join(' · '),
  ]
  return [t('staff.reports.details'), ...lines.filter(Boolean)].join('\n')
}

async function setStatus(row: StaffMapReport, to: 'done' | 'reopen') {
  try {
    await requestJson(`/api/staff/map/reports/${row.id}/${to}`, { method: 'POST' })
    reload()
  } catch (cause) {
    feedback.error(t('staff.common.notSaved'), cause)
  }
}
</script>

<template>
  <div class="flex flex-col gap-4">
    <UiToolbar :label="$t('staff.reports.filter')">
      <UiSegmented v-model="filter" :options="filterOptions" :label="$t('staff.reports.filter')" />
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
      <UiEmpty :title="$t('staff.reports.empty')">
        <template #icon><Flag aria-hidden="true" /></template>
      </UiEmpty>
    </UiPanel>

    <template v-else>
      <div
        class="overflow-x-auto rounded-xl border border-border-default bg-surface-raised shadow-sm"
        :aria-busy="loading"
      >
        <table class="w-full min-w-[60rem] text-sm">
          <thead
            v-sticky-head
            class="border-b border-border-default bg-surface-overlay/50 text-text-secondary [&_th]:whitespace-nowrap"
          >
            <tr>
              <th scope="col" class="px-3 py-2 text-left font-medium">
                {{ $t('staff.common.id') }}
              </th>
              <th scope="col" class="px-3 py-2 text-left font-medium">
                {{ $t('staff.reports.when') }}
              </th>
              <th scope="col" class="px-3 py-2 text-left font-medium">
                {{ $t('staff.reports.reporter') }}
              </th>
              <th scope="col" class="px-3 py-2 text-left font-medium">
                {{ $t('staff.reports.reason') }}
              </th>
              <th scope="col" class="px-3 py-2 text-left font-medium">
                {{ $t('staff.reports.note') }}
              </th>
              <th scope="col" class="px-3 py-2 text-left font-medium">
                {{ $t('staff.reports.point') }}
              </th>
              <th scope="col" class="px-3 py-2 text-left font-medium">
                {{ $t('staff.reports.status') }}
              </th>
              <th scope="col" class="px-3 py-2 text-right font-medium">
                {{ $t('staff.common.actions') }}
              </th>
            </tr>
          </thead>
          <tbody class="divide-y divide-border-subtle">
            <tr v-for="row in data.rows" :key="row.id" class="align-top">
              <td class="tabular px-3 py-2 text-text-muted">{{ row.id }}</td>
              <td
                class="tabular px-3 py-2 whitespace-nowrap text-text-secondary"
                :title="formatFullDateTime(row.createdAt)"
              >
                {{ formatDateTime(row.createdAt) }}
              </td>
              <td class="px-3 py-2">
                <UserLink v-if="row.user" :user="row.user" size="sm" no-id />
                <span v-else class="text-text-muted">{{ $t('staff.reports.goneUser') }}</span>
              </td>
              <td class="px-3 py-2 whitespace-nowrap">
                {{ $t(`map.report.reasons.${row.reason}`) }}
              </td>
              <td class="max-w-[22rem] min-w-[10rem] px-3 py-2">
                <p
                  v-if="row.note"
                  class="line-clamp-4 break-words whitespace-pre-line"
                  :title="row.note"
                >
                  {{ row.note }}
                </p>
                <span v-else class="text-text-muted">—</span>
              </td>
              <td class="max-w-[16rem] px-3 py-2" :title="details(row)">
                <RouterLink
                  :to="pointLink(row)"
                  class="font-medium break-words text-accent-text hover:underline"
                  :title="$t('staff.reports.openPoint')"
                  >{{ row.context.name || row.kind }}</RouterLink
                >
                <div class="tabular text-xs text-text-muted">{{ row.pointId }}</div>
              </td>
              <td class="px-3 py-2">
                <UiBadge :tone="row.status === 'done' ? 'success' : 'neutral'">
                  {{ $t(`staff.reports.${row.status}`) }}
                </UiBadge>
                <div
                  v-if="row.status === 'done' && row.doneAt"
                  class="mt-1 text-xs text-text-muted"
                  :title="formatFullDateTime(row.doneAt)"
                >
                  {{
                    $t('staff.reports.doneBy', {
                      user: row.doneBy?.username ?? $t('staff.reports.goneUser'),
                      date: formatDateTime(row.doneAt),
                    })
                  }}
                </div>
              </td>
              <td class="px-3 py-2">
                <div class="flex justify-end">
                  <UiButton v-if="row.status === 'open'" size="sm" @click="setStatus(row, 'done')">
                    {{ $t('staff.reports.markDone') }}
                  </UiButton>
                  <UiButton v-else size="sm" variant="ghost" @click="setStatus(row, 'reopen')">
                    {{ $t('staff.reports.reopen') }}
                  </UiButton>
                </div>
              </td>
            </tr>
          </tbody>
        </table>
      </div>

      <UiPager
        v-model="page"
        sticky
        :page-count="pageCount"
        :total="data.total"
        :page-size="data.pageSize"
      />
    </template>
  </div>
</template>
