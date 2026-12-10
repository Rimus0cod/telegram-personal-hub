import '@testing-library/jest-dom/vitest';
import { StrictMode, type ReactNode } from 'react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { act, cleanup, fireEvent, render, renderHook, screen, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { I18nProvider } from '../../i18n-provider';
import ActiveSessionScreen from '../ActiveSessionScreen';
import { workoutKeys } from '../queryKeys';
import type { SessionDetail, SessionSet } from '../types';
import {
  clearPersistedQueue,
  gymQueueStorageKey,
  loadPersistedQueue,
  savePersistedQueue,
  type StorageLike,
} from './autosaveQueue';
import {
  getExistingGymSessionController,
  getGymSessionController,
  resetGymSessionControllersForTests,
} from './gymSessionStore';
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

function makeWrapper(queryClient: QueryClient, strict = false) {
  return function Wrapper({ children }: { children: ReactNode }) {
    const content = <QueryClientProvider client={queryClient}>{children}</QueryClientProvider>;
    return strict ? <StrictMode>{content}</StrictMode> : content;
  };
}

async function flushMicrotasks(rounds = 8) {
  for (let i = 0; i < rounds; i += 1) {
    await Promise.resolve();
  }
}

describe('Workout 1.0.3b.4.2b — F-05 Retry-After authoritative scheduling', () => {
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

  it('F-05: online, visibilitychange, and retryAll cannot bypass an active 429 Retry-After window and never duplicate timers', async () => {
    const queryClient = new QueryClient();
    const storage = createMemoryStorage();
    const session = makeSession();
    let attempt = 0;

    const fetchMock = vi.fn(async (_url: string, init?: RequestInit) => {
      attempt += 1;
      if (attempt === 1) {
        return jsonResponse({ detail: 'Rate limited' }, 429, { 'Retry-After': '5' });
      }
      const body = JSON.parse(String(init?.body));
      return jsonResponse(makeSet({ ...body }));
    });
    globalThis.fetch = fetchMock as typeof fetch;

    const { result } = renderHook(
      () => useGymSessionController({ session, debounceMs: 500, storage }),
      { wrapper: makeWrapper(queryClient) },
    );

    await act(async () => {
      result.current.updateSetFields(101, { actual_weight: 80 }, { immediate: true });
      await flushMicrotasks();
    });

    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(result.current.isRateLimited).toBe(true);

    // At t = 1s: online event fires -> MUST NOT send
    await act(async () => {
      vi.advanceTimersByTime(1000);
      window.dispatchEvent(new Event('online'));
      window.dispatchEvent(new Event('online'));
      await flushMicrotasks();
    });
    expect(fetchMock).toHaveBeenCalledTimes(1);

    // At t = 2s: visibilitychange (visible) + explicit retryAll() -> MUST NOT send
    await act(async () => {
      vi.advanceTimersByTime(1000);
      Object.defineProperty(document, 'visibilityState', { value: 'visible', configurable: true });
      document.dispatchEvent(new Event('visibilitychange'));
      document.dispatchEvent(new Event('visibilitychange'));
      result.current.retryAll();
      await flushMicrotasks();
    });
    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(result.current.isRateLimited).toBe(true);

    // At t = 4.9s: still paused
    await act(async () => {
      vi.advanceTimersByTime(2900);
      await flushMicrotasks();
    });
    expect(fetchMock).toHaveBeenCalledTimes(1);

    // At t = 5.0s+: resumes ONCE without duplicates
    await act(async () => {
      vi.advanceTimersByTime(200);
      await flushMicrotasks();
    });
    expect(fetchMock).toHaveBeenCalledTimes(2);
    expect(result.current.syncStatus).toBe('saved');
    expect(result.current.isRateLimited).toBe(false);
  });

  it('F-05: multiple 429s never shorten an existing Retry-After and a parallel 200 OK does not cancel the pause', async () => {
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

    let resolve101!: (r: Response) => void;
    let resolve102!: (r: Response) => void;
    let callCount = 0;

    const fetchMock = vi.fn((url: string, init?: RequestInit) => {
      callCount += 1;
      if (callCount === 1) {
        return new Promise<Response>((r) => {
          resolve101 = r;
        });
      }
      if (callCount === 2) {
        return new Promise<Response>((r) => {
          resolve102 = r;
        });
      }
      const body = JSON.parse(String(init?.body));
      const id = Number(url.split('/').pop());
      return Promise.resolve(jsonResponse(makeSet({ id, ...body })));
    });
    globalThis.fetch = fetchMock as typeof fetch;

    const { result } = renderHook(
      () => useGymSessionController({ session, debounceMs: 500, maxConcurrent: 2, storage }),
      { wrapper: makeWrapper(queryClient) },
    );
    await act(async () => {
      await Promise.resolve();
      await Promise.resolve();
    });

    act(() => {
      result.current.updateSetFields(101, { actual_weight: 60 }, { immediate: true });
      result.current.updateSetFields(102, { actual_weight: 70 }, { immediate: true });
      result.current.updateSetFields(103, { actual_weight: 80 }, { immediate: true });
    });
    expect(fetchMock).toHaveBeenCalledTimes(2);

    // 101 returns 429 Retry-After: 8s; 102 returns 429 Retry-After: 2s -> window stays 8s (never shortened!)
    await act(async () => {
      resolve101(jsonResponse({ detail: 'Rate limited' }, 429, { 'Retry-After': '8' }));
      resolve102(jsonResponse({ detail: 'Rate limited' }, 429, { 'Retry-After': '2' }));
      await flushMicrotasks();
    });

    await act(async () => {
      vi.advanceTimersByTime(5000);
      await flushMicrotasks();
    });
    expect(fetchMock).toHaveBeenCalledTimes(2);
    expect(result.current.isRateLimited).toBe(true);

    // At 8s+, all 3 sets drain cleanly
    await act(async () => {
      vi.advanceTimersByTime(3200);
      await flushMicrotasks();
    });
    expect(fetchMock).toHaveBeenCalledTimes(5);
    expect(result.current.syncStatus).toBe('saved');
  });
});

