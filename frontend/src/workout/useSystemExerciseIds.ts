import { useMemo } from 'react';
import { useQuery } from '@tanstack/react-query';
import { listExercises } from './api';
import { workoutKeys } from './queryKeys';

/**
 * Fetches the authoritative set of system exercise IDs (`scope=system`) once
 * and caches it for the session so Schedule and Gym views never guess `is_system`
 * from `source_exercise_id !== null`.
 */
export function useSystemExerciseIds(enabled = true): ReadonlySet<number> {
  const query = useQuery({
    queryKey: workoutKeys.exercises.list({ scope: 'system', limit: 100, offset: 0 }),
    queryFn: ({ signal }) => listExercises({ scope: 'system', limit: 100, offset: 0 }, signal),
    enabled,
    staleTime: 30 * 60 * 1000,
    retry: false,
  });

  return useMemo(() => {
    const items = query.data?.items;
    if (!Array.isArray(items)) return new Set<number>();
    const ids = new Set<number>();
    for (const item of items) {
      if (item.is_system && typeof item.id === 'number') {
        ids.add(item.id);
      }
    }
    return ids;
  }, [query.data]);
}
