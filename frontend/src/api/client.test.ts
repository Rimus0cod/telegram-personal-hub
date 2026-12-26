import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  ApiError,
  formatFastApiDetail,
  parseRetryAfterDetail,
  parseRetryAfterMs,
  request,
} from './client';
import { ensureTmaSession, resetTmaSessionForTests, setTmaSessionForTests } from './tmaSession';

function setTelegramInitData(initData: string | undefined) {
  if (initData === undefined) {
    delete (globalThis as Record<string, unknown>).window;
    return;
  }
  (globalThis as Record<string, unknown>).window = {
    Telegram: {
      WebApp: {
        initData,
      },
    },
  };
}

describe('parseRetryAfterMs', () => {
  it('parses integer seconds', () => {
    expect(parseRetryAfterMs('30')).toBe(30000);
    expect(parseRetryAfterMs('0')).toBe(0);
  });

  it('parses HTTP-date values relative to now', () => {
    const now = Date.UTC(2026, 11, 9, 10, 0, 0);
    const future = new Date(now + 45_000).toUTCString();
    expect(parseRetryAfterMs(future, now)).toBe(45_000);
    const past = new Date(now - 10_000).toUTCString();
    expect(parseRetryAfterMs(past, now)).toBe(0);
  });

  it('returns null for invalid values', () => {
    expect(parseRetryAfterMs(null)).toBeNull();
    expect(parseRetryAfterMs('')).toBeNull();
    expect(parseRetryAfterMs('not-a-date')).toBeNull();
    expect(parseRetryAfterMs('-5')).toBeNull();
    expect(parseRetryAfterMs('Infinity')).toBeNull();
    expect(parseRetryAfterMs('NaN')).toBeNull();
  });

  it('supports long delays (>300s) and detects overflow without truncating', () => {
    const now = Date.UTC(2026, 11, 10, 12, 0, 0);
    expect(parseRetryAfterMs('600', now)).toBe(600_000);
    const futureTenMin = new Date(now + 600_000).toUTCString();
    expect(parseRetryAfterMs(futureTenMin, now)).toBe(600_000);

    expect(parseRetryAfterDetail('999999999999999999', now).status).toBe('overflow');
    expect(parseRetryAfterDetail('1e500', now).status).toBe('invalid');
    expect(parseRetryAfterDetail('-10', now).status).toBe('invalid');
  });
});

describe('formatFastApiDetail', () => {
  it('handles string details', () => {
    expect(formatFastApiDetail('Session not found', 'Fallback')).toBe('Session not found');
    expect(formatFastApiDetail('  ', 'Fallback')).toBe('Fallback');
  });

  it('formats FastAPI 422 validation error arrays', () => {
    const detail = [
      { loc: ['body', 'actual_reps'], msg: 'Input should be greater than or equal to 0' },
      { loc: ['query', 'limit'], msg: 'Input should be less than or equal to 100' },
    ];
    expect(formatFastApiDetail(detail, 'Fallback')).toBe(
      'actual_reps: Input should be greater than or equal to 0; limit: Input should be less than or equal to 100',
    );
  });
});

