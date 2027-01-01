import { describe, it, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import { en } from '../src/i18n/en.ts';
import { fa } from '../src/i18n/fa.ts';
import {
  LANGUAGES,
  formatNumber,
  isLanguage,
  languageDirection,
  localeTag,
  setActiveLocale,
  translateIn,
  translatePluralIn,
} from '../src/i18n/translate.ts';
import { DEFAULT_SETTINGS, sanitizeSettings } from '../src/core/settings.ts';
import { formatDateHeader, formatRelativeTime, formatTime } from '../src/core/dateFormat.ts';
import { formatTtlLabel, formatTtlShort } from '../src/core/config.ts';
import { errorMessage } from '../src/core/utils.ts';

function placeholders(template: string): string[] {
  return [...template.matchAll(/\{(\w+)\}/g)].map((m) => m[1]).sort();
}

afterEach(() => {
  setActiveLocale('en');
});

describe('i18n', () => {
  it('en and fa catalogs have the same keys and placeholders', () => {
    const enKeys = Object.keys(en).sort();
    const faKeys = Object.keys(fa).sort();
    assert.deepEqual(faKeys, enKeys);
    for (const key of enKeys as (keyof typeof en)[]) {
      assert.ok(en[key].trim().length > 0, `empty en value: ${key}`);
      assert.ok(fa[key].trim().length > 0, `empty fa value: ${key}`);
      assert.deepEqual(
        placeholders(fa[key]),
        placeholders(en[key]),
        `placeholder mismatch for ${key}`
      );
    }
  });

  it('locale metadata drives language validation and direction', () => {
    assert.equal(LANGUAGES.length, 2);
    assert.equal(isLanguage('en'), true);
    assert.equal(isLanguage('fa'), true);
    assert.equal(isLanguage('de'), false);
    assert.equal(languageDirection('en'), 'ltr');
    assert.equal(languageDirection('fa'), 'rtl');
    assert.equal(localeTag('en'), 'en-US');
    assert.equal(localeTag('fa'), 'fa-IR');
  });

  it('translateIn interpolates string and localized number params', () => {
    assert.equal(translateIn('en', 'sidebar.pinnedToast', { room: 'test' }), 'Pinned test');
    assert.equal(translateIn('fa', 'sidebar.pinnedToast', { room: 'اتاق' }), 'اتاق سنجاق شد');
    assert.equal(translateIn('en', 'members.countOther', { count: 3 }), '3 members');
    assert.equal(translateIn('fa', 'members.countOther', { count: 3 }), '۳ عضو');
    // Missing params are left as placeholders rather than becoming "undefined".
    assert.equal(translateIn('en', 'sidebar.pinnedToast', {}), 'Pinned {room}');
  });

  it('plural helper picks the singular English form and keeps Persian phrasing', () => {
    assert.equal(translatePluralIn('en', 'members.countOne', 'members.countOther', 1), '1 member');
    assert.equal(translatePluralIn('en', 'members.countOne', 'members.countOther', 4), '4 members');
    assert.equal(
      translatePluralIn('fa', 'members.countOne', 'members.countOther', 1),
      translatePluralIn('fa', 'members.countOne', 'members.countOther', 4).replace('۴', '۱')
    );
  });

  it('formatNumber respects the locale', () => {
    assert.equal(formatNumber(1234, 'en'), '1,234');
    assert.equal(formatNumber(1234, 'fa'), '۱٬۲۳۴');
  });

  it('settings default to English and validate the language field', () => {
    assert.equal(DEFAULT_SETTINGS.language, 'en');
    assert.equal(sanitizeSettings({}).language, 'en');
    assert.equal(sanitizeSettings({ ...DEFAULT_SETTINGS, language: 'fa' }).language, 'fa');
    assert.equal(sanitizeSettings({ ...DEFAULT_SETTINGS, language: 'bogus' as never }).language, 'en');
    assert.equal(sanitizeSettings({ language: 'fa' }).language, 'en');
  });

  it('date, relative time, and TTL labels follow the chosen language', () => {
    assert.equal(formatDateHeader(Date.now(), 'en'), 'Today');
    assert.equal(formatDateHeader(Date.now(), 'fa'), 'امروز');
    assert.equal(formatRelativeTime(Date.now() - 10_000, 'en'), 'now');
    assert.equal(formatRelativeTime(Date.now() - 10_000, 'fa'), 'اکنون');
    assert.notEqual(formatTime(Date.parse('2026-01-15T14:05:00Z'), '24h', 'fa'), '');
    assert.equal(formatTtlLabel(0, 'en'), 'Forever');
    assert.equal(formatTtlLabel(0, 'fa'), 'همیشه');
    assert.equal(formatTtlLabel(1440, 'en'), '1 day');
    assert.equal(formatTtlLabel(1440, 'fa'), '۱ روز');
    assert.equal(formatTtlShort(120, 'en'), '2h');
    assert.equal(formatTtlShort(120, 'fa'), translateIn('fa', 'ttl.shortHours', { count: 2 }));
  });

  it('errorMessage translates known API error codes in the active locale', () => {
    const apiErr = Object.assign(new Error('Invalid password.'), {
      name: 'ApiError',
      code: 'INVALID_PASSWORD',
      payload: {},
    });
    assert.equal(errorMessage(apiErr, 'fallback'), 'Invalid password.');
    setActiveLocale('fa');
    assert.equal(
      errorMessage(apiErr, 'fallback'),
      translateIn('fa', 'apiError.INVALID_PASSWORD')
    );

    const sized = Object.assign(new Error('too long'), {
      name: 'ApiError',
      code: 'MESSAGE_TOO_LONG',
      payload: { params: { stored: 10, max: 20 } },
    });
    assert.match(errorMessage(sized, 'fallback'), /۱۰/);
    assert.match(errorMessage(sized, 'fallback'), /۲۰/);

    const unknown = Object.assign(new Error('raw server text'), {
      name: 'ApiError',
      payload: {},
    });
    assert.equal(errorMessage(unknown, 'localized fallback'), 'localized fallback');
  });
});
