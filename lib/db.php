<?php

declare(strict_types=1);

// === DATABASE ===

/**
 * The one and only PDO handle of a request.
 *
 * Credentials come from config.php. The connection is deliberately NOT cached
 * in a static here: a failed connection has to be reportable per entry point
 * (plain text for the page, JSON for the API) without swallowing the error.
 */
function db_is_sqlite(PDO $pdo): bool
{
    return $pdo->getAttribute(PDO::ATTR_DRIVER_NAME) === 'sqlite';
}

function db_connect(): PDO
{
    // config.php keeps the credentials in file scope, so they have to be
    // pulled into this function's scope explicitly.
    global $db_driver, $sqlite_path, $host, $dbname, $user, $pass;

    $options = [
        PDO::ATTR_ERRMODE => PDO::ERRMODE_EXCEPTION,
        PDO::ATTR_DEFAULT_FETCH_MODE => PDO::FETCH_ASSOC,
        PDO::ATTR_EMULATE_PREPARES => false,
    ];

    if ($db_driver === 'sqlite') {
        $pdo = new PDO("sqlite:$sqlite_path", null, null, $options);
        $pdo->exec('PRAGMA journal_mode = WAL;');
        $pdo->exec('PRAGMA busy_timeout = 5000;');
        $pdo->exec('PRAGMA foreign_keys = ON;');
        return $pdo;
    }

    $pdo = new PDO(
        "mysql:host=$host;dbname=$dbname;charset=utf8mb4",
        $user,
        $pass,
        $options
    );
    // Store and compare every timestamp in UTC. A fixed offset would be wrong
    // for half the year in DST-observing server time zones.
    $pdo->exec("SET time_zone = '+00:00'");
    return $pdo;
}

/**
 * Format a Unix timestamp for database storage/comparison in UTC on both
 * drivers (SQLite CURRENT_TIMESTAMP and MySQL session time_zone are UTC).
 */
function db_format_timestamp(PDO $pdo, int $unixTs): string
{
    return gmdate('Y-m-d H:i:s', $unixTs);
}

/**
 * Convert a database timestamp string ("YYYY-MM-DD HH:MM:SS", stored in UTC
 * on both drivers) to an unambiguous ISO-8601 UTC string.
 */
function db_timestamp_iso(?string $raw): ?string
{
    if ($raw === null || $raw === '') {
        return $raw;
    }
    return str_replace(' ', 'T', $raw) . 'Z';
}
