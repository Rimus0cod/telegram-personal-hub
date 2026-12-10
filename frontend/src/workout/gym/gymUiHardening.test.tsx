import '@testing-library/jest-dom/vitest';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { I18nProvider } from '../../i18n-provider';
import ActiveSessionScreen from '../ActiveSessionScreen';
import { workoutKeys } from '../queryKeys';
import type { SessionDetail, SessionSet } from '../types';
import { resetGymSessionControllersForTests } from './gymSessionStore';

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
    planned_sets: 1,
    working_sets: 1,
    completed_sets: 0,
    planned_volume: 640,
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
        sets: [makeSet({ id: 101, set_number: 1 })],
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

describe('Workout 1.0.3b.4.3.4 — Gym Mode UI Hardening & Regression Coverage', () => {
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

  it('Session switching A -> B: isolates Previous Results, selectedExerciseId, confirmation dialog, and late responses', async () => {
    const sessionA = makeSession({
      id: 50,
      name: 'Сессия A',
      exercises: [
        {
          id: 10,
          source_exercise_id: 1,
          exercise_name: 'Жим лёжа A',
          sort_order: 1,
          status: 'pending',
          notes: null,
          sets: [makeSet({ id: 101, set_number: 1 })],
        },
        {
          id: 11,
          source_exercise_id: 2,
          exercise_name: 'Разводка A',
          sort_order: 2,
          status: 'pending',
          notes: null,
          sets: [makeSet({ id: 102, set_number: 1 })],
        },
      ],
    });
    const sessionB = makeSession({
      id: 51,
      name: 'Сессия B',
      exercises: [
        {
          id: 20,
          source_exercise_id: 3,
          exercise_name: 'Приседания B',
          sort_order: 1,
          status: 'pending',
          notes: null,
          sets: [makeSet({ id: 201, set_number: 1, target_weight: 100 })],
        },
      ],
    });

    let resolveLatePrevA!: (res: Response) => void;
    const prevRequests: number[] = [];

    vi.spyOn(globalThis, 'fetch').mockImplementation((input) => {
      const url = String(input);
      if (url.endsWith('/sessions/50/previous-results')) {
        prevRequests.push(50);
        return new Promise<Response>((resolve) => {
          resolveLatePrevA = resolve;
        });
      }
      if (url.endsWith('/sessions/51/previous-results')) {
        prevRequests.push(51);
        return Promise.resolve(
          jsonResponse({
            session_id: 51,
            items: [
              {
                session_exercise_id: 20,
                exercise_id: 3,
                previous_session_id: 40,
                previous_session_name: 'Прошлая B',
                previous_session_date: '2026-12-01T10:00:00.000Z',
                sets: [
                  {
                    set_number: 1,
                    actual_reps: 5,
                    actual_weight: 110,
                    actual_rir: 1,
                    actual_rpe: null,
                    completed: true,
                    completed_at: '2026-12-01T10:15:00.000Z',
                  },
                ],
              },
            ],
          }),
        );
      }
      return Promise.resolve(jsonResponse({}));
    });

    const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    queryClient.setQueryData(workoutKeys.sessions.active(), sessionA);
    const onClosed = vi.fn();

    const { rerender } = render(
      <QueryClientProvider client={queryClient}>
        <I18nProvider initial="ru">
          <ActiveSessionScreen session={sessionA} onBack={vi.fn()} onClosed={onClosed} />
        </I18nProvider>
      </QueryClientProvider>,
    );

    // Select second exercise in A and open Finish confirmation dialog for A.
    fireEvent.click(screen.getByRole('button', { name: /2\. Разводка A/i }));
    fireEvent.click(screen.getByRole('button', { name: 'Завершить тренировку' }));
    expect(screen.getByRole('dialog')).toBeInTheDocument();

    // Switch in-place to session B while A's previous-results is still pending and dialog A was open.
    queryClient.setQueryData(workoutKeys.sessions.active(), sessionB);
    rerender(
      <QueryClientProvider client={queryClient}>
        <I18nProvider initial="ru">
          <ActiveSessionScreen session={sessionB} onBack={vi.fn()} onClosed={onClosed} />
        </I18nProvider>
      </QueryClientProvider>,
    );

    // Dialog from A must be closed, exercise must switch to B's exercise, and B's previous results must load.
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
    expect(screen.getByRole('heading', { name: 'Приседания B' })).toBeInTheDocument();
    await waitFor(() => {
      expect(screen.getByText(/Прошлая B/)).toBeInTheDocument();
    });

    // Resolve late previous-results for A: must NOT overwrite B's UI.
    await act(async () => {
      resolveLatePrevA(
        jsonResponse({
          session_id: 50,
          items: [
            {
              session_exercise_id: 10,
              exercise_id: 1,
              previous_session_id: 30,
              previous_session_name: 'Устаревшая A',
              previous_session_date: '2026-11-20T10:00:00.000Z',
              sets: [],
            },
          ],
        }),
      );
    });

    expect(screen.queryByText(/Устаревшая A/)).not.toBeInTheDocument();
    expect(screen.getByText(/Прошлая B/)).toBeInTheDocument();
    expect(onClosed).not.toHaveBeenCalled();
    expect(prevRequests).toEqual([50, 51]);
  });

  it('Performance & Empty states: does not refetch Previous Results on exercise switch, handles empty exercises/sets, and cleans up intervals on unmount', async () => {
    const multiExerciseSession = makeSession({
      id: 52,
      exercises: [
        {
          id: 10,
          source_exercise_id: 1,
          exercise_name: 'Очень длинное название упражнения для проверки переполнения на 320px',
          sort_order: 1,
          status: 'pending',
          notes: null,
          sets: [],
        },
        {
          id: 11,
          source_exercise_id: 2,
          exercise_name: 'Тяга блока',
          sort_order: 2,
          status: 'pending',
          notes: null,
          sets: [makeSet({ id: 102, set_number: 1 })],
        },
      ],
    });

    let prevCalls = 0;
    vi.spyOn(globalThis, 'fetch').mockImplementation((input) => {
      if (String(input).endsWith('/previous-results')) {
        prevCalls += 1;
        return Promise.resolve(jsonResponse({ session_id: 52, items: [] }));
      }
      return Promise.resolve(jsonResponse({}));
    });

    const clearIntervalSpy = vi.spyOn(window, 'clearInterval');
    const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });

    const { rerender, unmount } = render(
      <QueryClientProvider client={queryClient}>
        <I18nProvider initial="ru">
          <ActiveSessionScreen session={multiExerciseSession} onBack={vi.fn()} onClosed={vi.fn()} />
        </I18nProvider>
      </QueryClientProvider>,
    );

    await waitFor(() => {
      expect(prevCalls).toBe(1);
    });
    expect(screen.getByText('Подходы не заданы.')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Добавить подход' })).toBeInTheDocument();

    // Switching exercises must NOT trigger a second previous-results request.
    fireEvent.click(screen.getByRole('button', { name: /2\. Тяга блока/i }));
    expect(screen.getByRole('heading', { name: 'Тяга блока' })).toBeInTheDocument();
    expect(prevCalls).toBe(1);

    // Empty exercise list renders localized empty state.
    rerender(
      <QueryClientProvider client={queryClient}>
        <I18nProvider initial="ru">
          <ActiveSessionScreen
            session={makeSession({ id: 52, exercises: [], exercise_count: 0 })}
            onBack={vi.fn()}
            onClosed={vi.fn()}
          />
        </I18nProvider>
      </QueryClientProvider>,
    );
    expect(screen.getByText('Упражнений пока нет')).toBeInTheDocument();

    unmount();
    expect(clearIntervalSpy).toHaveBeenCalled();
  });

  it('Localization & Accessibility: renders RU/UK/EN without nested interactive buttons and preserves accessible labels', () => {
    vi.spyOn(globalThis, 'fetch').mockImplementation(() =>
      Promise.resolve(jsonResponse({ session_id: 50, items: [] })),
    );

    const locales: Array<{ lang: 'ru' | 'uk' | 'en'; addText: string; finishText: string }> = [
      { lang: 'ru', addText: 'Добавить подход', finishText: 'Завершить тренировку' },
      { lang: 'uk', addText: 'Додати підхід', finishText: 'Завершити тренування' },
      { lang: 'en', addText: 'Add set', finishText: 'Finish workout' },
    ];

    for (const { lang, addText, finishText } of locales) {
      resetGymSessionControllersForTests();
      const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });
      const { container } = render(
        <QueryClientProvider client={queryClient}>
          <I18nProvider initial={lang}>
            <ActiveSessionScreen session={makeSession()} onBack={vi.fn()} onClosed={vi.fn()} />
          </I18nProvider>
        </QueryClientProvider>,
      );

      expect(screen.getByRole('button', { name: addText })).toBeInTheDocument();
      expect(screen.getByRole('button', { name: finishText })).toBeInTheDocument();

      // Verify zero nested interactive elements (button inside button).
      const nestedButtons = container.querySelectorAll('button button');
      expect(nestedButtons.length).toBe(0);

      cleanup();
    }
  });
});
