import type { ChatMessage, MessagePayload, OutboxItem, ReplyRef } from '../core/types';
import { ApiError, apiRequest } from '../core/api';
import { notifyPollingActivity, type PollResult } from '../core/polling';
import { decrypt, encrypt, decryptRoomMessage, encryptRoomMessage, randomId, roomIdHash } from '../core/crypto';
import {
  getConfig,
  maxPlaintextBytesForStoredLimit,
  utf8ByteLength,
} from '../core/config';
import { parseServerDate } from '../core/dateFormat';
import { normalizeMessagePayload, parsePayload } from '../core/payload';
import { cacheSenderEmojis } from '../core/colors';
import {
  clearCachedMessages,
  deleteRoomMessagesByIds,
  loadRoomMessages,
  saveRoomMessages,
} from '../core/db';
import { OutboxQueue } from '../core/outbox';
import { KEYS, readString, removeKey, writeString } from '../core/storage';
import { playNotificationPing, showChatNotification, vibrateNotification } from '../core/notifications';
import { appStore } from './app.svelte';
import { roomsStore } from './rooms.svelte';
import { settingsStore } from './settings.svelte';
import { configStore } from './config.svelte';
import { ownGet, ownSet } from '../core/utils';
import { t } from '../i18n/index.svelte';

const outbox = new OutboxQueue();
const roomOpChains = new Map<string, Promise<void>>();

function roomMessages(room: string): ChatMessage[] {
  return ownGet(byRoom, room) ?? [];
}

function sessionIsActive(epoch: number): boolean {
  return appStore.unlocked && appStore.sessionEpoch === epoch;
}

function isReadingRoom(roomName: string): boolean {
  return appStore.activeRoom === roomName && appStore.readingRoom === roomName;
}

/** Serialize read-modify-write message state per room across async fetches. */
function runRoomOp<T>(roomName: string, fn: () => Promise<T>): Promise<T> {
  const previous = roomOpChains.get(roomName) ?? Promise.resolve();
  const result = previous.catch(() => {}).then(fn);
  const settled = result.then(() => {}, () => {});
  roomOpChains.set(roomName, settled);
  void settled.then(() => {
    if (roomOpChains.get(roomName) === settled) roomOpChains.delete(roomName);
  });
  return result;
}

async function loadStarred(key: CryptoKey, epoch: number): Promise<void> {
  const raw = readString(KEYS.starred);
  if (!raw) {
    starredKeys = {};
    return;
  }
  try {
    const parsed = JSON.parse(await decrypt(raw, key)) as unknown;
    if (!sessionIsActive(epoch)) return;
    const next: Record<string, boolean> = {};
    if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
      for (const [k, v] of Object.entries(parsed as Record<string, unknown>)) {
        if (v === true) next[k] = true;
      }
    }
    starredKeys = next;
  } catch {
    if (sessionIsActive(epoch)) {
      starredKeys = {};
      removeKey(KEYS.starred);
    }
  }
}

function persistStarred(): void {
  const key = appStore.localKey;
  const epoch = appStore.sessionEpoch;
  if (!key || !appStore.unlocked) return;
  const snapshot = JSON.stringify(starredKeys);
  starredPersistChain = starredPersistChain
    .then(async () => {
      if (appStore.localKey !== key || !appStore.unlocked || appStore.sessionEpoch !== epoch) return;
      const blob = await encrypt(snapshot, key);
      if (appStore.localKey !== key || !appStore.unlocked || appStore.sessionEpoch !== epoch) return;
      writeString(KEYS.starred, blob);
    })
    .catch(() => {
      // Starred state stays in memory if local persistence fails.
    });
}

async function cacheMessages(
  roomName: string,
  messages: ChatMessage[],
  epoch: number
): Promise<void> {
  if (!settingsStore.value.cacheMessages) return;
  const key = appStore.localKey;
  if (!key || !sessionIsActive(epoch)) return;
  try {
    await saveRoomMessages(roomName, messages, key, () => sessionIsActive(epoch));
  } catch {
    // Local cache persistence is best effort.
  }
}

async function sendEncryptedWithRefresh(
  roomName: string,
  token: string,
  body: Record<string, unknown>
): Promise<{ id?: number }> {
  try {
    return await apiRequest<{ id?: number }>('send', { ...body, token });
  } catch (err) {
    if (err instanceof ApiError && err.status === 403) {
      void configStore.refresh();
    }
    if (err instanceof ApiError && err.status === 401) {
      const refreshed = await roomsStore.refreshRoomToken(roomName);
      if (!refreshed) throw err;
      return await apiRequest<{ id?: number }>('send', { ...body, token: refreshed });
    }
    throw err;
  }
}

let byRoom = $state<Record<string, ChatMessage[]>>({});
let hasMoreByRoom = $state<Record<string, boolean>>({});
let loadingOlderByRoom = $state<Record<string, boolean>>({});
let starredKeys = $state<Record<string, boolean>>({});
let starredPersistChain: Promise<void> = Promise.resolve();

