import '@testing-library/jest-dom/vitest';
import { StrictMode, type ReactNode } from 'react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { act, cleanup, fireEvent, render, renderHook, screen } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { I18nProvider } from '../../i18n-provider';
import ActiveSessionScreen from '../ActiveSessionScreen';
import { workoutKeys } from '../queryKeys';
import type { SessionDetail, SessionSet } from '../types';
import { useActiveSessionControl } from '../useActiveSessionControl';
import {
  loadPersistedQueue,
  reconcileDraftSnapshots,
  type StorageLike,
} from './autosaveQueue';
import {
  abortSessionClose,
  beginSessionClose,
  confirmSessionClosed,
  flushSessionBeforeFinish,
  getGymSessionController,
  getSessionCleanupStateForTests,
  getSessionCoordinatorCountForTests,
  hasSessionCoordinatorForTests,
  markSessionCloseSubmitting,
  resetGymSessionControllersForTests,
  retrySessionCleanup,
} from './gymSessionStore';
import {
  setDefaultRetryMetadataBackendForTests,
  type PersistedDraftsRecord,
  type PersistedRetryMetadata,
  type RetryMetadataBackend,
} from './retryMetadataStore';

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

function createMemoryRetryBackend(options?: {
  failWrite?: boolean;
  failRead?: boolean;
  corruptRecord?: boolean;
  unknownVersion?: boolean;
  invalidTimestamp?: boolean;
  deferWrite?: () => Promise<void>;
}): RetryMetadataBackend & {
  records: Map<number, PersistedRetryMetadata>;
  removeCalls: number;
} {
  const records = new Map<number, PersistedRetryMetadata>();
  const backend: RetryMetadataBackend & {
    records: Map<number, PersistedRetryMetadata>;
    removeCalls: number;
  } = {
    records,
    removeCalls: 0,
    isAvailable: () => true,
    async read(sessionId: number) {
      if (options?.failRead) {
        return {
          kind: 'transient_read_error',
          available: true,
          found: false,
          corrupted: true,
          error: 'IndexedDB read failed',
          metadata: null,
        };
      }
      if (options?.unknownVersion) {
        return {
          kind: 'unknown_version',
          available: true,
          found: true,
          corrupted: true,
          error: 'Unsupported IndexedDB metadata version',
          metadata: null,
        };
      }
      if (options?.invalidTimestamp) {
        return {
          kind: 'invalid_timestamp',
          available: true,
          found: true,
          corrupted: true,
          error: 'Invalid Retry-After timestamp in IndexedDB',
          metadata: null,
        };
      }
      if (options?.corruptRecord) {
        return {
          kind: 'corrupted_record',
          available: true,
          found: true,
          corrupted: true,
          error: 'Corrupted IndexedDB record',
          metadata: null,
        };
      }
      const rec = records.get(sessionId) ?? null;
      return {
        kind: rec !== null ? 'valid_deadline' : 'absent',
        available: true,
        found: rec !== null,
        corrupted: false,
        error: null,
        metadata: rec ? { ...rec } : null,
      };
    },
    async write(sessionId: number, record: PersistedRetryMetadata) {
      if (options?.deferWrite) {
        await options.deferWrite();
      }
      if (options?.failWrite) {
        return { ok: false, available: true, error: 'IndexedDB write failed' };
      }
      records.set(sessionId, { ...record });
      return { ok: true, available: true, error: null };
    },
    async remove(sessionId: number) {
      if (options?.deferWrite) {
        await options.deferWrite();
      }
      backend.removeCalls += 1;
      records.delete(sessionId);
      return { ok: true, available: true, error: null };
    },
  };
  return backend;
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

describe('Workout 1.0.3b.4.2d — A-01 Atomic Finish & Abandon lifecycle', () => {
  const originalFetch = globalThis.fetch;

  beforeEach(() => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date('2026-12-10T12:00:00.000Z'));
    setTelegramInitData();
    vi.spyOn(console, 'error').mockImplementation(() => undefined);
    window.localStorage.clear();
    resetGymSessionControllersForTests();
  });

  afterEach(() => {
    cleanup();
    resetGymSessionControllersForTests();
    globalThis.fetch = originalFetch;
    vi.restoreAllMocks();
    vi.useRealTimers();
  });

  it('A-01: Finish freezes mutations synchronously, blocks edits during flush & POST /finish, and recovers to active on failure', async () => {
    const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    const session = makeSession({ id: 50 });
    queryClient.setQueryData(workoutKeys.sessions.active(), session);

    const patchGate = deferred<Response>();
    const finishGate = deferred<Response>();
    const urls: string[] = [];
    let failFinish = true;

    globalThis.fetch = vi.fn(async (url: string) => {
      urls.push(url);
      if (url.includes('/sets/101')) {
        return patchGate.promise;
      }
      if (url.endsWith('/finish')) {
        if (failFinish) {
          return finishGate.promise;
        }
        return jsonResponse({ ...session, status: 'completed' });
      }
      if (url.endsWith('/sessions/active')) {
        return jsonResponse(session);
      }
      return jsonResponse(null);
    }) as typeof fetch;

    const controller = getGymSessionController({
      sessionId: 50,
      queryClient,
      storage: window.localStorage,
      debounceMs: 500,
    });
    controller.syncServerSession(session);
    await act(async () => {
      await Promise.resolve();
      await Promise.resolve();
    });
    controller.updateSetFields(101, { actual_weight: 80 });

    const wrapper = ({ children }: { children: ReactNode }) => (
      <I18nProvider initial="ru">
        <QueryClientProvider client={queryClient}>{children}</QueryClientProvider>
      </I18nProvider>
    );
    const onClosed = vi.fn();
    const { result } = renderHook(
      () => useActiveSessionControl({ activeSessionId: 50, onClosed }),
      { wrapper },
    );

    // Start Finish -> synchronous transition to closing_flushing before first await!
    let finishPromise!: Promise<SessionDetail | null>;
    act(() => {
      finishPromise = result.current.finish(50);
    });

    expect(controller.getSnapshot().isClosing).toBe(true);
    expect(controller.getSnapshot().lifecycleState).toBe('closing_flushing');

    // Attempt to mutate during flush -> MUST be blocked!
    act(() => {
      controller.updateSetFields(101, { actual_weight: 999 }, { immediate: true });
      controller.toggleSetCompleted(101, true);
    });
    expect(controller.getEffectiveSession(session).exercises[0].sets[0].actual_weight).toBe(80);
    expect(urls.filter((u) => u.includes('/sets/101'))).toHaveLength(1);

    // Complete flush PATCH -> transitions to closing_submitting and sends POST /finish
    await act(async () => {
      patchGate.resolve(jsonResponse(makeSet({ actual_weight: 80 })));
      await Promise.resolve();
      await Promise.resolve();
    });

    expect(controller.getSnapshot().lifecycleState).toBe('closing_submitting');
    expect(urls.some((u) => u.endsWith('/finish'))).toBe(true);

    // Attempt to mutate while POST /finish is in-flight -> MUST be blocked!
    act(() => {
      controller.updateSetFields(101, { actual_weight: 105 }, { immediate: true });
    });
    expect(urls.filter((u) => u.includes('/sets/101'))).toHaveLength(1);

    // Fail POST /finish (500) -> GET /active confirms session still active -> recovers to active!
    await act(async () => {
      finishGate.resolve(jsonResponse({ detail: 'Server error' }, 500));
      await finishPromise;
    });

    expect(onClosed).not.toHaveBeenCalled();
    expect(controller.getSnapshot().isClosing).toBe(false);
    expect(controller.getSnapshot().lifecycleState).toBe('active');

    // Now edits work again, and subsequent Finish succeeds
    failFinish = false;
    act(() => {
      controller.updateSetFields(101, { actual_weight: 85 });
    });
    expect(controller.getEffectiveSession(session).exercises[0].sets[0].actual_weight).toBe(85);
  });

  it('A-01: Abandon waits for in-flight PATCH, does NOT flush debounced drafts, preserves drafts on error, clears on success', async () => {
    const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    const session = makeSession({
      id: 50,
      exercises: [
        {
          id: 10,
          source_exercise_id: 1,
          exercise_name: 'Жим лёжа',
          sort_order: 1,
          status: 'in_progress',
          notes: null,
          sets: [makeSet({ id: 101 }), makeSet({ id: 102, set_number: 2 })],
        },
      ],
    });
    queryClient.setQueryData(workoutKeys.sessions.active(), session);

    const inFlightPatch = deferred<Response>();
    const urls: string[] = [];
    let failAbandon = true;

    globalThis.fetch = vi.fn(async (url: string) => {
      urls.push(url);
      if (url.includes('/sets/101')) {
        return inFlightPatch.promise;
      }
      if (url.endsWith('/abandon')) {
        if (failAbandon) return jsonResponse({ detail: 'Abandon failed' }, 500);
        return jsonResponse({ ...session, status: 'abandoned' });
      }
      if (url.endsWith('/sessions/active')) {
        return jsonResponse(session);
      }
      return jsonResponse(null);
    }) as typeof fetch;

    const controller = getGymSessionController({
      sessionId: 50,
      queryClient,
      storage: window.localStorage,
      debounceMs: 500,
    });
    controller.syncServerSession(session);
    await act(async () => {
      await Promise.resolve();
      await Promise.resolve();
    });
    // Set 101 is in-flight; Set 102 is debounced (not sent yet)
    controller.updateSetFields(101, { actual_weight: 80 }, { immediate: true });
    controller.updateSetFields(102, { actual_weight: 90 });
    expect(urls).toHaveLength(1);

    const wrapper = ({ children }: { children: ReactNode }) => (
      <I18nProvider initial="ru">
        <QueryClientProvider client={queryClient}>{children}</QueryClientProvider>
      </I18nProvider>
    );
    const onClosed = vi.fn();
    const { result } = renderHook(
      () => useActiveSessionControl({ activeSessionId: 50, onClosed }),
      { wrapper },
    );

    let abandonPromise!: Promise<SessionDetail | null>;
    act(() => {
      abandonPromise = result.current.abandon(50);
    });

    // Abandon MUST wait for in-flight PATCH 101, and MUST NOT flush debounced Set 102
    expect(urls.some((u) => u.endsWith('/abandon'))).toBe(false);
    expect(urls.some((u) => u.includes('/sets/102'))).toBe(false);

    // Resolve in-flight PATCH 101 -> Abandon is sent (still no PATCH for Set 102)
    await act(async () => {
      inFlightPatch.resolve(jsonResponse(makeSet({ id: 101, actual_weight: 80 })));
      await abandonPromise;
    });

    expect(urls.some((u) => u.endsWith('/abandon'))).toBe(true);
    expect(urls.some((u) => u.includes('/sets/102'))).toBe(false);
    // Abandon failed -> Set 102 draft preserved in localStorage and controller back in active
    expect(loadPersistedQueue(50, window.localStorage)).toHaveLength(1);
    expect(controller.getSnapshot().lifecycleState).toBe('active');

    // Retry Abandon and succeed -> cleared!
    failAbandon = false;
    await act(async () => {
      await result.current.abandon(50);
    });
    expect(loadPersistedQueue(50, window.localStorage)).toHaveLength(0);
    expect(onClosed).toHaveBeenCalledTimes(1);
  });

  it('A-01: beginSessionClose is idempotent and prevents concurrent Finish/Abandon for same sessionId', () => {
    expect(beginSessionClose(50, 'finish')).toBe(true);
    expect(beginSessionClose(50, 'finish')).toBe(false);
    expect(beginSessionClose(50, 'abandon')).toBe(false);
  });
});

