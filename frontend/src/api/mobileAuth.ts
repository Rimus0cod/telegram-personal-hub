import { Capacitor, registerPlugin } from '@capacitor/core';

const API_BASE = import.meta.env.VITE_API_URL || '';

export interface MobileAuthUser {
  id: number;
  telegram_id: number;
  username?: string | null;
  first_name: string;
  last_name?: string | null;
}

export interface MobileAuthSession {
  accessToken: string;
  refreshToken: string;
  expiresAt: number;
  user: MobileAuthUser;
}

export interface MobileAuthSnapshot {
  hydrated: boolean;
  session: MobileAuthSession | null;
}

interface SecureAuthStoragePluginInterface {
  getSession(): Promise<{ payload: string | null }>;
  setSession(options: { payload: string }): Promise<void>;
  clearSession(): Promise<void>;
}

const SecureAuthStorage = registerPlugin<SecureAuthStoragePluginInterface>('SecureAuthStorage');

let hydrated = false;
let currentSession: MobileAuthSession | null = null;
let refreshInFlight: Promise<string | null> | null = null;
const listeners = new Set<(snapshot: MobileAuthSnapshot) => void>();

function isNativeAndroidPlatform(): boolean {
  try {
    return Capacitor.isNativePlatform() && Capacitor.getPlatform() === 'android';
  } catch {
    return false;
  }
}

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

function notifyListeners(): void {
  const snap: MobileAuthSnapshot = { hydrated, session: currentSession };
  for (const listener of listeners) {
    listener(snap);
  }
}

export function getMobileAuthSnapshot(): MobileAuthSnapshot {
  return { hydrated, session: currentSession };
}

export function getMobileAccessToken(): string {
  return currentSession?.accessToken ?? '';
}

export function getMobileUserId(): number | null {
  return currentSession?.user?.id ?? null;
}

