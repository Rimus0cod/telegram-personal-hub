import '@testing-library/jest-dom/vitest';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { act, cleanup, fireEvent, render, renderHook, screen, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { I18nProvider } from '../../i18n-provider';
import ActiveSessionScreen from '../ActiveSessionScreen';
import { workoutKeys } from '../queryKeys';
import type { SessionDetail, SessionSet } from '../types';
import type { StorageLike } from './autosaveQueue';
import {
  beginSessionClose,
  disposeGymSessionController,
  getGymSessionController,
  hasSessionCoordinatorForTests,
  resetGymSessionControllersForTests,
} from './gymSessionStore';
import type {
  DraftsReadResult,
  PersistedDraftsRecord,
  PersistedRetryMetadata,
  RetryMetadataBackend,
} from './retryMetadataStore';
import { useGymSessionController } from './useGymSessionController';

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
    name: 'Силовая · День A',
    status: 'in_progress',
    started_at: '2026-12-10T11:55:00.000Z',
    finished_at: null,
    duration_seconds: null,
    notes: null,
    program_id: null,
    program_week_id: null,
    template_id: null,
    exercise_count: 1,
    planned_sets: 2,
    working_sets: 2,
    completed_sets: 0,
    planned_volume: 1440,
    actual_volume: 0,
    unknown_planned_sets: 0,
    unknown_actual_sets: 0,
    created_at: '2026-12-10T11:55:00.000Z',
    updated_at: '2026-12-10T11:55:00.000Z',
    exercises: [
      {
        id: 10,
        source_exercise_id: 1,
        exercise_name: 'Жим лёжа',
        sort_order: 1,
        status: 'pending',
        notes: null,
        sets: [
          makeSet({ id: 101, set_number: 1 }),
          makeSet({
            id: 102,
            set_number: 2,
            actual_reps: 8,
            actual_weight: 80,
            completed: true,
          }),
        ],
      },
    ],
    ...overrides,
  };
}

function jsonResponse(body: unknown, status = 200): Response {
  if (status === 204) {
    return new Response(null, { status: 204 });
  }
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'Content-Type': 'application/json' },
  });
}

function createQueryClient(session: SessionDetail | null = null): QueryClient {
  const qc = new QueryClient({
    defaultOptions: {
      queries: { retry: false },
    },
  });
  if (session) {
    qc.setQueryData(workoutKeys.sessions.active(), session);
    qc.setQueryData(workoutKeys.sessions.detail(session.id), session);
  }
  return qc;
}

