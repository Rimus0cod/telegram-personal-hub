import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  abandonSession,
  addSessionExercise,
  addSessionSet,
  completeSessionSet,
  createFreeSession,
  createOperationKey,
  createSessionFromSchedule,
  createSessionFromTemplate,
  deleteSessionExercise,
  deleteSessionSet,
  finishSession,
  getActiveSession,
  getExerciseDetail,
  getExercisePreviousResults,
  getProgramDetail,
  getProgramSchedule,
  getScheduleEntryDetail,
  getSessionDetail,
  getSessionHistory,
  getSessionPreviousResults,
  getSessionsSummary,
  getTemplateDetail,
  listExercises,
  listMuscleGroups,
  listPrograms,
  listTemplates,
  patchSessionSetActual,
  uncompleteSessionSet,
  updateSession,
  updateSessionExercise,
} from './api';
import type { PatchSessionSetActualInput } from './types';

function mockJsonFetch(payload: unknown = { ok: true }, status = 200) {
  const fetchMock = vi.fn(async (_url: string, _init?: RequestInit) => {
    if (status === 204) {
      return new Response(null, { status: 204 });
    }
    return new Response(JSON.stringify(payload), {
      status,
      headers: { 'Content-Type': 'application/json' },
    });
  });
  globalThis.fetch = fetchMock as typeof fetch;
  return fetchMock;
}

