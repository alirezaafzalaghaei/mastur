import { describe, it } from 'node:test';
import assert from 'node:assert/strict';

import {
  normalizeMessagePayload,
  normalizeReplyRef,
  parsePayload,
} from '../src/core/payload.ts';

const VALID_UPLOAD = `uploads/${'a'.repeat(32)}.bin`;

describe('payload normalization and validation', () => {
  it('parsePayload rejects non-object or malformed JSON', () => {
    assert.throws(() => parsePayload('not json'));
    assert.throws(() => parsePayload('[]'));
    assert.throws(() => parsePayload('null'));
    assert.throws(() => parsePayload('"text"'));
    assert.throws(() => parsePayload('123'));
    assert.throws(() => parsePayload(''));
  });

  it('normalizes text payloads with wrong field types instead of crashing', () => {
    const payload = parsePayload(
      JSON.stringify({
        type: 'text',
        text: 123,
        caption: { bad: true },
        fileName: ['x'],
        mimeType: 42,
        width: '1; background:url(https://evil.example/x)',
        replyTo: 'not-an-object',
      })
    );
    assert.deepEqual(payload, { type: 'text', text: '' });
  });

  it('rejects unknown or missing type', () => {
    assert.throws(() => normalizeMessagePayload({ type: 'script', text: 'hello' }));
    assert.throws(() => normalizeMessagePayload({ text: 'hello' }));
  });

  it('rejects media payloads with missing or untrusted fileUrl', () => {
    assert.throws(() =>
      normalizeMessagePayload({
        type: 'image',
        fileUrl: 'https://evil.example/pixel.jpg',
        caption: 'caption text',
      })
    );
    assert.throws(() =>
      normalizeMessagePayload({
        type: 'file',
        fileUrl: '../config.php',
        fileName: 'x.bin',
        caption: 'fallback',
      })
    );
    assert.throws(() =>
      normalizeMessagePayload({
        type: 'image',
        fileUrl: `uploads/${'A'.repeat(32)}.bin`,
        caption: 'uppercase hex rejected',
      })
    );
  });

  it('normalizes valid image/file payloads and clamps dimensions', () => {
    const payload = normalizeMessagePayload({
      type: 'file',
      fileUrl: VALID_UPLOAD,
      fileName: 'photo.PNG',
      fileSize: 1234.7,
      mimeType: 'VIDEO/MP4',
      duration: -1,
      width: 999999,
      height: 500.4,
      caption: 'cap',
      replyTo: {
        id: 7,
        clientId: 'abcdef0123456789',
        sender: 'bob',
        text: 'reply text',
      },
    });
    assert.deepEqual(payload, {
      type: 'file',
      fileUrl: VALID_UPLOAD,
      caption: 'cap',
      fileName: 'photo.PNG',
      fileSize: 1235,
      mimeType: 'video/mp4',
      width: 16384,
      height: 500,
      replyTo: {
        id: 7,
        clientId: 'abcdef0123456789',
        sender: 'bob',
        text: 'reply text',
      },
    });
  });

  it('drops invalid dimensions and MIME types', () => {
    const payload = normalizeMessagePayload({
      type: 'image',
      fileUrl: VALID_UPLOAD,
      width: 0,
      height: -20,
      mimeType: 'image/webp\r\nX-Injected: 1',
    });
    assert.equal(payload.width, undefined);
    assert.equal(payload.height, undefined);
    assert.equal(payload.mimeType, undefined);
  });

  it('sanitizes audio waveform samples and caps the list', () => {
    const waveform = Array.from({ length: 300 }, (_, i) => i);
    waveform.splice(0, 3, -5, 250, Number.NaN);
    const payload = normalizeMessagePayload({
      type: 'audio',
      fileUrl: VALID_UPLOAD,
      mimeType: 'audio/webm',
      fileName: 'voice.webm',
      duration: 12.5,
      waveform: waveform as unknown[],
    });
    assert.equal(payload.type, 'audio');
    assert.equal(payload.waveform?.length, 128);
    assert.deepEqual(payload.waveform?.slice(0, 4), [0, 100, 3, 4]);
    assert.equal(payload.duration, 12.5);
  });

  it('normalizes reply references independently', () => {
    assert.deepEqual(
      normalizeReplyRef({ id: 10, sender: 'alice', text: 'hi', clientId: 'bad id!' }),
      { id: 10, sender: 'alice', text: 'hi' }
    );
    assert.equal(normalizeReplyRef({ id: 0, sender: '', text: '' }), undefined);
    assert.equal(normalizeReplyRef(null), undefined);
    assert.equal(normalizeReplyRef(['x']), undefined);
  });

  it('strips control characters and bounds oversized strings', () => {
    const longText = 'a'.repeat(9000);
    const payload = normalizeMessagePayload({
      type: 'text',
      text: `hello\u0000world${longText}`,
    });
    assert.ok(payload.text?.startsWith('helloworld'));
    assert.ok((payload.text?.length ?? 0) <= 8192);
  });
});