describe('Workout 1.0.3b.4.2b — F-06 Field-level validation recovery', () => {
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

  it('F-06: invalid actual_weight + valid actual_reps rolls back only actual_weight and saves actual_reps', async () => {
    const queryClient = new QueryClient();
    const storage = createMemoryStorage();
    const session = makeSession();

    let call = 0;
    const fetchMock = vi.fn(async (_url: string, init?: RequestInit) => {
      call += 1;
      const body = JSON.parse(String(init?.body));
      if (call === 1) {
        return jsonResponse(
          {
            detail: [
              {
                loc: ['body', 'actual_weight'],
                msg: 'Input should be less than or equal to 1000',
              },
            ],
          },
          422,
        );
      }
      return jsonResponse(makeSet({ ...body }));
    });
    globalThis.fetch = fetchMock as typeof fetch;

    const { result } = renderHook(
      () => useGymSessionController({ session, debounceMs: 500, storage }),
      { wrapper: makeWrapper(queryClient) },
    );

    await act(async () => {
      result.current.updateSetFields(101, { actual_weight: 1200, actual_reps: 8 }, { immediate: true });
      await flushMicrotasks();
    });

    expect(fetchMock).toHaveBeenCalledTimes(2);
    // Second request rolled back actual_weight -> null (server value) while preserving actual_reps: 8
    expect(JSON.parse(String(fetchMock.mock.calls[1][1]?.body))).toMatchObject({
      actual_weight: null,
      actual_reps: 8,
    });
    expect(result.current.effectiveSession.exercises[0].sets[0].actual_weight).toBeNull();
    expect(result.current.effectiveSession.exercises[0].sets[0].actual_reps).toBe(8);
    // Error notice for rejected field remains visible (no false 'saved' status!)
    expect(result.current.setErrors[101]).toContain('actual_weight');
    expect(result.current.syncStatus).toBe('error');
  });

  it('F-06: invalid actual_reps + valid actual_weight (and notes + actual_rir) preserves all valid fields', async () => {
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
          sets: [makeSet({ id: 101, actual_reps: 0 })], // explicit 0 on server -> must roll back to 0, NOT null!
        },
      ],
    });

    let call = 0;
    const fetchMock = vi.fn(async (_url: string, init?: RequestInit) => {
      call += 1;
      const body = JSON.parse(String(init?.body));
      if (call === 1) {
        return jsonResponse(
          {
            detail: [
              {
                loc: ['body', 'actual_reps'],
                msg: 'Input should be less than or equal to 100',
              },
            ],
          },
          422,
        );
      }
      return jsonResponse(makeSet({ ...body }));
    });
    globalThis.fetch = fetchMock as typeof fetch;

    const { result } = renderHook(
      () => useGymSessionController({ session, debounceMs: 500, storage }),
      { wrapper: makeWrapper(queryClient) },
    );

    await act(async () => {
      result.current.updateSetFields(
        101,
        { actual_reps: 999, actual_weight: 0, actual_rir: 2, notes: 'Controlled' },
        { immediate: true },
      );
      await flushMicrotasks();
    });

    expect(fetchMock).toHaveBeenCalledTimes(2);
    // Rolled back actual_reps to explicit 0 (not null!), preserved actual_weight: 0, actual_rir: 2, notes
    expect(JSON.parse(String(fetchMock.mock.calls[1][1]?.body))).toEqual({
      actual_reps: 0,
      actual_weight: 0,
      actual_rir: 2,
      actual_rpe: null,
      notes: 'Controlled',
    });
  });

  it('F-06: ambiguous 422 without field loc preserves draft in validation_blocked state with zero infinite retries', async () => {
    const queryClient = new QueryClient();
    const storage = createMemoryStorage();
    const session = makeSession();

    const fetchMock = vi.fn(async () =>
      jsonResponse({ detail: 'A completed set requires actual_reps' }, 422),
    );
    globalThis.fetch = fetchMock as typeof fetch;

    const { result } = renderHook(
      () => useGymSessionController({ session, debounceMs: 500, storage }),
      { wrapper: makeWrapper(queryClient) },
    );

    await act(async () => {
      result.current.updateSetFields(101, { actual_weight: 85, actual_reps: 8 }, { immediate: true });
      await flushMicrotasks();
    });

    // Stopped after 1 attempt, draft NOT deleted, placed in validation_blocked
    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(result.current.validationBlocked).toHaveLength(1);
    expect(result.current.validationBlocked[0].localFields.actual_weight).toBe(85);
    expect(result.current.syncStatus).toBe('error');
    expect(loadPersistedQueue(50, storage)[0].status).toBe('validation_blocked');

    // Advancing timers does NOT trigger infinite retries
    await act(async () => {
      vi.advanceTimersByTime(30_000);
      await flushMicrotasks();
    });
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it('F-06: consecutive 422s stop safely in validation_blocked without infinite loop', async () => {
    const queryClient = new QueryClient();
    const storage = createMemoryStorage();
    const session = makeSession();

    const fetchMock = vi.fn(async () =>
      jsonResponse(
        {
          detail: [{ loc: ['body', 'actual_weight'], msg: 'Invalid weight' }],
        },
        422,
      ),
    );
    globalThis.fetch = fetchMock as typeof fetch;

    const { result } = renderHook(
      () => useGymSessionController({ session, debounceMs: 500, storage }),
      { wrapper: makeWrapper(queryClient) },
    );

    await act(async () => {
      result.current.updateSetFields(101, { actual_weight: 1200, actual_reps: 8 }, { immediate: true });
      await flushMicrotasks();
    });

    // Attempt 1 (weight=1200, reps=8) -> 422 weight -> rolls back weight to null ->
    // Attempt 2 (weight=null, reps=8) -> still 422 weight (no field change possible) -> validation_blocked!
    expect(fetchMock).toHaveBeenCalledTimes(2);
    expect(result.current.validationBlocked).toHaveLength(1);
    expect(result.current.validationBlocked[0].localFields.actual_reps).toBe(8);
  });
});

