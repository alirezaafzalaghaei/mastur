import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { leadingZeroBits, solvePow } from '../src/core/pow.ts';

describe('pow', () => {
  it('counts leading zero bits accurately', () => {
    assert.equal(leadingZeroBits(new Uint8Array([0x00, 0x00, 0x0f, 0xff])), 20);
    assert.equal(leadingZeroBits(new Uint8Array([0x80, 0x00])), 0);
    assert.equal(leadingZeroBits(new Uint8Array([0x01])), 7);
  });

  it('returns nonce whose SHA-256 hash meets required leading zero bits', async () => {
    const challenge = '0123456789abcdef0123456789abcdef';
    const bits = 8;
    const nonce = await solvePow(challenge, bits);
    const data = new TextEncoder().encode(`${challenge}:${nonce}`);
    const digest = new Uint8Array(await crypto.subtle.digest('SHA-256', data));
    assert.ok(leadingZeroBits(digest) >= bits);
  });

  it('returns immediately when bits is 0', async () => {
    assert.equal(await solvePow('abc', 0), '0');
  });
});