describe('Workout 1.0.3b.4.2d — A-02 IndexedDB Retry Metadata & Fail-Closed Storage', () => {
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

  it('A-02: survives localStorage QuotaExceededError via IndexedDB across reload with 0 requests before deadline', async () => {
    const queryClient = new QueryClient();
    const session = makeSession({ id: 50 });
    const idb = createMemoryRetryBackend();
    const quotaStorage: StorageLike = {
      getItem: () => null,
      removeItem: () => undefined,
      setItem: () => {
        throw new Error('QuotaExceededError');
      },
    };

    let calls = 0;
    globalThis.fetch = vi.fn(async () => {
      calls += 1;
      if (calls === 1) {
        return jsonResponse({ detail: 'Rate limit' }, 429, { 'Retry-After': '15' });
      }
      return jsonResponse(makeSet({ actual_weight: 80 }));
    }) as typeof fetch;

    const c1 = getGymSessionController({
      sessionId: 50,
      queryClient,
      storage: quotaStorage,
      retryBackend: idb,
    });
    c1.syncServerSession(session);
    await act(async () => {
      await Promise.resolve();
      await Promise.resolve();
    });

    c1.updateSetFields(101, { actual_weight: 80 }, { immediate: true });
    await act(async () => {
      await Promise.resolve();
      await Promise.resolve();
      await Promise.resolve();
    });
    expect(calls).toBe(1);
    expect(idb.records.get(50)?.rateLimitUntilMs).toBe(Date.now() + 15_000);

    // Simulate full reload: wipe in-memory controllers/coordinators, keep same IndexedDB!
    resetGymSessionControllersForTests();

    const workingStorage = createMemoryStorage();
    const c2 = getGymSessionController({
      sessionId: 50,
      queryClient,
      storage: workingStorage,
      retryBackend: idb,
    });
    c2.syncServerSession(session);
    c2.updateSetFields(101, { actual_weight: 80 }, { immediate: true });

    // Before 15s: 0 additional calls even after IndexedDB hydration!
    await act(async () => {
      await vi.advanceTimersByTimeAsync(14_000);
    });
    expect(calls).toBe(1);
    expect(c2.getSnapshot().isRateLimited).toBe(true);

    // Finish is also blocked by IndexedDB deadline
    const flushBlocked = await flushSessionBeforeFinish(50, queryClient, workingStorage, idb);
    expect(flushBlocked.ok).toBe(false);
    expect(flushBlocked.reason).toBe('rate_limited');

    // After 15s -> request fires automatically and IndexedDB record is cleared!
    await act(async () => {
      await vi.advanceTimersByTimeAsync(1_100);
    });
    expect(calls).toBe(2);
    expect(idb.records.has(50)).toBe(false);
  });

  it('A-02: fails closed in current runtime when BOTH localStorage and IndexedDB fail to persist 429', async () => {
    const queryClient = new QueryClient();
    const session = makeSession({ id: 50 });
    const failingIdb = createMemoryRetryBackend({ failWrite: true });
    const failingStorage: StorageLike = {
      getItem: () => null,
      removeItem: () => undefined,
      setItem: () => {
        throw new Error('QuotaExceededError');
      },
    };

    let calls = 0;
    globalThis.fetch = vi.fn(async () => {
      calls += 1;
      return jsonResponse({ detail: 'Rate limit' }, 429, { 'Retry-After': '5' });
    }) as typeof fetch;

    const c = getGymSessionController({
      sessionId: 50,
      queryClient,
      storage: failingStorage,
      retryBackend: failingIdb,
    });
    c.syncServerSession(session);
    await act(async () => {
      await Promise.resolve();
      await Promise.resolve();
    });

    c.updateSetFields(101, { actual_weight: 80 }, { immediate: true });
    await act(async () => {
      await Promise.resolve();
      await Promise.resolve();
      await Promise.resolve();
    });

    expect(calls).toBe(1);
    expect(c.getSnapshot().syncStatus).toBe('error');
    expect(c.getSnapshot().persistenceError).toContain('IndexedDB write failed');
    // Pending draft is NOT lost
    expect(c.getSnapshot().pendingCount).toBe(1);

    // Even after 10s, automatic retry MUST stay blocked (fail-closed)
    await act(async () => {
      await vi.advanceTimersByTimeAsync(10_000);
    });
    expect(calls).toBe(1);

    const flush = await c.flushAll();
    expect(flush.ok).toBe(false);
    expect(flush.reason).toBe('persistence_corrupted');
  });

  it('A-02: IndexedDB failure with working localStorage still persists deadline across reload', async () => {
    const queryClient = new QueryClient();
    const session = makeSession({ id: 50 });
    const failingIdb = createMemoryRetryBackend({ failWrite: true });
    const storage = createMemoryStorage();

    let calls = 0;
    globalThis.fetch = vi.fn(async () => {
      calls += 1;
      if (calls === 1) {
        return jsonResponse({ detail: '429' }, 429, { 'Retry-After': '10' });
      }
      return jsonResponse(makeSet({ actual_weight: 75 }));
    }) as typeof fetch;

    const c1 = getGymSessionController({
      sessionId: 50,
      queryClient,
      storage,
      retryBackend: failingIdb,
    });
    c1.syncServerSession(session);
    await act(async () => {
      await Promise.resolve();
    });
    c1.updateSetFields(101, { actual_weight: 75 }, { immediate: true });
    await act(async () => {
      await Promise.resolve();
      await Promise.resolve();
      await Promise.resolve();
    });
    expect(calls).toBe(1);

    resetGymSessionControllersForTests();
    const c2 = getGymSessionController({
      sessionId: 50,
      queryClient,
      storage,
      retryBackend: createMemoryRetryBackend(),
    });
    c2.syncServerSession(session);
    await act(async () => {
      await vi.advanceTimersByTimeAsync(9_000);
    });
    expect(calls).toBe(1);
    await act(async () => {
      await vi.advanceTimersByTimeAsync(1_100);
    });
    expect(calls).toBe(2);
  });
});

describe('Workout 1.0.3b.4.2d — A-03 Safe coordinator eviction', () => {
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

  it('A-03: evicts coordinator only after confirmed close AND all in-flight + metadata ops settle; StrictMode does not evict', async () => {
    const queryClient = new QueryClient();
    const storage = createMemoryStorage();
    const sessionA = makeSession({ id: 50 });
    const sessionB = makeSession({ id: 51 });

    const reqGate = deferred<Response>();
    globalThis.fetch = vi.fn(async () => reqGate.promise) as typeof fetch;

    const wrapper = ({ children }: { children: ReactNode }) => (
      <StrictMode>
        <QueryClientProvider client={queryClient}>{children}</QueryClientProvider>
      </StrictMode>
    );

    // StrictMode mount/unmount/remount keeps coordinator alive
    const { unmount } = renderHook(() => {
      const c = getGymSessionController({ sessionId: 50, queryClient, storage });
      c.syncServerSession(sessionA);
      return c;
    }, { wrapper });
    expect(hasSessionCoordinatorForTests(50)).toBe(true);
    unmount();
    expect(hasSessionCoordinatorForTests(50)).toBe(true);

    // Start an in-flight PATCH, then confirmSessionClosed while in-flight is still running
    const cA = getGymSessionController({ sessionId: 50, queryClient, storage });
    cA.syncServerSession(sessionA);
    cA.updateSetFields(101, { actual_weight: 80 }, { immediate: true });

    confirmSessionClosed(50, storage);
    // Still in-flight -> MUST NOT be evicted yet!
    expect(hasSessionCoordinatorForTests(50)).toBe(true);

    // Resolve in-flight request -> coordinator MUST now be evicted automatically!
    await act(async () => {
      reqGate.resolve(jsonResponse(makeSet({ actual_weight: 80 })));
      await Promise.resolve();
      await Promise.resolve();
    });
    expect(hasSessionCoordinatorForTests(50)).toBe(false);

    // Open session B -> only 1 coordinator in registry
    const cB = getGymSessionController({ sessionId: 51, queryClient, storage });
    cB.syncServerSession(sessionB);
    expect(getSessionCoordinatorCountForTests()).toBe(1);
    expect(hasSessionCoordinatorForTests(51)).toBe(true);
  });
});

