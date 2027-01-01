import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import {
  adaptiveDelayMs,
  pollDelayMs,
  resolvePollingConfig,
  onPollingActivity,
  notifyPollingActivity,
  DEFAULT_DYNAMIC_BASE_MS,
  IDLE_MAX_MS,
  HIDDEN_MULTIPLIER,
} from '../src/core/polling.ts';

describe('resolvePollingConfig', () => {
  it('resolves the dynamic option to adaptive 3s base', () => {
    assert.deepEqual(resolvePollingConfig('dynamic'), {
      intervalMs: DEFAULT_DYNAMIC_BASE_MS,
      adaptive: true,
    });
    assert.equal(DEFAULT_DYNAMIC_BASE_MS, 3000);
  });

  it('resolves numeric options to fixed intervals', () => {
    assert.deepEqual(resolvePollingConfig(5000), { intervalMs: 5000, adaptive: false });
  });
});

describe('adaptive polling delays', () => {
  it('follows Fibonacci multiples of the base interval', () => {
    const seq = [0, 1, 2, 3, 4, 5, 6, 7].map((level) => adaptiveDelayMs(3000, level));
    assert.deepEqual(seq, [3000, 3000, 6000, 9000, 15000, 24000, 30000, 30000]);
  });

  it('caps at the idle maximum for a faster base interval', () => {
    const seq = [0, 1, 2, 3, 4, 5, 6, 7, 8].map((level) => adaptiveDelayMs(2000, level));
    assert.deepEqual(seq, [2000, 2000, 4000, 6000, 10000, 16000, 26000, 30000, 30000]);
  });

  it('stays fixed when the base is already at or above the idle cap', () => {
    for (const level of [0, 1, 5, 10, 100]) {
      assert.equal(adaptiveDelayMs(60000, level), 60000);
    }
  });

  it('does not overflow for a high idle level', () => {
    assert.equal(adaptiveDelayMs(3000, 1000), IDLE_MAX_MS);
  });
});

describe('pollDelayMs', () => {
  it('multiplies the final delay by 3 when hidden', () => {
    assert.equal(
      pollDelayMs({ baseMs: 3000, idleLevel: 0, hidden: true }),
      3000 * HIDDEN_MULTIPLIER
    );
    assert.equal(
      pollDelayMs({ baseMs: 3000, idleLevel: 6, hidden: true }),
      IDLE_MAX_MS * HIDDEN_MULTIPLIER
    );
  });

  it('applies exponential error backoff no faster than the current idle delay', () => {
    assert.equal(pollDelayMs({ baseMs: 3000, idleLevel: 0, consecutiveErrors: 1 }), 6000);
    assert.equal(pollDelayMs({ baseMs: 3000, idleLevel: 0, consecutiveErrors: 10 }), 30000);
    assert.equal(pollDelayMs({ baseMs: 3000, idleLevel: 5, consecutiveErrors: 1 }), 24000);
  });

  it('combines hidden multiplier with error backoff', () => {
    assert.equal(
      pollDelayMs({ baseMs: 2000, idleLevel: 0, consecutiveErrors: 2, hidden: true }),
      24000
    );
  });
});

describe('polling activity listeners', () => {
  it('notifies subscribers and unsubscribes cleanly', () => {
    let calls = 0;
    const unsubscribe = onPollingActivity(() => {
      calls += 1;
    });
    notifyPollingActivity();
    assert.equal(calls, 1);
    unsubscribe();
    notifyPollingActivity();
    assert.equal(calls, 1);
  });
});
