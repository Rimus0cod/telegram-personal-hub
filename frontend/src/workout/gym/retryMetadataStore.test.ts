import { QueryClient } from '@tanstack/react-query';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { SessionDetail } from '../types';
import {
  getGymSessionController,
  resetGymSessionControllersForTests,
} from './gymSessionStore';
import {
  createIndexedDbRetryMetadataBackend,
  type PersistedDraftsRecord,
  type PersistedRetryMetadata,
} from './retryMetadataStore';

interface FakeIdbHarness {
  openCalls: number;
  dbs: Array<{
    closeCalls: number;
    onversionchange: ((ev: Event) => void) | null;
    triggerVersionChange: () => void;
    txAborts: number;
  }>;
  triggerNextOpen: (action: (req: FakeOpenRequest) => void) => void;
}

interface FakeOpenRequest {
  result: FakeDatabase;
  error: DOMException | null;
  onupgradeneeded: ((ev: Event) => void) | null;
  onsuccess: ((ev: Event) => void) | null;
  onerror: ((ev: Event) => void) | null;
  onblocked: ((ev: Event) => void) | null;
}

interface FakeDatabase {
  objectStoreNames: { contains: (name: string) => boolean };
  createObjectStore: (name: string) => void;
  close: () => void;
  onversionchange: ((ev: Event) => void) | null;
  transaction: (storeName: string, mode: string) => FakeTransaction;
}

interface FakeTransaction {
  error: DOMException | null;
  oncomplete: ((ev: Event) => void) | null;
  onerror: ((ev: Event) => void) | null;
  onabort: ((ev: Event) => void) | null;
  objectStore: () => {
    get: () => FakeGetRequest;
    put: () => void;
    delete: () => void;
  };
}

interface FakeGetRequest {
  result: unknown;
  error: DOMException | null;
  onsuccess: ((ev: Event) => void) | null;
  onerror: ((ev: Event) => void) | null;
}

function installFakeIndexedDb(
  onOpen: (req: FakeOpenRequest, db: FakeDatabase, tx: FakeTransaction, getReq: FakeGetRequest) => void,
): FakeIdbHarness {
  const harness: FakeIdbHarness = {
    openCalls: 0,
    dbs: [],
    triggerNextOpen: () => undefined,
  };

  (globalThis as unknown as { indexedDB: unknown }).indexedDB = {
    open: () => {
      harness.openCalls += 1;
      const dbMeta = {
        closeCalls: 0,
        onversionchange: null as ((ev: Event) => void) | null,
        triggerVersionChange: () => {
          db.onversionchange?.(new Event('versionchange'));
        },
        txAborts: 0,
      };
      harness.dbs.push(dbMeta);

      const getReq: FakeGetRequest = {
        result: undefined,
        error: null,
        onsuccess: null,
        onerror: null,
      };
      const tx: FakeTransaction = {
        error: null,
        oncomplete: null,
        onerror: null,
        onabort: null,
        objectStore: () => ({
          get: () => getReq,
          put: () => undefined,
          delete: () => undefined,
        }),
      };
      const db: FakeDatabase = {
        objectStoreNames: { contains: () => true },
        createObjectStore: () => undefined,
        close: () => {
          dbMeta.closeCalls += 1;
        },
        set onversionchange(fn: ((ev: Event) => void) | null) {
          dbMeta.onversionchange = fn;
        },
        get onversionchange() {
          return dbMeta.onversionchange;
        },
        transaction: () => {
          if (dbMeta.closeCalls > 0) {
            throw new DOMException('Database is closing', 'InvalidStateError');
          }
          return tx;
        },
      };
      const req: FakeOpenRequest = {
        result: db,
        error: null,
        onupgradeneeded: null,
        onsuccess: null,
        onerror: null,
        onblocked: null,
      };

      queueMicrotask(() => onOpen(req, db, tx, getReq));
      return req;
    },
  };

  return harness;
}

const sampleMetadata: PersistedRetryMetadata = {
  version: 1,
  sessionId: 50,
  rateLimitUntilMs: Date.now() + 10_000,
  rateLimitMessage: 'Too many requests',
  rateLimitOverflowError: null,
  updatedAt: Date.now(),
  writeSeq: 1,
};

