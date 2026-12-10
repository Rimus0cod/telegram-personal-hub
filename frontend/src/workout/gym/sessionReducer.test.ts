import { QueryClient } from '@tanstack/react-query';
import { describe, expect, it } from 'vitest';
import { workoutKeys } from '../queryKeys';
import type { SessionDetail, SessionExercise, SessionSet } from '../types';
import { parseDecimalInput, parseIntInput } from './autosaveQueue';
import {
  applyExerciseAddedToSession,
  applyExerciseDeletedFromSession,
  applyExerciseUpdatedToSession,
  applySetAddedToSession,
  applySetDeletedFromSession,
  applySetUpdateToSession,
  computeExerciseStatus,
  computeSessionVolumes,
  syncSessionCaches,
} from './sessionReducer';

function makeSet(overrides: Partial<SessionSet> = {}): SessionSet {
  return {
    id: 1,
    set_number: 1,
    set_type: 'working',
    target_reps_min: 8,
    target_reps_max: 10,
    target_weight: 80,
    target_rir: 2,
    target_rpe: null,
    actual_reps: null,
    actual_weight: null,
    actual_rir: null,
    actual_rpe: null,
    completed: false,
    completed_at: null,
    rest_seconds: 90,
    notes: null,
    ...overrides,
  };
}

function makeExercise(overrides: Partial<SessionExercise> = {}): SessionExercise {
  return {
    id: 10,
    source_exercise_id: 100,
    exercise_name: 'Жим лёжа',
    sort_order: 1,
    notes: null,
    status: 'pending',
    sets: [makeSet()],
    ...overrides,
  };
}

function makeSession(overrides: Partial<SessionDetail> = {}): SessionDetail {
  return {
    id: 42,
    name: 'Верх А',
    status: 'in_progress',
    program_id: null,
    program_week_id: null,
    template_id: null,
    started_at: '2026-12-09T10:00:00Z',
    finished_at: null,
    duration_seconds: null,
    notes: null,
    exercise_count: 1,
    planned_sets: 1,
    working_sets: 1,
    completed_sets: 0,
    planned_volume: 640,
    actual_volume: 0,
    unknown_planned_sets: 0,
    unknown_actual_sets: 0,
    created_at: '2026-12-09T10:00:00Z',
    updated_at: '2026-12-09T10:00:00Z',
    exercises: [makeExercise()],
    ...overrides,
  };
}

