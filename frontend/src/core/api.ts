import type { PowChallenge } from './pow';
import { translate } from '../i18n/translate.ts';

export class ApiError extends Error {
  readonly status: number;
  readonly code?: string;
  readonly payload?: unknown;
  readonly retryAfterMs?: number;

  constructor(
    message: string,
    status = 0,
    code?: string,
    payload?: unknown,
    retryAfterMs?: number
  ) {
    super(message);
    this.name = 'ApiError';
    this.status = status;
    this.code = code;
    this.payload = payload;
    this.retryAfterMs = retryAfterMs;
  }
}

function parseRetryAfterMs(res: Response): number | undefined {
  const raw = res.headers.get('Retry-After');
  if (!raw) return undefined;
  const trimmed = raw.trim();
  if (/^\d+$/.test(trimmed)) {
    const seconds = Number(trimmed);
    return Number.isFinite(seconds) ? Math.min(300000, seconds * 1000) : undefined;
  }
  const dateMs = Date.parse(trimmed);
  if (!Number.isFinite(dateMs)) return undefined;
  return Math.min(300000, Math.max(0, dateMs - Date.now()));
}

interface ApiRequestOptions {
  timeoutMs?: number;
  signal?: AbortSignal;
  method?: 'POST' | 'GET';
}

export async function apiRequest<T = Record<string, unknown>>(
  action: string,
  body: Record<string, unknown> | FormData = {},
  options: ApiRequestOptions = {}
): Promise<T> {
  const timeoutMs = options.timeoutMs ?? 8000;
  const controller = new AbortController();
  let timedOut = false;
  const timeoutId = setTimeout(() => {
    timedOut = true;
    controller.abort();
  }, timeoutMs);

  const onExternalAbort = () => controller.abort();
  if (options.signal) {
    if (options.signal.aborted) {
      clearTimeout(timeoutId);
      throw new ApiError(translate('errors.requestAborted'), 0, 'ABORTED');
    }
    options.signal.addEventListener('abort', onExternalAbort, { once: true });
  }

  try {
    const method = options.method ?? 'POST';
    let url = `api.php?action=${encodeURIComponent(action)}`;
    let init: RequestInit;

    if (body instanceof FormData) {
      if (method === 'GET') {
        throw new ApiError(translate('apiError.INVALID_REQUEST'), 0, 'INVALID_REQUEST');
      }
      body.set('action', action);
      init = {
        method,
        body,
        signal: controller.signal,
        credentials: 'same-origin',
      };
    } else {
      const params = new URLSearchParams();
      params.set('action', action);
      for (const [k, v] of Object.entries(body)) {
        if (v !== undefined && v !== null) {
          params.set(k, String(v));
        }
      }
      if (method === 'GET') {
        url = `api.php?${params.toString()}`;
        init = {
          method,
          signal: controller.signal,
          credentials: 'same-origin',
        };
      } else {
        init = {
          method,
          headers: { 'Content-Type': 'application/x-www-form-urlencoded;charset=UTF-8' },
          body: params.toString(),
          signal: controller.signal,
          credentials: 'same-origin',
        };
      }
    }

    const res = await fetch(url, init);
    if (typeof window !== 'undefined') {
      if (res.status >= 502) {
        window.dispatchEvent(new CustomEvent('mastur:offline'));
      } else if (res.ok) {
        window.dispatchEvent(new CustomEvent('mastur:online'));
      }
    }
    const text = await res.text();
    let data: Record<string, unknown>;
    try {
      data = text ? (JSON.parse(text) as Record<string, unknown>) : {};
    } catch {
      throw new ApiError(translate('errors.invalidServerResponse'), res.status, 'BAD_JSON', text);
    }

    if (!res.ok || data.error) {
      const msg = typeof data.error === 'string' ? data.error : translate('errors.requestFailed', { status: res.status });
      throw new ApiError(
        msg,
        res.status,
        typeof data.code === 'string' ? data.code : undefined,
        data,
        parseRetryAfterMs(res)
      );
    }

    return data as T;
  } catch (err) {
    if (err instanceof ApiError) throw err;
    if (err instanceof DOMException && err.name === 'AbortError') {
      if (options.signal?.aborted && !timedOut) {
        throw new ApiError(translate('errors.requestAborted'), 0, 'ABORTED');
      }
      if (typeof window !== 'undefined') window.dispatchEvent(new CustomEvent('mastur:offline'));
      throw new ApiError(translate('errors.requestTimedOut'), 0, 'TIMEOUT');
    }
    if (typeof window !== 'undefined') window.dispatchEvent(new CustomEvent('mastur:offline'));
    throw new ApiError(translate('errors.network'), 0, 'NETWORK');
  } finally {
    clearTimeout(timeoutId);
    if (options.signal) {
      options.signal.removeEventListener('abort', onExternalAbort);
    }
  }
}

export async function fetchPowChallenge(signal?: AbortSignal): Promise<PowChallenge> {
  return apiRequest<PowChallenge>('pow_challenge', {}, { method: 'GET', signal });
}
