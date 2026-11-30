<script setup lang="ts">
import type { AccountResponse } from '@gdt/shared'
import { computed, ref, useTemplateRef, watch } from 'vue'
import { useRoute, useRouter } from 'vue-router'
import { useMediaQuery } from '@vueuse/core'
import { ChevronDown, ChevronUp, Info, Layers, Minus, Plus } from 'lucide-vue-next'
import NotSharedStrip from '@/components/not-shared/NotSharedStrip.vue'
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
  loadExploreAreas,
  loadMapData,
  loadMapFloorShapes,
  loadMapText,
  loadTileIndex,
} from '@/data/map-data'
import {
  floorsShownAt,
  GAME_ZOOM,
  hoyolabLink,
  pointName,
  pointStates,
  searchPoints,
  stepLevel,
  type PointState,
  type TileIndex,
} from '@/data/map-model'
import {
  AREA_ZOOM_LEVEL,
  areaExploration,
  areaLabels as makeAreaLabels,
  entranceLines,
  filterLine,
  filterNames,
  filterOnMap,
  filterSet,
  floorChoices,
  hiddenByZoom,
  hideFoundBlock,
  keepInAreas,
  mapOfPoint,
  mapSea,
  menuGroups,
  parsePointId,
  placeParts,
  pointLink,
  pointsInAreas,
  REGION_ZOOM_LEVEL,
  regionAreaLists,
  regionCards,
  regionExploration,
  regionFiltered,
  shownPoints,
  TEYVAT_MAP_ID,
  toggleAreas,
  type AreaLabel,
  type RegionCard,
  type RegionLabel,
} from '@/data/map-page'
import type { MapPoint, PointKind } from '@/data/map-types'
import { useResource } from '@/data/use-resource'
import { formatNumber } from '@/lib/format'
import { t } from '@/i18n'
import { locale } from '@/i18n/locale'
import { useAccounts } from '@/stores/accounts'
import { useFeedback } from '@/stores/feedback'
import MapCanvas from './MapCanvas.vue'
import MapComments from './MapComments.vue'
import MapDetail from './MapDetail.vue'
import MapFloorPicker from './MapFloorPicker.vue'
import MapKindPanel, { type SearchResult } from './MapKindPanel.vue'
import MapRail, { type RailPick } from './MapRail.vue'
import MapRegionPanel from './MapRegionPanel.vue'
import { useMapSettings } from './map-settings'

/**
 * The interactive map (docs/plans/interactive-map.md, phase 1; design E,
 * then G2 for the menus): the icon rail with one flyout (search, a kind
 * group's tiles with counts, Hide found), the foldable region panel
 * (Teyvat's regions and the other maps; picking one centres the map there,
 * as in the game), area names with exploration % at mid zoom and region
 * names farther out, the region filter (R1: right-click a region card or an
 * area name; the flyout counts and the markers follow, "Only in …" names
 * it), the canvas, zoom buttons, the floor picker and the selected point's card. On
 * phones the rail and the region panel are bottom sheets (H-phone).
 * `account`: whose progress it shows (an account context is provided
 * around it then: views/MapAppPage.vue, the guest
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
/** The world areas' rows: regions' exploration and their areas (the region filter, R1). */
const areaRowsRes = useResource(
  () => 0,
  () => loadExploreAreas().catch(() => []),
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
/** The rail's open flyout (desktop; the first group opens with the page), or the phone sheet's pick. */
const flyout = ref<RailPick | null>('teleports')
const sheetPick = ref<RailPick>('teleports')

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

/**
 * The region panel's folded button. Beside an open card the panel is folded
 * (the two would cover the map), so showing it closes the card.
 */
function showRegions() {
  regionsFolded.value = false
  selected.value = null
}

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
  // No picker past the game's level 6 (D37).
  group.value && data.value && floorsShownAt(zoomLevel.value)
    ? floorChoices(group.value, data.value.floors, text.value)
    : [],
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

/**
 * The region filter (R1): the level-1 areas picked, in the order picked,
 * saved with the view; null = none (the whole map). The flyout's counts
 * and the markers follow it.
 */
const areasHere = computed(() =>
  map.value && data.value
    ? filterOnMap(settings.value.areas, data.value.points, map.value.scene)
    : [],
)
/** The filter on the current map only (D37); `filteredCards` rings by the whole list. */
const areaFilter = computed(() => filterSet(areasHere.value))
const wholeFilter = computed(() => filterSet(settings.value.areas))
const groups = computed(() =>
  map.value && data.value
    ? menuGroups(map.value, pointsInAreas(data.value.points, areaFilter.value), states.value)
    : [],
)
const groupOf = (pick: RailPick | null) =>
  pick && pick !== 'search' ? (groups.value.find((g) => g.id === pick) ?? null) : null
function railPick(pick: RailPick) {
  flyout.value = flyout.value === pick ? null : pick
}
function setKinds(kinds: readonly PointKind[]) {
  const add = kinds.filter((k) => !settings.value.kinds.includes(k))
  if (add.length) save({ ...settings.value, kinds: [...settings.value.kinds, ...add] })
}
/** The flyout of a group the map doesn't have (another map open) falls back to the first. */
watch(groups, (list) => {
  const id = (p: RailPick | null) => p && p !== 'search' && !list.some((g) => g.id === p)
  if (id(flyout.value)) flyout.value = list[0]?.id ?? null
  if (id(sheetPick.value)) sheetPick.value = list[0]?.id ?? 'search'
})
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
  shownPoints(
    keepInAreas(data.value?.points ?? [], areaFilter.value, selected.value),
    states.value,
    settings.value.hideFound,
    selected.value,
  ),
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
  flyout.value = null
  openPoint(point, true)
}