describe('Workout 1.0.3b.4.2e — D-01, D-02, D-03 Audit Remediation', () => {
  const originalFetch = globalThis.fetch;

  beforeEach(() => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date('2026-12-10T12:00:00.000Z'));
    setTelegramInitData();
    vi.spyOn(console, 'error').mockImplementation(() => undefined);
    window.localStorage.clear();
    resetGymSessionControllersForTests();
  });

  afterEach(() => {
    cleanup();
    resetGymSessionControllersForTests();
    globalThis.fetch = originalFetch;
    vi.restoreAllMocks();
    vi.useRealTimers();
  });

  it('D-01: clearSessionQueue() is a no-op during closing_flushing, closing_submitting, and closing_uncertain, and stale controller dispose cannot wipe new controller queue', () => {
    const queryClient = new QueryClient();
    const storage = createMemoryStorage();
    const session = makeSession({ id: 50 });

    const cA = getGymSessionController({ sessionId: 50, queryClient, storage, debounceMs: 500 });
    cA.syncServerSession(session);
    cA.updateSetFields(101, { actual_weight: 82.5 });
    expect(loadPersistedQueue(50, storage)).toHaveLength(1);

    // 1. closing_flushing
    expect(beginSessionClose(50, 'finish')).toBe(true);
    cA.clearSessionQueue();
    expect(loadPersistedQueue(50, storage)).toHaveLength(1);
    expect(cA.getSnapshot().pendingCount).toBe(1);

    // 2. closing_submitting
    markSessionCloseSubmitting(50);
    cA.clearSessionQueue();
    expect(loadPersistedQueue(50, storage)).toHaveLength(1);

    // 3. closing_uncertain
    abortSessionClose(50, { confirmedStillActive: false });
    cA.clearSessionQueue();
    expect(loadPersistedQueue(50, storage)).toHaveLength(1);

    // Return to active, then dispose A and recreate B; calling A.clearSessionQueue() or
    // A.dispose({ clearStorage: true, forceClearStorage: true }) MUST NOT wipe B's queue!
    abortSessionClose(50, { confirmedStillActive: true });
    cA.dispose({ clearStorage: false });
    const cB = getGymSessionController({ sessionId: 50, queryClient, storage, debounceMs: 500 });
    cB.syncServerSession(session);
    expect(loadPersistedQueue(50, storage)).toHaveLength(1);

    cA.clearSessionQueue();
    cA.dispose({ clearStorage: true, forceClearStorage: true });
    expect(loadPersistedQueue(50, storage)).toHaveLength(1);
    expect(cB.getSnapshot().pendingCount).toBe(1);

    // Confirmed close still clears queue
    confirmSessionClosed(50, storage);
    expect(loadPersistedQueue(50, storage)).toHaveLength(0);
  });

  it('D-02: PATCH 409 during Finish flush reconciles GET /active (same session -> active + retryable Finish; null -> closed; other session -> conflict + preserved; error -> closing_uncertain)', async () => {
    const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    const session50 = makeSession({ id: 50 });
    const session99 = makeSession({ id: 99, name: 'Другая' });

    const wrapper = ({ children }: { children: ReactNode }) => (
      <I18nProvider initial="ru">
        <QueryClientProvider client={queryClient}>{children}</QueryClientProvider>
      </I18nProvider>
    );

    // --- Branch 1: PATCH 409 + GET /active returns same session 50 -> returns to active, drafts preserved, retry Finish succeeds ---
    let patchMode: '409' | '200' = '409';
    let activeResponse: SessionDetail | null | 'error' = session50;
    let finishCalls = 0;

    globalThis.fetch = vi.fn(async (url: string, init?: RequestInit) => {
      if (url.includes('/sets/101') && init?.method === 'PATCH') {
        if (patchMode === '409') return jsonResponse({ detail: 'Conflict' }, 409);
        return jsonResponse(makeSet({ actual_weight: 80 }));
      }
      if (url.endsWith('/workouts/sessions/active')) {
        if (activeResponse === 'error') throw new TypeError('Network error');
        return jsonResponse(activeResponse);
      }
      if (url.endsWith('/workouts/sessions/50/finish')) {
        finishCalls += 1;
        return jsonResponse({ ...session50, status: 'completed' });
      }
      return jsonResponse(null);
    }) as typeof fetch;

    queryClient.setQueryData(workoutKeys.sessions.active(), session50);
    const c1 = getGymSessionController({ sessionId: 50, queryClient, storage: window.localStorage });
    c1.syncServerSession(session50);
    c1.updateSetFields(101, { actual_weight: 80 });

    const onClosed1 = vi.fn();
    const { result: r1 } = renderHook(
      () => useActiveSessionControl({ activeSessionId: 50, onClosed: onClosed1 }),
      { wrapper },
    );

    await act(async () => {
      await r1.current.finish(50);
    });
    expect(onClosed1).not.toHaveBeenCalled();
    expect(finishCalls).toBe(0);
    expect(c1.getSnapshot().lifecycleState).toBe('active');
    expect(loadPersistedQueue(50, window.localStorage)).toHaveLength(1);

    // Retry Finish after server accepts PATCH -> succeeds!
    patchMode = '200';
    await act(async () => {
      await r1.current.finish(50);
    });
    expect(finishCalls).toBe(1);
    expect(onClosed1).toHaveBeenCalledWith(
      expect.objectContaining({ action: 'finish', sessionId: 50, reconciled: false }),
    );
    expect(loadPersistedQueue(50, window.localStorage)).toHaveLength(0);

    // --- Branch 2: PATCH 409 + GET /active returns null -> confirms closure and clears queue ---
    window.localStorage.clear();
    resetGymSessionControllersForTests();
    patchMode = '409';
    activeResponse = null;
    queryClient.setQueryData(workoutKeys.sessions.active(), session50);
    const c2 = getGymSessionController({ sessionId: 50, queryClient, storage: window.localStorage });
    c2.syncServerSession(session50);
    c2.updateSetFields(101, { actual_weight: 80 });

    const onClosed2 = vi.fn();
    const { result: r2 } = renderHook(
      () => useActiveSessionControl({ activeSessionId: 50, onClosed: onClosed2 }),
      { wrapper },
    );
    await act(async () => {
      await r2.current.finish(50);
    });
    expect(onClosed2).toHaveBeenCalledWith(
      expect.objectContaining({ action: 'finish', sessionId: 50, reconciled: true }),
    );
    expect(loadPersistedQueue(50, window.localStorage)).toHaveLength(0);

    // --- Branch 3: PATCH 409 + GET /active returns different session 99 -> preserves old queue, does not send into 99 ---
    window.localStorage.clear();
    resetGymSessionControllersForTests();
    activeResponse = session99;
    queryClient.setQueryData(workoutKeys.sessions.active(), session50);
    const c3 = getGymSessionController({ sessionId: 50, queryClient, storage: window.localStorage });
    c3.syncServerSession(session50);
    c3.updateSetFields(101, { actual_weight: 80 });

    const onClosed3 = vi.fn();
    const { result: r3 } = renderHook(
      () => useActiveSessionControl({ activeSessionId: 50, onClosed: onClosed3 }),
      { wrapper },
    );
    await act(async () => {
      await r3.current.finish(50);
    });
    expect(onClosed3).not.toHaveBeenCalled();
    expect(c3.getSnapshot().lifecycleState).toBe('closing_uncertain');
    expect(loadPersistedQueue(50, window.localStorage)).toHaveLength(1);
    expect(queryClient.getQueryData<SessionDetail>(workoutKeys.sessions.active())?.id).toBe(99);

    // --- Branch 4: PATCH 409 + GET /active network error -> stays closing_uncertain, drafts preserved ---
    window.localStorage.clear();
    resetGymSessionControllersForTests();
    activeResponse = 'error';
    queryClient.setQueryData(workoutKeys.sessions.active(), session50);
    const c4 = getGymSessionController({ sessionId: 50, queryClient, storage: window.localStorage });
    c4.syncServerSession(session50);
    c4.updateSetFields(101, { actual_weight: 80 });

    const onClosed4 = vi.fn();
    const { result: r4 } = renderHook(
      () => useActiveSessionControl({ activeSessionId: 50, onClosed: onClosed4 }),
      { wrapper },
    );
    await act(async () => {
      await r4.current.finish(50);
    });
    expect(onClosed4).not.toHaveBeenCalled();
    expect(c4.getSnapshot().lifecycleState).toBe('closing_uncertain');
    expect(loadPersistedQueue(50, window.localStorage)).toHaveLength(1);
  });

  it('D-03: recovers persistence in the same runtime when storage recovers, preserves original Retry-After deadline, and stays blocked if both still fail', async () => {
    const queryClient = new QueryClient();
    const session = makeSession({ id: 50 });

    let lsFails = true;
    let idbFails = true;
    const memStorage = createMemoryStorage();
    const storage: StorageLike = {
      getItem: (k) => memStorage.getItem(k),
      removeItem: (k) => memStorage.removeItem(k),
      setItem: (k, v) => {
        if (lsFails) throw new Error('QuotaExceededError');
        memStorage.setItem(k, v);
      },
    };
    const idbRecords = new Map<number, PersistedRetryMetadata>();
    const idb: RetryMetadataBackend = {
      isAvailable: () => true,
      async read(sessionId) {
        const rec = idbRecords.get(sessionId) ?? null;
        return {
          kind: rec !== null ? 'valid_deadline' : 'absent',
          available: true,
          found: rec !== null,
          corrupted: false,
          error: null,
          metadata: rec ? { ...rec } : null,
        };
      },
      async write(sessionId, record) {
        if (idbFails) return { ok: false, available: true, error: 'IDB write failed' };
        idbRecords.set(sessionId, { ...record });
        return { ok: true, available: true, error: null };
      },
      async remove(sessionId) {
        idbRecords.delete(sessionId);
        return { ok: true, available: true, error: null };
      },
    };

    let calls = 0;
    globalThis.fetch = vi.fn(async () => {
      calls += 1;
      if (calls === 1) {
        return jsonResponse({ detail: '429' }, 429, { 'Retry-After': '10' });
      }
      return jsonResponse(makeSet({ actual_weight: 80 }));
    }) as typeof fetch;

    const c = getGymSessionController({
      sessionId: 50,
      queryClient,
      storage,
      retryBackend: idb,
    });
    c.syncServerSession(session);
    await act(async () => {
      await Promise.resolve();
      await Promise.resolve();
    });

    // Hit 429 while both storages fail -> fail-closed
    c.updateSetFields(101, { actual_weight: 80 }, { immediate: true });
    await act(async () => {
      await Promise.resolve();
      await Promise.resolve();
      await Promise.resolve();
    });
    expect(calls).toBe(1);
    expect(c.getSnapshot().syncStatus).toBe('error');

    // Attempt recovery while BOTH still fail -> stays blocked!
    const failedRecover = await c.recoverRetryPersistence();
    expect(failedRecover).toBe(false);
    expect(c.getSnapshot().syncStatus).toBe('error');

    // Now IndexedDB recovers while localStorage still fails!
    idbFails = false;
    await act(async () => {
      await vi.advanceTimersByTimeAsync(2_000);
    });
    expect(calls).toBe(1);

    const recovered = await c.recoverRetryPersistence();
    expect(recovered).toBe(true);
    // Original 10s deadline was preserved and written to IndexedDB!
    expect(idbRecords.get(50)?.rateLimitUntilMs).toBe(Date.now() + 8_000);
    expect(c.getSnapshot().isRateLimited).toBe(true);
    expect(c.getSnapshot().syncStatus).toBe('offline_queued');

    // Before remaining 8s elapses: 0 requests even on retryAll()!
    c.retryAll();
    await act(async () => {
      await vi.advanceTimersByTimeAsync(7_000);
    });
    expect(calls).toBe(1);

    // After original 10s deadline passes -> request fires automatically!
    await act(async () => {
      await vi.advanceTimersByTimeAsync(1_100);
    });
    expect(calls).toBe(2);
    expect(c.getSnapshot().syncStatus).toBe('saved');
  });
});

