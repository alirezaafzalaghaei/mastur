<?php

declare(strict_types=1);

// === MESSAGES ===

/** Columns sent to clients - never device_id. */
const MESSAGE_COLUMNS = "id, room_id, username, avatar_id, reply_to_id, message, created_at, client_id";

/** Columns queried internally; device_id only feeds mark_message_ownership(). */
const MESSAGE_COLUMNS_INTERNAL = MESSAGE_COLUMNS . ", device_id";

/**
 * Normalize `created_at` on a page of messages to ISO-8601 with an explicit offset.
 */
function normalize_message_timestamps(array $msgs): array
{
    foreach ($msgs as $i => $m) {
        if (isset($m["created_at"]) && is_string($m["created_at"])) {
            $msgs[$i]["created_at"] = db_timestamp_iso($m["created_at"]);
        }
    }
    return $msgs;
}

/**
 * Flag each message with `own` when it was sent by the requesting device, then
 * strip device_id so the value never leaves the server.
 */
function mark_message_ownership(array $msgs, string $device): array
{
    foreach ($msgs as $i => $m) {
        $msgs[$i]["own"] = $device !== "" && isset($m["device_id"]) && hash_equals($device, (string) $m["device_id"]);
        unset($msgs[$i]["device_id"]);
    }
    return $msgs;
}

/** Optional device id parameter carried by read endpoints. */
function read_device_id(): string
{
    $device = trim(post_string("device_id"));
    return ($device !== "" && valid_length($device, 1, 255)) ? $device : "";
}

/** Id of an already stored message with this client id, or null. */
function find_message_by_client_id(PDO $pdo, string $room, string $client_id): ?int
{
    $dupe = $pdo->prepare("SELECT id FROM chat_messages WHERE room_id = ? AND client_id = ? LIMIT 1");
    $dupe->execute([$room, $client_id]);
    $existing = $dupe->fetchColumn();
    return $existing === false ? null : (int) $existing;
}

/**
 * Insert a message. Returns the new message id.
 */
function insert_message(
    PDO $pdo,
    string $room,
    string $user,
    string $avatar,
    ?int $reply_to,
    string $msg,
    string $device,
    string $client_id
): int {
    $sql = "INSERT INTO chat_messages
            (room_id, username, avatar_id, reply_to_id, message, device_id, client_id)
            VALUES (?, ?, ?, ?, ?, ?, ?)";
    // NULL (not "") so several messages without a client id never collide
    // with the unique (room_id, client_id) index.
    $params = [$room, $user, $avatar, $reply_to, $msg, $device, $client_id === "" ? null : $client_id];

    try {
        $stmt = $pdo->prepare($sql);
        $stmt->execute($params);
        return (int) $pdo->lastInsertId();
    } catch (PDOException $e) {
        $code = (string) $e->getCode();
        $driverCode = (int) ($e->errorInfo[1] ?? 0);

        // Two requests carrying the same client_id raced each other: the loser
        // of the race must report the winner's id, not an error.
        if ($client_id !== "" && ($code === "23000" || $driverCode === 1062)) {
            $existing = find_message_by_client_id($pdo, $room, $client_id);
            if ($existing !== null) {
                return $existing;
            }
            throw $e;
        }

        throw $e;
    }
}

/**
 * Delete expired messages in chunks and return the number of deleted messages.
 *
 * MySQL forbids LIMIT in a multiple-table DELETE, so expired IDs are collected
 * first and deleted in small batches to stay well under max_allowed_packet.
 */
function purge_expired_messages(PDO $pdo): int
{
    if (db_is_sqlite($pdo)) {
        $sql = "SELECT m.id FROM chat_messages m
                JOIN chat_rooms r ON r.room_hash = m.room_id
                WHERE r.ttl_minutes > 0
                  AND datetime(m.created_at) < datetime('now', '-' || r.ttl_minutes || ' minutes')
                LIMIT 5000";
    } else {
        $sql = "SELECT m.id FROM chat_messages m
                JOIN chat_rooms r ON r.room_hash = m.room_id
                WHERE r.ttl_minutes > 0
                  AND m.created_at < NOW() - INTERVAL r.ttl_minutes MINUTE
                LIMIT 5000";
    }
    $stmt = $pdo->query($sql);
    $ids = $stmt->fetchAll(PDO::FETCH_COLUMN);
    if (!$ids) {
        return 0;
    }
    $deleted = 0;
    foreach (array_chunk($ids, 500) as $chunk) {
        $in = implode(",", array_fill(0, count($chunk), "?"));
        $del = $pdo->prepare("DELETE FROM chat_messages WHERE id IN ($in)");
        $del->execute($chunk);
        $deleted += $del->rowCount();
    }
    return $deleted;
}
