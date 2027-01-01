/**
 * Pure-JS fallback for `crypto.subtle`.
 *
 * Browsers only expose SubtleCrypto in secure contexts (HTTPS or localhost).
 * When the app is served over plain HTTP, every WebCrypto call used by the
 * app (SHA-256, PBKDF2, HMAC, AES-CBC, AES-GCM, raw key export) would fail.
 *
 * This module implements the small subset of the SubtleCrypto API the app
 * uses on top of audited pure-JS primitives (@noble/hashes, @noble/ciphers)
 * and installs it as `crypto.subtle` when the native one is missing, so no
 * caller has to change. Output formats are byte-identical to WebCrypto
 * (PKCS#7-padded AES-CBC, ciphertext||tag AES-GCM, raw key bytes), so data
 * written on HTTP still decrypts on HTTPS and vice versa.
 */
import { cbc, gcm } from '@noble/ciphers/aes.js';
import { hmac } from '@noble/hashes/hmac.js';
import { pbkdf2 } from '@noble/hashes/pbkdf2.js';
import { sha256 } from '@noble/hashes/sha2.js';

type BinaryData = BufferSource | ArrayBuffer | ArrayBufferView;

interface SubtleAlgorithm {
  name?: string;
  hash?: string | { name?: string };
  iv?: BinaryData;
  salt?: BinaryData;
  iterations?: number;
  additionalData?: BinaryData;
  tagLength?: number;
}

type AlgorithmInput = string | SubtleAlgorithm;

interface KeyRecord {
  bytes: Uint8Array;
  algorithm: string;
  extractable: boolean;
  usages: string[];
}

const keyStore = new WeakMap<object, KeyRecord>();
const KEY_RECORD = Symbol('mastur.subtle.keyRecord');

/**
 * Shape a key as a class instance rather than a plain object literal.
 * Deep-proxy reactive state (e.g. Svelte's $state) only wraps plain objects;
 * native CryptoKey instances are passed through untouched, so the fallback's
 * keys must behave the same way or their identity is lost in the WeakMap.
 */
class ShimCryptoKey {
  readonly type = 'secret';
  readonly extractable: boolean;
  readonly algorithm: { name: string; hash?: { name: string } };
  readonly usages: string[];

  constructor(record: KeyRecord) {
    this.extractable = record.extractable;
    this.algorithm =
      record.algorithm === 'HMAC' || record.algorithm === 'PBKDF2'
        ? { name: record.algorithm, hash: { name: 'SHA-256' } }
        : { name: record.algorithm };
    this.usages = [...record.usages];
    Object.defineProperty(this, KEY_RECORD, {
      value: record,
      enumerable: false,
      configurable: false,
      writable: false,
    });
  }
}

function algorithmName(algorithm: AlgorithmInput): string {
  if (typeof algorithm === 'string') return algorithm.toUpperCase();
  return String(algorithm?.name ?? '').toUpperCase();
}

function hashName(hash: SubtleAlgorithm['hash']): string {
  if (typeof hash === 'string') return hash.toUpperCase();
  return String(hash?.name ?? 'SHA-256').toUpperCase();
}

function requireSha256Hash(hash: SubtleAlgorithm['hash']): string {
  const name = hashName(hash);
  if (name === 'SHA-256' || name === 'SHA256') return 'SHA-256';
  throw notSupported(`Unsupported hash algorithm: ${name || '(empty)'}`);
}

function requireGcmTagLength(tagLength: number | undefined): void {
  if (tagLength !== undefined && tagLength !== 128) {
    throw notSupported('AES-GCM tagLength other than 128 is not supported');
  }
}

function toBytes(data: BinaryData): Uint8Array {
  if (data instanceof Uint8Array) return data;
  if (ArrayBuffer.isView(data)) {
    return new Uint8Array(data.buffer, data.byteOffset, data.byteLength);
  }
  if (data instanceof ArrayBuffer) return new Uint8Array(data);
  throw new TypeError('Unsupported data type');
}

function toArrayBuffer(bytes: Uint8Array): ArrayBuffer {
  const copy = bytes.slice();
  return copy.buffer as ArrayBuffer;
}

function domError(message: string, name = 'OperationError'): Error {
  if (typeof DOMException === 'function') return new DOMException(message, name);
  const err = new Error(message);
  err.name = name;
  return err;
}

function notSupported(message: string): Error {
  return domError(message, 'NotSupportedError');
}

function requireAlgorithmName(algorithm: AlgorithmInput, expected: string): string {
  const name = algorithmName(algorithm);
  if (name !== expected) {
    throw notSupported(`Unsupported algorithm: ${name || '(empty)'}`);
  }
  return name;
}

