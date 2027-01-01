import { en, type MessageKey } from './en.ts';
import { fa } from './fa.ts';
import type { Language } from '../core/types.ts';

export type { MessageKey };
export type MessageParams = Record<string, string | number>;
export type TextDirection = 'ltr' | 'rtl';

export interface LanguageOption {
  id: Language;
  /** BCP-47 tag used by Intl formatters. */
  tag: string;
  dir: TextDirection;
  /** Translation key for the language's own name. */
  labelKey: MessageKey;
}

/**
 * Add a language by creating `i18n/<code>.ts` and adding one entry here
 * (plus the `Language` union in `core/types.ts`).
 */
export const LANGUAGES: LanguageOption[] = [
  { id: 'en', tag: 'en-US', dir: 'ltr', labelKey: 'language.en' },
  { id: 'fa', tag: 'fa-IR', dir: 'rtl', labelKey: 'language.fa' },
];

export const DEFAULT_LANGUAGE: Language = 'en';

const messages: Record<Language, Record<MessageKey, string>> = { en, fa };

export function isLanguage(value: unknown): value is Language {
  return typeof value === 'string' && LANGUAGES.some((l) => l.id === value);
}

export function languageDirection(language: Language): TextDirection {
  return LANGUAGES.find((l) => l.id === language)?.dir ?? 'ltr';
}

export function localeTag(language: Language): string {
  return LANGUAGES.find((l) => l.id === language)?.tag ?? 'en-US';
}

let activeLocale: Language = DEFAULT_LANGUAGE;

export function setActiveLocale(language: Language): void {
  activeLocale = language;
}

export function getActiveLocale(): Language {
  return activeLocale;
}

export function formatNumber(
  value: number,
  locale: Language = activeLocale,
  options?: Intl.NumberFormatOptions
): string {
  try {
    return new Intl.NumberFormat(localeTag(locale), options).format(value);
  } catch {
    return String(value);
  }
}

function interpolate(template: string, params: MessageParams | undefined, locale: Language): string {
  if (!params) return template;
  return template.replace(/\{(\w+)\}/g, (match, name: string) => {
    if (!Object.prototype.hasOwnProperty.call(params, name)) return match;
    const value = params[name];
    return typeof value === 'number' ? formatNumber(value, locale) : String(value);
  });
}

export function translateIn(
  locale: Language,
  key: MessageKey,
  params?: MessageParams
): string {
  const table = messages[locale] ?? messages[DEFAULT_LANGUAGE];
  const template = table[key] ?? messages[DEFAULT_LANGUAGE][key] ?? key;
  return interpolate(template, params, locale);
}

/** Translate using the currently active locale (safe for plain TS modules). */
export function translate(key: MessageKey, params?: MessageParams): string {
  return translateIn(activeLocale, key, params);
}

function pluralCategory(locale: Language, count: number): Intl.LDMLPluralRule {
  try {
    return new Intl.PluralRules(localeTag(locale)).select(count);
  } catch {
    return count === 1 ? 'one' : 'other';
  }
}

/**
 * Translate a count-dependent message. `oneKey` is used for the CLDR "one"
 * category and `otherKey` for every other category; add more keys if a future
 * language needs additional categories.
 */
export function translatePluralIn(
  locale: Language,
  oneKey: MessageKey,
  otherKey: MessageKey,
  count: number,
  params?: MessageParams
): string {
  const key = pluralCategory(locale, count) === 'one' ? oneKey : otherKey;
  return translateIn(locale, key, { count, ...params });
}

export function translatePlural(
  oneKey: MessageKey,
  otherKey: MessageKey,
  count: number,
  params?: MessageParams
): string {
  return translatePluralIn(activeLocale, oneKey, otherKey, count, params);
}
