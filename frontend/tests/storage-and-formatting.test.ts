import { describe, it, beforeEach } from 'node:test';
import assert from 'node:assert/strict';

// Minimal in-memory localStorage mock for Node
class MemoryStorage {
  private map = new Map<string, string>();
  throwOnSet = false;
  get length() {
    return this.map.size;
  }
  clear() {
    this.map.clear();
  }
  getItem(k: string) {
    return this.map.has(k) ? this.map.get(k)! : null;
  }
  setItem(k: string, v: string) {
    if (this.throwOnSet) throw new Error('QuotaExceededError');
    this.map.set(k, String(v));
  }
  removeItem(k: string) {
    this.map.delete(k);
  }
  key(i: number) {
    return Array.from(this.map.keys())[i] ?? null;
  }
}

const mockStorage = new MemoryStorage();
Object.defineProperty(globalThis, 'localStorage', {
  value: mockStorage,
  configurable: true,
});
Object.defineProperty(globalThis, 'window', {
  value: { MASTUR_CONFIG: { storagePrefix: 'mastur:/:' } },
  configurable: true,
});

const {
  KEYS,
  readString,
  writeString,
  removeKey,
  readJson,
  writeJson,
  getOrCreateDeviceId,
  getKdfParams,
  setKdfParams,
  getKdfSalt,
  setKdfSalt,
  generateKdfSalt,
  clearProfileStorage,
  estimateStorageUsage,
} = await import('../src/core/storage.ts');

import {
  safeHref,
  isBigEmoji,
  extractMediaFromText,
  renderRichText,
} from '../src/core/richText.ts';

import {
  parseServerDate,
  formatTime,
  formatDateHeader,
  formatRelativeTime,
  dateKey,
} from '../src/core/dateFormat.ts';

import {
  stringToColorIndex,
  stringToColor,
  stringToEmoji,
  roomBackdropColor,
} from '../src/core/colors.ts';

import {
  DEFAULT_SETTINGS,
  SIDEBAR_WIDTH_MAX,
  SIDEBAR_WIDTH_MIN,
  sanitizeSettings,
} from '../src/core/settings.ts';

import {
  encryptedEnvelopeBytes,
  maxPlaintextBytesForStoredLimit,
  utf8ByteLength,
} from '../src/core/config.ts';

