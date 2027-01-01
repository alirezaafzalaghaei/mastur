<?php

declare(strict_types=1);

/**
 * First-run configuration generator for the Docker image.
 *
 * Creates config.php with a random MASTUR_SECRET and a random admin password
 * (unless MASTUR_ADMIN_PASSWORD is supplied), and initializes the SQLite
 * schema when the SQLite driver is selected.
 */

if ($argc < 2) {
    fwrite(STDERR, "Usage: init.php <config-path>\n");
    exit(2);
}

$configPath = $argv[1];
$stateDir = dirname($configPath);
$webRoot = getenv('MASTUR_WEB_ROOT') ?: '/var/www/html';

$driverEnv = getenv('MASTUR_DB_DRIVER');
$driver = $driverEnv !== false && $driverEnv !== ''
    ? strtolower((string) $driverEnv)
    : (getenv('MASTUR_DB_HOST') ? 'mysql' : 'sqlite');
if (!in_array($driver, ['mysql', 'sqlite'], true)) {
    fwrite(STDERR, "Mastur: unsupported MASTUR_DB_DRIVER: {$driver}\n");
    exit(1);
}

$host = (string) (getenv('MASTUR_DB_HOST') ?: 'db');
$dbname = (string) (getenv('MASTUR_DB_NAME') ?: 'mastur');
$user = (string) (getenv('MASTUR_DB_USER') ?: 'mastur');
$pass = getenv('MASTUR_DB_PASS');
if ($pass === false || $pass === '') {
    $sharedPasswordFile = '/run/mastur/db_password';
    $pass = is_readable($sharedPasswordFile)
        ? trim((string) file_get_contents($sharedPasswordFile))
        : '';
}
$pass = (string) $pass;

$sqlitePath = getenv('MASTUR_SQLITE_PATH');
if ($sqlitePath === false || $sqlitePath === '') {
    $sqlitePath = $stateDir . '/data/mastur.sqlite';
}

$secret = bin2hex(random_bytes(32));
$adminFromEnv = getenv('MASTUR_ADMIN_PASSWORD');
$adminGenerated = $adminFromEnv === false || $adminFromEnv === '';
$adminPassword = $adminGenerated ? bin2hex(random_bytes(12)) : (string) $adminFromEnv;

if ($driver === 'sqlite') {
    $sqliteDir = dirname((string) $sqlitePath);
    if (!is_dir($sqliteDir) && !mkdir($sqliteDir, 0775, true) && !is_dir($sqliteDir)) {
        fwrite(STDERR, "Mastur: could not create SQLite directory: {$sqliteDir}\n");
        exit(1);
    }
    $schema = @file_get_contents($webRoot . '/schema.sqlite.sql');
    if ($schema === false) {
        fwrite(STDERR, "Mastur: schema.sqlite.sql is missing under {$webRoot}\n");
        exit(1);
    }
    try {
        $pdo = new PDO('sqlite:' . $sqlitePath, null, null, [
            PDO::ATTR_ERRMODE => PDO::ERRMODE_EXCEPTION,
        ]);
        $pdo->exec('PRAGMA journal_mode = WAL;');
        $pdo->exec('PRAGMA busy_timeout = 5000;');
        $pdo->exec($schema);
    } catch (Throwable $e) {
        fwrite(STDERR, 'Mastur: SQLite initialization failed: ' . $e->getMessage() . "\n");
        exit(1);
    }
}

$config = <<<'PHP'
<?php

/**
 * Mastur configuration.
 *
 * Generated automatically on first Docker container start.
 * Runtime settings live in the app_settings table (admin.php).
 */

if (basename($_SERVER['PHP_SELF']) === basename(__FILE__)) {
    die('Access denied');
}

PHP;
$config .= "\n";
$config .= '$db_driver = ' . var_export($driver, true) . ";\n";
$config .= '$host = ' . var_export($host, true) . ";\n";
$config .= '$dbname = ' . var_export($dbname, true) . ";\n";
$config .= '$user = ' . var_export($user, true) . ";\n";
$config .= '$pass = ' . var_export($pass, true) . ";\n";
$config .= '$sqlite_path = ' . var_export((string) $sqlitePath, true) . ";\n\n";
$config .= "define('MASTUR_SECRET', " . var_export($secret, true) . ");\n";
$config .= "define('MASTUR_ADMIN_PASSWORD', " . var_export($adminPassword, true) . ");\n";
$config .= "define('MASTUR_MESSAGE_MAX_STORED', 2048);\n\n";
$config .= <<<'PHP'
function mastur_client_config(): array
{
    return [
        'messageMaxStored' => MASTUR_MESSAGE_MAX_STORED,
    ];
}
PHP;
$config .= "\n";

if (file_put_contents($configPath, $config, LOCK_EX) === false) {
    fwrite(STDERR, "Mastur: could not write {$configPath}\n");
    exit(1);
}
@chmod($configPath, 0640);

if ($adminGenerated) {
    @file_put_contents($stateDir . '/admin-password.txt', $adminPassword . "\n");
    @chmod($stateDir . '/admin-password.txt', 0600);
    echo "Mastur: generated config.php (driver: {$driver})\n";
    echo "Mastur admin password: {$adminPassword}\n";
    echo "Mastur: admin password also saved to {$stateDir}/admin-password.txt\n";
} else {
    echo "Mastur: generated config.php (driver: {$driver}); admin password from MASTUR_ADMIN_PASSWORD\n";
}
