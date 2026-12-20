<script setup lang="ts">
import type { AccountResponse } from '@gdt/shared'
import type { ChestRecord } from '@gdt/shared/chests'
import {
  computed,
  defineAsyncComponent,
  onBeforeUnmount,
  onMounted,
  ref,
  shallowRef,
  useTemplateRef,
  watch,
  watchEffect,
} from 'vue'
import { useRoute, useRouter } from 'vue-router'
import { useMediaQuery } from '@vueuse/core'
import { ChevronDown, ChevronUp, CircleHelp, Info, Layers, Minus, Plus } from 'lucide-vue-next'
import { readJson, writeJson } from '@/lib/storage'
import {
  decodeMapState,
  encodeMapState,
  MAP_STATE_KEY,
  mapStart,
  startAllowsHelp,
  startView,
  stateOn,
} from '@/data/map-local-state'
import {
  helpShownThisLoad,
  MAP_HELP_KEY,
  MAP_HELP_VERSION,
  noteHelpShown,
  shouldShowHelp,
} from '@/data/map-help'
import NotSharedStrip from '@/components/not-shared/NotSharedStrip.vue'
import UiButton from '@/components/ui/UiButton.vue'
import UiError from '@/components/ui/UiError.vue'
import UiIconButton from '@/components/ui/UiIconButton.vue'
import UiModal from '@/components/ui/UiModal.vue'
import UiPanel from '@/components/ui/UiPanel.vue'
import UiSpinner from '@/components/ui/UiSpinner.vue'
import { loadCapturedCollections } from '@/data/collections'
import { copyText } from '@/lib/clipboard'
import {
  loadAreaPlaces,
  loadExploreAreas,
  loadMapData,
  loadMapFloorShapes,
  loadMapText,
  loadPinFloors,
  loadTileIndex,
} from '@/data/map-data'
import {
  floorsShownAt,
  GAME_ZOOM,
  hoyolabLink,
  shownFloors,
  kindShownAt,
  pointName,
  pointStates,
  searchPoints,
  stepLevel,
  toggleHideFound,
  type PointState,
  type MapViewChange,
  type TileIndex,
} from '@/data/map-model'
import {
  isMarkerNotFound,
  loadMarkerGroup,
  loadMarkerIndex,
  loadMarkerKinds,
  loadMarkerNames,
  recheckMarkerIndex,
} from '@/data/map-marker-data'
import {
  defaultMarkerKinds,
  findLoadedMarker,
  findMarkerOnMap,
  fillAreas,
  floorAfterPick,
  groupCounts,
  groupsToLoad,
  linkStillWanted,
  markerFloor,
  markerFloorToShow,
  markerKindRows,
  markerKindsOn,
  markerRailGroups,
  markersInAreas,
  TILE_SEARCH_FROM,
  tierRows,
  type FoundMarker,
} from '@/data/map-marker-view'
import {
  isMarkerId,
  markerId,
  markerNumber,
  markerNumberBound,
  searchMarkerKinds,
  type MarkerGroup,
  type MarkerKind,
} from '@/data/map-markers'
import { flyoutCounts, markersNotFound } from '@/data/map-marks'
import {
  CHEST_GROUPS,
  OWN_CHEST_BASE,
  OWN_KIND_BASE,
  chestLook,
  bulkOffer,
  chestCandidates,
  chestKindLooks,
  foundWords,
  chestFacts,
  chestMatchOf,
  chestPositions,
  closedByCapture,
  findOwnChest,
  isOwnChest,
  openedInStore,
  orderDrops,
  ownChestGroup,
  ownChestKeyOf,
  ownChestKinds,
  samePlaces,
  shownFound,
  type BulkMark,
  type ChestMatch,
  type DropItem,
  type OwnChestKey,
} from '@/data/map-chests'
import {
  familyGroups,
  isObjectPin,
  objectPins,
  pinChangeKeys,
  pinKinds,
  pinStates,
  recordsByKey,
  unknownPins,
  withMore,
  withObjectPins,
  type PinState,
} from '@/data/map-object-pins'
import { pinFloorAt, type FloorOf } from '@/data/map-pin-floor'
import { isDemoAccount } from '@/api/inspect'
import { keyPointId, parseKeyPoint } from '@gdt/shared/map-comments'
import {
  capturedOpenings,
  objectGroups,
  markersDoneByObjects,
  objectOverrides,
  objectsToDismiss,
  withoutUnmarked,
} from '@/data/map-objects'
import { weaponInfo } from '@gdt/game-data/catalog'
import { pinFill } from '@/data/map-pins'
import { mapMarkUrl } from '@/data/map-host'
import { gameIcon, loadGameIcons, loadMaterialIcons, materialIcon, weaponIcon } from '@/lib/assets'
import { itemName } from '@/data/weapons'
import { materialName, materialRarity } from '@/utils/materials'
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
  hideFoundByCategory,
  keepInAreas,
  mapOfPoint,
  mapSea,
  menuGroups,
  placeLine,
  placeParts,
  pointLink,
  parseLinkPlace,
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
import { trackedKindIds, trackedPointKinds } from '@/data/map-track'
import { useResource } from '@/data/use-resource'
import { formatNumber } from '@/lib/format'
import { t, te } from '@/i18n'
import { locale } from '@/i18n/locale'
import { useAccounts } from '@/stores/accounts'
import { useFeedback } from '@/stores/feedback'
import MapCanvas from './MapCanvas.vue'
import MapComments from './MapComments.vue'
import MapGuide from './MapGuide.vue'
import MapReportDialog, { type MapReportSubject } from './MapReportDialog.vue'
import { APP_VERSION } from '@/lib/app-version'
import { markerReportStatus } from '@/data/map-report'
import { useSession } from '@/stores/session'
import MapDetail, { type ChestCapture, type ChestDrop, type ChestPool } from './MapDetail.vue'
import { orderPoolItems, poolChestOf, poolItemsShown } from '@/data/map-pool'
import { farmingRouteUrl } from '@/data/map-routes'
import { POOL_ARTIFACTS, poolItem } from '@gdt/shared/map-pool'
import { useMapPool, useMapPoolObjects } from './use-map-pool'
import MapFloorPicker from './MapFloorPicker.vue'
import MapMarksImportDialog from './MapMarksImportDialog.vue'
import MapKindPanel, {
  type KindResult,
  type MarkerFlyout,
  type MarkerTile,
  type SearchResult,
} from './MapKindPanel.vue'
import MapRail, { type RailMarkerGroup, type RailPick } from './MapRail.vue'
import MapRegionPanel from './MapRegionPanel.vue'
import { useMapSettings } from './map-settings'
import { useMapMarks } from './use-map-marks'
import { loadDropItems, useMapChests } from './use-map-chests'
import { useMapObjects } from './use-map-objects'
import { useReadOnly } from '@/views/account/context'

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
const { settings, save, upgradeWith } = useMapSettings()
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
/**
 * How the page opened (T24): a link naming a point or another map wins;
 * else this device's remembered state (also after a reload, whose address
 * the page wrote itself); else Mondstadt. The map itself follows the
 * address, then the saved view (`mapView`, the account's when signed in);
 * the remembered centre, floor and point apply only on their own map.
 */
const start = mapStart(route.query, decodeMapState(readJson<unknown>(MAP_STATE_KEY, null)))
const mapId = ref<string>(firstQuery ?? settings.value.map)
/** The remembered state for the map that opens, when it is that map's. */
const restored = stateOn(start, mapId.value)
const remembered = start.kind === 'restore' ? start.state : null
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

/** Markers marked found (T4): on the account, else in this browser; a viewer only reads them. */
const inspectOnly = useReadOnly()
const marks = useMapMarks({
  account: () => props.account,
  scene: () => map.value?.scene ?? null,
  readOnly: () => inspectOnly || props.account?.access === 'viewer',
})
/** The HoYoLAB marks import (T7), opened from the bulk mark's confirm box. */
const importOpen = ref(false)
/** Our names of HoYoLAB's maps, by their map id. */
const hoyolabMapNames = computed(
  () =>
    new Map(
      (data.value?.maps ?? []).flatMap((m) =>
        m.hoyolab ? [[m.hoyolab.mapId, mapName(m.id)] as const] : [],
      ),
    ),
)
/** The chests the account's Capture saw (T6), matched to the markers further down. */
const chests = useMapChests({
  account: () => props.account,
  readOnly: () => inspectOnly || props.account?.access === 'viewer',
})
/** The account's stored chests on this map (empty signed out). */
const sceneChests = computed(() => {
  const scene = map.value?.scene
  return (scene === undefined ? undefined : chests.scenes.value.get(scene)) ?? []
})
/** The world objects the account's Capture saw (gi_objects): they only unmark markers. */
const objects = useMapObjects({
  account: () => props.account,
  readOnly: () => inspectOnly || props.account?.access === 'viewer',
})
/** The account's stored objects on this map (empty signed out). */
const sceneObjects = computed(() => {
  const scene = map.value?.scene
  return (scene === undefined ? undefined : objects.scenes.value.get(scene)) ?? []
})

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
const floor = ref<number | null>(restored?.floor ?? null)
const groupId = ref<number | null>(null)
const query = ref('')
const menuOpen = ref(false)
/**
 * The rail's open flyout (desktop; the first group opens with the page), or
 * the phone sheet's pick; both as this device left them (a group the map
 * lacks falls back below).
 */
const flyout = ref<RailPick | null>(remembered ? remembered.flyout : 'teleports')
const sheetPick = ref<RailPick>(remembered?.sheet ?? 'teleports')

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

/** The phone card's height (rem; `max-h-[calc(100%-18rem)]` keeps the floor picker clear of it). */
const SHEET_REM = 18
/** CSS px the phone card covers at the map's foot (the canvas caps it): 0 on desktop, where the card is beside. */
function sheetCover(): number {
  if (wide.value) return 0
  const rem = Number.parseFloat(getComputedStyle(document.documentElement).fontSize) || 16
  return SHEET_REM * rem
}

/** A point from a link (`?p=`), a search or a click: its map, its floor, centred when asked. */
function openPoint(point: MapPoint, centre: boolean) {
  const target = data.value ? mapOfPoint(data.value.maps, point) : undefined
  if (!target) return
  const level = Math.min(zoomLevel.value, 3)
  // On a phone the card opens over the map's foot: centred in the part above it.
  if (centre) canvas.value?.centreOn(point.x, point.z, level, target.id, sheetCover())
  if (target.id !== mapId.value) {
    mapId.value = target.id
    save({ ...settings.value, map: target.id })
  }
  selected.value = point.id
  floor.value = point.floor || null
}

