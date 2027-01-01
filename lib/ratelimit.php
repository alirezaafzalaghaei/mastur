<?php

declare(strict_types=1);

// === RATE LIMITING ===

/** Longest window any caller uses; older rows are pruned opportunistically. */
const RATE_LIMIT_MAX_WINDOW_SECONDS = 86400;

/** Best-effort client address for throttling. X-Forwarded-For is not trusted. */
function rate_limit_client_ip(): string
{
    $ip = (string) ($_SERVER['REMOTE_ADDR'] ?? '');
    return $ip !== '' ? $ip : 'unknown';
}

/**
 * Opaque bucket key so raw IP addresses and room hashes never leave memory
 * (also keeps bucket length bounded for the varchar column).
 */
function rate_limit_bucket(string $scope, string $subject = ''): string
{
    return substr($scope . ':' . hash_hmac('sha256', $subject, MASTUR_SECRET), 0, 160);
}

/** Sum of recorded weights in the active window (old rows for the bucket are removed). */
function rate_limit_total(PDO $pdo, string $bucket, int $windowSeconds): int
{
    $cutoff = db_format_timestamp($pdo, time() - $windowSeconds);
    $del = $pdo->prepare("DELETE FROM rate_limits WHERE bucket = ? AND hit_at <= ?");
    $del->execute([$bucket, $cutoff]);
    $stmt = $pdo->prepare(
        "SELECT COALESCE(SUM(weight), 0) FROM rate_limits WHERE bucket = ? AND hit_at > ?"
    );
    $stmt->execute([$bucket, $cutoff]);
    return (int) $stmt->fetchColumn();
}

function rate_limit_record(PDO $pdo, string $bucket, int $cost = 1): void
{
    $stmt = $pdo->prepare(
        "INSERT INTO rate_limits (bucket, hit_at, weight) VALUES (?, ?, ?)"
    );
    $stmt->execute([$bucket, db_format_timestamp($pdo, time()), max(1, $cost)]);
    if (random_int(1, 100) === 1) {
        rate_limit_prune($pdo);
    }
}

/** True when the bucket already reached its limit (no row is added). */
function rate_limit_is_limited(PDO $pdo, string $bucket, int $limit, int $windowSeconds): bool
{
    if ($limit <= 0) {
        return false;
    }
    return rate_limit_total($pdo, $bucket, $windowSeconds) >= $limit;
}

/** Record one hit (or weighted cost) when it stays within the limit. */
function rate_limit_consume(
    PDO $pdo,
    string $bucket,
    int $limit,
    int $windowSeconds,
    int $cost = 1
): bool {
    if ($limit <= 0) {
        return true;
    }
    $cost = max(1, $cost);
    if (rate_limit_total($pdo, $bucket, $windowSeconds) + $cost > $limit) {
        return false;
    }
    rate_limit_record($pdo, $bucket, $cost);
    return true;
}

function rate_limit_prune(PDO $pdo, ?int $now = null): int
{
    $cutoff = db_format_timestamp($pdo, ($now ?? time()) - RATE_LIMIT_MAX_WINDOW_SECONDS);
    $stmt = $pdo->prepare("DELETE FROM rate_limits WHERE hit_at <= ?");
    $stmt->execute([$cutoff]);
    return $stmt->rowCount();
}

function api_rate_limited(int $seconds): void
{
    $seconds = max(1, $seconds);
    header("Retry-After: {$seconds}");
    api_fail(
        "Too many requests. Please wait and try again.",
        429,
        "RATE_LIMITED",
        ["seconds" => $seconds]
    );
}
