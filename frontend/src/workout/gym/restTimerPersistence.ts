import { getDefaultStorage, type StorageLike } from './autosaveQueue';

export const REST_TIMER_SETTINGS_STORAGE_KEY = 'tph.workout.restTimerSettings.v1';
export const REST_TIMER_STATE_PREFIX = 'tph.workout.restTimer.v1.';
export const DEFAULT_REST_SECONDS = 90;
export const MIN_REST_SECONDS = 0;
export const MAX_REST_SECONDS = 600;
export const REST_DURATION_PRESETS = [60, 90, 120, 180] as const;

export type RestTimerStatus = 'idle' | 'running' | 'paused' | 'completed';

export interface PersistedRestTimerSettings {
  version: 1;
  defaultRestSeconds: number;
  soundEnabled?: boolean;
  vibrationEnabled?: boolean;
  updatedAt: number;
}

export interface RestTimerAlertSettings {
  soundEnabled: boolean;
  vibrationEnabled: boolean;
}

export interface PersistedRestTimerState {
  version: 1;
  sessionId: number;
  setId: number | null;
  setNumber: number | null;
  exerciseName: string | null;
  status: RestTimerStatus;
  durationSeconds: number;
  deadlineAt: number | null;
  remainingMs: number | null;
  triggeredSetKeys: string[];
  updatedAt: number;
}

export interface RestTimerStorageResult<T> {
  ok: boolean;
  value: T;
  corrupted?: boolean;
  error: string | null;
}

export function restTimerStateStorageKey(sessionId: number): string {
  return `${REST_TIMER_STATE_PREFIX}${sessionId}`;
}

export function clampRestSeconds(value: number): number {
  if (!Number.isFinite(value)) return DEFAULT_REST_SECONDS;
  const rounded = Math.round(value);
  return Math.min(MAX_REST_SECONDS, Math.max(MIN_REST_SECONDS, rounded));
}

export function createIdleRestTimerState(sessionId: number): PersistedRestTimerState {
  return {
    version: 1,
    sessionId,
    setId: null,
    setNumber: null,
    exerciseName: null,
    status: 'idle',
    durationSeconds: 0,
    deadlineAt: null,
    remainingMs: null,
    triggeredSetKeys: [],
    updatedAt: Date.now(),
  };
}

export function loadRestTimerSettings(
  storage: StorageLike | null = getDefaultStorage(),
): RestTimerStorageResult<number> {
  if (!storage) {
    return {
      ok: false,
      value: DEFAULT_REST_SECONDS,
      error: 'Локальное хранилище недоступно.',
    };
  }
  try {
    const raw = storage.getItem(REST_TIMER_SETTINGS_STORAGE_KEY);
    if (!raw) {
      return { ok: true, value: DEFAULT_REST_SECONDS, error: null };
    }
    const parsed = JSON.parse(raw) as unknown;
    if (
      !parsed ||
      typeof parsed !== 'object' ||
      (parsed as { version?: unknown }).version !== 1
    ) {
      return {
        ok: true,
        value: DEFAULT_REST_SECONDS,
        corrupted: true,
        error: 'Некорректные настройки таймера отдыха.',
      };
    }
    const sec = (parsed as { defaultRestSeconds?: unknown }).defaultRestSeconds;
    if (
      typeof sec !== 'number' ||
      !Number.isFinite(sec) ||
      sec < MIN_REST_SECONDS ||
      sec > MAX_REST_SECONDS
    ) {
      return {
        ok: true,
        value: DEFAULT_REST_SECONDS,
        corrupted: true,
        error: 'Некорректное время отдыха по умолчанию.',
      };
    }
    return { ok: true, value: Math.round(sec), error: null };
  } catch {
    return {
      ok: false,
      value: DEFAULT_REST_SECONDS,
      corrupted: true,
      error: 'Не удалось прочитать настройки таймера отдыха.',
    };
  }
}

export function saveRestTimerSettings(
  defaultRestSeconds: number,
  storage: StorageLike | null = getDefaultStorage(),
): { ok: boolean; error: string | null } {
  if (!storage) {
    return { ok: false, error: 'Локальное хранилище недоступно.' };
  }
  const alerts = loadRestTimerAlertSettings(storage);
  const normalized = clampRestSeconds(defaultRestSeconds);
  const record: PersistedRestTimerSettings = {
    version: 1,
    defaultRestSeconds: normalized,
    soundEnabled: alerts.soundEnabled,
    vibrationEnabled: alerts.vibrationEnabled,
    updatedAt: Date.now(),
  };
  try {
    storage.setItem(REST_TIMER_SETTINGS_STORAGE_KEY, JSON.stringify(record));
    return { ok: true, error: null };
  } catch {
    return { ok: false, error: 'Не удалось сохранить настройки таймера отдыха.' };
  }
}

export function loadRestTimerAlertSettings(
  storage: StorageLike | null = getDefaultStorage(),
): RestTimerAlertSettings {
  const fallback: RestTimerAlertSettings = { soundEnabled: true, vibrationEnabled: true };
  if (!storage) return fallback;
  try {
    const raw = storage.getItem(REST_TIMER_SETTINGS_STORAGE_KEY);
    if (!raw) return fallback;
    const parsed = JSON.parse(raw) as Partial<PersistedRestTimerSettings>;
    return {
      soundEnabled: typeof parsed.soundEnabled === 'boolean' ? parsed.soundEnabled : true,
      vibrationEnabled:
        typeof parsed.vibrationEnabled === 'boolean' ? parsed.vibrationEnabled : true,
    };
  } catch {
    return fallback;
  }
}

