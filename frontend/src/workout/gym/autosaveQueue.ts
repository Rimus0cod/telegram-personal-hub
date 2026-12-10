import { MAX_SAFE_TIMESTAMP_MS } from '../../api/client';
import type { SessionDetail, SessionSet } from '../types';
import { recomputeSessionAggregates } from './sessionReducer';

export interface StorageLike {
  getItem(key: string): string | null;
  setItem(key: string, value: string): void;
  removeItem(key: string): void;
  readonly length?: number;
  key?(index: number): string | null;
}

export interface SetActualFields {
  actual_weight: number | null;
  actual_reps: number | null;
  actual_rir: number | null;
  actual_rpe: number | null;
  notes: string | null;
}

export type SetActualFieldKey = keyof SetActualFields;

export const ACTUAL_FIELD_KEYS: readonly SetActualFieldKey[] = [
  'actual_weight',
  'actual_reps',
  'actual_rir',
  'actual_rpe',
  'notes',
] as const;

const ACTUAL_FIELD_KEY_SET = new Set<string>(ACTUAL_FIELD_KEYS);

export type SetDraftStatus =
  | 'pending'
  | 'conflict'
  | 'missing_on_server'
  | 'validation_blocked';

export function isBlockedDraftStatus(status: SetDraftStatus): boolean {
  return (
    status === 'conflict' ||
    status === 'missing_on_server' ||
    status === 'validation_blocked'
  );
}

export interface SetDraftEntry {
  setId: number;
  localRev: number;
  ackedRev: number;
  fields: SetActualFields;
  desiredCompleted: boolean;
  baseServerFields: SetActualFields;
  baseServerCompleted: boolean;
  lastServerSnapshot: SessionSet | null;
  status: SetDraftStatus;
  validationError: string | null;
  rejectedFields: SetActualFieldKey[];
}

export interface SetConflictRecord {
  setId: number;
  reason: 'server_diverged' | 'missing_on_server';
  localFields: SetActualFields;
  localCompleted: boolean;
  baseServerFields: SetActualFields;
  baseServerCompleted: boolean;
  currentServerSet: SessionSet | null;
}

export interface SetValidationBlockedRecord {
  setId: number;
  localFields: SetActualFields;
  localCompleted: boolean;
  errorMessage: string;
  rejectedFields: SetActualFieldKey[];
  currentServerSet: SessionSet | null;
}

export interface PersistedSetDraft {
  setId: number;
  fields: SetActualFields;
  desiredCompleted: boolean;
  baseServerFields?: SetActualFields;
  baseServerCompleted?: boolean;
  status?: SetDraftStatus;
  validationError?: string | null;
  rejectedFields?: SetActualFieldKey[];
  persistedRev?: number;
  updatedAt?: number;
}

export interface PersistQueueResult {
  ok: boolean;
  error: string | null;
}

export interface PersistedRateLimitState {
  rateLimitUntilMs: number | null;
  rateLimitMessage: string | null;
  rateLimitOverflowError: string | null;
}

export type LocalStorageRetryKind =
  | 'unavailable'
  | 'absent'
  | 'valid_deadline'
  | 'transient_read_error'
  | 'corrupted_record'
  | 'unknown_version'
  | 'invalid_timestamp';

export interface LoadPersistedQueueResult {
  drafts: PersistedSetDraft[];
  envelopeSeq: number | null;
  retryKind: LocalStorageRetryKind;
  rateLimitUntilMs: number | null;
  rateLimitMessage: string | null;
  rateLimitOverflowError: string | null;
  extraFields: Record<string, unknown>;
  corrupted: boolean;
  storageError: boolean;
  error: string | null;
}

interface PersistedQueueEnvelope {
  version: 1 | 2;
  sessionId: number;
  updatedAt: number;
  envelopeSeq?: number;
  drafts: PersistedSetDraft[];
  rateLimitUntilMs?: number | null;
  rateLimitMessage?: string | null;
  rateLimitOverflowError?: string | null;
  [extraKey: string]: unknown;
}

const KNOWN_ENVELOPE_KEYS = new Set<string>([
  'version',
  'sessionId',
  'updatedAt',
  'envelopeSeq',
  'drafts',
  'rateLimitUntilMs',
  'rateLimitMessage',
  'rateLimitOverflowError',
]);

export const GYM_QUEUE_KEY_PREFIX = 'tph.workout.gymQueue.v1:';

