<?php

declare(strict_types=1);

/**
 * Section 4: Backend API Handlers Test Suite (47 tests)
 *
 * Tests all major handlers in app/handlers/ against a temporary SQLite database.
 * Each test case runs in a worker subprocess so api_send_json()'s exit() can be
 * asserted cleanly along with its HTTP status code.
 *
 * Run: php -d extension=pdo_sqlite.so tests/api_handlers_test.php
 */

const MASTUR_ROOT = __DIR__ . '/..';
const MASTUR_SECRET = 'test-secret-0123456789abcdef0123456789abcdef';
const MASTUR_MESSAGE_MAX_STORED = 2048;

require_once MASTUR_ROOT . '/lib/db.php';
require_once MASTUR_ROOT . '/lib/http.php';
require_once MASTUR_ROOT . '/lib/rooms.php';
require_once MASTUR_ROOT . '/lib/messages.php';
require_once MASTUR_ROOT . '/lib/admin_settings.php';
require_once MASTUR_ROOT . '/lib/ratelimit.php';
require_once MASTUR_ROOT . '/lib/uploads.php';
require_once MASTUR_ROOT . '/lib/pow.php';
require_once MASTUR_ROOT . '/app/routes.php';

// === WORKER MODE ===
if (isset($argv[1]) && $argv[1] === '--worker') {
    $dbPath = $argv[2];
    $action = $argv[3];
    $payload = json_decode($argv[4], true) ?: [];

    $_SERVER['REQUEST_METHOD'] = $payload['method'] ?? 'POST';
    $_GET = $payload['get'] ?? [];
    $_POST = $payload['post'] ?? [];
    $_FILES = $payload['files'] ?? [];

    if (!empty($payload['admin'])) {
        if (session_status() === PHP_SESSION_NONE) {
            session_name(mastur_admin_session_name());
            @session_start();
        }
        $_SESSION['mastur_admin'] = true;
        $_SESSION['mastur_admin_scope'] = mastur_base_path();
        $_SESSION['csrf'] = 'test-csrf-token';
        $_SERVER['HTTP_X_CSRF_TOKEN'] = 'test-csrf-token';
    }

    $pdo = new PDO('sqlite:' . $dbPath);
    $pdo->setAttribute(PDO::ATTR_ERRMODE, PDO::ERRMODE_EXCEPTION);
    $pdo->setAttribute(PDO::ATTR_DEFAULT_FETCH_MODE, PDO::FETCH_ASSOC);

    // Pre-seed helpers if requested
    if (!empty($payload['seed_sql'])) {
        foreach ($payload['seed_sql'] as $sql) {
            $pdo->exec($sql);
        }
    }

    ob_start();
    register_shutdown_function(static function (): void {
        $body = (string) ob_get_clean();
        $code = http_response_code();
        if ($code === false || $code === 0) {
            $code = 200;
        }
        fwrite(STDOUT, json_encode(['status' => $code, 'body' => $body]));
    });

    $handler = mastur_handler($action);
    if ($handler === null) {
        api_fail('Unknown action.', 400);
    }
    $handler($pdo);
    exit(0);
}

// === TEST HARNESS ===
$passed = 0;
$failed = 0;
$failures = [];

$dbPath = sys_get_temp_dir() . '/mastur_api_test_' . getmypid() . '.sqlite';
if (file_exists($dbPath)) {
    @unlink($dbPath);
}
register_shutdown_function(static function () use ($dbPath): void {
    if (file_exists($dbPath)) {
        @unlink($dbPath);
    }
});

function init_db(string $dbPath): PDO
{
    $pdo = new PDO('sqlite:' . $dbPath);
    $pdo->setAttribute(PDO::ATTR_ERRMODE, PDO::ERRMODE_EXCEPTION);
    $pdo->setAttribute(PDO::ATTR_DEFAULT_FETCH_MODE, PDO::FETCH_ASSOC);
    $schema = (string) file_get_contents(MASTUR_ROOT . '/schema.sqlite.sql');
    $pdo->exec($schema);
    $pdo->exec("INSERT INTO app_settings (setting_key, setting_value) VALUES ('pow_bits', '0')");
    return $pdo;
}

