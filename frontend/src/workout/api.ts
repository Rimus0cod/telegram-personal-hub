import { request } from '../api/client';
import type {
  AddScheduleExerciseInput,
  AddScheduleSetInput,
  AddSessionExerciseInput,
  AddSessionSetInput,
  AddTemplateExerciseInput,
  AddTemplateSetInput,
  CompleteSessionSetInput,
  CopyWeekInput,
  CreateExerciseInput,
  CreateFreeSessionInput,
  CreateProgramInput,
  CreateSessionFromScheduleInput,
  CreateSessionFromTemplateInput,
  CreateTemplateInput,
  CreateWeekInput,
  Exercise,
  ExerciseHistory,
  ExerciseList,
  ExerciseListFilters,
  MuscleGroup,
  PatchSessionSetActualInput,
  PreviousExerciseResult,
  ProgramDetail,
  ProgramList,
  ProgramListFilters,
  ProgramSchedule,
  ProgramSummary,
  SaveScheduleInput,
  ScheduleEntryDetail,
  ScheduleExercise,
  ScheduleSet,
  SessionDetail,
  SessionExercise,
  SessionHistoryFilters,
  SessionList,
  SessionOverviewSummary,
  SessionPreviousResults,
  SessionSet,
  TemplateDetail,
  TemplateExercise,
  TemplateList,
  TemplateListFilters,
  TemplateSet,
  TemplateSummary,
  UpdateExerciseInput,
  UpdateProgramInput,
  UpdateScheduleEntryInput,
  UpdateScheduleExerciseInput,
  UpdateScheduleSetInput,
  UpdateSessionExerciseInput,
  UpdateSessionInput,
  UpdateTemplateExerciseInput,
  UpdateTemplateInput,
  UpdateTemplateSetInput,
  UpdateWeekInput,
  ProgramWeek,
} from './types';

function assertRequiredKey(value: string, fieldName: string): string {
  const trimmed = value.trim();
  if (!trimmed) {
    throw new Error(`${fieldName} is required`);
  }
  return trimmed;
}

function buildQuery(params: Record<string, string | number | undefined | null>): string {
  const search = new URLSearchParams();
  for (const [key, value] of Object.entries(params)) {
    if (value !== undefined && value !== null && value !== '') {
      search.set(key, String(value));
    }
  }
  const encoded = search.toString();
  return encoded ? `?${encoded}` : '';
}

function pickDefined<T extends object>(
  source: T,
  allowedKeys: readonly (keyof T)[],
): Partial<T> {
  const result: Partial<T> = {};
  for (const key of allowedKeys) {
    if (Object.prototype.hasOwnProperty.call(source, key) && source[key] !== undefined) {
      result[key] = source[key];
    }
  }
  return result;
}

/**
 * Generates a UUID v4 idempotency key once per logical operation.
 * Retries of that operation must reuse the same key.
 */
export function createOperationKey(): string {
  const randomUUID = globalThis.crypto?.randomUUID;
  if (typeof randomUUID === 'function') {
    return randomUUID.call(globalThis.crypto);
  }
  return 'xxxxxxxx-xxxx-4xxx-yxxx-xxxxxxxxxxxx'.replace(/[xy]/g, (token) => {
    const rand = Math.floor(Math.random() * 16);
    const value = token === 'x' ? rand : (rand & 0x3) | 0x8;
    return value.toString(16);
  });
}

// Sessions
export function getActiveSession(signal?: AbortSignal): Promise<SessionDetail | null> {
  return request<SessionDetail | null>('/workouts/sessions/active', { signal });
}

export function getSessionsSummary(signal?: AbortSignal): Promise<SessionOverviewSummary> {
  return request<SessionOverviewSummary>('/workouts/sessions/summary', { signal });
}

export function getSessionDetail(sessionId: number, signal?: AbortSignal): Promise<SessionDetail> {
  return request<SessionDetail>(`/workouts/sessions/${sessionId}`, { signal });
}

export function getSessionPreviousResults(
  sessionId: number,
  signal?: AbortSignal,
): Promise<SessionPreviousResults> {
  return request<SessionPreviousResults>(`/workouts/sessions/${sessionId}/previous-results`, {
    signal,
  });
}

