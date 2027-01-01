import type { KdfParams } from './types';
import { translate } from '../i18n/translate.ts';

export const KDF_CURRENT: KdfParams = { iterations: 100000, hasher: 'SHA256' };
export const ROOM_KDF_ITERATIONS = 50000;

const enc = new TextEncoder();
const dec = new TextDecoder();

const roomKeyCache = new Map<string, CryptoKey>();
const roomAuthCache = new Map<string, string>();

export function clearCryptoCaches(): void {
  roomKeyCache.clear();
  roomAuthCache.clear();
}

function bytesToHex(bytes: Uint8Array): string {
  let out = '';
  for (let i = 0; i < bytes.length; i++) {
    out += bytes[i].toString(16).padStart(2, '0');
  }
  return out;
}

function bytesToBase64(bytes: Uint8Array): string {
  let bin = '';
  const chunkSize = 0x8000;
  for (let i = 0; i < bytes.length; i += chunkSize) {
    bin += String.fromCharCode(...bytes.subarray(i, i + chunkSize));
  }
  return btoa(bin);
}

function base64ToBytes(b64: string): Uint8Array {
  const bin = atob(b64);
  const bytes = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) {
    bytes[i] = bin.charCodeAt(i);
  }
  return bytes;
}

function concatBytes(...parts: Uint8Array[]): Uint8Array {
  let total = 0;
  for (const p of parts) total += p.length;
  const out = new Uint8Array(total);
  let offset = 0;
  for (const p of parts) {
    out.set(p, offset);
    offset += p.length;
  }
  return out;
}

function constantTimeEqual(a: Uint8Array, b: Uint8Array): boolean {
  if (a.length !== b.length) return false;
  let diff = 0;
  for (let i = 0; i < a.length; i++) {
    diff |= a[i] ^ b[i];
  }
  return diff === 0;
}

async function sha256Bytes(data: Uint8Array): Promise<Uint8Array> {
  const buf = await crypto.subtle.digest('SHA-256', data as BufferSource);
  return new Uint8Array(buf);
}

export async function sha256Hex(text: string): Promise<string> {
  return bytesToHex(await sha256Bytes(enc.encode(text)));
}

export async function roomIdHash(roomName: string): Promise<string> {
  return sha256Hex(roomName.trim());
}

async function pbkdf2Bits(
  password: string,
  salt: Uint8Array,
  iterations: number,
  bitLength = 256
): Promise<Uint8Array> {
  const baseKey = await crypto.subtle.importKey(
    'raw',
    enc.encode(password),
    'PBKDF2',
    false,
    ['deriveBits']
  );
  const bits = await crypto.subtle.deriveBits(
    {
      name: 'PBKDF2',
      salt: salt as BufferSource,
      iterations,
      hash: 'SHA-256',
    },
    baseKey,
    bitLength
  );
  return new Uint8Array(bits);
}

async function deriveMacKey(rawEncKey: Uint8Array): Promise<CryptoKey> {
  const macKeyBytes = await sha256Bytes(concatBytes(rawEncKey, enc.encode('mastur-mac')));
  return crypto.subtle.importKey(
    'raw',
    macKeyBytes as BufferSource,
    { name: 'HMAC', hash: 'SHA-256' },
    false,
    ['sign', 'verify']
  );
}

async function importAesKey(rawEncKey: Uint8Array): Promise<CryptoKey> {
  return crypto.subtle.importKey(
    'raw',
    rawEncKey as BufferSource,
    { name: 'AES-CBC' },
    true,
    ['encrypt', 'decrypt']
  );
}

export async function deriveRoomKeyBytes(roomName: string, password: string): Promise<Uint8Array> {
  const saltHex = await sha256Hex(`mastur-room-key:${roomName}`);
  return pbkdf2Bits(password, enc.encode(saltHex), ROOM_KDF_ITERATIONS, 256);
}

export async function getRoomKey(roomName: string, password: string): Promise<CryptoKey> {
  const cacheKey = `${roomName}\u0000${password}`;
  const cached = roomKeyCache.get(cacheKey);
  if (cached) return cached;
  const raw = await deriveRoomKeyBytes(roomName, password);
  const key = await importAesKey(raw);
  roomKeyCache.set(cacheKey, key);
  return key;
}

