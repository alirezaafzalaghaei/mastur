<?php

declare(strict_types=1);

/**
 * Section 3: Database Layer & Dual SQLite / MariaDB Parity Tests
 *
 * Usage:
 *   php -d extension=pdo_mysql.so tests/db_parity_test.php
 *   (Also runs SQLite :memory: suite automatically when pdo_sqlite is loaded.)
 */

define('MASTUR_ROOT', dirname(__DIR__));
require_once MASTUR_ROOT . '/lib/db.php';
require_once MASTUR_ROOT . '/lib/messages.php';
require_once MASTUR_ROOT . '/lib/admin_settings.php';
require_once MASTUR_ROOT . '/lib/uploads.php';

$passed = 0;
$failed = 0;
$skipped = 0;

function assert_true(bool $cond, string $msg): void
{
    if (!$cond) {
        throw new RuntimeException("Assertion failed: $msg");
    }
}

function assert_same(mixed $expected, mixed $actual, string $msg): void
{
    if ($expected !== $actual) {
        throw new RuntimeException(
            "Assertion failed: $msg (expected " . var_export($expected, true) . ", got " . var_export($actual, true) . ")"
        );
    }
}

function run_test(string $label, callable $fn): void
{
    global $passed, $failed;
    try {
        $fn();
        $passed++;
        echo "  ✔ $label\n";
    } catch (Throwable $e) {
        $failed++;
        echo "  ✖ $label\n    → " . $e->getMessage() . "\n";
    }
}

function import_sql_file(PDO $pdo, string $file): void
{
    $sql = file_get_contents($file);
    if ($sql === false) {
        throw new RuntimeException("Could not read schema file: $file");
    }
    $sql = preg_replace('/^\s*--.*$/m', '', $sql) ?? $sql;
    foreach (explode(';', $sql) as $stmt) {
        $stmt = trim($stmt);
        if ($stmt !== '') {
            $pdo->exec($stmt);
        }
    }
}

