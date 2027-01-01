<?php

declare(strict_types=1);

/**
 * Mastur — Simple Web Installer.
 *
 * Collects database credentials and an optional admin password, imports
 * schema.sql, generates a random MASTUR_SECRET, and writes config.php.
 *
 * Automatically locks itself once config.php exists. Delete this file
 * after installation for extra hygiene.
 */

const MASTUR_INSTALL_ROOT = __DIR__;
const MASTUR_CONFIG_FILE = MASTUR_INSTALL_ROOT . '/config.php';
const MASTUR_SCHEMA_FILE = MASTUR_INSTALL_ROOT . '/schema.sql';
const MASTUR_SQLITE_SCHEMA_FILE = MASTUR_INSTALL_ROOT . '/schema.sqlite.sql';
const MASTUR_UPLOADS_DIR = MASTUR_INSTALL_ROOT . '/uploads';
const MASTUR_DATA_DIR = MASTUR_INSTALL_ROOT . '/data';

$alreadyInstalled = is_file(MASTUR_CONFIG_FILE);

function install_post_string(string $key, string $default = ''): string
{
    $value = $_POST[$key] ?? null;
    return is_string($value) ? $value : $default;
}

function install_nonce(): string
{
    static $nonce = '';
    if ($nonce === '') {
        $nonce = base64_encode(random_bytes(18));
    }
    return $nonce;
}

function install_send_headers(): void
{
    if (headers_sent()) {
        return;
    }
    header('X-Content-Type-Options: nosniff');
    header('X-Frame-Options: DENY');
    header('Referrer-Policy: no-referrer');
    header('X-Robots-Tag: noindex, nofollow');
    header('Cache-Control: no-store, no-cache, must-revalidate, max-age=0');
    header('Pragma: no-cache');
    $nonce = install_nonce();
    header(
        "Content-Security-Policy: default-src 'self'; " .
        "script-src 'self' 'nonce-{$nonce}'; style-src 'self' 'unsafe-inline'; " .
        "img-src 'self' data:; form-action 'self'; base-uri 'none'; frame-ancestors 'none'"
    );
}

function install_session_path(): string
{
    $script = (string) ($_SERVER['SCRIPT_NAME'] ?? '');
    if ($script === '' || $script[0] !== '/') {
        return '/';
    }
    $dir = dirname(str_replace('\\', '/', $script));
    $dir = preg_replace('#/+#', '/', $dir) ?? $dir;
    $dir = rtrim($dir, '/');
    return $dir === '' ? '/' : $dir . '/';
}

function install_start_session(): void
{
    if (session_status() === PHP_SESSION_NONE) {
        $forwarded = strtolower(trim(explode(',', (string) ($_SERVER['HTTP_X_FORWARDED_PROTO'] ?? ''))[0]));
        $secure = (!empty($_SERVER['HTTPS']) && strtolower((string) $_SERVER['HTTPS']) !== 'off')
            || $forwarded === 'https';
        session_set_cookie_params([
            'lifetime' => 0,
            'path' => install_session_path(),
            'secure' => $secure,
            'httponly' => true,
            'samesite' => 'Strict',
        ]);
        session_name('mastur_install_' . substr(hash('sha256', MASTUR_INSTALL_ROOT), 0, 12));
        session_start();
    }
}

function install_csrf_token(): string
{
    install_start_session();
    if (empty($_SESSION['mastur_install_csrf']) || !is_string($_SESSION['mastur_install_csrf'])) {
        $_SESSION['mastur_install_csrf'] = bin2hex(random_bytes(32));
    }
    return $_SESSION['mastur_install_csrf'];
}

/** @return array<int, string> */
function install_required_tables(): array
{
    return ['chat_messages', 'chat_rooms', 'room_members', 'app_settings', 'pow_used', 'room_uploads', 'rate_limits'];
}

/** @return array<int, string> */
function install_missing_tables(PDO $pdo, string $driver): array
{
    try {
        if ($driver === 'sqlite') {
            $stmt = $pdo->query("SELECT name FROM sqlite_master WHERE type = 'table'");
        } else {
            $stmt = $pdo->query('SHOW TABLES');
        }
        $existing = array_map('strval', $stmt->fetchAll(PDO::FETCH_COLUMN));
    } catch (Throwable $e) {
        return install_required_tables();
    }
    $existingLower = array_map('strtolower', $existing);
    return array_values(array_filter(
        install_required_tables(),
        static fn(string $table): bool => !in_array(strtolower($table), $existingLower, true)
    ));
}