/** A link's point (centred on), else the remembered selected point (its card reopens, the view stays). */
const linked = start.kind === 'link' ? start.point : null
const wantedPoint = linked ?? restored?.selected ?? null
/** Set once the page has opened its view and wanted point: the address is written from then on. */
const opened = ref(false)
// Once the data is in (the canvas mounts with the data): the view the page opens at, then the
// wanted point.
watch(
  () => !!canvas.value && !!data.value,
  (ready) => {
    if (!ready) return
    const view = linked === null && map.value ? startView(start, map.value) : null
    if (view) canvas.value?.centreOn(view.x, view.z, view.level)
    const point = wantedPoint === null ? undefined : pointById.value.get(wantedPoint)
    if (point) openPoint(point, linked !== null)
    opened.value = true
  },
  { once: true },
)

/** A link's (or the remembered) marker id while its groups are searched (`?p=` stays in the address meanwhile). */
const linkPending = ref<number | null>(
  wantedPoint !== null && isMarkerId(wantedPoint) ? wantedPoint : null,
)
/**
 * A link's keyed pin (a Capture chest or an object pin, by the game's key:
 * `keyPointId`) while the account's stores and the pins are read; and the
 * link's place (`?at=`), where the map opens when this viewer's map has no
 * such pin (another player's own chest).
 */
const keyPending = ref<number | null>(
  wantedPoint !== null && parseKeyPoint(wantedPoint) ? wantedPoint : null,
)
const linkPlace = parseLinkPlace(route.query.at)
// The visitor picked something meanwhile: the link's marker is no longer wanted.
watch(selected, (id) => {
  if (id !== null) {
    linkPending.value = null
    keyPending.value = null
  }
})
/** The selection's keyed id (an own chest's or an object pin's), set further down. */
const selectedKeyId = shallowRef<number | null>(null)

// The address names the map and the point (a link's marker until it is found or given up);
// a built-in point's not before it is open, or a write naming no point could land after it.
// A keyed pin is named by its key's id (own chests and object pins, T27).
watch(
  [() => map.value?.id, selected, linkPending, keyPending, selectedKeyId, opened],
  ([id, point, pending, keyed, selectedKey, ready]) => {
    const waiting = pending ?? keyed
    if (!id || (!ready && waiting === null)) return
    const query: Record<string, string> = { m: id }
    const n = point === null ? null : markerNumber(point)
    if (selectedKey !== null) query.p = String(selectedKey)
    else if (point !== null && !isOwnChest(n) && !isObjectPin(n)) query.p = String(point)
    else if (waiting !== null) query.p = String(waiting)
    if (route.query.m === query.m && route.query.p === query.p) return
    void router.replace({ query, hash: route.hash })
  },
)

/**
 * The region panel's folded button. Beside an open card the panel is folded
 * (the two would cover the map), so showing it closes the card.
 */
function showRegions() {
  regionsFolded.value = false
  selected.value = null
}

