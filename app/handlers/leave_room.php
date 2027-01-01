<?php

declare(strict_types=1);

/**
 * action=leave_room - drop a username from the (cosmetic) member list.
 * POST only, so prefetchers/links can never leave a room by accident.
 */
function handle_leave_room(PDO $pdo): void
{
    require_post();

    $room_hash = post_string("room_id");
    $username = normalize_display_name(post_string("username"));
    require_room($pdo, $room_hash, post_string("token"));
    $nameMax = (int) get_admin_settings($pdo)['name_max'];
    if (!valid_length($username, 1, $nameMax)) {
        api_fail("Invalid username.", 400, "INVALID_USERNAME");
    }

    // NOTE: every member of a room shares the one room token, and the token
    // says nothing about WHO is asking, so this cannot be restricted to the
    // caller's own row. Any member who knows another member's display name can
    // remove it. The list is purely cosmetic - it shows who has been in the
    // room, not who is in it - and there is no server-side identity in this
    // app to check against, so this is documented rather than enforced.
    $stmt = $pdo->prepare(
        "DELETE FROM room_members WHERE room_hash = ? AND username = ?"
    );
    $stmt->execute([$room_hash, $username]);

    api_send_json(["ok" => true]);
}
