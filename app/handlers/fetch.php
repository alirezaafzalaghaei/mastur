<?php

declare(strict_types=1);

/**
 * action=fetch - batched poll for the active room plus the room list badges.
 * Answers { rooms, min_ids, invalid }. `rooms` maps valid room hashes to new
 * messages; `min_ids` maps each valid room hash to its oldest stored message id
 * (null when empty) so clients can prune locally cached messages the server has
 * purged; `invalid` lists room hashes whose token was rejected so the client can
 * re-join and retry only those rooms.
 */
function handle_fetch(PDO $pdo): void
{
    require_post();

    $raw = post_string("data");
    $requests = json_decode($raw, true);
    if (!is_array($requests)) {
        api_fail("Invalid request.", 400, "INVALID_REQUEST");
    }
    if (count($requests) > 50) {
        api_fail("Too many rooms in a single request.", 400, "TOO_MANY_ROOMS");
    }

    // Housekeeping, but only once in a while (never on every single poll).
    // Guarded separately: a failing cleanup must never take polling down.
    if (random_int(1, 30) === 1) {
        try {
            purge_expired_messages($pdo);
        } catch (Throwable $e) {
            error_log("mastur purge messages error: " . $e->getMessage());
        }
        try {
            purge_expired_uploads($pdo);
        } catch (Throwable $e) {
            error_log("mastur purge uploads error: " . $e->getMessage());
        }
    }

    $pageSize = (int) get_admin_settings($pdo)['page_size'];
    $device = read_device_id();
    $results = [];
    $minIds = [];
    $invalid = [];

    foreach ($requests as $room_hash => $request) {
        if (!is_array($request)) {
            continue;
        }
        $last_id = (int) ($request["last_id"] ?? 0);
        $token = is_string($request["token"] ?? null) ? $request["token"] : "";
        if (!is_room_hash($room_hash)) {
            continue;
        }
        $room = get_room($pdo, $room_hash);
        if (!$room || !hash_equals(room_token($room_hash, (string) $room["password_hash"]), $token)) {
            $invalid[] = $room_hash;
            continue;
        }

        $minStmt = $pdo->prepare("SELECT MIN(id) FROM chat_messages WHERE room_id = ?");
        $minStmt->execute([$room_hash]);
        $min = $minStmt->fetchColumn();
        $minIds[$room_hash] = $min === null || $min === false ? null : (int) $min;

        if ($last_id <= 0) {
            // FIRST LOAD: latest page of messages, sorted back to normal order
            $stmt = $pdo->prepare("SELECT " . MESSAGE_COLUMNS_INTERNAL . " FROM (
                SELECT " . MESSAGE_COLUMNS_INTERNAL . " FROM chat_messages WHERE room_id = ?
                ORDER BY id DESC LIMIT " . $pageSize . "
            ) AS sub ORDER BY id ASC");
            $stmt->execute([$room_hash]);
        } else {
            // POLLING: page through new messages in bounded batches.
            $stmt = $pdo->prepare(
                "SELECT " . MESSAGE_COLUMNS_INTERNAL . " FROM chat_messages WHERE room_id = ? AND id > ? ORDER BY id ASC LIMIT " . $pageSize
            );
            $stmt->execute([$room_hash, $last_id]);
        }

        $msgs = mark_message_ownership(normalize_message_timestamps($stmt->fetchAll()), $device);
        if (!empty($msgs)) {
            $results[$room_hash] = $msgs;
        }
    }

    api_send_json([
        "rooms" => (object) $results,
        "min_ids" => (object) $minIds,
        "invalid" => array_values(array_unique($invalid)),
        "page_size" => $pageSize,
    ]);
}
