<?php

declare(strict_types=1);

define('MASTUR_SECRET', str_repeat('a', 64));
require_once __DIR__ . '/../lib/db.php';
require_once __DIR__ . '/../lib/pow.php';

function assert_true(bool $cond, string $msg): void
{
    if (!$cond) {
        fwrite(STDERR, "FAIL: {$msg}\n");
        exit(1);
    }
}

function solve_pow_php(string $challenge, int $bits): string
{
    if ($bits <= 0) {
        return '0';
    }
    for ($n = 0; $n < 10000000; $n++) {
        $digest = hash('sha256', $challenge . ':' . $n, true);
        if (leading_zero_bits($digest) >= $bits) {
            return (string) $n;
        }
    }
    throw new RuntimeException('Could not solve PoW in limit');
}

$pdo = new PDO('sqlite::memory:');
$pdo->setAttribute(PDO::ATTR_ERRMODE, PDO::ERRMODE_EXCEPTION);
$pdo->exec('CREATE TABLE pow_used (challenge TEXT PRIMARY KEY, used_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP)');

// 1. leading_zero_bits sanity
assert_true(leading_zero_bits("\x00\x00\x0f\xff") === 20, 'leading_zero_bits 20');
assert_true(leading_zero_bits("\x80\x00") === 0, 'leading_zero_bits 0');
assert_true(leading_zero_bits("\x01") === 7, 'leading_zero_bits 7');

// 2. pow_bits = 0 skips check
assert_true(pow_verify($pdo, '', 0, '', '', 0) === true, 'bits=0 skips verification');

// 3. Valid solution accepted
$bits = 8;
$ch = pow_make_challenge($bits);
$nonce = solve_pow_php($ch['challenge'], $bits);
assert_true(
    pow_verify($pdo, $ch['challenge'], $ch['ts'], $ch['sig'], $nonce, $bits, $ch['ts']) === true,
    'valid solution accepted'
);

// 4. Reused challenge rejected
assert_true(
    pow_verify($pdo, $ch['challenge'], $ch['ts'], $ch['sig'], $nonce, $bits, $ch['ts']) === false,
    'reused challenge rejected'
);

// 5. Wrong signature rejected
$ch2 = pow_make_challenge($bits);
$nonce2 = solve_pow_php($ch2['challenge'], $bits);
$badSig = str_repeat('0', 64);
assert_true(
    pow_verify($pdo, $ch2['challenge'], $ch2['ts'], $badSig, $nonce2, $bits, $ch2['ts']) === false,
    'wrong sig rejected'
);

// 6. Tampered bits rejected
assert_true(
    pow_verify($pdo, $ch2['challenge'], $ch2['ts'], $ch2['sig'], $nonce2, $bits - 1, $ch2['ts']) === false,
    'tampered bits rejected'
);

// 7. Expired ts rejected
assert_true(
    pow_verify($pdo, $ch2['challenge'], $ch2['ts'], $ch2['sig'], $nonce2, $bits, $ch2['ts'] + POW_CHALLENGE_TTL_SECONDS + 1) === false,
    'expired ts rejected'
);

// 8. Too few zero bits rejected (using wrong nonce with < bits zeros)
$ch3 = pow_make_challenge(16);
$badNonce = '0';
while (leading_zero_bits(hash('sha256', $ch3['challenge'] . ':' . $badNonce, true)) >= 16) {
    $badNonce = (string) ((int) $badNonce + 1);
}
assert_true(
    pow_verify($pdo, $ch3['challenge'], $ch3['ts'], $ch3['sig'], $badNonce, 16, $ch3['ts']) === false,
    'too few zero bits rejected'
);

echo "OK: pow_test.php passed\n";
