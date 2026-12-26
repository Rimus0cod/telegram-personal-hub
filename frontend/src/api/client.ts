import { getTelegramInitData, getTelegramUser } from './telegram';
import { getMobileAccessToken, refreshMobileSession } from './mobileAuth';
import {
  exchangeTmaSession,
  getTmaAccessToken,
  hasTmaRefreshToken,
  hydrateTmaSession,
  refreshTmaSession,
} from './tmaSession';

const API_BASE = import.meta.env.VITE_API_URL || '';
const DEFAULT_TIMEOUT_MS = 15_000;

export type ApiErrorCode = 'http' | 'network' | 'timeout' | 'aborted';

export const MAX_SAFE_TIMESTAMP_MS = 8_640_000_000_000_000;

export type RetryAfterStatus = 'none' | 'valid' | 'invalid' | 'overflow';

export type RetryAfterParseResult =
  | { status: 'none'; delayMs: null; deadlineMs: null }
  | { status: 'valid'; delayMs: number; deadlineMs: number }
  | { status: 'invalid'; delayMs: null; deadlineMs: null }
  | { status: 'overflow'; delayMs: null; deadlineMs: null };

export interface ApiErrorInit {
  status: number | null;
  detail: unknown;
  retryAfterMs: number | null;
  retryAfterStatus?: RetryAfterStatus;
  code: ApiErrorCode;
}

export class ApiError extends Error {
  readonly status: number | null;
  readonly detail: unknown;
  readonly retryAfterMs: number | null;
  readonly retryAfterStatus: RetryAfterStatus;
  readonly code: ApiErrorCode;
  readonly isAuthExpired: boolean;

  constructor(message: string, init: ApiErrorInit) {
    super(message);
    this.name = 'ApiError';
    this.status = init.status;
    this.detail = init.detail;
    this.retryAfterMs = init.retryAfterMs;
    this.retryAfterStatus =
      init.retryAfterStatus ?? (init.retryAfterMs !== null ? 'valid' : 'none');
    this.code = init.code;
    this.isAuthExpired = init.status === 401;
  }
}

export interface RequestOptions extends RequestInit {
  timeoutMs?: number;
}

export function parseRetryAfterDetail(
  headerValue: string | null,
  now = Date.now(),
): RetryAfterParseResult {
  if (!headerValue) {
    return { status: 'none', delayMs: null, deadlineMs: null };
  }
  const trimmed = headerValue.trim();
  if (!trimmed) {
    return { status: 'none', delayMs: null, deadlineMs: null };
  }

  if (/^\d+(?:\.\d+)?$/.test(trimmed)) {
    const seconds = Number(trimmed);
    if (!Number.isFinite(seconds)) {
      return { status: 'overflow', delayMs: null, deadlineMs: null };
    }
    const delayMs = Math.round(seconds * 1000);
    if (!Number.isFinite(delayMs) || !Number.isSafeInteger(delayMs)) {
      return { status: 'overflow', delayMs: null, deadlineMs: null };
    }
    const deadlineMs = now + delayMs;
    if (
      !Number.isFinite(deadlineMs) ||
      !Number.isSafeInteger(deadlineMs) ||
      deadlineMs > MAX_SAFE_TIMESTAMP_MS
    ) {
      return { status: 'overflow', delayMs: null, deadlineMs: null };
    }
    return { status: 'valid', delayMs, deadlineMs };
  }

  // Reject negative numbers explicitly before Date.parse, which can interpret some
  // numeric strings as years in V8.
  if (/^[+-]\d+(?:\.\d+)?$/.test(trimmed)) {
    return { status: 'invalid', delayMs: null, deadlineMs: null };
  }

  const parsedDate = Date.parse(trimmed);
  if (Number.isNaN(parsedDate) || !Number.isFinite(parsedDate)) {
    return { status: 'invalid', delayMs: null, deadlineMs: null };
  }
  if (!Number.isSafeInteger(parsedDate) || parsedDate > MAX_SAFE_TIMESTAMP_MS) {
    return { status: 'overflow', delayMs: null, deadlineMs: null };
  }
  const delayMs = Math.max(0, parsedDate - now);
  const deadlineMs = Math.max(now, parsedDate);
  if (
    !Number.isSafeInteger(delayMs) ||
    !Number.isSafeInteger(deadlineMs) ||
    deadlineMs > MAX_SAFE_TIMESTAMP_MS
  ) {
    return { status: 'overflow', delayMs: null, deadlineMs: null };
  }
  return { status: 'valid', delayMs, deadlineMs };
}

export function parseRetryAfterMs(headerValue: string | null, now = Date.now()): number | null {
  const parsed = parseRetryAfterDetail(headerValue, now);
  return parsed.status === 'valid' ? parsed.delayMs : null;
}

interface ValidationIssue {
  loc?: unknown;
  msg?: unknown;
}

export function formatFastApiDetail(detail: unknown, fallback: string): string {
  if (typeof detail === 'string') {
    const trimmed = detail.trim();
    return trimmed || fallback;
  }

  if (Array.isArray(detail)) {
    const parts = detail
      .map((item) => {
        if (typeof item === 'string') return item.trim();
        if (!item || typeof item !== 'object') return '';
        const issue = item as ValidationIssue;
        const msg = typeof issue.msg === 'string' ? issue.msg.trim() : '';
        if (!msg) return '';
        if (Array.isArray(issue.loc) && issue.loc.length > 0) {
          const path = issue.loc
            .filter((segment) => segment !== 'body' && segment !== 'query' && segment !== 'path')
            .map((segment) => String(segment))
            .join('.');
          return path ? `${path}: ${msg}` : msg;
        }
        return msg;
      })
      .filter(Boolean);

    if (parts.length > 0) {
      return parts.join('; ');
    }
  }

  if (detail && typeof detail === 'object') {
    const message = (detail as { message?: unknown }).message;
    if (typeof message === 'string' && message.trim()) {
      return message.trim();
    }
  }

  return fallback;
}

