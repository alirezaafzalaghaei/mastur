<?php

declare(strict_types=1);

/**
 * JSON API front controller.
 *
 * Every response - success, validation error, unknown action, server error -
 * is JSON, and every one of them ends the request.
 */

require_once __DIR__ . '/lib/bootstrap.php';

api_headers();

$action = isset($_GET['action']) && is_string($_GET['action']) ? $_GET['action'] : '';

$handler = $action !== '' ? mastur_handler($action) : null;
if ($handler === null) {
    api_fail("Unknown action.", 400, "UNKNOWN_ACTION");
}

try {
    $pdo = db_connect();
} catch (PDOException $e) {
    api_fail("Database connection error.", 500, "DB_CONNECTION");
}

try {
    $handler($pdo);
} catch (Throwable $e) {
    error_log("mastur API error [" . $action . "]: " . $e->getMessage());
    api_fail("Server error. Please try again.", 500, "SERVER_ERROR");
}
