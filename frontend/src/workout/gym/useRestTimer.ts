import { useCallback, useEffect, useRef, useState } from 'react';
import type { SessionDetail, SessionSet } from '../types';
import { getDefaultStorage, type StorageLike } from './autosaveQueue';
import {
  clampRestSeconds,
  createIdleRestTimerState,
  loadRestTimerAlertSettings,
  loadRestTimerSettings,
  loadRestTimerState,
  saveRestTimerAlertSettings,
  saveRestTimerSettings,
  saveRestTimerState,
  type PersistedRestTimerState,
  type RestTimerStatus,
} from './restTimerPersistence';
import {
  cancelRestTimerNotification,
  checkTimerNotificationCapabilities,
  isNativeAndroid,
  openExactAlarmSettings,
  requestTimerPermissions,
  scheduleRestTimerNotification,
  triggerForegroundCompletionFeedback,
  type TimerNotificationCapabilities,
} from '../../native/timerNotification';

export interface UseRestTimerOptions {
  session: SessionDetail;
  blockedSetIds?: number[];
  isReady?: boolean;
  notificationTitle?: string;
  notificationBody?: string;
  storage?: StorageLike | null;
}

export interface RestTimerViewState {
  status: RestTimerStatus;
  remainingSeconds: number;
  remainingMs: number;
  durationSeconds: number;
  defaultRestSeconds: number;
  soundEnabled: boolean;
  vibrationEnabled: boolean;
  nativeCapabilities: TimerNotificationCapabilities | null;
  setId: number | null;
  setNumber: number | null;
  exerciseName: string | null;
  storageError: string | null;
}

function buildCompletionKey(setItem: SessionSet): string {
  return String(setItem.id);
}

function isSetKeyMatch(key: string, setId: number): boolean {
  return key === String(setId) || key.startsWith(`${setId}:`);
}

function parseSetIdFromKey(key: string): number | null {
  const head = key.split(':')[0];
  const parsed = Number(head);
  return Number.isInteger(parsed) && parsed > 0 ? parsed : null;
}

function buildCompletedMap(
  session: SessionDetail,
  blockedSetIds: ReadonlySet<number>,
): Map<number, boolean> {
  const map = new Map<number, boolean>();
  for (const exercise of session.exercises) {
    for (const setItem of exercise.sets) {
      map.set(setItem.id, setItem.completed && !blockedSetIds.has(setItem.id));
    }
  }
  return map;
}

function reconcileLoadedState(
  loaded: PersistedRestTimerState,
  session: SessionDetail,
  blockedSetIds: ReadonlySet<number>,
  now: number,
): PersistedRestTimerState {
  const normalized = normalizeLoadedState(loaded, now);
  const completedMap = buildCompletedMap(session, blockedSetIds);
  const prunedKeys = normalized.triggeredSetKeys.filter((key) => {
    const id = parseSetIdFromKey(key);
    return id !== null && completedMap.get(id) === true;
  });
  const keysChanged = prunedKeys.length !== normalized.triggeredSetKeys.length;

  if (
    normalized.setId !== null &&
    completedMap.get(normalized.setId) !== true &&
    (normalized.status === 'running' || normalized.status === 'paused')
  ) {
    return {
      ...createIdleRestTimerState(normalized.sessionId),
      triggeredSetKeys: prunedKeys,
      updatedAt: now,
    };
  }

  if (keysChanged) {
    return {
      ...normalized,
      triggeredSetKeys: prunedKeys,
      updatedAt: now,
    };
  }
  return normalized;
}

function normalizeLoadedState(
  loaded: PersistedRestTimerState,
  now: number,
): PersistedRestTimerState {
  if (loaded.status === 'running' && loaded.deadlineAt !== null) {
    const remaining = Math.max(0, loaded.deadlineAt - now);
    if (remaining <= 0) {
      return {
        ...loaded,
        status: 'completed',
        deadlineAt: null,
        remainingMs: 0,
        updatedAt: now,
      };
    }
  }
  return loaded;
}

export function resolveRestDurationSeconds(
  setRestSeconds: number | null | undefined,
  defaultRestSeconds: number,
): number {
  if (
    typeof setRestSeconds === 'number' &&
    Number.isFinite(setRestSeconds) &&
    setRestSeconds >= 0
  ) {
    return clampRestSeconds(setRestSeconds);
  }
  return clampRestSeconds(defaultRestSeconds);
}

