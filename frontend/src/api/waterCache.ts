import type { QueryClient } from '@tanstack/react-query';

export type WaterRow = { day: string; ml: number };

export function upsertWaterCache(qc: QueryClient, row: WaterRow): void {
  qc.setQueryData<WaterRow[]>(['progress', 'water'], old => {
    const list = old ?? [];
    const rest = list.filter(item => item.day !== row.day);
    return [{ day: row.day, ml: row.ml }, ...rest].sort((a, b) => b.day.localeCompare(a.day));
  });
}
