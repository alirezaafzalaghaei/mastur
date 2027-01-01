<?php

declare(strict_types=1);

/**
 * action=upload - store one client-encrypted upload and answer with its
 * (unguessable) filename. Uploads are opaque ciphertext, so the server never
 * inspects the content or assigns a content-derived extension.
 */
function handle_upload(PDO $pdo): void
{
    require_post();

    $room_hash = post_string("room_id");
    $room = require_room($pdo, $room_hash, post_string("token"));

    $adminSettings = get_admin_settings($pdo);
    if (!$adminSettings['allow_uploads']) {
        api_fail("File uploads are currently disabled by the administrator.", 403, "UPLOADS_DISABLED");
    }
    if (!empty($adminSettings['read_only'])) {
        api_fail("Chat is currently in read-only mode.", 403, "READ_ONLY");
    }

    // Uploads are client-encrypted, so the server cannot inspect the real
    // content type. The client declares one of the UI categories and the
    // server enforces the administrator's per-category switches for it.
    $kind = trim(post_string("kind"));
    $kindSettings = [
        "image" => "allow_upload_image",
        "video" => "allow_upload_video",
        "zip" => "allow_upload_zip",
        "audio" => "allow_upload_audio",
    ];
    if (!isset($kindSettings[$kind])) {
        api_fail("Invalid upload type.", 400, "INVALID_UPLOAD_TYPE");
    }
    if (empty($adminSettings[$kindSettings[$kind]])) {
        api_fail("This upload type is disabled by the administrator.", 403, "UPLOAD_TYPE_DISABLED");
    }

    $maxBytes = (int) $adminSettings['max_upload_bytes'];

    $file = $_FILES["file"] ?? null;
    if (!is_array($file) || !isset($file["tmp_name"]) || !is_string($file["tmp_name"])) {
        api_fail("No file uploaded.", 400, "NO_FILE_UPLOADED");
    }
    $tmpName = $file["tmp_name"];
    $error = (int) ($file["error"] ?? UPLOAD_ERR_NO_FILE);
    if ($error !== UPLOAD_ERR_OK) {
        api_fail("Upload failed (error code " . $error . ").", 400, "UPLOAD_FAILED", ["code" => $error]);
    }
    $size = (int) ($file["size"] ?? 0);
    if ($size < 1 || $size > $maxBytes) {
        $limitLabel = $maxBytes >= 1048576
            ? round($maxBytes / 1048576, 2) . ' MB'
            : round($maxBytes / 1024, 1) . ' KB';
        api_fail("Files must be between 1 byte and " . $limitLabel . ".", 400, "UPLOAD_SIZE_RANGE", ["limit" => $limitLabel]);
    }
    if (!is_uploaded_file($tmpName)) {
        api_fail("Invalid upload.", 400, "INVALID_UPLOAD");
    }

    // Rate limits protect both request throughput and disk space (counts and
    // total encrypted bytes per client IP / per room over rolling windows).
    $ip = rate_limit_client_ip();
    $uploadCaps = [
        [rate_limit_bucket('upload_count_ip', $ip), 30, 600, 1],
        [rate_limit_bucket('upload_count_room', $room_hash), 120, 600, 1],
        [rate_limit_bucket('upload_bytes_ip', $ip), 200 * 1024 * 1024, 3600, $size],
        [rate_limit_bucket('upload_bytes_room', $room_hash), 1024 * 1024 * 1024, 86400, $size],
    ];
    foreach ($uploadCaps as [$bucket, $limit, $window, $cost]) {
        if (!rate_limit_consume($pdo, $bucket, $limit, $window, $cost)) {
            api_rate_limited($window);
        }
    }

    // Every upload is opaque AES-256-GCM ciphertext stored as a random .bin file.
    $ext = "bin";
    if (!ensure_upload_dir()) {
        api_fail("Uploads are not writable on the server.", 500, "UPLOADS_NOT_WRITABLE");
    }

    $filename = bin2hex(random_bytes(16)) . "." . $ext;
    $destination = upload_path($filename);
    if (!move_uploaded_file($tmpName, $destination)) {
        api_fail("Could not store the upload.", 500, "UPLOAD_STORE_FAILED");
    }
    try {
        record_room_upload($pdo, $filename, $room_hash, (int) ($room['ttl_minutes'] ?? 0));
    } catch (Throwable $e) {
        @unlink($destination);
        api_fail("Could not store the upload.", 500, "UPLOAD_STORE_FAILED");
    }
    api_send_json(["file" => $filename]);
}
