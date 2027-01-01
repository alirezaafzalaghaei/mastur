import type { ChatMessage, DraftItem, OutboxItem } from './types';
import { STORAGE_DB_NAME } from './storage.ts';
import { decrypt, encrypt, roomIdHash } from './crypto.ts';
import {
  cleanString,
  normalizeMessagePayload,
  normalizeReplyRef,
} from './payload.ts';
import { translate } from '../i18n/translate.ts';

const DB_NAME = STORAGE_DB_NAME;

const STORES = {
  messages: 'messages',
  drafts: 'drafts',
  outbox: 'outbox',
} as const;

const MAX_DRAFT_TEXT_CHARS = 32768;
const MAX_ROOM_CHARS = 256;
const MAX_SENDER_CHARS = 64;
const MAX_TOKEN_CHARS = 512;
const MAX_CIPHER_CHARS = 8192;
const ID_PATTERN = /^[A-Za-z0-9_-]{1,64}$/;

let dbPromise: Promise<IDBDatabase> | null = null;

function createStores(db: IDBDatabase): void {
  const msgStore = db.createObjectStore(STORES.messages, { keyPath: 'key' });
  msgStore.createIndex('by_room', 'room', { unique: false });
  db.createObjectStore(STORES.drafts, { keyPath: 'room' });
  db.createObjectStore(STORES.outbox, { keyPath: 'clientId' });
}

function openDb(): Promise<IDBDatabase> {
  if (dbPromise) return dbPromise;
  if (typeof indexedDB === 'undefined') {
    return Promise.reject(new Error(translate('errors.indexedDbUnavailable')));
  }
  dbPromise = new Promise((resolve, reject) => {
    let settled = false;
    const fail = (err: unknown) => {
      if (settled) return;
      settled = true;
      reject(err instanceof Error ? err : new Error(translate('errors.dbOpenFailed')));
    };
    let req: IDBOpenDBRequest;
    try {
      req = indexedDB.open(DB_NAME);
    } catch (err) {
      fail(err);
      return;
    }
    req.onupgradeneeded = () => createStores(req.result);
    req.onsuccess = () => {
      if (settled) {
        req.result.close();
        return;
      }
      settled = true;
      resolve(req.result);
    };
    req.onerror = () => fail(req.error ?? new Error(translate('errors.dbOpenFailed')));
    req.onblocked = () => fail(new Error(translate('errors.dbBlocked')));
  });
  dbPromise.catch(() => {
    dbPromise = null;
  });
  return dbPromise;
}

export async function ensureLocalDbReady(): Promise<void> {
  await openDb();
}

function isActiveCheck(isActive?: () => boolean): boolean {
  return !isActive || isActive();
}

interface StoredMessage {
  key: string;
  room: string;
  blob: string;
}

interface StoredDraft {
  room: string;
  blob: string;
}

interface StoredOutbox {
  clientId: string;
  blob: string;
}

function messageKey(roomHash: string, msg: ChatMessage): string {
  return msg.id > 0
    ? `${roomHash}#${msg.id}`
    : `${roomHash}#c:${msg.clientId ?? msg.ts}`;
}

export async function saveRoomMessages(
  room: string,
  messages: ChatMessage[],
  key: CryptoKey,
  isActive?: () => boolean
): Promise<void> {
  if (!messages.length) return;
  const roomHash = await roomIdHash(room);
  const records: StoredMessage[] = [];
  for (const msg of messages) {
    if (msg.decryptError) continue;
    if (!isActiveCheck(isActive)) return;
    const safeMessage: ChatMessage = {
      ...msg,
      room,
      payload: normalizeMessagePayload(msg.payload),
    };
    const blob = await encrypt(JSON.stringify(safeMessage), key);
    records.push({ key: messageKey(roomHash, msg), room: roomHash, blob });
  }
  if (!records.length || !isActiveCheck(isActive)) return;
  const db = await openDb();
  if (!isActiveCheck(isActive)) return;
  return new Promise((resolve, reject) => {
    const tx = db.transaction(STORES.messages, 'readwrite');
    const store = tx.objectStore(STORES.messages);
    for (const record of records) store.put(record);
    tx.oncomplete = () => resolve();
    tx.onerror = () => reject(tx.error);
    tx.onabort = () => reject(tx.error ?? new Error(translate('errors.dbTxAborted')));
  });
}