const VIDEO_EXTS = new Set(['mp4', 'webm', 'mov']);
const MAX_FETCH_ROOMS = 50;

interface FetchResponse {
  rooms: Record<string, Record<string, unknown>[]>;
  minIds: Record<string, number | null>;
  invalid: string[];
  pageSize: number;
}

interface FetchApiResponse {
  rooms: Record<string, Record<string, unknown>[]>;
  min_ids: Record<string, number | null>;
  invalid: string[];
  page_size: number;
}

interface FetchOlderResponse {
  messages: Record<string, unknown>[];
  page_size: number;
}

async function requestFetch(
  requests: Record<string, { last_id: number; token: string }>,
  signal?: AbortSignal
): Promise<FetchResponse> {
  const res = await apiRequest<FetchApiResponse>(
    'fetch',
    { data: JSON.stringify(requests), device_id: appStore.deviceId },
    { signal }
  );
  if (
    !res ||
    typeof res !== 'object' ||
    !res.rooms ||
    typeof res.rooms !== 'object' ||
    Array.isArray(res.rooms) ||
    !res.min_ids ||
    typeof res.min_ids !== 'object' ||
    Array.isArray(res.min_ids) ||
    !Array.isArray(res.invalid)
  ) {
    throw new Error(t('errors.invalidServerResponse'));
  }
  const pageSize = Number(res.page_size);
  if (!Number.isFinite(pageSize) || pageSize <= 0) {
    throw new Error(t('errors.invalidServerResponse'));
  }
  const minIds: Record<string, number | null> = {};
  for (const [rid, value] of Object.entries(res.min_ids)) {
    minIds[rid] = value === null ? null : Number(value);
  }
  return {
    rooms: res.rooms,
    minIds,
    invalid: res.invalid.map(String),
    pageSize,
  };
}

async function prunePurgedMessages(roomName: string, minId: number | null, epoch: number): Promise<void> {
  if (!sessionIsActive(epoch)) return;
  const existing = roomMessages(roomName);
  const purgedIds = new Set(
    existing
      .filter((m) => m.id > 0 && (minId === null || m.id < minId))
      .map((m) => m.id)
  );
  if (purgedIds.size === 0) return;
  if (!sessionIsActive(epoch)) return;
  byRoom = {
    ...byRoom,
    [roomName]: existing.filter((m) => !(m.id > 0 && purgedIds.has(m.id))),
  };
  try {
    await deleteRoomMessagesByIds(roomName, [...purgedIds]);
  } catch {
    // Local cache cleanup is best effort.
  }
}

async function fetchWithTokenRefresh(
  payloadObj: Record<string, { last_id: number; token: string }>,
  hashToRoom: Map<string, { name: string }>,
  epoch: number,
  signal?: AbortSignal
): Promise<FetchResponse> {
  let response = await requestFetch(payloadObj, signal);
  if (!sessionIsActive(epoch)) return response;
  if (response.invalid.length > 0) {
    const retryPayload: Record<string, { last_id: number; token: string }> = {};
    let anyRetry = false;
    for (const rid of response.invalid) {
      if (!sessionIsActive(epoch)) return response;
      const room = hashToRoom.get(rid);
      if (!room) continue;
      const refreshed = await roomsStore.refreshRoomToken(room.name);
      if (!sessionIsActive(epoch)) return response;
      if (!refreshed) continue;
      retryPayload[rid] = { last_id: payloadObj[rid]?.last_id ?? 0, token: refreshed };
      anyRetry = true;
    }
    if (anyRetry) {
      try {
        const retry = await requestFetch(retryPayload, signal);
        if (!sessionIsActive(epoch)) return response;
        response = {
          rooms: { ...response.rooms, ...retry.rooms },
          minIds: { ...response.minIds, ...retry.minIds },
          invalid: retry.invalid,
          pageSize: retry.pageSize,
        };
      } catch {
        // Keep the results from rooms whose tokens were valid.
      }
    }
  }
  return response;
}

export function formatMessagePreview(payload: MessagePayload, withEmoji = true): string {
  const safe = normalizeMessagePayload(payload);
  if (safe.type === 'file') {
    const mime = (safe.mimeType ?? '').toLowerCase();
    const fileName = safe.fileName ?? '';
    const ext = fileName.includes('.')
      ? fileName.split('.').pop()?.toLowerCase() ?? ''
      : '';
    const isVideo = mime.startsWith('video/') || VIDEO_EXTS.has(ext);
    const fallback = fileName || (isVideo ? t('preview.video') : (ext ? t('preview.fileWithExt', { ext: ext.toUpperCase() }) : t('preview.file')));
    const label = safe.caption || fallback;
    return withEmoji ? `${isVideo ? '🎬' : '📎'} ${label}` : label;
  }
  if (safe.type === 'image') {
    const label = safe.caption || t('preview.photo');
    return withEmoji ? `📷 ${label}` : label;
  }
  if (safe.type === 'audio') {
    const label = safe.caption || t('preview.voice');
    return withEmoji ? `🎤 ${label}` : label;
  }
  return (safe.text ?? '').replace(/\s+/g, ' ');
}

