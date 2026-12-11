import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import App from '../App';
import { LANGUAGE_STORAGE_KEY } from '../i18n';
import { I18nProvider } from '../i18n-provider';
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

  it('cycles language via header toggle button and persists selection', async () => {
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

    const toggle = await screen.findByRole('button', { name: /Язык:/i });
    expect(toggle.textContent).toContain('RU');

    fireEvent.click(toggle);
    expect(window.localStorage.getItem(LANGUAGE_STORAGE_KEY)).toBe('en');
    expect(toggle.textContent).toContain('EN');

    fireEvent.click(toggle);
    expect(window.localStorage.getItem(LANGUAGE_STORAGE_KEY)).toBe('uk');
    expect(toggle.textContent).toContain('UK');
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
      screen.getByPlaceholderText('Название программы (например, Верх / Низ 4 недели)'),
      { target: { value: 'Верх / Низ' } },
    );
    fireEvent.click(screen.getByRole('button', { name: 'Сохранить' }));

    const copyBtn = await screen.findByRole('button', { name: /Копировать на неделю 2/i });
    fireEvent.click(copyBtn);

    await waitFor(() => {
      expect(copiedWeekCalled).toBe(true);
    });
  });
});
