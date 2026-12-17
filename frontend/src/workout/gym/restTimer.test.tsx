import '@testing-library/jest-dom/vitest';
import { useEffect, useState } from 'react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { act, cleanup, fireEvent, render, renderHook, screen, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { I18nProvider } from '../../i18n-provider';
import ActiveSessionScreen from '../ActiveSessionScreen';
import { workoutKeys } from '../queryKeys';
import type { SessionDetail, SessionSet } from '../types';
import type { StorageLike } from './autosaveQueue';
import { resetGymSessionControllersForTests } from './gymSessionStore';
import {
  loadRestTimerSettings,
  loadRestTimerState,
  REST_TIMER_SETTINGS_STORAGE_KEY,
  restTimerStateStorageKey,
  saveRestTimerState,
} from './restTimerPersistence';
import * as native from '../../native/timerNotification';
import { useRestTimer } from './useRestTimer';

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
    actual_reps: 8,
    actual_weight: 80,
    actual_rir: null,
    actual_rpe: null,
    completed: false,
    completed_at: null,
    rest_seconds: 60,
    notes: null,
    ...overrides,
  };
}

function makeSession(overrides: Partial<SessionDetail> = {}): SessionDetail {
  return {
    id: 50,
    name: 'Тренировка A',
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
    planned_volume: 1280,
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
          makeSet({ id: 101, set_number: 1, rest_seconds: 60 }),
          makeSet({ id: 102, set_number: 2, rest_seconds: null }),
        ],
      },
    ],
    ...overrides,
  };
}

function jsonResponse(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'Content-Type': 'application/json' },
  });
}

