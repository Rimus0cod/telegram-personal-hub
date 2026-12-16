import type { QueryClient } from '@tanstack/react-query';
import { ApiError, MAX_SAFE_TIMESTAMP_MS } from '../../api/client';
import {
  addSessionSet,
  completeSessionSet,
  createOperationKey,
  deleteSessionSet,
  getSessionDetail,
  patchSessionSetActual,
  uncompleteSessionSet,
} from '../api';
import { workoutKeys } from '../queryKeys';
import type { AddSessionSetInput, SessionDetail, SessionSet } from '../types';
import {
  applyDraftsToSession,
  areActualFieldsEqual,
  clearPersistedQueue,
  extractActualFields,
  extractRejectedActualFields,
  hasServerDivergedFromBase,
  isBlockedDraftStatus,
  loadPersistedQueueDetailed,
  normalizeNotes,
  reconcileDraftSnapshots,
  savePersistedQueue,
  getDefaultStorage,
  type LocalStorageRetryKind,
  type PersistedSetDraft,
  type SetActualFieldKey,
  type SetActualFields,
  type SetConflictRecord,
  type SetDraftEntry,
  type SetValidationBlockedRecord,
  type StorageLike,
} from './autosaveQueue';
import {
  getDefaultRetryMetadataBackend,
  type DraftsReadResult,
  type RetryMetadataBackend,
  type RetryMetadataReadKind,
} from './retryMetadataStore';
import {
  applySetAddedToSession,
  applySetDeletedFromSession,
  applySetUpdateToSession,
  syncSessionCaches,
} from './sessionReducer';

export type GymSyncStatus =
  | 'saved'
  | 'saving'
  | 'offline_queued'
  | 'conflict'
  | 'error'
  | 'auth_expired';

export type SessionLifecycleState =
  | 'active'
  | 'closing_flushing'
  | 'closing_submitting'
  | 'closing_uncertain'
  | 'closed';

export interface UpdateSetFieldsOptions {
  immediate?: boolean;
}

export type ConflictResolution = 'keep_local' | 'accept_server' | 'discard_missing';

export type RetryMetadataHealth =
  | 'healthy'
  | 'transient_io_failed'
  | 'retry_metadata_unrecoverable';

export type CoordinatorCleanupState = 'idle' | 'pending' | 'failed' | 'completed';

export interface FlushResult {
  ok: boolean;
  reason?:
    | 'auth_expired'
    | 'conflict'
    | 'missing_on_server'
    | 'validation_blocked'
    | 'rate_limited'
    | 'retryable_error'
    | 'validation_error'
    | 'session_invalidated'
    | 'persistence_corrupted'
    | 'retry_metadata_unrecoverable'
    | 'controller_disposed'
    | 'error';
  errorMessage?: string;
}

export interface AddSetOptions {
  operationKey?: string;
  payload?: Omit<AddSessionSetInput, 'operation_key'>;
}

export interface AddSetExerciseState {
  status: 'in_flight' | 'failed_ambiguous' | 'failed_error';
  operationKey: string;
  errorMessage: string | null;
}

export interface DeleteSetState {
  status: 'deleting' | 'ambiguous_unresolved' | 'error';
  errorMessage: string | null;
}

export type AddSetResult =
  | { ok: true; set: SessionSet }
  | {
      ok: false;
      reason:
        | 'controller_disposed'
        | 'session_closing'
        | 'auth_expired'
        | 'session_invalidated'
        | 'rate_limited'
        | 'payload_mismatch'
        | 'persistence_corrupted'
        | 'retry_metadata_unrecoverable'
        | 'error';
      errorMessage: string;
    };

export type DeleteSetResult =
  | { ok: true; deleted: true }
  | {
      ok: false;
      reason:
        | 'controller_disposed'
        | 'session_closing'
        | 'set_in_flight'
        | 'set_blocked'
        | 'already_deleting'
        | 'auth_expired'
        | 'session_invalidated'
        | 'rate_limited'
        | 'persistence_corrupted'
        | 'retry_metadata_unrecoverable'
        | 'ambiguous_unresolved'
        | 'error';
      errorMessage: string;
    };

export interface GymControllerSnapshot {
  version: number;
  syncStatus: GymSyncStatus;
  lifecycleState: SessionLifecycleState;
  isClosing: boolean;
  retryMetadataHealth: RetryMetadataHealth;
  unrecoverableAcknowledged: boolean;
  retryBlockedReasonMessage: string | null;
  pendingCount: number;
  setErrors: Record<number, string>;
  conflicts: SetConflictRecord[];
  validationBlocked: SetValidationBlockedRecord[];
  persistenceError: string | null;
  isPersisted: boolean;
  isRateLimited: boolean;
  pausedUntilMs: number | null;
  addSetStateByExercise: Record<number, AddSetExerciseState>;
  deleteSetStateById: Record<number, DeleteSetState>;
  inFlightSetIds: number[];
  isDraftsHydrated: boolean;
}

export interface GymSessionControllerOptions {
  sessionId: number;
  queryClient: QueryClient;
  debounceMs?: number;
  maxConcurrent?: number;
  storage?: StorageLike | null;
  retryBackend?: RetryMetadataBackend | null;
  onSessionInvalidated?: () => void;
}

export const DEFAULT_DEBOUNCE_MS = 700;
/**
 * Maximum concurrent in-flight write requests for a single session.
 * Note: this is a concurrency cap, NOT a rate limiter. Backend rate limiting is
 * enforced by Redis token bucket `"write"` (60/min, 1/sec refill) and respected
 * authoritatively via HTTP 429 `Retry-After` (`rateLimitUntilMs`).
 */
export const DEFAULT_MAX_CONCURRENT = 2;
const BACKOFF_SCHEDULE_MS = [1500, 3000, 6000, 15000] as const;
const MIN_RETRY_AFTER_MS = 500;
const DEFAULT_RETRY_AFTER_MS = 2000;
const MAX_SETTIMEOUT_MS = 2_147_483_647;
const MAX_CONSECUTIVE_422_RECOVERIES = 4;

type RateLimitOutcome =
  | { kind: 'pause'; untilMs: number }
  | { kind: 'overflow'; errorMessage: string };

/**
 * Resolves an authoritative HTTP 429 Retry-After outcome without any arbitrary
 * 5-minute ceiling (N-03), while failing closed if the server value overflows safe
 * timestamp representation and never collapsing invalid headers to immediate retry.
 */
function resolveRateLimitOutcome(err: unknown, now = Date.now()): RateLimitOutcome {
  if (err instanceof ApiError && err.retryAfterStatus === 'overflow') {
    return {
      kind: 'overflow',
      errorMessage:
        'Сервер вернул слишком большой срок ожидания (Retry-After). Повторите позже.',
    };
  }

  const rawMs = err instanceof ApiError ? err.retryAfterMs : null;
  if (rawMs === null) {
    return { kind: 'pause', untilMs: now + DEFAULT_RETRY_AFTER_MS };
  }
  if (Number.isNaN(rawMs) || rawMs < 0) {
    // Invalid negative or NaN header must never cause an immediate retry.
    return { kind: 'pause', untilMs: now + DEFAULT_RETRY_AFTER_MS };
  }
  if (!Number.isFinite(rawMs)) {
    return {
      kind: 'overflow',
      errorMessage:
        'Сервер вернул слишком большой срок ожидания (Retry-After). Повторите позже.',
    };
  }

  const rounded = Math.round(rawMs);
  if (!Number.isSafeInteger(rounded)) {
    return {
      kind: 'overflow',
      errorMessage:
        'Сервер вернул слишком большой срок ожидания (Retry-After). Повторите позже.',
    };
  }

  const delayMs = Math.max(MIN_RETRY_AFTER_MS, rounded);
  const untilMs = now + delayMs;
  if (!Number.isFinite(untilMs) || !Number.isSafeInteger(untilMs) || untilMs > MAX_SAFE_TIMESTAMP_MS) {
    return {
      kind: 'overflow',
      errorMessage:
        'Сервер вернул слишком большой срок ожидания (Retry-After). Повторите позже.',
    };
  }

  return { kind: 'pause', untilMs };
}

interface InFlightOperation {
  setId: number;
  sentRev: number;
  promise: Promise<void>;
  owner: GymSessionController;
}

interface StructuralAddRecord {
  operationKey: string;
  exerciseId: number;
  payload: Omit<AddSessionSetInput, 'operation_key'>;
  payloadKey: string;
  status: 'in_flight' | 'confirmed' | 'failed_ambiguous' | 'failed_error';
  errorMessage: string | null;
  confirmedSet: SessionSet | null;
  promise: Promise<AddSetResult> | null;
}

interface StructuralDeleteRecord {
  setId: number;
  status: 'deleting' | 'confirmed' | 'ambiguous_unresolved' | 'error';
  errorMessage: string | null;
  promise: Promise<DeleteSetResult> | null;
}

interface PersistedStructuralAdd {
  operationKey: string;
  exerciseId: number;
  payload: Omit<AddSessionSetInput, 'operation_key'>;
  status: 'in_flight' | 'failed_ambiguous';
  errorMessage: string | null;
}

function parsePersistedStructuralAdds(
  extraFields: Record<string, unknown>,
): PersistedStructuralAdd[] {
  const raw = extraFields.pendingStructuralAdds;
  if (!Array.isArray(raw)) return [];
  const result: PersistedStructuralAdd[] = [];
  for (const item of raw) {
    if (!item || typeof item !== 'object') continue;
    const obj = item as Record<string, unknown>;
    if (
      typeof obj.operationKey !== 'string' ||
      !obj.operationKey ||
      typeof obj.exerciseId !== 'number' ||
      !Number.isFinite(obj.exerciseId) ||
      !obj.payload ||
      typeof obj.payload !== 'object'
    ) {
      continue;
    }
    const status = obj.status === 'in_flight' || obj.status === 'failed_ambiguous'
      ? obj.status
      : 'failed_ambiguous';
    result.push({
      operationKey: obj.operationKey,
      exerciseId: obj.exerciseId,
      payload: obj.payload as Omit<AddSessionSetInput, 'operation_key'>,
      status,
      errorMessage: typeof obj.errorMessage === 'string' ? obj.errorMessage : null,
    });
  }
  return result;
}

function canonicalAddSetPayloadKey(
  payload: Omit<AddSessionSetInput, 'operation_key'>,
): string {
  const entries = Object.entries(payload)
    .filter(([, value]) => value !== undefined)
    .sort(([a], [b]) => a.localeCompare(b));
  return JSON.stringify(Object.fromEntries(entries));
}

class SessionSyncCoordinator {
  readonly sessionId: number;
  activeController: GymSessionController | null = null;
  readonly inFlightBySetId = new Map<number, InFlightOperation>();
  readonly confirmedServerSets = new Map<number, SessionSet>();
  readonly structuralAdds = new Map<string, StructuralAddRecord>();
  readonly inFlightAddByExerciseId = new Map<number, string>();
  readonly latestFailedAddByExerciseId = new Map<number, string>();
  readonly confirmedAddedSets = new Map<number, { exerciseId: number; set: SessionSet }>();
  readonly structuralDeletes = new Map<number, StructuralDeleteRecord>();
  readonly confirmedDeletedSetIds = new Set<number>();
  readonly inFlightStructuralPromises = new Set<Promise<unknown>>();
  lifecycleState: SessionLifecycleState = 'active';
  closeAction: 'finish' | 'abandon' | null = null;

  rateLimitUntilMs: number | null = null;
  rateLimitMessage: string | null = null;
  rateLimitOverflowError: string | null = null;
  authExpired = false;
  sessionInvalidated = false;
  extraEnvelopeFields: Record<string, unknown> = {};

  retryBackend: RetryMetadataBackend;
  retryMetadataHydrated: boolean;
  retryMetadataHydrationPromise: Promise<void> | null = null;
  retryMetadataHealth: RetryMetadataHealth = 'healthy';
  unrecoverableAcknowledged = false;
  localStorageRetryKind: LocalStorageRetryKind = 'absent';
  idbRetryKind: RetryMetadataReadKind = 'unavailable';
  hasTransientReadError = false;
  hasTransientWriteFailure = false;
  hasLocalStorageCorruption = false;
  retryPersistenceError: string | null = null;
  retryWriteSeq = 0;
  readonly pendingMetadataOps = new Set<Promise<unknown>>();

  draftEnvelopeSeq = 0;
  latestDraftWriteSeq = 0;
  lastLocalStorageDraftOk = true;
  lastLocalStorageDraftError: string | null = null;
  lastIdbDraftOk = false;
  lastIdbDraftError: string | null = null;
  idbDraftsResult: DraftsReadResult | null = null;
  idbDraftsHydrated: boolean;
  private pendingIdbDraftWrite: {
    seq: number;
    drafts: PersistedSetDraft[];
    extraFields: Record<string, unknown>;
    updatedAt: number;
  } | null = null;
  private idbDraftWriterPromise: Promise<void> | null = null;

  cleanupState: CoordinatorCleanupState = 'idle';
  cleanupError: string | null = null;
  pendingCleanupTargets = {
    localStorage: false,
    retryMetadata: false,
    idbDrafts: false,
  };
  cleanupErrors: {
    localStorage?: string;
    retryMetadata?: string;
    idbDrafts?: string;
  } = {};
  private cleanupStorageRef: StorageLike | null | undefined = undefined;
  private cleanupInFlightPromise: Promise<boolean> | null = null;

  private nextOwnerToken = 0;
  private activeOwnerToken: number | null = null;

  constructor(sessionId: number, retryBackend?: RetryMetadataBackend | null) {
    this.sessionId = sessionId;
    this.retryBackend =
      retryBackend === undefined
        ? getDefaultRetryMetadataBackend()
        : (retryBackend ?? getDefaultRetryMetadataBackend());
    this.retryMetadataHydrated = !this.retryBackend.isAvailable();
    this.idbDraftsHydrated = !this.hasIdbDraftsBackend();
  }

  private isUnrecoverableKind(kind: LocalStorageRetryKind | RetryMetadataReadKind): boolean {
    return (
      kind === 'corrupted_record' ||
      kind === 'unknown_version' ||
      kind === 'invalid_timestamp'
    );
  }

  /**
   * Symmetrical F-02 / F-02-1 cross-storage corroboration matrix:
   * - Never transitions from `retry_metadata_unrecoverable` back to `healthy` or `transient_io_failed`.
   * - If EITHER storage is corrupted/unknown_version/invalid_timestamp -> `retry_metadata_unrecoverable`.
   * - If EITHER storage is `unavailable`, had `transient_read_error`, or write failure -> `transient_io_failed` (fail-closed).
   * - Only `healthy` when BOTH storages have been read as `absent` or `valid_deadline` without errors.
   */
  recomputeRetryMetadataHealth(): void {
    if (this.retryMetadataHealth === 'retry_metadata_unrecoverable') {
      return;
    }
    if (
      this.isUnrecoverableKind(this.localStorageRetryKind) ||
      this.isUnrecoverableKind(this.idbRetryKind)
    ) {
      this.retryMetadataHealth = 'retry_metadata_unrecoverable';
      return;
    }
    if (
      this.localStorageRetryKind === 'unavailable' ||
      this.idbRetryKind === 'unavailable' ||
      this.localStorageRetryKind === 'transient_read_error' ||
      this.idbRetryKind === 'transient_read_error' ||
      this.hasTransientReadError ||
      this.hasTransientWriteFailure
    ) {
      this.retryMetadataHealth = 'transient_io_failed';
      if (
        !this.retryPersistenceError &&
        (this.localStorageRetryKind === 'unavailable' ||
          this.retryMetadataHydrated ||
          !this.retryBackend.isAvailable())
      ) {
        this.retryPersistenceError =
          'Локальное хранилище ограничений недоступно. Автоматическая синхронизация приостановлена.';
      }
      return;
    }
    this.retryMetadataHealth = 'healthy';
    this.retryPersistenceError = null;
  }

  hasIdbDraftsBackend(): boolean {
    return Boolean(
      this.retryBackend.isAvailable() &&
        this.retryBackend.readDrafts &&
        this.retryBackend.writeDrafts &&
        this.retryBackend.removeDrafts,
    );
  }

  get retryPersistenceFailed(): boolean {
    return this.retryMetadataHealth !== 'healthy';
  }

  claimOwnership(controller: GymSessionController): number {
    const token = ++this.nextOwnerToken;
    this.activeOwnerToken = token;
    this.activeController = controller;
    return token;
  }

  isAuthorizedOwner(controller: GymSessionController, token: number): boolean {
    return this.activeController === controller && this.activeOwnerToken === token;
  }

  releaseOwnership(controller: GymSessionController, token: number): boolean {
    if (!this.isAuthorizedOwner(controller, token)) {
      return false;
    }
    this.activeController = null;
    this.activeOwnerToken = null;
    return true;
  }

  authorizeDestructiveClear(
    controller: GymSessionController,
    token: number,
    options: { forceClearStorage?: boolean; hasBlockedDrafts: boolean },
  ): boolean {
    if (!this.isAuthorizedOwner(controller, token)) {
      return false;
    }
    if (this.lifecycleState !== 'closed' && this.isMutationBlocked()) {
      return false;
    }
    return Boolean(options.forceClearStorage || !options.hasBlockedDrafts);
  }

  isSetInFlight(setId: number): boolean {
    return this.inFlightBySetId.has(setId);
  }

  isMutationBlocked(): boolean {
    return this.lifecycleState !== 'active';
  }

  isNetworkBlocked(): boolean {
    return (
      this.lifecycleState === 'closing_submitting' ||
      this.lifecycleState === 'closing_uncertain' ||
      this.lifecycleState === 'closed'
    );
  }

  trackMetadataOp<T>(promise: Promise<T>): Promise<T> {
    this.pendingMetadataOps.add(promise);
    return promise.finally(() => {
      this.pendingMetadataOps.delete(promise);
      maybeEvictCoordinator(this.sessionId);
    });
  }

  ensureRetryMetadataHydrated(): Promise<void> {
    if (this.retryMetadataHydrated) {
      return Promise.resolve();
    }
    if (!this.retryBackend.isAvailable()) {
      this.idbRetryKind = 'unavailable';
      this.retryMetadataHydrated = true;
      this.retryPersistenceError =
        this.retryPersistenceError ??
        'Локальное хранилище IndexedDB недоступно. Автоматическая синхронизация приостановлена.';
      this.recomputeRetryMetadataHealth();
      return Promise.resolve();
    }
    if (this.retryMetadataHydrationPromise) {
      return this.retryMetadataHydrationPromise;
    }

    const seqAtStart = this.retryWriteSeq;
    const readDraftsPromise: Promise<DraftsReadResult | null> = this.hasIdbDraftsBackend()
      ? this.retryBackend.readDrafts!(this.sessionId).catch((err) => ({
          available: true,
          found: false,
          corrupted: true,
          error:
            err instanceof Error && err.message
              ? err.message
              : 'Ошибка чтения черновиков из IndexedDB.',
          drafts: [],
          envelopeSeq: null,
        }))
      : Promise.resolve(null);

    const promise = Promise.all([this.retryBackend.read(this.sessionId), readDraftsPromise])
      .then(([res, draftsRes]) => {
        if (draftsRes !== null) {
          this.idbDraftsResult = draftsRes;
          if (draftsRes.envelopeSeq !== null) {
            this.draftEnvelopeSeq = Math.max(this.draftEnvelopeSeq, draftsRes.envelopeSeq);
          }
          this.idbDraftsHydrated = true;
        }
        if (res.kind === 'unavailable') {
          if (this.retryWriteSeq === seqAtStart) {
            this.idbRetryKind = 'unavailable';
          }
          this.hasTransientReadError = false;
          this.retryPersistenceError =
            res.error ??
            'Локальное хранилище IndexedDB недоступно. Автоматическая синхронизация приостановлена.';
          this.recomputeRetryMetadataHealth();
          return;
        }
        if (res.kind === 'absent') {
          if (this.retryWriteSeq === seqAtStart) {
            this.idbRetryKind = 'absent';
            this.hasTransientReadError = false;
            this.recomputeRetryMetadataHealth();
          }
          return;
        }

        if (res.kind === 'transient_read_error') {
          this.idbRetryKind = 'transient_read_error';
          this.hasTransientReadError = true;
          this.retryPersistenceError =
            res.error ?? 'Временная ошибка чтения метаданных Retry-After из IndexedDB.';
          this.recomputeRetryMetadataHealth();
          return;
        }

        if (
          res.kind === 'corrupted_record' ||
          res.kind === 'unknown_version' ||
          res.kind === 'invalid_timestamp'
        ) {
          this.idbRetryKind = res.kind;
          this.hasTransientReadError = false;
          this.retryPersistenceError =
            res.error ?? 'Повреждённые или неподдерживаемые метаданные Retry-After.';
          this.recomputeRetryMetadataHealth();
          return;
        }

        // res.kind === 'valid_deadline'
        this.idbRetryKind = 'valid_deadline';
        this.hasTransientReadError = false;
        if (res.metadata) {
          if (res.metadata.rateLimitOverflowError && !this.rateLimitOverflowError) {
            this.rateLimitOverflowError = res.metadata.rateLimitOverflowError;
          }
          if (res.metadata.rateLimitUntilMs !== null) {
            if (res.metadata.rateLimitUntilMs > Date.now()) {
              this.rateLimitUntilMs =
                this.rateLimitUntilMs !== null
                  ? Math.max(this.rateLimitUntilMs, res.metadata.rateLimitUntilMs)
                  : res.metadata.rateLimitUntilMs;
              if (res.metadata.rateLimitMessage && !this.rateLimitMessage) {
                this.rateLimitMessage = res.metadata.rateLimitMessage;
              }
            } else if (
              !res.metadata.rateLimitOverflowError &&
              this.retryWriteSeq === seqAtStart &&
              this.retryMetadataHealth !== 'retry_metadata_unrecoverable'
            ) {
              void this.trackMetadataOp(this.retryBackend.remove(this.sessionId));
            }
          }
        }
        this.recomputeRetryMetadataHealth();
      })
      .catch((err) => {
        this.idbRetryKind = 'transient_read_error';
        this.hasTransientReadError = true;
        this.retryPersistenceError =
          err instanceof Error && err.message
            ? err.message
            : 'Ошибка чтения метаданных Retry-After.';
        this.recomputeRetryMetadataHealth();
      })
      .finally(() => {
        this.retryMetadataHydrated = true;
        this.retryMetadataHydrationPromise = null;
        this.activeController?.onRetryMetadataHydrated();
        maybeEvictCoordinator(this.sessionId);
      });

    this.retryMetadataHydrationPromise = promise;
    return promise;
  }

