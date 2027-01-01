import type { NotificationMode } from './types';
import { STORAGE_INSTANCE } from './storage.ts';

const SITE_NAME = 'Mastur';
let pingAudio: HTMLAudioElement | null = null;

/**
 * Play the incoming-message notification ping sound.
 * Silently ignores autoplay rejections before user interaction.
 */
export function playNotificationPing(): void {
  if (typeof window === 'undefined' || typeof Audio === 'undefined') return;
  try {
    if (!pingAudio) {
      pingAudio = new Audio('assets/audio/ping.mp3');
      pingAudio.preload = 'auto';
    }
    pingAudio.currentTime = 0;
    const p = pingAudio.play();
    if (p && typeof p.catch === 'function') {
      p.catch(() => {
        // Ignore autoplay restriction errors
      });
    }
  } catch {
    // Ignore audio errors on restricted devices
  }
}

/**
 * Trigger a short mobile vibration pattern for incoming messages.
 * Silently ignored on unsupported devices or browsers.
 */
export function vibrateNotification(): void {
  if (typeof navigator === 'undefined' || typeof navigator.vibrate !== 'function') return;
  try {
    navigator.vibrate(25);
  } catch {
    // Ignore vibration errors
  }
}

/**
 * Show a browser Notification while the tab is hidden.
 * Respects the user's privacy mode:
 *   off  - nothing
 *   site - "Mastur" only
 *   name - sender name only
 *   full - sender name + room + message text
 */
export function showChatNotification(
  mode: NotificationMode,
  roomName: string,
  sender: string,
  text: string
): boolean {
  if (mode === 'off') return false;
  if (typeof window === 'undefined' || !('Notification' in window)) return false;
  if (Notification.permission !== 'granted') return false;
  if (typeof document !== 'undefined' && !document.hidden) return false;

  try {
    const opts: NotificationOptions = {
      tag: `mastur:${STORAGE_INSTANCE}:${roomName || SITE_NAME}`,
    };
    let title = SITE_NAME;
    if (mode === 'name') {
      title = String(sender || SITE_NAME);
    } else if (mode === 'full') {
      title = `${sender || SITE_NAME} · ${roomName || ''}`.trim();
      opts.body = String(text || '');
    }
    const n = new Notification(title, opts);
    n.onclick = () => {
      try {
        window.focus();
      } catch {
        // ignore
      }
      n.close();
    };
    return true;
  } catch {
    return false;
  }
}
