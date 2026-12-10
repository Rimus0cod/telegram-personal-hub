import '@testing-library/jest-dom/vitest';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { I18nProvider } from '../../i18n-provider';
import ActiveSessionScreen from '../ActiveSessionScreen';
import { workoutKeys } from '../queryKeys';
import type { SessionDetail, SessionSet } from '../types';
import { clearPersistedQueue, loadPersistedQueue, savePersistedQueue } from './autosaveQueue';
import {
  getGymSessionController,
  resetGymSessionControllersForTests,
} from './gymSessionStore';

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
    name: 'Жим и тяга',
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

function renderActiveScreen(session: SessionDetail, queryClient: QueryClient, onClosed = vi.fn()) {
  queryClient.setQueryData(workoutKeys.sessions.active(), session);
  const view = render(
    <QueryClientProvider client={queryClient}>
      <I18nProvider initial="ru">
        <ActiveSessionScreen session={session} onBack={vi.fn()} onClosed={onClosed} />
      </I18nProvider>
    </QueryClientProvider>,
  );
  return { ...view, onClosed };
}

function clickFinishAndConfirm() {
  fireEvent.click(screen.getByRole('button', { name: 'Завершить тренировку' }));
  fireEvent.click(screen.getByRole('button', { name: 'Подтвердить завершение' }));
}

