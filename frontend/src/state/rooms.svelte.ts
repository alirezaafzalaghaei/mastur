import type { Room } from '../core/types';
import { ApiError, apiRequest, fetchPowChallenge } from '../core/api';
import { decrypt, deriveRoomAuth, encrypt, roomIdHash } from '../core/crypto';
import { solvePowInWorker } from '../core/pow';
import { deleteRoomMessages } from '../core/db';
import { clearDecryptedMediaCache } from '../core/media';
import { KEYS, readString, writeString } from '../core/storage';
import {
  cacheSenderEmojis,
  clearRoomAvatarCache,
  clearRoomMembersFetched,
  getCachedRoomSenders,
  markRoomMembersFetched,
  onAvatarCacheChange,
  replaceRoomSenders,
} from '../core/colors';

import { matchesQuery } from '../core/search';
import { notifyPollingActivity } from '../core/polling';
import { appStore } from './app.svelte';
import { draftsStore } from './drafts.svelte';
import { messagesStore } from './messages.svelte';
import { t } from '../i18n/index.svelte';

export interface MemberRow {
  username: string;
  joined_at: string;
  avatar_id?: string | null;
}

const memberFetchInFlight = new Map<string, Promise<MemberRow[]>>();
const tokenRefreshBackoff = new Map<string, { until: number; failures: number }>();
const REFRESH_BACKOFF_BASE_MS = 60_000;
const REFRESH_BACKOFF_MAX_MS = 6 * 60 * 60_000;

function matchesRoom(r: Room, rawQuery: string, useRegex: boolean): boolean {
  const cachedSenders = getCachedRoomSenders(r.name).join(' ');
  const metaHaystack = `${r.name} ${r.lastMessagePreview ?? ''} ${r.lastMessageSender ?? ''} ${cachedSenders}`;
  if (matchesQuery(metaHaystack, rawQuery, useRegex)) return true;
  const localMessages = messagesStore.getForRoom(r.name);
  for (const m of localMessages) {
    const msgHaystack = `${m.payload.text ?? m.payload.caption ?? ''} ${m.sender ?? ''}`;
    if (matchesQuery(msgHaystack, rawQuery, useRegex)) return true;
  }
  return false;
}

let rooms = $state<Room[]>([]);
let searchQuery = $state('');
let searchRegex = $state(false);
let tab = $state<'chats' | 'archived'>('chats');
let avatarCacheVersion = $state(0);

onAvatarCacheChange(() => {
  avatarCacheVersion++;
});

let persistChain: Promise<void> = Promise.resolve();

async function persistRooms(): Promise<boolean> {
  const mek = appStore.mek;
  const epoch = appStore.sessionEpoch;
  if (!mek) return false;
  let ok = true;
  persistChain = persistChain
    .catch(() => {})
    .then(async () => {
      if (appStore.mek !== mek || appStore.sessionEpoch !== epoch) return;
      try {
        const enc = await encrypt(JSON.stringify(rooms), mek);
        if (appStore.mek !== mek || appStore.sessionEpoch !== epoch) return;
        if (!writeString(KEYS.rooms, enc)) ok = false;
      } catch {
        ok = false;
      }
    });
  await persistChain;
  return ok;
}

