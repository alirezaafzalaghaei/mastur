<?php

declare(strict_types=1);

/** action=admin_stats - return room / member / message counts. Requires admin session. */
function handle_admin_stats(PDO $pdo): void
{
    require_admin_session();

    $rooms = (int) $pdo->query("SELECT COUNT(*) FROM chat_rooms")->fetchColumn();
    $members = (int) $pdo->query("SELECT COUNT(*) FROM room_members")->fetchColumn();
    $messages = (int) $pdo->query("SELECT COUNT(*) FROM chat_messages")->fetchColumn();
    $since24h = db_format_timestamp($pdo, time() - 86400);
    $stmt24h = $pdo->prepare("SELECT COUNT(*) FROM chat_messages WHERE created_at >= ?");
    $stmt24h->execute([$since24h]);
    $messages24h = (int) $stmt24h->fetchColumn();

    $uploadsCount = 0;
    $uploadsBytes = 0;
    $uploadDir = upload_path();
    if (is_dir($uploadDir)) {
        $entries = @scandir($uploadDir);
        if (is_array($entries)) {
            foreach ($entries as $entry) {
                if ($entry === '.' || $entry === '..' || $entry[0] === '.') {
                    continue;
                }
                $full = $uploadDir . '/' . $entry;
                if (is_file($full)) {
                    $uploadsCount++;
                    $uploadsBytes += (int) (@filesize($full) ?: 0);
                }
            }
        }
    }

    api_send_json([
        "rooms" => $rooms,
        "members" => $members,
        "messages" => $messages,
        "messages_24h" => $messages24h,
        "uploads_count" => $uploadsCount,
        "uploads_bytes" => $uploadsBytes,
    ]);
}