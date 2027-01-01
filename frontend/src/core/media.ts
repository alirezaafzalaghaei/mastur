import { exportKeyBytes } from './crypto.ts';
import { translate } from '../i18n/translate.ts';

const enc = new TextEncoder();

/**
 * In-memory cache of decrypted object URLs (no plaintext persisted to disk).
 * Keyed by `${roomName}\0${url}`.
 */
const objectUrlCache = new Map<string, string>();
let cacheEpoch = 0;
const MAX_CACHE_ENTRIES = 60;

/**
 * Derive a dedicated AES-256-GCM CryptoKey from the room's existing CryptoKey
 * using SHA-256 domain separation so media encryption is isolated from text.
 */
export async function deriveMediaKey(roomKey: CryptoKey): Promise<CryptoKey> {
  const raw = await exportKeyBytes(roomKey);
  const tag = enc.encode('mastur-media-gcm');
  const combined = new Uint8Array(raw.length + tag.length);
  combined.set(raw, 0);
  combined.set(tag, raw.length);
  const digest = await crypto.subtle.digest('SHA-256', combined);
  return crypto.subtle.importKey(
    'raw',
    digest,
    { name: 'AES-GCM' },
    false,
    ['encrypt', 'decrypt']
  );
}

/**
 * Detect whether a WebP file is animated by inspecting its RIFF/VP8X header.
 * Returns true if the ANIM flag (bit 1) is set in VP8X or an ANIM chunk exists.
 */
async function isAnimatedWebp(file: File): Promise<boolean> {
  if (file.type !== 'image/webp' && !/\.webp$/i.test(file.name)) return false;
  try {
    const slice = file.slice(0, 64);
    const bytes = new Uint8Array(await slice.arrayBuffer());
    if (bytes.length < 30) return false;
    // "RIFF" at 0..3, "WEBP" at 8..11
    if (
      bytes[0] !== 0x52 || bytes[1] !== 0x49 || bytes[2] !== 0x46 || bytes[3] !== 0x46 ||
      bytes[8] !== 0x57 || bytes[9] !== 0x45 || bytes[10] !== 0x42 || bytes[11] !== 0x50
    ) {
      return false;
    }
    // Check VP8X chunk at 12..15
    if (bytes[12] === 0x56 && bytes[13] === 0x50 && bytes[14] === 0x38 && bytes[15] === 0x58) {
      // Flags byte is at offset 20; animation flag is bit 1 (0x02)
      return (bytes[20] & 0x02) !== 0;
    }
    // Fallback: scan first 64 bytes for "ANIM"
    for (let i = 12; i < bytes.length - 4; i++) {
      if (bytes[i] === 0x41 && bytes[i + 1] === 0x4e && bytes[i + 2] === 0x49 && bytes[i + 3] === 0x4d) {
        return true;
      }
    }
  } catch {
    return false;
  }
  return false;
}

/**
 * Resize and re-encode static images via <canvas> to reduce size and strip EXIF metadata.
 * - image/gif and animated WebP are returned untouched to preserve animation.
 * - Static image/jpeg -> image/jpeg
 * - Static image/png / image/webp -> image/webp (preserves transparency)
 */
export async function compressAndStripImage(
  file: File,
  maxDim = 1600,
  quality = 0.82
): Promise<{ blob: Blob; mimeType: string; width?: number; height?: number }> {
  const mime = (file.type || '').toLowerCase();
  if (mime === 'image/gif' || /\.gif$/i.test(file.name)) {
    return { blob: file, mimeType: 'image/gif' };
  }
  if (await isAnimatedWebp(file)) {
    return { blob: file, mimeType: 'image/webp' };
  }

  const outMime = mime === 'image/jpeg' || mime === 'image/jpg' ? 'image/jpeg' : 'image/webp';

  const img = new Image();
  const tempUrl = URL.createObjectURL(file);
  try {
    await new Promise<void>((resolve, reject) => {
      img.onload = () => resolve();
      img.onerror = () => reject(new Error(translate('errors.imageDecode')));
      img.src = tempUrl;
    });

    let width = img.naturalWidth || img.width;
    let height = img.naturalHeight || img.height;
    if (width > maxDim || height > maxDim) {
      const ratio = Math.min(maxDim / width, maxDim / height);
      width = Math.max(1, Math.round(width * ratio));
      height = Math.max(1, Math.round(height * ratio));
    }

    const canvas = document.createElement('canvas');
    canvas.width = width;
    canvas.height = height;
    const ctx = canvas.getContext('2d');
    if (!ctx) {
      return { blob: file, mimeType: mime || 'image/jpeg' };
    }
    ctx.drawImage(img, 0, 0, width, height);

    const blob = await new Promise<Blob | null>((resolve) =>
      canvas.toBlob(resolve, outMime, quality)
    );
    if (!blob) {
      return { blob: file, mimeType: mime || 'image/jpeg', width, height };
    }
    return { blob, mimeType: outMime, width, height };
  } finally {
    URL.revokeObjectURL(tempUrl);
  }
}