export function updateSession(
  sessionId: number,
  input: UpdateSessionInput,
): Promise<SessionDetail> {
  const body = pickDefined(input, ['name', 'notes']);
  return request<SessionDetail>(`/workouts/sessions/${sessionId}`, {
    method: 'PATCH',
    body: JSON.stringify(body),
  });
}

export function getSessionHistory(
  filters: SessionHistoryFilters = {},
  signal?: AbortSignal,
): Promise<SessionList> {
  const query = buildQuery({
    status: filters.status,
    program_id: filters.program_id,
    date_from: filters.date_from,
    date_to: filters.date_to,
    limit: filters.limit,
    offset: filters.offset,
  });
  return request<SessionList>(`/workouts/sessions${query}`, { signal });
}

export function createFreeSession(input: CreateFreeSessionInput): Promise<SessionDetail> {
  const clientId = assertRequiredKey(input.client_id, 'client_id');
  const body = {
    ...pickDefined(input, ['name', 'notes']),
    client_id: clientId,
  };
  return request<SessionDetail>('/workouts/sessions', {
    method: 'POST',
    body: JSON.stringify(body),
  });
}

export function createSessionFromTemplate(
  templateId: number,
  input: CreateSessionFromTemplateInput,
): Promise<SessionDetail> {
  const clientId = assertRequiredKey(input.client_id, 'client_id');
  const body = {
    ...pickDefined(input, ['name', 'notes', 'program_id', 'program_week_id']),
    client_id: clientId,
  };
  return request<SessionDetail>(`/workouts/sessions/from-template/${templateId}`, {
    method: 'POST',
    body: JSON.stringify(body),
  });
}

export function createSessionFromSchedule(
  programId: number,
  weekId: number,
  entryId: number,
  input: CreateSessionFromScheduleInput,
): Promise<SessionDetail> {
  const clientId = assertRequiredKey(input.client_id, 'client_id');
  const body = {
    ...pickDefined(input, ['name', 'notes']),
    client_id: clientId,
  };
  return request<SessionDetail>(
    `/workouts/sessions/from-schedule/${programId}/weeks/${weekId}/schedule/${entryId}`,
    {
      method: 'POST',
      body: JSON.stringify(body),
    },
  );
}

export function addSessionExercise(
  sessionId: number,
  input: AddSessionExerciseInput,
): Promise<SessionExercise> {
  const operationKey = assertRequiredKey(input.operation_key, 'operation_key');
  const body = {
    ...pickDefined(input, ['exercise_id', 'name', 'sort_order', 'notes']),
    operation_key: operationKey,
  };
  return request<SessionExercise>(`/workouts/sessions/${sessionId}/exercises`, {
    method: 'POST',
    body: JSON.stringify(body),
  });
}

export function updateSessionExercise(
  sessionId: number,
  exerciseId: number,
  input: UpdateSessionExerciseInput,
): Promise<SessionExercise> {
  const body = pickDefined(input, ['exercise_id', 'name', 'sort_order', 'notes']);
  return request<SessionExercise>(`/workouts/sessions/${sessionId}/exercises/${exerciseId}`, {
    method: 'PATCH',
    body: JSON.stringify(body),
  });
}

export function reorderSessionExercises(
  sessionId: number,
  exerciseIds: number[],
): Promise<SessionDetail> {
  return request<SessionDetail>(`/workouts/sessions/${sessionId}/exercises/reorder`, {
    method: 'POST',
    body: JSON.stringify({ exercise_ids: exerciseIds }),
  });
}

export function deleteSessionExercise(sessionId: number, exerciseId: number): Promise<null> {
  return request<null>(`/workouts/sessions/${sessionId}/exercises/${exerciseId}`, {
    method: 'DELETE',
  });
}