function install_admin_enabled(): bool
{
    if (!is_file(MASTUR_CONFIG_FILE)) {
        return false;
    }
    $loader = static function (string $file): void {
        require $file;
    };
    try {
        $loader(MASTUR_CONFIG_FILE);
    } catch (Throwable $e) {
        return false;
    }
    return defined('MASTUR_ADMIN_PASSWORD') && (string) MASTUR_ADMIN_PASSWORD !== '';
}

function install_php_cli_path(): string
{
    $sapi = PHP_SAPI;
    $binary = (string) PHP_BINARY;
    if (($sapi === 'cli' || $sapi === 'cli-server') && $binary !== '') {
        return $binary;
    }
    $candidate = rtrim((string) PHP_BINDIR, DIRECTORY_SEPARATOR) . DIRECTORY_SEPARATOR . 'php';
    if (is_executable($candidate)) {
        return $candidate;
    }
    return 'php';
}

/**
 * Check server requirements needed to install and run Mastur.
 *
 * @return array<int, array{label: string, ok: bool, detail: string}>
 */
function install_checks(): array
{
    $uploadsOk = is_dir(MASTUR_UPLOADS_DIR)
        ? is_writable(MASTUR_UPLOADS_DIR)
        : is_writable(MASTUR_INSTALL_ROOT);

    return [
        [
            'label' => 'PHP 8.0 or newer',
            'ok' => PHP_VERSION_ID >= 80000,
            'detail' => 'PHP ' . PHP_VERSION,
        ],
        [
            'label' => 'PDO database driver (pdo_mysql or pdo_sqlite)',
            'ok' => extension_loaded('pdo_mysql') || extension_loaded('pdo_sqlite'),
            'detail' => implode(', ', array_filter([
                extension_loaded('pdo_mysql') ? 'mysql' : null,
                extension_loaded('pdo_sqlite') ? 'sqlite' : null,
            ])) ?: 'Missing',
        ],
        [
            'label' => 'mbstring extension enabled',
            'ok' => extension_loaded('mbstring'),
            'detail' => extension_loaded('mbstring') ? 'Enabled' : 'Missing',
        ],
        [
            'label' => 'Schema files present',
            'ok' => (is_file(MASTUR_SCHEMA_FILE) && is_readable(MASTUR_SCHEMA_FILE))
                || (is_file(MASTUR_SQLITE_SCHEMA_FILE) && is_readable(MASTUR_SQLITE_SCHEMA_FILE)),
            'detail' => implode(', ', array_filter([
                is_file(MASTUR_SCHEMA_FILE) ? 'schema.sql' : null,
                is_file(MASTUR_SQLITE_SCHEMA_FILE) ? 'schema.sqlite.sql' : null,
            ])) ?: 'Missing',
        ],
        [
            'label' => 'Project directory writable',
            'ok' => is_writable(MASTUR_INSTALL_ROOT),
            'detail' => is_writable(MASTUR_INSTALL_ROOT) ? 'Writable' : 'Not writable',
        ],
        [
            'label' => 'uploads/ directory writable',
            'ok' => $uploadsOk,
            'detail' => $uploadsOk ? 'Writable' : 'Not writable',
        ],
    ];
}

/**
 * Escape a SQL identifier wrapped in backticks.
 */
function install_quote_identifier(string $name): string
{
    return '`' . str_replace('`', '``', $name) . '`';
}

/**
 * Split schema.sql into executable statements, skipping comments and
 * transaction wrappers (DDL statements auto-commit in MySQL/MariaDB).
 *
 * @return array<int, string>
 */
