<?php

declare(strict_types=1);

/**
 * Stateless proof-of-work (CPU puzzle) for room creation and joining.
 *
 * Challenges are HMAC-signed so the server stores nothing until a solution is
 * actually submitted and accepted, at which point the challenge is inserted
 * into `pow_used` to prevent replay.
 */

const POW_CHALLENGE_TTL_SECONDS = 300; // 5 minutes

function leading_zero_bits(string $binaryHash): int
{
    $zeros = 0;
    $len = strlen($binaryHash);
    for ($i = 0; $i < $len; $i++) {
        $byte = ord($binaryHash[$i]);
        if ($byte === 0) {
            $zeros += 8;
            continue;
        }
        for ($bit = 7; $bit >= 0; $bit--) {
            if (($byte & (1 << $bit)) !== 0) {
                return $zeros;
            }
            $zeros++;
        }
    }
    return $zeros;
}

function pow_sign(string $challenge, int $ts, int $bits): string
{
    return hash_hmac('sha256', $challenge . '|' . $ts . '|' . $bits, MASTUR_SECRET);
}

function pow_make_challenge(int $bits): array
{
    $bits = max(0, min(28, $bits));
    $challenge = bin2hex(random_bytes(16));
    $ts = time();
    return [
        'challenge' => $challenge,
        'ts' => $ts,
        'sig' => pow_sign($challenge, $ts, $bits),
        'bits' => $bits,
    ];
}

function pow_verify(
    PDO $pdo,
    string $challenge,
    int $ts,
    string $sig,
    string $nonce,
    int $bits,
    ?int $now = null
): bool {
    if ($bits <= 0) {
        return true;
    }
    if (preg_match('/\A[a-f0-9]{32}\z/', $challenge) !== 1) {
        return false;
    }
    if (preg_match('/\A[a-f0-9]{64}\z/', $sig) !== 1) {
        return false;
    }
    if (preg_match('/\A[0-9]{1,20}\z/', $nonce) !== 1) {
        return false;
    }

    $expectedSig = pow_sign($challenge, $ts, $bits);
    if (!hash_equals($expectedSig, $sig)) {
        return false;
    }

    $currentTime = $now ?? time();
    if ($ts > $currentTime + 60 || ($currentTime - $ts) > POW_CHALLENGE_TTL_SECONDS) {
        return false;
    }

    $digest = hash('sha256', $challenge . ':' . $nonce, true);
    if (leading_zero_bits($digest) < $bits) {
        return false;
    }

    try {
        $stmt = $pdo->prepare('INSERT INTO pow_used (challenge, used_at) VALUES (?, ?)');
        $stmt->execute([$challenge, db_format_timestamp($pdo, $currentTime)]);
    } catch (PDOException $e) {
        if ((string) $e->getCode() === '23000') {
            return false; // challenge already used
        }
        throw $e;
    }

    // Opportunistically prune expired challenges (~1% of successful verifications).
    if (random_int(1, 100) === 1) {
        pow_prune_used($pdo, $currentTime);
    }

    return true;
}

/**
 * Validate the PoW fields on the current POST request when the admin enabled
 * proof-of-work. Aborts with POW_INVALID when missing or wrong.
 */
function require_pow_if_enabled(PDO $pdo, int $bits): void
{
    $bits = max(0, min(28, $bits));
    if ($bits <= 0) {
        return;
    }
    $challenge = post_string('challenge');
    $ts = (int) post_string('ts', '0');
    $sig = post_string('sig');
    $nonce = post_string('nonce');
    if (!pow_verify($pdo, $challenge, $ts, $sig, $nonce, $bits)) {
        api_fail("Proof of work required or invalid.", 400, "POW_INVALID");
    }
}

function pow_prune_used(PDO $pdo, ?int $now = null): int
{
    $cutoff = db_format_timestamp($pdo, ($now ?? time()) - POW_CHALLENGE_TTL_SECONDS);
    $stmt = $pdo->prepare('DELETE FROM pow_used WHERE used_at < ?');
    $stmt->execute([$cutoff]);
    return $stmt->rowCount();
}