export function saveRestTimerAlertSettings(
  alerts: RestTimerAlertSettings,
  storage: StorageLike | null = getDefaultStorage(),
): { ok: boolean; error: string | null } {
  if (!storage) {
    return { ok: false, error: 'Локальное хранилище недоступно.' };
  }
  const current = loadRestTimerSettings(storage);
  const record: PersistedRestTimerSettings = {
    version: 1,
    defaultRestSeconds: current.value,
    soundEnabled: alerts.soundEnabled,
    vibrationEnabled: alerts.vibrationEnabled,
    updatedAt: Date.now(),
  };
  try {
    storage.setItem(REST_TIMER_SETTINGS_STORAGE_KEY, JSON.stringify(record));
    return { ok: true, error: null };
  } catch {
    return { ok: false, error: 'Не удалось сохранить настройки таймера отдыха.' };
  }
}

function isValidStatus(value: unknown): value is RestTimerStatus {
  return value === 'idle' || value === 'running' || value === 'paused' || value === 'completed';
}

export function loadRestTimerState(
  sessionId: number,
  storage: StorageLike | null = getDefaultStorage(),
): RestTimerStorageResult<PersistedRestTimerState> {
  const fallback = createIdleRestTimerState(sessionId);
  if (!storage) {
    return { ok: false, value: fallback, error: 'Локальное хранилище недоступно.' };
  }
  try {
    const raw = storage.getItem(restTimerStateStorageKey(sessionId));
    if (!raw) {
      return { ok: true, value: fallback, error: null };
    }
    const parsed = JSON.parse(raw) as unknown;
    if (!parsed || typeof parsed !== 'object') {
      return { ok: true, value: fallback, corrupted: true, error: 'Повреждено состояние таймера.' };
    }
    const obj = parsed as Record<string, unknown>;
    if (obj.version !== 1 || obj.sessionId !== sessionId || !isValidStatus(obj.status)) {
      return { ok: true, value: fallback, corrupted: true, error: 'Неподдерживаемая версия таймера.' };
    }
    if (
      typeof obj.durationSeconds !== 'number' ||
      !Number.isFinite(obj.durationSeconds) ||
      obj.durationSeconds < 0
    ) {
      return { ok: true, value: fallback, corrupted: true, error: 'Повреждена длительность таймера.' };
    }
    const deadlineAt =
      obj.deadlineAt === null
        ? null
        : typeof obj.deadlineAt === 'number' && Number.isFinite(obj.deadlineAt)
          ? obj.deadlineAt
          : undefined;
    const remainingMs =
      obj.remainingMs === null
        ? null
        : typeof obj.remainingMs === 'number' &&
            Number.isFinite(obj.remainingMs) &&
            obj.remainingMs >= 0
          ? obj.remainingMs
          : undefined;
    if (deadlineAt === undefined || remainingMs === undefined) {
      return { ok: true, value: fallback, corrupted: true, error: 'Повреждены метки времени таймера.' };
    }
    if (obj.status === 'running' && deadlineAt === null) {
      return { ok: true, value: fallback, corrupted: true, error: 'Отсутствует deadline таймера.' };
    }
    if (obj.status === 'paused' && remainingMs === null) {
      return { ok: true, value: fallback, corrupted: true, error: 'Отсутствует остаток времени паузы.' };
    }

    const triggeredSetKeys = Array.isArray(obj.triggeredSetKeys)
      ? obj.triggeredSetKeys.filter((k): k is string => typeof k === 'string')
      : [];

    return {
      ok: true,
      value: {
        version: 1,
        sessionId,
        setId: typeof obj.setId === 'number' && Number.isFinite(obj.setId) ? obj.setId : null,
        setNumber:
          typeof obj.setNumber === 'number' && Number.isFinite(obj.setNumber) ? obj.setNumber : null,
        exerciseName: typeof obj.exerciseName === 'string' ? obj.exerciseName : null,
        status: obj.status,
        durationSeconds: Math.round(obj.durationSeconds),
        deadlineAt,
        remainingMs,
        triggeredSetKeys,
        updatedAt:
          typeof obj.updatedAt === 'number' && Number.isFinite(obj.updatedAt)
            ? obj.updatedAt
            : Date.now(),
      },
      error: null,
    };
  } catch {
    return {
      ok: false,
      value: fallback,
      corrupted: true,
      error: 'Не удалось прочитать состояние таймера отдыха.',
    };
  }
}

export function saveRestTimerState(
  state: PersistedRestTimerState,
  storage: StorageLike | null = getDefaultStorage(),
): { ok: boolean; error: string | null } {
  if (!storage) {
    return { ok: false, error: 'Локальное хранилище недоступно.' };
  }
  try {
    storage.setItem(restTimerStateStorageKey(state.sessionId), JSON.stringify(state));
    return { ok: true, error: null };
  } catch {
    return { ok: false, error: 'Не удалось сохранить состояние таймера отдыха.' };
  }
}

export function clearRestTimerState(
  sessionId: number,
  storage: StorageLike | null = getDefaultStorage(),
): void {
  if (!storage) return;
  try {
    storage.removeItem(restTimerStateStorageKey(sessionId));
  } catch {
    // Ignore storage errors during confirmed close cleanup.
  }
}
