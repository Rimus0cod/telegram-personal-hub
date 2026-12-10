import '@testing-library/jest-dom/vitest';
import { StrictMode, type ReactNode } from 'react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { act, cleanup, fireEvent, render, renderHook, screen } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { I18nProvider } from '../../i18n-provider';
import ActiveSessionScreen from '../ActiveSessionScreen';
import { workoutKeys } from '../queryKeys';
import type { SessionDetail, SessionSet } from '../types';
import {
  gymQueueStorageKey,
  loadPersistedQueue,
  loadPersistedQueueDetailed,
  type StorageLike,
} from './autosaveQueue';
import {
  flushSessionBeforeFinish,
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
    created_at: '2026-12-09T10:00:00Z',
    updated_at: '2026-12-09T10:00:00Z',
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
    exercises: [
      {
        id: 10,
        source_exercise_id: 1,
        exercise_name: 'Жим лёжа',
        sort_order: 1,
        status: 'in_progress',
        notes: null,
        sets: [makeSet()],
      },
    ],
    ...overrides,
  };
}

function jsonResponse(data: unknown, status = 200, headers: Record<string, string> = {}) {
  return new Response(JSON.stringify(data), {
    status,
    headers: { 'Content-Type': 'application/json', ...headers },
  });
}

function setTelegramInitData(initData = 'signed-init-data') {
  (window as unknown as { Telegram?: unknown }).Telegram = {
    WebApp: {
      initData,
    },
  };
}