  persistRetryMetadata(localStorageOk: boolean, localStorageError: string | null): void {
    void this.persistRetryMetadataAsync(localStorageOk, localStorageError);
  }

  async persistRetryMetadataAsync(
    localStorageOk: boolean,
    localStorageError: string | null,
    options: { allowExpiredRecord?: boolean } = {},
  ): Promise<boolean> {
    if (this.retryMetadataHealth === 'retry_metadata_unrecoverable') {
      return false;
    }

    const seq = ++this.retryWriteSeq;
    const rawUntilMs = this.rateLimitUntilMs;
    const untilMs =
      rawUntilMs !== null && (options.allowExpiredRecord || rawUntilMs > Date.now())
        ? rawUntilMs
        : null;
    const overflowErr = this.rateLimitOverflowError;
    const message =
      untilMs !== null || overflowErr !== null ? this.rateLimitMessage : null;

    if (untilMs === null && overflowErr === null) {
      if (this.hasTransientReadError) {
        return false;
      }
      if (this.retryBackend.isAvailable()) {
        const res = await this.trackMetadataOp(this.retryBackend.remove(this.sessionId));
        if (seq === this.retryWriteSeq) {
          if (!res.ok && !localStorageOk) {
            this.hasTransientWriteFailure = true;
            this.retryPersistenceError =
              res.error ??
              localStorageError ??
              'Не удалось подтвердить доступность хранилища.';
            this.recomputeRetryMetadataHealth();
            return false;
          }
          this.idbRetryKind = 'absent';
          this.hasTransientWriteFailure = false;
          this.recomputeRetryMetadataHealth();
        }
        return true;
      }
      if (!localStorageOk) {
        this.hasTransientWriteFailure = true;
        this.retryPersistenceError =
          localStorageError ?? 'Не удалось сохранить срок ожидания Retry-After.';
        this.recomputeRetryMetadataHealth();
        return false;
      }
      this.hasTransientWriteFailure = false;
      this.recomputeRetryMetadataHealth();
      return true;
    }

    if (!this.retryBackend.isAvailable()) {
      if (!localStorageOk) {
        this.hasTransientWriteFailure = true;
        this.retryPersistenceError =
          localStorageError ?? 'Не удалось сохранить срок ожидания Retry-After.';
        this.recomputeRetryMetadataHealth();
        return false;
      }
      this.localStorageRetryKind = 'valid_deadline';
      this.hasTransientWriteFailure = false;
      this.recomputeRetryMetadataHealth();
      return true;
    }

    const op = this.retryBackend
      .write(this.sessionId, {
        version: 1,
        sessionId: this.sessionId,
        rateLimitUntilMs: untilMs,
        rateLimitMessage: message,
        rateLimitOverflowError: overflowErr,
        updatedAt: Date.now(),
        writeSeq: seq,
      })
      .then((res) => {
        if (seq !== this.retryWriteSeq) return false;
        if (res.ok) {
          this.idbRetryKind = 'valid_deadline';
        }
        if (localStorageOk) {
          this.localStorageRetryKind = 'valid_deadline';
        }
        const persisted = res.ok || localStorageOk;
        if (!persisted) {
          this.hasTransientWriteFailure = true;
          this.retryPersistenceError =
            res.error ??
            localStorageError ??
            'Не удалось сохранить Retry-After ни в localStorage, ни в IndexedDB.';
        } else {
          this.hasTransientWriteFailure = false;
        }
        this.recomputeRetryMetadataHealth();
        this.activeController?.onRetryPersistenceStateChanged();
        return persisted;
      })
      .catch((err) => {
        if (seq !== this.retryWriteSeq) return false;
        if (!localStorageOk) {
          this.hasTransientWriteFailure = true;
          this.retryPersistenceError =
            err instanceof Error && err.message
              ? err.message
              : 'Ошибка сохранения Retry-After.';
          this.recomputeRetryMetadataHealth();
          this.activeController?.onRetryPersistenceStateChanged();
          return false;
        }
        this.localStorageRetryKind = 'valid_deadline';
        this.hasTransientWriteFailure = false;
        this.recomputeRetryMetadataHealth();
        this.activeController?.onRetryPersistenceStateChanged();
        return true;
      });

    return this.trackMetadataOp(op);
  }

  scheduleIdbDraftWrite(
    seq: number,
    drafts: PersistedSetDraft[],
    extraFields: Record<string, unknown> = {},
  ): void {
    if (
      this.lifecycleState === 'closed' ||
      this.cleanupState === 'pending' ||
      this.cleanupState === 'failed' ||
      !this.hasIdbDraftsBackend()
    ) {
      return;
    }
    this.pendingIdbDraftWrite = {
      seq,
      drafts: drafts.map((d) => ({
        ...d,
        fields: { ...d.fields },
        ...(d.baseServerFields ? { baseServerFields: { ...d.baseServerFields } } : {}),
        ...(d.rejectedFields ? { rejectedFields: [...d.rejectedFields] } : {}),
      })),
      extraFields: { ...extraFields },
      updatedAt: Date.now(),
    };
    if (this.idbDraftWriterPromise) {
      return;
    }

    const loop = (async () => {
      while (this.pendingIdbDraftWrite !== null) {
        const job = this.pendingIdbDraftWrite;
        this.pendingIdbDraftWrite = null;
        if (
          this.lifecycleState === 'closed' ||
          this.cleanupState === 'pending' ||
          this.cleanupState === 'failed'
        ) {
          break;
        }
        try {
          const hasExtraFields = Object.keys(job.extraFields).length > 0;
          const res =
            job.drafts.length === 0 && !hasExtraFields
              ? await this.retryBackend.removeDrafts!(this.sessionId)
              : await this.retryBackend.writeDrafts!(this.sessionId, {
                  version: 1,
                  sessionId: this.sessionId,
                  envelopeSeq: job.seq,
                  updatedAt: job.updatedAt,
                  drafts: job.drafts,
                  ...(hasExtraFields ? { extraFields: job.extraFields } : {}),
                });
          if (job.seq === this.latestDraftWriteSeq && this.pendingIdbDraftWrite === null) {
            this.lastIdbDraftOk = res.ok;
            this.lastIdbDraftError = res.error;
            this.activeController?.onDraftPersistenceStateChanged();
          }
        } catch (err) {
          if (job.seq === this.latestDraftWriteSeq && this.pendingIdbDraftWrite === null) {
            this.lastIdbDraftOk = false;
            this.lastIdbDraftError =
              err instanceof Error && err.message
                ? err.message
                : 'Ошибка записи черновиков в IndexedDB.';
            this.activeController?.onDraftPersistenceStateChanged();
          }
        }
      }
    })().finally(() => {
      this.idbDraftWriterPromise = null;
      maybeEvictCoordinator(this.sessionId);
    });

    this.idbDraftWriterPromise = this.trackMetadataOp(loop);
  }

  async waitForDraftWrites(): Promise<void> {
    if (this.idbDraftWriterPromise) {
      await this.idbDraftWriterPromise;
    }
  }

  async waitForAllInFlight(): Promise<void> {
    while (this.inFlightBySetId.size > 0 || this.inFlightStructuralPromises.size > 0) {
      const promises: Promise<unknown>[] = [
        ...Array.from(this.inFlightBySetId.values()).map((op) => op.promise),
        ...Array.from(this.inFlightStructuralPromises),
      ];
      await Promise.all(promises);
    }
  }

  hydratePersistedStructuralAdds(extraFields?: Record<string, unknown>): boolean {
    if (!extraFields) return false;
    const persistedAdds = parsePersistedStructuralAdds(extraFields);
    let hydratedAny = false;
    for (const item of persistedAdds) {
      if (!this.structuralAdds.has(item.operationKey)) {
        this.structuralAdds.set(item.operationKey, {
          operationKey: item.operationKey,
          exerciseId: item.exerciseId,
          payload: item.payload,
          payloadKey: canonicalAddSetPayloadKey(item.payload),
          status: 'failed_ambiguous',
          errorMessage:
            item.errorMessage ??
            'Предыдущая попытка добавить подход не получила подтверждения.',
          confirmedSet: null,
          promise: null,
        });
        this.latestFailedAddByExerciseId.set(item.exerciseId, item.operationKey);
        hydratedAny = true;
      }
    }
    if (hydratedAny) {
      this.syncStructuralAddsToEnvelope();
    }
    return hydratedAny;
  }

  syncStructuralAddsToEnvelope(): void {
    const pending: PersistedStructuralAdd[] = [];
    for (const rec of this.structuralAdds.values()) {
      if (rec.status === 'in_flight' || rec.status === 'failed_ambiguous') {
        pending.push({
          operationKey: rec.operationKey,
          exerciseId: rec.exerciseId,
          payload: rec.payload,
          status: rec.status,
          errorMessage: rec.errorMessage,
        });
      }
    }
    if (pending.length > 0) {
      this.extraEnvelopeFields = {
        ...this.extraEnvelopeFields,
        pendingStructuralAdds: pending,
      };
    } else if ('pendingStructuralAdds' in this.extraEnvelopeFields) {
      const nextExtra = { ...this.extraEnvelopeFields };
      delete nextExtra.pendingStructuralAdds;
      this.extraEnvelopeFields = nextExtra;
    }
  }

  hasPendingStructuralWork(): boolean {
    if (this.inFlightStructuralPromises.size > 0) return true;
    for (const addRec of this.structuralAdds.values()) {
      if (addRec.status === 'in_flight' || addRec.status === 'failed_ambiguous') {
        return true;
      }
    }
    for (const delRec of this.structuralDeletes.values()) {
      if (delRec.status === 'deleting' || delRec.status === 'ambiguous_unresolved') {
        return true;
      }
    }
    return false;
  }

  hasPendingOrFailedCleanup(): boolean {
    return (
      this.cleanupState === 'pending' ||
      this.cleanupState === 'failed' ||
      this.pendingCleanupTargets.localStorage ||
      this.pendingCleanupTargets.retryMetadata ||
      this.pendingCleanupTargets.idbDrafts
    );
  }

  canBeEvicted(): boolean {
    return (
      this.lifecycleState === 'closed' &&
      this.activeController === null &&
      this.inFlightBySetId.size === 0 &&
      this.inFlightStructuralPromises.size === 0 &&
      this.retryMetadataHydrationPromise === null &&
      this.pendingMetadataOps.size === 0 &&
      !this.hasPendingOrFailedCleanup()
    );
  }

  private updateCleanupSummary(): boolean {
    const remainingErrors = Object.values(this.cleanupErrors).filter(
      (msg): msg is string => Boolean(msg),
    );
    if (
      this.pendingCleanupTargets.localStorage ||
      this.pendingCleanupTargets.retryMetadata ||
      this.pendingCleanupTargets.idbDrafts
    ) {
      this.cleanupState = 'failed';
      this.cleanupError =
        remainingErrors[0] ?? 'Не удалось завершить очистку локальных данных тренировки.';
      return false;
    }
    this.cleanupState = this.lifecycleState === 'closed' ? 'completed' : 'idle';
    this.cleanupError = null;
    return true;
  }

  private runCleanupPass(storage?: StorageLike | null): Promise<boolean> {
    if (storage !== undefined) {
      this.cleanupStorageRef = storage;
    }
    if (this.cleanupState === 'completed' && !this.hasPendingOrFailedCleanup()) {
      return Promise.resolve(true);
    }
    if (this.cleanupInFlightPromise) {
      return this.cleanupInFlightPromise;
    }

    this.cleanupState = 'pending';
    const promise = (async (): Promise<boolean> => {
      // Wait for any active IDB draft writer before deleting drafts so an in-flight
      // write cannot re-create stale drafts after removeDrafts().
      await this.waitForDraftWrites();

      if (this.pendingCleanupTargets.localStorage) {
        const targetStorage =
          this.cleanupStorageRef !== undefined ? this.cleanupStorageRef : getDefaultStorage();
        const lsRes = clearPersistedQueue(this.sessionId, targetStorage);
        if (lsRes.ok) {
          this.pendingCleanupTargets.localStorage = false;
          delete this.cleanupErrors.localStorage;
        } else {
          this.cleanupErrors.localStorage =
            lsRes.error ?? 'Не удалось очистить localStorage.';
        }
      }

      if (this.pendingCleanupTargets.retryMetadata) {
        if (!this.retryBackend.isAvailable()) {
          this.cleanupErrors.retryMetadata =
            this.cleanupErrors.retryMetadata ?? 'IndexedDB недоступна для очистки метаданных.';
        } else {
          try {
            const res = await this.retryBackend.remove(this.sessionId);
            if (res.ok) {
              this.pendingCleanupTargets.retryMetadata = false;
              delete this.cleanupErrors.retryMetadata;
            } else {
              this.cleanupErrors.retryMetadata =
                res.error ?? 'Не удалось удалить метаданные Retry-After из IndexedDB.';
            }
          } catch (err) {
            this.cleanupErrors.retryMetadata =
              err instanceof Error && err.message
                ? err.message
                : 'Не удалось удалить метаданные Retry-After из IndexedDB.';
          }
        }
      }

      if (this.pendingCleanupTargets.idbDrafts) {
        if (!this.hasIdbDraftsBackend()) {
          this.cleanupErrors.idbDrafts =
            this.cleanupErrors.idbDrafts ?? 'IndexedDB недоступна для очистки черновиков.';
        } else {
          try {
            const res = await this.retryBackend.removeDrafts!(this.sessionId);
            if (res.ok) {
              this.pendingCleanupTargets.idbDrafts = false;
              delete this.cleanupErrors.idbDrafts;
            } else {
              this.cleanupErrors.idbDrafts =
                res.error ?? 'Не удалось удалить черновики из IndexedDB.';
            }
          } catch (err) {
            this.cleanupErrors.idbDrafts =
              err instanceof Error && err.message
                ? err.message
                : 'Не удалось удалить черновики из IndexedDB.';
          }
        }
      }

      return this.updateCleanupSummary();
    })().finally(() => {
      this.cleanupInFlightPromise = null;
      maybeEvictCoordinator(this.sessionId);
    });

    this.cleanupInFlightPromise = this.trackMetadataOp(promise);
    return this.cleanupInFlightPromise;
  }

  retryPendingCleanup(storage?: StorageLike | null): Promise<boolean> {
    if (this.cleanupState === 'idle') {
      return Promise.resolve(true);
    }
    return this.runCleanupPass(storage);
  }

  resetForConfirmedClose(storage?: StorageLike | null): { ok: boolean; error: string | null } {
    if (storage !== undefined) {
      this.cleanupStorageRef = storage;
    }
    if (this.cleanupState === 'completed' && !this.hasPendingOrFailedCleanup()) {
      return { ok: true, error: null };
    }
    if (this.cleanupState !== 'idle') {
      const targetStorage =
        this.cleanupStorageRef !== undefined ? this.cleanupStorageRef : getDefaultStorage();
      const lsRes = this.pendingCleanupTargets.localStorage
        ? clearPersistedQueue(this.sessionId, targetStorage)
        : { ok: true, error: null };
      if (lsRes.ok) {
        this.pendingCleanupTargets.localStorage = false;
        delete this.cleanupErrors.localStorage;
      } else {
        this.cleanupErrors.localStorage = lsRes.error ?? 'Не удалось очистить localStorage.';
      }
      void this.runCleanupPass(storage);
      return lsRes;
    }

    this.retryWriteSeq += 1;
    this.pendingIdbDraftWrite = null;
    this.draftEnvelopeSeq += 1;
    this.latestDraftWriteSeq = this.draftEnvelopeSeq;
    this.idbDraftsResult = null;
    this.rateLimitUntilMs = null;
    this.rateLimitMessage = null;
    this.rateLimitOverflowError = null;
    this.retryMetadataHealth = 'healthy';
    this.unrecoverableAcknowledged = false;
    this.localStorageRetryKind = 'absent';
    this.idbRetryKind = 'unavailable';
    this.hasTransientReadError = false;
    this.hasTransientWriteFailure = false;
    this.hasLocalStorageCorruption = false;
    this.retryPersistenceError = null;
    this.authExpired = false;
    this.sessionInvalidated = false;
    this.confirmedServerSets.clear();
    this.structuralAdds.clear();
    this.inFlightAddByExerciseId.clear();
    this.latestFailedAddByExerciseId.clear();
    this.confirmedAddedSets.clear();
    this.structuralDeletes.clear();
    this.confirmedDeletedSetIds.clear();
    this.extraEnvelopeFields = {};

    const targetStorage =
      storage !== undefined ? storage : getDefaultStorage();
    const lsRes = clearPersistedQueue(this.sessionId, targetStorage);
    if (!lsRes.ok) {
      this.pendingCleanupTargets.localStorage = true;
      this.cleanupErrors.localStorage = lsRes.error ?? 'Не удалось очистить localStorage.';
    } else {
      this.pendingCleanupTargets.localStorage = false;
      delete this.cleanupErrors.localStorage;
    }

    this.pendingCleanupTargets.retryMetadata = true;
    this.pendingCleanupTargets.idbDrafts = Boolean(this.retryBackend.removeDrafts);

    void this.runCleanupPass(targetStorage);
    return lsRes;
  }
}

const sessionCoordinators = new Map<number, SessionSyncCoordinator>();

function maybeEvictCoordinator(sessionId: number): boolean {
  const coordinator = sessionCoordinators.get(sessionId);
  if (!coordinator || !coordinator.canBeEvicted()) {
    return false;
  }
  sessionCoordinators.delete(sessionId);
  return true;
}

function getOrCreateCoordinator(
  sessionId: number,
  retryBackend?: RetryMetadataBackend | null,
): SessionSyncCoordinator {
  let existing = sessionCoordinators.get(sessionId);
  if (!existing) {
    existing = new SessionSyncCoordinator(sessionId, retryBackend);
    sessionCoordinators.set(sessionId, existing);
  } else if (retryBackend !== undefined) {
    const nextBackend = retryBackend ?? getDefaultRetryMetadataBackend();
    if (existing.retryBackend !== nextBackend) {
      existing.retryBackend = nextBackend;
      existing.retryMetadataHydrated = !nextBackend.isAvailable();
      existing.retryMetadataHydrationPromise = null;
    }
  }
  return existing;
}

function indexSessionSets(session: SessionDetail): Map<number, SessionSet> {
  const map = new Map<number, SessionSet>();
  for (const exercise of session.exercises) {
    for (const set of exercise.sets) {
      map.set(set.id, set);
    }
  }
  return map;
}

function getHttpStatus(err: unknown): number | null {
  if (err instanceof ApiError) return err.status;
  if (err && typeof err === 'object' && typeof (err as { status?: unknown }).status === 'number') {
    return (err as { status: number }).status;
  }
  return null;
}

function isRetryableNetworkOrServerError(err: unknown): boolean {
  if (err instanceof ApiError) {
    if (err.code === 'network' || err.code === 'timeout') return true;
    if (err.status !== null && err.status >= 500) return true;
    return false;
  }
  const status = getHttpStatus(err);
  return status === null || status >= 500;
}

export class GymSessionController {
  readonly sessionId: number;
  private coordinator: SessionSyncCoordinator;
  private readonly ownerToken: number;
  private queryClient: QueryClient;
  private debounceMs: number;
  private maxConcurrent: number;
  private storage: StorageLike | null;
  private onSessionInvalidated?: () => void;

  private serverSets = new Map<number, SessionSet>();
  private confirmedSets = new Map<number, SessionSet>();
  private drafts = new Map<number, SetDraftEntry>();
  private debounceTimers = new Map<number, ReturnType<typeof setTimeout>>();
  private inFlightBySetId = new Map<number, Promise<void>>();
  private awaitedCoordinatorOps = new WeakSet<Promise<void>>();
  private readyQueue: number[] = [];
  private consecutive422Count = new Map<number, number>();
  private preserveErrorAfterPartialRecovery = new Set<number>();

  // Unified session-level retry scheduler (F-05 / N-02 / N-03):
  // `rateLimitUntilMs` is authoritative from HTTP 429 Retry-After, persisted in
  // session-scoped storage, and can NEVER be shortened or cancelled by
  // online/visibilitychange/retryAll or another set's 200 OK.
  private sessionRetryTimer: ReturnType<typeof setTimeout> | null = null;
  private scheduledWakeAtMs: number | null = null;
  private rateLimitUntilMs: number | null = null;
  private backoffUntilMs: number | null = null;
  private sessionBackoffAttempts = 0;
  private lastRetryableReason: 'rate_limited' | 'retryable_error' | null = null;
  private lastRetryableMessage: string | null = null;