export function gymQueueStorageKey(sessionId: number): string {
  return `${GYM_QUEUE_KEY_PREFIX}${sessionId}`;
}

export function getDefaultStorage(): StorageLike | null {
  try {
    if (typeof window !== 'undefined' && window.localStorage) {
      return window.localStorage;
    }
  } catch {
    return null;
  }
  return null;
}

export function extractActualFields(set: SessionSet): SetActualFields {
  return {
    actual_weight: set.actual_weight,
    actual_reps: set.actual_reps,
    actual_rir: set.actual_rir,
    actual_rpe: set.actual_rpe,
    notes: set.notes,
  };
}

export function normalizeNotes(value: string | null): string | null {
  if (value === null) return null;
  const trimmed = value.trim();
  return trimmed.length > 0 ? trimmed : null;
}

/**
 * Strict equality check that preserves `null !== 0`.
 */
export function areActualFieldsEqual(a: SetActualFields, b: SetActualFields): boolean {
  return (
    a.actual_weight === b.actual_weight &&
    a.actual_reps === b.actual_reps &&
    a.actual_rir === b.actual_rir &&
    a.actual_rpe === b.actual_rpe &&
    normalizeNotes(a.notes) === normalizeNotes(b.notes)
  );
}

export function getChangedActualFields(
  local: SetActualFields,
  server: SetActualFields,
): SetActualFieldKey[] {
  const changed: SetActualFieldKey[] = [];
  if (local.actual_weight !== server.actual_weight) changed.push('actual_weight');
  if (local.actual_reps !== server.actual_reps) changed.push('actual_reps');
  if (local.actual_rir !== server.actual_rir) changed.push('actual_rir');
  if (local.actual_rpe !== server.actual_rpe) changed.push('actual_rpe');
  if (normalizeNotes(local.notes) !== normalizeNotes(server.notes)) changed.push('notes');
  return changed;
}

/**
 * Parses a FastAPI/Pydantic 422 `detail` array to identify unambiguously rejected
 * actual set fields.
 *
 * Returns `[]` whenever the error is a plain string or contains any issue without an
 * unambiguous field location in `ACTUAL_FIELD_KEYS`, so callers never guess which
 * field to roll back.
 */
export function extractRejectedActualFields(detail: unknown): SetActualFieldKey[] {
  if (!Array.isArray(detail) || detail.length === 0) {
    return [];
  }

  const rejected = new Set<SetActualFieldKey>();
  for (const issue of detail) {
    if (!issue || typeof issue !== 'object') {
      return [];
    }
    const loc = (issue as { loc?: unknown }).loc;
    if (!Array.isArray(loc) || loc.length === 0) {
      return [];
    }
    const fieldSegments = loc
      .filter((seg) => seg !== 'body' && seg !== 'query' && seg !== 'path')
      .map((seg) => String(seg));
    if (fieldSegments.length !== 1 || !ACTUAL_FIELD_KEY_SET.has(fieldSegments[0])) {
      return [];
    }
    rejected.add(fieldSegments[0] as SetActualFieldKey);
  }

  return Array.from(rejected);
}

/**
 * Detects whether the server set diverged from the base snapshot the user edited against,
 * while distinguishing `null` from explicit `0`.
 */
export function hasServerDivergedFromBase(
  baseFields: SetActualFields,
  baseCompleted: boolean,
  serverSet: SessionSet,
): boolean {
  return (
    baseCompleted !== serverSet.completed ||
    !areActualFieldsEqual(baseFields, extractActualFields(serverSet))
  );
}

/**
 * Returns the UI-visible set state, preferring local dirty/in-flight/blocked edits
 * over stale server snapshots so background refetches never clobber user input.
 */
export function resolveEffectiveSet(serverSet: SessionSet, draft?: SetDraftEntry): SessionSet {
  if (!draft) {
    return serverSet;
  }
  if (draft.status === 'pending' && draft.localRev <= draft.ackedRev) {
    return serverSet;
  }
  return {
    ...serverSet,
    actual_weight: draft.fields.actual_weight,
    actual_reps: draft.fields.actual_reps,
    actual_rir: draft.fields.actual_rir,
    actual_rpe: draft.fields.actual_rpe,
    notes: draft.fields.notes,
    completed: draft.desiredCompleted,
  };
}

