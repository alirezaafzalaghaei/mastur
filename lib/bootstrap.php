<?php

declare(strict_types=1);

/**
 * Shared bootstrap for every entry point (index.php, api.php, admin.php).
 *
 * Loads the config, fixes the paths and pulls in the small libraries under
 * lib/ plus the API route map. It must never produce output itself.
 */

if (!defined('MASTUR_ROOT')) {
    define('MASTUR_ROOT', realpath(__DIR__ . '/..'));
}

if (!is_file(MASTUR_ROOT . '/config.php')) {
    http_response_code(500);
    header('Content-Type: text/plain; charset=utf-8');
    exit('Missing config.php - open install.php in your browser to set up Mastur.');
}
require_once MASTUR_ROOT . '/config.php';
if (strlen(MASTUR_SECRET) < 32) {
    http_response_code(500);
    header('Content-Type: text/plain; charset=utf-8');
    exit('Set MASTUR_SECRET in config.php to a random string of 32+ characters.');
}
if (!defined('MASTUR_MESSAGE_MAX_STORED')) {
    http_response_code(500);
    header('Content-Type: text/plain; charset=utf-8');
    exit('Define MASTUR_MESSAGE_MAX_STORED in config.php (integer between 256 and 65535).');
}
$masturMessageMaxStored = (int) MASTUR_MESSAGE_MAX_STORED;
if ($masturMessageMaxStored < 256 || $masturMessageMaxStored > 65535) {
    http_response_code(500);
    header('Content-Type: text/plain; charset=utf-8');
    exit('MASTUR_MESSAGE_MAX_STORED in config.php must be an integer between 256 and 65535 (the TEXT column capacity).');
}

require_once __DIR__ . '/http.php';
require_once __DIR__ . '/db.php';
require_once __DIR__ . '/rooms.php';
require_once __DIR__ . '/messages.php';
require_once __DIR__ . '/uploads.php';
require_once __DIR__ . '/admin_settings.php';
require_once __DIR__ . '/ratelimit.php';
require_once __DIR__ . '/pow.php';

require_once MASTUR_ROOT . '/app/routes.php';