describe('Workout 1.0.3b.4.2f (4.2f.1 & 4.2f.2) — E-02 Stale Dispose Revocation & E-01 Retry Metadata Health', () => {
  const originalFetch = globalThis.fetch;

  beforeEach(() => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date('2026-12-10T12:00:00.000Z'));
    setTelegramInitData();
    vi.spyOn(console, 'error').mockImplementation(() => undefined);
    window.localStorage.clear();
    resetGymSessionControllersForTests();
  });

  afterEach(() => {
    cleanup();
    resetGymSessionControllersForTests();
    globalThis.fetch = originalFetch;
    vi.restoreAllMocks();
    vi.useRealTimers();
  });

  it('E-02: repeated dispose({ clearStorage: true, forceClearStorage: true }) on disposed controller A BEFORE B is created is a strict no-op', async () => {
    const queryClient = new QueryClient();
    const storage = createMemoryStorage();
    const idb = createMemoryRetryBackend();
    const session = makeSession({ id: 50 });

    const cA = getGymSessionController({
      sessionId: 50,
      queryClient,
      storage,
      retryBackend: idb,
      debounceMs: 500,
    });
    cA.syncServerSession(session);
    cA.updateSetFields(101, { actual_weight: 85 });
    expect(loadPersistedQueue(50, storage)).toHaveLength(1);

    // Normal dispose revokes A's ownership permanently (activeController === null, B not created yet)
    cA.dispose({ clearStorage: false });
    expect(loadPersistedQueue(50, storage)).toHaveLength(1);

    // Stale repeated dispose with destructive flags BEFORE B exists MUST be a strict no-op!
    cA.dispose({ clearStorage: true, forceClearStorage: true });
    expect(loadPersistedQueue(50, storage)).toHaveLength(1);
    expect(idb.removeCalls).toBe(0);

    // Now B is created and still sees the preserved draft
    const cB = getGymSessionController({
      sessionId: 50,
      queryClient,
      storage,
      retryBackend: idb,
      debounceMs: 500,
    });
    cB.syncServerSession(session);
    expect(cB.getSnapshot().pendingCount).toBe(1);

    // Confirmed close still clears storage and evicts coordinator after async IDB cleanup
    confirmSessionClosed(50, storage);
    expect(loadPersistedQueue(50, storage)).toHaveLength(0);
    await act(async () => {
      await Promise.resolve();
    });
    expect(hasSessionCoordinatorForTests(50)).toBe(false);
  });

  it('E-01: unknown_version, invalid_timestamp, and corrupted_record stay retry_metadata_unrecoverable, never call remove(), and block auto-send', async () => {
    const queryClient = new QueryClient();
    const session = makeSession({ id: 50 });

    for (const variant of [
      { unknownVersion: true },
      { invalidTimestamp: true },
      { corruptRecord: true },
    ] as const) {
      resetGymSessionControllersForTests();
      const storage = createMemoryStorage();
      const badIdb = createMemoryRetryBackend(variant);
      let fetchCalls = 0;
      globalThis.fetch = vi.fn(async () => {
        fetchCalls += 1;
        return jsonResponse(makeSet({ actual_weight: 80 }));
      }) as typeof fetch;

      const c = getGymSessionController({
        sessionId: 50,
        queryClient,
        storage,
        retryBackend: badIdb,
      });
      c.syncServerSession(session);
      c.updateSetFields(101, { actual_weight: 80 }, { immediate: true });

      await act(async () => {
        await Promise.resolve();
        await Promise.resolve();
        await Promise.resolve();
      });

      expect(c.getSnapshot().retryMetadataHealth).toBe('retry_metadata_unrecoverable');
      expect(c.getSnapshot().syncStatus).toBe('error');
      expect(fetchCalls).toBe(0);

      // Normal recovery / retryAll / online / flushAll MUST NOT call remove() or unblock!
      const recovered = await c.recoverRetryPersistence();
      expect(recovered).toBe(false);
      c.retryAll();
      const flush = await c.flushAll();
      expect(flush.ok).toBe(false);
      expect(flush.reason).toBe('retry_metadata_unrecoverable');
      expect(badIdb.removeCalls).toBe(0);
      expect(fetchCalls).toBe(0);

      // F-01: acknowledgeUnrecoverableRetryMetadata only records UI acknowledgement;
      // it NEVER clears retry_metadata_unrecoverable or calls pump().
      expect(c.acknowledgeUnrecoverableRetryMetadata()).toBe(true);
      await act(async () => {
        await Promise.resolve();
        await Promise.resolve();
      });
      expect(fetchCalls).toBe(0);
      expect(c.getSnapshot().retryMetadataHealth).toBe('retry_metadata_unrecoverable');
      expect(c.getSnapshot().unrecoverableAcknowledged).toBe(true);
      expect(c.getSnapshot().pendingCount).toBe(1);

      // Auto-retry triggers and manual retry/flush remain blocked
      window.dispatchEvent(new Event('online'));
      window.dispatchEvent(new Event('visibilitychange'));
      c.retryAll();
      await c.flushAll();
      expect(await c.recoverRetryPersistence()).toBe(false);
      expect(fetchCalls).toBe(0);
      expect(c.getSnapshot().retryMetadataHealth).toBe('retry_metadata_unrecoverable');

      // Dispose and recreate preserves unrecoverable state and blocks stale controller
      c.dispose();
      expect(c.acknowledgeUnrecoverableRetryMetadata()).toBe(false);

      const cRecreated = getGymSessionController({
        sessionId: 50,
        queryClient,
        storage,
        retryBackend: badIdb,
      });
      cRecreated.syncServerSession(session);
      await act(async () => {
        await Promise.resolve();
        await Promise.resolve();
      });
      expect(cRecreated.getSnapshot().retryMetadataHealth).toBe('retry_metadata_unrecoverable');
      expect(cRecreated.getSnapshot().pendingCount).toBe(1);
      expect(fetchCalls).toBe(0);
    }
  });

  it('E-01: transient_read_error does not call remove() on recovery and restores valid deadline when read recovers; valid alternate localStorage copy resolves corruption', async () => {
    const queryClient = new QueryClient();
    const session = makeSession({ id: 50 });
    const storage = createMemoryStorage();

    // 1. Transient read error -> stays transient_io_failed, never calls remove(),
    //    and once read recovers with an active 10s deadline, enforces it!
    let failRead = true;
    const idbRecords = new Map<number, PersistedRetryMetadata>([
      [
        50,
        {
          version: 1,
          sessionId: 50,
          rateLimitUntilMs: Date.now() + 10_000,
          rateLimitMessage: 'Too many requests',
          rateLimitOverflowError: null,
          updatedAt: Date.now(),
          writeSeq: 1,
        },
      ],
    ]);
    let removeCalls = 0;
    const transientIdb: RetryMetadataBackend = {
      isAvailable: () => true,
      async read(sessionId) {
        if (failRead) {
          return {
            kind: 'transient_read_error',
            available: true,
            found: false,
            corrupted: true,
            error: 'IDB temporarily blocked',
            metadata: null,
          };
        }
        const rec = idbRecords.get(sessionId) ?? null;
        return {
          kind: rec ? 'valid_deadline' : 'absent',
          available: true,
          found: rec !== null,
          corrupted: false,
          error: null,
          metadata: rec ? { ...rec } : null,
        };
      },
      async write(sessionId, record) {
        idbRecords.set(sessionId, { ...record });
        return { ok: true, available: true, error: null };
      },
      async remove(sessionId) {
        removeCalls += 1;
        idbRecords.delete(sessionId);
        return { ok: true, available: true, error: null };
      },
    };

    let calls = 0;
    globalThis.fetch = vi.fn(async () => {
      calls += 1;
      return jsonResponse(makeSet({ actual_weight: 82 }));
    }) as typeof fetch;

    const c = getGymSessionController({
      sessionId: 50,
      queryClient,
      storage,
      retryBackend: transientIdb,
    });
    c.syncServerSession(session);
    c.updateSetFields(101, { actual_weight: 82 }, { immediate: true });
    await act(async () => {
      await Promise.resolve();
      await Promise.resolve();
    });

    expect(c.getSnapshot().retryMetadataHealth).toBe('transient_io_failed');
    expect(await c.recoverRetryPersistence()).toBe(false);
    expect(removeCalls).toBe(0);
    expect(calls).toBe(0);

    // Now IDB read recovers -> recoverRetryPersistence reads the 10s deadline and enforces it!
    failRead = false;
    expect(await c.recoverRetryPersistence()).toBe(true);
    expect(c.getSnapshot().retryMetadataHealth).toBe('healthy');
    expect(c.getSnapshot().isRateLimited).toBe(true);

    await act(async () => {
      await vi.advanceTimersByTimeAsync(9_000);
    });
    expect(calls).toBe(0);

    await act(async () => {
      await vi.advanceTimersByTimeAsync(1_100);
    });
    expect(calls).toBe(1);

    // 2. F-02 symmetrical corroboration: IDB has unknown_version while localStorage v2 has valid 10s deadline
    //    -> fails closed as retry_metadata_unrecoverable, never calls remove(), never auto-sends even after 10s.
    resetGymSessionControllersForTests();
    storage.store.clear();
    storage.setItem(
      'tph.workout.gymQueue.v1:50',
      JSON.stringify({
        version: 2,
        sessionId: 50,
        updatedAt: Date.now(),
        rateLimitUntilMs: Date.now() + 10_000,
        rateLimitMessage: 'From localStorage',
        drafts: [],
      }),
    );
    const unknownIdb = createMemoryRetryBackend({ unknownVersion: true });
    let calls2 = 0;
    globalThis.fetch = vi.fn(async () => {
      calls2 += 1;
      return jsonResponse(makeSet({ actual_weight: 84 }));
    }) as typeof fetch;

    const cCorroborated = getGymSessionController({
      sessionId: 50,
      queryClient,
      storage,
      retryBackend: unknownIdb,
    });
    cCorroborated.syncServerSession(session);
    cCorroborated.updateSetFields(101, { actual_weight: 84 }, { immediate: true });
    await act(async () => {
      await Promise.resolve();
      await Promise.resolve();
    });

    expect(cCorroborated.getSnapshot().retryMetadataHealth).toBe('retry_metadata_unrecoverable');
    expect(unknownIdb.removeCalls).toBe(0);
    expect(calls2).toBe(0);

    await act(async () => {
      await vi.advanceTimersByTimeAsync(10_100);
    });
    expect(calls2).toBe(0);
  });
});

describe('Workout 1.0.3b.4.2f (4.2f.3) — E-03 Durable Draft Fallback in IndexedDB', () => {
  const originalFetch = globalThis.fetch;

  beforeEach(() => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date('2026-12-10T12:00:00.000Z'));
    setTelegramInitData();
    vi.spyOn(console, 'error').mockImplementation(() => undefined);
    window.localStorage.clear();
    resetGymSessionControllersForTests();
  });

  afterEach(() => {
    cleanup();
    resetGymSessionControllersForTests();
    globalThis.fetch = originalFetch;
    vi.restoreAllMocks();
    vi.useRealTimers();
  });

  function createFullMemoryIdbBackend(options?: {
    failDraftWrite?: boolean;
    deferDraftWrite?: () => Promise<void>;
  }) {
    const retryRecords = new Map<number, PersistedRetryMetadata>();
    const draftRecords = new Map<number, PersistedDraftsRecord>();
    const backend: RetryMetadataBackend & {
      retryRecords: Map<number, PersistedRetryMetadata>;
      draftRecords: Map<number, PersistedDraftsRecord>;
      writeDraftCalls: number;
    } = {
      retryRecords,
      draftRecords,
      writeDraftCalls: 0,
      isAvailable: () => true,
      async read(sessionId) {
        const rec = retryRecords.get(sessionId) ?? null;
        return {
          kind: rec ? 'valid_deadline' : 'absent',
          available: true,
          found: rec !== null,
          corrupted: false,
          error: null,
          metadata: rec ? { ...rec } : null,
        };
      },
      async write(sessionId, record) {
        retryRecords.set(sessionId, { ...record });
        return { ok: true, available: true, error: null };
      },
      async remove(sessionId) {
        retryRecords.delete(sessionId);
        return { ok: true, available: true, error: null };
      },
      async readDrafts(sessionId) {
        const rec = draftRecords.get(sessionId) ?? null;
        return {
          available: true,
          found: rec !== null,
          corrupted: false,
          error: null,
          drafts: rec ? rec.drafts.map((d) => ({ ...d, fields: { ...d.fields } })) : [],
          envelopeSeq: rec ? rec.envelopeSeq : null,
        };
      },
      async writeDrafts(sessionId, record) {
        backend.writeDraftCalls += 1;
        if (options?.deferDraftWrite) {
          await options.deferDraftWrite();
        }
        if (options?.failDraftWrite) {
          return { ok: false, available: true, error: 'IDB drafts write failed' };
        }
        draftRecords.set(sessionId, {
          ...record,
          drafts: record.drafts.map((d) => ({ ...d, fields: { ...d.fields } })),
        });
        return { ok: true, available: true, error: null };
      },
      async removeDrafts(sessionId) {
        draftRecords.delete(sessionId);
        return { ok: true, available: true, error: null };
      },
    };
    return backend;
  }

  it('E-03: persists drafts to IndexedDB when localStorage throws QuotaExceededError, reports honest isPersisted, and recovers after reload + Finish flush', async () => {
    const queryClient = new QueryClient();
    const session = makeSession({ id: 50 });
    queryClient.setQueryData(workoutKeys.sessions.active(), session);

    const writeGate = deferred<void>();
    const idb = createFullMemoryIdbBackend({
      deferDraftWrite: () => writeGate.promise,
    });
    const quotaStorage: StorageLike = {
      getItem: () => null,
      removeItem: () => undefined,
      setItem: () => {
        throw new Error('QuotaExceededError');
      },
    };

    const c1 = getGymSessionController({
      sessionId: 50,
      queryClient,
      storage: quotaStorage,
      retryBackend: idb,
      debounceMs: 5000,
    });
    c1.syncServerSession(session);
    await act(async () => {
      await Promise.resolve();
      await Promise.resolve();
    });

    c1.updateSetFields(101, { actual_weight: 92.5 });
    // Before IndexedDB commits, isPersisted MUST be false (never lie about RAM-only draft!)
    expect(c1.getSnapshot().isPersisted).toBe(false);

    // Complete IndexedDB write -> isPersisted becomes true!
    await act(async () => {
      writeGate.resolve();
      await Promise.resolve();
      await Promise.resolve();
    });
    expect(c1.getSnapshot().isPersisted).toBe(true);
    expect(idb.draftRecords.get(50)?.drafts[0].fields.actual_weight).toBe(92.5);

    // Simulate full page reload with empty localStorage and same IndexedDB
    resetGymSessionControllersForTests();
    const emptyStorage = createMemoryStorage();
    const idbReloaded = createFullMemoryIdbBackend();
    idbReloaded.draftRecords.set(50, idb.draftRecords.get(50)!);

    const patchedWeights: number[] = [];
    globalThis.fetch = vi.fn(async (_url: string, init?: RequestInit) => {
      const body = init?.body ? (JSON.parse(String(init.body)) as { actual_weight?: number }) : {};
      if (typeof body.actual_weight === 'number') {
        patchedWeights.push(body.actual_weight);
      }
      return jsonResponse(makeSet({ actual_weight: 92.5 }));
    }) as typeof fetch;

    // Finish after reload with empty localStorage MUST hydrate from IndexedDB and flush 92.5!
    const flushRes = await flushSessionBeforeFinish(50, queryClient, emptyStorage, idbReloaded);
    expect(flushRes).toEqual({ ok: true });
    expect(patchedWeights).toEqual([92.5]);
  });

  it('E-03: serialized single-flight IDB writer coalesces rapid edits so older async writes never overwrite newer drafts', async () => {
    const queryClient = new QueryClient();
    const session = makeSession({ id: 50 });
    const storage = createMemoryStorage();

    const firstWriteGate = deferred<void>();
    let writeCount = 0;
    const idb = createFullMemoryIdbBackend({
      deferDraftWrite: async () => {
        writeCount += 1;
        if (writeCount === 1) {
          await firstWriteGate.promise;
        }
      },
    });

    const c = getGymSessionController({
      sessionId: 50,
      queryClient,
      storage,
      retryBackend: idb,
      debounceMs: 5000,
    });
    c.syncServerSession(session);
    await act(async () => {
      await Promise.resolve();
      await Promise.resolve();
    });

    // Rapid edits while first IDB write is still in-flight
    c.updateSetFields(101, { actual_weight: 80 });
    c.updateSetFields(101, { actual_weight: 85 });
    c.updateSetFields(101, { actual_weight: 95 });

    // Resolve first write -> writer drains coalesced latest snapshot (95)
    await act(async () => {
      firstWriteGate.resolve();
      await Promise.resolve();
      await Promise.resolve();
      await Promise.resolve();
    });

    expect(idb.draftRecords.get(50)?.drafts[0].fields.actual_weight).toBe(95);
    expect(idb.writeDraftCalls).toBe(2);
  });

  it('E-03: both storages failing keeps isPersisted=false and sets persistenceError; confirmSessionClosed clears both LS and IDB drafts', async () => {
    const queryClient = new QueryClient();
    const session = makeSession({ id: 50 });
    const failingIdb = createFullMemoryIdbBackend({ failDraftWrite: true });
    const failingStorage: StorageLike = {
      getItem: () => null,
      removeItem: () => undefined,
      setItem: () => {
        throw new Error('QuotaExceededError');
      },
    };

    const c = getGymSessionController({
      sessionId: 50,
      queryClient,
      storage: failingStorage,
      retryBackend: failingIdb,
      debounceMs: 5000,
    });
    c.syncServerSession(session);
    await act(async () => {
      await Promise.resolve();
      await Promise.resolve();
    });

    c.updateSetFields(101, { actual_weight: 70 });
    await act(async () => {
      await Promise.resolve();
      await Promise.resolve();
      await Promise.resolve();
    });

    expect(c.getSnapshot().isPersisted).toBe(false);
    expect(c.getSnapshot().persistenceError).toContain('IDB drafts write failed');

    // Confirm close clears both localStorage and IndexedDB drafts + retry_limits
    resetGymSessionControllersForTests();
    const workingStorage = createMemoryStorage();
    const workingIdb = createFullMemoryIdbBackend();
    const c2 = getGymSessionController({
      sessionId: 50,
      queryClient,
      storage: workingStorage,
      retryBackend: workingIdb,
      debounceMs: 5000,
    });
    c2.syncServerSession(session);
    await act(async () => {
      await Promise.resolve();
    });
    c2.updateSetFields(101, { actual_weight: 70 });
    await act(async () => {
      await Promise.resolve();
      await Promise.resolve();
    });
    expect(workingIdb.draftRecords.has(50)).toBe(true);

    confirmSessionClosed(50, workingStorage);
    await act(async () => {
      await Promise.resolve();
      await Promise.resolve();
    });
    expect(workingIdb.draftRecords.has(50)).toBe(false);
    expect(loadPersistedQueue(50, workingStorage)).toHaveLength(0);
    expect(hasSessionCoordinatorForTests(50)).toBe(false);
  });

  it('E-03: reconcileDraftSnapshots resolves envelopeSeq ordering and legacy per-setId merge without silent loss', () => {
    const makeDraft = (weight: number, rev?: number, updatedAt?: number) => ({
      setId: 101,
      fields: {
        actual_weight: weight,
        actual_reps: 8,
        actual_rir: null,
        actual_rpe: null,
        notes: null,
      },
      desiredCompleted: false,
      persistedRev: rev,
      updatedAt,
    });

    // Higher envelopeSeq wins atomically
    const idbWins = reconcileDraftSnapshots(
      { drafts: [makeDraft(80, 1)], envelopeSeq: 3, corrupted: false, error: null },
      { drafts: [makeDraft(90, 2)], envelopeSeq: 5, corrupted: false, error: null },
    );
    expect(idbWins.source).toBe('indexedDb');
    expect(idbWins.drafts[0].fields.actual_weight).toBe(90);

    // Legacy without envelopeSeq: higher persistedRev wins, equal rev+ts with diff marks conflict
    const mergedByRev = reconcileDraftSnapshots(
      { drafts: [makeDraft(80, 2)], envelopeSeq: null, corrupted: false, error: null },
      { drafts: [makeDraft(95, 4)], envelopeSeq: null, corrupted: false, error: null },
    );
    expect(mergedByRev.drafts[0].fields.actual_weight).toBe(95);

    const tieConflict = reconcileDraftSnapshots(
      { drafts: [makeDraft(80, 2, 1000)], envelopeSeq: null, corrupted: false, error: null },
      { drafts: [makeDraft(95, 2, 1000)], envelopeSeq: null, corrupted: false, error: null },
    );
    expect(tieConflict.drafts[0].status).toBe('conflict');
  });
});