function call_api(string $dbPath, string $action, array $post = [], array $opts = []): array
{
    $payload = json_encode([
        'method' => $opts['method'] ?? 'POST',
        'post' => $post,
        'get' => $opts['get'] ?? [],
        'files' => $opts['files'] ?? [],
        'admin' => $opts['admin'] ?? false,
    ]);
    $cmd = [
        PHP_BINARY,
        '-d', 'extension=pdo_sqlite.so',
        __FILE__,
        '--worker',
        $dbPath,
        $action,
        $payload,
    ];
    $proc = proc_open($cmd, [
        0 => ['pipe', 'r'],
        1 => ['pipe', 'w'],
        2 => ['pipe', 'w'],
    ], $pipes);
    fclose($pipes[0]);
    $stdout = (string) stream_get_contents($pipes[1]);
    $stderr = (string) stream_get_contents($pipes[2]);
    fclose($pipes[1]);
    fclose($pipes[2]);
    proc_close($proc);

    $env = json_decode($stdout, true);
    if (!is_array($env)) {
        throw new RuntimeException("Worker failed for {$action}: stdout={$stdout} stderr={$stderr}");
    }
    $decoded = json_decode((string) $env['body'], true);
    return [
        'status' => (int) $env['status'],
        'body' => $env['body'],
        'json' => is_array($decoded) ? $decoded : null,
    ];
}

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

echo "Section 4: Backend API Handlers (SQLite)\n";
$pdo = init_db($dbPath);

$roomA = str_repeat('a', 64);
$roomB = str_repeat('b', 64);
$authA = str_repeat('1', 64);
$authB = str_repeat('2', 64);
$tokenA = '';
$tokenB = '';
$msgId1 = 0;
$msgId2 = 0;
$msgB1 = 0;

// 1. Route dispatcher & HTTP helpers (5 tests)
test('route: valid action resolves to callable', function (): void {
    assert_true(is_callable(mastur_handler('send')), 'send should resolve');
});
test('route: unknown action returns null', function (): void {
    assert_eq(null, mastur_handler('nonexistent_action'), 'unknown action must be null');
});
test('route: path traversal action returns null', function (): void {
    assert_eq(null, mastur_handler('../index'), 'traversal must be rejected');
});
test('http: GET request to POST-only endpoint returns 405', function () use ($dbPath): void {
    $res = call_api($dbPath, 'join_room', [], ['method' => 'GET']);
    assert_eq(405, $res['status'], 'GET should return 405');
});
test('http: failure payload includes a stable code and params', function () use ($dbPath): void {
    $res = call_api($dbPath, 'join_room', [
        'room_id' => str_repeat('f', 64),
        'auth' => str_repeat('3', 64),
        'username' => str_repeat('x', 120),
        'mode' => 'join',
    ]);
    assert_eq(400, $res['status'], 'bad name should return 400');
    assert_eq('NAME_LENGTH', $res['json']['code'] ?? null, 'error code should be NAME_LENGTH');
    assert_true(
        isset($res['json']['params']['max']) && is_numeric($res['json']['params']['max']),
        'error params should carry the maximum name length'
    );
});
test('pow_challenge: GET returns signed challenge with configured bits', function () use ($dbPath): void {
    $res = call_api($dbPath, 'pow_challenge', [], ['method' => 'GET']);
    assert_eq(200, $res['status'], 'status should be 200');
    $json = $res['json'] ?? [];
    assert_true(
        preg_match('/\A[a-f0-9]{32}\z/', (string) ($json['challenge'] ?? '')) === 1,
        'challenge should be 32 lowercase hex characters'
    );
    assert_true(
        preg_match('/\A[a-f0-9]{64}\z/', (string) ($json['sig'] ?? '')) === 1,
        'sig should be 64 lowercase hex characters'
    );
    assert_eq(0, (int) ($json['bits'] ?? -1), 'pow_bits=0 should be reported');
});

