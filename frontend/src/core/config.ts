import type { Language, MasturConfig } from './types';
import { getActiveLocale, translateIn } from '../i18n/translate.ts';

let cachedConfig: MasturConfig | null = null;

export function getConfig(): MasturConfig {
  if (cachedConfig) return cachedConfig;
  const raw = typeof window !== 'undefined' ? window.MASTUR_CONFIG : undefined;
  if (!raw || typeof raw !== 'object') {
    throw new Error('Missing window.MASTUR_CONFIG (expected to be injected by index.php).');
  }
  const ttlMax = Number(raw.ttlMax);
  if (raw.ttlMax === undefined || !Number.isFinite(ttlMax) || ttlMax < 0) {
    throw new Error('Missing or invalid MASTUR_CONFIG.ttlMax (expected to be injected by index.php).');
  }
  if (!Array.isArray(raw.ttlOptions)) {
    throw new Error('Missing MASTUR_CONFIG.ttlOptions (expected to be injected by index.php).');
  }
  const ttlOptions = raw.ttlOptions
    .map(Number)
    .filter((n) => Number.isFinite(n) && n >= 0 && n <= ttlMax);
  const ttlDefault = raw.ttlDefault;
  if (ttlOptions.length === 0 || typeof ttlDefault !== 'number' || !ttlOptions.includes(ttlDefault)) {
    throw new Error('Missing or invalid MASTUR_CONFIG.ttlDefault/ttlOptions (expected to be injected by index.php).');
  }
  if (typeof raw.adminNote !== 'string') {
    throw new Error('Missing MASTUR_CONFIG.adminNote (expected to be injected by index.php).');
  }

  cachedConfig = {
    messageMaxStored: Number(raw.messageMaxStored),
    pageSize: Number(raw.pageSize),
    maxUploadBytes: Number(raw.maxUploadBytes),
    nameMax: Number(raw.nameMax),
    roomNameMax: Number(raw.roomNameMax),
    passwordMin: Number(raw.passwordMin),
    passwordMax: Number(raw.passwordMax),
    ttlOptions,
    ttlDefault,
    ttlMax,
    allowRoomCreation: Boolean(raw.allowRoomCreation),
    allowUploads: Boolean(raw.allowUploads),
    readOnly: Boolean(raw.readOnly),
    adminNote: raw.adminNote.trim(),
    allowedUploadTypes: {
      image: Boolean(raw.allowedUploadTypes?.image),
      video: Boolean(raw.allowedUploadTypes?.video),
      zip: Boolean(raw.allowedUploadTypes?.zip),
      audio: Boolean(raw.allowedUploadTypes?.audio),
    },
  };
  return cachedConfig;
}

function readBool(value: unknown): boolean | null {
  return typeof value === 'boolean' ? value : null;
}

function readNum(value: unknown): number | null {
  return typeof value === 'number' && Number.isFinite(value) ? value : null;
}

/**
 * Merge runtime settings fetched from `client_config` into the cached config.
 * Returns true when any field changed so reactive callers can notify.
 */
export function applyConfigPatch(patch: Record<string, unknown>): boolean {
  if (!cachedConfig) return false;
  const next: MasturConfig = { ...cachedConfig };

  const boolKeys: Array<keyof Pick<
    MasturConfig,
    'allowRoomCreation' | 'allowUploads' | 'readOnly'
  >> = ['allowRoomCreation', 'allowUploads', 'readOnly'];
  for (const key of boolKeys) {
    const b = readBool(patch[key]);
    if (b !== null) next[key] = b;
  }

  const numKeys: Array<keyof Pick<
    MasturConfig,
    | 'messageMaxStored'
    | 'pageSize'
    | 'maxUploadBytes'
    | 'nameMax'
    | 'roomNameMax'
    | 'passwordMin'
    | 'passwordMax'
    | 'ttlDefault'
    | 'ttlMax'
  >> = [
    'messageMaxStored',
    'pageSize',
    'maxUploadBytes',
    'nameMax',
    'roomNameMax',
    'passwordMin',
    'passwordMax',
    'ttlDefault',
    'ttlMax',
  ];
  for (const key of numKeys) {
    const n = readNum(patch[key]);
    if (n !== null) next[key] = n;
  }

  if (typeof patch.adminNote === 'string') {
    next.adminNote = patch.adminNote.trim();
  }
  if (Array.isArray(patch.ttlOptions)) {
    const ttlMax = Number.isFinite(next.ttlMax) && next.ttlMax >= 0 ? next.ttlMax : 0;
    const hasTtlMax = Number.isFinite(next.ttlMax) && next.ttlMax >= 0;
    next.ttlOptions = patch.ttlOptions
      .map(Number)
      .filter((n) => Number.isFinite(n) && n >= 0 && (!hasTtlMax || n <= ttlMax));
    next.ttlMax = ttlMax;
    if (!next.ttlOptions.includes(next.ttlDefault)) {
      next.ttlDefault = next.ttlOptions[0] ?? 0;
    }
  }
  const types = patch.allowedUploadTypes;
  if (types && typeof types === 'object') {
    const raw = types as Record<string, unknown>;
    next.allowedUploadTypes = {
      image: readBool(raw.image) ?? next.allowedUploadTypes.image,
      video: readBool(raw.video) ?? next.allowedUploadTypes.video,
      zip: readBool(raw.zip) ?? next.allowedUploadTypes.zip,
      audio: readBool(raw.audio) ?? next.allowedUploadTypes.audio,
    };
  }

  const changed = JSON.stringify(next) !== JSON.stringify(cachedConfig);
  cachedConfig = next;
  return changed;
}

