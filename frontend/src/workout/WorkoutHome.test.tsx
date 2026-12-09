import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import '@testing-library/jest-dom/vitest';
import { I18nProvider } from '../i18n-provider';
import WorkoutHome from './WorkoutHome';
import type {
  Exercise,
  ProgramDetail,
  ProgramSummary,
  ScheduleEntryDetail,
  SessionDetail,
  SessionSummary,
  TemplateDetail,
  TemplateSummary,
} from './types';

function jsonResponse(payload: unknown, status = 200) {
  return new Response(JSON.stringify(payload), {
    status,
    headers: { 'Content-Type': 'application/json' },
  });
}

function makeSessionDetail(overrides: Partial<SessionDetail> = {}): SessionDetail {
  return {
    id: 7,
    name: 'День А · Верх',
    status: 'in_progress',
    program_id: null,
    program_week_id: null,
    template_id: null,
    started_at: '2026-12-09T10:00:00Z',
    finished_at: null,
    duration_seconds: null,
    notes: null,
    exercise_count: 1,
    planned_sets: 4,
    working_sets: 3,
    completed_sets: 2,
    planned_volume: 1000,
    actual_volume: 500,
    unknown_actual_sets: 0,
    created_at: '2026-12-09T10:00:00Z',
    updated_at: '2026-12-09T10:15:00Z',
    exercises: [],
    ...overrides,
  };
}

function makeProgramSummary(overrides: Partial<ProgramSummary> = {}): ProgramSummary {
  return {
    id: 1,
    name: 'Сила и масса',
    description: '4-дневный сплит',
    goal: 'hypertrophy',
    duration_weeks: 4,
    start_date: null,
    status: 'active',
    weeks_count: 1,
    created_at: '2026-12-01T00:00:00Z',
    updated_at: '2026-12-01T00:00:00Z',
    ...overrides,
  };
}

function makeProgramDetail(overrides: Partial<ProgramDetail> = {}): ProgramDetail {
  return {
    ...makeProgramSummary(),
    weeks: [
      {
        id: 11,
        week_number: 1,
        name: 'Базовая неделя',
        week_type: 'normal',
        notes: 'Плавный старт',
        schedule: [
          {
            id: 21,
            day_of_week: 1,
            template_id: 5,
            template_name: 'Верх А',
            title: 'Жим и тяга',
            notes: null,
            sort_order: 0,
            exercise_count: 1,
            planned_sets: 3,
            working_sets: 3,
            planned_volume: 1500,
            unknown_weight_sets: 0,
          },
        ],
      },
    ],
    ...overrides,
  };
}

function renderWorkoutHome(props: Partial<React.ComponentProps<typeof WorkoutHome>> = {}) {
  const queryClient = new QueryClient({
    defaultOptions: {
      queries: { retry: false },
    },
  });
  const onOpenActiveSession = props.onOpenActiveSession ?? vi.fn();
  return {
    queryClient,
    onOpenActiveSession,
    ...render(
      <I18nProvider initial="ru">
        <QueryClientProvider client={queryClient}>
          <WorkoutHome
            initData="signed-init-data"
            onOpenActiveSession={onOpenActiveSession}
            {...props}
          />
        </QueryClientProvider>
      </I18nProvider>,
    ),
  };
}

