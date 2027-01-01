import type { Language, TimeFormat } from './types';
import { getActiveLocale, localeTag, translateIn } from '../i18n/translate.ts';

export function tryParseServerDate(raw: string | number | Date): number | null {
  if (typeof raw === 'number') return Number.isNaN(raw) ? null : raw;
  if (raw instanceof Date) {
    const t = raw.getTime();
    return Number.isNaN(t) ? null : t;
  }
  if (!raw) return null;
  // Server always sends ISO-8601 timestamps with an explicit offset ("...Z" or "...+03:30").
  const parsed = Date.parse(raw);
  return Number.isNaN(parsed) ? null : parsed;
}

export function parseServerDate(raw: string | number | Date): number {
  return tryParseServerDate(raw) ?? Date.now();
}

export function formatTime(
  ts: number,
  format: TimeFormat = '24h',
  language: Language = getActiveLocale()
): string {
  const d = new Date(ts);
  if (Number.isNaN(d.getTime())) return '';
  return d.toLocaleTimeString(localeTag(language), {
    hour: '2-digit',
    minute: '2-digit',
    hour12: format === '12h',
  });
}

export function formatDateHeader(
  ts: number,
  language: Language = getActiveLocale()
): string {
  const d = new Date(ts);
  const now = new Date();
  const today = new Date(now.getFullYear(), now.getMonth(), now.getDate()).getTime();
  const day = new Date(d.getFullYear(), d.getMonth(), d.getDate()).getTime();
  const diffDays = Math.round((today - day) / 86400000);
  if (diffDays === 0) return translateIn(language, 'date.today');
  if (diffDays === 1) return translateIn(language, 'date.yesterday');
  if (diffDays < 7 && diffDays > 0) {
    return d.toLocaleDateString(localeTag(language), { weekday: 'long' });
  }
  const sameYear = d.getFullYear() === now.getFullYear();
  return d.toLocaleDateString(localeTag(language), {
    month: 'short',
    day: 'numeric',
    ...(sameYear ? {} : { year: 'numeric' }),
  });
}

export function formatRelativeTime(
  ts: number,
  language: Language = getActiveLocale()
): string {
  if (!ts) return '';
  const diffSec = Math.floor((Date.now() - ts) / 1000);
  if (diffSec < 60) return translateIn(language, 'date.now');
  const d = new Date(ts);
  const now = new Date();
  if (d.toDateString() === now.toDateString()) {
    return formatTime(ts, '24h', language);
  }
  const yesterday = new Date(now.getTime() - 86400000);
  if (d.toDateString() === yesterday.toDateString()) {
    return translateIn(language, 'date.yesterday');
  }
  return d.toLocaleDateString(localeTag(language), { month: 'short', day: 'numeric' });
}

export function formatDateTime(
  ts: number,
  language: Language = getActiveLocale()
): string {
  const d = new Date(ts);
  if (Number.isNaN(d.getTime())) return '';
  const tag = localeTag(language);
  return `${d.toLocaleDateString(tag)} ${d.toLocaleTimeString(tag)}`;
}

export function dateKey(ts: number): string {
  const d = new Date(ts);
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
}