// 2. join_room (9 tests)
test('join_room: create room returns created status and token', function () use ($dbPath, $roomA, $authA, &$tokenA): void {
    $res = call_api($dbPath, 'join_room', [
        'room_id' => $roomA,
        'auth' => $authA,
        'username' => 'Alice',
        'avatar_id' => '🐼',
        'mode' => 'create',
        'ttl' => '60',
    ]);
    assert_eq(200, $res['status'], 'status should be 200');
    assert_eq('created', $res['json']['status'] ?? null, 'should return created');
    assert_true(!empty($res['json']['token']), 'token must be non-empty');
    $tokenA = (string) $res['json']['token'];
});
test('join_room: duplicate create returns 409', function () use ($dbPath, $roomA, $authA): void {
    $res = call_api($dbPath, 'join_room', [
        'room_id' => $roomA,
        'auth' => $authA,
        'username' => 'Alice',
        'mode' => 'create',
    ]);
    assert_eq(409, $res['status'], 'duplicate room should return 409');
});
test('join_room: join existing room with valid auth returns ok', function () use ($dbPath, $roomA, $authA, $tokenA): void {
    $res = call_api($dbPath, 'join_room', [
        'room_id' => $roomA,
        'auth' => $authA,
        'username' => 'Bob',
        'avatar_id' => '🤖',
        'mode' => 'join',
    ]);
    assert_eq(200, $res['status'], 'status should be 200');
    assert_eq('ok', $res['json']['status'] ?? null, 'should return ok');
    assert_eq($tokenA, $res['json']['token'] ?? '', 'token should match');
});
test('join_room: join with wrong auth returns 401', function () use ($dbPath, $roomA, $authB): void {
    $res = call_api($dbPath, 'join_room', [
        'room_id' => $roomA,
        'auth' => $authB,
        'username' => 'Eve',
        'mode' => 'join',
    ]);
    assert_eq(401, $res['status'], 'wrong password should return 401');
});
test('join_room: join non-existent room returns 404', function () use ($dbPath, $roomB, $authB): void {
    $res = call_api($dbPath, 'join_room', [
        'room_id' => $roomB,
        'auth' => $authB,
        'username' => 'Bob',
        'mode' => 'join',
    ]);
    assert_eq(404, $res['status'], 'missing room should return 404');
});
test('join_room: invalid room_id returns 400', function () use ($dbPath, $authA): void {
    $res = call_api($dbPath, 'join_room', [
        'room_id' => 'not-a-hash',
        'auth' => $authA,
        'username' => 'Bob',
        'mode' => 'join',
    ]);
    assert_eq(400, $res['status'], 'bad room_id should return 400');
});
test('join_room: invalid auth format returns 400', function () use ($dbPath, $roomB): void {
    $res = call_api($dbPath, 'join_room', [
        'room_id' => $roomB,
        'auth' => 'short',
        'username' => 'Bob',
        'mode' => 'create',
    ]);
    assert_eq(400, $res['status'], 'bad auth format should return 400');
});
test('join_room: rejects ttl not in allowed lifetimes', function () use ($dbPath): void {
    $res = call_api($dbPath, 'join_room', [
        'room_id' => str_repeat('c', 64),
        'auth' => str_repeat('3', 64),
        'username' => 'Mallory',
        'mode' => 'create',
        'ttl' => '120',
    ]);
    assert_eq(400, $res['status'], 'ttl outside ttl_options should return 400');
});
test('join_room: rejects forever when 0 is removed from allowed lifetimes', function () use ($dbPath): void {
    $pdo = $GLOBALS['pdo'];
    try {
        save_admin_settings($pdo, ['ttl_options' => '60,120', 'ttl_default' => 60]);
        $res = call_api($dbPath, 'join_room', [
            'room_id' => str_repeat('d', 64),
            'auth' => str_repeat('4', 64),
            'username' => 'Mallory',
            'mode' => 'create',
            'ttl' => '0',
        ]);
        assert_eq(400, $res['status'], 'removed forever ttl should return 400');
    } finally {
        save_admin_settings($pdo, ['ttl_options' => '0,60,1440,10080,43200,525600', 'ttl_default' => 1440]);
    }
});

// Create room B for cross-room tests
$resB = call_api($dbPath, 'join_room', [
    'room_id' => $roomB,
    'auth' => $authB,
    'username' => 'Carol',
    'mode' => 'create',
]);
$tokenB = (string) ($resB['json']['token'] ?? '');

