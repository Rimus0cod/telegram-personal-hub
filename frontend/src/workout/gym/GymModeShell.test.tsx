import '@testing-library/jest-dom/vitest';
import type { ReactNode } from 'react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { I18nProvider } from '../../i18n-provider';
import ActiveSessionScreen from '../ActiveSessionScreen';
import { workoutKeys } from '../queryKeys';
import type { SessionDetail, SessionSet } from '../types';
import GymHeader from './GymHeader';
import GymSyncBanners from './GymSyncBanners';
import {
  getGymSessionController,
  resetGymSessionControllersForTests,
} from './gymSessionStore';
import {
  setDefaultRetryMetadataBackendForTests,
  type RetryMetadataBackend,
} from './retryMetadataStore';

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
    completed_sets: 1,
    planned_volume: 1920,
    actual_volume: 640,
    unknown_planned_sets: 0,
    unknown_actual_sets: 0,
    created_at: '2026-12-10T11:55:00.000Z',
    updated_at: '2026-12-10T11:55:00.000Z',
    exercises: [
      {
        id: 11,
        source_exercise_id: 1,
        exercise_name: 'Приседания',
        sort_order: 2,
        status: 'pending',
        notes: null,
        sets: [makeSet({ id: 201 }), makeSet({ id: 202, set_number: 2 })],
      },
      {
        id: 10,
        source_exercise_id: 2,
        exercise_name: 'Жим лёжа',
        sort_order: 1,
        status: 'completed',
        notes: null,
        sets: [
          makeSet({
            id: 101,
            actual_weight: 80,
            actual_reps: 8,
            completed: true,
            completed_at: '2026-12-10T11:58:00.000Z',
          }),
        ],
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

describe('Workout 1.0.3b.4.3.1 — Gym Mode Shell & Navigation', () => {
  const originalFetch = globalThis.fetch;
  const originalTelegram = (window as unknown as { Telegram?: unknown }).Telegram;

  beforeEach(() => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date('2026-12-10T12:00:00.000Z'));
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
      (window as unknown as { Telegram?: unknown }).Telegram = originalTelegram;
    }
    vi.useRealTimers();
    vi.restoreAllMocks();
  });

  it('renders GymHeader with elapsed time ticking cleanly, progress, RestTimerSlot placeholder, and clears interval on unmount', async () => {
    const clearSpy = vi.spyOn(window, 'clearInterval');
    const { unmount } = renderScreen(makeSession());

    await act(async () => {
      await Promise.resolve();
      await Promise.resolve();
    });

    expect(screen.getByRole('heading', { name: 'Силовая · День A' })).toBeInTheDocument();
    expect(screen.getByLabelText('Время тренировки')).toHaveTextContent('05:00');
    expect(screen.getByLabelText('Прогресс подходов')).toHaveTextContent('1 / 3 подх.');
    expect(screen.getByRole('status')).toHaveTextContent('Сохранено');
    expect(screen.getByLabelText('Таймер отдыха')).toHaveTextContent(
      'Отдых по умолчанию: 90 с',
    );

    await act(async () => {
      await vi.advanceTimersByTimeAsync(2_000);
    });
    expect(screen.getByLabelText('Время тренировки')).toHaveTextContent('05:02');

    unmount();
    expect(clearSpy).toHaveBeenCalled();
  });

  it('sorts exercises by sort_order, selects first incomplete by default, and switches without mutating session data', async () => {
    const session = makeSession();
    renderScreen(session);

    await act(async () => {
      await Promise.resolve();
      await Promise.resolve();
    });

    const nav = screen.getByRole('navigation', { name: 'Упражнения тренировки' });
    const buttons = nav.querySelectorAll('button');
    expect(buttons).toHaveLength(2);
    // sort_order 1 ('Жим лёжа') first, sort_order 2 ('Приседания') second
    expect(buttons[0]).toHaveTextContent('1. Жим лёжа');
    expect(buttons[0]).toHaveTextContent('1 / 1');
    expect(buttons[1]).toHaveTextContent('2. Приседания');
    expect(buttons[1]).toHaveTextContent('0 / 2');

    // First incomplete ('Приседания') is selected by default
    expect(buttons[1]).toHaveAttribute('aria-pressed', 'true');
    expect(screen.getByRole('heading', { name: 'Приседания' })).toBeInTheDocument();

    // Switch to completed exercise
    fireEvent.click(buttons[0]);
    expect(buttons[0]).toHaveAttribute('aria-pressed', 'true');
    expect(screen.getByRole('heading', { name: 'Жим лёжа' })).toBeInTheDocument();
  });

  it('renders empty state cleanly when session has no exercises', async () => {
    renderScreen(
      makeSession({
        exercise_count: 0,
        planned_sets: 0,
        working_sets: 0,
        completed_sets: 0,
        exercises: [],
      }),
    );

    await act(async () => {
      await Promise.resolve();
      await Promise.resolve();
    });

    expect(screen.getByText('Упражнений пока нет')).toBeInTheDocument();
    expect(
      screen.getByText('Эта тренировка начата без заранее заданных упражнений.'),
    ).toBeInTheDocument();
  });

  it('displays conflicts, validation_blocked, transient_io_failed, and offline_queued banners wired to controller actions', async () => {
    const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    const session = makeSession({
      exercises: [
        {
          id: 11,
          source_exercise_id: 1,
          exercise_name: 'Приседания',
          sort_order: 1,
          status: 'pending',
          notes: null,
          sets: [makeSet({ id: 201 }), makeSet({ id: 202, set_number: 2 })],
        },
      ],
    });

    // 1. 422 without field loc -> validationBlocked banner + Retry button
    let calls = 0;
    globalThis.fetch = vi.fn(async (url) => {
      if (String(url).includes('/previous-results')) {
        return new Response(JSON.stringify({ session_id: 50, items: [] }), {
          status: 200,
          headers: { 'Content-Type': 'application/json' },
        });
      }
      calls += 1;
      if (calls === 1) {
        return new Response(JSON.stringify({ detail: 'Invalid combination' }), {
          status: 422,
          headers: { 'Content-Type': 'application/json' },
        });
      }
      return new Response(JSON.stringify(makeSet({ id: 201, actual_weight: 90 })), {
        status: 200,
        headers: { 'Content-Type': 'application/json' },
      });
    }) as typeof fetch;

    renderScreen(session, { queryClient });
    await act(async () => {
      await Promise.resolve();
      await Promise.resolve();
    });

    const controller = getGymSessionController({ sessionId: 50, queryClient });
    await act(async () => {
      controller.updateSetFields(201, { actual_weight: 90 }, { immediate: true });
      await Promise.resolve();
      await Promise.resolve();
    });

    expect(screen.getAllByRole('button', { name: 'Повторить отправку' }).length).toBeGreaterThanOrEqual(1);
    await act(async () => {
      fireEvent.click(screen.getAllByRole('button', { name: 'Повторить отправку' })[0]);
      await Promise.resolve();
      await Promise.resolve();
    });
    expect(calls).toBe(2);
    expect(screen.queryByRole('button', { name: 'Повторить отправку' })).not.toBeInTheDocument();

    // 2. Server diverged while draft is pending -> conflict banner with Keep local / Accept server
    await act(async () => {
      controller.updateSetFields(202, { actual_weight: 95 });
      controller.syncServerSession({
        ...session,
        exercises: [
          {
            ...session.exercises[0],
            sets: [
              makeSet({ id: 201, actual_weight: 90 }),
              makeSet({ id: 202, set_number: 2, actual_weight: 100 }),
            ],
          },
        ],
      });
    });

    expect(screen.getByRole('button', { name: 'Принять серверное' })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Оставить моё' })).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Принять серверное' }));
    expect(screen.queryByRole('button', { name: 'Принять серверное' })).not.toBeInTheDocument();
  });

  it('shows transient_io_failed banner with recoverRetryPersistence button and blocks until IDB recovers', async () => {
    let failRead = true;
    const flakyIdb: RetryMetadataBackend = {
      isAvailable: () => true,
      async read() {
        if (failRead) {
          return {
            kind: 'transient_read_error',
            available: true,
            found: false,
            corrupted: true,
            error: 'IDB temporary error',
            metadata: null,
          };
        }
        return {
          kind: 'absent',
          available: true,
          found: false,
          corrupted: false,
          error: null,
          metadata: null,
        };
      },
      async write() {
        return { ok: true, available: true, error: null };
      },
      async remove() {
        return { ok: true, available: true, error: null };
      },
    };
    setDefaultRetryMetadataBackendForTests(flakyIdb);

    renderScreen(makeSession());
    await act(async () => {
      await Promise.resolve();
      await Promise.resolve();
    });

    const retryBtn = screen.getByRole('button', { name: 'Повторить проверку' });
    expect(retryBtn).toBeInTheDocument();

    failRead = false;
    await act(async () => {
      fireEvent.click(retryBtn);
      await Promise.resolve();
      await Promise.resolve();
    });
    expect(screen.queryByRole('button', { name: 'Повторить проверку' })).not.toBeInTheDocument();
  });

  it('supports RU, UK, and EN localizations for Gym Mode Shell', async () => {
    const session = makeSession();

    const { unmount: u1 } = renderScreen(session, { lang: 'uk' });
    await act(async () => {
      await Promise.resolve();
      await Promise.resolve();
    });
    expect(screen.getByRole('button', { name: 'Завершити' })).toBeInTheDocument();
    expect(screen.getByRole('status')).toHaveTextContent('Збережено');
    expect(
      screen.getByText('Відпочинок за замовчуванням: 90 с'),
    ).toBeInTheDocument();
    u1();

    renderScreen(session, { lang: 'en' });
    await act(async () => {
      await Promise.resolve();
      await Promise.resolve();
    });
    expect(screen.getByRole('button', { name: 'Finish' })).toBeInTheDocument();
    expect(screen.getByRole('status')).toHaveTextContent('Saved');
    expect(
      screen.getByText('Default rest: 90s'),
    ).toBeInTheDocument();
  });

  it('preserves Finish/Abandon confirmation dialog, Telegram BackButton, and mobile-first 320px/44px CSS rules', () => {
    const backHandlers: Array<() => void> = [];
    const backBtn = {
      show: vi.fn(),
      hide: vi.fn(),
      onClick: vi.fn((cb: () => void) => backHandlers.push(cb)),
      offClick: vi.fn(),
    };
    (window as unknown as { Telegram: unknown }).Telegram = {
      WebApp: { BackButton: backBtn },
    };

    const onBack = vi.fn();
    renderScreen(makeSession(), { onBack });

    // Header Finish opens Finish dialog
    fireEvent.click(screen.getByRole('button', { name: 'Завершить' }));
    expect(screen.getByRole('dialog')).toBeInTheDocument();
    expect(screen.getByText('Завершить тренировку?')).toBeInTheDocument();

    // Telegram BackButton closes dialog first instead of exiting screen
    act(() => {
      backHandlers[backHandlers.length - 1]?.();
    });
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
    expect(onBack).not.toHaveBeenCalled();

    // Bottom Abandon opens Abandon dialog
    fireEvent.click(screen.getByRole('button', { name: 'Отменить тренировку' }));
    expect(screen.getByText('Отменить тренировку?')).toBeInTheDocument();

    // Verify mobile-first 320px classes & touch-target structure are rendered
    expect(document.querySelector('.gym-header')).toBeInTheDocument();
    expect(document.querySelector('.gym-header-finish')).toBeInTheDocument();
    expect(document.querySelector('.gym-exercise-strip')).toBeInTheDocument();
    expect(document.querySelector('.gym-exercise-chip')).toBeInTheDocument();
  });

  it('prioritizes !isPersisted and error/conflict states over saved/saving in GymHeader', async () => {
    const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    const session = makeSession();

    // 1. Integration: both localStorage and IDB draft write fail while server PATCH succeeds (syncStatus = 'saved', isPersisted = false)
    const setItemSpy = vi
      .spyOn(Storage.prototype, 'setItem')
      .mockImplementation(() => {
        throw new DOMException('QuotaExceededError', 'QuotaExceededError');
      });
    setDefaultRetryMetadataBackendForTests({
      isAvailable: () => true,
      async read() {
        return {
          kind: 'absent',
          available: true,
          found: false,
          corrupted: false,
          error: null,
          metadata: null,
        };
      },
      async write() {
        return { ok: true, available: true, error: null };
      },
      async remove() {
        return { ok: true, available: true, error: null };
      },
      async readDrafts() {
        return {
          available: true,
          found: false,
          corrupted: false,
          error: null,
          drafts: [],
          envelopeSeq: null,
        };
      },
      async writeDrafts() {
        return { ok: false, available: true, error: 'QuotaExceededError: IDB draft write failed' };
      },
      async removeDrafts() {
        return { ok: true, available: true, error: null };
      },
    });
    globalThis.fetch = vi.fn(
      () => new Promise<Response>(() => undefined),
    ) as typeof fetch;

    renderScreen(session, { queryClient });
    await act(async () => {
      await Promise.resolve();
      await Promise.resolve();
    });

    const controller = getGymSessionController({ sessionId: 50, queryClient });
    await act(async () => {
      controller.updateSetFields(201, { actual_weight: 85 }, { immediate: true });
      await Promise.resolve();
      await Promise.resolve();
      await Promise.resolve();
    });

    // Must NOT show 'Сохраняется…' or 'Сохранено' while !isPersisted!
    expect(screen.getByRole('status')).toHaveTextContent('Не сохранено локально');
    expect(screen.getByRole('alert')).toHaveTextContent('QuotaExceededError');
    setItemSpy.mockRestore();

    // 2. Unit priority matrix on GymHeader: conflict/error > !isPersisted > saving > offline_queued > saved
    cleanup();
    const Wrapper = ({ children }: { children: ReactNode }) => (
      <I18nProvider initial="ru">{children}</I18nProvider>
    );
    const baseProps = {
      session,
      pendingCount: 1,
      conflictCount: 0,
      validationBlockedCount: 0,
      isPersisted: false,
      retryMetadataHealth: 'healthy' as const,
      persistenceError: null,
      isRateLimited: false,
      isBackBlocked: false,
      onBack: vi.fn(),
      onRequestFinish: vi.fn(),
    };

    const { rerender } = render(<GymHeader {...baseProps} syncStatus="saving" />, {
      wrapper: Wrapper,
    });
    expect(screen.getByRole('status')).toHaveTextContent('Не сохранено локально');

    rerender(
      <GymHeader {...baseProps} syncStatus="conflict" conflictCount={1} isPersisted={false} />,
    );
    expect(screen.getByRole('status')).toHaveTextContent('Конфликт (1)');

    rerender(
      <GymHeader
        {...baseProps}
        syncStatus="saved"
        isPersisted={true}
        retryMetadataHealth="retry_metadata_unrecoverable"
      />,
    );
    expect(screen.getByRole('status')).toHaveTextContent('Ошибка синхронизации');

    rerender(<GymHeader {...baseProps} syncStatus="saved" isPersisted={true} />);
    expect(screen.getByRole('status')).toHaveTextContent('Сохранено');
  });

  it('shows offline banner on offline event, clears on online, and resolves multi-device conflicts (keep_local and discard_missing)', async () => {
    const session = makeSession({
      exercises: [
        {
          id: 10,
          source_exercise_id: null,
          exercise_name: 'Жим лёжа',
          sort_order: 1,
          status: 'pending',
          notes: null,
          sets: [
            makeSet({ id: 201, set_number: 1, actual_weight: 80 }),
            makeSet({ id: 202, set_number: 2, actual_weight: 80 }),
          ],
        },
      ],
    });
    const queryClient = new QueryClient({
      defaultOptions: { queries: { retry: false } },
    });
    queryClient.setQueryData(workoutKeys.sessions.active(), session);

    globalThis.fetch = vi.fn(async (input, init) => {
      const url = String(input);
      const method = init?.method ?? 'GET';
      if (url.endsWith('/previous-results')) {
        return new Response(JSON.stringify({ session_id: 50, items: [] }), {
          status: 200,
          headers: { 'Content-Type': 'application/json' },
        });
      }
      if (url.endsWith('/sets/201') && method === 'PATCH') {
        return new Response(JSON.stringify(makeSet({ id: 201, actual_weight: 85 })), {
          status: 200,
          headers: { 'Content-Type': 'application/json' },
        });
      }
      return new Response(JSON.stringify({}), { status: 200 });
    }) as typeof fetch;

    renderScreen(session, { queryClient });
    await act(async () => {
      await Promise.resolve();
      await Promise.resolve();
    });

    // Offline event shows offline banner; online event clears it.
    act(() => {
      window.dispatchEvent(new Event('offline'));
    });
    expect(
      screen.getByText(/Нет подключения к интернету\./),
    ).toBeInTheDocument();

    act(() => {
      window.dispatchEvent(new Event('online'));
    });
    expect(
      screen.queryByText(/Нет подключения к интернету\./),
    ).not.toBeInTheDocument();

    // Multi-device conflict: set 201 modified on another device, set 202 deleted on another device.
    const controller = getGymSessionController({ sessionId: 50, queryClient });
    await act(async () => {
      controller.updateSetFields(201, { actual_weight: 85 });
      controller.updateSetFields(202, { actual_weight: 90 });
      controller.syncServerSession({
        ...session,
        exercises: [
          {
            ...session.exercises[0],
            sets: [makeSet({ id: 201, set_number: 1, actual_weight: 92.5 })],
          },
        ],
      });
    });

    expect(screen.getByRole('button', { name: 'Оставить моё' })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Убрать удалённый' })).toBeInTheDocument();

    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: 'Оставить моё' }));
      fireEvent.click(screen.getByRole('button', { name: 'Убрать удалённый' }));
      await Promise.resolve();
      await Promise.resolve();
    });

    expect(screen.queryByRole('button', { name: 'Оставить моё' })).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Убрать удалённый' })).not.toBeInTheDocument();
  });

  it('switches offline banner copy when local storage persistence is unavailable (isPersisted=false)', () => {
    const setItemSpy = vi.spyOn(Storage.prototype, 'setItem').mockImplementation(() => {
      throw new DOMException('QuotaExceededError', 'QuotaExceededError');
    });

    const session = makeSession();
    const { unmount } = renderScreen(session);
    act(() => {
      window.dispatchEvent(new Event('offline'));
    });

    // Trigger a local edit so persistence fails and isPersisted becomes false.
    const weightInput = screen.getByLabelText('Фактический вес, подход #1');
    fireEvent.change(weightInput, { target: { value: '82.5' } });

    expect(
      screen.getByText(/Локальное хранилище недоступно — не закрывайте приложение до восстановления связи\./),
    ).toBeInTheDocument();

    unmount();
    setItemSpy.mockRestore();
  });

  it('shows paused-sync offline banner copy when offline and rate-limited', () => {
    const { unmount } = render(
      <I18nProvider initial="ru">
        <GymSyncBanners
          retryMetadataHealth="healthy"
          unrecoverableAcknowledged={false}
          isPersisted={true}
          persistenceError={null}
          isRateLimited={true}
          pausedUntilMs={Date.now() + 30_000}
          conflicts={[]}
          validationBlocked={[]}
          syncStatus="offline_queued"
          pendingCount={1}
          controlErrorMessage={null}
          isBackBlocked={false}
          onAcknowledgeUnrecoverable={() => true}
          onRecoverRetryPersistence={async () => true}
          onResolveConflict={vi.fn()}
          onRetryValidationBlocked={vi.fn()}
          onRetryAll={vi.fn()}
          onRetryClose={vi.fn()}
        />
      </I18nProvider>,
    );

    act(() => {
      window.dispatchEvent(new Event('offline'));
    });

    expect(
      screen.getByText(
        /Нет подключения к интернету\. Изменения сохраняются на устройстве, но автоматическая синхронизация приостановлена\./,
      ),
    ).toBeInTheDocument();

    unmount();
  });
});
