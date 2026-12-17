import { useCallback, useEffect, useRef, useState } from 'react';
import {
  AlarmClock,
  ArrowLeft,
  Bell,
  BellRing,
  CheckCircle2,
  Copy,
  Globe,
  Pause,
  Play,
  RotateCcw,
  ShieldAlert,
  Square,
  Trash2,
  Volume2,
} from 'lucide-react';
import { LANGUAGE_LABELS, SUPPORTED_LANGUAGES } from '../i18n';
import { useI18n } from '../i18n-provider';
import {
  cancelRestTimerNotification,
  checkTimerNotificationCapabilities,
  getDeliveredNotificationPostTime,
  openExactAlarmSettings,
  requestTimerPermissions,
  scheduleRestTimerNotification,
  subscribeTimerNotificationEvents,
  triggerForegroundCompletionFeedback,
  type TimerNotificationCapabilities,
} from './timerNotification';
import './pilot.css';

const PILOT_TIMER_STORAGE_KEY = 'pilot_rest_timer_v1';
const PILOT_LOG_STORAGE_KEY = 'pilot_rest_timer_log_v1';
const PILOT_INTERVALS_STORAGE_KEY = 'pilot_rest_timer_intervals_v1';
const PRESET_SECONDS = [15, 30, 60, 90, 120, 180] as const;
const MAX_LOG_ENTRIES = 300;
const MAX_INTERVAL_RECORDS = 200;

type PilotTimerStatus = 'idle' | 'running' | 'paused' | 'completed';

const STATUS_LABELS: Record<PilotTimerStatus, string> = {
  idle: 'ожидает',
  running: 'идёт',
  paused: 'пауза',
  completed: 'завершён',
};

interface PilotTimerState {
  status: PilotTimerStatus;
  intervalId: string | null;
  durationSeconds: number;
  deadlineAt: number | null;
  remainingMs: number | null;
  intervalIndex: number;
  scheduledAt: number | null;
}

export interface PilotIntervalRecord {
  intervalId: string;
  intervalIndex: number;
  durationSeconds: number;
  startedAt: number;
  deadlineAt: number;
  status: 'running' | 'paused' | 'completed' | 'cancelled';
  notificationReceivedAt: number | null;
  notificationDriftMs: number | null;
  uiRecoveredAt: number | null;
  uiRecoveryDelayMs: number | null;
  foregroundFeedbackTriggered: boolean;
}

interface PilotLogEntry {
  id: number;
  atMs: number;
  event: string;
  detail: string;
  driftMs: number | null;
}

function clampSeconds(raw: number): number {
  if (!Number.isFinite(raw)) return 60;
  return Math.max(5, Math.min(3600, Math.round(raw)));
}

function formatCountdown(totalMs: number): string {
  const secs = Math.max(0, Math.ceil(totalMs / 1000));
  const mins = Math.floor(secs / 60);
  const rem = secs % 60;
  return `${String(mins).padStart(2, '0')}:${String(rem).padStart(2, '0')}`;
}

function formatTimeOfDay(ms: number): string {
  const d = new Date(ms);
  return `${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}:${String(d.getSeconds()).padStart(2, '0')}`;
}

function loadPilotTimerState(): PilotTimerState {
  const fallback: PilotTimerState = {
    status: 'idle',
    intervalId: null,
    durationSeconds: 90,
    deadlineAt: null,
    remainingMs: null,
    intervalIndex: 0,
    scheduledAt: null,
  };
  try {
    const raw = window.localStorage.getItem(PILOT_TIMER_STORAGE_KEY);
    if (!raw) return fallback;
    const parsed = JSON.parse(raw) as Partial<PilotTimerState>;
    const status: PilotTimerStatus =
      parsed.status === 'running' ||
      parsed.status === 'paused' ||
      parsed.status === 'completed' ||
      parsed.status === 'idle'
        ? parsed.status
        : 'idle';
    const durationSeconds = clampSeconds(parsed.durationSeconds ?? 90);
    const intervalId = typeof parsed.intervalId === 'string' ? parsed.intervalId : null;
    const deadlineAt = typeof parsed.deadlineAt === 'number' ? parsed.deadlineAt : null;
    const remainingMs = typeof parsed.remainingMs === 'number' ? parsed.remainingMs : null;
    const intervalIndex = typeof parsed.intervalIndex === 'number' ? parsed.intervalIndex : 0;
    const scheduledAt = typeof parsed.scheduledAt === 'number' ? parsed.scheduledAt : null;
    return { status, intervalId, durationSeconds, deadlineAt, remainingMs, intervalIndex, scheduledAt };
  } catch {
    return fallback;
  }
}

