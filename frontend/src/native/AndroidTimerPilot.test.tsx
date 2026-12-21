import '@testing-library/jest-dom/vitest';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { I18nProvider } from '../i18n-provider';

const nativeMocks = vi.hoisted(() => ({
  isNativePlatform: vi.fn(() => false),
  getPlatform: vi.fn(() => 'web'),
  createChannel: vi.fn<() => Promise<void>>(async () => undefined),
  checkPermissions: vi.fn(async () => ({ display: 'granted' })),
  requestPermissions: vi.fn(async () => ({ display: 'granted' })),
  checkExactNotificationSetting: vi.fn(async () => ({ exact_alarm: 'granted' })),
  changeExactNotificationSetting: vi.fn(async () => ({ exact_alarm: 'granted' })),
  schedule: vi.fn<
    (opts: { notifications: Array<{ extra?: Record<string, unknown> }> }) => Promise<{
      notifications: Array<{ id: number }>;
    }>
  >(async () => ({ notifications: [{ id: 42001 }] })),
  cancel: vi.fn(async () => undefined),
  removeDeliveredNotifications: vi.fn(async () => undefined),
  addLocalNotifListener: vi.fn<
    (
      _event: string,
      cb: (notif: { id: number; extra?: Record<string, unknown> }) => void,
    ) => Promise<{ remove: () => Promise<void> }>
  >(async () => ({ remove: vi.fn(async () => undefined) })),
  vibrate: vi.fn(async () => undefined),
  addAppListener: vi.fn<
    (
      _event: string,
      cb: (state: { isActive: boolean }) => void,
    ) => Promise<{ remove: () => Promise<void> }>
  >(async () => ({ remove: vi.fn(async () => undefined) })),
  getDeliveredNotificationPostTime: vi.fn(async () => ({ found: false, postTimeMs: null as number | null })),
}));

vi.mock('@capacitor/core', () => ({
  Capacitor: {
    isNativePlatform: nativeMocks.isNativePlatform,
    getPlatform: nativeMocks.getPlatform,
  },
  registerPlugin: vi.fn(() => ({
    getDeliveredNotificationPostTime: nativeMocks.getDeliveredNotificationPostTime,
  })),
}));

vi.mock('@capacitor/local-notifications', () => ({
  LocalNotifications: {
    createChannel: nativeMocks.createChannel,
    checkPermissions: nativeMocks.checkPermissions,
    requestPermissions: nativeMocks.requestPermissions,
    checkExactNotificationSetting: nativeMocks.checkExactNotificationSetting,
    changeExactNotificationSetting: nativeMocks.changeExactNotificationSetting,
    schedule: nativeMocks.schedule,
    cancel: nativeMocks.cancel,
    removeDeliveredNotifications: nativeMocks.removeDeliveredNotifications,
    addListener: nativeMocks.addLocalNotifListener,
  },
}));

vi.mock('@capacitor/haptics', () => ({
  Haptics: {
    vibrate: nativeMocks.vibrate,
  },
}));

vi.mock('@capacitor/app', () => ({
  App: {
    addListener: nativeMocks.addAppListener,
  },
}));

import App from '../App';
import { resetMobileAuthForTests } from '../api/mobileAuth';
import AndroidTimerPilotScreen from './AndroidTimerPilotScreen';
import {
  cancelRestTimerNotification,
  resetNativeTimerBridgeForTests,
  scheduleRestTimerNotification,
} from './timerNotification';

function renderWithProviders(ui: React.ReactElement) {
  const client = new QueryClient({
    defaultOptions: { queries: { retry: false } },
  });
  return render(
    <I18nProvider initial="ru">
      <QueryClientProvider client={client}>{ui}</QueryClientProvider>
    </I18nProvider>,
  );
}

