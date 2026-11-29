<script setup lang="ts">
import { computed } from 'vue'
import AppShell from '@/components/shell/AppShell.vue'
import { useLiveUpdates } from '@/live/live-updates'
import { lastAccountId, useAccounts } from '@/stores/accounts'
import FunAppPages from './FunAppPages.vue'

/**
 * `/fun` for a signed-in user (views/FunPublicView.vue picks it): the app's
 * own frame, sidebar and all, around the Fun pages. The address names no
 * account, so the pages are over the one last opened on this device, the
 * same one the frame's switcher shows (AppShell `currentId`); picking another
 * there changes it in place. With no Genshin account yet the pages run as
 * they do signed out.
 */
defineProps<{ slug: string | null }>()

// Pages update as data arrives, as under /app (views/app/AppLayout.vue).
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
    <FunAppPages :key="account?.id ?? 'none'" :account="account" :slug="slug" />
  </AppShell>
</template>