function savePilotTimerState(state: PilotTimerState): void {
  try {
    window.localStorage.setItem(PILOT_TIMER_STORAGE_KEY, JSON.stringify(state));
  } catch {
    // Ignore storage quota errors in pilot mode.
  }
}

function loadPilotLog(): PilotLogEntry[] {
  try {
    const raw = window.localStorage.getItem(PILOT_LOG_STORAGE_KEY);
    if (!raw) return [];
    const parsed = JSON.parse(raw);
    return Array.isArray(parsed) ? (parsed as PilotLogEntry[]) : [];
  } catch {
    return [];
  }
}

function savePilotLog(entries: PilotLogEntry[]): void {
  try {
    window.localStorage.setItem(
      PILOT_LOG_STORAGE_KEY,
      JSON.stringify(entries.slice(0, MAX_LOG_ENTRIES)),
    );
  } catch {
    // Ignore storage quota errors in pilot mode.
  }
}

function loadPilotIntervals(): PilotIntervalRecord[] {
  try {
    const raw = window.localStorage.getItem(PILOT_INTERVALS_STORAGE_KEY);
    if (!raw) return [];
    const parsed = JSON.parse(raw);
    return Array.isArray(parsed) ? (parsed as PilotIntervalRecord[]) : [];
  } catch {
    return [];
  }
}

function savePilotIntervals(records: PilotIntervalRecord[]): void {
  try {
    window.localStorage.setItem(
      PILOT_INTERVALS_STORAGE_KEY,
      JSON.stringify(records.slice(0, MAX_INTERVAL_RECORDS)),
    );
  } catch {
    // Ignore storage quota errors in pilot mode.
  }
}

export interface AndroidTimerPilotScreenProps {
  onClose?: () => void;
}

