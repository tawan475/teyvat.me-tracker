/**
 * Where the map tiles live (gi-cdn, workers.dev only; never teyvat.me).
 * TODO(T4): game data exports `MAP_HOST` from `@gdt/game-data/image-url`;
 * switch to it and delete this file.
 */
export const MAP_HOST = 'https://gi-cdn.ley-courier.workers.dev/map/'

/**
 * Revision of the floor pictures on gi-cdn: map/floors/<rev>/<layer>.webp.
 * TODO(T4): game data exports `FLOOR_REV`; the final floors rev from C1-fix.
 */
export const FLOOR_REV = 'd1eb1fa2'