describe('gym sessionReducer', () => {
  it('mirrors backend _volumes() semantics: excludes warmup, preserves 0 vs NULL', () => {
    const sets: SessionSet[] = [
      // Warmup: included only in planned_sets
      makeSet({
        id: 1,
        set_number: 1,
        set_type: 'warmup',
        target_weight: 40,
        target_reps_min: 10,
        actual_weight: 40,
        actual_reps: 10,
        completed: true,
      }),
      // Working known plan + known actual
      makeSet({
        id: 2,
        set_number: 2,
        set_type: 'working',
        target_weight: 80,
        target_reps_min: 8,
        actual_weight: 82.5,
        actual_reps: 8,
        completed: true,
      }),
      // Working explicit 0 weight (bodyweight): known, NOT unknown
      makeSet({
        id: 3,
        set_number: 3,
        set_type: 'working',
        target_weight: 0,
        target_reps_min: 10,
        actual_weight: 0,
        actual_reps: 10,
        completed: true,
      }),
      // Working NULL plan + NULL actual weight, completed
      makeSet({
        id: 4,
        set_number: 4,
        set_type: 'drop',
        target_weight: null,
        target_reps_min: 8,
        actual_weight: null,
        actual_reps: 8,
        completed: true,
      }),
      // Working uncompleted with NULL target_reps_min
      makeSet({
        id: 5,
        set_number: 5,
        set_type: 'failure',
        target_weight: 60,
        target_reps_min: null,
        actual_weight: 60,
        actual_reps: 6,
        completed: false,
      }),
    ];

    expect(computeSessionVolumes(sets)).toEqual({
      planned_sets: 5,
      working_sets: 4,
      completed_sets: 3,
      planned_volume: 640, // 80*8 + 0*10
      actual_volume: 660, // 82.5*8 + 0*10 (uncompleted #5 excluded)
      unknown_planned_sets: 2, // #4 and #5
      unknown_actual_sets: 1, // #4 only
    });
  });

  it('recomputes exercise status and aggregates on set update, add, and delete', () => {
    const base = makeSession();
    const completed = applySetUpdateToSession(
      base,
      makeSet({ id: 1, actual_weight: 85, actual_reps: 8, completed: true }),
    );
    expect(completed.exercises[0].status).toBe('completed');
    expect(completed.completed_sets).toBe(1);
    expect(completed.actual_volume).toBe(680);

    // Adding an uncompleted set reverts exercise status to pending
    const withAdded = applySetAddedToSession(
      completed,
      10,
      makeSet({ id: 2, set_number: 2, target_weight: 85, target_reps_min: 8, completed: false }),
    );
    expect(withAdded.exercises[0].status).toBe('pending');
    expect(withAdded.working_sets).toBe(2);
    expect(withAdded.completed_sets).toBe(1);

    // Deleting the uncompleted set marks exercise completed again
    const afterDelete = applySetDeletedFromSession(withAdded, 2);
    expect(afterDelete.exercises[0].status).toBe('completed');
    expect(afterDelete.working_sets).toBe(1);
    expect(afterDelete.completed_sets).toBe(1);
    expect(computeExerciseStatus([])).toBe('pending');
  });

  it('handles exercise add, update, and delete cleanly', () => {
    const base = makeSession();
    const added = applyExerciseAddedToSession(
      base,
      makeExercise({ id: 20, exercise_name: 'Тяга', sort_order: 2, sets: [] }),
    );
    expect(added.exercise_count).toBe(2);
    expect(added.exercises.map((e) => e.id)).toEqual([10, 20]);

    const updated = applyExerciseUpdatedToSession(
      added,
      makeExercise({ id: 20, exercise_name: 'Тяга штанги', sort_order: 0, sets: [] }),
    );
    expect(updated.exercises.map((e) => e.id)).toEqual([20, 10]);

    const deleted = applyExerciseDeletedFromSession(updated, 20);
    expect(deleted.exercise_count).toBe(1);
    expect(deleted.exercises.map((e) => e.id)).toEqual([10]);
  });

  it('syncSessionCaches updates active and detail caches without clobbering another active session', () => {
    const queryClient = new QueryClient();
    const sessionA = makeSession({ id: 42 });
    const sessionB = makeSession({ id: 99, name: 'Другая сессия' });

    queryClient.setQueryData(workoutKeys.sessions.active(), sessionB);
    queryClient.setQueryData(workoutKeys.sessions.detail(42), sessionA);

    syncSessionCaches(queryClient, 42, (s) =>
      applySetUpdateToSession(s, makeSet({ id: 1, actual_weight: 90, actual_reps: 5, completed: true })),
    );

    // Active cache still belongs to sessionB and was NOT touched
    expect(queryClient.getQueryData<SessionDetail>(workoutKeys.sessions.active())?.id).toBe(99);
    // Detail cache for sessionA was updated
    expect(
      queryClient.getQueryData<SessionDetail>(workoutKeys.sessions.detail(42))?.actual_volume,
    ).toBe(450);
  });

  it('parses mobile decimal and integer inputs without turning empty into 0', () => {
    expect(parseDecimalInput('')).toBeNull();
    expect(parseDecimalInput('   ')).toBeNull();
    expect(parseDecimalInput('0')).toBe(0);
    expect(parseDecimalInput('77,5')).toBe(77.5);
    expect(parseDecimalInput('82.25')).toBe(82.25);
    expect(parseDecimalInput('-5')).toBeUndefined();
    expect(parseDecimalInput('1001')).toBeUndefined();
    expect(parseDecimalInput('abc')).toBeUndefined();

    expect(parseIntInput('')).toBeNull();
    expect(parseIntInput('0')).toBe(0);
    expect(parseIntInput('12')).toBe(12);
    expect(parseIntInput('8.5')).toBeUndefined();
    expect(parseIntInput('101')).toBeUndefined();
  });
});