function deferred<T>() {
  let resolve!: (value: T) => void;
  let reject!: (reason?: unknown) => void;
  const promise = new Promise<T>((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

describe('Workout 1.0.3b.4.2c — N-01 Single controller ownership across disposal', () => {
  const originalFetch = globalThis.fetch;

  beforeEach(() => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date('2026-12-10T12:00:00.000Z'));
    setTelegramInitData();
    vi.spyOn(console, 'error').mockImplementation(() => undefined);
    resetGymSessionControllersForTests();
  });

  afterEach(() => {
    cleanup();
    resetGymSessionControllersForTests();
    globalThis.fetch = originalFetch;
    vi.restoreAllMocks();
    vi.useRealTimers();
  });

  it('N-01: PATCH N in-flight -> N+1 -> dispose -> recreate never runs parallel requests and never confirms N+1 with N', async () => {
    const queryClient = new QueryClient();
    const storage = createMemoryStorage();
    const session = makeSession();
    queryClient.setQueryData(workoutKeys.sessions.active(), session);

    const reqN = deferred<Response>();
    const reqN1 = deferred<Response>();
    let activePatchCalls = 0;
    let maxConcurrentPatchCalls = 0;
    const sentPayloads: Array<Record<string, unknown>> = [];

    globalThis.fetch = vi.fn(async (_url: string, init?: RequestInit) => {
      activePatchCalls += 1;
      maxConcurrentPatchCalls = Math.max(maxConcurrentPatchCalls, activePatchCalls);
      const body = init?.body ? (JSON.parse(String(init.body)) as Record<string, unknown>) : {};
      sentPayloads.push(body);
      try {
        if (sentPayloads.length === 1) return await reqN.promise;
        return await reqN1.promise;
      } finally {
        activePatchCalls -= 1;
      }
    }) as typeof fetch;

    const controllerA = getGymSessionController({ sessionId: 50, queryClient, storage, debounceMs: 100 });
    controllerA.syncServerSession(session);
    await act(async () => {
      await Promise.resolve();
      await Promise.resolve();
    });

    // Revision N starts in-flight immediately
    controllerA.updateSetFields(101, { actual_weight: 80 }, { immediate: true });
    expect(sentPayloads).toHaveLength(1);
    expect(sentPayloads[0].actual_weight).toBe(80);

    // Revision N+1 created while N is still in-flight
    controllerA.updateSetFields(101, { actual_weight: 85 });
    expect(loadPersistedQueue(50, storage)[0].fields.actual_weight).toBe(85);

    // Dispose A while PATCH N is still in-flight!
    controllerA.dispose({ clearStorage: false });
    expect(controllerA.isDisposed()).toBe(true);

    // Recreate controller B for the same sessionId
    const controllerB = getGymSessionController({ sessionId: 50, queryClient, storage, debounceMs: 100 });
    controllerB.syncServerSession(session);

    // Even if timers advance while N is in-flight, B MUST NOT start a parallel request for set 101
    await act(async () => {
      await vi.advanceTimersByTimeAsync(200);
    });
    expect(sentPayloads).toHaveLength(1);
    expect(maxConcurrentPatchCalls).toBe(1);
    expect(controllerB.getSnapshot().syncStatus).toBe('saving');

    // Now PATCH N resolves on the server
    await act(async () => {
      reqN.resolve(jsonResponse(makeSet({ actual_weight: 80 })));
      await Promise.resolve();
      await Promise.resolve();
    });

    // N+1 MUST NOT be marked confirmed by N; B must now send N+1 (85)
    expect(sentPayloads).toHaveLength(2);
    expect(sentPayloads[1].actual_weight).toBe(85);
    expect(maxConcurrentPatchCalls).toBe(1);
    expect(controllerB.getEffectiveSession(session).exercises[0].sets[0].actual_weight).toBe(85);

    // Complete N+1
    await act(async () => {
      reqN1.resolve(jsonResponse(makeSet({ actual_weight: 85 })));
      await Promise.resolve();
    });

    expect(controllerB.getSnapshot().syncStatus).toBe('saved');
    expect(controllerB.getSnapshot().conflicts).toHaveLength(0);
    expect(loadPersistedQueue(50, storage)).toHaveLength(0);
  });

  it('N-01: PATCH N in-flight -> dispose -> Finish waits for N and flushes N+1 without bypassing old in-flight request', async () => {
    const queryClient = new QueryClient();
    const storage = createMemoryStorage();
    const session = makeSession();
    queryClient.setQueryData(workoutKeys.sessions.active(), session);

    const reqN = deferred<Response>();
    const sentPayloads: Array<Record<string, unknown>> = [];

    globalThis.fetch = vi.fn(async (_url: string, init?: RequestInit) => {
      const body = init?.body ? (JSON.parse(String(init.body)) as Record<string, unknown>) : {};
      sentPayloads.push(body);
      if (sentPayloads.length === 1) {
        return reqN.promise;
      }
      return jsonResponse(makeSet({ actual_weight: body.actual_weight as number }));
    }) as typeof fetch;

    const controllerA = getGymSessionController({ sessionId: 50, queryClient, storage, debounceMs: 100 });
    controllerA.syncServerSession(session);
    await act(async () => {
      await Promise.resolve();
      await Promise.resolve();
    });
    controllerA.updateSetFields(101, { actual_weight: 80 }, { immediate: true });
    controllerA.updateSetFields(101, { actual_weight: 90 });

    // Dispose A while PATCH N is still in-flight
    controllerA.dispose({ clearStorage: false });

    // Start Finish right after dispose
    let finishResolved = false;
    const finishPromise = flushSessionBeforeFinish(50, queryClient, storage).then((res) => {
      finishResolved = true;
      return res;
    });

    await act(async () => {
      await Promise.resolve();
      await Promise.resolve();
    });

    // Finish MUST NOT bypass A's in-flight PATCH N or start a second concurrent PATCH!
    expect(finishResolved).toBe(false);
    expect(sentPayloads).toHaveLength(1);

    // Resolve A's PATCH N -> Finish then flushes N+1 (90) and succeeds
    await act(async () => {
      reqN.resolve(jsonResponse(makeSet({ actual_weight: 80 })));
      await Promise.resolve();
    });

    const result = await finishPromise;
    expect(result).toEqual({ ok: true });
    expect(sentPayloads).toHaveLength(2);
    expect(sentPayloads[1].actual_weight).toBe(90);
  });

  it('N-01: POST /complete in-flight -> dispose -> recreate waits for /complete and does not duplicate it', async () => {
    const queryClient = new QueryClient();
    const storage = createMemoryStorage();
    const session = makeSession();
    queryClient.setQueryData(workoutKeys.sessions.active(), session);

    const completeGate = deferred<Response>();
    const urls: string[] = [];

    globalThis.fetch = vi.fn(async (url: string) => {
      urls.push(url);
      return completeGate.promise;
    }) as typeof fetch;

    const controllerA = getGymSessionController({ sessionId: 50, queryClient, storage });
    controllerA.syncServerSession(session);
    await act(async () => {
      await Promise.resolve();
      await Promise.resolve();
    });
    controllerA.updateSetFields(101, { actual_reps: 8, actual_weight: 80 });
    expect(controllerA.toggleSetCompleted(101, true)).toBe(true);
    expect(urls).toHaveLength(1);
    expect(urls[0]).toContain('/sets/101/complete');

    controllerA.dispose({ clearStorage: false });

    const controllerB = getGymSessionController({ sessionId: 50, queryClient, storage });
    controllerB.syncServerSession(session);

    await act(async () => {
      await vi.advanceTimersByTimeAsync(1000);
    });
    // Still only 1 /complete call!
    expect(urls).toHaveLength(1);

    await act(async () => {
      completeGate.resolve(
        jsonResponse(
          makeSet({
            actual_reps: 8,
            actual_weight: 80,
            completed: true,
            completed_at: '2026-12-10T12:00:05Z',
          }),
        ),
      );
      await Promise.resolve();
      await Promise.resolve();
    });

    expect(urls).toHaveLength(1);
    expect(controllerB.getSnapshot().syncStatus).toBe('saved');
    expect(loadPersistedQueue(50, storage)).toHaveLength(0);
  });

  it('N-01: two consumers + React StrictMode mount/unmount/remount share single ownership without duplicate PATCHes', async () => {
    const queryClient = new QueryClient();
    const storage = createMemoryStorage();
    const session = makeSession();

    globalThis.fetch = vi.fn(async () =>
      jsonResponse(makeSet({ actual_weight: 77.5 })),
    ) as typeof fetch;

    const wrapper = ({ children }: { children: ReactNode }) => (
      <StrictMode>
        <QueryClientProvider client={queryClient}>{children}</QueryClientProvider>
      </StrictMode>
    );

    const hook1 = renderHook(
      () => useGymSessionController({ session, storage, debounceMs: 200 }),
      { wrapper },
    );
    const hook2 = renderHook(
      () => useGymSessionController({ session, storage, debounceMs: 200 }),
      { wrapper },
    );

    act(() => {
      hook1.result.current.updateSetFields(101, { actual_weight: 77.5 });
    });

    expect(hook2.result.current.effectiveSession.exercises[0].sets[0].actual_weight).toBe(77.5);

    await act(async () => {
      await vi.advanceTimersByTimeAsync(250);
    });

    expect(globalThis.fetch).toHaveBeenCalledTimes(1);
    expect(hook1.result.current.syncStatus).toBe('saved');
    expect(hook2.result.current.syncStatus).toBe('saved');
  });

  it('N-01: preserves N+1 data when in-flight PATCH N fails after dispose before recreate', async () => {
    const queryClient = new QueryClient();
    const storage = createMemoryStorage();
    const session = makeSession();

    const reqN = deferred<Response>();
    let callCount = 0;

    globalThis.fetch = vi.fn(async () => {
      callCount += 1;
      if (callCount === 1) return reqN.promise;
      return jsonResponse(makeSet({ actual_weight: 95 }));
    }) as typeof fetch;

    const controllerA = getGymSessionController({ sessionId: 50, queryClient, storage });
    controllerA.syncServerSession(session);
    await act(async () => {
      await Promise.resolve();
      await Promise.resolve();
    });
    controllerA.updateSetFields(101, { actual_weight: 80 }, { immediate: true });
    controllerA.updateSetFields(101, { actual_weight: 95 });
    controllerA.dispose({ clearStorage: false });

    // N fails with 500 while no controller is mounted
    await act(async () => {
      reqN.resolve(jsonResponse({ detail: 'Server error' }, 500));
      await Promise.resolve();
      await Promise.resolve();
    });

    // Persisted N+1 MUST still be intact in storage!
    const persisted = loadPersistedQueue(50, storage);
    expect(persisted).toHaveLength(1);
    expect(persisted[0].fields.actual_weight).toBe(95);

    // Recreate controller B -> recovers N+1 and syncs it
    const controllerB = getGymSessionController({ sessionId: 50, queryClient, storage });
    await act(async () => {
      controllerB.syncServerSession(session);
      await Promise.resolve();
    });

    expect(callCount).toBe(2);
    expect(controllerB.getSnapshot().syncStatus).toBe('saved');
    expect(loadPersistedQueue(50, storage)).toHaveLength(0);
  });
});

describe('Workout 1.0.3b.4.2c — N-02 Persistent Retry-After & N-03 Uncapped safe deadlines', () => {
  const originalFetch = globalThis.fetch;

  beforeEach(() => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date('2026-12-10T12:00:00.000Z'));
    setTelegramInitData();
    vi.spyOn(console, 'error').mockImplementation(() => undefined);
    resetGymSessionControllersForTests();
  });

  afterEach(() => {
    cleanup();
    resetGymSessionControllersForTests();
    globalThis.fetch = originalFetch;
    vi.restoreAllMocks();
    vi.useRealTimers();
  });

  it('N-02: persists 429 Retry-After=10s across dispose, recreation, and simulated page reload; zero requests before deadline', async () => {
    const queryClient = new QueryClient();
    const storage = createMemoryStorage();
    const session = makeSession();
    let calls = 0;

    globalThis.fetch = vi.fn(async () => {
      calls += 1;
      if (calls === 1) {
        return jsonResponse({ detail: 'Rate limit' }, 429, { 'Retry-After': '10' });
      }
      return jsonResponse(makeSet({ actual_weight: 82.5 }));
    }) as typeof fetch;

    const controller1 = getGymSessionController({ sessionId: 50, queryClient, storage });
    controller1.syncServerSession(session);
    controller1.updateSetFields(101, { actual_weight: 82.5 }, { immediate: true });

    await act(async () => {
      await Promise.resolve();
      await Promise.resolve();
    });
    expect(calls).toBe(1);
    expect(controller1.getSnapshot().isRateLimited).toBe(true);

    // Dispose during active pause -> deadline must remain in localStorage
    controller1.dispose({ clearStorage: false });
    const rawSaved = JSON.parse(storage.getItem(gymQueueStorageKey(50)) ?? '{}') as {
      version: number;
      rateLimitUntilMs?: number;
    };
    expect(rawSaved.version).toBe(2);
    expect(rawSaved.rateLimitUntilMs).toBe(Date.now() + 10_000);

    // Simulate full page reload by clearing all in-memory controllers/coordinators
    resetGymSessionControllersForTests();

    // Advance 9s (still 1s before deadline) and recreate controller from same localStorage
    await act(async () => {
      await vi.advanceTimersByTimeAsync(9_000);
    });
    const controller2 = getGymSessionController({ sessionId: 50, queryClient, storage });
    controller2.syncServerSession(session);

    // Even explicit retryAll() or Finish MUST NOT send any request before deadline!
    controller2.retryAll();
    const blockedFinish = await controller2.flushAll();
    expect(blockedFinish.ok).toBe(false);
    expect(blockedFinish.reason).toBe('rate_limited');
    expect(calls).toBe(1);

    // Advance past remaining 1s -> request fires automatically!
    await act(async () => {
      await vi.advanceTimersByTimeAsync(1_050);
    });
    expect(calls).toBe(2);
    expect(controller2.getSnapshot().syncStatus).toBe('saved');
    expect(storage.getItem(gymQueueStorageKey(50))).toBeNull();
  });

  it('N-02: multiple 429s preserve maximum absolute deadline and storage write failure keeps drafts & pause', async () => {
    const queryClient = new QueryClient();
    const storage = createMemoryStorage();
    const session = makeSession();

    globalThis.fetch = vi
      .fn()
      .mockResolvedValueOnce(jsonResponse({ detail: '429-1' }, 429, { 'Retry-After': '30' }))
      .mockResolvedValueOnce(jsonResponse({ detail: '429-2' }, 429, { 'Retry-After': '5' }))
      .mockResolvedValue(jsonResponse(makeSet({ actual_weight: 70 })));

    const idb = {
      isAvailable: () => true,
      read: async () => ({
        kind: 'absent' as const,
        available: true,
        found: false,
        corrupted: false,
        error: null,
        metadata: null,
      }),
      write: async () => ({ ok: true, available: true, error: null }),
      remove: async () => ({ ok: true, available: true, error: null }),
    };
    const controller = getGymSessionController({
      sessionId: 50,
      queryClient,
      storage,
      retryBackend: idb,
    });
    controller.syncServerSession(session);
    controller.updateSetFields(101, { actual_weight: 70 }, { immediate: true });
    await act(async () => {
      await Promise.resolve();
      await Promise.resolve();
    });
    const firstDeadline = controller.getSnapshot().pausedUntilMs!;
    expect(firstDeadline).toBe(Date.now() + 30_000);

    // Advance 30s -> retry hits a shorter 5s 429, then let's also test storage write failure
    const failingStorage: StorageLike = {
      getItem: (k) => storage.getItem(k),
      removeItem: (k) => storage.removeItem(k),
      setItem: () => {
        throw new Error('QuotaExceededError');
      },
    };
    controller.configure({ storage: failingStorage });

    await act(async () => {
      await vi.advanceTimersByTimeAsync(30_050);
    });
    // Draft is NOT lost, persistenceError is reported, and 5s pause is still enforced in memory
    expect(controller.getSnapshot().isPersisted).toBe(false);
    expect(controller.getSnapshot().persistenceError).toContain('QuotaExceededError');
    expect(controller.getSnapshot().pendingCount).toBe(1);
    expect(controller.getSnapshot().isRateLimited).toBe(true);

    // Still 2 calls before 5s elapses
    await act(async () => {
      await vi.advanceTimersByTimeAsync(4_000);
    });
    expect(globalThis.fetch).toHaveBeenCalledTimes(2);

    await act(async () => {
      await vi.advanceTimersByTimeAsync(1_100);
    });
    expect(globalThis.fetch).toHaveBeenCalledTimes(3);
    expect(controller.getSnapshot().syncStatus).toBe('saved');
  });

  it('N-02: backward-compatible v1 envelope, unknown v99 rejection without overwrite, and unknown field preservation', () => {
    const storage = createMemoryStorage();
    // v1 envelope with an extra unknown field
    storage.setItem(
      gymQueueStorageKey(50),
      JSON.stringify({
        version: 1,
        sessionId: 50,
        updatedAt: 123456,
        customFlag: 'keep-me',
        drafts: [
          {
            setId: 101,
            fields: {
              actual_weight: 60,
              actual_reps: 10,
              actual_rir: null,
              actual_rpe: null,
              notes: null,
            },
            desiredCompleted: false,
          },
        ],
      }),
    );

    const loadedV1 = loadPersistedQueueDetailed(50, storage);
    expect(loadedV1.corrupted).toBe(false);
    expect(loadedV1.drafts).toHaveLength(1);
    expect(loadedV1.extraFields).toEqual({ customFlag: 'keep-me' });

    // Unknown version 99 -> treated as corrupted and NOT overwritten by controller
    const rawV99 = JSON.stringify({ version: 99, sessionId: 50, drafts: [] });
    storage.setItem(gymQueueStorageKey(51), rawV99);
    const loadedV99 = loadPersistedQueueDetailed(51, storage);
    expect(loadedV99.corrupted).toBe(true);

    const queryClient = new QueryClient();
    const controller51 = getGymSessionController({ sessionId: 51, queryClient, storage });
    controller51.syncServerSession(makeSession({ id: 51 }));
    expect(storage.getItem(gymQueueStorageKey(51))).toBe(rawV99);
  });

  it('N-03: Retry-After 600s and HTTP-date > 5 min are NOT truncated to 300s', async () => {
    const queryClient = new QueryClient();
    const storage = createMemoryStorage();
    const session = makeSession();
    const futureDate = new Date(Date.now() + 600_000).toUTCString();

    let calls = 0;
    globalThis.fetch = vi.fn(async () => {
      calls += 1;
      if (calls === 1) {
        return jsonResponse({ detail: '429-600s' }, 429, { 'Retry-After': '600' });
      }
      if (calls === 2) {
        return jsonResponse({ detail: '429-http-date' }, 429, { 'Retry-After': futureDate });
      }
      return jsonResponse(makeSet({ actual_weight: 88 }));
    }) as typeof fetch;

    const idb = {
      isAvailable: () => true,
      read: async () => ({
        kind: 'absent' as const,
        available: true,
        found: false,
        corrupted: false,
        error: null,
        metadata: null,
      }),
      write: async () => ({ ok: true, available: true, error: null }),
      remove: async () => ({ ok: true, available: true, error: null }),
    };
    const controller = getGymSessionController({
      sessionId: 50,
      queryClient,
      storage,
      retryBackend: idb,
    });
    controller.syncServerSession(session);
    controller.updateSetFields(101, { actual_weight: 88 }, { immediate: true });

    await act(async () => {
      await Promise.resolve();
      await Promise.resolve();
    });
    expect(calls).toBe(1);

    // At 300s (old cap) and 599s -> MUST NOT retry!
    await act(async () => {
      await vi.advanceTimersByTimeAsync(599_000);
    });
    expect(calls).toBe(1);

    // At 600s -> fires 2nd call which gets HTTP-date (+600s from initial T0, so wait:
    // futureDate was fixed at T0 + 600s, let's test a fresh session for HTTP-date > 5 min!)
    await act(async () => {
      await vi.advanceTimersByTimeAsync(1_100);
    });
    expect(calls).toBe(2);

    // Now test HTTP-date 10 minutes ahead from current time
    resetGymSessionControllersForTests();
    storage.store.clear();
    const httpDate10Min = new Date(Date.now() + 600_000).toUTCString();
    let dateCalls = 0;
    globalThis.fetch = vi.fn(async () => {
      dateCalls += 1;
      if (dateCalls === 1) {
        return jsonResponse({ detail: '429-date' }, 429, { 'Retry-After': httpDate10Min });
      }
      return jsonResponse(makeSet({ actual_weight: 90 }));
    }) as typeof fetch;

    const cDate = getGymSessionController({ sessionId: 50, queryClient, storage });
    cDate.syncServerSession(session);
    cDate.updateSetFields(101, { actual_weight: 90 }, { immediate: true });
    await act(async () => {
      await Promise.resolve();
      await Promise.resolve();
    });
    expect(dateCalls).toBe(1);

    await act(async () => {
      await vi.advanceTimersByTimeAsync(590_000);
    });
    expect(dateCalls).toBe(1);

    await act(async () => {
      await vi.advanceTimersByTimeAsync(11_000);
    });
    expect(dateCalls).toBe(2);
  });

  it('N-03: invalid/negative headers never trigger immediate retry; very large 30-day delay does not overflow setTimeout; impossible timestamp fails closed', async () => {
    const queryClient = new QueryClient();
    const storage = createMemoryStorage();
    const session = makeSession();

    // 1. Negative / invalid header -> uses safe non-zero fallback (2000ms), NOT immediate retry
    let calls = 0;
    globalThis.fetch = vi.fn(async () => {
      calls += 1;
      if (calls === 1) {
        return jsonResponse({ detail: 'bad-header' }, 429, { 'Retry-After': '-5' });
      }
      return jsonResponse(makeSet({ actual_weight: 65 }));
    }) as typeof fetch;

    const c1 = getGymSessionController({ sessionId: 50, queryClient, storage });
    c1.syncServerSession(session);
    c1.updateSetFields(101, { actual_weight: 65 }, { immediate: true });
    await act(async () => {
      await Promise.resolve();
      await Promise.resolve();
    });
    expect(calls).toBe(1);
    await act(async () => {
      await vi.advanceTimersByTimeAsync(500);
    });
    expect(calls).toBe(1); // Not immediate!
    await act(async () => {
      await vi.advanceTimersByTimeAsync(1_600);
    });
    expect(calls).toBe(2);

    // 2. Very large safely representable value (30 days > 32-bit setTimeout max)
    resetGymSessionControllersForTests();
    storage.store.clear();
    let longCalls = 0;
    globalThis.fetch = vi.fn(async () => {
      longCalls += 1;
      return jsonResponse({ detail: 'long' }, 429, {
        'Retry-After': String(30 * 86_400),
      });
    }) as typeof fetch;

    const cLong = getGymSessionController({ sessionId: 50, queryClient, storage });
    cLong.syncServerSession(session);
    cLong.updateSetFields(101, { actual_weight: 66 }, { immediate: true });
    await act(async () => {
      await Promise.resolve();
      await Promise.resolve();
    });
    expect(longCalls).toBe(1);
    // Advance 1 day -> MUST NOT have fired early due to 32-bit setTimeout overflow!
    await act(async () => {
      await vi.advanceTimersByTimeAsync(86_400_000);
    });
    expect(longCalls).toBe(1);

    // 3. Impossible timestamp -> fail-closed with diagnosable error
    resetGymSessionControllersForTests();
    storage.store.clear();
    let overflowCalls = 0;
    globalThis.fetch = vi.fn(async () => {
      overflowCalls += 1;
      return jsonResponse({ detail: 'overflow' }, 429, {
        'Retry-After': '999999999999999999',
      });
    }) as typeof fetch;

    const cOverflow = getGymSessionController({
      sessionId: 51,
      queryClient,
      storage,
    });
    cOverflow.syncServerSession(makeSession({ id: 51 }));
    await act(async () => {
      await Promise.resolve();
      await Promise.resolve();
      await Promise.resolve();
    });
    cOverflow.updateSetFields(101, { actual_weight: 67 }, { immediate: true });
    await act(async () => {
      await Promise.resolve();
      await Promise.resolve();
    });
    expect(overflowCalls).toBe(1);
    expect(cOverflow.getSnapshot().syncStatus).toBe('error');
    expect(cOverflow.getSnapshot().isRateLimited).toBe(true);
    expect(cOverflow.getSnapshot().persistenceError).toContain('Retry-After');
    const flushBlocked = await cOverflow.flushAll();
    expect(flushBlocked.ok).toBe(false);
    expect(flushBlocked.reason).toBe('rate_limited');
  });

  it('Finish & Abandon regression: Abandon failure preserves localStorage until server confirmation', async () => {
    vi.useRealTimers();
    const queryClient = new QueryClient({
      defaultOptions: { queries: { retry: false } },
    });
    const session = makeSession({ id: 50 });
    queryClient.setQueryData(workoutKeys.sessions.active(), session);

    // Persist a draft in window.localStorage
    window.localStorage.clear();
    const controller = getGymSessionController({
      sessionId: 50,
      queryClient,
      storage: window.localStorage,
      debounceMs: 5000,
    });
    controller.syncServerSession(session);
    controller.updateSetFields(101, { actual_weight: 85 });
    expect(loadPersistedQueue(50, window.localStorage)).toHaveLength(1);

    let failAbandon = true;
    globalThis.fetch = vi.fn(async (url: string) => {
      if (url.endsWith('/abandon')) {
        if (failAbandon) return jsonResponse({ detail: 'Abandon failed' }, 500);
        return jsonResponse({ ...session, status: 'abandoned' });
      }
      if (url.endsWith('/sessions/active')) {
        return jsonResponse(session);
      }
      return jsonResponse(null);
    }) as typeof fetch;

    const onClosed = vi.fn();
    render(
      <I18nProvider initial="ru">
        <QueryClientProvider client={queryClient}>
          <ActiveSessionScreen session={session} onBack={() => undefined} onClosed={onClosed} />
        </QueryClientProvider>
      </I18nProvider>,
    );

    fireEvent.click(screen.getByRole('button', { name: /Отменить тренировку/i }));
    fireEvent.click(screen.getByRole('button', { name: /Подтвердить отмену/i }));

    await act(async () => {
      await new Promise((r) => setTimeout(r, 50));
    });

    // Abandon failed -> localStorage MUST NOT be cleared!
    expect(loadPersistedQueue(50, window.localStorage)).toHaveLength(1);
    expect(onClosed).not.toHaveBeenCalled();

    // Retry Abandon and succeed -> localStorage IS cleared!
    failAbandon = false;
    fireEvent.click(screen.getByRole('button', { name: /Повторить/i }));

    await act(async () => {
      await new Promise((r) => setTimeout(r, 50));
    });

    expect(loadPersistedQueue(50, window.localStorage)).toHaveLength(0);
    expect(onClosed).toHaveBeenCalledTimes(1);
  });
});