const sampleDrafts: PersistedDraftsRecord = {
  version: 1,
  sessionId: 50,
  envelopeSeq: 1,
  updatedAt: Date.now(),
  drafts: [],
};

describe('Workout 1.0.3b.4.2f.6 — F-03 IndexedDB Lifecycle', () => {
  const originalIndexedDb = (globalThis as unknown as { indexedDB?: unknown }).indexedDB;

  beforeEach(() => {
    resetGymSessionControllersForTests();
  });

  afterEach(() => {
    resetGymSessionControllersForTests();
    if (originalIndexedDb === undefined) {
      delete (globalThis as unknown as { indexedDB?: unknown }).indexedDB;
    } else {
      (globalThis as unknown as { indexedDB: unknown }).indexedDB = originalIndexedDb;
    }
    vi.restoreAllMocks();
  });

  it('F-03: blocked open followed by late onsuccess immediately closes leaked DB and never returns absent', async () => {
    let savedReq: FakeOpenRequest | null = null;
    const harness = installFakeIndexedDb((req) => {
      savedReq = req;
      req.onblocked?.(new Event('blocked'));
    });

    const backend = createIndexedDbRetryMetadataBackend();
    const res = await backend.read(50);

    expect(res.kind).toBe('transient_read_error');
    expect(res.corrupted).toBe(true);
    expect(harness.dbs[0].closeCalls).toBe(0);

    // Late onsuccess fires after onblocked already rejected -> must close connection immediately!
    savedReq!.onsuccess?.(new Event('success'));
    expect(harness.dbs[0].closeCalls).toBe(1);
  });

  it('F-03: onerror followed by late onsuccess immediately closes leaked DB', async () => {
    let savedReq: FakeOpenRequest | null = null;
    const harness = installFakeIndexedDb((req) => {
      savedReq = req;
      req.error = new DOMException('Open failed', 'UnknownError');
      req.onerror?.(new Event('error'));
    });

    const backend = createIndexedDbRetryMetadataBackend();
    const writeRes = await backend.write(50, sampleMetadata);

    expect(writeRes.ok).toBe(false);
    expect(harness.dbs[0].closeCalls).toBe(0);

    savedReq!.onsuccess?.(new Event('success'));
    expect(harness.dbs[0].closeCalls).toBe(1);
  });

  it('F-03: versionchange closes connection and settles all 6 operations deterministically without hanging or returning absent', async () => {
    const harness = installFakeIndexedDb((req, db) => {
      req.onsuccess?.(new Event('success'));
      queueMicrotask(() => {
        db.onversionchange?.(new Event('versionchange'));
      });
    });

    const backend = createIndexedDbRetryMetadataBackend();

    const r1 = await backend.read(50);
    expect(r1.kind).toBe('transient_read_error');

    const r2 = await backend.write(50, sampleMetadata);
    expect(r2.ok).toBe(false);

    const r3 = await backend.remove(50);
    expect(r3.ok).toBe(false);

    const r4 = await backend.readDrafts!(50);
    expect(r4.corrupted).toBe(true);

    const r5 = await backend.writeDrafts!(50, sampleDrafts);
    expect(r5.ok).toBe(false);

    const r6 = await backend.removeDrafts!(50);
    expect(r6.ok).toBe(false);

    expect(harness.dbs).toHaveLength(6);
    for (const db of harness.dbs) {
      expect(db.closeCalls).toBe(1);
    }
  });

  it('F-03: transaction abort settles all 6 operations deterministically and never turns read error into absent', async () => {
    const harness = installFakeIndexedDb((req, _db, tx) => {
      req.onsuccess?.(new Event('success'));
      queueMicrotask(() => {
        tx.error = new DOMException('Aborted', 'AbortError');
        tx.onabort?.(new Event('abort'));
      });
    });

    const backend = createIndexedDbRetryMetadataBackend();

    const r1 = await backend.read(50);
    expect(r1.kind).toBe('transient_read_error');

    const r2 = await backend.write(50, sampleMetadata);
    expect(r2.ok).toBe(false);

    const r3 = await backend.remove(50);
    expect(r3.ok).toBe(false);

    const r4 = await backend.readDrafts!(50);
    expect(r4.corrupted).toBe(true);

    const r5 = await backend.writeDrafts!(50, sampleDrafts);
    expect(r5.ok).toBe(false);

    const r6 = await backend.removeDrafts!(50);
    expect(r6.ok).toBe(false);

    for (const db of harness.dbs) {
      expect(db.closeCalls).toBe(1);
    }
  });

  it('F-03: blocked IndexedDB open keeps GymSessionController fail-closed in transient_io_failed', async () => {
    installFakeIndexedDb((req) => {
      req.onblocked?.(new Event('blocked'));
    });

    const backend = createIndexedDbRetryMetadataBackend();
    const queryClient = new QueryClient();
    const session: SessionDetail = {
      id: 50,
      name: 'IDB Blocked Session',
      status: 'in_progress',
      started_at: '2026-12-10T12:00:00.000Z',
      finished_at: null,
      duration_seconds: null,
      notes: null,
      program_id: null,
      program_week_id: null,
      template_id: null,
      exercise_count: 0,
      planned_sets: 0,
      working_sets: 0,
      completed_sets: 0,
      planned_volume: 0,
      actual_volume: 0,
      unknown_planned_sets: 0,
      unknown_actual_sets: 0,
      created_at: '2026-12-10T12:00:00.000Z',
      updated_at: '2026-12-10T12:00:00.000Z',
      exercises: [],
    };

    const controller = getGymSessionController({
      sessionId: 50,
      queryClient,
      retryBackend: backend,
    });
    controller.syncServerSession(session);
    await Promise.resolve();
    await Promise.resolve();
    await Promise.resolve();

    expect(controller.getSnapshot().retryMetadataHealth).toBe('transient_io_failed');
  });

  it('F-03-1: onupgradeneeded error aborts upgrade transaction so subsequent reopen retries full schema creation', async () => {
    const stores = new Set<string>();
    let abortCalls = 0;
    let attempt = 0;

    (globalThis as unknown as { indexedDB: unknown }).indexedDB = {
      open: () => {
        attempt += 1;
        const currentAttempt = attempt;
        const pendingStores = new Set<string>(stores);
        const upgradeTx = {
          abort: () => {
            abortCalls += 1;
            pendingStores.clear();
          },
        };
        const getReq: FakeGetRequest = {
          result: undefined,
          error: null,
          onsuccess: null,
          onerror: null,
        };
        const tx: FakeTransaction = {
          error: null,
          oncomplete: null,
          onerror: null,
          onabort: null,
          objectStore: () => ({
            get: () => {
              queueMicrotask(() => {
                getReq.onsuccess?.(new Event('success'));
              });
              return getReq;
            },
            put: () => undefined,
            delete: () => undefined,
          }),
        };
        const db: FakeDatabase = {
          objectStoreNames: { contains: (name: string) => pendingStores.has(name) },
          createObjectStore: (name: string) => {
            if (currentAttempt === 1 && name === 'session_drafts') {
              throw new DOMException('Quota exceeded during upgrade', 'QuotaExceededError');
            }
            pendingStores.add(name);
          },
          close: () => undefined,
          onversionchange: null,
          transaction: () => tx,
        };
        const req = {
          result: db,
          transaction: upgradeTx,
          error: null as DOMException | null,
          onupgradeneeded: null as ((ev: Event) => void) | null,
          onsuccess: null as ((ev: Event) => void) | null,
          onerror: null as ((ev: Event) => void) | null,
          onblocked: null as ((ev: Event) => void) | null,
        };

        queueMicrotask(() => {
          if (stores.size === 0) {
            req.onupgradeneeded?.(new Event('upgradeneeded'));
            if (abortCalls === 0 || currentAttempt > 1) {
              for (const s of pendingStores) stores.add(s);
            }
          }
          if (currentAttempt === 1) {
            req.error = new DOMException('Aborted', 'AbortError');
            req.onerror?.(new Event('error'));
          } else {
            req.onsuccess?.(new Event('success'));
          }
        });
        return req;
      },
    };

    const backend = createIndexedDbRetryMetadataBackend();
    const firstRead = await backend.read(50);
    expect(firstRead.kind).toBe('transient_read_error');
    expect(abortCalls).toBe(1);
    expect(stores.size).toBe(0);

    // Reopen runs full upgrade again and creates both stores
    const secondRead = await backend.read(50);
    expect(secondRead.kind).toBe('absent');
    expect(stores.has('retry_limits')).toBe(true);
    expect(stores.has('session_drafts')).toBe(true);
  });
});