export function addSessionSet(
  sessionId: number,
  exerciseId: number,
  input: AddSessionSetInput,
): Promise<SessionSet> {
  const operationKey = assertRequiredKey(input.operation_key, 'operation_key');
  const body = {
    ...pickDefined(input, [
      'set_number',
      'set_type',
      'target_reps_min',
      'target_reps_max',
      'target_weight',
      'target_rir',
      'target_rpe',
      'actual_reps',
      'actual_weight',
      'actual_rir',
      'actual_rpe',
      'rest_seconds',
      'notes',
    ]),
    operation_key: operationKey,
  };
  return request<SessionSet>(
    `/workouts/sessions/${sessionId}/exercises/${exerciseId}/sets`,
    {
      method: 'POST',
      body: JSON.stringify(body),
    },
  );
}

const ACTUAL_PATCH_FIELDS = [
  'actual_reps',
  'actual_weight',
  'actual_rir',
  'actual_rpe',
  'notes',
] as const;

export function patchSessionSetActual(
  sessionId: number,
  setId: number,
  input: PatchSessionSetActualInput,
): Promise<SessionSet> {
  const body = pickDefined(input, ACTUAL_PATCH_FIELDS);
  return request<SessionSet>(`/workouts/sessions/${sessionId}/sets/${setId}`, {
    method: 'PATCH',
    body: JSON.stringify(body),
  });
}

const COMPLETE_FIELDS = [
  'actual_reps',
  'actual_weight',
  'actual_rir',
  'actual_rpe',
] as const;

export function completeSessionSet(
  sessionId: number,
  setId: number,
  input?: CompleteSessionSetInput,
): Promise<SessionSet> {
  const body = input ? pickDefined(input, COMPLETE_FIELDS) : undefined;
  const hasBody = body !== undefined && Object.keys(body).length > 0;
  return request<SessionSet>(`/workouts/sessions/${sessionId}/sets/${setId}/complete`, {
    method: 'POST',
    ...(hasBody ? { body: JSON.stringify(body) } : {}),
  });
}

export function uncompleteSessionSet(
  sessionId: number,
  setId: number,
): Promise<SessionSet> {
  return request<SessionSet>(`/workouts/sessions/${sessionId}/sets/${setId}/uncomplete`, {
    method: 'POST',
  });
}

export function deleteSessionSet(sessionId: number, setId: number): Promise<null> {
  return request<null>(`/workouts/sessions/${sessionId}/sets/${setId}`, {
    method: 'DELETE',
  });
}

export function finishSession(sessionId: number): Promise<SessionDetail> {
  return request<SessionDetail>(`/workouts/sessions/${sessionId}/finish`, {
    method: 'POST',
  });
}

export function abandonSession(sessionId: number): Promise<SessionDetail> {
  return request<SessionDetail>(`/workouts/sessions/${sessionId}/abandon`, {
    method: 'POST',
  });
}

// Read-only catalog & planning endpoints verified against backend schemas
export function listPrograms(
  filters: ProgramListFilters = {},
  signal?: AbortSignal,
): Promise<ProgramList> {
  const query = buildQuery({
    status: filters.status,
    limit: filters.limit,
    offset: filters.offset,
  });
  return request<ProgramList>(`/workouts/programs${query}`, { signal });
}

export function getProgramDetail(programId: number, signal?: AbortSignal): Promise<ProgramDetail> {
  return request<ProgramDetail>(`/workouts/programs/${programId}`, { signal });
}

export function getProgramSchedule(
  programId: number,
  signal?: AbortSignal,
): Promise<ProgramSchedule> {
  return request<ProgramSchedule>(`/workouts/programs/${programId}/schedule`, { signal });
}

export function getScheduleEntryDetail(
  programId: number,
  weekId: number,
  entryId: number,
  signal?: AbortSignal,
): Promise<ScheduleEntryDetail> {
  return request<ScheduleEntryDetail>(
    `/workouts/programs/${programId}/weeks/${weekId}/schedule/${entryId}`,
    { signal },
  );
}

export function listTemplates(
  filters: TemplateListFilters = {},
  signal?: AbortSignal,
): Promise<TemplateList> {
  const query = buildQuery({
    limit: filters.limit,
    offset: filters.offset,
  });
  return request<TemplateList>(`/workouts/templates${query}`, { signal });
}

export function getTemplateDetail(
  templateId: number,
  signal?: AbortSignal,
): Promise<TemplateDetail> {
  return request<TemplateDetail>(`/workouts/templates/${templateId}`, { signal });
}

