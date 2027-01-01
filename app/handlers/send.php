<?php

declare(strict_types=1);

/**
 * action=send - store one message for a room the caller has a token for.
 */
function handle_send(PDO $pdo): void
{
    require_post();

    $room = post_string("room_id");
    $token = post_string("token");
    $user = normalize_display_name(post_string("username"));
    $msg = post_string("message");
    $device = trim(post_string("device_id"));
    $avatar = normalize_display_name(post_string("avatar_id"));
    $client_id = trim(post_string("client_id"));
    // A reply target is normally a stored message id. When replying to an
    // optimistic message that did not have a server id yet, the client sends
    // its client_id instead; the server resolves it inside this room.
    $reply_to_raw = trim(post_string("reply_to_id"));
    $reply_to = (ctype_digit($reply_to_raw) && (int) $reply_to_raw > 0)
        ? (int) $reply_to_raw
        : null;
    $reply_to_client_id = trim(post_string("reply_to_client_id"));

    // 1. The sender must prove it belongs to the room. This blocks spam
    //    into guessed room hashes and writes into foreign rooms.
    require_room($pdo, $room, $token);

    $adminSettings = get_admin_settings($pdo);
    if ($adminSettings['read_only']) {
        api_fail("Chat is currently in read-only mode.", 403, "READ_ONLY");
    }

    // 2. SERVER SIDE VALIDATION (never trust the browser)
    if (!valid_length($user, 1, (int) $adminSettings['name_max'])) {
        api_fail("Invalid username.", 400, "INVALID_USERNAME");
    }
    if ($avatar !== "" && !valid_length($avatar, 1, 20)) {
        api_fail("Invalid avatar.", 400, "INVALID_AVATAR");
    }
    if ($msg === "") {
        api_fail("Message is empty.", 400, "MESSAGE_EMPTY");
    }
    // The column stores the encrypted envelope, not the plaintext: check what
    // is really about to be written, or MySQL truncates/fails the insert
    // ("Data truncated for column 'message'") and the message is lost.
    $stored = strlen($msg); // the envelope is ASCII, so bytes == characters
    if ($stored > MASTUR_MESSAGE_MAX_STORED) {
        api_fail(
            "Message is too long after encryption ($stored of " . MASTUR_MESSAGE_MAX_STORED .
            " characters stored). Please shorten it.",
            400,
            "MESSAGE_TOO_LONG",
            ["stored" => $stored, "max" => MASTUR_MESSAGE_MAX_STORED]
        );
    }
    // The column is CHARACTER SET ascii, so anything non-ASCII would be
    // rejected by MySQL as "Incorrect string value" and surface as a 500.
    // Every sealed envelope (base64)
    // is printable ASCII, so this rejects tampered or invalid payloads.
    if (preg_match('/[^\x20-\x7E]/', $msg) === 1) {
        api_fail("Message is not a valid encrypted payload.", 400, "INVALID_PAYLOAD");
    }
    if ($device !== "" && !valid_length($device, 1, 255)) {
        api_fail("Invalid device id.", 400, "INVALID_DEVICE_ID");
    }
    $client_id = valid_client_id($client_id) ? $client_id : "";

    // 3. IDEMPOTENCY: a retry of the same message must never be stored
    //    twice (this is what stops "message sent multiple times").
    //    A retry returns here, so
    //    the rate limit below never sees it - that is intentional, a duplicate
    //    of a message already stored costs the server nothing.
    if ($client_id !== "") {
        $existing = find_message_by_client_id($pdo, $room, $client_id);
        if ($existing !== null) {
            api_send_json(["ok" => true, "id" => $existing, "duplicate" => true]);
        }
    }

    // 4. A reply must point at a message in THIS room.
    //    Without this check a client could store a reply_to_id belonging to
    //    another room. Nothing leaks today - the client resolves the id from
    //    the messages it already holds, so a foreign id just renders empty -
    //    but the server was accepting a reference it has no business storing,
    //    and a future client that resolved replies by id alone would leak it.
    if ($reply_to === null && $reply_to_client_id !== "") {
        if (!valid_client_id($reply_to_client_id)) {
            api_fail("Cannot reply to that message.", 400, "INVALID_REPLY");
        }
        $target = $pdo->prepare(
            "SELECT id FROM chat_messages WHERE room_id = ? AND client_id = ? LIMIT 1"
        );
        $target->execute([$room, $reply_to_client_id]);
        $targetId = $target->fetchColumn();
        if ($targetId === false) {
            api_fail("Cannot reply to that message.", 400, "INVALID_REPLY");
        }
        $reply_to = (int) $targetId;
    }
    if ($reply_to !== null) {
        $target = $pdo->prepare(
            "SELECT 1 FROM chat_messages WHERE id = ? AND room_id = ? LIMIT 1"
        );
        $target->execute([$reply_to, $room]);
        if ($target->fetchColumn() === false) {
            api_fail("Cannot reply to that message.", 400, "INVALID_REPLY");
        }
    }

    // 5. RATE LIMIT (per device).
    //    Applies to all non-duplicate sends from a device.
    //    device_id is a random per-device value generated in the browser and
    //    rotated when the display name changes. It is stored with messages for
    //    two reasons only: per-device send pacing here, and letting fetch /
    //    fetch_older mark the caller's own messages (`own`) even when several
    //    people share the same display name. It is never returned to clients.
    $delaySec = (int) ($adminSettings['message_delay_seconds'] ?? 1);
    if ($device !== "" && $delaySec > 0) {
        $cutoff = db_format_timestamp($pdo, time() - $delaySec);
        $limit = $pdo->prepare(
            "SELECT COUNT(*) FROM chat_messages WHERE device_id = ? AND created_at > ?"
        );
        $limit->execute([$device, $cutoff]);
        if ((int) $limit->fetchColumn() > 0) {
            header("Retry-After: {$delaySec}");
            api_fail("Please wait {$delaySec}s between messages.", 429, "RATE_LIMITED", ["seconds" => $delaySec]);
        }
    }

    // 6. SAVE MESSAGE
    $inserted = insert_message(
        $pdo,
        $room,
        $user,
        $avatar,
        $reply_to,
        $msg,
        $device,
        $client_id
    );
    remember_room_member($pdo, $room, $user, $avatar);

    api_send_json(["ok" => true, "id" => $inserted]);
}