/**
 * Applies all dirty, conflicting, or validation-blocked local drafts onto a server
 * `SessionDetail` and recomputes exercise statuses and volume aggregates.
 */
export function applyDraftsToSession(
  session: SessionDetail,
  drafts: ReadonlyMap<number, SetDraftEntry>,
): SessionDetail {
  let hasActiveDraft = false;
  for (const draft of drafts.values()) {
    if (
      draft.status !== 'missing_on_server' &&
      (draft.status === 'conflict' ||
        draft.status === 'validation_blocked' ||
        draft.localRev > draft.ackedRev)
    ) {
      hasActiveDraft = true;
      break;
    }
  }
  if (!hasActiveDraft) return session;

  const exercises = session.exercises.map((exercise) => ({
    ...exercise,
    sets: exercise.sets.map((row) => resolveEffectiveSet(row, drafts.get(row.id))),
  }));
  return recomputeSessionAggregates({ ...session, exercises });
}

function isValidNumberOrNull(value: unknown, min: number, max: number): value is number | null {
  if (value === null) return true;
  return typeof value === 'number' && Number.isFinite(value) && value >= min && value <= max;
}

function isValidFields(raw: unknown, allowUnboundedNumbers = false): raw is SetActualFields {
  if (!raw || typeof raw !== 'object') return false;
  const f = raw as Record<string, unknown>;
  if (allowUnboundedNumbers) {
    if (f.actual_weight !== null && (typeof f.actual_weight !== 'number' || !Number.isFinite(f.actual_weight))) {
      return false;
    }
    if (f.actual_reps !== null && (typeof f.actual_reps !== 'number' || !Number.isFinite(f.actual_reps))) {
      return false;
    }
    if (f.actual_rir !== null && (typeof f.actual_rir !== 'number' || !Number.isFinite(f.actual_rir))) {
      return false;
    }
    if (f.actual_rpe !== null && (typeof f.actual_rpe !== 'number' || !Number.isFinite(f.actual_rpe))) {
      return false;
    }
  } else {
    if (!isValidNumberOrNull(f.actual_weight, 0, 1000)) return false;
    if (
      f.actual_reps !== null &&
      (typeof f.actual_reps !== 'number' ||
        !Number.isInteger(f.actual_reps) ||
        f.actual_reps < 0 ||
        f.actual_reps > 100)
    ) {
      return false;
    }
    if (
      f.actual_rir !== null &&
      (typeof f.actual_rir !== 'number' ||
        !Number.isInteger(f.actual_rir) ||
        f.actual_rir < 0 ||
        f.actual_rir > 10)
    ) {
      return false;
    }
    if (!isValidNumberOrNull(f.actual_rpe, 1, 10)) return false;
  }
  if (f.notes !== null && typeof f.notes !== 'string') return false;
  return true;
}

function isValidDraftStatus(raw: unknown): raw is SetDraftStatus {
  return (
    raw === 'pending' ||
    raw === 'conflict' ||
    raw === 'missing_on_server' ||
    raw === 'validation_blocked'
  );
}

export function isValidPersistedDraft(raw: unknown): raw is PersistedSetDraft {
  if (!raw || typeof raw !== 'object') return false;
  const item = raw as Record<string, unknown>;
  if (typeof item.setId !== 'number' || !Number.isInteger(item.setId) || item.setId <= 0) {
    return false;
  }
  if (typeof item.desiredCompleted !== 'boolean') return false;
  const isValidationBlocked = item.status === 'validation_blocked';
  if (!isValidFields(item.fields, isValidationBlocked)) return false;
  if (item.baseServerFields !== undefined && !isValidFields(item.baseServerFields, false)) {
    return false;
  }
  if (item.baseServerCompleted !== undefined && typeof item.baseServerCompleted !== 'boolean') {
    return false;
  }
  if (item.status !== undefined && !isValidDraftStatus(item.status)) {
    return false;
  }
  if (
    item.validationError !== undefined &&
    item.validationError !== null &&
    typeof item.validationError !== 'string'
  ) {
    return false;
  }
  if (
    item.rejectedFields !== undefined &&
    (!Array.isArray(item.rejectedFields) ||
      !item.rejectedFields.every((k) => typeof k === 'string' && ACTUAL_FIELD_KEY_SET.has(k)))
  ) {
    return false;
  }
  if (
    item.persistedRev !== undefined &&
    (typeof item.persistedRev !== 'number' ||
      !Number.isInteger(item.persistedRev) ||
      item.persistedRev < 0)
  ) {
    return false;
  }
  if (
    item.updatedAt !== undefined &&
    (typeof item.updatedAt !== 'number' || !Number.isFinite(item.updatedAt))
  ) {
    return false;
  }
  return true;
}