  private authExpired = false;
  private sessionInvalidated = false;
  private disposed = false;
  private hydrated = false;
  private persistenceCorrupted = false;

  private setErrors: Record<number, string> = {};
  private persistenceError: string | null = null;
  private isPersisted = true;
  private version = 0;
  private listeners = new Set<() => void>();
  private snapshotCache: GymControllerSnapshot | null = null;

  private onlineHandler: (() => void) | null = null;
  private visibilityHandler: (() => void) | null = null;

  constructor(options: GymSessionControllerOptions) {
    this.sessionId = options.sessionId;
    this.queryClient = options.queryClient;
    this.debounceMs = options.debounceMs ?? DEFAULT_DEBOUNCE_MS;
    this.maxConcurrent = Math.max(1, options.maxConcurrent ?? DEFAULT_MAX_CONCURRENT);
    this.storage = options.storage === undefined ? getDefaultStorage() : options.storage;
    this.onSessionInvalidated = options.onSessionInvalidated;
    this.coordinator = getOrCreateCoordinator(this.sessionId, options.retryBackend);
    this.ownerToken = this.coordinator.claimOwnership(this);
    this.hydrateCoordinatorFromStorage();
    if (!this.coordinator.retryMetadataHydrated) {
      void this.coordinator.ensureRetryMetadataHydrated();
    }
    this.attachGlobalListeners();
  }

  onRetryMetadataHydrated(): void {
    if (this.disposed) return;
    if (this.hydrated && this.coordinator.idbDraftsResult) {
      const lsLoaded = loadPersistedQueueDetailed(this.sessionId, this.storage);
      const reconciled = reconcileDraftSnapshots(lsLoaded, this.coordinator.idbDraftsResult);
      this.coordinator.draftEnvelopeSeq = Math.max(
        this.coordinator.draftEnvelopeSeq,
        reconciled.envelopeSeq,
      );
      if (this.applyPersistedDraftItems(reconciled.drafts)) {
        if (!reconciled.corrupted) {
          this.persistenceCorrupted = false;
          this.persistenceError = null;
        }
      }
      if (this.coordinator.hydratePersistedStructuralAdds(this.coordinator.idbDraftsResult.extraFields)) {
        if (!reconciled.corrupted) {
          this.persistenceCorrupted = false;
          this.persistenceError = null;
        }
      }
    }
    this.syncFromCoordinatorState(false);
    this.emit();
    this.pump();
  }

  onDraftPersistenceStateChanged(): void {
    if (this.disposed) return;
    const lsOk = this.coordinator.lastLocalStorageDraftOk;
    const idbOk = this.coordinator.hasIdbDraftsBackend() && this.coordinator.lastIdbDraftOk;
    this.isPersisted = lsOk || idbOk;
    if (this.isPersisted) {
      this.persistenceError = null;
    } else {
      this.persistenceError =
        this.coordinator.lastIdbDraftError ?? this.coordinator.lastLocalStorageDraftError;
    }
    this.emit();
  }

  onRetryPersistenceStateChanged(): void {
    if (this.disposed) return;
    if (this.isRetryPersistenceBlocked()) {
      this.clearSessionRetryTimer();
    }
    this.emit();
  }

  onLifecycleStateChanged(options: { clearInvalidated?: boolean } = {}): void {
    if (this.disposed) return;
    if (options.clearInvalidated) {
      this.sessionInvalidated = false;
    }
    if (this.coordinator.isNetworkBlocked()) {
      this.clearAllTimers();
      this.readyQueue = [];
    }
    this.emit();
  }

  /**
   * Explicit D-03 runtime persistence recovery:
   * Re-attempts persisting Retry-After metadata (and pending drafts) without reload.
   * Only clears `retryPersistenceFailed` after at least one persistent write succeeds,
   * while strictly preserving the original Retry-After deadline.
   */
  async recoverRetryPersistence(): Promise<boolean> {
    if (this.disposed) return false;
    if (this.coordinator.retryMetadataHealth === 'retry_metadata_unrecoverable') {
      // E-01: Unrecoverable/corrupted/unknown-version metadata MUST NOT be cleared
      // or unblocked by normal recovery.
      return false;
    }
    if (!this.coordinator.retryPersistenceFailed) {
      return true;
    }

    // Re-read localStorage & IndexedDB if previous failure came from a transient read error or unavailable storage
    if (
      this.coordinator.localStorageRetryKind === 'transient_read_error' ||
      this.coordinator.localStorageRetryKind === 'unavailable'
    ) {
      const reloaded = loadPersistedQueueDetailed(this.sessionId, this.storage);
      this.coordinator.localStorageRetryKind = reloaded.retryKind;
      if (reloaded.corrupted && !reloaded.storageError) {
        this.coordinator.hasLocalStorageCorruption = true;
        if (reloaded.error) {
          this.coordinator.retryPersistenceError = reloaded.error;
        }
      }
      if (reloaded.rateLimitOverflowError && !this.coordinator.rateLimitOverflowError) {
        this.coordinator.rateLimitOverflowError = reloaded.rateLimitOverflowError;
      }
      if (reloaded.rateLimitUntilMs !== null && reloaded.rateLimitUntilMs > Date.now()) {
        this.coordinator.rateLimitUntilMs = Math.max(
          this.coordinator.rateLimitUntilMs ?? 0,
          reloaded.rateLimitUntilMs,
        );
        if (reloaded.rateLimitMessage && !this.coordinator.rateLimitMessage) {
          this.coordinator.rateLimitMessage = reloaded.rateLimitMessage;
        }
      }
      this.coordinator.recomputeRetryMetadataHealth();
    }

    if (
      this.coordinator.hasTransientReadError ||
      this.coordinator.idbRetryKind === 'unavailable' ||
      this.coordinator.idbRetryKind === 'transient_read_error' ||
      !this.coordinator.retryMetadataHydrated
    ) {
      this.coordinator.retryMetadataHydrated = false;
      await this.coordinator.ensureRetryMetadataHydrated();
    }

    if (
      (this.coordinator.retryMetadataHealth as RetryMetadataHealth) ===
        'retry_metadata_unrecoverable' ||
      this.coordinator.hasTransientReadError ||
      this.coordinator.localStorageRetryKind === 'transient_read_error' ||
      this.coordinator.localStorageRetryKind === 'unavailable' ||
      this.coordinator.idbRetryKind === 'transient_read_error' ||
      this.coordinator.idbRetryKind === 'unavailable'
    ) {
      this.emit();
      return false;
    }

    const lsOk = this.persistDrafts();
    const persisted = await this.coordinator.persistRetryMetadataAsync(
      lsOk,
      this.persistenceError,
      { allowExpiredRecord: true },
    );

    if (!persisted || this.coordinator.retryPersistenceFailed) {
      this.emit();
      return false;
    }

    const now = Date.now();
    this.syncFromCoordinatorState(false);

    if (
      this.coordinator.rateLimitUntilMs !== null &&
      this.coordinator.rateLimitUntilMs <= now &&
      !this.isRateLimitOverflowBlocked()
    ) {
      this.rateLimitUntilMs = null;
      this.coordinator.rateLimitUntilMs = null;
      this.coordinator.rateLimitMessage = null;
      if (this.lastRetryableReason === 'rate_limited') {
        this.lastRetryableReason = null;
        this.lastRetryableMessage = null;
      }
      const cleanLsOk = this.persistDrafts();
      await this.coordinator.persistRetryMetadataAsync(cleanLsOk, this.persistenceError);
    }

    this.emit();
    if (this.getEffectivePauseUntil(now) !== null) {
      this.syncSessionRetryTimer();
    } else {
      this.pump();
    }
    return true;
  }

  /**
   * Explicit F-01 user warning acknowledgement for `retry_metadata_unrecoverable`:
   * Records only that the user acknowledged seeing the warning.
   * NEVER clears `retryMetadataHealth`, NEVER calls `pump()`, and NEVER
   * allows automatic retries or Finish while the server Retry-After is unknown.
   */
  acknowledgeUnrecoverableRetryMetadata(): boolean {
    if (
      this.disposed ||
      !this.coordinator.isAuthorizedOwner(this, this.ownerToken) ||
      this.coordinator.retryMetadataHealth !== 'retry_metadata_unrecoverable'
    ) {
      return false;
    }
    this.coordinator.unrecoverableAcknowledged = true;
    this.emit();
    return true;
  }

  private hydrateCoordinatorFromStorage(): void {
    const loaded = loadPersistedQueueDetailed(this.sessionId, this.storage);
    this.coordinator.localStorageRetryKind = loaded.retryKind;
    if (Object.keys(loaded.extraFields).length > 0) {
      this.coordinator.extraEnvelopeFields = {
        ...loaded.extraFields,
        ...this.coordinator.extraEnvelopeFields,
      };
    }
    if (loaded.corrupted) {
      this.persistenceCorrupted = true;
      this.coordinator.hasLocalStorageCorruption = true;
      this.persistenceError = loaded.error;
      if (loaded.error && !this.coordinator.retryPersistenceError) {
        this.coordinator.retryPersistenceError = loaded.error;
      }
    }
    if (loaded.rateLimitOverflowError) {
      this.coordinator.rateLimitOverflowError = loaded.rateLimitOverflowError;
    }
    const now = Date.now();
    if (loaded.rateLimitUntilMs !== null && loaded.rateLimitUntilMs > now) {
      this.coordinator.rateLimitUntilMs =
        this.coordinator.rateLimitUntilMs !== null
          ? Math.max(this.coordinator.rateLimitUntilMs, loaded.rateLimitUntilMs)
          : loaded.rateLimitUntilMs;
      if (loaded.rateLimitMessage) {
        this.coordinator.rateLimitMessage = loaded.rateLimitMessage;
      }
    }
    this.coordinator.recomputeRetryMetadataHealth();
    this.syncFromCoordinatorState(false);
  }

  private syncFromCoordinatorState(shouldEmit = true): void {
    const now = Date.now();
    if (this.coordinator.rateLimitUntilMs !== null && this.coordinator.rateLimitUntilMs > now) {
      this.rateLimitUntilMs =
        this.rateLimitUntilMs !== null
          ? Math.max(this.rateLimitUntilMs, this.coordinator.rateLimitUntilMs)
          : this.coordinator.rateLimitUntilMs;
      this.lastRetryableReason = 'rate_limited';
      this.lastRetryableMessage =
        this.coordinator.rateLimitMessage ?? this.lastRetryableMessage;
    } else if (this.coordinator.rateLimitUntilMs !== null && this.coordinator.rateLimitUntilMs <= now) {
      this.coordinator.rateLimitUntilMs = null;
      this.coordinator.rateLimitMessage = null;
    }
    if (this.coordinator.authExpired) {
      this.authExpired = true;
    }
    if (this.coordinator.sessionInvalidated) {
      this.sessionInvalidated = true;
    }
    if (this.isRateLimitActive(now) && !this.coordinator.rateLimitOverflowError) {
      this.syncSessionRetryTimer();
    }
    if (shouldEmit) {
      this.emit();
    }
  }

  isDisposed(): boolean {
    return this.disposed;
  }

  configure(options: {
    queryClient?: QueryClient;
    debounceMs?: number;
    maxConcurrent?: number;
    storage?: StorageLike | null;
    retryBackend?: RetryMetadataBackend | null;
    onSessionInvalidated?: () => void;
  }): void {
    if (this.disposed) return;
    if (options.queryClient) this.queryClient = options.queryClient;
    if (options.debounceMs !== undefined) this.debounceMs = options.debounceMs;
    if (options.maxConcurrent !== undefined) {
      this.maxConcurrent = Math.max(1, options.maxConcurrent);
    }
    if (options.storage !== undefined && options.storage !== this.storage) {
      this.storage = options.storage;
      this.hydrateCoordinatorFromStorage();
    }
    if (options.retryBackend !== undefined) {
      const nextBackend = options.retryBackend ?? getDefaultRetryMetadataBackend();
      if (this.coordinator.retryBackend !== nextBackend) {
        this.coordinator.retryBackend = nextBackend;
        this.coordinator.retryMetadataHydrated = !nextBackend.isAvailable();
        this.coordinator.retryMetadataHydrationPromise = null;
        if (!this.coordinator.retryMetadataHydrated) {
          void this.coordinator.ensureRetryMetadataHydrated();
        }
      }
    }
    if (options.onSessionInvalidated !== undefined) {
      this.onSessionInvalidated = options.onSessionInvalidated;
    }
  }

  private isRateLimitOverflowBlocked(): boolean {
    return this.coordinator.rateLimitOverflowError !== null;
  }

  private isRetryPersistenceBlocked(): boolean {
    return this.coordinator.retryPersistenceFailed;
  }

  private isRateLimitActive(now = Date.now()): boolean {
    const effectiveUntil = Math.max(
      this.rateLimitUntilMs ?? 0,
      this.coordinator.rateLimitUntilMs ?? 0,
    );
    return effectiveUntil > now;
  }

  private getEffectivePauseUntil(now = Date.now()): number | null {
    const rl = Math.max(this.rateLimitUntilMs ?? 0, this.coordinator.rateLimitUntilMs ?? 0);
    const activeRl = rl > now ? rl : 0;
    const bo = this.backoffUntilMs !== null && this.backoffUntilMs > now ? this.backoffUntilMs : 0;
    const maxUntil = Math.max(activeRl, bo);
    return maxUntil > now ? maxUntil : null;
  }

  /**
   * Single unified timer manager for the entire session (F-05 / N-02 / N-03).
   * Never spawns duplicate timers on repeated online/visibility/429 events,
   * and chunks delays > MAX_SETTIMEOUT_MS so long Retry-After deadlines never
   * overflow 32-bit setTimeout.
   */
  private syncSessionRetryTimer(): void {
    if (
      this.disposed ||
      this.authExpired ||
      this.sessionInvalidated ||
      this.coordinator.isNetworkBlocked() ||
      this.isRateLimitOverflowBlocked() ||
      this.isRetryPersistenceBlocked()
    ) {
      this.clearSessionRetryTimer();
      return;
    }

    const now = Date.now();
    const targetUntil = this.getEffectivePauseUntil(now);
    if (targetUntil === null) {
      this.clearSessionRetryTimer();
      return;
    }

    if (this.sessionRetryTimer !== null && this.scheduledWakeAtMs === targetUntil) {
      return;
    }

    this.clearSessionRetryTimer();
    this.scheduledWakeAtMs = targetUntil;
    const waitMs = Math.min(MAX_SETTIMEOUT_MS, Math.max(0, targetUntil - now));
    this.sessionRetryTimer = setTimeout(() => {
      this.sessionRetryTimer = null;
      this.scheduledWakeAtMs = null;
      if (
        this.disposed ||
        this.authExpired ||
        this.sessionInvalidated ||
        this.coordinator.isNetworkBlocked() ||
        this.isRateLimitOverflowBlocked() ||
        this.isRetryPersistenceBlocked()
      ) {
        return;
      }
      const wakeNow = Date.now();
      let clearedExpiredRateLimit = false;
      if (this.rateLimitUntilMs !== null && this.rateLimitUntilMs <= wakeNow) {
        this.rateLimitUntilMs = null;
        if (this.coordinator.rateLimitUntilMs !== null && this.coordinator.rateLimitUntilMs <= wakeNow) {
          this.coordinator.rateLimitUntilMs = null;
          this.coordinator.rateLimitMessage = null;
          clearedExpiredRateLimit = true;
        }
        if (this.lastRetryableReason === 'rate_limited') {
          this.lastRetryableReason = null;
          this.lastRetryableMessage = null;
        }
      }
      if (this.backoffUntilMs !== null && this.backoffUntilMs <= wakeNow) {
        this.backoffUntilMs = null;
        if (this.lastRetryableReason === 'retryable_error') {
          this.lastRetryableReason = null;
          this.lastRetryableMessage = null;
        }
      }
      if (clearedExpiredRateLimit && !this.persistenceCorrupted) {
        const lsOk = this.persistDrafts();
        this.coordinator.persistRetryMetadata(lsOk, this.persistenceError);
      }
      if (this.getEffectivePauseUntil(wakeNow) !== null) {
        this.syncSessionRetryTimer();
        return;
      }
      this.emit();
      this.pump();
    }, waitMs);
  }

  private attachGlobalListeners(): void {
    if (typeof window === 'undefined' || typeof document === 'undefined') return;
    this.onlineHandler = () => {
      if (this.disposed || this.authExpired || this.coordinator.isNetworkBlocked()) {
        return;
      }
      if (this.isRetryPersistenceBlocked()) {
        void this.recoverRetryPersistence();
        return;
      }
      // F-05: online event MUST NOT override an active server Retry-After pause.
      if (this.isRateLimitActive()) {
        this.syncSessionRetryTimer();
        return;
      }
      if (this.hasPendingDrafts()) {
        this.retryAll();
      }
    };
    this.visibilityHandler = () => {
      if (this.disposed || this.authExpired || this.coordinator.isNetworkBlocked()) {
        return;
      }
      if (document.visibilityState !== 'visible') return;
      if (this.isRetryPersistenceBlocked()) {
        void this.recoverRetryPersistence();
        return;
      }
      // F-05: visibilitychange MUST NOT override an active server Retry-After pause.
      if (this.isRateLimitActive()) {
        this.syncSessionRetryTimer();
        return;
      }
      if (this.hasPendingDrafts() && this.backoffUntilMs !== null) {
        this.retryAll();
      }
    };
    window.addEventListener('online', this.onlineHandler);
    document.addEventListener('visibilitychange', this.visibilityHandler);
  }

  private detachGlobalListeners(): void {
    if (typeof window !== 'undefined' && this.onlineHandler) {
      window.removeEventListener('online', this.onlineHandler);
      this.onlineHandler = null;
    }
    if (typeof document !== 'undefined' && this.visibilityHandler) {
      document.removeEventListener('visibilitychange', this.visibilityHandler);
      this.visibilityHandler = null;
    }
  }

  subscribe = (listener: () => void): (() => void) => {
    this.listeners.add(listener);
    return () => {
      this.listeners.delete(listener);
    };
  };

  private emit(): void {
    this.version += 1;
    this.snapshotCache = null;
    for (const listener of this.listeners) {
      listener();
    }
  }

  getSnapshot = (): GymControllerSnapshot => {
    if (this.snapshotCache) return this.snapshotCache;

    const conflicts: SetConflictRecord[] = [];
    const validationBlocked: SetValidationBlockedRecord[] = [];
    let pendingCount = 0;

    for (const draft of this.drafts.values()) {
      if (draft.status === 'conflict' || draft.status === 'missing_on_server') {
        conflicts.push({
          setId: draft.setId,
          reason: draft.status === 'missing_on_server' ? 'missing_on_server' : 'server_diverged',
          localFields: { ...draft.fields },
          localCompleted: draft.desiredCompleted,
          baseServerFields: { ...draft.baseServerFields },
          baseServerCompleted: draft.baseServerCompleted,
          currentServerSet: draft.lastServerSnapshot,
        });
      } else if (draft.status === 'validation_blocked') {
        validationBlocked.push({
          setId: draft.setId,
          localFields: { ...draft.fields },
          localCompleted: draft.desiredCompleted,
          errorMessage:
            draft.validationError ??
            this.setErrors[draft.setId] ??
            'Ошибка валидации подхода.',
          rejectedFields: [...draft.rejectedFields],
          currentServerSet: draft.lastServerSnapshot,
        });
      } else if (draft.localRev > draft.ackedRev) {
        pendingCount += 1;
      }
    }

    const addSetStateByExercise: Record<number, AddSetExerciseState> = {};
    for (const [exerciseId, opKey] of this.coordinator.inFlightAddByExerciseId.entries()) {
      addSetStateByExercise[exerciseId] = {
        status: 'in_flight',
        operationKey: opKey,
        errorMessage: null,
      };
    }
    for (const [exerciseId, opKey] of this.coordinator.latestFailedAddByExerciseId.entries()) {
      if (exerciseId in addSetStateByExercise) continue;
      const rec = this.coordinator.structuralAdds.get(opKey);
      if (rec && (rec.status === 'failed_ambiguous' || rec.status === 'failed_error')) {
        addSetStateByExercise[exerciseId] = {
          status: rec.status,
          operationKey: opKey,
          errorMessage: rec.errorMessage,
        };
      }
    }

    const deleteSetStateById: Record<number, DeleteSetState> = {};
    for (const [setId, delRec] of this.coordinator.structuralDeletes.entries()) {
      if (
        delRec.status === 'deleting' ||
        delRec.status === 'ambiguous_unresolved' ||
        delRec.status === 'error'
      ) {
        deleteSetStateById[setId] = {
          status: delRec.status,
          errorMessage: delRec.errorMessage,
        };
      }
    }

    const inFlightSetIds = Array.from(
      new Set<number>([
        ...this.inFlightBySetId.keys(),
        ...this.coordinator.inFlightBySetId.keys(),
      ]),
    );

    const hasStructuralInFlight = this.coordinator.inFlightStructuralPromises.size > 0;
    const hasStructuralErrors =
      Object.values(addSetStateByExercise).some(
        (s) => s.status === 'failed_ambiguous' || s.status === 'failed_error',
      ) ||
      Object.values(deleteSetStateById).some(
        (s) => s.status === 'ambiguous_unresolved' || s.status === 'error',
      );

    const now = Date.now();
    const pausedUntilMs = this.getEffectivePauseUntil(now);
    const isRateLimited = this.isRateLimitActive(now) || this.isRateLimitOverflowBlocked();
    const isOfflineQueued = pausedUntilMs !== null || this.sessionRetryTimer !== null;
    const hasErrors =
      Object.keys(this.setErrors).length > 0 ||
      validationBlocked.length > 0 ||
      this.isRateLimitOverflowBlocked() ||
      this.isRetryPersistenceBlocked() ||
      hasStructuralErrors;

    const syncStatus: GymSyncStatus = this.authExpired
      ? 'auth_expired'
      : conflicts.length > 0
        ? 'conflict'
        : validationBlocked.length > 0 ||
            this.isRateLimitOverflowBlocked() ||
            this.isRetryPersistenceBlocked()
          ? 'error'
          : isOfflineQueued && pendingCount > 0
            ? 'offline_queued'
            : this.inFlightBySetId.size > 0 ||
                this.coordinator.inFlightBySetId.size > 0 ||
                hasStructuralInFlight ||
                this.debounceTimers.size > 0 ||
                this.readyQueue.length > 0 ||
                pendingCount > 0
              ? 'saving'
              : hasErrors
                ? 'error'
                : 'saved';

    const retryBlockedReasonMessage =
      this.coordinator.retryMetadataHealth === 'retry_metadata_unrecoverable'
        ? 'Срок серверного ограничения Retry-After неизвестен. Автоматическая синхронизация приостановлена. Локальные изменения не будут отправлены до безопасного восстановления.'
        : this.coordinator.retryMetadataHealth === 'transient_io_failed'
          ? (this.coordinator.retryPersistenceError ??
            'Временная ошибка локального хранилища для ограничения Retry-After.')
          : null;

    this.snapshotCache = {
      version: this.version,
      syncStatus,
      lifecycleState: this.coordinator.lifecycleState,
      isClosing: this.coordinator.isMutationBlocked(),
      retryMetadataHealth: this.coordinator.retryMetadataHealth,
      unrecoverableAcknowledged: this.coordinator.unrecoverableAcknowledged,
      retryBlockedReasonMessage,
      pendingCount,
      setErrors: { ...this.setErrors },
      conflicts,
      validationBlocked,
      persistenceError:
        this.coordinator.retryPersistenceError ??
        this.coordinator.rateLimitOverflowError ??
        this.persistenceError,
      isPersisted: this.isPersisted,
      isRateLimited,
      pausedUntilMs,
      addSetStateByExercise,
      deleteSetStateById,
      inFlightSetIds,
      isDraftsHydrated: this.hydrated && this.coordinator.idbDraftsHydrated,
    };
    return this.snapshotCache;
  };

