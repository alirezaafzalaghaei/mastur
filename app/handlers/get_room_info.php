<?php

declare(strict_types=1);

/**
 * action=get_room_info - the small room header data (currently the TTL).
 * POST only: the token is a password-equivalent credential and must not appear
 * in URL query strings, access logs, or browser history.
 */
function handle_get_room_info(PDO $pdo): void
{
    require_post();

    $room_hash = post_string("room_id");
    $room = require_room($pdo, $room_hash, post_string("token"));
    api_send_json(["ttl_minutes" => (int) $room["ttl_minutes"]]);
}
