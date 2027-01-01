import { KEYS, readString, removeKey, writeString } from './storage.ts';
import { decrypt, encrypt } from './crypto.ts';
import { ownGet, ownSet } from './utils.ts';

const PALETTE_SIZE = 10;

const FALLBACK_EMOJIS = [
  '🦊', '🐼', '🦁', '🐸', '🐙', '🦋', '🐝', '🐢',
  '🦉', '🦄', '🐳', '🐧', '🐨', '🐯', '🐬', '🦩',
  '🦔', '🦝', '🦜', '🦚',
];

/**
 * Deterministic FNV-1a hash returning an unsigned 32-bit integer.
 */
function fnv1a(str: string | null | undefined): number {
  let h = 2166136261;
  const text = str == null ? '' : String(str);
  for (let i = 0; i < text.length; i++) {
    h ^= text.charCodeAt(i);
    h = Math.imul(h, 16777619);
  }
  h = Math.imul(h ^ (h >>> 15), 2246822507);
  h = Math.imul(h ^ (h >>> 13), 3266489909);
  return (h ^ (h >>> 16)) >>> 0;
}

/**
 * Deterministic theme-aware color token index (0..PALETTE_SIZE-1).
 */
export function stringToColorIndex(str: string | null | undefined): number {
  return fnv1a(str) % PALETTE_SIZE;
}

/**
 * Deterministic theme-aware color referencing CSS custom properties
 * defined in app.css (--u-color-0 .. --u-color-9).
 * Adapts automatically to light and dark themes.
 */
export function stringToColor(str: string | null | undefined): string {
  return `var(--u-color-${stringToColorIndex(str)})`;
}

/**
 * Soft, theme-aware tinted background derived from the user/room palette color.
 */
export function stringToSoftBg(str: string | null | undefined, mixPercent = 18): string {
  const color = stringToColor(str);
  return `color-mix(in srgb, ${color} ${mixPercent}%, var(--bg-surface))`;
}

/**
 * Deterministic emoji for a user or seed string.
 */
export function stringToEmoji(str: string | null | undefined): string {
  return FALLBACK_EMOJIS[fnv1a(str) % FALLBACK_EMOJIS.length];
}

const ROOM_SENDERS_KEY = KEYS.roomSenders;
const SENDER_EMOJIS_KEY = KEYS.senderEmojis;
const ROOM_MEMBERS_FETCHED_KEY = KEYS.roomMembersFetched;
let roomSendersCache: Record<string, string[]> | null = null;
let senderEmojisCache: Record<string, Record<string, string>> | null = null;
let roomMembersFetchedCache: Record<string, true> | null = null;
const cacheListeners = new Set<() => void>();
let persistHook: (() => void) | null = null;

export function setAvatarCachePersister(hook: (() => void) | null): void {
  persistHook = hook;
}

function notifyAvatarCachePersist(): void {
  persistHook?.();
}

export function clearAvatarCaches(): void {
  roomSendersCache = {};
  senderEmojisCache = {};
  roomMembersFetchedCache = {};
  notifyAvatarCacheChange();
}

function sanitizeRoomSenders(raw: unknown): Record<string, string[]> {
  const out: Record<string, string[]> = {};
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return out;
  for (const [room, list] of Object.entries(raw as Record<string, unknown>)) {
    if (!room || !Array.isArray(list)) continue;
    const names = Array.from(
      new Set(
        list
          .filter((item): item is string => typeof item === 'string')
          .map((item) => item.trim())
          .filter(Boolean)
      )
    ).slice(0, 20);
    if (names.length > 0) ownSet(out, room, names);
  }
  return out;
}

function sanitizeSenderEmojis(raw: unknown): Record<string, Record<string, string>> {
  const out: Record<string, Record<string, string>> = {};
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return out;
  for (const [room, map] of Object.entries(raw as Record<string, unknown>)) {
    if (!room || !map || typeof map !== 'object' || Array.isArray(map)) continue;
    const cleanMap: Record<string, string> = {};
    for (const [sender, emoji] of Object.entries(map as Record<string, unknown>)) {
      if (typeof emoji !== 'string') continue;
      const trimmedSender = sender.trim();
      const trimmedEmoji = emoji.trim();
      if (trimmedSender && trimmedEmoji) ownSet(cleanMap, trimmedSender, trimmedEmoji);
    }
    if (Object.keys(cleanMap).length > 0) ownSet(out, room, cleanMap);
  }
  return out;
}

function sanitizeMembersFetched(raw: unknown): Record<string, true> {
  const out: Record<string, true> = {};
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return out;
  for (const [room, value] of Object.entries(raw as Record<string, unknown>)) {
    if (room && value === true) ownSet(out, room, true);
  }
  return out;
}

