export interface ImportIdsTable {
  v: number
  source: string
  rows: number
  /** `[HoYoLAB map, our scene, first marker number, "point,step,step,…"]` */
  runs: [map: number, scene: number, first: number, points: string][]
}
export function importIdRows(
  table: ImportIdsTable,
): [map: number, point: number, n: number, scene: number][]
export function importIdSql(table: ImportIdsTable): string
