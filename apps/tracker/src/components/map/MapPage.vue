<script setup lang="ts">
import type { AccountResponse } from '@gdt/shared'
import { computed, ref, useTemplateRef, watch } from 'vue'
import { useRoute, useRouter } from 'vue-router'
import { useMediaQuery } from '@vueuse/core'
import { Info, Layers, Minus, Plus } from 'lucide-vue-next'
import NotSharedStrip from '@/components/not-shared/NotSharedStrip.vue'
import FilterChip from '@/components/ui/FilterChip.vue'
import UiButton from '@/components/ui/UiButton.vue'
import UiError from '@/components/ui/UiError.vue'
import UiIconButton from '@/components/ui/UiIconButton.vue'
import UiModal from '@/components/ui/UiModal.vue'
import UiPanel from '@/components/ui/UiPanel.vue'
import UiSpinner from '@/components/ui/UiSpinner.vue'
import { loadCapturedCollections } from '@/data/collections'
import { copyText } from '@/data/import-setup'
import {
  loadAreaPlaces,
  loadMapData,
  loadMapFloorShapes,
  loadMapText,
  loadTileIndex,
} from '@/data/map-data'
import { mapMarkUrl } from '@/data/map-host'
import {
  clampLevel,
  GAME_ZOOM,
  hoyolabLink,
  MAP_MARKS,
  pointName,
  pointStates,
  searchPoints,
  type PointState,
  type TileIndex,
} from '@/data/map-model'
import {
  entranceLines,
  floorChoices,
  hiddenByZoom,
  hideFoundBlock,
  mapOfPoint,
  menuGroups,
  parsePointId,
  placeParts,
  pointLink,
  shownPoints,
} from '@/data/map-page'
import type { MapPoint, PointKind } from '@/data/map-types'
import { useResource } from '@/data/use-resource'
import { t } from '@/i18n'
import { locale } from '@/i18n/locale'
import { useAccounts } from '@/stores/accounts'
import { useFeedback } from '@/stores/feedback'
import MapCanvas from './MapCanvas.vue'
import MapDetail from './MapDetail.vue'
import MapFloorPicker from './MapFloorPicker.vue'
import MapMenu, { type SearchResult } from './MapMenu.vue'
import MapSwitcher from './MapSwitcher.vue'
import { useMapSettings } from './map-settings'

/**
 * The interactive map (docs/plans/interactive-map.md, phase 1; design E):
 * the bar with the map switcher, the floating menu (search, kinds with
 * counts, Hide found), the canvas, zoom buttons, the floor picker and the
 * selected point's card. `account`: whose progress it shows (an account
 * context is provided around it then: views/MapAppPage.vue, the guest
 * view); null signed out. `frame`: `public` is the whole window under its
 * own slim bar (`start` / `end` slots: brand, language, theme, Sign in),
 * `app` sits under the app shell's bar. Newest capture only (D10).
 */
const props = defineProps<{
  account: AccountResponse | null
  frame: 'public' | 'app'
}>()

const route = useRoute()
const router = useRouter()
const feedback = useFeedback()
const accounts = useAccounts()
const { settings, save } = useMapSettings()
const wide = useMediaQuery('(min-width: 64rem)')

// ---- data -------------------------------------------------------------------------------------

const dataRes = useResource(
  () => 0,
  () => loadMapData(),
)
const data = computed(() => dataRes.data.value ?? null)
const textRes = useResource(locale, (lang) => loadMapText(lang))
const text = computed(() => textRes.data.value ?? null)
const placesRes = useResource(locale, (lang) => loadAreaPlaces(lang).catch(() => null))
const places = computed(() => placesRes.data.value ?? null)

/** The account's newest exploration (D10: no time travel); null with no account or none shared. */
const explorationRes = useResource(
  () => props.account,
  async (account) =>
    account?.latest ? ((await loadCapturedCollections(account)).exploration?.value ?? null) : null,
)
const states = computed<ReadonlyMap<number, PointState>>(() =>
  pointStates(data.value?.points ?? [], props.account ? explorationRes.data.value : null),
)
const progressKnown = computed(() => [...states.value.values()].some((s) => s !== 'unknown'))
/** Hide found's hint while it can't work: sign in, upload a capture, or exploration not shared. */
const hideBlock = computed(() => hideFoundBlock(props.account, progressKnown.value))

