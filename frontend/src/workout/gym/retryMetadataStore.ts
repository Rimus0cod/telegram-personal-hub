import { MAX_SAFE_TIMESTAMP_MS } from '../../api/client';
import { isValidPersistedDraft, type PersistedSetDraft } from './autosaveQueue';

export interface PersistedRetryMetadata {
  version: 1;
  sessionId: number;
  rateLimitUntilMs: number | null;
  rateLimitMessage: string | null;
  rateLimitOverflowError: string | null;
  updatedAt: number;
  writeSeq: number;
}

export type RetryMetadataReadKind =
  | 'unavailable'
  | 'absent'
  | 'valid_deadline'
  | 'transient_read_error'
  | 'corrupted_record'
  | 'unknown_version'
  | 'invalid_timestamp';

export interface RetryMetadataReadResult {
  kind: RetryMetadataReadKind;
  available: boolean;
  found: boolean;
  corrupted: boolean;
  error: string | null;
  metadata: PersistedRetryMetadata | null;
}

export interface RetryMetadataWriteResult {
  ok: boolean;
  available: boolean;
  error: string | null;
}

export interface PersistedDraftsRecord {
  version: 1;
  sessionId: number;
  envelopeSeq: number;
  updatedAt: number;
  drafts: PersistedSetDraft[];
}

export interface DraftsReadResult {
  available: boolean;
  found: boolean;
  corrupted: boolean;
  error: string | null;
  drafts: PersistedSetDraft[];
  envelopeSeq: number | null;
}

export interface DraftsWriteResult {
  ok: boolean;
  available: boolean;
  error: string | null;
}

export interface RetryMetadataBackend {
  isAvailable(): boolean;
  read(sessionId: number): Promise<RetryMetadataReadResult>;
  write(sessionId: number, record: PersistedRetryMetadata): Promise<RetryMetadataWriteResult>;
  remove(sessionId: number): Promise<RetryMetadataWriteResult>;
  readDrafts?(sessionId: number): Promise<DraftsReadResult>;
  writeDrafts?(sessionId: number, record: PersistedDraftsRecord): Promise<DraftsWriteResult>;
  removeDrafts?(sessionId: number): Promise<DraftsWriteResult>;
}

const IDB_NAME = 'tph_workout_retry_v1';
const IDB_VERSION = 2;
const IDB_STORE = 'retry_limits';
const IDB_DRAFTS_STORE = 'session_drafts';

function classifyPersistedRetryMetadata(
  raw: unknown,
  expectedSessionId: number,
): 'valid_deadline' | 'corrupted_record' | 'unknown_version' | 'invalid_timestamp' {
  if (!raw || typeof raw !== 'object') return 'corrupted_record';
  const r = raw as Record<string, unknown>;
  if (r.version !== 1) return 'unknown_version';
  if (r.sessionId !== expectedSessionId) return 'corrupted_record';
  if (r.rateLimitUntilMs !== null && r.rateLimitUntilMs !== undefined) {
    if (
      typeof r.rateLimitUntilMs !== 'number' ||
      !Number.isFinite(r.rateLimitUntilMs) ||
      !Number.isSafeInteger(r.rateLimitUntilMs) ||
      r.rateLimitUntilMs < 0 ||
      r.rateLimitUntilMs > MAX_SAFE_TIMESTAMP_MS
    ) {
      return 'invalid_timestamp';
    }
  }
  if (
    r.rateLimitMessage !== null &&
    r.rateLimitMessage !== undefined &&
    typeof r.rateLimitMessage !== 'string'
  ) {
    return 'corrupted_record';
  }
  if (
    r.rateLimitOverflowError !== null &&
    r.rateLimitOverflowError !== undefined &&
    typeof r.rateLimitOverflowError !== 'string'
  ) {
    return 'corrupted_record';
  }
  if (typeof r.updatedAt !== 'number' || !Number.isFinite(r.updatedAt)) {
    return 'corrupted_record';
  }
  if (
    typeof r.writeSeq !== 'number' ||
    !Number.isInteger(r.writeSeq) ||
    r.writeSeq < 0
  ) {
    return 'corrupted_record';
  }
  return 'valid_deadline';
}