export function subscribeMobileAuth(
  listener: (snapshot: MobileAuthSnapshot) => void,
): () => void {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

async function persistSession(session: MobileAuthSession | null): Promise<void> {
  if (!isNativeAndroidPlatform()) return;
  try {
    if (session && typeof SecureAuthStorage?.setSession === 'function') {
      await SecureAuthStorage.setSession({ payload: JSON.stringify(session) });
    } else if (!session && typeof SecureAuthStorage?.clearSession === 'function') {
      await SecureAuthStorage.clearSession();
    }
  } catch {
    // Ignore Keystore write errors; in-memory session still works for current process.
  }
}

export async function hydrateMobileSession(): Promise<MobileAuthSession | null> {
  if (!isNativeAndroidPlatform()) {
    hydrated = true;
    notifyListeners();
    return null;
  }
  if (hydrated) {
    return currentSession;
  }
  try {
    if (typeof SecureAuthStorage?.getSession === 'function') {
      const res = await SecureAuthStorage.getSession();
      if (res?.payload) {
        const parsed = JSON.parse(res.payload) as Partial<MobileAuthSession>;
        if (
          typeof parsed.accessToken === 'string' &&
          typeof parsed.refreshToken === 'string' &&
          parsed.user &&
          typeof parsed.user.id === 'number'
        ) {
          currentSession = {
            accessToken: parsed.accessToken,
            refreshToken: parsed.refreshToken,
            expiresAt: typeof parsed.expiresAt === 'number' ? parsed.expiresAt : 0,
            user: parsed.user,
          };
        }
      }
    }
  } catch {
    currentSession = null;
  } finally {
    hydrated = true;
    notifyListeners();
  }
  return currentSession;
}

function base64UrlEncode(bytes: Uint8Array): string {
  let binary = '';
  for (let i = 0; i < bytes.length; i += 1) {
    binary += String.fromCharCode(bytes[i]);
  }
  return btoa(binary).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}

export async function generatePkcePair(): Promise<{ verifier: string; challenge: string }> {
  const randomBytes = new Uint8Array(48);
  crypto.getRandomValues(randomBytes);
  const verifier = base64UrlEncode(randomBytes);
  const data = new TextEncoder().encode(verifier);
  const digest = await crypto.subtle.digest('SHA-256', data);
  const challenge = base64UrlEncode(new Uint8Array(digest));
  return { verifier, challenge };
}

export async function startMobileAuth(
  codeChallenge: string,
  deviceName = 'Android',
): Promise<{ challengeId: string; botUrl: string; expiresIn: number }> {
  const response = await fetch(`${API_BASE}/api/v1/auth/mobile/start`, {
    method: 'POST',
    headers: buildApiHeaders(),
    body: JSON.stringify({
      code_challenge: codeChallenge,
      code_challenge_method: 'S256',
      device_name: deviceName,
    }),
  });
  if (!response.ok) {
    throw new Error(`Failed to start mobile login (${response.status})`);
  }
  const data = (await response.json()) as {
    challenge_id: string;
    bot_url: string;
    expires_in: number;
  };
  return {
    challengeId: data.challenge_id,
    botUrl: data.bot_url,
    expiresIn: data.expires_in,
  };
}

export async function pollMobileAuthStatus(
  challengeId: string,
): Promise<'pending' | 'approved' | 'denied' | 'expired' | 'consumed'> {
  const response = await fetch(`${API_BASE}/api/v1/auth/mobile/status/${encodeURIComponent(challengeId)}`, {
    method: 'GET',
    headers: buildApiHeaders(),
  });
  if (!response.ok) {
    throw new Error(`Status check failed (${response.status})`);
  }
  const data = (await response.json()) as {
    status: 'pending' | 'approved' | 'denied' | 'expired' | 'consumed';
  };
  return data.status;
}

export async function exchangeMobileAuth(
  challengeId: string,
  codeVerifier: string,
): Promise<MobileAuthSession> {
  const response = await fetch(`${API_BASE}/api/v1/auth/mobile/exchange`, {
    method: 'POST',
    headers: buildApiHeaders(),
    body: JSON.stringify({
      challenge_id: challengeId,
      code_verifier: codeVerifier,
    }),
  });
  if (!response.ok) {
    throw new Error(`Login exchange failed (${response.status})`);
  }
  const data = (await response.json()) as {
    access_token: string;
    refresh_token: string;
    expires_in: number;
    user: MobileAuthUser;
  };
  const session: MobileAuthSession = {
    accessToken: data.access_token,
    refreshToken: data.refresh_token,
    expiresAt: Date.now() + data.expires_in * 1000,
    user: data.user,
  };
  currentSession = session;
  hydrated = true;
  await persistSession(session);
  notifyListeners();
  return session;
}

export async function refreshMobileSession(): Promise<string | null> {
  if (!currentSession?.refreshToken) {
    return null;
  }
  if (refreshInFlight) {
    return refreshInFlight;
  }
  const refreshToken = currentSession.refreshToken;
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
          currentSession = null;
          await persistSession(null);
          notifyListeners();
        }
        return null;
      }
      const data = (await response.json()) as {
        access_token: string;
        refresh_token: string;
        expires_in: number;
        user: MobileAuthUser;
      };
      const updated: MobileAuthSession = {
        accessToken: data.access_token,
        refreshToken: data.refresh_token,
        expiresAt: Date.now() + data.expires_in * 1000,
        user: data.user,
      };
      if (currentSession?.refreshToken !== refreshToken) return null;
      currentSession = updated;
      await persistSession(updated);
      notifyListeners();
      return updated.accessToken;
    } catch {
      return null;
    } finally {
      refreshInFlight = null;
    }
  })();
  return refreshInFlight;
}

export async function logoutMobileSession(): Promise<void> {
  const token = currentSession?.accessToken;
  if (token) {
    try {
      await fetch(`${API_BASE}/api/v1/auth/mobile/logout`, {
        method: 'POST',
        headers: buildApiHeaders({ Authorization: `Bearer ${token}` }),
      });
    } catch {
      // Clear local session even if server is unreachable.
    }
  }
  currentSession = null;
  await persistSession(null);
  notifyListeners();
}

export function resetMobileAuthForTests(): void {
  hydrated = false;
  currentSession = null;
  refreshInFlight = null;
  listeners.clear();
}