function decodeStoredMessage(room: string, parsed: unknown): ChatMessage | null {
  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return null;
  const raw = parsed as Record<string, unknown>;
  const id =
    typeof raw.id === 'number' && Number.isFinite(raw.id) && raw.id > 0
      ? Math.floor(raw.id)
      : 0;
  const clientIdRaw = cleanString(raw.clientId, MAX_SENDER_CHARS);
  const clientId = clientIdRaw && ID_PATTERN.test(clientIdRaw) ? clientIdRaw : undefined;
  if (id === 0 && !clientId) return null;
  const encrypted = cleanString(raw.encrypted, MAX_CIPHER_CHARS) ?? '';
  if (!encrypted) return null;
  const sender = cleanString(raw.sender, MAX_SENDER_CHARS) ?? translate('preview.unknownSender');
  const deviceId = cleanString(raw.deviceId, MAX_SENDER_CHARS) || undefined;
  const createdAt =
    typeof raw.createdAt === 'string' && raw.createdAt ? raw.createdAt : new Date(0).toISOString();
  const parsedTs = Date.parse(createdAt);
  const ts =
    typeof raw.ts === 'number' && Number.isFinite(raw.ts)
      ? raw.ts
      : Number.isFinite(parsedTs)
        ? parsedTs
        : 0;
  const status =
    raw.status === 'pending' || raw.status === 'failed' || raw.status === 'sent'
      ? raw.status
      : 'sent';
  return {
    id,
    ...(clientId ? { clientId } : {}),
    room,
    sender,
    ...(deviceId ? { deviceId } : {}),
    ...(raw.own === true ? { own: true } : {}),
    encrypted,
    payload: normalizeMessagePayload(raw.payload),
    createdAt,
    ts,
    status,
  };
}

export async function loadRoomMessages(
  room: string,
  key: CryptoKey
): Promise<ChatMessage[]> {
  const roomHash = await roomIdHash(room);
  const db = await openDb();
  const rows = await new Promise<StoredMessage[]>((resolve, reject) => {
    const tx = db.transaction(STORES.messages, 'readonly');
    const idx = tx.objectStore(STORES.messages).index('by_room');
    const req = idx.getAll(roomHash);
    req.onsuccess = () => resolve(Array.isArray(req.result) ? (req.result as StoredMessage[]) : []);
    req.onerror = () => reject(req.error);
  });
  const messages: ChatMessage[] = [];
  for (const row of rows) {
    if (!row || typeof row !== 'object' || typeof row.blob !== 'string') continue;
    try {
      const json = await decrypt(row.blob, key);
      const msg = decodeStoredMessage(room, JSON.parse(json) as unknown);
      if (msg) messages.push(msg);
    } catch {
      // Unreadable/corrupt cache rows are ignored.
    }
  }
  messages.sort((a, b) => (a.id && b.id ? a.id - b.id : a.ts - b.ts));
  return messages;
}

export async function deleteRoomMessages(room: string): Promise<void> {
  const roomHash = await roomIdHash(room);
  const db = await openDb();
  return new Promise((resolve, reject) => {
    const tx = db.transaction(STORES.messages, 'readwrite');
    const store = tx.objectStore(STORES.messages);
    const idx = store.index('by_room');
    const req = idx.openCursor(roomHash);
    req.onsuccess = () => {
      const cursor = req.result;
      if (cursor) {
        cursor.delete();
        cursor.continue();
      }
    };
    tx.oncomplete = () => resolve();
    tx.onerror = () => reject(tx.error);
  });
}

