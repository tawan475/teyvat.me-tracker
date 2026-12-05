import {
  FLOOR_REV as DATA_FLOOR_REV,
  GI_CDN_HOST,
  MAP_HOST as DATA_MAP_HOST,
} from '@gdt/game-data/image-url'

/**
 * Where the map's files live (gi-cdn, workers.dev only; never teyvat.me):
 * game data's `MAP_HOST` and `FLOOR_REV`.
 *
 * In `vite dev` only, `VITE_MAP_HOST` (the tiles and floor pictures) and
 * `VITE_MAP_UI_HOST` (the map marks) can point at a local copy of gi-cdn's
 * build, before it is deployed. A build never reads them: `import.meta.env.DEV`
 * is false there, and the branch is dropped.
 */
const dev = import.meta.env.DEV ? import.meta.env : null

export const MAP_HOST: string = (dev?.VITE_MAP_HOST as string | undefined) || DATA_MAP_HOST

/** Revision of the floor pictures on gi-cdn: map/floors/<rev>/<layer>.webp. */
export const FLOOR_REV: string = DATA_FLOOR_REV

const MARK_HOST: string = (dev?.VITE_MAP_UI_HOST as string | undefined) || GI_CDN_HOST

/** A map mark's picture on gi-cdn (`UI_MarkTransPoint`…). */
export const mapMarkUrl = (sprite: string): string => `${MARK_HOST}${sprite}.webp`

/**
 * The marker files on gi-cdn (`<origin>/markers/`, contract v1); in `vite dev`
 * only, `VITE_MARKER_HOST` can point at a local copy of gi-cdn's build.
 */
export const MARKER_HOST: string =
  (dev?.VITE_MARKER_HOST as string | undefined) || new URL('/markers/', GI_CDN_HOST).href

/**
 * The map border files on gi-cdn (`<origin>/border/`); in `vite dev` only,
 * `VITE_BORDER_HOST` can point at a local copy (or `/dev/map-border/`, the
 * made-up fixture).
 */
export const BORDER_HOST: string =
  (dev?.VITE_BORDER_HOST as string | undefined) || new URL('/border/', GI_CDN_HOST).href
