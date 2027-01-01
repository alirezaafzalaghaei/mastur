<?php

declare(strict_types=1);

/**
 * action=get_full_members - everyone who ever joined the room, oldest first.
 * POST only: the token is a password-equivalent credential and must not appear
 * in URL query strings, access logs, or browser history.
 */
function handle_get_full_members(PDO $pdo): void
{
    require_post();

    $room_hash = post_string("room_id");
    require_room($pdo, $room_hash, post_string("token"));
    $ip = rate_limit_client_ip();
    if (!rate_limit_consume($pdo, rate_limit_bucket('members_ip_room', $ip . '|' . $room_hash), 120, 600)) {
        api_rate_limited(600);
    }

    // Keep the caller's stored avatar in sync with their current profile so a
    // changed profile emoji reaches other members on their next member refresh.
    $selfUser = normalize_display_name(post_string("username"));
    $selfAvatar = normalize_display_name(post_string("avatar_id"));
    if ($selfUser !== "" && $selfAvatar !== "") {
        $nameMax = (int) get_admin_settings($pdo)['name_max'];
        if (valid_length($selfUser, 1, $nameMax) && valid_length($selfAvatar, 1, 20)) {
            remember_room_member($pdo, $room_hash, $selfUser, $selfAvatar);
        }
    }

    // Bounded page size and offset so a huge room cannot return an unbounded
    // list in one response. The client always walks pages with limit/offset.
    $limit = (int) post_string('limit');
    $offsetRaw = post_string('offset');
    if ($limit <= 0 || !ctype_digit($offsetRaw)) {
        api_fail('limit and offset are required.', 400, 'INVALID_REQUEST');
    }
    $limit = min(500, $limit);
    $offset = (int) $offsetRaw;

    // Members, their join date, and the avatar emoji stored on the member row
    // when they joined (or last updated it via get_full_members).
    $stmt = $pdo->prepare(
        "SELECT rm.username,
                MIN(rm.joined_at) AS joined_at,
                MAX(rm.avatar_id) AS avatar_id
         FROM room_members rm
         WHERE rm.room_hash = ?
         GROUP BY rm.username
         ORDER BY joined_at ASC, rm.username ASC
         LIMIT " . $limit . " OFFSET " . $offset
    );
    $stmt->execute([$room_hash]);

    $rows = $stmt->fetchAll();
    foreach ($rows as $i => $row) {
        if (isset($row['joined_at']) && is_string($row['joined_at'])) {
            $rows[$i]['joined_at'] = db_timestamp_iso($row['joined_at']);
        }
    }

    api_send_json($rows);
}