  private hasPendingDrafts(): boolean {
    for (const draft of this.drafts.values()) {
      if (draft.status === 'pending' && draft.localRev > draft.ackedRev) {
        return true;
      }
    }
    return false;
  }

  private hasBlockedDrafts(): boolean {
    for (const draft of this.drafts.values()) {
      if (isBlockedDraftStatus(draft.status)) {
        return true;
      }
    }
    return false;
  }

  private persistDrafts(): boolean {
    const now = Date.now();
    const toPersist: PersistedSetDraft[] = [];
    for (const draft of this.drafts.values()) {
      if (draft.status !== 'pending' || draft.localRev > draft.ackedRev) {
        toPersist.push({
          setId: draft.setId,
          fields: { ...draft.fields },
          desiredCompleted: draft.desiredCompleted,
          baseServerFields: { ...draft.baseServerFields },
          baseServerCompleted: draft.baseServerCompleted,
          status: draft.status,
          persistedRev: draft.localRev,
          updatedAt: now,
          ...(draft.validationError !== null ? { validationError: draft.validationError } : {}),
          ...(draft.rejectedFields.length > 0 ? { rejectedFields: [...draft.rejectedFields] } : {}),
        });
      }
    }
    const seq = ++this.coordinator.draftEnvelopeSeq;
    this.coordinator.latestDraftWriteSeq = seq;
    const effectiveRateLimitUntil = Math.max(
      this.rateLimitUntilMs ?? 0,
      this.coordinator.rateLimitUntilMs ?? 0,
    );
    const result = savePersistedQueue(this.sessionId, toPersist, this.storage, {
      envelopeSeq: seq,
      rateLimitUntilMs: effectiveRateLimitUntil > now ? effectiveRateLimitUntil : null,
      rateLimitMessage: this.coordinator.rateLimitMessage ?? this.lastRetryableMessage,
      rateLimitOverflowError: this.coordinator.rateLimitOverflowError,
      extraFields: this.coordinator.extraEnvelopeFields,
    });
    this.coordinator.lastLocalStorageDraftOk = result.ok;
    this.coordinator.lastLocalStorageDraftError = result.error;

    if (this.coordinator.hasIdbDraftsBackend()) {
      this.coordinator.scheduleIdbDraftWrite(
        seq,
        toPersist,
        this.coordinator.extraEnvelopeFields,
      );
      // Honest durability: while localStorage failed, isPersisted stays false until
      // IndexedDB commits `seq` (updated asynchronously via onDraftPersistenceStateChanged).
      this.isPersisted = result.ok;
    } else {
      this.isPersisted = result.ok;
    }
    this.persistenceError = result.error;
    return result.ok;
  }

  private applyPersistedDraftItems(items: readonly PersistedSetDraft[]): boolean {
    let changed = false;
    for (const item of items) {
      if (this.drafts.has(item.setId)) continue;
      const serverSet =
        this.coordinator.confirmedServerSets.get(item.setId) ??
        this.serverSets.get(item.setId) ??
        null;
      const initialRev = Math.max(1, item.persistedRev ?? 1);

      if (!serverSet) {
        this.drafts.set(item.setId, {
          setId: item.setId,
          localRev: initialRev,
          ackedRev: 0,
          fields: { ...item.fields },
          desiredCompleted: item.desiredCompleted,
          baseServerFields: item.baseServerFields
            ? { ...item.baseServerFields }
            : { ...item.fields },
          baseServerCompleted: item.baseServerCompleted ?? false,
          lastServerSnapshot: null,
          status: 'missing_on_server',
          validationError: item.validationError ?? null,
          rejectedFields: item.rejectedFields ? [...item.rejectedFields] : [],
        });
        changed = true;
        continue;
      }

      if (item.status === 'validation_blocked') {
        this.drafts.set(item.setId, {
          setId: item.setId,
          localRev: initialRev,
          ackedRev: 0,
          fields: { ...item.fields },
          desiredCompleted: item.desiredCompleted,
          baseServerFields: item.baseServerFields
            ? { ...item.baseServerFields }
            : extractActualFields(serverSet),
          baseServerCompleted: item.baseServerCompleted ?? serverSet.completed,
          lastServerSnapshot: serverSet,
          status: 'validation_blocked',
          validationError: item.validationError ?? 'Ошибка валидации подхода.',
          rejectedFields: item.rejectedFields ? [...item.rejectedFields] : [],
        });
        if (item.validationError) {
          this.setErrors = { ...this.setErrors, [item.setId]: item.validationError };
        }
        changed = true;
        continue;
      }

      const serverFields = extractActualFields(serverSet);
      const alreadyMatchesServer =
        item.desiredCompleted === serverSet.completed &&
        areActualFieldsEqual(item.fields, serverFields);
      if (alreadyMatchesServer) {
        changed = true;
        continue;
      }

      const baseFields = item.baseServerFields ?? serverFields;
      const baseCompleted = item.baseServerCompleted ?? serverSet.completed;
      const setInFlight = this.coordinator.isSetInFlight(item.setId);
      const diverged =
        !setInFlight &&
        (item.status === 'conflict' ||
          (item.baseServerFields !== undefined &&
            hasServerDivergedFromBase(baseFields, baseCompleted, serverSet)));

      this.drafts.set(item.setId, {
        setId: item.setId,
        localRev: initialRev,
        ackedRev: 0,
        fields: { ...item.fields },
        desiredCompleted: item.desiredCompleted,
        baseServerFields: { ...baseFields },
        baseServerCompleted: baseCompleted,
        lastServerSnapshot: serverSet,
        status: diverged ? 'conflict' : 'pending',
        validationError: item.validationError ?? null,
        rejectedFields: item.rejectedFields ? [...item.rejectedFields] : [],
      });
      changed = true;
      if (!diverged) {
        this.enqueueReady(item.setId);
      }
    }
    return changed;
  }

  syncServerSession(session: SessionDetail): void {
    if (session.id !== this.sessionId || this.disposed) return;

    const incomingSets = indexSessionSets(session);
    const wasHydrated = this.hydrated;

    for (const [setId, incoming] of incomingSets.entries()) {
      if (this.coordinator.confirmedDeletedSetIds.has(setId)) {
        continue;
      }
      if (this.coordinator.confirmedAddedSets.has(setId)) {
        this.coordinator.confirmedAddedSets.delete(setId);
      }
      const confirmed =
        this.confirmedSets.get(setId) ?? this.coordinator.confirmedServerSets.get(setId);
      if (confirmed) {
        if (
          confirmed.completed === incoming.completed &&
          areActualFieldsEqual(extractActualFields(confirmed), extractActualFields(incoming))
        ) {
          this.confirmedSets.delete(setId);
          this.coordinator.confirmedServerSets.delete(setId);
          this.serverSets.set(setId, incoming);
        } else {
          this.serverSets.set(setId, confirmed);
        }
      } else {
        this.serverSets.set(setId, incoming);
      }
    }
    for (const [addedId, addedEntry] of this.coordinator.confirmedAddedSets.entries()) {
      if (
        !this.coordinator.confirmedDeletedSetIds.has(addedId) &&
        !this.serverSets.has(addedId)
      ) {
        this.serverSets.set(addedId, addedEntry.set);
      }
    }
    for (const setId of Array.from(this.serverSets.keys())) {
      if (
        this.coordinator.confirmedDeletedSetIds.has(setId) ||
        (!incomingSets.has(setId) &&
          !this.confirmedSets.has(setId) &&
          !this.coordinator.confirmedAddedSets.has(setId))
      ) {
        this.serverSets.delete(setId);
      }
    }

    let changed = false;

    if (!wasHydrated) {
      this.hydrated = true;
      const loaded = loadPersistedQueueDetailed(this.sessionId, this.storage);
      this.coordinator.localStorageRetryKind = loaded.retryKind;
      const reconciled = this.coordinator.idbDraftsHydrated
        ? reconcileDraftSnapshots(loaded, this.coordinator.idbDraftsResult)
        : {
            drafts: loaded.drafts,
            envelopeSeq: loaded.envelopeSeq ?? 0,
            source: loaded.drafts.length > 0 ? ('localStorage' as const) : ('none' as const),
            corrupted: loaded.corrupted,
            error: loaded.error,
          };
      this.coordinator.draftEnvelopeSeq = Math.max(
        this.coordinator.draftEnvelopeSeq,
        reconciled.envelopeSeq,
      );
      if (Object.keys(loaded.extraFields).length > 0) {
        this.coordinator.extraEnvelopeFields = {
          ...loaded.extraFields,
          ...this.coordinator.extraEnvelopeFields,
        };
        if (this.coordinator.hydratePersistedStructuralAdds(loaded.extraFields)) {
          changed = true;
        }
      }
      if (
        this.coordinator.idbDraftsHydrated &&
        this.coordinator.hydratePersistedStructuralAdds(
          this.coordinator.idbDraftsResult?.extraFields,
        )
      ) {
        changed = true;
      }
      if (reconciled.corrupted) {
        this.persistenceCorrupted = true;
        this.coordinator.hasLocalStorageCorruption = loaded.corrupted;
        this.persistenceError = reconciled.error;
        changed = true;
      }
      if (loaded.rateLimitOverflowError) {
        this.coordinator.rateLimitOverflowError = loaded.rateLimitOverflowError;
        changed = true;
      }
      const now = Date.now();
      if (loaded.rateLimitUntilMs !== null && loaded.rateLimitUntilMs > now) {
        this.coordinator.rateLimitUntilMs =
          this.coordinator.rateLimitUntilMs !== null
            ? Math.max(this.coordinator.rateLimitUntilMs, loaded.rateLimitUntilMs)
            : loaded.rateLimitUntilMs;
        if (loaded.rateLimitMessage) {
          this.coordinator.rateLimitMessage = loaded.rateLimitMessage;
        }
        this.syncFromCoordinatorState(false);
        changed = true;
      }
      this.coordinator.recomputeRetryMetadataHealth();
      if (this.applyPersistedDraftItems(reconciled.drafts)) {
        changed = true;
      }
      if (changed && !this.persistenceCorrupted) {
        this.persistDrafts();
      }
    } else {
      for (const draft of this.drafts.values()) {
        if (this.inFlightBySetId.has(draft.setId) || this.coordinator.isSetInFlight(draft.setId)) {
          continue;
        }
        const serverSet = this.serverSets.get(draft.setId) ?? null;
        if (!serverSet) {
          if (draft.status !== 'missing_on_server') {
            this.clearDebounceTimer(draft.setId);
            this.removeFromReadyQueue(draft.setId);
            draft.lastServerSnapshot = null;
            draft.status = 'missing_on_server';
            changed = true;
          }
          continue;
        }

        draft.lastServerSnapshot = serverSet;
        if (draft.status === 'pending' && draft.localRev > draft.ackedRev) {
          const diverged = hasServerDivergedFromBase(
            draft.baseServerFields,
            draft.baseServerCompleted,
            serverSet,
          );
          if (diverged) {
            const alreadyMatchesServer =
              draft.desiredCompleted === serverSet.completed &&
              areActualFieldsEqual(draft.fields, extractActualFields(serverSet));
            if (!alreadyMatchesServer) {
              this.clearDebounceTimer(draft.setId);
              this.removeFromReadyQueue(draft.setId);
              draft.status = 'conflict';
              changed = true;
            }
          }
        }
      }
      if (changed) {
        this.persistDrafts();
      }
    }

    if (changed || !wasHydrated) {
      this.emit();
    }
    this.pump();
  }

  getEffectiveSession(session: SessionDetail): SessionDetail {
    let baseSession = session;
    if (this.coordinator.confirmedDeletedSetIds.size > 0) {
      for (const deletedId of this.coordinator.confirmedDeletedSetIds) {
        baseSession = applySetDeletedFromSession(baseSession, deletedId);
      }
    }
    if (this.coordinator.confirmedAddedSets.size > 0) {
      for (const addedEntry of this.coordinator.confirmedAddedSets.values()) {
        if (!this.coordinator.confirmedDeletedSetIds.has(addedEntry.set.id)) {
          baseSession = applySetAddedToSession(
            baseSession,
            addedEntry.exerciseId,
            addedEntry.set,
          );
        }
      }
    }
    if (this.confirmedSets.size > 0) {
      for (const confirmed of this.confirmedSets.values()) {
        if (!this.coordinator.confirmedDeletedSetIds.has(confirmed.id)) {
          baseSession = applySetUpdateToSession(baseSession, confirmed);
        }
      }
    }
    return applyDraftsToSession(baseSession, this.drafts);
  }

  private clearDebounceTimer(setId: number): void {
    const existing = this.debounceTimers.get(setId);
    if (existing !== undefined) {
      clearTimeout(existing);
      this.debounceTimers.delete(setId);
    }
  }

  private clearSessionRetryTimer(): void {
    if (this.sessionRetryTimer !== null) {
      clearTimeout(this.sessionRetryTimer);
      this.sessionRetryTimer = null;
    }
    this.scheduledWakeAtMs = null;
  }

  private enqueueReady(setId: number): void {
    if (!this.readyQueue.includes(setId)) {
      this.readyQueue.push(setId);
    }
  }

  private removeFromReadyQueue(setId: number): void {
    const idx = this.readyQueue.indexOf(setId);
    if (idx !== -1) {
      this.readyQueue.splice(idx, 1);
    }
  }

  private applyRateLimitError(err: unknown, message: string): void {
    const now = Date.now();
    const outcome = resolveRateLimitOutcome(err, now);
    if (outcome.kind === 'overflow') {
      this.coordinator.rateLimitOverflowError = outcome.errorMessage;
      this.lastRetryableReason = 'rate_limited';
      this.lastRetryableMessage = outcome.errorMessage;
      this.clearSessionRetryTimer();
      const lsOk = this.persistDrafts();
      this.coordinator.persistRetryMetadata(lsOk, this.persistenceError);
      this.emit();
      return;
    }

    const targetUntil = outcome.untilMs;
    // Never shorten an already-active authoritative Retry-After window (F-05 / N-02 / N-03).
    const mergedUntil = Math.max(
      this.rateLimitUntilMs ?? 0,
      this.coordinator.rateLimitUntilMs ?? 0,
      targetUntil,
    );
    this.rateLimitUntilMs = mergedUntil;
    this.coordinator.rateLimitUntilMs = mergedUntil;
    this.coordinator.rateLimitMessage = message;
    this.lastRetryableReason = 'rate_limited';
    this.lastRetryableMessage = message;
    const lsOk = this.persistDrafts();
    this.coordinator.persistRetryMetadata(lsOk, this.persistenceError);
    this.syncSessionRetryTimer();
    this.emit();
  }

  private applyBackoffPause(delayMs: number, message: string): void {
    const now = Date.now();
    const targetUntil = now + delayMs;
    this.backoffUntilMs =
      this.backoffUntilMs !== null ? Math.max(this.backoffUntilMs, targetUntil) : targetUntil;
    if (!this.isRateLimitActive(now)) {
      this.lastRetryableReason = 'retryable_error';
      this.lastRetryableMessage = message;
    }
    this.syncSessionRetryTimer();
    this.emit();
  }

  private watchCoordinatorInFlight(setId: number, op: InFlightOperation): void {
    if (this.awaitedCoordinatorOps.has(op.promise)) return;
    this.awaitedCoordinatorOps.add(op.promise);
    void op.promise.finally(() => {
      if (!this.disposed) {
        this.onCoordinatorInFlightSettled(setId);
      }
    });
  }

  private onCoordinatorInFlightSettled(setId: number): void {
    if (this.disposed || this.authExpired || this.sessionInvalidated) return;
    const draft = this.drafts.get(setId);
    if (
      draft &&
      draft.status === 'pending' &&
      draft.localRev > draft.ackedRev &&
      !this.debounceTimers.has(setId)
    ) {
      this.enqueueReady(setId);
    }
    this.emit();
    this.pump();
  }

  private handleExternalSetSuccess(setId: number, updatedSet: SessionSet): void {
    if (this.disposed) return;
    this.serverSets.set(setId, updatedSet);
    this.confirmedSets.set(setId, updatedSet);
    this.consecutive422Count.delete(setId);
    this.sessionBackoffAttempts = 0;

    const latestDraft = this.drafts.get(setId);
    if (latestDraft) {
      const matchesUpdated =
        latestDraft.desiredCompleted === updatedSet.completed &&
        areActualFieldsEqual(latestDraft.fields, extractActualFields(updatedSet));
      latestDraft.baseServerFields = extractActualFields(updatedSet);
      latestDraft.baseServerCompleted = updatedSet.completed;
      latestDraft.lastServerSnapshot = updatedSet;
      if (matchesUpdated && latestDraft.status === 'pending') {
        latestDraft.ackedRev = latestDraft.localRev;
        this.drafts.delete(setId);
      }
    }
    this.persistDrafts();
    this.emit();
  }

  private handleExternalSet422(
    setId: number,
    sentFields: SetActualFields,
    sentCompleted: boolean,
    err: unknown,
  ): void {
    if (this.disposed) return;
    const currentDraft = this.drafts.get(setId);
    if (!currentDraft) return;
    const hasNewerLocalEdits =
      currentDraft.desiredCompleted !== sentCompleted ||
      !areActualFieldsEqual(currentDraft.fields, sentFields);
    if (hasNewerLocalEdits) {
      this.persistDrafts();
      if (currentDraft.status === 'pending') {
        this.enqueueReady(setId);
      }
      this.emit();
      return;
    }
    this.process422ForDraft(setId, currentDraft, sentFields, sentCompleted, err);
  }

  private handleExternalSetMissing(setId: number): void {
    if (this.disposed) return;
    const currentDraft = this.drafts.get(setId);
    if (currentDraft) {
      currentDraft.status = 'missing_on_server';
      currentDraft.lastServerSnapshot = null;
    }
    this.removeFromReadyQueue(setId);
    this.persistDrafts();
    this.onSessionInvalidated?.();
    this.emit();
  }

  private handleExternalRetryableError(err: unknown): void {
    if (this.disposed) return;
    const attempt = this.sessionBackoffAttempts;
    this.sessionBackoffAttempts += 1;
    const delay = BACKOFF_SCHEDULE_MS[Math.min(attempt, BACKOFF_SCHEDULE_MS.length - 1)];
    const message =
      err instanceof Error && err.message ? err.message : 'Ошибка сети при сохранении.';
    this.persistDrafts();
    this.applyBackoffPause(delay, message);
  }

