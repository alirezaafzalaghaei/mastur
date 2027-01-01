<?php

declare(strict_types=1);

/**
 * action=admin_cleanup - purge expired messages according to each room's
 * ttl_minutes and expired uploads. POST only, CSRF protected.
 */
function handle_admin_cleanup(PDO $pdo): void
{
    require_admin_session();
    require_post();
    require_admin_csrf();

    try {
        $deleted = purge_expired_messages($pdo);
        $deletedFiles = purge_expired_uploads($pdo);
        $prunedPow = pow_prune_used($pdo);
        $prunedRateLimits = rate_limit_prune($pdo);
    } catch (Throwable $e) {
        api_fail("Cleanup failed.", 500, "ADMIN_CLEANUP_FAILED");
    }

    api_send_json([
        "deleted_messages" => $deleted,
        "deleted_files" => $deletedFiles,
        "pruned_pow" => $prunedPow,
        "pruned_rate_limits" => $prunedRateLimits,
    ]);
}