export async function loadEncryptedAvatarCaches(key: CryptoKey | null): Promise<void> {
  if (!key) {
    roomSendersCache = {};
    senderEmojisCache = {};
    roomMembersFetchedCache = {};
    notifyAvatarCacheChange();
    return;
  }
  const readCache = async (storageKey: string): Promise<unknown> => {
    const raw = readString(storageKey);
    if (!raw) return null;
    try {
      return JSON.parse(await decrypt(raw, key)) as unknown;
    } catch {
      removeKey(storageKey);
      return null;
    }
  };
  const [senders, emojis, fetched] = await Promise.all([
    readCache(ROOM_SENDERS_KEY),
    readCache(SENDER_EMOJIS_KEY),
    readCache(ROOM_MEMBERS_FETCHED_KEY),
  ]);
  roomSendersCache = sanitizeRoomSenders(senders);
  senderEmojisCache = sanitizeSenderEmojis(emojis);
  roomMembersFetchedCache = sanitizeMembersFetched(fetched);
  notifyAvatarCacheChange();
}

export async function persistEncryptedAvatarCaches(
  key: CryptoKey,
  isActive?: () => boolean
): Promise<void> {
  const sendersJson = JSON.stringify(loadRoomSendersCache());
  const emojisJson = JSON.stringify(loadSenderEmojisCache());
  const fetchedJson = JSON.stringify(loadRoomMembersFetchedCache());
  if (isActive && !isActive()) return;
  const [sendersBlob, emojisBlob, fetchedBlob] = await Promise.all([
    encrypt(sendersJson, key),
    encrypt(emojisJson, key),
    encrypt(fetchedJson, key),
  ]);
  if (isActive && !isActive()) return;
  writeString(ROOM_SENDERS_KEY, sendersBlob);
  writeString(SENDER_EMOJIS_KEY, emojisBlob);
  writeString(ROOM_MEMBERS_FETCHED_KEY, fetchedBlob);
}

export function onAvatarCacheChange(fn: () => void): () => void {
  cacheListeners.add(fn);
  return () => {
    cacheListeners.delete(fn);
  };
}

let notifyScheduled = false;
function notifyAvatarCacheChange(): void {
  if (notifyScheduled) return;
  notifyScheduled = true;
  queueMicrotask(() => {
    notifyScheduled = false;
    for (const fn of cacheListeners) fn();
  });
}

function loadRoomMembersFetchedCache(): Record<string, true> {
  if (!roomMembersFetchedCache) roomMembersFetchedCache = {};
  return roomMembersFetchedCache;
}

export function hasFetchedRoomMembers(roomName: string): boolean {
  if (!roomName) return false;
  return Boolean(ownGet(loadRoomMembersFetchedCache(), roomName));
}

export function markRoomMembersFetched(roomName: string): void {
  if (!roomName) return;
  const cache = loadRoomMembersFetchedCache();
  if (ownGet(cache, roomName)) return;
  ownSet(cache, roomName, true);
  notifyAvatarCacheChange();
  notifyAvatarCachePersist();
}

export function clearRoomMembersFetched(roomName: string): void {
  if (!roomName) return;
  const cache = loadRoomMembersFetchedCache();
  if (!ownGet(cache, roomName)) return;
  delete cache[roomName];
  notifyAvatarCacheChange();
  notifyAvatarCachePersist();
}

/** Drop cached senders, emojis, and member-fetch marker for a room. */
export function clearRoomAvatarCache(roomName: string): void {
  if (!roomName) return;
  let changed = false;
  const senders = loadRoomSendersCache();
  if (ownGet(senders, roomName) !== undefined) {
    delete senders[roomName];
    changed = true;
  }
  const emojis = loadSenderEmojisCache();
  if (ownGet(emojis, roomName) !== undefined) {
    delete emojis[roomName];
    changed = true;
  }
  const fetched = loadRoomMembersFetchedCache();
  if (ownGet(fetched, roomName)) {
    delete fetched[roomName];
    changed = true;
  }
  if (changed) {
    notifyAvatarCacheChange();
    notifyAvatarCachePersist();
  }
}

function loadSenderEmojisCache(): Record<string, Record<string, string>> {
  if (!senderEmojisCache) senderEmojisCache = {};
  return senderEmojisCache;
}

export function getCachedSenderEmoji(roomName: string, sender: string): string | undefined {
  const roomMap = ownGet(loadSenderEmojisCache(), roomName);
  return roomMap ? ownGet(roomMap, sender) : undefined;
}

