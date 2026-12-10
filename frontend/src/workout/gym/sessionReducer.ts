import type { QueryClient } from '@tanstack/react-query';
import { workoutKeys } from '../queryKeys';
import type { SessionDetail, SessionExercise, SessionSet } from '../types';

export interface SessionVolumeAggregates {
  planned_sets: number;
  working_sets: number;
  completed_sets: number;
  planned_volume: number;
  actual_volume: number;
  unknown_planned_sets: number;
  unknown_actual_sets: number;
}

/**
 * Mirrors backend `sessions.py::_volumes()` exactly:
 * - excludes `warmup` from working sets, completed sets, volumes, and unknown counts;
 * - treats explicit `0` as known (only `null` is unknown).
 */
export function computeSessionVolumes(sets: readonly SessionSet[]): SessionVolumeAggregates {
  const working = sets.filter((row) => row.set_type !== 'warmup');
  const completedWorking = working.filter((row) => row.completed);

  let plannedKnownCount = 0;
  let plannedVolume = 0;
  for (const row of working) {
    if (row.target_weight !== null && row.target_reps_min !== null) {
      plannedKnownCount += 1;
      plannedVolume += row.target_weight * row.target_reps_min;
    }
  }

  let actualKnownCount = 0;
  let actualVolume = 0;
  for (const row of completedWorking) {
    if (row.actual_weight !== null && row.actual_reps !== null) {
      actualKnownCount += 1;
      actualVolume += row.actual_weight * row.actual_reps;
    }
  }

  return {
    planned_sets: sets.length,
    working_sets: working.length,
    completed_sets: completedWorking.length,
    planned_volume: plannedVolume,
    actual_volume: actualVolume,
    unknown_planned_sets: working.length - plannedKnownCount,
    unknown_actual_sets: completedWorking.length - actualKnownCount,
  };
}

/**
 * Mirrors backend `sessions.py::_recompute_exercise_status()`.
 */
export function computeExerciseStatus(sets: readonly SessionSet[]): 'completed' | 'pending' {
  return sets.length > 0 && sets.every((row) => row.completed) ? 'completed' : 'pending';
}

function sortSets(sets: readonly SessionSet[]): SessionSet[] {
  return [...sets].sort((a, b) => a.set_number - b.set_number || a.id - b.id);
}

function sortExercises(exercises: readonly SessionExercise[]): SessionExercise[] {
  return [...exercises].sort((a, b) => a.sort_order - b.sort_order || a.id - b.id);
}

export function recomputeSessionAggregates(session: SessionDetail): SessionDetail {
  const normalizedExercises = sortExercises(session.exercises).map((exercise) => {
    const sets = sortSets(exercise.sets);
    return {
      ...exercise,
      status: computeExerciseStatus(sets),
      sets,
    };
  });
  const allSets = normalizedExercises.flatMap((exercise) => exercise.sets);
  const volumes = computeSessionVolumes(allSets);

  return {
    ...session,
    exercise_count: normalizedExercises.length,
    ...volumes,
    exercises: normalizedExercises,
  };
}

export function applySetUpdateToSession(
  session: SessionDetail,
  updatedSet: SessionSet,
): SessionDetail {
  let found = false;
  const exercises = session.exercises.map((exercise) => {
    const hasSet = exercise.sets.some((row) => row.id === updatedSet.id);
    if (!hasSet) return exercise;
    found = true;
    return {
      ...exercise,
      sets: exercise.sets.map((row) => (row.id === updatedSet.id ? updatedSet : row)),
    };
  });
  if (!found) return session;
  return recomputeSessionAggregates({ ...session, exercises });
}

export function applySetAddedToSession(
  session: SessionDetail,
  exerciseId: number,
  addedSet: SessionSet,
): SessionDetail {
  let found = false;
  const exercises = session.exercises.map((exercise) => {
    if (exercise.id !== exerciseId) return exercise;
    found = true;
    const withoutDup = exercise.sets.filter((row) => row.id !== addedSet.id);
    return {
      ...exercise,
      sets: sortSets([...withoutDup, addedSet]),
    };
  });
  if (!found) return session;
  return recomputeSessionAggregates({ ...session, exercises });
}

export function applySetDeletedFromSession(
  session: SessionDetail,
  setId: number,
): SessionDetail {
  let found = false;
  const exercises = session.exercises.map((exercise) => {
    const nextSets = exercise.sets.filter((row) => row.id !== setId);
    if (nextSets.length === exercise.sets.length) return exercise;
    found = true;
    return {
      ...exercise,
      sets: nextSets,
    };
  });
  if (!found) return session;
  return recomputeSessionAggregates({ ...session, exercises });
}

export function applyExerciseAddedToSession(
  session: SessionDetail,
  addedExercise: SessionExercise,
): SessionDetail {
  const withoutDup = session.exercises.filter((row) => row.id !== addedExercise.id);
  return recomputeSessionAggregates({
    ...session,
    exercises: sortExercises([...withoutDup, addedExercise]),
  });
}

export function applyExerciseUpdatedToSession(
  session: SessionDetail,
  updatedExercise: SessionExercise,
): SessionDetail {
  const exists = session.exercises.some((row) => row.id === updatedExercise.id);
  if (!exists) return session;
  return recomputeSessionAggregates({
    ...session,
    exercises: session.exercises.map((row) =>
      row.id === updatedExercise.id ? updatedExercise : row,
    ),
  });
}

export function applyExerciseDeletedFromSession(
  session: SessionDetail,
  exerciseId: number,
): SessionDetail {
  const nextExercises = session.exercises.filter((row) => row.id !== exerciseId);
  if (nextExercises.length === session.exercises.length) return session;
  return recomputeSessionAggregates({
    ...session,
    exercises: nextExercises,
  });
}

/**
 * Synchronously updates both `sessions.active()` (only when it still points to
 * `sessionId`, preventing cross-session clobbering) and `sessions.detail(sessionId)`.
 */
export function syncSessionCaches(
  queryClient: QueryClient,
  sessionId: number,
  updater: (session: SessionDetail) => SessionDetail,
): void {
  queryClient.setQueryData<SessionDetail | null>(workoutKeys.sessions.active(), (current) => {
    if (!current || current.id !== sessionId) return current;
    return updater(current);
  });
  queryClient.setQueryData<SessionDetail | undefined>(
    workoutKeys.sessions.detail(sessionId),
    (current) => {
      if (!current || current.id !== sessionId) return current;
      return updater(current);
    },
  );
}
