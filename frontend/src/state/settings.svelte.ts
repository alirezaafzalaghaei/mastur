import type { Settings } from '../core/types';
import { applySettingsToDocument, DEFAULT_SETTINGS, sanitizeSettings } from '../core/settings';
import { KEYS, readJson, writeJson } from '../core/storage';
import { setLocale } from '../i18n/index.svelte';

let mediaListenerBound = false;

let current = $state<Settings>(
  typeof window !== 'undefined'
    ? sanitizeSettings(readJson<Partial<Settings>>(KEYS.settings, DEFAULT_SETTINGS))
    : DEFAULT_SETTINGS
);

setLocale(current.language);
if (typeof document !== 'undefined') applySettingsToDocument(current);

function persistAndApply(): boolean {
  const saved = writeJson(KEYS.settings, current);
  setLocale(current.language);
  applySettingsToDocument(current);
  return saved;
}

export const settingsStore = {
  get value() {
    return current;
  },
  init(): void {
    applySettingsToDocument(current);
    if (typeof window !== 'undefined' && window.matchMedia && !mediaListenerBound) {
      mediaListenerBound = true;
      const mq = window.matchMedia('(prefers-color-scheme: dark)');
      mq.addEventListener('change', () => {
        if (current.theme === 'system') applySettingsToDocument(current);
      });
    }
  },
  update(patch: Partial<Settings>): void {
    current = sanitizeSettings({ ...current, ...patch });
    persistAndApply();
  },
  reset(): boolean {
    current = { ...DEFAULT_SETTINGS };
    return persistAndApply();
  },
};