export function utf8ByteLength(text: string): number {
  return new TextEncoder().encode(text).length;
}

/**
 * Exact stored size of an encrypted room-message envelope for a plaintext of
 * `plaintextBytes` UTF-8 bytes: 16-byte IV + AES-CBC/PKCS7 ciphertext + 32-byte
 * HMAC, encoded as padded base64.
 */
export function encryptedEnvelopeBytes(plaintextBytes: number): number {
  if (!Number.isFinite(plaintextBytes) || plaintextBytes < 0) return 0;
  const bytes = Math.floor(plaintextBytes);
  const ciphertextBytes = 16 * (Math.floor(bytes / 16) + 1);
  const rawBytes = 16 + ciphertextBytes + 32;
  return 4 * Math.ceil(rawBytes / 3);
}

/**
 * Largest plaintext JSON payload, in UTF-8 bytes, whose encrypted base64
 * envelope fits within the stored envelope limit.
 */
export function maxPlaintextBytesForStoredLimit(storedLimit: number): number {
  if (!Number.isFinite(storedLimit) || storedLimit <= 0) return 0;
  const limit = Math.floor(storedLimit);
  let low = 0;
  let high = limit;
  while (low < high) {
    const mid = Math.ceil((low + high) / 2);
    if (encryptedEnvelopeBytes(mid) <= limit) low = mid;
    else high = mid - 1;
  }
  return low;
}

export function uploadTypeLabels(cfg: MasturConfig, language: Language = getActiveLocale()): string[] {
  const labels: string[] = [];
  if (cfg.allowedUploadTypes.image) labels.push(translateIn(language, 'uploadTypes.image'));
  if (cfg.allowedUploadTypes.video) labels.push(translateIn(language, 'uploadTypes.video'));
  if (cfg.allowedUploadTypes.zip) labels.push(translateIn(language, 'uploadTypes.zip'));
  return labels;
}

export function formatUploadLimit(bytes: number): string {
  if (!Number.isFinite(bytes) || bytes <= 0) return '';
  return bytes >= 1048576
    ? `${Math.round((bytes / 1048576) * 10) / 10} MB`
    : `${Math.round(bytes / 1024)} KB`;
}

export function formatTtlLabel(
  minutes: number,
  language: Language = getActiveLocale()
): string {
  if (minutes === 0) return translateIn(language, 'ttl.forever');
  if (minutes < 60) return translateIn(language, 'ttl.min', { count: minutes });
  if (minutes < 1440) {
    const h = Math.round(minutes / 60);
    return h === 1 ? translateIn(language, 'ttl.hourOne') : translateIn(language, 'ttl.hours', { count: h });
  }
  if (minutes < 10080) {
    const d = Math.round(minutes / 1440);
    return d === 1 ? translateIn(language, 'ttl.dayOne') : translateIn(language, 'ttl.days', { count: d });
  }
  if (minutes < 43200) {
    const w = Math.round(minutes / 10080);
    return w === 1 ? translateIn(language, 'ttl.weekOne') : translateIn(language, 'ttl.weeks', { count: w });
  }
  if (minutes < 525600) {
    const m = Math.round(minutes / 43200);
    return m === 1 ? translateIn(language, 'ttl.monthOne') : translateIn(language, 'ttl.months', { count: m });
  }
  const y = Math.round(minutes / 525600);
  return y === 1 ? translateIn(language, 'ttl.yearOne') : translateIn(language, 'ttl.years', { count: y });
}

export function formatTtlShort(
  minutes: number,
  language: Language = getActiveLocale()
): string {
  if (!Number.isFinite(minutes) || minutes <= 0) return '';
  if (minutes < 60) return translateIn(language, 'ttl.shortMinutes', { count: Math.round(minutes) });
  if (minutes < 1440) return translateIn(language, 'ttl.shortHours', { count: Math.round(minutes / 60) });
  if (minutes < 10080) return translateIn(language, 'ttl.shortDays', { count: Math.round(minutes / 1440) });
  if (minutes < 43200) return translateIn(language, 'ttl.shortWeeks', { count: Math.round(minutes / 10080) });
  if (minutes < 525600) return translateIn(language, 'ttl.shortMonths', { count: Math.round(minutes / 43200) });
  return translateIn(language, 'ttl.shortYears', { count: Math.round(minutes / 525600) });
}