// ---- the map shown ------------------------------------------------------------------------

const firstQuery = typeof route.query.m === 'string' ? route.query.m : null
const mapId = ref<string>(firstQuery ?? settings.value.map)
const map = computed(() => {
  const maps = data.value?.maps ?? []
  return (
    maps.find((m) => m.id === mapId.value) ??
    maps.find((m) => m.id === settings.value.map) ??
    maps[0] ??
    null
  )
})
const mapName = (id: string) => text.value?.maps[id] ?? id
const mapList = computed(() =>
  (data.value?.maps ?? []).map((m) => ({ id: m.id, name: mapName(m.id) })),
)

const NO_INDEX: TileIndex = { mapId: '', has: () => false }
/** A failed index shows the error over the map; "Try again" asks again (the cache dropped it). */
const indexRes = useResource(
  () => map.value,
  (m) => (m ? loadTileIndex(m) : Promise.resolve(NO_INDEX)),
)
const index = computed(() => indexRes.data.value ?? NO_INDEX)

const canvas = useTemplateRef<InstanceType<typeof MapCanvas>>('canvas')
const zoomLevel = ref<number>(GAME_ZOOM.openLevel)
const selected = ref<number | null>(null)
const floor = ref<number | null>(null)
const groupId = ref<number | null>(null)
const query = ref('')
const menuOpen = ref(false)

const pointById = computed(() => new Map((data.value?.points ?? []).map((p) => [p.id, p])))
const selectedPoint = computed(() =>
  selected.value === null ? null : (pointById.value.get(selected.value) ?? null),
)

function switchMap(id: string) {
  if (id === mapId.value) return
  mapId.value = id
  selected.value = null
  floor.value = null
  save({ ...settings.value, map: id })
}

/** A point from a link (`?p=`), a search or a click: its map, its floor, centred when asked. */
function openPoint(point: MapPoint, centre: boolean) {
  const target = data.value ? mapOfPoint(data.value.maps, point) : undefined
  if (!target) return
  const level = Math.min(zoomLevel.value, 3)
  if (centre) canvas.value?.centreOn(point.x, point.z, level, target.id)
  if (target.id !== mapId.value) {
    mapId.value = target.id
    save({ ...settings.value, map: target.id })
  }
  selected.value = point.id
  floor.value = point.floor || null
}

// A link's point once the data is in (the canvas mounts with the data, so it can centre).
const linked = parsePointId(route.query.p)
watch(
  () => !!canvas.value && !!data.value,
  (ready) => {
    if (!ready || linked === null) return
    const point = pointById.value.get(linked)
    if (point) openPoint(point, true)
  },
  { once: true },
)

// The address names the map and the point.
watch([() => map.value?.id, selected], ([id, point]) => {
  if (!id) return
  const query: Record<string, string> = { m: id }
  if (point !== null) query.p = String(point)
  if (route.query.m === query.m && route.query.p === query.p) return
  void router.replace({ query, hash: route.hash })
})

function onSelect(id: number | null) {
  selected.value = id
  const point = id === null ? null : pointById.value.get(id)
  if (point?.floor && point.floor !== floor.value) floor.value = point.floor
}

// ---- floors -------------------------------------------------------------------------------

/** The floor picker's group: the picked floor's while one is picked, else the one in view. */
const group = computed(() => {
  const groups = data.value?.groups ?? []
  if (floor.value !== null) {
    const own = groups.find((g) => g.floors.includes(floor.value!))
    if (own) return own
  }
  return groupId.value === null ? null : (groups.find((g) => g.id === groupId.value) ?? null)
})
/**
 * Another group in view drops the picked floor (back to the surface),
 * unless the selected point is on it: groups overlap, and a point on a
 * floor keeps its floor while it stays selected.
 */