function install_parse_schema(string $sql): array
{
    $lines = preg_split('/\R/', $sql) ?: [];
    $cleanLines = [];
    foreach ($lines as $line) {
        $trimmed = ltrim($line);
        if (str_starts_with($trimmed, '--')) {
            continue;
        }
        $cleanLines[] = $line;
    }

    $cleanSql = implode("\n", $cleanLines);
    $parts = explode(';', $cleanSql);
    $statements = [];
    foreach ($parts as $part) {
        $stmt = trim($part);
        if ($stmt === '') {
            continue;
        }
        $upper = strtoupper($stmt);
        if ($upper === 'START TRANSACTION' || $upper === 'COMMIT') {
            continue;
        }
        $statements[] = $stmt;
    }

    return $statements;
}

/**
 * Generate the config.php contents.
 */
function install_build_config(
    string $driver,
    string $host,
    string $dbname,
    string $user,
    string $pass,
    string $sqlitePath,
    string $secret,
    string $adminPassword
): string {
    $driverExpr = var_export($driver, true);
    $hostExpr = var_export($host, true);
    $dbnameExpr = var_export($dbname, true);
    $userExpr = var_export($user, true);
    $passExpr = var_export($pass, true);
    $sqliteExpr = var_export($sqlitePath, true);
    $secretExpr = var_export($secret, true);
    $adminExpr = var_export($adminPassword, true);

    return <<<PHP
<?php

/**
 * Mastur configuration.
 *
 * Generated by install.php.
 * Runtime settings (room creation, TTL, upload limits, message pagination,
 * name/password length limits, etc.) are managed in admin.php and stored in
 * the `app_settings` database table.
 */

if (basename(\$_SERVER['PHP_SELF']) === basename(__FILE__)) {
    die('Access denied');
}

// ---------------------------------------------------------------------------
// DATABASE (required)
// ---------------------------------------------------------------------------
\$db_driver = {$driverExpr};
\$host = {$hostExpr};
\$dbname = {$dbnameExpr};
\$user = {$userExpr};
\$pass = {$passExpr};
\$sqlite_path = {$sqliteExpr};

// ---------------------------------------------------------------------------
// INSTALL SECRET (required — 32+ random characters)
// ---------------------------------------------------------------------------
define('MASTUR_SECRET', {$secretExpr});

// ---------------------------------------------------------------------------
// ADMIN AREA (optional)
// ---------------------------------------------------------------------------
// Password for admin.php. Leave empty to disable the admin panel.
define('MASTUR_ADMIN_PASSWORD', {$adminExpr});

// ---------------------------------------------------------------------------
// MESSAGE STORAGE LIMIT
// ---------------------------------------------------------------------------
define('MASTUR_MESSAGE_MAX_STORED', 2048);

/**
 * Static install-level config injected into index.php as window.MASTUR_CONFIG.
 * Runtime settings from `app_settings` are merged on top in index.php.
 */
function mastur_client_config(): array
{
    return [
        'messageMaxStored' => MASTUR_MESSAGE_MAX_STORED,
    ];
}

PHP;
}

install_send_headers();
if (!$alreadyInstalled) {
    install_start_session();
}

$checks = install_checks();
$allChecksPass = !in_array(false, array_column($checks, 'ok'), true);

$errors = [];
$installedNow = false;
$adminEnabled = $alreadyInstalled && install_admin_enabled();
$phpCliPath = install_php_cli_path();

$values = [
    'db_driver' => extension_loaded('pdo_sqlite') ? 'sqlite' : 'mysql',
    'host' => 'localhost',
    'dbname' => '',
    'user' => '',
    'pass' => '',
    'sqlite_path' => MASTUR_DATA_DIR . '/mastur.sqlite',
    'admin_password' => '',
    'import_schema' => true,
];