/**
 * Detailed loader that distinguishes an empty queue from a corrupted persisted envelope
 * (never touching any other session's storage key).
 * Supports backward-compatible reading of v1 and v2 envelopes while preserving
 * unknown top-level fields and rejecting unknown versions.
 */
export function loadPersistedQueueDetailed(
  sessionId: number,
  storage: StorageLike | null = getDefaultStorage(),
): LoadPersistedQueueResult {
  if (!storage) {
    return {
      drafts: [],
      envelopeSeq: null,
      retryKind: 'unavailable',
      rateLimitUntilMs: null,
      rateLimitMessage: null,
      rateLimitOverflowError: null,
      extraFields: {},
      corrupted: false,
      storageError: false,
      error: null,
    };
  }
  let raw: string | null;
  try {
    raw = storage.getItem(gymQueueStorageKey(sessionId));
  } catch (err) {
    return {
      drafts: [],
      envelopeSeq: null,
      retryKind: 'transient_read_error',
      rateLimitUntilMs: null,
      rateLimitMessage: null,
      rateLimitOverflowError: null,
      extraFields: {},
      corrupted: true,
      storageError: true,
      error:
        err instanceof Error && err.message
          ? err.message
          : 'Не удалось прочитать сохранённые черновики тренировки.',
    };
  }

  try {
    if (!raw) {
      return {
        drafts: [],
        envelopeSeq: null,
        retryKind: 'absent',
        rateLimitUntilMs: null,
        rateLimitMessage: null,
        rateLimitOverflowError: null,
        extraFields: {},
        corrupted: false,
        storageError: false,
        error: null,
      };
    }
    const parsed = JSON.parse(raw) as Partial<PersistedQueueEnvelope>;
    if (!parsed || typeof parsed !== 'object') {
      return {
        drafts: [],
        envelopeSeq: null,
        retryKind: 'corrupted_record',
        rateLimitUntilMs: null,
        rateLimitMessage: null,
        rateLimitOverflowError: null,
        extraFields: {},
        corrupted: true,
        storageError: false,
        error: 'Повреждённый формат сохранённых черновиков тренировки.',
      };
    }
    if (parsed.version !== 1 && parsed.version !== 2) {
      return {
        drafts: [],
        envelopeSeq: null,
        retryKind: 'unknown_version',
        rateLimitUntilMs: null,
        rateLimitMessage: null,
        rateLimitOverflowError: null,
        extraFields: {},
        corrupted: true,
        storageError: false,
        error: 'Неподдерживаемая версия сохранённых черновиков тренировки.',
      };
    }
    if (parsed.sessionId !== sessionId || !Array.isArray(parsed.drafts)) {
      return {
        drafts: [],
        envelopeSeq: null,
        retryKind: 'corrupted_record',
        rateLimitUntilMs: null,
        rateLimitMessage: null,
        rateLimitOverflowError: null,
        extraFields: {},
        corrupted: true,
        storageError: false,
        error: 'Повреждённый формат сохранённых черновиков тренировки.',
      };
    }

    const extraFields: Record<string, unknown> = {};
    for (const [key, value] of Object.entries(parsed)) {
      if (!KNOWN_ENVELOPE_KEYS.has(key)) {
        extraFields[key] = value;
      }
    }

    let envelopeSeq: number | null = null;
    let seqCorrupted = false;
    if (parsed.envelopeSeq !== undefined && parsed.envelopeSeq !== null) {
      if (
        typeof parsed.envelopeSeq === 'number' &&
        Number.isInteger(parsed.envelopeSeq) &&
        parsed.envelopeSeq >= 0
      ) {
        envelopeSeq = parsed.envelopeSeq;
      } else {
        seqCorrupted = true;
      }
    }

    let rateLimitUntilMs: number | null = null;
    let rateLimitCorrupted = false;
    let invalidTimestamp = false;
    if (parsed.rateLimitUntilMs !== undefined && parsed.rateLimitUntilMs !== null) {
      if (
        typeof parsed.rateLimitUntilMs === 'number' &&
        Number.isFinite(parsed.rateLimitUntilMs) &&
        Number.isSafeInteger(parsed.rateLimitUntilMs) &&
        parsed.rateLimitUntilMs >= 0 &&
        parsed.rateLimitUntilMs <= MAX_SAFE_TIMESTAMP_MS
      ) {
        rateLimitUntilMs = parsed.rateLimitUntilMs;
      } else {
        rateLimitCorrupted = true;
        invalidTimestamp = true;
      }
    }

    let rateLimitMessage: string | null = null;
    if (parsed.rateLimitMessage !== undefined && parsed.rateLimitMessage !== null) {
      if (typeof parsed.rateLimitMessage === 'string') {
        rateLimitMessage = parsed.rateLimitMessage;
      } else {
        rateLimitCorrupted = true;
      }
    }

    let rateLimitOverflowError: string | null = null;
    if (parsed.rateLimitOverflowError !== undefined && parsed.rateLimitOverflowError !== null) {
      if (typeof parsed.rateLimitOverflowError === 'string') {
        rateLimitOverflowError = parsed.rateLimitOverflowError;
      } else {
        rateLimitCorrupted = true;
      }
    }

    const valid = parsed.drafts.filter(isValidPersistedDraft);
    const draftsCorrupted = valid.length !== parsed.drafts.length;
    const corrupted = draftsCorrupted || rateLimitCorrupted || seqCorrupted;
    const retryKind: LocalStorageRetryKind = invalidTimestamp
      ? 'invalid_timestamp'
      : rateLimitCorrupted
        ? 'corrupted_record'
        : rateLimitUntilMs !== null || rateLimitOverflowError !== null
          ? 'valid_deadline'
          : 'absent';
    const error = rateLimitCorrupted
      ? 'Повреждены сохранённые данные ограничения частоты запросов (Retry-After).'
      : draftsCorrupted || seqCorrupted
        ? 'Часть сохранённых черновиков повреждена.'
        : null;

    return {
      drafts: valid,
      envelopeSeq,
      retryKind,
      rateLimitUntilMs,
      rateLimitMessage,
      rateLimitOverflowError,
      extraFields,
      corrupted,
      storageError: false,
      error,
    };
  } catch (err) {
    return {
      drafts: [],
      envelopeSeq: null,
      retryKind: 'corrupted_record',
      rateLimitUntilMs: null,
      rateLimitMessage: null,
      rateLimitOverflowError: null,
      extraFields: {},
      corrupted: true,
      storageError: false,
      error:
        err instanceof Error && err.message
          ? err.message
          : 'Не удалось прочитать сохранённые черновики тренировки.',
    };
  }
}

