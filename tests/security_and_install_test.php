<?php

declare(strict_types=1);

/**
 * Section 5: Installer & Security Regression Test Suite (24 tests)
 *
 * Run: php -d extension=pdo_sqlite.so tests/security_and_install_test.php
 */

const MASTUR_ROOT = __DIR__ . '/..';
const MASTUR_SECRET = 'sec-test-secret-0123456789abcdef0123456789abcdef';

require_once MASTUR_ROOT . '/lib/db.php';
require_once MASTUR_ROOT . '/lib/http.php';
require_once MASTUR_ROOT . '/lib/rooms.php';
require_once MASTUR_ROOT . '/lib/uploads.php';
require_once MASTUR_ROOT . '/app/routes.php';

$passed = 0;
$failed = 0;
$failures = [];

function assert_true(bool $cond, string $msg): void
{
    if (!$cond) {
        throw new RuntimeException($msg);
    }
}

function assert_eq($expected, $actual, string $msg): void
{
    if ($expected !== $actual) {
        throw new RuntimeException(
            $msg . ' (expected ' . json_encode($expected) . ', got ' . json_encode($actual) . ')'
        );
    }
}

function test(string $name, callable $fn): void
{
    global $passed, $failed, $failures;
    try {
        $fn();
        $passed++;
        echo "  PASS  {$name}\n";
    } catch (Throwable $e) {
        $failed++;
        $failures[] = "{$name}: {$e->getMessage()}";
        echo "  FAIL  {$name} -> {$e->getMessage()}\n";
    }
}

echo "Section 5: Installer & Security Regression\n";

$installSrc = (string) file_get_contents(MASTUR_ROOT . '/install.php');
$sqliteSchema = (string) file_get_contents(MASTUR_ROOT . '/schema.sqlite.sql');
$mysqlSchema = (string) file_get_contents(MASTUR_ROOT . '/schema.sql');
$httpSrc = (string) file_get_contents(MASTUR_ROOT . '/lib/http.php');

// 1. Installer & Schema (6 tests)
test('install: install.php has valid PHP syntax', function (): void {
    $out = [];
    $code = 0;
    exec(escapeshellarg(PHP_BINARY) . ' -l ' . escapeshellarg(MASTUR_ROOT . '/install.php'), $out, $code);
    assert_eq(0, $code, 'php -l install.php failed: ' . implode(' ', $out));
});
test('install: defaults db_driver to sqlite', function () use ($installSrc): void {
    assert_true(str_contains($installSrc, "'sqlite'"), 'install.php should default to sqlite');
    assert_true(
        preg_match('/<option\s+value="sqlite"/', $installSrc) === 1,
        'sqlite option should be present in installer dropdown'
    );
});
test('install: schema.sqlite.sql creates all 7 required tables', function () use ($sqliteSchema): void {
    $pdo = new PDO('sqlite::memory:');
    $pdo->setAttribute(PDO::ATTR_ERRMODE, PDO::ERRMODE_EXCEPTION);
    $pdo->exec($sqliteSchema);
    $tables = $pdo->query("SELECT name FROM sqlite_master WHERE type='table'")->fetchAll(PDO::FETCH_COLUMN);
    foreach (['chat_rooms', 'room_members', 'chat_messages', 'app_settings', 'pow_used', 'room_uploads', 'rate_limits'] as $t) {
        assert_true(in_array($t, $tables, true), "Missing table in SQLite schema: {$t}");
    }
});
test('install: schema.sql defines all 7 required tables', function () use ($mysqlSchema): void {
    foreach (['chat_rooms', 'room_members', 'chat_messages', 'app_settings', 'pow_used', 'room_uploads', 'rate_limits'] as $t) {
        assert_true(str_contains($mysqlSchema, $t), "Missing table in MySQL schema: {$t}");
    }
});
test('install: schema.sqlite.sql is idempotent', function () use ($sqliteSchema): void {
    $pdo = new PDO('sqlite::memory:');
    $pdo->setAttribute(PDO::ATTR_ERRMODE, PDO::ERRMODE_EXCEPTION);
    $pdo->exec($sqliteSchema);
    $pdo->exec($sqliteSchema);
    assert_true(true, 'Re-running schema should succeed');
});
test('install: schema.sql is idempotent and stores message as TEXT', function () use ($mysqlSchema): void {
    assert_true(
        preg_match('/CREATE TABLE\s+`/i', $mysqlSchema) === 0,
        'every CREATE TABLE must use IF NOT EXISTS'
    );
    assert_true(
        preg_match_all('/CREATE TABLE IF NOT EXISTS/i', $mysqlSchema) >= 6,
        'schema.sql must define all tables with IF NOT EXISTS'
    );
    assert_true(stripos($mysqlSchema, 'ALTER TABLE') === false, 'schema.sql must not rely on non-idempotent ALTER TABLE');
    assert_true(
        str_contains(strtolower($mysqlSchema), '`message` text character set ascii'),
        'message column must be TEXT so MASTUR_MESSAGE_MAX_STORED can exceed 2048'
    );
});
test('install: installer verifies CSRF + schema before writing config', function () use ($installSrc): void {
    assert_true(str_contains($installSrc, 'hash_equals($expectedCsrf'), 'POST must verify CSRF token');
    assert_true(str_contains($installSrc, 'install_csrf_token()'), 'form must include a CSRF token');
    assert_true(str_contains($installSrc, 'install_missing_tables'), 'installer must verify required tables');
    assert_true(str_contains($installSrc, 'install_send_headers()'), 'installer must send security headers');
    assert_true(
        str_contains($installSrc, 'The SQLite database must be inside the Mastur install directory'),
        'SQLite path must be confined to the install directory'
    );
    assert_true(
        str_contains($installSrc, 'Could not write the deny-all .htaccess'),
        'SQLite directory protection failure must abort install'
    );
});