// 3. get_room_info, get_full_members, leave_room (5 tests)
test('get_room_info: valid token returns room metadata', function () use ($dbPath, $roomA, $tokenA): void {
    $res = call_api($dbPath, 'get_room_info', ['room_id' => $roomA, 'token' => $tokenA]);
    assert_eq(200, $res['status'], 'status should be 200');
    assert_eq(60, (int) ($res['json']['ttl_minutes'] ?? -1), 'ttl should be 60');
});
test('get_room_info: bad token returns 401', function () use ($dbPath, $roomA): void {
    $res = call_api($dbPath, 'get_room_info', ['room_id' => $roomA, 'token' => 'wrong']);
    assert_eq(401, $res['status'], 'bad token should return 401');
});
test('get_full_members: lists joined members', function () use ($dbPath, $roomA, $tokenA): void {
    $res = call_api($dbPath, 'get_full_members', ['room_id' => $roomA, 'token' => $tokenA, 'limit' => '200', 'offset' => '0']);
    assert_eq(200, $res['status'], 'status should be 200');
    $members = $res['json'] ?? [];
    $names = array_column($members, 'username');
    assert_true(in_array('Alice', $names, true), 'Alice should be listed');
    assert_true(in_array('Bob', $names, true), 'Bob should be listed');
    $avatars = array_column($members, 'avatar_id', 'username');
    assert_eq('🐼', $avatars['Alice'] ?? null, 'Alice avatar should come from join');
    assert_eq('🤖', $avatars['Bob'] ?? null, 'Bob avatar should be stored on join without sending a message');
});
test('leave_room: removes member from room', function () use ($dbPath, $roomA, $tokenA): void {
    $res = call_api($dbPath, 'leave_room', [
        'room_id' => $roomA,
        'token' => $tokenA,
        'username' => 'Bob',
    ]);
    assert_eq(200, $res['status'], 'status should be 200');
});
test('leave_room: GET request returns 405', function () use ($dbPath): void {
    $res = call_api($dbPath, 'leave_room', [], ['method' => 'GET']);
    assert_eq(405, $res['status'], 'GET should return 405');
});

