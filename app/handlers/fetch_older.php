<?php

declare(strict_types=1);

/**
 * action=fetch_older - one page of history before the oldest loaded message.
 * Answers { messages, page_size } so clients can tell whether more history exists
 * without relying on a possibly stale config snapshot.
 * POST only, because the room token must never appear in URLs or access logs.
 */
function handle_fetch_older(PDO $pdo): void
{
    require_post();

    $room_hash = post_string("room_id");
    $before_id = (int) post_string("before_id", "0");
    require_room($pdo, $room_hash, post_string("token"));

    $pageSize = (int) get_admin_settings($pdo)['page_size'];
    $device = read_device_id();
    $stmt = $pdo->prepare(
        "SELECT " . MESSAGE_COLUMNS_INTERNAL . " FROM chat_messages WHERE room_id = ? AND id < ? ORDER BY id DESC LIMIT " . $pageSize
    );
    $stmt->execute([$room_hash, $before_id]);
    $msgs = array_reverse($stmt->fetchAll()); // Reverse so they are chronological

    $msgs = mark_message_ownership(normalize_message_timestamps($msgs), $device);

    api_send_json([
        "messages" => $msgs,
        "page_size" => $pageSize,
    ]);
}