/**
 * Loads persisted drafts strictly for `sessionId`.
 * Corrupted envelopes for `sessionId` return `[]` without touching any other session's key.
 */
export function loadPersistedQueue(
  sessionId: number,
  storage: StorageLike | null = getDefaultStorage(),
): PersistedSetDraft[] {
  return loadPersistedQueueDetailed(sessionId, storage).drafts;
}

export interface SavePersistedQueueOptions {
  envelopeSeq?: number;
  rateLimitUntilMs?: number | null;
  rateLimitMessage?: string | null;
  rateLimitOverflowError?: string | null;
  extraFields?: Record<string, unknown>;
}

/**
 * Persists drafts and optional authoritative Retry-After state for `sessionId`
 * and reports actual write success/failure instead of silently claiming durability
 * when storage throws.
 */
export function savePersistedQueue(
  sessionId: number,
  drafts: readonly PersistedSetDraft[],
  storage: StorageLike | null = getDefaultStorage(),
  options: SavePersistedQueueOptions = {},
): PersistQueueResult {
  const rateLimitUntilMs =
    options.rateLimitUntilMs !== undefined &&
    options.rateLimitUntilMs !== null &&
    Number.isFinite(options.rateLimitUntilMs) &&
    options.rateLimitUntilMs > Date.now()
      ? options.rateLimitUntilMs
      : null;
  const rateLimitOverflowError = options.rateLimitOverflowError ?? null;
  const rateLimitMessage =
    rateLimitUntilMs !== null || rateLimitOverflowError !== null
      ? (options.rateLimitMessage ?? null)
      : null;

  const hasExtraFields =
    options.extraFields !== undefined && Object.keys(options.extraFields).length > 0;
  const hasNothingToPersist =
    drafts.length === 0 &&
    rateLimitUntilMs === null &&
    rateLimitOverflowError === null &&
    !hasExtraFields;

  if (!storage) {
    return {
      ok: hasNothingToPersist,
      error: hasNothingToPersist ? null : 'Локальное хранилище недоступно.',
    };
  }
  try {
    const key = gymQueueStorageKey(sessionId);
    if (hasNothingToPersist) {
      storage.removeItem(key);
      return { ok: true, error: null };
    }
    const envelope: PersistedQueueEnvelope = {
      ...(options.extraFields ?? {}),
      version: 2,
      sessionId,
      updatedAt: Date.now(),
      ...(options.envelopeSeq !== undefined ? { envelopeSeq: options.envelopeSeq } : {}),
      drafts: drafts.map((item) => ({
        setId: item.setId,
        fields: { ...item.fields },
        desiredCompleted: item.desiredCompleted,
        ...(item.baseServerFields !== undefined
          ? { baseServerFields: { ...item.baseServerFields } }
          : {}),
        ...(item.baseServerCompleted !== undefined
          ? { baseServerCompleted: item.baseServerCompleted }
          : {}),
        ...(item.status !== undefined ? { status: item.status } : {}),
        ...(item.validationError !== undefined
          ? { validationError: item.validationError }
          : {}),
        ...(item.rejectedFields !== undefined
          ? { rejectedFields: [...item.rejectedFields] }
          : {}),
        ...(item.persistedRev !== undefined ? { persistedRev: item.persistedRev } : {}),
        ...(item.updatedAt !== undefined ? { updatedAt: item.updatedAt } : {}),
      })),
      ...(rateLimitUntilMs !== null ? { rateLimitUntilMs } : {}),
      ...(rateLimitMessage !== null ? { rateLimitMessage } : {}),
      ...(rateLimitOverflowError !== null ? { rateLimitOverflowError } : {}),
    };
    storage.setItem(key, JSON.stringify(envelope));
    return { ok: true, error: null };
  } catch (err) {
    const message =
      err instanceof Error && err.message
        ? err.message
        : 'Не удалось сохранить черновик локально.';
    return { ok: false, error: message };
  }
}