if (!$alreadyInstalled && $_SERVER['REQUEST_METHOD'] === 'POST') {
    $values['db_driver'] = install_post_string('db_driver', 'sqlite') === 'mysql' ? 'mysql' : 'sqlite';
    $values['host'] = trim(install_post_string('host'));
    $values['dbname'] = trim(install_post_string('dbname'));
    $values['user'] = trim(install_post_string('user'));
    $values['pass'] = install_post_string('pass');
    $values['sqlite_path'] = trim(install_post_string('sqlite_path', MASTUR_DATA_DIR . '/mastur.sqlite'));
    $values['admin_password'] = install_post_string('admin_password');
    $values['import_schema'] = isset($_POST['import_schema']);

    $expectedCsrf = $_SESSION['mastur_install_csrf'] ?? '';
    $postedCsrf = install_post_string('csrf');
    if (!is_string($expectedCsrf) || $expectedCsrf === '' || !hash_equals($expectedCsrf, $postedCsrf)) {
        $errors[] = 'Invalid or expired form token. Reload the installer page and try again.';
    }
    if (!$allChecksPass) {
        $errors[] = 'Please resolve the server requirement checks before installing.';
    }
    if ($values['admin_password'] !== '' && trim($values['admin_password']) === '') {
        $errors[] = 'Admin password cannot be only whitespace, or leave it blank to keep the admin panel disabled.';
    } elseif ($values['admin_password'] !== '' && mb_strlen($values['admin_password'], 'UTF-8') < 8) {
        $errors[] = 'Admin password must be at least 8 characters, or leave it blank to keep the admin panel disabled.';
    }
    if ($values['db_driver'] === 'sqlite') {
        if (!extension_loaded('pdo_sqlite')) {
            $errors[] = 'The pdo_sqlite PHP extension is not enabled on this server.';
        }
        if ($values['sqlite_path'] === '') {
            $errors[] = 'SQLite database path is required.';
        }
    } else {
        if (!extension_loaded('pdo_mysql')) {
            $errors[] = 'The pdo_mysql PHP extension is not enabled on this server.';
        }
        if ($values['host'] === '') {
            $errors[] = 'Database host is required.';
        }
        if ($values['dbname'] === '') {
            $errors[] = 'Database name is required.';
        }
        if ($values['user'] === '') {
            $errors[] = 'Database username is required.';
        }
    }

    if (empty($errors)) {
        $pdoOptions = [
            PDO::ATTR_ERRMODE => PDO::ERRMODE_EXCEPTION,
            PDO::ATTR_DEFAULT_FETCH_MODE => PDO::FETCH_ASSOC,
            PDO::ATTR_EMULATE_PREPARES => false,
        ];

        $pdo = null;
        if ($values['db_driver'] === 'sqlite') {
            $rawSqlitePath = $values['sqlite_path'];
            if ($rawSqlitePath !== '') {
                $isAbsolute = $rawSqlitePath[0] === '/'
                    || preg_match('/^[A-Za-z]:[\\\\\\/]/', $rawSqlitePath) === 1;
                if (!$isAbsolute) {
                    $values['sqlite_path'] = MASTUR_INSTALL_ROOT . '/' . ltrim($rawSqlitePath, '/\\');
                }
            }
            $sqliteDir = dirname($values['sqlite_path']);
            if (!is_dir($sqliteDir) && !@mkdir($sqliteDir, 0750, true) && !is_dir($sqliteDir)) {
                $errors[] = 'Could not create SQLite directory: ' . $sqliteDir;
            } else {
                $realSqliteDir = realpath($sqliteDir);
                $realRoot = realpath(MASTUR_INSTALL_ROOT);
                $realUploads = realpath(MASTUR_UPLOADS_DIR);
                $realAssets = realpath(MASTUR_INSTALL_ROOT . '/assets');
                if ($realSqliteDir === false || $realRoot === false) {
                    $errors[] = 'Could not resolve the SQLite database directory.';
                } elseif (
                    $realSqliteDir === $realRoot
                    || !str_starts_with($realSqliteDir . DIRECTORY_SEPARATOR, $realRoot . DIRECTORY_SEPARATOR)
                ) {
                    $errors[] = 'The SQLite database must be inside the Mastur install directory, in a subdirectory (for example data/), so it can be protected from HTTP access.';
                } elseif (
                    ($realUploads !== false && ($realSqliteDir === $realUploads
                        || str_starts_with($realSqliteDir . DIRECTORY_SEPARATOR, $realUploads . DIRECTORY_SEPARATOR)))
                    || ($realAssets !== false && ($realSqliteDir === $realAssets
                        || str_starts_with($realSqliteDir . DIRECTORY_SEPARATOR, $realAssets . DIRECTORY_SEPARATOR)))
                ) {
                    $errors[] = 'The SQLite database cannot be placed inside uploads/ or assets/; choose a dedicated directory such as data/.';
                } elseif (is_link($values['sqlite_path'])) {
                    $errors[] = 'The SQLite database path must not be a symbolic link.';
                } else {
                    // Always write a deny-all .htaccess in the chosen SQLite directory.
                    $htaccess = $realSqliteDir . '/.htaccess';
                    $denyRules = "<IfModule mod_authz_core.c>\n    Require all denied\n</IfModule>\n"
                        . "<IfModule !mod_authz_core.c>\n    Deny from all\n</IfModule>\n";
                    if (@file_put_contents($htaccess, $denyRules, LOCK_EX) === false) {
                        $errors[] = 'Could not write the deny-all .htaccess file in the SQLite directory. Check directory permissions.';
                    } else {
                        try {
                            $pdo = new PDO('sqlite:' . $values['sqlite_path'], null, null, $pdoOptions);
                            $pdo->exec('PRAGMA journal_mode = WAL;');
                            $pdo->exec('PRAGMA busy_timeout = 5000;');
                            $pdo->exec('PRAGMA foreign_keys = ON;');
                        } catch (PDOException $e) {
                            $errors[] = 'Could not open SQLite database: ' . $e->getMessage();
                        }
                    }
                }
            }
        } else {
            try {
                $dsn = 'mysql:host=' . $values['host'] . ';dbname=' . $values['dbname'] . ';charset=utf8mb4';
                $pdo = new PDO($dsn, $values['user'], $values['pass'], $pdoOptions);
            } catch (PDOException $e) {
                // Unknown database (1049): try connecting without dbname and creating it.
                $code = (int) ($e->errorInfo[1] ?? 0);
                if ($code === 1049) {
                    try {
                        $serverDsn = 'mysql:host=' . $values['host'] . ';charset=utf8mb4';
                        $serverPdo = new PDO($serverDsn, $values['user'], $values['pass'], $pdoOptions);
                        $dbIdent = install_quote_identifier($values['dbname']);
                        $serverPdo->exec(
                            "CREATE DATABASE IF NOT EXISTS {$dbIdent} CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci"
                        );
                        $dsn = 'mysql:host=' . $values['host'] . ';dbname=' . $values['dbname'] . ';charset=utf8mb4';
                        $pdo = new PDO($dsn, $values['user'], $values['pass'], $pdoOptions);
                    } catch (PDOException $createEx) {
                        $errors[] = 'Could not create database: ' . $createEx->getMessage();
                    }
                } else {
                    $errors[] = 'Database connection failed: ' . $e->getMessage();
                }
            }
        }

        if ($pdo instanceof PDO && empty($errors)) {
            $schemaLabel = $values['db_driver'] === 'sqlite' ? 'schema.sqlite.sql' : 'schema.sql';
            if ($values['import_schema']) {
                $schemaFile = MASTUR_INSTALL_ROOT . '/' . $schemaLabel;
                $schemaSql = @file_get_contents($schemaFile);
                if ($schemaSql === false) {
                    $errors[] = 'Could not read ' . $schemaLabel . '.';
                } else {
                    $statements = install_parse_schema($schemaSql);
                    try {
                        foreach ($statements as $stmt) {
                            $pdo->exec($stmt);
                        }
                    } catch (PDOException $e) {
                        $errors[] = 'Failed while importing ' . $schemaLabel . ': ' . $e->getMessage();
                    }
                }
            }
            if (empty($errors)) {
                $missingTables = install_missing_tables($pdo, $values['db_driver']);
                if ($missingTables !== []) {
                    $errors[] = 'Database schema is incomplete: missing table(s) ' . implode(', ', $missingTables) . '. '
                        . ($values['import_schema']
                            ? 'The import did not finish; fix the database error above and retry.'
                            : 'Keep "Import database schema" checked or import ' . $schemaLabel . ' manually.');
                }
            }
        }

        if (empty($errors)) {
            if (!is_dir(MASTUR_UPLOADS_DIR)) {
                @mkdir(MASTUR_UPLOADS_DIR, 0755, true);
            }

            $secret = bin2hex(random_bytes(32));
            $configContent = install_build_config(
                $values['db_driver'],
                $values['host'],
                $values['dbname'],
                $values['user'],
                $values['pass'],
                $values['sqlite_path'],
                $secret,
                $values['admin_password']
            );

            $written = file_put_contents(MASTUR_CONFIG_FILE, $configContent, LOCK_EX);
            if ($written === false) {
                $errors[] = 'Could not write config.php. Check directory permissions.';
            } else {
                @chmod(MASTUR_CONFIG_FILE, 0640);
                unset($_SESSION['mastur_install_csrf']);
                $installedNow = true;
                $alreadyInstalled = true;
                $adminEnabled = $values['admin_password'] !== '';
            }
        }
    }
}
?>
<!DOCTYPE html>
<html lang="en">
<head>
    <meta charset="UTF-8">
    <meta name="viewport" content="width=device-width, initial-scale=1.0">
    <title>Install Mastur</title>
    <link rel="icon" type="image/svg+xml" href="assets/img/favicon.svg">
    <link rel="icon" href="assets/img/favicon.ico">
    <style>
        :root {
            color-scheme: light dark;
            --bg: #f3f6f9;
            --card: #ffffff;
            --text: #17212b;
            --muted: #5c6b7a;
            --border: #dce3ea;
            --accent: #2AABEE;
            --accent-hover: #1d96d6;
            --ok: #1b8a5a;
            --ok-bg: #e7f6ee;
            --err: #c0392b;
            --err-bg: #fdecea;
            --warn: #8a6116;
            --warn-bg: #fff6e0;
            --input-bg: #ffffff;
        }
        @media (prefers-color-scheme: dark) {
            :root {
                --bg: #0e1621;
                --card: #17212b;
                --text: #f5f7fa;
                --muted: #8b9bb0;
                --border: #253445;
                --ok: #4cd495;
                --ok-bg: rgba(76, 212, 149, 0.12);
                --err: #ff7b72;
                --err-bg: rgba(255, 123, 114, 0.12);
                --warn: #f0b849;
                --warn-bg: rgba(240, 184, 73, 0.12);
                --input-bg: #0e1621;
            }
        }
        * { box-sizing: border-box; }
        body {
            margin: 0;
            min-height: 100vh;
            display: flex;
            align-items: center;
            justify-content: center;
            padding: 24px 16px;
            font-family: system-ui, -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, sans-serif;
            background: var(--bg);
            color: var(--text);
            line-height: 1.5;
        }
        .card {
            width: 100%;
            max-width: 520px;
            background: var(--card);
            border: 1px solid var(--border);
            border-radius: 16px;
            padding: 28px;
            box-shadow: 0 8px 30px rgba(0, 0, 0, 0.08);
        }
        h1 {
            margin: 0 0 6px;
            font-size: 1.5rem;
            letter-spacing: -0.02em;
        }
        .subtitle {
            margin: 0 0 20px;
            color: var(--muted);
            font-size: 0.95rem;
        }
        .checks {
            list-style: none;
            margin: 0 0 20px;
            padding: 12px 14px;
            border: 1px solid var(--border);
            border-radius: 10px;
            font-size: 0.875rem;
        }
        .checks li {
            display: flex;
            justify-content: space-between;
            gap: 12px;
            padding: 4px 0;
        }
        .badge {
            font-weight: 600;
            font-size: 0.8rem;
            padding: 1px 8px;
            border-radius: 999px;
            white-space: nowrap;
        }
        .badge-ok { color: var(--ok); background: var(--ok-bg); }
        .badge-err { color: var(--err); background: var(--err-bg); }
        .alert {
            padding: 12px 14px;
            border-radius: 10px;
            font-size: 0.9rem;
            margin-bottom: 18px;
        }
        .alert-err { background: var(--err-bg); color: var(--err); border: 1px solid var(--err); }
        .alert-ok { background: var(--ok-bg); color: var(--ok); border: 1px solid var(--ok); }
        .alert-warn { background: var(--warn-bg); color: var(--warn); border: 1px solid var(--warn); }
        .field {
            margin-bottom: 14px;
        }
        label {
            display: block;
            font-size: 0.875rem;
            font-weight: 600;
            margin-bottom: 5px;
        }
        input[type="text"],
        input[type="password"] {
            width: 100%;
            padding: 10px 12px;
            font-size: 0.95rem;
            color: var(--text);
            background: var(--input-bg);
            border: 1px solid var(--border);
            border-radius: 9px;
            outline: none;
        }
        input[type="text"]:focus,
        input[type="password"]:focus {
            border-color: var(--accent);
        }
        .hint {
            display: block;
            margin-top: 4px;
            color: var(--muted);
            font-size: 0.8rem;
        }
        .checkbox {
            display: flex;
            align-items: center;
            gap: 8px;
            margin: 16px 0 20px;
            font-size: 0.9rem;
            font-weight: 500;
            cursor: pointer;
        }
        .btn {
            display: inline-flex;
            align-items: center;
            justify-content: center;
            width: 100%;
            padding: 11px 16px;
            font-size: 0.95rem;
            font-weight: 600;
            color: #ffffff;
            background: var(--accent);
            border: none;
            border-radius: 10px;
            cursor: pointer;
            text-decoration: none;
        }
        .btn:hover { background: var(--accent-hover); }
        .btn:disabled { opacity: 0.55; cursor: not-allowed; }
        .btn-secondary {
            background: transparent;
            color: var(--text);
            border: 1px solid var(--border);
        }
        .btn-secondary:hover { background: rgba(127, 127, 127, 0.08); }
        .actions {
            display: flex;
            gap: 10px;
            margin-top: 16px;
        }
        code {
            font-family: ui-monospace, SFMono-Regular, Menlo, Consolas, monospace;
            font-size: 0.85em;
            padding: 1px 5px;
            border-radius: 5px;
            background: rgba(127, 127, 127, 0.14);
        }
    </style>
