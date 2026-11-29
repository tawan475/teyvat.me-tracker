<script setup lang="ts">
import type { AccountResponse } from '@gdt/shared'
import { computed } from 'vue'
import MapPage from '@/components/map/MapPage.vue'
import { liveVersions } from '@/live/journal'
import { provideAccount } from './account/context'

/**
 * The map inside the app's frame at `/map` (views/MapAppFrame.vue), over one
 * account or none. With an account it gets what an account page gets (the
 * account, re-read when live sync changes it), for its progress and the
 * "Not shared" strip.
 */
const props = defineProps<{ account: AccountResponse | null }>()

if (props.account) {
  provideAccount(
    computed(() => {
      const value = props.account as AccountResponse
      const version = liveVersions.get(value.id)
      return version ? { ...value, liveVersion: version } : value
    }),
    {
      get readOnly() {
        return props.account?.access === 'viewer'
      },
    },
  )
}
</script>

<template>
  <MapPage :account="account" frame="app" />
</template>