// 4. send (9 tests)
test('send: valid encrypted payload returns ok and id', function () use ($dbPath, $roomA, $tokenA, &$msgId1): void {
    $res = call_api($dbPath, 'send', [
        'room_id' => $roomA,
        'token' => $tokenA,
        'username' => 'Alice',
        'message' => 'e1:YWJjZGVmMTIzNDU2',
        'device_id' => 'dev-alice-1',
        'client_id' => 'client_msg_0001',
    ]);
    assert_eq(200, $res['status'], 'status should be 200');
    assert_eq(true, $res['json']['ok'] ?? false, 'ok should be true');
    $msgId1 = (int) ($res['json']['id'] ?? 0);
    assert_true($msgId1 > 0, 'id should be positive');
});
test('send: bad token returns 401', function () use ($dbPath, $roomA): void {
    $res = call_api($dbPath, 'send', [
        'room_id' => $roomA,
        'token' => 'bad',
        'username' => 'Alice',
        'message' => 'e1:YWJj',
    ]);
    assert_eq(401, $res['status'], 'bad token should return 401');
});
test('send: empty message returns 400', function () use ($dbPath, $roomA, $tokenA): void {
    $res = call_api($dbPath, 'send', [
        'room_id' => $roomA,
        'token' => $tokenA,
        'username' => 'Alice',
        'message' => '',
    ]);
    assert_eq(400, $res['status'], 'empty message should return 400');
});
test('send: non-ASCII payload returns 400', function () use ($dbPath, $roomA, $tokenA): void {
    $res = call_api($dbPath, 'send', [
        'room_id' => $roomA,
        'token' => $tokenA,
        'username' => 'Alice',
        'message' => "سلام دنیا",
    ]);
    assert_eq(400, $res['status'], 'non-ASCII payload should return 400');
});
test('send: duplicate client_id returns duplicate=true with same id', function () use ($dbPath, $roomA, $tokenA, &$msgId1): void {
    $res = call_api($dbPath, 'send', [
        'room_id' => $roomA,
        'token' => $tokenA,
        'username' => 'Alice',
        'message' => 'e1:YWJjZGVmMTIzNDU2',
        'device_id' => 'dev-alice-1',
        'client_id' => 'client_msg_0001',
    ]);
    assert_eq(200, $res['status'], 'status should be 200');
    assert_eq(true, $res['json']['duplicate'] ?? false, 'duplicate should be true');
    assert_eq($msgId1, (int) ($res['json']['id'] ?? 0), 'id should match original');
});
test('send: reply to message in same room succeeds', function () use ($dbPath, $roomA, $tokenA, &$msgId1, &$msgId2): void {
    $res = call_api($dbPath, 'send', [
        'room_id' => $roomA,
        'token' => $tokenA,
        'username' => 'Bob',
        'message' => 'e1:cmVwbHktMQ==',
        'device_id' => 'dev-bob-1',
        'client_id' => 'client_msg_0002',
        'reply_to_id' => (string) $msgId1,
    ]);
    assert_eq(200, $res['status'], 'reply in same room should return 200');
    $msgId2 = (int) ($res['json']['id'] ?? 0);
    assert_true($msgId2 > $msgId1, 'second id should be greater');
});
test('send: reply to message in foreign room returns 400', function () use ($dbPath, $roomB, $tokenB, $roomA, $tokenA, &$msgId1, &$msgB1): void {
    $r = call_api($dbPath, 'send', [
        'room_id' => $roomB,
        'token' => $tokenB,
        'username' => 'Carol',
        'message' => 'e1:cm9vbS1i',
        'device_id' => 'dev-carol-1',
    ]);
    $msgB1 = (int) ($r['json']['id'] ?? 0);
    $res = call_api($dbPath, 'send', [
        'room_id' => $roomA,
        'token' => $tokenA,
        'username' => 'Bob',
        'message' => 'e1:Zm9yZWlnbg==',
        'device_id' => 'dev-bob-2',
        'reply_to_id' => (string) $msgB1,
    ]);
    assert_eq(400, $res['status'], 'cross-room reply should return 400');
});
test('send: rapid duplicate device_id triggers 429 rate limit', function () use ($dbPath, $roomA, $tokenA): void {
    save_admin_settings($GLOBALS['pdo'], ['message_delay_seconds' => 10]);
    $res = call_api($dbPath, 'send', [
        'room_id' => $roomA,
        'token' => $tokenA,
        'username' => 'Alice',
        'message' => 'e1:Zmxvb2Q=',
        'device_id' => 'dev-alice-1',
        'client_id' => 'client_msg_0099',
    ]);
    save_admin_settings($GLOBALS['pdo'], ['message_delay_seconds' => 1]);
    assert_eq(429, $res['status'], 'rapid send from same device should return 429');
});
test('send: read_only mode returns 403', function () use ($dbPath, $roomA, $tokenA): void {
    save_admin_settings($GLOBALS['pdo'], ['read_only' => true]);
    $res = call_api($dbPath, 'send', [
        'room_id' => $roomA,
        'token' => $tokenA,
        'username' => 'Alice',
        'message' => 'e1:cmVhZG9ubHk=',
        'device_id' => 'dev-ro-1',
    ]);
    save_admin_settings($GLOBALS['pdo'], ['read_only' => false]);
    assert_eq(403, $res['status'], 'read_only mode should return 403');
});