describe('Workout 1.0.3b.4.2f.4 — F-01 & F-02 Retry Metadata Safety', () => {
  const originalFetch = globalThis.fetch;

  beforeEach(() => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date('2026-12-10T12:00:00.000Z'));
    setTelegramInitData();
    vi.spyOn(console, 'error').mockImplementation(() => undefined);
    window.localStorage.clear();
    resetGymSessionControllersForTests();
  });

  afterEach(() => {
    cleanup();
    resetGymSessionControllersForTests();
    globalThis.fetch = originalFetch;
    vi.useRealTimers();
    vi.restoreAllMocks();
  });

  function makeTestSession(id = 50): SessionDetail {
    return {
      id,
      name: 'Retry Safety Session',
      status: 'in_progress',
      started_at: '2026-12-10T11:00:00.000Z',
      finished_at: null,
      duration_seconds: null,
      notes: null,
      program_id: null,
      program_week_id: null,
      template_id: null,
      exercise_count: 1,
      planned_sets: 1,
      working_sets: 1,
      completed_sets: 0,
      planned_volume: 800,
      actual_volume: 0,
      unknown_planned_sets: 0,
      unknown_actual_sets: 0,
      created_at: '2026-12-10T11:00:00.000Z',
      updated_at: '2026-12-10T11:00:00.000Z',
      exercises: [
        {
          id: 10,
          source_exercise_id: 100,
          exercise_name: 'Bench Press',
          sort_order: 0,
          status: 'in_progress',
          notes: null,
          sets: [
            {
              id: 101,
              set_number: 1,
              set_type: 'working',
              target_reps_min: 8,
              target_reps_max: 8,
              target_weight: 80,
              target_rir: null,
              target_rpe: null,
              rest_seconds: 90,
              actual_reps: null,
              actual_weight: null,
              actual_rir: null,
              actual_rpe: null,
              completed: false,
              completed_at: null,
              notes: null,
            },
          ],
        },
      ],
    };
  }

  it('F-01: Finish is blocked without network calls even after acknowledge, while Abandon clears storage only on confirmed close', async () => {
    const queryClient = new QueryClient();
    const session = makeTestSession(50);
    const storage = createMemoryStorage();
    const idb = createMemoryRetryBackend({ corruptRecord: true });
    setDefaultRetryMetadataBackendForTests(idb);

    let patchCalls = 0;
    let finishCalls = 0;
    let abandonCalls = 0;
    globalThis.fetch = vi.fn(async (input) => {
      const url = typeof input === 'string' ? input : input.toString();
      if (url.includes('/finish')) {
        finishCalls += 1;
        return new Response(JSON.stringify(session), {
          status: 200,
          headers: { 'Content-Type': 'application/json' },
        });
      }
      if (url.includes('/abandon')) {
        abandonCalls += 1;
        return new Response(
          JSON.stringify({ ...session, status: 'abandoned' }),
          { status: 200, headers: { 'Content-Type': 'application/json' } },
        );
      }
      patchCalls += 1;
      return new Response(JSON.stringify(session.exercises[0].sets[0]), {
        status: 200,
        headers: { 'Content-Type': 'application/json' },
      });
    }) as typeof fetch;

    const c = getGymSessionController({ sessionId: 50, queryClient, storage, retryBackend: idb });
    c.syncServerSession(session);
    c.updateSetFields(101, { actual_weight: 85 }, { immediate: true });
    await act(async () => {
      await Promise.resolve();
      await Promise.resolve();
    });

    expect(c.getSnapshot().retryMetadataHealth).toBe('retry_metadata_unrecoverable');
    expect(c.acknowledgeUnrecoverableRetryMetadata()).toBe(true);
    expect(c.getSnapshot().unrecoverableAcknowledged).toBe(true);
    expect(c.getSnapshot().retryMetadataHealth).toBe('retry_metadata_unrecoverable');

    const wrapper = ({ children }: { children: ReactNode }) => (
      <QueryClientProvider client={queryClient}>
        <I18nProvider>{children}</I18nProvider>
      </QueryClientProvider>
    );
    const onClosed = vi.fn();
    const { result } = renderHook(
      () => useActiveSessionControl({ activeSessionId: 50, onClosed }),
      { wrapper },
    );

    await act(async () => {
      await result.current.finish(50);
    });
    expect(finishCalls).toBe(0);
    expect(patchCalls).toBe(0);
    expect(result.current.error?.sessionId).toBe(50);
    expect(c.getSnapshot().pendingCount).toBe(1);

    // Abandon remains available and clears localStorage + IDB only after confirmed close
    await act(async () => {
      await result.current.abandon(50);
    });
    expect(abandonCalls).toBe(1);
    expect(onClosed).toHaveBeenCalledWith(
      expect.objectContaining({
        sessionId: 50,
        action: 'abandon',
        reconciled: false,
      }),
    );
    expect(loadPersistedQueue(50, storage)).toHaveLength(0);
    expect(idb.removeCalls).toBeGreaterThanOrEqual(1);
  });

  it('F-02: symmetrical matrix (valid+valid->max, corrupted LS+valid IDB->unrecoverable, transient LS+valid IDB->transient_io_failed, valid LS+unavailable IDB->transient_io_failed, absent+absent->healthy)', async () => {
    const queryClient = new QueryClient();
    const session = makeTestSession(50);

    // 1. valid LS (10s) + valid IDB (25s) -> healthy with Math.max = 25s
    {
      const storage = createMemoryStorage();
      storage.setItem(
        'tph.workout.gymQueue.v1:50',
        JSON.stringify({
          version: 2,
          sessionId: 50,
          updatedAt: Date.now(),
          rateLimitUntilMs: Date.now() + 10_000,
          rateLimitMessage: 'LS 10s',
          drafts: [],
        }),
      );
      const idb = createMemoryRetryBackend();
      idb.records.set(50, {
        version: 1,
        sessionId: 50,
        rateLimitUntilMs: Date.now() + 25_000,
        rateLimitMessage: 'IDB 25s',
        rateLimitOverflowError: null,
        updatedAt: Date.now(),
        writeSeq: 1,
      });
      let calls = 0;
      globalThis.fetch = vi.fn(async () => {
        calls += 1;
        return new Response(JSON.stringify(session.exercises[0].sets[0]), {
          status: 200,
          headers: { 'Content-Type': 'application/json' },
        });
      }) as typeof fetch;

      const c = getGymSessionController({ sessionId: 50, queryClient, storage, retryBackend: idb });
      c.syncServerSession(session);
      c.updateSetFields(101, { actual_weight: 81 }, { immediate: true });
      await act(async () => {
        await Promise.resolve();
        await Promise.resolve();
      });
      expect(c.getSnapshot().retryMetadataHealth).toBe('healthy');
      expect(c.getSnapshot().isRateLimited).toBe(true);
      await act(async () => {
        await vi.advanceTimersByTimeAsync(11_000);
      });
      expect(calls).toBe(0);
      await act(async () => {
        await vi.advanceTimersByTimeAsync(14_100);
      });
      expect(calls).toBe(1);
      resetGymSessionControllersForTests();
    }

    // 2. corrupted LS + valid IDB -> retry_metadata_unrecoverable (symmetrical!)
    {
      const storage = createMemoryStorage();
      storage.setItem('tph.workout.gymQueue.v1:50', '{corrupted-json');
      const idb = createMemoryRetryBackend();
      idb.records.set(50, {
        version: 1,
        sessionId: 50,
        rateLimitUntilMs: Date.now() + 10_000,
        rateLimitMessage: 'IDB 10s',
        rateLimitOverflowError: null,
        updatedAt: Date.now(),
        writeSeq: 1,
      });
      let calls = 0;
      globalThis.fetch = vi.fn(async () => {
        calls += 1;
        return new Response(JSON.stringify(session.exercises[0].sets[0]), { status: 200 });
      }) as typeof fetch;

      const c = getGymSessionController({ sessionId: 50, queryClient, storage, retryBackend: idb });
      c.syncServerSession(session);
      c.updateSetFields(101, { actual_weight: 82 }, { immediate: true });
      await act(async () => {
        await Promise.resolve();
        await Promise.resolve();
      });
      expect(c.getSnapshot().retryMetadataHealth).toBe('retry_metadata_unrecoverable');
      expect(calls).toBe(0);
      resetGymSessionControllersForTests();
    }

    // 3. transient_read_error in LS + valid IDB -> transient_io_failed until LS read recovers
    {
      let failLsRead = true;
      const rawMap = new Map<string, string>();
      const storage: StorageLike = {
        get length() {
          return rawMap.size;
        },
        key(i) {
          return Array.from(rawMap.keys())[i] ?? null;
        },
        getItem(k) {
          if (failLsRead) throw new Error('LS read blocked');
          return rawMap.get(k) ?? null;
        },
        setItem(k, v) {
          rawMap.set(k, v);
        },
        removeItem(k) {
          rawMap.delete(k);
        },
      };
      const idb = createMemoryRetryBackend();
      idb.records.set(50, {
        version: 1,
        sessionId: 50,
        rateLimitUntilMs: Date.now() + 10_000,
        rateLimitMessage: 'IDB 10s',
        rateLimitOverflowError: null,
        updatedAt: Date.now(),
        writeSeq: 1,
      });
      let calls = 0;
      globalThis.fetch = vi.fn(async () => {
        calls += 1;
        return new Response(JSON.stringify(session.exercises[0].sets[0]), { status: 200 });
      }) as typeof fetch;

      const c = getGymSessionController({ sessionId: 50, queryClient, storage, retryBackend: idb });
      c.syncServerSession(session);
      c.updateSetFields(101, { actual_weight: 83 }, { immediate: true });
      await act(async () => {
        await Promise.resolve();
        await Promise.resolve();
      });
      expect(c.getSnapshot().retryMetadataHealth).toBe('transient_io_failed');
      expect(calls).toBe(0);

      failLsRead = false;
      expect(await c.recoverRetryPersistence()).toBe(true);
      expect(c.getSnapshot().retryMetadataHealth).toBe('healthy');
      expect(c.getSnapshot().isRateLimited).toBe(true);
      await act(async () => {
        await vi.advanceTimersByTimeAsync(10_100);
      });
      expect(calls).toBe(1);
      resetGymSessionControllersForTests();
    }

    // 4. valid LS + unavailable IDB (when IDB engine reports available=true) -> transient_io_failed (fail-closed)
    {
      const storage = createMemoryStorage();
      storage.setItem(
        'tph.workout.gymQueue.v1:50',
        JSON.stringify({
          version: 2,
          sessionId: 50,
          updatedAt: Date.now(),
          rateLimitUntilMs: Date.now() + 10_000,
          rateLimitMessage: 'LS 10s',
          drafts: [],
        }),
      );
      const unavailableIdb: RetryMetadataBackend = {
        isAvailable: () => true,
        async read() {
          return {
            kind: 'unavailable',
            available: false,
            found: false,
            corrupted: false,
            error: 'IDB unavailable',
            metadata: null,
          };
        },
        async write() {
          return { ok: false, available: false, error: 'IDB unavailable' };
        },
        async remove() {
          return { ok: false, available: false, error: 'IDB unavailable' };
        },
      };
      const c = getGymSessionController({
        sessionId: 50,
        queryClient,
        storage,
        retryBackend: unavailableIdb,
      });
      c.syncServerSession(session);
      c.updateSetFields(101, { actual_weight: 84 }, { immediate: true });
      await act(async () => {
        await Promise.resolve();
        await Promise.resolve();
      });
      expect(c.getSnapshot().retryMetadataHealth).toBe('transient_io_failed');
      resetGymSessionControllersForTests();
    }
  });

  it('F-02: retryWriteSeq protects newer 429 deadline from stale hydration cleanup', async () => {
    const queryClient = new QueryClient();
    const session = makeTestSession(50);
    const storage = createMemoryStorage();
    let resolveRead!: (value: Awaited<ReturnType<RetryMetadataBackend['read']>>) => void;
    let resolveFetch!: (value: Response) => void;
    let removeCalls = 0;

    const slowIdb: RetryMetadataBackend = {
      isAvailable: () => true,
      read() {
        return new Promise((resolve) => {
          resolveRead = resolve;
        });
      },
      async write() {
        return { ok: true, available: true, error: null };
      },
      async remove() {
        removeCalls += 1;
        return { ok: true, available: true, error: null };
      },
    };

    const c = getGymSessionController({
      sessionId: 50,
      queryClient,
      storage,
      retryBackend: slowIdb,
    });
    c.syncServerSession(session);
    // Complete initial hydration as absent
    await act(async () => {
      await Promise.resolve();
    });
    resolveRead({
      kind: 'absent',
      available: true,
      found: false,
      corrupted: false,
      error: null,
      metadata: null,
    });
    await act(async () => {
      await Promise.resolve();
      await Promise.resolve();
    });

    // Start an in-flight PATCH, then trigger recoverRetryPersistence() so a new read() is pending
    globalThis.fetch = vi.fn(
      () =>
        new Promise<Response>((resolve) => {
          resolveFetch = resolve;
        }),
    ) as typeof fetch;
    c.updateSetFields(101, { actual_weight: 88 }, { immediate: true });
    await act(async () => {
      await Promise.resolve();
    });

    const hydratePromise = c.recoverRetryPersistence();
    await act(async () => {
      await Promise.resolve();
    });

    // Late 429 arrives while recoverRetryPersistence read() is still pending -> increments retryWriteSeq
    resolveFetch(
      new Response(JSON.stringify({ detail: 'Rate limited' }), {
        status: 429,
        headers: { 'Content-Type': 'application/json', 'Retry-After': '30' },
      }),
    );
    await act(async () => {
      await Promise.resolve();
      await Promise.resolve();
      await Promise.resolve();
    });

    // Now stale read() resolves with an expired record: must NOT remove() or clear the newer 30s deadline
    resolveRead({
      kind: 'valid_deadline',
      available: true,
      found: true,
      corrupted: false,
      error: null,
      metadata: {
        version: 1,
        sessionId: 50,
        rateLimitUntilMs: Date.now() - 5_000,
        rateLimitMessage: 'Expired',
        rateLimitOverflowError: null,
        updatedAt: Date.now() - 10_000,
        writeSeq: 1,
      },
    });
    await act(async () => {
      await hydratePromise;
      await Promise.resolve();
      await Promise.resolve();
    });

    expect(removeCalls).toBe(0);
    expect(c.getSnapshot().retryMetadataHealth).toBe('healthy');
  });

  it('F-01 UI: ActiveSessionScreen shows retry_metadata_unrecoverable warning immediately and keeps it after acknowledge', async () => {
    const queryClient = new QueryClient();
    const session = makeTestSession(50);
    const idb = createMemoryRetryBackend({ corruptRecord: true });
    setDefaultRetryMetadataBackendForTests(idb);

    globalThis.fetch = vi.fn(async () => {
      return new Response(JSON.stringify(session.exercises[0].sets[0]), { status: 200 });
    }) as typeof fetch;

    render(
      <QueryClientProvider client={queryClient}>
        <I18nProvider initial="ru">
          <ActiveSessionScreen session={session} onBack={vi.fn()} onClosed={vi.fn()} />
        </I18nProvider>
      </QueryClientProvider>,
    );

    await act(async () => {
      await Promise.resolve();
      await Promise.resolve();
    });

    const warningText =
      'Срок серверного ограничения Retry-After неизвестен. Автоматическая синхронизация приостановлена. Локальные изменения не будут отправлены до безопасного восстановления.';
    expect(screen.getByText(warningText)).toBeInTheDocument();

    fireEvent.click(screen.getByRole('button', { name: 'Понятно' }));
    expect(screen.getByText(warningText)).toBeInTheDocument();
    expect(
      screen.getByText('Ознакомление подтверждено. Автоматическая отправка по-прежнему заблокирована.'),
    ).toBeInTheDocument();
  });
});