describe('Android Timer Pilot (Stage 2.1)', () => {
  beforeEach(() => {
    window.localStorage.clear();
    vi.clearAllMocks();
    resetNativeTimerBridgeForTests();
    resetMobileAuthForTests();
    nativeMocks.isNativePlatform.mockReturnValue(false);
    nativeMocks.getPlatform.mockReturnValue('web');
    nativeMocks.createChannel.mockResolvedValue(undefined);
    nativeMocks.schedule.mockResolvedValue({ notifications: [{ id: 42001 }] });
    nativeMocks.cancel.mockResolvedValue(undefined);
    nativeMocks.getDeliveredNotificationPostTime.mockResolvedValue({
      found: false,
      postTimeMs: null,
    });
  });

  afterEach(() => {
    cleanup();
    vi.useRealTimers();
  });

  it('keeps timerNotification.ts as a safe no-op on web', async () => {
    const res = await scheduleRestTimerNotification({
      deadlineAt: Date.now() + 60_000,
      title: 'Rest',
      body: 'Done',
    });
    await cancelRestTimerNotification();

    expect(res).toEqual({ ok: false, scheduledAt: null });
    expect(nativeMocks.createChannel).not.toHaveBeenCalled();
    expect(nativeMocks.schedule).not.toHaveBeenCalled();
    expect(nativeMocks.cancel).not.toHaveBeenCalled();
  });

  it('schedules and cancels native notifications when running on native Android', async () => {
    nativeMocks.isNativePlatform.mockReturnValue(true);
    nativeMocks.getPlatform.mockReturnValue('android');

    const res = await scheduleRestTimerNotification({
      deadlineAt: Date.now() + 30_000,
      title: 'Rest complete',
      body: 'Set #1',
    });

    expect(res.ok).toBe(true);
    expect(nativeMocks.createChannel).toHaveBeenCalledTimes(1);
    expect(nativeMocks.cancel).toHaveBeenCalledTimes(1);
    expect(nativeMocks.schedule).toHaveBeenCalledTimes(1);

    await cancelRestTimerNotification();
    expect(nativeMocks.cancel).toHaveBeenCalledTimes(2);
  });

  it('prevents schedule after rapid cancel even when createChannel is delayed (F-21-02)', async () => {
    nativeMocks.isNativePlatform.mockReturnValue(true);
    nativeMocks.getPlatform.mockReturnValue('android');

    let resolveChannel!: () => void;
    nativeMocks.createChannel.mockImplementation(
      () =>
        new Promise<void>((resolve) => {
          resolveChannel = resolve;
        }),
    );

    const schedulePromise = scheduleRestTimerNotification({
      deadlineAt: Date.now() + 60_000,
      title: 'Rest',
      body: 'Set #1',
    });

    await waitFor(() => {
      expect(nativeMocks.createChannel).toHaveBeenCalledTimes(1);
    });
    const cancelPromise = cancelRestTimerNotification();
    resolveChannel();

    const [schedResult] = await Promise.all([schedulePromise, cancelPromise]);
    expect(schedResult).toEqual({ ok: false, scheduledAt: null, cancelled: true });
    expect(nativeMocks.schedule).not.toHaveBeenCalled();
  });

  it('cancels in-flight schedule if cancel arrives while LocalNotifications.schedule is pending (F-21-02)', async () => {
    nativeMocks.isNativePlatform.mockReturnValue(true);
    nativeMocks.getPlatform.mockReturnValue('android');

    let resolveSchedule!: (v: { notifications: Array<{ id: number }> }) => void;
    nativeMocks.schedule.mockImplementation(
      () =>
        new Promise((resolve) => {
          resolveSchedule = resolve;
        }),
    );

    const schedulePromise = scheduleRestTimerNotification({
      deadlineAt: Date.now() + 60_000,
      title: 'Rest',
      body: 'Set #1',
    });

    await waitFor(() => {
      expect(nativeMocks.schedule).toHaveBeenCalledTimes(1);
    });

    const cancelPromise = cancelRestTimerNotification();
    resolveSchedule({ notifications: [{ id: 42001 }] });

    const [schedResult] = await Promise.all([schedulePromise, cancelPromise]);
    expect(schedResult).toEqual({ ok: false, scheduledAt: null, cancelled: true });
    expect(nativeMocks.cancel.mock.calls.length).toBeGreaterThanOrEqual(2);
  });

  it('counts one interval once, separates notification drift from UI recovery delay, and skips duplicate beep (F-21-01)', async () => {
    vi.useFakeTimers();
    const baseTime = new Date('2026-12-16T12:00:00.000Z').getTime();
    vi.setSystemTime(baseTime);

    nativeMocks.isNativePlatform.mockReturnValue(true);
    nativeMocks.getPlatform.mockReturnValue('android');

    let notifCallback: ((notif: { id: number; extra?: Record<string, unknown> }) => void) | null =
      null;
    let appStateCallback: ((state: { isActive: boolean }) => void) | null = null;

    nativeMocks.addLocalNotifListener.mockImplementation(
      async (_event: string, cb: (notif: { id: number; extra?: Record<string, unknown> }) => void) => {
        notifCallback = cb;
        return { remove: vi.fn(async () => undefined) };
      },
    );
    nativeMocks.addAppListener.mockImplementation(
      async (_event: string, cb: (state: { isActive: boolean }) => void) => {
        appStateCallback = cb;
        return { remove: vi.fn(async () => undefined) };
      },
    );

    renderWithProviders(<AndroidTimerPilotScreen />);

    fireEvent.click(screen.getByRole('button', { name: '90s' }));
    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: 'Старт' }));
      await Promise.resolve();
    });

    expect(nativeMocks.schedule).toHaveBeenCalledTimes(1);
    const scheduledExtra = (
      nativeMocks.schedule.mock.calls[0][0] as {
        notifications: Array<{ extra?: Record<string, unknown> }>;
      }
    ).notifications[0].extra;

    // App goes to background.
    act(() => {
      appStateCallback?.({ isActive: false });
    });

    // At exact 90s deadline, system notification arrives (0 ms drift).
    vi.setSystemTime(baseTime + 90_000);
    act(() => {
      notifCallback?.({ id: 42001, extra: scheduledExtra });
    });

    // 10s later, user unlocks phone and returns to app.
    vi.setSystemTime(baseTime + 99_750);
    await act(async () => {
      appStateCallback?.({ isActive: true });
      vi.advanceTimersByTime(250);
      await Promise.resolve();
    });

    expect(screen.getByTestId('pilot-completed-count').textContent).toBe('1');
    expect(screen.getByTestId('pilot-max-notif-drift').textContent).toBe('0 ms');
    expect(screen.getByTestId('pilot-max-ui-delay').textContent).toBe('10000 ms');
    expect(nativeMocks.vibrate).not.toHaveBeenCalled();
  });

  it('uses native StatusBarNotification postTime when JS was suspended on lock screen', async () => {
    vi.useFakeTimers();
    const baseTime = new Date('2026-12-16T12:00:00.000Z').getTime();
    vi.setSystemTime(baseTime);

    nativeMocks.isNativePlatform.mockReturnValue(true);
    nativeMocks.getPlatform.mockReturnValue('android');

    let appStateCallback: ((state: { isActive: boolean }) => void) | null = null;
    nativeMocks.addAppListener.mockImplementation(
      async (_event: string, cb: (state: { isActive: boolean }) => void) => {
        appStateCallback = cb;
        return { remove: vi.fn(async () => undefined) };
      },
    );

    nativeMocks.getDeliveredNotificationPostTime.mockResolvedValue({
      found: true,
      postTimeMs: baseTime + 90_150,
    });

    renderWithProviders(<AndroidTimerPilotScreen />);
    fireEvent.click(screen.getByRole('button', { name: '90s' }));
    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: 'Старт' }));
      await Promise.resolve();
    });

    act(() => {
      appStateCallback?.({ isActive: false });
    });

    // Return 10s after deadline without localNotificationReceived firing while suspended.
    vi.setSystemTime(baseTime + 99_750);
    await act(async () => {
      appStateCallback?.({ isActive: true });
      vi.advanceTimersByTime(250);
      await Promise.resolve();
    });

    expect(screen.getByTestId('pilot-completed-count').textContent).toBe('1');
    expect(screen.getByTestId('pilot-max-notif-drift').textContent).toBe('150 ms');
    expect(screen.getByTestId('pilot-max-ui-delay').textContent).toBe('10000 ms');
    expect(nativeMocks.vibrate).not.toHaveBeenCalled();
  });

  it('shows visible error alert on schedule failure and keeps running duration immutable when preset changes', async () => {
    nativeMocks.isNativePlatform.mockReturnValue(true);
    nativeMocks.getPlatform.mockReturnValue('android');
    nativeMocks.schedule.mockRejectedValueOnce(new Error('alarm_denied'));

    renderWithProviders(<AndroidTimerPilotScreen />);

    fireEvent.click(screen.getByRole('button', { name: '30s' }));
    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: 'Старт' }));
    });

    expect(screen.getByRole('alert')).toHaveTextContent(/alarm_denied/);

    // Changing preset while running should not mutate active 30s interval.
    fireEvent.click(screen.getByRole('button', { name: '120s' }));
    expect(screen.getByText(/применится к следующему интервалу/i)).toBeInTheDocument();
  });

  it('manages start, pause, resume, cancel, persistence, and drift log in AndroidTimerPilotScreen', async () => {
    nativeMocks.isNativePlatform.mockReturnValue(true);
    nativeMocks.getPlatform.mockReturnValue('android');

    const { unmount } = renderWithProviders(<AndroidTimerPilotScreen />);

    fireEvent.click(screen.getByRole('button', { name: '30s' }));
    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: 'Старт' }));
    });

    await waitFor(() => {
      expect(nativeMocks.schedule).toHaveBeenCalledTimes(1);
    });
    expect(screen.getByTestId('pilot-log-list').textContent).toContain('START');

    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: 'Пауза' }));
    });
    await waitFor(() => {
      expect(nativeMocks.cancel).toHaveBeenCalled();
    });
    expect(screen.getByTestId('pilot-log-list').textContent).toContain('PAUSE');

    // Remount and verify persisted paused state + log survive reload.
    unmount();
    renderWithProviders(<AndroidTimerPilotScreen />);
    expect(screen.getByRole('button', { name: 'Продолжить' })).toBeInTheDocument();
    expect(screen.getByTestId('pilot-log-list').textContent).toContain('PAUSE');

    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: 'Продолжить' }));
    });
    await waitFor(() => {
      expect(nativeMocks.schedule).toHaveBeenCalledTimes(2);
    });
    expect(screen.getByTestId('pilot-log-list').textContent).toContain('RESUME');

    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: 'Отмена' }));
    });
    expect(screen.getByRole('button', { name: 'Старт' })).toBeInTheDocument();
    expect(screen.getByTestId('pilot-log-list').textContent).toContain('CANCEL');
  });

  it('renders AndroidLoginScreen when unauthenticated on native Android and Personal Hub when authenticated, keeping diagnostics hidden', async () => {
    nativeMocks.isNativePlatform.mockReturnValue(false);
    nativeMocks.getPlatform.mockReturnValue('web');

    const webView = renderWithProviders(<App />);
    expect(
      screen.getByText(/Откройте приложение через Telegram-бота/i),
    ).toBeInTheDocument();
    expect(screen.queryByText('Тест таймера отдыха')).not.toBeInTheDocument();
    webView.unmount();

    nativeMocks.isNativePlatform.mockReturnValue(true);
    nativeMocks.getPlatform.mockReturnValue('android');
    const unauthView = renderWithProviders(<App />);
    await waitFor(() => {
      expect(screen.getByText('Войти через Telegram')).toBeInTheDocument();
    });
    expect(screen.queryByText('Тест таймера отдыха')).not.toBeInTheDocument();
    unauthView.unmount();

    // When initData (or mobile session) is present, Personal Hub renders and diagnostics stay hidden in Profile.
    (window as unknown as { Telegram?: { WebApp?: { initData?: string } } }).Telegram = {
      WebApp: { initData: 'test-init-data' },
    };
    renderWithProviders(<App />);
    expect(screen.queryByText('Тест таймера отдыха')).not.toBeInTheDocument();
    expect(screen.getByRole('navigation')).toBeInTheDocument();

    fireEvent.click(screen.getByRole('button', { name: 'Профиль' }));
    const platformLabel = screen.getByText('Personal Hub · Android');
    for (let i = 0; i < 5; i += 1) {
      fireEvent.click(platformLabel);
    }
    expect(await screen.findByText('Тест таймера отдыха')).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Назад' }));
    expect(screen.queryByText('Тест таймера отдыха')).not.toBeInTheDocument();
    delete (window as unknown as { Telegram?: unknown }).Telegram;
  });
});