// 5. fetch & fetch_older (5 tests)
test('fetch: invalid JSON payload returns 400', function () use ($dbPath): void {
    $res = call_api($dbPath, 'fetch', ['data' => '{not-json']);
    assert_eq(400, $res['status'], 'invalid JSON should return 400');
});
test('fetch: more than 50 rooms returns 400', function () use ($dbPath): void {
    $many = [];
    for ($i = 0; $i < 51; $i++) {
        $many[sprintf('%064x', $i)] = ['last_id' => 0, 'token' => 'x'];
    }
    $res = call_api($dbPath, 'fetch', ['data' => json_encode($many)]);
    assert_eq(400, $res['status'], '51 rooms should return 400');
});
test('fetch: returns messages for valid rooms and reports invalid tokens', function () use ($dbPath, $roomA, $tokenA, $msgId1, $roomB): void {
    $res = call_api($dbPath, 'fetch', [
        'data' => json_encode([
            $roomA => ['last_id' => 0, 'token' => $tokenA],
            $roomB => ['last_id' => 0, 'token' => 'invalid-token'],
        ]),
    ]);
    assert_eq(200, $res['status'], 'status should be 200');
    $rooms = $res['json']['rooms'] ?? [];
    assert_eq(2, count($rooms[$roomA] ?? []), 'roomA should have 2 messages');
    assert_true(!isset($rooms[$roomB]), 'roomB with bad token should not have messages');
    $minIds = $res['json']['min_ids'] ?? [];
    assert_eq($msgId1, (int) ($minIds[$roomA] ?? -1), 'min_ids should report the oldest stored id');
    assert_true(!array_key_exists($roomB, $minIds), 'invalid room should not have a min id');
    $invalid = $res['json']['invalid'] ?? [];
    assert_true(in_array($roomB, $invalid, true), 'roomB should be listed as invalid');
    assert_eq(100, (int) ($res['json']['page_size'] ?? -1), 'fetch should report configured page size');
});
test('fetch: marks own messages by device_id and never leaks device_id', function () use ($dbPath, $roomA, $tokenA): void {
    $res = call_api($dbPath, 'fetch', [
        'device_id' => 'dev-alice-1',
        'data' => json_encode([
            $roomA => ['last_id' => 0, 'token' => $tokenA],
        ]),
    ]);
    assert_eq(200, $res['status'], 'status should be 200');
    $msgs = $res['json']['rooms'][$roomA] ?? [];
    assert_eq(2, count($msgs), 'roomA should have 2 messages');
    assert_eq(true, $msgs[0]['own'] ?? null, 'Alice message should be marked own for her device');
    assert_eq(false, $msgs[1]['own'] ?? null, 'Bob message should not be own for Alice');
    assert_true(!array_key_exists('device_id', $msgs[0]), 'device_id must never be returned');
});
test('fetch: last_id filters to only newer messages', function () use ($dbPath, $roomA, $tokenA, &$msgId1, &$msgId2): void {
    $res = call_api($dbPath, 'fetch', [
        'data' => json_encode([
            $roomA => ['last_id' => $msgId1, 'token' => $tokenA],
        ]),
    ]);
    assert_eq(200, $res['status'], 'status should be 200');
    $msgs = $res['json']['rooms'][$roomA] ?? [];
    assert_eq(1, count($msgs), 'should return 1 newer message');
    assert_eq($msgId2, (int) ($msgs[0]['id'] ?? 0), 'returned id should be msgId2');
});
test('fetch_older: returns messages older than before_id', function () use ($dbPath, $roomA, $tokenA, &$msgId1, &$msgId2): void {
    $res = call_api($dbPath, 'fetch_older', [
        'room_id' => $roomA,
        'token' => $tokenA,
        'before_id' => (string) $msgId2,
        'device_id' => 'dev-alice-1',
    ]);
    assert_eq(200, $res['status'], 'status should be 200');
    $msgs = $res['json']['messages'] ?? [];
    assert_eq(1, count($msgs), 'should return 1 older message');
    assert_eq($msgId1, (int) ($msgs[0]['id'] ?? 0), 'returned id should be msgId1');
    assert_eq(true, $msgs[0]['own'] ?? null, 'older Alice message should be marked own for her device');
    assert_true(!array_key_exists('device_id', $msgs[0]), 'device_id must never be returned');
    assert_eq(100, (int) ($res['json']['page_size'] ?? -1), 'should report configured page size');
});
test('client_config: exposes public runtime settings', function () use ($dbPath): void {
    $res = call_api($dbPath, 'client_config', [], ['method' => 'GET']);
    assert_eq(200, $res['status'], 'status should be 200');
    assert_eq(false, $res['json']['readOnly'] ?? null, 'readOnly should be false by default');
    assert_eq(100, (int) ($res['json']['pageSize'] ?? -1), 'pageSize should match settings');
    assert_true(is_array($res['json']['allowedUploadTypes'] ?? null), 'allowedUploadTypes should be an object');
});
test('send: reply by client id resolves an optimistic target', function () use ($dbPath, $roomA, $tokenA): void {
    $res = call_api($dbPath, 'send', [
        'room_id' => $roomA,
        'token' => $tokenA,
        'username' => 'Bob',
        'message' => 'e1:b3B0aW1pc3RpYy1yZXBseQ==',
        'device_id' => 'dev-bob-optimistic',
        'client_id' => 'client_msg_0003',
        'reply_to_id' => '0',
        'reply_to_client_id' => 'client_msg_0001',
    ]);
    assert_eq(200, $res['status'], 'client-id reply should return 200');
    assert_true((int) ($res['json']['id'] ?? 0) > 0, 'reply should be stored with an id');
});