function openRetryDatabase(): Promise<IDBDatabase> {
  return new Promise((resolve, reject) => {
    try {
      const request = indexedDB.open(IDB_NAME, IDB_VERSION);
      request.onupgradeneeded = () => {
        const db = request.result;
        if (!db.objectStoreNames.contains(IDB_STORE)) {
          db.createObjectStore(IDB_STORE, { keyPath: 'sessionId' });
        }
        if (!db.objectStoreNames.contains(IDB_DRAFTS_STORE)) {
          db.createObjectStore(IDB_DRAFTS_STORE, { keyPath: 'sessionId' });
        }
      };
      request.onsuccess = () => resolve(request.result);
      request.onerror = () =>
        reject(request.error ?? new Error('Не удалось открыть IndexedDB для Retry-After.'));
      request.onblocked = () =>
        reject(new Error('IndexedDB заблокирована другим подключением.'));
    } catch (err) {
      reject(err);
    }
  });
}

export function createIndexedDbRetryMetadataBackend(): RetryMetadataBackend {
  return {
    isAvailable(): boolean {
      try {
        return typeof indexedDB !== 'undefined' && indexedDB !== null;
      } catch {
        return false;
      }
    },

    async read(sessionId: number): Promise<RetryMetadataReadResult> {
      if (!this.isAvailable()) {
        return {
          kind: 'unavailable',
          available: false,
          found: false,
          corrupted: false,
          error: null,
          metadata: null,
        };
      }
      let db: IDBDatabase | null = null;
      try {
        db = await openRetryDatabase();
        const database = db;
        return await new Promise<RetryMetadataReadResult>((resolve) => {
          const tx = database.transaction(IDB_STORE, 'readonly');
          const store = tx.objectStore(IDB_STORE);
          const req = store.get(sessionId);
          req.onsuccess = () => {
            const raw = req.result as unknown;
            if (raw === undefined || raw === null) {
              resolve({
                kind: 'absent',
                available: true,
                found: false,
                corrupted: false,
                error: null,
                metadata: null,
              });
              return;
            }
            const classification = classifyPersistedRetryMetadata(raw, sessionId);
            if (classification !== 'valid_deadline') {
              const errorMsg =
                classification === 'unknown_version'
                  ? 'Неподдерживаемая версия метаданных Retry-After в IndexedDB.'
                  : classification === 'invalid_timestamp'
                    ? 'Некорректная метка времени Retry-After в IndexedDB.'
                    : 'Повреждены сохранённые метаданные Retry-After в IndexedDB.';
              resolve({
                kind: classification,
                available: true,
                found: true,
                corrupted: true,
                error: errorMsg,
                metadata: null,
              });
              return;
            }
            const validRaw = raw as PersistedRetryMetadata;
            resolve({
              kind: 'valid_deadline',
              available: true,
              found: true,
              corrupted: false,
              error: null,
              metadata: {
                version: 1,
                sessionId: validRaw.sessionId,
                rateLimitUntilMs: validRaw.rateLimitUntilMs ?? null,
                rateLimitMessage: validRaw.rateLimitMessage ?? null,
                rateLimitOverflowError: validRaw.rateLimitOverflowError ?? null,
                updatedAt: validRaw.updatedAt,
                writeSeq: validRaw.writeSeq,
              },
            });
          };
          req.onerror = () => {
            resolve({
              kind: 'transient_read_error',
              available: true,
              found: false,
              corrupted: true,
              error: req.error?.message ?? 'Ошибка чтения IndexedDB.',
              metadata: null,
            });
          };
        });
      } catch (err) {
        return {
          kind: 'transient_read_error',
          available: true,
          found: false,
          corrupted: true,
          error: err instanceof Error && err.message ? err.message : 'Ошибка доступа к IndexedDB.',
          metadata: null,
        };
      } finally {
        try {
          db?.close();
        } catch {
          // ignore close errors
        }
      }
    },

    async write(
      sessionId: number,
      record: PersistedRetryMetadata,
    ): Promise<RetryMetadataWriteResult> {
      if (!this.isAvailable()) {
        return { ok: false, available: false, error: 'IndexedDB недоступна.' };
      }
      let db: IDBDatabase | null = null;
      try {
        db = await openRetryDatabase();
        const database = db;
        return await new Promise<RetryMetadataWriteResult>((resolve) => {
          const tx = database.transaction(IDB_STORE, 'readwrite');
          const store = tx.objectStore(IDB_STORE);
          store.put({ ...record, sessionId });
          tx.oncomplete = () => resolve({ ok: true, available: true, error: null });
          tx.onerror = () =>
            resolve({
              ok: false,
              available: true,
              error: tx.error?.message ?? 'Ошибка записи Retry-After в IndexedDB.',
            });
          tx.onabort = () =>
            resolve({
              ok: false,
              available: true,
              error: tx.error?.message ?? 'Транзакция IndexedDB прервана.',
            });
        });
      } catch (err) {
        return {
          ok: false,
          available: true,
          error:
            err instanceof Error && err.message
              ? err.message
              : 'Не удалось сохранить Retry-After в IndexedDB.',
        };
      } finally {
        try {
          db?.close();
        } catch {
          // ignore close errors
        }
      }
    },

    async remove(sessionId: number): Promise<RetryMetadataWriteResult> {
      if (!this.isAvailable()) {
        return { ok: true, available: false, error: null };
      }
      let db: IDBDatabase | null = null;
      try {
        db = await openRetryDatabase();
        const database = db;
        return await new Promise<RetryMetadataWriteResult>((resolve) => {
          const tx = database.transaction(IDB_STORE, 'readwrite');
          const store = tx.objectStore(IDB_STORE);
          store.delete(sessionId);
          tx.oncomplete = () => resolve({ ok: true, available: true, error: null });
          tx.onerror = () =>
            resolve({
              ok: false,
              available: true,
              error: tx.error?.message ?? 'Ошибка удаления Retry-After из IndexedDB.',
            });
          tx.onabort = () =>
            resolve({
              ok: false,
              available: true,
              error: tx.error?.message ?? 'Транзакция удаления IndexedDB прервана.',
            });
        });
      } catch (err) {
        return {
          ok: false,
          available: true,
          error:
            err instanceof Error && err.message
              ? err.message
              : 'Не удалось удалить Retry-After из IndexedDB.',
        };
      } finally {
        try {
          db?.close();
        } catch {
          // ignore close errors
        }
      }
    },

    async readDrafts(sessionId: number): Promise<DraftsReadResult> {
      if (!this.isAvailable()) {
        return {
          available: false,
          found: false,
          corrupted: false,
          error: null,
          drafts: [],
          envelopeSeq: null,
        };
      }
      let db: IDBDatabase | null = null;
      try {
        db = await openRetryDatabase();
        const database = db;
        return await new Promise<DraftsReadResult>((resolve) => {
          const tx = database.transaction(IDB_DRAFTS_STORE, 'readonly');
          const store = tx.objectStore(IDB_DRAFTS_STORE);
          const req = store.get(sessionId);
          req.onsuccess = () => {
            const raw = req.result as unknown;
            if (raw === undefined || raw === null) {
              resolve({
                available: true,
                found: false,
                corrupted: false,
                error: null,
                drafts: [],
                envelopeSeq: null,
              });
              return;
            }
            const r = raw as Partial<PersistedDraftsRecord>;
            if (
              !r ||
              typeof r !== 'object' ||
              r.version !== 1 ||
              r.sessionId !== sessionId ||
              !Array.isArray(r.drafts) ||
              typeof r.envelopeSeq !== 'number' ||
              !Number.isInteger(r.envelopeSeq) ||
              r.envelopeSeq < 0
            ) {
              resolve({
                available: true,
                found: true,
                corrupted: true,
                error: 'Повреждённый формат черновиков тренировки в IndexedDB.',
                drafts: [],
                envelopeSeq: null,
              });
              return;
            }
            const valid = r.drafts.filter(isValidPersistedDraft);
            const corrupted = valid.length !== r.drafts.length;
            resolve({
              available: true,
              found: true,
              corrupted,
              error: corrupted ? 'Часть черновиков в IndexedDB повреждена.' : null,
              drafts: valid,
              envelopeSeq: r.envelopeSeq,
            });
          };
          req.onerror = () => {
            resolve({
              available: true,
              found: false,
              corrupted: true,
              error: req.error?.message ?? 'Ошибка чтения черновиков из IndexedDB.',
              drafts: [],
              envelopeSeq: null,
            });
          };
        });
      } catch (err) {
        return {
          available: true,
          found: false,
          corrupted: true,
          error:
            err instanceof Error && err.message
              ? err.message
              : 'Ошибка доступа к IndexedDB для черновиков.',
          drafts: [],
          envelopeSeq: null,
        };
      } finally {
        try {
          db?.close();
        } catch {
          // ignore close errors
        }
      }
    },

    async writeDrafts(
      sessionId: number,
      record: PersistedDraftsRecord,
    ): Promise<DraftsWriteResult> {
      if (!this.isAvailable()) {
        return { ok: false, available: false, error: 'IndexedDB недоступна.' };
      }
      let db: IDBDatabase | null = null;
      try {
        db = await openRetryDatabase();
        const database = db;
        return await new Promise<DraftsWriteResult>((resolve) => {
          const tx = database.transaction(IDB_DRAFTS_STORE, 'readwrite');
          const store = tx.objectStore(IDB_DRAFTS_STORE);
          store.put({ ...record, sessionId });
          tx.oncomplete = () => resolve({ ok: true, available: true, error: null });
          tx.onerror = () =>
            resolve({
              ok: false,
              available: true,
              error: tx.error?.message ?? 'Ошибка записи черновиков в IndexedDB.',
            });
          tx.onabort = () =>
            resolve({
              ok: false,
              available: true,
              error: tx.error?.message ?? 'Транзакция записи черновиков прервана.',
            });
        });
      } catch (err) {
        return {
          ok: false,
          available: true,
          error:
            err instanceof Error && err.message
              ? err.message
              : 'Не удалось сохранить черновики в IndexedDB.',
        };
      } finally {
        try {
          db?.close();
        } catch {
          // ignore close errors
        }
      }
    },

    async removeDrafts(sessionId: number): Promise<DraftsWriteResult> {
      if (!this.isAvailable()) {
        return { ok: true, available: false, error: null };
      }
      let db: IDBDatabase | null = null;
      try {
        db = await openRetryDatabase();
        const database = db;
        return await new Promise<DraftsWriteResult>((resolve) => {
          const tx = database.transaction(IDB_DRAFTS_STORE, 'readwrite');
          const store = tx.objectStore(IDB_DRAFTS_STORE);
          store.delete(sessionId);
          tx.oncomplete = () => resolve({ ok: true, available: true, error: null });
          tx.onerror = () =>
            resolve({
              ok: false,
              available: true,
              error: tx.error?.message ?? 'Ошибка удаления черновиков из IndexedDB.',
            });
          tx.onabort = () =>
            resolve({
              ok: false,
              available: true,
              error: tx.error?.message ?? 'Транзакция удаления черновиков прервана.',
            });
        });
      } catch (err) {
        return {
          ok: false,
          available: true,
          error:
            err instanceof Error && err.message
              ? err.message
              : 'Не удалось удалить черновики из IndexedDB.',
        };
      } finally {
        try {
          db?.close();
        } catch {
          // ignore close errors
        }
      }
    },
  };
}

let defaultRetryMetadataBackend: RetryMetadataBackend = createIndexedDbRetryMetadataBackend();

export function getDefaultRetryMetadataBackend(): RetryMetadataBackend {
  return defaultRetryMetadataBackend;
}

export function setDefaultRetryMetadataBackendForTests(
  backend: RetryMetadataBackend | null,
): void {
  defaultRetryMetadataBackend = backend ?? createIndexedDbRetryMetadataBackend();
}