export function listExercises(
  filters: ExerciseListFilters = {},
  signal?: AbortSignal,
): Promise<ExerciseList> {
  const query = buildQuery({
    search: filters.search,
    muscle_group: filters.muscle_group,
    equipment: filters.equipment,
    scope: filters.scope,
    limit: filters.limit,
    offset: filters.offset,
  });
  return request<ExerciseList>(`/workouts/exercises${query}`, { signal });
}

export function getExerciseDetail(
  exerciseId: number,
  signal?: AbortSignal,
): Promise<Exercise> {
  return request<Exercise>(`/workouts/exercises/${exerciseId}`, { signal });
}

export function getExercisePreviousResults(
  exerciseId: number,
  signal?: AbortSignal,
): Promise<PreviousExerciseResult> {
  return request<PreviousExerciseResult>(`/workouts/exercises/${exerciseId}/previous`, {
    signal,
  });
}

export function getExerciseHistory(
  exerciseId: number,
  signal?: AbortSignal,
): Promise<ExerciseHistory> {
  return request<ExerciseHistory>(`/workouts/exercises/${exerciseId}/history`, {
    signal,
  });
}

export function listMuscleGroups(signal?: AbortSignal): Promise<MuscleGroup[]> {
  return request<MuscleGroup[]>('/workouts/muscle-groups', { signal });
}

// Exercise CRUD
export function createExercise(input: CreateExerciseInput): Promise<Exercise> {
  const body = pickDefined(input, [
    'name',
    'description',
    'equipment',
    'movement_type',
    'primary_muscle_groups',
    'secondary_muscle_groups',
  ]);
  return request<Exercise>('/workouts/exercises', {
    method: 'POST',
    body: JSON.stringify(body),
  });
}

export function updateExercise(exerciseId: number, input: UpdateExerciseInput): Promise<Exercise> {
  const body = pickDefined(input, [
    'name',
    'description',
    'equipment',
    'movement_type',
    'primary_muscle_groups',
    'secondary_muscle_groups',
  ]);
  return request<Exercise>(`/workouts/exercises/${exerciseId}`, {
    method: 'PATCH',
    body: JSON.stringify(body),
  });
}

export function deleteExercise(exerciseId: number): Promise<null> {
  return request<null>(`/workouts/exercises/${exerciseId}`, {
    method: 'DELETE',
  });
}

// Template CRUD
export function createTemplate(input: CreateTemplateInput): Promise<TemplateSummary> {
  const body = pickDefined(input, ['name', 'description']);
  return request<TemplateSummary>('/workouts/templates', {
    method: 'POST',
    body: JSON.stringify(body),
  });
}

export function updateTemplate(
  templateId: number,
  input: UpdateTemplateInput,
): Promise<TemplateSummary> {
  const body = pickDefined(input, ['name', 'description']);
  return request<TemplateSummary>(`/workouts/templates/${templateId}`, {
    method: 'PATCH',
    body: JSON.stringify(body),
  });
}

export function deleteTemplate(templateId: number): Promise<null> {
  return request<null>(`/workouts/templates/${templateId}`, {
    method: 'DELETE',
  });
}

export function addTemplateExercise(
  templateId: number,
  input: AddTemplateExerciseInput,
): Promise<TemplateExercise> {
  const body = pickDefined(input, ['exercise_id', 'sort_order', 'notes', 'rest_seconds']);
  return request<TemplateExercise>(`/workouts/templates/${templateId}/exercises`, {
    method: 'POST',
    body: JSON.stringify(body),
  });
}

export function updateTemplateExercise(
  templateId: number,
  exerciseRowId: number,
  input: UpdateTemplateExerciseInput,
): Promise<TemplateExercise> {
  const body = pickDefined(input, ['sort_order', 'notes', 'rest_seconds']);
  return request<TemplateExercise>(
    `/workouts/templates/${templateId}/exercises/${exerciseRowId}`,
    {
      method: 'PATCH',
      body: JSON.stringify(body),
    },
  );
}

export function deleteTemplateExercise(
  templateId: number,
  exerciseRowId: number,
): Promise<null> {
  return request<null>(`/workouts/templates/${templateId}/exercises/${exerciseRowId}`, {
    method: 'DELETE',
  });
}

