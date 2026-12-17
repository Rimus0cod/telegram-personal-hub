import '@testing-library/jest-dom/vitest';
import type { ReactNode } from 'react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { act, cleanup, fireEvent, render, renderHook, screen, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { I18nProvider } from '../../i18n-provider';
import GymSetRow from './GymSetRow';
import ActiveSessionScreen from '../ActiveSessionScreen';
import type { SessionDetail, SessionPreviousResults, SessionSet } from '../types';
import { resetGymSessionControllersForTests } from './gymSessionStore';
import { useSessionPreviousResults } from './useSessionPreviousResults';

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
    exercise_count: 2,
    planned_sets: 3,
    working_sets: 3,
    completed_sets: 0,
    planned_volume: 1920,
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
        notes: 'Контролировать негативную фазу',
        sets: [
          makeSet({ id: 102, set_number: 2, target_weight: null, target_reps_min: null, target_reps_max: null, target_rir: null, rest_seconds: null }),
          makeSet({ id: 101, set_number: 1 }),
        ],
      },
      {
        id: 11,
        source_exercise_id: 2,
        exercise_name: 'Тяга штанги',
        sort_order: 2,
        status: 'pending',
        notes: null,
        sets: [makeSet({ id: 201, set_number: 1, target_weight: 70, target_reps_min: 10, target_reps_max: 12 })],
      },
    ],
    ...overrides,
  };
}

function renderScreen(
  session: SessionDetail,
  options: {
    lang?: 'ru' | 'uk' | 'en';
    onBack?: () => void;
    onClosed?: () => void;
    queryClient?: QueryClient;
  } = {},
) {
  const queryClient =
    options.queryClient ??
    new QueryClient({ defaultOptions: { queries: { retry: false } } });
  const Wrapper = ({ children }: { children: ReactNode }) => (
    <QueryClientProvider client={queryClient}>
      <I18nProvider initial={options.lang ?? 'ru'}>{children}</I18nProvider>
    </QueryClientProvider>
  );
  return {
    queryClient,
    ...render(
      <ActiveSessionScreen
        session={session}
        onBack={options.onBack ?? vi.fn()}
        onClosed={options.onClosed ?? vi.fn()}
      />,
      { wrapper: Wrapper },
    ),
  };
}

function jsonResponse(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'Content-Type': 'application/json' },
  });
}

async function flushMicrotasks(turns = 6): Promise<void> {
  for (let i = 0; i < turns; i += 1) {
    await Promise.resolve();
  }
}