export async function deleteRoomMessagesByIds(room: string, ids: number[]): Promise<void> {
  if (ids.length === 0) return;
  const roomHash = await roomIdHash(room);
  const db = await openDb();
  return new Promise((resolve, reject) => {
    const tx = db.transaction(STORES.messages, 'readwrite');
    const store = tx.objectStore(STORES.messages);
    for (const id of ids) {
      store.delete(`${roomHash}#${id}`);
    }
    tx.oncomplete = () => resolve();
    tx.onerror = () => reject(tx.error);
  });
}

export async function saveDraft(
  draft: DraftItem,
  key: CryptoKey | null,
  isActive?: () => boolean
): Promise<void> {
  const roomHash = await roomIdHash(draft.room);
  const empty = !draft.text.trim() && !draft.replyTo;
  if (empty) {
    if (!isActiveCheck(isActive)) return;
    const db = await openDb();
    if (!isActiveCheck(isActive)) return;
    return new Promise((resolve, reject) => {
      const tx = db.transaction(STORES.drafts, 'readwrite');
      tx.objectStore(STORES.drafts).delete(roomHash);
      tx.oncomplete = () => resolve();
      tx.onerror = () => reject(tx.error);
      tx.onabort = () => reject(tx.error ?? new Error(translate('errors.dbTxAborted')));
    });
  }
  if (!key) return;
  if (!isActiveCheck(isActive)) return;
  const blob = await encrypt(JSON.stringify(draft), key);
  if (!isActiveCheck(isActive)) return;
  const db = await openDb();
  if (!isActiveCheck(isActive)) return;
  return new Promise((resolve, reject) => {
    const tx = db.transaction(STORES.drafts, 'readwrite');
    tx.objectStore(STORES.drafts).put({ room: roomHash, blob } satisfies StoredDraft);
    tx.oncomplete = () => resolve();
    tx.onerror = () => reject(tx.error);
  });
}

function decodeStoredDraft(parsed: unknown): DraftItem | null {
  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return null;
  const raw = parsed as Record<string, unknown>;
  const room = cleanString(raw.room, MAX_ROOM_CHARS) ?? '';
  if (!room) return null;
  const text = cleanString(raw.text, MAX_DRAFT_TEXT_CHARS) ?? '';
  const replyTo = normalizeReplyRef(raw.replyTo) ?? null;
  if (!text.trim() && !replyTo) return null;
  const updatedAt =
    typeof raw.updatedAt === 'number' && Number.isFinite(raw.updatedAt) ? raw.updatedAt : 0;
  return { room, text, replyTo, updatedAt };
}

export async function loadAllDrafts(key: CryptoKey): Promise<DraftItem[]> {
  const db = await openDb();
  const rows = await new Promise<StoredDraft[]>((resolve, reject) => {
    const tx = db.transaction(STORES.drafts, 'readonly');
    const req = tx.objectStore(STORES.drafts).getAll();
    req.onsuccess = () => resolve(Array.isArray(req.result) ? (req.result as StoredDraft[]) : []);
    req.onerror = () => reject(req.error);
  });
  const drafts: DraftItem[] = [];
  for (const row of rows) {
    if (!row || typeof row !== 'object' || typeof row.blob !== 'string') continue;
    try {
      const json = await decrypt(row.blob, key);
      const draft = decodeStoredDraft(JSON.parse(json) as unknown);
      if (draft) drafts.push(draft);
    } catch {
      // Unreadable/corrupt draft rows are ignored.
    }
  }
  return drafts;
}

export async function saveOutboxItem(
  item: OutboxItem,
  key: CryptoKey,
  isActive?: () => boolean
): Promise<void> {
  if (!isActiveCheck(isActive)) return;
  const blob = await encrypt(JSON.stringify(item), key);
  if (!isActiveCheck(isActive)) return;
  const db = await openDb();
  if (!isActiveCheck(isActive)) return;
  return new Promise((resolve, reject) => {
    const tx = db.transaction(STORES.outbox, 'readwrite');
    tx.objectStore(STORES.outbox).put({ clientId: item.clientId, blob } satisfies StoredOutbox);
    tx.oncomplete = () => resolve();
    tx.onerror = () => reject(tx.error);
  });
}