describe('workout API wrappers', () => {
  const originalFetch = globalThis.fetch;

  beforeEach(() => {
    vi.restoreAllMocks();
  });

  afterEach(() => {
    globalThis.fetch = originalFetch;
  });

  it('generates distinct UUID operation keys', () => {
    const first = createOperationKey();
    const second = createOperationKey();
    expect(first).toMatch(/^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i);
    expect(first).not.toBe(second);
  });

  it('calls session read endpoints with expected query parameters', async () => {
    const fetchMock = mockJsonFetch(null);

    await getActiveSession();
    expect(fetchMock.mock.calls[0][0]).toBe('/api/v1/workouts/sessions/active');

    await getSessionsSummary();
    expect(fetchMock.mock.calls[1][0]).toBe('/api/v1/workouts/sessions/summary');

    await getSessionDetail(17);
    expect(fetchMock.mock.calls[2][0]).toBe('/api/v1/workouts/sessions/17');

    await getSessionPreviousResults(17);
    expect(fetchMock.mock.calls[3][0]).toBe('/api/v1/workouts/sessions/17/previous-results');

    await getExercisePreviousResults(88);
    expect(fetchMock.mock.calls[4][0]).toBe('/api/v1/workouts/exercises/88/previous');

    await getSessionHistory({
      status: 'completed',
      program_id: 3,
      date_from: '2026-12-01',
      limit: 20,
      offset: 40,
    });
    expect(fetchMock.mock.calls[5][0]).toBe(
      '/api/v1/workouts/sessions?status=completed&program_id=3&date_from=2026-12-01&limit=20&offset=40',
    );
  });

  it('calls session update, exercise update, and exercise delete endpoints', async () => {
    const fetchMock = mockJsonFetch({ id: 10 });

    await updateSession(10, { name: 'Updated', notes: null });
    expect(fetchMock.mock.calls[0][0]).toBe('/api/v1/workouts/sessions/10');
    expect(fetchMock.mock.calls[0][1]?.method).toBe('PATCH');
    expect(JSON.parse(String(fetchMock.mock.calls[0][1]?.body))).toEqual({
      name: 'Updated',
      notes: null,
    });

    await updateSessionExercise(10, 5, { sort_order: 2, notes: 'Pause' });
    expect(fetchMock.mock.calls[1][0]).toBe('/api/v1/workouts/sessions/10/exercises/5');
    expect(fetchMock.mock.calls[1][1]?.method).toBe('PATCH');
    expect(JSON.parse(String(fetchMock.mock.calls[1][1]?.body))).toEqual({
      sort_order: 2,
      notes: 'Pause',
    });

    const deleteMock = mockJsonFetch(null, 204);
    await expect(deleteSessionExercise(10, 5)).resolves.toBeNull();
    expect(deleteMock.mock.calls[0][0]).toBe('/api/v1/workouts/sessions/10/exercises/5');
    expect(deleteMock.mock.calls[0][1]?.method).toBe('DELETE');
  });

  it('requires client_id on session creation and preserves it across retries', async () => {
    const fetchMock = mockJsonFetch({ id: 1 });
    const clientId = createOperationKey();

    await createFreeSession({ client_id: clientId, name: 'Upper' });
    await createFreeSession({ client_id: clientId, name: 'Upper' });

    expect(fetchMock.mock.calls[0][0]).toBe('/api/v1/workouts/sessions');
    expect(JSON.parse(String(fetchMock.mock.calls[0][1]?.body))).toEqual({
      client_id: clientId,
      name: 'Upper',
    });
    expect(JSON.parse(String(fetchMock.mock.calls[1][1]?.body))).toEqual({
      client_id: clientId,
      name: 'Upper',
    });

    await createSessionFromTemplate(9, { client_id: clientId, program_id: 2 });
    expect(fetchMock.mock.calls[2][0]).toBe('/api/v1/workouts/sessions/from-template/9');

    await createSessionFromSchedule(2, 5, 11, { client_id: clientId });
    expect(fetchMock.mock.calls[3][0]).toBe(
      '/api/v1/workouts/sessions/from-schedule/2/weeks/5/schedule/11',
    );

    expect(() => createFreeSession({ client_id: '   ' })).toThrow(/client_id/);
  });

  it('requires operation_key when adding session exercises and sets', async () => {
    const fetchMock = mockJsonFetch({ id: 5 });
    const opKey = createOperationKey();

    await addSessionExercise(12, { operation_key: opKey, exercise_id: 34 });
    expect(fetchMock.mock.calls[0][0]).toBe('/api/v1/workouts/sessions/12/exercises');
    expect(JSON.parse(String(fetchMock.mock.calls[0][1]?.body))).toEqual({
      operation_key: opKey,
      exercise_id: 34,
    });

    await addSessionSet(12, 5, {
      operation_key: opKey,
      set_type: 'working',
      target_reps_min: 8,
      target_reps_max: 10,
    });
    expect(fetchMock.mock.calls[1][0]).toBe('/api/v1/workouts/sessions/12/exercises/5/sets');
    expect(JSON.parse(String(fetchMock.mock.calls[1][1]?.body))).toEqual({
      operation_key: opKey,
      set_type: 'working',
      target_reps_min: 8,
      target_reps_max: 10,
    });

    expect(() => addSessionExercise(12, { operation_key: '' })).toThrow(/operation_key/);
    expect(() => addSessionSet(12, 5, { operation_key: '' })).toThrow(/operation_key/);
  });

  it('sends only actual fields on patchSessionSetActual and never sends target fields', async () => {
    const fetchMock = mockJsonFetch({ id: 77 });
    const unsafePayload = {
      actual_weight: 82.5,
      actual_reps: 8,
      actual_rir: 2,
      actual_rpe: 8,
      notes: 'Clean',
      target_weight: 100,
      target_reps_min: 6,
      target_reps_max: 8,
      completed: true,
    } as unknown as PatchSessionSetActualInput;

    await patchSessionSetActual(12, 77, unsafePayload);

    expect(fetchMock.mock.calls[0][0]).toBe('/api/v1/workouts/sessions/12/sets/77');
    expect(fetchMock.mock.calls[0][1]?.method).toBe('PATCH');
    expect(JSON.parse(String(fetchMock.mock.calls[0][1]?.body))).toEqual({
      actual_weight: 82.5,
      actual_reps: 8,
      actual_rir: 2,
      actual_rpe: 8,
      notes: 'Clean',
    });
  });

  it('calls complete, uncomplete, delete set, finish, and abandon endpoints', async () => {
    const fetchMock = mockJsonFetch({ id: 1 });

    await completeSessionSet(10, 20, { actual_reps: 10 });
    expect(fetchMock.mock.calls[0][0]).toBe('/api/v1/workouts/sessions/10/sets/20/complete');
    expect(fetchMock.mock.calls[0][1]?.method).toBe('POST');

    await completeSessionSet(10, 20);
    expect(fetchMock.mock.calls[1][1]?.body).toBeUndefined();

    await uncompleteSessionSet(10, 20);
    expect(fetchMock.mock.calls[2][0]).toBe('/api/v1/workouts/sessions/10/sets/20/uncomplete');

    await finishSession(10);
    expect(fetchMock.mock.calls[3][0]).toBe('/api/v1/workouts/sessions/10/finish');

    await abandonSession(10);
    expect(fetchMock.mock.calls[4][0]).toBe('/api/v1/workouts/sessions/10/abandon');

    const deleteMock = mockJsonFetch(null, 204);
    await expect(deleteSessionSet(10, 20)).resolves.toBeNull();
    expect(deleteMock.mock.calls[0][0]).toBe('/api/v1/workouts/sessions/10/sets/20');
    expect(deleteMock.mock.calls[0][1]?.method).toBe('DELETE');
  });

  it('calls programs, schedule entry, templates, exercises, and muscle-groups endpoints', async () => {
    const fetchMock = mockJsonFetch({ items: [] });

    await listPrograms({ status: 'active', limit: 10 });
    expect(fetchMock.mock.calls[0][0]).toBe('/api/v1/workouts/programs?status=active&limit=10');

    await getProgramDetail(4);
    expect(fetchMock.mock.calls[1][0]).toBe('/api/v1/workouts/programs/4');

    await getProgramSchedule(4);
    expect(fetchMock.mock.calls[2][0]).toBe('/api/v1/workouts/programs/4/schedule');

    await getScheduleEntryDetail(4, 9, 15);
    expect(fetchMock.mock.calls[3][0]).toBe('/api/v1/workouts/programs/4/weeks/9/schedule/15');

    await listTemplates({ limit: 25, offset: 0 });
    expect(fetchMock.mock.calls[4][0]).toBe('/api/v1/workouts/templates?limit=25&offset=0');

    await getTemplateDetail(6);
    expect(fetchMock.mock.calls[5][0]).toBe('/api/v1/workouts/templates/6');

    await listExercises({
      search: 'press',
      muscle_group: 'chest',
      equipment: 'barbell',
      scope: 'system',
      limit: 20,
      offset: 20,
    });
    expect(fetchMock.mock.calls[6][0]).toBe(
      '/api/v1/workouts/exercises?search=press&muscle_group=chest&equipment=barbell&scope=system&limit=20&offset=20',
    );

    await getExerciseDetail(88);
    expect(fetchMock.mock.calls[7][0]).toBe('/api/v1/workouts/exercises/88');

    await listMuscleGroups();
    expect(fetchMock.mock.calls[8][0]).toBe('/api/v1/workouts/muscle-groups');
  });
});
