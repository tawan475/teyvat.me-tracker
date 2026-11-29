<script setup lang="ts">
import { computed } from 'vue'
import AppShell from '@/components/shell/AppShell.vue'
import { useLiveUpdates } from '@/live/live-updates'
import { lastAccountId, useAccounts } from '@/stores/accounts'
import MapAppPage from './MapAppPage.vue'

/**
 * `/map` for a signed-in user (views/MapPublicView.vue picks it), like Fun's
 * frame (FunAppFrame): the app's own frame around the map, over the account
 * last opened on this device, the one the frame's switcher shows; picking
 * another there changes it in place. With no Genshin account yet the map
 * shows no progress.
 */

// The map follows new captures, as under /app (views/app/AppLayout.vue).
useLiveUpdates()

const accounts = useAccounts()
const account = computed(() => {
  const last = lastAccountId()
  return (last ? accounts.byId.get(last) : undefined) ?? accounts.list[0] ?? null
})
</script>

<template>
  <AppShell>
    <!-- Remounted per account: what it provides is one account's. -->
    <MapAppPage :key="account?.id ?? 'none'" :account="account" />
  </AppShell>
</template>