// ---- regions ------------------------------------------------------------------------------

const percents = computed(() =>
  data.value
    ? regionExploration(
        data.value.regions,
        data.value.points,
        areaRowsRes.data.value ?? [],
        props.account ? explorationRes.data.value?.explore : null,
      )
    : new Map<number, number | null>(),
)
const regionLists = computed(() =>
  data.value ? regionCards(data.value, text.value, percents.value) : { teyvat: [], other: [] },
)
/** Each region's level-1 areas: what right-clicking its card puts in the filter. */
const regionAreas = computed(() =>
  data.value
    ? regionAreaLists(data.value.regions, data.value.points, areaRowsRes.data.value ?? [])
    : new Map<number, number[]>(),
)
/** The region picked last ("current", as in the game); null until one is, or on another map. */
const currentRegion = ref<number | null>(null)
const regionTab = ref<'teyvat' | 'other'>('teyvat')
const regionsFolded = ref(false)
const regionsOpen = ref(false)
watch(
  () => map.value?.id,
  (id) => {
    if (!id) return
    regionTab.value = id === TEYVAT_MAP_ID ? 'teyvat' : 'other'
    const all = [...regionLists.value.teyvat, ...regionLists.value.other]
    if (all.find((c) => c.id === currentRegion.value)?.mapId !== id) currentRegion.value = null
  },
  { immediate: true },
)
const current = computed(() =>
  [...regionLists.value.teyvat, ...regionLists.value.other].find(
    (c) => c.id === currentRegion.value,
  ),
)
/** The folded panel's and the phone bar's text: "Teyvat · Liyue", another map's region alone, or the map. */
const placeLabel = computed(() => {
  const name = map.value ? mapName(map.value.id) : ''
  const c = current.value
  if (!c) return name
  return regionLists.value.teyvat.includes(c) && c.name !== name ? `${name} · ${c.name}` : c.name
})

/** Like the game: the map moves to the region's centre at the region zoom, and it is current. */
function pickRegion(card: RegionCard) {
  currentRegion.value = card.id
  regionsOpen.value = false
  canvas.value?.centreOn(card.x, card.z, REGION_ZOOM_LEVEL, card.mapId)
  if (card.mapId !== map.value?.id) {
    mapId.value = card.mapId
    selected.value = null
    floor.value = null
    save({ ...settings.value, map: card.mapId })
  }
}

const pct = (n: number) => `${formatNumber(n)}%`

// ---- the region filter (R1) ---------------------------------------------------------------

function saveAreas(areas: number[]) {
  save({ ...settings.value, areas })
}
/** Right-click a region card: all of its areas in or out. */
function filterRegion(card: RegionCard) {
  const areas = regionAreas.value.get(card.id) ?? []
  if (areas.length) saveAreas(toggleAreas(settings.value.areas, areas))
}
/** Right-click an area name on the map: that area in or out. */
function filterArea(label: AreaLabel) {
  saveAreas(toggleAreas(settings.value.areas, [label.area]))
}
/** Left-click an area name: the map centres on it, closer in. */
function pickArea(label: AreaLabel) {
  canvas.value?.centreOn(label.x, label.z, AREA_ZOOM_LEVEL)
}
const filteredCards = computed(() => {
  const held = wholeFilter.value
  const out = new Set<number>()
  if (!held) return out
  for (const card of [...regionLists.value.teyvat, ...regionLists.value.other]) {
    if (regionFiltered(regionAreas.value.get(card.id) ?? [], held)) out.add(card.id)
  }
  return out
})
const areaName = (area: number) => places.value?.get(area)?.area ?? ''
/** The flyout's "Only in …" line: regions and areas by name, in the order picked. */
const onlyIn = computed(() => {
  if (!areaFilter.value) return null
  const regions = [...regionLists.value.teyvat, ...regionLists.value.other].map((c) => ({
    id: c.id,
    name: c.name,
    areas: regionAreas.value.get(c.id) ?? [],
  }))
  return filterLine(filterNames(areasHere.value, regions, areaName))
})

