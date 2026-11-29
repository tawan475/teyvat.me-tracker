<script setup lang="ts">
import type { AccountResponse } from '@gdt/shared'
import { computed } from 'vue'
import FunPages from '@/components/fun/FunPages.vue'
import { provideFunHost, publicFunHost, type FunHost } from '@/components/fun/host'
import { loadTraveler } from '@/data/traveler'
import { loadGameIcons } from '@/lib/assets'
import { liveVersions } from '@/live/journal'
import { provideAccount } from './account/context'

/**
 * The Fun pages inside the app's frame at `/fun` (views/FunAppFrame.vue),
 * over one account or none. With an account the pages get what an account
 * page gets (views/account/AccountLayout.vue): the account, re-read when
 * live sync changes it, and the team randomizer rolls from its roster. The
 * links stay on `/fun`.
 */
const props = defineProps<{ account: AccountResponse | null; slug: string | null }>()

const open = publicFunHost()
if (props.account) {
  const id = props.account.id
  provideAccount(
    computed(() => {
      const value = props.account as AccountResponse
      const version = liveVersions.get(value.id)
      return version ? { ...value, liveVersion: version } : value
    }),
    // An account shared to view only saves nothing, as on its own pages.
    {
      get readOnly() {
        return props.account?.access === 'viewer'
      },
    },
  )
  loadGameIcons().catch(() => {})
  void loadTraveler(id)
}
provideFunHost(
  computed<FunHost>(() =>
    props.account
      ? {
          ...open,
          accountId: props.account.id,
          roster: true,
          teamKey: `fun:randomizer:${props.account.id}`,
        }
      : open,
  ),
)
</script>

<template>
  <FunPages :slug="slug" />
</template>