describe('Workout 1.0.3b.4.3.2 — Exercise Workspace & Set Logging', () => {
  const originalFetch = globalThis.fetch;
  const originalTelegram = (window as unknown as { Telegram?: unknown }).Telegram;

  beforeEach(() => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date('2026-12-10T12:00:00.000Z'));
    (window as unknown as { Telegram: unknown }).Telegram = {
      WebApp: { initData: 'signed-init-data' },
    };
    window.localStorage.clear();
    resetGymSessionControllersForTests();
  });

  afterEach(() => {
    cleanup();
    resetGymSessionControllersForTests();
    globalThis.fetch = originalFetch;
    if (originalTelegram === undefined) {
      delete (window as unknown as { Telegram?: unknown }).Telegram;
    } else {
      (window as unknown as { Telegram: unknown }).Telegram = originalTelegram;
    }
    vi.useRealTimers();
    vi.restoreAllMocks();
  });

  it('fills only empty fields, preserves zero, edits notes and respects closing locks',()=>{
    const update=vi.fn();
    const props={setItem:makeSet({actual_weight:0}),previousSet:{actual_weight:63,actual_reps:9},
      previousWorkout:{actual_weight:81,actual_reps:7},isClosing:false,syncStatus:'saved' as const,
      onUpdateFields:update,onFlushSet:vi.fn(),onToggleCompleted:vi.fn(),onRetryValidationBlocked:vi.fn()};
    const row=(closing:boolean)=><I18nProvider initial="ru"><GymSetRow {...props} isClosing={closing}/></I18nProvider>;
    const view=render(row(false));
    for(const [title,reps] of [['Как в прошлом подходе',9],['По плану',8],['Как в прошлый раз',7]]){
      fireEvent.click(screen.getByText(title));
      expect(update).toHaveBeenLastCalledWith(101,{actual_reps:reps});
    }
    fireEvent.click(screen.getByLabelText('Правка подхода #1'));
    fireEvent.click(screen.getByText('+2,5 кг'));
    expect(update).toHaveBeenLastCalledWith(101,{actual_weight:2.5});
    fireEvent.change(screen.getByLabelText('Заметка к подходу #1'),{target:{value:'Плечо'}});
    expect(update).toHaveBeenLastCalledWith(101,{notes:'Плечо'});
    view.rerender(row(true));
    expect(screen.getByText('По плану').closest('button')).toBeDisabled();
    expect(screen.getByLabelText('Заметка к подходу #1')).toBeDisabled();
  });

  it('displays selected exercise, sorts sets by set_number, shows target values and empty states, and switches exercises', async () => {
    const prevData: SessionPreviousResults = {
      session_id: 50,
      items: [
        {
          session_exercise_id: 10,
          exercise_id: 1,
          previous_session_id: 40,
          previous_session_name: 'Прошлая A',
          previous_session_date: '2026-12-03T10:00:00.000Z',
          sets: [
            {
              set_number: 1,
              set_type: 'working',
              actual_weight: 0,
              actual_reps: 10,
              actual_rir: 0,
              actual_rpe: null,
              completed: true,
              completed_at: '2026-12-03T10:15:00.000Z',
            },
            {
              set_number: 2,
              set_type: 'working',
              actual_weight: null,
              actual_reps: null,
              actual_rir: null,
              actual_rpe: null,
              completed: false,
              completed_at: null,
            },
          ],
        },
        {
          session_exercise_id: 11,
          exercise_id: 2,
          previous_session_id: null,
          previous_session_name: null,
          previous_session_date: null,
          sets: [],
        },
      ],
    };

    globalThis.fetch = vi.fn(async (url) => {
      if (String(url).includes('/previous-results')) {
        return jsonResponse(prevData);
      }
      return jsonResponse({});
    }) as typeof fetch;

    renderScreen(makeSession());
    await act(async () => {
      await Promise.resolve();
      await Promise.resolve();
    });

    expect(screen.getByRole('heading', { name: 'Жим лёжа' })).toBeInTheDocument();
    expect(screen.getByText('Целевых подходов: 2')).toBeInTheDocument();
    expect(screen.getByText('Контролировать негативную фазу')).toBeInTheDocument();

    // Sets sorted #1 then #2 even though input array had #2 first
    const weightInputs = screen.getAllByLabelText(/Фактический вес, подход #/);
    expect(weightInputs[0]).toHaveAttribute('aria-label', 'Фактический вес, подход #1');
    expect(weightInputs[1]).toHaveAttribute('aria-label', 'Фактический вес, подход #2');

    // Previous results distinguish 0 vs null
    expect(screen.getByText('#1: 10 × 0 кг · RIR 0')).toBeInTheDocument();
    expect(screen.getByText('#2: — × —')).toBeInTheDocument();

    // Switch to second exercise
    fireEvent.click(screen.getByRole('button', { name: /2\. Тяга штанги/ }));
    expect(screen.getByRole('heading', { name: 'Тяга штанги' })).toBeInTheDocument();
    expect(screen.getByText('Прошлых результатов по этому упражнению нет.')).toBeInTheDocument();
  });

  it('handles weight (comma/point), reps, RIR/RPE, null vs 0, invalid input, focus preservation, blur sync, and 422 rollback', async () => {
    const patchBodies: Array<Record<string, unknown>> = [];
    let failNextWith422 = false;

    globalThis.fetch = vi.fn(async (url, init) => {
      if (String(url).includes('/previous-results')) {
        return jsonResponse({ session_id: 50, items: [] });
      }
      if (String(url).includes('/sets/') && init?.method === 'PATCH') {
        const body = JSON.parse(String(init.body)) as Record<string, unknown>;
        patchBodies.push(body);
        if (failNextWith422) {
          return jsonResponse(
            {
              detail: [
                { loc: ['body', 'actual_weight'], msg: 'ensure this value is <= 1000', type: 'value_error' },
              ],
            },
            422,
          );
        }
        return jsonResponse(makeSet({ id: 101, ...body }));
      }
      return jsonResponse({});
    }) as typeof fetch;

    const session = makeSession();
    const sharedQueryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    const { rerender } = renderScreen(session, { queryClient: sharedQueryClient });
    await act(async () => {
      await flushMicrotasks();
    });

    const weightInput = screen.getByLabelText('Фактический вес, подход #1') as HTMLInputElement;
    const repsInput = screen.getByLabelText('Фактические повторения, подход #1') as HTMLInputElement;

    // 1. Focus and type decimal comma -> keeps raw "82," while focused, sends 82.5 on "82,5"
    fireEvent.focus(weightInput);
    fireEvent.change(weightInput, { target: { value: '82,' } });
    expect(weightInput.value).toBe('82,');
    expect(patchBodies).toHaveLength(0);

    // Rerender while focused MUST NOT overwrite user's in-progress raw text
    rerender(
      <ActiveSessionScreen session={session} onBack={vi.fn()} onClosed={vi.fn()} />,
    );
    expect(weightInput.value).toBe('82,');

    fireEvent.change(weightInput, { target: { value: '82,5' } });
    expect(weightInput.value).toBe('82,5');

    // Invalid input does NOT send 0 or valid number
    fireEvent.change(repsInput, { target: { value: 'abc' } });
    expect(screen.getByText('Повторения: целое число от 0 до 100.')).toBeInTheDocument();
    expect(patchBodies).toHaveLength(0);

    // Fix reps to 8, blur weight -> flushes PATCH with 82.5 and 8
    fireEvent.change(repsInput, { target: { value: '8' } });
    await act(async () => {
      fireEvent.blur(weightInput);
      await Promise.resolve();
      await Promise.resolve();
    });

    expect(patchBodies[patchBodies.length - 1]).toEqual(
      expect.objectContaining({ actual_weight: 82.5, actual_reps: 8 }),
    );
    expect(weightInput.value).toBe('82.5');

    // Empty string sends null (NEVER 0)
    fireEvent.focus(weightInput);
    fireEvent.change(weightInput, { target: { value: '' } });
    await act(async () => {
      fireEvent.blur(weightInput);
      await Promise.resolve();
      await Promise.resolve();
    });
    expect(patchBodies[patchBodies.length - 1].actual_weight).toBeNull();
    expect(weightInput.value).toBe('');

    // Explicit "0" sends 0
    fireEvent.focus(weightInput);
    fireEvent.change(weightInput, { target: { value: '0' } });
    await act(async () => {
      fireEvent.blur(weightInput);
      await Promise.resolve();
      await Promise.resolve();
    });
    expect(patchBodies[patchBodies.length - 1].actual_weight).toBe(0);
    expect(weightInput.value).toBe('0');

    // Set #1 has target_rir: 2, so RIR / RPE inputs are already visible
    const rirInput = screen.getByLabelText('Фактический RIR, подход #1') as HTMLInputElement;
    const rpeInput = screen.getByLabelText('Фактический RPE, подход #1') as HTMLInputElement;
    fireEvent.focus(rirInput);
    fireEvent.change(rirInput, { target: { value: '1' } });
    fireEvent.focus(rpeInput);
    fireEvent.change(rpeInput, { target: { value: '8.5' } });
    await act(async () => {
      fireEvent.blur(rpeInput);
      await Promise.resolve();
      await Promise.resolve();
    });
    expect(patchBodies[patchBodies.length - 1]).toEqual(
      expect.objectContaining({ actual_rir: 1, actual_rpe: 8.5 }),
    );

    // 422 rollback restores previous server value (0) when not focused
    failNextWith422 = true;
    fireEvent.focus(weightInput);
    fireEvent.change(weightInput, { target: { value: '999' } });
    await act(async () => {
      fireEvent.blur(weightInput);
      await Promise.resolve();
      await Promise.resolve();
      await Promise.resolve();
    });
    expect(weightInput.value).toBe('0');
    expect(screen.getByRole('alert')).toBeInTheDocument();
  });

  it('supports Complete and Uncomplete through Data Engine with optimistic update and rollback on error', async () => {
    vi.useRealTimers();
    let failComplete = false;
    const completeCalls: string[] = [];

    globalThis.fetch = vi.fn(async (url, init) => {
      if (String(url).includes('/previous-results')) {
        return jsonResponse({ session_id: 50, items: [] });
      }
      if (String(url).includes('/complete') || String(url).includes('/uncomplete')) {
        completeCalls.push(`${init?.method} ${String(url)}`);
        if (failComplete) {
          return jsonResponse({ detail: 'Server error' }, 500);
        }
        const isComplete = String(url).endsWith('/complete');
        return jsonResponse(
          makeSet({
            id: 101,
            actual_reps: 8,
            completed: isComplete,
            completed_at: isComplete ? '2026-12-10T12:00:00.000Z' : null,
          }),
        );
      }
      return jsonResponse({});
    }) as typeof fetch;

    renderScreen(
      makeSession({
        exercises: [
          {
            id: 10,
            source_exercise_id: 1,
            exercise_name: 'Жим лёжа',
            sort_order: 1,
            status: 'pending',
            notes: null,
            sets: [makeSet({ id: 101, set_number: 1, actual_reps: 8 })],
          },
        ],
      }),
    );
    await act(async () => {
      await flushMicrotasks();
    });

    const completeBtn = screen.getByRole('button', { name: 'Отметить подход #1 выполненным' });
    expect(completeBtn).toHaveAttribute('aria-pressed', 'false');

    fireEvent.click(completeBtn);
    await waitFor(() => {
      expect(completeCalls).toEqual(['POST /api/v1/workouts/sessions/50/sets/101/complete']);
    });
    const uncompleteBtn = screen.getByRole('button', { name: 'Отменить выполнение подхода #1' });
    expect(uncompleteBtn).toHaveAttribute('aria-pressed', 'true');
    expect(screen.getByText('Выполнен')).toBeInTheDocument();

    // Uncomplete
    fireEvent.click(uncompleteBtn);
    await waitFor(() => {
      expect(completeCalls).toEqual([
        'POST /api/v1/workouts/sessions/50/sets/101/complete',
        'POST /api/v1/workouts/sessions/50/sets/101/uncomplete',
      ]);
    });
    expect(
      screen.getByRole('button', { name: 'Отметить подход #1 выполненным' }),
    ).toHaveAttribute('aria-pressed', 'false');

    // Error on Complete (422) rolls back optimistic completion
    failComplete = true;
    globalThis.fetch = vi.fn(async (url) => {
      if (String(url).includes('/previous-results')) {
        return jsonResponse({ session_id: 50, items: [] });
      }
      return jsonResponse({ detail: 'Cannot complete' }, 422);
    }) as typeof fetch;

    fireEvent.click(screen.getByRole('button', { name: 'Отметить подход #1 выполненным' }));
    await waitFor(() => {
      const alerts = screen.getAllByRole('alert');
      expect(alerts.some((el) => el.textContent?.includes('Cannot complete'))).toBe(true);
    });
    expect(screen.getByText('Заблокировано')).toBeInTheDocument();
    expect(screen.getByRole('status')).toHaveTextContent('Ошибка синхронизации');
  });

  it('handles Previous Results loading, error/Retry, and skips request when sessionId is missing', async () => {
    vi.useRealTimers();
    // 1. No request when sessionId is null/invalid
    const spyFetch = vi.fn(async () => jsonResponse({ session_id: 0, items: [] }));
    globalThis.fetch = spyFetch as typeof fetch;

    const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    const Wrapper = ({ children }: { children: ReactNode }) => (
      <QueryClientProvider client={queryClient}>{children}</QueryClientProvider>
    );
    renderHook(() => useSessionPreviousResults(null), { wrapper: Wrapper });
    expect(spyFetch).not.toHaveBeenCalled();

    // 2. Loading -> Error -> Retry -> Success
    let resolvePrev!: (res: Response) => void;
    let attempt = 0;
    globalThis.fetch = vi.fn((url) => {
      if (String(url).includes('/previous-results')) {
        attempt += 1;
        if (attempt === 1) {
          return new Promise<Response>((resolve) => {
            resolvePrev = resolve;
          });
        }
        return Promise.resolve(
          jsonResponse({
            session_id: 50,
            items: [
              {
                session_exercise_id: 10,
                exercise_id: 1,
                previous_session_id: 40,
                previous_session_name: 'Прошлая A',
                previous_session_date: '2026-12-03T10:00:00.000Z',
                sets: [
                  {
                    set_number: 1,
                    set_type: 'working',
                    actual_weight: 75,
                    actual_reps: 8,
                    actual_rir: null,
                    actual_rpe: 8,
                    completed: true,
                    completed_at: '2026-12-03T10:15:00.000Z',
                  },
                ],
              },
            ],
          }),
        );
      }
      return Promise.resolve(jsonResponse({}));
    }) as typeof fetch;

    renderScreen(makeSession());
    await waitFor(() => {
      expect(screen.getByText('Загружаем прошлые результаты…')).toBeInTheDocument();
    });

    await act(async () => {
      resolvePrev(jsonResponse({ detail: 'Network error' }, 500));
    });
    await waitFor(() => {
      expect(screen.getByText('Не удалось загрузить прошлые результаты.')).toBeInTheDocument();
    });

    fireEvent.click(screen.getByRole('button', { name: 'Повторить' }));
    await waitFor(() => {
      expect(screen.getByText('#1: 8 × 75 кг · RPE 8')).toBeInTheDocument();
    });
  });
});
