import type { ReactNode } from 'react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { act, renderHook } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { workoutKeys } from '../queryKeys';
import type { SessionDetail, SessionSet } from '../types';
import {
  gymQueueStorageKey,
  loadPersistedQueue,
  savePersistedQueue,
  type StorageLike,
} from './autosaveQueue';
import { resetGymSessionControllersForTests } from './gymSessionStore';
import { useGymSessionController } from './useGymSessionController';

function createMemoryStorage(): StorageLike & { store: Map<string, string> } {
  const store = new Map<string, string>();
  return {
    store,
    get length() {
      return store.size;
    },
    key(index: number) {
      return Array.from(store.keys())[index] ?? null;
    },
    getItem(key: string) {
      return store.has(key) ? (store.get(key) ?? null) : null;
    },
    setItem(key: string, value: string) {
      store.set(key, value);
    },
    removeItem(key: string) {
      store.delete(key);
    },
  };
}

function makeSet(overrides: Partial<SessionSet> = {}): SessionSet {
  return {
    id: 101,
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

function makeSession(overrides: Partial<SessionDetail> = {}): SessionDetail {
  return {
    id: 50,
    name: 'Жим и спина',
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
    exercises: [
      {
        id: 10,
        source_exercise_id: 1,
        exercise_name: 'Жим лёжа',
        sort_order: 1,
        notes: null,
        status: 'pending',
        sets: [makeSet()],
      },
    ],
    ...overrides,
  };
}

function jsonResponse(payload: unknown, status = 200, headers: Record<string, string> = {}) {
  return new Response(JSON.stringify(payload), {
    status,
    headers: { 'Content-Type': 'application/json', ...headers },
  });
}

function makeWrapper(queryClient: QueryClient) {
  return function Wrapper({ children }: { children: ReactNode }) {
    return <QueryClientProvider client={queryClient}>{children}</QueryClientProvider>;
  };
}

async function flushMicrotasks(rounds = 8) {
  for (let i = 0; i < rounds; i += 1) {
    await Promise.resolve();
  }
}

describe('useGymSessionController', () => {
  const originalFetch = globalThis.fetch;

  beforeEach(() => {
    resetGymSessionControllersForTests();
    vi.useFakeTimers();
  });

  afterEach(() => {
    resetGymSessionControllersForTests();
    vi.useRealTimers();
    globalThis.fetch = originalFetch;
    vi.restoreAllMocks();
  });

  it('debounces and coalesces rapid field edits into a single PATCH request', async () => {
    const queryClient = new QueryClient();
    const session = makeSession();
    queryClient.setQueryData(workoutKeys.sessions.active(), session);
    const storage = createMemoryStorage();

    const fetchMock = vi.fn(async (_url: string, init?: RequestInit) => {
      const body = JSON.parse(String(init?.body));
      return jsonResponse(makeSet({ ...body }));
    });
    globalThis.fetch = fetchMock as typeof fetch;

    const { result } = renderHook(
      () => useGymSessionController({ session, debounceMs: 700, storage }),
      { wrapper: makeWrapper(queryClient) },
    );
    await act(async () => {
      await flushMicrotasks();
    });

    act(() => {
      result.current.updateSetFields(101, { actual_weight: 80 });
    });
    act(() => {
      vi.advanceTimersByTime(300);
      result.current.updateSetFields(101, { actual_weight: 82.5 });
      result.current.updateSetFields(101, { actual_reps: 8 });
    });

    expect(fetchMock).not.toHaveBeenCalled();
    expect(result.current.syncStatus).toBe('saving');

    await act(async () => {
      vi.advanceTimersByTime(700);
      await flushMicrotasks();
    });

    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(fetchMock.mock.calls[0][0]).toBe('/api/v1/workouts/sessions/50/sets/101');
    expect(fetchMock.mock.calls[0][1]?.method).toBe('PATCH');
    expect(result.current.syncStatus).toBe('saved');
    expect(loadPersistedQueue(50, storage)).toEqual([]);
  });

  it('prevents a late PATCH response from overwriting newer user input (localRev > sentRev)', async () => {
    const queryClient = new QueryClient();
    const session = makeSession();
    queryClient.setQueryData(workoutKeys.sessions.active(), session);
    const storage = createMemoryStorage();

    let resolveFirst!: (res: Response) => void;
    let resolveSecond!: (res: Response) => void;
    let callIndex = 0;

    const fetchMock = vi.fn((_url: string, _init?: RequestInit) => {
      callIndex += 1;
      if (callIndex === 1) {
        return new Promise<Response>((resolve) => {
          resolveFirst = resolve;
        });
      }
      return new Promise<Response>((resolve) => {
        resolveSecond = resolve;
      });
    });
    globalThis.fetch = fetchMock as typeof fetch;

    const { result } = renderHook(
      () => useGymSessionController({ session, debounceMs: 500, storage }),
      { wrapper: makeWrapper(queryClient) },
    );
    await act(async () => {
      await flushMicrotasks();
    });

    act(() => {
      result.current.updateSetFields(101, { actual_weight: 80, actual_reps: 8 }, { immediate: true });
    });
    expect(fetchMock).toHaveBeenCalledTimes(1);

    act(() => {
      result.current.updateSetFields(101, { actual_reps: 9 }, { immediate: true });
    });
    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(result.current.effectiveSession.exercises[0].sets[0].actual_reps).toBe(9);

    await act(async () => {
      resolveFirst(jsonResponse(makeSet({ actual_weight: 80, actual_reps: 8 })));
      await flushMicrotasks();
    });

    expect(result.current.effectiveSession.exercises[0].sets[0].actual_reps).toBe(9);
    expect(fetchMock).toHaveBeenCalledTimes(2);
    expect(JSON.parse(String(fetchMock.mock.calls[1][1]?.body)).actual_reps).toBe(9);

    await act(async () => {
      resolveSecond(jsonResponse(makeSet({ actual_weight: 80, actual_reps: 9 })));
      await flushMicrotasks();
    });

    expect(result.current.syncStatus).toBe('saved');
    expect(result.current.effectiveSession.exercises[0].sets[0].actual_reps).toBe(9);
  });

  // -------------------------------------------------------------------------
  // F-01: Multi-session queue isolation (A -> B -> A, A -> B -> C -> A, unmount)
  // -------------------------------------------------------------------------
  it('F-01: preserves persisted draft of session A across A -> B -> C -> A switches without cross-contamination', async () => {
    const queryClient = new QueryClient();
    const storage = createMemoryStorage();
    const sessionA = makeSession({
      id: 100,
      exercises: [
        {
          id: 1,
          source_exercise_id: 1,
          exercise_name: 'Bench',
          sort_order: 1,
          notes: null,
          status: 'pending',
          sets: [makeSet({ id: 1001 })],
        },
      ],
    });
    const sessionB = makeSession({
      id: 200,
      exercises: [
        {
          id: 2,
          source_exercise_id: 2,
          exercise_name: 'Squat',
          sort_order: 1,
          notes: null,
          status: 'pending',
          sets: [makeSet({ id: 2001 })],
        },
      ],
    });
    const sessionC = makeSession({
      id: 300,
      exercises: [
        {
          id: 3,
          source_exercise_id: 3,
          exercise_name: 'Row',
          sort_order: 1,
          notes: null,
          status: 'pending',
          sets: [makeSet({ id: 3001 })],
        },
      ],
    });

    // Inject a corrupted entry for session C to verify it never wipes A or B
    storage.setItem(gymQueueStorageKey(300), '{not-valid-json');

    // Network offline while editing A and B
    globalThis.fetch = vi.fn(async () => {
      throw new TypeError('Offline');
    }) as typeof fetch;

    const hook = renderHook(
      ({ currentSession }) =>
        useGymSessionController({ session: currentSession, debounceMs: 500, storage }),
      { initialProps: { currentSession: sessionA }, wrapper: makeWrapper(queryClient) },
    );

    await act(async () => {
      hook.result.current.updateSetFields(1001, { actual_weight: 95, actual_reps: 5 }, { immediate: true });
      await flushMicrotasks();
    });
    expect(loadPersistedQueue(100, storage)).toHaveLength(1);

    // Switch A -> B: A's persisted queue MUST remain intact
    hook.rerender({ currentSession: sessionB });
    await act(async () => {
      await flushMicrotasks();
    });
    expect(loadPersistedQueue(100, storage)).toHaveLength(1);
    expect(hook.result.current.effectiveSession.exercises[0].sets[0].actual_weight).toBeNull();

    // Edit B offline too
    await act(async () => {
      hook.result.current.updateSetFields(2001, { actual_weight: 120 }, { immediate: true });
      await flushMicrotasks();
    });
    expect(loadPersistedQueue(100, storage)).toHaveLength(1);
    expect(loadPersistedQueue(200, storage)).toHaveLength(1);

    // Switch B -> C (with corrupted queue): neither A nor B is deleted
    hook.rerender({ currentSession: sessionC });
    await act(async () => {
      await flushMicrotasks();
    });
    expect(loadPersistedQueue(100, storage)).toHaveLength(1);
    expect(loadPersistedQueue(200, storage)).toHaveLength(1);

    // Simulate full app reload (reset in-memory registry) and return to A with network restored
    hook.unmount();
    resetGymSessionControllersForTests();

    const recoveryFetch = vi.fn(async (_url: string, init?: RequestInit) => {
      const body = JSON.parse(String(init?.body));
      return jsonResponse(makeSet({ id: 1001, ...body }));
    });
    globalThis.fetch = recoveryFetch as typeof fetch;

    const returnedA = renderHook(
      () => useGymSessionController({ session: sessionA, debounceMs: 500, storage }),
      { wrapper: makeWrapper(queryClient) },
    );

    await act(async () => {
      await flushMicrotasks();
    });

    // A recovered its exact draft (95 x 5), while B's persisted queue is STILL preserved!
    expect(recoveryFetch).toHaveBeenCalledTimes(1);
    expect(recoveryFetch.mock.calls[0][0]).toBe('/api/v1/workouts/sessions/100/sets/1001');
    expect(JSON.parse(String(recoveryFetch.mock.calls[0][1]?.body))).toMatchObject({
      actual_weight: 95,
      actual_reps: 5,
    });
    expect(returnedA.result.current.effectiveSession.exercises[0].sets[0].actual_weight).toBe(95);
    expect(loadPersistedQueue(200, storage)).toHaveLength(1);
  });

  it('F-01: unmounting hook during in-flight PATCH keeps session-scoped controller alive until confirmed', async () => {
    const queryClient = new QueryClient();
    const session = makeSession();
    queryClient.setQueryData(workoutKeys.sessions.active(), session);
    const storage = createMemoryStorage();

    let resolvePatch!: (res: Response) => void;
    globalThis.fetch = vi.fn(
      () =>
        new Promise<Response>((resolve) => {
          resolvePatch = resolve;
        }),
    ) as typeof fetch;

    const { result, unmount } = renderHook(
      () => useGymSessionController({ session, debounceMs: 500, storage }),
      { wrapper: makeWrapper(queryClient) },
    );
    await act(async () => {
      await flushMicrotasks();
    });

    act(() => {
      result.current.updateSetFields(101, { actual_weight: 77.5, actual_reps: 8 }, { immediate: true });
    });
    expect(loadPersistedQueue(50, storage)).toHaveLength(1);

    // Unmount UI while PATCH is still in-flight
    unmount();

    await act(async () => {
      resolvePatch(jsonResponse(makeSet({ actual_weight: 77.5, actual_reps: 8 })));
      await flushMicrotasks();
    });

    // Confirmed in cache and removed from localStorage only after server ACK
    expect(
      queryClient.getQueryData<SessionDetail>(workoutKeys.sessions.active())?.exercises[0].sets[0]
        .actual_weight,
    ).toBe(77.5);
    expect(loadPersistedQueue(50, storage)).toEqual([]);
  });

  // -------------------------------------------------------------------------
  // F-02: Late 422 must NOT drop or roll back newer revision N+1
  // -------------------------------------------------------------------------
  it('F-02: late 422 for revision N preserves newer revision N+1 (including multi-field edits) and sends N+1 for server validation', async () => {
    const queryClient = new QueryClient();
    const session = makeSession();
    const storage = createMemoryStorage();

    let resolveN!: (res: Response) => void;
    let resolveNPlus1!: (res: Response) => void;
    let call = 0;

    const fetchMock = vi.fn((_url: string, _init?: RequestInit) => {
      call += 1;
      if (call === 1) {
        return new Promise<Response>((resolve) => {
          resolveN = resolve;
        });
      }
      return new Promise<Response>((resolve) => {
        resolveNPlus1 = resolve;
      });
    });
    globalThis.fetch = fetchMock as typeof fetch;

    const { result } = renderHook(
      () => useGymSessionController({ session, debounceMs: 500, storage }),
      { wrapper: makeWrapper(queryClient) },
    );
    await act(async () => {
      await flushMicrotasks();
    });

    // Send revision N (invalid weight 1200)
    act(() => {
      result.current.updateSetFields(101, { actual_weight: 1200, actual_reps: 5 }, { immediate: true });
    });
    expect(fetchMock).toHaveBeenCalledTimes(1);

    // Before 422 arrives, user corrects multiple fields -> revision N+1
    act(() => {
      result.current.updateSetFields(
        101,
        { actual_weight: 100, actual_reps: 8, actual_rir: 2 },
        { immediate: true },
      );
    });

    // Late 422 arrives for revision N
    await act(async () => {
      resolveN(jsonResponse({ detail: 'actual_weight must be <= 1000' }, 422));
      await flushMicrotasks();
    });

    // N+1 MUST NOT be deleted or rolled back to null, MUST stay persisted, and MUST be sent for validation
    const setView = result.current.effectiveSession.exercises[0].sets[0];
    expect(setView.actual_weight).toBe(100);
    expect(setView.actual_reps).toBe(8);
    expect(setView.actual_rir).toBe(2);
    expect(loadPersistedQueue(50, storage)).toHaveLength(1);
    expect(fetchMock).toHaveBeenCalledTimes(2);
    expect(JSON.parse(String(fetchMock.mock.calls[1][1]?.body))).toMatchObject({
      actual_weight: 100,
      actual_reps: 8,
      actual_rir: 2,
    });

    // Server confirms N+1
    await act(async () => {
      resolveNPlus1(jsonResponse(makeSet({ actual_weight: 100, actual_reps: 8, actual_rir: 2 })));
      await flushMicrotasks();
    });

    expect(result.current.syncStatus).toBe('saved');
    expect(result.current.effectiveSession.exercises[0].sets[0].actual_weight).toBe(100);
    expect(loadPersistedQueue(50, storage)).toEqual([]);
  });

  it('F-02: 422 on unchanged revision N performs deterministic rollback and sets inline error', async () => {
    const queryClient = new QueryClient();
    const session = makeSession();
    const storage = createMemoryStorage();

    globalThis.fetch = vi.fn(async () =>
      jsonResponse(
        {
          detail: [
            {
              loc: ['body', 'actual_weight'],
              msg: 'Input should be less than or equal to 1000',
            },
          ],
        },
        422,
      ),
    ) as typeof fetch;

    const { result } = renderHook(
      () => useGymSessionController({ session, debounceMs: 500, storage }),
      { wrapper: makeWrapper(queryClient) },
    );

    await act(async () => {
      result.current.updateSetFields(101, { actual_weight: 1200 }, { immediate: true });
      await flushMicrotasks();
    });

    expect(result.current.effectiveSession.exercises[0].sets[0].actual_weight).toBeNull();
    expect(result.current.setErrors[101]).toContain('1000');
    expect(result.current.syncStatus).toBe('error');
    expect(loadPersistedQueue(50, storage)).toEqual([]);
  });

  // -------------------------------------------------------------------------
  // F-04: Session-level concurrency limiter + coordinated 429 & 5xx retry
  // -------------------------------------------------------------------------
  it('F-04: enforces session concurrency limit (2) and pauses entire session on 429 Retry-After', async () => {
    const queryClient = new QueryClient();
    const storage = createMemoryStorage();
    const session = makeSession({
      exercises: [
        {
          id: 10,
          source_exercise_id: 1,
          exercise_name: 'Bench',
          sort_order: 1,
          notes: null,
          status: 'pending',
          sets: [
            makeSet({ id: 101, set_number: 1 }),
            makeSet({ id: 102, set_number: 2 }),
            makeSet({ id: 103, set_number: 3 }),
            makeSet({ id: 104, set_number: 4 }),
          ],
        },
      ],
    });

    const pendingResolvers: Array<(res: Response) => void> = [];
    let rateLimitTriggered = false;
    const calledUrls: string[] = [];

    const fetchMock = vi.fn((url: string, init?: RequestInit) => {
      calledUrls.push(url);
      if (!rateLimitTriggered && pendingResolvers.length < 2) {
        return new Promise<Response>((resolve) => {
          pendingResolvers.push(resolve);
        });
      }
      const body = JSON.parse(String(init?.body));
      const setId = Number(url.split('/').pop());
      return Promise.resolve(jsonResponse(makeSet({ id: setId, ...body })));
    });
    globalThis.fetch = fetchMock as typeof fetch;

    const { result } = renderHook(
      () => useGymSessionController({ session, debounceMs: 500, maxConcurrent: 2, storage }),
      { wrapper: makeWrapper(queryClient) },
    );
    await act(async () => {
      await flushMicrotasks();
    });

    // Queue 4 distinct sets immediately
    act(() => {
      result.current.updateSetFields(101, { actual_weight: 60 }, { immediate: true });
      result.current.updateSetFields(102, { actual_weight: 70 }, { immediate: true });
      result.current.updateSetFields(103, { actual_weight: 80 }, { immediate: true });
      result.current.updateSetFields(104, { actual_weight: 90 }, { immediate: true });
    });

    // At most 2 requests in-flight concurrently (101 and 102); 103 and 104 wait in readyQueue
    expect(fetchMock).toHaveBeenCalledTimes(2);

    // Set 101 returns 429 with Retry-After: 4 -> pauses ENTIRE session (103/104 MUST NOT fire!)
    rateLimitTriggered = true;
    await act(async () => {
      pendingResolvers[0](jsonResponse({ detail: 'Too many requests' }, 429, { 'Retry-After': '4' }));
      pendingResolvers[1](jsonResponse(makeSet({ id: 102, actual_weight: 70 })));
      await flushMicrotasks();
    });

    expect(result.current.syncStatus).toBe('offline_queued');
    expect(result.current.isRateLimited).toBe(true);
    expect(fetchMock).toHaveBeenCalledTimes(2);

    // Before 4000ms elapses, no set retries
    await act(async () => {
      vi.advanceTimersByTime(3500);
      await flushMicrotasks();
    });
    expect(fetchMock).toHaveBeenCalledTimes(2);

    // After 4000ms elapses, coordinated session timer resumes and drains 101, 103, 104
    await act(async () => {
      vi.advanceTimersByTime(600);
      await flushMicrotasks();
    });

    expect(fetchMock).toHaveBeenCalledTimes(5); // 101, 102, then 103, 104, 101
    expect(result.current.syncStatus).toBe('saved');
    expect(result.current.isRateLimited).toBe(false);
  });

  it('F-04: coordinates 5xx backoff across multiple sets instead of spawning independent retry storms', async () => {
    const queryClient = new QueryClient();
    const storage = createMemoryStorage();
    const session = makeSession({
      exercises: [
        {
          id: 10,
          source_exercise_id: 1,
          exercise_name: 'Bench',
          sort_order: 1,
          notes: null,
          status: 'pending',
          sets: [
            makeSet({ id: 101, set_number: 1 }),
            makeSet({ id: 102, set_number: 2 }),
            makeSet({ id: 103, set_number: 3 }),
          ],
        },
      ],
    });

    let shouldFail = true;
    const fetchMock = vi.fn(async (url: string, init?: RequestInit) => {
      if (shouldFail) {
        return jsonResponse({ detail: 'Internal error' }, 500);
      }
      const body = JSON.parse(String(init?.body));
      const setId = Number(url.split('/').pop());
      return jsonResponse(makeSet({ id: setId, ...body }));
    });
    globalThis.fetch = fetchMock as typeof fetch;

    const { result } = renderHook(
      () => useGymSessionController({ session, debounceMs: 500, maxConcurrent: 2, storage }),
      { wrapper: makeWrapper(queryClient) },
    );
    await act(async () => {
      await flushMicrotasks();
    });

    await act(async () => {
      result.current.updateSetFields(101, { actual_weight: 60 }, { immediate: true });
      result.current.updateSetFields(102, { actual_weight: 70 }, { immediate: true });
      result.current.updateSetFields(103, { actual_weight: 80 }, { immediate: true });
      await flushMicrotasks();
    });

    // Only 2 initial attempts fired; 103 stayed queued behind session backoff
    expect(fetchMock).toHaveBeenCalledTimes(2);
    expect(result.current.syncStatus).toBe('offline_queued');

    // Recover server before backoff expires
    shouldFail = false;
    await act(async () => {
      vi.advanceTimersByTime(3100);
      await flushMicrotasks();
    });

    expect(result.current.syncStatus).toBe('saved');
    expect(loadPersistedQueue(50, storage)).toEqual([]);
  });

  // -------------------------------------------------------------------------
  // Section 5: Storage write failure, missing server setId, server conflict
  // -------------------------------------------------------------------------
  it('surfaces localStorage write failures without deleting in-memory drafts', async () => {
    const queryClient = new QueryClient();
    const session = makeSession();
    const failingStorage: StorageLike = {
      getItem: () => null,
      setItem: () => {
        throw new Error('QuotaExceededError');
      },
      removeItem: () => {},
    };

    const fetchMock = vi.fn(async (_url: string, init?: RequestInit) => {
      const body = JSON.parse(String(init?.body));
      return jsonResponse(makeSet({ ...body }));
    });
    globalThis.fetch = fetchMock as typeof fetch;

    const { result } = renderHook(
      () => useGymSessionController({ session, debounceMs: 700, storage: failingStorage }),
      { wrapper: makeWrapper(queryClient) },
    );

    act(() => {
      result.current.updateSetFields(101, { actual_weight: 85, actual_reps: 8 });
    });

    // In-memory draft is preserved, and controller honestly reports persistence failure
    expect(result.current.effectiveSession.exercises[0].sets[0].actual_weight).toBe(85);
    expect(result.current.isPersisted).toBe(false);
    expect(result.current.persistenceError).toContain('QuotaExceededError');

    // Autosave to server still succeeds
    await act(async () => {
      vi.advanceTimersByTime(700);
      await flushMicrotasks();
    });
    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(result.current.syncStatus).toBe('saved');
  });

  it('preserves draft for missing server setId and does not drop it when saving other sets', async () => {
    const queryClient = new QueryClient();
    const session = makeSession(); // only has set 101
    const storage = createMemoryStorage();

    // Pre-populate queue with set 999 (missing on server)
    savePersistedQueue(
      50,
      [
        {
          setId: 999,
          fields: {
            actual_weight: 55,
            actual_reps: 10,
            actual_rir: null,
            actual_rpe: null,
            notes: null,
          },
          desiredCompleted: true,
        },
      ],
      storage,
    );

    const fetchMock = vi.fn(async (_url: string, init?: RequestInit) => {
      const body = JSON.parse(String(init?.body));
      return jsonResponse(makeSet({ id: 101, ...body }));
    });
    globalThis.fetch = fetchMock as typeof fetch;

    const { result } = renderHook(
      () => useGymSessionController({ session, debounceMs: 500, storage }),
      { wrapper: makeWrapper(queryClient) },
    );

    await act(async () => {
      await flushMicrotasks();
    });

    // Set 999 is preserved as missing_on_server conflict (not auto-deleted, not sent to server)
    expect(fetchMock).not.toHaveBeenCalled();
    expect(result.current.conflicts).toHaveLength(1);
    expect(result.current.conflicts[0].setId).toBe(999);
    expect(result.current.conflicts[0].reason).toBe('missing_on_server');

    // Editing and saving set 101 MUST NOT wipe out persisted draft for set 999
    await act(async () => {
      result.current.updateSetFields(101, { actual_weight: 80 }, { immediate: true });
      await flushMicrotasks();
    });

    expect(fetchMock).toHaveBeenCalledTimes(1);
    const remaining = loadPersistedQueue(50, storage);
    expect(remaining.map((d) => d.setId)).toEqual([999]);
  });

  it('detects server divergence conflict (including null vs 0) without overwriting server', async () => {
    const queryClient = new QueryClient();
    const storage = createMemoryStorage();

    // User edited set 101 offline when server had actual_weight: null
    savePersistedQueue(
      50,
      [
        {
          setId: 101,
          fields: {
            actual_weight: 80,
            actual_reps: 8,
            actual_rir: null,
            actual_rpe: null,
            notes: null,
          },
          desiredCompleted: false,
          baseServerFields: {
            actual_weight: null,
            actual_reps: null,
            actual_rir: null,
            actual_rpe: null,
            notes: null,
          },
          baseServerCompleted: false,
        },
      ],
      storage,
    );

    // Meanwhile another device saved actual_weight: 0 (explicit 0 !== null!) on the server
    const divergedSession = makeSession({
      exercises: [
        {
          id: 10,
          source_exercise_id: 1,
          exercise_name: 'Жим лёжа',
          sort_order: 1,
          notes: null,
          status: 'pending',
          sets: [makeSet({ id: 101, actual_weight: 0, actual_reps: 10 })],
        },
      ],
    });

    const fetchMock = vi.fn();
    globalThis.fetch = fetchMock as typeof fetch;

    const { result } = renderHook(
      () => useGymSessionController({ session: divergedSession, debounceMs: 500, storage }),
      { wrapper: makeWrapper(queryClient) },
    );

    await act(async () => {
      await flushMicrotasks();
    });

    // Server was NOT overwritten; conflict is exposed for future conflict-resolution UI
    expect(fetchMock).not.toHaveBeenCalled();
    expect(result.current.syncStatus).toBe('conflict');
    expect(result.current.conflicts).toHaveLength(1);
    expect(result.current.conflicts[0]).toMatchObject({
      setId: 101,
      reason: 'server_diverged',
      localFields: { actual_weight: 80, actual_reps: 8 },
      baseServerFields: { actual_weight: null, actual_reps: null },
    });
    expect(result.current.conflicts[0].currentServerSet?.actual_weight).toBe(0);
    expect(loadPersistedQueue(50, storage)[0].status).toBe('conflict');
  });

  it('routes edits on an already-completed set strictly through PATCH (W103B40-002)', async () => {
    const queryClient = new QueryClient();
    const completedSet = makeSet({
      actual_weight: 80,
      actual_reps: 8,
      completed: true,
      completed_at: '2026-12-09T10:05:00Z',
    });
    const session = makeSession({
      completed_sets: 1,
      actual_volume: 640,
      exercises: [
        {
          id: 10,
          source_exercise_id: 1,
          exercise_name: 'Жим лёжа',
          sort_order: 1,
          notes: null,
          status: 'completed',
          sets: [completedSet],
        },
      ],
    });
    const storage = createMemoryStorage();

    const fetchMock = vi.fn(async (_url: string, init?: RequestInit) => {
      const body = JSON.parse(String(init?.body));
      return jsonResponse({ ...completedSet, ...body });
    });
    globalThis.fetch = fetchMock as typeof fetch;

    const { result } = renderHook(
      () => useGymSessionController({ session, debounceMs: 500, storage }),
      { wrapper: makeWrapper(queryClient) },
    );

    await act(async () => {
      result.current.updateSetFields(101, { actual_weight: 85 }, { immediate: true });
      await flushMicrotasks();
    });

    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(fetchMock.mock.calls[0][0]).toBe('/api/v1/workouts/sessions/50/sets/101');
    expect(fetchMock.mock.calls[0][1]?.method).toBe('PATCH');
  });
});
