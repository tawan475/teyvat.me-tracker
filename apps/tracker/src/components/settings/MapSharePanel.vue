<script setup lang="ts">
import { POOL_TYPE_MIN_OPENINGS, POOL_TYPE_MIN_PLAYERS } from '@gdt/shared/map-pool'
import { POOL_OBJECT_MIN_ACCOUNTS } from '@gdt/shared/map-objects'
import { computed } from 'vue'
import UiPanel from '@/components/ui/UiPanel.vue'
import UiSwitch from '@/components/ui/UiSwitch.vue'
import { t } from '@/i18n'
import { useFeedback } from '@/stores/feedback'
import { useSession } from '@/stores/session'

/**
 * Settings › Map: whether this user's accounts' Capture chests count in the
 * map's shared figures ("From players" on a chest's card; user setting
 * `mapShare`, on by default). The switch applies before the server answers;
 * a failed save is put back by the session store and a toast says so. The server takes the
 * figures out (or adds them back) after it answers.
 */
const session = useSession()
const feedback = useFeedback()

const share = computed<boolean>({
  // A cached user from before the setting existed has no value: on, the default.
  get: () => session.settings.mapShare ?? true,
  set: (value) => void save(value),
})

async function save(value: boolean) {
  try {
    // The store puts the setting back itself when the save fails.
    await session.updateSettings({ mapShare: value })
  } catch (error) {
    feedback.error(t('settings.mapShare.notSaved'), error)
  }
}
</script>

<template>
  <UiPanel :title="$t('shell.page.map')">
    <div
      :title="
        $t('settings.mapShare.tooltip', {
          min: POOL_TYPE_MIN_PLAYERS,
          openings: POOL_TYPE_MIN_OPENINGS,
          objects: POOL_OBJECT_MIN_ACCOUNTS,
        })
      "
    >
      <UiSwitch v-model="share" :label="$t('settings.mapShare.label')" />
    </div>
  </UiPanel>
</template>