function onFloorGroup(id: number | null) {
  groupId.value = id
  if (floor.value === null || selectedPoint.value?.floor === floor.value) return
  const g = id === null ? null : data.value?.groups.find((x) => x.id === id)
  if (!g?.floors.includes(floor.value)) floor.value = null
}
const choices = computed(() =>
  group.value && data.value ? floorChoices(group.value, data.value.floors, text.value) : [],
)
const groupName = computed(() =>
  group.value ? (places.value?.get(group.value.area)?.area ?? '') : '',
)
const shapesRes = useResource(
  () => floor.value !== null,
  (need) => (need ? loadMapFloorShapes().catch(() => []) : Promise.resolve([])),
)

const lines = computed(() => {
  const p = selectedPoint.value
  if (!p || !p.floor || p.floor !== floor.value || !data.value) return []
  return entranceLines(p, data.value.points, data.value.groups, data.value.floors)
})

// ---- the menu -----------------------------------------------------------------------------

const groups = computed(() =>
  map.value && data.value ? menuGroups(map.value, data.value.points, states.value) : [],
)
const kindName = (kind: PointKind) => text.value?.labels[kind] || kind
function toggleKind(kind: PointKind) {
  const on = settings.value.kinds.includes(kind)
  save({
    ...settings.value,
    kinds: on ? settings.value.kinds.filter((k) => k !== kind) : [...settings.value.kinds, kind],
  })
}
function toggleHide() {
  save({ ...settings.value, hideFound: !settings.value.hideFound })
}
const points = computed(() =>
  shownPoints(data.value?.points ?? [], states.value, settings.value.hideFound, selected.value),
)
const showHint = computed(() => hiddenByZoom(settings.value.kinds, zoomLevel.value))

/** Search results listed at most (waypoints share one name: "waypoint" matches hundreds). */
const MAX_RESULTS = 50
const found = computed(() =>
  data.value && text.value ? searchPoints(data.value.points, text.value, query.value) : [],
)
const results = computed<SearchResult[]>(() =>
  found.value.slice(0, MAX_RESULTS).map((p) => ({
    id: p.id,
    kind: p.kind,
    name: pointName(p, text.value!),
    place: placeOf(p, true),
  })),
)

function placeOf(p: MapPoint, withMap: boolean): string {
  const on = data.value ? mapOfPoint(data.value.maps, p) : undefined
  const name = on ? mapName(on.id) : ''
  const parts = placeParts(p, name, places.value, text.value)
  if (withMap && on && on.id !== map.value?.id && !parts.includes(name)) parts.push(name)
  return parts.join(' · ')
}

function pickResult(id: number) {
  const point = pointById.value.get(id)
  if (!point) return
  query.value = ''
  menuOpen.value = false
  openPoint(point, true)
}

// ---- the card -----------------------------------------------------------------------------

const detail = computed(() => {
  const p = selectedPoint.value
  if (!p || !text.value) return null
  const on = data.value ? mapOfPoint(data.value.maps, p) : undefined
  return {
    kind: p.kind,
    name: pointName(p, text.value),
    place: placeOf(p, false),
    state: states.value.get(p.id) ?? 'unknown',
    hoyolab: on ? hoyolabLink(on, p.x, p.z, locale.value) : null,
  }
})

async function copyLink(event: MouseEvent) {
  const p = selectedPoint.value
  const on = p && data.value ? mapOfPoint(data.value.maps, p) : undefined
  if (!p || !on) return
  const link = pointLink(location.origin, on, p.id)
  const ok = await copyText(link, event.currentTarget as HTMLElement | null)
  feedback.toast(
    ok
      ? { tone: 'success', title: t('map.linkCopied'), detail: link }
      : { tone: 'danger', title: t('common.copyFailed'), detail: link },
  )
}

// ---- the bar ------------------------------------------------------------------------------

const progressName = computed(() => (props.account ? accounts.displayName(props.account) : ''))
const canvasLabel = computed(() => t('map.canvas', { map: map.value ? mapName(map.value.id) : '' }))
const zoomBy = (step: number) => (zoomLevel.value = clampLevel(zoomLevel.value + step))
const markOf = (kind: PointKind) => mapMarkUrl(MAP_MARKS[kind].sprite)
</script>