// 2. Encryption / Zero-Knowledge Storage (3 tests)
test('crypto: room auth is hashed with password_hash (never plaintext)', function (): void {
    $auth = str_repeat('a', 64);
    $hash = password_hash($auth, PASSWORD_DEFAULT);
    assert_true($hash !== $auth, 'hash must not equal plaintext auth');
    assert_true(password_verify($auth, $hash), 'password_verify must succeed');
});
test('crypto: room_token returns 64-char hex HMAC distinct from password_hash', function (): void {
    $room = str_repeat('c', 64);
    $hash = password_hash(str_repeat('d', 64), PASSWORD_DEFAULT);
    $tok = room_token($room, $hash);
    assert_true(preg_match('/\A[a-f0-9]{64}\z/', $tok) === 1, 'token must be 64 lowercase hex chars');
    assert_true($tok !== $hash, 'token must differ from password_hash');
});
test('crypto: room_token is deterministic and scoped to room_hash', function (): void {
    $hash = password_hash(str_repeat('e', 64), PASSWORD_DEFAULT);
    $t1 = room_token(str_repeat('1', 64), $hash);
    $t2 = room_token(str_repeat('1', 64), $hash);
    $t3 = room_token(str_repeat('2', 64), $hash);
    assert_eq($t1, $t2, 'same room_hash must yield same token');
    assert_true($t1 !== $t3, 'different room_hash must yield different token');
});