/** A point picked: its card, on its floor; one on the surface leaves the cave shown (the user, 2026-12-20). */
function onSelect(id: number | null) {
  selected.value = id
  if (id === null || !data.value) return
  const n = markerNumber(id)
  // An own chest is in no marker file: its own floor.
  const own = isOwnChest(n) ? capturePinFloor(n) : undefined
  if (own !== undefined) {
    floor.value = own
    return
  }
  const at = pointById.value.get(id) ?? (n === null ? null : findLoadedMarker(mapMarkers.value, n))
  // A marker known only by its layer group opens on that group's default floor.
  if (at) floor.value = floorAfterPick(at.floor, floor.value, data.value.floors, data.value.groups)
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
  if (g?.floors.includes(floor.value)) return
  // A cave linked with the picked floor's group is drawn with it: panning there keeps the floor.
  if (g && shown.value.some((f) => g.floors.includes(f))) return
  floor.value = null
}
/** The floors drawn: the picked one, then its group's other floors and its linked groups', dimmer (1.21.26). */
const shown = computed(() =>
  data.value ? shownFloors(floor.value, data.value.groups, data.value.floors) : [],
)
/** A click on another floor drawn dimmer: that floor becomes the picked one; beside them all (null): the surface. */
function pickFloor(id: number | null) {
  if (id === null || shown.value.includes(id)) floor.value = id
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
function clearKinds(kinds: readonly PointKind[]) {
  const left = settings.value.kinds.filter((k) => !kinds.includes(k))
  if (left.length !== settings.value.kinds.length) save({ ...settings.value, kinds: left })
}
const kindName = (kind: PointKind) => text.value?.labels[kind] || kind
function toggleKind(kind: PointKind) {
  const on = settings.value.kinds.includes(kind)
  save({
    ...settings.value,
    kinds: on ? settings.value.kinds.filter((k) => k !== kind) : [...settings.value.kinds, kind],
  })
}
/** A flyout's category for Hide found (its group id); none for the search. */
const categoryOf = (pick: RailPick | null) => (pick && pick !== 'search' ? pick : null)
/** Whether Hide found is on in a category (its flyout's button shows pressed). */
const hidesFound = (category: string | null) =>
  !!category && settings.value.hideFoundIn.includes(category)
/** Hide found on or off in one category only: the flyout's own group. */
function toggleHide(category: string | null) {
  if (!category) return
  save({ ...settings.value, hideFoundIn: toggleHideFound(settings.value.hideFoundIn, category) })
}
/** Whether Track left is on in a category (T18; its flyout's button shows pressed). */
const tracks = (category: string | null) => !!category && settings.value.trackIn.includes(category)
/** Track left on or off in one category only: the flyout's own group. */
function toggleTrack(category: string | null) {
  if (!category) return
  save({ ...settings.value, trackIn: toggleHideFound(settings.value.trackIn, category) })
}
const points = computed(() =>
  shownPoints(
    keepInAreas(data.value?.points ?? [], areaFilter.value, selected.value),
    states.value,
    settings.value.hideFoundIn,
    selected.value,
  ),
)
/** The zoom note: a kind on but not drawn at this zoom, or more pins in view than a frame draws. */
const showHint = computed(
  () =>
    hiddenByZoom(settings.value.kinds, zoomLevel.value) ||
    (canvasMarkers.value.length > 0 &&
      (!kindShownAt('waypoint', zoomLevel.value) || markersCapped.value)),
)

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

// ---- markers (map-p2) ---------------------------------------------------------------------

/**
 * The marker files' index, kinds and names (gi-cdn, contract v1). A failure
 * never stops the map: the flyout says so quietly, with Try again.
 */
const markerBaseRes = useResource(locale, async (lang) => {
  const index = await loadMarkerIndex()
  const [kinds, names] = await Promise.all([
    loadMarkerKinds(index.rev),
    loadMarkerNames(index.rev, lang),
  ])
  return { index, kinds, names }
})
const markerBase = computed(() => markerBaseRes.data.value ?? null)
// Icons not on gi-cdn resolve like any game image (nanoka first): the names nanoka lacks, once.
void loadGameIcons().catch(() => {})

/** Group files loaded, by map and group (`<map>\n<group>`); a failed load sets `groupFailed`. */
const markerFiles = shallowRef(new Map<string, MarkerGroup>())
const groupFailed = ref(false)
const markersFailed = computed(() => !!markerBaseRes.error.value || groupFailed.value)

function loadGroup(mapKey: string, group: string): Promise<MarkerGroup> {
  const base = markerBase.value
  if (!base) return Promise.reject(new Error('Markers not loaded'))
  const key = `${mapKey}\n${group}`
  const had = markerFiles.value.get(key)
  if (had) return Promise.resolve(had)
  const rev = base.index.rev
  return loadMarkerGroup(rev, mapKey, group).then(
    (file) => {
      // A file of a revision given up meanwhile (`newRevision`) is not kept.
      if (markerBase.value?.index.rev === rev && !markerFiles.value.has(key)) {
        const next = new Map(markerFiles.value)
        next.set(key, file)
        markerFiles.value = next
      }
      return file
    },
    (error: unknown) => {
      groupFailed.value = true
      if (isMarkerNotFound(error)) void newRevision()
      throw error
    },
  )
}

/**
 * A marker file answered 404: this tab may hold a revision no longer
 * deployed. The index is read once more (at most every 5 minutes: never a
 * loop); a new revision reloads the kinds, the names and the groups in use.
 */
async function newRevision() {
  if (!(await recheckMarkerIndex())) return
  markerFiles.value = new Map()
  groupFailed.value = false
  await markerBaseRes.reload()
}

/** The current map's loaded groups, by group: the seed's files as loaded (never with object pins). */
const seedMarkers = computed(() => {
  const out = new Map<string, MarkerGroup>()
  const id = map.value?.id
  if (!id) return out
  for (const [key, file] of markerFiles.value) {
    const [m, group] = key.split('\n') as [string, string]
    if (m === id) out.set(group, file)
  }
  // Points that came without an area take their nearest neighbour's, once per file.
  const fresh = [...out.values()].filter((file) => !areasFilled.has(file))
  if (fresh.length) {
    fillAreas(fresh, [...out.values()])
    for (const file of fresh) areasFilled.add(file)
  }
  return out
})
const areasFilled = new WeakSet<MarkerGroup>()

// ---- object pins (T27, 1.21.20) -----------------------------------------------------------

/**
 * The floors of pins placed from Capture's own positions (object pins, own
 * chests; data/map-pin-floor.ts): their data (the outlines' file) is loaded
 * once the first such pin is there, never for the map's first paint. Until
 * it is in, they stand on the surface.
 */
const wantPinFloors = ref(false)
const pinFloorsRes = useResource(wantPinFloors, (want) =>
  want ? loadPinFloors().catch(() => null) : Promise.resolve(null),
)
const floorOfPin = computed<FloorOf | undefined>(() => {
  const floors = pinFloorsRes.data.value
  return floors ? (scene, x, y, z) => pinFloorAt(floors, scene, x, y, z) : undefined
})

/**
 * The object store is the account's own (signed in, not a guest or the
 * demo): hand marks of object pins go there. Elsewhere they are the found
 * marks (this browser's, the guest's), by the pin's number.
 */
const pinsByStore = computed(() => {
  const account = props.account
  return !!account && account.id > 0 && !isDemoAccount(account.id)
})
/** The public object list (players' Capture), by scene. */
const sharedObjects = useMapPoolObjects()
/** The rail's groups on this map (a set). */
const railIds = computed(() => new Set(markerRail.value.map((g) => g.id)))
/**
 * Objects players' Capture saw (seen by enough accounts) and the account's
 * own objects that no seed marker of their kind is near: pins of the kind,
 * put into its group's file (data/map-object-pins.ts).
 */
const objectPinList = computed(() => {
  const scene = map.value?.scene
  const base = markerBase.value
  if (scene === undefined || !base) return []
  return objectPins({
    scene,
    pool: sharedObjects.objects.value.get(scene) ?? [],
    own: sceneObjects.value,
    seeds: seedMarkers.value,
    kinds: base.kinds.kinds,
    rail: railIds.value,
    floorOf: floorOfPin.value,
  })
})
/** The current map's loaded groups with the object pins in (what the page shows and counts). */
const mapMarkers = computed(() => withObjectPins(seedMarkers.value, objectPinList.value))
/** Each object pin's state for this account (found, and why). */
const pinStateMap = computed<ReadonlyMap<number, PinState>>(() =>
  pinStates(
    objectPinList.value,
    sceneObjects.value,
    pinsByStore.value ? NO_MARKS : marks.found.value,
  ),
)
const NO_MARKS: ReadonlySet<number> = new Set()
/**
 * Object pins nothing of the account's own speaks of (T29a): shown not found, never
 * tracked or bulk-marked, and left out by Hide found (the user, 2026-12-20); the card
 * says "Not seen by your Capture yet".
 */
const pinsUnknown = computed(() => unknownPins(pinStateMap.value))
/** The object pin `n` (null when it is none, or not shown now). */
const pinOf = (n: number) => objectPinList.value.find((p) => p.n === n) ?? null
/** Whether object pins can be marked here. */
const pinsCanMark = computed(() =>
  pinsByStore.value ? !inspectOnly && props.account?.access !== 'viewer' : marks.canMark.value,
)
/** The pins' kinds' groups, and every group holding a kind of their family (the seed check needs them all). */
function pinGroupsFor(need: ReadonlySet<string>): Set<string> {
  const kinds = markerBase.value?.kinds.kinds
  const out = new Set<string>()
  if (!kinds) return out
  for (const [family, kind] of pinKinds(kinds)) {
    const keyed = keyPending.value === null ? null : parseKeyPoint(keyPending.value)
    if (
      !need.has(kind.group) &&
      keyed?.kind !== 'object' &&
      !(linkPending.value !== null && isObjectPin(markerNumber(linkPending.value)))
    ) {
      continue
    }
    if (!railIds.value.has(kind.group)) continue
    out.add(kind.group)
    for (const g of familyGroups(family, kinds)) if (railIds.value.has(g)) out.add(g)
  }
  return out
}
/**
 * Marks (`on`) or unmarks object pins by hand: through the object store
 * (signed in), else the found marks by number. Resolves false when a
 * request failed.
 */
async function setPins(
  ns: readonly number[],
  on: boolean,
  progress?: (done: number, total: number) => void,
): Promise<boolean> {
  const scene = map.value?.scene
  if (scene === undefined || !ns.length) return true
  if (!pinsByStore.value) return marks.setMany(ns, on, progress)
  const own = recordsByKey(sceneObjects.value)
  const keys: [number, number][] = []
  const copies = new Map<string, { family: number; x: number; y: number; z: number }>()
  for (const n of ns) {
    const pin = pinOf(n)
    if (!pin) continue
    keys.push(...pinChangeKeys(pin, on, own))
    for (const [key, copy] of pin.pool) copies.set(key, copy)
  }
  const ok = keys.length ? await objects.change(scene, keys, on, copies) : true
  progress?.(ns.length, ns.length)
  return ok
}

// The seed's counts (the rail lists groups by them; the flyout counts with the pins in).
const markerCounts = computed(() => groupCounts(seedMarkers.value))
/** A group's file under the region filter, for the flyout's counts (the rail lists groups by the whole map). */
const inFilter = new WeakMap<MarkerGroup, { key: string; group: MarkerGroup }>()
function fileInFilter(file: MarkerGroup): MarkerGroup {
  const filter = areaFilter.value
  if (!filter) return file
  const key = areasHere.value.join(',')
  let held = inFilter.get(file)
  if (!held || held.key !== key) {
    held = { key, group: markersInAreas(file, filter, null) }
    inFilter.set(file, held)
  }
  return held.group
}
/** A group the locales have no word for (a newer kinds.json's) is left out everywhere. */
const groupWorded = (group: string) => te(`map.group.${group}`, 'en')
/** The rail's marker groups on this map. */
const markerRail = computed(() =>
  markerBase.value && map.value
    ? markerRailGroups(
        markerBase.value.index,
        markerBase.value.kinds,
        map.value.id,
        markerCounts.value,
        groupWorded,
      )
    : [],
)
/** Kinds switched on for this visit only (a link's marker), never saved. */
const visitKinds = ref<number[]>([])
const markersOn = computed(() => new Set([...settings.value.markers, ...visitKinds.value]))

// The default kinds, once (mapMarkersSeen, or this browser's own record): only after the
// server's answer is in, from the view it holds (never this device's kept copy).
upgradeWith(() => {
  const kinds = markerBase.value?.kinds
  return kinds ? defaultMarkerKinds(kinds) : null
})

/** A group's file is needed when one of its kinds is on, or its flyout is open. */
const neededGroups = computed(() => {
  const need = new Set(groupsToLoad(markerRail.value, markersOn.value))
  const rail = new Set(markerRail.value.map((g) => g.id))
  for (const pick of [wide.value ? flyout.value : menuOpen.value ? sheetPick.value : null]) {
    if (pick && rail.has(pick)) need.add(pick)
  }
  // The account's chests on this map are matched to the chests' and puzzles' markers.
  if (sceneChests.value.length) for (const g of CHEST_GROUPS) if (rail.has(g)) need.add(g)
  // Its world objects seen not done, to the groups of their families' kinds.
  const kinds = markerBase.value?.kinds.kinds
  if (sceneObjects.value.length && kinds) {
    for (const g of objectGroups(sceneObjects.value, kinds)) if (rail.has(g)) need.add(g)
  }
  // Object pins of the groups shown: every group of their families, for the seed check (T27).
  for (const g of pinGroupsFor(need)) need.add(g)
  return [...need]
})
/**
 * The scene's public object list is asked for once, when the map shows (or
 * counts) a group that could hold object pins, or a link names one.
 */
watch(
  [() => map.value?.scene, neededGroups],
  ([scene, list]) => {
    if (scene === undefined || !markerBase.value) return
    const groups = new Set([...pinKinds(markerBase.value.kinds.kinds).values()].map((k) => k.group))
    if (list.some((g) => groups.has(g))) sharedObjects.want(scene)
  },
  { immediate: true },
)
watch(
  [neededGroups, () => map.value?.id],
  ([list, id]) => {
    if (!id) return
    for (const group of list) loadGroup(id, group).catch(() => {})
  },
  { immediate: true },
)

function retryMarkers() {
  groupFailed.value = false
  if (markerBaseRes.error.value) void markerBaseRes.reload()
  else if (map.value)
    for (const group of neededGroups.value) loadGroup(map.value.id, group).catch(() => {})
}

const markerKind = (id: number): MarkerKind | undefined => markerBase.value?.kinds.byId.get(id)
/** A kind's name; '' when the names table lacks it (never its `ref`: such a kind is left out of the menus). */
const markerName = (kind: MarkerKind) => markerBase.value?.names.kinds.get(kind.id) ?? ''
/** A kind's icon: gi-cdn's own (`host: 'g'`), else a game image ('' until known, or none). */
const markerIcon = (kind: MarkerKind) =>
  !kind.icon ? '' : kind.host === 'g' ? mapMarkUrl(kind.icon) : gameIcon(kind.icon)
const markerTile = (kind: MarkerKind): MarkerTile => ({
  id: kind.id,
  name: markerName(kind),
  icon: markerIcon(kind),
  fill: pinFill(kind),
  round: kind.round,
  tier: kind.tier,
})

const railMarkers = computed<RailMarkerGroup[]>(() =>
  markerRail.value.map((g) => ({
    id: g.id,
    icon: g.icon ? markerIcon(g.icon) : '',
    round: !!g.icon?.round,
    fill: g.icon ? pinFill(g.icon) : pinFill({ group: g.id }),
    on: markerKindsOn(g, markersOn.value),
  })),
)

function markerFlyout(pick: RailPick | null): MarkerFlyout | null {
  const base = markerBase.value
  if (!base || !pick || !markerRail.value.some((g) => g.id === pick)) return null
  // Counted inside the region filter; the tiles stay those of the whole map (a kind with none here reads 0).
  const whole = mapMarkers.value.get(pick)
  const file = whole ? fileInFilter(whole) : undefined
  const all = markerCounts.value.get(pick)
  // Object pins of unknown state (T29a) count neither as found nor in the total.
  const counts = file ? flyoutCounts(file, shownMarks.value, pinsUnknown.value) : null
  const here = counts?.total ?? null
  const rows =
    all && here
      ? markerKindRows(base.kinds, pick, all, base.names).map((row) => ({
          ...row,
          total: here.get(row.kind.id) ?? 0,
        }))
      : null
  // Found / total once any of the group's markers is marked, plain totals before.
  const foundKinds = counts?.found ?? new Map<number, number>()
  const marked = foundKinds.size > 0
  return {
    id: pick,
    rows:
      rows?.map((row) => ({
        ...markerTile(row.kind),
        total: row.total,
        on: markersOn.value.has(row.kind.id),
        ...(marked ? { found: foundKinds.get(row.kind.id) ?? 0 } : {}),
      })) ?? null,
    search: (rows?.length ?? 0) > TILE_SEARCH_FROM,
    tiers: rows ? tierRows(rows).map(markerTile) : [],
    found:
      marked && rows
        ? {
            have: rows.reduce((sum, row) => sum + (foundKinds.get(row.kind.id) ?? 0), 0),
            total: rows.reduce((sum, row) => sum + row.total, 0),
          }
        : null,
  }
}
const railMarker = computed(() => markerFlyout(flyout.value))
const sheetMarker = computed(() => markerFlyout(sheetPick.value))

/**
 * "Mark all shown…" (design M-A) for a marker group: found = its markers of
 * the kinds switched on, on this map, inside the region filter, not found
 * yet; those whose chest the store has closed (seen by Capture, or "not
 * opened" by hand) are left out and counted. Not found (T26) = those the
 * map shows found by a hand mark; those the store holds opened stay and are
 * counted. For a chest group it waits until the account's chest store is
 * read and matched. Hidden where marks can't be changed (a viewer, staff
 * Inspect).
 */
function bulkFor(pick: RailPick | null): BulkMark | null {
  const chestLike = !!pick && (CHEST_GROUPS as readonly string[]).includes(pick)
  return bulkOffer({
    file: pick ? mapMarkers.value.get(pick) : undefined,
    canMark: marks.canMark.value,
    chests: pick === 'chests',
    capture: chestLike && chests.hasData.value,
    loading: () => chestLike && !chestsSettled.value,
    view: () => ({
      on: markersOn.value,
      areas: areaFilter.value,
      hand: pinsHand.value,
      // Object pins of unknown state count as settled: neither direction takes them (T29a).
      shown: settledMarks.value,
      closed: capturedClosed.value,
      opened: storeOpened.value,
    }),
    setMany: async (batch, on, progress) => {
      // Object pins through their own path (T27); the rest are found marks.
      const pins = batch.filter((n) => isObjectPin(n))
      const rest = pins.length ? batch.filter((n) => !isObjectPin(n)) : batch
      const total = batch.length
      const [a, b] = await Promise.all([
        rest.length
          ? marks.setMany(rest, on, (done) => progress(done, total))
          : Promise.resolve(true),
        pins.length ? setPins(pins, on) : Promise.resolve(true),
      ])
      progress(total, total)
      return a && b
    },
  })
}
const railBulk = computed(() => bulkFor(railMarker.value?.id ?? null))
const sheetBulk = computed(() => bulkFor(sheetMarker.value?.id ?? null))

function toggleMarker(id: number) {
  if (markersOn.value.has(id)) {
    visitKinds.value = visitKinds.value.filter((k) => k !== id)
    if (settings.value.markers.includes(id)) {
      save({ ...settings.value, markers: settings.value.markers.filter((k) => k !== id) })
    }
    return
  }
  save({ ...settings.value, markers: [...settings.value.markers, id] })
}
function setMarkers(ids: readonly number[]) {
  const add = ids.filter((id) => !settings.value.markers.includes(id))
  if (add.length) save({ ...settings.value, markers: [...settings.value.markers, ...add] })
}
function clearMarkers(ids: readonly number[]) {
  const off = new Set(ids)
  visitKinds.value = visitKinds.value.filter((k) => !off.has(k))
  const left = settings.value.markers.filter((k) => !off.has(k))
  if (left.length !== settings.value.markers.length) save({ ...settings.value, markers: left })
}

/** Kinds found by name (every group the map has), listed before the places. */
const MAX_KIND_RESULTS = 20
const kindsFound = computed(() => {
  const base = markerBase.value
  if (!base || !query.value.trim()) return []
  const here = new Set(markerRail.value.map((g) => g.id))
  return searchMarkerKinds(
    base.kinds.kinds.filter((k) => here.has(k.group)),
    base.names,
    query.value,
  )
})
const kindResults = computed<KindResult[]>(() =>
  kindsFound.value
    .slice(0, MAX_KIND_RESULTS)
    .map((kind) => ({ ...markerTile(kind), group: t(`map.group.${kind.group}`) })),
)
/** A kind from the search: on (saved), and its group's flyout open. */
function pickKind(id: number) {
  const kind = markerKind(id)
  if (!kind) return
  if (!markersOn.value.has(id))
    save({ ...settings.value, markers: [...settings.value.markers, id] })
  query.value = ''
  if (wide.value) flyout.value = kind.group
  else sheetPick.value = kind.group
}

// ---- the account's chests (T6) -------------------------------------------------------------

const NO_MATCH: ChestMatch = { byMarker: new Map(), own: [] }
/** The seed chest kinds' looks (the second, far matching pass: data/chest-match.ts). */
const chestLooks = computed(() => chestKindLooks(markerBase.value?.kinds.kinds ?? []))
/** The chests' and puzzles' files the match is made over (undefined: not loaded). */
const chestFiles = () => CHEST_GROUPS.map((g) => seedMarkers.value.get(g))
const sameFiles = (a: readonly unknown[], b: readonly unknown[]) =>
  a.length === b.length && a.every((file, i) => file === b[i])
/**
 * Which stored chests are which markers (data/chest-match.ts): by position,
 * over the chests' and puzzles' markers of every floor, made once per scene
 * when the store or those files change, never when the floor does (the
 * floor only dims pins), in the decode worker for a big store. `records`
 * are the ones the match was made for: everything below reads the two
 * together, so a new store is shown once matched. A hand change (the same
 * chests at the same places) keeps the match at once.
 */
const chestState = shallowRef<{
  scene: number | undefined
  records: readonly ChestRecord[]
  files: readonly (MarkerGroup | undefined)[]
  match: ChestMatch
}>({ scene: undefined, records: [], files: [], match: NO_MATCH })
let matchGeneration = 0
watch(
  [sceneChests, () => map.value?.scene, chestFiles],
  async ([records, scene, files]) => {
    const mine = ++matchGeneration
    const held = chestState.value
    if (!records.length) {
      chestState.value = { scene, records, files, match: NO_MATCH }
      return
    }
    if (held.scene === scene && sameFiles(held.files, files) && samePlaces(held.records, records)) {
      chestState.value = { ...held, records }
      return
    }
    // Another map's chests are never drawn here meanwhile.
    if (held.scene !== scene) chestState.value = { scene, records: [], files: [], match: NO_MATCH }
    const { x, z, look } = chestPositions(records)
    const { matchChestsOffThread } = await import('@/data/decode')
    const candidates = chestCandidates(files, chestLooks.value)
    const columns = await matchChestsOffThread(x, z, candidates, undefined, look)
    if (mine !== matchGeneration) return
    chestState.value = { scene, records, files, match: chestMatchOf(columns) }
  },
  { immediate: true },
)
/** The stored chests the match was made for, and the match. */
const matchedChests = computed(() => chestState.value.records)
const chestMatch = computed(() => chestState.value.match)
/** Whether the account's store is read and matched as it is now (the bulk mark waits for it). */
const chestsSettled = computed(() => {
  const state = chestState.value
  return (
    chests.loaded.value &&
    state.records === sceneChests.value &&
    state.scene === map.value?.scene &&
    sameFiles(state.files, chestFiles())
  )
})
/** The own chests' kinds (one per stored tier, each a seed chest kind's look) and their seed kinds. */
const ownKinds = computed(() =>
  markerBase.value ? ownChestKinds(markerBase.value.kinds) : { kinds: [], seedOf: new Map() },
)
/** The chests no marker took, drawn as pins of their own at their exact spot. */
const ownGroup = computed(() => {
  const scene = map.value?.scene
  const floorOf = floorOfPin.value
  const group = ownChestGroup(
    matchedChests.value,
    chestMatch.value.own,
    ownKinds.value.kinds,
    scene !== undefined && floorOf ? { scene, floorOf } : undefined,
  )
  if (group.length) fillAreas([group], [...seedMarkers.value.values()])
  return group
})
// The pins' floor data, once the first object pin or own chest is there to place.
watch(
  () => objectPinList.value.length > 0 || ownGroup.value.length > 0,
  (some) => {
    if (some) wantPinFloors.value = true
  },
  { immediate: true },
)
/**
 * The floor to show for an object pin or own chest `n` (its own floor's id,
 * null for the surface); undefined when `n` is neither.
 */
function capturePinFloor(n: number | null): number | null | undefined {
  if (n === null || !data.value) return undefined
  let on: number
  if (isOwnChest(n)) {
    const i = ownGroup.value.n.indexOf(n)
    on = i < 0 ? 0 : ownGroup.value.floor[i]!
  } else if (isObjectPin(n)) {
    on = objectPinList.value.find((p) => p.n === n)?.floor ?? 0
  } else {
    return undefined
  }
  return markerFloorToShow(on, data.value.floors, data.value.groups)
}
// A pin opened before its floor was known (a link): its floor, once the data is in.
watch(
  () => pinFloorsRes.data.value,
  (floors) => {
    if (!floors || selected.value === null) return
    const on = capturePinFloor(markerNumber(selected.value))
    if (on !== undefined && on !== null && on !== floor.value) floor.value = on
  },
)
/**
 * Markers the account's world objects keep unmarked (data/map-objects.ts):
 * marker number → those objects, matched over the loaded marker files.
 */
const objectUnmarks = computed(() =>
  objectOverrides(
    sceneObjects.value,
    [...seedMarkers.value.values()],
    markerBase.value?.kinds.kinds ?? [],
    // A chest Capture saw opened on the same marker since ends an object's override.
    capturedOpenings(matchedChests.value),
  ),
)
/** Markers an object the account's Capture saw done takes (the reward chest card's "Puzzle done"). */
const objectsDone = computed(() =>
  markersDoneByObjects(
    sceneObjects.value,
    [...seedMarkers.value.values()],
    markerBase.value?.kinds.kinds ?? [],
  ),
)
/**
 * Found as the map shows it: the hand marks, the store deciding for its
 * chests (D27), and no marker an object Capture saw not done keeps unmarked.
 */
const shownMarks = computed(() => {
  const shown = withoutUnmarked(
    shownFound(marks.found.value, matchedChests.value, chestMatch.value),
    objectUnmarks.value,
  )
  // Object pins (T27): their own state, whatever a found mark of their number says.
  if (!pinStateMap.value.size) return shown
  const out = new Set(shown)
  for (const [n, state] of pinStateMap.value) {
    if (state.found) out.add(n)
    else out.delete(n)
  }
  return out
})
/** What a bulk "not found" may take back: the found marks, and object pins found by hand. */
const pinsHand = computed(() => {
  if (!pinStateMap.value.size) return marks.found.value
  const out = new Set(marks.found.value)
  for (const [n, state] of pinStateMap.value) {
    if (state.byHand && !state.byCapture) out.add(n)
    else out.delete(n)
  }
  return out
})
/**
 * Markers whose chest the store has closed (Capture or by hand), and those
 * objects keep unmarked: a bulk mark leaves them unmarked.
 */
const capturedClosed = computed(() => {
  const closed = closedByCapture(matchedChests.value, chestMatch.value)
  const pinsSeen = [...pinStateMap.value].filter(([, s]) => s.seenNotDone).map(([n]) => n)
  if (!objectUnmarks.value.size && !pinsSeen.length) return closed
  return new Set([...closed, ...objectUnmarks.value.keys(), ...pinsSeen])
})
/**
 * Found as Track left, Hide found and the bulk mark read it: object pins of unknown state (T29a) are
 * never "left", never offered to "Mark all shown…" either way, and not counted in it.
 */
const settledMarks = computed(() => withMore(shownMarks.value, pinsUnknown.value))
/** Markers the store holds opened (and object pins Capture saw done): a bulk "not found" leaves them found. */
const storeOpened = computed(() => {
  const opened = openedInStore(matchedChests.value, chestMatch.value)
  const pinsDone = [...pinStateMap.value].filter(([, s]) => s.byCapture).map(([n]) => n)
  return pinsDone.length ? new Set([...opened, ...pinsDone]) : opened
})
/** The canvas's kinds: the marker files' and the own chests'. */
const canvasKinds = computed(() => {
  const base = markerBase.value?.kinds
  if (!base || !ownKinds.value.kinds.length) return base ?? null
  const kinds = [...base.kinds, ...ownKinds.value.kinds]
  return { ...base, kinds, byId: new Map(kinds.map((k) => [k.id, k])) }
})
/** Own chests are drawn while a kind of the chests group is on. */
const chestsOn = computed(() => {
  const byId = markerBase.value?.kinds.byId
  return !!byId && [...markersOn.value].some((id) => byId.get(id)?.group === 'chests')
})
const canvasKindsOn = computed(() =>
  chestsOn.value && ownGroup.value.length
    ? new Set([...markersOn.value, ...ownKinds.value.kinds.map((k) => k.id)])
    : markersOn.value,
)
/** Track left's marker kinds: those on, in a category it is on in (the own chests are 'chests'). */
const trackKinds = computed(() =>
  trackedKindIds(
    canvasKindsOn.value,
    (id) => canvasKinds.value?.byId.get(id)?.group,
    settings.value.trackIn,
  ),
)
/** Track left's point kinds (teleports): only while the account's progress is known. */
const trackPointKinds = computed(() =>
  hideBlock.value ? [] : trackedPointKinds(settings.value.kinds, settings.value.trackIn),
)
/** The edge's quarters' words (0 top right, clockwise). */
const QUARTERS = ['topRight', 'bottomRight', 'bottomLeft', 'topLeft'] as const
/** A tracked point's name and place for the edge's buttons. */
function trackedName(id: number): string {
  const point = pointById.value.get(id)
  if (point && text.value) {
    const place = placeOf(point, false)
    return place ? `${pointName(point, text.value)} · ${place}` : pointName(point, text.value)
  }
  const n = markerNumber(id)
  if (n === null) return ''
  const m = findLoadedMarker(mapMarkers.value, n)
  const kind = m ? markerKind(m.kind) : null
  if (m && kind) {
    const name = markerName(kind) || (groupWorded(kind.group) ? t(`map.group.${kind.group}`) : '')
    const place = placeLine('', m.area, '', places.value).join(' · ')
    return place ? `${name} · ${place}` : name
  }
  // The account's own chests: their tier's name.
  const kindId = ownGroup.value.kind[ownGroup.value.n.indexOf(n)]
  const own = kindId === undefined ? undefined : canvasKinds.value?.byId.get(kindId)
  const seed = own ? ownKinds.value.seedOf.get(own.id) : undefined
  return (seed && markerName(seed)) || t('map.group.chests')
}
const trackWords = computed(() => ({
  list: t('map.trackEdges'),
  pin: (id: number) => t('map.trackPin', { name: trackedName(id) }),
  chip: (n: number, quarter: number) =>
    t(`map.trackMore.${QUARTERS[quarter] ?? 'topRight'}`, { n: formatNumber(n) }),
}))
/** An edge pin or chip: the point is selected (its card opens, its floor is shown) and the map flies there. */
function onEdgePick(id: number) {
  onSelect(id)
  canvas.value?.flyTo(id, sheetCover())
}

/**
 * The selected own chest's identity (scene, group, config): own pins are
 * numbered by their place in the match, which a reload or a late file
 * moves, so the selection, the card and its button follow the chest. Taken
 * when the selection is made.
 */
const ownKey = shallowRef<OwnChestKey | null>(null)
watch(
  selected,
  (id) => {
    const n = id === null ? null : markerNumber(id)
    if (!isOwnChest(n)) {
      ownKey.value = null
      return
    }
    const scene = map.value?.scene
    const { records, match } = chestState.value
    // Moved to the chest's new pin below: the same chest.
    if (ownKey.value && findOwnChest(ownKey.value, scene, records, match)?.n === n) return
    ownKey.value = scene === undefined ? null : ownChestKeyOf(n, scene, records, match)
  },
  { flush: 'sync' },
)
// After every new match: the selection moves to its chest's pin, or closes when the chest is gone.
watch(chestState, ({ records, match }) => {
  const key = ownKey.value
  if (!key) return
  const found = findOwnChest(key, map.value?.scene, records, match)
  if (!found) selected.value = null
  else if (selected.value !== markerId(found.n)) selected.value = markerId(found.n)
})
/** The selected own chest: its record, found by its identity. */
const selectedOwn = computed(() => {
  const key = ownKey.value
  if (!key) return null
  const { records, match } = chestState.value
  return findOwnChest(key, map.value?.scene, records, match)?.record ?? null
})
/** The stored chest a marker is, when the store has it here. */
function storedChestOf(n: number) {
  const c = chestMatch.value.byMarker.get(n)
  return c === undefined ? null : (matchedChests.value[c] ?? null)
}

/** Item id → key for "You got", loaded when a card first has drops. */
const dropTable = shallowRef<Map<number, DropItem> | null>(null)
function chestCapture(record: NonNullable<ReturnType<typeof storedChestOf>>): ChestCapture {
  const facts = chestFacts(record)
  if (facts.drops.length && !dropTable.value) {
    void loadDropItems().then((table) => (dropTable.value = table))
    void loadMaterialIcons().catch(() => {})
  }
  const table = dropTable.value
  const rarity = (id: number) => {
    const item = table?.get(id)
    if (!item) return undefined
    return (item.weapon ? weaponInfo(item.key)?.rarity : materialRarity(item.key)) ?? 0
  }
  return {
    seenAt: facts.seenAt,
    openedAt: facts.openedAt,
    drops: table ? shownDrops(orderDrops(facts.drops, rarity), table) : [],
  }
}
/**
 * "You got" as tiles. Game data has no artifact piece ids, so the pieces are
 * one tile, the site's word and the bag tab's icon with how many (as "From
 * players" counts them); they were blank tiles until 1.21.14.
 */
function shownDrops(
  rows: ReturnType<typeof orderDrops>,
  table: ReadonlyMap<number, DropItem>,
): ChestDrop[] {
  const out: ChestDrop[] = []
  let pieces = 0
  for (const row of rows) {
    if (poolItem(row.id) === POOL_ARTIFACTS) {
      pieces += row.count
      continue
    }
    const item = row.known ? table.get(row.id) : undefined
    if (!item) {
      out.push({ id: row.id, count: row.count, name: '', icon: '' })
      continue
    }
    out.push({
      id: row.id,
      count: row.count,
      name: item.weapon ? itemName(item.key) : materialName(item.key),
      icon: item.weapon ? weaponIcon(item.key) : materialIcon(item.key),
      rarity: row.rarity || undefined,
    })
  }
  if (pieces) {
    out.push({
      id: POOL_ARTIFACTS,
      count: pieces,
      name: t('game.artifacts'),
      icon: '',
      glyph: 'artifacts',
    })
  }
  return out
}

/** The selected object pin (T27), when the selection is one. */
const selectedPinInfo = computed(() => {
  const n = selected.value === null ? null : markerNumber(selected.value)
  return isObjectPin(n) ? pinOf(n) : null
})
/**
 * The selection's keyed id (`keyPointId`): an own chest's or an object
 * pin's (its lowest key), what its comments and links name; null for the
 * rest, and for a key too large for an id (then no comments).
 */
watchEffect(
  () => {
    const own = selectedOwn.value
    const pin = selectedPinInfo.value
    const first = pin?.keys[0]
    selectedKeyId.value = own
      ? keyPointId('chest', own.group, own.config)
      : first
        ? keyPointId('object', first[0], first[1])
        : null
    // At once, so the address watcher never sees the previous selection's id.
  },
  { flush: 'sync' },
)
/** The point the card's comments are on: a keyed pin's id, else the selection; null: none. */
const commentPoint = computed(() => {
  const n = selected.value === null ? null : markerNumber(selected.value)
  if (selectedOwn.value || isObjectPin(n)) return selectedKeyId.value
  return selected.value
})
/** The card's HoYoLAB guide: a seed marker's number (Capture pins and own chests have none). */
const guidePoint = computed(() => {
  const m = selectedMarker.value
  const scene = map.value?.scene
  if (!m || scene === undefined || selectedOwn.value || isObjectPin(m.n)) return null
  return { scene, n: m.n, hoyolab: detail.value?.hoyolab ?? null }
})
/** The own chest's area: the nearest seed point's (its pin's, fillAreas). */
const ownArea = computed(() => {
  const n = selected.value === null ? null : markerNumber(selected.value)
  if (!isOwnChest(n)) return 0
  const i = ownGroup.value.n.indexOf(n)
  return i < 0 ? 0 : ownGroup.value.area[i]!
})

/** The selected marker, when it is one and its group is in. */
const selectedMarker = computed<FoundMarker | null>(() => {
  const n = selected.value === null ? null : markerNumber(selected.value)
  return n === null ? null : findLoadedMarker(mapMarkers.value, n)
})

// ---- the chests' shared figures (T10) ------------------------------------------------------

const pool = useMapPool({
  scene: () => map.value?.scene,
  files: chestFiles,
  looks: () => chestLooks.value,
})
/** The drop table for the pool's items (shared with "You got"), loaded with the first items shown. */
function wantDropTable() {
  if (dropTable.value) return
  void loadDropItems().then((table) => (dropTable.value = table))
  void loadMaterialIcons().catch(() => {})
}
/** The selected card's chest, when it is one: the account's own chest key, else its marker. */
const poolSubject = computed<{ marker: number | null; key: string | null } | null>(() => {
  const own = selectedOwn.value
  if (own) return { marker: null, key: `${own.group}:${own.config}` }
  const m = selectedMarker.value
  if (!m) return null
  const stored = storedChestOf(m.n)
  if (stored) return { marker: null, key: `${stored.group}:${stored.config}` }
  const kind = markerKind(m.kind)
  return kind && (CHEST_GROUPS as readonly string[]).includes(kind.group)
    ? { marker: m.n, key: null }
    : null
})
// The scene's list is asked for when the first chest card of the scene opens.
watch(
  [poolSubject, () => map.value?.scene],
  ([subject, scene]) => {
    if (!subject) return
    if (scene !== undefined) pool.want(scene)
  },
  { immediate: true },
)
/** The selected chest's pool row (null below the threshold or before the scene's list is in). */
const poolRow = computed(() => {
  const scene = map.value?.scene
  const subject = poolSubject.value
  if (scene === undefined || !subject) return null
  const held = pool.match.value
  const list = pool.scenes.value.get(scene)
  const match = held && held.scene === scene && held.pool === list ? held.match : null
  const row = poolChestOf(list, match, subject.marker, subject.key)
  return row ? { scene, row } : null
})
// One chest's items are asked for when its card shows enough openers.
watch(
  () => (poolRow.value && poolItemsShown(poolRow.value.row) ? poolRow.value : null),
  (held) => {
    if (held) pool.wantChest(held.scene, held.row[0])
  },
  { immediate: true },
)
/** The card's "From players" box. */
const poolShown = computed<ChestPool | null>(() => {
  const held = poolRow.value
  if (!held) return null
  const [chest, , , , seen, opened] = held.row
  if (!poolItemsShown(held.row)) return { seen, opened, openers: opened, got: null }
  const answer = pool.chests.value.get(`${held.scene}/${chest}`)
  if (answer?.items.length) wantDropTable()
  const table = dropTable.value
  // On their way: the box keeps their space. "n of M" counts from the chest answer's own
  // openers (one answer, one cache), never the list's.
  if (!answer) return { seen, opened, openers: opened, got: undefined }
  if (!answer.items.length) return { seen, opened, openers: answer.opened, got: null }
  if (!table) return { seen, opened, openers: answer.opened, got: undefined }
  const rarity = (id: number) => {
    const item = table.get(id)
    if (!item) return undefined
    return (item.weapon ? weaponInfo(item.key)?.rarity : materialRarity(item.key)) ?? 0
  }
  const got = orderPoolItems(answer.items, rarity).map((row) => {
    const base = { id: row.id, n: row.n, lo: row.lo, hi: row.hi }
    // Weapons and artifacts counted as one each: the site's word and the bag tab's icon.
    if (row.pooled) return { ...base, name: t(`game.${row.pooled}`), icon: '', glyph: row.pooled }
    const item = table.get(row.id)
    if (!item) return { ...base, name: '', icon: '' }
    return {
      ...base,
      name: item.weapon ? itemName(item.key) : materialName(item.key),
      icon: item.weapon ? weaponIcon(item.key) : materialIcon(item.key),
      rarity: rarity(row.id) || undefined,
    }
  })
  return { seen, opened, openers: answer.opened, got }
})

/** Which groups the canvas draws: those with a kind on, each under the region filter. */
const filtered = new WeakMap<MarkerGroup, { key: string; group: MarkerGroup }>()
/** The groups the canvas draws, each with its category (the own chests are the chests'). */
const canvasEntries = computed<{ category: string; group: MarkerGroup }[]>(() => {
  const filter = areaFilter.value
  const sel = selectedMarker.value
  // The selected marker stays under a filter (as points do); only then is it part of the key.
  const keepN = filter && sel && sel.area !== 0 && !filter.has(sel.area) ? sel.n : null
  const key = `${areasHere.value.join(',')}|${keepN ?? ''}`
  const out: { category: string; group: MarkerGroup }[] = []
  for (const id of groupsToLoad(markerRail.value, markersOn.value)) {
    const file = mapMarkers.value.get(id)
    if (!file) continue
    let held = filtered.get(file)
    if (!held || held.key !== key) {
      held = { key, group: markersInAreas(file, filter, keepN) }
      filtered.set(file, held)
    }
    out.push({ category: id, group: held.group })
  }
  // The own chests, under the filter by the area of the nearest marker.
  if (chestsOn.value && ownGroup.value.length) {
    const own = ownGroup.value
    const selN = selected.value === null ? null : markerNumber(selected.value)
    const ownKeep = isOwnChest(selN) ? selN : null
    out.push({ category: 'chests', group: markersInAreas(own, filter, ownKeep) })
  }
  return out
})
const canvasMarkers = computed<MarkerGroup[]>(() => canvasEntries.value.map((e) => e.group))
/** Hide found leaves the found and the unknown markers out, in the categories it is on in (the selected one stays). */
const hidden = new WeakMap<
  MarkerGroup,
  { found: ReadonlySet<number>; keep: number | null; group: MarkerGroup }
>()
const drawnMarkers = computed<MarkerGroup[]>(() => {
  const shown = settledMarks.value
  const hideIn = settings.value.hideFoundIn
  const entries = canvasEntries.value
  if (!shown.size || !entries.some((e) => hideIn.includes(e.category))) return canvasMarkers.value
  const sel = selected.value === null ? null : markerNumber(selected.value)
  const keep = selectedMarker.value?.n ?? (isOwnChest(sel) ? sel : null)
  return hideFoundByCategory(entries, hideIn, (group) => {
    let held = hidden.get(group)
    if (!held || held.found !== shown || held.keep !== keep) {
      held = { found: shown, keep, group: markersNotFound(group, shown, keep) }
      hidden.set(group, held)
    }
    return held.group
  })
})
const markersCapped = ref(false)

/**
 * A marker from a link (`?p=`): its group found and loaded, its kind on for
 * this visit, centred; the remembered one is not centred (the remembered view stays).
 */
function openMarker(found: FoundMarker, centre: boolean) {
  const m = map.value
  if (!m) return
  if (!markersOn.value.has(found.kind)) visitKinds.value = [...visitKinds.value, found.kind]
  if (centre) {
    canvas.value?.centreOn(found.x, found.z, Math.min(zoomLevel.value, 3), m.id, sheetCover())
  }
  selected.value = markerId(found.n)
  floor.value = data.value
    ? markerFloorToShow(found.floor, data.value.floors, data.value.groups)
    : null
}

// A link's marker: once the index is in, the map's groups are searched, chests first. An id
// past what any file can hold is given up at once; each group is fetched once (loadGroup keeps it).
watch(
  () => !!canvas.value && !!data.value && !!markerBase.value && !!map.value,
  async (ready) => {
    if (!ready || linkPending.value === null) return
    const wanted = linkPending.value
    // An object pin's link waits for the pins (the watcher below).
    if (isObjectPin(markerNumber(wanted))) return
    const base = markerBase.value!
    const id = map.value!.id
    // The rail's groups: kinds.json's order, those with points here and a word in the locales.
    const order = markerRail.value.map((g) => g.id)
    const found = await findMarkerOnMap(
      order,
      (g) => loadGroup(id, g),
      markerNumber(wanted)!,
      markerNumberBound(base.index),
    )
    // Opened only while the visitor has picked nothing else and the address still names it.
    const still = linkStillWanted(wanted, id, {
      selected: selected.value,
      pending: linkPending.value,
      p: route.query.p,
      map: map.value?.id,
    })
    if (linkPending.value === wanted) linkPending.value = null
    if (found && still) openMarker(found, linked !== null)
  },
  { once: true },
)

/**
 * A link to an object pin (T27): opened once the pins are made (the public
 * list read, every group of their families loaded); given up when they are
 * and it is not among them.
 */
watch(
  [linkPending, mapMarkers, () => sharedObjects.objects.value, neededGroups],
  ([wanted, files, lists, need]) => {
    const n = wanted === null ? null : markerNumber(wanted)
    const m = map.value
    if (!isObjectPin(n) || !m || !markerBase.value) return
    const found = findLoadedMarker(files, n)
    if (found) {
      linkPending.value = null
      if (
        linkStillWanted(wanted!, m.id, {
          selected: selected.value,
          pending: wanted,
          p: route.query.p,
          map: m.id,
        })
      ) {
        openMarker(found, linked !== null)
      }
      return
    }
    const ready = lists.has(m.scene) && need.every((g) => seedMarkers.value.has(g))
    if (ready) linkPending.value = null
  },
)

/**
 * A link to a keyed pin (T27): a Capture chest by its key (the account's own
 * chest, or the seed marker its store matched it to) or an object pin. Opened
 * once the account's stores and the pins are read; else, once they are and
 * it is not among them, the map opens at the link's place (`?at=`), or stays.
 */
watch(
  [
    keyPending,
    chestState,
    mapMarkers,
    () => sharedObjects.objects.value,
    () => objects.loaded.value,
    () => chests.loaded.value,
    neededGroups,
    () => !!canvas.value,
  ],
  ([wanted]) => {
    const key = wanted === null ? null : parseKeyPoint(wanted)
    const m = map.value
    if (!key || !m || !markerBase.value || !canvas.value) return
    const centre = (x: number, z: number) =>
      canvas.value?.centreOn(x, z, Math.min(zoomLevel.value, 3), m.id, sheetCover())
    if (key.kind === 'chest') {
      const { records, match } = chestState.value
      const at = records.findIndex((r) => r.group === key.group && r.config === key.config)
      if (at >= 0 && chestState.value.scene === m.scene) {
        const record = records[at]!
        for (const [n, c] of match.byMarker) {
          if (c !== at) continue
          const found = findLoadedMarker(seedMarkers.value, n)
          keyPending.value = null
          if (found) openMarker(found, true)
          return
        }
        const own = match.own.indexOf(at)
        if (own >= 0) {
          // Its look's seed kind on for this visit, so the own chests are drawn.
          const seed = ownKinds.value.seedOf.get(OWN_KIND_BASE + chestLook(record))
          if (seed && !markersOn.value.has(seed.id)) {
            visitKinds.value = [...visitKinds.value, seed.id]
          }
          keyPending.value = null
          centre(record.x, record.z)
          selected.value = markerId(OWN_CHEST_BASE + own)
          const on = capturePinFloor(OWN_CHEST_BASE + own)
          if (on !== undefined && on !== null) floor.value = on
          return
        }
      }
      if (!props.account || chestsSettled.value) {
        keyPending.value = null
        if (linkPlace) centre(linkPlace.x, linkPlace.z)
      }
      return
    }
    const pin = objectPinList.value.find((p) =>
      p.keys.some(([g, c]) => g === key.group && c === key.config),
    )
    if (pin) {
      const found = findLoadedMarker(mapMarkers.value, pin.n)
      keyPending.value = null
      if (found) openMarker(found, true)
      return
    }
    const ready =
      objects.loaded.value &&
      sharedObjects.objects.value.has(m.scene) &&
      neededGroups.value.every((g) => seedMarkers.value.has(g))
    if (ready) {
      keyPending.value = null
      if (linkPlace) centre(linkPlace.x, linkPlace.z)
    }
  },
)

/**
 * The flyout of a group the map doesn't have (another map open) falls back
 * to the first. A marker group's pick waits for the marker index.
 */
watch([groups, markerRail, () => !!markerBase.value], ([list, rail, based]) => {
  const gone = (p: RailPick | null) =>
    !!p &&
    p !== 'search' &&
    !list.some((g) => g.id === p) &&
    !rail.some((g) => g.id === p) &&
    (based || p === 'teleports')
  if (gone(flyout.value)) flyout.value = list[0]?.id ?? null
  if (gone(sheetPick.value)) sheetPick.value = list[0]?.id ?? 'search'
})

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
const currentRegion = ref<number | null>(remembered?.region ?? null)
const regionTab = ref<'teyvat' | 'other'>('teyvat')
const regionsFolded = ref(remembered?.folded ?? false)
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

/**
 * The current map's area names for the canvas (mid zoom), each with its %
 * when known; the filter's areas first, so they are placed before the others.
 */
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
        areaFilter.value,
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
  if (p && text.value) {
    const on = data.value ? mapOfPoint(data.value.maps, p) : undefined
    return {
      kind: p.kind,
      name: pointName(p, text.value),
      place: placeOf(p, false),
      state: states.value.get(p.id) ?? 'unknown',
      hoyolab: on ? hoyolabLink(on, p.x, p.z, locale.value) : null,
    }
  }
  return markerDetail.value ?? ownDetail.value
})

