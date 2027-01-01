<?php

declare(strict_types=1);

// === HTTP HELPERS ===

/**
 * Per-request CSP nonce for the small inline scripts in index.php/admin.php.
 */
function csp_nonce(): string
{
    static $nonce = '';
    if ($nonce === '') {
        $nonce = base64_encode(random_bytes(18));
    }
    return $nonce;
}

/** True when the request reached PHP over HTTPS (directly or via a proxy). */
function is_https_request(): bool
{
    if (!empty($_SERVER['HTTPS']) && strtolower((string) $_SERVER['HTTPS']) !== 'off') {
        return true;
    }
    if ((string) ($_SERVER['SERVER_PORT'] ?? '') === '443') {
        return true;
    }
    $forwarded = (string) ($_SERVER['HTTP_X_FORWARDED_PROTO'] ?? '');
    if ($forwarded !== '') {
        $first = strtolower(trim(explode(',', $forwarded)[0]));
        if ($first === 'https') {
            return true;
        }
    }
    return false;
}

/**
 * Security headers for the JSON API, SPA page, and admin panel.
 * Idempotent within a request.
 */
function api_headers(): void
{
    static $sent = false;
    if ($sent) {
        return;
    }
    $sent = true;

    header("X-Content-Type-Options: nosniff");
    header("X-Frame-Options: DENY");
    header("Referrer-Policy: no-referrer");
    header("X-Robots-Tag: noindex, nofollow");
    header("Cache-Control: no-store, no-cache, must-revalidate, max-age=0");
    header("Pragma: no-cache");
    header(
        "Content-Security-Policy: default-src 'self'; " .
        "script-src 'self' 'nonce-" . csp_nonce() . "'; style-src 'self' 'unsafe-inline'; " .
        "img-src 'self' data: blob: https:; media-src 'self' blob: https:; connect-src 'self'; " .
        "object-src 'none'; base-uri 'self'; form-action 'self'; frame-ancestors 'none'"
    );
}

function api_send_json($data, int $code = 200): void
{
    http_response_code($code);
    header("Content-Type: application/json; charset=utf-8");
    // JSON_HEX_* keeps < > & ' " hex escaped, so an accidental HTML embedding
    // of a response can never introduce markup.
    echo json_encode(
        $data,
        JSON_UNESCAPED_UNICODE | JSON_HEX_TAG | JSON_HEX_AMP | JSON_HEX_APOS | JSON_HEX_QUOT
    );
    exit();
}

function api_fail(string $message, int $code = 400, ?string $errorCode = null, array $params = []): void
{
    $payload = ["error" => $message];
    if ($errorCode !== null) {
        $payload["code"] = $errorCode;
    }
    if ($params !== []) {
        $payload["params"] = $params;
    }
    api_send_json($payload, $code);
}

/** Only hex encoded SHA-256 room hashes are accepted. */
function is_room_hash($hash): bool
{
    return is_string($hash) && preg_match('/\A[a-f0-9]{64}\z/', $hash) === 1;
}

/** Client generated message id used for exactly-once sending. */
function valid_client_id($id): bool
{
    return is_string($id) && preg_match('/\A[A-Za-z0-9_-]{8,40}\z/', $id) === 1;
}

/** Only POST is accepted. A link or a prefetcher must never change server state. */
function require_post(): void
{
    if (($_SERVER['REQUEST_METHOD'] ?? '') !== 'POST') {
        header('Allow: POST');
        api_fail("POST only.", 405, "POST_ONLY");
    }
}

/** Read a string parameter from the POST body only (tokens must never be in URLs). */
function post_string(string $name, string $default = ''): string
{
    $value = $_POST[$name] ?? null;
    return is_string($value) ? $value : $default;
}

/**
 * Normalize a display name / avatar: trim Unicode whitespace and zero-width
 * characters (including the Persian half-space U+200C) from both ends, and
 * collapse internal whitespace/newlines to single spaces.
 */