function getKeyRecord(key: CryptoKey): KeyRecord {
  const target = key as unknown as object;
  const record = keyStore.get(target) ?? (key as unknown as Record<symbol, KeyRecord | undefined>)[KEY_RECORD];
  if (!record) throw new TypeError('Invalid key');
  return record;
}

function requireKeyAlgorithm(record: KeyRecord, expected: string): void {
  if (record.algorithm !== expected) {
    throw domError(`Key algorithm ${record.algorithm} does not match ${expected}`, 'InvalidAccessError');
  }
}

function requireUsage(record: KeyRecord, usage: string): void {
  if (!record.usages.includes(usage)) {
    throw domError(`Key cannot be used for ${usage}`, 'InvalidAccessError');
  }
}

function requireIv(iv: BinaryData | undefined, exactLength?: number): Uint8Array {
  if (!iv) throw domError('Missing IV');
  const bytes = toBytes(iv);
  if (exactLength !== undefined && bytes.length !== exactLength) {
    throw domError(`IV must be ${exactLength} bytes`);
  }
  if (bytes.length < 8) throw domError('IV is too short');
  return bytes;
}

function constantTimeEqual(a: Uint8Array, b: Uint8Array): boolean {
  if (a.length !== b.length) return false;
  let diff = 0;
  for (let i = 0; i < a.length; i++) diff |= a[i] ^ b[i];
  return diff === 0;
}