export const roomsStore = {
  get items() {
    return rooms;
  },
  async flushPersist(): Promise<void> {
    await persistChain.catch(() => {});
  },
  get avatarCacheVersion() {
    return avatarCacheVersion;
  },
  get searchQuery() {
    return searchQuery;
  },
  get searchRegex() {
    return searchRegex;
  },
  get tab() {
    return tab;
  },
  get filtered(): Room[] {
    const q = searchQuery;
    const rx = searchRegex;
    return rooms
      .filter((r) => (tab === 'archived' ? Boolean(r.archived) : !r.archived))
      .filter((r) => matchesRoom(r, q, rx))
      .sort((a, b) => {
        if (Boolean(a.pinned) !== Boolean(b.pinned)) return a.pinned ? -1 : 1;
        const aTime = Number(a.lastMessageTime) || 0;
        const bTime = Number(b.lastMessageTime) || 0;
        if (aTime !== bTime) return bTime - aTime;
        return (Number(b.joinedAt) || 0) - (Number(a.joinedAt) || 0);
      });
  },
  get totalUnread(): number {
    return rooms.reduce((sum, r) => sum + (r.muted ? 0 : r.unread ?? 0), 0);
  },
  get chatsCount(): number {
    return rooms.filter((r) => !r.archived).length;
  },
  get archivedCount(): number {
    return rooms.filter((r) => Boolean(r.archived)).length;
  },
  setSearch(q: string): void {
    searchQuery = q;
  },
  toggleSearchRegex(): void {
    searchRegex = !searchRegex;
  },
  setTab(next: 'chats' | 'archived'): void {
    tab = next;
  },
  getByName(name: string): Room | undefined {
    return rooms.find((r) => r.name === name);
  },
  async load(): Promise<void> {
    if (!appStore.mek) return;
    const epoch = appStore.sessionEpoch;
    const raw = readString(KEYS.rooms);
    if (!raw) {
      rooms = [];
      return;
    }
    try {
      const json = await decrypt(raw, appStore.mek);
      if (appStore.sessionEpoch !== epoch) return;
      const parsed = JSON.parse(json) as Room[];
      rooms = Array.isArray(parsed) ? parsed : [];
    } catch {
      if (appStore.sessionEpoch === epoch) rooms = [];
    }
  },
  async joinRoom(
    name: string,
    password: string,
    mode: 'join' | 'create',
    ttlMinutes = 1440,
    signal?: AbortSignal,
    notifyActivity = true
  ): Promise<Room> {
    const epoch = appStore.sessionEpoch;
    if (!appStore.unlocked) throw new ApiError(t('errors.sessionLocked'), 401, 'LOCKED');
    const [rid, roomAuth] = await Promise.all([
      roomIdHash(name),
      deriveRoomAuth(name, password),
    ]);
    if (!appStore.unlocked || appStore.sessionEpoch !== epoch) {
      throw new ApiError(t('errors.requestAborted'), 0, 'ABORTED');
    }

    let res: { token: string };
    const attemptJoin = async () => {
      const ch = await fetchPowChallenge(signal);
      let powParams: Record<string, unknown> = {};
      if (ch.bits > 0) {
        const nonce = await solvePowInWorker(ch.challenge, ch.bits, signal);
        powParams = {
          challenge: ch.challenge,
          ts: ch.ts,
          sig: ch.sig,
          nonce,
        };
      }
      return apiRequest<{ token: string }>(
        'join_room',
        {
          room_id: rid,
          auth: roomAuth,
          username: appStore.profile?.name ?? t('common.user'),
          avatar_id: appStore.profile?.emoji ?? '',
          mode,
          ttl: ttlMinutes,
          ...powParams,
        },
        { signal }
      );
    };

    try {
      res = await attemptJoin();
    } catch (err) {
      if (
        err instanceof ApiError &&
        err.status === 400 &&
        (err.code === 'POW_INVALID' || /proof of work/i.test(err.message))
      ) {
        res = await attemptJoin();
      } else {
        throw err;
      }
    }
    if (!appStore.unlocked || appStore.sessionEpoch !== epoch) {
      throw new ApiError(t('errors.requestAborted'), 0, 'ABORTED');
    }
    const existing = rooms.find((r) => r.name === name);
    const room: Room = {
      ...(existing ?? {}),
      name,
      password,
      token: res.token,
      ttlMinutes: mode === 'create' ? ttlMinutes : existing?.ttlMinutes,
      joinedAt: existing?.joinedAt ?? Date.now(),
      unread: existing?.unread ?? 0,
    };
    const previousRooms = rooms;
    rooms = [...rooms.filter((r) => r.name !== name), room];
    tokenRefreshBackoff.delete(name);
    clearRoomMembersFetched(name);
    const persisted = await persistRooms();
    if (!appStore.unlocked || appStore.sessionEpoch !== epoch) {
      throw new ApiError(t('errors.requestAborted'), 0, 'ABORTED');
    }
    if (!persisted) {
      rooms = previousRooms;
      throw new Error(t('errors.storageWriteFailed'));
    }
    if (notifyActivity) notifyPollingActivity();
    return room;
  },
  async refreshRoomToken(name: string): Promise<string | null> {
    const room = this.getByName(name);
    if (!room) return null;
    const backoff = tokenRefreshBackoff.get(name);
    if (backoff && Date.now() < backoff.until) return null;
    try {
      const updated = await this.joinRoom(room.name, room.password, 'join', 1440, undefined, false);
      tokenRefreshBackoff.delete(name);
      return updated.token;
    } catch {
      const failures = (backoff?.failures ?? 0) + 1;
      const delay = Math.min(
        REFRESH_BACKOFF_MAX_MS,
        REFRESH_BACKOFF_BASE_MS * 2 ** (failures - 1)
      );
      tokenRefreshBackoff.set(name, { until: Date.now() + delay, failures });
      return null;
    }
  },
  async updateRoom(name: string, patch: Partial<Room>): Promise<void> {
    const epoch = appStore.sessionEpoch;
    const previous = rooms.find((r) => r.name === name);
    rooms = rooms.map((r) => (r.name === name ? { ...r, ...patch } : r));
    const persisted = await persistRooms();
    if (appStore.sessionEpoch !== epoch) return;
    if (!persisted) {
      if (previous) rooms = rooms.map((r) => (r.name === name ? previous : r));
      throw new Error(t('errors.storageWriteFailed'));
    }
  },
  async markRead(name: string, lastReadId?: number): Promise<void> {
    const room = this.getByName(name);
    if (!room) return;
    if (!room.unread && (!lastReadId || room.lastReadId === lastReadId)) return;
    await this.updateRoom(name, {
      unread: 0,
      ...(lastReadId ? { lastReadId } : {}),
    });
  },
  async fetchRoomMembers(name: string): Promise<MemberRow[]> {
    const room = this.getByName(name);
    if (!room) return [];
    const existingReq = memberFetchInFlight.get(name);
    if (existingReq) return existingReq;

    const req = (async () => {
      const epoch = appStore.sessionEpoch;
      try {
        const roomHash = await roomIdHash(room.name);
        const rawMembers: MemberRow[] = [];
        const pageSize = 200;
        for (let offset = 0; offset < 5000; offset += pageSize) {
          const fd = new FormData();
          fd.set('room_id', roomHash);
          fd.set('token', room.token);
          fd.set('limit', String(pageSize));
          fd.set('offset', String(offset));
          if (appStore.profile?.name) fd.set('username', appStore.profile.name);
          if (appStore.profile?.emoji) fd.set('avatar_id', appStore.profile.emoji);
          const res = await apiRequest<MemberRow[]>('get_full_members', fd);
          if (!appStore.unlocked || appStore.sessionEpoch !== epoch) return [];
          const page = Array.isArray(res) ? res : [];
          rawMembers.push(...page);
          if (page.length < pageSize) break;
        }
        const emojiMap: Record<string, string> = {};
        const memberNames: string[] = [];
        for (const m of rawMembers) {
          if (m.username) memberNames.push(m.username);
          if (m.username && m.avatar_id) emojiMap[m.username] = m.avatar_id;
        }
        if (memberNames.length > 0) {
          replaceRoomSenders(room.name, memberNames);
        }
        if (Object.keys(emojiMap).length > 0) {
          cacheSenderEmojis(room.name, emojiMap);
        }
        markRoomMembersFetched(room.name);
        return rawMembers;
      } finally {
        memberFetchInFlight.delete(name);
      }
    })();

    memberFetchInFlight.set(name, req);
    return req;
  },
  async leaveRoom(name: string): Promise<void> {
    const room = this.getByName(name);
    const username = appStore.profile?.name ?? '';
    const epoch = appStore.sessionEpoch;
    const previousRooms = rooms;
    rooms = rooms.filter((r) => r.name !== name);
    const persisted = await persistRooms();
    if (appStore.sessionEpoch !== epoch) return;
    if (!persisted) {
      rooms = previousRooms;
      throw new Error(t('errors.storageWriteFailed'));
    }
    if (room) {
      try {
        const rid = await roomIdHash(name);
        await apiRequest('leave_room', {
          room_id: rid,
          token: room.token,
          username,
        });
      } catch {
        // Local removal already persisted; server cleanup is best effort.
      }
    }
    tokenRefreshBackoff.delete(name);
    clearRoomAvatarCache(name);
    clearDecryptedMediaCache(name);
    draftsStore.clear(name);
    await messagesStore.dropRoom(name);
    try {
      await deleteRoomMessages(name);
    } catch {
      // Local cache cleanup is best effort.
    }
    if (appStore.activeRoom === name) {
      appStore.setActiveRoom(null);
    }
  },
  clear(): void {
    rooms = [];
    searchQuery = '';
    searchRegex = false;
    tab = 'chats';
    memberFetchInFlight.clear();
    tokenRefreshBackoff.clear();
  },
};
