/**
 * `vite dev` only (never built, never linked): MapCanvas with the marker
 * files, for measuring the pins' frame cost and taking screenshots
 * (scripts drive it through `window.__harness`). Run `vite dev` with
 * `VITE_MARKER_HOST` (and, until gi-cdn has the chest icons,
 * `VITE_MAP_UI_HOST`) pointing at a local copy of gi-cdn's build, then open
 * `/dev/map-markers/?map=teyvat`.
 */
import { createApp, h, ref, shallowRef } from 'vue'
import '@/assets/main.css'
import MapCanvas from '@/components/map/MapCanvas.vue'
import { loadMapData, loadTileIndex } from '@/data/map-data'
import { loadMarkerGroup, loadMarkerIndex, loadMarkerKinds } from '@/data/map-marker-data'
import { markerId, type MarkerGroup, type MarkerKinds } from '@/data/map-markers'
import type { MapInfo, MapPoint } from '@/data/map-types'
import type { TileIndex } from '@/data/map-model'

const mapId = new URLSearchParams(location.search).get('map') ?? 'teyvat'

const map = shallowRef<MapInfo | null>(null)
const index = shallowRef<TileIndex | null>(null)
const points = shallowRef<readonly MapPoint[]>([])
const data = shallowRef<Awaited<ReturnType<typeof loadMapData>> | null>(null)
const markers = shallowRef<readonly MarkerGroup[]>([])
const kinds = shallowRef<MarkerKinds | null>(null)
const kindsOn = shallowRef<ReadonlySet<number>>(new Set())
const found = shallowRef<ReadonlySet<number>>(new Set())
const selected = ref<number | null>(null)
const level = ref(3)
const capped = ref(false)
const canvas = ref<InstanceType<typeof MapCanvas> | null>(null)
let allGroups: MarkerGroup[] = []

async function load() {
  const d = await loadMapData()
  data.value = d
  const m = d.maps.find((x) => x.id === mapId)!
  index.value = await loadTileIndex(m)
  points.value = d.points.filter((p) => p.scene === m.scene)
  const idx = await loadMarkerIndex()
  kinds.value = await loadMarkerKinds(idx.rev)
  allGroups = await Promise.all(
    Object.keys(idx.maps[mapId]?.groups ?? {}).map((g) => loadMarkerGroup(idx.rev, mapId, g)),
  )
  map.value = m
}

/** Every marker as (n, kind, x, z) rows, for the scripts' searches. */
function rows(kindIds?: ReadonlySet<number>) {
  const out: { n: number; kind: number; x: number; z: number; floor: number }[] = []
  for (const g of allGroups) {
    for (let i = 0; i < g.length; i++) {
      if (kindIds && !kindIds.has(g.kind[i]!)) continue
      out.push({ n: g.n[i]!, kind: g.kind[i]!, x: g.x[i]!, z: g.z[i]!, floor: g.floor[i]! })
    }
  }
  return out
}

const harness = {
  ready: load(),
  /** Markers drawn (all of this map's groups) or none. */
  markers(on: boolean) {
    markers.value = on ? allGroups : []
  },
  /** Kinds switched on: ids, or all. */
  kindsOn(ids: number[] | 'all') {
    kindsOn.value = new Set(ids === 'all' ? kinds.value!.kinds.map((k) => k.id) : ids)
  },
  kinds: () => kinds.value!.kinds,
  rows: (ids?: number[]) => rows(ids ? new Set(ids) : undefined),
  found(ns: number[]) {
    found.value = new Set(ns)
  },
  select(n: number | null) {
    selected.value = n === null ? null : markerId(n)
  },
  selected: () => selected.value,
  level(l: number) {
    level.value = l
  },
  centre(x: number, z: number, l?: number) {
    canvas.value?.centreOn(x, z, l)
  },
  capped: () => capped.value,
  theme(dark: boolean) {
    document.documentElement.dataset.theme = dark ? 'dark' : 'light'
  },
}
;(window as unknown as { __harness: typeof harness }).__harness = harness

createApp({
  render: () =>
    map.value && index.value && data.value
      ? h(MapCanvas, {
          ref: canvas,
          map: map.value,
          index: index.value,
          points: points.value,
          states: new Map(),
          groups: data.value.groups,
          floors: data.value.floors,
          floor: null,
          selected: selected.value,
          kinds: ['waypoint', 'statue', 'domain'],
          label: 'Map',
          markers: markers.value,
          markerKinds: kinds.value,
          markerKindsOn: kindsOn.value,
          markerFound: found.value,
          zoomLevel: level.value,
          'onUpdate:zoomLevel': (l: number) => (level.value = l),
          onSelect: (id: number | null) => (selected.value = id),
          onMarkersCapped: (c: boolean) => (capped.value = c),
        })
      : h('p', 'Loading'),
}).mount('#app')