// 6. upload (5 tests)
test('upload: bad token returns 401', function () use ($dbPath, $roomA): void {
    $res = call_api($dbPath, 'upload', [
        'room_id' => $roomA,
        'token' => 'wrong',
    ]);
    assert_eq(401, $res['status'], 'bad token should return 401');
});
test('upload: missing file returns 400', function () use ($dbPath, $roomA, $tokenA): void {
    $res = call_api($dbPath, 'upload', [
        'room_id' => $roomA,
        'token' => $tokenA,
        'kind' => 'image',
    ]);
    assert_eq(400, $res['status'], 'missing file should return 400');
});
test('upload: invalid kind returns 400', function () use ($dbPath, $roomA, $tokenA): void {
    $res = call_api($dbPath, 'upload', [
        'room_id' => $roomA,
        'token' => $tokenA,
        'kind' => 'bogus',
    ]);
    assert_eq(400, $res['status'], 'unknown upload kind should return 400');
});
test('upload: disabled upload type returns 403', function () use ($dbPath, $roomA, $tokenA): void {
    $res = call_api($dbPath, 'upload', [
        'room_id' => $roomA,
        'token' => $tokenA,
        'kind' => 'video',
    ]);
    assert_eq(403, $res['status'], 'disabled video type should return 403');
});
test('upload: disabled voice type returns 403', function () use ($dbPath, $roomA, $tokenA): void {
    save_admin_settings($GLOBALS['pdo'], ['allow_upload_audio' => false]);
    $res = call_api($dbPath, 'upload', [
        'room_id' => $roomA,
        'token' => $tokenA,
        'kind' => 'audio',
    ]);
    save_admin_settings($GLOBALS['pdo'], ['allow_upload_audio' => true]);
    assert_eq(403, $res['status'], 'disabled audio type should return 403');
});
test('upload: read_only mode returns 403', function () use ($dbPath, $roomA, $tokenA): void {
    save_admin_settings($GLOBALS['pdo'], ['read_only' => true]);
    $res = call_api($dbPath, 'upload', [
        'room_id' => $roomA,
        'token' => $tokenA,
        'kind' => 'image',
    ]);
    save_admin_settings($GLOBALS['pdo'], ['read_only' => false]);
    assert_eq(403, $res['status'], 'read_only mode should return 403');
});

