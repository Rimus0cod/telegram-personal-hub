import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import '@testing-library/jest-dom/vitest';
import { I18nProvider } from '../i18n-provider';
import ActiveSessionScreen from './ActiveSessionScreen';
import WorkoutHome from './WorkoutHome';
import { workoutKeys } from './queryKeys';
import type { SessionDetail } from './types';

function jsonResponse(payload: unknown, status = 200) {
  return new Response(JSON.stringify(payload), {
    status,
    headers: { 'Content-Type': 'application/json' },
  });
}

function makeActiveSession(overrides: Partial<SessionDetail> = {}): SessionDetail {
  return {
    id: 42,
    name: 'Толкай · День 1',
    status: 'in_progress',
    program_id: 1,
    program_week_id: 11,
    template_id: 5,
    started_at: '2026-12-09T11:00:00Z',
    finished_at: null,
    duration_seconds: null,
    notes: 'Следить за паузой',
    exercise_count: 1,
    planned_sets: 2,
    working_sets: 2,
    completed_sets: 1,
    planned_volume: 400,
    actual_volume: 0,
    unknown_actual_sets: 0,
    created_at: '2026-12-09T11:00:00Z',
    updated_at: '2026-12-09T11:05:00Z',
    exercises: [
      {
        id: 101,
        source_exercise_id: 10,
        exercise_name: 'Жим лёжа',
        sort_order: 0,
        notes: null,
        status: 'pending',
        sets: [
          {
            id: 201,
            set_number: 1,
            set_type: 'working',
            target_reps_min: 8,
            target_reps_max: 10,
            target_weight: 0,
            target_rir: 0,
            target_rpe: null,
            actual_reps: 0,
            actual_weight: 0,
            actual_rir: 0,
            actual_rpe: null,
            completed: true,
            completed_at: '2026-12-09T11:03:00Z',
            rest_seconds: 0,
            notes: null,
          },
          {
            id: 202,
            set_number: 2,
            set_type: 'working',
            target_reps_min: null,
            target_reps_max: null,
            target_weight: null,
            target_rir: null,
            target_rpe: null,
            actual_reps: null,
            actual_weight: null,
            actual_rir: null,
            actual_rpe: null,
            completed: false,
            completed_at: null,
            rest_seconds: null,
            notes: null,
          },
        ],
      },
    ],
    ...overrides,
  };
}

function renderWithQuery(
  ui: React.ReactElement,
  queryClient = new QueryClient({
    defaultOptions: {
      queries: { retry: false },
    },
  }),
) {
  return {
    queryClient,
    ...render(
      <I18nProvider initial="ru">
        <QueryClientProvider client={queryClient}>{ui}</QueryClientProvider>
      </I18nProvider>,
    ),
  };
}

function setupTelegramBackButtonMock() {
  const listeners = new Set<() => void>();
  const backButton = {
    isVisible: false,
    show: vi.fn(() => {
      backButton.isVisible = true;
    }),
    hide: vi.fn(() => {
      backButton.isVisible = false;
    }),
    onClick: vi.fn((cb: () => void) => {
      listeners.add(cb);
    }),
    offClick: vi.fn((cb: () => void) => {
      listeners.delete(cb);
    }),
  };

  (window as unknown as { Telegram?: unknown }).Telegram = {
    WebApp: {
      initData: 'signed-init-data',
      BackButton: backButton,
    },
  };

  return {
    backButton,
    triggerClick: () => {
      for (const cb of [...listeners]) {
        cb();
      }
    },
  };
}

