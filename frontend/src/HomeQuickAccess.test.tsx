import '@testing-library/jest-dom/vitest';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { act, cleanup, fireEvent, render, renderHook, screen, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { ReactNode } from 'react';
import App from './App';
import { I18nProvider } from './i18n-provider';
import { workoutKeys } from './workout/queryKeys';
import { formatCalendarDate, getTodayCalendarDate } from './workout/schedule-utils';
import type { ProgramDetail, SessionDetail } from './workout/types';
import { useStartWorkoutSession } from './workout/useStartWorkoutSession';

function jsonResponse(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'Content-Type': 'application/json' },
  });
}

function makeActiveSession(overrides: Partial<SessionDetail> = {}): SessionDetail {
  return {
    id: 77,
    name: 'Жим и плечи',
    status: 'in_progress',
    started_at: '2026-12-16T10:00:00.000Z',
    finished_at: null,
    duration_seconds: null,
    notes: null,
    program_id: null,
    program_week_id: null,
    template_id: null,
    exercise_count: 1,
    planned_sets: 3,
    working_sets: 3,
    completed_sets: 1,
    planned_volume: 1200,
    actual_volume: 400,
    unknown_planned_sets: 0,
    unknown_actual_sets: 0,
    created_at: '2026-12-16T10:00:00.000Z',
    updated_at: '2026-12-16T10:05:00.000Z',
    exercises: [],
    ...overrides,
  };
}

function makeTodayProgram(): ProgramDetail {
  const today = getTodayCalendarDate();
  const todayStr = formatCalendarDate(today);
  const utcDay = new Date(Date.UTC(today.year, today.month - 1, today.day)).getUTCDay();
  const isoWeekday = utcDay === 0 ? 7 : utcDay;

  return {
    id: 12,
    name: 'Силовая база',
    description: null,
    goal: null,
    status: 'active',
    duration_weeks: 4,
    start_date: todayStr,
    created_at: '2026-12-01T00:00:00.000Z',
    updated_at: '2026-12-01T00:00:00.000Z',
    weeks_count: 1,
    weeks: [
      {
        id: 101,
        week_number: 1,
        name: null,
        week_type: 'normal',
        notes: null,
        schedule: [
          {
            id: 501,
            day_of_week: isoWeekday,
            template_id: 9,
            template_name: 'Верх A',
            title: 'День А · Верх',
            notes: null,
            sort_order: 1,
            exercise_count: 0,
            planned_sets: 0,
            working_sets: 0,
            planned_volume: 0,
            unknown_weight_sets: 0,
          },
        ],
      },
    ],
  };
}

function renderApp(queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } })) {
  return {
    queryClient,
    ...render(
      <QueryClientProvider client={queryClient}>
        <I18nProvider initial="ru">
          <App />
        </I18nProvider>
      </QueryClientProvider>,
    ),
  };
}

