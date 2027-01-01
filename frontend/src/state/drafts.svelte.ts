import type { DraftItem, ReplyRef } from '../core/types';
import { loadAllDrafts, saveDraft } from '../core/db';
import { cleanString, normalizeReplyRef } from '../core/payload';
import { ownGet, ownSet } from '../core/utils';

const MAX_DRAFT_TEXT_CHARS = 32768;

let drafts = $state<Record<string, DraftItem>>({});
const timers = new Map<string, ReturnType<typeof setTimeout>>();
const pendingItems = new Map<string, DraftItem>();
let storageKey: CryptoKey | null = null;
let resetToken = 0;
let pendingLockFlush: Promise<void> = Promise.resolve();

function sanitizeDraft(raw: DraftItem): DraftItem | null {
  if (!raw || typeof raw !== 'object') return null;
  const record = raw as unknown as Record<string, unknown>;
  const room = cleanString(record.room, 256) ?? '';
  if (!room) return null;
  const text = cleanString(record.text, MAX_DRAFT_TEXT_CHARS) ?? '';
  const replyTo = normalizeReplyRef(record.replyTo) ?? null;
  if (!text.trim() && !replyTo) return null;
  const updatedAt =
    typeof record.updatedAt === 'number' && Number.isFinite(record.updatedAt)
      ? record.updatedAt
      : 0;
  return { room, text, replyTo, updatedAt };
}

function cancelTimers(): void {
  for (const timer of timers.values()) clearTimeout(timer);
  timers.clear();
  pendingItems.clear();
}

export const draftsStore = {
  get(room: string): DraftItem | null {
    return ownGet(drafts, room) ?? null;
  },
  async init(key: CryptoKey | null): Promise<void> {
    await pendingLockFlush;
    cancelTimers();
    storageKey = key;
    if (!key) {
      drafts = {};
      return;
    }
    const token = resetToken;
    let rows: DraftItem[] = [];
    try {
      rows = await loadAllDrafts(key);
    } catch {
      rows = [];
    }
    if (token !== resetToken || storageKey !== key) return;
    const map: Record<string, DraftItem> = {};
    for (const row of rows) {
      const item = sanitizeDraft(row);
      if (item) ownSet(map, item.room, item);
    }
    drafts = map;
  },
  set(room: string, text: string, replyTo: ReplyRef | null = null): void {
    if (!room) return;
    const item: DraftItem = { room, text, replyTo, updatedAt: Date.now() };
    if (!text.trim() && !replyTo) {
      const next = { ...drafts };
      delete next[room];
      drafts = next;
    } else {
      drafts = { ...drafts, [room]: item };
    }
    const existing = timers.get(room);
    if (existing) clearTimeout(existing);
    const token = resetToken;
    const key = storageKey;
    const timer = setTimeout(() => {
      timers.delete(room);
      pendingItems.delete(room);
      if (token !== resetToken || storageKey !== key) return;
      void saveDraft(item, key, () => token === resetToken && storageKey === key).catch(() => {
        // Local draft persistence is best effort.
      });
    }, 300);
    timers.set(room, timer);
    pendingItems.set(room, item);
  },
  clear(room: string): void {
    if (!room) return;
    const existing = timers.get(room);
    if (existing) {
      clearTimeout(existing);
      timers.delete(room);
    }
    pendingItems.delete(room);
    const next = { ...drafts };
    delete next[room];
    drafts = next;
    const token = resetToken;
    const key = storageKey;
    void saveDraft(
      { room, text: '', replyTo: null, updatedAt: Date.now() },
      key,
      () => token === resetToken && storageKey === key && key !== null
    ).catch(() => {
      // Local draft persistence is best effort.
    });
  },
  /**
   * Persist pending debounced edits with the key captured before lock(), then
   * drop plaintext drafts from memory.
   */
  async lock(key: CryptoKey | null): Promise<void> {
    const activeKey = key ?? storageKey;
    const snapshot = new Map<string, DraftItem>();
    for (const item of Object.values(drafts)) snapshot.set(item.room, item);
    for (const [room, item] of pendingItems) snapshot.set(room, item);
    cancelTimers();
    drafts = {};
    storageKey = null;
    const token = resetToken;
    pendingLockFlush = Promise.allSettled(
      Array.from(snapshot.values(), (item) =>
        saveDraft(item, activeKey, () => token === resetToken)
      )
    ).then(() => {
      // Lock flush is complete.
    });
    await pendingLockFlush;
  },
  reset(): void {
    cancelTimers();
    resetToken += 1;
    drafts = {};
    storageKey = null;
  },
};
