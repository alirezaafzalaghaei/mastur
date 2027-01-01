import type { Profile } from '../core/types';
import { modalsStore } from './modals.svelte';
import {
  clearCryptoCaches,
  createLocalKey,
  decrypt,
  deriveProfileMek,
  encrypt,
  exportLocalKeyB64,
  importLocalKey,
  KDF_CURRENT,
} from '../core/crypto';
import {
  clearProfileStorage,
  generateDeviceId,
  generateKdfSalt,
  getKdfParams,
  getKdfSalt,
  getOrCreateDeviceId,
  KEYS,
  readString,
  removeKey,
  setKdfParams,
  setKdfSalt,
  STORAGE_INSTANCE,
  writeString,
} from '../core/storage';
import { clearAllDb } from '../core/db';
import { clearImageCache } from '../core/imageCache';
import { clearDecryptedMediaCache } from '../core/media';
import { notifyPollingActivity } from '../core/polling';
import { buildBackupFilename, decodeProfileBackup, encodeProfileBackup } from '../core/backup';
import {
  clearAvatarCaches,
  persistEncryptedAvatarCaches,
  setAvatarCachePersister,
} from '../core/colors';
import { normalizeDisplayName } from '../core/utils';
import { audioStore } from './audio.svelte';
import { draftsStore } from './drafts.svelte';
import { roomsStore } from './rooms.svelte';
import { settingsStore } from './settings.svelte';
import {
  clearBiometric,
  hasBiometricCredential,
  isBiometricSupported,
  registerBiometric,
  wasBiometricAsked,
} from '../core/biometric';
import { toastsStore } from './toasts.svelte';
import { t } from '../i18n/index.svelte';

const CHECK_PLAINTEXT = 'mastur-profile-ok';
let networkListenersBound = false;

let profile = $state<Profile | null>(null);
let mek = $state<CryptoKey | null>(null);
let localKey: CryptoKey | null = null;
let avatarPersistChain: Promise<void> = Promise.resolve();
let sessionPassphrase = '';
let showBioPrompt = $state(false);
let unlocked = $state(false);
let hasProfile = $state(false);
let profileIncomplete = $state(false);
let activeRoom = $state<string | null>(null);
let readingRoom = $state<string | null>(null);
let online = $state(typeof navigator !== 'undefined' ? navigator.onLine : true);
let deviceId = $state('');
let mobileView = $state<'list' | 'chat'>('list');
let sessionEpoch = $state(0);

setAvatarCachePersister(() => {
  const key = localKey;
  const epoch = sessionEpoch;
  if (!key || !unlocked) return;
  avatarPersistChain = avatarPersistChain
    .then(async () => {
      if (localKey !== key || !unlocked || sessionEpoch !== epoch) return;
      await persistEncryptedAvatarCaches(key, () => unlocked && sessionEpoch === epoch);
    })
    .catch(() => {
      // Avatar caches are best-effort UI hints.
    });
});

async function wrapLocalKey(key: CryptoKey, wrappingKey: CryptoKey): Promise<string> {
  return encrypt(await exportLocalKeyB64(key), wrappingKey);
}

async function unwrapLocalKey(wrapped: string, wrappingKey: CryptoKey): Promise<CryptoKey> {
  return importLocalKey(await decrypt(wrapped, wrappingKey));
}

function profileStorageState(): { hasProfile: boolean; incomplete: boolean } {
  const encProfile = readString(KEYS.profile);
  const encCheck = readString(KEYS.profileCheck);
  const salt = getKdfSalt();
  const rawKdf = readString(KEYS.kdfParams);
  const wrappedLocalKey = readString(KEYS.localKey);
  let kdfOk = false;
  try {
    getKdfParams();
    kdfOk = true;
  } catch {
    kdfOk = false;
  }
  const has = Boolean(encProfile && encCheck && salt && kdfOk && wrappedLocalKey);
  const some = Boolean(encProfile || encCheck || salt || rawKdf || wrappedLocalKey);
  return { hasProfile: has, incomplete: some && !has };
}

function snapshotKeys(keys: string[]): Record<string, string | null> {
  const snapshot: Record<string, string | null> = {};
  for (const key of keys) snapshot[key] = readString(key);
  return snapshot;
}

function restoreKeys(snapshot: Record<string, string | null>): void {
  for (const [key, value] of Object.entries(snapshot)) {
    if (value === null) removeKey(key);
    else writeString(key, value);
  }
}

function invalidateSession(): void {
  sessionEpoch += 1;
  mek = null;
  localKey = null;
  sessionPassphrase = '';
  profile = null;
  showBioPrompt = false;
  unlocked = false;
  activeRoom = null;
  readingRoom = null;
  mobileView = 'list';
  clearCryptoCaches();
  audioStore.clear();
  clearDecryptedMediaCache();
  clearImageCache();
}

