import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import '@testing-library/jest-dom/vitest';
import { I18nProvider } from '../i18n-provider';
import WorkoutHome from './WorkoutHome';
import {
  addCalendarDays,
  calendarIsoWeekday,
  formatCalendarDate,
  getTodayCalendarDate,
} from './schedule-utils';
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
    unknown_planned_sets: 0,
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
      if (url.endsWith('/workouts/sessions/summary')) {
        return jsonResponse({
          completed_sessions: 1,
          planned_working_sets: 6,
          completed_working_sets: 6,
          planned_volume: 1200,
          actual_volume: 1300,
          unknown_planned_sets: 0,
          unknown_actual_sets: 0,
          latest_completed: {
            id: 4,
            name: 'Прошлая тренировка',
            started_at: '2026-12-07T09:00:00Z',
            finished_at: '2026-12-07T09:45:00Z',
            duration_seconds: 2700,
          },
        });
      }
      return jsonResponse({});
    }) as typeof fetch;

    const { onOpenActiveSession } = renderWorkoutHome({ activeSession });

    await waitFor(() => {
      expect(screen.getByRole('button', { name: 'Завершить тренировку' })).toBeInTheDocument();
    });

    fireEvent.click(screen.getByRole('button', { name: 'К обзору' }));

    expect(screen.getByText('День А · Верх')).toBeInTheDocument();
    expect(screen.getByText(/Рабочих подходов выполнено: 2 из 3/)).toBeInTheDocument();

    await waitFor(() => {
      expect(screen.getByText('Жим и тяга')).toBeInTheDocument();
    });
    expect(screen.getByText(/Последняя: Прошлая тренировка/)).toBeInTheDocument();
    expect(screen.getByText('1 200 кг')).toBeInTheDocument();
    expect(screen.getByText('1 300 кг')).toBeInTheDocument();
    expect(screen.getByText('6 / 6')).toBeInTheDocument();

    // Verify Overview does not query /workouts/sessions?status=completed for stats
    const fetchCalls = (globalThis.fetch as ReturnType<typeof vi.fn>).mock.calls.map(([u]) =>
      String(u),
    );
    expect(fetchCalls.some((u) => u.endsWith('/workouts/sessions/summary'))).toBe(true);
    expect(fetchCalls.some((u) => u.includes('/workouts/sessions?status=completed'))).toBe(false);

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
      if (url.includes('/workouts/templates?limit=20')) {
        return jsonResponse({ items: [templateSummary], limit: 20, offset: 0, has_more: false });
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
      if (url.includes('/workouts/templates?limit=20')) {
        return jsonResponse({ items: [templateSummary], limit: 20, offset: 0, has_more: false });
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

  it('shows future-start program in Overview with early-start warning and allows starting early', async () => {
    const futureYear = new Date().getFullYear() + 1;
    const futureStart = `${futureYear}-06-15`;
    const futureProgram = makeProgramDetail({
      start_date: futureStart,
    });

    const fetchMock = vi.fn(async (url: string, init?: RequestInit) => {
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
      if (
        url.endsWith('/workouts/sessions/from-schedule/1/weeks/11/schedule/21') &&
        init?.method === 'POST'
      ) {
        return jsonResponse(makeSessionDetail({ id: 88, name: 'Жим и тяга' }), 201);
      }
      return jsonResponse({});
    });
    globalThis.fetch = fetchMock as typeof fetch;

    const { onOpenActiveSession } = renderWorkoutHome();

    await waitFor(() => {
      expect(screen.getByText('Запланировано до старта программы')).toBeInTheDocument();
    });
    expect(screen.getByText('Жим и тяга')).toBeInTheDocument();
    expect(screen.queryByText('Сегодня')).not.toBeInTheDocument();
    expect(screen.getByText(/Программа начнётся/)).toBeInTheDocument();
    expect(
      screen.getByText(/Программа ещё не началась.*Вы можете запустить эту тренировку досрочно/),
    ).toBeInTheDocument();

    const startBtn = screen.getByRole('button', { name: 'Начать по расписанию' });
    expect(startBtn).not.toBeDisabled();
    fireEvent.click(startBtn);
    await waitFor(() => expect(onOpenActiveSession).toHaveBeenCalledTimes(1));
    expect(
      fetchMock.mock.calls.some(([u]) =>
        String(u).endsWith('/workouts/sessions/from-schedule/1/weeks/11/schedule/21'),
      ),
    ).toBe(true);
  });

  it('shows passed-schedule message in Overview when in_progress program has only past workouts (W103B2-001)', async () => {
    const today = getTodayCalendarDate();
    const startDate = addCalendarDays(today, -5);
    const startDateStr = formatCalendarDate(startDate);
    const startIso = calendarIsoWeekday(startDate);

    // 1-week program started 5 days ago: today is day 5 of 7 -> phase === 'in_progress'.
    // Its only workout was on day 0 (5 days ago), so nextScheduled === null while schedule is non-empty.
    const inProgressPassedProgram = makeProgramDetail({
      duration_weeks: 1,
      weeks_count: 1,
      start_date: startDateStr,
      weeks: [
        {
          id: 10,
          week_number: 1,
          name: 'Неделя 1',
          week_type: 'normal',
          notes: null,
          schedule: [
            {
              id: 100,
              day_of_week: startIso,
              template_id: null,
              template_name: null,
              title: 'Прошедшая тренировка',
              notes: null,
              sort_order: 0,
              exercise_count: 3,
              planned_sets: 9,
              working_sets: 9,
              planned_volume: 1000,
              unknown_weight_sets: 0,
            },
          ],
        },
      ],
    });

    globalThis.fetch = vi.fn(async (url: string) => {
      if (url.endsWith('/workouts/sessions/active')) {
        return jsonResponse(null);
      }
      if (url.includes('/workouts/programs?status=active')) {
        return jsonResponse({
          items: [makeProgramSummary({ duration_weeks: 1, weeks_count: 1, start_date: startDateStr })],
          limit: 10,
          offset: 0,
          has_more: false,
        });
      }
      if (url.endsWith('/workouts/programs/1')) {
        return jsonResponse(inProgressPassedProgram);
      }
      if (url.includes('/workouts/sessions?status=completed')) {
        return jsonResponse({ items: [], limit: 50, offset: 0, has_more: false });
      }
      return jsonResponse({});
    }) as typeof fetch;

    renderWorkoutHome();

    await waitFor(() => {
      expect(
        screen.getByText('Все запланированные тренировки этой программы уже прошли.'),
      ).toBeInTheDocument();
    });
    expect(
      screen.queryByText('В активной программе пока нет тренировок в расписании.'),
    ).not.toBeInTheDocument();
    expect(
      screen.queryByText('Все запланированные по датам тренировки этой программы завершены.'),
    ).not.toBeInTheDocument();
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
      unknown_planned_sets: 0,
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

  it('loads full Summary API stats (>50 sessions), handles error/retry, NULL vs partial volume, and opens latest_completed detail', async () => {
    let summaryFails = true;
    const latestDetail = makeSessionDetail({
      id: 301,
      name: 'Турник без веса',
      status: 'completed',
      exercises: [],
    });

    const fetchMock = vi.fn(async (url: string) => {
      if (url.endsWith('/workouts/sessions/active')) {
        return jsonResponse(null);
      }
      if (url.includes('/workouts/programs?status=active')) {
        return jsonResponse({ items: [], limit: 10, offset: 0, has_more: false });
      }
      if (url.endsWith('/workouts/sessions/summary')) {
        if (summaryFails) {
          summaryFails = false;
          return jsonResponse({ detail: 'Temporary summary error' }, 500);
        }
        return jsonResponse({
          completed_sessions: 65,
          planned_working_sets: 350,
          completed_working_sets: 320,
          planned_volume: 12500,
          actual_volume: 0,
          unknown_planned_sets: 15,
          unknown_actual_sets: 320,
          latest_completed: {
            id: 301,
            name: 'Турник без веса',
            started_at: '2026-12-08T10:00:00Z',
            finished_at: '2026-12-08T10:40:00Z',
            duration_seconds: 2400,
          },
        });
      }
      if (url.endsWith('/workouts/sessions/301')) {
        return jsonResponse(latestDetail);
      }
      if (url.includes('/workouts/sessions?status=completed&limit=20&offset=0')) {
        return jsonResponse({ items: [], limit: 20, offset: 0, has_more: false });
      }
      return jsonResponse({});
    });
    globalThis.fetch = fetchMock as typeof fetch;

    renderWorkoutHome();

    await waitFor(() =>
      expect(screen.getByText(/Не удалось загрузить статистику тренировок/)).toBeInTheDocument(),
    );
    // Error state must not render empty state or partial stats
    expect(screen.queryByText('Тренировок пока нет')).not.toBeInTheDocument();

    fireEvent.click(screen.getByRole('button', { name: 'Повторить' }));

    await waitFor(() => expect(screen.getByText('65')).toBeInTheDocument());
    expect(screen.getByText('320 / 350')).toBeInTheDocument();
    expect(screen.getByText('12 500 кг')).toBeInTheDocument();
    expect(screen.getByText('—')).toBeInTheDocument();
    expect(
      screen.getByText('Плановый объём неполный · подходов без указанного веса: 15.'),
    ).toBeInTheDocument();
    expect(screen.getByText('Вес не указан (подходов без веса: 320).')).toBeInTheDocument();
    expect(screen.queryByText('0 кг')).not.toBeInTheDocument();

    // Retry and initial load never hit /workouts/sessions?status=completed
    expect(
      fetchMock.mock.calls.some(([u]) => String(u).includes('/workouts/sessions?status=completed')),
    ).toBe(false);

    // Clicking latest_completed opens History detail for session 301
    fireEvent.click(screen.getByRole('button', { name: /Последняя: Турник без веса/ }));
    await waitFor(() =>
      expect(screen.getByRole('heading', { name: 'Турник без веса' })).toBeInTheDocument(),
    );
    expect(
      fetchMock.mock.calls.some(([u]) => String(u).endsWith('/workouts/sessions/301')),
    ).toBe(true);

    // Back button returns to History list
    fireEvent.click(screen.getByRole('button', { name: 'К истории' }));
    await waitFor(() =>
      expect(screen.getByText('Тренировок в истории пока нет')).toBeInTheDocument(),
    );
  });

  it('shows empty state when Summary API returns 0 completed sessions and preserves explicit 0 kg when known', async () => {
    const fetchMock = vi.fn(async (url: string) => {
      if (url.endsWith('/workouts/sessions/active')) return jsonResponse(null);
      if (url.includes('/workouts/programs?status=active')) {
        return jsonResponse({ items: [], limit: 10, offset: 0, has_more: false });
      }
      if (url.endsWith('/workouts/sessions/summary')) {
        return jsonResponse({
          completed_sessions: 0,
          planned_working_sets: 0,
          completed_working_sets: 0,
          planned_volume: 0,
          actual_volume: 0,
          unknown_planned_sets: 0,
          unknown_actual_sets: 0,
          latest_completed: null,
        });
      }
      return jsonResponse({});
    });
    globalThis.fetch = fetchMock as typeof fetch;

    const { unmount } = renderWorkoutHome();
    await waitFor(() => expect(screen.getByText('Тренировок пока нет')).toBeInTheDocument());
    expect(screen.queryByText(/Последняя:/)).not.toBeInTheDocument();
    unmount();

    // Explicit 0 kg with unknown_* = 0 must render '0 кг' without unknown warnings
    globalThis.fetch = vi.fn(async (url: string) => {
      if (url.endsWith('/workouts/sessions/active')) return jsonResponse(null);
      if (url.includes('/workouts/programs?status=active')) {
        return jsonResponse({ items: [], limit: 10, offset: 0, has_more: false });
      }
      if (url.endsWith('/workouts/sessions/summary')) {
        return jsonResponse({
          completed_sessions: 2,
          planned_working_sets: 6,
          completed_working_sets: 6,
          planned_volume: 0,
          actual_volume: 0,
          unknown_planned_sets: 0,
          unknown_actual_sets: 0,
          latest_completed: {
            id: 40,
            name: 'Свой вес',
            started_at: '2026-12-08T10:00:00Z',
            finished_at: '2026-12-08T10:30:00Z',
            duration_seconds: 1800,
          },
        });
      }
      return jsonResponse({});
    }) as typeof fetch;

    renderWorkoutHome();
    await waitFor(() => expect(screen.getByText('6 / 6')).toBeInTheDocument());
    expect(screen.getAllByText('0 кг')).toHaveLength(2);
    expect(screen.queryByText(/без веса/)).not.toBeInTheDocument();
  });

  it('paginates Programs and Templates and shows unknown planned weight instead of 0 kg', async () => {
    const program1 = makeProgramSummary({ id: 1, name: 'Программа 1' });
    const program2 = makeProgramSummary({ id: 2, name: 'Программа 2' });
    const template1: TemplateSummary = {
      id: 10,
      name: 'Шаблон без веса',
      description: null,
      exercise_count: 1,
      planned_sets: 4,
      working_sets: 3,
      planned_volume: 0,
      unknown_weight_sets: 3,
      created_at: '2026-12-01T00:00:00Z',
      updated_at: '2026-12-01T00:00:00Z',
    };
    const template2: TemplateSummary = {
      ...template1,
      id: 11,
      name: 'Шаблон с явным нулём',
      planned_volume: 0,
      unknown_weight_sets: 0,
    };

    const fetchMock = vi.fn(async (url: string) => {
      if (url.endsWith('/workouts/sessions/active')) return jsonResponse(null);
      if (url.includes('/workouts/programs?status=active')) {
        return jsonResponse({ items: [], limit: 10, offset: 0, has_more: false });
      }
      if (url.includes('/workouts/sessions?status=completed')) {
        return jsonResponse({ items: [], limit: 50, offset: 0, has_more: false });
      }
      if (url.includes('/workouts/programs?status=all&limit=20&offset=0')) {
        return jsonResponse({ items: [program1], limit: 20, offset: 0, has_more: true });
      }
      if (url.includes('/workouts/programs?status=all&limit=20&offset=20')) {
        return jsonResponse({ items: [program1, program2], limit: 20, offset: 20, has_more: false });
      }
      if (url.includes('/workouts/templates?limit=20&offset=0')) {
        return jsonResponse({ items: [template1], limit: 20, offset: 0, has_more: true });
      }
      if (url.includes('/workouts/templates?limit=20&offset=20')) {
        return jsonResponse({ items: [template1, template2], limit: 20, offset: 20, has_more: false });
      }
      if (url.endsWith('/workouts/templates/10')) {
        return jsonResponse({ ...template1, exercises: [] });
      }
      return jsonResponse({});
    });
    globalThis.fetch = fetchMock as typeof fetch;

    renderWorkoutHome();
    fireEvent.click(screen.getByRole('tab', { name: 'Программы' }));

    await waitFor(() => expect(screen.getByText('Программа 1')).toBeInTheDocument());
    fireEvent.click(screen.getByRole('button', { name: 'Загрузить ещё' }));
    await waitFor(() => expect(screen.getByText('Программа 2')).toBeInTheDocument());
    // Deduplication: Программа 1 appears only once
    expect(screen.getAllByText('Программа 1')).toHaveLength(1);
    expect(screen.queryByRole('button', { name: 'Загрузить ещё' })).not.toBeInTheDocument();

    // Switch to Templates and verify pagination + unknown weight vs explicit 0 kg
    fireEvent.click(screen.getByRole('tab', { name: 'Шаблоны' }));
    await waitFor(() => expect(screen.getByText('Шаблон без веса')).toBeInTheDocument());
    expect(screen.getByText(/— · без веса: 3/)).toBeInTheDocument();

    fireEvent.click(screen.getByRole('button', { name: 'Загрузить ещё' }));
    await waitFor(() => expect(screen.getByText('Шаблон с явным нулём')).toBeInTheDocument());
    expect(screen.getAllByText('Шаблон без веса')).toHaveLength(1);
    expect(screen.getByText(/0 кг/)).toBeInTheDocument();

    // Open template detail with unknown planned weight
    fireEvent.click(screen.getByText('Шаблон без веса'));
    await waitFor(() =>
      expect(screen.getByText('Вес не указан (подходов без веса: 3).')).toBeInTheDocument(),
    );
  });

  it('uses working_sets denominator with warmup present and hides false 0 kg in History', async () => {
    const warmupSession: SessionSummary = {
      id: 401,
      name: 'Разминка и работа',
      status: 'completed',
      program_id: null,
      program_week_id: null,
      template_id: null,
      started_at: '2026-12-08T14:00:00Z',
      finished_at: '2026-12-08T14:45:00Z',
      duration_seconds: 2700,
      notes: null,
      exercise_count: 1,
      planned_sets: 5, // 2 warmup + 3 working
      working_sets: 3,
      completed_sets: 3, // all 3 working sets completed
      planned_volume: 1000,
      actual_volume: 0,
      unknown_planned_sets: 0,
      unknown_actual_sets: 3, // all 3 working sets had NULL weight
      created_at: '2026-12-08T14:00:00Z',
      updated_at: '2026-12-08T14:45:00Z',
    };

    globalThis.fetch = vi.fn(async (url: string) => {
      if (url.endsWith('/workouts/sessions/active')) return jsonResponse(null);
      if (url.includes('/workouts/programs?status=active')) {
        return jsonResponse({ items: [], limit: 10, offset: 0, has_more: false });
      }
      if (url.includes('/workouts/sessions?status=completed&limit=50')) {
        return jsonResponse({ items: [], limit: 50, offset: 0, has_more: false });
      }
      if (url.includes('/workouts/sessions?status=completed&limit=20&offset=0')) {
        return jsonResponse({ items: [warmupSession], limit: 20, offset: 0, has_more: false });
      }
      if (url.endsWith('/workouts/sessions/401')) {
        return jsonResponse({ ...warmupSession, exercises: [] });
      }
      return jsonResponse({});
    }) as typeof fetch;

    renderWorkoutHome();
    fireEvent.click(screen.getByRole('tab', { name: 'История' }));

    await waitFor(() => expect(screen.getByText('Разминка и работа')).toBeInTheDocument());
    expect(screen.getByText(/Рабочих подходов выполнено: 3 из 3 · — · без веса: 3/)).toBeInTheDocument();
    expect(screen.queryByText(/3 из 5/)).not.toBeInTheDocument();

    fireEvent.click(screen.getByText('Разминка и работа'));
    await waitFor(() => expect(screen.getByText('3 / 3')).toBeInTheDocument());
    expect(screen.getByText('Вес не указан (подходов без веса: 3).')).toBeInTheDocument();
    expect(screen.queryByText('0 кг')).not.toBeInTheDocument();
  });

  it('handles SessionDetail planned volume with NULL weights and warmup in WorkoutHistory (W103B3A-001)', async () => {
    const nullPlanSession: SessionSummary = {
      id: 410,
      name: 'Калистеника',
      status: 'completed',
      program_id: null,
      program_week_id: null,
      template_id: null,
      started_at: '2026-12-08T14:00:00Z',
      finished_at: '2026-12-08T14:40:00Z',
      duration_seconds: 2400,
      notes: null,
      exercise_count: 1,
      planned_sets: 3,
      working_sets: 2,
      completed_sets: 2,
      planned_volume: 0,
      actual_volume: 0,
      unknown_planned_sets: 2,
      unknown_actual_sets: 2,
      created_at: '2026-12-08T14:00:00Z',
      updated_at: '2026-12-08T14:40:00Z',
    };
    const partialPlanSession: SessionSummary = {
      ...nullPlanSession,
      id: 411,
      name: 'Частичный план',
      planned_volume: 500,
      actual_volume: 500,
      unknown_actual_sets: 0,
    };

    const nullPlanDetail: SessionDetail = {
      ...nullPlanSession,
      exercises: [
        {
          id: 901,
          source_exercise_id: 1,
          exercise_name: 'Подтягивания',
          sort_order: 0,
          notes: null,
          status: 'completed',
          sets: [
            {
              id: 1,
              set_number: 1,
              set_type: 'warmup',
              target_reps_min: 10,
              target_reps_max: 10,
              target_weight: 20,
              target_rir: null,
              target_rpe: null,
              actual_reps: 10,
              actual_weight: 20,
              actual_rir: null,
              actual_rpe: null,
              completed: true,
              completed_at: '2026-12-08T14:05:00Z',
              rest_seconds: null,
              notes: null,
            },
            {
              id: 2,
              set_number: 2,
              set_type: 'working',
              target_reps_min: 8,
              target_reps_max: 8,
              target_weight: null,
              target_rir: null,
              target_rpe: null,
              actual_reps: 8,
              actual_weight: null,
              actual_rir: null,
              actual_rpe: null,
              completed: true,
              completed_at: '2026-12-08T14:10:00Z',
              rest_seconds: null,
              notes: null,
            },
            {
              id: 3,
              set_number: 3,
              set_type: 'working',
              target_reps_min: 8,
              target_reps_max: 8,
              target_weight: null,
              target_rir: null,
              target_rpe: null,
              actual_reps: 8,
              actual_weight: null,
              actual_rir: null,
              actual_rpe: null,
              completed: true,
              completed_at: '2026-12-08T14:15:00Z',
              rest_seconds: null,
              notes: null,
            },
          ],
        },
      ],
    };

    const partialPlanDetail: SessionDetail = {
      ...partialPlanSession,
      exercises: [
        {
          id: 902,
          source_exercise_id: 2,
          exercise_name: 'Жим',
          sort_order: 0,
          notes: null,
          status: 'completed',
          sets: [
            {
              id: 11,
              set_number: 1,
              set_type: 'working',
              target_reps_min: 10,
              target_reps_max: 10,
              target_weight: 50,
              target_rir: null,
              target_rpe: null,
              actual_reps: 10,
              actual_weight: 50,
              actual_rir: null,
              actual_rpe: null,
              completed: true,
              completed_at: '2026-12-08T14:10:00Z',
              rest_seconds: null,
              notes: null,
            },
            {
              id: 12,
              set_number: 2,
              set_type: 'working',
              target_reps_min: 10,
              target_reps_max: 10,
              target_weight: null,
              target_rir: null,
              target_rpe: null,
              actual_reps: 10,
              actual_weight: 0,
              actual_rir: null,
              actual_rpe: null,
              completed: true,
              completed_at: '2026-12-08T14:15:00Z',
              rest_seconds: null,
              notes: null,
            },
          ],
        },
      ],
    };

    globalThis.fetch = vi.fn(async (url: string) => {
      if (url.endsWith('/workouts/sessions/active')) return jsonResponse(null);
      if (url.includes('/workouts/programs?status=active')) {
        return jsonResponse({ items: [], limit: 10, offset: 0, has_more: false });
      }
      if (url.includes('/workouts/sessions?status=completed&limit=50')) {
        return jsonResponse({ items: [], limit: 50, offset: 0, has_more: false });
      }
      if (url.includes('/workouts/sessions?status=completed&limit=20&offset=0')) {
        return jsonResponse({
          items: [nullPlanSession, partialPlanSession],
          limit: 20,
          offset: 0,
          has_more: false,
        });
      }
      if (url.endsWith('/workouts/sessions/410')) return jsonResponse(nullPlanDetail);
      if (url.endsWith('/workouts/sessions/411')) return jsonResponse(partialPlanDetail);
      return jsonResponse({});
    }) as typeof fetch;

    renderWorkoutHome();
    fireEvent.click(screen.getByRole('tab', { name: 'История' }));

    await waitFor(() => expect(screen.getByText('Калистеника')).toBeInTheDocument());
    fireEvent.click(screen.getByText('Калистеника'));
    await waitFor(() =>
      expect(screen.getByText('Плановый вес не указан (подходов без веса: 2).')).toBeInTheDocument(),
    );
    expect(screen.getByText('Вес не указан (подходов без веса: 2).')).toBeInTheDocument();
    expect(screen.queryByText('0 кг')).not.toBeInTheDocument();

    fireEvent.click(screen.getByRole('button', { name: 'К истории' }));
    await waitFor(() => expect(screen.getByText('Частичный план')).toBeInTheDocument());
    fireEvent.click(screen.getByText('Частичный план'));
    await waitFor(() =>
      expect(
        screen.getByText('Плановый объём неполный · подходов без указанного веса: 1.'),
      ).toBeInTheDocument(),
    );
    expect(screen.getAllByText('500 кг').length).toBeGreaterThanOrEqual(1);
  });

  it('retries only next page via fetchNextPage on page-2 error for Programs and Templates (W103B3A-002)', async () => {
    const p1 = makeProgramSummary({ id: 1, name: 'Программа стр. 1' });
    const p2 = makeProgramSummary({ id: 2, name: 'Программа стр. 2' });
    const t1: TemplateSummary = {
      id: 10,
      name: 'Шаблон стр. 1',
      description: null,
      exercise_count: 1,
      planned_sets: 3,
      working_sets: 3,
      planned_volume: 600,
      unknown_weight_sets: 0,
      created_at: '2026-12-01T00:00:00Z',
      updated_at: '2026-12-01T00:00:00Z',
    };
    const t2: TemplateSummary = { ...t1, id: 11, name: 'Шаблон стр. 2' };

    let progPage1Fails = true;
    let progPage2Fails = true;
    let tmplPage2Fails = true;

    const fetchMock = vi.fn(async (url: string) => {
      if (url.endsWith('/workouts/sessions/active')) return jsonResponse(null);
      if (url.includes('/workouts/programs?status=active')) {
        return jsonResponse({ items: [], limit: 10, offset: 0, has_more: false });
      }
      if (url.includes('/workouts/sessions?status=completed')) {
        return jsonResponse({ items: [], limit: 50, offset: 0, has_more: false });
      }
      if (url.includes('/workouts/programs?status=all&limit=20&offset=0')) {
        if (progPage1Fails) {
          progPage1Fails = false;
          return jsonResponse({ detail: 'Initial programs error' }, 500);
        }
        return jsonResponse({ items: [p1], limit: 20, offset: 0, has_more: true });
      }
      if (url.includes('/workouts/programs?status=all&limit=20&offset=20')) {
        if (progPage2Fails) {
          progPage2Fails = false;
          return jsonResponse({ detail: 'Programs page 2 error' }, 500);
        }
        return jsonResponse({ items: [p2], limit: 20, offset: 20, has_more: false });
      }
      if (url.includes('/workouts/templates?limit=20&offset=0')) {
        return jsonResponse({ items: [t1], limit: 20, offset: 0, has_more: true });
      }
      if (url.includes('/workouts/templates?limit=20&offset=20')) {
        if (tmplPage2Fails) {
          tmplPage2Fails = false;
          return jsonResponse({ detail: 'Templates page 2 error' }, 500);
        }
        return jsonResponse({ items: [t2], limit: 20, offset: 20, has_more: false });
      }
      return jsonResponse({});
    });
    globalThis.fetch = fetchMock as typeof fetch;

    renderWorkoutHome();
    fireEvent.click(screen.getByRole('tab', { name: 'Программы' }));

    // Initial load error stays separate and retries via refetch()
    await waitFor(() =>
      expect(screen.getByText(/Не удалось загрузить программы/)).toBeInTheDocument(),
    );
    fireEvent.click(screen.getByRole('button', { name: 'Повторить' }));
    await waitFor(() => expect(screen.getByText('Программа стр. 1')).toBeInTheDocument());

    const progOffset0CallsBefore = fetchMock.mock.calls.filter(([u]) =>
      String(u).includes('/workouts/programs?status=all&limit=20&offset=0'),
    ).length;

    // Page 2 fails -> page 1 remains visible, next-page error shown, Retry calls fetchNextPage()
    fireEvent.click(screen.getByRole('button', { name: 'Загрузить ещё' }));
    await waitFor(() =>
      expect(screen.getByText(/Не удалось загрузить следующую страницу/)).toBeInTheDocument(),
    );
    expect(screen.getByText('Программа стр. 1')).toBeInTheDocument();
    expect(screen.queryByText(/Не удалось загрузить программы/)).not.toBeInTheDocument();

    fireEvent.click(screen.getByRole('button', { name: 'Повторить' }));
    await waitFor(() => expect(screen.getByText('Программа стр. 2')).toBeInTheDocument());
    expect(screen.getByText('Программа стр. 1')).toBeInTheDocument();

    const progOffset0CallsAfter = fetchMock.mock.calls.filter(([u]) =>
      String(u).includes('/workouts/programs?status=all&limit=20&offset=0'),
    ).length;
    expect(progOffset0CallsAfter).toBe(progOffset0CallsBefore);

    // Same for Templates
    fireEvent.click(screen.getByRole('tab', { name: 'Шаблоны' }));
    await waitFor(() => expect(screen.getByText('Шаблон стр. 1')).toBeInTheDocument());

    const tmplOffset0CallsBefore = fetchMock.mock.calls.filter(([u]) =>
      String(u).includes('/workouts/templates?limit=20&offset=0'),
    ).length;

    fireEvent.click(screen.getByRole('button', { name: 'Загрузить ещё' }));
    await waitFor(() =>
      expect(screen.getByText(/Не удалось загрузить следующую страницу/)).toBeInTheDocument(),
    );
    expect(screen.getByText('Шаблон стр. 1')).toBeInTheDocument();
    expect(screen.queryByText(/Не удалось загрузить шаблоны/)).not.toBeInTheDocument();

    fireEvent.click(screen.getByRole('button', { name: 'Повторить' }));
    await waitFor(() => expect(screen.getByText('Шаблон стр. 2')).toBeInTheDocument());
    expect(screen.getByText('Шаблон стр. 1')).toBeInTheDocument();

    const tmplOffset0CallsAfter = fetchMock.mock.calls.filter(([u]) =>
      String(u).includes('/workouts/templates?limit=20&offset=0'),
    ).length;
    expect(tmplOffset0CallsAfter).toBe(tmplOffset0CallsBefore);
  });

  it('handles 404 gracefully when opening latest_completed from Overview and allows returning to History list', async () => {
    const existingHistorySession: SessionSummary = {
      id: 505,
      name: 'Доступная тренировка',
      status: 'completed',
      program_id: null,
      program_week_id: null,
      template_id: null,
      started_at: '2026-12-07T10:00:00Z',
      finished_at: '2026-12-07T10:40:00Z',
      duration_seconds: 2400,
      notes: null,
      exercise_count: 1,
      planned_sets: 3,
      working_sets: 3,
      completed_sets: 3,
      planned_volume: 900,
      actual_volume: 900,
      unknown_planned_sets: 0,
      unknown_actual_sets: 0,
      created_at: '2026-12-07T10:00:00Z',
      updated_at: '2026-12-07T10:40:00Z',
    };

    globalThis.fetch = vi.fn(async (url: string) => {
      if (url.endsWith('/workouts/sessions/active')) return jsonResponse(null);
      if (url.includes('/workouts/programs?status=active')) {
        return jsonResponse({ items: [], limit: 10, offset: 0, has_more: false });
      }
      if (url.endsWith('/workouts/sessions/summary')) {
        return jsonResponse({
          completed_sessions: 2,
          planned_working_sets: 6,
          completed_working_sets: 6,
          planned_volume: 1800,
          actual_volume: 1800,
          unknown_planned_sets: 0,
          unknown_actual_sets: 0,
          latest_completed: {
            id: 999,
            name: 'Удалённая тренировка',
            started_at: '2026-12-08T10:00:00Z',
            finished_at: '2026-12-08T10:40:00Z',
            duration_seconds: 2400,
          },
        });
      }
      if (url.endsWith('/workouts/sessions/999')) {
        return jsonResponse({ detail: 'Workout session not found' }, 404);
      }
      if (url.includes('/workouts/sessions?status=completed&limit=20&offset=0')) {
        return jsonResponse({
          items: [existingHistorySession],
          limit: 20,
          offset: 0,
          has_more: false,
        });
      }
      return jsonResponse({});
    }) as typeof fetch;

    renderWorkoutHome();

    await waitFor(() =>
      expect(screen.getByRole('button', { name: /Последняя: Удалённая тренировка/ })).toBeInTheDocument(),
    );

    fireEvent.click(screen.getByRole('button', { name: /Последняя: Удалённая тренировка/ }));

    await waitFor(() =>
      expect(screen.getByText(/Не удалось загрузить тренировку/)).toBeInTheDocument(),
    );
    expect(screen.queryByText('Загружаем детали тренировки…')).not.toBeInTheDocument();

    // Returning to History list works and displays normal History items
    fireEvent.click(screen.getByRole('button', { name: 'К истории' }));
    await waitFor(() => expect(screen.getByText('Доступная тренировка')).toBeInTheDocument());
  });
});