describe('Workout 1.0.3b.4.4 — Rest Timer', () => {
  beforeEach(() => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date('2026-12-10T12:00:00.000Z'));
    resetGymSessionControllersForTests();
    localStorage.clear();
    (window as Window & { Telegram?: unknown }).Telegram = {
      WebApp: { initData: 'test-init-data' },
    };
  });

  afterEach(() => {
    cleanup();
    vi.useRealTimers();
    vi.restoreAllMocks();
    resetGymSessionControllersForTests();
    localStorage.clear();
  });

  it('updates Android alert settings without moving the running deadline',async()=>{
    vi.spyOn(native,'isNativeAndroid').mockReturnValue(true);
    vi.spyOn(native,'checkTimerNotificationCapabilities').mockResolvedValue({
      isNativeAndroid:true,notifications:'granted',exactAlarm:'granted',
    });
    vi.spyOn(native,'cancelRestTimerNotification').mockResolvedValue(undefined);
    const schedule=vi.spyOn(native,'scheduleRestTimerNotification').mockResolvedValue({ok:true,scheduledAt:1});
    const initial=makeSession();
    const {result,rerender}=renderHook(({session})=>useRestTimer({session,notificationTitle:'Отдых завершён'}),
      {initialProps:{session:initial}});
    await act(async()=>{await Promise.resolve()});
    const next=makeSession();
    next.exercises[0].sets[0].completed=true;
    next.exercises[0].sets[0].completed_at=new Date().toISOString();
    rerender({session:next});
    await act(async()=>{await Promise.resolve()});
    const first=schedule.mock.calls[0][0];
    expect(first.title).toBe('Отдых завершён');
    expect(first.body).toContain('Жим лёжа');
    act(()=>result.current.updateAlertSettings({soundEnabled:!first.soundEnabled}));
    expect(schedule).toHaveBeenCalledTimes(2);
    expect(schedule.mock.calls[1][0]).toMatchObject({deadlineAt:first.deadlineAt,soundEnabled:!first.soundEnabled});
    act(()=>result.current.pause());
    expect(native.cancelRestTimerNotification).toHaveBeenCalled();
  });

  it('starts after confirmed false -> true Complete, ignores rerender/reconciliation/Uncomplete, and does not reset on second Complete', () => {
    const initial = makeSession();
    const { result, rerender } = renderHook(
      ({ session }) => useRestTimer({ session }),
      { initialProps: { session: initial } },
    );

    expect(result.current.status).toBe('idle');

    // Rerender with same incomplete session -> stays idle.
    rerender({ session: { ...initial } });
    expect(result.current.status).toBe('idle');

    // Confirmed Complete on set #1 (rest_seconds: 60).
    const completed1 = makeSession({
      exercises: [
        {
          ...initial.exercises[0],
          sets: [
            makeSet({
              id: 101,
              set_number: 1,
              rest_seconds: 60,
              completed: true,
              completed_at: '2026-12-10T12:00:00.000Z',
            }),
            makeSet({ id: 102, set_number: 2, rest_seconds: null }),
          ],
        },
      ],
    });
    rerender({ session: completed1 });

    expect(result.current.status).toBe('running');
    expect(result.current.durationSeconds).toBe(60);
    expect(result.current.remainingSeconds).toBe(60);
    expect(result.current.setId).toBe(101);

    // Advance 15s, then complete set #2 while timer is still running -> MUST NOT reset/restart active timer!
    act(() => {
      vi.advanceTimersByTime(15_000);
    });
    expect(result.current.remainingSeconds).toBe(45);

    const completed2 = makeSession({
      exercises: [
        {
          ...initial.exercises[0],
          sets: [
            completed1.exercises[0].sets[0],
            makeSet({
              id: 102,
              set_number: 2,
              rest_seconds: null,
              completed: true,
              completed_at: '2026-12-10T12:00:15.000Z',
            }),
          ],
        },
      ],
    });
    rerender({ session: completed2 });
    expect(result.current.status).toBe('running');
    expect(result.current.setId).toBe(101);
    expect(result.current.remainingSeconds).toBe(45);

    // Rerender / reconciliation with same completed sets does not restart.
    rerender({ session: { ...completed2 } });
    expect(result.current.remainingSeconds).toBe(45);

    // Uncompleting another set (#2) does not reset the running timer for set #1.
    const uncompletedOther = makeSession({
      exercises: [
        {
          ...initial.exercises[0],
          sets: [
            completed1.exercises[0].sets[0],
            makeSet({ id: 102, set_number: 2, rest_seconds: null, completed: false }),
          ],
        },
      ],
    });
    rerender({ session: uncompletedOther });
    expect(result.current.status).toBe('running');
    expect(result.current.remainingSeconds).toBe(45);

    // Uncompleting the set that started the timer (#1) cancels the active rest timer.
    const uncompletedTimerSet = makeSession({
      exercises: [
        {
          ...initial.exercises[0],
          sets: [
            makeSet({ id: 101, set_number: 1, rest_seconds: 60, completed: false }),
            makeSet({ id: 102, set_number: 2, rest_seconds: null, completed: false }),
          ],
        },
      ],
    });
    rerender({ session: uncompletedTimerSet });
    expect(result.current.status).toBe('idle');
  });

  it('supports Pause, Resume, Skip, deadline completion, and background visibilitychange wakeup', () => {
    const initial = makeSession();
    const { result, rerender } = renderHook(
      ({ session }) => useRestTimer({ session }),
      { initialProps: { session: initial } },
    );

    rerender({
      session: makeSession({
        exercises: [
          {
            ...initial.exercises[0],
            sets: [
              makeSet({
                id: 101,
                set_number: 1,
                rest_seconds: 60,
                completed: true,
                completed_at: '2026-12-10T12:00:00.000Z',
              }),
              initial.exercises[0].sets[1],
            ],
          },
        ],
      }),
    });

    act(() => {
      vi.advanceTimersByTime(10_000);
    });
    expect(result.current.remainingSeconds).toBe(50);

    // Pause
    act(() => {
      result.current.pause();
    });
    expect(result.current.status).toBe('paused');
    expect(result.current.remainingSeconds).toBe(50);

    // Time passing while paused must NOT decrement remainingSeconds.
    act(() => {
      vi.advanceTimersByTime(30_000);
    });
    expect(result.current.remainingSeconds).toBe(50);

    // Resume
    act(() => {
      result.current.resume();
    });
    expect(result.current.status).toBe('running');
    expect(result.current.remainingSeconds).toBe(50);

    // Simulate background suspend: system clock jumps +60s and visibilitychange fires.
    act(() => {
      vi.setSystemTime(Date.now() + 60_000);
      Object.defineProperty(document, 'visibilityState', {
        configurable: true,
        value: 'visible',
      });
      document.dispatchEvent(new Event('visibilitychange'));
    });

    expect(result.current.status).toBe('completed');
    expect(result.current.remainingSeconds).toBe(0);

    // Dismiss completed -> idle
    act(() => {
      result.current.dismissCompleted();
    });
    expect(result.current.status).toBe('idle');

    // Skip from running -> idle
    rerender({
      session: makeSession({
        exercises: [
          {
            ...initial.exercises[0],
            sets: [
              makeSet({ id: 101, set_number: 1, completed: true }),
              makeSet({
                id: 102,
                set_number: 2,
                rest_seconds: null,
                completed: true,
                completed_at: '2026-12-10T12:02:00.000Z',
              }),
            ],
          },
        ],
      }),
    });
    expect(result.current.status).toBe('running');
    expect(result.current.durationSeconds).toBe(90);

    act(() => {
      result.current.skip();
    });
    expect(result.current.status).toBe('idle');
  });

  it('respects rest_seconds === 0 (never falls back to default) and persists default duration changes', () => {
    const initial = makeSession({
      exercises: [
        {
          id: 10,
          source_exercise_id: 1,
          exercise_name: 'Разминка',
          sort_order: 1,
          status: 'pending',
          notes: null,
          sets: [makeSet({ id: 101, set_number: 1, rest_seconds: 0 })],
        },
      ],
    });
    const { result, rerender } = renderHook(
      ({ session }) => useRestTimer({ session }),
      { initialProps: { session: initial } },
    );

    act(() => {
      result.current.updateDefaultRestSeconds(120);
    });
    expect(result.current.defaultRestSeconds).toBe(120);
    expect(loadRestTimerSettings().value).toBe(120);

    // Completing set with explicit rest_seconds: 0 MUST NOT use 120s default.
    rerender({
      session: makeSession({
        exercises: [
          {
            ...initial.exercises[0],
            sets: [
              makeSet({
                id: 101,
                set_number: 1,
                rest_seconds: 0,
                completed: true,
                completed_at: '2026-12-10T12:00:00.000Z',
              }),
            ],
          },
        ],
      }),
    });
    expect(result.current.status).toBe('idle');
  });

  it('restores state after reload, handles corrupted/unknown persistence, isolates session A -> B, and cleans up listeners on unmount', () => {
    const now = Date.now();
    saveRestTimerState({
      version: 1,
      sessionId: 50,
      setId: 101,
      setNumber: 1,
      exerciseName: 'Жим лёжа',
      status: 'running',
      durationSeconds: 90,
      deadlineAt: now + 40_000,
      remainingMs: null,
      triggeredSetKeys: ['101:2026-12-10T11:59:10.000Z'],
      updatedAt: now,
    });

    const sessionA = makeSession({
      id: 50,
      exercises: [
        {
          id: 10,
          source_exercise_id: 1,
          exercise_name: 'Жим лёжа',
          sort_order: 1,
          status: 'completed',
          notes: null,
          sets: [
            makeSet({
              id: 101,
              set_number: 1,
              completed: true,
              completed_at: '2026-12-10T11:59:10.000Z',
            }),
          ],
        },
      ],
    });

    const removeDocSpy = vi.spyOn(document, 'removeEventListener');
    const clearIntSpy = vi.spyOn(window, 'clearInterval');

    const { result, rerender, unmount } = renderHook(
      ({ session }) => useRestTimer({ session }),
      { initialProps: { session: sessionA } },
    );

    // Restored running timer with 40s left, without re-triggering for already-completed set 101.
    expect(result.current.status).toBe('running');
    expect(result.current.remainingSeconds).toBe(40);

    // Switch to session B -> must not show A's timer.
    const sessionB = makeSession({ id: 51, name: 'Сессия B' });
    rerender({ session: sessionB });
    expect(result.current.status).toBe('idle');

    unmount();
    expect(removeDocSpy).toHaveBeenCalledWith('visibilitychange', expect.any(Function));
    expect(clearIntSpy).toHaveBeenCalled();

    // Corrupted / unknown version persistence falls back safely to idle.
    localStorage.setItem(restTimerStateStorageKey(52), '{"version":999,"sessionId":52}');
    localStorage.setItem(REST_TIMER_SETTINGS_STORAGE_KEY, '{broken-json');
    expect(loadRestTimerState(52).value.status).toBe('idle');
    expect(loadRestTimerSettings().value).toBe(90);
  });

  it('reports storage read failures on mount before the user interacts with the timer', () => {
    const failingStorage: StorageLike = {
      getItem: () => {
        throw new Error('SecurityError');
      },
      setItem: () => {
        throw new Error('QuotaExceededError');
      },
      removeItem: () => undefined,
    };
    const initial = makeSession();
    const { result, rerender } = renderHook(
      ({ session }) => useRestTimer({ session, storage: failingStorage }),
      { initialProps: { session: initial } },
    );

    expect(result.current.storageError).toBeTruthy();

    rerender({
      session: makeSession({
        exercises: [
          {
            ...initial.exercises[0],
            sets: [
              makeSet({ id: 101, set_number: 1, rest_seconds: 60, completed: true }),
              initial.exercises[0].sets[1],
            ],
          },
        ],
      }),
    });

    expect(result.current.status).toBe('running');
    expect(result.current.storageError).toBeTruthy();
  });

  it('integration: does not start on failed Complete, starts on confirmed Complete, preserves on failed Finish, clears on confirmed Finish, and renders RU/UK/EN', async () => {
    vi.useRealTimers();
    const session = makeSession();
    const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    queryClient.setQueryData(workoutKeys.sessions.active(), session);

    let completeAttempt = 0;
    let finishAttempt = 0;

    vi.spyOn(globalThis, 'fetch').mockImplementation(async (input, init) => {
      const url = String(input);
      const method = init?.method ?? 'GET';
      if (url.endsWith('/previous-results')) {
        return jsonResponse({ session_id: 50, items: [] });
      }
      if (url.endsWith('/sets/101/complete') && method === 'POST') {
        completeAttempt += 1;
        if (completeAttempt === 1) {
          return jsonResponse({ detail: 'Validation error' }, 422);
        }
        return jsonResponse(
          makeSet({
            id: 101,
            set_number: 1,
            rest_seconds: 60,
            completed: true,
            completed_at: '2026-12-10T12:00:00.000Z',
          }),
        );
      }
      if (url.endsWith('/finish') && method === 'POST') {
        finishAttempt += 1;
        if (finishAttempt === 1) {
          return jsonResponse({ detail: 'Server error' }, 500);
        }
        return jsonResponse({ ...session, status: 'completed' });
      }
      return jsonResponse({});
    });

    const onClosed = vi.fn();
    const { rerender } = render(
      <QueryClientProvider client={queryClient}>
        <I18nProvider initial="ru">
          <ActiveSessionScreen session={session} onBack={vi.fn()} onClosed={onClosed} />
        </I18nProvider>
      </QueryClientProvider>,
    );

    // 1. Failed Complete -> timer MUST remain idle!
    fireEvent.click(screen.getByRole('button', { name: 'Отметить подход #1 выполненным' }));
    await act(async () => {
      await new Promise((r) => setTimeout(r, 30));
    });
    expect(screen.getByText(/Отдых по умолчанию:/)).toBeInTheDocument();

    // 2. Retry validation-blocked Complete -> succeeds and starts timer!
    fireEvent.click(screen.getAllByRole('button', { name: 'Повторить отправку' })[0]);
    await act(async () => {
      await new Promise((r) => setTimeout(r, 30));
    });
    const updatedActive = queryClient.getQueryData<SessionDetail>(workoutKeys.sessions.active())!;
    rerender(
      <QueryClientProvider client={queryClient}>
        <I18nProvider initial="ru">
          <ActiveSessionScreen session={updatedActive} onBack={vi.fn()} onClosed={onClosed} />
        </I18nProvider>
      </QueryClientProvider>,
    );
    expect(screen.getByRole('timer')).toBeInTheDocument();
    expect(localStorage.getItem(restTimerStateStorageKey(50))).not.toBeNull();

    // 3. Failed Finish -> timer recovery state MUST be preserved in localStorage!
    fireEvent.click(screen.getByRole('button', { name: 'Завершить тренировку' }));
    const dialog1 = screen.getByRole('dialog');
    fireEvent.click(dialog1.querySelector('.primary-button') as HTMLButtonElement);
    await act(async () => {
      await new Promise((r) => setTimeout(r, 30));
    });
    expect(onClosed).not.toHaveBeenCalled();
    expect(localStorage.getItem(restTimerStateStorageKey(50))).not.toBeNull();

    // 4. Confirmed Finish -> timer recovery state MUST be cleared!
    fireEvent.click(screen.getByRole('button', { name: 'Повторить' }));
    await act(async () => {
      await new Promise((r) => setTimeout(r, 30));
    });
    expect(onClosed).toHaveBeenCalledTimes(1);
    expect(localStorage.getItem(restTimerStateStorageKey(50))).toBeNull();

    cleanup();

    // 5. RU / UK / EN rendering
    for (const [lang, expectedText] of [
      ['ru', 'Отдых по умолчанию:'],
      ['uk', 'Відпочинок за замовчуванням:'],
      ['en', 'Default rest:'],
    ] as const) {
      resetGymSessionControllersForTests();
      const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
      render(
        <QueryClientProvider client={qc}>
          <I18nProvider initial={lang}>
            <ActiveSessionScreen session={makeSession({ id: 70 })} onBack={vi.fn()} onClosed={vi.fn()} />
          </I18nProvider>
        </QueryClientProvider>,
      );
      expect(screen.getByLabelText(/Таймер|Rest timer/i)).toHaveTextContent(expectedText);
      cleanup();
    }
  });

  it('starts immediately on optimistic Complete before server responds, does not restart on server confirmation, and cancels if 422 blocks the set', async () => {
    vi.useRealTimers();
    const session = makeSession();
    const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    queryClient.setQueryData(workoutKeys.sessions.active(), session);

    let resolveSlowComplete: ((res: Response) => void) | null = null;
    let completeCalls = 0;

    vi.spyOn(globalThis, 'fetch').mockImplementation((input, init) => {
      const url = String(input);
      const method = init?.method ?? 'GET';
      if (url.endsWith('/previous-results')) {
        return Promise.resolve(jsonResponse({ session_id: 50, items: [] }));
      }
      if (url.endsWith('/sets/101/complete') && method === 'POST') {
        completeCalls += 1;
        if (completeCalls === 1) {
          return new Promise<Response>((resolve) => {
            resolveSlowComplete = resolve;
          });
        }
        return Promise.resolve(jsonResponse({ detail: 'Validation error' }, 422));
      }
      return Promise.resolve(jsonResponse({}));
    });

    function TestHarness() {
      const [currentSession, setCurrentSession] = useState<SessionDetail>(() => session);
      useEffect(() => {
        return queryClient.getQueryCache().subscribe(() => {
          const next = queryClient.getQueryData<SessionDetail>(workoutKeys.sessions.active());
          if (next) setCurrentSession(next);
        });
      }, []);
      return <ActiveSessionScreen session={currentSession} onBack={vi.fn()} onClosed={vi.fn()} />;
    }

    render(
      <QueryClientProvider client={queryClient}>
        <I18nProvider initial="ru">
          <TestHarness />
        </I18nProvider>
      </QueryClientProvider>,
    );

    // 1. Optimistic Complete starts timer IMMEDIATELY while slow network request is still pending.
    fireEvent.click(screen.getByRole('button', { name: 'Отметить подход #1 выполненным' }));
    expect(screen.getByRole('timer')).toBeInTheDocument();
    expect(screen.getByText('1:00')).toBeInTheDocument();

    // 2. Server confirms with completed_at -> timer continues without restarting.
    await act(async () => {
      resolveSlowComplete?.(
        jsonResponse(
          makeSet({
            id: 101,
            set_number: 1,
            rest_seconds: 60,
            completed: true,
            completed_at: '2026-12-10T12:00:05.000Z',
          }),
        ),
      );
      await new Promise((r) => setTimeout(r, 30));
    });
    expect(screen.getByRole('timer')).toBeInTheDocument();

    // 3. Complete set #2 when already idle after skip -> server returns 422 -> timer cancels back to idle.
    fireEvent.click(screen.getByRole('button', { name: 'Пропустить отдых' }));
    expect(screen.queryByRole('timer')).not.toBeInTheDocument();

    // Trigger second set (id: 102) via another 422-mocked session on clean controller:
    cleanup();
    resetGymSessionControllersForTests();
    localStorage.clear();
    const qc2 = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    const session2 = makeSession({ id: 51 });
    qc2.setQueryData(workoutKeys.sessions.active(), session2);
    render(
      <QueryClientProvider client={qc2}>
        <I18nProvider initial="ru">
          <ActiveSessionScreen session={session2} onBack={vi.fn()} onClosed={vi.fn()} />
        </I18nProvider>
      </QueryClientProvider>,
    );

    fireEvent.click(screen.getByRole('button', { name: 'Отметить подход #1 выполненным' }));
    expect(screen.getByRole('timer')).toBeInTheDocument();
    await act(async () => {
      await new Promise((r) => setTimeout(r, 30));
    });
    expect(screen.queryByRole('timer')).not.toBeInTheDocument();
  });

  it('preserves running rest timer when editing weight on an already-completed set fails with 422', async () => {
    vi.useRealTimers();
    const session = makeSession({
      exercises: [
        {
          id: 10,
          source_exercise_id: 1,
          exercise_name: 'Жим лёжа',
          sort_order: 1,
          status: 'pending',
          notes: null,
          sets: [
            makeSet({ id: 101, set_number: 1, rest_seconds: 60, completed: false }),
            makeSet({ id: 102, set_number: 2, rest_seconds: null, completed: false }),
          ],
        },
      ],
    });
    const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    queryClient.setQueryData(workoutKeys.sessions.active(), session);

    let completeResolved = false;
    vi.spyOn(globalThis, 'fetch').mockImplementation(async (input, init) => {
      const url = String(input);
      const method = init?.method ?? 'GET';
      if (url.endsWith('/previous-results')) {
        return jsonResponse({ session_id: 50, items: [] });
      }
      if (url.endsWith('/sets/101/complete') && method === 'POST') {
        completeResolved = true;
        return jsonResponse(
          makeSet({
            id: 101,
            set_number: 1,
            rest_seconds: 60,
            completed: true,
            completed_at: '2026-12-10T12:00:00.000Z',
          }),
        );
      }
      if (url.endsWith('/sets/101') && method === 'PATCH') {
        return jsonResponse({ detail: 'Invalid weight' }, 422);
      }
      return jsonResponse({});
    });

    function TestHarness() {
      const [currentSession, setCurrentSession] = useState<SessionDetail>(() => session);
      useEffect(() => {
        return queryClient.getQueryCache().subscribe(() => {
          const next = queryClient.getQueryData<SessionDetail>(workoutKeys.sessions.active());
          if (next) setCurrentSession(next);
        });
      }, []);
      return <ActiveSessionScreen session={currentSession} onBack={vi.fn()} onClosed={vi.fn()} />;
    }

    render(
      <QueryClientProvider client={queryClient}>
        <I18nProvider initial="ru">
          <TestHarness />
        </I18nProvider>
      </QueryClientProvider>,
    );

    // 1. Complete set #1 -> timer starts and server confirms completion.
    fireEvent.click(screen.getByRole('button', { name: 'Отметить подход #1 выполненным' }));
    expect(screen.getByRole('timer')).toBeInTheDocument();
    await waitFor(() => {
      expect(completeResolved).toBe(true);
    });
    await act(async () => {
      await new Promise((r) => setTimeout(r, 30));
    });

    // 2. Edit weight on set #1 -> server returns 422 validation_blocked, but timer MUST stay running!
    const weightInput = screen.getByLabelText('Фактический вес, подход #1');
    fireEvent.focus(weightInput);
    fireEvent.change(weightInput, { target: { value: '200' } });
    await act(async () => {
      fireEvent.blur(weightInput);
      await new Promise((r) => setTimeout(r, 40));
    });

    await waitFor(
      () => {
        expect(screen.getAllByRole('button', { name: 'Повторить отправку' }).length).toBeGreaterThanOrEqual(1);
      },
      { timeout: 2500 },
    );
    expect(screen.getByRole('timer')).toBeInTheDocument();
  });

  it('prunes stale triggeredSetKeys on mount when set was uncompleted on another device, allowing re-completion to start timer', () => {
    const now = Date.now();
    saveRestTimerState({
      version: 1,
      sessionId: 50,
      setId: 101,
      setNumber: 1,
      exerciseName: 'Жим лёжа',
      status: 'idle',
      durationSeconds: 0,
      deadlineAt: null,
      remainingMs: null,
      triggeredSetKeys: ['101', '101:2026-12-10T11:50:00.000Z'],
      updatedAt: now - 10_000,
    });

    // Server session now has set #1 uncompleted (e.g. uncompleted on another device).
    const initial = makeSession();
    const { result, rerender } = renderHook(
      ({ session }) => useRestTimer({ session }),
      { initialProps: { session: initial } },
    );

    expect(result.current.status).toBe('idle');
    expect(loadRestTimerState(50).value.triggeredSetKeys).toEqual([]);

    // Re-completing set #1 on this device MUST start the rest timer.
    rerender({
      session: makeSession({
        exercises: [
          {
            ...initial.exercises[0],
            sets: [
              makeSet({ id: 101, set_number: 1, rest_seconds: 60, completed: true }),
              initial.exercises[0].sets[1],
            ],
          },
        ],
      }),
    });
    expect(result.current.status).toBe('running');
    expect(result.current.setId).toBe(101);
  });

  it('preserves running deadline, paused state, and skipped idle state across reload when completed set is still unsynced in local queue', async () => {
    vi.useRealTimers();
    const serverSession = makeSession({
      id: 60,
      exercises: [
        {
          id: 10,
          source_exercise_id: 1,
          exercise_name: 'Жим лёжа',
          sort_order: 1,
          status: 'pending',
          notes: null,
          sets: [
            makeSet({ id: 101, set_number: 1, rest_seconds: 90, completed: false }),
            makeSet({ id: 102, set_number: 2, rest_seconds: null, completed: false }),
          ],
        },
      ],
    });

    vi.spyOn(globalThis, 'fetch').mockImplementation(async (input, init) => {
      const url = String(input);
      const method = init?.method ?? 'GET';
      if (url.endsWith('/previous-results')) {
        return jsonResponse({ session_id: 60, items: [] });
      }
      if (url.endsWith('/sets/101/complete') && method === 'POST') {
        return jsonResponse({ detail: 'Service unavailable' }, 503);
      }
      return jsonResponse({});
    });

    // 1. Complete set #1 while server fails 503 -> draft is persisted locally, timer starts (90s).
    const qc1 = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    qc1.setQueryData(workoutKeys.sessions.active(), serverSession);
    render(
      <QueryClientProvider client={qc1}>
        <I18nProvider initial="ru">
          <ActiveSessionScreen session={serverSession} onBack={vi.fn()} onClosed={vi.fn()} />
        </I18nProvider>
      </QueryClientProvider>,
    );

    fireEvent.click(screen.getByRole('button', { name: 'Отметить подход #1 выполненным' }));
    expect(screen.getByRole('timer')).toHaveTextContent('1:30');
    await act(async () => {
      await new Promise((r) => setTimeout(r, 30));
    });
    cleanup();

    // Case A: Running timer with 85s remaining -> reload MUST keep ~1:25, NOT reset to 1:30.
    resetGymSessionControllersForTests();
    saveRestTimerState({
      version: 1,
      sessionId: 60,
      setId: 101,
      setNumber: 1,
      exerciseName: 'Жим лёжа',
      status: 'running',
      durationSeconds: 90,
      deadlineAt: Date.now() + 85_000,
      remainingMs: null,
      triggeredSetKeys: ['101'],
      updatedAt: Date.now(),
    });

    const qc2 = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    qc2.setQueryData(workoutKeys.sessions.active(), serverSession);
    render(
      <QueryClientProvider client={qc2}>
        <I18nProvider initial="ru">
          <ActiveSessionScreen session={serverSession} onBack={vi.fn()} onClosed={vi.fn()} />
        </I18nProvider>
      </QueryClientProvider>,
    );
    await waitFor(() => {
      expect(screen.getByRole('timer')).toBeInTheDocument();
    });
    const timerText = screen.getByRole('timer').textContent ?? '';
    expect(timerText === '1:25' || timerText === '1:24').toBe(true);
    cleanup();

    // Case B: Paused timer (45s remaining) -> reload MUST stay paused at 0:45.
    resetGymSessionControllersForTests();
    saveRestTimerState({
      version: 1,
      sessionId: 60,
      setId: 101,
      setNumber: 1,
      exerciseName: 'Жим лёжа',
      status: 'paused',
      durationSeconds: 90,
      deadlineAt: null,
      remainingMs: 45_000,
      triggeredSetKeys: ['101'],
      updatedAt: Date.now(),
    });

    const qc3 = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    qc3.setQueryData(workoutKeys.sessions.active(), serverSession);
    render(
      <QueryClientProvider client={qc3}>
        <I18nProvider initial="ru">
          <ActiveSessionScreen session={serverSession} onBack={vi.fn()} onClosed={vi.fn()} />
        </I18nProvider>
      </QueryClientProvider>,
    );
    await waitFor(() => {
      expect(screen.getByRole('timer')).toHaveTextContent('0:45');
    });
    expect(screen.getByRole('button', { name: 'Продолжить таймер отдыха' })).toBeInTheDocument();
    cleanup();

    // Case C: Skipped timer (idle with triggeredSetKeys: ['101']) -> reload MUST stay idle.
    resetGymSessionControllersForTests();
    saveRestTimerState({
      version: 1,
      sessionId: 60,
      setId: null,
      setNumber: null,
      exerciseName: null,
      status: 'idle',
      durationSeconds: 0,
      deadlineAt: null,
      remainingMs: null,
      triggeredSetKeys: ['101'],
      updatedAt: Date.now(),
    });

    const qc4 = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    qc4.setQueryData(workoutKeys.sessions.active(), serverSession);
    render(
      <QueryClientProvider client={qc4}>
        <I18nProvider initial="ru">
          <ActiveSessionScreen session={serverSession} onBack={vi.fn()} onClosed={vi.fn()} />
        </I18nProvider>
      </QueryClientProvider>,
    );
    await act(async () => {
      await new Promise((r) => setTimeout(r, 30));
    });
    expect(screen.queryByRole('timer')).not.toBeInTheDocument();
  });
});
