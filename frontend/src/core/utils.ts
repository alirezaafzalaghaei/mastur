import type { MessageKey } from '../i18n/en.ts';
import { translate } from '../i18n/translate.ts';

/** Read an own property from a string-keyed map without touching Object.prototype. */
export function ownGet<T>(map: Record<string, T>, key: string): T | undefined {
  return Object.prototype.hasOwnProperty.call(map, key) ? map[key] : undefined;
}

/** Set an own property safely, including keys such as "__proto__". */
export function ownSet<T>(map: Record<string, T>, key: string, value: T): void {
  if (key === '__proto__') {
    Object.defineProperty(map, key, {
      value,
      enumerable: true,
      configurable: true,
      writable: true,
    });
  } else {
    map[key] = value;
  }
}

export function isDocumentRtl(): boolean {
  return typeof document !== 'undefined' && document.documentElement.dir === 'rtl';
}

function legacyCopyToClipboard(text: string): boolean {
  if (typeof document === 'undefined' || !document.body) return false;
  const previousFocus = document.activeElement instanceof HTMLElement ? document.activeElement : null;
  const textarea = document.createElement('textarea');
  textarea.value = text;
  textarea.setAttribute('readonly', '');
  textarea.style.position = 'fixed';
  textarea.style.top = '-9999px';
  textarea.style.left = '-9999px';
  textarea.style.opacity = '0';
  document.body.appendChild(textarea);
  let ok = false;
  try {
    textarea.select();
    textarea.setSelectionRange(0, text.length);
    ok = document.execCommand('copy');
  } catch {
    ok = false;
  } finally {
    textarea.remove();
    previousFocus?.focus?.();
  }
  return ok;
}

export async function copyToClipboard(text: string): Promise<boolean> {
  if (navigator.clipboard?.writeText) {
    try {
      await navigator.clipboard.writeText(text);
      return true;
    } catch {
      // Fall back to execCommand below (also covers denied clipboard permissions).
    }
  }
  return legacyCopyToClipboard(text);
}