function createSubtlePolyfill(): SubtleCrypto {
  const subtle = {
    async digest(algorithm: AlgorithmInput, data: BinaryData): Promise<ArrayBuffer> {
      requireAlgorithmName(algorithm, 'SHA-256');
      return toArrayBuffer(sha256(toBytes(data)));
    },

    async importKey(
      format: string,
      keyData: BinaryData,
      algorithm: AlgorithmInput,
      extractable: boolean,
      keyUsages: readonly string[]
    ): Promise<CryptoKey> {
      if (format !== 'raw') throw notSupported(`Unsupported key format: ${format}`);
      const name = algorithmName(algorithm);
      if (!['AES-CBC', 'AES-GCM', 'HMAC', 'PBKDF2'].includes(name)) {
        throw notSupported(`Unsupported key algorithm: ${name || '(empty)'}`);
      }
      const bytes = toBytes(keyData).slice();
      if ((name === 'AES-CBC' || name === 'AES-GCM') && ![16, 24, 32].includes(bytes.length)) {
        throw domError('AES key must be 16, 24, or 32 bytes', 'DataError');
      }
      if (name === 'HMAC' || name === 'PBKDF2') {
        requireSha256Hash(typeof algorithm === 'string' ? undefined : algorithm?.hash);
      }
      const key = new ShimCryptoKey({
        bytes,
        algorithm: name,
        extractable: Boolean(extractable),
        usages: [...keyUsages],
      });
      keyStore.set(key, (key as unknown as Record<symbol, KeyRecord>)[KEY_RECORD]);
      return key as unknown as CryptoKey;
    },

    async exportKey(format: string, key: CryptoKey): Promise<ArrayBuffer> {
      if (format !== 'raw') throw notSupported(`Unsupported key format: ${format}`);
      const record = getKeyRecord(key);
      if (!record.extractable) throw domError('Key is not extractable', 'InvalidAccessError');
      return toArrayBuffer(record.bytes);
    },

    async deriveBits(
      algorithm: SubtleAlgorithm | AlgorithmInput,
      baseKey: CryptoKey,
      length: number | null | undefined
    ): Promise<ArrayBuffer> {
      const algo = typeof algorithm === 'string' ? { name: algorithm } : algorithm;
      requireAlgorithmName(algo, 'PBKDF2');
      if (algo.hash !== undefined) requireSha256Hash(algo.hash);
      const record = getKeyRecord(baseKey);
      requireKeyAlgorithm(record, 'PBKDF2');
      requireUsage(record, 'deriveBits');
      const iterations = Number(algo.iterations);
      if (!Number.isInteger(iterations) || iterations <= 0) {
        throw domError('PBKDF2 iterations must be a positive integer');
      }
      if (!algo.salt) throw domError('Missing PBKDF2 salt');
      const bits = length ?? 256;
      if (!Number.isInteger(bits) || bits <= 0 || bits % 8 !== 0) {
        throw domError('PBKDF2 length must be a positive multiple of 8');
      }
      const derived = pbkdf2(sha256, record.bytes, toBytes(algo.salt), {
        c: iterations,
        dkLen: bits / 8,
      });
      return toArrayBuffer(derived);
    },

    async encrypt(
      algorithm: SubtleAlgorithm | AlgorithmInput,
      key: CryptoKey,
      data: BinaryData
    ): Promise<ArrayBuffer> {
      const algo = typeof algorithm === 'string' ? { name: algorithm } : algorithm;
      const name = algorithmName(algo);
      const record = getKeyRecord(key);
      requireKeyAlgorithm(record, name);
      requireUsage(record, 'encrypt');
      const plain = toBytes(data).slice();
      if (name === 'AES-CBC') {
        const iv = requireIv(algo.iv, 16);
        return toArrayBuffer(cbc(record.bytes, iv).encrypt(plain));
      }
      if (name === 'AES-GCM') {
        requireGcmTagLength(algo.tagLength);
        const iv = requireIv(algo.iv);
        const aad = algo.additionalData ? toBytes(algo.additionalData) : undefined;
        return toArrayBuffer(gcm(record.bytes, iv, aad).encrypt(plain));
      }
      throw notSupported(`Unsupported algorithm: ${name || '(empty)'}`);
    },

    async decrypt(
      algorithm: SubtleAlgorithm | AlgorithmInput,
      key: CryptoKey,
      data: BinaryData
    ): Promise<ArrayBuffer> {
      const algo = typeof algorithm === 'string' ? { name: algorithm } : algorithm;
      const name = algorithmName(algo);
      const record = getKeyRecord(key);
      requireKeyAlgorithm(record, name);
      requireUsage(record, 'decrypt');
      const ciphertext = toBytes(data).slice();
      try {
        if (name === 'AES-CBC') {
          const iv = requireIv(algo.iv, 16);
          return toArrayBuffer(cbc(record.bytes, iv).decrypt(ciphertext));
        }
        if (name === 'AES-GCM') {
          requireGcmTagLength(algo.tagLength);
          const iv = requireIv(algo.iv);
          const aad = algo.additionalData ? toBytes(algo.additionalData) : undefined;
          return toArrayBuffer(gcm(record.bytes, iv, aad).decrypt(ciphertext));
        }
      } catch (err) {
        if ((err as { name?: string } | null)?.name === 'NotSupportedError') throw err;
        throw domError('Decryption failed');
      }
      throw notSupported(`Unsupported algorithm: ${name || '(empty)'}`);
    },

    async sign(
      algorithm: AlgorithmInput,
      key: CryptoKey,
      data: BinaryData
    ): Promise<ArrayBuffer> {
      requireAlgorithmName(algorithm, 'HMAC');
      const record = getKeyRecord(key);
      requireKeyAlgorithm(record, 'HMAC');
      requireUsage(record, 'sign');
      return toArrayBuffer(hmac(sha256, record.bytes, toBytes(data)));
    },

    async verify(
      algorithm: AlgorithmInput,
      key: CryptoKey,
      signature: BinaryData,
      data: BinaryData
    ): Promise<boolean> {
      requireAlgorithmName(algorithm, 'HMAC');
      const record = getKeyRecord(key);
      requireKeyAlgorithm(record, 'HMAC');
      requireUsage(record, 'verify');
      const expected = hmac(sha256, record.bytes, toBytes(data));
      return constantTimeEqual(expected, toBytes(signature));
    },
  };
  return subtle as unknown as SubtleCrypto;
}

function globalCrypto(): Crypto | undefined {
  const g = globalThis as { crypto?: Crypto };
  return g.crypto;
}

function hasNativeSubtle(target: Crypto): boolean {
  try {
    return Boolean(target.subtle && typeof target.subtle.digest === 'function');
  } catch {
    return false;
  }
}

export function installSubtlePolyfill(target: Crypto | undefined = globalCrypto()): boolean {
  if (!target || hasNativeSubtle(target)) return false;
  const polyfill = createSubtlePolyfill();
  try {
    Object.defineProperty(target, 'subtle', {
      value: polyfill,
      configurable: true,
      writable: true,
    });
  } catch {
    // Fall through to the other installation strategies below.
  }
  if (hasNativeSubtle(target)) return true;
  try {
    const proto = Object.getPrototypeOf(target);
    if (proto) {
      Object.defineProperty(proto, 'subtle', {
        value: polyfill,
        configurable: true,
        writable: true,
      });
    }
  } catch {
    // Assignment can still work on engines that expose a plain data property.
  }
  if (hasNativeSubtle(target)) return true;
  try {
    (target as { subtle?: SubtleCrypto }).subtle = polyfill;
  } catch {
    // Nothing more we can do in this environment.
  }
  return hasNativeSubtle(target);
}

export { createSubtlePolyfill };

installSubtlePolyfill();