  private pump(): void {
    if (
      this.disposed ||
      this.authExpired ||
      this.sessionInvalidated ||
      this.coordinator.isNetworkBlocked() ||
      this.isRateLimitOverflowBlocked() ||
      this.isRetryPersistenceBlocked()
    ) {
      return;
    }
    if (!this.coordinator.retryMetadataHydrated) {
      void this.coordinator.ensureRetryMetadataHydrated();
      return;
    }
    const now = Date.now();
    if (this.getEffectivePauseUntil(now) !== null) {
      this.syncSessionRetryTimer();
      return;
    }

    const blockedInFlight = new Set<number>();
    while (
      this.coordinator.inFlightBySetId.size < this.maxConcurrent &&
      this.readyQueue.length > 0
    ) {
      const nextIndex = this.readyQueue.findIndex((id) => {
        if (this.coordinator.isSetInFlight(id) || blockedInFlight.has(id)) return false;
        if (this.coordinator.confirmedDeletedSetIds.has(id)) return false;
        const delState = this.coordinator.structuralDeletes.get(id);
        if (delState && (delState.status === 'deleting' || delState.status === 'ambiguous_unresolved')) {
          return false;
        }
        return true;
      });
      if (nextIndex === -1) break;
      const [setId] = this.readyQueue.splice(nextIndex, 1);
      const draft = this.drafts.get(setId);
      if (!draft || draft.status !== 'pending' || draft.localRev <= draft.ackedRev) {
        continue;
      }
      void this.executeSetRequest(setId);
    }

    // If any pending queued sets are waiting on an in-flight operation from a
    // disposed predecessor controller, watch that operation so we pump as soon as it settles.
    for (const setId of this.readyQueue) {
      const op = this.coordinator.inFlightBySetId.get(setId);
      if (op && op.owner !== this) {
        this.watchCoordinatorInFlight(setId, op);
      }
    }
  }

  private process422ForDraft(
    setId: number,
    currentDraft: SetDraftEntry,
    snapshotFields: SetActualFields,
    snapshotDesiredCompleted: boolean,
    err: unknown,
  ): void {
    const message =
      err instanceof Error && err.message ? err.message : 'Некорректные значения подхода.';
    const rawDetail = err instanceof ApiError ? err.detail : null;
    const rejectedFields = extractRejectedActualFields(rawDetail);
    const confirmedServer = this.serverSets.get(setId) ?? currentDraft.lastServerSnapshot;
    const serverFields = confirmedServer
      ? extractActualFields(confirmedServer)
      : currentDraft.baseServerFields;
    const serverCompleted = confirmedServer
      ? confirmedServer.completed
      : currentDraft.baseServerCompleted;

    const attempts422 = (this.consecutive422Count.get(setId) ?? 0) + 1;
    this.consecutive422Count.set(setId, attempts422);

    // F-06: Field-level recovery when FastAPI/Pydantic unambiguously names rejected field(s).
    if (rejectedFields.length > 0 && attempts422 <= MAX_CONSECUTIVE_422_RECOVERIES) {
      const recoveredFields: SetActualFields = { ...snapshotFields };
      for (const field of rejectedFields) {
        (recoveredFields as Record<SetActualFieldKey, number | string | null>)[field] =
          serverFields[field];
      }

      const payloadActuallyChanged = !areActualFieldsEqual(recoveredFields, snapshotFields);
      const hasRemainingValidChanges =
        !areActualFieldsEqual(recoveredFields, serverFields) ||
        snapshotDesiredCompleted !== serverCompleted;

      if (payloadActuallyChanged && hasRemainingValidChanges) {
        // Roll back ONLY rejected field(s), keep remaining valid fields, and send as a new revision!
        currentDraft.fields = recoveredFields;
        currentDraft.localRev += 1;
        currentDraft.status = 'pending';
        currentDraft.validationError = message;
        currentDraft.rejectedFields = rejectedFields;
        this.setErrors = { ...this.setErrors, [setId]: message };
        this.preserveErrorAfterPartialRecovery.add(setId);
        this.persistDrafts();
        this.enqueueReady(setId);
        this.emit();
        return;
      }

      if (payloadActuallyChanged && !hasRemainingValidChanges) {
        // Only the rejected field(s) had been edited -> clean rollback to server snapshot.
        this.drafts.delete(setId);
        this.removeFromReadyQueue(setId);
        this.consecutive422Count.delete(setId);
        this.persistDrafts();
        this.setErrors = { ...this.setErrors, [setId]: message };
        this.emit();
        return;
      }
    }

    // F-06 safe fallback: ambiguous 422 (no field loc) or repeated 422 without progress ->
    // preserve the entire draft in `validation_blocked` state and STOP automatic retries.
    currentDraft.status = 'validation_blocked';
    currentDraft.validationError = message;
    currentDraft.rejectedFields = rejectedFields;
    this.removeFromReadyQueue(setId);
    this.clearDebounceTimer(setId);
    this.persistDrafts();
    this.setErrors = { ...this.setErrors, [setId]: message };
    this.emit();
  }

  private reconcilePersistedSetSuccess(setId: number, updatedSet: SessionSet): void {
    const loaded = loadPersistedQueueDetailed(this.sessionId, this.storage);
    if (loaded.corrupted) return;
    const nextDrafts: PersistedSetDraft[] = [];
    const updatedFields = extractActualFields(updatedSet);
    for (const item of loaded.drafts) {
      if (item.setId !== setId) {
        nextDrafts.push(item);
        continue;
      }
      const matchesUpdated =
        item.desiredCompleted === updatedSet.completed &&
        areActualFieldsEqual(item.fields, updatedFields);
      if (!matchesUpdated) {
        // Revision N+1 exists in storage; rebase its base snapshot to N so future
        // hydration does not misclassify N+1 as a server conflict.
        nextDrafts.push({
          ...item,
          baseServerFields: updatedFields,
          baseServerCompleted: updatedSet.completed,
        });
      }
    }
    savePersistedQueue(this.sessionId, nextDrafts, this.storage, {
      rateLimitUntilMs: this.coordinator.rateLimitUntilMs,
      rateLimitMessage: this.coordinator.rateLimitMessage,
      rateLimitOverflowError: this.coordinator.rateLimitOverflowError,
      extraFields: { ...loaded.extraFields, ...this.coordinator.extraEnvelopeFields },
    });
  }

  private reconcilePersistedRateLimit(): boolean {
    const loaded = loadPersistedQueueDetailed(this.sessionId, this.storage);
    if (loaded.corrupted) return false;
    const result = savePersistedQueue(this.sessionId, loaded.drafts, this.storage, {
      rateLimitUntilMs: this.coordinator.rateLimitUntilMs,
      rateLimitMessage: this.coordinator.rateLimitMessage,
      rateLimitOverflowError: this.coordinator.rateLimitOverflowError,
      extraFields: { ...loaded.extraFields, ...this.coordinator.extraEnvelopeFields },
    });
    return result.ok;
  }

  private executeSetRequest(setId: number): Promise<void> {
    if (
      this.disposed ||
      this.coordinator.isNetworkBlocked() ||
      this.isRetryPersistenceBlocked() ||
      !this.coordinator.retryMetadataHydrated
    ) {
      return Promise.resolve();
    }
    const existing = this.inFlightBySetId.get(setId);
    if (existing) return existing;
    const coordinatorExisting = this.coordinator.inFlightBySetId.get(setId);
    if (coordinatorExisting) {
      this.watchCoordinatorInFlight(setId, coordinatorExisting);
      return coordinatorExisting.promise;
    }

    const draft = this.drafts.get(setId);
    if (!draft || draft.status !== 'pending' || draft.localRev <= draft.ackedRev) {
      return Promise.resolve();
    }

    const serverSet = this.serverSets.get(setId) ?? draft.lastServerSnapshot;
    if (!serverSet) {
      draft.status = 'missing_on_server';
      this.persistDrafts();
      this.emit();
      return Promise.resolve();
    }

    const sentRev = draft.localRev;
    const snapshotFields: SetActualFields = {
      ...draft.fields,
      notes: normalizeNotes(draft.fields.notes),
    };
    const snapshotDesiredCompleted = draft.desiredCompleted;

    if (snapshotDesiredCompleted && snapshotFields.actual_reps === null) {
      if (!serverSet.completed) {
        draft.desiredCompleted = false;
        if (areActualFieldsEqual(snapshotFields, extractActualFields(serverSet))) {
          this.drafts.delete(setId);
        }
        this.persistDrafts();
      }
      this.setErrors = {
        ...this.setErrors,
        [setId]: serverSet.completed
          ? 'Укажите повторения или снимите отметку выполнения.'
          : 'Укажите количество повторений перед отметкой подхода.',
      };
      this.emit();
      return Promise.resolve();
    }

    this.clearDebounceTimer(setId);

    let work!: Promise<void>;
    work = (async () => {
      let updatedSet: SessionSet = serverSet;
      let didMutate = false;

      try {
        if (snapshotDesiredCompleted && !serverSet.completed) {
          updatedSet = await completeSessionSet(this.sessionId, setId, {
            actual_reps: snapshotFields.actual_reps,
            actual_weight: snapshotFields.actual_weight,
            actual_rir: snapshotFields.actual_rir,
            actual_rpe: snapshotFields.actual_rpe,
          });
          didMutate = true;

          if (normalizeNotes(snapshotFields.notes) !== normalizeNotes(updatedSet.notes)) {
            updatedSet = await patchSessionSetActual(this.sessionId, setId, {
              notes: snapshotFields.notes,
            });
          }
        } else if (!snapshotDesiredCompleted && serverSet.completed) {
          updatedSet = await uncompleteSessionSet(this.sessionId, setId);
          didMutate = true;

          if (!areActualFieldsEqual(snapshotFields, extractActualFields(updatedSet))) {
            updatedSet = await patchSessionSetActual(this.sessionId, setId, {
              actual_reps: snapshotFields.actual_reps,
              actual_weight: snapshotFields.actual_weight,
              actual_rir: snapshotFields.actual_rir,
              actual_rpe: snapshotFields.actual_rpe,
              notes: snapshotFields.notes,
            });
          }
        } else {
          if (!areActualFieldsEqual(snapshotFields, extractActualFields(serverSet))) {
            updatedSet = await patchSessionSetActual(this.sessionId, setId, {
              actual_reps: snapshotFields.actual_reps,
              actual_weight: snapshotFields.actual_weight,
              actual_rir: snapshotFields.actual_rir,
              actual_rpe: snapshotFields.actual_rpe,
              notes: snapshotFields.notes,
            });
            didMutate = true;
          }
        }

        if (this.coordinator.confirmedDeletedSetIds.has(setId)) {
          // Set was confirmed deleted while PATCH/complete was in flight; never resurrect it.
          this.drafts.delete(setId);
          this.confirmedSets.delete(setId);
          this.coordinator.confirmedServerSets.delete(setId);
          this.serverSets.delete(setId);
          this.persistDrafts();
          return;
        }
        if (didMutate) {
          syncSessionCaches(this.queryClient, this.sessionId, (current) =>
            applySetUpdateToSession(current, updatedSet),
          );
        }
        this.coordinator.confirmedServerSets.set(setId, updatedSet);

        if (this.disposed) {
          const nextOwner = this.coordinator.activeController;
          if (nextOwner && !nextOwner.isDisposed() && nextOwner !== this) {
            nextOwner.handleExternalSetSuccess(setId, updatedSet);
          } else {
            this.reconcilePersistedSetSuccess(setId, updatedSet);
          }
          return;
        }

        this.serverSets.set(setId, updatedSet);
        this.confirmedSets.set(setId, updatedSet);
        this.consecutive422Count.delete(setId);
        // Reset 5xx backoff counter on success, but NEVER clear/shorten an active 429 Retry-After pause (F-05).
        this.sessionBackoffAttempts = 0;
        if (!this.isRateLimitActive()) {
          this.backoffUntilMs = null;
          this.lastRetryableReason = null;
          this.lastRetryableMessage = null;
        }

        if (this.preserveErrorAfterPartialRecovery.has(setId)) {
          // Keep the validation notice for the field that was rolled back during partial 422 recovery
          // so the UI does not show a false fully-saved state.
          this.preserveErrorAfterPartialRecovery.delete(setId);
        } else if (setId in this.setErrors) {
          const nextErrors = { ...this.setErrors };
          delete nextErrors[setId];
          this.setErrors = nextErrors;
        }

        const latestDraft = this.drafts.get(setId);
        if (latestDraft) {
          latestDraft.ackedRev = Math.max(latestDraft.ackedRev, sentRev);
          latestDraft.baseServerFields = extractActualFields(updatedSet);
          latestDraft.baseServerCompleted = updatedSet.completed;
          latestDraft.lastServerSnapshot = updatedSet;
          if (latestDraft.status === 'pending' && latestDraft.localRev <= latestDraft.ackedRev) {
            this.drafts.delete(setId);
          }
        }
        this.persistDrafts();
      } catch (err) {
        const status = getHttpStatus(err);
        const isAuthExpired = status === 401 || (err instanceof ApiError && err.isAuthExpired);

        if (this.disposed) {
          const nextOwner = this.coordinator.activeController;
          const activeNext = nextOwner && !nextOwner.isDisposed() && nextOwner !== this ? nextOwner : null;

          if (isAuthExpired) {
            this.coordinator.authExpired = true;
            activeNext?.syncFromCoordinatorState();
            return;
          }
          if (status === 409) {
            this.coordinator.sessionInvalidated = true;
            await this.queryClient.invalidateQueries({ queryKey: workoutKeys.sessions.active() });
            activeNext?.syncFromCoordinatorState();
            return;
          }
          if (status === 404) {
            await this.queryClient.invalidateQueries({ queryKey: workoutKeys.sessions.active() });
            activeNext?.handleExternalSetMissing(setId);
            return;
          }
          if (status === 429) {
            const message =
              err instanceof Error && err.message ? err.message : 'Слишком много запросов (429).';
            const outcome = resolveRateLimitOutcome(err, Date.now());
            if (outcome.kind === 'overflow') {
              this.coordinator.rateLimitOverflowError = outcome.errorMessage;
            } else {
              this.coordinator.rateLimitUntilMs = Math.max(
                this.coordinator.rateLimitUntilMs ?? 0,
                outcome.untilMs,
              );
              this.coordinator.rateLimitMessage = message;
            }
            if (activeNext) {
              activeNext.syncFromCoordinatorState();
              const lsOk = activeNext.persistDrafts();
              this.coordinator.persistRetryMetadata(lsOk, activeNext.persistenceError);
            } else {
              const lsOk = this.reconcilePersistedRateLimit();
              this.coordinator.persistRetryMetadata(lsOk, null);
            }
            return;
          }
          if (status === 422) {
            activeNext?.handleExternalSet422(
              setId,
              snapshotFields,
              snapshotDesiredCompleted,
              err,
            );
            return;
          }
          if (isRetryableNetworkOrServerError(err)) {
            activeNext?.handleExternalRetryableError(err);
            return;
          }
          return;
        }

        if (isAuthExpired) {
          this.coordinator.authExpired = true;
          this.authExpired = true;
          this.clearSessionRetryTimer();
          this.persistDrafts();
          this.emit();
          return;
        }

        if (status === 409) {
          this.coordinator.sessionInvalidated = true;
          this.sessionInvalidated = true;
          this.clearAllTimers();
          this.readyQueue = [];
          await this.queryClient.invalidateQueries({ queryKey: workoutKeys.sessions.active() });
          this.onSessionInvalidated?.();
          this.emit();
          return;
        }

        if (status === 404) {
          const currentDraft = this.drafts.get(setId);
          if (currentDraft) {
            currentDraft.status = 'missing_on_server';
            currentDraft.lastServerSnapshot = null;
          }
          this.removeFromReadyQueue(setId);
          this.persistDrafts();
          await this.queryClient.invalidateQueries({ queryKey: workoutKeys.sessions.active() });
          this.onSessionInvalidated?.();
          this.emit();
          return;
        }

        if (status === 422) {
          const message =
            err instanceof Error && err.message
              ? err.message
              : 'Некорректные значения подхода.';
          const currentDraft = this.drafts.get(setId);

          // F-02 / F-06: If user created a newer revision N+1 while N was in-flight,
          // NEVER delete or roll back N+1; send N+1 for its own validation.
          if (currentDraft && currentDraft.localRev > sentRev) {
            this.persistDrafts();
            if (currentDraft.status === 'pending') {
              this.enqueueReady(setId);
            }
            this.emit();
            return;
          }

          if (!currentDraft) {
            this.setErrors = { ...this.setErrors, [setId]: message };
            this.emit();
            return;
          }

          this.process422ForDraft(
            setId,
            currentDraft,
            snapshotFields,
            snapshotDesiredCompleted,
            err,
          );
          return;
        }

        if (status === 429) {
          const message =
            err instanceof Error && err.message ? err.message : 'Слишком много запросов (429).';
          this.enqueueReady(setId);
          this.applyRateLimitError(err, message);
          return;
        }

        if (isRetryableNetworkOrServerError(err)) {
          const attempt = this.sessionBackoffAttempts;
          this.sessionBackoffAttempts += 1;
          const delay = BACKOFF_SCHEDULE_MS[Math.min(attempt, BACKOFF_SCHEDULE_MS.length - 1)];
          const message =
            err instanceof Error && err.message ? err.message : 'Ошибка сети при сохранении.';
          this.enqueueReady(setId);
          this.persistDrafts();
          this.applyBackoffPause(delay, message);
          return;
        }

        // Unexpected non-retryable 4xx: revision-guarded safe fallback
        const currentDraft = this.drafts.get(setId);
        if (currentDraft && currentDraft.localRev > sentRev) {
          this.persistDrafts();
          if (currentDraft.status === 'pending') {
            this.enqueueReady(setId);
          }
          this.emit();
          return;
        }
        if (currentDraft) {
          currentDraft.status = 'validation_blocked';
          currentDraft.validationError =
            err instanceof Error && err.message ? err.message : 'Не удалось сохранить подход.';
          this.removeFromReadyQueue(setId);
          this.persistDrafts();
        }
        const message =
          err instanceof Error && err.message ? err.message : 'Не удалось сохранить подход.';
        this.setErrors = { ...this.setErrors, [setId]: message };
        this.emit();
      } finally {
        this.inFlightBySetId.delete(setId);
        const currentOp = this.coordinator.inFlightBySetId.get(setId);
        if (currentOp && currentOp.promise === work) {
          this.coordinator.inFlightBySetId.delete(setId);
        }
        maybeEvictCoordinator(this.sessionId);

        if (
          !this.disposed &&
          !this.authExpired &&
          !this.sessionInvalidated &&
          !this.coordinator.isNetworkBlocked()
        ) {
          const nextDraft = this.drafts.get(setId);
          if (
            nextDraft &&
            nextDraft.status === 'pending' &&
            nextDraft.localRev > nextDraft.ackedRev &&
            !this.debounceTimers.has(setId)
          ) {
            this.enqueueReady(setId);
          }
          this.emit();
          this.pump();
        } else {
          this.emit();
        }
      }
    })();

    this.inFlightBySetId.set(setId, work);
    this.coordinator.inFlightBySetId.set(setId, {
      setId,
      sentRev,
      promise: work,
      owner: this,
    });
    this.emit();
    return work;
  }

  updateSetFields(
    setId: number,
    patch: Partial<SetActualFields>,
    options: UpdateSetFieldsOptions = {},
  ): void {
    if (this.disposed || this.coordinator.isMutationBlocked()) return;
    const serverSet = this.serverSets.get(setId);
    const existing = this.drafts.get(setId);
    if (!serverSet && !existing) return;

    // Blocked drafts (conflict / missing_on_server / validation_blocked) MUST NOT silently
    // transition back to `pending` or auto-send on edit. Keep their blocked status intact
    // until explicit resolution through `resolveConflict` / `retryValidationBlocked`.
    if (existing && isBlockedDraftStatus(existing.status)) {
      existing.fields = { ...existing.fields, ...patch };
      existing.localRev += 1;
      this.clearDebounceTimer(setId);
      this.removeFromReadyQueue(setId);
      this.persistDrafts();
      this.emit();
      return;
    }

    const baseFields = existing
      ? existing.fields
      : extractActualFields(serverSet as SessionSet);
    const nextFields: SetActualFields = { ...baseFields, ...patch };
    const nextRev = (existing ? existing.localRev : 0) + 1;

    this.drafts.set(setId, {
      setId,
      localRev: nextRev,
      ackedRev: existing ? existing.ackedRev : 0,
      fields: nextFields,
      desiredCompleted: existing
        ? existing.desiredCompleted
        : (serverSet as SessionSet).completed,
      baseServerFields: existing
        ? existing.baseServerFields
        : extractActualFields(serverSet as SessionSet),
      baseServerCompleted: existing
        ? existing.baseServerCompleted
        : (serverSet as SessionSet).completed,
      lastServerSnapshot: serverSet ?? existing?.lastServerSnapshot ?? null,
      status: serverSet ? 'pending' : 'missing_on_server',
      validationError: null,
      rejectedFields: [],
    });

    this.consecutive422Count.delete(setId);
    this.preserveErrorAfterPartialRecovery.delete(setId);
    if (setId in this.setErrors) {
      const nextErrors = { ...this.setErrors };
      delete nextErrors[setId];
      this.setErrors = nextErrors;
    }

    this.persistDrafts();
    this.clearDebounceTimer(setId);

    if (!serverSet) {
      this.emit();
      return;
    }

    if (options.immediate) {
      this.enqueueReady(setId);
      this.emit();
      this.pump();
      return;
    }

    const handle = setTimeout(() => {
      this.debounceTimers.delete(setId);
      if (this.disposed) return;
      this.enqueueReady(setId);
      this.emit();
      this.pump();
    }, this.debounceMs);
    this.debounceTimers.set(setId, handle);
    this.emit();
  }