export async function request<T = any>(path: string, options: RequestOptions = {}): Promise<T> {
  return requestInternal<T>(path, options, false);
}

async function requestInternal<T = any>(
  path: string,
  options: RequestOptions,
  hasRetriedRefresh: boolean,
): Promise<T> {
  const { timeoutMs = DEFAULT_TIMEOUT_MS, signal: callerSignal, headers, ...rest } = options;
  const controller = new AbortController();

  let timedOut = false;
  let abortedByCaller = false;

  const onCallerAbort = () => {
    abortedByCaller = true;
    controller.abort(callerSignal?.reason);
  };

  if (callerSignal) {
    if (callerSignal.aborted) {
      abortedByCaller = true;
      controller.abort(callerSignal.reason);
    } else {
      callerSignal.addEventListener('abort', onCallerAbort, { once: true });
    }
  }

  const timerId =
    timeoutMs > 0 && Number.isFinite(timeoutMs)
      ? globalThis.setTimeout(() => {
          timedOut = true;
          controller.abort();
        }, timeoutMs)
      : undefined;

  const initData = getTelegramInitData();
  if (initData && !getTmaAccessToken()) {
    hydrateTmaSession(getTelegramUser()?.id);
  }
  const tmaAccessToken = initData ? getTmaAccessToken() : '';
  const mobileAccessToken = initData ? '' : getMobileAccessToken();
  const authHeader = tmaAccessToken
    ? `Bearer ${tmaAccessToken}`
    : initData
      ? `tma ${initData}`
      : mobileAccessToken
        ? `Bearer ${mobileAccessToken}`
        : 'tma ';

  const requestHeaders: Record<string, string> = {
    'Content-Type': 'application/json',
    Authorization: authHeader,
    ...(API_BASE.includes('ngrok') ? { 'ngrok-skip-browser-warning': 'true' } : {}),
    ...(headers as Record<string, string> | undefined),
  };

  let response: Response;
  try {
    response = await fetch(`${API_BASE}/api/v1${path}`, {
      ...rest,
      signal: controller.signal,
      headers: requestHeaders,
    });
  } catch (error) {
    if (timerId !== undefined) globalThis.clearTimeout(timerId);
    if (callerSignal) callerSignal.removeEventListener('abort', onCallerAbort);

    if (abortedByCaller) {
      throw new ApiError('Request aborted', {
        status: null,
        detail: null,
        retryAfterMs: null,
        code: 'aborted',
      });
    }
    if (timedOut) {
      throw new ApiError('Request timed out', {
        status: null,
        detail: null,
        retryAfterMs: null,
        code: 'timeout',
      });
    }

    const message = error instanceof Error && error.message ? error.message : 'Network error';
    throw new ApiError(message, {
      status: null,
      detail: null,
      retryAfterMs: null,
      code: 'network',
    });
  }

  try {
    const rawText = response.status === 204 ? '' : await response.text();

    if (!response.ok) {
      if (response.status === 401 && initData && (tmaAccessToken || hasTmaRefreshToken()) && !hasRetriedRefresh) {
        if (timerId !== undefined) globalThis.clearTimeout(timerId);
        if (callerSignal) callerSignal.removeEventListener('abort', onCallerAbort);
        const refreshed = hasTmaRefreshToken() ? await refreshTmaSession() : null;
        if (refreshed) {
          return requestInternal<T>(path, options, true);
        }
        if (tmaAccessToken) {
          const exchanged = await exchangeTmaSession(initData);
          if (exchanged) {
            return requestInternal<T>(path, options, true);
          }
        }
      }
      if (response.status === 401 && !initData && mobileAccessToken && !hasRetriedRefresh) {
        if (timerId !== undefined) globalThis.clearTimeout(timerId);
        if (callerSignal) callerSignal.removeEventListener('abort', onCallerAbort);
        const refreshed = await refreshMobileSession();
        if (refreshed) {
          return requestInternal<T>(path, options, true);
        }
      }
      const retryAfterParsed = parseRetryAfterDetail(response.headers.get('Retry-After'));
      let detail: unknown = null;
      if (rawText) {
        try {
          const parsed = JSON.parse(rawText) as { detail?: unknown };
          detail = parsed && typeof parsed === 'object' && 'detail' in parsed ? parsed.detail : parsed;
        } catch {
          detail = rawText;
        }
      }
      const fallback = `Request failed (${response.status})`;
      const message = formatFastApiDetail(detail, fallback);
      console.error('[api]', response.status, path);
      throw new ApiError(message, {
        status: response.status,
        detail,
        retryAfterMs: retryAfterParsed.delayMs,
        retryAfterStatus: retryAfterParsed.status,
        code: 'http',
      });
    }

    if (response.status === 204 || !rawText.trim()) {
      return null as T;
    }

    return JSON.parse(rawText) as T;
  } catch (error) {
    if (error instanceof ApiError) {
      throw error;
    }
    if (abortedByCaller) {
      throw new ApiError('Request aborted', {
        status: null,
        detail: null,
        retryAfterMs: null,
        code: 'aborted',
      });
    }
    if (timedOut) {
      throw new ApiError('Request timed out', {
        status: null,
        detail: null,
        retryAfterMs: null,
        code: 'timeout',
      });
    }
    throw new ApiError('Invalid server response', {
      status: response.status,
      detail: null,
      retryAfterMs: null,
      code: 'http',
    });
  } finally {
    if (timerId !== undefined) globalThis.clearTimeout(timerId);
    if (callerSignal) callerSignal.removeEventListener('abort', onCallerAbort);
  }
}