/** The current map's area names for the canvas (mid zoom), each with its % when known. */
const areaLabels = computed<AreaLabel[]>(() =>
  data.value && map.value
    ? makeAreaLabels(
        data.value.points,
        map.value.scene,
        areaName,
        areaExploration(
          areaRowsRes.data.value ?? [],
          props.account ? explorationRes.data.value?.explore : null,
        ),
        pct,
      )
    : [],
)

/** The current map's region names for the canvas, shown when zoomed out. */
const regionLabels = computed<RegionLabel[]>(() =>
  [...regionLists.value.teyvat, ...regionLists.value.other]
    .filter((c) => c.mapId === map.value?.id)
    .map((c) => ({
      x: c.x,
      z: c.z,
      name: c.name,
      percent: c.percent === null ? null : pct(c.percent),
    })),
)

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
  // Phones and others with a share sheet get it; elsewhere the link is copied.
  if (typeof navigator.share === 'function') {
    try {
      await navigator.share({ title: detail.value?.name ?? 'Teyvat.me', url: link })
      return
    } catch (error) {
      // Closed without sharing: nothing more to do. Anything else falls back to copying.
      if (error instanceof DOMException && error.name === 'AbortError') return
    }
  }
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
/** The canvas clamps the far end (it knows the box): out until the whole map fits. */
const zoomBy = (step: number) => (zoomLevel.value = stepLevel(zoomLevel.value, step))
const railGroup = computed(() => groupOf(flyout.value))
const sheetGroup = computed(() => groupOf(sheetPick.value))
const teyvatName = computed(() => mapName(TEYVAT_MAP_ID))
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
      v-if="frame === 'public' || !wide"
      class="flex shrink-0 items-center gap-2 border-b border-border-default sm:gap-3"
      :class="
        frame === 'public'
          ? 'z-30 h-16 bg-surface-nav px-4 shadow-sm sm:px-6'
          : 'h-14 bg-surface-raised px-4 sm:px-6'
      "
    >
      <slot name="start" />
      <!-- Phones: the region selector is the bar's button (H-phone). -->
      <button
        v-if="!wide && map"
        type="button"
        class="inline-flex min-h-9 min-w-0 items-center gap-1.5 rounded-lg border border-border-default bg-surface-raised px-2.5 text-sm font-semibold text-text-primary shadow-sm hover:bg-surface-overlay"
        aria-haspopup="dialog"
        :aria-label="`${$t('map.regions')}: ${placeLabel}`"
        @click="regionsOpen = true"
      >
        <span class="truncate">{{ placeLabel }}</span>
        <ChevronDown class="size-4 shrink-0 text-text-muted" aria-hidden="true" />
      </button>
      <div v-if="frame === 'public'" class="ml-auto flex min-w-0 shrink-0 items-center gap-2">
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
      <div
        class="relative min-w-0 flex-1 overflow-hidden"
        :style="{ backgroundColor: mapSea(map?.id ?? mapId) }"
      >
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
            :region-labels="regionLabels"
            :area-labels="areaLabels"
            @select="onSelect"
            @floor-group="onFloorGroup"
            @area-pick="pickArea"
            @area-filter="filterArea"
          />

          <UiError
            v-if="indexRes.error.value"
            class="absolute top-16 right-28 left-3 z-20 lg:top-auto lg:right-auto lg:bottom-16 lg:left-1/2 lg:w-[28rem] lg:max-w-[calc(100%-2rem)] lg:-translate-x-1/2"
            :error="indexRes.error.value"
            :title="$t('map.loadFailed')"
            @retry="indexRes.reload()"
          />

          <!-- Desktop (G2): the icon rail and its one flyout. -->
          <div
            v-if="wide"
            class="pointer-events-none absolute top-4 bottom-4 left-4 z-10 flex items-start gap-2"
          >
            <UiPanel flush class="pointer-events-auto p-1.5 shadow-lg">
              <nav :aria-label="$t('map.menu')">
                <MapRail :groups="groups" :kinds="settings.kinds" :open="flyout" @pick="railPick" />
              </nav>
            </UiPanel>
            <UiPanel
              v-if="flyout"
              flush
              class="pointer-events-auto max-h-full w-[21.5rem] overflow-y-auto p-3.5 shadow-lg"
              :aria-label="railGroup ? $t(`map.groups.${railGroup.id}`) : $t('map.search')"
              @keydown.esc="flyout = null"
            >
              <MapKindPanel
                v-model:query="query"
                :group="railGroup"
                :kinds="settings.kinds"
                :kind-name="kindName"
                :hide-found="settings.hideFound"
                :block="hideBlock"
                :results="results"
                :more="Math.max(0, found.length - results.length)"
                :only="onlyIn"
                closable
                @kind="toggleKind"
                @all="setKinds"
                @hide="toggleHide"
                @pick="pickResult"
                @close="flyout = null"
                @clear="saveAreas([])"
              />
            </UiPanel>
          </div>
          <UiIconButton
            v-else
            :label="$t('map.menu')"
            class="absolute top-3 left-3 z-10 bg-surface-raised shadow-md"
            @click="menuOpen = true"
          >
            <Layers class="size-5" aria-hidden="true" />
          </UiIconButton>

          <!-- Right edge: the region panel (desktop), zoom, then the floor picker while a layer group is in view. -->
          <div
            class="pointer-events-none absolute top-3 right-3 bottom-3 z-10 flex flex-col items-end gap-1.5 lg:top-4 lg:bottom-4"
            :class="wide && detail ? 'lg:right-[24.75rem]' : 'lg:right-4'"
          >
            <template v-if="wide">
              <button
                v-if="regionsFolded || detail"
                type="button"
                class="pointer-events-auto inline-flex min-h-10 max-w-[18rem] items-center gap-1.5 rounded-xl border border-border-default bg-surface-raised px-3 text-sm font-semibold text-text-primary shadow-lg hover:bg-surface-overlay"
                :aria-label="`${$t('map.showRegions')}: ${placeLabel}`"
                :title="$t('map.showRegions')"
                :aria-expanded="false"
                @click="showRegions"
              >
                <span class="truncate">{{ placeLabel }}</span>
                <ChevronDown class="size-4 shrink-0 text-text-muted" aria-hidden="true" />
              </button>
              <UiPanel
                v-else
                flush
                class="pointer-events-auto max-h-[60%] w-[19rem] shrink-0 overflow-y-auto p-3 shadow-lg"
                :aria-label="$t('map.regions')"
              >
                <MapRegionPanel
                  v-model:tab="regionTab"
                  :teyvat="regionLists.teyvat"
                  :other="regionLists.other"
                  :teyvat-name="teyvatName"
                  :current="currentRegion"
                  :filtered="filteredCards"
                  @pick="pickRegion"
                  @filter="filterRegion"
                >
                  <template #end>
                    <UiIconButton
                      :label="$t('map.foldRegions')"
                      :aria-expanded="true"
                      @click="regionsFolded = true"
                    >
                      <ChevronUp class="size-4" aria-hidden="true" />
                    </UiIconButton>
                  </template>
                </MapRegionPanel>
              </UiPanel>
            </template>
            <UiIconButton
              :label="$t('map.zoomIn')"
              class="pointer-events-auto bg-surface-raised shadow-md"
              :class="wide ? 'mt-1' : ''"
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
            <MapComments v-if="selected !== null" :point="selected" />
          </div>
        </template>

        <!-- Desktop: the card lies over the map's right edge, so opening it never resizes or moves the map. -->
        <aside
          v-if="wide && detail"
          class="absolute inset-y-0 right-0 z-20 w-[23.75rem] overflow-y-auto border-l border-border-default bg-surface-raised"
        >
          <MapDetail v-bind="detail" @close="selected = null" @copy="copyLink" />
          <MapComments v-if="selected !== null" :point="selected" />
        </aside>
      </div>
    </div>

    <!-- Phones (H-phone): the rail sideways over the picked group's tiles. -->
    <UiModal :open="menuOpen" :title="$t('map.menu')" sheet @close="menuOpen = false">
      <nav class="-mx-1 mb-3" :aria-label="$t('map.menu')">
        <MapRail
          :groups="groups"
          :kinds="settings.kinds"
          :open="sheetPick"
          sideways
          @pick="sheetPick = $event"
        />
      </nav>
      <MapKindPanel
        v-model:query="query"
        :group="sheetGroup"
        :kinds="settings.kinds"
        :kind-name="kindName"
        :hide-found="settings.hideFound"
        :block="hideBlock"
        :results="results"
        :more="Math.max(0, found.length - results.length)"
        :only="onlyIn"
        @kind="toggleKind"
        @all="setKinds"
        @hide="toggleHide"
        @pick="pickResult"
        @clear="saveAreas([])"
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

    <UiModal :open="regionsOpen" :title="$t('map.regions')" sheet @close="regionsOpen = false">
      <MapRegionPanel
        v-model:tab="regionTab"
        :teyvat="regionLists.teyvat"
        :other="regionLists.other"
        :teyvat-name="teyvatName"
        :current="currentRegion"
        :filtered="filteredCards"
        @pick="pickRegion"
        @filter="filterRegion"
      />
    </UiModal>
  </div>
</template>