  toggleSetCompleted(setId: number, targetCompleted: boolean): boolean {
    if (this.disposed || this.coordinator.isMutationBlocked()) return false;
    const serverSet = this.serverSets.get(setId);
    const existing = this.drafts.get(setId);
    if (!serverSet && !existing) return false;

    if (existing && isBlockedDraftStatus(existing.status)) {
      existing.desiredCompleted = targetCompleted;
      existing.localRev += 1;
      this.clearDebounceTimer(setId);
      this.removeFromReadyQueue(setId);
      this.persistDrafts();
      this.emit();
      return false;
    }

    const effectiveFields = existing
      ? existing.fields
      : extractActualFields(serverSet as SessionSet);

    if (targetCompleted && effectiveFields.actual_reps === null) {
      this.setErrors = {
        ...this.setErrors,
        [setId]: 'Укажите количество повторений перед отметкой подхода.',
      };
      this.emit();
      return false;
    }

    this.clearDebounceTimer(setId);

    const nextRev = (existing ? existing.localRev : 0) + 1;
    this.drafts.set(setId, {
      setId,
      localRev: nextRev,
      ackedRev: existing ? existing.ackedRev : 0,
      fields: { ...effectiveFields },
      desiredCompleted: targetCompleted,
      baseServerFields: existing
        ? existing.baseServerFields
        : extractActualFields(serverSet as SessionSet),
      baseServerCompleted: existing
        ? existing.baseServerCompleted
        : (serverSet as SessionSet).completed,
      lastServerSnapshot: serverSet ?? existing?.lastServerSnapshot ?? null,
      status: serverSet ? 'pending' : 'missing_on_server',
      validationError: null,
      rejectedFields: [],
    });

    this.consecutive422Count.delete(setId);
    this.preserveErrorAfterPartialRecovery.delete(setId);
    if (setId in this.setErrors) {
      const nextErrors = { ...this.setErrors };
      delete nextErrors[setId];
      this.setErrors = nextErrors;
    }

    this.persistDrafts();
    if (serverSet) {
      this.enqueueReady(setId);
      this.emit();
      this.pump();
    } else {
      this.emit();
    }
    return true;
  }

  /**
   * Explicit resolution contract for future conflict-resolution UI.
   */
  resolveConflict(setId: number, resolution: ConflictResolution): void {
    if (this.disposed || this.coordinator.isMutationBlocked()) return;
    const draft = this.drafts.get(setId);
    if (!draft || (draft.status !== 'conflict' && draft.status !== 'missing_on_server')) {
      return;
    }

    if (resolution === 'accept_server' || resolution === 'discard_missing') {
      this.drafts.delete(setId);
      this.removeFromReadyQueue(setId);
      this.persistDrafts();
      this.emit();
      return;
    }

    // resolution === 'keep_local'
    const serverSet = this.serverSets.get(setId);
    if (!serverSet) return;
    draft.baseServerFields = extractActualFields(serverSet);
    draft.baseServerCompleted = serverSet.completed;
    draft.lastServerSnapshot = serverSet;
    draft.status = 'pending';
    draft.localRev += 1;
    this.persistDrafts();
    this.enqueueReady(setId);
    this.emit();
    this.pump();
  }

  /**
   * Explicit retry contract for future UI once the user edits a `validation_blocked` draft.
   */
  retryValidationBlocked(setId: number): void {
    if (this.disposed || this.coordinator.isMutationBlocked()) return;
    const draft = this.drafts.get(setId);
    if (!draft || draft.status !== 'validation_blocked') return;
    draft.status = 'pending';
    draft.validationError = null;
    draft.rejectedFields = [];
    draft.localRev += 1;
    this.consecutive422Count.delete(setId);
    if (setId in this.setErrors) {
      const nextErrors = { ...this.setErrors };
      delete nextErrors[setId];
      this.setErrors = nextErrors;
    }
    this.persistDrafts();
    this.enqueueReady(setId);
    this.emit();
    this.pump();
  }

  retryAll(): void {
    if (this.disposed || this.authExpired || this.coordinator.isNetworkBlocked()) {
      return;
    }
    if (this.isRetryPersistenceBlocked()) {
      void this.recoverRetryPersistence();
      return;
    }

    for (const draft of this.drafts.values()) {
      if (draft.status === 'pending' && draft.localRev > draft.ackedRev) {
        this.clearDebounceTimer(draft.setId);
        this.enqueueReady(draft.setId);
      }
    }

    // F-05: retryAll() MUST NEVER cancel or shorten an active authoritative Retry-After pause.
    if (this.isRateLimitActive()) {
      this.syncSessionRetryTimer();
      this.emit();
      return;
    }

    this.backoffUntilMs = null;
    this.sessionBackoffAttempts = 0;
    this.lastRetryableReason = null;
    this.lastRetryableMessage = null;
    this.clearSessionRetryTimer();
    this.emit();
    this.pump();
  }

  async flushSet(setId: number): Promise<void> {
    if (this.disposed || this.coordinator.isNetworkBlocked()) return;
    this.clearDebounceTimer(setId);
    const draft = this.drafts.get(setId);
    if (draft && draft.status === 'pending' && draft.localRev > draft.ackedRev) {
      this.enqueueReady(setId);
      this.pump();
    }
    const inFlight = this.inFlightBySetId.get(setId);
    if (inFlight) {
      await inFlight;
    }
  }

  private markSetConfirmedDeleted(setId: number): void {
    this.coordinator.confirmedDeletedSetIds.add(setId);
    this.coordinator.structuralDeletes.delete(setId);
    this.coordinator.confirmedAddedSets.delete(setId);
    this.coordinator.confirmedServerSets.delete(setId);

    const active = this.coordinator.activeController;
    if (active && !active.isDisposed()) {
      active.clearDeletedSetLocalState(setId);
    } else {
      this.clearDeletedSetLocalState(setId);
    }

    if (this.coordinator.lifecycleState !== 'closed') {
      syncSessionCaches(this.queryClient, this.sessionId, (current) =>
        applySetDeletedFromSession(current, setId),
      );
    }
  }

  private clearDeletedSetLocalState(setId: number): void {
    this.clearDebounceTimer(setId);
    this.removeFromReadyQueue(setId);
    this.drafts.delete(setId);
    this.confirmedSets.delete(setId);
    this.serverSets.delete(setId);
    this.consecutive422Count.delete(setId);
    this.preserveErrorAfterPartialRecovery.delete(setId);
    if (setId in this.setErrors) {
      const nextErrors = { ...this.setErrors };
      delete nextErrors[setId];
      this.setErrors = nextErrors;
    }
    this.persistDrafts();
  }

  private applyConfirmedAddedSet(exerciseId: number, addedSet: SessionSet): void {
    if (
      this.coordinator.lifecycleState === 'closed' ||
      this.coordinator.confirmedDeletedSetIds.has(addedSet.id)
    ) {
      return;
    }
    this.coordinator.confirmedAddedSets.set(addedSet.id, { exerciseId, set: addedSet });
    const active = this.coordinator.activeController;
    if (active && !active.isDisposed()) {
      active.serverSets.set(addedSet.id, addedSet);
    } else {
      this.serverSets.set(addedSet.id, addedSet);
    }
    syncSessionCaches(this.queryClient, this.sessionId, (current) =>
      applySetAddedToSession(current, exerciseId, addedSet),
    );
  }

  private async reconcileAddRecord(rec: StructuralAddRecord): Promise<AddSetResult> {
    try {
      const addedSet = await addSessionSet(this.sessionId, rec.exerciseId, {
        ...rec.payload,
        operation_key: rec.operationKey,
      });
      rec.status = 'confirmed';
      rec.confirmedSet = addedSet;
      rec.errorMessage = null;
      if (this.coordinator.latestFailedAddByExerciseId.get(rec.exerciseId) === rec.operationKey) {
        this.coordinator.latestFailedAddByExerciseId.delete(rec.exerciseId);
      }
      this.coordinator.syncStructuralAddsToEnvelope();
      const activeForPersist = this.coordinator.activeController;
      if (activeForPersist && !activeForPersist.isDisposed()) {
        activeForPersist.persistDrafts();
      } else {
        this.persistDrafts();
      }
      this.applyConfirmedAddedSet(rec.exerciseId, addedSet);
      this.coordinator.activeController?.emit();
      return { ok: true, set: addedSet };
    } catch (err) {
      const status = getHttpStatus(err);
      const isAuthExpired = status === 401 || (err instanceof ApiError && err.isAuthExpired);
      const message =
        err instanceof Error && err.message ? err.message : 'Не удалось добавить подход.';
      if (isAuthExpired) {
        this.coordinator.authExpired = true;
        rec.status = 'failed_ambiguous';
        rec.errorMessage = 'Сессия Telegram истекла. Откройте приложение заново через бота.';
        this.coordinator.latestFailedAddByExerciseId.set(rec.exerciseId, rec.operationKey);
        this.coordinator.syncStructuralAddsToEnvelope();
        const active = this.coordinator.activeController;
        if (active && !active.isDisposed()) {
          active.authExpired = true;
          active.persistDrafts();
          active.onSessionInvalidated?.();
          active.emit();
        } else {
          this.persistDrafts();
        }
        return { ok: false, reason: 'auth_expired', errorMessage: rec.errorMessage };
      }
      if (status === 429) {
        rec.status = 'failed_ambiguous';
        rec.errorMessage = message;
        this.coordinator.latestFailedAddByExerciseId.set(rec.exerciseId, rec.operationKey);
        this.coordinator.syncStructuralAddsToEnvelope();
        const active = this.coordinator.activeController;
        if (active && !active.isDisposed()) {
          active.applyRateLimitError(err, message);
        } else {
          this.applyRateLimitError(err, message);
        }
        return { ok: false, reason: 'rate_limited', errorMessage: message };
      }
      if (isRetryableNetworkOrServerError(err)) {
        rec.status = 'failed_ambiguous';
        rec.errorMessage = message;
        this.coordinator.latestFailedAddByExerciseId.set(rec.exerciseId, rec.operationKey);
        this.coordinator.syncStructuralAddsToEnvelope();
        const active = this.coordinator.activeController;
        if (active && !active.isDisposed()) {
          active.persistDrafts();
          active.emit();
        } else {
          this.persistDrafts();
        }
        return { ok: false, reason: 'error', errorMessage: message };
      }
      rec.status = 'failed_error';
      rec.errorMessage = message;
      this.coordinator.latestFailedAddByExerciseId.set(rec.exerciseId, rec.operationKey);
      this.coordinator.syncStructuralAddsToEnvelope();
      const active = this.coordinator.activeController;
      if (active && !active.isDisposed()) {
        active.persistDrafts();
        active.emit();
      } else {
        this.persistDrafts();
      }
      return { ok: false, reason: 'error', errorMessage: message };
    }
  }

  private async reconcileDeleteSetFromServer(setId: number): Promise<DeleteSetResult> {
    try {
      const serverSession = await getSessionDetail(this.sessionId);
      if (serverSession.status !== 'in_progress') {
        this.coordinator.sessionInvalidated = true;
        const active = this.coordinator.activeController;
        if (active && !active.isDisposed()) {
          active.sessionInvalidated = true;
          active.onSessionInvalidated?.();
          active.emit();
        }
        return {
          ok: false,
          reason: 'session_invalidated',
          errorMessage: 'Эта тренировка уже завершена или отменена.',
        };
      }
      const stillExists = serverSession.exercises.some((ex) =>
        ex.sets.some((row) => row.id === setId),
      );
      if (!stillExists) {
        this.markSetConfirmedDeleted(setId);
        this.coordinator.activeController?.emit();
        return { ok: true, deleted: true };
      }
      // Set still exists on server: DELETE did not take effect. Keep local draft if any.
      this.coordinator.structuralDeletes.set(setId, {
        setId,
        status: 'error',
        errorMessage: 'Не удалось удалить подход. Попробуйте ещё раз.',
        promise: null,
      });
      const active = this.coordinator.activeController;
      if (active && !active.isDisposed()) {
        const draft = active.drafts.get(setId);
        if (draft && draft.status === 'pending' && draft.localRev > draft.ackedRev) {
          active.enqueueReady(setId);
        }
        active.emit();
      }
      return {
        ok: false,
        reason: 'error',
        errorMessage: 'Не удалось удалить подход. Попробуйте ещё раз.',
      };
    } catch (err) {
      const status = getHttpStatus(err);
      if (status === 401 || (err instanceof ApiError && err.isAuthExpired)) {
        this.coordinator.authExpired = true;
        const msg = 'Сессия Telegram истекла. Откройте приложение заново через бота.';
        this.coordinator.structuralDeletes.set(setId, {
          setId,
          status: 'ambiguous_unresolved',
          errorMessage: msg,
          promise: null,
        });
        const active = this.coordinator.activeController;
        if (active && !active.isDisposed()) {
          active.authExpired = true;
          active.onSessionInvalidated?.();
          active.emit();
        }
        return { ok: false, reason: 'auth_expired', errorMessage: msg };
      }
      if (status === 429) {
        const msg =
          err instanceof Error && err.message ? err.message : 'Слишком много запросов (429).';
        this.coordinator.structuralDeletes.set(setId, {
          setId,
          status: 'ambiguous_unresolved',
          errorMessage: msg,
          promise: null,
        });
        const active = this.coordinator.activeController;
        if (active && !active.isDisposed()) {
          active.applyRateLimitError(err, msg);
        } else {
          this.applyRateLimitError(err, msg);
        }
        return { ok: false, reason: 'rate_limited', errorMessage: msg };
      }
      if (status === 404) {
        this.coordinator.sessionInvalidated = true;
        const msg = 'Эта тренировка уже завершена или отменена.';
        const active = this.coordinator.activeController;
        if (active && !active.isDisposed()) {
          active.sessionInvalidated = true;
          active.onSessionInvalidated?.();
          active.emit();
        }
        return { ok: false, reason: 'session_invalidated', errorMessage: msg };
      }
      const msg = 'Не удалось проверить удаление подхода. Проверьте соединение и повторите проверку.';
      this.coordinator.structuralDeletes.set(setId, {
        setId,
        status: 'ambiguous_unresolved',
        errorMessage: msg,
        promise: null,
      });
      this.coordinator.activeController?.emit();
      return { ok: false, reason: 'ambiguous_unresolved', errorMessage: msg };
    }
  }

  private checkRateLimitOrPersistenceBlock(): FlushResult | null {
    if (this.coordinator.retryMetadataHealth === 'retry_metadata_unrecoverable') {
      return {
        ok: false,
        reason: 'retry_metadata_unrecoverable',
        errorMessage:
          this.coordinator.retryPersistenceError ??
          'Повреждены метаданные ограничения частоты запросов (Retry-After).',
      };
    }
    if (this.isRetryPersistenceBlocked()) {
      return {
        ok: false,
        reason: 'persistence_corrupted',
        errorMessage:
          this.coordinator.retryPersistenceError ??
          this.persistenceError ??
          'Не удалось подтвердить сохранность ограничения Retry-After.',
      };
    }
    if (this.isRateLimitOverflowBlocked()) {
      return {
        ok: false,
        reason: 'rate_limited',
        errorMessage:
          this.coordinator.rateLimitOverflowError ??
          'Сервер вернул слишком большой срок ожидания (Retry-After). Повторите позже.',
      };
    }
    if (this.isRateLimitActive()) {
      return {
        ok: false,
        reason: 'rate_limited',
        errorMessage:
          this.lastRetryableMessage ??
          this.coordinator.rateLimitMessage ??
          'Слишком много запросов. Повторите через несколько секунд.',
      };
    }
    return null;
  }

  private async reconcilePendingStructuralWork(): Promise<FlushResult> {
    for (const [, opKey] of Array.from(
      this.coordinator.latestFailedAddByExerciseId.entries(),
    )) {
      const blocked = this.checkRateLimitOrPersistenceBlock();
      if (blocked) return blocked;

      const rec = this.coordinator.structuralAdds.get(opKey);
      if (rec && rec.status === 'failed_ambiguous') {
        const res = await this.reconcileAddRecord(rec);
        if (!res.ok) {
          return {
            ok: false,
            reason:
              res.reason === 'auth_expired'
                ? 'auth_expired'
                : res.reason === 'rate_limited'
                  ? 'rate_limited'
                  : 'retryable_error',
            errorMessage: res.errorMessage,
          };
        }
      }
    }

    for (const [setId, delRec] of Array.from(this.coordinator.structuralDeletes.entries())) {
      const blocked = this.checkRateLimitOrPersistenceBlock();
      if (blocked) return blocked;

      if (delRec.status === 'ambiguous_unresolved') {
        const res = await this.reconcileDeleteSetFromServer(setId);
        if (!res.ok) {
          return {
            ok: false,
            reason:
              res.reason === 'auth_expired'
                ? 'auth_expired'
                : res.reason === 'session_invalidated'
                  ? 'session_invalidated'
                  : res.reason === 'rate_limited'
                    ? 'rate_limited'
                    : 'retryable_error',
            errorMessage: res.errorMessage,
          };
        }
      }
    }

    return { ok: true };
  }

  addSet(exerciseId: number, options: AddSetOptions = {}): Promise<AddSetResult> {
    if (this.disposed || !this.coordinator.isAuthorizedOwner(this, this.ownerToken)) {
      return Promise.resolve({
        ok: false,
        reason: 'controller_disposed',
        errorMessage: 'Контроллер сохранения был остановлен.',
      });
    }
    if (this.coordinator.isMutationBlocked()) {
      return Promise.resolve({
        ok: false,
        reason: 'session_closing',
        errorMessage: 'Тренировка закрывается или уже завершена.',
      });
    }
    if (this.authExpired || this.coordinator.authExpired) {
      return Promise.resolve({
        ok: false,
        reason: 'auth_expired',
        errorMessage: 'Сессия Telegram истекла. Откройте приложение заново через бота.',
      });
    }
    if (this.sessionInvalidated || this.coordinator.sessionInvalidated) {
      return Promise.resolve({
        ok: false,
        reason: 'session_invalidated',
        errorMessage: 'Эта тренировка уже завершена или отменена.',
      });
    }
    if (this.coordinator.retryMetadataHealth === 'retry_metadata_unrecoverable') {
      return Promise.resolve({
        ok: false,
        reason: 'retry_metadata_unrecoverable',
        errorMessage:
          this.coordinator.retryPersistenceError ??
          'Повреждены метаданные ограничения частоты запросов (Retry-After).',
      });
    }
    if (this.coordinator.retryMetadataHydrated && this.isRetryPersistenceBlocked()) {
      return Promise.resolve({
        ok: false,
        reason: 'persistence_corrupted',
        errorMessage:
          this.coordinator.retryPersistenceError ??
          this.persistenceError ??
          'Не удалось подтвердить сохранность ограничения Retry-After.',
      });
    }
    if (this.isRateLimitOverflowBlocked() || this.isRateLimitActive()) {
      return Promise.resolve({
        ok: false,
        reason: 'rate_limited',
        errorMessage:
          this.coordinator.rateLimitOverflowError ??
          this.coordinator.rateLimitMessage ??
          'Слишком много запросов. Повторите через несколько секунд.',
      });
    }

    const payload: Omit<AddSessionSetInput, 'operation_key'> = options.payload ?? {
      set_type: 'working',
    };
    const payloadKey = canonicalAddSetPayloadKey(payload);

    let reusedAmbiguousKey: string | undefined;
    if (options.operationKey) {
      const existing = this.coordinator.structuralAdds.get(options.operationKey);
      if (existing) {
        if (existing.payloadKey !== payloadKey) {
          return Promise.resolve({
            ok: false,
            reason: 'payload_mismatch',
            errorMessage:
              'Нельзя повторить операцию добавления подхода с тем же ключом и другими параметрами.',
          });
        }
        if (existing.status === 'in_flight' && existing.promise) {
          return existing.promise;
        }
        if (existing.status === 'confirmed' && existing.confirmedSet) {
          return Promise.resolve({ ok: true, set: existing.confirmedSet });
        }
      }
    } else {
      const existingInFlightKey = this.coordinator.inFlightAddByExerciseId.get(exerciseId);
      if (existingInFlightKey) {
        const existingOp = this.coordinator.structuralAdds.get(existingInFlightKey);
        if (existingOp && existingOp.status === 'in_flight' && existingOp.promise) {
          return existingOp.promise;
        }
      }
      const pendingFailedKey = this.coordinator.latestFailedAddByExerciseId.get(exerciseId);
      if (pendingFailedKey) {
        const failedOp = this.coordinator.structuralAdds.get(pendingFailedKey);
        if (
          failedOp &&
          failedOp.status === 'failed_ambiguous' &&
          failedOp.payloadKey === payloadKey
        ) {
          reusedAmbiguousKey = failedOp.operationKey;
        }
      }
    }

    let operationKey = options.operationKey ?? reusedAmbiguousKey ?? createOperationKey();
    const record: StructuralAddRecord = {
      operationKey,
      exerciseId,
      payload,
      payloadKey,
      status: 'in_flight',
      errorMessage: null,
      confirmedSet: null,
      promise: null,
    };

    // Synchronous registration BEFORE any await so Finish/Abandon cannot race ahead (F-33-04).
    this.coordinator.structuralAdds.set(operationKey, record);
    this.coordinator.inFlightAddByExerciseId.set(exerciseId, operationKey);
    this.coordinator.latestFailedAddByExerciseId.delete(exerciseId);

    let work!: Promise<AddSetResult>;
    work = (async (): Promise<AddSetResult> => {
      try {
        if (!this.coordinator.retryMetadataHydrated) {
          await this.coordinator.ensureRetryMetadataHydrated();
        }
        if (this.disposed || !this.coordinator.isAuthorizedOwner(this, this.ownerToken)) {
          this.coordinator.structuralAdds.delete(operationKey);
          this.coordinator.syncStructuralAddsToEnvelope();
          return {
            ok: false,
            reason: 'controller_disposed',
            errorMessage: 'Контроллер сохранения был остановлен.',
          };
        }
        if (this.coordinator.isMutationBlocked()) {
          this.coordinator.structuralAdds.delete(operationKey);
          this.coordinator.syncStructuralAddsToEnvelope();
          return {
            ok: false,
            reason: 'session_closing',
            errorMessage: 'Тренировка закрывается или уже завершена.',
          };
        }
        if (this.authExpired || this.coordinator.authExpired) {
          this.coordinator.structuralAdds.delete(operationKey);
          this.coordinator.syncStructuralAddsToEnvelope();
          return {
            ok: false,
            reason: 'auth_expired',
            errorMessage: 'Сессия Telegram истекла. Откройте приложение заново через бота.',
          };
        }
        if (this.sessionInvalidated || this.coordinator.sessionInvalidated) {
          this.coordinator.structuralAdds.delete(operationKey);
          this.coordinator.syncStructuralAddsToEnvelope();
          return {
            ok: false,
            reason: 'session_invalidated',
            errorMessage: 'Эта тренировка уже завершена или отменена.',
          };
        }

        // If IDB hydration restored a failed_ambiguous operationKey for this exercise, reuse it.
        if (!options.operationKey) {
          const hydratedFailedKey = this.coordinator.latestFailedAddByExerciseId.get(exerciseId);
          if (hydratedFailedKey && hydratedFailedKey !== operationKey) {
            const hydratedOp = this.coordinator.structuralAdds.get(hydratedFailedKey);
            if (
              hydratedOp &&
              hydratedOp.status === 'failed_ambiguous' &&
              hydratedOp.payloadKey === payloadKey
            ) {
              this.coordinator.structuralAdds.delete(operationKey);
              operationKey = hydratedOp.operationKey;
              record.operationKey = operationKey;
              this.coordinator.structuralAdds.set(operationKey, record);
              this.coordinator.inFlightAddByExerciseId.set(exerciseId, operationKey);
              this.coordinator.latestFailedAddByExerciseId.delete(exerciseId);
            }
          }
        }

        const rateOrPersistenceBlock = this.checkRateLimitOrPersistenceBlock();
        if (rateOrPersistenceBlock) {
          this.coordinator.structuralAdds.delete(operationKey);
          this.coordinator.syncStructuralAddsToEnvelope();
          return {
            ok: false,
            reason:
              rateOrPersistenceBlock.reason === 'retry_metadata_unrecoverable'
                ? 'retry_metadata_unrecoverable'
                : rateOrPersistenceBlock.reason === 'persistence_corrupted'
                  ? 'persistence_corrupted'
                  : 'rate_limited',
            errorMessage:
              rateOrPersistenceBlock.errorMessage ??
              'Синхронизация временно приостановлена.',
          };
        }

        // Durable operation_key persistence BEFORE sending POST (F-33-03a).
        this.coordinator.syncStructuralAddsToEnvelope();
        const lsOk = this.persistDrafts();
        if (!lsOk && this.coordinator.hasIdbDraftsBackend()) {
          await this.coordinator.waitForDraftWrites();
        }
        const durablyPersisted =
          lsOk ||
          (this.coordinator.hasIdbDraftsBackend() && this.coordinator.lastIdbDraftOk);
        if (!durablyPersisted) {
          this.coordinator.structuralAdds.delete(operationKey);
          this.coordinator.syncStructuralAddsToEnvelope();
          const msg =
            this.persistenceError ??
            'Не удалось сохранить ключ операции локально. Повторите попытку.';
          return {
            ok: false,
            reason: 'persistence_corrupted',
            errorMessage: msg,
          };
        }

        return await this.reconcileAddRecord(record);
      } finally {
        if (this.coordinator.inFlightAddByExerciseId.get(exerciseId) === operationKey) {
          this.coordinator.inFlightAddByExerciseId.delete(exerciseId);
        }
        this.coordinator.inFlightStructuralPromises.delete(work);
        record.promise = null;
        this.coordinator.activeController?.emit();
        maybeEvictCoordinator(this.sessionId);
      }
    })();

    record.promise = work;
    this.coordinator.inFlightStructuralPromises.add(work);
    this.emit();
    return work;
  }