export async function deleteOutboxItem(clientId: string): Promise<void> {
  const db = await openDb();
  return new Promise((resolve, reject) => {
    const tx = db.transaction(STORES.outbox, 'readwrite');
    tx.objectStore(STORES.outbox).delete(clientId);
    tx.oncomplete = () => resolve();
    tx.onerror = () => reject(tx.error);
  });
}

function decodeStoredOutbox(parsed: unknown): OutboxItem | null {
  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return null;
  const raw = parsed as Record<string, unknown>;
  const clientId = cleanString(raw.clientId, MAX_SENDER_CHARS) ?? '';
  if (!clientId || !ID_PATTERN.test(clientId)) return null;
  const room = cleanString(raw.room, MAX_ROOM_CHARS) ?? '';
  if (!room) return null;
  const encrypted = cleanString(raw.encrypted, MAX_CIPHER_CHARS) ?? '';
  if (!encrypted) return null;
  const token = cleanString(raw.token, MAX_TOKEN_CHARS) ?? '';
  const sender = cleanString(raw.sender, MAX_SENDER_CHARS) ?? translate('preview.unknownSender');
  const deviceId = cleanString(raw.deviceId, MAX_SENDER_CHARS) ?? '';
  const createdAt =
    typeof raw.createdAt === 'number' && Number.isFinite(raw.createdAt) && raw.createdAt > 0
      ? raw.createdAt
      : 0;
  const attempts =
    typeof raw.attempts === 'number' &&
    Number.isFinite(raw.attempts) &&
    raw.attempts >= 0
      ? Math.floor(raw.attempts)
      : 0;
  const lastError = cleanString(raw.lastError, 512);
  return {
    clientId,
    room,
    sender,
    deviceId,
    token,
    encrypted,
    payload: normalizeMessagePayload(raw.payload),
    createdAt,
    attempts,
    ...(lastError ? { lastError } : {}),
  };
}

export async function loadOutbox(key: CryptoKey): Promise<OutboxItem[]> {
  const db = await openDb();
  const rows = await new Promise<StoredOutbox[]>((resolve, reject) => {
    const tx = db.transaction(STORES.outbox, 'readonly');
    const req = tx.objectStore(STORES.outbox).getAll();
    req.onsuccess = () => resolve(Array.isArray(req.result) ? (req.result as StoredOutbox[]) : []);
    req.onerror = () => reject(req.error);
  });
  const items: OutboxItem[] = [];
  for (const row of rows) {
    if (!row || typeof row !== 'object' || typeof row.blob !== 'string') continue;
    try {
      const json = await decrypt(row.blob, key);
      const item = decodeStoredOutbox(JSON.parse(json) as unknown);
      if (item) items.push(item);
    } catch {
      // Unreadable/corrupt outbox rows are ignored.
    }
  }
  items.sort((a, b) => a.createdAt - b.createdAt);
  return items;
}

export async function clearCachedMessages(): Promise<void> {
  const db = await openDb();
  return new Promise((resolve, reject) => {
    const tx = db.transaction(STORES.messages, 'readwrite');
    tx.objectStore(STORES.messages).clear();
    tx.oncomplete = () => resolve();
    tx.onerror = () => reject(tx.error);
  });
}

export async function clearAllDb(): Promise<void> {
  const db = await openDb();
  return new Promise((resolve, reject) => {
    const tx = db.transaction(
      [STORES.messages, STORES.drafts, STORES.outbox],
      'readwrite'
    );
    tx.objectStore(STORES.messages).clear();
    tx.objectStore(STORES.drafts).clear();
    tx.objectStore(STORES.outbox).clear();
    tx.oncomplete = () => resolve();
    tx.onerror = () => reject(tx.error);
    tx.onabort = () => reject(tx.error ?? new Error(translate('errors.dbTxAborted')));
  });
}
