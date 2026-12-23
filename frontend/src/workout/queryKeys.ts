import type { QueryClient } from '@tanstack/react-query';
import type {
  ExerciseListFilters,
  ProgramListFilters,
  SessionHistoryFilters,
  TemplateListFilters,
} from './types';

function normalized<T extends object>(filters?: T): T | Record<string, never> {
  if (!filters) return {};
  const entries = Object.entries(filters).filter(
    ([, value]) => value !== undefined && value !== null && value !== '',
  );
  entries.sort(([a], [b]) => a.localeCompare(b));
  return Object.fromEntries(entries) as T;
}

export const workoutKeys = {
  all: ['workouts'] as const,
  sessions: {
    all: () => ['workouts', 'sessions'] as const,
    active: () => ['workouts', 'sessions', 'active'] as const,
    summary: () => ['workouts', 'sessions', 'summary'] as const,
    detail: (sessionId: number) => ['workouts', 'sessions', 'detail', sessionId] as const,
    previousResults: (sessionId: number) =>
      ['workouts', 'sessions', 'previousResults', sessionId] as const,
    history: (filters?: SessionHistoryFilters) =>
      ['workouts', 'sessions', 'history', normalized(filters)] as const,
  },
  programs: {
    all: () => ['workouts', 'programs'] as const,
    list: (filters?: ProgramListFilters) =>
      ['workouts', 'programs', 'list', normalized(filters)] as const,
    detail: (programId: number) => ['workouts', 'programs', 'detail', programId] as const,
    schedule: (programId: number) => ['workouts', 'programs', 'schedule', programId] as const,
    scheduleEntry: (programId: number, weekId: number, entryId: number) =>
      ['workouts', 'programs', 'scheduleEntry', programId, weekId, entryId] as const,
  },
  templates: {
    all: () => ['workouts', 'templates'] as const,
    list: (filters?: TemplateListFilters) =>
      ['workouts', 'templates', 'list', normalized(filters)] as const,
    detail: (templateId: number) => ['workouts', 'templates', 'detail', templateId] as const,
  },
  exercises: {
    all: () => ['workouts', 'exercises'] as const,
    list: (filters?: ExerciseListFilters) =>
      ['workouts', 'exercises', 'list', normalized(filters)] as const,
    detail: (exerciseId: number) => ['workouts', 'exercises', 'detail', exerciseId] as const,
    previous: (exerciseId: number) => ['workouts', 'exercises', 'previous', exerciseId] as const,
    history: (exerciseId: number) => ['workouts', 'exercises', 'history', exerciseId] as const,
  },
  muscleGroups: () => ['workouts', 'muscleGroups'] as const,
} as const;

export const workouts = workoutKeys;

export async function invalidateWorkoutSession(
  queryClient: QueryClient,
  sessionId?: number,
): Promise<void> {
  await Promise.all([
    queryClient.invalidateQueries({ queryKey: workoutKeys.sessions.active() }),
    queryClient.invalidateQueries({ queryKey: workoutKeys.sessions.summary() }),
    ...(sessionId !== undefined
      ? [queryClient.invalidateQueries({ queryKey: workoutKeys.sessions.detail(sessionId) })]
      : []),
  ]);
}

export async function invalidateWorkoutSessionClosed(
  queryClient: QueryClient,
  sessionId?: number,
): Promise<void> {
  await Promise.all([
    queryClient.invalidateQueries({ queryKey: workoutKeys.sessions.active() }),
    queryClient.invalidateQueries({ queryKey: workoutKeys.sessions.summary() }),
    queryClient.invalidateQueries({ queryKey: ['workouts', 'sessions', 'history'] }),
    queryClient.invalidateQueries({ queryKey: ['workouts', 'exercises', 'history'] }),
    queryClient.invalidateQueries({ queryKey: workoutKeys.programs.all() }),
    ...(sessionId !== undefined
      ? [queryClient.invalidateQueries({ queryKey: workoutKeys.sessions.detail(sessionId) })]
      : []),
  ]);
}

export async function invalidateWorkoutPrograms(queryClient: QueryClient): Promise<void> {
  await queryClient.invalidateQueries({ queryKey: workoutKeys.programs.all() });
}

export async function invalidateWorkoutTemplates(queryClient: QueryClient): Promise<void> {
  await queryClient.invalidateQueries({ queryKey: workoutKeys.templates.all() });
}

export async function invalidateWorkoutExercises(queryClient: QueryClient): Promise<void> {
  await queryClient.invalidateQueries({ queryKey: workoutKeys.exercises.all() });
}