export function formatBytes(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1048576) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / 1048576).toFixed(2)} MB`;
}

const API_ERROR_KEYS: Record<string, MessageKey> = {
  POST_ONLY: 'apiError.POST_ONLY',
  ROOM_NOT_FOUND: 'apiError.ROOM_NOT_FOUND',
  ACCESS_DENIED: 'apiError.ACCESS_DENIED',
  INVALID_ROOM_ID: 'apiError.INVALID_ROOM_ID',
  NAME_LENGTH: 'apiError.NAME_LENGTH',
  INVALID_AVATAR: 'apiError.INVALID_AVATAR',
  INVALID_CREDENTIALS: 'apiError.INVALID_CREDENTIALS',
  INVALID_PASSWORD: 'apiError.INVALID_PASSWORD',
  ROOM_FULL: 'apiError.ROOM_FULL',
  ROOM_CREATION_DISABLED: 'apiError.ROOM_CREATION_DISABLED',
  INVALID_TTL: 'apiError.INVALID_TTL',
  MAX_ROOMS_REACHED: 'apiError.MAX_ROOMS_REACHED',
  ROOM_EXISTS: 'apiError.ROOM_EXISTS',
  POW_INVALID: 'apiError.POW_INVALID',
  INVALID_USERNAME: 'apiError.INVALID_USERNAME',
  READ_ONLY: 'apiError.READ_ONLY',
  MESSAGE_EMPTY: 'apiError.MESSAGE_EMPTY',
  MESSAGE_TOO_LONG: 'apiError.MESSAGE_TOO_LONG',
  INVALID_PAYLOAD: 'apiError.INVALID_PAYLOAD',
  INVALID_DEVICE_ID: 'apiError.INVALID_DEVICE_ID',
  INVALID_REPLY: 'apiError.INVALID_REPLY',
  RATE_LIMITED: 'apiError.RATE_LIMITED',
  INVALID_REQUEST: 'apiError.INVALID_REQUEST',
  TOO_MANY_ROOMS: 'apiError.TOO_MANY_ROOMS',
  UPLOADS_DISABLED: 'apiError.UPLOADS_DISABLED',
  INVALID_UPLOAD_TYPE: 'apiError.INVALID_UPLOAD_TYPE',
  UPLOAD_TYPE_DISABLED: 'apiError.UPLOAD_TYPE_DISABLED',
  NO_FILE_UPLOADED: 'apiError.NO_FILE_UPLOADED',
  UPLOAD_FAILED: 'apiError.UPLOAD_FAILED',
  UPLOAD_SIZE_RANGE: 'apiError.UPLOAD_SIZE_RANGE',
  INVALID_UPLOAD: 'apiError.INVALID_UPLOAD',
  UPLOADS_NOT_WRITABLE: 'apiError.UPLOADS_NOT_WRITABLE',
  UPLOAD_STORE_FAILED: 'apiError.UPLOAD_STORE_FAILED',
  ADMIN_LOGIN_REQUIRED: 'apiError.ADMIN_LOGIN_REQUIRED',
  BAD_CSRF: 'apiError.BAD_CSRF',
  ADMIN_INVALID_ROOM: 'apiError.ADMIN_INVALID_ROOM',
  ADMIN_DELETE_ROOM_FAILED: 'apiError.ADMIN_DELETE_ROOM_FAILED',
  ADMIN_SAVE_SETTINGS_FAILED: 'apiError.ADMIN_SAVE_SETTINGS_FAILED',
  ADMIN_CLEANUP_FAILED: 'apiError.ADMIN_CLEANUP_FAILED',
  ABORTED: 'apiError.ABORTED',
  TIMEOUT: 'apiError.TIMEOUT',
  NETWORK: 'apiError.NETWORK',
  BAD_JSON: 'apiError.BAD_JSON',
  LOCKED: 'apiError.LOCKED',
  UNKNOWN_ACTION: 'apiError.UNKNOWN_ACTION',
  DB_CONNECTION: 'apiError.DB_CONNECTION',
  SERVER_ERROR: 'apiError.SERVER_ERROR',
};

function apiErrorParams(payload: unknown): Record<string, string | number> {
  const params: Record<string, string | number> = {};
  if (!payload || typeof payload !== 'object') return params;
  const raw = (payload as { params?: unknown }).params;
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return params;
  for (const [key, value] of Object.entries(raw as Record<string, unknown>)) {
    if (typeof value === 'string' || typeof value === 'number') params[key] = value;
  }
  return params;
}

function isApiErrorLike(err: unknown): boolean {
  return Boolean(err && typeof err === 'object' && (err as { name?: unknown }).name === 'ApiError');
}

/**
 * Resolve a user-facing error message. Known API/server error codes are
 * translated; the caller's fallback is expected to already be localized.
 */
export function errorMessage(err: unknown, fallback: string): string {
  if (err && typeof err === 'object') {
    const code = (err as { code?: unknown }).code;
    if (typeof code === 'string') {
      const key = API_ERROR_KEYS[code];
      if (key) {
        const payload = (err as { payload?: unknown }).payload;
        return translate(key, apiErrorParams(payload));
      }
    }
    if (isApiErrorLike(err)) return fallback;
  }
  return err instanceof Error && err.message ? err.message : fallback;
}

const DECIMAL_DIGIT = /^\p{Nd}$/u;

function toAsciiDigit(char: string): string | null {
  if (char >= '0' && char <= '9') return char;
  if (!DECIMAL_DIGIT.test(char)) return null;
  const cp = char.codePointAt(0)!;
  let start = cp;
  while (start > 0 && DECIMAL_DIGIT.test(String.fromCodePoint(start - 1))) {
    start -= 1;
  }
  return String((cp - start) % 10);
}

/**
 * Convert any Unicode decimal digits (Persian ۰-۹, Arabic-Indic ٠-٩, etc.)
 * to ASCII 0-9 and drop all other characters. Used for numeric PIN entry so
 * localized keyboard layouts work without changing stored PIN format.
 */
export function normalizeDigits(raw: string): string {
  let out = '';
  for (const ch of raw) {
    const digit = toAsciiDigit(ch);
    if (digit !== null) out += digit;
  }
  return out;
}

const EDGE_WHITESPACE = /^[\s\u200B-\u200F\u2060\uFEFF]+|[\s\u200B-\u200F\u2060\uFEFF]+$/gu;

/**
 * Normalize chat text before encrypting: trim leading/trailing whitespace and
 * zero-width characters (including the Persian half-space U+200C), and cap
 * blank-line runs at one empty line so many newlines/spaces cannot break layout.
 */
export function normalizeMessageText(raw: string): string {
  return raw.replace(EDGE_WHITESPACE, '').replace(/\n{3,}/g, '\n\n');
}

/** Trim edge whitespace/zero-width chars and collapse internal whitespace for display names. */
export function normalizeDisplayName(raw: string): string {
  return raw.replace(EDGE_WHITESPACE, '').replace(/\s+/g, ' ').trim();
}
