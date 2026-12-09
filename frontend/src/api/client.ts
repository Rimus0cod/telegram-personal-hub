import { getTelegramInitData } from './telegram';

const API_BASE = import.meta.env.VITE_API_URL || '';
const DEFAULT_TIMEOUT_MS = 15_000;

export type ApiErrorCode = 'http' | 'network' | 'timeout' | 'aborted';

export interface ApiErrorInit {
  status: number | null;
  detail: unknown;
  retryAfterMs: number | null;
  code: ApiErrorCode;
}

export class ApiError extends Error {
  readonly status: number | null;
  readonly detail: unknown;
  readonly retryAfterMs: number | null;
  readonly code: ApiErrorCode;
  readonly isAuthExpired: boolean;

  constructor(message: string, init: ApiErrorInit) {
    super(message);
    this.name = 'ApiError';
    this.status = init.status;
    this.detail = init.detail;
    this.retryAfterMs = init.retryAfterMs;
    this.code = init.code;
    this.isAuthExpired = init.status === 401;
  }
}

export interface RequestOptions extends RequestInit {
  timeoutMs?: number;
}

export function parseRetryAfterMs(headerValue: string | null, now = Date.now()): number | null {
  if (!headerValue) return null;
  const trimmed = headerValue.trim();
  if (!trimmed) return null;

  if (/^\d+(?:\.\d+)?$/.test(trimmed)) {
    const seconds = Number(trimmed);
    return Number.isFinite(seconds) && seconds >= 0 ? Math.round(seconds * 1000) : null;
  }

  const parsedDate = Date.parse(trimmed);
  if (Number.isNaN(parsedDate)) return null;
  return Math.max(0, parsedDate - now);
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

  let response: Response;
  try {
    response = await fetch(`${API_BASE}/api/v1${path}`, {
      ...rest,
      signal: controller.signal,
      headers: {
        'Content-Type': 'application/json',
        Authorization: `tma ${initData}`,
        ...headers,
      },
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
      const retryAfterMs = parseRetryAfterMs(response.headers.get('Retry-After'));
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
        retryAfterMs,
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