describe('WorkoutHome & screens', () => {
  const originalFetch = globalThis.fetch;

  beforeEach(() => {
    vi.restoreAllMocks();
  });

  afterEach(() => {
    cleanup();
    globalThis.fetch = originalFetch;
    vi.useRealTimers();
  });

  it('shows Telegram notice when initData is missing and switches tabs', () => {
    renderWorkoutHome({ initData: '' });

    expect(
      screen.getByText('Откройте Mini App через Telegram, чтобы управлять тренировками.'),
    ).toBeInTheDocument();

    const sectionTabs = screen.getByRole('tablist', { name: 'Разделы тренировок' });
    expect(within(sectionTabs).getByRole('tab', { name: 'Обзор' })).toHaveAttribute(
      'aria-selected',
      'true',
    );
    fireEvent.click(within(sectionTabs).getByRole('tab', { name: 'Программы' }));
    expect(within(sectionTabs).getByRole('tab', { name: 'Программы' })).toHaveAttribute(
      'aria-selected',
      'true',
    );
    expect(screen.getByRole('tab', { name: 'Шаблоны' })).toBeInTheDocument();
    fireEvent.click(within(sectionTabs).getByRole('tab', { name: 'Упражнения' }));
    expect(within(sectionTabs).getByRole('tab', { name: 'Упражнения' })).toHaveAttribute(
      'aria-selected',
      'true',
    );
    fireEvent.click(within(sectionTabs).getByRole('tab', { name: 'История' }));
    expect(within(sectionTabs).getByRole('tab', { name: 'История' })).toHaveAttribute(
      'aria-selected',
      'true',
    );
  });

  it('renders active session, nearest scheduled workout, and stats in Overview', async () => {
    const activeSession = makeSessionDetail();
    const completedSummary: SessionSummary = {
      id: 4,
      name: 'Прошлая тренировка',
      status: 'completed',
      program_id: 1,
      program_week_id: 11,
      template_id: null,
      started_at: '2026-12-07T09:00:00Z',
      finished_at: '2026-12-07T09:45:00Z',
      duration_seconds: 2700,
      notes: null,
      exercise_count: 2,
      planned_sets: 6,
      working_sets: 6,
      completed_sets: 6,
      planned_volume: 1200,
      actual_volume: 1300,
      unknown_actual_sets: 0,
      created_at: '2026-12-07T09:00:00Z',
      updated_at: '2026-12-07T09:45:00Z',
    };

    globalThis.fetch = vi.fn(async (url: string) => {
      if (url.endsWith('/workouts/sessions/active')) {
        return jsonResponse(activeSession);
      }
      if (url.includes('/workouts/programs?status=active')) {
        return jsonResponse({ items: [makeProgramSummary()], limit: 10, offset: 0, has_more: false });
      }
      if (url.endsWith('/workouts/programs/1')) {
        return jsonResponse(makeProgramDetail());
      }
      if (url.includes('/workouts/sessions?status=completed')) {
        return jsonResponse({ items: [completedSummary], limit: 50, offset: 0, has_more: false });
      }
      return jsonResponse({});
    }) as typeof fetch;

    const { onOpenActiveSession } = renderWorkoutHome({ activeSession });

    await waitFor(() => {
      expect(screen.getByRole('button', { name: 'Завершить тренировку' })).toBeInTheDocument();
    });

    fireEvent.click(screen.getByRole('button', { name: 'К обзору' }));

    expect(screen.getByText('День А · Верх')).toBeInTheDocument();
    expect(screen.getByText(/Подходов выполнено: 2 из 4/)).toBeInTheDocument();

    await waitFor(() => {
      expect(screen.getByText('Жим и тяга')).toBeInTheDocument();
    });
    expect(screen.getByText(/Последняя: Прошлая тренировка/)).toBeInTheDocument();
    expect(screen.getByText('1 300 кг')).toBeInTheDocument();

    fireEvent.click(screen.getByRole('button', { name: 'Открыть тренировку' }));
    expect(onOpenActiveSession).toHaveBeenCalledTimes(1);
    expect(screen.getByRole('button', { name: 'Завершить тренировку' })).toBeInTheDocument();
  });

  it('prevents double-click and reuses the same client_id when retrying free session start', async () => {
    let resolveFirstPost!: (value: Response) => void;
    let postAttempt = 0;
    const sentClientIds: string[] = [];

    globalThis.fetch = vi.fn((url: string, init?: RequestInit) => {
      if (url.endsWith('/workouts/sessions/active')) {
        return Promise.resolve(jsonResponse(null));
      }
      if (url.includes('/workouts/programs?status=active')) {
        return Promise.resolve(jsonResponse({ items: [], limit: 10, offset: 0, has_more: false }));
      }
      if (url.includes('/workouts/sessions?status=completed')) {
        return Promise.resolve(jsonResponse({ items: [], limit: 50, offset: 0, has_more: false }));
      }
      if (url.endsWith('/workouts/sessions') && init?.method === 'POST') {
        postAttempt += 1;
        sentClientIds.push(JSON.parse(String(init.body)).client_id);
        if (postAttempt === 1) {
          return new Promise<Response>((resolve) => {
            resolveFirstPost = resolve;
          });
        }
        return Promise.resolve(jsonResponse(makeSessionDetail({ id: 55, name: 'Быстрая' }), 201));
      }
      return Promise.resolve(jsonResponse({}));
    }) as typeof fetch;

    const { onOpenActiveSession } = renderWorkoutHome();

    fireEvent.change(screen.getByLabelText('Название тренировки (необязательно)'), {
      target: { value: 'Быстрая' },
    });

    const startBtn = screen.getByRole('button', { name: 'Начать свободную тренировку' });
    fireEvent.click(startBtn);
    fireEvent.click(startBtn);

    expect(postAttempt).toBe(1);

    await act(async () => {
      resolveFirstPost(jsonResponse({ detail: 'Temporary error' }, 500));
    });

    await waitFor(() => {
      expect(screen.getByRole('alert')).toHaveTextContent('Не удалось начать тренировку');
    });

    fireEvent.click(screen.getByRole('button', { name: 'Повторить' }));

    await waitFor(() => {
      expect(onOpenActiveSession).toHaveBeenCalledTimes(1);
    });

    expect(postAttempt).toBe(2);
    expect(sentClientIds[0]).toBeTruthy();
    expect(sentClientIds[1]).toBe(sentClientIds[0]);
  });

  it('browses Programs, Weeks, Schedule entry, Templates and launches with client_id', async () => {
    const entryDetail: ScheduleEntryDetail = {
      id: 21,
      day_of_week: 1,
      template_id: 5,
      template_name: 'Верх А',
      title: 'Жим и тяга',
      notes: 'Контролируемый темп',
      sort_order: 0,
      exercise_count: 1,
      planned_sets: 1,
      working_sets: 1,
      planned_volume: 400,
      unknown_weight_sets: 0,
      exercises: [
        {
          id: 31,
          source_template_exercise_id: null,
          source_exercise_id: 10,
          exercise_name: 'Жим лёжа',
          sort_order: 0,
          notes: null,
          rest_seconds: 120,
          sets: [
            {
              id: 41,
              set_number: 1,
              set_type: 'working',
              target_reps_min: 8,
              target_reps_max: 10,
              target_weight: 0,
              target_rir: 0,
              target_rpe: 9.5,
              rest_seconds: null,
            },
          ],
        },
      ],
    };

    const templateSummary: TemplateSummary = {
      id: 5,
      name: 'Фуллбади',
      description: 'Базовый день',
      exercise_count: 1,
      planned_sets: 1,
      working_sets: 1,
      planned_volume: 0,
      unknown_weight_sets: 1,
      created_at: '2026-12-01T00:00:00Z',
      updated_at: '2026-12-01T00:00:00Z',
    };

    const templateDetail: TemplateDetail = {
      ...templateSummary,
      exercises: [
        {
          id: 51,
          exercise_id: 10,
          exercise_name: 'Подтягивания',
          exercise_is_system: true,
          primary_muscle_groups: ['lats'],
          sort_order: 0,
          notes: null,
          rest_seconds: 90,
          sets: [
            {
              id: 61,
              set_number: 1,
              set_type: 'working',
              target_reps_min: 6,
              target_reps_max: 8,
              target_weight: null,
              target_rir: 2,
              target_rpe: null,
              rest_seconds: null,
            },
          ],
        },
      ],
    };

    let activeOnServer: SessionDetail | null = null;
    const fetchMock = vi.fn(async (url: string, init?: RequestInit) => {
      if (url.endsWith('/workouts/sessions/active')) {
        return jsonResponse(activeOnServer);
      }
      if (url.includes('/workouts/programs?status=active')) {
        return jsonResponse({ items: [], limit: 10, offset: 0, has_more: false });
      }
      if (url.includes('/workouts/sessions?status=completed')) {
        return jsonResponse({ items: [], limit: 50, offset: 0, has_more: false });
      }
      if (url.includes('/workouts/programs?status=all')) {
        return jsonResponse({ items: [makeProgramSummary()], limit: 50, offset: 0, has_more: false });
      }
      if (url.endsWith('/workouts/programs/1')) {
        return jsonResponse(makeProgramDetail());
      }
      if (url.endsWith('/workouts/programs/1/weeks/11/schedule/21')) {
        return jsonResponse(entryDetail);
      }
      if (url.endsWith('/workouts/sessions/from-schedule/1/weeks/11/schedule/21') && init?.method === 'POST') {
        activeOnServer = makeSessionDetail({ id: 70, name: 'Жим и тяга' });
        return jsonResponse(activeOnServer, 201);
      }
      if (url.includes('/workouts/templates?limit=50')) {
        return jsonResponse({ items: [templateSummary], limit: 50, offset: 0, has_more: false });
      }
      if (url.endsWith('/workouts/templates/5')) {
        return jsonResponse(templateDetail);
      }
      if (url.endsWith('/workouts/sessions/from-template/5') && init?.method === 'POST') {
        return jsonResponse(makeSessionDetail({ id: 71, name: 'Фуллбади' }), 201);
      }
      return jsonResponse({});
    });
    globalThis.fetch = fetchMock as typeof fetch;

    const { onOpenActiveSession } = renderWorkoutHome();

    fireEvent.click(screen.getByRole('tab', { name: 'Программы' }));
    await waitFor(() => expect(screen.getByText('Сила и масса')).toBeInTheDocument());

    fireEvent.click(screen.getByText('Сила и масса'));
    await waitFor(() => expect(screen.getByText('Базовая неделя')).toBeInTheDocument());

    fireEvent.click(screen.getByText('Жим и тяга'));
    await waitFor(() => expect(screen.getByText('Жим лёжа')).toBeInTheDocument());
    expect(screen.getByText(/8–10 повт\. · 0 кг · RIR 0 · RPE 9,5/)).toBeInTheDocument();

    fireEvent.click(screen.getByRole('button', { name: 'Начать тренировку' }));
    await waitFor(() => expect(onOpenActiveSession).toHaveBeenCalledTimes(1));

    const scheduleCall = fetchMock.mock.calls.find(([u]) =>
      String(u).includes('/sessions/from-schedule/1/weeks/11/schedule/21'),
    );
    expect(JSON.parse(String(scheduleCall?.[1]?.body)).client_id).toBeTruthy();

    // ActiveSessionScreen opens immediately; navigate back and check Templates
    await waitFor(() => {
      expect(screen.getByRole('button', { name: 'Завершить тренировку' })).toBeInTheDocument();
    });
    fireEvent.click(screen.getByRole('button', { name: 'К обзору' }));
    const sectionTabs = screen.getByRole('tablist', { name: 'Разделы тренировок' });
    fireEvent.click(within(sectionTabs).getByRole('tab', { name: 'Программы' }));

    // Templates flow (start is blocked while active session exists)
    fireEvent.click(screen.getByRole('tab', { name: 'Шаблоны' }));
    await waitFor(() => expect(screen.getByText('Фуллбади')).toBeInTheDocument());

    fireEvent.click(screen.getByText('Фуллбади'));
    await waitFor(() => expect(screen.getByText('Подтягивания')).toBeInTheDocument());
    expect(screen.getByText('Широчайшие')).toBeInTheDocument();
    expect(
      screen.getByRole('button', { name: 'Сначала завершите активную тренировку' }),
    ).toBeDisabled();
  });

  it('launches workout from a template with client_id when no session is active', async () => {
    const templateSummary: TemplateSummary = {
      id: 5,
      name: 'Фуллбади',
      description: 'Базовый день',
      exercise_count: 1,
      planned_sets: 1,
      working_sets: 1,
      planned_volume: 0,
      unknown_weight_sets: 1,
      created_at: '2026-12-01T00:00:00Z',
      updated_at: '2026-12-01T00:00:00Z',
    };

    const templateDetail: TemplateDetail = {
      ...templateSummary,
      exercises: [
        {
          id: 51,
          exercise_id: 10,
          exercise_name: 'Подтягивания',
          exercise_is_system: true,
          primary_muscle_groups: ['lats'],
          sort_order: 0,
          notes: null,
          rest_seconds: 90,
          sets: [
            {
              id: 61,
              set_number: 1,
              set_type: 'working',
              target_reps_min: 6,
              target_reps_max: 8,
              target_weight: null,
              target_rir: 2,
              target_rpe: null,
              rest_seconds: null,
            },
          ],
        },
      ],
    };

    const fetchMock = vi.fn(async (url: string, init?: RequestInit) => {
      if (url.endsWith('/workouts/sessions/active')) {
        return jsonResponse(null);
      }
      if (url.includes('/workouts/programs?status=active')) {
        return jsonResponse({ items: [], limit: 10, offset: 0, has_more: false });
      }
      if (url.includes('/workouts/sessions?status=completed')) {
        return jsonResponse({ items: [], limit: 50, offset: 0, has_more: false });
      }
      if (url.includes('/workouts/templates?limit=50')) {
        return jsonResponse({ items: [templateSummary], limit: 50, offset: 0, has_more: false });
      }
      if (url.endsWith('/workouts/templates/5')) {
        return jsonResponse(templateDetail);
      }
      if (url.endsWith('/workouts/sessions/from-template/5') && init?.method === 'POST') {
        return jsonResponse(makeSessionDetail({ id: 71, name: 'Фуллбади' }), 201);
      }
      return jsonResponse({});
    });
    globalThis.fetch = fetchMock as typeof fetch;

    const { onOpenActiveSession } = renderWorkoutHome();

    const sectionTabs = screen.getByRole('tablist', { name: 'Разделы тренировок' });
    fireEvent.click(within(sectionTabs).getByRole('tab', { name: 'Программы' }));
    fireEvent.click(screen.getByRole('tab', { name: 'Шаблоны' }));
    await waitFor(() => expect(screen.getByText('Фуллбади')).toBeInTheDocument());

    fireEvent.click(screen.getByText('Фуллбади'));
    await waitFor(() => expect(screen.getByText('Подтягивания')).toBeInTheDocument());

    fireEvent.click(screen.getByRole('button', { name: 'Начать из шаблона' }));
    await waitFor(() => expect(onOpenActiveSession).toHaveBeenCalledTimes(1));

    const templateCall = fetchMock.mock.calls.find(([u]) =>
      String(u).includes('/sessions/from-template/5'),
    );
    expect(JSON.parse(String(templateCall?.[1]?.body)).client_id).toBeTruthy();
  });

  it('shows future-start program in Overview as scheduled before start rather than already active', async () => {
    const futureYear = new Date().getFullYear() + 1;
    const futureStart = `${futureYear}-06-15`;
    const futureProgram = makeProgramDetail({
      start_date: futureStart,
    });

    globalThis.fetch = vi.fn(async (url: string) => {
      if (url.endsWith('/workouts/sessions/active')) {
        return jsonResponse(null);
      }
      if (url.includes('/workouts/programs?status=active')) {
        return jsonResponse({
          items: [makeProgramSummary({ start_date: futureStart })],
          limit: 10,
          offset: 0,
          has_more: false,
        });
      }
      if (url.endsWith('/workouts/programs/1')) {
        return jsonResponse(futureProgram);
      }
      if (url.includes('/workouts/sessions?status=completed')) {
        return jsonResponse({ items: [], limit: 50, offset: 0, has_more: false });
      }
      return jsonResponse({});
    }) as typeof fetch;

    renderWorkoutHome();

    await waitFor(() => {
      expect(screen.getByText('Запланировано до старта программы')).toBeInTheDocument();
    });
    expect(screen.getByText('Жим и тяга')).toBeInTheDocument();
    expect(screen.queryByText('Сегодня')).not.toBeInTheDocument();
    expect(screen.getByText(/Программа начнётся/)).toBeInTheDocument();
  });

  it('debounces search, applies filters, and loads exercise detail in Exercise Library', async () => {
    const bench: Exercise = {
      id: 5,
      name: 'Bench Press',
      description: 'Barbell chest press',
      equipment: 'barbell',
      movement_type: 'horizontal_push',
      is_system: true,
      muscle_groups: { primary: ['chest'], secondary: ['triceps'] },
      created_at: '2026-12-01T00:00:00Z',
      updated_at: '2026-12-01T00:00:00Z',
    };

    const fetchMock = vi.fn(async (url: string) => {
      if (url.endsWith('/workouts/sessions/active')) {
        return jsonResponse(null);
      }
      if (url.includes('/workouts/programs?status=active')) {
        return jsonResponse({ items: [], limit: 10, offset: 0, has_more: false });
      }
      if (url.includes('/workouts/sessions?status=completed')) {
        return jsonResponse({ items: [], limit: 50, offset: 0, has_more: false });
      }
      if (url.endsWith('/workouts/muscle-groups')) {
        return jsonResponse([{ key: 'chest', sort_order: 10 }]);
      }
      if (url.includes('/workouts/exercises?')) {
        return jsonResponse({ items: [bench], limit: 20, offset: 0, has_more: false });
      }
      if (url.endsWith('/workouts/exercises/5')) {
        return jsonResponse(bench);
      }
      return jsonResponse({});
    });
    globalThis.fetch = fetchMock as typeof fetch;

    renderWorkoutHome();
    fireEvent.click(screen.getByRole('tab', { name: 'Упражнения' }));

    await waitFor(() => expect(screen.getByText('Bench Press')).toBeInTheDocument());
    expect(screen.getByRole('button', { name: 'Грудь' })).toBeInTheDocument();

    fireEvent.click(screen.getByRole('button', { name: 'Грудь' }));
    fireEvent.click(screen.getByRole('button', { name: 'Штанга' }));

    await waitFor(() => {
      const filteredCall = fetchMock.mock.calls.find(
        ([u]) =>
          String(u).includes('muscle_group=chest') && String(u).includes('equipment=barbell'),
      );
      expect(filteredCall).toBeTruthy();
    });

    vi.useFakeTimers();
    fireEvent.change(screen.getByLabelText('Поиск упражнений'), {
      target: { value: 'Bench' },
    });
    await act(async () => {
      vi.advanceTimersByTime(350);
    });
    vi.useRealTimers();

    await waitFor(() => {
      const searchCall = fetchMock.mock.calls.find(([u]) => String(u).includes('search=Bench'));
      expect(searchCall).toBeTruthy();
    });

    fireEvent.click(screen.getByText('Bench Press'));
    await waitFor(() => expect(screen.getByText('Barbell chest press')).toBeInTheDocument());
    expect(screen.getByText('Горизонтальный жим')).toBeInTheDocument();
  });

  it('filters History, paginates, and displays target vs actual with 0 vs null preserved', async () => {
    const page1Item: SessionSummary = {
      id: 99,
      name: 'Ноги и спина',
      status: 'completed',
      program_id: null,
      program_week_id: null,
      template_id: null,
      started_at: '2026-12-08T14:00:00Z',
      finished_at: '2026-12-08T14:50:00Z',
      duration_seconds: 0,
      notes: null,
      exercise_count: 1,
      planned_sets: 2,
      working_sets: 2,
      completed_sets: 1,
      planned_volume: 500,
      actual_volume: 0,
      unknown_actual_sets: 1,
      created_at: '2026-12-08T14:00:00Z',
      updated_at: '2026-12-08T14:50:00Z',
    };

    const page2Item: SessionSummary = {
      ...page1Item,
      id: 98,
      name: 'Вторая страница',
    };

    const detail99: SessionDetail = {
      ...page1Item,
      exercises: [
        {
          id: 500,
          source_exercise_id: 10,
          exercise_name: 'Присед',
          sort_order: 0,
          notes: null,
          status: 'completed',
          sets: [
            {
              id: 601,
              set_number: 1,
              set_type: 'working',
              target_reps_min: 5,
              target_reps_max: 5,
              target_weight: 0,
              target_rir: 0,
              target_rpe: null,
              actual_reps: 0,
              actual_weight: 0,
              actual_rir: 0,
              actual_rpe: null,
              completed: true,
              completed_at: '2026-12-08T14:10:00Z',
              rest_seconds: 0,
              notes: null,
            },
            {
              id: 602,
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
    };

    const fetchMock = vi.fn(async (url: string) => {
      if (url.endsWith('/workouts/sessions/active')) {
        return jsonResponse(null);
      }
      if (url.includes('/workouts/programs?status=active')) {
        return jsonResponse({ items: [], limit: 10, offset: 0, has_more: false });
      }
      if (url.includes('/workouts/sessions?status=completed&limit=50')) {
        return jsonResponse({ items: [], limit: 50, offset: 0, has_more: false });
      }
      if (url.includes('/workouts/sessions?status=completed&limit=20&offset=0')) {
        return jsonResponse({ items: [page1Item], limit: 20, offset: 0, has_more: true });
      }
      if (url.includes('/workouts/sessions?status=completed&limit=20&offset=20')) {
        return jsonResponse({ items: [page2Item], limit: 20, offset: 20, has_more: false });
      }
      if (url.includes('/workouts/sessions?status=abandoned&limit=20&offset=0')) {
        return jsonResponse({ items: [], limit: 20, offset: 0, has_more: false });
      }
      if (url.endsWith('/workouts/sessions/99')) {
        return jsonResponse(detail99);
      }
      return jsonResponse({});
    });
    globalThis.fetch = fetchMock as typeof fetch;

    renderWorkoutHome();
    fireEvent.click(screen.getByRole('tab', { name: 'История' }));

    await waitFor(() => expect(screen.getByText('Ноги и спина')).toBeInTheDocument());
    expect(screen.getByRole('button', { name: 'Загрузить ещё' })).toBeInTheDocument();

    fireEvent.click(screen.getByRole('button', { name: 'Загрузить ещё' }));
    await waitFor(() => expect(screen.getByText('Вторая страница')).toBeInTheDocument());

    // Switch filter to abandoned
    fireEvent.click(screen.getByRole('button', { name: 'Отменённые' }));
    await waitFor(() =>
      expect(screen.getByText('Тренировок в истории пока нет')).toBeInTheDocument(),
    );

    // Switch back to completed and open detail
    fireEvent.click(screen.getByRole('button', { name: 'Завершённые' }));
    await waitFor(() => expect(screen.getByText('Ноги и спина')).toBeInTheDocument());

    fireEvent.click(screen.getByText('Ноги и спина'));
    await waitFor(() => expect(screen.getByText('Присед')).toBeInTheDocument());

    expect(screen.getByText('5 × 0 кг · RIR 0 · 0 с')).toBeInTheDocument();
    expect(screen.getByText('0 × 0 кг · RIR 0')).toBeInTheDocument();
    expect(screen.getByText('— × —')).toBeInTheDocument();
  });
});