function run_driver_suite(string $driverName, PDO $pdo, bool $expectSqlite): void
{
    echo "\n▶ Section 3 [$driverName]\n";

    // 1. Schema import
    run_test('1. schema import creates all 7 tables', function () use ($pdo, $expectSqlite): void {
        $schema = $expectSqlite ? MASTUR_ROOT . '/schema.sqlite.sql' : MASTUR_ROOT . '/schema.sql';
        import_sql_file($pdo, $schema);
        $tables = $expectSqlite
            ? $pdo->query("SELECT name FROM sqlite_master WHERE type='table'")->fetchAll(PDO::FETCH_COLUMN)
            : $pdo->query('SHOW TABLES')->fetchAll(PDO::FETCH_COLUMN);
        foreach (['chat_messages', 'chat_rooms', 'room_members', 'app_settings', 'pow_used', 'room_uploads', 'rate_limits'] as $t) {
            assert_true(in_array($t, $tables, true), "Missing table $t");
        }
    });

    // 2. db_is_sqlite detection
    run_test('2. db_is_sqlite() detects driver accurately', function () use ($pdo, $expectSqlite): void {
        assert_same($expectSqlite, db_is_sqlite($pdo), 'db_is_sqlite mismatch');
    });

    // 3. insert_message returns incrementing IDs
    $msg1 = 0;
    $msg2 = 0;
    run_test('3. insert_message() inserts and returns incrementing IDs', function () use ($pdo, &$msg1, &$msg2): void {
        $msg1 = insert_message($pdo, 'room_a', 'alice', '🦊', null, 'ct-1', 'dev-1', 'cid-1');
        $msg2 = insert_message($pdo, 'room_a', 'bob', '🐼', $msg1, 'ct-2', 'dev-2', 'cid-2');
        assert_true($msg1 > 0 && $msg2 > $msg1, 'Expected incrementing IDs');
    });

    // 4. duplicate client_id in same room deduplicates
    run_test('4. insert_message() deduplicates client_id in same room', function () use ($pdo, $msg1): void {
        $dup = insert_message($pdo, 'room_a', 'alice', '🦊', null, 'ct-1-dup', 'dev-1', 'cid-1');
        assert_same($msg1, $dup, 'Duplicate client_id should return original ID');
    });

    // 5. same client_id allowed in different room
    run_test('5. insert_message() allows same client_id in different room', function () use ($pdo, $msg1): void {
        $other = insert_message($pdo, 'room_b', 'alice', '🦊', null, 'ct-b', 'dev-1', 'cid-1');
        assert_true($other !== $msg1 && $other > 0, 'Same client_id in another room should insert');
    });

    // 6. empty client_id stored as NULL without colliding
    run_test('6. insert_message() allows multiple empty client_id messages', function () use ($pdo): void {
        $a = insert_message($pdo, 'room_a', 'alice', '🦊', null, 'ct-n1', 'dev-1', '');
        $b = insert_message($pdo, 'room_a', 'alice', '🦊', null, 'ct-n2', 'dev-1', '');
        assert_true($a > 0 && $b > 0 && $a !== $b, 'Empty client_id messages must not collide');
    });

    // 7. find_message_by_client_id
    run_test('7. find_message_by_client_id() returns ID or null', function () use ($pdo, $msg2): void {
        assert_same($msg2, find_message_by_client_id($pdo, 'room_a', 'cid-2'), 'Should find cid-2');
        assert_same(null, find_message_by_client_id($pdo, 'room_a', 'missing'), 'Should return null');
    });

    // 8–9. purge_expired_messages (expired, non-expired, ttl=0)
    run_test('8. purge_expired_messages() deletes expired and preserves fresh', function () use ($pdo): void {
        $pdo->prepare("INSERT INTO chat_rooms (room_hash, password_hash, ttl_minutes) VALUES (?, ?, ?)")
            ->execute(['ttl_room', 'auth_1', 60]);
        $oldId = insert_message($pdo, 'ttl_room', 'alice', '🦊', null, 'old', 'dev-1', 'ttl-old');
        $newId = insert_message($pdo, 'ttl_room', 'alice', '🦊', null, 'new', 'dev-1', 'ttl-new');
        $oldTs = db_format_timestamp($pdo, time() - 7200);
        $pdo->prepare("UPDATE chat_messages SET created_at = ? WHERE id = ?")->execute([$oldTs, $oldId]);

        $deleted = purge_expired_messages($pdo);
        assert_same(1, $deleted, 'Should delete 1 expired message');
        assert_same(null, find_message_by_client_id($pdo, 'ttl_room', 'ttl-old'), 'Old message gone');
        assert_same($newId, find_message_by_client_id($pdo, 'ttl_room', 'ttl-new'), 'Fresh message kept');
    });

    run_test('9. purge_expired_messages() keeps rooms with ttl_minutes = 0', function () use ($pdo): void {
        $pdo->prepare("INSERT INTO chat_rooms (room_hash, password_hash, ttl_minutes) VALUES (?, ?, ?)")
            ->execute(['forever_room', 'auth_2', 0]);
        $oldId = insert_message($pdo, 'forever_room', 'alice', '🦊', null, 'old', 'dev-1', 'f-old');
        $oldTs = db_format_timestamp($pdo, time() - 86400 * 365);
        $pdo->prepare("UPDATE chat_messages SET created_at = ? WHERE id = ?")->execute([$oldTs, $oldId]);

        assert_same(0, purge_expired_messages($pdo), 'ttl=0 messages must never be purged');
    });

    // 10. admin_settings upsert and types
    run_test('10. save_admin_settings() upserts and casts values properly', function () use ($pdo): void {
        $saved = save_admin_settings($pdo, [
            'allow_uploads' => false,
            'page_size' => 50,
            'ttl_options' => '0,60,120',
        ]);
        assert_same(false, $saved['allow_uploads'], 'Bool saved false');
        assert_same(50, $saved['page_size'], 'Int saved 50');
        assert_same('0,60,120', $saved['ttl_options'], 'String saved');
        assert_same(0, $saved['ttl_default'], 'Removed default falls back to first allowed lifetime');

        $rejected = false;
        try {
            save_admin_settings($pdo, ['ttl_options' => '0,60', 'ttl_default' => 120]);
        } catch (InvalidArgumentException $e) {
            $rejected = true;
        }
        assert_true($rejected, 'ttl_default outside ttl_options must be rejected');

        $rejected = false;
        try {
            save_admin_settings($pdo, ['ttl_default' => 60, 'ttl_max' => 30]);
        } catch (InvalidArgumentException $e) {
            $rejected = true;
        }
        assert_true($rejected, 'ttl_max below ttl_default must be rejected');

        $rejected = false;
        try {
            save_admin_settings($pdo, ['password_min' => 100, 'password_max' => 10]);
        } catch (InvalidArgumentException $e) {
            $rejected = true;
        }
        assert_true($rejected, 'password_min greater than password_max must be rejected');

        // Update again to verify upsert branch
        $updated = save_admin_settings($pdo, ['allow_uploads' => true, 'page_size' => 75]);
        assert_same(true, $updated['allow_uploads'], 'Bool updated true');
        assert_same(75, $updated['page_size'], 'Int updated 75');

        $noted = save_admin_settings($pdo, ['admin_note' => "  Line 1\r\nLine 2\rLine 3  "]);
        assert_same("Line 1\nLine 2\nLine 3", $noted['admin_note'], 'Admin note normalizes line endings and trims');
        $capped = save_admin_settings($pdo, ['admin_note' => str_repeat('a', 2100)]);
        assert_same(2000, mb_strlen($capped['admin_note'], 'UTF-8'), 'Admin note is capped at 2000 characters');
    });

    // 11. Timestamp helpers normalize cleanly
    run_test('11. db_format_timestamp() and db_timestamp_iso() normalize UTC', function () use ($pdo): void {
        $unix = 1768480200; // 2026-01-15T12:30:00Z
        $formatted = db_format_timestamp($pdo, $unix);
        $iso = db_timestamp_iso($formatted);
        assert_true(is_string($iso) && strtotime($iso) === $unix, 'Round-tripped ISO timestamp matches Unix time');
        assert_same('2026-01-15T12:30:00Z', $iso, 'Database timestamp converts to UTC ISO');
        assert_same(null, db_timestamp_iso(null), 'Null passthrough');
        assert_same('', db_timestamp_iso(''), 'Empty string passthrough');
    });

    // 12. Upload metadata and expiry purge
    run_test('12. record_room_upload()/purge_expired_uploads() delete expired files only', function () use ($pdo): void {
        if (!ensure_upload_dir()) {
            throw new RuntimeException('uploads directory is not writable');
        }
        $suffix = getmypid() . '_' . bin2hex(random_bytes(4));
        $expired = 'parity_expired_' . $suffix . '.bin';
        $fresh = 'parity_fresh_' . $suffix . '.bin';
        file_put_contents(upload_path($expired), 'expired');
        file_put_contents(upload_path($fresh), 'fresh');
        $pdo->exec("DELETE FROM chat_rooms WHERE room_hash = 'room_upload_a'");
        $pdo->exec("INSERT INTO chat_rooms (room_hash, password_hash, ttl_minutes) VALUES ('room_upload_a', 'hash', 0)");

        $ins = $pdo->prepare(
            "INSERT INTO room_uploads (filename, room_hash, expires_at) VALUES (?, ?, ?)"
        );
        $ins->execute([$expired, 'room_upload_a', db_format_timestamp($pdo, time() - 120)]);
        record_room_upload($pdo, $fresh, 'room_upload_a', 60);

        $purged = purge_expired_uploads($pdo);
        assert_true($purged >= 1, 'expired upload row should be purged');
        assert_true(!is_file(upload_path($expired)), 'expired upload file should be deleted');
        assert_true(is_file(upload_path($fresh)), 'fresh upload file should remain');

        $count = $pdo->prepare("SELECT COUNT(*) FROM room_uploads WHERE filename = ?");
        $count->execute([$expired]);
        assert_same(0, (int) $count->fetchColumn(), 'expired upload row should be gone');
        $count->execute([$fresh]);
        assert_same(1, (int) $count->fetchColumn(), 'fresh upload row should remain');

        $pdo->prepare("DELETE FROM room_uploads WHERE filename = ?")->execute([$fresh]);
        $pdo->exec("DELETE FROM chat_rooms WHERE room_hash = 'room_upload_a'");
        @unlink(upload_path($fresh));
    });
}