export function addTemplateSet(
  templateId: number,
  exerciseRowId: number,
  input: AddTemplateSetInput,
): Promise<TemplateSet> {
  const body = pickDefined(input, [
    'set_number',
    'set_type',
    'target_reps_min',
    'target_reps_max',
    'target_weight',
    'target_rir',
    'target_rpe',
    'rest_seconds',
  ]);
  return request<TemplateSet>(
    `/workouts/templates/${templateId}/exercises/${exerciseRowId}/sets`,
    {
      method: 'POST',
      body: JSON.stringify(body),
    },
  );
}

export function updateTemplateSet(
  templateId: number,
  exerciseRowId: number,
  setId: number,
  input: UpdateTemplateSetInput,
): Promise<TemplateSet> {
  const body = pickDefined(input, [
    'set_number',
    'set_type',
    'target_reps_min',
    'target_reps_max',
    'target_weight',
    'target_rir',
    'target_rpe',
    'rest_seconds',
  ]);
  return request<TemplateSet>(
    `/workouts/templates/${templateId}/exercises/${exerciseRowId}/sets/${setId}`,
    {
      method: 'PATCH',
      body: JSON.stringify(body),
    },
  );
}

export function deleteTemplateSet(
  templateId: number,
  exerciseRowId: number,
  setId: number,
): Promise<null> {
  return request<null>(
    `/workouts/templates/${templateId}/exercises/${exerciseRowId}/sets/${setId}`,
    {
      method: 'DELETE',
    },
  );
}

// Program, Week & Schedule CRUD
export function createProgram(input: CreateProgramInput): Promise<ProgramSummary> {
  const body = pickDefined(input, ['name', 'description', 'goal', 'duration_weeks', 'start_date']);
  return request<ProgramSummary>('/workouts/programs', {
    method: 'POST',
    body: JSON.stringify(body),
  });
}

export function updateProgram(
  programId: number,
  input: UpdateProgramInput,
): Promise<ProgramSummary> {
  const body = pickDefined(input, ['name', 'description', 'goal', 'duration_weeks', 'start_date']);
  return request<ProgramSummary>(`/workouts/programs/${programId}`, {
    method: 'PATCH',
    body: JSON.stringify(body),
  });
}

export function deleteProgram(programId: number): Promise<null> {
  return request<null>(`/workouts/programs/${programId}`, {
    method: 'DELETE',
  });
}

export function activateProgram(programId: number): Promise<ProgramSummary> {
  return request<ProgramSummary>(`/workouts/programs/${programId}/activate`, {
    method: 'POST',
  });
}

export function archiveProgram(programId: number): Promise<ProgramSummary> {
  return request<ProgramSummary>(`/workouts/programs/${programId}/archive`, {
    method: 'POST',
  });
}

export function createProgramWeek(
  programId: number,
  input: CreateWeekInput,
): Promise<ProgramWeek> {
  const body = pickDefined(input, ['week_number', 'name', 'week_type', 'notes']);
  return request<ProgramWeek>(`/workouts/programs/${programId}/weeks`, {
    method: 'POST',
    body: JSON.stringify(body),
  });
}

export function updateProgramWeek(
  programId: number,
  weekId: number,
  input: UpdateWeekInput,
): Promise<ProgramWeek> {
  const body = pickDefined(input, ['week_number', 'name', 'week_type', 'notes']);
  return request<ProgramWeek>(`/workouts/programs/${programId}/weeks/${weekId}`, {
    method: 'PATCH',
    body: JSON.stringify(body),
  });
}

export function deleteProgramWeek(programId: number, weekId: number): Promise<null> {
  return request<null>(`/workouts/programs/${programId}/weeks/${weekId}`, {
    method: 'DELETE',
  });
}

export function copyProgramWeek(
  programId: number,
  weekId: number,
  input?: CopyWeekInput,
): Promise<ProgramWeek> {
  const body = input ? pickDefined(input, ['target_week_number']) : undefined;
  const hasBody = body !== undefined && Object.keys(body).length > 0;
  return request<ProgramWeek>(`/workouts/programs/${programId}/weeks/${weekId}/copy`, {
    method: 'POST',
    ...(hasBody ? { body: JSON.stringify(body) } : {}),
  });
}

