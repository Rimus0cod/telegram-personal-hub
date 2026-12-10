import { beforeEach } from 'vitest';
import {
  setDefaultRetryMetadataBackendForTests,
  type PersistedDraftsRecord,
  type PersistedRetryMetadata,
  type RetryMetadataBackend,
} from '../workout/gym/retryMetadataStore';

function createTestInMemoryRetryBackend(): RetryMetadataBackend {
  const retryRecords = new Map<number, PersistedRetryMetadata>();
  const draftRecords = new Map<number, PersistedDraftsRecord>();
  return {
    isAvailable: () => true,
    async read(sessionId) {
      const rec = retryRecords.get(sessionId) ?? null;
      return {
        kind: rec ? 'valid_deadline' : 'absent',
        available: true,
        found: rec !== null,
        corrupted: false,
        error: null,
        metadata: rec ? { ...rec } : null,
      };
    },
    async write(sessionId, record) {
      retryRecords.set(sessionId, { ...record });
      return { ok: true, available: true, error: null };
    },
    async remove(sessionId) {
      retryRecords.delete(sessionId);
      return { ok: true, available: true, error: null };
    },
    async readDrafts(sessionId) {
      const rec = draftRecords.get(sessionId) ?? null;
      return {
        available: true,
        found: rec !== null,
        corrupted: false,
        error: null,
        drafts: rec ? rec.drafts.map((d) => ({ ...d, fields: { ...d.fields } })) : [],
        envelopeSeq: rec ? rec.envelopeSeq : null,
      };
    },
    async writeDrafts(sessionId, record) {
      draftRecords.set(sessionId, {
        ...record,
        drafts: record.drafts.map((d) => ({ ...d, fields: { ...d.fields } })),
      });
      return { ok: true, available: true, error: null };
    },
    async removeDrafts(sessionId) {
      draftRecords.delete(sessionId);
      return { ok: true, available: true, error: null };
    },
  };
}

beforeEach(() => {
  setDefaultRetryMetadataBackendForTests(createTestInMemoryRetryBackend());
});