/**
 * Explicitly removes the persisted queue for a single confirmed-closed session.
 * Never removes queues belonging to other sessions.
 */
export function clearPersistedQueue(
  sessionId: number,
  storage: StorageLike | null = getDefaultStorage(),
): PersistQueueResult {
  if (!storage) {
    return {
      ok: false,
      error: 'Локальное хранилище localStorage недоступно для очистки.',
    };
  }
  try {
    storage.removeItem(gymQueueStorageKey(sessionId));
    return { ok: true, error: null };
  } catch (err) {
    const message =
      err instanceof Error && err.message
        ? err.message
        : 'Не удалось очистить локальную очередь.';
    return { ok: false, error: message };
  }
}

/**
 * Parses a mobile numeric weight / RPE input accepting both `.` and `,`.
 * Empty string returns `null` (never coerced to `0`).
 * Invalid / out-of-range strings return `undefined` so callers can reject without mutating.
 */
export function parseDecimalInput(
  raw: string,
  min = 0,
  max = 1000,
): number | null | undefined {
  const trimmed = raw.trim();
  if (trimmed === '') return null;
  const normalized = trimmed.replace(',', '.');
  if (!/^\d+(\.\d+)?$/.test(normalized)) return undefined;
  const num = Number(normalized);
  if (!Number.isFinite(num) || num < min || num > max) return undefined;
  return num;
}

/**
 * Parses an integer reps / RIR input.
 * Empty string returns `null` (never coerced to `0`).
 * Invalid / out-of-range strings return `undefined`.
 */
export function parseIntInput(
  raw: string,
  min = 0,
  max = 100,
): number | null | undefined {
  const trimmed = raw.trim();
  if (trimmed === '') return null;
  if (!/^\d+$/.test(trimmed)) return undefined;
  const num = Number.parseInt(trimmed, 10);
  if (!Number.isInteger(num) || num < min || num > max) return undefined;
  return num;
}

export interface DraftSnapshotSource {
  drafts: PersistedSetDraft[];
  envelopeSeq: number | null;
  corrupted: boolean;
  storageError?: boolean;
  error: string | null;
}