export default function AndroidTimerPilotScreen({ onClose }: AndroidTimerPilotScreenProps = {}) {
  const { language, setLanguage, t } = useI18n();
  const [timer, setTimer] = useState<PilotTimerState>(() => loadPilotTimerState());
  const [selectedDurationSeconds, setSelectedDurationSeconds] = useState<number>(
    () => loadPilotTimerState().durationSeconds,
  );
  const [nowMs, setNowMs] = useState<number>(() => Date.now());
  const [customInput, setCustomInput] = useState<string>(() =>
    String(loadPilotTimerState().durationSeconds),
  );
  const [capabilities, setCapabilities] = useState<TimerNotificationCapabilities>({
    isNativeAndroid: true,
    notifications: 'unknown',
    exactAlarm: 'unknown',
  });
  const [scheduleError, setScheduleError] = useState<string | null>(null);
  const [log, setLog] = useState<PilotLogEntry[]>(() => loadPilotLog());
  const [intervals, setIntervals] = useState<PilotIntervalRecord[]>(() => loadPilotIntervals());
  const [copyNotice, setCopyNotice] = useState<string>('');
  const nextLogIdRef = useRef<number>(Date.now());
  const timerRef = useRef<PilotTimerState>(timer);
  timerRef.current = timer;
  const intervalsRef = useRef<PilotIntervalRecord[]>(intervals);
  intervalsRef.current = intervals;
  const isAppActiveRef = useRef<boolean>(
    typeof document === 'undefined' ? true : document.visibilityState === 'visible',
  );

  const appendLog = useCallback((event: string, detail: string, driftMs: number | null = null) => {
    const entry: PilotLogEntry = {
      id: ++nextLogIdRef.current,
      atMs: Date.now(),
      event,
      detail,
      driftMs,
    };
    setLog((prev) => {
      const next = [entry, ...prev].slice(0, MAX_LOG_ENTRIES);
      savePilotLog(next);
      return next;
    });
  }, []);

  const updateIntervalRecord = useCallback(
    (intervalId: string, updater: (record: PilotIntervalRecord) => PilotIntervalRecord) => {
      setIntervals((prev) => {
        const next = prev.map((rec) => (rec.intervalId === intervalId ? updater(rec) : rec));
        intervalsRef.current = next;
        savePilotIntervals(next);
        return next;
      });
    },
    [],
  );

  const refreshCapabilities = useCallback(async () => {
    const caps = await checkTimerNotificationCapabilities();
    setCapabilities(caps);
  }, []);

  useEffect(() => {
    void refreshCapabilities();
  }, [refreshCapabilities]);

  useEffect(() => {
    savePilotTimerState(timer);
  }, [timer]);

  useEffect(() => {
    const unsubscribe = subscribeTimerNotificationEvents({
      onNotificationReceived: ({ id, extra }) => {
        const receivedAt = Date.now();
        const extraIntervalId =
          typeof extra?.intervalId === 'string' ? extra.intervalId : null;
        const active = timerRef.current;
        const targetId = extraIntervalId ?? active.intervalId;
        const record = targetId
          ? intervalsRef.current.find((item) => item.intervalId === targetId)
          : undefined;

        const targetDeadline =
          record?.deadlineAt ??
          (typeof extra?.deadlineAt === 'number' ? extra.deadlineAt : active.deadlineAt);
        const driftMs = targetDeadline !== null ? receivedAt - targetDeadline : null;

        if (targetId && record && record.notificationReceivedAt === null) {
          updateIntervalRecord(targetId, (rec) => ({
            ...rec,
            notificationReceivedAt: receivedAt,
            notificationDriftMs: driftMs,
            foregroundFeedbackTriggered: true,
          }));
        }

        appendLog('NOTIF_RECEIVED', `id=${id}${targetId ? ` ${targetId}` : ''}`, driftMs);
      },
      onAppStateChange: (isActive) => {
        isAppActiveRef.current = isActive;
        appendLog(isActive ? 'APP_FOREGROUND' : 'APP_BACKGROUND', isActive ? 'active' : 'background');
        if (isActive) {
          setNowMs(Date.now());
          void refreshCapabilities();
        }
      },
    });
    return unsubscribe;
  }, [appendLog, refreshCapabilities, updateIntervalRecord]);

  // Wall-clock tick & completion check.
  useEffect(() => {
    if (timer.status !== 'running' || timer.deadlineAt === null) {
      return;
    }

    const syncClock = () => {
      const now = Date.now();
      setNowMs(now);
      const current = timerRef.current;
      if (current.status === 'running' && current.deadlineAt !== null && now >= current.deadlineAt) {
        const uiRecoveryDelayMs = now - current.deadlineAt;
        const currentId = current.intervalId;
        const record = currentId
          ? intervalsRef.current.find((item) => item.intervalId === currentId)
          : undefined;

        const completed: PilotTimerState = {
          ...current,
          status: 'completed',
          deadlineAt: null,
          remainingMs: 0,
        };
        timerRef.current = completed;
        setTimer(completed);

        const shouldPlayForegroundFeedback =
          !record?.notificationReceivedAt &&
          !record?.foregroundFeedbackTriggered &&
          isAppActiveRef.current &&
          uiRecoveryDelayMs <= 2000;

        if (currentId) {
          updateIntervalRecord(currentId, (rec) => ({
            ...rec,
            status: 'completed',
            uiRecoveredAt: now,
            uiRecoveryDelayMs,
            foregroundFeedbackTriggered:
              rec.foregroundFeedbackTriggered || shouldPlayForegroundFeedback,
          }));
        }

        appendLog(
          'TIMER_DONE',
          `#${current.intervalIndex} (${current.durationSeconds}s)`,
          uiRecoveryDelayMs,
        );

        if (shouldPlayForegroundFeedback) {
          void triggerForegroundCompletionFeedback();
        }

        if (currentId) {
          const expectedDeadline = current.deadlineAt;
          void getDeliveredNotificationPostTime().then((diag) => {
            if (diag.found && diag.postTimeMs !== null) {
              const nativeDriftMs = diag.postTimeMs - expectedDeadline;
              updateIntervalRecord(currentId, (rec) => ({
                ...rec,
                notificationReceivedAt: diag.postTimeMs,
                notificationDriftMs: nativeDriftMs,
                foregroundFeedbackTriggered: true,
              }));
              appendLog('NATIVE_POST_TIME', currentId, nativeDriftMs);
            }
          });
        }
      }
    };

    syncClock();
    const intervalId = window.setInterval(syncClock, 250);
    const onVisibility = () => {
      if (document.visibilityState === 'visible') {
        isAppActiveRef.current = true;
        syncClock();
      } else {
        isAppActiveRef.current = false;
      }
    };
    document.addEventListener('visibilitychange', onVisibility);
    return () => {
      window.clearInterval(intervalId);
      document.removeEventListener('visibilitychange', onVisibility);
    };
  }, [appendLog, timer.deadlineAt, timer.status, updateIntervalRecord]);

  const startTimer = useCallback(
    async (secondsOverride?: number) => {
      const duration = clampSeconds(secondsOverride ?? selectedDurationSeconds);
      const now = Date.now();
      const deadlineAt = now + duration * 1000;
      const nextIndex = timerRef.current.intervalIndex + 1;
      const intervalId = `int-${now}-${nextIndex}`;

      const nextState: PilotTimerState = {
        status: 'running',
        intervalId,
        durationSeconds: duration,
        deadlineAt,
        remainingMs: null,
        intervalIndex: nextIndex,
        scheduledAt: deadlineAt,
      };
      const newRecord: PilotIntervalRecord = {
        intervalId,
        intervalIndex: nextIndex,
        durationSeconds: duration,
        startedAt: now,
        deadlineAt,
        status: 'running',
        notificationReceivedAt: null,
        notificationDriftMs: null,
        uiRecoveredAt: null,
        uiRecoveryDelayMs: null,
        foregroundFeedbackTriggered: false,
      };

      setScheduleError(null);
      setNowMs(now);
      timerRef.current = nextState;
      setTimer(nextState);
      setSelectedDurationSeconds(duration);
      setCustomInput(String(duration));
      setIntervals((prev) => {
        const next = [newRecord, ...prev].slice(0, MAX_INTERVAL_RECORDS);
        intervalsRef.current = next;
        savePilotIntervals(next);
        return next;
      });
      appendLog('START', `#${nextIndex} ${duration}s -> ${formatTimeOfDay(deadlineAt)}`);

      const res = await scheduleRestTimerNotification({
        deadlineAt,
        title: t('Отдых завершён'),
        body: t('Подход #{num} — пора возвращаться к штанге', { num: nextIndex }),
        extra: { intervalId, intervalIndex: nextIndex, deadlineAt },
      });
      if (!res.ok && !res.cancelled) {
        const errMsg = res.error ?? 'schedule_failed';
        setScheduleError(t('Не удалось запланировать уведомление: {error}', { error: errMsg }));
        appendLog('NOTIF_ERR', errMsg);
      }
    },
    [appendLog, selectedDurationSeconds, t],
  );

  const pauseTimer = useCallback(async () => {
    const now = Date.now();
    const current = timerRef.current;
    if (current.status !== 'running' || current.deadlineAt === null) return;
    const remainingMs = Math.max(0, current.deadlineAt - now);
    const nextState: PilotTimerState = {
      ...current,
      status: remainingMs <= 0 ? 'completed' : 'paused',
      deadlineAt: null,
      remainingMs,
      scheduledAt: null,
    };
    timerRef.current = nextState;
    setTimer(nextState);
    if (current.intervalId) {
      updateIntervalRecord(current.intervalId, (rec) => ({
        ...rec,
        status: remainingMs <= 0 ? 'completed' : 'paused',
      }));
    }
    appendLog('PAUSE', `${Math.ceil(remainingMs / 1000)}s`);
    await cancelRestTimerNotification();
  }, [appendLog, updateIntervalRecord]);

  const resumeTimer = useCallback(async () => {
    const current = timerRef.current;
    if (current.status !== 'paused' || current.remainingMs === null) return;
    const now = Date.now();
    const deadlineAt = now + Math.max(1000, current.remainingMs);
    const nextState: PilotTimerState = {
      ...current,
      status: 'running',
      deadlineAt,
      remainingMs: null,
      scheduledAt: deadlineAt,
    };
    setScheduleError(null);
    setNowMs(now);
    timerRef.current = nextState;
    setTimer(nextState);
    if (current.intervalId) {
      updateIntervalRecord(current.intervalId, (rec) => ({
        ...rec,
        deadlineAt,
        status: 'running',
      }));
    }
    appendLog('RESUME', `-> ${formatTimeOfDay(deadlineAt)}`);
    const res = await scheduleRestTimerNotification({
      deadlineAt,
      title: t('Отдых завершён'),
      body: t('Подход #{num} — пора возвращаться к штанге', { num: current.intervalIndex }),
      extra: {
        intervalId: current.intervalId,
        intervalIndex: current.intervalIndex,
        deadlineAt,
      },
    });
    if (!res.ok && !res.cancelled) {
      const errMsg = res.error ?? 'schedule_failed';
      setScheduleError(t('Не удалось запланировать уведомление: {error}', { error: errMsg }));
      appendLog('NOTIF_ERR', errMsg);
    }
  }, [appendLog, t, updateIntervalRecord]);

  const cancelTimer = useCallback(async () => {
    const current = timerRef.current;
    const nextState: PilotTimerState = {
      ...current,
      status: 'idle',
      intervalId: null,
      deadlineAt: null,
      remainingMs: null,
      scheduledAt: null,
    };
    setScheduleError(null);
    timerRef.current = nextState;
    setTimer(nextState);
    if (current.intervalId) {
      updateIntervalRecord(current.intervalId, (rec) => ({
        ...rec,
        status: 'cancelled',
      }));
    }
    appendLog('CANCEL', `#${current.intervalIndex}`);
    await cancelRestTimerNotification();
  }, [appendLog, updateIntervalRecord]);

  const isIntervalActive = timer.status === 'running' || timer.status === 'paused';

  const remainingMs =
    timer.status === 'running' && timer.deadlineAt !== null
      ? Math.max(0, timer.deadlineAt - nowMs)
      : timer.status === 'paused' && timer.remainingMs !== null
        ? Math.max(0, timer.remainingMs)
        : timer.status === 'completed'
          ? 0
          : selectedDurationSeconds * 1000;

  const completedIntervals = intervals.filter((rec) => rec.status === 'completed');
  const maxNotifDriftMs = completedIntervals.reduce<number | null>((acc, rec) => {
    if (rec.notificationDriftMs === null) return acc;
    const abs = Math.abs(rec.notificationDriftMs);
    return acc === null ? abs : Math.max(acc, abs);
  }, null);
  const maxUiDelayMs = completedIntervals.reduce<number | null>((acc, rec) => {
    if (rec.uiRecoveryDelayMs === null) return acc;
    const abs = Math.abs(rec.uiRecoveryDelayMs);
    return acc === null ? abs : Math.max(acc, abs);
  }, null);

  function cycleLanguage() {
    const idx = SUPPORTED_LANGUAGES.indexOf(language);
    const next = SUPPORTED_LANGUAGES[(idx + 1) % SUPPORTED_LANGUAGES.length];
    setLanguage(next);
  }

  async function copyLogs() {
    const intervalSummary = intervals
      .map(
        (rec) =>
          `${rec.intervalId} [${rec.status}] dur=${rec.durationSeconds}s notifDrift=${rec.notificationDriftMs ?? 'n/a'}ms uiDelay=${rec.uiRecoveryDelayMs ?? 'n/a'}ms`,
      )
      .join('\n');
    const eventLines = log
      .map(
        (item) =>
          `${formatTimeOfDay(item.atMs)} [${item.event}] ${item.detail}${item.driftMs !== null ? ` drift=${item.driftMs}ms` : ''}`,
      )
      .join('\n');
    const text = `=== INTERVALS (${completedIntervals.length} completed) ===\n${intervalSummary || 'none'}\n\n=== EVENTS ===\n${eventLines || 'empty'}`;
    try {
      await navigator.clipboard.writeText(text);
      setCopyNotice(t('Лог скопирован'));
      window.setTimeout(() => setCopyNotice(''), 2000);
    } catch {
      setCopyNotice(t('Не удалось скопировать'));
    }
  }

  const notifGranted = capabilities.notifications === 'granted';
  const exactGranted = capabilities.exactAlarm === 'granted';

  return (
    <main className="pilot-shell">
      <header className="pilot-header">
        <div className="pilot-title-wrap">
          {onClose && (
            <button type="button" className="secondary-button compact" onClick={onClose}>
              <ArrowLeft size={14} />
              <span>{t('Назад')}</span>
            </button>
          )}
          <span className="pilot-badge">
            <AlarmClock size={14} />
            {t('Диагностика таймера')}
          </span>
          <h1>{t('Тест таймера отдыха')}</h1>
        </div>
        <button
          type="button"
          className="lang-toggle"
          onClick={cycleLanguage}
          aria-label={t('Язык: {lang}', { lang: LANGUAGE_LABELS[language] })}
        >
          <Globe size={15} />
          <span>{language.toUpperCase()}</span>
        </button>
      </header>

      <section className="pilot-card" aria-label={t('Системные разрешения')}>
        <div className="pilot-card-head">
          <h2>{t('Готовность Android')}</h2>
          <button
            type="button"
            className="secondary-button compact"
            onClick={() => void refreshCapabilities()}
          >
            {t('Обновить')}
          </button>
        </div>

        <div className="pilot-status-list">
          <div className="pilot-status-row">
            <span>{t('Уведомления')}</span>
            <span className={`pilot-pill ${notifGranted ? 'ok' : 'warn'}`}>
              {notifGranted ? <CheckCircle2 size={13} /> : <ShieldAlert size={13} />}
              {capabilities.notifications}
            </span>
          </div>
          <div className="pilot-status-row">
            <span>{t('Точные будильники')}</span>
            <span className={`pilot-pill ${exactGranted ? 'ok' : 'warn'}`}>
              {exactGranted ? <CheckCircle2 size={13} /> : <ShieldAlert size={13} />}
              {capabilities.exactAlarm}
            </span>
          </div>
        </div>

        <div className="pilot-actions-row">
          <button
            type="button"
            className="secondary-button compact"
            onClick={() => void requestTimerPermissions().then(setCapabilities)}
          >
            <Bell size={14} />
            <span>{t('Разрешить уведомления')}</span>
          </button>
          <button
            type="button"
            className="secondary-button compact"
            onClick={() => void openExactAlarmSettings().then(setCapabilities)}
          >
            <BellRing size={14} />
            <span>{t('Точные будильники')}</span>
          </button>
        </div>
      </section>

      <section className="pilot-card" aria-label={t('Таймер отдыха')}>
        <div className="pilot-card-head">
          <h2>{t('Интервал отдыха')}</h2>
          <span className="pilot-pill ok">{t(STATUS_LABELS[timer.status])}</span>
        </div>

        {scheduleError && (
          <div className="pilot-alert" role="alert">
            {scheduleError}
          </div>
        )}

        <div className="pilot-presets">
          {PRESET_SECONDS.map((sec) => (
            <button
              key={sec}
              type="button"
              className={`pilot-preset-btn ${selectedDurationSeconds === sec ? 'active' : ''}`}
              onClick={() => {
                setCustomInput(String(sec));
                setSelectedDurationSeconds(sec);
                if (!isIntervalActive) {
                  setTimer((prev) => ({ ...prev, durationSeconds: sec }));
                }
              }}
            >
              {sec}s
            </button>
          ))}
        </div>

        <div className="pilot-custom-row">
          <label htmlFor="pilot-custom-sec">{t('Своё (сек):')}</label>
          <input
            id="pilot-custom-sec"
            type="number"
            min={5}
            max={3600}
            value={customInput}
            onChange={(e) => {
              setCustomInput(e.target.value);
              const parsed = Number(e.target.value);
              if (Number.isFinite(parsed) && parsed >= 5) {
                const clamped = clampSeconds(parsed);
                setSelectedDurationSeconds(clamped);
                if (!isIntervalActive) {
                  setTimer((prev) => ({ ...prev, durationSeconds: clamped }));
                }
              }
            }}
          />
          <button
            type="button"
            className="secondary-button compact"
            onClick={() => void triggerForegroundCompletionFeedback()}
          >
            <Volume2 size={14} />
            <span>{t('Тест сигнала')}</span>
          </button>
        </div>

        {isIntervalActive && selectedDurationSeconds !== timer.durationSeconds && (
          <span className="pilot-hint">
            {t('Новая длительность ({sec} сек) применится к следующему интервалу.', {
              sec: selectedDurationSeconds,
            })}
          </span>
        )}

        <div className="pilot-clock">
          <div className="pilot-clock-time" data-testid="pilot-countdown">
            {formatCountdown(remainingMs)}
          </div>
          <div className="pilot-clock-meta">
            {timer.status === 'running' && timer.deadlineAt
              ? t('Сигнал запланирован на {time}', { time: formatTimeOfDay(timer.deadlineAt) })
              : timer.status === 'completed'
                ? t('Отдых завершён — можно начинать следующий подход')
                : t('Длительность: {sec} сек', {
                    sec: isIntervalActive ? timer.durationSeconds : selectedDurationSeconds,
                  })}
          </div>
        </div>

        <div className="pilot-controls">
          {timer.status === 'running' ? (
            <button type="button" className="secondary-button" onClick={() => void pauseTimer()}>
              <Pause size={16} />
              <span>{t('Пауза')}</span>
            </button>
          ) : timer.status === 'paused' ? (
            <button type="button" className="primary-button" onClick={() => void resumeTimer()}>
              <Play size={16} />
              <span>{t('Продолжить')}</span>
            </button>
          ) : (
            <button type="button" className="primary-button" onClick={() => void startTimer()}>
              <Play size={16} />
              <span>{t('Старт')}</span>
            </button>
          )}

          {isIntervalActive ? (
            <button type="button" className="secondary-button" onClick={() => void cancelTimer()}>
              <Square size={16} />
              <span>{t('Отмена')}</span>
            </button>
          ) : (
            <button
              type="button"
              className="secondary-button"
              onClick={() => void startTimer(clampSeconds(Number(customInput)))}
            >
              <RotateCcw size={16} />
              <span>{t('Новый подход')}</span>
            </button>
          )}
        </div>
      </section>

      <section className="pilot-card" aria-label={t('Чек-лист проверки на телефоне')}>
        <div className="pilot-card-head">
          <h2>{t('Что проверить на телефоне')}</h2>
        </div>
        <ul className="pilot-checklist">
          <li>{t('Заблокируйте экран сразу после старта 30–90 с и сверьте сигнал по часам.')}</li>
          <li>{t('Переключитесь в Telegram или YouTube и дождитесь уведомления поверх экрана.')}</li>
          <li>{t('Включите режим энергосбережения и прогоните 3–5 интервалов подряд.')}</li>
        </ul>
      </section>

      <section className="pilot-card" aria-label={t('Журнал точности')}>
        <div className="pilot-card-head">
          <h2>{t('Журнал событий')}</h2>
          <div className="pilot-actions-row">
            <button type="button" className="secondary-button compact" onClick={() => void copyLogs()}>
              <Copy size={13} />
              <span>{copyNotice || t('Копировать')}</span>
            </button>
            <button
              type="button"
              className="secondary-button compact"
              onClick={() => {
                setLog([]);
                setIntervals([]);
                intervalsRef.current = [];
                savePilotLog([]);
                savePilotIntervals([]);
              }}
            >
              <Trash2 size={13} />
              <span>{t('Очистить')}</span>
            </button>
          </div>
        </div>

        <div className="pilot-log-summary" data-testid="pilot-log-summary">
          <span>
            {t('Завершений')}: <b data-testid="pilot-completed-count">{completedIntervals.length}</b>
          </span>
          <span>
            {t('Макс. дрейф уведомления')}:{' '}
            <b data-testid="pilot-max-notif-drift">
              {maxNotifDriftMs !== null ? `${maxNotifDriftMs} ms` : '—'}
            </b>
          </span>
          <span>
            {t('Макс. задержка UI')}:{' '}
            <b data-testid="pilot-max-ui-delay">
              {maxUiDelayMs !== null ? `${maxUiDelayMs} ms` : '—'}
            </b>
          </span>
        </div>

        <div className="pilot-log-list" data-testid="pilot-log-list">
          {log.length === 0 ? (
            <span className="pilot-clock-meta">{t('Запустите таймер, чтобы записать события.')}</span>
          ) : (
            log.map((entry) => (
              <div className="pilot-log-item" key={entry.id}>
                <span>
                  {formatTimeOfDay(entry.atMs)} · {entry.event} ({entry.detail})
                </span>
                {entry.driftMs !== null && (
                  <b>{entry.driftMs >= 0 ? `+${entry.driftMs}` : entry.driftMs}ms</b>
                )}
              </div>
            ))
          )}
        </div>
      </section>
    </main>
  );
}