/** A marker's card: its kind's icon and name, the place line from its area and floor, tier dots. */
const markerDetail = computed(() => {
  const m = selectedMarker.value
  const kind = m ? markerKind(m.kind) : undefined
  const on = map.value
  if (!m || !kind || !on || !data.value) return null
  const where = markerFloor(m.floor, data.value.floors, data.value.groups)
  const floorName =
    where === 'underground'
      ? t('map.underground')
      : where
        ? (text.value?.floors[String(where.floor)] ?? t('map.underground'))
        : ''
  const tile = markerTile(kind)
  // A chest the account's Capture saw: the store's state, its rows, its button (T6).
  const stored = storedChestOf(m.n)
  return {
    marker: { icon: tile.icon, fill: tile.fill, round: tile.round, tier: tile.tier },
    foundMark: stored
      ? {
          found: stored.status === 'opened',
          chest: true,
          canMark: chests.canChange.value,
          savedHere: false,
          // A puzzle's reward chest (T28): the chest's own words, and the puzzle's state beside them.
          ...(foundWords(kind.group, true) === 'reward'
            ? { reward: true, puzzleDone: objectsDone.value.has(m.n) }
            : {}),
        }
      : {
          // An object Capture saw not done keeps it unmarked, whatever the hand mark.
          found: shownMarks.value.has(m.n),
          chest: kind.group === 'chests',
          canMark: isObjectPin(m.n) ? pinsCanMark.value : marks.canMark.value,
          savedHere: props.frame === 'public' && !props.account,
          // A shared pin nothing of the account's own speaks of (T29a): "Not seen by your Capture yet".
          unknown: pinsUnknown.value.has(m.n),
        },
    // A pin made from players' Capture sightings (T27): one muted line says so.
    sighted: isObjectPin(m.n),
    capture: stored ? chestCapture(stored) : null,
    // A kind the names table lacks: its group's word.
    name: tile.name || (groupWorded(kind.group) ? t(`map.group.${kind.group}`) : ''),
    place: placeLine(floorName, m.area, mapName(on.id), places.value).join(' · '),
    hoyolab: hoyolabLink(on, m.x, m.z, locale.value),
    // A resource kind with a hand-picked farming route (data/map-routes.json).
    route: farmingRouteUrl(kind.id),
  }
})

