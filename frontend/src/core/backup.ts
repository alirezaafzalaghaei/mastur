import type { KdfParams } from './types.ts';
import { translate } from '../i18n/translate.ts';

export interface ProfileBackup {
  ts: number;
  deviceId: string;
  profile: string;
  profileCheck: string;
  kdf: KdfParams;
  kdfSalt: string;
  localKey: string;
  rooms: string | null;
  starred: string | null;
}

export type DecodeBackupResult =
  | { ok: true; payload: ProfileBackup }
  | { ok: false; error: string };

const MAX_BACKUP_BASE64_CHARS = 4 * 1024 * 1024;
const DEVICE_ID_PATTERN = /^[0-9a-f]{32}$/;
const MAX_KDF_SALT_CHARS = 256;
const MIN_KDF_ITERATIONS = 100;
const MAX_KDF_ITERATIONS = 1_000_000;
const MAX_PROFILE_BLOB_CHARS = 64 * 1024;
const MAX_PROFILE_CHECK_CHARS = 8 * 1024;
const MAX_LOCAL_KEY_CHARS = 8 * 1024;
const MAX_ROOMS_BLOB_CHARS = 2 * 1024 * 1024;
const MAX_STARRED_BLOB_CHARS = 512 * 1024;

export function sanitizeFilenameComponent(name: string | null | undefined): string {
  return (name ?? '')
    .normalize('NFKC')
    .replace(/[\u0000-\u001f\u007f]+/g, ' ')
    .replace(/[\\/:*?"<>|]+/g, ' ')
    .replace(/\s+/g, '-')
    .replace(/^[-.]+|[-.]+$/g, '')
    .slice(0, 48);
}

export function buildBackupFilename(profileName: string | null | undefined, date: string): string {
  const cleaned = sanitizeFilenameComponent(profileName);
  return cleaned ? `mastur-backup-${cleaned}-${date}.mastur` : `mastur-backup-${date}.mastur`;
}

export function encodeProfileBackup(payload: ProfileBackup): string {
  const json = JSON.stringify(payload);
  const bytes = new TextEncoder().encode(json);
  let binary = '';
  for (let i = 0; i < bytes.length; i++) binary += String.fromCharCode(bytes[i]);
  return btoa(binary);
}

export function decodeProfileBackup(rawInput: string): DecodeBackupResult {
  const cleaned = rawInput.trim().replace(/\s+/g, '');
  if (!cleaned) return { ok: false, error: translate('backup.empty') };
  if (cleaned.length > MAX_BACKUP_BASE64_CHARS) {
    return { ok: false, error: translate('backup.tooLarge') };
  }
  try {
    const binary = atob(cleaned);
    const bytes = new Uint8Array(binary.length);
    for (let i = 0; i < binary.length; i++) bytes[i] = binary.charCodeAt(i);
    const parsed = JSON.parse(new TextDecoder().decode(bytes)) as Partial<ProfileBackup> | null;
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
      return { ok: false, error: translate('backup.invalid') };
    }
    if (
      typeof parsed.deviceId !== 'string' ||
      typeof parsed.profile !== 'string' ||
      !parsed.profile ||
      typeof parsed.profileCheck !== 'string' ||
      !parsed.profileCheck ||
      typeof parsed.kdfSalt !== 'string' ||
      !parsed.kdfSalt ||
      typeof parsed.ts !== 'number' ||
      !Number.isFinite(parsed.ts) ||
      typeof parsed.localKey !== 'string' ||
      !parsed.localKey ||
      (parsed.rooms !== null && typeof parsed.rooms !== 'string') ||
      (parsed.starred !== null && typeof parsed.starred !== 'string')
    ) {
      return { ok: false, error: translate('backup.invalid') };
    }
    const deviceId = parsed.deviceId.trim();
    if (!DEVICE_ID_PATTERN.test(deviceId)) {
      return { ok: false, error: translate('backup.invalid') };
    }
    if (parsed.kdfSalt.length > MAX_KDF_SALT_CHARS) {
      return { ok: false, error: translate('backup.invalid') };
    }
    if (
      parsed.profile.length > MAX_PROFILE_BLOB_CHARS ||
      parsed.profileCheck.length > MAX_PROFILE_CHECK_CHARS ||
      parsed.localKey.length > MAX_LOCAL_KEY_CHARS ||
      (parsed.rooms !== null && parsed.rooms.length > MAX_ROOMS_BLOB_CHARS) ||
      (parsed.starred !== null && parsed.starred.length > MAX_STARRED_BLOB_CHARS)
    ) {
      return { ok: false, error: translate('backup.invalid') };
    }
    if (
      !parsed.kdf ||
      typeof parsed.kdf !== 'object' ||
      typeof parsed.kdf.iterations !== 'number' ||
      !Number.isFinite(parsed.kdf.iterations) ||
      !Number.isInteger(parsed.kdf.iterations) ||
      parsed.kdf.iterations < MIN_KDF_ITERATIONS ||
      parsed.kdf.iterations > MAX_KDF_ITERATIONS ||
      parsed.kdf.hasher !== 'SHA256'
    ) {
      return { ok: false, error: translate('backup.invalid') };
    }
    return {
      ok: true,
      payload: {
        ts: parsed.ts,
        deviceId,
        profile: parsed.profile,
        profileCheck: parsed.profileCheck,
        kdf: { iterations: parsed.kdf.iterations, hasher: 'SHA256' },
        kdfSalt: parsed.kdfSalt,
        localKey: parsed.localKey,
        rooms: parsed.rooms,
        starred: parsed.starred,
      },
    };
  } catch {
    return { ok: false, error: translate('backup.decodeFailed') };
  }
}