describe('request', () => {
  const originalFetch = globalThis.fetch;
  const originalWindow = (globalThis as Record<string, unknown>).window;
  let errorSpy: ReturnType<typeof vi.spyOn>;

  beforeEach(() => {
    setTelegramInitData('signed-init-data');
    errorSpy = vi.spyOn(console, 'error').mockImplementation(() => undefined);
  });

  afterEach(() => {
    resetTmaSessionForTests();
    globalThis.fetch = originalFetch;
    if (originalWindow === undefined) {
      delete (globalThis as Record<string, unknown>).window;
    } else {
      (globalThis as Record<string, unknown>).window = originalWindow;
    }
    errorSpy.mockRestore();
    vi.useRealTimers();
  });

  it('sends Authorization tma header and parses JSON responses', async () => {
    const fetchMock = vi.fn(async (_url: string, _init?: RequestInit) => {
      return new Response(JSON.stringify({ id: 42, name: 'Push' }), {
        status: 200,
        headers: { 'Content-Type': 'application/json' },
      });
    });
    globalThis.fetch = fetchMock as typeof fetch;

    const result = await request('/workouts/sessions/active');
    expect(result).toEqual({ id: 42, name: 'Push' });
    expect(fetchMock).toHaveBeenCalledTimes(1);
    const [url, init] = fetchMock.mock.calls[0];
    expect(url).toBe('/api/v1/workouts/sessions/active');
    expect((init?.headers as Record<string, string>).Authorization).toBe('tma signed-init-data');
    expect((init?.headers as Record<string, string>)['Content-Type']).toBe('application/json');
  });

  it('handles 204, empty 200 body, and 200 null', async () => {
    globalThis.fetch = vi
      .fn()
      .mockResolvedValueOnce(new Response(null, { status: 204 }))
      .mockResolvedValueOnce(new Response('', { status: 200 }))
      .mockResolvedValueOnce(new Response('null', { status: 200 })) as typeof fetch;

    await expect(request('/workouts/sessions/1/sets/2', { method: 'DELETE' })).resolves.toBeNull();
    await expect(request('/workouts/empty')).resolves.toBeNull();
    await expect(request('/workouts/sessions/active')).resolves.toBeNull();
  });

  it('throws typed ApiError with 401 isAuthExpired and Retry-After', async () => {
    globalThis.fetch = vi
      .fn()
      .mockResolvedValueOnce(
        new Response(JSON.stringify({ detail: 'Telegram initData expired' }), {
          status: 401,
          headers: { 'Content-Type': 'application/json' },
        }),
      )
      .mockResolvedValueOnce(
        new Response(JSON.stringify({ detail: 'Rate limit exceeded' }), {
          status: 429,
          headers: { 'Content-Type': 'application/json', 'Retry-After': '12' },
        }),
      ) as typeof fetch;

    await expect(request('/auth/me')).rejects.toMatchObject({
      name: 'ApiError',
      status: 401,
      isAuthExpired: true,
      code: 'http',
      message: 'Telegram initData expired',
    });

    await expect(request('/workouts/sessions')).rejects.toMatchObject({
      name: 'ApiError',
      status: 429,
      isAuthExpired: false,
      retryAfterMs: 12_000,
      code: 'http',
    });
  });

  it('formats 422 validation error arrays into ApiError', async () => {
    const detail = [{ loc: ['body', 'client_id'], msg: 'Field required' }];
    globalThis.fetch = vi.fn(async () =>
      new Response(JSON.stringify({ detail }), {
        status: 422,
        headers: { 'Content-Type': 'application/json' },
      }),
    ) as typeof fetch;

    let caught: unknown;
    try {
      await request('/workouts/sessions', { method: 'POST', body: '{}' });
    } catch (err) {
      caught = err;
    }
    expect(caught).toBeInstanceOf(ApiError);
    const apiErr = caught as ApiError;
    expect(apiErr.status).toBe(422);
    expect(apiErr.detail).toEqual(detail);
    expect(apiErr.message).toBe('client_id: Field required');
  });

  it('throws ApiError with code network when fetch rejects', async () => {
    globalThis.fetch = vi.fn(async () => {
      throw new TypeError('Failed to fetch');
    }) as typeof fetch;

    await expect(request('/workouts/sessions/active')).rejects.toMatchObject({
      name: 'ApiError',
      status: null,
      code: 'network',
      isAuthExpired: false,
    });
  });

  it('throws ApiError with code timeout when timeoutMs expires', async () => {
    vi.useFakeTimers();
    globalThis.fetch = vi.fn(
      (_url: string, init?: RequestInit) =>
        new Promise((_resolve, reject) => {
          init?.signal?.addEventListener('abort', () => {
            reject(new DOMException('Aborted', 'AbortError'));
          });
        }),
    ) as typeof fetch;

    const promise = request('/workouts/sessions/active', { timeoutMs: 500 });
    const assertion = expect(promise).rejects.toMatchObject({
      name: 'ApiError',
      status: null,
      code: 'timeout',
    });
    await vi.advanceTimersByTimeAsync(500);
    await assertion;
  });

  it('throws ApiError with code aborted when caller signal aborts', async () => {
    const caller = new AbortController();
    globalThis.fetch = vi.fn(
      (_url: string, init?: RequestInit) =>
        new Promise((_resolve, reject) => {
          init?.signal?.addEventListener('abort', () => {
            reject(new DOMException('Aborted', 'AbortError'));
          });
        }),
    ) as typeof fetch;

    const promise = request('/workouts/sessions/active', { signal: caller.signal });
    caller.abort();
    await expect(promise).rejects.toMatchObject({
      name: 'ApiError',
      status: null,
      code: 'aborted',
    });
  });

  it('sends Bearer token when a TMA session is active', async () => {
    setTmaSessionForTests({
      telegramUserId: 123,
      accessToken: 'tma-access-1',
      refreshToken: 'tma-refresh-1',
      expiresAt: Date.now() + 30 * 60_000,
    });
    const fetchMock = vi.fn(async (_url: string, _init?: RequestInit) =>
      new Response(JSON.stringify({ id: 1 }), {
        status: 200,
        headers: { 'Content-Type': 'application/json' },
      }),
    );
    globalThis.fetch = fetchMock as typeof fetch;

    const result = await request('/auth/me');
    expect(result).toEqual({ id: 1 });
    expect(fetchMock).toHaveBeenCalledTimes(1);
    const [, init] = fetchMock.mock.calls[0];
    expect((init?.headers as Record<string, string>).Authorization).toBe('Bearer tma-access-1');
  });

  it('refreshes an expired TMA session on 401 and retries once', async () => {
    setTmaSessionForTests({
      telegramUserId: 123,
      accessToken: 'tma-access-old',
      refreshToken: 'tma-refresh-old',
      expiresAt: Date.now() - 1000,
    });
    const fetchMock = vi
      .fn<(url: string, init?: RequestInit) => Promise<Response>>()
      .mockResolvedValueOnce(
        new Response(JSON.stringify({ detail: 'Invalid or expired session' }), {
          status: 401,
          headers: { 'Content-Type': 'application/json' },
        }),
      )
      .mockResolvedValueOnce(
        new Response(
          JSON.stringify({
            access_token: 'tma-access-new',
            refresh_token: 'tma-refresh-new',
            expires_in: 1800,
            user: { id: 1, telegram_id: 123, first_name: 'Test' },
          }),
          { status: 200, headers: { 'Content-Type': 'application/json' } },
        ),
      )
      .mockResolvedValueOnce(
        new Response(JSON.stringify({ id: 1, ok: true }), {
          status: 200,
          headers: { 'Content-Type': 'application/json' },
        }),
      );
    globalThis.fetch = fetchMock as typeof fetch;

    const result = await request('/auth/me');
    expect(result).toEqual({ id: 1, ok: true });
    expect(fetchMock).toHaveBeenCalledTimes(3);
    expect(fetchMock.mock.calls[1][0]).toBe('/api/v1/auth/mobile/refresh');
    expect(
      (fetchMock.mock.calls[2][1]?.headers as Record<string, string>).Authorization,
    ).toBe('Bearer tma-access-new');
  });

  it('hydrates stored TMA session lazily on first request without a 401 round-trip', async () => {
    const store = new Map<string, string>();
    store.set(
      'tma_session_v1',
      JSON.stringify({
        telegramUserId: 123,
        accessToken: 'stored-access',
        refreshToken: 'stored-refresh',
        expiresAt: Date.now() + 30 * 60_000,
      }),
    );
    (globalThis as Record<string, unknown>).window = {
      Telegram: {
        WebApp: {
          initData: 'signed-init-data',
          initDataUnsafe: { user: { id: 123 } },
        },
      },
      localStorage: {
        getItem: (k: string) => store.get(k) ?? null,
        setItem: (k: string, v: string) => store.set(k, v),
        removeItem: (k: string) => store.delete(k),
      },
    };
    const fetchMock = vi.fn(async (_url: string, _init?: RequestInit) =>
      new Response(JSON.stringify({ id: 1 }), {
        status: 200,
        headers: { 'Content-Type': 'application/json' },
      }),
    );
    globalThis.fetch = fetchMock as typeof fetch;

    const result = await request('/auth/me');
    expect(result).toEqual({ id: 1 });
    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect((fetchMock.mock.calls[0][1]?.headers as Record<string, string>).Authorization).toBe(
      'Bearer stored-access',
    );
  });

  it('ensureTmaSession refreshes an expiring stored session before exchanging initData', async () => {
    const store = new Map<string, string>();
    store.set(
      'tma_session_v1',
      JSON.stringify({
        telegramUserId: 123,
        accessToken: 'expiring-access',
        refreshToken: 'expiring-refresh',
        expiresAt: Date.now() + 60_000,
      }),
    );
    (globalThis as Record<string, unknown>).window = {
      Telegram: {
        WebApp: {
          initData: 'signed-init-data',
          initDataUnsafe: { user: { id: 123 } },
        },
      },
      localStorage: {
        getItem: (k: string) => store.get(k) ?? null,
        setItem: (k: string, v: string) => store.set(k, v),
        removeItem: (k: string) => store.delete(k),
      },
    };
    const fetchMock = vi.fn(async (url: string) => {
      expect(url).toBe('/api/v1/auth/mobile/refresh');
      return new Response(
        JSON.stringify({
          access_token: 'refreshed-access',
          refresh_token: 'refreshed-refresh',
          expires_in: 1800,
          user: { id: 1, telegram_id: 123, first_name: 'Test' },
        }),
        { status: 200, headers: { 'Content-Type': 'application/json' } },
      );
    });
    globalThis.fetch = fetchMock as typeof fetch;

    const session = await ensureTmaSession('signed-init-data', 123);
    expect(session?.accessToken).toBe('refreshed-access');
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });
});
