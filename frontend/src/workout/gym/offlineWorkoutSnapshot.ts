import type { SessionDetail } from '../types';
import { getDefaultStorage, type StorageLike } from './autosaveQueue';

export const OFFLINE_SNAPSHOT_PREFIX = 'tph.workout.activeSnapshot.v1.';

export function offlineSnapshotKey(userKey: number | string): string {
  return `${OFFLINE_SNAPSHOT_PREFIX}${userKey}`;
}

export function saveActiveWorkoutSnapshot(
  userKey: number | string | null | undefined,
  session: SessionDetail,
  storage: StorageLike | null = getDefaultStorage(),
): void {
  if (userKey == null || !storage) return;
  try {
    storage.setItem(
      offlineSnapshotKey(userKey),
      JSON.stringify({
        version: 1,
        savedAt: Date.now(),
        session,
      }),
    );
  } catch {
    // Ignore storage quota errors.
  }
}

export function loadActiveWorkoutSnapshot(
  userKey: number | string | null | undefined,
  storage: StorageLike | null = getDefaultStorage(),
): SessionDetail | null {
  if (userKey == null || !storage) return null;
  try {
    const raw = storage.getItem(offlineSnapshotKey(userKey));
    if (!raw) return null;
    const parsed = JSON.parse(raw) as {
      version?: unknown;
      session?: unknown;
    };
    if (!parsed || parsed.version !== 1 || !parsed.session || typeof parsed.session !== 'object') {
      return null;
    }
    const session = parsed.session as Partial<SessionDetail>;
    if (
      typeof session.id !== 'number' ||
      typeof session.name !== 'string' ||
      !Array.isArray(session.exercises)
    ) {
      return null;
    }
    return session as SessionDetail;
  } catch {
    return null;
  }
}

export function clearActiveWorkoutSnapshot(
  userKey: number | string | null | undefined,
  storage: StorageLike | null = getDefaultStorage(),
): void {
  if (userKey == null || !storage) return;
  try {
    storage.removeItem(offlineSnapshotKey(userKey));
  } catch {
    // Ignore storage errors.
  }
}

export function clearAllUserWorkoutCaches(
  storage: StorageLike | null = typeof window !== 'undefined' ? window.localStorage : null,
): void {
  if (!storage || typeof window === 'undefined') return;
  try {
    const ls = window.localStorage;
    const keysToRemove: string[] = [];
    for (let i = 0; i < ls.length; i += 1) {
      const k = ls.key(i);
      if (k && k.startsWith('tph.workout.')) {
        keysToRemove.push(k);
      }
    }
    for (const key of keysToRemove) {
      ls.removeItem(key);
    }
  } catch {
    // Ignore storage errors during logout cleanup.
  }
}