describe('Workout 1.0.3b.4.3.3 — Dynamic Set Management & Lifecycle Integration', () => {
  beforeEach(() => {
    resetGymSessionControllersForTests();
    localStorage.clear();
    (window as Window & { Telegram?: unknown }).Telegram = {
      WebApp: { initData: 'test-init-data' },
    };
  });

  afterEach(() => {
    cleanup();
    vi.restoreAllMocks();
    resetGymSessionControllersForTests();
    localStorage.clear();
  });

  describe('Add Set & Idempotency', () => {
    it('adds a set via UI, prevents double-click duplicate POST, and updates cache immediately', async () => {
      const session = makeSession();
      const queryClient = createQueryClient(session);
      let resolvePost!: (res: Response) => void;
      const postPromise = new Promise<Response>((resolve) => {
        resolvePost = resolve;
      });
      let postCalls = 0;

      vi.spyOn(globalThis, 'fetch').mockImplementation((input, init) => {
        const url = String(input);
        const method = init?.method ?? 'GET';
        if (url.endsWith('/previous-results')) {
          return Promise.resolve(jsonResponse({ session_id: 50, items: [] }));
        }
        if (url.endsWith('/exercises/10/sets') && method === 'POST') {
          postCalls += 1;
          return postPromise;
        }
        return Promise.resolve(jsonResponse({}));
      });

      render(
        <QueryClientProvider client={queryClient}>
          <I18nProvider initial="ru">
            <ActiveSessionScreen session={session} onBack={vi.fn()} onClosed={vi.fn()} />
          </I18nProvider>
        </QueryClientProvider>,
      );

      const addButton = screen.getByRole('button', { name: 'Добавить подход' });
      fireEvent.click(addButton);
      fireEvent.click(addButton);

      await waitFor(() => {
        expect(postCalls).toBe(1);
      });
      expect(screen.getByRole('button', { name: 'Добавляем подход…' })).toBeDisabled();

      await act(async () => {
        resolvePost(
          jsonResponse(
            makeSet({
              id: 103,
              set_number: 3,
              target_reps_min: null,
              target_reps_max: null,
              target_weight: null,
              target_rir: null,
              rest_seconds: null,
            }),
            201,
          ),
        );
      });

      await waitFor(() => {
        expect(screen.getByText('#3')).toBeInTheDocument();
      });
      expect(postCalls).toBe(1);
      const cached = queryClient.getQueryData<SessionDetail>(workoutKeys.sessions.active());
      expect(cached?.exercises[0]?.sets.map((s) => s.id)).toEqual([101, 102, 103]);
    });

    it('deduplicates concurrent addSet calls, enforces operation_key+payload equality, and retries with same operation_key', async () => {
      const session = makeSession();
      const queryClient = createQueryClient(session);
      const sentBodies: Array<Record<string, unknown>> = [];
      let attempt = 0;

      vi.spyOn(globalThis, 'fetch').mockImplementation(async (input, init) => {
        const url = String(input);
        if (url.endsWith('/exercises/10/sets') && init?.method === 'POST') {
          attempt += 1;
          sentBodies.push(JSON.parse(String(init.body)));
          if (attempt === 1) {
            return jsonResponse({ detail: 'Server timeout' }, 504);
          }
          return jsonResponse(makeSet({ id: 104, set_number: 3 }), 201);
        }
        return jsonResponse({});
      });

      const controller = getGymSessionController({ sessionId: 50, queryClient });
      controller.syncServerSession(session);

      // Concurrent calls from two components share the same single POST.
      const [r1, r2] = await Promise.all([
        controller.addSet(10),
        controller.addSet(10),
      ]);
      expect(r1.ok).toBe(false);
      expect(r2.ok).toBe(false);
      expect(attempt).toBe(1);

      const snapshot = controller.getSnapshot();
      const opKey = snapshot.addSetStateByExercise[10]?.operationKey;
      expect(opKey).toBeTruthy();
      expect(snapshot.addSetStateByExercise[10]?.status).toBe('failed_ambiguous');

      // Same operation_key with changed payload MUST be rejected without sending a POST.
      const mismatch = await controller.addSet(10, {
        operationKey: opKey,
        payload: { set_type: 'warmup' },
      });
      expect(mismatch.ok).toBe(false);
      if (!mismatch.ok) {
        expect(mismatch.reason).toBe('payload_mismatch');
      }
      expect(attempt).toBe(1);

      // Retry uses exact same operation_key and same payload.
      const retryRes = await controller.retryAddSet(10);
      expect(retryRes.ok).toBe(true);
      expect(attempt).toBe(2);
      expect(sentBodies[0].operation_key).toBe(sentBodies[1].operation_key);
      expect(sentBodies[0].set_type).toBe(sentBodies[1].set_type);
    });

    it('survives controller dispose/recreate during in-flight Add Set and isolates late response after session switch', async () => {
      const sessionA = makeSession({ id: 50 });
      const sessionB = makeSession({ id: 51, name: 'Сессия B' });
      const queryClient = createQueryClient(sessionB);

      let resolvePost!: (res: Response) => void;
      let postCalls = 0;
      vi.spyOn(globalThis, 'fetch').mockImplementation((input, init) => {
        if (String(input).endsWith('/exercises/10/sets') && init?.method === 'POST') {
          postCalls += 1;
          return new Promise<Response>((resolve) => {
            resolvePost = resolve;
          });
        }
        return Promise.resolve(jsonResponse({}));
      });

      const controller1 = getGymSessionController({ sessionId: 50, queryClient });
      controller1.syncServerSession(sessionA);
      const p1 = controller1.addSet(10);
      await waitFor(() => {
        expect(postCalls).toBe(1);
      });

      // Dispose old controller while POST is in flight and recreate for session 50.
      disposeGymSessionController(50, { clearStorage: false });
      const controller2 = getGymSessionController({ sessionId: 50, queryClient });
      controller2.syncServerSession(sessionA);

      // New controller sees the in-flight op and does NOT send a duplicate POST.
      const p2 = controller2.addSet(10);
      expect(postCalls).toBe(1);

      resolvePost(jsonResponse(makeSet({ id: 105, set_number: 3 }), 201));
      const [res1, res2] = await Promise.all([p1, p2]);
      expect(res1.ok).toBe(true);
      expect(res2.ok).toBe(true);

      // Active cache points to sessionB (51), so sessionA's late response MUST NOT clobber sessionB.
      const activeCached = queryClient.getQueryData<SessionDetail>(workoutKeys.sessions.active());
      expect(activeCached?.id).toBe(51);
      expect(activeCached?.exercises[0]?.sets.some((s) => s.id === 105)).toBe(false);
    });
  });

  describe('Finish & Abandon Races with Structural Operations', () => {
    it('Finish waits for in-flight Add Set before calling POST /finish, and blocks Add Set once closing starts', async () => {
      const session = makeSession();
      const queryClient = createQueryClient(session);
      const events: string[] = [];
      let resolveAdd!: (res: Response) => void;

      vi.spyOn(globalThis, 'fetch').mockImplementation((input, init) => {
        const url = String(input);
        const method = init?.method ?? 'GET';
        if (url.endsWith('/previous-results')) {
          return Promise.resolve(jsonResponse({ session_id: 50, items: [] }));
        }
        if (url.endsWith('/exercises/10/sets') && method === 'POST') {
          events.push('add_start');
          return new Promise<Response>((resolve) => {
            resolveAdd = resolve;
          });
        }
        if (url.endsWith('/finish') && method === 'POST') {
          events.push('finish_post');
          return Promise.resolve(jsonResponse({ ...session, status: 'completed' }));
        }
        return Promise.resolve(jsonResponse({}));
      });

      const onClosed = vi.fn();
      const { result } = renderHook(
        () => useGymSessionController({ session }),
        {
          wrapper: ({ children }) => (
            <QueryClientProvider client={queryClient}>
              <I18nProvider initial="ru">{children}</I18nProvider>
            </QueryClientProvider>
          ),
        },
      );

      // Register Add Set first, wait until POST is in flight, then start Finish.
      let addPromise!: Promise<unknown>;
      act(() => {
        addPromise = result.current.addSet(10);
      });
      await waitFor(() => {
        expect(events).toEqual(['add_start']);
      });

      expect(beginSessionClose(50, 'finish')).toBe(true);
      const flushPromise = result.current.flushAll();

      // While Add Set is in flight, a new Add Set must be blocked immediately.
      const blockedAdd = await result.current.addSet(10);
      expect(blockedAdd.ok).toBe(false);
      if (!blockedAdd.ok) {
        expect(blockedAdd.reason).toBe('session_closing');
      }
      expect(events).toEqual(['add_start']);

      resolveAdd(jsonResponse(makeSet({ id: 106, set_number: 3 }), 201));
      await addPromise;
      const flushRes = await flushPromise;
      expect(flushRes.ok).toBe(true);
      expect(events).toEqual(['add_start']);
      expect(onClosed).not.toHaveBeenCalled();
    });

    it('Finish reconciles timed-out Add Set with same operation_key and aborts if reconciliation fails', async () => {
      const session = makeSession();
      const queryClient = createQueryClient(session);
      const opKeys: string[] = [];
      let addAttempt = 0;
      let finishCalls = 0;

      vi.spyOn(globalThis, 'fetch').mockImplementation(async (input, init) => {
        const url = String(input);
        const method = init?.method ?? 'GET';
        if (url.endsWith('/exercises/10/sets') && method === 'POST') {
          addAttempt += 1;
          const body = JSON.parse(String(init?.body ?? '{}')) as { operation_key: string };
          opKeys.push(body.operation_key);
          return jsonResponse({ detail: 'Gateway timeout' }, 504);
        }
        if (url.endsWith('/finish') && method === 'POST') {
          finishCalls += 1;
          return jsonResponse({ ...session, status: 'completed' });
        }
        return jsonResponse({});
      });

      const controller = getGymSessionController({ sessionId: 50, queryClient });
      controller.syncServerSession(session);

      const addRes = await controller.addSet(10);
      expect(addRes.ok).toBe(false);
      expect(controller.hasBlockingWorkForFinish()).toBe(true);

      expect(beginSessionClose(50, 'finish')).toBe(true);
      const flushRes = await controller.flushAll();
      expect(flushRes.ok).toBe(false);
      expect(addAttempt).toBe(2);
      expect(opKeys[0]).toBe(opKeys[1]);
      expect(finishCalls).toBe(0);
    });

    it('Abandon waits for in-flight Add Set, never flushes pending PATCH drafts, and clears only on confirmSessionClosed', async () => {
      const session = makeSession();
      const queryClient = createQueryClient(session);
      let resolveAdd!: (res: Response) => void;
      let patchCalls = 0;
      let abandonCalls = 0;

      vi.spyOn(globalThis, 'fetch').mockImplementation((input, init) => {
        const url = String(input);
        const method = init?.method ?? 'GET';
        if (url.endsWith('/previous-results')) {
          return Promise.resolve(jsonResponse({ session_id: 50, items: [] }));
        }
        if (url.endsWith('/exercises/10/sets') && method === 'POST') {
          return new Promise<Response>((resolve) => {
            resolveAdd = resolve;
          });
        }
        if (url.includes('/sets/') && method === 'PATCH') {
          patchCalls += 1;
          return Promise.resolve(jsonResponse(makeSet({ id: 101 })));
        }
        if (url.endsWith('/abandon') && method === 'POST') {
          abandonCalls += 1;
          return Promise.resolve(jsonResponse({ ...session, status: 'abandoned' }));
        }
        return Promise.resolve(jsonResponse({}));
      });

      const onClosed = vi.fn();
      render(
        <QueryClientProvider client={queryClient}>
          <I18nProvider initial="ru">
            <ActiveSessionScreen session={session} onBack={vi.fn()} onClosed={onClosed} />
          </I18nProvider>
        </QueryClientProvider>,
      );

      // Create a debounced local draft on set #1 (not yet sent).
      const weightInput = screen.getByLabelText('Фактический вес, подход #1');
      fireEvent.focus(weightInput);
      fireEvent.change(weightInput, { target: { value: '95' } });

      // Start Add Set and wait for POST to be in flight.
      fireEvent.click(screen.getByRole('button', { name: 'Добавить подход' }));
      await waitFor(() => {
        expect(typeof resolveAdd).toBe('function');
      });

      // Trigger Abandon while Add Set is in flight.
      fireEvent.click(screen.getByRole('button', { name: 'Отменить тренировку' }));
      const dialog = screen.getByRole('dialog');
      const confirmAbandon = dialog.querySelector('.workout-danger-button') as HTMLButtonElement;
      fireEvent.click(confirmAbandon);

      // Abandon must NOT fire before Add Set finishes.
      expect(abandonCalls).toBe(0);
      expect(patchCalls).toBe(0);

      await act(async () => {
        resolveAdd(jsonResponse(makeSet({ id: 107, set_number: 3 }), 201));
      });

      await waitFor(() => {
        expect(abandonCalls).toBe(1);
      });
      expect(patchCalls).toBe(0);
      expect(onClosed).toHaveBeenCalledWith(
        expect.objectContaining({ action: 'abandon', sessionId: 50 }),
      );
      expect(hasSessionCoordinatorForTests(50)).toBe(false);
    });
  });

  describe('Delete Set & No Resurrection', () => {
    it('deletes empty uncompleted set immediately, requires confirmation for completed set, and blocks duplicate DELETE', async () => {
      const session = makeSession();
      const queryClient = createQueryClient(session);
      let resolveDelete101!: (res: Response) => void;
      const deleteCalls: number[] = [];

      vi.spyOn(globalThis, 'fetch').mockImplementation((input, init) => {
        const url = String(input);
        const method = init?.method ?? 'GET';
        if (url.endsWith('/previous-results')) {
          return Promise.resolve(jsonResponse({ session_id: 50, items: [] }));
        }
        if (url.endsWith('/sets/101') && method === 'DELETE') {
          deleteCalls.push(101);
          return new Promise<Response>((resolve) => {
            resolveDelete101 = resolve;
          });
        }
        if (url.endsWith('/sets/102') && method === 'DELETE') {
          deleteCalls.push(102);
          return Promise.resolve(jsonResponse(null, 204));
        }
        return Promise.resolve(jsonResponse({}));
      });

      render(
        <QueryClientProvider client={queryClient}>
          <I18nProvider initial="ru">
            <ActiveSessionScreen session={session} onBack={vi.fn()} onClosed={vi.fn()} />
          </I18nProvider>
        </QueryClientProvider>,
      );

      // Set #2 is completed -> clicking Delete opens confirmation instead of sending DELETE.
      const del2 = screen.getByRole('button', { name: 'Удалить подход #2' });
      fireEvent.click(del2);
      expect(deleteCalls).toEqual([]);
      expect(screen.getByText('Удалить выполненный подход?')).toBeInTheDocument();

      // Confirm deletion of set #2.
      fireEvent.click(screen.getByRole('button', { name: 'Удалить' }));
      await waitFor(() => {
        expect(deleteCalls).toEqual([102]);
      });
      await waitFor(() => {
        expect(screen.queryByRole('button', { name: 'Удалить подход #2' })).not.toBeInTheDocument();
      });

      // Set #1 is empty & uncompleted -> clicking Delete sends DELETE immediately; second click is blocked.
      const del1 = screen.getByRole('button', { name: 'Удалить подход #1' });
      fireEvent.click(del1);
      fireEvent.click(del1);
      expect(deleteCalls).toEqual([102, 101]);
      expect(screen.getByText('Удаление…')).toBeInTheDocument();

      await act(async () => {
        resolveDelete101(jsonResponse(null, 204));
      });
      await waitFor(() => {
        expect(screen.queryByRole('button', { name: 'Удалить подход #1' })).not.toBeInTheDocument();
      });
    });

    it('never blindly retries DELETE on timeout; reconciles via GET and prevents resurrection from late PATCH or stale prop', async () => {
      const session = makeSession();
      const queryClient = createQueryClient(session);
      let deleteCalls = 0;
      let getDetailCalls = 0;

      vi.spyOn(globalThis, 'fetch').mockImplementation(async (input, init) => {
        const url = String(input);
        const method = init?.method ?? 'GET';
        if (url.endsWith('/sets/101') && method === 'DELETE') {
          deleteCalls += 1;
          return jsonResponse({ detail: 'Timeout' }, 504);
        }
        if (url.endsWith('/sessions/50') && method === 'GET') {
          getDetailCalls += 1;
          if (getDetailCalls === 1) {
            // Reconciliation GET also fails first -> ambiguous_unresolved
            return jsonResponse({ detail: 'Offline' }, 503);
          }
          // Second reconciliation GET shows set 101 was actually deleted on server!
          return jsonResponse({
            ...session,
            exercises: [
              {
                ...session.exercises[0],
                sets: [session.exercises[0].sets[1]],
              },
            ],
          });
        }
        return jsonResponse({});
      });

      const controller = getGymSessionController({ sessionId: 50, queryClient });
      controller.syncServerSession(session);

      const res = await controller.deleteSet(101);
      expect(res.ok).toBe(false);
      expect(deleteCalls).toBe(1);
      expect(getDetailCalls).toBe(1);
      expect(controller.getSnapshot().deleteSetStateById[101]?.status).toBe('ambiguous_unresolved');
      expect(controller.hasBlockingWorkForFinish()).toBe(true);

      // Re-calling deleteSet while ambiguous_unresolved MUST NOT retry DELETE.
      const blocked = await controller.deleteSet(101);
      expect(blocked.ok).toBe(false);
      expect(deleteCalls).toBe(1);

      // Manual reconcile via GET confirms deletion without another DELETE.
      const reconciled = await controller.reconcileDeleteSet(101);
      expect(reconciled.ok).toBe(true);
      expect(deleteCalls).toBe(1);
      expect(getDetailCalls).toBe(2);

      // Stale serverSession prop containing set 101 MUST NOT resurrect it!
      controller.syncServerSession(session);
      const effective = controller.getEffectiveSession(session);
      expect(effective.exercises[0]?.sets.some((s) => s.id === 101)).toBe(false);
    });
  });

  describe('Audit Remediation — F-33-01, F-33-02, F-33-03', () => {
    it('F-33-01: Finish does NOT retry in-flight Add Set that fails with 429 Retry-After', async () => {
      const session = makeSession();
      const queryClient = createQueryClient(session);
      let resolveAdd!: (res: Response) => void;
      let addCalls = 0;
      let finishCalls = 0;

      vi.spyOn(globalThis, 'fetch').mockImplementation((input, init) => {
        const url = String(input);
        const method = init?.method ?? 'GET';
        if (url.endsWith('/exercises/10/sets') && method === 'POST') {
          addCalls += 1;
          return new Promise<Response>((resolve) => {
            resolveAdd = resolve;
          });
        }
        if (url.endsWith('/finish') && method === 'POST') {
          finishCalls += 1;
          return Promise.resolve(jsonResponse({ ...session, status: 'completed' }));
        }
        return Promise.resolve(jsonResponse({}));
      });

      const controller = getGymSessionController({ sessionId: 50, queryClient });
      controller.syncServerSession(session);

      // Start Add Set (in-flight), wait for POST, then start Finish before 429 arrives.
      const addPromise = controller.addSet(10);
      await waitFor(() => {
        expect(addCalls).toBe(1);
      });
      expect(beginSessionClose(50, 'finish')).toBe(true);
      const flushPromise = controller.flushAll();

      // In-flight Add Set responds with 429 + Retry-After.
      resolveAdd(
        new Response(JSON.stringify({ detail: 'Rate limit exceeded' }), {
          status: 429,
          headers: {
            'Content-Type': 'application/json',
            'Retry-After': '10',
          },
        }),
      );

      await addPromise;
      const flushRes = await flushPromise;
      expect(flushRes.ok).toBe(false);
      expect(flushRes.reason).toBe('rate_limited');
      expect(addCalls).toBe(1);
      expect(finishCalls).toBe(0);
      expect(controller.getSnapshot().isRateLimited).toBe(true);
    });

    it('F-33-02: 429 on DELETE reconciliation GET persists Retry-After and blocks manual reconcile and Finish', async () => {
      const session = makeSession();
      const queryClient = createQueryClient(session);
      let deleteCalls = 0;
      let getDetailCalls = 0;

      vi.spyOn(globalThis, 'fetch').mockImplementation(async (input, init) => {
        const url = String(input);
        const method = init?.method ?? 'GET';
        if (url.endsWith('/sets/101') && method === 'DELETE') {
          deleteCalls += 1;
          return jsonResponse({ detail: 'Timeout' }, 504);
        }
        if (url.endsWith('/sessions/50') && method === 'GET') {
          getDetailCalls += 1;
          return new Response(JSON.stringify({ detail: 'Rate limit exceeded' }), {
            status: 429,
            headers: {
              'Content-Type': 'application/json',
              'Retry-After': '15',
            },
          });
        }
        return jsonResponse({});
      });

      const controller = getGymSessionController({ sessionId: 50, queryClient });
      controller.syncServerSession(session);

      const delRes = await controller.deleteSet(101);
      expect(delRes.ok).toBe(false);
      if (!delRes.ok) {
        expect(delRes.reason).toBe('rate_limited');
      }
      expect(deleteCalls).toBe(1);
      expect(getDetailCalls).toBe(1);
      expect(controller.getSnapshot().isRateLimited).toBe(true);
      expect(controller.getSnapshot().pausedUntilMs).not.toBeNull();
      expect(controller.getSnapshot().deleteSetStateById[101]?.status).toBe('ambiguous_unresolved');

      // Manual reconcile and Finish must both be blocked during Retry-After without sending GET/DELETE.
      const manualReconcile = await controller.reconcileDeleteSet(101);
      expect(manualReconcile.ok).toBe(false);
      if (!manualReconcile.ok) {
        expect(manualReconcile.reason).toBe('rate_limited');
      }
      expect(getDetailCalls).toBe(1);
      expect(deleteCalls).toBe(1);

      expect(beginSessionClose(50, 'finish')).toBe(true);
      const flushRes = await controller.flushAll();
      expect(flushRes.ok).toBe(false);
      expect(flushRes.reason).toBe('rate_limited');
      expect(getDetailCalls).toBe(1);
      expect(deleteCalls).toBe(1);
    });

    it('F-33-03: persists ambiguous Add Set operation_key across full reload and reuses it on retry/Add/Finish', async () => {
      const session = makeSession();
      const queryClient1 = createQueryClient(session);
      const sentOperationKeys: string[] = [];
      let attempt = 0;

      vi.spyOn(globalThis, 'fetch').mockImplementation(async (input, init) => {
        const url = String(input);
        const method = init?.method ?? 'GET';
        if (url.endsWith('/exercises/10/sets') && method === 'POST') {
          attempt += 1;
          const body = JSON.parse(String(init?.body ?? '{}')) as { operation_key: string };
          sentOperationKeys.push(body.operation_key);
          if (attempt === 1) {
            return jsonResponse({ detail: 'Gateway timeout' }, 504);
          }
          return jsonResponse(makeSet({ id: 199, set_number: 3 }), 201);
        }
        return jsonResponse({});
      });

      const controller1 = getGymSessionController({ sessionId: 50, queryClient: queryClient1 });
      controller1.syncServerSession(session);
      const firstRes = await controller1.addSet(10);
      expect(firstRes.ok).toBe(false);
      expect(sentOperationKeys).toHaveLength(1);

      // Simulate full page reload: clear all in-memory coordinators/controllers while keeping localStorage.
      resetGymSessionControllersForTests();

      const queryClient2 = createQueryClient(session);
      const controller2 = getGymSessionController({ sessionId: 50, queryClient: queryClient2 });
      controller2.syncServerSession(session);

      expect(controller2.getSnapshot().addSetStateByExercise[10]?.status).toBe('failed_ambiguous');
      expect(controller2.getSnapshot().addSetStateByExercise[10]?.operationKey).toBe(
        sentOperationKeys[0],
      );
      expect(controller2.hasBlockingWorkForFinish()).toBe(true);

      // Clicking Add Set after reload reuses the exact persisted operation_key!
      const afterReloadRes = await controller2.addSet(10);
      expect(afterReloadRes.ok).toBe(true);
      expect(sentOperationKeys).toHaveLength(2);
      expect(sentOperationKeys[1]).toBe(sentOperationKeys[0]);
    });

    it('F-33-03a: blocks Add Set POST when both localStorage and IDB fail to persist operation_key, and persists via IDB when localStorage fails', async () => {
      const session = makeSession();
      const queryClient1 = createQueryClient(session);
      const failingStorage: StorageLike = {
        getItem: () => null,
        setItem: () => {
          throw new Error('QuotaExceededError');
        },
        removeItem: () => undefined,
      };
      let postCalls = 0;
      const sentOperationKeys: string[] = [];

      vi.spyOn(globalThis, 'fetch').mockImplementation(async (input, init) => {
        const url = String(input);
        const method = init?.method ?? 'GET';
        if (url.endsWith('/exercises/10/sets') && method === 'POST') {
          postCalls += 1;
          const body = JSON.parse(String(init?.body ?? '{}')) as { operation_key: string };
          sentOperationKeys.push(body.operation_key);
          if (postCalls === 1) {
            return jsonResponse({ detail: 'Gateway timeout' }, 504);
          }
          return jsonResponse(makeSet({ id: 250, set_number: 3 }), 201);
        }
        return jsonResponse({});
      });

      // Case 1: Both localStorage and IDB unavailable -> Add Set MUST NOT send POST!
      const unavailableIdb: RetryMetadataBackend = {
        isAvailable: () => false,
        read: async () => ({
          kind: 'unavailable',
          available: false,
          found: false,
          corrupted: false,
          error: 'No IDB',
          metadata: null,
        }),
        write: async () => ({ ok: false, available: false, error: 'No IDB' }),
        remove: async () => ({ ok: false, available: false, error: 'No IDB' }),
      };
      const brokenController = getGymSessionController({
        sessionId: 50,
        queryClient: queryClient1,
        storage: failingStorage,
        retryBackend: unavailableIdb,
      });
      brokenController.syncServerSession(session);
      const blockedRes = await brokenController.addSet(10);
      expect(blockedRes.ok).toBe(false);
      if (!blockedRes.ok) {
        expect(blockedRes.reason).toBe('persistence_corrupted');
      }
      expect(postCalls).toBe(0);

      // Case 2: localStorage fails, but IDB drafts store is available -> persists operation_key in IDB and survives reload!
      resetGymSessionControllersForTests();
      const idbDrafts = new Map<number, PersistedDraftsRecord>();
      const idbBackend: RetryMetadataBackend = {
        isAvailable: () => true,
        read: async () => ({
          kind: 'absent',
          available: true,
          found: false,
          corrupted: false,
          error: null,
          metadata: null,
        }),
        write: async () => ({ ok: true, available: true, error: null }),
        remove: async () => ({ ok: true, available: true, error: null }),
        readDrafts: async (sessionId): Promise<DraftsReadResult> => {
          const rec = idbDrafts.get(sessionId);
          return {
            available: true,
            found: Boolean(rec),
            corrupted: false,
            error: null,
            drafts: rec ? rec.drafts : [],
            envelopeSeq: rec ? rec.envelopeSeq : null,
            ...(rec?.extraFields ? { extraFields: rec.extraFields } : {}),
          };
        },
        writeDrafts: async (sessionId, record) => {
          idbDrafts.set(sessionId, record);
          return { ok: true, available: true, error: null };
        },
        removeDrafts: async (sessionId) => {
          idbDrafts.delete(sessionId);
          return { ok: true, available: true, error: null };
        },
      };

      const controller1 = getGymSessionController({
        sessionId: 50,
        queryClient: createQueryClient(session),
        storage: failingStorage,
        retryBackend: idbBackend,
      });
      controller1.syncServerSession(session);
      const firstRes = await controller1.addSet(10);
      expect(firstRes.ok).toBe(false);
      expect(postCalls).toBe(1);
      expect(idbDrafts.get(50)?.extraFields?.pendingStructuralAdds).toBeTruthy();

      // Reload with same IDB backend and failing localStorage.
      resetGymSessionControllersForTests();
      const controller2 = getGymSessionController({
        sessionId: 50,
        queryClient: createQueryClient(session),
        storage: failingStorage,
        retryBackend: idbBackend,
      });
      controller2.syncServerSession(session);
      const retryRes = await controller2.addSet(10);
      expect(retryRes.ok).toBe(true);
      expect(postCalls).toBe(2);
      expect(sentOperationKeys[1]).toBe(sentOperationKeys[0]);
    });

    it('F-33-04: blocks addSet and deleteSet until async Retry-After hydration completes and enforces restored IDB deadline', async () => {
      const session = makeSession();
      const queryClient = createQueryClient(session);
      let networkCalls = 0;

      vi.spyOn(globalThis, 'fetch').mockImplementation(async () => {
        networkCalls += 1;
        return jsonResponse({});
      });

      let resolveRead!: (res: {
        kind: 'valid_deadline';
        available: true;
        found: true;
        corrupted: false;
        error: null;
        metadata: PersistedRetryMetadata;
      }) => void;

      const delayedIdb: RetryMetadataBackend = {
        isAvailable: () => true,
        read: () =>
          new Promise((resolve) => {
            resolveRead = resolve;
          }),
        write: async () => ({ ok: true, available: true, error: null }),
        remove: async () => ({ ok: true, available: true, error: null }),
      };

      const controller = getGymSessionController({
        sessionId: 50,
        queryClient,
        retryBackend: delayedIdb,
      });
      controller.syncServerSession(session);

      // Call addSet and deleteSet BEFORE IDB Retry-After hydration resolves.
      const addPromise = controller.addSet(10);
      const delPromise = controller.deleteSet(101);
      expect(networkCalls).toBe(0);

      // Resolve IDB hydration with an active Retry-After deadline (+15s).
      resolveRead({
        kind: 'valid_deadline',
        available: true,
        found: true,
        corrupted: false,
        error: null,
        metadata: {
          version: 1,
          sessionId: 50,
          rateLimitUntilMs: Date.now() + 15_000,
          rateLimitMessage: 'Rate limited in IDB',
          rateLimitOverflowError: null,
          updatedAt: Date.now(),
          writeSeq: 1,
        },
      });

      const [addRes, delRes] = await Promise.all([addPromise, delPromise]);
      expect(networkCalls).toBe(0);
      expect(addRes.ok).toBe(false);
      if (!addRes.ok) {
        expect(addRes.reason).toBe('rate_limited');
      }
      expect(delRes.ok).toBe(false);
      if (!delRes.ok) {
        expect(delRes.reason).toBe('rate_limited');
      }
    });
  });
});