describe('F-03: Real Finish flow integration with Gym autosave flushAll()', () => {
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

  it('waits for pending debounced PATCH to complete before calling POST /finish', async () => {
    const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    const session = makeSession();
    const callOrder: string[] = [];

    let resolvePatch!: (res: Response) => void;
    globalThis.fetch = vi.fn((url: string, init?: RequestInit) => {
      if (url.endsWith('/workouts/sessions/50/sets/101') && init?.method === 'PATCH') {
        callOrder.push('PATCH');
        return new Promise<Response>((resolve) => {
          resolvePatch = resolve;
        });
      }
      if (url.endsWith('/workouts/sessions/50/finish') && init?.method === 'POST') {
        callOrder.push('FINISH');
        return Promise.resolve(jsonResponse({ ...session, status: 'completed' }));
      }
      return Promise.resolve(jsonResponse(null));
    }) as typeof fetch;

    const controller = getGymSessionController({
      sessionId: 50,
      queryClient,
      debounceMs: 5000,
    });
    controller.syncServerSession(session);
    controller.updateSetFields(101, { actual_weight: 85, actual_reps: 8 });

    const { onClosed } = renderActiveScreen(session, queryClient);
    clickFinishAndConfirm();

    // PATCH must be sent first; FINISH must NOT be called yet!
    await waitFor(() => expect(callOrder).toEqual(['PATCH']));
    expect(onClosed).not.toHaveBeenCalled();

    // Repeated Finish click while flushing must NOT spawn concurrent operations
    const confirmBtn = screen.getByRole('button', { name: /Завершаем/ });
    expect(confirmBtn).toBeDisabled();
    fireEvent.click(confirmBtn);
    expect(callOrder).toEqual(['PATCH']);

    await act(async () => {
      resolvePatch(jsonResponse(makeSet({ actual_weight: 85, actual_reps: 8 })));
    });

    await waitFor(() => expect(callOrder).toEqual(['PATCH', 'FINISH']));
    expect(onClosed).toHaveBeenCalledTimes(1);
    expect(loadPersistedQueue(50)).toEqual([]);
  });

  it('stops Finish and surfaces Retry error when pending PATCH fails with 500', async () => {
    const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    const session = makeSession();
    let finishCalled = false;

    globalThis.fetch = vi.fn(async (url: string, init?: RequestInit) => {
      if (url.endsWith('/workouts/sessions/50/sets/101') && init?.method === 'PATCH') {
        return jsonResponse({ detail: 'Server overloaded' }, 500);
      }
      if (url.endsWith('/workouts/sessions/50/finish')) {
        finishCalled = true;
        return jsonResponse({ ...session, status: 'completed' });
      }
      return jsonResponse(null);
    }) as typeof fetch;

    const controller = getGymSessionController({ sessionId: 50, queryClient, debounceMs: 5000 });
    controller.syncServerSession(session);
    controller.updateSetFields(101, { actual_weight: 80 });

    const { onClosed } = renderActiveScreen(session, queryClient);
    clickFinishAndConfirm();

    await waitFor(() =>
      expect(screen.getByText(/Не удалось завершить тренировку/)).toBeInTheDocument(),
    );
    expect(finishCalled).toBe(false);
    expect(onClosed).not.toHaveBeenCalled();
    expect(screen.getByRole('button', { name: 'Повторить' })).toBeInTheDocument();
  });

  it('stops Finish when pending PATCH receives 429 Retry-After', async () => {
    const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    const session = makeSession();
    let finishCalled = false;

    globalThis.fetch = vi.fn(async (url: string, init?: RequestInit) => {
      if (url.endsWith('/workouts/sessions/50/sets/101') && init?.method === 'PATCH') {
        return jsonResponse({ detail: 'Rate limit exceeded' }, 429, { 'Retry-After': '5' });
      }
      if (url.endsWith('/workouts/sessions/50/finish')) {
        finishCalled = true;
        return jsonResponse({ ...session, status: 'completed' });
      }
      return jsonResponse(null);
    }) as typeof fetch;

    const controller = getGymSessionController({ sessionId: 50, queryClient, debounceMs: 5000 });
    controller.syncServerSession(session);
    controller.updateSetFields(101, { actual_weight: 80 });

    const { onClosed } = renderActiveScreen(session, queryClient);
    clickFinishAndConfirm();

    await waitFor(() =>
      expect(screen.getByText(/Не удалось завершить тренировку/)).toBeInTheDocument(),
    );
    expect(finishCalled).toBe(false);
    expect(onClosed).not.toHaveBeenCalled();
  });

  it('waits for in-flight POST /complete AND any new revision created during flush before calling POST /finish', async () => {
    const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    const session = makeSession();
    const callOrder: string[] = [];

    let resolveComplete!: (res: Response) => void;
    let resolveFollowUpPatch!: (res: Response) => void;

    globalThis.fetch = vi.fn((url: string, init?: RequestInit) => {
      if (url.endsWith('/workouts/sessions/50/sets/101/complete') && init?.method === 'POST') {
        callOrder.push('COMPLETE');
        return new Promise<Response>((resolve) => {
          resolveComplete = resolve;
        });
      }
      if (url.endsWith('/workouts/sessions/50/sets/101') && init?.method === 'PATCH') {
        callOrder.push('PATCH_FOLLOWUP');
        return new Promise<Response>((resolve) => {
          resolveFollowUpPatch = resolve;
        });
      }
      if (url.endsWith('/workouts/sessions/50/finish') && init?.method === 'POST') {
        callOrder.push('FINISH');
        return Promise.resolve(jsonResponse({ ...session, status: 'completed' }));
      }
      return Promise.resolve(jsonResponse(null));
    }) as typeof fetch;

    const controller = getGymSessionController({ sessionId: 50, queryClient, debounceMs: 5000 });
    controller.syncServerSession(session);
    await act(async () => {
      await Promise.resolve();
      await Promise.resolve();
    });
    controller.updateSetFields(101, { actual_weight: 80, actual_reps: 8 });
    controller.toggleSetCompleted(101, true);

    expect(callOrder).toEqual(['COMPLETE']);

    // While COMPLETE is still in-flight, user creates a new revision (weight -> 82.5), then clicks Finish
    act(() => {
      controller.updateSetFields(101, { actual_weight: 82.5 });
    });

    const { onClosed } = renderActiveScreen(session, queryClient);
    clickFinishAndConfirm();

    // Edits after Finish started are frozen by A-01
    act(() => {
      controller.updateSetFields(101, { actual_weight: 999 });
    });

    // Resolve COMPLETE -> flushAll MUST NOT call FINISH yet; it must send PATCH_FOLLOWUP first!
    await act(async () => {
      resolveComplete(
        jsonResponse(
          makeSet({
            actual_weight: 80,
            actual_reps: 8,
            completed: true,
            completed_at: '2026-12-09T10:10:00Z',
          }),
        ),
      );
    });

    await waitFor(() => expect(callOrder).toEqual(['COMPLETE', 'PATCH_FOLLOWUP']));
    expect(onClosed).not.toHaveBeenCalled();

    await act(async () => {
      resolveFollowUpPatch(
        jsonResponse(
          makeSet({
            actual_weight: 82.5,
            actual_reps: 8,
            completed: true,
            completed_at: '2026-12-09T10:10:00Z',
          }),
        ),
      );
    });

    await waitFor(() => expect(callOrder).toEqual(['COMPLETE', 'PATCH_FOLLOWUP', 'FINISH']));
    expect(onClosed).toHaveBeenCalledTimes(1);
  });

  it('hydrates and flushes persisted localStorage queue even when Gym controller was never mounted', async () => {
    const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    const session = makeSession();
    const callOrder: string[] = [];

    // Pre-populate persisted draft without ever creating/mounting a GymSessionController
    savePersistedQueue(50, [
      {
        setId: 101,
        fields: {
          actual_weight: 90,
          actual_reps: 6,
          actual_rir: null,
          actual_rpe: null,
          notes: null,
        },
        desiredCompleted: false,
      },
    ]);

    globalThis.fetch = vi.fn(async (url: string, init?: RequestInit) => {
      if (url.endsWith('/workouts/sessions/50/sets/101') && init?.method === 'PATCH') {
        callOrder.push('PATCH_FROM_STORAGE');
        const body = JSON.parse(String(init.body));
        return jsonResponse(makeSet({ ...body }));
      }
      if (url.endsWith('/workouts/sessions/50/finish') && init?.method === 'POST') {
        callOrder.push('FINISH');
        return jsonResponse({ ...session, status: 'completed' });
      }
      return jsonResponse(null);
    }) as typeof fetch;

    const { onClosed } = renderActiveScreen(session, queryClient);
    clickFinishAndConfirm();

    await waitFor(() => expect(callOrder).toEqual(['PATCH_FROM_STORAGE', 'FINISH']));
    expect(onClosed).toHaveBeenCalledTimes(1);
    expect(loadPersistedQueue(50)).toEqual([]);
  });
});
