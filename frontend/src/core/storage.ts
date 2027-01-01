import type { KdfParams } from './types';

export const KEYS = {
  deviceId: 'device_id',
  kdfParams: 'kdf_params',
  kdfSalt: 'kdf_salt',
  settings: 'chat_settings',
  profile: 'mastur_profile',
  profileCheck: 'mastur_profile_check',
  localKey: 'mastur_local_key',
  rooms: 'mastur_rooms',
  starred: 'mastur_starred',
  roomSenders: 'mastur_room_senders',
  senderEmojis: 'mastur_sender_emojis',
  roomMembersFetched: 'mastur_room_members_fetched',
  emojiUsage: 'emoji_usage',
  emojiBar: 'emoji_bar',
  biometricCredId: 'mastur_bio_cred_id',
  biometricPin: 'mastur_bio_pin',
  biometricAsked: 'mastur_bio_asked',
} as const;

function resolveStorageInstance(): string {
  const cfg =
    typeof window !== 'undefined'
      ? (window as unknown as { MASTUR_CONFIG?: { storagePrefix?: unknown } }).MASTUR_CONFIG
      : undefined;
  const prefix = cfg && typeof cfg.storagePrefix === 'string' ? cfg.storagePrefix : '';
  const match = /^mastur:(.*):$/.exec(prefix);
  if (!match) {
    throw new Error('Missing or invalid window.MASTUR_CONFIG.storagePrefix (expected "mastur:<install-path>:").');
  }
  return match[1] || '/';
}

export const STORAGE_INSTANCE = resolveStorageInstance();
export const STORAGE_PREFIX = `mastur:${STORAGE_INSTANCE}:`;
export const STORAGE_DB_NAME = `mastur_db:${STORAGE_INSTANCE}`;

export function storageKey(key: string): string {
  return `${STORAGE_PREFIX}${key}`;
}

export function readString(key: string): string | null {
  try {
    return localStorage.getItem(storageKey(key));
  } catch {
    return null;
  }
}

export function writeString(key: string, value: string): boolean {
  try {
    localStorage.setItem(storageKey(key), value);
    return true;
  } catch {
    return false;
  }
}

export function removeKey(key: string): boolean {
  try {
    localStorage.removeItem(storageKey(key));
    return true;
  } catch {
    return false;
  }
}

export function readJson<T>(key: string, fallback: T): T {
  const raw = readString(key);
  if (!raw) return fallback;
  try {
    return JSON.parse(raw) as T;
  } catch {
    return fallback;
  }
}

export function writeJson(key: string, value: unknown): boolean {
  let raw: string;
  try {
    raw = JSON.stringify(value);
  } catch {
    return false;
  }
  return writeString(key, raw);
}

export function generateDeviceId(): string {
  const bytes = new Uint8Array(16);
  crypto.getRandomValues(bytes);
  return Array.from(bytes, (b) => b.toString(16).padStart(2, '0')).join('');
}

export function getOrCreateDeviceId(): string {
  const existing = readString(KEYS.deviceId);
  if (existing && /^[0-9a-f]{32}$/.test(existing)) return existing;
  const id = generateDeviceId();
  writeString(KEYS.deviceId, id);
  return id;
}

export function rotateDeviceId(): string {
  const id = generateDeviceId();
  writeString(KEYS.deviceId, id);
  return id;
}

export function getKdfParams(): KdfParams {
  const parsed = readJson<Partial<KdfParams> | null>(KEYS.kdfParams, null);
  if (
    parsed &&
    typeof parsed.iterations === 'number' &&
    Number.isInteger(parsed.iterations) &&
    parsed.iterations > 0 &&
    parsed.hasher === 'SHA256'
  ) {
    return { iterations: parsed.iterations, hasher: parsed.hasher };
  }
  throw new Error('Missing or invalid KDF parameters.');
}

export function setKdfParams(params: KdfParams): boolean {
  return writeJson(KEYS.kdfParams, params);
}

export function getKdfSalt(): string | null {
  return readString(KEYS.kdfSalt);
}

export function setKdfSalt(salt: string): boolean {
  return writeString(KEYS.kdfSalt, salt);
}

export function generateKdfSalt(): string {
  const bytes = new Uint8Array(16);
  crypto.getRandomValues(bytes);
  return Array.from(bytes, (b) => b.toString(16).padStart(2, '0')).join('');
}

export function clearProfileStorage(): boolean {
  try {
    const keys: string[] = [];
    for (let i = 0; i < localStorage.length; i++) {
      const key = localStorage.key(i);
      if (key && key.startsWith(STORAGE_PREFIX)) keys.push(key);
    }
    for (const key of keys) localStorage.removeItem(key);
    for (let i = 0; i < localStorage.length; i++) {
      const key = localStorage.key(i);
      if (key && key.startsWith(STORAGE_PREFIX)) return false;
    }
    return true;
  } catch {
    return false;
  }
}

export async function estimateStorageUsage(): Promise<{ usedBytes: number; quotaBytes: number }> {
  if (typeof navigator !== 'undefined' && navigator.storage && navigator.storage.estimate) {
    try {
      const est = await navigator.storage.estimate();
      return {
        usedBytes: est.usage ?? 0,
        quotaBytes: est.quota ?? 0,
      };
    } catch {
      // fall through
    }
  }
  let used = 0;
  try {
    for (let i = 0; i < localStorage.length; i++) {
      const k = localStorage.key(i);
      if (k && k.startsWith(STORAGE_PREFIX)) {
        const v = localStorage.getItem(k) ?? '';
        used += (k.length + v.length) * 2;
      }
    }
  } catch {
    // ignore
  }
  return { usedBytes: used, quotaBytes: 5 * 1024 * 1024 };
}