export function formatRestCountdown(totalSeconds: number): string {
  const safe = Math.max(0, Math.floor(totalSeconds));
  const mins = Math.floor(safe / 60);
  const secs = safe % 60;
  return `${mins}:${secs < 10 ? '0' : ''}${secs}`;
}

export function useRestTimer({
  session,
  blockedSetIds = [],
  isReady = true,
  notificationTitle = 'Rest complete',
  notificationBody = 'Ready for the next set',
  storage = getDefaultStorage(),
}: UseRestTimerOptions) {
  const blockedSet = new Set(blockedSetIds);
  const [initialLoad] = useState(() => {
    const settings = loadRestTimerSettings(storage);
    const alerts = loadRestTimerAlertSettings(storage);
    const state = loadRestTimerState(session.id, storage);
    return { settings, alerts, state };
  });
  const [defaultRestSeconds, setDefaultRestSeconds] = useState<number>(initialLoad.settings.value);
  const [soundEnabled, setSoundEnabledState] = useState<boolean>(initialLoad.alerts.soundEnabled);
  const [vibrationEnabled, setVibrationEnabledState] = useState<boolean>(
    initialLoad.alerts.vibrationEnabled,
  );
  const [nativeCapabilities, setNativeCapabilities] =
    useState<TimerNotificationCapabilities | null>(null);
  const [storageError, setStorageError] = useState<string | null>(
    initialLoad.settings.error ?? initialLoad.state.error,
  );
  const [timerState, setTimerState] = useState<PersistedRestTimerState>(() =>
    normalizeLoadedState(initialLoad.state.value, Date.now()),
  );
  const [nowMs, setNowMs] = useState<number>(() => Date.now());

  const sessionIdRef = useRef<number>(session.id);
  const reconciledSessionIdRef = useRef<number | null>(null);
  const prevCompletedRef = useRef<Map<number, boolean>>(buildCompletedMap(session, blockedSet));

  const persistState = useCallback(
    (next: PersistedRestTimerState) => {
      const res = saveRestTimerState(next, storage);
      setStorageError(res.ok ? null : res.error);
    },
    [storage],
  );

  // Re-initialize when switching active sessions (A -> B).
  useEffect(() => {
    if (sessionIdRef.current !== session.id) {
      sessionIdRef.current = session.id;
      reconciledSessionIdRef.current = null;
      const currentBlocked = new Set(blockedSetIds);
      prevCompletedRef.current = buildCompletedMap(session, currentBlocked);
      const res = loadRestTimerState(session.id, storage);
      const normalized = normalizeLoadedState(res.value, Date.now());
      setTimerState(normalized);
      setStorageError(res.error);
      setNowMs(Date.now());
      if (normalized.status !== res.value.status) {
        persistState(normalized);
      }
    }
  }, [blockedSetIds, persistState, session, storage]);

  // Reconcile persisted timer once drafts are hydrated, and detect live completion transitions.
  useEffect(() => {
    if (sessionIdRef.current !== session.id) return;

    const currentBlocked = new Set(blockedSetIds);
    if (isReady && reconciledSessionIdRef.current !== session.id) {
      reconciledSessionIdRef.current = session.id;
      prevCompletedRef.current = buildCompletedMap(session, currentBlocked);
      setTimerState((current) => {
        if (current.sessionId !== session.id) return current;
        const reconciled = reconcileLoadedState(current, session, currentBlocked, Date.now());
        if (
          reconciled.status !== current.status ||
          reconciled.triggeredSetKeys.length !== current.triggeredSetKeys.length
        ) {
          persistState(reconciled);
          return reconciled;
        }
        return current;
      });
      return;
    }

    const prevMap = prevCompletedRef.current;
    const nextMap = new Map<number, boolean>();
    const newlyCompleted: Array<{ setItem: SessionSet; exerciseName: string }> = [];
    const newlyUncompletedSetIds: number[] = [];

    for (const exercise of session.exercises) {
      for (const setItem of exercise.sets) {
        const isBlocked = currentBlocked.has(setItem.id);
        const effectiveCompleted = setItem.completed && !isBlocked;
        nextMap.set(setItem.id, effectiveCompleted);
        const wasCompleted = prevMap.get(setItem.id);
        if (wasCompleted === false && effectiveCompleted === true) {
          newlyCompleted.push({ setItem, exerciseName: exercise.exercise_name });
        } else if (wasCompleted === true && effectiveCompleted === false) {
          newlyUncompletedSetIds.push(setItem.id);
        }
      }
    }
    prevCompletedRef.current = nextMap;

    if (newlyCompleted.length === 0 && newlyUncompletedSetIds.length === 0) {
      return;
    }

    setTimerState((current) => {
      if (current.sessionId !== session.id) return current;

      let nextKeys = [...current.triggeredSetKeys];
      let keysChanged = false;
      let shouldResetActiveTimer = false;

      if (newlyUncompletedSetIds.length > 0) {
        const filtered = nextKeys.filter(
          (key) => !newlyUncompletedSetIds.some((id) => isSetKeyMatch(key, id)),
        );
        if (filtered.length !== nextKeys.length) {
          nextKeys = filtered;
          keysChanged = true;
        }
        if (
          current.setId !== null &&
          newlyUncompletedSetIds.includes(current.setId) &&
          (current.status === 'running' || current.status === 'paused')
        ) {
          shouldResetActiveTimer = true;
        }
      }

      let candidate: { setItem: SessionSet; exerciseName: string; key: string } | null = null;
      for (const entry of newlyCompleted) {
        const key = buildCompletionKey(entry.setItem);
        const alreadyTriggered = nextKeys.some((existing) =>
          isSetKeyMatch(existing, entry.setItem.id),
        );
        if (!alreadyTriggered) {
          nextKeys.push(key);
          keysChanged = true;
          if (!candidate) {
            candidate = { ...entry, key };
          }
        }
      }

      if (!keysChanged && !shouldResetActiveTimer) return current;

      const now = Date.now();
      if (shouldResetActiveTimer) {
        const idle: PersistedRestTimerState = {
          ...createIdleRestTimerState(current.sessionId),
          triggeredSetKeys: nextKeys,
          updatedAt: now,
        };
        persistState(idle);
        return idle;
      }

      const isActive = current.status === 'running' || current.status === 'paused';
      if (candidate && !isActive) {
        const duration = resolveRestDurationSeconds(
          candidate.setItem.rest_seconds,
          defaultRestSeconds,
        );
        if (duration > 0) {
          const next: PersistedRestTimerState = {
            version: 1,
            sessionId: session.id,
            setId: candidate.setItem.id,
            setNumber: candidate.setItem.set_number,
            exerciseName: candidate.exerciseName,
            status: 'running',
            durationSeconds: duration,
            deadlineAt: now + duration * 1000,
            remainingMs: null,
            triggeredSetKeys: nextKeys,
            updatedAt: now,
          };
          setNowMs(now);
          persistState(next);
          return next;
        }
      }

      const updated: PersistedRestTimerState = {
        ...current,
        triggeredSetKeys: nextKeys,
        updatedAt: now,
      };
      persistState(updated);
      return updated;
    });
  }, [blockedSetIds, defaultRestSeconds, isReady, persistState, session]);

  // Display tick + background/visibility wakeup recalculation from deadlineAt.
  useEffect(() => {
    if (timerState.status !== 'running' || timerState.deadlineAt === null) {
      return;
    }

    const syncFromClock = () => {
      const now = Date.now();
      setNowMs(now);
      if (timerState.deadlineAt !== null && now >= timerState.deadlineAt) {
        setTimerState((current) => {
          if (current.status !== 'running' || current.deadlineAt === null || now < current.deadlineAt) {
            return current;
          }
          const completed: PersistedRestTimerState = {
            ...current,
            status: 'completed',
            deadlineAt: null,
            remainingMs: 0,
            updatedAt: now,
          };
          persistState(completed);
          return completed;
        });
      }
    };

    syncFromClock();
    const intervalId = window.setInterval(syncFromClock, 250);
    const onVisibilityOrFocus = () => {
      if (document.visibilityState === 'visible') {
        syncFromClock();
      }
    };
    document.addEventListener('visibilitychange', onVisibilityOrFocus);
    window.addEventListener('focus', syncFromClock);

    return () => {
      window.clearInterval(intervalId);
      document.removeEventListener('visibilitychange', onVisibilityOrFocus);
      window.removeEventListener('focus', syncFromClock);
    };
  }, [persistState, timerState.deadlineAt, timerState.status]);

  const pause = useCallback(() => {
    const now = Date.now();
    setTimerState((current) => {
      if (current.status !== 'running' || current.deadlineAt === null) return current;
      const remainingMs = Math.max(0, current.deadlineAt - now);
      if (remainingMs <= 0) {
        const completed: PersistedRestTimerState = {
          ...current,
          status: 'completed',
          deadlineAt: null,
          remainingMs: 0,
          updatedAt: now,
        };
        persistState(completed);
        return completed;
      }
      const paused: PersistedRestTimerState = {
        ...current,
        status: 'paused',
        deadlineAt: null,
        remainingMs,
        updatedAt: now,
      };
      persistState(paused);
      return paused;
    });
  }, [persistState]);

  const resume = useCallback(() => {
    const now = Date.now();
    setNowMs(now);
    setTimerState((current) => {
      if (current.status !== 'paused' || current.remainingMs === null) return current;
      if (current.remainingMs <= 0) {
        const completed: PersistedRestTimerState = {
          ...current,
          status: 'completed',
          deadlineAt: null,
          remainingMs: 0,
          updatedAt: now,
        };
        persistState(completed);
        return completed;
      }
      const resumed: PersistedRestTimerState = {
        ...current,
        status: 'running',
        deadlineAt: now + current.remainingMs,
        remainingMs: null,
        updatedAt: now,
      };
      persistState(resumed);
      return resumed;
    });
  }, [persistState]);

  const skip = useCallback(() => {
    const now = Date.now();
    setTimerState((current) => {
      const idle: PersistedRestTimerState = {
        ...createIdleRestTimerState(current.sessionId),
        triggeredSetKeys: current.triggeredSetKeys,
        updatedAt: now,
      };
      persistState(idle);
      return idle;
    });
  }, [persistState]);

  const dismissCompleted = useCallback(() => {
    const now = Date.now();
    setTimerState((current) => {
      if (current.status !== 'completed') return current;
      const idle: PersistedRestTimerState = {
        ...createIdleRestTimerState(current.sessionId),
        triggeredSetKeys: current.triggeredSetKeys,
        updatedAt: now,
      };
      persistState(idle);
      return idle;
    });
  }, [persistState]);

  const updateDefaultRestSeconds = useCallback(
    (nextSeconds: number) => {
      const clamped = clampRestSeconds(nextSeconds);
      setDefaultRestSeconds(clamped);
      const res = saveRestTimerSettings(clamped, storage);
      if (!res.ok) {
        setStorageError(res.error);
      }
    },
    [storage],
  );

  const updateAlertSettings = useCallback(
    (next: { soundEnabled?: boolean; vibrationEnabled?: boolean }) => {
      const resolvedSound = next.soundEnabled ?? soundEnabled;
      const resolvedVibration = next.vibrationEnabled ?? vibrationEnabled;
      setSoundEnabledState(resolvedSound);
      setVibrationEnabledState(resolvedVibration);
      const res = saveRestTimerAlertSettings(
        { soundEnabled: resolvedSound, vibrationEnabled: resolvedVibration },
        storage,
      );
      if (!res.ok) {
        setStorageError(res.error);
      }
    },
    [soundEnabled, storage, vibrationEnabled],
  );

  const refreshNativeCapabilities = useCallback(async () => {
    if (!isNativeAndroid()) return;
    const caps = await checkTimerNotificationCapabilities();
    setNativeCapabilities(caps);
  }, []);

  const requestNativePermissions = useCallback(async () => {
    if (!isNativeAndroid()) return;
    const caps = await requestTimerPermissions();
    setNativeCapabilities(caps);
  }, []);

  const openNativeExactAlarms = useCallback(async () => {
    if (!isNativeAndroid()) return;
    const caps = await openExactAlarmSettings();
    setNativeCapabilities(caps);
  }, []);

  useEffect(() => {
    void refreshNativeCapabilities();
    if (!isNativeAndroid()) return;
    const refresh = () => { if (document.visibilityState==='visible') void refreshNativeCapabilities() };
    document.addEventListener('visibilitychange',refresh);
    return ()=>document.removeEventListener('visibilitychange',refresh);
  }, [refreshNativeCapabilities]);

  const remainingMs =
    timerState.status === 'running' && timerState.deadlineAt !== null
      ? Math.max(0, timerState.deadlineAt - nowMs)
      : timerState.status === 'paused' && timerState.remainingMs !== null
        ? Math.max(0, timerState.remainingMs)
        : 0;
  const remainingSeconds = Math.ceil(remainingMs / 1000);

  const prevNativeStatusRef = useRef<RestTimerStatus>(timerState.status);
  const lastScheduledDeadlineRef = useRef<number | null>(null);
  const lastConfigRef = useRef('');
  const nativeScheduledRef = useRef<boolean>(false);
  const notifiedDeadlinesRef = useRef<Set<number>>(new Set());

  useEffect(() => {
    return () => {
      if (isNativeAndroid() && lastScheduledDeadlineRef.current !== null) {
        lastScheduledDeadlineRef.current = null;
        nativeScheduledRef.current = false;
        void cancelRestTimerNotification();
      }
    };
  }, []);

  useEffect(() => {
    const prevStatus = prevNativeStatusRef.current;
    prevNativeStatusRef.current = timerState.status;

    if (!isNativeAndroid()) {
      lastScheduledDeadlineRef.current = null;
      nativeScheduledRef.current = false;
      if (timerState.status === 'completed' && prevStatus === 'running') {
        const deadlineKey = timerState.updatedAt;
        if (!notifiedDeadlinesRef.current.has(deadlineKey)) {
          notifiedDeadlinesRef.current.add(deadlineKey);
          if (typeof document === 'undefined' || document.visibilityState === 'visible') {
            void triggerForegroundCompletionFeedback({ soundEnabled, vibrationEnabled });
          }
        }
      }
      return;
    }

    if (timerState.status === 'running' && timerState.deadlineAt !== null) {
      const deadline = timerState.deadlineAt;
      const config = JSON.stringify([soundEnabled,vibrationEnabled,notificationTitle,notificationBody,
        nativeCapabilities?.notifications,nativeCapabilities?.exactAlarm]);
      if (deadline > Date.now() && (lastScheduledDeadlineRef.current !== deadline || lastConfigRef.current !== config)) {
        lastConfigRef.current = config;
        lastScheduledDeadlineRef.current = deadline;
        nativeScheduledRef.current = false;
        const body = timerState.exerciseName
          ? timerState.setNumber !== null
            ? `${timerState.exerciseName} · #${timerState.setNumber}`
            : timerState.exerciseName
          : notificationBody;
        void scheduleRestTimerNotification({
          deadlineAt: deadline,
          title: notificationTitle,
          body,
          soundEnabled,
          vibrationEnabled,
          extra: {
            sessionId: timerState.sessionId,
            setId: timerState.setId,
          },
        }).then((res) => {
          if (lastScheduledDeadlineRef.current === deadline && lastConfigRef.current === config) {
            nativeScheduledRef.current = res.ok && nativeCapabilities?.notifications==='granted';
          }
        });
      }
      return;
    }

    if (timerState.status === 'paused' || timerState.status === 'idle') {
      if (lastScheduledDeadlineRef.current !== null) {
        lastScheduledDeadlineRef.current = null;
        nativeScheduledRef.current = false;
        void cancelRestTimerNotification();
      }
      return;
    }

    if (timerState.status === 'completed' && prevStatus === 'running') {
      const scheduledDeadline = lastScheduledDeadlineRef.current;
      const wasNativelyScheduled = nativeScheduledRef.current;
      lastScheduledDeadlineRef.current = null;
      nativeScheduledRef.current = false;

      // Single signal coordinator: when the native OS notification was scheduled,
      // it delivers the single sound/vibration alert. Never play a second JS alert.
      if (!wasNativelyScheduled) {
        const key = scheduledDeadline ?? timerState.updatedAt;
        const delayMs = scheduledDeadline !== null ? Date.now() - scheduledDeadline : 0;
        const isVisible = typeof document === 'undefined' || document.visibilityState === 'visible';
        if (!notifiedDeadlinesRef.current.has(key) && isVisible && delayMs <= 2000) {
          notifiedDeadlinesRef.current.add(key);
          void triggerForegroundCompletionFeedback({ soundEnabled, vibrationEnabled });
        }
      }
    }
  }, [
    soundEnabled,
    notificationTitle, notificationBody, nativeCapabilities,
    timerState.deadlineAt,
    timerState.exerciseName,
    timerState.sessionId,
    timerState.setId,
    timerState.setNumber,
    timerState.status,
    timerState.updatedAt,
    vibrationEnabled,
  ]);

  const viewState: RestTimerViewState = {
    status: timerState.status,
    remainingSeconds,
    remainingMs,
    durationSeconds: timerState.durationSeconds,
    defaultRestSeconds,
    soundEnabled,
    vibrationEnabled,
    nativeCapabilities,
    setId: timerState.setId,
    setNumber: timerState.setNumber,
    exerciseName: timerState.exerciseName,
    storageError,
  };

  return {
    ...viewState,
    pause,
    resume,
    skip,
    dismissCompleted,
    updateDefaultRestSeconds,
    updateAlertSettings,
    requestNativePermissions,
    openNativeExactAlarms,
  };
}