describe('Home Quick Access & Telegram Shortcut (1.2)', () => {
  beforeEach(() => {
    localStorage.clear();
  });

  afterEach(() => {
    cleanup();
    vi.restoreAllMocks();
    delete (window as Window & { Telegram?: unknown }).Telegram;
  });

  it('shows Continue Workout card when active session exists and opens Gym Mode on click', async () => {
    const active = makeActiveSession();
    (window as Window & { Telegram?: unknown }).Telegram = {
      WebApp: { initData: 'test-init-data' },
    };

    vi.spyOn(globalThis, 'fetch').mockImplementation(async (input) => {
      const url = String(input);
      if (url.endsWith('/workouts/sessions/active')) {
        return jsonResponse(active);
      }
      if (url.endsWith('/workouts/sessions/77/previous-results')) {
        return jsonResponse({ session_id: 77, items: [] });
      }
      if (url.endsWith('/auth/me')) {
        return jsonResponse({ first_name: 'Alex' });
      }
      if (url.includes('/tasks')) return jsonResponse([]);
      if (url.includes('/notes')) return jsonResponse([]);
      if (url.includes('/weather')) return jsonResponse({ city: 'Kyiv', current: null, daily: null });
      if (url.includes('/focus/stats')) return jsonResponse({});
      return jsonResponse({});
    });

    renderApp();

    const continueBtn = await screen.findByRole('button', { name: 'Продолжить тренировку' });
    expect(screen.getAllByText('Жим и плечи').length).toBeGreaterThanOrEqual(1);
    expect(screen.getByText('Выполнено подходов: 1 из 3')).toBeInTheDocument();

    fireEvent.click(continueBtn);
    await waitFor(() => {
      expect(screen.getByRole('button', { name: 'Завершить тренировку' })).toBeInTheDocument();
    });
  });

  it('shows Today Workout card, starts it on click, and prevents duplicate POST when active session is already cached', async () => {
    const program = makeTodayProgram();
    const started = makeActiveSession({ id: 88, name: 'День А · Верх' });
    (window as Window & { Telegram?: unknown }).Telegram = {
      WebApp: { initData: 'test-init-data' },
    };

    let startPosts = 0;
    let activeOnServer: SessionDetail | null = null;
    vi.spyOn(globalThis, 'fetch').mockImplementation(async (input, init) => {
      const url = String(input);
      const method = init?.method ?? 'GET';
      if (url.endsWith('/workouts/sessions/active')) {
        return jsonResponse(activeOnServer);
      }
      if (url.includes('/workouts/programs?status=active')) {
        return jsonResponse({ items: [program], total: 1, limit: 10, offset: 0, has_more: false });
      }
      if (url.endsWith('/workouts/programs/12')) {
        return jsonResponse(program);
      }
      if (url.includes('/workouts/sessions/from-schedule/12/weeks/101/schedule/501') && method === 'POST') {
        startPosts += 1;
        activeOnServer = started;
        return jsonResponse(started, 201);
      }
      if (url.endsWith('/workouts/sessions/88/previous-results')) {
        return jsonResponse({ session_id: 88, items: [] });
      }
      if (url.endsWith('/auth/me')) return jsonResponse({ first_name: 'Alex' });
      if (url.includes('/tasks')) return jsonResponse([]);
      if (url.includes('/notes')) return jsonResponse([]);
      if (url.includes('/weather')) return jsonResponse({ city: 'Kyiv', current: null, daily: null });
      if (url.includes('/focus/stats')) return jsonResponse({});
      return jsonResponse({});
    });

    const { queryClient } = renderApp();

    const startBtn = await screen.findByRole('button', { name: 'Начать' });
    expect(screen.getByText('День А · Верх')).toBeInTheDocument();

    // Double click should only fire one POST.
    fireEvent.click(startBtn);
    fireEvent.click(startBtn);

    await waitFor(() => {
      expect(screen.getByRole('button', { name: 'Завершить тренировку' })).toBeInTheDocument();
    });
    expect(startPosts).toBe(1);
    expect(queryClient.getQueryData(workoutKeys.sessions.active())).toEqual(started);
  });

  it('renders Add to Home Screen button when Telegram supports it and hides it after homeScreenAdded event', async () => {
    const addToHomeScreen = vi.fn();
    let addedCb: (() => void) | null = null;
    (window as Window & { Telegram?: unknown }).Telegram = {
      WebApp: {
        initData: 'test-init-data',
        addToHomeScreen,
        checkHomeScreenStatus: (cb: (status: 'missed' | 'added') => void) => cb('missed'),
        onEvent: (event: string, cb: () => void) => {
          if (event === 'homeScreenAdded') addedCb = cb;
        },
        offEvent: vi.fn(),
      },
    };

    vi.spyOn(globalThis, 'fetch').mockImplementation(async (input) => {
      const url = String(input);
      if (url.endsWith('/workouts/sessions/active')) return jsonResponse(null);
      if (url.includes('/workouts/programs')) return jsonResponse({ items: [], total: 0 });
      if (url.endsWith('/auth/me')) return jsonResponse({ first_name: 'Alex' });
      if (url.includes('/tasks')) return jsonResponse([]);
      if (url.includes('/notes')) return jsonResponse([]);
      if (url.includes('/weather')) return jsonResponse({ city: 'Kyiv', current: null, daily: null });
      if (url.includes('/focus/stats')) return jsonResponse({});
      return jsonResponse({});
    });

    renderApp();

    const shortcutBtn = await screen.findByRole('button', { name: 'Добавить на рабочий стол' });
    fireEvent.click(shortcutBtn);
    expect(addToHomeScreen).toHaveBeenCalledTimes(1);

    act(() => {
      addedCb?.();
    });
    expect(screen.queryByRole('button', { name: 'Добавить на рабочий стол' })).not.toBeInTheDocument();
  });

  it('shows quick-start free workout card when no active session and no today workout', async () => {
    (window as Window & { Telegram?: unknown }).Telegram = {
      WebApp: { initData: 'test-init-data' },
    };

    vi.spyOn(globalThis, 'fetch').mockImplementation(async (input) => {
      const url = String(input);
      if (url.endsWith('/workouts/sessions/active')) return jsonResponse(null);
      if (url.includes('/workouts/programs')) return jsonResponse({ items: [], total: 0 });
      if (url.endsWith('/auth/me')) return jsonResponse({ first_name: 'Alex' });
      if (url.includes('/tasks')) return jsonResponse([]);
      if (url.includes('/notes')) return jsonResponse([]);
      if (url.includes('/weather')) return jsonResponse({ city: 'Kyiv', current: null, daily: null });
      if (url.includes('/focus/stats')) return jsonResponse({});
      return jsonResponse({});
    });

    renderApp();

    expect(await screen.findByText('Быстрый старт без программы')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Начать' })).toBeInTheDocument();
  });

  it('shows error card with Retry when active workout load fails (503) and recovers on retry', async () => {
    (window as Window & { Telegram?: unknown }).Telegram = {
      WebApp: { initData: 'test-init-data' },
    };

    let activeAttempts = 0;
    const active = makeActiveSession();
    vi.spyOn(globalThis, 'fetch').mockImplementation(async (input) => {
      const url = String(input);
      if (url.endsWith('/workouts/sessions/active')) {
        activeAttempts += 1;
        if (activeAttempts === 1) {
          return jsonResponse({ detail: 'Service unavailable' }, 503);
        }
        return jsonResponse(active);
      }
      if (url.includes('/workouts/programs')) return jsonResponse({ items: [], total: 0 });
      if (url.endsWith('/auth/me')) return jsonResponse({ first_name: 'Alex' });
      if (url.includes('/tasks')) return jsonResponse([]);
      if (url.includes('/notes')) return jsonResponse([]);
      if (url.includes('/weather')) return jsonResponse({ city: 'Kyiv', current: null, daily: null });
      if (url.includes('/focus/stats')) return jsonResponse({});
      return jsonResponse({});
    });

    renderApp();

    expect(await screen.findByText('Не удалось загрузить активную тренировку.')).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Повторить' }));

    await waitFor(() => {
      expect(screen.getByRole('button', { name: 'Продолжить тренировку' })).toBeInTheDocument();
    });
  });

  it('hides Add to Home Screen button when Telegram addToHomeScreen throws', async () => {
    (window as Window & { Telegram?: unknown }).Telegram = {
      WebApp: {
        initData: 'test-init-data',
        isVersionAtLeast: () => true,
        addToHomeScreen: () => {
          throw new Error('Not supported');
        },
        checkHomeScreenStatus: (cb: (status: 'missed') => void) => cb('missed'),
      },
    };

    vi.spyOn(globalThis, 'fetch').mockImplementation(async (input) => {
      const url = String(input);
      if (url.endsWith('/workouts/sessions/active')) return jsonResponse(null);
      if (url.includes('/workouts/programs')) return jsonResponse({ items: [], total: 0 });
      if (url.endsWith('/auth/me')) return jsonResponse({ first_name: 'Alex' });
      if (url.includes('/tasks')) return jsonResponse([]);
      if (url.includes('/notes')) return jsonResponse([]);
      if (url.includes('/weather')) return jsonResponse({ city: 'Kyiv', current: null, daily: null });
      if (url.includes('/focus/stats')) return jsonResponse({});
      return jsonResponse({});
    });

    renderApp();

    const shortcutBtn = await screen.findByRole('button', { name: 'Добавить на рабочий стол' });
    fireEvent.click(shortcutBtn);
    expect(screen.queryByRole('button', { name: 'Добавить на рабочий стол' })).not.toBeInTheDocument();
  });

  it('prevents duplicate POST in useStartWorkoutSession when active session is already cached', async () => {
    const cachedActive = makeActiveSession({ id: 91, name: 'Уже идёт' });
    const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    queryClient.setQueryData(workoutKeys.sessions.active(), cachedActive);

    const fetchSpy = vi.spyOn(globalThis, 'fetch').mockResolvedValue(jsonResponse({}));
    const onStarted = vi.fn();

    const wrapper = ({ children }: { children: ReactNode }) => (
      <QueryClientProvider client={queryClient}>
        <I18nProvider initial="ru">{children}</I18nProvider>
      </QueryClientProvider>
    );

    const { result } = renderHook(() => useStartWorkoutSession({ onStarted }), { wrapper });

    let returned: SessionDetail | null = null;
    await act(async () => {
      returned = await result.current.startFree({ name: 'Новая' });
    });

    expect(fetchSpy).not.toHaveBeenCalled();
    expect(onStarted).toHaveBeenCalledWith(cachedActive);
    expect(returned).toEqual(cachedActive);
  });

  it('shows schedule load error with Retry without falling back to free workout, and blocks scheduled launch when active check errors (503)', async () => {
    const program = makeTodayProgram();
    (window as Window & { Telegram?: unknown }).Telegram = {
      WebApp: { initData: 'test-init-data' },
    };

    let programAttempts = 0;
    vi.spyOn(globalThis, 'fetch').mockImplementation(async (input) => {
      const url = String(input);
      if (url.endsWith('/workouts/sessions/active')) {
        return jsonResponse(null);
      }
      if (url.includes('/workouts/programs?status=active')) {
        programAttempts += 1;
        if (programAttempts === 1) {
          return jsonResponse({ detail: 'Programs unavailable' }, 503);
        }
        return jsonResponse({ items: [program], total: 1, limit: 10, offset: 0, has_more: false });
      }
      if (url.endsWith('/workouts/programs/12')) {
        return jsonResponse(program);
      }
      if (url.endsWith('/auth/me')) return jsonResponse({ first_name: 'Alex' });
      if (url.includes('/tasks')) return jsonResponse([]);
      if (url.includes('/notes')) return jsonResponse([]);
      if (url.includes('/weather')) return jsonResponse({ city: 'Kyiv', current: null, daily: null });
      if (url.includes('/focus/stats')) return jsonResponse({});
      return jsonResponse({});
    });

    renderApp();

    expect(await screen.findByText('Не удалось загрузить расписание тренировок.')).toBeInTheDocument();
    expect(screen.queryByText('Быстрый старт без программы')).not.toBeInTheDocument();

    fireEvent.click(screen.getByRole('button', { name: 'Повторить' }));
    expect(await screen.findByText('День А · Верх')).toBeInTheDocument();

    // When active session check fails with 503, scheduled workout must NOT be queried or shown.
    cleanup();
    let programsRequestedWhenActiveErrored = false;
    vi.spyOn(globalThis, 'fetch').mockImplementation(async (input) => {
      const url = String(input);
      if (url.endsWith('/workouts/sessions/active')) {
        return jsonResponse({ detail: 'Active unavailable' }, 503);
      }
      if (url.includes('/workouts/programs')) {
        programsRequestedWhenActiveErrored = true;
        return jsonResponse({ items: [program], total: 1, limit: 10, offset: 0, has_more: false });
      }
      if (url.endsWith('/auth/me')) return jsonResponse({ first_name: 'Alex' });
      if (url.includes('/tasks')) return jsonResponse([]);
      if (url.includes('/notes')) return jsonResponse([]);
      if (url.includes('/weather')) return jsonResponse({ city: 'Kyiv', current: null, daily: null });
      if (url.includes('/focus/stats')) return jsonResponse({});
      return jsonResponse({});
    });

    renderApp();
    expect(await screen.findByText('Не удалось загрузить активную тренировку.')).toBeInTheDocument();
    expect(screen.queryByText('День А · Верх')).not.toBeInTheDocument();
    expect(programsRequestedWhenActiveErrored).toBe(false);
  });
});