function previewText(payload: MessagePayload): string {
  return formatMessagePreview(payload, true).slice(0, 80);
}

function replyTargetParams(
  roomName: string,
  replyTo: ReplyRef | undefined
): { reply_to_id: string | number; reply_to_client_id?: string } {
  if (!replyTo) return { reply_to_id: '' };
  if ((replyTo.id ?? 0) > 0) return { reply_to_id: replyTo.id! };
  const target = replyTo.clientId
    ? (roomMessages(roomName)).find((m) => m.clientId === replyTo.clientId)
    : undefined;
  if (target && target.id > 0) return { reply_to_id: target.id };
  if (replyTo.clientId) {
    return { reply_to_id: '', reply_to_client_id: replyTo.clientId };
  }
  return { reply_to_id: '' };
}

function starKey(room: string, id: number): string {
  return `${room}#${id}`;
}

/**
 * Merge a decoded server batch into the room, then update unread state.
 * Must run inside runRoomOp() for the room.
 */
async function processIncomingBatch(
  roomName: string,
  decoded: ChatMessage[],
  avatars: Record<string, string>,
  epoch: number
): Promise<{ addedCount: number; addedIncoming: ChatMessage[] }> {
  if (!sessionIsActive(epoch)) return { addedCount: 0, addedIncoming: [] };
  const roomBefore = roomsStore.getByName(roomName);
  if (!roomBefore) return { addedCount: 0, addedIncoming: [] };
  if (Object.keys(avatars).length > 0) cacheSenderEmojis(roomName, avatars);

  const existing = roomMessages(roomName);
  const merged = [...existing];
  const addedIncoming: ChatMessage[] = [];
  let addedCount = 0;
  for (const msg of decoded) {
    const idxById = msg.id > 0 ? merged.findIndex((m) => m.id === msg.id) : -1;
    if (idxById >= 0) {
      merged[idxById] = { ...merged[idxById], ...msg };
      continue;
    }
    const idxByClient = msg.clientId ? merged.findIndex((m) => m.clientId === msg.clientId) : -1;
    if (idxByClient >= 0) {
      merged[idxByClient] = msg;
      continue;
    }
    merged.push(msg);
    addedCount += 1;
    if (!msg.own) addedIncoming.push(msg);
  }
  merged.sort((a, b) => (a.id && b.id ? a.id - b.id : a.ts - b.ts));
  if (!sessionIsActive(epoch)) return { addedCount: 0, addedIncoming: [] };
  byRoom = { ...byRoom, [roomName]: merged };
  await cacheMessages(roomName, decoded, epoch);
  if (!sessionIsActive(epoch)) return { addedCount, addedIncoming };

  const lastMsg = merged[merged.length - 1];
  const room = roomsStore.getByName(roomName) ?? roomBefore;
  if (lastMsg) {
    const hadExisting = existing.length > 0;
    const lastReadId = room.lastReadId ?? 0;
    const baseline = !hadExisting && lastReadId <= 0;
    const unreadCandidates = baseline
      ? []
      : addedIncoming.filter((m) => m.id > lastReadId);
    const isReading = isReadingRoom(roomName);
    const nextUnread = isReading ? 0 : (room.unread ?? 0) + unreadCandidates.length;
    const nextLastReadId =
      isReading || baseline ? Math.max(lastReadId, lastMsg.id) : lastReadId;
    try {
      await roomsStore.updateRoom(roomName, {
        lastMessagePreview: previewText(lastMsg.payload),
        lastMessageTime: lastMsg.ts,
        lastMessageSender: lastMsg.sender,
        lastMessageOwn: lastMsg.own === true,
        unread: nextUnread,
        lastReadId: nextLastReadId,
      });
    } catch {
      // Keep the in-memory room state when local persistence is full or blocked.
    }
    if (!sessionIsActive(epoch)) return { addedCount, addedIncoming };
    if (unreadCandidates.length > 0 && hadExisting && !room.muted) {
      if (settingsStore.value.sound) {
        playNotificationPing();
      }
      if (settingsStore.value.vibrate) {
        vibrateNotification();
      }
      const newest = unreadCandidates[unreadCandidates.length - 1];
      showChatNotification(
        settingsStore.value.notifications,
        roomName,
        newest.sender,
        previewText(newest.payload)
      );
    }
  }
  return { addedCount, addedIncoming };
}