/**
 * An own chest's card: its look and name (`chestLook`), its area and map
 * (the nearest seed point's area, as the canvas's filter reads it), Share
 * and comments by its key's id (`keyPointId`, T27).
 */
const ownDetail = computed(() => {
  const record = selectedOwn.value
  const on = map.value
  if (!record || !on) return null
  const kind = canvasKinds.value?.byId.get(OWN_KIND_BASE + chestLook(record))
  if (!kind) return null
  const tile = markerTile(kind)
  const seed = ownKinds.value.seedOf.get(kind.id)
  return {
    marker: { icon: tile.icon, fill: tile.fill, round: false, tier: kind.tier },
    foundMark: {
      found: record.status === 'opened',
      chest: true,
      canMark: chests.canChange.value,
      savedHere: false,
    },
    capture: chestCapture(record),
    name: (seed && markerName(seed)) || t('map.group.chests'),
    place: placeLine('', ownArea.value, mapName(on.id), places.value).join(' · '),
    hoyolab: hoyolabLink(on, record.x, record.z, locale.value),
  }
})

/** The card's Mark opened / Mark found button (a second press undoes it): the store's chests through the store. */
function markSelected(found: boolean) {
  const scene = map.value?.scene
  const own = selectedOwn.value
  if (own && scene !== undefined) {
    void chests.setOpened(scene, own, found)
    return
  }
  const m = selectedMarker.value
  if (!m) return
  if (isObjectPin(m.n)) {
    void setPins([m.n], found)
    return
  }
  // Mark found over objects that kept it unmarked: they are dismissed, and stop unmarking it
  // until Capture sees them in another state.
  const unmarking = objectsToDismiss(found, m.n, objectUnmarks.value)
  if (unmarking.length && scene !== undefined) void objects.clear(scene, unmarking)
  const stored = storedChestOf(m.n)
  if (stored && scene !== undefined) {
    void chests.setOpened(scene, stored, found)
    return
  }
  marks.setFound(m.n, found)
}

