<script setup lang="ts">
import type { InspectView, StaffInspectResponse } from '@gdt/shared'
import { computed, onBeforeUnmount, shallowRef, watch } from 'vue'
import { useRoute, useRouter } from 'vue-router'
import { ArrowLeft } from 'lucide-vue-next'
import UiBadge from '@/components/ui/UiBadge.vue'
import UiButton from '@/components/ui/UiButton.vue'
import UiError from '@/components/ui/UiError.vue'
import UiSegmented from '@/components/ui/UiSegmented.vue'
import UiSkeleton from '@/components/ui/UiSkeleton.vue'
import { api } from '@/api'
import { endInspect, startInspect } from '@/api/inspect'
import { ACCOUNT_SECTIONS } from '@/components/shell/nav'
import { loadTraveler } from '@/data/traveler'
import { t } from '@/i18n'
import { loadGameIcons } from '@/lib/assets'
import { formatDateTime, formatNumber, formatRelative } from '@/lib/format'
import { useSession } from '@/stores/session'
import { provideAccount } from '@/views/account/context'

/**
 * Someone's account through staff eyes: every page of the owner's own app,
 * in its order (Overview to Snapshots), read-only (nothing is saved: the
 * account's writes are refused before they are sent, `api/inspect.ts`), with
 * a banner saying whose it is. Their reads go to the staff routes; every
 * page opened is written to the audit log (the server does it).
 */
const route = useRoute()
const router = useRouter()
const session = useSession()

const accountId = computed(() => Number(route.params.accountId))
const view = computed(() => (route.meta.inspect ?? 'characters') as InspectView)
const opened = shallowRef<StaffInspectResponse | null>(null)
const error = shallowRef<unknown>(null)

async function open(id: number, page: InspectView) {
  error.value = null
  try {
    const result = await api.staff.inspect(id, page)
    if (id === accountId.value) opened.value = result
  } catch (cause) {
    if (id === accountId.value) error.value = cause
  }
}

// The pages' account calls go to the staff routes (before any page reads).
watch(
  accountId,
  (id, before) => {
    if (before !== undefined) endInspect(before)
    startInspect(id)
    // The owner's Traveler twin, from their settings.
    void loadTraveler(id)
  },
  { immediate: true },
)
onBeforeUnmount(() => endInspect(accountId.value))

// Logged on every page opened, as the plan asks (the data reads log too).
watch([accountId, view], ([id, page]) => void open(id, page), { immediate: true })

loadGameIcons().catch(() => {})

const account = computed(() =>
  opened.value && opened.value.account.id === accountId.value
    ? { ...opened.value.account, source: 'staff' as const }
    : null,
)

provideAccount(
  computed(() => account.value!),
  {
    readOnly: true,
    purge: session.can('data.delete')
      ? async (ids) => (await api.staff.purge(accountId.value, { kind: 'snapshots', ids })).deleted
      : undefined,
    reload: async () => {
      await open(accountId.value, view.value)
      return account.value ?? undefined
    },
    route: (name) => (name.startsWith('account-') ? `staff-inspect-${name.slice(8)}` : name),
  },
)

/** The owner's sidebar, but Manage (their settings, keys and sharing). */
const tabs = computed(() =>
  ACCOUNT_SECTIONS.filter(
    (s) => s.name !== 'account-settings' && s.name.startsWith('account-'),
  ).map((s) => ({
    value: s.name.slice('account-'.length) as InspectView,
    label: t(`shell.nav.${s.label}`),
  })),
)
const tab = computed({
  get: () => view.value,
  set: (value: InspectView) =>
    void router.push({ name: `staff-inspect-${value}`, params: { accountId: accountId.value } }),
})

const latest = computed(() => account.value?.latest ?? null)
</script>

<template>
  <div class="flex flex-col gap-4">
    <div
      class="flex flex-wrap items-center gap-x-3 gap-y-2 rounded-xl border border-amber-500/40 bg-amber-500/10 px-4 py-3 text-sm"
      role="note"
    >
      <span class="min-w-0 flex-1">
        <template v-if="opened">
          <span class="font-semibold">{{ opened.owner.username }}</span>
          <span class="text-text-secondary">
            · {{ opened.account.name || $t('staff.inspect.account') }}
            <template v-if="opened.account.uid">
              · UID <span class="tabular font-mono">{{ opened.account.uid }}</span>
            </template>
          </span>
        </template>
        <span v-else class="text-text-secondary">{{ $t('staff.inspect.loading') }}</span>
      </span>
      <UiBadge :title="$t('staff.inspect.readOnlyTitle')">{{
        $t('staff.inspect.readOnly')
      }}</UiBadge>
      <UiBadge :title="$t('staff.inspect.loggedTitle')">{{ $t('staff.inspect.logged') }}</UiBadge>
      <UiButton
        v-if="opened"
        variant="ghost"
        size="sm"
        :to="{ name: 'staff-user', params: { userId: opened.owner.id } }"
      >
        <ArrowLeft class="size-4" aria-hidden="true" />
        {{ $t('staff.inspect.back') }}
      </UiButton>
    </div>

    <div class="flex flex-wrap items-center gap-3">
      <div class="scroll-hide scroll-fade-x -mx-4 overflow-x-auto px-4 sm:mx-0 sm:px-0">
        <UiSegmented v-model="tab" :options="tabs" :label="$t('staff.inspect.data')" size="md" />
      </div>
      <span
        v-if="latest"
        class="ml-auto text-sm text-text-muted"
        :title="formatDateTime(latest.lastSeenAt)"
        >{{
          $t('staff.inspect.latest', {
            when: formatRelative(latest.lastSeenAt),
            n: formatNumber(account?.snapshotCount ?? 0),
          })
        }}</span
      >
    </div>

    <UiError
      v-if="error && !account"
      :error="error"
      :title="$t('staff.inspect.couldNotOpen')"
      @retry="open(accountId, view)"
    />
    <div v-else-if="!account" class="flex flex-col gap-4" aria-busy="true">
      <UiSkeleton class="h-28" />
      <UiSkeleton class="h-64" />
    </div>
    <div v-else>
      <RouterView />
    </div>
  </div>
</template>
