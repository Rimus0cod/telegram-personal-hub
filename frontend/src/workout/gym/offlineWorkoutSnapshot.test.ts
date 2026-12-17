import { describe, expect, it } from 'vitest';
import type { SessionDetail } from '../types';
import type { StorageLike } from './autosaveQueue';
import {
  clearActiveWorkoutSnapshot,
  loadActiveWorkoutSnapshot,
  saveActiveWorkoutSnapshot,
} from './offlineWorkoutSnapshot';

function createMemoryStorage(): StorageLike {
  const data = new Map<string, string>();
  return {
    getItem: (k) => data.get(k) ?? null,
    setItem: (k, v) => {
      data.set(k, v);
    },
    removeItem: (k) => {
      data.delete(k);
    },
  };
}

function sampleSession(id: number, name: string): SessionDetail {
  return {
    id,
    name,
    status: 'in_progress',
    started_at: '2026-12-17T00:00:00Z',
    finished_at: null,
    duration_seconds: null,
    notes: null,
    program_id: null,
    program_week_id: null,
    template_id: null,
    working_sets: 1,
    completed_sets: 0,
    exercise_count: 0,
    planned_sets: 1,
    planned_volume: 0,
    actual_volume: 0,
    unknown_planned_sets: 0,
    unknown_actual_sets: 0,
    created_at: '2026-12-17T00:00:00Z',
    updated_at: '2026-12-17T00:00:00Z',
    exercises: [],
  };
}

describe('offlineWorkoutSnapshot', () => {
  it('saves, loads, clears, and isolates snapshots by userId', () => {
    const storage = createMemoryStorage();
    const s1 = sampleSession(101, 'Push A');
    const s2 = sampleSession(202, 'Pull B');

    saveActiveWorkoutSnapshot(11, s1, storage);
    saveActiveWorkoutSnapshot(22, s2, storage);

    expect(loadActiveWorkoutSnapshot(11, storage)?.name).toBe('Push A');
    expect(loadActiveWorkoutSnapshot(22, storage)?.name).toBe('Pull B');
    expect(loadActiveWorkoutSnapshot(33, storage)).toBeNull();

    clearActiveWorkoutSnapshot(11, storage);
    expect(loadActiveWorkoutSnapshot(11, storage)).toBeNull();
    expect(loadActiveWorkoutSnapshot(22, storage)?.name).toBe('Pull B');
  });
});