/** Bytes added by encryptBlob(): 12-byte IV + 16-byte GCM authentication tag. */
export const UPLOAD_ENCRYPTION_OVERHEAD = 28;

/**
 * Read intrinsic dimensions from a local video file's metadata.
 * Returns null when the browser cannot decode the metadata.
 */
export function probeVideoDimensions(
  file: File
): Promise<{ width: number; height: number } | null> {
  const tempUrl = URL.createObjectURL(file);
  const video = document.createElement('video');
  video.preload = 'metadata';
  video.muted = true;

  return new Promise((resolve) => {
    let settled = false;
    let timer: ReturnType<typeof setTimeout> | null = null;
    const finish = (result: { width: number; height: number } | null) => {
      if (settled) return;
      settled = true;
      if (timer) clearTimeout(timer);
      video.removeAttribute('src');
      video.load();
      URL.revokeObjectURL(tempUrl);
      resolve(result);
    };
    timer = setTimeout(() => finish(null), 8000);
    video.onloadedmetadata = () => {
      const width = video.videoWidth;
      const height = video.videoHeight;
      finish(width > 0 && height > 0 ? { width, height } : null);
    };
    video.onerror = () => finish(null);
    video.src = tempUrl;
  });
}

/**
 * Encrypt a Blob with AES-256-GCM.
 * Binary layout: [12-byte random IV][ciphertext + 16-byte GCM auth tag]
 */
export async function encryptBlob(blob: Blob, key: CryptoKey): Promise<Blob> {
  const iv = crypto.getRandomValues(new Uint8Array(12));
  const plain = await blob.arrayBuffer();
  const ct = await crypto.subtle.encrypt(
    { name: 'AES-GCM', iv },
    key,
    plain
  );
  return new Blob([iv, ct], { type: 'application/octet-stream' });
}

/**
 * Decrypt an ArrayBuffer produced by encryptBlob().
 * Throws if the key is wrong or data is corrupted/tampered.
 */
export async function decryptBlob(
  buffer: ArrayBuffer,
  key: CryptoKey,
  mimeType: string
): Promise<Blob> {
  if (buffer.byteLength < 12 + 16) {
    throw new Error(translate('errors.mediaCorrupted'));
  }
  const bytes = new Uint8Array(buffer);
  const iv = bytes.subarray(0, 12);
  const ct = bytes.subarray(12);
  const plain = await crypto.subtle.decrypt(
    { name: 'AES-GCM', iv },
    key,
    ct
  );
  return new Blob([plain], { type: mimeType || 'application/octet-stream' });
}

/**
 * Fetch an encrypted .bin URL, decrypt it with the room's media key, and return
 * a cached in-memory blob: URL (or create a fresh one).
 */
export async function fetchAndDecryptMediaUrl(
  roomName: string,
  url: string,
  roomKey: CryptoKey,
  mimeType: string
): Promise<string> {
  const cacheKey = `${roomName}\u0000${url}`;
  const cached = objectUrlCache.get(cacheKey);
  if (cached) return cached;
  const epoch = cacheEpoch;

  const res = await fetch(url);
  if (!res.ok) {
    throw new Error(translate('errors.mediaFetch', { status: res.status }));
  }
  const buf = await res.arrayBuffer();
  const mediaKey = await deriveMediaKey(roomKey);
  const plainBlob = await decryptBlob(buf, mediaKey, mimeType);
  if (epoch !== cacheEpoch) {
    throw new Error(translate('errors.sessionLocked'));
  }
  const objUrl = URL.createObjectURL(plainBlob);

  if (objectUrlCache.size >= MAX_CACHE_ENTRIES) {
    const firstKey = objectUrlCache.keys().next().value;
    if (firstKey) {
      const oldUrl = objectUrlCache.get(firstKey);
      if (oldUrl) URL.revokeObjectURL(oldUrl);
      objectUrlCache.delete(firstKey);
    }
  }
  objectUrlCache.set(cacheKey, objUrl);
  return objUrl;
}

/**
 * Revoke all cached decrypted blob: URLs for a specific room (or all rooms if omitted).
 */
export function clearDecryptedMediaCache(roomName?: string): void {
  cacheEpoch += 1;
  if (!roomName) {
    for (const url of objectUrlCache.values()) {
      URL.revokeObjectURL(url);
    }
    objectUrlCache.clear();
    return;
  }
  const prefix = `${roomName}\u0000`;
  for (const [k, url] of objectUrlCache.entries()) {
    if (k.startsWith(prefix)) {
      URL.revokeObjectURL(url);
      objectUrlCache.delete(k);
    }
  }
}