// 8. Admin handlers (4 tests)
test('admin_stats: unauthenticated request returns 401', function () use ($dbPath): void {
    $res = call_api($dbPath, 'admin_stats');
    assert_eq(401, $res['status'], 'should require admin session');
});
test('admin_stats: authenticated returns counts', function () use ($dbPath): void {
    $res = call_api($dbPath, 'admin_stats', [], ['admin' => true]);
    assert_eq(200, $res['status'], 'status should be 200');
    assert_eq(2, (int) ($res['json']['rooms'] ?? -1), 'should report 2 rooms');
    assert_eq(4, (int) ($res['json']['messages'] ?? -1), 'should report 4 messages');
});
test('admin_settings: disables allow_room_creation', function () use ($dbPath): void {
    $res = call_api($dbPath, 'admin_settings', ['allow_room_creation' => '0'], ['admin' => true]);
    assert_eq(200, $res['status'], 'status should be 200');
    assert_eq(false, (bool) ($res['json']['allow_room_creation'] ?? true), 'allow_room_creation should be false');
});
test('admin_rooms: lists and deletes room cleanly on SQLite', function () use ($dbPath, $roomA): void {
    $list = call_api($dbPath, 'admin_rooms', [], ['method' => 'GET', 'admin' => true]);
    assert_eq(200, $list['status'], 'GET admin_rooms should return 200');
    $uploadName = 'test_delete_' . getmypid() . '.bin';
    $uploadPath = MASTUR_ROOT . '/uploads/' . $uploadName;
    file_put_contents($uploadPath, 'ciphertext');
    $GLOBALS['pdo']->prepare(
        "INSERT INTO room_uploads (filename, room_hash, expires_at) VALUES (?, ?, NULL)"
    )->execute([$uploadName, $roomA]);
    $del = call_api($dbPath, 'admin_rooms', ['op' => 'delete', 'room_hash' => $roomA], ['admin' => true]);
    assert_eq(200, $del['status'], 'DELETE admin_rooms should return 200');
    assert_eq(true, (bool) ($del['json']['deleted'] ?? false), 'deleted should be true');
    $left = $GLOBALS['pdo']->prepare("SELECT COUNT(*) FROM room_uploads WHERE room_hash = ?");
    $left->execute([$roomA]);
    assert_eq(0, (int) $left->fetchColumn(), 'room uploads rows should be deleted');
    assert_true(!is_file($uploadPath), 'room upload files should be deleted');
});
test('admin_settings: updates and persists page_size', function () use ($dbPath): void {
    $res = call_api($dbPath, 'admin_settings', ['page_size' => '250'], ['admin' => true]);
    assert_eq(200, $res['status'], 'status should be 200');
    assert_eq(250, (int) ($res['json']['page_size'] ?? -1), 'response page_size should be 250');
    $get = call_api($dbPath, 'admin_settings', [], ['method' => 'GET', 'admin' => true]);
    assert_eq(250, (int) ($get['json']['page_size'] ?? -1), 'GET page_size should persist as 250');
});
test('admin_settings: saves and clears admin_note', function () use ($dbPath): void {
    $res = call_api($dbPath, 'admin_settings', ['admin_note' => "Hello\r\nworld"], ['admin' => true]);
    assert_eq(200, $res['status'], 'status should be 200');
    assert_eq("Hello\nworld", $res['json']['admin_note'] ?? '', 'admin_note should normalize newlines');
    $get = call_api($dbPath, 'admin_settings', [], ['method' => 'GET', 'admin' => true]);
    assert_eq("Hello\nworld", $get['json']['admin_note'] ?? '', 'GET admin_note should persist');
    $cleared = call_api($dbPath, 'admin_settings', ['admin_note' => ''], ['admin' => true]);
    assert_eq('', $cleared['json']['admin_note'] ?? null, 'admin_note should clear to empty string');
});
test('admin_cleanup: purges expired messages and uploads', function () use ($dbPath, $roomB): void {
    $pdo = $GLOBALS['pdo'];
    $pdo->prepare("UPDATE chat_rooms SET ttl_minutes = 60 WHERE room_hash = ?")->execute([$roomB]);
    $pdo->prepare(
        "INSERT INTO chat_messages (room_id, username, avatar_id, message, created_at, device_id, client_id)
         VALUES (?, ?, ?, ?, ?, ?, ?)"
    )->execute([
        $roomB,
        'OldUser',
        '🦊',
        'e1:b2xk',
        db_format_timestamp($pdo, time() - 7200),
        'dev-old-cleanup',
        'client_msg_cleanup_1',
    ]);
    $uploadName = 'cleanup_test_' . getmypid() . '.bin';
    $uploadFile = upload_path($uploadName);
    file_put_contents($uploadFile, 'expired');
    $pdo->prepare(
        "INSERT INTO room_uploads (filename, room_hash, expires_at) VALUES (?, ?, ?)"
    )->execute([$uploadName, $roomB, db_format_timestamp($pdo, time() - 60)]);

    $res = call_api($dbPath, 'admin_cleanup', [], ['admin' => true]);
    assert_eq(200, $res['status'], 'status should be 200');
    assert_true((int) ($res['json']['deleted_messages'] ?? 0) >= 1, 'expired message should be deleted');
    assert_true((int) ($res['json']['deleted_files'] ?? 0) >= 1, 'expired upload should be deleted');
    assert_true(!is_file($uploadFile), 'expired upload file should be removed');

    $left = $pdo->prepare("SELECT COUNT(*) FROM room_uploads WHERE filename = ?");
    $left->execute([$uploadName]);
    assert_eq(0, (int) $left->fetchColumn(), 'expired upload row should be removed');
});

echo "\nResults: {$passed} passed, {$failed} failed\n";
if ($failed > 0) {
    echo "Failures:\n";
    foreach ($failures as $f) {
        echo "  - {$f}\n";
    }
    exit(1);
}