async function copyLink(event: MouseEvent) {
  const p = selectedPoint.value
  const own = selectedOwn.value
  const pin = selectedPinInfo.value
  const on =
    p && data.value
      ? mapOfPoint(data.value.maps, p)
      : selectedMarker.value || own
        ? map.value
        : undefined
  if ((!p && !selectedMarker.value && !own) || !on || selected.value === null) return
  // A keyed pin by its key's id, with its place for a viewer whose map lacks it (T27).
  const keyed = selectedKeyId.value
  const place = own ? { x: own.x, z: own.z } : pin ? { x: pin.x, z: pin.z } : undefined
  const link =
    keyed !== null
      ? pointLink(location.origin, on, keyed, place)
      : pointLink(location.origin, on, selected.value)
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

// ---- Report (T30) -------------------------------------------------------------------------

const session = useSession()
const reportOpen = ref(false)
/**
 * What a report of the selected point names: the comments' id (`commentPoint`),
 * where it sits, the floor shown, the account the map shows (a real one: not
 * a guest's or the demo's), and what its card says (found or not and from
 * where, the chest's or object's key, the marker revision, the app version).
 * Null with nothing to name (the card then has no Report button).
 */
const reportSubject = computed<MapReportSubject | null>(() => {
  const id = commentPoint.value
  if (id === null) return null
  const account = props.account
  const accountId = account && account.id > 0 && !isDemoAccount(account.id) ? account.id : null
  const base = {
    accountId,
    pointId: id,
    floor: floor.value,
  }
  const context = {
    name: (detail.value?.name ?? '').slice(0, 120) || undefined,
    rev: markerBase.value?.index.rev,
    app: APP_VERSION.slice(0, 40),
  }
  const p = selectedPoint.value
  if (p) {
    const on = data.value ? mapOfPoint(data.value.maps, p) : undefined
    const state = states.value.get(p.id) ?? 'unknown'
    return {
      ...base,
      scene: p.scene,
      source: 'point',
      kind: p.kind,
      x: p.x,
      z: p.z,
      context: {
        ...context,
        map: on?.id,
        shown: state,
        from: state === 'unknown' ? 'none' : 'exploration',
      },
    }
  }
  const on = map.value
  if (!on) return null
  const own = selectedOwn.value
  if (own) {
    return {
      ...base,
      scene: on.scene,
      source: 'chest',
      kind: `m${OWN_KIND_BASE + chestLook(own)}`,
      x: own.x,
      z: own.z,
      context: {
        ...context,
        map: on.id,
        shown: own.status === 'opened' ? 'found' : 'not_found',
        from: 'capture_chest',
        key: `${own.group}:${own.config}`,
      },
    }
  }
  const m = selectedMarker.value
  if (!m) return null
  const stored = storedChestOf(m.n)
  const pin = isObjectPin(m.n) ? selectedPinInfo.value : null
  const first = pin?.keys[0]
  const { shown, from } = markerReportStatus({
    found: shownMarks.value.has(m.n),
    storedChest: !!stored,
    objectPin: isObjectPin(m.n),
    unknown: pinsUnknown.value.has(m.n),
    unmarkedByObject: objectUnmarks.value.has(m.n),
    handMark: marks.found.value.has(m.n),
  })
  return {
    ...base,
    scene: on.scene,
    source: pin ? 'object' : 'marker',
    kind: `m${m.kind}`,
    x: m.x,
    z: m.z,
    context: {
      ...context,
      map: on.id,
      shown,
      from,
      key: stored
        ? `${stored.group}:${stored.config}`
        : first
          ? `${first[0]}:${first[1]}`
          : undefined,
    },
  }
})
/** The card's Report: the dialog when signed in, else a toast that says to sign in. */
function openReport() {
  if (session.status !== 'signed-in') {
    feedback.toast({
      tone: 'info',
      title: t('map.report.signIn'),
      action: {
        label: t('common.signIn'),
        run: () => void router.push({ name: 'login', query: { next: route.fullPath } }),
      },
    })
    return
  }
  if (reportSubject.value) reportOpen.value = true
}

// ---- the bar ------------------------------------------------------------------------------

const progressName = computed(() => (props.account ? accounts.displayName(props.account) : ''))
const canvasLabel = computed(() => t('map.canvas', { map: map.value ? mapName(map.value.id) : '' }))
/** The canvas clamps the far end (it knows the box): out until the whole map fits. */
const zoomBy = (step: number) => (zoomLevel.value = stepLevel(zoomLevel.value, step))
const railGroup = computed(() => groupOf(flyout.value))
const sheetGroup = computed(() => groupOf(sheetPick.value))
const teyvatName = computed(() => mapName(TEYVAT_MAP_ID))

// ---- this device's map state (T24) --------------------------------------------------------

/** Where the view settled last (the canvas says so once a move ends), on which map. */
const settledView = shallowRef<{ map: string; x: number; z: number; level: number } | null>(null)
function onView(change: MapViewChange) {
  const id = map.value?.id
  if (id) settledView.value = { map: id, x: change.x, z: change.z, level: change.level }
}
/** Writes the state now (never before the canvas has settled once on this map). */
function saveState() {
  clearTimeout(saveTimer)
  saveTimer = undefined
  const view = settledView.value
  if (!view || view.map !== map.value?.id) return
  const n = selected.value === null ? null : markerNumber(selected.value)
  const value = encodeMapState({
    ...view,
    floor: floor.value,
    flyout: flyout.value,
    sheet: sheetPick.value,
    folded: regionsFolded.value,
    region: currentRegion.value,
    // The account's own chests have no lasting id: not kept. A marker still searched for is.
    selected: selected.value !== null && !isOwnChest(n) ? selected.value : linkPending.value,
  })
  if (value) writeJson(MAP_STATE_KEY, value)
}
/** Saving waits for a quiet second (the canvas reports only settled views, never every frame). */
const SAVE_AFTER_MS = 1000
let saveTimer: ReturnType<typeof setTimeout> | undefined
watch(
  [settledView, floor, flyout, sheetPick, regionsFolded, currentRegion, selected, linkPending],
  () => {
    clearTimeout(saveTimer)
    saveTimer = setTimeout(saveState, SAVE_AFTER_MS)
  },
)
const onPageHide = () => {
  if (saveTimer !== undefined) saveState()
}
onMounted(() => window.addEventListener('pagehide', onPageHide))
onBeforeUnmount(() => {
  window.removeEventListener('pagehide', onPageHide)
  onPageHide()
  clearTimeout(helpTimer)
})

// ---- the walk-through (T24) ---------------------------------------------------------------

/** Loaded only when it opens: never in the page's first chunk or before the map paints. */
const MapHelpDialog = defineAsyncComponent(() => import('./MapHelpDialog.vue'))
const helpOpen = ref(false)
/** Mounted from its first opening on, so closing it hands the focus back (the native dialog does). */
const helpLoaded = ref(false)
watch(helpOpen, (open) => {
  if (open) helpLoaded.value = true
})
/** After the map's first paint, so it never holds the map up. */
const HELP_AFTER_MS = 700
let helpTimer: ReturnType<typeof setTimeout> | undefined
/**
 * Once per device, by itself (data/map-help.ts): not over a link to a point
 * (the next plain open shows it) and never over another open dialog. The
 * record is written when it opens, so a reload half way never shows it again.
 */
function helpByItself() {
  const show = shouldShowHelp({
    stored: readJson<unknown>(MAP_HELP_KEY, null),
    shownThisLoad: helpShownThisLoad(),
    linkToPoint: !startAllowsHelp(start),
    dialogOpen:
      menuOpen.value ||
      regionsOpen.value ||
      importOpen.value ||
      !!document.querySelector('dialog[open]'),
  })
  if (!show) return
  noteHelpShown()
  writeJson(MAP_HELP_KEY, MAP_HELP_VERSION)
  helpOpen.value = true
}
watch(
  () => !!canvas.value && !!data.value,
  (ready) => {
    if (ready) helpTimer = setTimeout(helpByItself, HELP_AFTER_MS)
  },
  { once: true },
)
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
            :shown-floors="shown"
            :selected="selected"
            :kinds="settings.kinds"
            :lines="lines"
            :label="canvasLabel"
            :region-labels="regionLabels"
            :area-labels="areaLabels"
            :markers="drawnMarkers"
            :marker-kinds="canvasKinds"
            :marker-kinds-on="canvasKindsOn"
            :marker-found="shownMarks"
            :track-found="settledMarks"
            :track-kinds="trackKinds"
            :track-point-kinds="trackPointKinds"
            :track-words="trackWords"
            @markers-capped="markersCapped = $event"
            @view="onView"
            @edge-pick="onEdgePick"
            @select="onSelect"
            @floor-group="onFloorGroup"
            @floor-pick="pickFloor"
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
          <!-- data-map-obstacle: Track left's edge keeps clear of what is marked so (MapCanvas measures it). -->
          <div
            v-if="wide"
            data-map-obstacle="group"
            class="pointer-events-none absolute top-4 bottom-4 left-4 z-10 flex items-start gap-2"
          >
            <!-- The rail scrolls when its groups pass the map's height (13 marker groups). -->
            <UiPanel flush class="pointer-events-auto max-h-full overflow-y-auto p-1.5 shadow-lg">
              <nav :aria-label="$t('map.menu')">
                <MapRail
                  :groups="groups"
                  :kinds="settings.kinds"
                  :markers="railMarkers"
                  :open="flyout"
                  @pick="railPick"
                />
              </nav>
            </UiPanel>
            <UiPanel
              v-if="flyout"
              flush
              class="pointer-events-auto max-h-full w-[21.5rem] overflow-y-auto p-3.5 shadow-lg"
              :aria-label="
                railMarker
                  ? $t(`map.group.${railMarker.id}`)
                  : railGroup
                    ? $t(`map.groups.${railGroup.id}`)
                    : $t('map.search')
              "
              @keydown.esc="flyout = null"
            >
              <MapKindPanel
                v-model:query="query"
                :group="railGroup"
                :kinds="settings.kinds"
                :kind-name="kindName"
                :hide-found="hidesFound(categoryOf(flyout))"
                :track="tracks(categoryOf(flyout))"
                :block="railMarker ? null : hideBlock"
                :results="results"
                :more="Math.max(0, found.length - results.length)"
                :only="onlyIn"
                :marker-group="railMarker"
                :kind-results="kindResults"
                :kind-more="Math.max(0, kindsFound.length - kindResults.length)"
                :failed="markersFailed"
                :bulk="railBulk"
                :importable="marks.canMark.value"
                closable
                @kind="toggleKind"
                @all="setKinds"
                @none="clearKinds"
                @marker="toggleMarker"
                @marker-all="setMarkers"
                @marker-none="clearMarkers"
                @kind-pick="pickKind"
                @retry="retryMarkers"
                @import="importOpen = true"
                @hide="toggleHide(categoryOf(flyout))"
                @track="toggleTrack(categoryOf(flyout))"
                @pick="pickResult"
                @close="flyout = null"
                @clear="saveAreas([])"
              />
            </UiPanel>
          </div>
          <UiIconButton
            v-else
            :label="$t('map.menu')"
            data-map-obstacle
            class="absolute top-3 left-3 z-10 bg-surface-raised shadow-md"
            @click="menuOpen = true"
          >
            <Layers class="size-5" aria-hidden="true" />
          </UiIconButton>

          <!-- Right edge: the region panel (desktop), zoom, then the floor picker while a layer group is in view. -->
          <div
            data-map-obstacle="group"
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
            <UiIconButton
              :label="$t('map.help.open')"
              aria-haspopup="dialog"
              class="pointer-events-auto bg-surface-raised shadow-md"
              @click="helpOpen = true"
            >
              <CircleHelp class="size-5" aria-hidden="true" />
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
            data-map-obstacle
            class="pointer-events-none absolute bottom-5 left-1/2 z-10 max-w-[calc(100%-2rem)] -translate-x-1/2 rounded-full bg-surface-raised px-4 py-1.5 text-center text-sm text-text-secondary shadow-lg"
          >
            {{ $t('map.zoomHint') }}
          </p>

          <!-- The card on phones: a sheet over the map's foot. -->
          <div
            v-if="!wide && detail"
            data-map-obstacle
            class="absolute inset-x-0 bottom-0 z-20 max-h-[70%] overflow-y-auto rounded-t-2xl bg-surface-raised shadow-lg"
          >
            <MapDetail
              v-bind="detail"
              :pool="poolShown"
              sheet
              @close="selected = null"
              :no-report="reportSubject === null"
              @copy="copyLink"
              @mark="markSelected"
              @report="openReport"
            />
            <MapGuide v-if="guidePoint" v-bind="guidePoint" />
            <MapComments v-if="commentPoint !== null" :point="commentPoint" />
          </div>
        </template>

        <!-- Desktop: the card lies over the map's right edge, so opening it never resizes or moves the map. -->
        <aside
          v-if="wide && detail"
          data-map-obstacle
          class="absolute inset-y-0 right-0 z-20 w-[23.75rem] overflow-y-auto border-l border-border-default bg-surface-raised"
        >
          <MapDetail
            v-bind="detail"
            :pool="poolShown"
            @close="selected = null"
            :no-report="reportSubject === null"
            @copy="copyLink"
            @mark="markSelected"
            @report="openReport"
          />
          <MapGuide v-if="guidePoint" v-bind="guidePoint" />
          <MapComments v-if="commentPoint !== null" :point="commentPoint" />
        </aside>
      </div>
    </div>

    <MapReportDialog :open="reportOpen" :subject="reportSubject" @close="reportOpen = false" />

    <!-- Phones (H-phone): the rail sideways over the picked group's tiles. -->
    <UiModal :open="menuOpen" :title="$t('map.menu')" sheet @close="menuOpen = false">
      <nav class="-mx-1 mb-3" :aria-label="$t('map.menu')">
        <MapRail
          :groups="groups"
          :kinds="settings.kinds"
          :markers="railMarkers"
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
        :hide-found="hidesFound(categoryOf(sheetPick))"
        :track="tracks(categoryOf(sheetPick))"
        :block="sheetMarker ? null : hideBlock"
        :results="results"
        :more="Math.max(0, found.length - results.length)"
        :only="onlyIn"
        :marker-group="sheetMarker"
        :kind-results="kindResults"
        :kind-more="Math.max(0, kindsFound.length - kindResults.length)"
        :failed="markersFailed"
        :bulk="sheetBulk"
        :importable="marks.canMark.value"
        @kind="toggleKind"
        @all="setKinds"
        @none="clearKinds"
        @marker="toggleMarker"
        @marker-all="setMarkers"
        @marker-none="clearMarkers"
        @kind-pick="pickKind"
        @retry="retryMarkers"
        @import="importOpen = true"
        @hide="toggleHide(categoryOf(sheetPick))"
        @track="toggleTrack(categoryOf(sheetPick))"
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

    <MapMarksImportDialog
      :open="importOpen"
      :account="account"
      :map-names="hoyolabMapNames"
      @close="importOpen = false"
      @imported="marks.reload()"
    />

    <MapHelpDialog v-if="helpLoaded" :open="helpOpen" @close="helpOpen = false" />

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