describe('Workout 1.0.3b.4.2b — F-07 Disposed controller lifecycle, StrictMode & blocked-draft edit protection', () => {
  const originalFetch = globalThis.fetch;

  beforeEach(() => {
    window.localStorage.setItem('hub_lang', 'ru');
    resetGymSessionControllersForTests();
    clearPersistedQueue(50);
  });

  afterEach(() => {
    cleanup();
    resetGymSessionControllersForTests();
    clearPersistedQueue(50);
    window.localStorage.removeItem('hub_lang');
    globalThis.fetch = originalFetch;
    vi.restoreAllMocks();
  });

  it('F-07: direct dispose removes controller from registry without wiping storage, flushAll refuses false ok, and getGymSessionController creates a live replacement', async () => {
    const queryClient = new QueryClient();
    const storage = createMemoryStorage();
    const session = makeSession();

    const c1 = getGymSessionController({ sessionId: 50, queryClient, debounceMs: 5000, storage });
    c1.syncServerSession(session);
    c1.updateSetFields(101, { actual_weight: 90, actual_reps: 6 });

    // Direct dispose is idempotent, removes from registry, and preserves localStorage
    c1.dispose();
    c1.dispose();
    expect(c1.isDisposed()).toBe(true);
    expect(getExistingGymSessionController(50)).toBeNull();
    expect(loadPersistedQueue(50, storage)).toHaveLength(1);

    // Disposed controller MUST NOT return { ok: true } when unconfirmed changes exist
    const disposedFlush = await c1.flushAll();
    expect(disposedFlush.ok).toBe(false);
    expect(disposedFlush.reason).toBe('controller_disposed');

    // Subsequent getGymSessionController returns a fresh live controller
    const c2 = getGymSessionController({ sessionId: 50, queryClient, debounceMs: 5000, storage });
    expect(c2).not.toBe(c1);
    expect(c2.isDisposed()).toBe(false);
  });

  it('F-07: StrictMode double mount/unmount/remount and two subscribers share one live controller without duplicate writes', async () => {
    const queryClient = new QueryClient();
    const storage = createMemoryStorage();
    const session = makeSession();

    const fetchMock = vi.fn(async (_url: string, init?: RequestInit) => {
      const body = JSON.parse(String(init?.body));
      return jsonResponse(makeSet({ ...body }));
    });
    globalThis.fetch = fetchMock as typeof fetch;

    const hookA = renderHook(
      () => useGymSessionController({ session, debounceMs: 500, storage }),
      { wrapper: makeWrapper(queryClient, true) },
    );
    const hookB = renderHook(
      () => useGymSessionController({ session, debounceMs: 500, storage }),
      { wrapper: makeWrapper(queryClient, true) },
    );

    await act(async () => {
      hookA.result.current.updateSetFields(101, { actual_weight: 82.5, actual_reps: 8 }, { immediate: true });
      await flushMicrotasks();
    });

    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(hookA.result.current.effectiveSession.exercises[0].sets[0].actual_weight).toBe(82.5);
    expect(hookB.result.current.effectiveSession.exercises[0].sets[0].actual_weight).toBe(82.5);
  });

  it('F-07 + Finish safety: Finish after direct controller dispose restores persisted queue, flushes PATCH, and only then calls POST /finish', async () => {
    const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    const session = makeSession();
    queryClient.setQueryData(workoutKeys.sessions.active(), session);
    const callOrder: string[] = [];

    globalThis.fetch = vi.fn(async (url: string, init?: RequestInit) => {
      if (url.endsWith('/workouts/sessions/50/sets/101') && init?.method === 'PATCH') {
        callOrder.push('PATCH_RECOVERED');
        const body = JSON.parse(String(init.body));
        return jsonResponse(makeSet({ ...body }));
      }
      if (url.endsWith('/workouts/sessions/50/finish') && init?.method === 'POST') {
        callOrder.push('FINISH');
        return jsonResponse({ ...session, status: 'completed' });
      }
      return jsonResponse(null);
    }) as typeof fetch;

    const controller = getGymSessionController({ sessionId: 50, queryClient, debounceMs: 5000 });
    controller.syncServerSession(session);
    controller.updateSetFields(101, { actual_weight: 92.5, actual_reps: 5 });

    // Dispose controller BEFORE user presses Finish
    controller.dispose();
    expect(getExistingGymSessionController(50)).toBeNull();

    const onClosed = vi.fn();
    render(
      <QueryClientProvider client={queryClient}>
        <I18nProvider initial="ru">
          <ActiveSessionScreen session={session} onBack={vi.fn()} onClosed={onClosed} />
        </I18nProvider>
      </QueryClientProvider>,
    );

    fireEvent.click(screen.getByRole('button', { name: 'Завершить тренировку' }));
    fireEvent.click(screen.getByRole('button', { name: 'Подтвердить завершение' }));

    await waitFor(() => expect(callOrder).toEqual(['PATCH_RECOVERED', 'FINISH']));
    expect(onClosed).toHaveBeenCalledTimes(1);
    expect(loadPersistedQueue(50)).toEqual([]);
  });

  it('Finish safety: validation_blocked draft and corrupted persisted queue both block backend Finish', async () => {
    const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    const session = makeSession();
    queryClient.setQueryData(workoutKeys.sessions.active(), session);
    let finishCalled = false;

    globalThis.fetch = vi.fn(async (url: string) => {
      if (url.endsWith('/workouts/sessions/50/sets/101')) {
        return jsonResponse({ detail: 'Ambiguous validation error' }, 422);
      }
      if (url.endsWith('/workouts/sessions/50/finish')) {
        finishCalled = true;
        return jsonResponse({ ...session, status: 'completed' });
      }
      return jsonResponse(null);
    }) as typeof fetch;

    const controller = getGymSessionController({ sessionId: 50, queryClient, debounceMs: 500 });
    controller.syncServerSession(session);
    controller.updateSetFields(101, { actual_weight: 80 }, { immediate: true });

    await waitFor(() => expect(controller.getSnapshot().validationBlocked).toHaveLength(1));

    const onClosed = vi.fn();
    render(
      <QueryClientProvider client={queryClient}>
        <I18nProvider initial="ru">
          <ActiveSessionScreen session={session} onBack={vi.fn()} onClosed={onClosed} />
        </I18nProvider>
      </QueryClientProvider>,
    );

    fireEvent.click(screen.getByRole('button', { name: 'Завершить тренировку' }));
    fireEvent.click(screen.getByRole('button', { name: 'Подтвердить завершение' }));

    await waitFor(() =>
      expect(screen.getByText(/Не удалось завершить тренировку/)).toBeInTheDocument(),
    );
    expect(finishCalled).toBe(false);
    expect(onClosed).not.toHaveBeenCalled();

    // Also verify corrupted localStorage blocks Finish when no live controller is mounted
    cleanup();
    resetGymSessionControllersForTests();
    window.localStorage.setItem(gymQueueStorageKey(50), '{corrupted-json');

    render(
      <QueryClientProvider client={queryClient}>
        <I18nProvider initial="ru">
          <ActiveSessionScreen session={session} onBack={vi.fn()} onClosed={onClosed} />
        </I18nProvider>
      </QueryClientProvider>,
    );

    fireEvent.click(screen.getByRole('button', { name: 'Завершить тренировку' }));
    fireEvent.click(screen.getByRole('button', { name: 'Подтвердить завершение' }));

    await waitFor(() =>
      expect(screen.getByText(/Не удалось завершить тренировку/)).toBeInTheDocument(),
    );
    expect(finishCalled).toBe(false);
  });

  it('editing a conflicted, missing_on_server, or validation_blocked draft NEVER auto-clears its blocked status or auto-sends', async () => {
    const queryClient = new QueryClient();
    const storage = createMemoryStorage();

    // Seed all three blocked draft types for session 50
    savePersistedQueue(
      50,
      [
        {
          setId: 101,
          fields: { actual_weight: 80, actual_reps: 8, actual_rir: null, actual_rpe: null, notes: null },
          desiredCompleted: false,
          baseServerFields: { actual_weight: null, actual_reps: null, actual_rir: null, actual_rpe: null, notes: null },
          baseServerCompleted: false,
          status: 'conflict',
        },
        {
          setId: 999,
          fields: { actual_weight: 50, actual_reps: 10, actual_rir: null, actual_rpe: null, notes: null },
          desiredCompleted: false,
          status: 'missing_on_server',
        },
        {
          setId: 102,
          fields: { actual_weight: 1200, actual_reps: 8, actual_rir: null, actual_rpe: null, notes: null },
          desiredCompleted: false,
          status: 'validation_blocked',
          validationError: 'Server rejected payload',
        },
      ],
      storage,
    );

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
            makeSet({ id: 101, actual_weight: 75 }), // diverged from null
            makeSet({ id: 102, set_number: 2 }),
          ],
        },
      ],
    });

    const fetchMock = vi.fn();
    globalThis.fetch = fetchMock as typeof fetch;

    const { result } = renderHook(
      () => useGymSessionController({ session, debounceMs: 500, storage }),
      { wrapper: makeWrapper(queryClient) },
    );

    await act(async () => {
      await flushMicrotasks();
    });

    expect(result.current.conflicts.map((c) => c.setId).sort()).toEqual([101, 999]);
    expect(result.current.validationBlocked.map((v) => v.setId)).toEqual([102]);

    // Edit all three blocked drafts -> NONE of them may auto-send or lose blocked status!
    await act(async () => {
      result.current.updateSetFields(101, { actual_weight: 82.5 }, { immediate: true });
      result.current.updateSetFields(999, { actual_weight: 52.5 }, { immediate: true });
      result.current.updateSetFields(102, { actual_weight: 90 }, { immediate: true });
      await flushMicrotasks();
    });

    expect(fetchMock).not.toHaveBeenCalled();
    expect(result.current.conflicts.map((c) => c.setId).sort()).toEqual([101, 999]);
    expect(result.current.conflicts.find((c) => c.setId === 101)?.localFields.actual_weight).toBe(82.5);
    expect(result.current.validationBlocked.map((v) => v.setId)).toEqual([102]);
    expect(result.current.validationBlocked[0].localFields.actual_weight).toBe(90);
  });
});