export async function deriveRoomAuth(roomName: string, password: string): Promise<string> {
  const cacheKey = `${roomName}\u0000${password}`;
  const cached = roomAuthCache.get(cacheKey);
  if (cached) return cached;
  const saltHex = await sha256Hex(`mastur-room-auth:${roomName}`);
  const bits = await pbkdf2Bits(password, enc.encode(saltHex), ROOM_KDF_ITERATIONS, 256);
  const hex = bytesToHex(bits);
  roomAuthCache.set(cacheKey, hex);
  return hex;
}

export async function deriveProfileMek(
  passphrase: string,
  saltString: string,
  kdf: KdfParams = KDF_CURRENT
): Promise<CryptoKey> {
  const salt = enc.encode(saltString);
  const raw = await pbkdf2Bits(passphrase, salt, kdf.iterations, 256);
  return importAesKey(raw);
}

export async function exportKeyBytes(key: CryptoKey): Promise<Uint8Array> {
  return new Uint8Array(await crypto.subtle.exportKey('raw', key));
}

export async function createLocalKey(): Promise<{ key: CryptoKey; raw: string }> {
  const raw = crypto.getRandomValues(new Uint8Array(32));
  const key = await importAesKey(new Uint8Array(raw));
  return { key, raw: bytesToBase64(raw) };
}

export async function importLocalKey(rawB64: string): Promise<CryptoKey> {
  return importAesKey(base64ToBytes(rawB64));
}

export async function exportLocalKeyB64(key: CryptoKey): Promise<string> {
  return bytesToBase64(await exportKeyBytes(key));
}

export async function encrypt(plaintext: string, encKey: CryptoKey): Promise<string> {
  const iv = crypto.getRandomValues(new Uint8Array(16));
  const rawKey = await exportKeyBytes(encKey);
  const macKey = await deriveMacKey(rawKey);
  const ctBuf = await crypto.subtle.encrypt(
    { name: 'AES-CBC', iv },
    encKey,
    enc.encode(plaintext)
  );
  const ciphertext = new Uint8Array(ctBuf);
  const ivAndCt = concatBytes(iv, ciphertext);
  const macBuf = await crypto.subtle.sign('HMAC', macKey, ivAndCt as BufferSource);
  const mac = new Uint8Array(macBuf);
  return bytesToBase64(concatBytes(ivAndCt, mac));
}

export async function decrypt(envelope: string, encKey: CryptoKey): Promise<string> {
  if (!envelope) {
    throw new Error(translate('errors.cryptoUnsupported'));
  }
  const combined = base64ToBytes(envelope);
  if (combined.length < 16 + 16 + 32) {
    throw new Error(translate('errors.cryptoCorrupted'));
  }
  const iv = combined.subarray(0, 16);
  const mac = combined.subarray(combined.length - 32);
  const ciphertext = combined.subarray(16, combined.length - 32);
  const ivAndCt = combined.subarray(0, combined.length - 32);

  const rawKey = await exportKeyBytes(encKey);
  const macKey = await deriveMacKey(rawKey);
  const expectedMacBuf = await crypto.subtle.sign('HMAC', macKey, ivAndCt as BufferSource);
  const expectedMac = new Uint8Array(expectedMacBuf);

  if (!constantTimeEqual(mac, expectedMac)) {
    throw new Error(translate('errors.cryptoMac'));
  }

  const ptBuf = await crypto.subtle.decrypt(
    { name: 'AES-CBC', iv: iv as BufferSource },
    encKey,
    ciphertext as BufferSource
  );
  return dec.decode(ptBuf);
}

export async function encryptRoomMessage(
  roomName: string,
  password: string,
  plaintext: string
): Promise<string> {
  const key = await getRoomKey(roomName, password);
  return encrypt(plaintext, key);
}

export async function decryptRoomMessage(
  roomName: string,
  password: string,
  envelope: string
): Promise<string> {
  const key = await getRoomKey(roomName, password);
  return decrypt(envelope, key);
}

export function randomId(byteLen = 12): string {
  const bytes = new Uint8Array(byteLen);
  crypto.getRandomValues(bytes);
  return bytesToHex(bytes);
}
