<?php

declare(strict_types=1);

/**
 * action=pow_challenge - issue a stateless HMAC-signed proof-of-work challenge
 * for creating a new room.
 */
function handle_pow_challenge(PDO $pdo): void
{
    $settings = get_admin_settings($pdo);
    $bits = max(0, min(28, (int) $settings['pow_bits']));
    api_send_json(pow_make_challenge($bits));
}
