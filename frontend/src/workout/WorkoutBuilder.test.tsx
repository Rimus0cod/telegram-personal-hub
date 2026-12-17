import '@testing-library/jest-dom/vitest';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import App from '../App';
import { LANGUAGE_STORAGE_KEY } from '../i18n';
import { I18nProvider } from '../i18n-provider';
import { localizeExerciseDescription, localizeExerciseName } from './exerciseI18n';
import { disposeGymSessionController } from './gym/gymSessionStore';
import ActiveSessionScreen from './ActiveSessionScreen';
import WorkoutLibrary from './WorkoutLibrary';
import WorkoutPrograms from './WorkoutPrograms';
import type { ProgramDetail, SessionDetail } from './types';

function jsonResponse(body: unknown, status = 200) {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'Content-Type': 'application/json' },
  });
}

function makeQueryClient() {
  return new QueryClient({
    defaultOptions: {
      queries: { retry: false },
      mutations: { retry: false },
    },
  });
}

describe('Language toggle & Workout Builders', () => {
  const fetchMock = vi.fn();

  beforeEach(() => {
    vi.stubGlobal('fetch', fetchMock);
    window.localStorage.clear();
    (window as any).Telegram = {
      WebApp: {
        initData: 'auth_date=1&hash=abc',
        initDataUnsafe: { user: { id: 1, first_name: 'Alex', language_code: 'ru' } },
        ready: vi.fn(),
        expand: vi.fn(),
        BackButton: { show: vi.fn(), hide: vi.fn(), onClick: vi.fn(), offClick: vi.fn() },
      },
    };
  });

  afterEach(() => {
    disposeGymSessionController(77);
    cleanup();
    vi.unstubAllGlobals();
    vi.clearAllMocks();
  });

  it('switches languages in Profile and persists selection', async () => {
    fetchMock.mockImplementation(async (input: RequestInfo | URL) => {
      const url = String(input);
      if (url.includes('/auth/me')) return jsonResponse({ id: 1, first_name: 'Alex' });
      if (url.includes('/workouts/sessions/active')) return jsonResponse(null);
      return jsonResponse([]);
    });

    const qc = makeQueryClient();
    render(
      <I18nProvider initial="ru">
        <QueryClientProvider client={qc}>
          <App />
        </QueryClientProvider>
      </I18nProvider>,
    );

    expect(screen.queryByRole('button', { name: /Язык:/i })).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: 'Профиль' }));
    expect(screen.getByRole('button', { name: 'Русский' })).toHaveAttribute('aria-pressed','true');
    fireEvent.click(screen.getByRole('button', { name: 'English' }));
    expect(window.localStorage.getItem(LANGUAGE_STORAGE_KEY)).toBe('en');
    expect(screen.getByRole('button', { name: 'English' })).toHaveAttribute('aria-pressed','true');
    fireEvent.click(screen.getByRole('button', { name: 'Українська' }));
    expect(window.localStorage.getItem(LANGUAGE_STORAGE_KEY)).toBe('uk');
    expect(screen.getByRole('button', { name: 'Українська' })).toHaveAttribute('aria-pressed','true');
  });

  it('adds an exercise to an active free workout in ActiveSessionScreen', async () => {
    const emptySession: SessionDetail = {
      id: 77,
      name: 'Свободная тренировка',
      status: 'in_progress',
      program_id: null,
      program_week_id: null,
      template_id: null,
      started_at: '2026-12-10T10:00:00Z',
      finished_at: null,
      duration_seconds: null,
      notes: null,
      exercise_count: 0,
      planned_sets: 0,
      working_sets: 0,
      completed_sets: 0,
      planned_volume: 0,
      actual_volume: 0,
      unknown_planned_sets: 0,
      unknown_actual_sets: 0,
      created_at: '2026-12-10T10:00:00Z',
      updated_at: '2026-12-10T10:00:00Z',
      exercises: [],
    };

    let postedBody: any = null;
    fetchMock.mockImplementation(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      if (url.includes('/workouts/sessions/77/previous-results')) {
        return jsonResponse({ session_id: 77, items: [] });
      }
      if (url.includes('/workouts/exercises')) {
        return jsonResponse({ items: [], limit: 20, offset: 0, has_more: false });
      }
      if (url.includes('/workouts/sessions/77/exercises') && init?.method === 'POST') {
        postedBody = JSON.parse(String(init.body));
        return jsonResponse(
          {
            id: 901,
            source_exercise_id: null,
            exercise_name: postedBody.name,
            sort_order: 1,
            notes: null,
            status: 'pending',
            sets: [],
          },
          201,
        );
      }
      return jsonResponse(emptySession);
    });

    const qc = makeQueryClient();
    render(
      <I18nProvider initial="ru">
        <QueryClientProvider client={qc}>
          <ActiveSessionScreen session={emptySession} onBack={vi.fn()} onClosed={vi.fn()} />
        </QueryClientProvider>
      </I18nProvider>,
    );

    fireEvent.click(screen.getByRole('button', { name: 'Добавить упражнение' }));
    const input = await screen.findByPlaceholderText('Своё название упражнения');
    fireEvent.change(input, { target: { value: 'Подтягивания' } });
    fireEvent.click(screen.getByRole('button', { name: 'Добавить' }));

    await waitFor(() => {
      expect(postedBody).not.toBeNull();
    });
    expect(postedBody.name).toBe('Подтягивания');
    expect(typeof postedBody.operation_key).toBe('string');
  });

  it('creates a personal exercise in WorkoutLibrary', async () => {
    let createdPayload: any = null;
    fetchMock.mockImplementation(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      if (url.includes('/workouts/muscle-groups')) {
        return jsonResponse([{ key: 'chest', sort_order: 1 }]);
      }
      if (url.includes('/workouts/exercises') && init?.method === 'POST') {
        createdPayload = JSON.parse(String(init.body));
        return jsonResponse(
          {
            id: 55,
            name: createdPayload.name,
            description: createdPayload.description ?? null,
            equipment: createdPayload.equipment ?? null,
            movement_type: createdPayload.movement_type ?? null,
            is_system: false,
            muscle_groups: { primary: createdPayload.primary_muscle_groups ?? [], secondary: [] },
            created_at: '2026-12-10T10:00:00Z',
            updated_at: '2026-12-10T10:00:00Z',
          },
          201,
        );
      }
      if (url.includes('/workouts/exercises')) {
        return jsonResponse({ items: [], limit: 20, offset: 0, has_more: false });
      }
      return jsonResponse({});
    });

    const qc = makeQueryClient();
    render(
      <I18nProvider initial="ru">
        <QueryClientProvider client={qc}>
          <WorkoutLibrary initData="auth" />
        </QueryClientProvider>
      </I18nProvider>,
    );

    fireEvent.click(screen.getByRole('button', { name: 'Новое упражнение' }));
    fireEvent.change(screen.getByPlaceholderText('Название упражнения'), {
      target: { value: 'Отжимания на брусьях' },
    });
    fireEvent.click(screen.getByRole('button', { name: 'Сохранить' }));

    await waitFor(() => {
      expect(createdPayload).not.toBeNull();
    });
    expect(createdPayload.name).toBe('Отжимания на брусьях');
  });

  it('creates a program, adds a week, and copies it forward for periodization', async () => {
    const programDetail: ProgramDetail = {
      id: 10,
      name: 'Верх / Низ',
      description: null,
      goal: 'Сила',
      duration_weeks: 4,
      start_date: null,
      status: 'draft',
      weeks_count: 1,
      created_at: '2026-12-10T10:00:00Z',
      updated_at: '2026-12-10T10:00:00Z',
      weeks: [
        {
          id: 101,
          week_number: 1,
          name: 'База',
          week_type: 'volume',
          notes: null,
          schedule: [],
        },
      ],
    };

    let copiedWeekCalled = false;
    fetchMock.mockImplementation(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      if (url.endsWith('/workouts/programs') && init?.method === 'POST') {
        return jsonResponse(programDetail, 201);
      }
      if (url.includes('/workouts/programs/10/weeks/101/copy') && init?.method === 'POST') {
        copiedWeekCalled = true;
        return jsonResponse(
          {
            id: 102,
            week_number: 2,
            name: 'База',
            week_type: 'volume',
            notes: null,
            schedule: [],
          },
          201,
        );
      }
      if (url.includes('/workouts/programs/10')) {
        return jsonResponse(programDetail);
      }
      if (url.includes('/workouts/programs')) {
        return jsonResponse({ items: [], limit: 20, offset: 0, has_more: false });
      }
      return jsonResponse({ items: [], limit: 50, offset: 0, has_more: false });
    });

    const qc = makeQueryClient();
    render(
      <I18nProvider initial="ru">
        <QueryClientProvider client={qc}>
          <WorkoutPrograms
            initData="auth"
            activeSession={null}
            startWorkout={{
              isStarting: false,
              activeIntentKey: null,
              error: null,
              clearError: vi.fn(),
              retryLast: vi.fn(),
              startFree: vi.fn(),
              startFromTemplate: vi.fn(),
              startFromSchedule: vi.fn(),
            }}
            onOpenActiveSession={vi.fn()}
          />
        </QueryClientProvider>
      </I18nProvider>,
    );

    fireEvent.click(screen.getByRole('button', { name: 'Новая программа' }));
    fireEvent.change(
      screen.getByLabelText('Название программы (например, Верх / Низ 4 недели)'),
      { target: { value: 'Верх / Низ' } },
    );
    fireEvent.click(screen.getByRole('button', { name: 'Сохранить' }));

    const copyBtn = await screen.findByRole('button', { name: /Копировать на неделю 2/i });
    fireEvent.click(copyBtn);

    await waitFor(() => {
      expect(copiedWeekCalled).toBe(true);
    });
  });

  it('localizes canonical system exercise names across RU, UK, and EN while preserving custom names', () => {
    expect(localizeExerciseName('Bench Press', 'ru')).toBe('Жим лёжа');
    expect(localizeExerciseName('Bench Press', 'uk')).toBe('Жим лежачи');
    expect(localizeExerciseName('Bench Press', 'en')).toBe('Bench Press');
    expect(localizeExerciseName('Bench Press', 'ru', false)).toBe('Bench Press');
    expect(localizeExerciseDescription('Bench Press', 'Barbell bench press.', 'ru', false)).toBe(
      'Barbell bench press.',
    );
    expect(localizeExerciseName('Моё уникальное упражнение', 'uk')).toBe(
      'Моё уникальное упражнение',
    );
  });

  it('does not duplicate already created exercises or sets when retrying template import after partial failure', async () => {
    const programDetail: ProgramDetail = {
      id: 10,
      name: 'Верх / Низ',
      description: null,
      goal: 'Сила',
      duration_weeks: 4,
      start_date: null,
      status: 'active',
      weeks_count: 1,
      created_at: '2026-12-10T10:00:00Z',
      updated_at: '2026-12-10T10:00:00Z',
      weeks: [
        {
          id: 101,
          week_number: 1,
          name: 'База',
          week_type: 'volume',
          notes: null,
          schedule: [
            {
              id: 501,
              day_of_week: 1,
              template_id: null,
              template_name: null,
              title: 'День 1',
              notes: null,
              sort_order: 0,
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

    const serverExercises: any[] = [];
    let setPostCount = 0;

    fetchMock.mockImplementation(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      if (url.includes('/workouts/programs/10/weeks/101/schedule/501/exercises/701/sets') && init?.method === 'POST') {
        setPostCount += 1;
        if (setPostCount === 2) {
          return jsonResponse({ detail: 'Temporary error' }, 500);
        }
        const body = JSON.parse(String(init.body));
        const createdSet = {
          id: 800 + setPostCount,
          set_number: serverExercises[0].sets.length + 1,
          set_type: body.set_type ?? 'working',
          target_reps_min: body.target_reps_min,
          target_reps_max: body.target_reps_max,
          target_weight: body.target_weight ?? null,
          target_rir: body.target_rir ?? null,
          target_rpe: body.target_rpe ?? null,
          rest_seconds: body.rest_seconds ?? null,
        };
        serverExercises[0].sets.push(createdSet);
        return jsonResponse(createdSet, 201);
      }
      if (url.includes('/workouts/programs/10/weeks/101/schedule/501/exercises') && init?.method === 'POST') {
        const createdEx = {
          id: 701,
          source_template_exercise_id: null,
          source_exercise_id: 5,
          exercise_name: 'Bench Press',
          sort_order: 1,
          notes: null,
          rest_seconds: 120,
          sets: [],
        };
        serverExercises.push(createdEx);
        return jsonResponse(createdEx, 201);
      }
      if (url.includes('/workouts/programs/10/weeks/101/schedule/501')) {
        return jsonResponse({
          ...programDetail.weeks[0].schedule[0],
          exercises: serverExercises.map((ex) => ({ ...ex, sets: [...ex.sets] })),
        });
      }
      if (url.includes('/workouts/programs/10')) {
        return jsonResponse(programDetail);
      }
      if (url.includes('/workouts/programs')) {
        return jsonResponse({ items: [programDetail], limit: 20, offset: 0, has_more: false });
      }
      if (url.includes('/workouts/templates/33')) {
        return jsonResponse({
          id: 33,
          name: 'Верх A',
          description: null,
          exercise_count: 1,
          planned_sets: 2,
          working_sets: 2,
          planned_volume: 1280,
          unknown_weight_sets: 0,
          created_at: '2026-12-10T10:00:00Z',
          updated_at: '2026-12-10T10:00:00Z',
          exercises: [
            {
              id: 401,
              exercise_id: 5,
              exercise_name: 'Bench Press',
              exercise_is_system: true,
              primary_muscle_groups: ['chest'],
              sort_order: 1,
              notes: null,
              rest_seconds: 120,
              sets: [
                { id: 402, set_number: 1, set_type: 'working', target_reps_min: 8, target_reps_max: 10, target_weight: 80, target_rir: 2, target_rpe: null, rest_seconds: 120 },
                { id: 403, set_number: 2, set_type: 'working', target_reps_min: 8, target_reps_max: 10, target_weight: 85, target_rir: 1, target_rpe: null, rest_seconds: 120 },
              ],
            },
          ],
        });
      }
      if (url.includes('/workouts/templates')) {
        return jsonResponse({
          items: [
            {
              id: 33,
              name: 'Верх A',
              description: null,
              exercise_count: 1,
              planned_sets: 2,
              working_sets: 2,
              planned_volume: 1280,
              unknown_weight_sets: 0,
              created_at: '2026-12-10T10:00:00Z',
              updated_at: '2026-12-10T10:00:00Z',
            },
          ],
          limit: 50,
          offset: 0,
          has_more: false,
        });
      }
      return jsonResponse({});
    });

    const qc = makeQueryClient();
    render(
      <I18nProvider initial="ru">
        <QueryClientProvider client={qc}>
          <WorkoutPrograms
            initData="auth"
            activeSession={null}
            startWorkout={{
              isStarting: false,
              activeIntentKey: null,
              error: null,
              clearError: vi.fn(),
              retryLast: vi.fn(),
              startFree: vi.fn(),
              startFromTemplate: vi.fn(),
              startFromSchedule: vi.fn(),
            }}
            onOpenActiveSession={vi.fn()}
          />
        </QueryClientProvider>
      </I18nProvider>,
    );

    fireEvent.click(await screen.findByText('Верх / Низ'));
    fireEvent.click(await screen.findByText('День 1'));
    fireEvent.click(await screen.findByRole('button', { name: 'Импорт из шаблона' }));
    fireEvent.click(await screen.findByText('Верх A'));

    await waitFor(() => {
      expect(screen.getByRole('alert')).toBeInTheDocument();
    });
    expect(serverExercises).toHaveLength(1);
    expect(serverExercises[0].sets).toHaveLength(1);

    // Retry importing the same template: should resume from set 2 without duplicating exercise or set 1.
    fireEvent.click(screen.getByText('Верх A'));

    await waitFor(() => {
      expect(serverExercises[0].sets).toHaveLength(2);
    });
    expect(serverExercises).toHaveLength(1);
    expect(serverExercises[0].sets[1].target_weight).toBe(85);
  });

  it('recovers template import without duplicates after ambiguous exercise POST failure and full remount/reload', async () => {
    const programDetail: ProgramDetail = {
      id: 10,
      name: 'Верх / Низ',
      description: null,
      goal: 'Сила',
      duration_weeks: 4,
      start_date: null,
      status: 'active',
      weeks_count: 1,
      created_at: '2026-12-10T10:00:00Z',
      updated_at: '2026-12-10T10:00:00Z',
      weeks: [
        {
          id: 101,
          week_number: 1,
          name: 'База',
          week_type: 'volume',
          notes: null,
          schedule: [
            {
              id: 501,
              day_of_week: 1,
              template_id: null,
              template_name: null,
              title: 'День 1',
              notes: null,
              sort_order: 0,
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

    const serverExercises: any[] = [];
    let exercisePostCount = 0;

    fetchMock.mockImplementation(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      if (url.includes('/workouts/programs/10/weeks/101/schedule/501/exercises/701/sets') && init?.method === 'POST') {
        const body = JSON.parse(String(init.body));
        const createdSet = {
          id: 801,
          set_number: 1,
          set_type: body.set_type ?? 'working',
          target_reps_min: body.target_reps_min,
          target_reps_max: body.target_reps_max,
          target_weight: body.target_weight ?? null,
          target_rir: body.target_rir ?? null,
          target_rpe: body.target_rpe ?? null,
          rest_seconds: body.rest_seconds ?? null,
        };
        serverExercises[0].sets.push(createdSet);
        return jsonResponse(createdSet, 201);
      }
      if (url.includes('/workouts/programs/10/weeks/101/schedule/501/exercises') && init?.method === 'POST') {
        exercisePostCount += 1;
        // Server commits the exercise, but client loses the response (504 / timeout).
        serverExercises.push({
          id: 701,
          source_template_exercise_id: null,
          source_exercise_id: 5,
          exercise_name: 'Bench Press',
          sort_order: 1,
          notes: null,
          rest_seconds: 120,
          sets: [],
        });
        return jsonResponse({ detail: 'Gateway timeout' }, 504);
      }
      if (url.includes('/workouts/programs/10/weeks/101/schedule/501')) {
        return jsonResponse({
          ...programDetail.weeks[0].schedule[0],
          exercises: serverExercises.map((ex) => ({ ...ex, sets: [...ex.sets] })),
        });
      }
      if (url.includes('/workouts/programs/10')) return jsonResponse(programDetail);
      if (url.includes('/workouts/programs')) {
        return jsonResponse({ items: [programDetail], limit: 20, offset: 0, has_more: false });
      }
      if (url.includes('/workouts/templates/33')) {
        return jsonResponse({
          id: 33,
          name: 'Верх A',
          description: null,
          exercise_count: 1,
          planned_sets: 1,
          working_sets: 1,
          planned_volume: 640,
          unknown_weight_sets: 0,
          created_at: '2026-12-10T10:00:00Z',
          updated_at: '2026-12-10T10:00:00Z',
          exercises: [
            {
              id: 401,
              exercise_id: 5,
              exercise_name: 'Bench Press',
              exercise_is_system: true,
              primary_muscle_groups: ['chest'],
              sort_order: 1,
              notes: null,
              rest_seconds: 120,
              sets: [
                { id: 402, set_number: 1, set_type: 'working', target_reps_min: 8, target_reps_max: 10, target_weight: 80, target_rir: 2, target_rpe: null, rest_seconds: 120 },
              ],
            },
          ],
        });
      }
      if (url.includes('/workouts/templates')) {
        return jsonResponse({
          items: [
            {
              id: 33,
              name: 'Верх A',
              description: null,
              exercise_count: 1,
              planned_sets: 1,
              working_sets: 1,
              planned_volume: 640,
              unknown_weight_sets: 0,
              created_at: '2026-12-10T10:00:00Z',
              updated_at: '2026-12-10T10:00:00Z',
            },
          ],
          limit: 50,
          offset: 0,
          has_more: false,
        });
      }
      return jsonResponse({ items: [], limit: 100, offset: 0, has_more: false });
    });

    const props = {
      initData: 'auth',
      activeSession: null,
      startWorkout: {
        isStarting: false,
        activeIntentKey: null,
        error: null,
        clearError: vi.fn(),
        retryLast: vi.fn(),
        startFree: vi.fn(),
        startFromTemplate: vi.fn(),
        startFromSchedule: vi.fn(),
      },
      onOpenActiveSession: vi.fn(),
    };

    const firstMount = render(
      <I18nProvider initial="ru">
        <QueryClientProvider client={makeQueryClient()}>
          <WorkoutPrograms {...props} />
        </QueryClientProvider>
      </I18nProvider>,
    );

    fireEvent.click(await screen.findByText('Верх / Низ'));
    fireEvent.click(await screen.findByText('День 1'));
    fireEvent.click(await screen.findByRole('button', { name: 'Импорт из шаблона' }));
    fireEvent.click(await screen.findByText('Верх A'));

    await waitFor(() => {
      expect(screen.getByRole('alert')).toBeInTheDocument();
    });
    expect(exercisePostCount).toBe(1);
    expect(serverExercises).toHaveLength(1);

    // Simulate full page reload with a brand new QueryClient.
    firstMount.unmount();

    render(
      <I18nProvider initial="ru">
        <QueryClientProvider client={makeQueryClient()}>
          <WorkoutPrograms {...props} />
        </QueryClientProvider>
      </I18nProvider>,
    );

    fireEvent.click(await screen.findByText('Верх / Низ'));
    fireEvent.click(await screen.findByText('День 1'));
    fireEvent.click(await screen.findByRole('button', { name: 'Импорт из шаблона' }));
    fireEvent.click(await screen.findByText('Верх A'));

    await waitFor(() => {
      expect(serverExercises[0].sets).toHaveLength(1);
    });
    expect(exercisePostCount).toBe(1);
    expect(serverExercises).toHaveLength(1);
  });

  it('does not translate a personal exercise named Bench Press in ActiveSessionScreen when system IDs are loaded', async () => {
    const sessionWithPersonalAndSystem: SessionDetail = {
      id: 77,
      name: 'Тест локализации',
      status: 'in_progress',
      program_id: null,
      program_week_id: null,
      template_id: null,
      started_at: '2026-12-10T10:00:00Z',
      finished_at: null,
      duration_seconds: null,
      notes: null,
      exercise_count: 2,
      planned_sets: 0,
      working_sets: 0,
      completed_sets: 0,
      planned_volume: 0,
      actual_volume: 0,
      unknown_planned_sets: 0,
      unknown_actual_sets: 0,
      created_at: '2026-12-10T10:00:00Z',
      updated_at: '2026-12-10T10:00:00Z',
      exercises: [
        {
          id: 901,
          source_exercise_id: 999, // Personal exercise whose name happens to be 'Bench Press'
          exercise_name: 'Bench Press',
          sort_order: 1,
          notes: null,
          status: 'pending',
          sets: [],
        },
        {
          id: 902,
          source_exercise_id: 5, // Canonical system exercise
          exercise_name: 'Bench Press',
          sort_order: 2,
          notes: null,
          status: 'pending',
          sets: [],
        },
      ],
    };

    fetchMock.mockImplementation(async (input: RequestInfo | URL) => {
      const url = String(input);
      if (url.includes('/workouts/exercises')) {
        return jsonResponse({
          items: [
            {
              id: 5,
              name: 'Bench Press',
              description: 'Barbell bench press.',
              equipment: 'barbell',
              movement_type: 'horizontal_push',
              is_system: true,
              muscle_groups: { primary: ['chest'], secondary: [] },
              created_at: '2026-12-01T00:00:00Z',
              updated_at: '2026-12-01T00:00:00Z',
            },
          ],
          limit: 100,
          offset: 0,
          has_more: false,
        });
      }
      if (url.includes('/workouts/sessions/77/previous-results')) {
        return jsonResponse({ session_id: 77, items: [] });
      }
      return jsonResponse(sessionWithPersonalAndSystem);
    });

    render(
      <I18nProvider initial="ru">
        <QueryClientProvider client={makeQueryClient()}>
          <ActiveSessionScreen
            session={sessionWithPersonalAndSystem}
            onBack={vi.fn()}
            onClosed={vi.fn()}
          />
        </QueryClientProvider>
      </I18nProvider>,
    );

    await waitFor(() => {
      expect(screen.getByText(/2\. Жим лёжа/)).toBeInTheDocument();
    });
    expect(screen.getByText(/1\. Bench Press/)).toBeInTheDocument();
    expect(screen.getByRole('heading', { name: 'Bench Press' })).toBeInTheDocument();
  });

  it('blocks template import before any POST when localStorage fails to persist baseline', async () => {
    const programDetail: ProgramDetail = {
      id: 10,
      name: 'Верх / Низ',
      description: null,
      goal: 'Сила',
      duration_weeks: 4,
      start_date: null,
      status: 'active',
      weeks_count: 1,
      created_at: '2026-12-10T10:00:00Z',
      updated_at: '2026-12-10T10:00:00Z',
      weeks: [
        {
          id: 101,
          week_number: 1,
          name: 'База',
          week_type: 'volume',
          notes: null,
          schedule: [
            {
              id: 501,
              day_of_week: 1,
              template_id: null,
              template_name: null,
              title: 'День 1',
              notes: null,
              sort_order: 0,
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

    let anyPostSent = false;
    fetchMock.mockImplementation(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      if (init?.method === 'POST') {
        anyPostSent = true;
      }
      if (url.includes('/workouts/programs/10/weeks/101/schedule/501')) {
        return jsonResponse({ ...programDetail.weeks[0].schedule[0], exercises: [] });
      }
      if (url.includes('/workouts/programs/10')) return jsonResponse(programDetail);
      if (url.includes('/workouts/programs')) {
        return jsonResponse({ items: [programDetail], limit: 20, offset: 0, has_more: false });
      }
      if (url.includes('/workouts/templates/33')) {
        return jsonResponse({
          id: 33,
          name: 'Верх A',
          description: null,
          exercise_count: 1,
          planned_sets: 1,
          working_sets: 1,
          planned_volume: 640,
          unknown_weight_sets: 0,
          created_at: '2026-12-10T10:00:00Z',
          updated_at: '2026-12-10T10:00:00Z',
          exercises: [
            {
              id: 401,
              exercise_id: 5,
              exercise_name: 'Bench Press',
              exercise_is_system: true,
              primary_muscle_groups: ['chest'],
              sort_order: 1,
              notes: null,
              rest_seconds: 120,
              sets: [
                { id: 402, set_number: 1, set_type: 'working', target_reps_min: 8, target_reps_max: 10, target_weight: 80, target_rir: 2, target_rpe: null, rest_seconds: 120 },
              ],
            },
          ],
        });
      }
      if (url.includes('/workouts/templates')) {
        return jsonResponse({
          items: [
            {
              id: 33,
              name: 'Верх A',
              description: null,
              exercise_count: 1,
              planned_sets: 1,
              working_sets: 1,
              planned_volume: 640,
              unknown_weight_sets: 0,
              created_at: '2026-12-10T10:00:00Z',
              updated_at: '2026-12-10T10:00:00Z',
            },
          ],
          limit: 50,
          offset: 0,
          has_more: false,
        });
      }
      return jsonResponse({ items: [], limit: 100, offset: 0, has_more: false });
    });

    const setItemSpy = vi
      .spyOn(Storage.prototype, 'setItem')
      .mockImplementation(() => {
        throw new DOMException('Quota exceeded', 'QuotaExceededError');
      });

    try {
      render(
        <I18nProvider initial="ru">
          <QueryClientProvider client={makeQueryClient()}>
            <WorkoutPrograms
              initData="auth"
              activeSession={null}
              startWorkout={{
                isStarting: false,
                activeIntentKey: null,
                error: null,
                clearError: vi.fn(),
                retryLast: vi.fn(),
                startFree: vi.fn(),
                startFromTemplate: vi.fn(),
                startFromSchedule: vi.fn(),
              }}
              onOpenActiveSession={vi.fn()}
            />
          </QueryClientProvider>
        </I18nProvider>,
      );

      fireEvent.click(await screen.findByText('Верх / Низ'));
      fireEvent.click(await screen.findByText('День 1'));
      fireEvent.click(await screen.findByRole('button', { name: 'Импорт из шаблона' }));
      fireEvent.click(await screen.findByText('Верх A'));

      const alert = await screen.findByRole('alert');
      expect(alert.textContent).toContain('Не удалось сохранить состояние импорта');
      expect(anyPostSent).toBe(false);
    } finally {
      setItemSpy.mockRestore();
    }
  });

  it('blocks template import fail-closed when existing baseline in localStorage is corrupted or unreadable', async () => {
    const programDetail: ProgramDetail = {
      id: 10,
      name: 'Верх / Низ',
      description: null,
      goal: 'Сила',
      duration_weeks: 4,
      start_date: null,
      status: 'active',
      weeks_count: 1,
      created_at: '2026-12-10T10:00:00Z',
      updated_at: '2026-12-10T10:00:00Z',
      weeks: [
        {
          id: 101,
          week_number: 1,
          name: 'База',
          week_type: 'volume',
          notes: null,
          schedule: [
            {
              id: 501,
              day_of_week: 1,
              template_id: null,
              template_name: null,
              title: 'День 1',
              notes: null,
              sort_order: 0,
              exercise_count: 1,
              planned_sets: 0,
              working_sets: 0,
              planned_volume: 0,
              unknown_weight_sets: 0,
            },
          ],
        },
      ],
    };

    let anyPostSent = false;
    fetchMock.mockImplementation(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      if (init?.method === 'POST') anyPostSent = true;
      if (url.includes('/workouts/programs/10/weeks/101/schedule/501')) {
        return jsonResponse({
          ...programDetail.weeks[0].schedule[0],
          exercises: [
            {
              id: 701,
              source_template_exercise_id: null,
              source_exercise_id: 5,
              exercise_name: 'Bench Press',
              sort_order: 1,
              notes: null,
              rest_seconds: 120,
              sets: [],
            },
          ],
        });
      }
      if (url.includes('/workouts/programs/10')) return jsonResponse(programDetail);
      if (url.includes('/workouts/programs')) {
        return jsonResponse({ items: [programDetail], limit: 20, offset: 0, has_more: false });
      }
      if (url.includes('/workouts/templates/33')) {
        return jsonResponse({
          id: 33,
          name: 'Верх A',
          description: null,
          exercise_count: 1,
          planned_sets: 1,
          working_sets: 1,
          planned_volume: 640,
          unknown_weight_sets: 0,
          created_at: '2026-12-10T10:00:00Z',
          updated_at: '2026-12-10T10:00:00Z',
          exercises: [
            {
              id: 401,
              exercise_id: 5,
              exercise_name: 'Bench Press',
              exercise_is_system: true,
              primary_muscle_groups: ['chest'],
              sort_order: 1,
              notes: null,
              rest_seconds: 120,
              sets: [
                { id: 402, set_number: 1, set_type: 'working', target_reps_min: 8, target_reps_max: 10, target_weight: 80, target_rir: 2, target_rpe: null, rest_seconds: 120 },
              ],
            },
          ],
        });
      }
      if (url.includes('/workouts/templates')) {
        return jsonResponse({
          items: [
            {
              id: 33,
              name: 'Верх A',
              description: null,
              exercise_count: 1,
              planned_sets: 1,
              working_sets: 1,
              planned_volume: 640,
              unknown_weight_sets: 0,
              created_at: '2026-12-10T10:00:00Z',
              updated_at: '2026-12-10T10:00:00Z',
            },
          ],
          limit: 50,
          offset: 0,
          has_more: false,
        });
      }
      return jsonResponse({ items: [], limit: 100, offset: 0, has_more: false });
    });

    const storageKey = 'tph.workout.templateImport.v1.10:101:501:33';
    window.localStorage.setItem(storageKey, '{corrupted-json');

    render(
      <I18nProvider initial="ru">
        <QueryClientProvider client={makeQueryClient()}>
          <WorkoutPrograms
            initData="auth"
            activeSession={null}
            startWorkout={{
              isStarting: false,
              activeIntentKey: null,
              error: null,
              clearError: vi.fn(),
              retryLast: vi.fn(),
              startFree: vi.fn(),
              startFromTemplate: vi.fn(),
              startFromSchedule: vi.fn(),
            }}
            onOpenActiveSession={vi.fn()}
          />
        </QueryClientProvider>
      </I18nProvider>,
    );

    fireEvent.click(await screen.findByText('Верх / Низ'));
    fireEvent.click(await screen.findByText('День 1'));
    fireEvent.click(await screen.findByRole('button', { name: 'Импорт из шаблона' }));
    fireEvent.click(await screen.findByText('Верх A'));

    const alert = await screen.findByRole('alert');
    expect(alert.textContent).toContain('Повреждено сохранённое состояние импорта');
    expect(anyPostSent).toBe(false);
    // Corrupted record must not be overwritten as a fresh baseline.
    expect(window.localStorage.getItem(storageKey)).toBe('{corrupted-json');

    // Also verify read error (getItem throws) fails closed without POST.
    const getItemSpy = vi
      .spyOn(Storage.prototype, 'getItem')
      .mockImplementation(() => {
        throw new DOMException('Blocked', 'SecurityError');
      });
    try {
      fireEvent.click(screen.getByText('Верх A'));
      await waitFor(() => {
        expect(screen.getByRole('alert').textContent).toContain(
          'Не удалось сохранить состояние импорта',
        );
      });
      expect(anyPostSent).toBe(false);
    } finally {
      getItemSpy.mockRestore();
    }
  });

  it('imports exercises and sets from a template into a program schedule day', async () => {
    const programDetail: ProgramDetail = {
      id: 10,
      name: 'Верх / Низ',
      description: null,
      goal: 'Сила',
      duration_weeks: 4,
      start_date: null,
      status: 'active',
      weeks_count: 1,
      created_at: '2026-12-10T10:00:00Z',
      updated_at: '2026-12-10T10:00:00Z',
      weeks: [
        {
          id: 101,
          week_number: 1,
          name: 'База',
          week_type: 'volume',
          notes: null,
          schedule: [
            {
              id: 501,
              day_of_week: 1,
              template_id: null,
              template_name: null,
              title: 'День 1',
              notes: null,
              sort_order: 0,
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

    const addedExercises: any[] = [];
    const addedSets: any[] = [];

    fetchMock.mockImplementation(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      if (url.includes('/workouts/programs/10/weeks/101/schedule/501/exercises/701/sets') && init?.method === 'POST') {
        addedSets.push(JSON.parse(String(init.body)));
        return jsonResponse({ id: 801, set_number: 1, set_type: 'working', target_reps_min: 8, target_reps_max: 10, target_weight: 80, target_rir: 2, target_rpe: null, rest_seconds: 120 }, 201);
      }
      if (url.includes('/workouts/programs/10/weeks/101/schedule/501/exercises') && init?.method === 'POST') {
        addedExercises.push(JSON.parse(String(init.body)));
        return jsonResponse({ id: 701, source_template_exercise_id: null, source_exercise_id: 5, exercise_name: 'Bench Press', sort_order: 1, notes: null, rest_seconds: 120, sets: [] }, 201);
      }
      if (url.includes('/workouts/programs/10/weeks/101/schedule/501')) {
        return jsonResponse({
          ...programDetail.weeks[0].schedule[0],
          exercises: [],
        });
      }
      if (url.includes('/workouts/programs/10')) {
        return jsonResponse(programDetail);
      }
      if (url.includes('/workouts/programs')) {
        return jsonResponse({ items: [programDetail], limit: 20, offset: 0, has_more: false });
      }
      if (url.includes('/workouts/templates/33')) {
        return jsonResponse({
          id: 33,
          name: 'Верх A',
          description: null,
          exercise_count: 1,
          planned_sets: 1,
          working_sets: 1,
          planned_volume: 640,
          unknown_weight_sets: 0,
          created_at: '2026-12-10T10:00:00Z',
          updated_at: '2026-12-10T10:00:00Z',
          exercises: [
            {
              id: 401,
              exercise_id: 5,
              exercise_name: 'Bench Press',
              exercise_is_system: true,
              primary_muscle_groups: ['chest'],
              sort_order: 1,
              notes: 'Пауза внизу',
              rest_seconds: 120,
              sets: [
                {
                  id: 402,
                  set_number: 1,
                  set_type: 'working',
                  target_reps_min: 8,
                  target_reps_max: 10,
                  target_weight: 80,
                  target_rir: 2,
                  target_rpe: null,
                  rest_seconds: 120,
                },
              ],
            },
          ],
        });
      }
      if (url.includes('/workouts/templates')) {
        return jsonResponse({
          items: [
            {
              id: 33,
              name: 'Верх A',
              description: null,
              exercise_count: 1,
              planned_sets: 1,
              working_sets: 1,
              planned_volume: 640,
              unknown_weight_sets: 0,
              created_at: '2026-12-10T10:00:00Z',
              updated_at: '2026-12-10T10:00:00Z',
            },
          ],
          limit: 50,
          offset: 0,
          has_more: false,
        });
      }
      return jsonResponse({});
    });

    const qc = makeQueryClient();
    render(
      <I18nProvider initial="ru">
        <QueryClientProvider client={qc}>
          <WorkoutPrograms
            initData="auth"
            activeSession={null}
            startWorkout={{
              isStarting: false,
              activeIntentKey: null,
              error: null,
              clearError: vi.fn(),
              retryLast: vi.fn(),
              startFree: vi.fn(),
              startFromTemplate: vi.fn(),
              startFromSchedule: vi.fn(),
            }}
            onOpenActiveSession={vi.fn()}
          />
        </QueryClientProvider>
      </I18nProvider>,
    );

    fireEvent.click(await screen.findByText('Верх / Низ'));
    fireEvent.click(await screen.findByText('День 1'));
    fireEvent.click(await screen.findByRole('button', { name: 'Импорт из шаблона' }));
    fireEvent.click(await screen.findByText('Верх A'));

    await waitFor(() => {
      expect(addedExercises).toHaveLength(1);
      expect(addedSets).toHaveLength(1);
    });
    expect(addedExercises[0]).toMatchObject({ exercise_id: 5, rest_seconds: 120, notes: 'Пауза внизу' });
    expect(addedSets[0]).toMatchObject({ target_reps_min: 8, target_reps_max: 10, target_weight: 80, target_rir: 2 });
  });
});