export interface ReconciledDraftSnapshotsResult {
  drafts: PersistedSetDraft[];
  envelopeSeq: number;
  source: 'localStorage' | 'indexedDb' | 'merged' | 'none';
  corrupted: boolean;
  error: string | null;
}

/**
 * Reconciles persisted drafts between `localStorage` and `IndexedDB` (E-03).
 * - Higher session-level `envelopeSeq` wins as an atomic queue snapshot.
 * - Equal or missing `envelopeSeq` (legacy v1/v2 envelopes) falls back to per-setId
 *   comparison by `persistedRev`, then `updatedAt`, marking ties with differing
 *   data as `'conflict'` so edits are never silently lost.
 */
export function reconcileDraftSnapshots(
  ls: DraftSnapshotSource,
  idb: DraftSnapshotSource | null,
): ReconciledDraftSnapshotsResult {
  const lsUsable = !ls.corrupted || ls.drafts.length > 0;
  const idbUsable = Boolean(idb && (!idb.corrupted || idb.drafts.length > 0));

  if (!idb || !idbUsable) {
    return {
      drafts: ls.drafts,
      envelopeSeq: ls.envelopeSeq ?? 0,
      source: ls.drafts.length > 0 ? 'localStorage' : 'none',
      corrupted: ls.corrupted,
      error: ls.error,
    };
  }

  if (!lsUsable || (ls.drafts.length === 0 && ls.envelopeSeq === null && idb.drafts.length > 0)) {
    return {
      drafts: idb.drafts,
      envelopeSeq: idb.envelopeSeq ?? 0,
      source: idb.drafts.length > 0 ? 'indexedDb' : 'none',
      corrupted: idb.corrupted,
      error: idb.error,
    };
  }

  if (
    !ls.corrupted &&
    !idb.corrupted &&
    ls.envelopeSeq !== null &&
    idb.envelopeSeq !== null &&
    ls.envelopeSeq !== idb.envelopeSeq
  ) {
    if (ls.envelopeSeq > idb.envelopeSeq) {
      return {
        drafts: ls.drafts,
        envelopeSeq: ls.envelopeSeq,
        source: ls.drafts.length > 0 ? 'localStorage' : 'none',
        corrupted: false,
        error: null,
      };
    }
    return {
      drafts: idb.drafts,
      envelopeSeq: idb.envelopeSeq,
      source: idb.drafts.length > 0 ? 'indexedDb' : 'none',
      corrupted: false,
      error: null,
    };
  }

  // Per-setId merge for legacy envelopes without envelopeSeq or equal envelopeSeq
  const merged = new Map<number, PersistedSetDraft>();
  for (const item of ls.drafts) {
    merged.set(item.setId, item);
  }
  for (const idbItem of idb.drafts) {
    const lsItem = merged.get(idbItem.setId);
    if (!lsItem) {
      merged.set(idbItem.setId, idbItem);
      continue;
    }

    const sameData =
      lsItem.desiredCompleted === idbItem.desiredCompleted &&
      areActualFieldsEqual(lsItem.fields, idbItem.fields) &&
      (lsItem.status ?? 'pending') === (idbItem.status ?? 'pending');
    if (sameData) {
      const lsRev = lsItem.persistedRev ?? 0;
      const idbRev = idbItem.persistedRev ?? 0;
      merged.set(idbItem.setId, idbRev > lsRev ? idbItem : lsItem);
      continue;
    }

    const lsRev = lsItem.persistedRev ?? -1;
    const idbRev = idbItem.persistedRev ?? -1;
    if (lsRev !== idbRev) {
      merged.set(idbItem.setId, idbRev > lsRev ? idbItem : lsItem);
      continue;
    }

    const lsUpdated = lsItem.updatedAt ?? -1;
    const idbUpdated = idbItem.updatedAt ?? -1;
    if (lsUpdated !== idbUpdated) {
      merged.set(idbItem.setId, idbUpdated > lsUpdated ? idbItem : lsItem);
      continue;
    }

    merged.set(idbItem.setId, {
      ...lsItem,
      status: 'conflict',
    });
  }

  const drafts = Array.from(merged.values());
  const maxSeq = Math.max(ls.envelopeSeq ?? 0, idb.envelopeSeq ?? 0);
  return {
    drafts,
    envelopeSeq: maxSeq,
    source: drafts.length > 0 ? 'merged' : 'none',
    corrupted: ls.corrupted || idb.corrupted,
    error: ls.error ?? idb.error ?? null,
  };
}