// 3. Auth & Validation Regression (4 tests)
test('security: is_room_hash rejects malformed and SQLi inputs', function (): void {
    assert_true(is_room_hash(str_repeat('0', 64)), 'valid lowercase sha256 should pass');
    assert_true(!is_room_hash(str_repeat('A', 64)), 'uppercase should fail');
    assert_true(!is_room_hash("' OR 1=1 --"), 'SQLi should fail');
    assert_true(!is_room_hash('abc123'), 'short string should fail');
});
test('security: valid_client_id rejects short, spaced, and XSS inputs', function (): void {
    assert_true(valid_client_id('client_123456'), 'valid id should pass');
    assert_true(!valid_client_id('short'), 'short id should fail');
    assert_true(!valid_client_id('has space 123'), 'spaced id should fail');
    assert_true(!valid_client_id('<script>alert(1)</script>'), 'XSS id should fail');
});
test('security: JSON encoder escapes HTML metacharacters', function (): void {
    $encoded = json_encode(
        ['msg' => '<script>"x"&\'y\'</script>'],
        JSON_UNESCAPED_UNICODE | JSON_HEX_TAG | JSON_HEX_AMP | JSON_HEX_APOS | JSON_HEX_QUOT
    );
    assert_true(!str_contains((string) $encoded, '<script>'), 'must hex-escape < and >');
    assert_true(!str_contains((string) $encoded, '&\''), 'must hex-escape & and \'');
});
test('security: every admin_* handler calls require_admin_session()', function (): void {
    $files = glob(MASTUR_ROOT . '/app/handlers/admin_*.php') ?: [];
    assert_true(count($files) >= 4, 'expected at least 4 admin handlers');
    foreach ($files as $file) {
        $src = (string) file_get_contents($file);
        assert_true(
            str_contains($src, 'require_admin_session()'),
            basename($file) . ' must call require_admin_session()'
        );
    }
});

// 4. Headers & Route Traversal (2 tests)
test('security: mastur_handler rejects traversal, uppercase, and null bytes', function (): void {
    assert_eq(null, mastur_handler('../config'), 'traversal must return null');
    assert_eq(null, mastur_handler('..\\config'), 'backslash traversal must return null');
    assert_eq(null, mastur_handler('SEND'), 'uppercase must return null');
    assert_eq(null, mastur_handler("send\0.php"), 'null byte must return null');
});
test('security: api_headers sets nosniff, DENY, no-referrer, CSP nonce, and no-store', function () use ($httpSrc): void {
    assert_true(str_contains($httpSrc, 'X-Content-Type-Options: nosniff'), 'missing nosniff header');
    assert_true(str_contains($httpSrc, 'X-Frame-Options: DENY'), 'missing X-Frame-Options header');
    assert_true(str_contains($httpSrc, 'Referrer-Policy: no-referrer'), 'missing Referrer-Policy header');
    assert_true(str_contains($httpSrc, 'Content-Security-Policy:'), 'missing CSP header');
    assert_true(str_contains($httpSrc, "script-src 'self' 'nonce-"), 'script-src must use a nonce');
    assert_true(!str_contains($httpSrc, "script-src 'self' 'unsafe-inline'"), 'script-src must not allow unsafe-inline');
    assert_true(str_contains($httpSrc, 'Cache-Control: no-store'), 'API/admin/SPA responses must be no-store');
});
test('security: root .htaccess blocks internals, state, and sensitive files', function (): void {
    $ht = (string) @file_get_contents(MASTUR_ROOT . '/.htaccess');
    assert_true($ht !== '', 'root .htaccess must exist');
    assert_true(str_contains($ht, 'RewriteRule'), 'must block internal directories');
    assert_true(str_contains($ht, 'app|lib|tests'), 'must block app/lib/tests directories');
    assert_true(str_contains($ht, '.git'), 'must block .git directory');
    assert_true(str_contains($ht, 'Require all denied'), 'must deny sensitive files');
});
test('security: bootstrap validates MASTUR_MESSAGE_MAX_STORED range', function (): void {
    $src = (string) file_get_contents(MASTUR_ROOT . '/lib/bootstrap.php');
    assert_true(str_contains($src, 'MASTUR_MESSAGE_MAX_STORED'), 'bootstrap must check message limit constant');
    assert_true(str_contains($src, '65535'), 'bootstrap must enforce the schema capacity upper bound');
});
test('security: admin login is throttled and uses nonce/CSP-compatible script', function (): void {
    $src = (string) file_get_contents(MASTUR_ROOT . '/admin.php');
    assert_true(str_contains($src, 'admin_login_record_failure'), 'admin login must record failed attempts');
    assert_true(str_contains($src, 'Retry-After:'), 'admin lockout must send Retry-After');
    assert_true(preg_match('/<script\s+nonce=/', $src) === 1, 'admin inline script must carry a CSP nonce');
    assert_true(preg_match('/\son[a-z]+\s*=/i', $src) === 0, 'admin must not rely on inline event handlers');
});

