<?php

declare(strict_types=1);

/**
 * API route map:  ?action=<name>  ->  handler function.
 *
 * Adding an endpoint is a two step change: drop handle_x() into
 * app/handlers/x.php and add the entry here. An action that is not in this map
 * can never run, so the JSON front controller always answers with JSON and
 * never falls through into the HTML page.
 */
const MASTUR_ROUTES = [
    'send' => 'handle_send',
    'fetch' => 'handle_fetch',
    'fetch_older' => 'handle_fetch_older',
    'join_room' => 'handle_join_room',
    'leave_room' => 'handle_leave_room',
    'upload' => 'handle_upload',
    'get_room_info' => 'handle_get_room_info',
    'get_full_members' => 'handle_get_full_members',
    'pow_challenge' => 'handle_pow_challenge',
    'client_config' => 'handle_client_config',
    // Admin endpoints
    'admin_stats' => 'handle_admin_stats',
    'admin_settings' => 'handle_admin_settings',
    'admin_rooms' => 'handle_admin_rooms',
    'admin_cleanup' => 'handle_admin_cleanup',
];

/**
 * Resolve ?action= to a callable, loading its file on first use.
 * Returns null for anything unknown.
 */
function mastur_handler(string $action): ?callable
{
    if (!preg_match('/\A[a-z_]{1,40}\z/', $action) || !isset(MASTUR_ROUTES[$action])) {
        return null;
    }
    $file = MASTUR_ROOT . '/app/handlers/' . $action . '.php';
    if (!is_file($file)) {
        return null; // map and filesystem out of sync - never include blindly
    }
    require_once $file;
    $fn = MASTUR_ROUTES[$action];
    return function_exists($fn) ? $fn : null;
}
