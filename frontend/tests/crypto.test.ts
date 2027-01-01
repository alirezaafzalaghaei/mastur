import { describe, it, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import {
  KDF_CURRENT,
  ROOM_KDF_ITERATIONS,
  clearCryptoCaches,
  sha256Hex,
  roomIdHash,
  deriveRoomKeyBytes,
  getRoomKey,
  deriveRoomAuth,
  deriveProfileMek,
  exportKeyBytes,
  createLocalKey,
  importLocalKey,
  exportLocalKeyB64,
  encrypt,
  decrypt,
  encryptRoomMessage,
  decryptRoomMessage,
  randomId,
} from '../src/core/crypto.ts';
import { encodeProfileBackup, decodeProfileBackup, buildBackupFilename } from '../src/core/backup.ts';

function b64ToBytes(b64: string): Uint8Array {
  const bin = atob(b64);
  const out = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
  return out;
}

function bytesToB64(bytes: Uint8Array): string {
  let bin = '';
  for (let i = 0; i < bytes.length; i++) bin += String.fromCharCode(bytes[i]);
  return btoa(bin);
}

function bytesToHex(bytes: Uint8Array): string {
  return Array.from(bytes, (b) => b.toString(16).padStart(2, '0')).join('');
}

describe('Section 1: Client-Side Cryptography', () => {
  beforeEach(() => {
    clearCryptoCaches();
  });

  // ── Key derivation (8 tests) ──────────────────────────────────────────────
  describe('Key derivation (PBKDF2)', () => {
    it('1. exposes expected KDF constants', () => {
      assert.deepEqual(KDF_CURRENT, { iterations: 100000, hasher: 'SHA256' });
      assert.equal(ROOM_KDF_ITERATIONS, 50000);
    });

    it('2. deriveRoomKeyBytes is deterministic and 32 bytes', async () => {
      const a = await deriveRoomKeyBytes('alpha', 'secret123');
      const b = await deriveRoomKeyBytes('alpha', 'secret123');
      assert.equal(a.length, 32);
      assert.equal(bytesToHex(a), bytesToHex(b));
    });

    it('3. deriveRoomKeyBytes produces distinct keys for different rooms', async () => {
      const a = await deriveRoomKeyBytes('room-a', 'same-pass');
      const b = await deriveRoomKeyBytes('room-b', 'same-pass');
      assert.notEqual(bytesToHex(a), bytesToHex(b));
    });

    it('4. deriveRoomKeyBytes produces distinct keys for different passwords', async () => {
      const a = await deriveRoomKeyBytes('room-a', 'pass-1');
      const b = await deriveRoomKeyBytes('room-a', 'pass-2');
      assert.notEqual(bytesToHex(a), bytesToHex(b));
    });

    it('5. deriveRoomAuth is domain-separated from room encryption key', async () => {
      const keyHex = bytesToHex(await deriveRoomKeyBytes('alpha', 'secret123'));
      const authHex = await deriveRoomAuth('alpha', 'secret123');
      assert.equal(authHex.length, 64);
      assert.match(authHex, /^[0-9a-f]{64}$/);
      assert.notEqual(authHex, keyHex);
    });

    it('6. getRoomKey caches keys and clearCryptoCaches clears them', async () => {
      const k1 = await getRoomKey('cache-room', 'pw');
      const k2 = await getRoomKey('cache-room', 'pw');
      assert.equal(k1, k2);
      clearCryptoCaches();
      const k3 = await getRoomKey('cache-room', 'pw');
      assert.notEqual(k1, k3);
    });

    it('7. deriveProfileMek supports custom iterations', async () => {
      const k1 = await deriveProfileMek('pass', 'salt-1', { iterations: 1000, hasher: 'SHA256' });
      const k2 = await deriveProfileMek('pass', 'salt-1', { iterations: 2000, hasher: 'SHA256' });
      const b1 = bytesToHex(await exportKeyBytes(k1));
      const b2 = bytesToHex(await exportKeyBytes(k2));
      assert.equal(b1.length, 64);
      assert.equal(b2.length, 64);
      assert.notEqual(b1, b2);
    });

    it('8. deriveProfileMek handles empty, long, and Unicode/Persian passwords', async () => {
      const empty = await deriveProfileMek('', 'salt', { iterations: 1000, hasher: 'SHA256' });
      const longPw = await deriveProfileMek('x'.repeat(2048), 'salt', { iterations: 1000, hasher: 'SHA256' });
      const fa = await deriveProfileMek('مستور🔐رمز', 'نمک', { iterations: 1000, hasher: 'SHA256' });
      assert.equal((await exportKeyBytes(empty)).length, 32);
      assert.equal((await exportKeyBytes(longPw)).length, 32);
      assert.equal((await exportKeyBytes(fa)).length, 32);
    });
  });

  // ── Encrypt-then-MAC (14 tests) ───────────────────────────────────────────
  describe('AES-256-CBC + HMAC-SHA256 Encrypt-then-MAC', () => {
    const fastKdf = { iterations: 1000, hasher: 'SHA256' as const };

    it('9. round-trips ASCII plaintext', async () => {
      const key = await deriveProfileMek('pw', 'salt', fastKdf);
      const ct = await encrypt('hello mastur', key);
      assert.equal(await decrypt(ct, key), 'hello mastur');
    });

    it('10. round-trips Persian/RTL plaintext', async () => {
      const key = await deriveProfileMek('pw', 'salt', fastKdf);
      const msg = 'سلام دنیا! مستور پیام‌رسان امن است.';
      assert.equal(await decrypt(await encrypt(msg, key), key), msg);
    });

    it('11. round-trips emoji and surrogate pairs', async () => {
      const key = await deriveProfileMek('pw', 'salt', fastKdf);
      const msg = '🔒🛡️🚀✨👨‍👩‍👧‍👦🇮🇷';
      assert.equal(await decrypt(await encrypt(msg, key), key), msg);
    });

    it('12. round-trips empty string', async () => {
      const key = await deriveProfileMek('pw', 'salt', fastKdf);
      assert.equal(await decrypt(await encrypt('', key), key), '');
    });

    it('13. round-trips complex JSON payloads', async () => {
      const key = await deriveProfileMek('pw', 'salt', fastKdf);
      const payload = JSON.stringify({ text: 'hi', replyTo: 42, tags: ['a', 'ب'], nested: { ok: true } });
      assert.equal(await decrypt(await encrypt(payload, key), key), payload);
    });

    it('14. round-trips large payloads (100 KB)', async () => {
      const key = await deriveProfileMek('pw', 'salt', fastKdf);
      const big = 'A'.repeat(100_000);
      assert.equal(await decrypt(await encrypt(big, key), key), big);
    });

    it('15. produces different ciphertext (fresh IV) on repeated encryption', async () => {
      const key = await deriveProfileMek('pw', 'salt', fastKdf);
      const c1 = await encrypt('same text', key);
      const c2 = await encrypt('same text', key);
      assert.notEqual(c1, c2);
      assert.notEqual(bytesToHex(b64ToBytes(c1).subarray(0, 16)), bytesToHex(b64ToBytes(c2).subarray(0, 16)));
    });

    it('16. rejects decryption with wrong key', async () => {
      const k1 = await deriveProfileMek('pw1', 'salt', fastKdf);
      const k2 = await deriveProfileMek('pw2', 'salt', fastKdf);
      const ct = await encrypt('secret', k1);
      await assert.rejects(() => decrypt(ct, k2), /MAC verification failed/);
    });

    it('17. rejects tampered ciphertext byte', async () => {
      const key = await deriveProfileMek('pw', 'salt', fastKdf);
      const raw = b64ToBytes(await encrypt('integrity check', key));
      raw[20] ^= 0xff;
      await assert.rejects(() => decrypt(bytesToB64(raw), key), /MAC verification failed/);
    });

    it('18. rejects tampered IV byte', async () => {
      const key = await deriveProfileMek('pw', 'salt', fastKdf);
      const raw = b64ToBytes(await encrypt('iv check', key));
      raw[0] ^= 0x01;
      await assert.rejects(() => decrypt(bytesToB64(raw), key), /MAC verification failed/);
    });

    it('19. rejects tampered HMAC byte', async () => {
      const key = await deriveProfileMek('pw', 'salt', fastKdf);
      const raw = b64ToBytes(await encrypt('mac check', key));
      raw[raw.length - 1] ^= 0x80;
      await assert.rejects(() => decrypt(bytesToB64(raw), key), /MAC verification failed/);
    });

    it('20. rejects empty envelope', async () => {
      const key = await deriveProfileMek('pw', 'salt', fastKdf);
      await assert.rejects(() => decrypt('', key), /Unsupported message format/);
    });

    it('21. rejects truncated payload shorter than IV+block+MAC', async () => {
      const key = await deriveProfileMek('pw', 'salt', fastKdf);
      const tooShort = bytesToB64(new Uint8Array(63));
      await assert.rejects(() => decrypt(tooShort, key), /Corrupted ciphertext/);
    });

    it('22. rejects malformed base64 envelope', async () => {
      const key = await deriveProfileMek('pw', 'salt', fastKdf);
      await assert.rejects(() => decrypt('!!!not-base64!!!', key));
    });
  });

  // ── Room hashing (6 tests) ────────────────────────────────────────────────
  describe('Room hashing (SHA-256)', () => {
    it('23. sha256Hex returns known SHA-256 digest for empty string', async () => {
      assert.equal(
        await sha256Hex(''),
        'e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855'
      );
    });

    it('24. sha256Hex returns known SHA-256 digest for "abc"', async () => {
      assert.equal(
        await sha256Hex('abc'),
        'ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad'
      );
    });

    it('25. roomIdHash is deterministic 64-char lowercase hex', async () => {
      const h1 = await roomIdHash('general');
      const h2 = await roomIdHash('general');
      assert.equal(h1, h2);
      assert.match(h1, /^[0-9a-f]{64}$/);
    });

    it('26. roomIdHash trims leading and trailing whitespace', async () => {
      assert.equal(await roomIdHash('  general  '), await roomIdHash('general'));
    });

    it('27. roomIdHash is case-sensitive', async () => {
      assert.notEqual(await roomIdHash('General'), await roomIdHash('general'));
    });

    it('28. roomIdHash handles Persian room names', async () => {
      const h = await roomIdHash('اتاق-امن');
      assert.match(h, /^[0-9a-f]{64}$/);
      assert.notEqual(h, await roomIdHash('اتاق-دیگر'));
    });
  });

  // ── Room messaging, randomId & profile backup crypto (12 tests) ───────────
  describe('Room messaging, randomId & profile backup crypto', () => {
    it('29. encryptRoomMessage / decryptRoomMessage round-trip', async () => {
      const ct = await encryptRoomMessage('secret-room', 'p@ss!', 'hello room');
      assert.equal(await decryptRoomMessage('secret-room', 'p@ss!', ct), 'hello room');
    });

    it('30. decryptRoomMessage fails with wrong password', async () => {
      const ct = await encryptRoomMessage('secret-room', 'correct', 'msg');
      await assert.rejects(() => decryptRoomMessage('secret-room', 'wrong', ct), /MAC verification failed/);
    });

    it('31. decryptRoomMessage fails with wrong room name (cross-room isolation)', async () => {
      const ct = await encryptRoomMessage('room-1', 'shared-pw', 'msg');
      await assert.rejects(() => decryptRoomMessage('room-2', 'shared-pw', ct), /MAC verification failed/);
    });

    it('32. ciphertext does not contain plaintext substring', async () => {
      const secret = 'TOP_SECRET_CANARY_TOKEN_987654';
      const ct = await encryptRoomMessage('canary', 'pw', secret);
      assert.equal(ct.includes(secret), false);
    });

    it('33. randomId defaults to 12 bytes (24 hex chars)', () => {
      const id = randomId();
      assert.match(id, /^[0-9a-f]{24}$/);
    });

    it('34. randomId respects custom byte length', () => {
      assert.match(randomId(16), /^[0-9a-f]{32}$/);
      assert.match(randomId(4), /^[0-9a-f]{8}$/);
    });

    it('35. randomId produces unique values across 100 calls', () => {
      const ids = new Set(Array.from({ length: 100 }, () => randomId()));
      assert.equal(ids.size, 100);
    });

    it('36. exportKeyBytes returns a 32-byte Uint8Array for AES-256 key', async () => {
      const key = await getRoomKey('export-room', 'pw');
      const raw = await exportKeyBytes(key);
      assert.ok(raw instanceof Uint8Array);
      assert.equal(raw.length, 32);
    });

    it('36b. wrapped local key round-trips and encrypts/decrypts local stores', async () => {
      const { key, raw } = await createLocalKey();
      const imported = await importLocalKey(raw);
      assert.equal(await exportLocalKeyB64(imported), raw);
      const cipher = await encrypt('local-only secret', key);
      assert.equal(cipher.includes('local-only'), false);
      assert.equal(await decrypt(cipher, imported), 'local-only secret');
    });

    it('37. profile backup export/import round-trip preserves real fields and KDF metadata', async () => {
      const salt = 'profile-salt-hex';
      const kdf = { iterations: 1000, hasher: 'SHA256' as const };
      const mek = await deriveProfileMek('my-passphrase', salt, kdf);
      const profile = { name: 'مستور', emoji: '🦊', createdAt: 1700000000000 };
      const backup = encodeProfileBackup({
        ts: 1700000000000,
        deviceId: '0123456789abcdef0123456789abcdef',
        profile: await encrypt(JSON.stringify(profile), mek),
        profileCheck: await encrypt('mastur-profile-ok', mek),
        kdf,
        kdfSalt: salt,
        localKey: 'wrapped-local-key',
        rooms: null,
        starred: null,
      });
      const decoded = decodeProfileBackup(backup);
      assert.equal(decoded.ok, true);
      if (!decoded.ok) return;
      assert.equal('v' in decoded.payload, false);
      assert.equal(decoded.payload.kdfSalt, salt);
      assert.equal(decoded.payload.deviceId, '0123456789abcdef0123456789abcdef');
      assert.equal(decoded.payload.localKey, 'wrapped-local-key');
      assert.deepEqual(decoded.payload.kdf, kdf);

      const restoredMek = await deriveProfileMek('my-passphrase', decoded.payload.kdfSalt, decoded.payload.kdf);
      const restored = JSON.parse(await decrypt(decoded.payload.profile, restoredMek));
      assert.deepEqual(restored, profile);
      assert.equal(await decrypt(decoded.payload.profileCheck, restoredMek), 'mastur-profile-ok');
    });

    it('37b. profile backup requires a wrapped local key and rejects unbounded KDF iterations and device IDs', () => {
      const base = {
        ts: 1700000000000,
        deviceId: '0123456789abcdef0123456789abcdef',
        profile: 'cHJvZmlsZQ==',
        profileCheck: 'Y2hlY2s=',
        kdf: { iterations: 1000, hasher: 'SHA256' as const },
        kdfSalt: 'profile-salt-hex',
        localKey: 'wrapped-local-key',
        rooms: null,
        starred: null,
      };
      const missingLocalKey = decodeProfileBackup(
        encodeProfileBackup({ ...base, localKey: null as unknown as string })
      );
      assert.equal(missingLocalKey.ok, false);
      const tooManyIterations = decodeProfileBackup(
        encodeProfileBackup({ ...base, kdf: { iterations: 1e12, hasher: 'SHA256' } })
      );
      assert.equal(tooManyIterations.ok, false);
      const longDevice = decodeProfileBackup(
        encodeProfileBackup({ ...base, deviceId: 'a'.repeat(200) })
      );
      assert.equal(longDevice.ok, false);
      const shortDevice = decodeProfileBackup(
        encodeProfileBackup({ ...base, deviceId: 'abcdef01' })
      );
      assert.equal(shortDevice.ok, false);
      const badCharDevice = decodeProfileBackup(
        encodeProfileBackup({ ...base, deviceId: 'a'.repeat(31) + 'g' })
      );
      assert.equal(badCharDevice.ok, false);
      const tooLarge = decodeProfileBackup('A'.repeat(4 * 1024 * 1024 + 1));
      assert.equal(tooLarge.ok, false);
    });

    it('38. profile import rejects wrong passphrase', async () => {
      const mek = await deriveProfileMek('right', 'salt', { iterations: 1000, hasher: 'SHA256' });
      const data = await encrypt(JSON.stringify({ nickname: 'alice' }), mek);
      const wrongMek = await deriveProfileMek('wrong', 'salt', { iterations: 1000, hasher: 'SHA256' });
      await assert.rejects(() => decrypt(data, wrongMek), /MAC verification failed/);
    });

    it('39. profile import rejects tampered salt', async () => {
      const mek = await deriveProfileMek('pass', 'salt-a', { iterations: 1000, hasher: 'SHA256' });
      const data = await encrypt(JSON.stringify({ nickname: 'alice' }), mek);
      const wrongMek = await deriveProfileMek('pass', 'salt-b', { iterations: 1000, hasher: 'SHA256' });
      await assert.rejects(() => decrypt(data, wrongMek), /MAC verification failed/);
    });

    it('40. profile import rejects corrupted payload string', async () => {
      const mek = await deriveProfileMek('pass', 'salt', { iterations: 1000, hasher: 'SHA256' });
      await assert.rejects(() => decrypt('corrupted', mek));
    });

    it('41. backup filename includes sanitized profile name with date fallback', () => {
      assert.equal(buildBackupFilename('مستور', '2026-12-29'), 'mastur-backup-مستور-2026-12-29.mastur');
      assert.equal(buildBackupFilename('a/b:c*?', '2026-12-29'), 'mastur-backup-a-b-c-2026-12-29.mastur');
      assert.equal(buildBackupFilename('  ', '2026-12-29'), 'mastur-backup-2026-12-29.mastur');
      assert.equal(buildBackupFilename(null, '2026-12-29'), 'mastur-backup-2026-12-29.mastur');
    });
  });
});
