<?php

declare(strict_types=1);

/**
 * action=admin_rooms - privacy-safe room list and room deletion.
 * No passwords, no usernames, no message contents are ever exposed.
 */
function handle_admin_rooms(PDO $pdo): void
{
    require_admin_session();

    if (($_SERVER['REQUEST_METHOD'] ?? '') === 'POST') {
        require_admin_csrf();

        $op = post_string('op');
        $room_hash = post_string('room_hash');
        if ($op !== 'delete' || !is_room_hash($room_hash)) {
            api_fail("Invalid room request.", 400, "ADMIN_INVALID_ROOM");
        }

        $uploadFiles = [];
        $pdo->beginTransaction();
        try {
            $uploads = $pdo->prepare("SELECT filename FROM room_uploads WHERE room_hash = ?");
            $uploads->execute([$room_hash]);
            $uploadFiles = $uploads->fetchAll(PDO::FETCH_COLUMN);
            $pdo->prepare("DELETE FROM chat_messages WHERE room_id = ?")->execute([$room_hash]);
            $pdo->prepare("DELETE FROM room_members WHERE room_hash = ?")->execute([$room_hash]);
            $stmt = $pdo->prepare("DELETE FROM chat_rooms WHERE room_hash = ?");
            $stmt->execute([$room_hash]);
            $deleted = $stmt->rowCount() > 0;
            $pdo->commit();
        } catch (Throwable $e) {
            $pdo->rollBack();
            api_fail("Could not delete room.", 500, "ADMIN_DELETE_ROOM_FAILED");
        }

        // Keep metadata for files that failed to unlink so cleanup can retry
        // instead of leaving untracked orphan files behind.
        $gone = delete_upload_files($uploadFiles);
        if ($gone) {
            $in = implode(',', array_fill(0, count($gone), '?'));
            $del = $pdo->prepare("DELETE FROM room_uploads WHERE filename IN ($in)");
            $del->execute($gone);
        }
        api_send_json(["deleted" => $deleted]);
    }

    $sql = "
        SELECT
            r.room_hash,
            r.ttl_minutes,
            (SELECT COUNT(*) FROM room_members rm WHERE rm.room_hash = r.room_hash) AS member_count,
            (SELECT COUNT(*) FROM chat_messages cm WHERE cm.room_id = r.room_hash) AS message_count,
            (SELECT MAX(cm.created_at) FROM chat_messages cm WHERE cm.room_id = r.room_hash) AS last_message_at
        FROM chat_rooms r
        ORDER BY last_message_at DESC, r.room_hash ASC
        LIMIT 100
    ";
    $rows = $pdo->query($sql)->fetchAll(PDO::FETCH_ASSOC);
    $total = (int) $pdo->query("SELECT COUNT(*) FROM chat_rooms")->fetchColumn();
    $rooms = [];
    foreach ($rows as $row) {
        $hash = (string) $row['room_hash'];
        $rooms[] = [
            'room_hash' => $hash,
            'short_id' => substr($hash, 0, 10),
            'ttl_minutes' => (int) $row['ttl_minutes'],
            'member_count' => (int) $row['member_count'],
            'message_count' => (int) $row['message_count'],
            'last_message_at' => $row['last_message_at'] !== null
                ? db_timestamp_iso((string) $row['last_message_at'])
                : null,
        ];
    }

    api_send_json(["rooms" => $rooms, "total" => $total]);
}
