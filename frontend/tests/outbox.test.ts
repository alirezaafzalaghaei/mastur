import { describe, it } from 'node:test';
import assert from 'node:assert/strict';

import { ApiError } from '../src/core/api.ts';
import { OutboxQueue } from '../src/core/outbox.ts';
import type { OutboxItem } from '../src/core/types.ts';

function makeItem(clientId: string, createdAt: number): OutboxItem {
  return {
    clientId,
    room: 'room',
    sender: 'alice',
    deviceId: 'device',
    token: 'token',
    encrypted: 'ciphertext',
    payload: { type: 'text', text: clientId },
    createdAt,
    attempts: 0,
  };
}

describe('OutboxQueue.flush', () => {
  it('sends queued items in createdAt order regardless of enqueue order', async () => {
    const queue = new OutboxQueue();
    await queue.init(null);
    await queue.enqueue(makeItem('second', 200));
    await queue.enqueue(makeItem('first', 100));

    const sent: string[] = [];
    await queue.flush(async (item) => {
      sent.push(item.clientId);
    });
    assert.deepEqual(sent, ['first', 'second']);
  });

  it('drops permanently rejected messages from the queue', async () => {
    const queue = new OutboxQueue();
    await queue.init(null);
    await queue.enqueue(makeItem('bad', 100));

    let calls = 0;
    await queue.flush(async () => {
      calls += 1;
      throw new ApiError('Invalid payload', 400, 'MESSAGE_TOO_LONG');
    });
    assert.equal(calls, 1);

    await queue.flush(async () => {
      calls += 1;
    });
    assert.equal(calls, 1);
  });

  it('keeps transient network failures queued for a later retry', async () => {
    const queue = new OutboxQueue();
    await queue.init(null);
    await queue.enqueue(makeItem('retry', 100));

    let calls = 0;
    await queue.flush(async () => {
      calls += 1;
      throw new ApiError('Network error', 0, 'NETWORK');
    });
    await queue.flush(async () => {
      calls += 1;
    });
    assert.equal(calls, 2);
  });

  it('stops the batch on a network-level failure but keeps items queued', async () => {
    const queue = new OutboxQueue();
    await queue.init(null);
    await queue.enqueue(makeItem('one', 100));
    await queue.enqueue(makeItem('two', 200));

    const seen: string[] = [];
    await queue.flush(async (item) => {
      seen.push(item.clientId);
      throw new ApiError('Network error', 0, 'NETWORK');
    });
    assert.deepEqual(seen, ['one']);
  });
});