describe('Workout 1.0.3b.4.2f.5 — F-02-1 Fail-Closed Unavailable Storage', () => {
  const originalFetch = globalThis.fetch;

  beforeEach(() => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date('2026-12-10T12:00:00.000Z'));
    setTelegramInitData();
    vi.spyOn(console, 'error').mockImplementation(() => undefined);
    window.localStorage.clear();
    resetGymSessionControllersForTests();
  });

  afterEach(() => {
    cleanup();
    resetGymSessionControllersForTests();
    globalThis.fetch = originalFetch;
    vi.useRealTimers();
    vi.restoreAllMocks();
  });

  function makeF021Session(id = 50): SessionDetail {
    return makeSession({ id });
  }

  function makeUnavailableIdb(isAvailableValue: boolean): RetryMetadataBackend {
    return {
      isAvailable: () => isAvailableValue,
      async read() {
        return {
          kind: 'unavailable',
          available: isAvailableValue,
          found: false,
          corrupted: false,
          error: 'IndexedDB unavailable',
          metadata: null,
        };
      },
      async write() {
        return { ok: false, available: isAvailableValue, error: 'IndexedDB unavailable' };
      },
      async remove() {
        return { ok: false, available: isAvailableValue, error: 'IndexedDB unavailable' };
      },
    };
  }

  function makeAbsentIdb(): RetryMetadataBackend {
    return {
      isAvailable: () => true,
      async read() {
        return {
          kind: 'absent',
          available: true,
          found: false,
          corrupted: false,
          error: null,
          metadata: null,
        };
      },
      async write() {
        return { ok: true, available: true, error: null };
      },
      async remove() {
        return { ok: true, available: true, error: null };
      },
    };
  }

  it('F-02-1: blocks pump(), flushAll(), and Finish for all unavailable storage combinations (even with isAvailable() === false or expired valid LS)', async () => {
    const queryClient = new QueryClient();
    const session = makeF021Session(50);

    const scenarios: Array<{
      name: string;
      setupStorage: () => StorageLike | null;
      retryBackend: RetryMetadataBackend;
    }> = [
      {
        name: 'absent LS + unavailable IDB',
        setupStorage: () => createMemoryStorage(),
        retryBackend: makeUnavailableIdb(false),
      },
      {
        name: 'unavailable LS + absent IDB',
        setupStorage: () => null,
        retryBackend: makeAbsentIdb(),
      },
      {
        name: 'valid LS + unavailable IDB (isAvailable() === false)',
        setupStorage: () => {
          const s = createMemoryStorage();
          s.setItem(
            'tph.workout.gymQueue.v1:50',
            JSON.stringify({
              version: 2,
              sessionId: 50,
              updatedAt: Date.now(),
              rateLimitUntilMs: Date.now() + 10_000,
              rateLimitMessage: 'LS active',
              drafts: [],
            }),
          );
          return s;
        },
        retryBackend: makeUnavailableIdb(false),
      },
      {
        name: 'expired valid LS + unavailable IDB',
        setupStorage: () => {
          const s = createMemoryStorage();
          s.setItem(
            'tph.workout.gymQueue.v1:50',
            JSON.stringify({
              version: 2,
              sessionId: 50,
              updatedAt: Date.now() - 20_000,
              rateLimitUntilMs: Date.now() - 5_000,
              rateLimitMessage: 'LS expired',
              drafts: [],
            }),
          );
          return s;
        },
        retryBackend: makeUnavailableIdb(false),
      },
      {
        name: 'unavailable LS + unavailable IDB',
        setupStorage: () => null,
        retryBackend: makeUnavailableIdb(false),
      },
    ];

    for (const scenario of scenarios) {
      resetGymSessionControllersForTests();
      let networkCalls = 0;
      globalThis.fetch = vi.fn(async () => {
        networkCalls += 1;
        return jsonResponse(makeSet({ actual_weight: 85 }));
      }) as typeof fetch;

      const storage = scenario.setupStorage();
      setDefaultRetryMetadataBackendForTests(scenario.retryBackend);

      const c = getGymSessionController({
        sessionId: 50,
        queryClient,
        storage,
        retryBackend: scenario.retryBackend,
      });
      c.syncServerSession(session);
      await act(async () => {
        await Promise.resolve();
        await Promise.resolve();
      });

      expect(c.getSnapshot().retryMetadataHealth, scenario.name).toBe('transient_io_failed');

      // Attempt pump() via updateSetFields(immediate), retryAll(), online, visibilitychange
      c.updateSetFields(101, { actual_weight: 85 }, { immediate: true });
      c.retryAll();
      window.dispatchEvent(new Event('online'));
      window.dispatchEvent(new Event('visibilitychange'));
      await act(async () => {
        await Promise.resolve();
        await Promise.resolve();
      });
      expect(networkCalls, scenario.name).toBe(0);

      // Manual acknowledgement MUST NOT unblock unavailable storage
      c.acknowledgeUnrecoverableRetryMetadata();
      c.retryAll();
      expect(c.getSnapshot().retryMetadataHealth, scenario.name).toBe('transient_io_failed');
      expect(networkCalls, scenario.name).toBe(0);

      // flushAll() MUST fail closed
      const flushRes = await c.flushAll();
      expect(flushRes.ok, scenario.name).toBe(false);
      expect(networkCalls, scenario.name).toBe(0);

      // Finish via useActiveSessionControl MUST be blocked without POST /finish or PATCH
      const wrapper = ({ children }: { children: ReactNode }) => (
        <QueryClientProvider client={queryClient}>
          <I18nProvider initial="ru">{children}</I18nProvider>
        </QueryClientProvider>
      );
      const { result } = renderHook(
        () => useActiveSessionControl({ activeSessionId: 50, onClosed: vi.fn() }),
        { wrapper },
      );
      await act(async () => {
        await result.current.finish(50);
      });
      expect(networkCalls, scenario.name).toBe(0);
      expect(result.current.error?.sessionId, scenario.name).toBe(50);
    }
  });

  it('F-02-1 recovery: IDB recovers as absent -> unblocks and sends; later valid_deadline -> merges Math.max; corrupted/unknown -> unrecoverable; transient_read_error -> stays blocked and retryable', async () => {
    const queryClient = new QueryClient();
    const session = makeF021Session(50);

    // 1. Recovering from unavailable -> absent unblocks and sends pending draft
    {
      let idbAvailable = false;
      const storage = createMemoryStorage();
      const recoveringIdb: RetryMetadataBackend = {
        isAvailable: () => idbAvailable,
        async read() {
          if (!idbAvailable) {
            return {
              kind: 'unavailable',
              available: false,
              found: false,
              corrupted: false,
              error: 'IDB unavailable',
              metadata: null,
            };
          }
          return {
            kind: 'absent',
            available: true,
            found: false,
            corrupted: false,
            error: null,
            metadata: null,
          };
        },
        async write() {
          return { ok: idbAvailable, available: idbAvailable, error: null };
        },
        async remove() {
          return { ok: idbAvailable, available: idbAvailable, error: null };
        },
      };
      let calls = 0;
      globalThis.fetch = vi.fn(async () => {
        calls += 1;
        return jsonResponse(makeSet({ actual_weight: 88 }));
      }) as typeof fetch;

      const c = getGymSessionController({
        sessionId: 50,
        queryClient,
        storage,
        retryBackend: recoveringIdb,
      });
      c.syncServerSession(session);
      c.updateSetFields(101, { actual_weight: 88 }, { immediate: true });
      await act(async () => {
        await Promise.resolve();
        await Promise.resolve();
      });
      expect(c.getSnapshot().retryMetadataHealth).toBe('transient_io_failed');
      expect(calls).toBe(0);

      idbAvailable = true;
      expect(await c.recoverRetryPersistence()).toBe(true);
      await act(async () => {
        await Promise.resolve();
        await Promise.resolve();
      });
      expect(c.getSnapshot().retryMetadataHealth).toBe('healthy');
      expect(calls).toBe(1);
      resetGymSessionControllersForTests();
    }

    // 2. Recovering with a LATER valid_deadline in IDB (25s) than LS (10s) merges via Math.max
    {
      let idbAvailable = false;
      const storage = createMemoryStorage();
      storage.setItem(
        'tph.workout.gymQueue.v1:50',
        JSON.stringify({
          version: 2,
          sessionId: 50,
          updatedAt: Date.now(),
          rateLimitUntilMs: Date.now() + 10_000,
          rateLimitMessage: 'LS 10s',
          drafts: [],
        }),
      );
      const recoveringLaterIdb: RetryMetadataBackend = {
        isAvailable: () => idbAvailable,
        async read() {
          if (!idbAvailable) {
            return {
              kind: 'unavailable',
              available: false,
              found: false,
              corrupted: false,
              error: 'IDB unavailable',
              metadata: null,
            };
          }
          return {
            kind: 'valid_deadline',
            available: true,
            found: true,
            corrupted: false,
            error: null,
            metadata: {
              version: 1,
              sessionId: 50,
              rateLimitUntilMs: Date.now() + 25_000,
              rateLimitMessage: 'IDB 25s',
              rateLimitOverflowError: null,
              updatedAt: Date.now(),
              writeSeq: 1,
            },
          };
        },
        async write() {
          return { ok: true, available: true, error: null };
        },
        async remove() {
          return { ok: true, available: true, error: null };
        },
      };
      let calls = 0;
      globalThis.fetch = vi.fn(async () => {
        calls += 1;
        return jsonResponse(makeSet({ actual_weight: 89 }));
      }) as typeof fetch;

      const c = getGymSessionController({
        sessionId: 50,
        queryClient,
        storage,
        retryBackend: recoveringLaterIdb,
      });
      c.syncServerSession(session);
      c.updateSetFields(101, { actual_weight: 89 }, { immediate: true });
      await act(async () => {
        await Promise.resolve();
        await Promise.resolve();
      });
      expect(c.getSnapshot().retryMetadataHealth).toBe('transient_io_failed');
      expect(calls).toBe(0);

      idbAvailable = true;
      expect(await c.recoverRetryPersistence()).toBe(true);
      expect(c.getSnapshot().retryMetadataHealth).toBe('healthy');
      expect(c.getSnapshot().isRateLimited).toBe(true);

      await act(async () => {
        await vi.advanceTimersByTimeAsync(11_000);
      });
      expect(calls).toBe(0);

      await act(async () => {
        await vi.advanceTimersByTimeAsync(14_100);
      });
      expect(calls).toBe(1);
      resetGymSessionControllersForTests();
    }

    // 3. Recovering IDB reveals corrupted/unknown/invalid metadata -> unrecoverable block, 0 network calls
    for (const badKind of ['corrupted_record', 'unknown_version', 'invalid_timestamp'] as const) {
      let idbAvailable = false;
      let removeCalls = 0;
      const storage = createMemoryStorage();
      const badRecoverIdb: RetryMetadataBackend = {
        isAvailable: () => idbAvailable,
        async read() {
          if (!idbAvailable) {
            return {
              kind: 'unavailable',
              available: false,
              found: false,
              corrupted: false,
              error: 'IDB unavailable',
              metadata: null,
            };
          }
          return {
            kind: badKind,
            available: true,
            found: true,
            corrupted: true,
            error: `Bad ${badKind}`,
            metadata: null,
          };
        },
        async write() {
          return { ok: true, available: true, error: null };
        },
        async remove() {
          removeCalls += 1;
          return { ok: true, available: true, error: null };
        },
      };
      let calls = 0;
      globalThis.fetch = vi.fn(async () => {
        calls += 1;
        return jsonResponse(makeSet({ actual_weight: 90 }));
      }) as typeof fetch;

      const c = getGymSessionController({
        sessionId: 50,
        queryClient,
        storage,
        retryBackend: badRecoverIdb,
      });
      c.syncServerSession(session);
      c.updateSetFields(101, { actual_weight: 90 }, { immediate: true });
      await act(async () => {
        await Promise.resolve();
        await Promise.resolve();
      });
      expect(c.getSnapshot().retryMetadataHealth, badKind).toBe('transient_io_failed');

      idbAvailable = true;
      expect(await c.recoverRetryPersistence(), badKind).toBe(false);
      expect(c.getSnapshot().retryMetadataHealth, badKind).toBe('retry_metadata_unrecoverable');
      expect(removeCalls, badKind).toBe(0);
      expect(calls, badKind).toBe(0);
      resetGymSessionControllersForTests();
    }

    // 4. IDB becomes available but read fails with transient_read_error -> stays transient_io_failed, then recovers on next attempt
    {
      let idbAvailable = false;
      let failRead = true;
      const storage = createMemoryStorage();
      const flakyRecoverIdb: RetryMetadataBackend = {
        isAvailable: () => idbAvailable,
        async read() {
          if (!idbAvailable) {
            return {
              kind: 'unavailable',
              available: false,
              found: false,
              corrupted: false,
              error: 'IDB unavailable',
              metadata: null,
            };
          }
          if (failRead) {
            return {
              kind: 'transient_read_error',
              available: true,
              found: false,
              corrupted: true,
              error: 'Temporary read error',
              metadata: null,
            };
          }
          return {
            kind: 'absent',
            available: true,
            found: false,
            corrupted: false,
            error: null,
            metadata: null,
          };
        },
        async write() {
          return { ok: true, available: true, error: null };
        },
        async remove() {
          return { ok: true, available: true, error: null };
        },
      };
      let calls = 0;
      globalThis.fetch = vi.fn(async () => {
        calls += 1;
        return jsonResponse(makeSet({ actual_weight: 91 }));
      }) as typeof fetch;

      const c = getGymSessionController({
        sessionId: 50,
        queryClient,
        storage,
        retryBackend: flakyRecoverIdb,
      });
      c.syncServerSession(session);
      c.updateSetFields(101, { actual_weight: 91 }, { immediate: true });
      await act(async () => {
        await Promise.resolve();
        await Promise.resolve();
      });

      idbAvailable = true;
      expect(await c.recoverRetryPersistence()).toBe(false);
      expect(c.getSnapshot().retryMetadataHealth).toBe('transient_io_failed');
      expect(calls).toBe(0);

      failRead = false;
      expect(await c.recoverRetryPersistence()).toBe(true);
      await act(async () => {
        await Promise.resolve();
        await Promise.resolve();
      });
      expect(c.getSnapshot().retryMetadataHealth).toBe('healthy');
      expect(calls).toBe(1);
    }
  });
});

