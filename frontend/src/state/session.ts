import { appStore } from './app.svelte';
import { roomsStore } from './rooms.svelte';
import { messagesStore } from './messages.svelte';
import { draftsStore } from './drafts.svelte';
import { clearAvatarCaches, loadEncryptedAvatarCaches } from '../core/colors';

/** Drop all decrypted session state from memory after locking. */
export function clearSessionState(): void {
  roomsStore.clear();
  messagesStore.clear();
  draftsStore.reset();
  clearAvatarCaches();
}

/** Lock the profile and remove decrypted rooms, messages, drafts and outbox from memory. */
export function lockSession(): void {
  const localKey = appStore.localKey;
  const flushingDrafts = draftsStore.lock(localKey);
  appStore.lock();
  roomsStore.clear();
  messagesStore.clear();
  clearAvatarCaches();
  void flushingDrafts;
}

/** Recompute decrypted session state after unlocking: rooms, drafts, outbox, starred, avatar caches. */
export async function unlockSession(): Promise<void> {
  const localKey = appStore.localKey;
  await Promise.all([
    roomsStore.load(),
    draftsStore.init(localKey),
    messagesStore.init(),
    loadEncryptedAvatarCaches(localKey),
  ]);
}
