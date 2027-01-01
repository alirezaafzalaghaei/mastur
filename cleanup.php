<?php

declare(strict_types=1);

/**
 * CLI cron job: purge expired messages and uploaded files based on room TTL.
 *
 * Example crontab (every 15 minutes):
 *   *\/15 * * * * /usr/bin/php /path/to/mastur/cleanup.php >/dev/null 2>&1
 */

if (PHP_SAPI !== 'cli') {
    http_response_code(403);
    header('Content-Type: text/plain; charset=UTF-8');
    echo "Forbidden: CLI only.\n";
    exit(1);
}

require_once __DIR__ . '/lib/bootstrap.php';

try {
    $pdo = db_connect();
    $deletedMessages = purge_expired_messages($pdo);
    $deletedFiles = purge_expired_uploads($pdo);
    $prunedPow = pow_prune_used($pdo);
    $prunedRateLimits = rate_limit_prune($pdo);
    echo sprintf(
        "Cleanup complete: %d expired message(s), %d expired file(s), %d PoW challenge(s), %d rate-limit row(s) removed.\n",
        $deletedMessages,
        $deletedFiles,
        $prunedPow,
        $prunedRateLimits
    );
} catch (Throwable $e) {
    fwrite(STDERR, 'Cleanup failed: ' . $e->getMessage() . "\n");
    exit(1);
}
