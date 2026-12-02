<script setup lang="ts">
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
 * a failed save puts it back and a toast says so. The server takes the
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
  const before = session.settings.mapShare ?? true
  try {
    await session.updateSettings({ mapShare: value })
  } catch (error) {
    const me = session.me
    // Put back unless a later change has replaced it.
    if (me && me.settings.mapShare === value) {
      session.me = { ...me, settings: { ...me.settings, mapShare: before } }
    }
    feedback.error(t('settings.mapShare.notSaved'), error)
  }
}
</script>

<template>
  <UiPanel :title="$t('shell.page.map')">
    <div :title="$t('settings.mapShare.tooltip')">
      <UiSwitch v-model="share" :label="$t('settings.mapShare.label')" />
    </div>
  </UiPanel>
</template>
