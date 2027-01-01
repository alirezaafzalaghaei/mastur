import { describe, it, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import { ApiError, apiRequest, fetchPowChallenge } from '../src/core/api.ts';

const originalFetch = globalThis.fetch;

afterEach(() => {
  globalThis.fetch = originalFetch;
});

describe('apiRequest', () => {
  it('sends GET requests with query parameters and no body', async () => {
    let seenUrl = '';
    let seenInit: RequestInit | undefined;

    globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
      seenUrl = String(input);
      seenInit = init;
      return new Response(JSON.stringify({ ok: true }), { status: 200 });
    }) as typeof fetch;

    const data = await apiRequest<{ ok: boolean }>('pow_challenge', { foo: 'bar', skip: undefined }, { method: 'GET' });
    assert.deepEqual(data, { ok: true });
    assert.equal(seenUrl, 'api.php?action=pow_challenge&foo=bar');
    assert.equal(seenInit?.method, 'GET');
    assert.equal(seenInit?.body, undefined);
    assert.equal(seenInit?.headers, undefined);
  });

  it('fetchPowChallenge issues a valid GET request without a body', async () => {
    let seenUrl = '';
    let seenInit: RequestInit | undefined;

    globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
      seenUrl = String(input);
      seenInit = init;
      return new Response(JSON.stringify({ challenge: 'abc', bits: 12, ts: 1, sig: 'xyz' }), { status: 200 });
    }) as typeof fetch;

    const challenge = await fetchPowChallenge();
    assert.equal(challenge.challenge, 'abc');
    assert.equal(seenUrl, 'api.php?action=pow_challenge');
    assert.equal(seenInit?.method, 'GET');
    assert.equal(seenInit?.body, undefined);
  });

  it('sends POST requests with form-urlencoded body', async () => {
    let seenUrl = '';
    let seenInit: RequestInit | undefined;

    globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
      seenUrl = String(input);
      seenInit = init;
      return new Response(JSON.stringify({ ok: true }), { status: 200 });
    }) as typeof fetch;

    await apiRequest('join_room', { room: 'demo', skip: null });
    assert.equal(seenUrl, 'api.php?action=join_room');
    assert.equal(seenInit?.method, 'POST');
    assert.equal(seenInit?.body, 'action=join_room&room=demo');
    assert.deepEqual(seenInit?.headers, {
      'Content-Type': 'application/x-www-form-urlencoded;charset=UTF-8',
    });
  });

  it('rejects FormData with GET method', async () => {
    const fd = new FormData();
    await assert.rejects(
      () => apiRequest('upload', fd, { method: 'GET' }),
      { name: 'ApiError', code: 'INVALID_REQUEST' }
    );
  });

  it('captures Retry-After seconds on 429 ApiError', async () => {
    globalThis.fetch = (async () =>
      new Response(JSON.stringify({ error: 'slow down', code: 'RATE_LIMITED' }), {
        status: 429,
        headers: { 'Retry-After': '2' },
      })) as typeof fetch;
    await assert.rejects(
      () => apiRequest('send', {}),
      (err: unknown) => {
        assert.ok(err instanceof ApiError);
        assert.equal(err.status, 429);
        assert.equal(err.retryAfterMs, 2000);
        return true;
      }
    );
  });
});
