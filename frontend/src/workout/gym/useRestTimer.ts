import { useCallback, useEffect, useRef, useState } from 'react';
import type { SessionDetail, SessionSet } from '../types';
import { getDefaultStorage, type StorageLike } from './autosaveQueue';
import {
  clampRestSeconds,
  createIdleRestTimerState,
  loadRestTimerSettings,
  loadRestTimerState,
  saveRestTimerSettings,
  saveRestTimerState,
  type PersistedRestTimerState,
  type RestTimerStatus,
} from './restTimerPersistence';

export interface UseRestTimerOptions {
  session: SessionDetail;
  storage?: StorageLike | null;
}

export interface RestTimerViewState {
  status: RestTimerStatus;
  remainingSeconds: number;
  remainingMs: number;
  durationSeconds: number;
  defaultRestSeconds: number;
  setId: number | null;
  setNumber: number | null;
  exerciseName: string | null;
  storageError: string | null;
}

function buildCompletionKey(setItem: SessionSet): string {
  return `${setItem.id}:${setItem.completed_at ?? '1'}`;
}

function buildCompletedMap(session: SessionDetail): Map<number, boolean> {
  const map = new Map<number, boolean>();
  for (const exercise of session.exercises) {
    for (const setItem of exercise.sets) {
      map.set(setItem.id, setItem.completed);
    }
  }
  return map;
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
  storage = getDefaultStorage(),
}: UseRestTimerOptions) {
  const [initialLoad] = useState(() => {
    const settings = loadRestTimerSettings(storage);
    const state = loadRestTimerState(session.id, storage);
    return { settings, state };
  });
  const [defaultRestSeconds, setDefaultRestSeconds] = useState<number>(initialLoad.settings.value);
  const [storageError, setStorageError] = useState<string | null>(
    initialLoad.settings.error ?? initialLoad.state.error,
  );
  const [timerState, setTimerState] = useState<PersistedRestTimerState>(() =>
    normalizeLoadedState(initialLoad.state.value, Date.now()),
  );
  const [nowMs, setNowMs] = useState<number>(() => Date.now());

  const sessionIdRef = useRef<number>(session.id);
  const prevCompletedRef = useRef<Map<number, boolean>>(buildCompletedMap(session));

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
      prevCompletedRef.current = buildCompletedMap(session);
      const res = loadRestTimerState(session.id, storage);
      const normalized = normalizeLoadedState(res.value, Date.now());
      setTimerState(normalized);
      setStorageError(res.error);
      setNowMs(Date.now());
      if (normalized.status !== res.value.status) {
        persistState(normalized);
      }
    }
  }, [persistState, session, storage]);

  // Detect real server-confirmed false -> true completion transitions.
  useEffect(() => {
    if (sessionIdRef.current !== session.id) return;

    const prevMap = prevCompletedRef.current;
    const nextMap = new Map<number, boolean>();
    const newlyCompleted: Array<{ setItem: SessionSet; exerciseName: string }> = [];
    const newlyUncompletedSetIds: number[] = [];

    for (const exercise of session.exercises) {
      for (const setItem of exercise.sets) {
        nextMap.set(setItem.id, setItem.completed);
        const wasCompleted = prevMap.get(setItem.id);
        if (wasCompleted === false && setItem.completed === true) {
          newlyCompleted.push({ setItem, exerciseName: exercise.exercise_name });
        } else if (wasCompleted === true && setItem.completed === false) {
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

      if (newlyUncompletedSetIds.length > 0) {
        const filtered = nextKeys.filter(
          (key) => !newlyUncompletedSetIds.some((id) => key.startsWith(`${id}:`)),
        );
        if (filtered.length !== nextKeys.length) {
          nextKeys = filtered;
          keysChanged = true;
        }
      }

      let candidate: { setItem: SessionSet; exerciseName: string; key: string } | null = null;
      for (const entry of newlyCompleted) {
        const key = buildCompletionKey(entry.setItem);
        if (!nextKeys.includes(key)) {
          nextKeys.push(key);
          keysChanged = true;
          if (!candidate) {
            candidate = { ...entry, key };
          }
        }
      }

      if (!keysChanged) return current;

      const now = Date.now();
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
  }, [defaultRestSeconds, persistState, session]);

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

  const remainingMs =
    timerState.status === 'running' && timerState.deadlineAt !== null
      ? Math.max(0, timerState.deadlineAt - nowMs)
      : timerState.status === 'paused' && timerState.remainingMs !== null
        ? Math.max(0, timerState.remainingMs)
        : 0;
  const remainingSeconds = Math.ceil(remainingMs / 1000);

  const viewState: RestTimerViewState = {
    status: timerState.status,
    remainingSeconds,
    remainingMs,
    durationSeconds: timerState.durationSeconds,
    defaultRestSeconds,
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
  };
}