</head>
<body>
<main class="card">
    <h1>Mastur Installer</h1>

    <?php if ($installedNow): ?>
        <p class="subtitle">Installation completed successfully.</p>
        <div class="alert alert-ok">
            <code>config.php</code> has been created with a random <code>MASTUR_SECRET</code><?php if ($values['import_schema']): ?> and <code><?= $values['db_driver'] === 'sqlite' ? 'schema.sqlite.sql' : 'schema.sql' ?></code> was imported<?php else: ?> and the existing database schema was verified<?php endif; ?>.
        </div>
        <div class="alert alert-warn">
            For security, please delete <code>install.php</code> from your server now.
        </div>
        <div class="alert alert-ok">
            <strong>Optional automatic TTL cleanup (cron):</strong><br>
            Add this line to your server crontab (runs every 15 minutes):<br>
            <code style="display:block;margin-top:6px;word-break:break-all;">*/15 * * * * <?= htmlspecialchars($phpCliPath, ENT_QUOTES, 'UTF-8') ?> <?= htmlspecialchars(MASTUR_INSTALL_ROOT . '/cleanup.php', ENT_QUOTES, 'UTF-8') ?> >/dev/null 2>&1</code>
            <p class="hint" style="margin-top:6px;">If PHP is not on your server's PATH, replace <code><?= htmlspecialchars($phpCliPath, ENT_QUOTES, 'UTF-8') ?></code> with the full path to your PHP CLI binary.</p>
        </div>
        <div class="actions">
            <a class="btn" href="index.php">Open Mastur</a>
            <?php if ($adminEnabled): ?>
                <a class="btn btn-secondary" href="admin.php">Open Admin Panel</a>
            <?php endif; ?>
        </div>

    <?php elseif ($alreadyInstalled): ?>
        <p class="subtitle">Mastur is already installed.</p>
        <div class="alert alert-warn">
            <code>config.php</code> already exists, so the installer is locked. Delete <code>install.php</code> from your server.
        </div>
        <div class="actions">
            <a class="btn" href="index.php">Open Mastur</a>
            <?php if ($adminEnabled): ?>
                <a class="btn btn-secondary" href="admin.php">Open Admin Panel</a>
            <?php endif; ?>
        </div>

    <?php else: ?>
        <p class="subtitle">Enter your database details to set up Mastur in one step.</p>

        <ul class="checks">
            <?php foreach ($checks as $check): ?>
                <li>
                    <span><?= htmlspecialchars($check['label'], ENT_QUOTES, 'UTF-8') ?></span>
                    <span class="badge <?= $check['ok'] ? 'badge-ok' : 'badge-err' ?>">
                        <?= htmlspecialchars($check['detail'], ENT_QUOTES, 'UTF-8') ?>
                    </span>
                </li>
            <?php endforeach; ?>
        </ul>

        <?php if (!empty($errors)): ?>
            <div class="alert alert-err">
                <?php foreach ($errors as $error): ?>
                    <div><?= htmlspecialchars($error, ENT_QUOTES, 'UTF-8') ?></div>
                <?php endforeach; ?>
            </div>
        <?php endif; ?>

        <form method="post" action="install.php" autocomplete="off">
            <input type="hidden" name="csrf" value="<?= htmlspecialchars(install_csrf_token(), ENT_QUOTES, 'UTF-8') ?>">
            <div class="field">
                <label for="db_driver">Database Type</label>
                <select id="db_driver" name="db_driver" style="width:100%;padding:10px 12px;border:1px solid var(--border);border-radius:8px;background:var(--card);color:var(--text);font-size:14px;">
                    <option value="sqlite" <?= $values['db_driver'] === 'sqlite' ? 'selected' : '' ?>>SQLite (single file, no DB server needed)</option>
                    <option value="mysql" <?= $values['db_driver'] === 'mysql' ? 'selected' : '' ?>>MySQL / MariaDB</option>
                </select>
            </div>

            <div id="mysql-fields" <?= $values['db_driver'] === 'sqlite' ? 'style="display:none;"' : '' ?>>
                <div class="field">
                    <label for="host">Database Host</label>
                    <input type="text" id="host" name="host" value="<?= htmlspecialchars($values['host'], ENT_QUOTES, 'UTF-8') ?>">
                </div>

                <div class="field">
                    <label for="dbname">Database Name</label>
                    <input type="text" id="dbname" name="dbname" value="<?= htmlspecialchars($values['dbname'], ENT_QUOTES, 'UTF-8') ?>" placeholder="e.g. mastur">
                    <span class="hint">Created automatically if it does not exist and your DB user has permission.</span>
                </div>

                <div class="field">
                    <label for="user">Database Username</label>
                    <input type="text" id="user" name="user" value="<?= htmlspecialchars($values['user'], ENT_QUOTES, 'UTF-8') ?>">
                </div>

                <div class="field">
                    <label for="pass">Database Password</label>
                    <input type="password" id="pass" name="pass" value="">
                </div>
            </div>

            <div id="sqlite-fields" <?= $values['db_driver'] === 'sqlite' ? '' : 'style="display:none;"' ?>>
                <div class="field">
                    <label for="sqlite_path">SQLite File Path</label>
                    <input type="text" id="sqlite_path" name="sqlite_path" value="<?= htmlspecialchars($values['sqlite_path'], ENT_QUOTES, 'UTF-8') ?>">
                    <span class="hint">Created automatically (WAL mode). Keep it inside the Mastur directory in a subfolder such as <code>data/</code>, never in <code>uploads/</code> or <code>assets/</code>. The installer adds a deny-all <code>.htaccess</code> there.</span>
                </div>
            </div>

            <div class="field">
                <label for="admin_password">Admin Panel Password <span style="font-weight:400;color:var(--muted);">(optional)</span></label>
                <input type="password" id="admin_password" name="admin_password" value="" minlength="8" autocomplete="new-password" spellcheck="false" autocapitalize="off">
                <span class="hint">At least 8 characters; any characters are allowed, including Unicode. Used for <code>admin.php</code>. Leave blank to keep the admin panel disabled.</span>
            </div>

            <label class="checkbox">
                <input type="checkbox" name="import_schema" value="1" <?= $values['import_schema'] ? 'checked' : '' ?>>
                Import database schema
            </label>

            <button class="btn" type="submit" <?= $allChecksPass ? '' : 'disabled' ?>>
                Install Mastur
            </button>
        </form>
        <script nonce="<?= htmlspecialchars(install_nonce(), ENT_QUOTES, 'UTF-8') ?>">
            (function () {
                var sel = document.getElementById('db_driver');
                var mysql = document.getElementById('mysql-fields');
                var sqlite = document.getElementById('sqlite-fields');
                function toggle() {
                    var isSqlite = sel.value === 'sqlite';
                    mysql.style.display = isSqlite ? 'none' : '';
                    sqlite.style.display = isSqlite ? '' : 'none';
                }
                sel.addEventListener('change', toggle);
                toggle();
            })();
        </script>
    <?php endif; ?>
</main>
</body>
</html>
