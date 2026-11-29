<script setup lang="ts">
import { computed } from 'vue'
import { useRoute } from 'vue-router'
import FunPages from '@/components/fun/FunPages.vue'
import { provideFunHost } from '@/components/fun/host'
import { useAccount, useAccountRoute } from './context'

/**
 * Fun in guest mode (`/guest/fun`, docs/plans/fun.md): the pages of
 * components/fun/FunPages.vue over the account kept in this browser.
 * Everyone else's Fun is `/fun` (views/FunPublicView.vue): signed in, inside
 * the app's frame over the account last opened.
 */
const route = useRoute()
const account = useAccount()
const accountRoute = useAccountRoute()

const to = (slug?: string) => ({
  name: accountRoute('account-fun'),
  params: { accountId: account.value.id, ...(slug ? { page: slug } : {}) },
})

// The pages read the account only through this (components/fun/host.ts).
provideFunHost(
  computed(() => ({
    accountId: account.value.id,
    roster: true,
    teamKey: `fun:randomizer:${account.value.id}`,
    hub: to(),
    page: to,
  })),
)
</script>

<template>
  <FunPages :slug="typeof route.params.page === 'string' ? route.params.page : null" />
</template>