  retryAddSet(exerciseId: number): Promise<AddSetResult> {
    const failedKey = this.coordinator.latestFailedAddByExerciseId.get(exerciseId);
    if (!failedKey) {
      return this.addSet(exerciseId);
    }
    const rec = this.coordinator.structuralAdds.get(failedKey);
    if (!rec) {
      return this.addSet(exerciseId);
    }
    return this.addSet(exerciseId, {
      operationKey: rec.operationKey,
      payload: rec.payload,
    });
  }

  dismissAddSetError(exerciseId: number): void {
    if (this.disposed || !this.coordinator.isAuthorizedOwner(this, this.ownerToken)) return;
    const failedKey = this.coordinator.latestFailedAddByExerciseId.get(exerciseId);
    if (!failedKey) return;
    const rec = this.coordinator.structuralAdds.get(failedKey);
    if (rec && rec.status === 'in_flight') return;
    this.coordinator.latestFailedAddByExerciseId.delete(exerciseId);
    this.coordinator.structuralAdds.delete(failedKey);
    this.coordinator.syncStructuralAddsToEnvelope();
    this.persistDrafts();
    this.emit();
  }

  deleteSet(setId: number): Promise<DeleteSetResult> {
    if (this.disposed || !this.coordinator.isAuthorizedOwner(this, this.ownerToken)) {
      return Promise.resolve({
        ok: false,
        reason: 'controller_disposed',
        errorMessage: 'Контроллер сохранения был остановлен.',
      });
    }
    if (this.coordinator.isMutationBlocked()) {
      return Promise.resolve({
        ok: false,
        reason: 'session_closing',
        errorMessage: 'Тренировка закрывается или уже завершена.',
      });
    }
    if (this.authExpired || this.coordinator.authExpired) {
      return Promise.resolve({
        ok: false,
        reason: 'auth_expired',
        errorMessage: 'Сессия Telegram истекла. Откройте приложение заново через бота.',
      });
    }
    if (this.sessionInvalidated || this.coordinator.sessionInvalidated) {
      return Promise.resolve({
        ok: false,
        reason: 'session_invalidated',
        errorMessage: 'Эта тренировка уже завершена или отменена.',
      });
    }
    if (this.isRateLimitOverflowBlocked() || this.isRateLimitActive()) {
      return Promise.resolve({
        ok: false,
        reason: 'rate_limited',
        errorMessage:
          this.coordinator.rateLimitOverflowError ??
          this.coordinator.rateLimitMessage ??
          'Слишком много запросов. Повторите через несколько секунд.',
      });
    }
    if (this.coordinator.confirmedDeletedSetIds.has(setId)) {
      return Promise.resolve({ ok: true, deleted: true });
    }

    const existingDel = this.coordinator.structuralDeletes.get(setId);
    if (existingDel?.status === 'deleting') {
      return Promise.resolve({
        ok: false,
        reason: 'already_deleting',
        errorMessage: 'Подход уже удаляется.',
      });
    }
    if (existingDel?.status === 'ambiguous_unresolved') {
      return Promise.resolve({
        ok: false,
        reason: 'ambiguous_unresolved',
        errorMessage:
          existingDel.errorMessage ??
          'Статус удаления не подтверждён. Нажмите «Проверить».',
      });
    }
    if (this.inFlightBySetId.has(setId) || this.coordinator.isSetInFlight(setId)) {
      return Promise.resolve({
        ok: false,
        reason: 'set_in_flight',
        errorMessage: 'Дождитесь завершения сохранения подхода перед удалением.',
      });
    }
    const draft = this.drafts.get(setId);
    if (draft && (draft.status === 'conflict' || draft.status === 'validation_blocked')) {
      return Promise.resolve({
        ok: false,
        reason: 'set_blocked',
        errorMessage: 'Сначала разрешите конфликт или ошибку подхода перед удалением.',
      });
    }

    // Pause pending debounce/ready PATCH while DELETE is in-flight, keeping draft until confirmed.
    this.clearDebounceTimer(setId);
    this.removeFromReadyQueue(setId);

    const delRecord: StructuralDeleteRecord = {
      setId,
      status: 'deleting',
      errorMessage: null,
      promise: null,
    };
    this.coordinator.structuralDeletes.set(setId, delRecord);

    let work!: Promise<DeleteSetResult>;
    work = (async (): Promise<DeleteSetResult> => {
      try {
        if (!this.coordinator.retryMetadataHydrated) {
          await this.coordinator.ensureRetryMetadataHydrated();
        }
        if (this.disposed || !this.coordinator.isAuthorizedOwner(this, this.ownerToken)) {
          this.coordinator.structuralDeletes.delete(setId);
          return {
            ok: false,
            reason: 'controller_disposed',
            errorMessage: 'Контроллер сохранения был остановлен.',
          };
        }
        if (this.coordinator.isMutationBlocked()) {
          this.coordinator.structuralDeletes.delete(setId);
          return {
            ok: false,
            reason: 'session_closing',
            errorMessage: 'Тренировка закрывается или уже завершена.',
          };
        }
        if (this.authExpired || this.coordinator.authExpired) {
          this.coordinator.structuralDeletes.delete(setId);
          return {
            ok: false,
            reason: 'auth_expired',
            errorMessage: 'Сессия Telegram истекла. Откройте приложение заново через бота.',
          };
        }
        if (this.sessionInvalidated || this.coordinator.sessionInvalidated) {
          this.coordinator.structuralDeletes.delete(setId);
          return {
            ok: false,
            reason: 'session_invalidated',
            errorMessage: 'Эта тренировка уже завершена или отменена.',
          };
        }
        const rateOrPersistenceBlock = this.checkRateLimitOrPersistenceBlock();
        if (rateOrPersistenceBlock) {
          this.coordinator.structuralDeletes.delete(setId);
          return {
            ok: false,
            reason:
              rateOrPersistenceBlock.reason === 'retry_metadata_unrecoverable'
                ? 'retry_metadata_unrecoverable'
                : rateOrPersistenceBlock.reason === 'persistence_corrupted'
                  ? 'persistence_corrupted'
                  : 'rate_limited',
            errorMessage:
              rateOrPersistenceBlock.errorMessage ??
              'Синхронизация временно приостановлена.',
          };
        }

        await deleteSessionSet(this.sessionId, setId);
        this.markSetConfirmedDeleted(setId);
        return { ok: true, deleted: true };
      } catch (err) {
        const status = getHttpStatus(err);
        if (status === 401 || (err instanceof ApiError && err.isAuthExpired)) {
          this.coordinator.authExpired = true;
          const msg = 'Сессия Telegram истекла. Откройте приложение заново через бота.';
          this.coordinator.structuralDeletes.set(setId, {
            setId,
            status: 'error',
            errorMessage: msg,
            promise: null,
          });
          const active = this.coordinator.activeController;
          if (active && !active.isDisposed()) {
            active.authExpired = true;
            active.onSessionInvalidated?.();
          }
          return { ok: false, reason: 'auth_expired', errorMessage: msg };
        }
        if (status === 429) {
          const msg =
            err instanceof Error && err.message ? err.message : 'Слишком много запросов (429).';
          this.coordinator.structuralDeletes.set(setId, {
            setId,
            status: 'ambiguous_unresolved',
            errorMessage: msg,
            promise: null,
          });
          const active = this.coordinator.activeController;
          if (active && !active.isDisposed()) {
            active.applyRateLimitError(err, msg);
          }
          return { ok: false, reason: 'rate_limited', errorMessage: msg };
        }
        if (status === 404 || isRetryableNetworkOrServerError(err)) {
          // Never blindly retry DELETE: reconcile with authoritative server state.
          return await this.reconcileDeleteSetFromServer(setId);
        }
        const msg =
          err instanceof Error && err.message ? err.message : 'Не удалось удалить подход.';
        this.coordinator.structuralDeletes.set(setId, {
          setId,
          status: 'error',
          errorMessage: msg,
          promise: null,
        });
        return { ok: false, reason: 'error', errorMessage: msg };
      } finally {
        this.coordinator.inFlightStructuralPromises.delete(work);
        const current = this.coordinator.structuralDeletes.get(setId);
        if (current) {
          current.promise = null;
        }
        this.coordinator.activeController?.emit();
        maybeEvictCoordinator(this.sessionId);
      }
    })();

    delRecord.promise = work;
    this.coordinator.inFlightStructuralPromises.add(work);
    this.emit();
    return work;
  }

  reconcileDeleteSet(setId: number): Promise<DeleteSetResult> {
    if (this.disposed || !this.coordinator.isAuthorizedOwner(this, this.ownerToken)) {
      return Promise.resolve({
        ok: false,
        reason: 'controller_disposed',
        errorMessage: 'Контроллер сохранения был остановлен.',
      });
    }
    if (this.coordinator.isMutationBlocked()) {
      return Promise.resolve({
        ok: false,
        reason: 'session_closing',
        errorMessage: 'Тренировка закрывается или уже завершена.',
      });
    }
    if (this.authExpired || this.coordinator.authExpired) {
      return Promise.resolve({
        ok: false,
        reason: 'auth_expired',
        errorMessage: 'Сессия Telegram истекла. Откройте приложение заново через бота.',
      });
    }
    if (this.sessionInvalidated || this.coordinator.sessionInvalidated) {
      return Promise.resolve({
        ok: false,
        reason: 'session_invalidated',
        errorMessage: 'Эта тренировка уже завершена или отменена.',
      });
    }
    if (this.isRateLimitOverflowBlocked() || this.isRateLimitActive()) {
      return Promise.resolve({
        ok: false,
        reason: 'rate_limited',
        errorMessage:
          this.coordinator.rateLimitOverflowError ??
          this.coordinator.rateLimitMessage ??
          'Слишком много запросов. Повторите через несколько секунд.',
      });
    }
    const existing = this.coordinator.structuralDeletes.get(setId);
    if (existing?.status === 'deleting' && existing.promise) {
      return existing.promise;
    }
    let work!: Promise<DeleteSetResult>;
    work = (async (): Promise<DeleteSetResult> => {
      try {
        if (!this.coordinator.retryMetadataHydrated) {
          await this.coordinator.ensureRetryMetadataHydrated();
        }
        if (this.disposed || !this.coordinator.isAuthorizedOwner(this, this.ownerToken)) {
          return {
            ok: false,
            reason: 'controller_disposed',
            errorMessage: 'Контроллер сохранения был остановлен.',
          };
        }
        if (this.coordinator.isMutationBlocked()) {
          return {
            ok: false,
            reason: 'session_closing',
            errorMessage: 'Тренировка закрывается или уже завершена.',
          };
        }
        if (this.authExpired || this.coordinator.authExpired) {
          return {
            ok: false,
            reason: 'auth_expired',
            errorMessage: 'Сессия Telegram истекла. Откройте приложение заново через бота.',
          };
        }
        if (this.sessionInvalidated || this.coordinator.sessionInvalidated) {
          return {
            ok: false,
            reason: 'session_invalidated',
            errorMessage: 'Эта тренировка уже завершена или отменена.',
          };
        }
        const rateOrPersistenceBlock = this.checkRateLimitOrPersistenceBlock();
        if (rateOrPersistenceBlock) {
          return {
            ok: false,
            reason:
              rateOrPersistenceBlock.reason === 'retry_metadata_unrecoverable'
                ? 'retry_metadata_unrecoverable'
                : rateOrPersistenceBlock.reason === 'persistence_corrupted'
                  ? 'persistence_corrupted'
                  : 'rate_limited',
            errorMessage:
              rateOrPersistenceBlock.errorMessage ??
              'Синхронизация временно приостановлена.',
          };
        }
        return await this.reconcileDeleteSetFromServer(setId);
      } finally {
        this.coordinator.inFlightStructuralPromises.delete(work);
        this.coordinator.activeController?.emit();
        maybeEvictCoordinator(this.sessionId);
      }
    })();
    this.coordinator.inFlightStructuralPromises.add(work);
    this.emit();
    return work;
  }

  dismissDeleteSetError(setId: number): void {
    if (this.disposed || !this.coordinator.isAuthorizedOwner(this, this.ownerToken)) return;
    const existing = this.coordinator.structuralDeletes.get(setId);
    if (!existing || existing.status !== 'error') return;
    this.coordinator.structuralDeletes.delete(setId);
    this.emit();
  }

  hasBlockingWorkForFinish(): boolean {
    if (
      !this.coordinator.retryMetadataHydrated ||
      !this.coordinator.idbDraftsHydrated ||
      this.coordinator.retryMetadataHealth !== 'healthy' ||
      this.coordinator.retryPersistenceFailed ||
      this.coordinator.authExpired ||
      this.coordinator.sessionInvalidated ||
      this.coordinator.inFlightBySetId.size > 0 ||
      this.coordinator.hasPendingStructuralWork() ||
      this.drafts.size > 0 ||
      this.coordinator.rateLimitOverflowError !== null ||
      (this.coordinator.rateLimitUntilMs !== null &&
        this.coordinator.rateLimitUntilMs > Date.now()) ||
      (this.coordinator.idbDraftsResult !== null &&
        (this.coordinator.idbDraftsResult.drafts.length > 0 ||
          this.coordinator.idbDraftsResult.corrupted))
    ) {
      return true;
    }
    const loaded = loadPersistedQueueDetailed(this.sessionId, this.storage);
    return (
      loaded.drafts.length > 0 ||
      loaded.corrupted ||
      loaded.retryKind === 'unavailable' ||
      loaded.retryKind === 'transient_read_error' ||
      loaded.rateLimitOverflowError !== null ||
      (loaded.rateLimitUntilMs !== null && loaded.rateLimitUntilMs > Date.now())
    );
  }

  async flushAll(): Promise<FlushResult> {
    // F-07: A disposed controller MUST NEVER return `{ ok: true }` if unconfirmed changes exist.
    if (!this.coordinator.retryMetadataHydrated) {
      await this.coordinator.ensureRetryMetadataHydrated();
    }

    if (this.disposed) {
      const persisted = loadPersistedQueueDetailed(this.sessionId, this.storage);
      if (this.drafts.size > 0 || persisted.drafts.length > 0 || persisted.corrupted) {
        return {
          ok: false,
          reason: 'controller_disposed',
          errorMessage: 'Контроллер сохранения был остановлен до подтверждения изменений.',
        };
      }
      return { ok: true };
    }

    if (this.coordinator.isNetworkBlocked()) {
      return {
        ok: false,
        reason: 'session_invalidated',
        errorMessage: 'Тренировка уже находится в процессе закрытия.',
      };
    }

    if (this.coordinator.retryMetadataHealth === 'retry_metadata_unrecoverable') {
      return {
        ok: false,
        reason: 'retry_metadata_unrecoverable',
        errorMessage:
          this.coordinator.retryPersistenceError ??
          'Повреждены метаданные ограничения частоты запросов (Retry-After).',
      };
    }

    if (this.isRetryPersistenceBlocked()) {
      const recovered = await this.recoverRetryPersistence();
      if (!recovered) {
        return {
          ok: false,
          reason: 'persistence_corrupted',
          errorMessage:
            this.coordinator.retryPersistenceError ??
            this.persistenceError ??
            'Не удалось подтвердить сохранность ограничения Retry-After.',
        };
      }
    }

    if (this.persistenceCorrupted) {
      return {
        ok: false,
        reason: 'persistence_corrupted',
        errorMessage:
          this.persistenceError ?? 'Не удалось прочитать сохранённые черновики тренировки.',
      };
    }

    if (this.authExpired) {
      return {
        ok: false,
        reason: 'auth_expired',
        errorMessage: 'Сессия Telegram истекла. Откройте приложение заново через бота.',
      };
    }

    if (this.isRateLimitOverflowBlocked()) {
      return {
        ok: false,
        reason: 'rate_limited',
        errorMessage:
          this.coordinator.rateLimitOverflowError ??
          'Сервер вернул слишком большой срок ожидания (Retry-After). Повторите позже.',
      };
    }

    if (this.isRateLimitActive()) {
      return {
        ok: false,
        reason: 'rate_limited',
        errorMessage:
          this.lastRetryableMessage ??
          this.coordinator.rateLimitMessage ??
          'Слишком много запросов. Повторите через несколько секунд.',
      };
    }

    // Clear 5xx backoff for explicit Finish attempt (never touches rateLimitUntilMs).
    this.backoffUntilMs = null;
    this.lastRetryableReason = null;
    this.lastRetryableMessage = null;
    this.clearSessionRetryTimer();

    if (this.coordinator.inFlightStructuralPromises.size > 0) {
      await this.coordinator.waitForAllInFlight();
      if (this.disposed) {
        return {
          ok: false,
          reason: 'controller_disposed',
          errorMessage: 'Контроллер сохранения был остановлен во время отправки.',
        };
      }
      if (this.authExpired || this.coordinator.authExpired) {
        return {
          ok: false,
          reason: 'auth_expired',
          errorMessage: 'Сессия Telegram истекла. Откройте приложение заново через бота.',
        };
      }
      if (this.sessionInvalidated || this.coordinator.sessionInvalidated) {
        return {
          ok: false,
          reason: 'session_invalidated',
          errorMessage: 'Эта тренировка уже завершена или отменена.',
        };
      }
      const postWaitBlock = this.checkRateLimitOrPersistenceBlock();
      if (postWaitBlock) {
        return postWaitBlock;
      }
    }
    if (this.coordinator.hasPendingStructuralWork()) {
      const structuralResult = await this.reconcilePendingStructuralWork();
      if (!structuralResult.ok) {
        return structuralResult;
      }
    }

    const maxPasses = 20;
    for (let pass = 0; pass < maxPasses; pass += 1) {
      if (this.disposed) {
        return {
          ok: false,
          reason: 'controller_disposed',
          errorMessage: 'Контроллер сохранения был остановлен во время отправки.',
        };
      }

      for (const setId of Array.from(this.debounceTimers.keys())) {
        this.clearDebounceTimer(setId);
        const draft = this.drafts.get(setId);
        if (draft && draft.status === 'pending' && draft.localRev > draft.ackedRev) {
          this.enqueueReady(setId);
        }
      }
      for (const draft of this.drafts.values()) {
        if (draft.status === 'pending' && draft.localRev > draft.ackedRev) {
          this.enqueueReady(draft.setId);
        }
      }

      this.pump();

      if (
        this.inFlightBySetId.size === 0 &&
        this.coordinator.inFlightBySetId.size === 0 &&
        this.coordinator.inFlightStructuralPromises.size === 0
      ) {
        break;
      }

      await this.coordinator.waitForAllInFlight();

      if (this.disposed) {
        return {
          ok: false,
          reason: 'controller_disposed',
          errorMessage: 'Контроллер сохранения был остановлен во время отправки.',
        };
      }
      if (this.authExpired) {
        return {
          ok: false,
          reason: 'auth_expired',
          errorMessage: 'Сессия Telegram истекла. Откройте приложение заново через бота.',
        };
      }
      if (this.sessionInvalidated) {
        return {
          ok: false,
          reason: 'session_invalidated',
          errorMessage: 'Эта тренировка уже завершена или отменена.',
        };
      }
      if (this.getEffectivePauseUntil() !== null) {
        return {
          ok: false,
          reason: this.lastRetryableReason ?? 'retryable_error',
          errorMessage:
            this.lastRetryableMessage ?? 'Не удалось сохранить изменения перед завершением.',
        };
      }
    }

    for (const draft of this.drafts.values()) {
      if (draft.status === 'conflict') {
        return {
          ok: false,
          reason: 'conflict',
          errorMessage: 'Обнаружен конфликт несохранённых изменений подхода с сервером.',
        };
      }
      if (draft.status === 'missing_on_server') {
        return {
          ok: false,
          reason: 'missing_on_server',
          errorMessage: 'Некоторые несохранённые подходы отсутствуют на сервере.',
        };
      }
      if (draft.status === 'validation_blocked') {
        return {
          ok: false,
          reason: 'validation_blocked',
          errorMessage:
            draft.validationError ?? 'Есть несохранённые изменения с ошибкой валидации.',
        };
      }
      if (draft.localRev > draft.ackedRev) {
        return {
          ok: false,
          reason: this.lastRetryableReason ?? 'retryable_error',
          errorMessage:
            this.lastRetryableMessage ?? 'Остались неподтверждённые изменения подходов.',
        };
      }
    }

    const firstError = Object.values(this.setErrors)[0];
    if (firstError) {
      return {
        ok: false,
        reason: 'validation_error',
        errorMessage: firstError,
      };
    }

    return { ok: true };
  }