export function saveWeekSchedule(
  programId: number,
  weekId: number,
  input: SaveScheduleInput,
): Promise<ProgramWeek> {
  return request<ProgramWeek>(`/workouts/programs/${programId}/weeks/${weekId}/schedule`, {
    method: 'PUT',
    body: JSON.stringify(input),
  });
}

export function updateScheduleEntry(
  programId: number,
  weekId: number,
  entryId: number,
  input: UpdateScheduleEntryInput,
): Promise<ScheduleEntryDetail> {
  const body = pickDefined(input, ['title', 'notes', 'sort_order']);
  return request<ScheduleEntryDetail>(
    `/workouts/programs/${programId}/weeks/${weekId}/schedule/${entryId}`,
    {
      method: 'PATCH',
      body: JSON.stringify(body),
    },
  );
}

export function addScheduleExercise(
  programId: number,
  weekId: number,
  entryId: number,
  input: AddScheduleExerciseInput,
): Promise<ScheduleExercise> {
  const body = pickDefined(input, ['exercise_id', 'name', 'sort_order', 'notes', 'rest_seconds']);
  return request<ScheduleExercise>(
    `/workouts/programs/${programId}/weeks/${weekId}/schedule/${entryId}/exercises`,
    {
      method: 'POST',
      body: JSON.stringify(body),
    },
  );
}

export function updateScheduleExercise(
  programId: number,
  weekId: number,
  entryId: number,
  exerciseRowId: number,
  input: UpdateScheduleExerciseInput,
): Promise<ScheduleExercise> {
  const body = pickDefined(input, ['name', 'sort_order', 'notes', 'rest_seconds']);
  return request<ScheduleExercise>(
    `/workouts/programs/${programId}/weeks/${weekId}/schedule/${entryId}/exercises/${exerciseRowId}`,
    {
      method: 'PATCH',
      body: JSON.stringify(body),
    },
  );
}

export function deleteScheduleExercise(
  programId: number,
  weekId: number,
  entryId: number,
  exerciseRowId: number,
): Promise<null> {
  return request<null>(
    `/workouts/programs/${programId}/weeks/${weekId}/schedule/${entryId}/exercises/${exerciseRowId}`,
    {
      method: 'DELETE',
    },
  );
}

export function addScheduleSet(
  programId: number,
  weekId: number,
  entryId: number,
  exerciseRowId: number,
  input: AddScheduleSetInput,
): Promise<ScheduleSet> {
  const body = pickDefined(input, [
    'set_number',
    'set_type',
    'target_reps_min',
    'target_reps_max',
    'target_weight',
    'target_rir',
    'target_rpe',
    'rest_seconds',
  ]);
  return request<ScheduleSet>(
    `/workouts/programs/${programId}/weeks/${weekId}/schedule/${entryId}/exercises/${exerciseRowId}/sets`,
    {
      method: 'POST',
      body: JSON.stringify(body),
    },
  );
}

export function updateScheduleSet(
  programId: number,
  weekId: number,
  entryId: number,
  exerciseRowId: number,
  setId: number,
  input: UpdateScheduleSetInput,
): Promise<ScheduleSet> {
  const body = pickDefined(input, [
    'set_number',
    'set_type',
    'target_reps_min',
    'target_reps_max',
    'target_weight',
    'target_rir',
    'target_rpe',
    'rest_seconds',
  ]);
  return request<ScheduleSet>(
    `/workouts/programs/${programId}/weeks/${weekId}/schedule/${entryId}/exercises/${exerciseRowId}/sets/${setId}`,
    {
      method: 'PATCH',
      body: JSON.stringify(body),
    },
  );
}

export function deleteScheduleSet(
  programId: number,
  weekId: number,
  entryId: number,
  exerciseRowId: number,
  setId: number,
): Promise<null> {
  return request<null>(
    `/workouts/programs/${programId}/weeks/${weekId}/schedule/${entryId}/exercises/${exerciseRowId}/sets/${setId}`,
    {
      method: 'DELETE',
    },
  );
}