describe('Workout 1.0.3b.4.2f.6 — F-04 Cleanup Integrity & Eviction Blocking', () => {
  const originalFetch = globalThis.fetch;

  beforeEach(() => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date('2026-12-10T12:00:00.000Z'));
    setTelegramInitData();
    vi.spyOn(console, 'error').mockImplementation(() => undefined);
    window.localStorage.clear();
    resetGymSessionControllersForTests();
  });

  afterEach(() => {
    cleanup();
    resetGymSessionControllersForTests();
    globalThis.fetch = originalFetch;
    vi.useRealTimers();
    vi.restoreAllMocks();
  });

  it('F-04: failed remove() or removeDrafts() blocks coordinator eviction and blocks creating a new controller until retrySessionCleanup succeeds', async () => {
    const queryClient = new QueryClient();
    const session = makeSession({ id: 50 });
    const storage = createMemoryStorage();

    let failRemoveRetry = true;
    let failRemoveDrafts = true;
    let removeRetryCalls = 0;
    let removeDraftsCalls = 0;

    const idbRecords = new Map<number, PersistedRetryMetadata>([
      [
        50,
        {
          version: 1,
          sessionId: 50,
          rateLimitUntilMs: Date.now() + 10_000,
          rateLimitMessage: 'Old limit',
          rateLimitOverflowError: null,
          updatedAt: Date.now(),
          writeSeq: 1,
        },
      ],
    ]);
    const draftRecords = new Map<number, PersistedDraftsRecord>([
      [
        50,
        {
          version: 1,
          sessionId: 50,
          envelopeSeq: 1,
          updatedAt: Date.now(),
          drafts: [
            {
              setId: 101,
              fields: {
                actual_weight: 77,
                actual_reps: 8,
                actual_rir: null,
                actual_rpe: null,
                notes: null,
              },
              desiredCompleted: false,
            },
          ],
        },
      ],
    ]);

    const flakyCleanupIdb: RetryMetadataBackend = {
      isAvailable: () => true,
      async read(sessionId) {
        const rec = idbRecords.get(sessionId) ?? null;
        return {
          kind: rec ? 'valid_deadline' : 'absent',
          available: true,
          found: rec !== null,
          corrupted: false,
          error: null,
          metadata: rec ? { ...rec } : null,
        };
      },
      async write(sessionId, record) {
        idbRecords.set(sessionId, { ...record });
        return { ok: true, available: true, error: null };
      },
      async remove(sessionId) {
        removeRetryCalls += 1;
        if (failRemoveRetry) {
          return { ok: false, available: true, error: 'remove retry failed' };
        }
        idbRecords.delete(sessionId);
        return { ok: true, available: true, error: null };
      },
      async readDrafts(sessionId) {
        const rec = draftRecords.get(sessionId) ?? null;
        return {
          available: true,
          found: rec !== null,
          corrupted: false,
          error: null,
          drafts: rec ? rec.drafts : [],
          envelopeSeq: rec ? rec.envelopeSeq : null,
        };
      },
      async writeDrafts(sessionId, record) {
        draftRecords.set(sessionId, { ...record });
        return { ok: true, available: true, error: null };
      },
      async removeDrafts(sessionId) {
        removeDraftsCalls += 1;
        if (failRemoveDrafts) {
          return { ok: false, available: true, error: 'remove drafts failed' };
        }
        draftRecords.delete(sessionId);
        return { ok: true, available: true, error: null };
      },
    };

    const c = getGymSessionController({
      sessionId: 50,
      queryClient,
      storage,
      retryBackend: flakyCleanupIdb,
    });
    c.syncServerSession(session);
    await act(async () => {
      await Promise.resolve();
      await Promise.resolve();
    });

    confirmSessionClosed(50, storage);
    await act(async () => {
      await Promise.resolve();
      await Promise.resolve();
    });

    // Both IDB targets failed -> coordinator MUST NOT be evicted!
    expect(hasSessionCoordinatorForTests(50)).toBe(true);
    expect(getSessionCleanupStateForTests(50).cleanupState).toBe('failed');
    expect(getSessionCleanupStateForTests(50).pendingCleanupTargets).toEqual({
      localStorage: false,
      retryMetadata: true,
      idbDrafts: true,
    });

    // Creating a new controller for the same sessionId MUST be blocked
    expect(() =>
      getGymSessionController({
        sessionId: 50,
        queryClient,
        storage,
        retryBackend: flakyCleanupIdb,
      }),
    ).toThrow();
    await act(async () => {
      await Promise.resolve();
    });

    // Partial recovery: remove() succeeds, removeDrafts() still fails -> MUST NOT clear failure or evict!
    failRemoveRetry = false;
    expect(await retrySessionCleanup(50, storage)).toBe(false);
    expect(hasSessionCoordinatorForTests(50)).toBe(true);
    expect(getSessionCleanupStateForTests(50).cleanupState).toBe('failed');
    expect(getSessionCleanupStateForTests(50).cleanupError).toContain('remove drafts failed');
    expect(getSessionCleanupStateForTests(50).pendingCleanupTargets).toEqual({
      localStorage: false,
      retryMetadata: false,
      idbDrafts: true,
    });
    expect(() =>
      getGymSessionController({
        sessionId: 50,
        queryClient,
        storage,
        retryBackend: flakyCleanupIdb,
      }),
    ).toThrow();

    // Full recovery: removeDrafts() succeeds -> coordinator is evicted, and new controller sees ZERO old data!
    failRemoveDrafts = false;
    const retryCallsBefore = removeRetryCalls;
    expect(await retrySessionCleanup(50, storage)).toBe(true);
    // Already-cleaned retryMetadata target is NOT deleted redundantly
    expect(removeRetryCalls).toBe(retryCallsBefore);
    expect(removeDraftsCalls).toBeGreaterThanOrEqual(2);
    expect(hasSessionCoordinatorForTests(50)).toBe(false);

    const fresh = getGymSessionController({
      sessionId: 50,
      queryClient,
      storage,
      retryBackend: flakyCleanupIdb,
    });
    fresh.syncServerSession(session);
    await act(async () => {
      await Promise.resolve();
      await Promise.resolve();
    });
    expect(fresh.getSnapshot().pendingCount).toBe(0);
    expect(fresh.getSnapshot().isRateLimited).toBe(false);
  });

  it('F-04: localStorage removeItem failure blocks eviction and controller reuse until retrySessionCleanup succeeds', async () => {
    const queryClient = new QueryClient();
    const session = makeSession({ id: 50 });
    const rawMap = new Map<string, string>();
    let failRemoveItem = true;
    const flakyStorage: StorageLike = {
      get length() {
        return rawMap.size;
      },
      key: (i) => Array.from(rawMap.keys())[i] ?? null,
      getItem: (k) => rawMap.get(k) ?? null,
      setItem: (k, v) => {
        rawMap.set(k, v);
      },
      removeItem: (k) => {
        if (failRemoveItem) throw new Error('LS removeItem failed');
        rawMap.delete(k);
      },
    };

    const c = getGymSessionController({
      sessionId: 50,
      queryClient,
      storage: flakyStorage,
    });
    c.syncServerSession(session);
    await act(async () => {
      await Promise.resolve();
      await Promise.resolve();
    });
    c.updateSetFields(101, { actual_weight: 85 });

    confirmSessionClosed(50, flakyStorage);
    await act(async () => {
      await Promise.resolve();
      await Promise.resolve();
    });

    expect(hasSessionCoordinatorForTests(50)).toBe(true);
    expect(getSessionCleanupStateForTests(50).cleanupState).toBe('failed');
    expect(getSessionCleanupStateForTests(50).pendingCleanupTargets?.localStorage).toBe(true);
    expect(() =>
      getGymSessionController({ sessionId: 50, queryClient, storage: flakyStorage }),
    ).toThrow();

    failRemoveItem = false;
    expect(await retrySessionCleanup(50, flakyStorage)).toBe(true);
    expect(hasSessionCoordinatorForTests(50)).toBe(false);
    expect(rawMap.size).toBe(0);
  });

  it('F-04: waits for active IDB draft writer before removeDrafts() and prevents new draft writers after cleanup starts', async () => {
    const queryClient = new QueryClient();
    const session = makeSession({ id: 50 });
    const storage = createMemoryStorage();

    let resolveWrite!: (res: { ok: boolean; available: boolean; error: string | null }) => void;
    const events: string[] = [];
    const orderedIdb: RetryMetadataBackend = {
      isAvailable: () => true,
      async read() {
        return {
          kind: 'absent',
          available: true,
          found: false,
          corrupted: false,
          error: null,
          metadata: null,
        };
      },
      async write() {
        return { ok: true, available: true, error: null };
      },
      async remove() {
        events.push('removeRetry');
        return { ok: true, available: true, error: null };
      },
      async readDrafts() {
        return {
          available: true,
          found: false,
          corrupted: false,
          error: null,
          drafts: [],
          envelopeSeq: null,
        };
      },
      writeDrafts() {
        events.push('writeDrafts:start');
        return new Promise((resolve) => {
          resolveWrite = (res) => {
            events.push('writeDrafts:end');
            resolve(res);
          };
        });
      },
      async removeDrafts() {
        events.push('removeDrafts');
        return { ok: true, available: true, error: null };
      },
    };

    const c = getGymSessionController({
      sessionId: 50,
      queryClient,
      storage,
      retryBackend: orderedIdb,
    });
    c.syncServerSession(session);
    await act(async () => {
      await Promise.resolve();
      await Promise.resolve();
    });

    // Trigger an active writeDrafts()
    c.updateSetFields(101, { actual_weight: 92 });
    expect(events).toEqual(['writeDrafts:start']);

    // Close session while writeDrafts() is in-flight
    confirmSessionClosed(50, storage);
    await act(async () => {
      await Promise.resolve();
      await Promise.resolve();
    });

    // removeDrafts() MUST NOT have run yet!
    expect(events).toEqual(['writeDrafts:start']);
    expect(hasSessionCoordinatorForTests(50)).toBe(true);

    // Finish writeDrafts() -> now removeDrafts() runs AFTER writeDrafts:end, then coordinator evicts
    resolveWrite({ ok: true, available: true, error: null });
    await act(async () => {
      await Promise.resolve();
      await Promise.resolve();
      await Promise.resolve();
      await Promise.resolve();
    });

    expect(events).toEqual([
      'writeDrafts:start',
      'writeDrafts:end',
      'removeRetry',
      'removeDrafts',
    ]);
    expect(hasSessionCoordinatorForTests(50)).toBe(false);
  });

  it('F-04-1: unavailable IndexedDB + null localStorage keeps cleanup pending/failed, blocks eviction and controller reuse until recovered', async () => {
    const queryClient = new QueryClient();
    const session = makeSession({ id: 50 });

    let idbAvailable = false;
    let removeRetryCalls = 0;
    let removeDraftsCalls = 0;
    const recoveringIdb: RetryMetadataBackend = {
      isAvailable: () => idbAvailable,
      async read() {
        if (!idbAvailable) {
          return {
            kind: 'unavailable',
            available: false,
            found: false,
            corrupted: false,
            error: 'IDB unavailable',
            metadata: null,
          };
        }
        return {
          kind: 'absent',
          available: true,
          found: false,
          corrupted: false,
          error: null,
          metadata: null,
        };
      },
      async write() {
        return { ok: idbAvailable, available: idbAvailable, error: null };
      },
      async remove() {
        removeRetryCalls += 1;
        return { ok: idbAvailable, available: idbAvailable, error: null };
      },
      async readDrafts() {
        return {
          available: idbAvailable,
          found: false,
          corrupted: false,
          error: null,
          drafts: [],
          envelopeSeq: null,
        };
      },
      async writeDrafts() {
        return { ok: idbAvailable, available: idbAvailable, error: null };
      },
      async removeDrafts() {
        removeDraftsCalls += 1;
        return { ok: idbAvailable, available: idbAvailable, error: null };
      },
    };

    const c = getGymSessionController({
      sessionId: 50,
      queryClient,
      storage: null,
      retryBackend: recoveringIdb,
    });
    c.syncServerSession(session);
    await act(async () => {
      await Promise.resolve();
      await Promise.resolve();
    });

    confirmSessionClosed(50, null);
    await act(async () => {
      await Promise.resolve();
      await Promise.resolve();
    });

    // Unavailable storages MUST NOT be treated as completed cleanup!
    expect(hasSessionCoordinatorForTests(50)).toBe(true);
    expect(getSessionCleanupStateForTests(50).cleanupState).toBe('failed');
    expect(getSessionCleanupStateForTests(50).pendingCleanupTargets).toEqual({
      localStorage: true,
      retryMetadata: true,
      idbDrafts: true,
    });
    expect(() =>
      getGymSessionController({
        sessionId: 50,
        queryClient,
        storage: null,
        retryBackend: recoveringIdb,
      }),
    ).toThrow();

    // Even if localStorage recovers while IDB is still unavailable, cleanup stays failed
    const recoveredStorage = createMemoryStorage();
    expect(await retrySessionCleanup(50, recoveredStorage)).toBe(false);
    expect(hasSessionCoordinatorForTests(50)).toBe(true);
    expect(getSessionCleanupStateForTests(50).pendingCleanupTargets).toEqual({
      localStorage: false,
      retryMetadata: true,
      idbDrafts: true,
    });

    // Once IndexedDB also recovers -> retrySessionCleanup completes and evicts coordinator
    idbAvailable = true;
    expect(await retrySessionCleanup(50, recoveredStorage)).toBe(true);
    expect(removeRetryCalls).toBe(1);
    expect(removeDraftsCalls).toBe(1);
    expect(hasSessionCoordinatorForTests(50)).toBe(false);

    const fresh = getGymSessionController({
      sessionId: 50,
      queryClient,
      storage: recoveredStorage,
      retryBackend: recoveringIdb,
    });
    expect(fresh.getSnapshot().pendingCount).toBe(0);
  });
});
