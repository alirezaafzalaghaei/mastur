import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { getRoomKey } from '../src/core/crypto.ts';
import { deriveMediaKey, encryptBlob, decryptBlob } from '../src/core/media.ts';

describe('media encryption', () => {
  it('round-trips encrypted blobs with AES-256-GCM', async () => {
    const roomKey = await getRoomKey('test-room', 'strong-pass-123');
    const mediaKey = await deriveMediaKey(roomKey);

    const original = new Uint8Array([1, 2, 3, 4, 5, 200, 255, 0, 42]);
    const plainBlob = new Blob([original], { type: 'image/webp' });
    const encryptedBlob = await encryptBlob(plainBlob, mediaKey);

    assert.equal(encryptedBlob.type, 'application/octet-stream');
    assert.equal(encryptedBlob.size, original.byteLength + 12 + 16);

    const encBuf = await encryptedBlob.arrayBuffer();
    const decryptedBlob = await decryptBlob(encBuf, mediaKey, 'image/webp');
    assert.equal(decryptedBlob.type, 'image/webp');

    const decBytes = new Uint8Array(await decryptedBlob.arrayBuffer());
    assert.deepEqual(decBytes, original);
  });

  it('rejects decryption with the wrong key', async () => {
    const roomKey = await getRoomKey('test-room', 'strong-pass-123');
    const mediaKey = await deriveMediaKey(roomKey);
    const encBuf = await (await encryptBlob(new Blob([new Uint8Array([1, 2, 3])]), mediaKey)).arrayBuffer();

    const wrongRoomKey = await getRoomKey('test-room', 'wrong-pass-456');
    const wrongMediaKey = await deriveMediaKey(wrongRoomKey);
    await assert.rejects(() => decryptBlob(encBuf, wrongMediaKey, 'image/webp'));
  });

  it('rejects corrupted or truncated buffers', async () => {
    const roomKey = await getRoomKey('test-room', 'strong-pass-123');
    const mediaKey = await deriveMediaKey(roomKey);
    await assert.rejects(() => decryptBlob(new ArrayBuffer(10), mediaKey, 'image/webp'));
  });
});