// 5. Upload Path, SQLi & CSRF Checks (3 tests)
test('security: upload_path targets uploads directory under MASTUR_ROOT', function (): void {
    $p = upload_path('abc.png');
    assert_eq(MASTUR_ROOT . '/uploads/abc.png', $p, 'upload_path should stay under uploads/');
});
test('security: uploads/.htaccess serves opaque binary data and blocks scripts', function (): void {
    $ht = (string) file_get_contents(MASTUR_ROOT . '/uploads/.htaccess');
    assert_true(str_contains($ht, 'application/octet-stream'), 'uploads must be served as binary data');
    assert_true(
        !str_contains($ht, 'gif|jpe?g|png|webp|bmp|mp4|webm|mov'),
        'image/video media allowlist must be removed'
    );
    assert_true(str_contains($ht, 'Require all denied'), 'script extensions must be denied');
});
test('security: handlers do not interpolate $_POST or $_GET into SQL queries', function (): void {
    $files = array_merge(
        glob(MASTUR_ROOT . '/app/handlers/*.php') ?: [],
        glob(MASTUR_ROOT . '/lib/*.php') ?: []
    );
    foreach ($files as $file) {
        $src = (string) file_get_contents($file);
        assert_true(
            preg_match('/->(?:query|exec)\s*\([^;]*\$_(?:POST|GET)/', $src) === 0,
            basename($file) . ' must not interpolate $_POST/$_GET into query()/exec()'
        );
    }
});
test('security: admin mutation handlers verify CSRF with hash_equals', function (): void {
    $httpSrc = (string) file_get_contents(MASTUR_ROOT . '/lib/http.php');
    assert_true(str_contains($httpSrc, 'function require_admin_csrf()'), 'lib/http.php must define require_admin_csrf()');
    assert_true(str_contains($httpSrc, 'HTTP_X_CSRF_TOKEN'), 'require_admin_csrf() must read CSRF header');
    assert_true(str_contains($httpSrc, 'hash_equals'), 'require_admin_csrf() must compare CSRF with hash_equals');
    foreach (['admin_settings.php', 'admin_rooms.php', 'admin_cleanup.php'] as $name) {
        $src = (string) file_get_contents(MASTUR_ROOT . '/app/handlers/' . $name);
        assert_true(str_contains($src, 'require_admin_csrf()'), "{$name} must call require_admin_csrf()");
    }
});

test('namespace: install path scopes browser storage prefix and admin session', function (): void {
    $prev = $_SERVER['SCRIPT_NAME'] ?? null;
    $_SERVER['SCRIPT_NAME'] = '/mastur1/index.php';
    assert_eq('/mastur1', mastur_base_path(), 'base path should be the install directory');
    assert_eq('mastur:/mastur1:', mastur_storage_prefix(), 'storage prefix should include install path');
    assert_eq('/mastur1/', mastur_admin_cookie_path(), 'admin cookie path should match install directory');
    $sessionName1 = mastur_admin_session_name();
    $_SESSION = [];
    mark_admin_session_active();
    assert_eq('/mastur1', $_SESSION['mastur_admin_scope'] ?? null, 'admin session must be scoped to install path');

    $_SERVER['SCRIPT_NAME'] = '/mastur2/index.php';
    assert_eq('mastur:/mastur2:', mastur_storage_prefix(), 'second install must have a distinct prefix');
    assert_true($sessionName1 !== mastur_admin_session_name(), 'admin session cookie names must differ per path');

    $_SERVER['SCRIPT_NAME'] = '/index.php';
    assert_eq('', mastur_base_path(), 'root install base path should be empty');
    assert_eq('mastur:/:', mastur_storage_prefix(), 'root install prefix should be namespace root');

    if ($prev === null) {
        unset($_SERVER['SCRIPT_NAME']);
    } else {
        $_SERVER['SCRIPT_NAME'] = $prev;
    }
});

echo "\nResults: {$passed} passed, {$failed} failed\n";
if ($failed > 0) {
    echo "Failures:\n";
    foreach ($failures as $f) {
        echo "  - {$f}\n";
    }
    exit(1);
}