export function cacheSenderEmojis(roomName: string, entries: Record<string, string>): void {
  if (!roomName) return;
  const cache = loadSenderEmojisCache();
  const existing = ownGet(cache, roomName);
  const roomMap = existing ? { ...existing } : {};
  let changed = false;
  for (const [rawSender, rawEmoji] of Object.entries(entries)) {
    const sender = rawSender?.trim();
    const emoji = rawEmoji?.trim();
    if (!sender || !emoji) continue;
    if (ownGet(roomMap, sender) !== emoji) {
      ownSet(roomMap, sender, emoji);
      changed = true;
    }
  }
  if (!changed) return;
  ownSet(cache, roomName, roomMap);
  notifyAvatarCacheChange();
  notifyAvatarCachePersist();
}

function loadRoomSendersCache(): Record<string, string[]> {
  if (!roomSendersCache) roomSendersCache = {};
  return roomSendersCache;
}

/**
 * Read cached unique sender names for a room from memory (populated on unlock).
 */
export function getCachedRoomSenders(roomName: string): string[] {
  const list = ownGet(loadRoomSendersCache(), roomName);
  return Array.isArray(list) ? list : [];
}

/**
 * Replace cached unique sender names for a room with an authoritative member list (capped at 20).
 */
export function replaceRoomSenders(roomName: string, senders: string[]): void {
  if (!roomName) return;
  const cache = loadRoomSendersCache();
  const existingRaw = ownGet(cache, roomName);
  const existing = Array.isArray(existingRaw) ? existingRaw : [];
  const next = Array.from(
    new Set(senders.map((s) => s?.trim()).filter(Boolean))
  ).slice(0, 20);

  if (
    next.length === existing.length &&
    next.every((s, i) => s === existing[i])
  ) {
    return;
  }

  ownSet(cache, roomName, next);
  notifyAvatarCacheChange();
  notifyAvatarCachePersist();
}

/**
 * Collect unique emojis for a room from its loaded messages (and optional last sender).
 * Uses `currentUserEmoji` for the current user and deterministic `stringToEmoji(sender)` for others.
 */
export function getRoomSenderEmojis(
  senders: string[],
  currentUserName?: string | null,
  currentUserEmoji?: string | null,
  roomName?: string | null
): string[] {
  const result: string[] = [];
  const seenSenders = new Set<string>();
  const roomEmojiMap = roomName ? ownGet(loadSenderEmojisCache(), roomName) : undefined;

  for (const raw of senders) {
    const sender = raw?.trim();
    if (!sender || seenSenders.has(sender)) continue;
    seenSenders.add(sender);
    const cachedEmoji = roomEmojiMap ? ownGet(roomEmojiMap, sender) : undefined;
    if (currentUserName && sender === currentUserName && currentUserEmoji?.trim()) {
      result.push(currentUserEmoji.trim());
    } else if (cachedEmoji) {
      result.push(cachedEmoji);
    } else {
      result.push(stringToEmoji(sender));
    }
  }

  return result;
}

/**
 * Build up to `count` unique emojis for a room avatar.
 * Prioritizes any known emojis (e.g. current user's emoji), then fills
 * deterministically from FALLBACK_EMOJIS using the room name as seed.
 */
export function getRoomAvatarEmojis(
  roomName: string,
  count: number,
  knownEmojis: string[] = []
): string[] {
  const target = Math.max(1, count);
  const result: string[] = [];

  for (const e of knownEmojis) {
    const trimmed = e?.trim();
    if (trimmed) {
      result.push(trimmed);
      if (result.length >= target) return result;
    }
  }

  let i = 0;
  const used = new Set(result);
  while (result.length < target && i < FALLBACK_EMOJIS.length * 2) {
    const candidate = stringToEmoji(`${roomName}:${i}`);
    i++;
    if (!used.has(candidate)) {
      used.add(candidate);
      result.push(candidate);
    }
  }

  return result;
}

const WALLPAPERS_LIGHT = [
  '#e9f0e6',
  '#e8eff7',
  '#f2ede4',
  '#efeaf4',
  '#e5f0ef',
  '#f3ecec',
  '#eaf2ea',
  '#f1f1e7',
];

const WALLPAPERS_DARK = [
  '#101b17',
  '#141a26',
  '#1a1520',
  '#0f1e1c',
  '#1d1719',
  '#151d14',
  '#12191f',
  '#1c1812',
];

/**
 * Pick a subtle room-specific backdrop tint from the curated palette.
 */
export function roomBackdropColor(roomName: string, isDark: boolean): string {
  let hash = 0;
  for (let i = 0; i < roomName.length; i++) {
    hash = (hash * 31 + roomName.charCodeAt(i)) >>> 0;
  }
  const palette = isDark ? WALLPAPERS_DARK : WALLPAPERS_LIGHT;
  return palette[hash % palette.length];
}