describe('Section 2: Storage, Formatting & Pure UI Helpers', () => {
  beforeEach(() => {
    mockStorage.clear();
    mockStorage.throwOnSet = false;
  });

  // ── storage.ts (10 tests) ─────────────────────────────────────────────────
  describe('storage.ts', () => {
    it('1. readString / writeString / removeKey lifecycle', () => {
      assert.equal(readString('k'), null);
      assert.equal(writeString('k', 'val'), true);
      assert.equal(readString('k'), 'val');
      removeKey('k');
      assert.equal(readString('k'), null);
    });

    it('2. writeString returns false on storage quota error', () => {
      mockStorage.throwOnSet = true;
      assert.equal(writeString('k', 'big'), false);
    });

    it('3. readJson / writeJson round-trips objects', () => {
      assert.equal(writeJson('obj', { a: 1, b: 'مستور' }), true);
      assert.deepEqual(readJson('obj', {}), { a: 1, b: 'مستور' });
    });

    it('4. readJson returns fallback on corrupt JSON', () => {
      writeString('bad', '{not-json');
      assert.deepEqual(readJson('bad', { ok: false }), { ok: false });
    });

    it('5. getOrCreateDeviceId generates and persists a hex ID', () => {
      const id1 = getOrCreateDeviceId();
      const id2 = getOrCreateDeviceId();
      assert.match(id1, /^[0-9a-f]{32}$/);
      assert.equal(id1, id2);
    });

    it('6. getKdfParams rejects missing or corrupt parameters', () => {
      assert.throws(() => getKdfParams());
      writeString(KEYS.kdfParams, '{"iterations":"oops"}');
      assert.throws(() => getKdfParams());
    });

    it('7. setKdfParams persists valid custom params', () => {
      setKdfParams({ iterations: 50000, hasher: 'SHA256' });
      assert.deepEqual(getKdfParams(), { iterations: 50000, hasher: 'SHA256' });
    });

    it('8. getKdfSalt / setKdfSalt / generateKdfSalt work correctly', () => {
      assert.equal(getKdfSalt(), null);
      const salt = generateKdfSalt();
      assert.match(salt, /^[0-9a-f]{32}$/);
      setKdfSalt(salt);
      assert.equal(getKdfSalt(), salt);
    });

    it('9. clearProfileStorage removes profile metadata and deviceId', () => {
      getOrCreateDeviceId();
      writeString(KEYS.profile, 'enc-profile');
      writeString(KEYS.localKey, 'enc-local-key');
      writeString(KEYS.rooms, 'enc-rooms');
      writeString(KEYS.kdfSalt, 'salt');
      writeString(KEYS.settings, '{"sidebarWidth":400}');
      writeString(KEYS.roomSenders, '{"room":["alice"]}');
      writeString(KEYS.senderEmojis, '{"room":{"alice":"🦊"}}');
      writeString(KEYS.roomMembersFetched, '{"room":true}');
      writeString(KEYS.emojiUsage, '{"🔥":2}');
      writeString(KEYS.emojiBar, '1');
      clearProfileStorage();
      assert.equal(readString(KEYS.profile), null);
      assert.equal(readString(KEYS.localKey), null);
      assert.equal(readString(KEYS.rooms), null);
      assert.equal(readString(KEYS.kdfSalt), null);
      assert.equal(readString(KEYS.settings), null);
      assert.equal(readString(KEYS.roomSenders), null);
      assert.equal(readString(KEYS.senderEmojis), null);
      assert.equal(readString(KEYS.roomMembersFetched), null);
      assert.equal(readString(KEYS.emojiUsage), null);
      assert.equal(readString(KEYS.emojiBar), null);
      assert.equal(readString(KEYS.deviceId), null);
    });

    it('10. estimateStorageUsage calculates byte usage from localStorage', async () => {
      writeString('abc', '12345');
      const est = await estimateStorageUsage();
      assert.ok(est.usedBytes >= 16);
      assert.ok(est.quotaBytes > 0);
    });
  });

  // ── richText.ts (15 tests) ────────────────────────────────────────────────
  describe('richText.ts', () => {
    it('11. safeHref allows http, https, and mailto URLs', () => {
      assert.equal(safeHref('https://example.com'), 'https://example.com');
      assert.equal(safeHref('http://example.com/a?b=1'), 'http://example.com/a?b=1');
      assert.equal(safeHref('mailto:test@example.com'), 'mailto:test@example.com');
    });

    it('12. safeHref blocks javascript:, data:, and empty URLs', () => {
      assert.equal(safeHref('javascript:alert(1)'), null);
      assert.equal(safeHref('data:text/html,<script>alert(1)</script>'), null);
      assert.equal(safeHref('   '), null);
    });

    it('13. renderRichText escapes <script> tags (XSS protection)', () => {
      const html = renderRichText('<script>alert(1)</script>');
      assert.ok(!html.includes('<script>'));
      assert.ok(html.includes('&lt;script&gt;'));
    });

    it('14. renderRichText strips attributes from allowed tags', () => {
      const html = renderRichText('<b onclick="alert(1)">hi</b>');
      assert.equal(html, '<b>hi</b>');
    });

    it('15. renderRichText renders bold, italic, and strikethrough markdown', () => {
      const html = renderRichText('**bold** *italic* ~~old~~');
      assert.ok(html.includes('<strong>bold</strong>'));
      assert.ok(html.includes('<em>italic</em>'));
      assert.ok(html.includes('<del>old</del>'));
    });

    it('16. renderRichText renders inline code and fenced code blocks', () => {
      const inline = renderRichText('use `const x = 1`');
      assert.ok(inline.includes('<code class="inline-code">const x = 1</code>'));
      const block = renderRichText('```js\nconst a = 2;\n```');
      assert.ok(block.includes('<span class="code-lang">js</span>'));
      assert.ok(block.includes('<pre><code>const a = 2;</code></pre>'));
    });

    it('17. renderRichText renders unordered lists and blockquotes', () => {
      const list = renderRichText('- one\n- two');
      assert.ok(list.includes('<ul><li>one</li><li>two</li></ul>'));
      const quote = renderRichText('> quoted');
      assert.ok(quote.includes('<blockquote>quoted</blockquote>'));
    });

    it('18. renderRichText renders safe markdown links and rejects javascript links', () => {
      const ok = renderRichText('[site](https://example.com)');
      assert.ok(ok.includes('href="https://example.com"'));
      const bad = renderRichText('[xss](javascript:alert(1))');
      assert.ok(!bad.includes('href="javascript:'));
    });

    it('19. renderRichText converts ASCII and Persian emoticons', () => {
      assert.ok(renderRichText(':)').includes('🙂'));
      assert.ok(renderRichText(':دی').includes('😁'));
      assert.ok(renderRichText('<3').includes('❤️'));
    });

    it('20. renderRichText highlights search query', () => {
      const html = renderRichText('hello mastur chat', { highlightQuery: 'mastur' });
      assert.ok(html.includes('<mark class="search-hl">mastur</mark>'));
    });

    it('20b. renderRichText highlight leaves tags intact', () => {
      const html = renderRichText('**strong** word', { highlightQuery: 'strong' });
      assert.ok(html.includes('<strong><mark class="search-hl">strong</mark></strong>'));
    });

    it('20c. renderRichText highlight does not corrupt HTML entities', () => {
      const amp = renderRichText('a & b', { highlightQuery: 'amp' });
      assert.equal(amp, 'a &amp; b');
      const lt = renderRichText('x < y', { highlightQuery: 'lt' });
      assert.equal(lt, 'x &lt; y');
      const ampersand = renderRichText('a & b', { highlightQuery: '&' });
      assert.equal(ampersand, 'a <mark class="search-hl">&amp;</mark> b');
      const crossEntity = renderRichText('a&b', { highlightQuery: 'a&b' });
      assert.equal(crossEntity, '<mark class="search-hl">a&amp;b</mark>');
    });

    it('21. renderRichText plain mode escapes HTML and disables markdown', () => {
      const html = renderRichText('**bold**\n<b>hi</b>', { richText: false });
      assert.equal(html, '**bold**<br>&lt;b&gt;hi&lt;/b&gt;');
    });

    it('22. isBigEmoji returns true for 1–3 emojis and false for text', () => {
      assert.equal(isBigEmoji('🔥'), true);
      assert.equal(isBigEmoji('🔒🛡️'), true);
      assert.equal(isBigEmoji('hello'), false);
      assert.equal(isBigEmoji('خوب'), false);
      assert.equal(isBigEmoji(''), false);
      assert.equal(isBigEmoji('😀😁😂🤣'), false);
    });

    it('23. extractMediaFromText separates images, audio, and video URLs', () => {
      const res = extractMediaFromText(
        'Check https://ex.com/a.png https://ex.com/b.mp3 https://ex.com/c.mp4 done'
      );
      assert.equal(res.images.length, 1);
      assert.equal(res.audios.length, 1);
      assert.equal(res.videos.length, 1);
      assert.equal(res.remainingText, 'Check done');
    });

    it('24. extractMediaFromText deduplicates repeated media URLs', () => {
      const res = extractMediaFromText('https://ex.com/a.png https://ex.com/a.png');
      assert.equal(res.images.length, 1);
    });

    it('25. extractMediaFromText ignores unsafe media URLs', () => {
      const res = extractMediaFromText('[img](javascript:alert(1))');
      assert.equal(res.images.length, 0);
    });
  });

  // ── dateFormat.ts & colors.ts (10 tests) ──────────────────────────────────
  describe('dateFormat.ts & colors.ts', () => {
    it('26. parseServerDate parses ISO offsets, UTC Z, numbers, and Dates', () => {
      const fromUtc = parseServerDate('2026-01-15T12:30:00Z');
      assert.equal(fromUtc, Date.parse('2026-01-15T12:30:00Z'));
      const fromOffset = parseServerDate('2026-01-15T16:00:00+03:30');
      assert.equal(fromOffset, Date.parse('2026-01-15T12:30:00Z'));
      assert.equal(parseServerDate(12345), 12345);
      const d = new Date('2026-01-15T12:30:00Z');
      assert.equal(parseServerDate(d), d.getTime());
    });

    it('27. parseServerDate falls back cleanly on invalid input', () => {
      const ts = parseServerDate('not-a-date');
      assert.equal(Number.isNaN(ts), false);
    });

    it('28. formatTime formats 24h and 12h and handles NaN', () => {
      const ts = Date.parse('2026-01-15T14:05:00Z');
      assert.ok(formatTime(ts, '24h').length > 0);
      assert.ok(formatTime(ts, '12h').length > 0);
      assert.equal(formatTime(Number.NaN), '');
    });

    it('29. formatDateHeader returns Today and Yesterday appropriately', () => {
      assert.equal(formatDateHeader(Date.now()), 'Today');
      assert.equal(formatDateHeader(Date.now() - 86400000), 'Yesterday');
    });

    it('30. formatRelativeTime returns "now" for recent timestamps and "" for 0', () => {
      assert.equal(formatRelativeTime(0), '');
      assert.equal(formatRelativeTime(Date.now() - 10_000), 'now');
    });

    it('31. dateKey returns YYYY-MM-DD', () => {
      const key = dateKey(new Date(2026, 0, 5).getTime());
      assert.equal(key, '2026-01-05');
    });

    it('32. stringToColorIndex is deterministic and in range 0..9', () => {
      const idx = stringToColorIndex('alice');
      assert.equal(idx, stringToColorIndex('alice'));
      assert.ok(idx >= 0 && idx < 10);
    });

    it('33. stringToColor returns CSS custom property token', () => {
      assert.match(stringToColor('bob'), /^var\(--u-color-\d\)$/);
    });

    it('34. stringToEmoji is deterministic and non-empty', () => {
      const e1 = stringToEmoji('mastur');
      assert.equal(e1, stringToEmoji('mastur'));
      assert.ok(e1.length > 0);
    });

    it('35. roomBackdropColor returns distinct hex colors for light vs dark', () => {
      const light = roomBackdropColor('general', false);
      const dark = roomBackdropColor('general', true);
      assert.match(light, /^#[0-9a-f]{6}$/i);
      assert.match(dark, /^#[0-9a-f]{6}$/i);
      assert.notEqual(light, dark);
    });
  });

  describe('settings.ts', () => {
    it('36. sanitizeSettings keeps cache toggle, dynamic/60s polling, and sidebar bounds', () => {
      const base = DEFAULT_SETTINGS;
      assert.equal(sanitizeSettings({ ...base, cacheMessages: false }).cacheMessages, false);
      assert.equal(sanitizeSettings({ ...base, cacheMessages: true }).cacheMessages, true);
      assert.equal(sanitizeSettings({}).pollingMs, 'dynamic');
      assert.equal(sanitizeSettings({ ...base, pollingMs: 'dynamic' }).pollingMs, 'dynamic');
      assert.equal(sanitizeSettings({ ...base, pollingMs: 3000 }).pollingMs, 3000);
      assert.equal(sanitizeSettings({ ...base, pollingMs: 60000 }).pollingMs, 60000);
      assert.equal(sanitizeSettings({ ...base, pollingMs: 'bogus' as never }).pollingMs, 'dynamic');
      assert.equal(sanitizeSettings({ ...base, sidebarWidth: 10000 }).sidebarWidth, SIDEBAR_WIDTH_MAX);
      assert.equal(sanitizeSettings({ ...base, sidebarWidth: 1 }).sidebarWidth, SIDEBAR_WIDTH_MIN);
      assert.equal(sanitizeSettings({ cacheMessages: false }).cacheMessages, DEFAULT_SETTINGS.cacheMessages);
    });
  });

  describe('message envelope budget', () => {
    it('37. derives the 1487-byte plaintext budget from the 2048 envelope cap', () => {
      assert.equal(encryptedEnvelopeBytes(1487), 2048);
      assert.ok(encryptedEnvelopeBytes(1488) > 2048);
      assert.equal(maxPlaintextBytesForStoredLimit(2048), 1487);
      assert.equal(utf8ByteLength('سلام'), 8);
    });
  });
});