export const messagesStore = {
  get byRoom() {
    return byRoom;
  },
  isLoadingOlder(room: string): boolean {
    return Boolean(ownGet(loadingOlderByRoom, room));
  },
  getForRoom(room: string): ChatMessage[] {
    return roomMessages(room);
  },
  hasMore(room: string): boolean {
    return ownGet(hasMoreByRoom, room) ?? true;
  },
  isStarred(room: string, id: number): boolean {
    return Boolean(starredKeys[starKey(room, id)]);
  },
  toggleStar(room: string, id: number): void {
    const k = starKey(room, id);
    const next = { ...starredKeys };
    if (next[k]) delete next[k];
    else next[k] = true;
    starredKeys = next;
    persistStarred();
  },
  getAllStarred(): Array<{ room: string; msg: ChatMessage }> {
    const out: Array<{ room: string; msg: ChatMessage }> = [];
    for (const [room, list] of Object.entries(byRoom)) {
      for (const msg of list) {
        if (msg.id > 0 && this.isStarred(room, msg.id)) {
          out.push({ room, msg });
        }
      }
    }
    return out.sort((a, b) => b.msg.ts - a.msg.ts);
  },
  async retryMessage(roomName: string, msg: ChatMessage): Promise<void> {
    if (!msg.clientId) return;
    const room = roomsStore.getByName(roomName);
    if (!room) return;
    const epoch = appStore.sessionEpoch;
    if (!sessionIsActive(epoch)) return;
    notifyPollingActivity();
    byRoom = {
      ...byRoom,
      [roomName]: (roomMessages(roomName)).map((m) =>
        m.clientId === msg.clientId ? { ...m, status: 'pending' as const } : m
      ),
    };
    try {
      const rid = await roomIdHash(room.name);
      if (!sessionIsActive(epoch)) return;
      const res = await sendEncryptedWithRefresh(roomName, room.token, {
        room_id: rid,
        username: msg.sender,
        device_id: msg.deviceId ?? appStore.deviceId,
        avatar_id: appStore.profile?.emoji ?? '',
        message: msg.encrypted,
        client_id: msg.clientId,
        ...replyTargetParams(roomName, msg.payload.replyTo),
      });
      await outbox.remove(msg.clientId);
      if (!sessionIsActive(epoch)) return;
      const updated = (roomMessages(roomName)).map((m) =>
        m.clientId === msg.clientId ? { ...m, id: Number(res.id ?? m.id), status: 'sent' as const } : m
      );
      byRoom = { ...byRoom, [roomName]: updated };
      const saved = updated.find((m) => m.clientId === msg.clientId);
      if (saved) await cacheMessages(roomName, [saved], epoch);
    } catch (err) {
      if (
        msg.clientId &&
        err instanceof ApiError &&
        err.status >= 400 &&
        err.status < 500 &&
        err.status !== 408 &&
        err.status !== 429
      ) {
        try {
          await outbox.remove(msg.clientId);
        } catch {
          // Best effort.
        }
      }
      if (!sessionIsActive(epoch)) return;
      byRoom = {
        ...byRoom,
        [roomName]: (roomMessages(roomName)).map((m) =>
          m.clientId === msg.clientId ? { ...m, status: 'failed' as const } : m
        ),
      };
    }
  },
  async init(): Promise<void> {
    const epoch = appStore.sessionEpoch;
    const key = appStore.localKey;
    starredKeys = {};
    if (!key) {
      outbox.clear();
      if (!settingsStore.value.cacheMessages) {
        try {
          await clearCachedMessages();
        } catch {
          // Local cache cleanup is best effort.
        }
      }
      return;
    }
    await loadStarred(key, epoch);
    if (!sessionIsActive(epoch)) return;
    let queued: OutboxItem[] = [];
    try {
      queued = await outbox.init(key);
    } catch {
      queued = [];
    }
    if (!sessionIsActive(epoch)) return;
    if (queued.length > 0) {
      const next = { ...byRoom };
      for (const item of queued) {
        const list = ownGet(next, item.room) ?? [];
        if (list.some((m) => m.clientId === item.clientId)) continue;
        const pendingMessage: ChatMessage = {
          id: 0,
          clientId: item.clientId,
          room: item.room,
          sender: item.sender,
          deviceId: item.deviceId,
          own: true,
          encrypted: item.encrypted,
          payload: normalizeMessagePayload(item.payload),
          createdAt: new Date(item.createdAt).toISOString(),
          ts: item.createdAt,
          status: 'failed',
        };
        ownSet(next, item.room, [...list, pendingMessage].sort((a, b) =>
          a.id && b.id ? a.id - b.id : a.ts - b.ts
        ));
      }
      byRoom = next;
    }
    if (!settingsStore.value.cacheMessages) {
      try {
        await clearCachedMessages();
      } catch {
        // Local cache cleanup is best effort.
      }
    }
  },
  async hydrateRoom(room: string): Promise<void> {
    if (!settingsStore.value.cacheMessages) return;
    await runRoomOp(room, async () => {
      const epoch = appStore.sessionEpoch;
      const key = appStore.localKey;
      if (!key) return;
      let cached: ChatMessage[] = [];
      try {
        cached = await loadRoomMessages(room, key);
      } catch {
        return;
      }
      if (!sessionIsActive(epoch)) return;
      if (cached.length === 0) return;
      const existing = roomMessages(room);
      if (existing.length === 0) {
        byRoom = { ...byRoom, [room]: cached };
        return;
      }
      const merged = [...existing];
      for (const msg of cached) {
        const idxById = msg.id > 0 ? merged.findIndex((m) => m.id === msg.id) : -1;
        if (idxById >= 0) {
          merged[idxById] = { ...merged[idxById], ...msg };
          continue;
        }
        const idxByClient = msg.clientId ? merged.findIndex((m) => m.clientId === msg.clientId) : -1;
        if (idxByClient >= 0) {
          merged[idxByClient] = msg;
          continue;
        }
        merged.push(msg);
      }
      merged.sort((a, b) => (a.id && b.id ? a.id - b.id : a.ts - b.ts));
      byRoom = { ...byRoom, [room]: merged };
    });
  },
  async fetchLatest(roomName: string, signal?: AbortSignal): Promise<ChatMessage[]> {
    return runRoomOp(roomName, async () => {
      const room = roomsStore.getByName(roomName);
      if (!room) return [];
      const epoch = appStore.sessionEpoch;
      notifyPollingActivity();

      const lastId = (roomMessages(roomName)).reduce((max, m) => (m.id > max ? m.id : max), 0);
      const rid = await roomIdHash(room.name);
      if (!sessionIsActive(epoch)) return [];

      let response = await requestFetch(
        { [rid]: { last_id: lastId, token: room.token } },
        signal
      );
      if (!sessionIsActive(epoch)) return [];
      if (response.invalid.includes(rid)) {
        const refreshed = await roomsStore.refreshRoomToken(room.name);
        if (!sessionIsActive(epoch)) return [];
        if (!refreshed) throw new ApiError(t('apiError.ACCESS_DENIED'), 401, 'ACCESS_DENIED');
        response = await requestFetch(
          { [rid]: { last_id: lastId, token: refreshed } },
          signal
        );
        if (!sessionIsActive(epoch)) return [];
        if (response.invalid.includes(rid)) {
          throw new ApiError(t('apiError.ACCESS_DENIED'), 401, 'ACCESS_DENIED');
        }
      }

      if (Object.prototype.hasOwnProperty.call(response.minIds, rid)) {
        await prunePurgedMessages(roomName, response.minIds[rid], epoch);
        if (!sessionIsActive(epoch)) return [];
      }
      const rawList = Array.isArray(response.rooms[rid]) ? response.rooms[rid] : [];
      const pageSize = response.pageSize;
      if (lastId <= 0) {
        hasMoreByRoom = { ...hasMoreByRoom, [roomName]: rawList.length >= pageSize };
      }
      if (rawList.length === 0) return [];

      const decoded: ChatMessage[] = [];
      const avatars: Record<string, string> = {};
      for (const row of rawList) {
        const id = Number(row.id ?? 0);
        const encrypted = String(row.message ?? '');
        const createdAt = String(row.created_at ?? '');
        const sender = String(row.username ?? t('preview.unknownSender'));
        const clientId = typeof row.client_id === 'string' ? row.client_id : undefined;
        const avatar = typeof row.avatar_id === 'string' ? row.avatar_id.trim() : '';
        const own = row.own === true;
        if (avatar && sender) ownSet(avatars, sender, avatar);

        try {
          const pt = await decryptRoomMessage(room.name, room.password, encrypted);
          decoded.push({
            id,
            clientId,
            room: room.name,
            sender,
            ...(own ? { own: true } : {}),
            encrypted,
            payload: parsePayload(pt),
            createdAt,
            ts: parseServerDate(createdAt),
            status: 'sent',
          });
        } catch {
          decoded.push({
            id,
            clientId,
            room: room.name,
            sender,
            ...(own ? { own: true } : {}),
            encrypted,
            payload: { type: 'text', text: t('message.unableDecryptMessage') },
            createdAt,
            ts: parseServerDate(createdAt),
            status: 'sent',
            decryptError: true,
          });
        }
      }
      if (!sessionIsActive(epoch)) return [];
      await processIncomingBatch(roomName, decoded, avatars, epoch);
      return decoded;
    });
  },
  async pollAllRooms(signal?: AbortSignal): Promise<PollResult> {
    const epoch = appStore.sessionEpoch;
    const allRooms = roomsStore.items;
    if (allRooms.length === 0 || !sessionIsActive(epoch)) return { polled: false, newMessages: 0 };
    let newMessages = 0;
    for (let offset = 0; offset < allRooms.length; offset += MAX_FETCH_ROOMS) {
      if (signal?.aborted || !sessionIsActive(epoch)) return { polled: false, newMessages };
      const chunk = allRooms.slice(offset, offset + MAX_FETCH_ROOMS);
      const payloadObj: Record<string, { last_id: number; token: string }> = {};
      const hashToRoom = new Map<string, (typeof allRooms)[number]>();
      const firstLoadRids = new Set<string>();
      for (const r of chunk) {
        const rid = await roomIdHash(r.name);
        if (!sessionIsActive(epoch)) return { polled: false, newMessages };
        const existing = roomMessages(r.name);
        const lastId = existing.reduce((max, m) => (m.id > max ? m.id : max), 0);
        payloadObj[rid] = { last_id: lastId, token: r.token };
        hashToRoom.set(rid, r);
        if (lastId <= 0) firstLoadRids.add(rid);
      }
      const response = await fetchWithTokenRefresh(payloadObj, hashToRoom, epoch, signal);
      if (!sessionIsActive(epoch)) return { polled: false, newMessages };

      if (firstLoadRids.size > 0) {
        const pageSize = response.pageSize;
        const nextHasMore = { ...hasMoreByRoom };
        let changed = false;
        for (const rid of firstLoadRids) {
          if (response.invalid.includes(rid)) continue;
          const room = hashToRoom.get(rid);
          if (!room) continue;
          const list = response.rooms[rid];
          const count = Array.isArray(list) ? list.length : 0;
          const more = count >= pageSize;
          if (ownGet(nextHasMore, room.name) !== more) {
            ownSet(nextHasMore, room.name, more);
            changed = true;
          }
        }
        if (changed) hasMoreByRoom = nextHasMore;
      }

      for (const [rid, minId] of Object.entries(response.minIds)) {
        const room = hashToRoom.get(rid);
        if (!room) continue;
        await runRoomOp(room.name, async () => {
          if (sessionIsActive(epoch)) await prunePurgedMessages(room.name, minId, epoch);
        });
        if (!sessionIsActive(epoch)) return { polled: false, newMessages };
      }

      for (const [rid, rawList] of Object.entries(response.rooms)) {
        if (!Array.isArray(rawList) || rawList.length === 0) continue;
        const room = hashToRoom.get(rid);
        if (!room) continue;
        if (!sessionIsActive(epoch)) return { polled: false, newMessages };
        const decoded: ChatMessage[] = [];
        const avatars: Record<string, string> = {};
        for (const row of rawList) {
          const id = Number(row.id ?? 0);
          const encrypted = String(row.message ?? '');
          const createdAt = String(row.created_at ?? '');
          const sender = String(row.username ?? t('preview.unknownSender'));
          const clientId = typeof row.client_id === 'string' ? row.client_id : undefined;
          const avatar = typeof row.avatar_id === 'string' ? row.avatar_id.trim() : '';
          const own = row.own === true;
          if (avatar && sender) ownSet(avatars, sender, avatar);
          try {
            const pt = await decryptRoomMessage(room.name, room.password, encrypted);
            decoded.push({
              id,
              clientId,
              room: room.name,
              sender,
              ...(own ? { own: true } : {}),
              encrypted,
              payload: parsePayload(pt),
              createdAt,
              ts: parseServerDate(createdAt),
              status: 'sent',
            });
          } catch {
            decoded.push({
              id,
              clientId,
              room: room.name,
              sender,
              ...(own ? { own: true } : {}),
              encrypted,
              payload: { type: 'text', text: t('message.unableDecryptMessage') },
              createdAt,
              ts: parseServerDate(createdAt),
              status: 'sent',
              decryptError: true,
            });
          }
        }
        if (!sessionIsActive(epoch)) return { polled: false, newMessages };
        const result = await runRoomOp(room.name, () =>
          processIncomingBatch(room.name, decoded, avatars, epoch)
        );
        newMessages += result.addedCount;
        if (!sessionIsActive(epoch)) return { polled: false, newMessages };
      }
    }
    return { polled: true, newMessages };
  },
  async fetchRoomInfo(roomName: string): Promise<number | null> {
    const room = roomsStore.getByName(roomName);
    if (!room) return null;
    try {
      const rid = await roomIdHash(room.name);
      const res = await apiRequest<{ ttl_minutes?: number }>('get_room_info', {
        room_id: rid,
        token: room.token,
      });
      if (typeof res.ttl_minutes === 'number') {
        await roomsStore.updateRoom(roomName, { ttlMinutes: res.ttl_minutes });
        return res.ttl_minutes;
      }
    } catch {
      // ignore transient room info errors
    }
    return null;
  },
  async fetchOlder(roomName: string, signal?: AbortSignal): Promise<number> {
    if (ownGet(loadingOlderByRoom, roomName)) return 0;
    if (!roomsStore.getByName(roomName)) return 0;
    loadingOlderByRoom = { ...loadingOlderByRoom, [roomName]: true };
    try {
      return await runRoomOp(roomName, async () => {
        const room = roomsStore.getByName(roomName);
        if (!room) return 0;
        const epoch = appStore.sessionEpoch;
        const loaded = roomMessages(roomName);
        const oldestId = loaded.reduce(
          (min, m) => (m.id > 0 && (min === 0 || m.id < min) ? m.id : min),
          0
        );
        if (!oldestId) return 0;

        const rid = await roomIdHash(room.name);
        if (!sessionIsActive(epoch)) return 0;
        const requestOlder = (token: string) =>
          apiRequest<FetchOlderResponse>(
            'fetch_older',
            {
              room_id: rid,
              token,
              before_id: oldestId,
              device_id: appStore.deviceId,
            },
            { signal }
          );
        let data: FetchOlderResponse;
        try {
          data = await requestOlder(room.token);
        } catch (err) {
          if (err instanceof ApiError && err.status === 401) {
            const refreshed = await roomsStore.refreshRoomToken(room.name);
            if (!refreshed) throw err;
            if (!sessionIsActive(epoch)) return 0;
            data = await requestOlder(refreshed);
          } else {
            throw err;
          }
        }
        if (!sessionIsActive(epoch) || signal?.aborted) return 0;
        if (!data || !Array.isArray(data.messages)) {
          throw new Error(t('errors.invalidServerResponse'));
        }
        const rawList = data.messages;
        const pageSize = Number(data.page_size);
        if (!Number.isFinite(pageSize) || pageSize <= 0) {
          throw new Error(t('errors.invalidServerResponse'));
        }
        if (rawList.length < pageSize) {
          hasMoreByRoom = { ...hasMoreByRoom, [roomName]: false };
        }
        if (rawList.length === 0) return 0;

        const decoded: ChatMessage[] = [];
        const avatars: Record<string, string> = {};
        for (const row of rawList) {
          const id = Number(row.id ?? 0);
          const encrypted = String(row.message ?? '');
          const createdAt = String(row.created_at ?? '');
          const sender = String(row.username ?? t('preview.unknownSender'));
          const clientId = typeof row.client_id === 'string' ? row.client_id : undefined;
          const avatar = typeof row.avatar_id === 'string' ? row.avatar_id.trim() : '';
          const own = row.own === true;
          if (avatar && sender) ownSet(avatars, sender, avatar);
          try {
            const pt = await decryptRoomMessage(room.name, room.password, encrypted);
            decoded.push({
              id,
              clientId,
              room: room.name,
              sender,
              ...(own ? { own: true } : {}),
              encrypted,
              payload: parsePayload(pt),
              createdAt,
              ts: parseServerDate(createdAt),
              status: 'sent',
            });
          } catch {
            decoded.push({
              id,
              clientId,
              room: room.name,
              sender,
              ...(own ? { own: true } : {}),
              encrypted,
              payload: { type: 'text', text: t('message.unableDecryptMessage') },
              createdAt,
              ts: parseServerDate(createdAt),
              status: 'sent',
              decryptError: true,
            });
          }
        }

        if (!sessionIsActive(epoch) || signal?.aborted || !roomsStore.getByName(roomName)) return 0;
        if (Object.keys(avatars).length > 0) cacheSenderEmojis(room.name, avatars);
        const current = roomMessages(roomName);
        const existingIds = new Set(current.map((m) => m.id));
        const uniqueOlder = decoded.filter((m) => !existingIds.has(m.id));
        const merged = [...uniqueOlder, ...current].sort((a, b) =>
          a.id && b.id ? a.id - b.id : a.ts - b.ts
        );
        byRoom = { ...byRoom, [roomName]: merged };
        await cacheMessages(roomName, uniqueOlder, epoch);
        return uniqueOlder.length;
      });
    } finally {
      const next = { ...loadingOlderByRoom };
      delete next[roomName];
      loadingOlderByRoom = next;
    }
  },
  async sendMessage(roomName: string, payload: MessagePayload): Promise<void> {
    const room = roomsStore.getByName(roomName);
    if (!room) throw new Error(t('apiError.ROOM_NOT_FOUND'));
    const epoch = appStore.sessionEpoch;
    if (!sessionIsActive(epoch)) {
      throw new ApiError(t('errors.sessionLocked'), 401, 'LOCKED');
    }
    notifyPollingActivity();
    const clientId = randomId(12);
    const sender = appStore.profile?.name ?? t('common.user');
    const plaintext = JSON.stringify(payload);
    const plaintextBytes = utf8ByteLength(plaintext);
    const plaintextBudget = maxPlaintextBytesForStoredLimit(getConfig().messageMaxStored);
    if (plaintextBytes > plaintextBudget) {
      throw new Error(
        t('errors.messageTooLong', { bytes: plaintextBytes, limit: plaintextBudget })
      );
    }
    const encrypted = await encryptRoomMessage(room.name, room.password, plaintext);
    if (!sessionIsActive(epoch)) return;

    const optimistic: ChatMessage = {
      id: 0,
      clientId,
      room: roomName,
      sender,
      deviceId: appStore.deviceId,
      own: true,
      encrypted,
      payload,
      createdAt: new Date().toISOString(),
      ts: Date.now(),
      status: 'pending',
    };

    const existing = roomMessages(roomName);
    byRoom = { ...byRoom, [roomName]: [...existing, optimistic] };

    await roomsStore.updateRoom(roomName, {
      lastMessagePreview: previewText(payload),
      lastMessageTime: optimistic.ts,
      lastMessageSender: sender,
      lastMessageOwn: true,
    });
    if (!sessionIsActive(epoch)) return;

    const outboxItem: OutboxItem = {
      clientId,
      room: roomName,
      sender,
      deviceId: appStore.deviceId,
      token: room.token,
      encrypted,
      payload,
      createdAt: optimistic.ts,
      attempts: 0,
    };
    // Queue before the network request so a tab close, timeout, or crash
    // cannot lose the message; a successful send removes it again.
    await outbox.enqueue(outboxItem);
    if (!sessionIsActive(epoch)) return;

    let sentId = 0;
    try {
      const rid = await roomIdHash(room.name);
      const res = await sendEncryptedWithRefresh(roomName, room.token, {
        room_id: rid,
        username: sender,
        device_id: appStore.deviceId,
        avatar_id: appStore.profile?.emoji ?? '',
        message: encrypted,
        client_id: clientId,
        ...replyTargetParams(roomName, payload.replyTo),
      });
      await outbox.remove(clientId);
      if (!sessionIsActive(epoch)) return;
      sentId = Number(res.id ?? 0);
      const updated = (roomMessages(roomName)).map((m) =>
        m.clientId === clientId ? { ...m, id: sentId || m.id, status: 'sent' as const } : m
      );
      byRoom = { ...byRoom, [roomName]: updated };
      if (sentId > 0) {
        try {
          await roomsStore.updateRoom(roomName, { unread: 0, lastReadId: sentId });
        } catch {
          // The message was sent; keep it even if local room metadata could not be saved.
        }
      }
    } catch (err) {
      if (
        err instanceof ApiError &&
        err.status >= 400 &&
        err.status < 500 &&
        err.status !== 408 &&
        err.status !== 429
      ) {
        try {
          await outbox.remove(clientId);
        } catch {
          // Best effort.
        }
      }
      if (!sessionIsActive(epoch)) return;
      const failed = (roomMessages(roomName)).map((m) =>
        m.clientId === clientId ? { ...m, status: 'failed' as const } : m
      );
      byRoom = { ...byRoom, [roomName]: failed };
      return;
    }

    if (!sessionIsActive(epoch)) return;
    const saved = (roomMessages(roomName)).find((m) => m.clientId === clientId);
    if (saved) await cacheMessages(roomName, [saved], epoch);
  },
  async discardMessage(roomName: string, msg: ChatMessage): Promise<void> {
    if (!msg.clientId || msg.id > 0) return;
    await outbox.remove(msg.clientId);
    byRoom = {
      ...byRoom,
      [roomName]: (roomMessages(roomName)).filter((m) => m.clientId !== msg.clientId),
    };
  },
  async dropRoom(room: string): Promise<void> {
    if (!room) return;
    const nextByRoom = { ...byRoom };
    delete nextByRoom[room];
    byRoom = nextByRoom;
    const nextHasMore = { ...hasMoreByRoom };
    delete nextHasMore[room];
    hasMoreByRoom = nextHasMore;
    const nextLoading = { ...loadingOlderByRoom };
    delete nextLoading[room];
    loadingOlderByRoom = nextLoading;
    const nextStarred = { ...starredKeys };
    let starredChanged = false;
    for (const key of Object.keys(nextStarred)) {
      if (key.startsWith(`${room}#`)) {
        delete nextStarred[key];
        starredChanged = true;
      }
    }
    if (starredChanged) {
      starredKeys = nextStarred;
      persistStarred();
    }
    await outbox.removeRoom(room);
  },
  async flushOutbox(): Promise<void> {
    const epoch = appStore.sessionEpoch;
    const active = () => sessionIsActive(epoch);
    await outbox.flush(async (item) => {
      if (!active()) throw new Error(t('errors.sessionLocked'));
      const room = roomsStore.getByName(item.room);
      if (!room) throw new ApiError(t('apiError.ROOM_NOT_FOUND'), 404, 'ROOM_NOT_FOUND');
      const rid = await roomIdHash(item.room);
      if (!active()) throw new Error(t('errors.sessionLocked'));
      const res = await sendEncryptedWithRefresh(item.room, room.token, {
        room_id: rid,
        username: item.sender,
        avatar_id: appStore.profile?.emoji ?? '',
        device_id: item.deviceId,
        message: item.encrypted,
        client_id: item.clientId,
        ...replyTargetParams(item.room, item.payload.replyTo),
      });
      if (!active()) throw new Error(t('errors.sessionLocked'));
      const existing = roomMessages(item.room);
      const hasMatch = existing.some((m) => m.clientId === item.clientId);
      const sentMessage: ChatMessage = {
        id: Number(res.id ?? 0),
        clientId: item.clientId,
        room: item.room,
        sender: item.sender,
        deviceId: item.deviceId,
        own: true,
        encrypted: item.encrypted,
        payload: item.payload,
        createdAt: new Date(item.createdAt).toISOString(),
        ts: item.createdAt,
        status: 'sent',
      };
      const updated = hasMatch
        ? existing.map((m) =>
            m.clientId === item.clientId
              ? { ...m, id: sentMessage.id || m.id, status: 'sent' as const }
              : m
          )
        : [...existing, sentMessage];
      byRoom = { ...byRoom, [item.room]: updated };
      const saved = updated.find((m) => m.clientId === item.clientId);
      if (saved) await cacheMessages(item.room, [saved], epoch);
      notifyPollingActivity();
    }, active);
  },
  clear(): void {
    byRoom = {};
    hasMoreByRoom = {};
    loadingOlderByRoom = {};
    starredKeys = {};
    outbox.clear();
  },
};
