const API_BASE = import.meta.env.VITE_API_URL || '';
const STORAGE_KEY = 'tma_session_v1';
const EXPIRY_SKEW_MS = 5 * 60_000;

export interface TmaSession {
  telegramUserId: number;
  accessToken: string;
  refreshToken: string;
  expiresAt: number;
}

let currentSession: TmaSession | null = null;
let exchangeInFlight: Promise<TmaSession | null> | null = null;
let refreshInFlight: Promise<string | null> | null = null;

function buildApiHeaders(extra?: Record<string, string>): Record<string, string> {
  const headers: Record<string, string> = {
    'Content-Type': 'application/json',
    ...extra,
  };
  if (API_BASE.includes('ngrok')) {
    headers['ngrok-skip-browser-warning'] = 'true';
  }
  return headers;
}

function getStorage(): Storage | null {
  try {
    if (typeof window === 'undefined' || !window.localStorage) return null;
    return window.localStorage;
  } catch {
    return null;
  }
}

function readStoredSession(): TmaSession | null {
  const storage = getStorage();
  if (!storage) return null;
  try {
    const raw = storage.getItem(STORAGE_KEY);
    if (!raw) return null;
    const parsed = JSON.parse(raw) as Partial<TmaSession>;
    if (
      typeof parsed.telegramUserId === 'number' &&
      typeof parsed.accessToken === 'string' &&
      parsed.accessToken.length > 0 &&
      typeof parsed.refreshToken === 'string' &&
      parsed.refreshToken.length > 0 &&
      typeof parsed.expiresAt === 'number'
    ) {
      return {
        telegramUserId: parsed.telegramUserId,
        accessToken: parsed.accessToken,
        refreshToken: parsed.refreshToken,
        expiresAt: parsed.expiresAt,
      };
    }
    return null;
  } catch {
    return null;
  }
}

function persistSession(session: TmaSession | null): void {
  const storage = getStorage();
  if (!storage) return;
  try {
    if (session) {
      storage.setItem(STORAGE_KEY, JSON.stringify(session));
    } else {
      storage.removeItem(STORAGE_KEY);
    }
  } catch {
    // Ignore storage quota/privacy errors; in-memory session still works.
  }
}

export function hydrateTmaSession(telegramUserId: number | undefined): TmaSession | null {
  const stored = readStoredSession();
  if (!stored) {
    if (telegramUserId !== undefined && currentSession && currentSession.telegramUserId !== telegramUserId) {
      currentSession = null;
    }
    return currentSession;
  }
  if (telegramUserId !== undefined && stored.telegramUserId !== telegramUserId) {
    currentSession = null;
    persistSession(null);
    return null;
  }
  currentSession = stored;
  return currentSession;
}

export function getTmaAccessToken(): string {
  return currentSession?.accessToken ?? '';
}

export function hasTmaRefreshToken(): boolean {
  return Boolean(currentSession?.refreshToken);
}

export function clearTmaSession(): void {
  currentSession = null;
  persistSession(null);
}

export async function exchangeTmaSession(
  initData: string,
  telegramUserId?: number,
): Promise<TmaSession | null> {
  if (!initData) return null;
  if (exchangeInFlight) return exchangeInFlight;

  exchangeInFlight = (async () => {
    try {
      const response = await fetch(`${API_BASE}/api/v1/auth/tma/session`, {
        method: 'POST',
        headers: buildApiHeaders({ Authorization: `tma ${initData}` }),
      });
      if (!response.ok) {
        return null;
      }
      const data = (await response.json()) as {
        access_token?: string;
        refresh_token?: string;
        expires_in?: number;
        user?: { telegram_id?: number };
      };
      if (
        typeof data.access_token !== 'string' ||
        typeof data.refresh_token !== 'string' ||
        typeof data.expires_in !== 'number'
      ) {
        return null;
      }
      const session: TmaSession = {
        telegramUserId:
          typeof data.user?.telegram_id === 'number'
            ? data.user.telegram_id
            : (telegramUserId ?? 0),
        accessToken: data.access_token,
        refreshToken: data.refresh_token,
        expiresAt: Date.now() + data.expires_in * 1000,
      };
      currentSession = session;
      persistSession(session);
      return session;
    } catch {
      return null;
    } finally {
      exchangeInFlight = null;
    }
  })();

  return exchangeInFlight;
}

export async function refreshTmaSession(): Promise<string | null> {
  const refreshToken = currentSession?.refreshToken;
  if (!refreshToken) return null;
  if (refreshInFlight) return refreshInFlight;

  refreshInFlight = (async () => {
    try {
      const response = await fetch(`${API_BASE}/api/v1/auth/mobile/refresh`, {
        method: 'POST',
        headers: buildApiHeaders(),
        body: JSON.stringify({ refresh_token: refreshToken }),
      });
      if (currentSession?.refreshToken !== refreshToken) return null;
      if (!response.ok) {
        if (response.status === 401) {
          clearTmaSession();
        }
        return null;
      }
      const data = (await response.json()) as {
        access_token?: string;
        refresh_token?: string;
        expires_in?: number;
        user?: { telegram_id?: number };
      };
      if (
        typeof data.access_token !== 'string' ||
        typeof data.refresh_token !== 'string' ||
        typeof data.expires_in !== 'number'
      ) {
        return null;
      }
      const updated: TmaSession = {
        telegramUserId:
          typeof data.user?.telegram_id === 'number'
            ? data.user.telegram_id
            : currentSession.telegramUserId,
        accessToken: data.access_token,
        refreshToken: data.refresh_token,
        expiresAt: Date.now() + data.expires_in * 1000,
      };
      if (currentSession?.refreshToken !== refreshToken) return null;
      currentSession = updated;
      persistSession(updated);
      return updated.accessToken;
    } catch {
      return null;
    } finally {
      refreshInFlight = null;
    }
  })();

  return refreshInFlight;
}

export async function ensureTmaSession(
  initData: string,
  telegramUserId?: number,
): Promise<TmaSession | null> {
  if (!initData) return null;
  const hydrated = hydrateTmaSession(telegramUserId);
  if (hydrated && hydrated.expiresAt > Date.now() + EXPIRY_SKEW_MS) {
    return hydrated;
  }
  const exchanged = await exchangeTmaSession(initData, telegramUserId);
  if (exchanged) return exchanged;
  if (hasTmaRefreshToken()) {
    const refreshedToken = await refreshTmaSession();
    if (refreshedToken && currentSession) {
      return currentSession;
    }
  }
  return null;
}

export function setTmaSessionForTests(session: TmaSession | null): void {
  currentSession = session;
}

export function resetTmaSessionForTests(): void {
  currentSession = null;
  exchangeInFlight = null;
  refreshInFlight = null;
  const storage = getStorage();
  try {
    storage?.removeItem(STORAGE_KEY);
  } catch {
    // Ignore storage errors in tests.
  }
}
