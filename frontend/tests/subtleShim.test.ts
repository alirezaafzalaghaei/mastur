import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { createSubtlePolyfill, installSubtlePolyfill } from '../src/core/subtleShim.ts';

const native = globalThis.crypto.subtle;
const shim = createSubtlePolyfill();
const enc = new TextEncoder();

function hex(bytes: ArrayBuffer | ArrayBufferView): string {
  const view = bytes instanceof ArrayBuffer
    ? new Uint8Array(bytes)
    : new Uint8Array(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  return Array.from(view, (b) => b.toString(16).padStart(2, '0')).join('');
}

function bytes(length: number, seed: number): Uint8Array {
  const out = new Uint8Array(length);
  for (let i = 0; i < length; i++) out[i] = (seed + i * 37) & 0xff;
  return out;
}

describe('subtleShim', () => {
  it('matches native SHA-256 digest', async () => {
    const data = enc.encode('mastur http fallback');
    const expected = await native.digest('SHA-256', data);
    const actual = await shim.digest('SHA-256', data);
    assert.equal(hex(actual), hex(expected));
  });

  it('matches native PBKDF2 deriveBits', async () => {
    const password = enc.encode('123456');
    const salt = enc.encode('salt-value');
    const nativeBase = await native.importKey('raw', password, 'PBKDF2', false, ['deriveBits']);
    const shimBase = await shim.importKey('raw', password, 'PBKDF2', false, ['deriveBits']);
    const params = { name: 'PBKDF2', salt, iterations: 1000, hash: 'SHA-256' };
    const expected = await native.deriveBits(params, nativeBase, 256);
    const actual = await shim.deriveBits(params, shimBase, 256);
    assert.equal(hex(actual), hex(expected));
  });

  it('matches native HMAC-SHA256 sign and exports raw keys', async () => {
    const raw = bytes(32, 3);
    const data = enc.encode('hello hmac');
    const nativeKey = await native.importKey('raw', raw, { name: 'HMAC', hash: 'SHA-256' }, false, ['sign', 'verify']);
    const shimKey = await shim.importKey('raw', raw, { name: 'HMAC', hash: 'SHA-256' }, false, ['sign', 'verify']);
    const expected = await native.sign('HMAC', nativeKey, data);
    const actual = await shim.sign('HMAC', shimKey, data);
    assert.equal(hex(actual), hex(expected));
    assert.equal(await shim.verify('HMAC', shimKey, actual, data), true);

    const exportable = await shim.importKey('raw', raw, { name: 'AES-CBC' }, true, ['encrypt', 'decrypt']);
    assert.equal(hex(await shim.exportKey('raw', exportable)), hex(raw));
  });

  it('AES-CBC ciphertext is interchangeable with native WebCrypto', async () => {
    const raw = bytes(32, 7);
    const iv = bytes(16, 11);
    const plain = enc.encode('secret message that spans more than one block');
    const nativeKey = await native.importKey('raw', raw, { name: 'AES-CBC' }, true, ['encrypt', 'decrypt']);
    const shimKey = await shim.importKey('raw', raw, { name: 'AES-CBC' }, true, ['encrypt', 'decrypt']);

    const shimCt = await shim.encrypt({ name: 'AES-CBC', iv }, shimKey, plain);
    const nativePlain = await native.decrypt({ name: 'AES-CBC', iv }, nativeKey, shimCt);
    assert.equal(new TextDecoder().decode(nativePlain), new TextDecoder().decode(plain));

    const nativeCt = await native.encrypt({ name: 'AES-CBC', iv }, nativeKey, plain);
    assert.equal(hex(shimCt), hex(nativeCt));
    const shimPlain = await shim.decrypt({ name: 'AES-CBC', iv }, shimKey, nativeCt);
    assert.equal(new TextDecoder().decode(shimPlain), new TextDecoder().decode(plain));
  });

  it('AES-GCM ciphertext is interchangeable with native WebCrypto and rejects tampering', async () => {
    const raw = bytes(32, 19);
    const iv = bytes(12, 23);
    const plain = bytes(100, 29);
    const nativeKey = await native.importKey('raw', raw, { name: 'AES-GCM' }, false, ['encrypt', 'decrypt']);
    const shimKey = await shim.importKey('raw', raw, { name: 'AES-GCM' }, false, ['encrypt', 'decrypt']);

    const shimCt = new Uint8Array(await shim.encrypt({ name: 'AES-GCM', iv }, shimKey, plain));
    const nativePlain = new Uint8Array(await native.decrypt({ name: 'AES-GCM', iv }, nativeKey, shimCt));
    assert.equal(hex(nativePlain), hex(plain));

    const nativeCt = new Uint8Array(await native.encrypt({ name: 'AES-GCM', iv }, nativeKey, plain));
    assert.equal(hex(shimCt), hex(nativeCt));
    const shimPlain = new Uint8Array(await shim.decrypt({ name: 'AES-GCM', iv }, shimKey, nativeCt));
    assert.equal(hex(shimPlain), hex(plain));

    const tampered = shimCt.slice();
    tampered[0] ^= 0xff;
    await assert.rejects(shim.decrypt({ name: 'AES-GCM', iv }, shimKey, tampered));
  });

  it('AES-GCM additionalData matches native WebCrypto', async () => {
    const raw = bytes(32, 31);
    const iv = bytes(12, 37);
    const aad = enc.encode('header metadata');
    const plain = enc.encode('authenticated payload');
    const nativeKey = await native.importKey('raw', raw, { name: 'AES-GCM' }, false, ['encrypt', 'decrypt']);
    const shimKey = await shim.importKey('raw', raw, { name: 'AES-GCM' }, false, ['encrypt', 'decrypt']);

    const nativeCt = await native.encrypt({ name: 'AES-GCM', iv, additionalData: aad }, nativeKey, plain);
    const shimCt = await shim.encrypt({ name: 'AES-GCM', iv, additionalData: aad }, shimKey, plain);
    assert.equal(hex(shimCt), hex(nativeCt));
    const decrypted = await shim.decrypt({ name: 'AES-GCM', iv, additionalData: aad }, shimKey, nativeCt);
    assert.equal(new TextDecoder().decode(decrypted), 'authenticated payload');
    await assert.rejects(
      shim.decrypt({ name: 'AES-GCM', iv, additionalData: enc.encode('wrong') }, shimKey, nativeCt)
    );
  });

  it('rejects unsupported hash algorithms and AES-GCM tag lengths', async () => {
    const raw = bytes(32, 47);
    const iv = bytes(12, 53);
    const aesKey = await shim.importKey('raw', raw, { name: 'AES-GCM' }, false, ['encrypt']);
    await assert.rejects(
      shim.importKey('raw', enc.encode('pw'), { name: 'PBKDF2', hash: 'SHA-512' }, false, ['deriveBits']),
      { name: 'NotSupportedError' }
    );
    await assert.rejects(
      shim.importKey('raw', raw, { name: 'HMAC', hash: 'SHA-512' }, false, ['sign']),
      { name: 'NotSupportedError' }
    );
    await assert.rejects(
      shim.encrypt({ name: 'AES-GCM', iv, tagLength: 96 }, aesKey, enc.encode('x')),
      { name: 'NotSupportedError' }
    );
  });

  it('AES-CBC matches native for all block-boundary lengths', async () => {
    const raw = bytes(32, 5);
    const iv = bytes(16, 13);
    const nativeKey = await native.importKey('raw', raw, { name: 'AES-CBC' }, true, ['encrypt', 'decrypt']);
    const shimKey = await shim.importKey('raw', raw, { name: 'AES-CBC' }, true, ['encrypt', 'decrypt']);
    for (const len of [0, 1, 15, 16, 17, 31, 32, 33, 64]) {
      const plain = bytes(len, len + 3);
      const nativeCt = await native.encrypt({ name: 'AES-CBC', iv }, nativeKey, plain);
      const shimCt = await shim.encrypt({ name: 'AES-CBC', iv }, shimKey, plain);
      assert.equal(hex(shimCt), hex(nativeCt), `ciphertext mismatch at length ${len}`);
      const shimPlain = new Uint8Array(await shim.decrypt({ name: 'AES-CBC', iv }, shimKey, nativeCt));
      assert.equal(hex(shimPlain), hex(plain), `decrypt mismatch at length ${len}`);
    }
  });

  it('enforces key usages like WebCrypto', async () => {
    const raw = bytes(32, 41);
    const iv = bytes(12, 43);
    const decryptOnly = await shim.importKey('raw', raw, { name: 'AES-GCM' }, false, ['decrypt']);
    await assert.rejects(shim.encrypt({ name: 'AES-GCM', iv }, decryptOnly, bytes(4, 1)));
    const pbkdfKey = await shim.importKey('raw', enc.encode('pin'), 'PBKDF2', false, ['deriveBits']);
    await assert.rejects(shim.importKey('raw', raw, 'AES-CBC', false, ['encrypt']).then((key) =>
      shim.decrypt({ name: 'AES-CBC', iv: bytes(16, 1) }, key, bytes(16, 2))
    ));
    assert.ok(pbkdfKey);
  });

  it('keys are non-plain objects and survive proxy wrapping', async () => {
    const raw = bytes(32, 61);
    const iv = bytes(16, 67);
    const key = await shim.importKey('raw', raw, { name: 'AES-CBC' }, true, ['encrypt', 'decrypt']);
    assert.notEqual(Object.getPrototypeOf(key), Object.prototype);
    const wrapped = new Proxy(key, {});
    assert.equal(hex(await shim.exportKey('raw', wrapped)), hex(raw));
    const ct = await shim.encrypt({ name: 'AES-CBC', iv }, wrapped, enc.encode('proxied key'));
    const pt = await shim.decrypt({ name: 'AES-CBC', iv }, wrapped, ct);
    assert.equal(new TextDecoder().decode(pt), 'proxied key');
  });

  it('installs onto a crypto-like object whose subtle getter returns undefined', async () => {
    const proto = {
      get subtle(): undefined {
        return undefined;
      },
    };
    const fake = Object.create(proto) as Crypto;
    assert.equal(installSubtlePolyfill(fake), true);
    assert.equal(typeof fake.subtle.digest, 'function');
    const digest = await fake.subtle.digest('SHA-256', enc.encode('x'));
    assert.equal(digest.byteLength, 32);
  });
});
