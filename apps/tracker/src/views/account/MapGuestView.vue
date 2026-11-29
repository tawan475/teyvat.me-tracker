<script setup lang="ts">
import MapPage from '@/components/map/MapPage.vue'
import { useAccount } from './context'

/**
 * The map in guest mode (`/guest/map`): `/map` over the account kept in this
 * browser (everyone else's is views/MapPublicView.vue). The view is saved in
 * this browser, as signed out.
 */
const account = useAccount()
</script>

<template>
  <MapPage :account="account" frame="app" />
</template>
