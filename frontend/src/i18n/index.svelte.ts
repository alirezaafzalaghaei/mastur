import {
  getActiveLocale,
  setActiveLocale,
  translate,
  translatePlural,
  type MessageKey,
  type MessageParams,
} from './translate.ts';
import type { Language } from '../core/types.ts';

// Reactive locale signal read by t()/tn(); components automatically re-render
// when the language changes in Settings.
let locale = $state<Language>(getActiveLocale());

export function setLocale(next: Language): void {
  locale = next;
  setActiveLocale(next);
}

/** Read the current language in reactive contexts (e.g. date formatting). */
export function getLocale(): Language {
  return locale;
}

export function t(key: MessageKey, params?: MessageParams): string {
  void locale;
  return translate(key, params);
}

export function tn(
  oneKey: MessageKey,
  otherKey: MessageKey,
  count: number,
  params?: MessageParams
): string {
  void locale;
  return translatePlural(oneKey, otherKey, count, params);
}