describe('Active Session Control (W103B-001)', () => {
  const originalFetch = globalThis.fetch;
  const originalTelegram = (window as unknown as { Telegram?: unknown }).Telegram;

  beforeEach(() => {
    vi.restoreAllMocks();
  });

  afterEach(() => {
    cleanup();
    globalThis.fetch = originalFetch;
    if (originalTelegram === undefined) {
      delete (window as unknown as { Telegram?: unknown }).Telegram;
    } else {
      (window as unknown as { Telegram?: unknown }).Telegram = originalTelegram;
    }
  });

  it('opens ActiveSessionScreen automatically on Workout mount when an active session exists and preserves 0 vs null', async () => {
    const active = makeActiveSession();
    const onFullscreenChange = vi.fn();

    globalThis.fetch = vi.fn(async (url: string) => {
      if (url.endsWith('/workouts/sessions/active')) {
        return jsonResponse(active);
      }
      return jsonResponse({ items: [], limit: 50, offset: 0, has_more: false });
    }) as typeof fetch;

    renderWithQuery(
      <WorkoutHome initData="signed-init-data" onFullscreenChange={onFullscreenChange} />,
    );

    await waitFor(() => {
      expect(screen.getByRole('heading', { name: 'Толкай · День 1' })).toBeInTheDocument();
    });

    expect(onFullscreenChange).toHaveBeenLastCalledWith(true);
    expect(screen.getByText('В процессе')).toBeInTheDocument();
    expect(screen.getByText('Жим лёжа')).toBeInTheDocument();
    // 0 vs null checks
    expect(screen.getByText('0 кг')).toBeInTheDocument(); // actual_volume = 0
    expect(screen.getByText('8–10 × 0 кг · RIR 0 · 0 с')).toBeInTheDocument();
    expect(screen.getByText('0 × 0 кг · RIR 0')).toBeInTheDocument();
    // Set 2 has null targets
    expect(screen.getByText('—')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Завершить тренировку' })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Отменить тренировку' })).toBeInTheDocument();
  });

  it('opens ActiveSessionScreen immediately after starting a workout and blocks starting a second one', async () => {
    let activeOnServer: SessionDetail | null = null;
    const created = makeActiveSession({ id: 77, name: 'Свободная сессия', exercises: [] });

    globalThis.fetch = vi.fn(async (url: string, init?: RequestInit) => {
      if (url.endsWith('/workouts/sessions/active')) {
        return jsonResponse(activeOnServer);
      }
      if (url.includes('/workouts/programs?status=active')) {
        return jsonResponse({ items: [], limit: 10, offset: 0, has_more: false });
      }
      if (url.includes('/workouts/sessions?status=completed')) {
        return jsonResponse({ items: [], limit: 50, offset: 0, has_more: false });
      }
      if (url.endsWith('/workouts/sessions') && init?.method === 'POST') {
        activeOnServer = created;
        return jsonResponse(created, 201);
      }
      return jsonResponse({});
    }) as typeof fetch;

    renderWithQuery(<WorkoutHome initData="signed-init-data" />);

    await waitFor(() => {
      expect(screen.getByRole('button', { name: 'Начать свободную тренировку' })).toBeEnabled();
    });

    fireEvent.click(screen.getByRole('button', { name: 'Начать свободную тренировку' }));

    await waitFor(() => {
      expect(screen.getByRole('heading', { name: 'Свободная сессия' })).toBeInTheDocument();
    });

    // Going Back returns to Overview, keeps active session visible, and blocks creating a second one
    fireEvent.click(screen.getByRole('button', { name: 'К обзору' }));
    expect(screen.getByText('Свободная сессия')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Начать свободную тренировку' })).toBeDisabled();
    expect(screen.getByRole('button', { name: 'Открыть тренировку' })).toBeInTheDocument();
  });

  it('Finish requires confirmation, removes active session on success, and updates React Query cache', async () => {
    const active = makeActiveSession();
    const finished: SessionDetail = {
      ...active,
      status: 'completed',
      finished_at: '2026-12-09T11:45:00Z',
      duration_seconds: 2700,
    };

    let activeOnServer: SessionDetail | null = active;
    let finishCalls = 0;
    let historyCalls = 0;

    globalThis.fetch = vi.fn(async (url: string, init?: RequestInit) => {
      if (url.endsWith('/workouts/sessions/active')) {
        return jsonResponse(activeOnServer);
      }
      if (url.endsWith('/workouts/sessions/42/finish') && init?.method === 'POST') {
        finishCalls += 1;
        activeOnServer = null;
        return jsonResponse(finished);
      }
      if (url.includes('/workouts/programs?status=active')) {
        return jsonResponse({ items: [], limit: 10, offset: 0, has_more: false });
      }
      if (url.includes('/workouts/sessions?status=completed')) {
        historyCalls += 1;
        return jsonResponse({ items: [], limit: 50, offset: 0, has_more: false });
      }
      return jsonResponse({});
    }) as typeof fetch;

    const { queryClient } = renderWithQuery(<WorkoutHome initData="signed-init-data" />);

    await waitFor(() => {
      expect(screen.getByRole('button', { name: 'Завершить тренировку' })).toBeInTheDocument();
    });

    // Pre-populate history and detail caches to verify invalidation
    queryClient.setQueryData(workoutKeys.sessions.history({ status: 'completed', limit: 20 }), {
      items: [],
      limit: 20,
      offset: 0,
      has_more: false,
    });

    // Click Finish -> opens dialog, does NOT send request yet
    fireEvent.click(screen.getByRole('button', { name: 'Завершить тренировку' }));
    expect(screen.getByRole('dialog')).toBeInTheDocument();
    expect(screen.getByText('Завершить тренировку?')).toBeInTheDocument();
    expect(finishCalls).toBe(0);

    // Cancel closes dialog without calling API
    fireEvent.click(screen.getByRole('button', { name: 'Назад' }));
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
    expect(finishCalls).toBe(0);

    // Confirm Finish
    fireEvent.click(screen.getByRole('button', { name: 'Завершить тренировку' }));
    fireEvent.click(screen.getByRole('button', { name: 'Подтвердить завершение' }));

    await waitFor(() => {
      expect(screen.getByText('Тренировка завершена и сохранена в истории.')).toBeInTheDocument();
    });

    expect(finishCalls).toBe(1);
    expect(queryClient.getQueryData(workoutKeys.sessions.active())).toBeNull();
    expect(queryClient.getQueryData<SessionDetail>(workoutKeys.sessions.detail(42))?.status).toBe(
      'completed',
    );
    expect(
      queryClient.getQueryState(workoutKeys.sessions.history({ status: 'completed', limit: 20 }))
        ?.isInvalidated,
    ).toBe(true);
    expect(screen.getByRole('button', { name: 'Начать свободную тренировку' })).toBeEnabled();
    expect(historyCalls).toBeGreaterThanOrEqual(1);
  });

  it('preserves active session and cache during Finish failure and allows Retry without duplicate requests', async () => {
    const active = makeActiveSession();
    const finished: SessionDetail = { ...active, status: 'completed' };

    let resolveFirstFinish!: (res: Response) => void;
    let finishAttempts = 0;
    let activeOnServer: SessionDetail | null = active;

    globalThis.fetch = vi.fn((url: string, init?: RequestInit) => {
      if (url.endsWith('/workouts/sessions/active')) {
        return Promise.resolve(jsonResponse(activeOnServer));
      }
      if (url.endsWith('/workouts/sessions/42/finish') && init?.method === 'POST') {
        finishAttempts += 1;
        if (finishAttempts === 1) {
          return new Promise<Response>((resolve) => {
            resolveFirstFinish = resolve;
          });
        }
        activeOnServer = null;
        return Promise.resolve(jsonResponse(finished));
      }
      return Promise.resolve(
        jsonResponse({ items: [], limit: 50, offset: 0, has_more: false }),
      );
    }) as typeof fetch;

    const { queryClient } = renderWithQuery(<WorkoutHome initData="signed-init-data" />);

    await waitFor(() => {
      expect(screen.getByRole('button', { name: 'Завершить тренировку' })).toBeInTheDocument();
    });

    fireEvent.click(screen.getByRole('button', { name: 'Завершить тренировку' }));
    const confirmBtn = screen.getByRole('button', { name: 'Подтвердить завершение' });
    // Rapid double-click must send only 1 POST
    fireEvent.click(confirmBtn);
    fireEvent.click(confirmBtn);
    expect(finishAttempts).toBe(1);

    // While in flight, active session in cache must NOT be optimistically changed
    expect(queryClient.getQueryData<SessionDetail>(workoutKeys.sessions.active())?.status).toBe(
      'in_progress',
    );

    await act(async () => {
      resolveFirstFinish(jsonResponse({ detail: 'Server unavailable' }, 500));
    });

    await waitFor(() => {
      expect(screen.getByRole('alert')).toHaveTextContent('Не удалось завершить тренировку');
    });

    // Active session remains intact in cache and UI
    expect(queryClient.getQueryData<SessionDetail>(workoutKeys.sessions.active())?.id).toBe(42);
    expect(screen.getByRole('heading', { name: 'Толкай · День 1' })).toBeInTheDocument();

    // Retry succeeds
    fireEvent.click(screen.getByRole('button', { name: 'Повторить' }));
    await waitFor(() => {
      expect(screen.getByText('Тренировка завершена и сохранена в истории.')).toBeInTheDocument();
    });
    expect(finishAttempts).toBe(2);
    expect(queryClient.getQueryData(workoutKeys.sessions.active())).toBeNull();
  });

  it('Abandon requires separate confirmation, handles failure safely, and removes active session on success', async () => {
    const active = makeActiveSession();
    const abandoned: SessionDetail = {
      ...active,
      status: 'abandoned',
      finished_at: '2026-12-09T11:12:00Z',
      duration_seconds: 720,
    };

    let activeOnServer: SessionDetail | null = active;
    let abandonAttempts = 0;

    globalThis.fetch = vi.fn(async (url: string, init?: RequestInit) => {
      if (url.endsWith('/workouts/sessions/active')) {
        return jsonResponse(activeOnServer);
      }
      if (url.endsWith('/workouts/sessions/42/abandon') && init?.method === 'POST') {
        abandonAttempts += 1;
        if (abandonAttempts === 1) {
          return jsonResponse({ detail: 'DB error' }, 500);
        }
        activeOnServer = null;
        return jsonResponse(abandoned);
      }
      return jsonResponse({ items: [], limit: 50, offset: 0, has_more: false });
    }) as typeof fetch;

    const { queryClient } = renderWithQuery(<WorkoutHome initData="signed-init-data" />);

    await waitFor(() => {
      expect(screen.getByRole('button', { name: 'Отменить тренировку' })).toBeInTheDocument();
    });

    fireEvent.click(screen.getByRole('button', { name: 'Отменить тренировку' }));
    expect(screen.getByText('Отменить тренировку?')).toBeInTheDocument();
    expect(
      screen.getByText(/Тренировка будет отменена со статусом «Отменена»/),
    ).toBeInTheDocument();
    expect(abandonAttempts).toBe(0);

    fireEvent.click(screen.getByRole('button', { name: 'Подтвердить отмену' }));

    await waitFor(() => {
      expect(screen.getByRole('alert')).toHaveTextContent('Не удалось отменить тренировку');
    });

    // Active session still preserved in cache and UI on failure
    expect(queryClient.getQueryData<SessionDetail>(workoutKeys.sessions.active())?.id).toBe(42);
    expect(screen.getByRole('heading', { name: 'Толкай · День 1' })).toBeInTheDocument();

    // Retry succeeds
    fireEvent.click(screen.getByRole('button', { name: 'Повторить' }));

    await waitFor(() => {
      expect(screen.getByText('Тренировка отменена.')).toBeInTheDocument();
    });
    expect(abandonAttempts).toBe(2);
    expect(queryClient.getQueryData(workoutKeys.sessions.active())).toBeNull();
    expect(queryClient.getQueryData<SessionDetail>(workoutKeys.sessions.detail(42))?.status).toBe(
      'abandoned',
    );
  });

  it('blocks Telegram BackButton and Escape during Finish, restores BackButton after error, and keeps active screen + Retry', async () => {
    const { backButton, triggerClick } = setupTelegramBackButtonMock();
    const active = makeActiveSession();
    const finished: SessionDetail = { ...active, status: 'completed' };

    let resolveFirstFinish!: (res: Response) => void;
    let finishAttempts = 0;
    let activeOnServer: SessionDetail | null = active;

    globalThis.fetch = vi.fn((url: string, init?: RequestInit) => {
      if (url.endsWith('/workouts/sessions/active')) {
        return Promise.resolve(jsonResponse(activeOnServer));
      }
      if (url.endsWith('/workouts/sessions/42/finish') && init?.method === 'POST') {
        finishAttempts += 1;
        if (finishAttempts === 1) {
          return new Promise<Response>((resolve) => {
            resolveFirstFinish = resolve;
          });
        }
        activeOnServer = null;
        return Promise.resolve(jsonResponse(finished));
      }
      return Promise.resolve(
        jsonResponse({ items: [], limit: 50, offset: 0, has_more: false }),
      );
    }) as typeof fetch;

    const onFullscreenChange = vi.fn();
    const { queryClient } = renderWithQuery(
      <WorkoutHome initData="signed-init-data" onFullscreenChange={onFullscreenChange} />,
    );

    await waitFor(() => {
      expect(screen.getByRole('button', { name: 'Завершить тренировку' })).toBeInTheDocument();
    });
    expect(backButton.show).toHaveBeenCalled();

    fireEvent.click(screen.getByRole('button', { name: 'Завершить тренировку' }));
    fireEvent.click(screen.getByRole('button', { name: 'Подтвердить завершение' }));

    // During submission: BackButton is hidden, Back button is disabled, and synchronous Back/Escape cannot close dialog or screen
    expect(backButton.hide).toHaveBeenCalled();
    expect(screen.getByRole('button', { name: 'К обзору' })).toBeDisabled();

    act(() => {
      triggerClick();
    });
    fireEvent.keyDown(window, { key: 'Escape' });

    expect(screen.getByRole('dialog')).toBeInTheDocument();
    expect(screen.getByRole('heading', { name: 'Толкай · День 1' })).toBeInTheDocument();
    expect(finishAttempts).toBe(1);
    expect(onFullscreenChange).not.toHaveBeenLastCalledWith(false);
    expect(queryClient.getQueryData<SessionDetail>(workoutKeys.sessions.active())?.id).toBe(42);

    // Network failure leaves screen + dialog + Retry intact and restores BackButton
    await act(async () => {
      resolveFirstFinish(jsonResponse({ detail: 'Timeout' }, 504));
    });

    await waitFor(() => {
      expect(screen.getByRole('alert')).toHaveTextContent('Не удалось завершить тренировку');
    });
    expect(backButton.isVisible).toBe(true);
    expect(screen.getByRole('button', { name: 'К обзору' })).toBeEnabled();
    expect(queryClient.getQueryData<SessionDetail>(workoutKeys.sessions.active())?.id).toBe(42);

    // Retry succeeds
    fireEvent.click(screen.getByRole('button', { name: 'Повторить' }));
    await waitFor(() => {
      expect(screen.getByText('Тренировка завершена и сохранена в истории.')).toBeInTheDocument();
    });
    expect(finishAttempts).toBe(2);
    expect(queryClient.getQueryData(workoutKeys.sessions.active())).toBeNull();
  });

  it('blocks Telegram BackButton during Abandon submission without unmounting ActiveSessionScreen', async () => {
    const { backButton, triggerClick } = setupTelegramBackButtonMock();
    const active = makeActiveSession();
    let activeOnServer: SessionDetail | null = active;
    let resolveAbandon!: (res: Response) => void;
    let abandonCalls = 0;

    globalThis.fetch = vi.fn((url: string, init?: RequestInit) => {
      if (url.endsWith('/workouts/sessions/active')) {
        return Promise.resolve(jsonResponse(activeOnServer));
      }
      if (url.endsWith('/workouts/sessions/42/abandon') && init?.method === 'POST') {
        abandonCalls += 1;
        return new Promise<Response>((resolve) => {
          resolveAbandon = resolve;
        });
      }
      return Promise.resolve(
        jsonResponse({ items: [], limit: 50, offset: 0, has_more: false }),
      );
    }) as typeof fetch;

    const { queryClient } = renderWithQuery(<WorkoutHome initData="signed-init-data" />);

    await waitFor(() => {
      expect(screen.getByRole('button', { name: 'Отменить тренировку' })).toBeInTheDocument();
    });

    fireEvent.click(screen.getByRole('button', { name: 'Отменить тренировку' }));
    fireEvent.click(screen.getByRole('button', { name: 'Подтвердить отмену' }));

    expect(backButton.hide).toHaveBeenCalled();
    act(() => {
      triggerClick();
    });

    expect(screen.getByRole('dialog')).toBeInTheDocument();
    expect(screen.getByRole('heading', { name: 'Толкай · День 1' })).toBeInTheDocument();
    expect(abandonCalls).toBe(1);
    expect(queryClient.getQueryData<SessionDetail>(workoutKeys.sessions.active())?.id).toBe(42);

    await act(async () => {
      activeOnServer = null;
      resolveAbandon(jsonResponse({ ...active, status: 'abandoned' }));
    });
    await waitFor(() => {
      expect(screen.getByText('Тренировка отменена.')).toBeInTheDocument();
    });
    expect(queryClient.getQueryData(workoutKeys.sessions.active())).toBeNull();
  });

  it('keeps ActiveSessionScreen and Retry when ambiguous network error occurs and server did not commit', async () => {
    const active = makeActiveSession();
    let activeFetches = 0;
    let finishAttempts = 0;
    let activeOnServer: SessionDetail | null = active;

    globalThis.fetch = vi.fn(async (url: string, init?: RequestInit) => {
      if (url.endsWith('/workouts/sessions/active')) {
        activeFetches += 1;
        return jsonResponse(activeOnServer);
      }
      if (url.endsWith('/workouts/sessions/42/finish') && init?.method === 'POST') {
        finishAttempts += 1;
        if (finishAttempts === 1) {
          throw new TypeError('Network dropped before reaching server');
        }
        activeOnServer = null;
        return jsonResponse({ ...active, status: 'completed' });
      }
      return jsonResponse({ items: [], limit: 50, offset: 0, has_more: false });
    }) as typeof fetch;

    const { queryClient } = renderWithQuery(<WorkoutHome initData="signed-init-data" />);

    await waitFor(() => {
      expect(screen.getByRole('button', { name: 'Завершить тренировку' })).toBeInTheDocument();
    });
    const initialFetches = activeFetches;

    fireEvent.click(screen.getByRole('button', { name: 'Завершить тренировку' }));
    fireEvent.click(screen.getByRole('button', { name: 'Подтвердить завершение' }));

    await waitFor(() => {
      expect(activeFetches).toBeGreaterThan(initialFetches);
    });
    expect(screen.getByRole('alert')).toHaveTextContent('Не удалось завершить тренировку');
    expect(
      screen.queryByText('Тренировка завершена и сохранена в истории.'),
    ).not.toBeInTheDocument();
    expect(queryClient.getQueryData<SessionDetail>(workoutKeys.sessions.active())?.id).toBe(42);

    fireEvent.click(screen.getByRole('button', { name: 'Повторить' }));
    await waitFor(() => {
      expect(screen.getByText('Тренировка завершена и сохранена в истории.')).toBeInTheDocument();
    });
    expect(finishAttempts).toBe(2);
    expect(queryClient.getQueryData(workoutKeys.sessions.active())).toBeNull();
  });

  it('invalidates and refetches active session query on ambiguous network error without clearing cache prematurely', async () => {
    const active = makeActiveSession();
    let activeFetches = 0;
    let activeOnServer: SessionDetail | null = active;

    globalThis.fetch = vi.fn(async (url: string, init?: RequestInit) => {
      if (url.endsWith('/workouts/sessions/active')) {
        activeFetches += 1;
        return jsonResponse(activeOnServer);
      }
      if (url.endsWith('/workouts/sessions/42/finish') && init?.method === 'POST') {
        // Simulate ambiguous outcome (response lost after server actually committed)
        activeOnServer = null;
        throw new TypeError('Failed to fetch');
      }
      return jsonResponse({ items: [], limit: 50, offset: 0, has_more: false });
    }) as typeof fetch;

    const { queryClient } = renderWithQuery(<WorkoutHome initData="signed-init-data" />);

    await waitFor(() => {
      expect(screen.getByRole('button', { name: 'Завершить тренировку' })).toBeInTheDocument();
    });
    const initialFetches = activeFetches;

    // Pre-seed history cache to confirm it gets invalidated after server reconciliation
    queryClient.setQueryData(workoutKeys.sessions.history({ status: 'completed', limit: 20 }), {
      items: [],
      limit: 20,
      offset: 0,
      has_more: false,
    });

    fireEvent.click(screen.getByRole('button', { name: 'Завершить тренировку' }));
    fireEvent.click(screen.getByRole('button', { name: 'Подтвердить завершение' }));

    await waitFor(() => {
      expect(activeFetches).toBeGreaterThan(initialFetches);
    });
    await waitFor(() => {
      expect(queryClient.getQueryData(workoutKeys.sessions.active())).toBeNull();
    });
    expect(
      queryClient.getQueryState(workoutKeys.sessions.history({ status: 'completed', limit: 20 }))
        ?.isInvalidated,
    ).toBe(true);
  });

  it('manages dialog ARIA attributes, initial focus, Tab/Shift+Tab trap, Escape, and focus restoration', async () => {
    const { triggerClick } = setupTelegramBackButtonMock();
    const active = makeActiveSession();

    globalThis.fetch = vi.fn(async (url: string) => {
      if (url.endsWith('/workouts/sessions/active')) {
        return jsonResponse(active);
      }
      return jsonResponse({ items: [], limit: 50, offset: 0, has_more: false });
    }) as typeof fetch;

    renderWithQuery(<WorkoutHome initData="signed-init-data" />);

    await waitFor(() => {
      expect(screen.getByRole('button', { name: 'Завершить тренировку' })).toBeInTheDocument();
    });

    const finishButton = screen.getByRole('button', { name: 'Завершить тренировку' });
    fireEvent.click(finishButton);

    const dialog = screen.getByRole('dialog');
    expect(dialog).toHaveAttribute('aria-modal', 'true');
    expect(dialog).toHaveAttribute('aria-labelledby', 'workout-confirm-title');
    expect(dialog).toHaveAttribute('aria-describedby', 'workout-confirm-description');
    expect(document.getElementById('workout-confirm-title')).toHaveTextContent(
      'Завершить тренировку?',
    );
    expect(document.getElementById('workout-confirm-description')).toHaveTextContent(
      'Тренировка будет завершена и сохранена в истории.',
    );

    const cancelBtn = screen.getByRole('button', { name: 'Назад' });
    const confirmBtn = screen.getByRole('button', { name: 'Подтвердить завершение' });

    // Initial focus moves inside dialog
    expect(cancelBtn).toHaveFocus();

    // Tab moves to confirmBtn, then wraps back to cancelBtn
    fireEvent.keyDown(window, { key: 'Tab' });
    // In jsdom synthetic keyDown doesn't natively advance focus between elements unless handled at boundary;
    // explicitly test boundary wrapping from last -> first and first -> last
    confirmBtn.focus();
    expect(confirmBtn).toHaveFocus();
    fireEvent.keyDown(window, { key: 'Tab' });
    expect(cancelBtn).toHaveFocus();

    // Shift+Tab from first wraps back to last
    fireEvent.keyDown(window, { key: 'Shift', shiftKey: true });
    fireEvent.keyDown(window, { key: 'Tab', shiftKey: true });
    expect(confirmBtn).toHaveFocus();

    // Escape closes dialog before submit and restores focus to finishButton
    fireEvent.keyDown(window, { key: 'Escape' });
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
    expect(finishButton).toHaveFocus();

    // Open Abandon dialog and close via Telegram BackButton -> restores focus to Abandon button
    const abandonButton = screen.getByRole('button', { name: 'Отменить тренировку' });
    fireEvent.click(abandonButton);
    expect(screen.getByRole('dialog')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Назад' })).toHaveFocus();

    act(() => {
      triggerClick();
    });
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
    expect(abandonButton).toHaveFocus();
    // Screen itself stays open
    expect(screen.getByRole('heading', { name: 'Толкай · День 1' })).toBeInTheDocument();
  });

  it('protects newer active session B in cache when late Finish response for session A arrives and reconciliation fails (W103B1A-001)', async () => {
    const sessionA = makeActiveSession({ id: 42, name: 'Сессия A' });
    const sessionB = makeActiveSession({ id: 99, name: 'Сессия B' });

    let resolveFinishA!: (res: Response) => void;
    let activeFetchCount = 0;

    globalThis.fetch = vi.fn((url: string, init?: RequestInit) => {
      if (url.endsWith('/workouts/sessions/active')) {
        activeFetchCount += 1;
        if (activeFetchCount === 1) {
          return Promise.resolve(jsonResponse(sessionA));
        }
        // Reconciliation fetch fails — must NOT turn session B into null
        return Promise.resolve(jsonResponse({ detail: 'Server error' }, 500));
      }
      if (url.endsWith('/workouts/sessions/42/finish') && init?.method === 'POST') {
        return new Promise<Response>((resolve) => {
          resolveFinishA = resolve;
        });
      }
      return Promise.resolve(jsonResponse({ items: [], limit: 50, offset: 0, has_more: false }));
    }) as typeof fetch;

    const { queryClient } = renderWithQuery(<WorkoutHome initData="signed-init-data" />);

    await waitFor(() => {
      expect(screen.getByRole('heading', { name: 'Сессия A' })).toBeInTheDocument();
    });

    fireEvent.click(screen.getByRole('button', { name: 'Завершить тренировку' }));
    fireEvent.click(screen.getByRole('button', { name: 'Подтвердить завершение' }));

    // Simulate newer session B replacing A in active cache while Finish A is in flight
    act(() => {
      queryClient.setQueryData(workoutKeys.sessions.active(), sessionB);
    });

    const fetchesBeforeLateResponse = activeFetchCount;

    await act(async () => {
      resolveFinishA(jsonResponse({ ...sessionA, status: 'completed' }));
    });

    await waitFor(() => {
      expect(activeFetchCount).toBeGreaterThan(fetchesBeforeLateResponse);
    });

    // Session B must remain intact in active cache (never overwritten with null)
    const activeAfter = queryClient.getQueryData<SessionDetail | null>(
      workoutKeys.sessions.active(),
    );
    expect(activeAfter?.id).toBe(99);
    expect(activeAfter?.name).toBe('Сессия B');
    expect(queryClient.getQueryData<SessionDetail>(workoutKeys.sessions.detail(42))?.status).toBe(
      'completed',
    );
    expect(screen.getByRole('heading', { name: 'Сессия B' })).toBeInTheDocument();
  });

  it('shows Finish confirmation notice on ambiguous POST when GET active confirms null, and moves focus to Overview notice (W103B1A-002 & W103B1A-003)', async () => {
    const active = makeActiveSession();
    let activeOnServer: SessionDetail | null = active;

    globalThis.fetch = vi.fn(async (url: string, init?: RequestInit) => {
      if (url.endsWith('/workouts/sessions/active')) {
        return jsonResponse(activeOnServer);
      }
      if (url.endsWith('/workouts/sessions/42/finish') && init?.method === 'POST') {
        activeOnServer = null;
        throw new TypeError('Connection lost after server commit');
      }
      return jsonResponse({ items: [], limit: 50, offset: 0, has_more: false });
    }) as typeof fetch;

    const { queryClient } = renderWithQuery(<WorkoutHome initData="signed-init-data" />);

    await waitFor(() => {
      expect(screen.getByRole('button', { name: 'Завершить тренировку' })).toBeInTheDocument();
    });

    fireEvent.click(screen.getByRole('button', { name: 'Завершить тренировку' }));
    fireEvent.click(screen.getByRole('button', { name: 'Подтвердить завершение' }));

    await waitFor(() => {
      expect(screen.getByText('Тренировка завершена и сохранена в истории.')).toBeInTheDocument();
    });

    // Focus moves to stable Overview status notice rather than body or unmounted button
    const notice = screen.getByRole('status');
    expect(notice).toHaveTextContent('Тренировка завершена и сохранена в истории.');
    expect(notice).toHaveFocus();

    // Dismissing notice and triggering an active refetch must not re-show duplicate notification
    fireEvent.click(screen.getByRole('button', { name: 'Скрыть уведомление' }));
    expect(
      screen.queryByText('Тренировка завершена и сохранена в истории.'),
    ).not.toBeInTheDocument();

    await act(async () => {
      await queryClient.invalidateQueries({ queryKey: workoutKeys.sessions.active() });
    });
    expect(
      screen.queryByText('Тренировка завершена и сохранена в истории.'),
    ).not.toBeInTheDocument();
  });

  it('shows Abandon notice on ambiguous POST when GET active confirms null and restores focus to Overview notice (W103B1A-002 & W103B1A-003)', async () => {
    const active = makeActiveSession();
    let activeOnServer: SessionDetail | null = active;

    globalThis.fetch = vi.fn(async (url: string, init?: RequestInit) => {
      if (url.endsWith('/workouts/sessions/active')) {
        return jsonResponse(activeOnServer);
      }
      if (url.endsWith('/workouts/sessions/42/abandon') && init?.method === 'POST') {
        activeOnServer = null;
        throw new TypeError('Connection lost after server commit');
      }
      return jsonResponse({ items: [], limit: 50, offset: 0, has_more: false });
    }) as typeof fetch;

    renderWithQuery(<WorkoutHome initData="signed-init-data" />);

    await waitFor(() => {
      expect(screen.getByRole('button', { name: 'Отменить тренировку' })).toBeInTheDocument();
    });

    fireEvent.click(screen.getByRole('button', { name: 'Отменить тренировку' }));
    fireEvent.click(screen.getByRole('button', { name: 'Подтвердить отмену' }));

    await waitFor(() => {
      expect(screen.getByText('Тренировка отменена.')).toBeInTheDocument();
    });

    const notice = screen.getByRole('status');
    expect(notice).toHaveTextContent('Тренировка отменена.');
    expect(notice).toHaveFocus();
  });

  it('restores focus to Overview notice on normal Finish and does not steal focus during tab switches (W103B1A-003)', async () => {
    const active = makeActiveSession();
    let activeOnServer: SessionDetail | null = active;

    globalThis.fetch = vi.fn(async (url: string, init?: RequestInit) => {
      if (url.endsWith('/workouts/sessions/active')) {
        return jsonResponse(activeOnServer);
      }
      if (url.endsWith('/workouts/sessions/42/finish') && init?.method === 'POST') {
        activeOnServer = null;
        return jsonResponse({ ...active, status: 'completed' });
      }
      return jsonResponse({ items: [], limit: 50, offset: 0, has_more: false });
    }) as typeof fetch;

    renderWithQuery(<WorkoutHome initData="signed-init-data" />);

    await waitFor(() => {
      expect(screen.getByRole('button', { name: 'Завершить тренировку' })).toBeInTheDocument();
    });

    fireEvent.click(screen.getByRole('button', { name: 'Завершить тренировку' }));
    fireEvent.click(screen.getByRole('button', { name: 'Подтвердить завершение' }));

    await waitFor(() => {
      expect(screen.getByText('Тренировка завершена и сохранена в истории.')).toBeInTheDocument();
    });

    const notice = screen.getByRole('status');
    expect(notice).toHaveFocus();

    // Switching tabs normally must not steal focus away from the clicked tab
    const sectionTabs = screen.getByRole('tablist', { name: 'Разделы тренировок' });
    const historyTab = within(sectionTabs).getByRole('tab', { name: 'История' });
    historyTab.focus();
    fireEvent.click(historyTab);
    expect(historyTab).toHaveFocus();
  });

  it('restores focus to Overview notice on normal Abandon after ActiveSessionScreen unmounts (W103B1A-003)', async () => {
    const active = makeActiveSession();
    let activeOnServer: SessionDetail | null = active;

    globalThis.fetch = vi.fn(async (url: string, init?: RequestInit) => {
      if (url.endsWith('/workouts/sessions/active')) {
        return jsonResponse(activeOnServer);
      }
      if (url.endsWith('/workouts/sessions/42/abandon') && init?.method === 'POST') {
        activeOnServer = null;
        return jsonResponse({ ...active, status: 'abandoned' });
      }
      return jsonResponse({ items: [], limit: 50, offset: 0, has_more: false });
    }) as typeof fetch;

    renderWithQuery(<WorkoutHome initData="signed-init-data" />);

    await waitFor(() => {
      expect(screen.getByRole('button', { name: 'Отменить тренировку' })).toBeInTheDocument();
    });

    fireEvent.click(screen.getByRole('button', { name: 'Отменить тренировку' }));
    fireEvent.click(screen.getByRole('button', { name: 'Подтвердить отмену' }));

    await waitFor(() => {
      expect(screen.getByText('Тренировка отменена.')).toBeInTheDocument();
    });

    expect(screen.getByRole('status')).toHaveFocus();
  });

  it('A -> B during Finish keeps screen B open, closes confirmation A, never finishes B, and allows fresh B confirmation (W103B1B-001)', async () => {
    const { backButton } = setupTelegramBackButtonMock();
    const sessionA = makeActiveSession({ id: 42, name: 'Сессия A' });
    const sessionB = makeActiveSession({ id: 99, name: 'Сессия B' });

    let activeOnServer: SessionDetail | null = sessionA;
    let resolveFinishA!: (res: Response) => void;
    const postCalls: Array<{ url: string; method: string | undefined }> = [];

    globalThis.fetch = vi.fn((url: string, init?: RequestInit) => {
      if (init?.method === 'POST') {
        postCalls.push({ url: String(url), method: init.method });
      }
      if (url.endsWith('/workouts/sessions/active')) {
        return Promise.resolve(jsonResponse(activeOnServer));
      }
      if (url.endsWith('/workouts/sessions/42/finish') && init?.method === 'POST') {
        return new Promise<Response>((resolve) => {
          resolveFinishA = resolve;
        });
      }
      if (url.endsWith('/workouts/sessions/99/finish') && init?.method === 'POST') {
        activeOnServer = null;
        return Promise.resolve(jsonResponse({ ...sessionB, status: 'completed' }));
      }
      return Promise.resolve(jsonResponse({ items: [], limit: 50, offset: 0, has_more: false }));
    }) as typeof fetch;

    const { queryClient } = renderWithQuery(<WorkoutHome initData="signed-init-data" />);

    await waitFor(() => {
      expect(screen.getByRole('heading', { name: 'Сессия A' })).toBeInTheDocument();
    });

    // Open Finish confirmation on A and submit (delayed)
    fireEvent.click(screen.getByRole('button', { name: 'Завершить тренировку' }));
    fireEvent.click(screen.getByRole('button', { name: 'Подтвердить завершение' }));
    expect(postCalls).toEqual([{ url: '/api/v1/workouts/sessions/42/finish', method: 'POST' }]);

    // Active session switches to B without unmounting WorkoutHome
    act(() => {
      activeOnServer = sessionB;
      queryClient.setQueryData(workoutKeys.sessions.active(), sessionB);
    });

    // Deliver late 200 OK for A
    await act(async () => {
      resolveFinishA(jsonResponse({ ...sessionA, status: 'completed' }));
    });

    // Screen shows B, confirmation A is closed, BackButton is restored, and active cache still holds B
    expect(screen.getByRole('heading', { name: 'Сессия B' })).toBeInTheDocument();
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'К обзору' })).toBeEnabled();
    expect(backButton.isVisible).toBe(true);
    expect(queryClient.getQueryData<SessionDetail>(workoutKeys.sessions.active())?.id).toBe(99);
    expect(postCalls).toEqual([{ url: '/api/v1/workouts/sessions/42/finish', method: 'POST' }]);

    // Fresh Finish confirmation for B works normally and targets /99/finish
    fireEvent.click(screen.getByRole('button', { name: 'Завершить тренировку' }));
    expect(screen.getByRole('dialog')).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Подтвердить завершение' }));

    await waitFor(() => {
      expect(screen.getByText('Тренировка завершена и сохранена в истории.')).toBeInTheDocument();
    });
    expect(postCalls).toEqual([
      { url: '/api/v1/workouts/sessions/42/finish', method: 'POST' },
      { url: '/api/v1/workouts/sessions/99/finish', method: 'POST' },
    ]);
    expect(queryClient.getQueryData(workoutKeys.sessions.active())).toBeNull();
  });

  it('A -> B during Abandon does not close screen B, clears confirmation A, and protects active cache B (W103B1B-001)', async () => {
    const sessionA = makeActiveSession({ id: 42, name: 'Сессия A' });
    const sessionB = makeActiveSession({ id: 99, name: 'Сессия B' });

    let activeOnServer: SessionDetail | null = sessionA;
    let resolveAbandonA!: (res: Response) => void;
    const postUrls: string[] = [];

    globalThis.fetch = vi.fn((url: string, init?: RequestInit) => {
      if (init?.method === 'POST') {
        postUrls.push(String(url));
      }
      if (url.endsWith('/workouts/sessions/active')) {
        return Promise.resolve(jsonResponse(activeOnServer));
      }
      if (url.endsWith('/workouts/sessions/42/abandon') && init?.method === 'POST') {
        return new Promise<Response>((resolve) => {
          resolveAbandonA = resolve;
        });
      }
      return Promise.resolve(jsonResponse({ items: [], limit: 50, offset: 0, has_more: false }));
    }) as typeof fetch;

    const { queryClient } = renderWithQuery(<WorkoutHome initData="signed-init-data" />);

    await waitFor(() => {
      expect(screen.getByRole('heading', { name: 'Сессия A' })).toBeInTheDocument();
    });

    fireEvent.click(screen.getByRole('button', { name: 'Отменить тренировку' }));
    fireEvent.click(screen.getByRole('button', { name: 'Подтвердить отмену' }));

    act(() => {
      activeOnServer = sessionB;
      queryClient.setQueryData(workoutKeys.sessions.active(), sessionB);
    });

    await act(async () => {
      resolveAbandonA(jsonResponse({ ...sessionA, status: 'abandoned' }));
    });

    expect(screen.getByRole('heading', { name: 'Сессия B' })).toBeInTheDocument();
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
    expect(queryClient.getQueryData<SessionDetail>(workoutKeys.sessions.active())?.id).toBe(99);
    expect(postUrls).toEqual(['/api/v1/workouts/sessions/42/abandon']);
  });

  it('A -> B on timeout/network failure of A does not show A error on B or block B actions (W103B1B-001)', async () => {
    const { backButton } = setupTelegramBackButtonMock();
    const sessionA = makeActiveSession({ id: 42, name: 'Сессия A' });
    const sessionB = makeActiveSession({ id: 99, name: 'Сессия B' });

    let activeOnServer: SessionDetail | null = sessionA;
    let rejectFinishA!: (reason?: unknown) => void;
    const postUrls: string[] = [];

    globalThis.fetch = vi.fn((url: string, init?: RequestInit) => {
      if (init?.method === 'POST') {
        postUrls.push(String(url));
      }
      if (url.endsWith('/workouts/sessions/active')) {
        return Promise.resolve(jsonResponse(activeOnServer));
      }
      if (url.endsWith('/workouts/sessions/42/finish') && init?.method === 'POST') {
        return new Promise<Response>((_resolve, reject) => {
          rejectFinishA = reject;
        });
      }
      return Promise.resolve(jsonResponse({ items: [], limit: 50, offset: 0, has_more: false }));
    }) as typeof fetch;

    const { queryClient } = renderWithQuery(<WorkoutHome initData="signed-init-data" />);

    await waitFor(() => {
      expect(screen.getByRole('heading', { name: 'Сессия A' })).toBeInTheDocument();
    });

    fireEvent.click(screen.getByRole('button', { name: 'Завершить тренировку' }));
    fireEvent.click(screen.getByRole('button', { name: 'Подтвердить завершение' }));

    act(() => {
      activeOnServer = sessionB;
      queryClient.setQueryData(workoutKeys.sessions.active(), sessionB);
    });

    await act(async () => {
      rejectFinishA(new TypeError('Request timed out'));
    });

    expect(screen.getByRole('heading', { name: 'Сессия B' })).toBeInTheDocument();
    expect(screen.queryByRole('alert')).not.toBeInTheDocument();
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Завершить тренировку' })).toBeEnabled();
    expect(backButton.isVisible).toBe(true);
    expect(queryClient.getQueryData<SessionDetail>(workoutKeys.sessions.active())?.id).toBe(99);
    expect(postUrls).toEqual(['/api/v1/workouts/sessions/42/finish']);
  });

  it('in-place session prop change A -> B on ActiveSessionScreen resets confirmation, error, and Retry without key remount (W103B1B-001)', async () => {
    const { backButton } = setupTelegramBackButtonMock();
    const sessionA = makeActiveSession({ id: 42, name: 'Сессия A' });
    const sessionB = makeActiveSession({ id: 99, name: 'Сессия B' });

    const postUrls: string[] = [];
    const onBack = vi.fn();
    const onClosed = vi.fn();

    globalThis.fetch = vi.fn(async (url: string, init?: RequestInit) => {
      if (init?.method === 'POST') {
        postUrls.push(String(url));
      }
      if (url.endsWith('/workouts/sessions/42/finish') && init?.method === 'POST') {
        return jsonResponse({ detail: 'Transient failure' }, 500);
      }
      if (url.endsWith('/workouts/sessions/99/finish') && init?.method === 'POST') {
        return jsonResponse({ ...sessionB, status: 'completed' });
      }
      if (url.endsWith('/workouts/sessions/active')) {
        return jsonResponse(sessionB);
      }
      return jsonResponse({ items: [], limit: 50, offset: 0, has_more: false });
    }) as typeof fetch;

    const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    queryClient.setQueryData(workoutKeys.sessions.active(), sessionA);

    const { rerender } = render(
      <I18nProvider initial="ru">
        <QueryClientProvider client={queryClient}>
          <ActiveSessionScreen session={sessionA} onBack={onBack} onClosed={onClosed} />
        </QueryClientProvider>
      </I18nProvider>,
    );

    // Fail Finish on A so confirmation + error + Retry state exist inside ActiveSessionScreen
    fireEvent.click(screen.getByRole('button', { name: 'Завершить тренировку' }));
    fireEvent.click(screen.getByRole('button', { name: 'Подтвердить завершение' }));

    await waitFor(() => {
      expect(screen.getByRole('alert')).toHaveTextContent('Не удалось завершить тренировку');
    });
    expect(screen.getByRole('button', { name: 'Повторить' })).toBeInTheDocument();

    // Update props A -> B IN PLACE (same component instance, no key change!)
    queryClient.setQueryData(workoutKeys.sessions.active(), sessionB);
    rerender(
      <I18nProvider initial="ru">
        <QueryClientProvider client={queryClient}>
          <ActiveSessionScreen session={sessionB} onBack={onBack} onClosed={onClosed} />
        </QueryClientProvider>
      </I18nProvider>,
    );

    // Confirmation A, error A, and Retry A must be completely cleared
    expect(screen.getByRole('heading', { name: 'Сессия B' })).toBeInTheDocument();
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
    expect(screen.queryByRole('alert')).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Повторить' })).not.toBeInTheDocument();
    expect(backButton.isVisible).toBe(true);
    expect(postUrls).toEqual(['/api/v1/workouts/sessions/42/finish']);

    // Fresh confirmation for B works and calls /99/finish
    fireEvent.click(screen.getByRole('button', { name: 'Завершить тренировку' }));
    fireEvent.click(screen.getByRole('button', { name: 'Подтвердить завершение' }));

    await waitFor(() => {
      expect(onClosed).toHaveBeenCalledWith(
        expect.objectContaining({ action: 'finish', sessionId: 99, reconciled: false }),
      );
    });
    expect(postUrls).toEqual([
      '/api/v1/workouts/sessions/42/finish',
      '/api/v1/workouts/sessions/99/finish',
    ]);
  });
});