// ── Run MariaDB / MySQL suite ────────────────────────────────────────────────
if (extension_loaded('pdo_mysql')) {
    $host = getenv('TEST_DB_HOST') ?: '127.0.0.1';
    $port = getenv('TEST_DB_PORT') ?: '3399';
    $user = getenv('TEST_DB_USER') ?: 'root';
    $pass = getenv('TEST_DB_PASS') ?: 'rootpass';
    $dbName = 'mastur_parity_test';
    try {
        $adminPdo = new PDO("mysql:host=$host;port=$port;charset=utf8mb4", $user, $pass, [
            PDO::ATTR_ERRMODE => PDO::ERRMODE_EXCEPTION,
        ]);
        $adminPdo->exec("DROP DATABASE IF EXISTS `$dbName`");
        $adminPdo->exec("CREATE DATABASE `$dbName` CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci");
        $mysqlPdo = new PDO("mysql:host=$host;port=$port;dbname=$dbName;charset=utf8mb4", $user, $pass, [
            PDO::ATTR_ERRMODE => PDO::ERRMODE_EXCEPTION,
            PDO::ATTR_DEFAULT_FETCH_MODE => PDO::FETCH_ASSOC,
            PDO::ATTR_EMULATE_PREPARES => false,
        ]);
        run_driver_suite('MariaDB / MySQL', $mysqlPdo, false);
        $adminPdo->exec("DROP DATABASE IF EXISTS `$dbName`");
    } catch (Throwable $e) {
        $failed++;
        echo "✖ MariaDB connection error: " . $e->getMessage() . "\n";
    }
} else {
    $skipped += 12;
    echo "⊘ MariaDB / MySQL skipped (pdo_mysql not loaded)\n";
}

// ── Run SQLite :memory: suite ────────────────────────────────────────────────
if (extension_loaded('pdo_sqlite')) {
    $sqlitePdo = new PDO('sqlite::memory:', null, null, [
        PDO::ATTR_ERRMODE => PDO::ERRMODE_EXCEPTION,
        PDO::ATTR_DEFAULT_FETCH_MODE => PDO::FETCH_ASSOC,
        PDO::ATTR_EMULATE_PREPARES => false,
    ]);
    $sqlitePdo->exec('PRAGMA foreign_keys = ON;');
    run_driver_suite('SQLite (:memory:)', $sqlitePdo, true);
} else {
    $skipped += 12;
    echo "\n⊘ SQLite (:memory:) skipped (pdo_sqlite extension not installed in local CLI PHP)\n";
}

echo "\nSummary: $passed passed, $failed failed, $skipped skipped\n";
exit($failed > 0 ? 1 : 0);