  clearSessionQueue(): void {
    // D-01 / E-02: Disposed/stale controllers and any closing/closed lifecycle state MUST NOT
    // clear drafts, timers, localStorage, or retry metadata.
    if (
      this.disposed ||
      !this.coordinator.isAuthorizedOwner(this, this.ownerToken) ||
      this.coordinator.isMutationBlocked()
    ) {
      return;
    }
    this.clearAllTimers();
    this.readyQueue = [];
    this.drafts.clear();
    this.confirmedSets.clear();
    this.consecutive422Count.clear();
    this.preserveErrorAfterPartialRecovery.clear();
    this.rateLimitUntilMs = null;
    this.backoffUntilMs = null;
    this.sessionBackoffAttempts = 0;
    this.lastRetryableReason = null;
    this.lastRetryableMessage = null;
    this.persistenceCorrupted = false;
    this.setErrors = {};
    const result = this.coordinator.resetForConfirmedClose(this.storage);
    this.isPersisted = result.ok;
    this.persistenceError = result.error;
    this.emit();
  }

  private clearAllTimers(): void {
    for (const handle of this.debounceTimers.values()) {
      clearTimeout(handle);
    }
    this.debounceTimers.clear();
    this.clearSessionRetryTimer();
  }

  /**
   * Idempotent disposal (F-07 / N-01):
   * - removes this instance from the registry so stale disposed controllers can never linger;
   * - preserves session coordinator in-flight tracking & authoritative Retry-After deadline;
   * - cleans up timers and global listeners without deleting persisted drafts;
   * - clears storage ONLY when explicitly authorized (`clearStorage: true`) after confirmed
   *   session closure (and when `forceClearStorage` or no unresolved blocked drafts remain).
   */
  dispose(options: { clearStorage?: boolean; forceClearStorage?: boolean } = {}): void {
    // E-02: Once disposed, this controller's destructive authority is permanently revoked.
    // Any repeated dispose() call MUST be a strict no-op even if activeController === null.
    if (this.disposed) {
      maybeEvictCoordinator(this.sessionId);
      return;
    }

    const authorizedToClear = Boolean(
      options.clearStorage &&
        this.coordinator.authorizeDestructiveClear(this, this.ownerToken, {
          forceClearStorage: options.forceClearStorage,
          hasBlockedDrafts: this.hasBlockedDrafts(),
        }),
    );

    if (sessionControllers.get(this.sessionId) === this) {
      sessionControllers.delete(this.sessionId);
    }
    this.disposed = true;
    this.coordinator.releaseOwnership(this, this.ownerToken);
    this.clearAllTimers();
    this.detachGlobalListeners();
    this.readyQueue = [];
    this.listeners.clear();
    if (authorizedToClear) {
      this.coordinator.resetForConfirmedClose(this.storage);
    }
    maybeEvictCoordinator(this.sessionId);
  }
}

// ---------------------------------------------------------------------------
// Session-scoped registry
// ---------------------------------------------------------------------------

const sessionControllers = new Map<number, GymSessionController>();

export function getGymSessionController(
  options: GymSessionControllerOptions,
): GymSessionController {
  const coordinator = sessionCoordinators.get(options.sessionId);
  if (coordinator && coordinator.hasPendingOrFailedCleanup()) {
    void coordinator.retryPendingCleanup(options.storage);
    throw new Error(
      coordinator.cleanupError ??
        'Предыдущие локальные данные тренировки ещё не очищены.',
    );
  }
  const existing = sessionControllers.get(options.sessionId);
  if (existing && !existing.isDisposed()) {
    existing.configure(options);
    return existing;
  }
  if (existing && existing.isDisposed()) {
    sessionControllers.delete(options.sessionId);
  }
  const created = new GymSessionController(options);
  sessionControllers.set(options.sessionId, created);
  return created;
}

export async function retrySessionCleanup(
  sessionId: number,
  storage?: StorageLike | null,
): Promise<boolean> {
  const coordinator = sessionCoordinators.get(sessionId);
  if (!coordinator || !coordinator.hasPendingOrFailedCleanup()) {
    return true;
  }
  const ok = await coordinator.retryPendingCleanup(storage);
  maybeEvictCoordinator(sessionId);
  return ok && !coordinator.hasPendingOrFailedCleanup();
}

export function getExistingGymSessionController(
  sessionId: number,
): GymSessionController | null {
  const existing = sessionControllers.get(sessionId);
  if (!existing || existing.isDisposed()) {
    if (existing?.isDisposed()) {
      sessionControllers.delete(sessionId);
    }
    return null;
  }
  return existing;
}

export function disposeGymSessionController(
  sessionId: number,
  options: { clearStorage?: boolean; forceClearStorage?: boolean } = {},
): void {
  const existing = sessionControllers.get(sessionId);
  if (existing) {
    existing.dispose(options);
  } else if (options.clearStorage) {
    const coordinator = sessionCoordinators.get(sessionId);
    if (
      !coordinator ||
      coordinator.lifecycleState === 'closed' ||
      !coordinator.isMutationBlocked()
    ) {
      if (coordinator) {
        coordinator.resetForConfirmedClose();
      } else {
        clearPersistedQueue(sessionId);
      }
    }
    maybeEvictCoordinator(sessionId);
  }
}

/**
 * Idempotently transitions the session coordinator into closing state synchronously
 * before any await during Finish or Abandon (A-01).
 * Returns `false` if a close flow is already in progress or completed.
 */
export function beginSessionClose(
  sessionId: number,
  action: 'finish' | 'abandon',
): boolean {
  const coordinator = getOrCreateCoordinator(sessionId);
  if (
    coordinator.lifecycleState !== 'active' &&
    coordinator.lifecycleState !== 'closing_uncertain'
  ) {
    return false;
  }
  coordinator.closeAction = action;
  coordinator.lifecycleState = action === 'finish' ? 'closing_flushing' : 'closing_submitting';
  coordinator.activeController?.onLifecycleStateChanged();
  return true;
}

export function markSessionCloseSubmitting(sessionId: number): void {
  const coordinator = sessionCoordinators.get(sessionId);
  if (!coordinator || coordinator.lifecycleState === 'closed') return;
  coordinator.lifecycleState = 'closing_submitting';
  coordinator.activeController?.onLifecycleStateChanged();
}

export function abortSessionClose(
  sessionId: number,
  options: { confirmedStillActive: boolean; clearInvalidated?: boolean },
): void {
  const coordinator = sessionCoordinators.get(sessionId);
  if (!coordinator || coordinator.lifecycleState === 'closed') return;
  if (options.confirmedStillActive) {
    coordinator.lifecycleState = 'active';
    coordinator.closeAction = null;
    if (options.clearInvalidated) {
      coordinator.sessionInvalidated = false;
    }
    coordinator.activeController?.onLifecycleStateChanged({
      clearInvalidated: options.clearInvalidated,
    });
  } else {
    coordinator.lifecycleState = 'closing_uncertain';
    coordinator.activeController?.onLifecycleStateChanged();
  }
}

export function confirmSessionClosed(
  sessionId: number,
  storage: StorageLike | null = getDefaultStorage(),
): void {
  const coordinator = sessionCoordinators.get(sessionId);
  if (coordinator) {
    coordinator.lifecycleState = 'closed';
  }
  const existing = sessionControllers.get(sessionId);
  if (existing) {
    existing.dispose({ clearStorage: true, forceClearStorage: true });
  } else if (coordinator) {
    coordinator.resetForConfirmedClose(storage);
  } else {
    clearPersistedQueue(sessionId, storage);
  }
  maybeEvictCoordinator(sessionId);
}

export function hasPendingInFlightBeforeAbandon(sessionId: number): boolean {
  const coordinator = sessionCoordinators.get(sessionId);
  return Boolean(
    coordinator &&
      (coordinator.inFlightBySetId.size > 0 ||
        coordinator.inFlightStructuralPromises.size > 0),
  );
}

export async function waitForSessionInFlightBeforeAbandon(sessionId: number): Promise<void> {
  const coordinator = sessionCoordinators.get(sessionId);
  if (
    coordinator &&
    (coordinator.inFlightBySetId.size > 0 || coordinator.inFlightStructuralPromises.size > 0)
  ) {
    await coordinator.waitForAllInFlight();
  }
}

export function hasPendingWorkBeforeFinish(
  sessionId: number,
  storage: StorageLike | null = getDefaultStorage(),
): boolean {
  const existing = getExistingGymSessionController(sessionId);
  if (existing) {
    return existing.hasBlockingWorkForFinish();
  }
  const coordinator = sessionCoordinators.get(sessionId);
  if (
    coordinator &&
    (!coordinator.retryMetadataHydrated ||
      !coordinator.idbDraftsHydrated ||
      (coordinator.idbDraftsResult !== null &&
        (coordinator.idbDraftsResult.drafts.length > 0 ||
          coordinator.idbDraftsResult.corrupted ||
          (coordinator.idbDraftsResult.extraFields !== undefined &&
            parsePersistedStructuralAdds(coordinator.idbDraftsResult.extraFields).length > 0))) ||
      coordinator.retryPersistenceFailed ||
      coordinator.inFlightBySetId.size > 0 ||
      coordinator.hasPendingStructuralWork() ||
      coordinator.rateLimitOverflowError !== null ||
      (coordinator.rateLimitUntilMs !== null && coordinator.rateLimitUntilMs > Date.now()))
  ) {
    return true;
  }
  const loaded = loadPersistedQueueDetailed(sessionId, storage);
  return (
    loaded.drafts.length > 0 ||
    parsePersistedStructuralAdds(loaded.extraFields).length > 0 ||
    loaded.corrupted ||
    loaded.retryKind === 'unavailable' ||
    loaded.retryKind === 'transient_read_error' ||
    loaded.rateLimitOverflowError !== null ||
    (loaded.rateLimitUntilMs !== null && loaded.rateLimitUntilMs > Date.now())
  );
}

/**
 * Coordinates the real Finish flow with the session-scoped autosave controller (F-03 / F-07 / N-01 / N-02 / A-01 / A-02).
 * - Uses the live controller if present.
 * - Waits for any in-flight operations from a disposed predecessor controller before
 *   inspecting persisted state or creating a recovery controller.
 * - Hydrates IndexedDB retry metadata before checking rate limits or sending requests.
 * - Blocks Finish on active Retry-After deadlines, overflowed Retry-After, or corrupted storage.
 */
export async function flushSessionBeforeFinish(
  sessionId: number,
  queryClient: QueryClient,
  storage: StorageLike | null = getDefaultStorage(),
  retryBackend?: RetryMetadataBackend | null,
): Promise<FlushResult> {
  const existing = getExistingGymSessionController(sessionId);
  if (existing) {
    if (retryBackend !== undefined) {
      existing.configure({ retryBackend });
    }
    const result = await existing.flushAll();
    if (result.reason !== 'controller_disposed') {
      return result;
    }
    // Controller was disposed concurrently during Finish -> fall through to recovery path!
  }

  const coordinator =
    retryBackend !== undefined
      ? getOrCreateCoordinator(sessionId, retryBackend)
      : sessionCoordinators.get(sessionId);
  if (coordinator && coordinator.hasPendingOrFailedCleanup()) {
    const cleaned = await coordinator.retryPendingCleanup(storage);
    maybeEvictCoordinator(sessionId);
    if (!cleaned || coordinator.hasPendingOrFailedCleanup()) {
      return {
        ok: false,
        reason: 'persistence_corrupted',
        errorMessage:
          coordinator.cleanupError ??
          'Не удалось очистить предыдущие локальные данные тренировки.',
      };
    }
  }
  if (coordinator) {
    await coordinator.waitForAllInFlight();
    if (!coordinator.retryMetadataHydrated) {
      await coordinator.ensureRetryMetadataHydrated();
    }
    if (coordinator.retryMetadataHealth === 'retry_metadata_unrecoverable') {
      return {
        ok: false,
        reason: 'retry_metadata_unrecoverable',
        errorMessage:
          coordinator.retryPersistenceError ??
          'Повреждены метаданные ограничения частоты запросов (Retry-After).',
      };
    }
    if (coordinator.retryPersistenceFailed) {
      return {
        ok: false,
        reason: 'persistence_corrupted',
        errorMessage:
          coordinator.retryPersistenceError ??
          'Не удалось подтвердить сохранность ограничения Retry-After.',
      };
    }
    if (coordinator.authExpired) {
      return {
        ok: false,
        reason: 'auth_expired',
        errorMessage: 'Сессия Telegram истекла. Откройте приложение заново через бота.',
      };
    }
    if (coordinator.sessionInvalidated) {
      return {
        ok: false,
        reason: 'session_invalidated',
        errorMessage: 'Эта тренировка уже завершена или отменена.',
      };
    }
    if (coordinator.rateLimitOverflowError) {
      return {
        ok: false,
        reason: 'rate_limited',
        errorMessage: coordinator.rateLimitOverflowError,
      };
    }
    if (coordinator.rateLimitUntilMs !== null && coordinator.rateLimitUntilMs > Date.now()) {
      return {
        ok: false,
        reason: 'rate_limited',
        errorMessage:
          coordinator.rateLimitMessage ??
          'Слишком много запросов. Повторите через несколько секунд.',
      };
    }
  }

  const loaded = loadPersistedQueueDetailed(sessionId, storage);
  if (
    loaded.retryKind === 'corrupted_record' ||
    loaded.retryKind === 'unknown_version' ||
    loaded.retryKind === 'invalid_timestamp'
  ) {
    return {
      ok: false,
      reason: 'retry_metadata_unrecoverable',
      errorMessage:
        loaded.error ?? 'Повреждены метаданные ограничения частоты запросов (Retry-After).',
    };
  }
  if (loaded.retryKind === 'unavailable' || loaded.retryKind === 'transient_read_error') {
    return {
      ok: false,
      reason: 'persistence_corrupted',
      errorMessage:
        loaded.error ??
        'Локальное хранилище ограничений недоступно. Автоматическая синхронизация приостановлена.',
    };
  }
  if (!coordinator) {
    const effectiveBackend = retryBackend ?? getDefaultRetryMetadataBackend();
    if (!effectiveBackend.isAvailable()) {
      return {
        ok: false,
        reason: 'persistence_corrupted',
        errorMessage:
          'Локальное хранилище IndexedDB недоступно. Автоматическая синхронизация приостановлена.',
      };
    }
    const hydratedCoord = getOrCreateCoordinator(sessionId, effectiveBackend);
    hydratedCoord.localStorageRetryKind = loaded.retryKind;
    hydratedCoord.recomputeRetryMetadataHealth();
    if (!hydratedCoord.retryMetadataHydrated) {
      await hydratedCoord.ensureRetryMetadataHydrated();
    }
    if (hydratedCoord.retryMetadataHealth === 'retry_metadata_unrecoverable') {
      return {
        ok: false,
        reason: 'retry_metadata_unrecoverable',
        errorMessage:
          hydratedCoord.retryPersistenceError ??
          'Повреждены метаданные ограничения частоты запросов (Retry-After).',
      };
    }
    if (hydratedCoord.retryPersistenceFailed) {
      return {
        ok: false,
        reason: 'persistence_corrupted',
        errorMessage:
          hydratedCoord.retryPersistenceError ??
          'Не удалось подтвердить сохранность ограничения Retry-After.',
      };
    }
    if (hydratedCoord.rateLimitOverflowError) {
      return {
        ok: false,
        reason: 'rate_limited',
        errorMessage: hydratedCoord.rateLimitOverflowError,
      };
    }
    if (hydratedCoord.rateLimitUntilMs !== null && hydratedCoord.rateLimitUntilMs > Date.now()) {
      return {
        ok: false,
        reason: 'rate_limited',
        errorMessage:
          hydratedCoord.rateLimitMessage ??
          'Слишком много запросов. Повторите через несколько секунд.',
      };
    }
  }
  const reconciled = reconcileDraftSnapshots(loaded, coordinator?.idbDraftsResult ?? null);
  if (reconciled.corrupted) {
    return {
      ok: false,
      reason: 'persistence_corrupted',
      errorMessage:
        reconciled.error ?? 'Не удалось прочитать сохранённые черновики тренировки.',
    };
  }
  if (loaded.rateLimitOverflowError) {
    return {
      ok: false,
      reason: 'rate_limited',
      errorMessage: loaded.rateLimitOverflowError,
    };
  }
  if (loaded.rateLimitUntilMs !== null && loaded.rateLimitUntilMs > Date.now()) {
    return {
      ok: false,
      reason: 'rate_limited',
      errorMessage:
        loaded.rateLimitMessage ??
        'Слишком много запросов. Повторите через несколько секунд.',
    };
  }
  if (
    reconciled.drafts.length === 0 &&
    !coordinator?.hasPendingStructuralWork() &&
    parsePersistedStructuralAdds(loaded.extraFields).length === 0 &&
    parsePersistedStructuralAdds(coordinator?.idbDraftsResult?.extraFields ?? {}).length === 0
  ) {
    return { ok: true };
  }

  const activeCached = queryClient.getQueryData<SessionDetail | null>(
    workoutKeys.sessions.active(),
  );
  const detailCached = queryClient.getQueryData<SessionDetail | undefined>(
    workoutKeys.sessions.detail(sessionId),
  );
  const sessionData =
    (activeCached && activeCached.id === sessionId ? activeCached : null) ??
    (detailCached && detailCached.id === sessionId ? detailCached : null);

  if (!sessionData) {
    return {
      ok: false,
      reason: 'retryable_error',
      errorMessage: 'Не удалось загрузить данные сессии для сохранения несохранённых подходов.',
    };
  }

  const controller = getGymSessionController({
    sessionId,
    queryClient,
    storage,
    retryBackend,
  });
  controller.syncServerSession(sessionData);
  return controller.flushAll();
}

export function hasSessionCoordinatorForTests(sessionId: number): boolean {
  return sessionCoordinators.has(sessionId);
}

export function getSessionCoordinatorCountForTests(): number {
  return sessionCoordinators.size;
}

export function getSessionCleanupStateForTests(sessionId: number): {
  cleanupState: CoordinatorCleanupState | null;
  cleanupError: string | null;
  pendingCleanupTargets: {
    localStorage: boolean;
    retryMetadata: boolean;
    idbDrafts: boolean;
  } | null;
} {
  const coordinator = sessionCoordinators.get(sessionId);
  if (!coordinator) {
    return {
      cleanupState: null,
      cleanupError: null,
      pendingCleanupTargets: null,
    };
  }
  return {
    cleanupState: coordinator.cleanupState,
    cleanupError: coordinator.cleanupError,
    pendingCleanupTargets: { ...coordinator.pendingCleanupTargets },
  };
}

export function resetGymSessionControllersForTests(): void {
  for (const controller of Array.from(sessionControllers.values())) {
    controller.dispose({ clearStorage: false });
  }
  sessionControllers.clear();
  sessionCoordinators.clear();
}