<template>
  <div
    class="flex min-h-0 flex-col bg-surface-base text-text-primary"
    :class="
      frame === 'public'
        ? 'h-dvh'
        : 'h-[calc(100dvh-var(--app-bar-bottom,4rem)-4.5rem-env(safe-area-inset-bottom))] lg:h-[calc(100dvh-var(--app-bar-bottom,4rem))]'
    "
  >
    <h1 class="sr-only">{{ $t('shell.page.map') }}</h1>
    <!-- The bar: the public page's own (solid, no blur, like the app's), or a row under the app's. -->
    <header
      class="flex shrink-0 items-center gap-2 border-b border-border-default sm:gap-3"
      :class="
        frame === 'public'
          ? 'z-30 h-16 bg-surface-nav px-4 shadow-sm sm:px-6'
          : 'h-14 bg-surface-raised px-4 sm:px-6'
      "
    >
      <slot name="start" />
      <MapSwitcher
        v-if="mapList.length && map"
        :model-value="map.id"
        :maps="mapList"
        class="min-w-0"
        @update:model-value="switchMap"
      />
      <div class="ml-auto flex min-w-0 shrink-0 items-center gap-2">
        <span
          v-if="account"
          class="flex min-w-0 items-center gap-1.5 text-sm"
          :title="$t('map.progressTitle')"
        >
          <span class="text-text-secondary max-sm:hidden">{{ $t('map.progressOf') }}</span>
          <span class="max-w-[12rem] truncate font-semibold">{{ progressName }}</span>
        </span>
        <span
          v-else
          class="inline-flex items-center gap-1 text-sm text-text-secondary max-md:hidden"
          :title="$t('map.savedHereTitle')"
        >
          {{ $t('map.savedHere') }}
          <Info class="size-4 shrink-0 text-text-muted" aria-hidden="true" />
        </span>
        <slot name="end" />
      </div>
    </header>

    <div v-if="account" class="shrink-0 px-4 pt-2 empty:hidden sm:px-6">
      <NotSharedStrip :parts="['exploration']" />
    </div>

    <div class="flex min-h-0 flex-1">
      <div class="relative min-w-0 flex-1 overflow-hidden bg-[#165466]">
        <UiError
          v-if="dataRes.error.value"
          class="absolute inset-x-4 top-4"
          :error="dataRes.error.value"
          :title="$t('map.loadFailed')"
          @retry="dataRes.reload()"
        />
        <div v-else-if="!data || !map" class="grid h-full place-items-center">
          <UiSpinner class="size-8 text-white" />
        </div>
        <template v-else>
          <MapCanvas
            ref="canvas"
            v-model:zoom-level="zoomLevel"
            :map="map"
            :index="index"
            :points="points"
            :states="states"
            :groups="data.groups"
            :floors="data.floors"
            :floor-shapes="shapesRes.data.value"
            :floor="floor"
            :selected="selected"
            :kinds="settings.kinds"
            :lines="lines"
            :label="canvasLabel"
            @select="onSelect"
            @floor-group="onFloorGroup"
          />

          <UiError
            v-if="indexRes.error.value"
            class="absolute top-16 right-28 left-3 z-20 lg:top-4 lg:right-20 lg:left-[24rem] lg:max-w-md"
            :error="indexRes.error.value"
            :title="$t('map.loadFailed')"
            @retry="indexRes.reload()"
          />

          <!-- What the map shows: a floating panel from lg, behind the layers button below. -->
          <UiPanel
            v-if="wide"
            flush
            class="absolute top-4 left-4 z-10 max-h-[calc(100%-2rem)] w-[22rem] overflow-y-auto shadow-lg"
            :aria-label="$t('map.menu')"
          >
            <div class="p-3.5">
              <MapMenu
                v-model:query="query"
                :groups="groups"
                :kinds="settings.kinds"
                :kind-name="kindName"
                :hide-found="settings.hideFound"
                :block="hideBlock"
                :results="results"
                :more="Math.max(0, found.length - results.length)"
                @kind="toggleKind"
                @hide="toggleHide"
                @pick="pickResult"
              />
            </div>
          </UiPanel>
          <div v-else class="absolute top-3 right-[4.25rem] left-3 z-10 flex items-center gap-2">
            <UiIconButton
              :label="$t('map.menu')"
              class="shrink-0 bg-surface-raised shadow-md"
              @click="menuOpen = true"
            >
              <Layers class="size-5" aria-hidden="true" />
            </UiIconButton>
            <div
              class="scroll-hide scroll-fade-x flex min-w-0 gap-1.5 overflow-x-auto p-0.5"
              role="group"
              :aria-label="$t('map.menu')"
            >
              <template v-for="g in groups" :key="g.id">
                <FilterChip
                  v-for="row in g.kinds"
                  :key="row.kind"
                  :pressed="settings.kinds.includes(row.kind)"
                  class="bg-surface-raised pl-1 shadow-sm"
                  @toggle="toggleKind(row.kind)"
                >
                  <img
                    :src="markOf(row.kind)"
                    alt=""
                    class="size-6 object-contain"
                    :class="settings.kinds.includes(row.kind) ? '' : 'opacity-45 grayscale'"
                    data-skeleton="off"
                  />
                  {{ kindName(row.kind) }}
                </FilterChip>
              </template>
            </div>
          </div>

          <!-- Right edge: zoom, then the floor picker while a layer group is in view. -->
          <div
            class="pointer-events-none absolute top-3 right-3 bottom-3 z-10 flex flex-col items-end gap-1.5 lg:top-4 lg:right-4 lg:bottom-4"
          >
            <UiIconButton
              :label="$t('map.zoomIn')"
              class="pointer-events-auto bg-surface-raised shadow-md"
              @click="zoomBy(-GAME_ZOOM.buttonLevelStep)"
            >
              <Plus class="size-5" aria-hidden="true" />
            </UiIconButton>
            <UiIconButton
              :label="$t('map.zoomOut')"
              class="pointer-events-auto bg-surface-raised shadow-md"
              @click="zoomBy(GAME_ZOOM.buttonLevelStep)"
            >
              <Minus class="size-5" aria-hidden="true" />
            </UiIconButton>
            <MapFloorPicker
              v-if="choices.length > 1"
              v-model="floor"
              :choices="choices"
              :name="groupName"
              class="pointer-events-auto mt-2 min-h-0 lg:my-auto"
              :class="!wide && detail ? 'max-h-[calc(100%-18rem)]' : ''"
            />
          </div>

          <p
            v-if="showHint && (wide || !detail)"
            class="pointer-events-none absolute bottom-5 left-1/2 z-10 max-w-[calc(100%-2rem)] -translate-x-1/2 rounded-full bg-surface-raised px-4 py-1.5 text-center text-sm text-text-secondary shadow-lg"
          >
            {{ $t('map.zoomHint') }}
          </p>

          <!-- The card on phones: a sheet over the map's foot. -->
          <div
            v-if="!wide && detail"
            class="absolute inset-x-0 bottom-0 z-20 max-h-[70%] overflow-y-auto rounded-t-2xl bg-surface-raised shadow-lg"
          >
            <MapDetail v-bind="detail" sheet @close="selected = null" @copy="copyLink" />
          </div>
        </template>
      </div>

      <aside
        v-if="wide && detail"
        class="w-[23.75rem] shrink-0 overflow-y-auto border-l border-border-default bg-surface-raised"
      >
        <MapDetail v-bind="detail" @close="selected = null" @copy="copyLink" />
      </aside>
    </div>

    <UiModal :open="menuOpen" :title="$t('map.menu')" sheet @close="menuOpen = false">
      <MapMenu
        v-model:query="query"
        :groups="groups"
        :kinds="settings.kinds"
        :kind-name="kindName"
        :hide-found="settings.hideFound"
        :block="hideBlock"
        :results="results"
        :more="Math.max(0, found.length - results.length)"
        @kind="toggleKind"
        @hide="toggleHide"
        @pick="pickResult"
      />
      <template v-if="!account">
        <p class="mt-4 text-sm text-text-secondary">{{ $t('map.savedHereTitle') }}</p>
        <!-- The public bar has no room for Sign in on a phone: it is here. -->
        <UiButton
          v-if="frame === 'public'"
          :to="{ path: '/login', query: { next: route.fullPath } }"
          variant="primary"
          class="mt-3 sm:hidden"
        >
          {{ $t('common.signIn') }}
        </UiButton>
      </template>
    </UiModal>
  </div>
</template>