function normalize_display_name(string $value): string
{
    $edge = '/\A[\s\p{Z}\x{200B}-\x{200F}\x{2060}\x{FEFF}]+|[\s\p{Z}\x{200B}-\x{200F}\x{2060}\x{FEFF}]+\z/u';
    $cleaned = preg_replace($edge, '', $value) ?? $value;
    $cleaned = preg_replace('/[\r\n\t\f\v ]+/u', ' ', $cleaned) ?? $cleaned;
    return trim($cleaned);
}

// === INSTALL PATH NAMESPACE ===

/**
 * Normalized URL path of the directory containing this Mastur install.
 * Empty string when installed at the web root, otherwise "/sub/dir" (no trailing slash).
 */
function mastur_base_path(): string
{
    $script = (string) ($_SERVER['SCRIPT_NAME'] ?? '');
    if ($script === '' || $script[0] !== '/') {
        return '';
    }
    $script = str_replace('\\', '/', $script);
    $dir = preg_match('/\.php$/i', $script) === 1 ? dirname($script) : $script;
    $dir = preg_replace('#/+#', '/', $dir) ?? $dir;
    $dir = rtrim($dir, '/');
    return $dir === '' ? '' : $dir;
}

/** Origin-wide instance key: "/" at the web root, otherwise the install base path. */
function mastur_storage_instance(): string
{
    $base = mastur_base_path();
    return $base === '' ? '/' : $base;
}

/**
 * Prefix for browser localStorage keys. Must stay in sync with storage.ts and sw.js.
 */
function mastur_storage_prefix(): string
{
    return 'mastur:' . mastur_storage_instance() . ':';
}

/** Cookie name for the admin session, unique per install path. */
function mastur_admin_session_name(): string
{
    return 'mastur_admin_' . substr(hash('sha256', 'mastur-admin:' . mastur_base_path()), 0, 16);
}

/** Cookie path for the admin session, matching this install directory. */
function mastur_admin_cookie_path(): string
{
    $base = mastur_base_path();
    return $base === '' ? '/' : $base . '/';
}

// === ADMIN SESSION GUARD ===

/** Start the hardened admin session if not already active. */
function start_admin_session(): void
{
    if (session_status() === PHP_SESSION_NONE) {
        session_set_cookie_params([
            'lifetime' => 0,
            'path' => mastur_admin_cookie_path(),
            'secure' => is_https_request(),
            'httponly' => true,
            'samesite' => 'Strict',
        ]);
        session_name(mastur_admin_session_name());
        session_start();
    }
}

/** True only when the admin session was authenticated for this install path. */
function is_admin_session_active(): bool
{
    start_admin_session();
    return isset($_SESSION['mastur_admin'])
        && $_SESSION['mastur_admin'] === true
        && ($_SESSION['mastur_admin_scope'] ?? null) === mastur_base_path();
}

/** Mark the current session as authenticated for this install path. */
function mark_admin_session_active(): void
{
    $_SESSION['mastur_admin'] = true;
    $_SESSION['mastur_admin_scope'] = mastur_base_path();
}

/** Abort with 401 JSON unless an admin session is active. */
function require_admin_session(): void
{
    if (!is_admin_session_active()) {
        api_fail("Admin login required.", 401, "ADMIN_LOGIN_REQUIRED");
    }
}

/** Abort with 403 JSON unless the request carries a valid admin CSRF header. */
function require_admin_csrf(): void
{
    $token = (string) ($_SERVER['HTTP_X_CSRF_TOKEN'] ?? '');
    $expected = (string) ($_SESSION['csrf'] ?? '');
    if ($expected === '' || !hash_equals($expected, $token)) {
        api_fail("Bad CSRF token.", 403, "BAD_CSRF");
    }
}

// === VALIDATION HELPERS ===

/** UTF-8 aware string length (requires ext-mbstring). */
function str_len(string $value): int
{
    return mb_strlen($value, "UTF-8");
}

function valid_length(string $value, int $min, int $max): bool
{
    $len = str_len($value);
    return $len >= $min && $len <= $max;
}