export const appStore = {
  get profile() {
    return profile;
  },
  get mek() {
    return mek;
  },
  get localKey() {
    return localKey;
  },
  get unlocked() {
    return unlocked;
  },
  get hasProfile() {
    return hasProfile;
  },
  get profileIncomplete() {
    return profileIncomplete;
  },
  get activeRoom() {
    return activeRoom;
  },
  get readingRoom() {
    return readingRoom;
  },
  setReadingRoom(room: string | null): void {
    if (readingRoom !== room) readingRoom = room;
  },
  get online() {
    return online;
  },
  get deviceId() {
    return deviceId;
  },
  get mobileView() {
    return mobileView;
  },
  get sessionEpoch() {
    return sessionEpoch;
  },
  get sessionPassphrase() {
    return sessionPassphrase;
  },
  get showBioPrompt() {
    return showBioPrompt;
  },
  dismissBioPrompt(): void {
    showBioPrompt = false;
  },
  async maybePromptBiometric(): Promise<void> {
    if (hasBiometricCredential() || wasBiometricAsked()) return;
    if (await isBiometricSupported()) {
      showBioPrompt = true;
    }
  },

  async init(): Promise<void> {
    deviceId = getOrCreateDeviceId();
    const stored = profileStorageState();
    hasProfile = stored.hasProfile;
    profileIncomplete = stored.incomplete;
    if (typeof window !== 'undefined' && !networkListenersBound) {
      networkListenersBound = true;
      const setOnline = () => {
        if (!online) {
          online = true;
          toastsStore.show(t('app.backOnline'), 'success');
          window.dispatchEvent(new CustomEvent('mastur:reconnected'));
        }
      };
      const setOffline = () => {
        if (online) {
          online = false;
          toastsStore.show(t('app.offlineQueued'), 'info');
        }
      };
      window.addEventListener('online', setOnline);
      window.addEventListener('offline', setOffline);
      window.addEventListener('mastur:online', setOnline);
      window.addEventListener('mastur:offline', setOffline);
    }
  },

  setActiveRoom(room: string | null): void {
    const wasChat = mobileView === 'chat';
    activeRoom = room;
    if (readingRoom !== room) readingRoom = null;
    mobileView = room ? 'chat' : 'list';
    if (
      room &&
      !wasChat &&
      typeof window !== 'undefined' &&
      window.innerWidth <= 768 &&
      window.history?.state?.masturView !== 'chat'
    ) {
      window.history.pushState({ ...(window.history.state ?? {}), masturView: 'chat' }, '');
    }
  },

  showMobileList(): void {
    if (
      typeof window !== 'undefined' &&
      window.history?.state?.masturView === 'chat'
    ) {
      window.history.back();
      return;
    }
    mobileView = 'list';
    activeRoom = null;
    readingRoom = null;
  },

  handleMobilePopState(): void {
    if (mobileView === 'chat') {
      mobileView = 'list';
      activeRoom = null;
      readingRoom = null;
    }
  },

  async createProfile(name: string, emoji: string, passphrase: string): Promise<void> {
    const salt = generateKdfSalt();
    const newMek = await deriveProfileMek(passphrase, salt, KDF_CURRENT);
    const newProfile: Profile = {
      name: normalizeDisplayName(name),
      emoji: emoji || '😎',
      createdAt: Date.now(),
    };
    const encProfile = await encrypt(JSON.stringify(newProfile), newMek);
    const encCheck = await encrypt(CHECK_PLAINTEXT, newMek);
    const newLocalKey = await createLocalKey();
    const wrappedLocalKey = await wrapLocalKey(newLocalKey.key, newMek);
    const snapshot = snapshotKeys([
      KEYS.kdfSalt,
      KEYS.kdfParams,
      KEYS.profile,
      KEYS.profileCheck,
      KEYS.localKey,
    ]);
    clearAvatarCaches();
    const writes = [
      setKdfSalt(salt),
      setKdfParams(KDF_CURRENT),
      writeString(KEYS.profile, encProfile),
      writeString(KEYS.profileCheck, encCheck),
      writeString(KEYS.localKey, wrappedLocalKey),
    ];
    if (!writes.every(Boolean)) {
      restoreKeys(snapshot);
      throw new Error(t('errors.storageWriteFailed'));
    }
    if (!deviceId) deviceId = getOrCreateDeviceId();
    mek = newMek;
    localKey = newLocalKey.key;
    sessionPassphrase = passphrase;
    profile = newProfile;
    hasProfile = true;
    profileIncomplete = false;
    unlocked = true;
    notifyPollingActivity();
    void this.maybePromptBiometric();
  },

  async unlock(passphrase: string): Promise<boolean> {
    const encCheck = readString(KEYS.profileCheck);
    const encProfile = readString(KEYS.profile);
    if (!encCheck || !encProfile) return false;
    const salt = getKdfSalt();
    if (!salt) return false;

    try {
      const kdf = getKdfParams();
      const candidateKey = await deriveProfileMek(passphrase, salt, kdf);
      const check = await decrypt(encCheck, candidateKey);
      if (check !== CHECK_PLAINTEXT) return false;
      const json = await decrypt(encProfile, candidateKey);
      const parsed = JSON.parse(json) as Profile;
      const wrappedLocal = readString(KEYS.localKey);
      if (!wrappedLocal) return false;
      const candidateLocalKey = await unwrapLocalKey(wrappedLocal, candidateKey);
      mek = candidateKey;
      localKey = candidateLocalKey;
      sessionPassphrase = passphrase;
      profile = parsed;
      unlocked = true;
      notifyPollingActivity();
      void this.maybePromptBiometric();
      return true;
    } catch {
      return false;
    }
  },

  async updateProfile(patch: Partial<Profile>): Promise<void> {
    if (!profile || !mek) return;
    const epoch = sessionEpoch;
    const currentProfile = profile;
    const next: Profile = {
      ...profile,
      ...patch,
      ...(typeof patch.name === 'string' ? { name: normalizeDisplayName(patch.name) } : {}),
    };
    const nameChanged = typeof next.name === 'string' && next.name.trim() !== profile.name.trim();
    const encProfile = await encrypt(JSON.stringify(next), mek);
    if (sessionEpoch !== epoch || profile !== currentProfile) {
      throw new Error(t('errors.sessionLocked'));
    }
    const snapshot = snapshotKeys([KEYS.profile, KEYS.deviceId]);
    let nextDevice = deviceId;
    const writes = [writeString(KEYS.profile, encProfile)];
    if (nameChanged) {
      nextDevice = generateDeviceId();
      writes.push(writeString(KEYS.deviceId, nextDevice));
    }
    if (!writes.every(Boolean)) {
      restoreKeys(snapshot);
      throw new Error(t('errors.storageWriteFailed'));
    }
    profile = next;
    deviceId = nextDevice;
  },

  async changePassphrase(
    oldPass: string,
    newPass: string
  ): Promise<{ ok: boolean; error?: 'wrong' | 'rooms' | 'storage' }> {
    const ok = await this.unlock(oldPass);
    if (!ok || !profile || !mek) return { ok: false, error: 'wrong' };
    const epoch = sessionEpoch;
    await roomsStore.flushPersist();
    if (sessionEpoch !== epoch || !profile || !mek) return { ok: false, error: 'storage' };
    const oldMek = mek;
    const nextSalt = generateKdfSalt();
    const nextMek = await deriveProfileMek(newPass, nextSalt, KDF_CURRENT);
    const encProfile = await encrypt(JSON.stringify(profile), nextMek);
    const encCheck = await encrypt(CHECK_PLAINTEXT, nextMek);
    if (!localKey) return { ok: false, error: 'storage' };
    const nextLocalKey = localKey;
    const wrappedLocalKey = await wrapLocalKey(nextLocalKey, nextMek);
    const rawRooms = readString(KEYS.rooms);
    let encRooms: string | null = null;
    if (rawRooms !== null) {
      try {
        encRooms = await encrypt(await decrypt(rawRooms, oldMek), nextMek);
      } catch {
        return { ok: false, error: 'rooms' };
      }
    }
    if (sessionEpoch !== epoch) return { ok: false, error: 'storage' };
    const snapshot = snapshotKeys([
      KEYS.kdfSalt,
      KEYS.kdfParams,
      KEYS.profile,
      KEYS.profileCheck,
      KEYS.localKey,
      KEYS.rooms,
    ]);
    const writes = [
      setKdfSalt(nextSalt),
      setKdfParams(KDF_CURRENT),
      writeString(KEYS.profile, encProfile),
      writeString(KEYS.profileCheck, encCheck),
      writeString(KEYS.localKey, wrappedLocalKey),
    ];
    if (encRooms !== null) writes.push(writeString(KEYS.rooms, encRooms));
    if (!writes.every(Boolean)) {
      restoreKeys(snapshot);
      return { ok: false, error: 'storage' };
    }
    mek = nextMek;
    localKey = nextLocalKey;
    sessionPassphrase = newPass;
    if (hasBiometricCredential()) {
      const renewed = await registerBiometric(newPass, profile.name);
      if (!renewed) clearBiometric();
    }
    return { ok: true };
  },

  lock(): void {
    invalidateSession();
    modalsStore.closeAll();
  },

  async resetAll(): Promise<{ ok: boolean; error?: string }> {
    invalidateSession();
    const failures: string[] = [];
    try {
      draftsStore.reset();
    } catch {
      failures.push('drafts');
    }
    try {
      clearAvatarCaches();
    } catch {
      failures.push('avatars');
    }
    try {
      if (!settingsStore.reset()) failures.push('settings');
    } catch {
      failures.push('settings');
    }
    try {
      if (!clearProfileStorage()) failures.push('localStorage');
    } catch {
      failures.push('localStorage');
    }
    if (typeof indexedDB !== 'undefined') {
      try {
        await clearAllDb();
      } catch {
        failures.push('indexedDB');
      }
    }
    if (typeof caches !== 'undefined') {
      try {
        const cacheName = `mastur-shell:${STORAGE_INSTANCE}`;
        await caches.delete(cacheName);
        if (await caches.has(cacheName)) failures.push('cacheStorage');
      } catch {
        failures.push('cacheStorage');
      }
    }
    try {
      if (!clearBiometric()) failures.push('biometric');
    } catch {
      failures.push('biometric');
    }
    profile = null;
    hasProfile = false;
    profileIncomplete = false;
    deviceId = '';
    modalsStore.closeAll();
    if (failures.length > 0) {
      return { ok: false, error: t('danger.clearFailed') };
    }
    return { ok: true };
  },

  exportProfileBackup(): string | null {
    const encProfile = readString(KEYS.profile);
    const encCheck = readString(KEYS.profileCheck);
    const kdfSalt = getKdfSalt();
    const localKey = readString(KEYS.localKey);
    if (!encProfile || !encCheck || !kdfSalt || !localKey) return null;
    return encodeProfileBackup({
      ts: Date.now(),
      deviceId: deviceId || getOrCreateDeviceId(),
      profile: encProfile,
      profileCheck: encCheck,
      kdf: getKdfParams(),
      kdfSalt,
      localKey,
      rooms: readString(KEYS.rooms) ?? null,
      starred: readString(KEYS.starred) ?? null,
    });
  },

  downloadProfileBackup(): boolean {
    const b64 = this.exportProfileBackup();
    if (!b64) return false;
    const blob = new Blob([b64], { type: 'text/plain;charset=utf-8' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    const date = new Date().toISOString().slice(0, 10);
    a.download = buildBackupFilename(this.profile?.name, date);
    document.body.appendChild(a);
    a.click();
    a.remove();
    URL.revokeObjectURL(url);
    return true;
  },

  async importProfileBackup(rawInput: string): Promise<{ ok: boolean; error?: string }> {
    const decoded = decodeProfileBackup(rawInput);
    if (!decoded.ok) return decoded;
    const payload = decoded.payload;
    const snapshot = snapshotKeys([
      KEYS.deviceId,
      KEYS.profile,
      KEYS.profileCheck,
      KEYS.kdfSalt,
      KEYS.kdfParams,
      KEYS.localKey,
      KEYS.rooms,
      KEYS.starred,
      KEYS.roomSenders,
      KEYS.senderEmojis,
      KEYS.roomMembersFetched,
    ]);
    this.lock();
    const writes = [
      removeKey(KEYS.roomSenders),
      removeKey(KEYS.senderEmojis),
      removeKey(KEYS.roomMembersFetched),
      writeString(KEYS.deviceId, payload.deviceId),
      writeString(KEYS.profile, payload.profile),
      writeString(KEYS.profileCheck, payload.profileCheck),
      setKdfSalt(payload.kdfSalt),
      setKdfParams(payload.kdf),
      writeString(KEYS.localKey, payload.localKey),
      payload.rooms !== null
        ? writeString(KEYS.rooms, payload.rooms)
        : removeKey(KEYS.rooms),
      payload.starred !== null
        ? writeString(KEYS.starred, payload.starred)
        : removeKey(KEYS.starred),
    ];
    if (!writes.every(Boolean)) {
      restoreKeys(snapshot);
      const stored = profileStorageState();
      hasProfile = stored.hasProfile;
      profileIncomplete = stored.incomplete;
      return { ok: false, error: t('errors.storageWriteFailed') };
    }
    if (typeof indexedDB !== 'undefined') {
      try {
        await clearAllDb();
      } catch {
        restoreKeys(snapshot);
        const stored = profileStorageState();
        hasProfile = stored.hasProfile;
        profileIncomplete = stored.incomplete;
        return {
          ok: false,
          error: t('backup.clearCacheFailed'),
        };
      }
    }
    draftsStore.reset();
    clearAvatarCaches();
    clearBiometric();
    deviceId = payload.deviceId;
    localKey = null;
    profile = null;
    hasProfile = true;
    profileIncomplete = false;
    return { ok: true };
  },
};
