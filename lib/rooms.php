<?php

declare(strict_types=1);

// === ROOMS ===

/**
 * Room access token: proves the caller knows the room password without ever
 * sending it again, and without any extra table/column. It is derived from the
 * stored bcrypt hash, so it also rotates whenever the password changes.
 *
 * MASTUR_SECRET is folded into the HMAC key. Without it the derivation is
 * fully published in this file, so anybody who ever obtained a room's
 * password_hash could recompute a valid token offline. The secret lives only
 * in this installation's config.php, which makes that impossible.
 *
 * Changing the secret invalidates tokens already held in browsers. They
 * recover on their own: the client notices a rejected token and re-joins with
 * the room password it already has. No
 * message, room list or history is touched by this.
 */
function room_token(string $room_hash, string $password_hash): string
{
    return hash_hmac(
        "sha256",
        "mastur-room:" . $room_hash,
        $password_hash . "\x00" . MASTUR_SECRET
    );
}

/** Room row (or null). */
function get_room(PDO $pdo, $room_hash): ?array
{
    if (!is_room_hash($room_hash)) {
        return null;
    }
    $stmt = $pdo->prepare(
        "SELECT password_hash, ttl_minutes FROM chat_rooms WHERE room_hash = ? LIMIT 1"
    );
    $stmt->execute([$room_hash]);
    $room = $stmt->fetch();
    return $room ?: null;
}

/** Reject the request unless the room exists and the token matches. */
function require_room(PDO $pdo, $room_hash, $token): array
{
    $room = get_room($pdo, $room_hash);
    $given = is_string($token) ? $token : "";
    // A missing room and a wrong token must look identical; otherwise this
    // response becomes an unauthenticated room-hash existence oracle.
    if (!$room || $given === "" || !hash_equals(room_token((string) $room_hash, (string) $room["password_hash"]), $given)) {
        api_fail("Access denied. Please join the room again.", 401, "ACCESS_DENIED");
    }
    return $room;
}

/**
 * Remember a member. Two people may pick the same name on purpose - the chat is
 * anonymous and the member list is purely cosmetic - so this is a best effort
 * "add once" and never rejects a second row.
 */
function remember_room_member(PDO $pdo, string $room_hash, string $username, string $avatar = ''): void
{
    // Members list: only add a row the first time.
    $exists = $pdo->prepare(
        "SELECT 1 FROM room_members WHERE room_hash = ? AND username = ? LIMIT 1"
    );
    $exists->execute([$room_hash, $username]);
    if ($exists->fetchColumn()) {
        if ($avatar !== '') {
            $update = $pdo->prepare(
                "UPDATE room_members SET avatar_id = ? WHERE room_hash = ? AND username = ?"
            );
            $update->execute([$avatar, $room_hash, $username]);
        }
        return;
    }
    $insert = $pdo->prepare(
        "INSERT INTO room_members (room_hash, username, avatar_id) VALUES (?, ?, ?)"
    );
    $insert->execute([$room_hash, $username, $avatar]);
}
