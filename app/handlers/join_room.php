<?php

declare(strict_types=1);

/**
 * action=join_room - join an existing room or create a new one.
 * Both paths answer with a room token the client then uses everywhere else.
 */
function handle_join_room(PDO $pdo): void
{
    require_post();

    $room_hash = post_string("room_id");
    $pass_plain = post_string("auth");
    $ttl = (int) post_string("ttl", "0");
    $user = normalize_display_name(post_string("username"));
    $avatar = normalize_display_name(post_string("avatar_id"));
    $mode = post_string("mode") === "create" ? "create" : "join";

    $adminSettings = get_admin_settings($pdo);
    $nameMax = (int) $adminSettings['name_max'];
    $ttlMax = (int) $adminSettings['ttl_max'];
    $ttlAllowed = admin_ttl_options($adminSettings);

    if (!is_room_hash($room_hash)) {
        api_fail("Invalid room id.", 400, "INVALID_ROOM_ID");
    }
    if (!valid_length($user, 1, $nameMax)) {
        api_fail("Please pick a name with 1-" . $nameMax . " characters.", 400, "NAME_LENGTH", ["min" => 1, "max" => $nameMax]);
    }
    if ($avatar !== "" && !valid_length($avatar, 1, 20)) {
        api_fail("Invalid avatar.", 400, "INVALID_AVATAR");
    }
    // The browser never sends the room password. It sends `auth`, a PBKDF2
    // value derived with a salt different from the encryption key's, so the
    // server cannot get from `auth` to the message key.
    if (preg_match('/\A[a-f0-9]{64}\z/', $pass_plain) !== 1) {
        api_fail("Invalid credentials format. Reload the page.", 400, "INVALID_CREDENTIALS");
    }

    $room = get_room($pdo, $room_hash);
    $powBits = max(0, min(28, (int) $adminSettings['pow_bits']));
    $ip = rate_limit_client_ip();

    if ($mode === "join") {
        // --- SCENARIO 1: JOINING AN EXISTING ROOM ---
        // Throttle and require PoW before revealing whether the room exists,
        // otherwise the 404/401 split is an unauthenticated room-hash oracle.
        if (!rate_limit_consume($pdo, rate_limit_bucket('join_ip', $ip), 120, 60)) {
            api_rate_limited(60);
        }
        $failIp = rate_limit_bucket('join_fail_ip', $ip);
        $failIpRoom = rate_limit_bucket('join_fail_ip_room', $ip . '|' . $room_hash);
        $failRoom = rate_limit_bucket('join_fail_room', $room_hash);
        if (rate_limit_is_limited($pdo, $failIp, 60, 300)
            || rate_limit_is_limited($pdo, $failIpRoom, 10, 300)
            || rate_limit_is_limited($pdo, $failRoom, 100, 300)
        ) {
            api_rate_limited(300);
        }
        $joinSuccessIp = rate_limit_bucket('join_success_ip', $ip);
        if (rate_limit_is_limited($pdo, $joinSuccessIp, 60, 600)) {
            api_rate_limited(600);
        }
        require_pow_if_enabled($pdo, $powBits);
        if (!$room) {
            rate_limit_record($pdo, $failIp, 1);
            rate_limit_record($pdo, $failIpRoom, 1);
            api_fail("Room not found.", 404, "ROOM_NOT_FOUND");
        }
        if (!password_verify($pass_plain, (string) $room["password_hash"])) {
            rate_limit_record($pdo, $failIp, 1);
            rate_limit_record($pdo, $failIpRoom, 1);
            rate_limit_record($pdo, $failRoom, 1);
            api_fail("Invalid password.", 401, "INVALID_PASSWORD");
        }
        if ($adminSettings['max_room_members'] > 0) {
            $check = $pdo->prepare("SELECT 1 FROM room_members WHERE room_hash = ? AND username = ? LIMIT 1");
            $check->execute([$room_hash, $user]);
            $alreadyMember = (bool) $check->fetchColumn();
            if (!$alreadyMember) {
                $cntStmt = $pdo->prepare("SELECT COUNT(*) FROM room_members WHERE room_hash = ?");
                $cntStmt->execute([$room_hash]);
                if ((int) $cntStmt->fetchColumn() >= $adminSettings['max_room_members']) {
                    api_fail("This room has reached the maximum number of members.", 403, "ROOM_FULL");
                }
            }
        }
        rate_limit_record($pdo, $joinSuccessIp, 1);
        $status = "ok";
    } else {
        // --- SCENARIO 2: CREATING A NEW ROOM ---
        if (!$adminSettings['allow_room_creation']) {
            api_fail("Room creation is currently disabled by the administrator.", 403, "ROOM_CREATION_DISABLED");
        }
        if ($ttl < 0 || $ttl > $ttlMax || !in_array($ttl, $ttlAllowed, true)) {
            api_fail("Invalid room expiration value.", 400, "INVALID_TTL");
        }
        if ($adminSettings['max_rooms'] > 0) {
            $roomCount = (int) $pdo->query("SELECT COUNT(*) FROM chat_rooms")->fetchColumn();
            if ($roomCount >= $adminSettings['max_rooms']) {
                api_fail("Maximum number of rooms reached. Please contact the administrator.", 403, "MAX_ROOMS_REACHED");
            }
        }
        if (!rate_limit_consume($pdo, rate_limit_bucket('room_create_ip', $ip), 30, 3600)) {
            api_rate_limited(3600);
        }
        require_pow_if_enabled($pdo, $powBits);
        if ($room) {
            api_fail("Room already exists.", 409, "ROOM_EXISTS");
        }
        // Minimum password length is enforced in the browser only: the server
        // never sees the plaintext password.
        $hash = password_hash($pass_plain, PASSWORD_DEFAULT);
        try {
            $stmt = $pdo->prepare(
                "INSERT INTO chat_rooms (room_hash, password_hash, ttl_minutes) VALUES (?, ?, ?)"
            );
            $stmt->execute([$room_hash, $hash, $ttl]);
        } catch (PDOException $e) {
            if ((string) $e->getCode() === "23000") {
                api_fail("Room already exists.", 409, "ROOM_EXISTS"); // lost a create race
            }
            throw $e;
        }
        $room = ["password_hash" => $hash, "ttl_minutes" => $ttl];
        $status = "created";
    }

    remember_room_member($pdo, $room_hash, $user, $avatar);

    api_send_json([
        "status" => $status,
        "token" => room_token($room_hash, (string) $room["password_hash"]),
    ]);
}
