import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { proxy } from 'svelte/internal/client';
import { createSubtlePolyfill } from '../src/core/subtleShim.ts';
import {
  clearCryptoCaches,
  decrypt,
  decryptRoomMessage,
  deriveProfileMek,
  encrypt,
  encryptRoomMessage,
  getRoomKey,
  roomIdHash,
} from '../src/core/crypto.ts';
import { decryptBlob, deriveMediaKey, encryptBlob } from '../src/core/media.ts';
import { leadingZeroBits, solvePow } from '../src/core/pow.ts';

describe('app crypto flows with only the shim', () => {
  it('envelopes encrypted natively decrypt under the shim and vice versa', async () => {
    const nativeSubtle = globalThis.crypto.subtle;
    clearCryptoCaches();
    const nativeMek = await deriveProfileMek('1234', 'cross-salt');
    const nativeEnvelope = await encrypt(JSON.stringify({ name: 'native' }), nativeMek);

    const shim = createSubtlePolyfill();
    Object.defineProperty(globalThis.crypto, 'subtle', {
      value: shim,
      configurable: true,
      writable: true,
    });
    try {
      clearCryptoCaches();
      const shimMek = await deriveProfileMek('1234', 'cross-salt');
      assert.equal(await decrypt(nativeEnvelope, shimMek), JSON.stringify({ name: 'native' }));
      const shimEnvelope = await encrypt(JSON.stringify({ name: 'shim' }), shimMek);

      Object.defineProperty(globalThis.crypto, 'subtle', {
        value: nativeSubtle,
        configurable: true,
        writable: true,
      });
      clearCryptoCaches();
      const restoredMek = await deriveProfileMek('1234', 'cross-salt');
      assert.equal(await decrypt(shimEnvelope, restoredMek), JSON.stringify({ name: 'shim' }));
    } finally {
      Reflect.deleteProperty(globalThis.crypto, 'subtle');
      clearCryptoCaches();
    }
  });

  it('reactive state wrapping keeps shim keys usable', async () => {
    const shim = createSubtlePolyfill();
    Object.defineProperty(globalThis.crypto, 'subtle', {
      value: shim,
      configurable: true,
      writable: true,
    });
    try {
      clearCryptoCaches();
      const mek = await deriveProfileMek('1234', 'state-salt');
      const reactiveMek = proxy(mek);
      const json = JSON.stringify([{ name: 'room', password: 'pass' }]);
      const envelope = await encrypt(json, reactiveMek);
      assert.equal(await decrypt(envelope, reactiveMek), json);
    } finally {
      Reflect.deleteProperty(globalThis.crypto, 'subtle');
      clearCryptoCaches();
    }
  });

  it('profile, room, media, and PoW flows work without native crypto.subtle', async () => {
    const shim = createSubtlePolyfill();
    Object.defineProperty(globalThis.crypto, 'subtle', {
      value: shim,
      configurable: true,
      writable: true,
    });
    try {
      clearCryptoCaches();

      const mek = await deriveProfileMek('1234', 'salt-1234');
      const profileJson = JSON.stringify({ name: 'یوزر', emoji: '🦊', createdAt: 1 });
      const profileEnvelope = await encrypt(profileJson, mek);
      assert.equal(await decrypt(profileEnvelope, mek), profileJson);

      assert.equal((await roomIdHash('room-name')).length, 64);

      const encMessage = await encryptRoomMessage('room-name', 'pass', 'سلام دنیا 🚀');
      assert.equal(await decryptRoomMessage('room-name', 'pass', encMessage), 'سلام دنیا 🚀');

      const roomKey = await getRoomKey('room-name', 'pass');
      const mediaKey = await deriveMediaKey(roomKey);
      const plainBytes = new Uint8Array([1, 2, 3, 4, 5, 6, 7]);
      const encBlob = await encryptBlob(new Blob([plainBytes]), mediaKey);
      const encBuf = await encBlob.arrayBuffer();
      const decBlob = await decryptBlob(encBuf, mediaKey, 'application/octet-stream');
      assert.deepEqual(new Uint8Array(await decBlob.arrayBuffer()), plainBytes);

      const tampered = new Uint8Array(encBuf.slice(0));
      tampered[0] ^= 0xff;
      await assert.rejects(decryptBlob(tampered.buffer, mediaKey, 'application/octet-stream'));

      const nonce = await solvePow('challenge-1', 6);
      const digest = new Uint8Array(
        await shim.digest('SHA-256', new TextEncoder().encode(`challenge-1:${nonce}`))
      );
      assert.ok(leadingZeroBits(digest) >= 6);
    } finally {
      Reflect.deleteProperty(globalThis.crypto, 'subtle');
    }
  });
});
