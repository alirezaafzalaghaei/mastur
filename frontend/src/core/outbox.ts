import type { OutboxItem } from './types';
import { ApiError } from './api.ts';
import { deleteOutboxItem, loadOutbox, saveOutboxItem } from './db.ts';
import { translate } from '../i18n/translate.ts';

const SEND_SPACING_MS = 1100;
const RATE_LIMIT_RETRY_MS = 1500;
const MAX_RATE_LIMIT_RETRIES = 3;
const MAX_RETRY_AFTER_MS = 60000;

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

/**
 * Network errors, timeouts, rate limits, and 5xx responses are retried later.
 * Other 4xx rejections are permanent for the queued payload; they are removed
 * from the outbox after the attempt so they cannot retry forever.
 */
function isRetryableSendError(err: unknown): boolean {
  if (!(err instanceof ApiError)) return true;
  if (err.status === 0 || err.status === 408 || err.status === 429) return true;
  return err.status >= 500;
}

export class OutboxQueue {
  private items: OutboxItem[] = [];
  private flushing = false;
  private key: CryptoKey | null = null;
  private generation = 0;

  async init(key: CryptoKey | null): Promise<OutboxItem[]> {
    this.key = key;
    this.generation += 1;
    if (!key) {
      this.items = [];
      return [];
    }
    try {
      this.items = await loadOutbox(key);
    } catch {
      this.items = [];
    }
    this.items.sort((a, b) => a.createdAt - b.createdAt);
    return this.items;
  }

  clear(): void {
    this.items = [];
    this.key = null;
    this.generation += 1;
  }

  async enqueue(item: OutboxItem): Promise<void> {
    this.items = [...this.items.filter((i) => i.clientId !== item.clientId), item];
    this.items.sort((a, b) => a.createdAt - b.createdAt);
    const key = this.key;
    if (!key) return;
    const gen = this.generation;
    try {
      await saveOutboxItem(item, key, () => this.generation === gen);
    } catch {
      // Keep the item in memory when local persistence is unavailable.
    }
  }

  async remove(clientId: string): Promise<void> {
    this.items = this.items.filter((i) => i.clientId !== clientId);
    try {
      await deleteOutboxItem(clientId);
    } catch {
      // Keep the in-memory queue consistent even if persistence fails.
    }
  }

  async removeRoom(room: string): Promise<void> {
    const removed = this.items.filter((i) => i.room === room);
    if (removed.length === 0) return;
    this.items = this.items.filter((i) => i.room !== room);
    await Promise.allSettled(removed.map((i) => deleteOutboxItem(i.clientId)));
  }

  async flush(
    sender: (item: OutboxItem) => Promise<void>,
    isActive?: () => boolean
  ): Promise<void> {
    if (this.flushing || this.items.length === 0) return;
    if (typeof navigator !== 'undefined' && navigator.onLine === false) return;
    this.flushing = true;
    try {
      const snapshot = [...this.items].sort((a, b) => a.createdAt - b.createdAt);
      for (let i = 0; i < snapshot.length; i++) {
        if (isActive && !isActive()) break;
        const item = snapshot[i];
        if (!this.items.some((queued) => queued.clientId === item.clientId)) continue;

        let sent = false;
        let lastErr: unknown;
        let rateLimited = false;

        for (let retry = 0; retry <= MAX_RATE_LIMIT_RETRIES; retry++) {
          if (isActive && !isActive()) break;
          try {
            await sender(item);
            if (isActive && !isActive()) {
              sent = true;
              break;
            }
            await this.remove(item.clientId);
            sent = true;
            break;
          } catch (err) {
            lastErr = err;
            if (err instanceof ApiError && err.status === 429) {
              rateLimited = true;
              if (retry < MAX_RATE_LIMIT_RETRIES) {
                const waitMs = err.retryAfterMs ?? RATE_LIMIT_RETRY_MS * (retry + 1);
                await sleep(Math.min(MAX_RETRY_AFTER_MS, Math.max(250, waitMs)));
                continue;
              }
            }
            break;
          }
        }

        if (sent) {
          if (isActive && !isActive()) break;
        } else {
          if (isActive && !isActive()) break;
          if (!rateLimited && !isRetryableSendError(lastErr)) {
            // Permanent rejection: remove from outbox but keep the failed bubble
            // available for manual retry. Other queued messages continue.
            await this.remove(item.clientId);
          } else {
            item.attempts += 1;
            item.lastError = lastErr instanceof Error ? lastErr.message : translate('errors.sendFailed');
            const key = this.key;
            if (key) {
              const gen = this.generation;
              try {
                await saveOutboxItem(item, key, () => this.generation === gen);
              } catch {
                // Keep the failed item in memory when persistence is unavailable.
              }
            }
          }
          // Rate-limit pacing or a network-level outage stops this batch; other
          // per-item failures move on to the next queued message.
          const networkDown = lastErr instanceof ApiError && lastErr.status === 0;
          if (rateLimited || networkDown) break;
        }

        if (i < snapshot.length - 1) {
          await sleep(SEND_SPACING_MS);
        }
      }
    } finally {
      this.flushing = false;
    }
  }
}
