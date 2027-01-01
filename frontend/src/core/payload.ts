import type { MessagePayload, ReplyRef } from './types';
import { translate } from '../i18n/translate.ts';

export const MAX_PAYLOAD_TEXT_CHARS = 8192;
export const MAX_PAYLOAD_CAPTION_CHARS = 2048;
const MAX_FILENAME_CHARS = 255;
const MAX_MIME_CHARS = 100;
const MAX_REPLY_SENDER_CHARS = 64;
const MAX_REPLY_TEXT_CHARS = 512;
const MAX_WAVEFORM_SAMPLES = 128;
const MAX_DIMENSION = 16384;
const MAX_DURATION_SECONDS = 86400;
const MAX_FILE_SIZE = 1024 * 1024 * 1024;
const MAX_CLIENT_ID_CHARS = 64;
const MAX_PAYLOAD_JSON_CHARS = 65536;

const UPLOAD_URL_PATTERN = /^uploads\/[a-f0-9]{32}\.bin$/;
const MIME_PATTERN = /^[a-z0-9][a-z0-9!#$&^_.+-]*\/[a-z0-9][a-z0-9!#$&^_.+-]*$/;

/** Strip C0 control chars (except tab/newline/CR) and bound string length. */
export function cleanString(value: unknown, maxChars: number): string | undefined {
  if (typeof value !== 'string') return undefined;
  let cleaned = value.replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/g, '');
  if (cleaned.length > maxChars) {
    cleaned = cleaned.slice(0, maxChars);
    const last = cleaned.charCodeAt(cleaned.length - 1);
    if (last >= 0xd800 && last <= 0xdbff) cleaned = cleaned.slice(0, -1);
  }
  return cleaned;
}

function clampDimension(value: unknown): number | undefined {
  if (typeof value !== 'number' || !Number.isFinite(value) || value <= 0) return undefined;
  return Math.min(MAX_DIMENSION, Math.max(1, Math.round(value)));
}

function boundedNumber(
  value: unknown,
  min: number,
  max: number,
  integer = false
): number | undefined {
  if (typeof value !== 'number' || !Number.isFinite(value) || value < min || value > max) {
    return undefined;
  }
  return integer ? Math.round(value) : value;
}

export function normalizeReplyRef(value: unknown): ReplyRef | undefined {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return undefined;
  const raw = value as Record<string, unknown>;
  const sender = cleanString(raw.sender, MAX_REPLY_SENDER_CHARS) ?? '';
  const text = cleanString(raw.text, MAX_REPLY_TEXT_CHARS) ?? '';
  const id =
    typeof raw.id === 'number' && Number.isFinite(raw.id) && raw.id > 0
      ? Math.floor(raw.id)
      : undefined;
  const clientIdRaw = cleanString(raw.clientId, MAX_CLIENT_ID_CHARS);
  const clientId =
    clientIdRaw && /^[A-Za-z0-9_-]{4,64}$/.test(clientIdRaw) ? clientIdRaw : undefined;
  if (!sender && !text && !id && !clientId) return undefined;
  return {
    ...(id ? { id } : {}),
    ...(clientId ? { clientId } : {}),
    sender,
    text,
  };
}

function normalizeWaveform(value: unknown): number[] | undefined {
  if (!Array.isArray(value)) return undefined;
  const out: number[] = [];
  for (const item of value) {
    if (out.length >= MAX_WAVEFORM_SAMPLES) break;
    if (typeof item !== 'number' || !Number.isFinite(item)) continue;
    out.push(Math.max(0, Math.min(100, Math.round(item))));
  }
  return out.length > 0 ? out : undefined;
}

/**
 * Convert an untrusted decrypted/decoded payload object into a safe MessagePayload.
 * Every field is type-checked, length-bounded and stripped of unsupported values.
 */
export function normalizeMessagePayload(value: unknown): MessagePayload {
  if (!value || typeof value !== 'object' || Array.isArray(value)) {
    throw new Error(translate('errors.invalidPayload'));
  }
  const raw = value as Record<string, unknown>;
  const replyTo = normalizeReplyRef(raw.replyTo);
  const rawType = raw.type;
  if (rawType !== 'text' && rawType !== 'image' && rawType !== 'file' && rawType !== 'audio') {
    throw new Error(translate('errors.invalidPayload'));
  }
  const type = rawType;
  const text = cleanString(raw.text, MAX_PAYLOAD_TEXT_CHARS);
  const caption = cleanString(raw.caption, MAX_PAYLOAD_CAPTION_CHARS);

  if (type === 'text') {
    return {
      type: 'text',
      text: text ?? '',
      ...(replyTo ? { replyTo } : {}),
    };
  }

  const fileUrl =
    typeof raw.fileUrl === 'string' && UPLOAD_URL_PATTERN.test(raw.fileUrl)
      ? raw.fileUrl
      : undefined;
  if (!fileUrl) {
    throw new Error(translate('errors.invalidPayload'));
  }

  const payload: MessagePayload = { type, fileUrl };
  if (caption !== undefined) payload.caption = caption;
  const fileName = cleanString(raw.fileName, MAX_FILENAME_CHARS);
  if (fileName) payload.fileName = fileName;
  const fileSize = boundedNumber(raw.fileSize, 0, MAX_FILE_SIZE, true);
  if (fileSize !== undefined) payload.fileSize = fileSize;
  const mimeRaw = cleanString(raw.mimeType, MAX_MIME_CHARS);
  const mime = mimeRaw?.trim().toLowerCase();
  if (mime && MIME_PATTERN.test(mime)) payload.mimeType = mime;
  const duration = boundedNumber(raw.duration, 0, MAX_DURATION_SECONDS);
  if (duration !== undefined) payload.duration = duration;
  if (type === 'audio') {
    const waveform = normalizeWaveform(raw.waveform);
    if (waveform) payload.waveform = waveform;
  }
  if (type === 'image' || type === 'file') {
    const width = clampDimension(raw.width);
    const height = clampDimension(raw.height);
    if (width) payload.width = width;
    if (height) payload.height = height;
  }
  if (replyTo) payload.replyTo = replyTo;
  return payload;
}

/**
 * Parse and validate a decrypted message payload JSON string.
 * Throws when the plaintext is not a JSON object (caller marks decryptError).
 */
export function parsePayload(raw: string): MessagePayload {
  if (typeof raw !== 'string' || raw.length === 0 || raw.length > MAX_PAYLOAD_JSON_CHARS) {
    throw new Error(translate('errors.invalidPayload'));
  }
  const parsed = JSON.parse(raw) as unknown;
  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
    throw new Error(translate('errors.invalidPayload'));
  }
  return normalizeMessagePayload(parsed);
}
