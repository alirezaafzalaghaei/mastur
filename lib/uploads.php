<?php

declare(strict_types=1);

// === UPLOADS ===

/** Encrypted uploads live here, next to the front controller. */
const UPLOAD_DIR = 'uploads';

/** Absolute path of the uploads directory. */
function upload_path(string $filename = ''): string
{
    return MASTUR_ROOT . '/' . UPLOAD_DIR . ($filename !== '' ? '/' . $filename : '');
}

/** Make sure uploads/ exists and is writable. */
function ensure_upload_dir(): bool
{
    $dir = upload_path();
    if (!is_dir($dir) && !@mkdir($dir, 0755, true) && !is_dir($dir)) {
        return false;
    }
    return is_writable($dir);
}

/**
 * Record an uploaded file with its room TTL expiration (NULL = never expire).
 * Only metadata already visible to the server during upload is stored.
 */
function record_room_upload(PDO $pdo, string $filename, string $roomHash, int $ttlMinutes): void
{
    $safe = basename($filename);
    $expiresAt = $ttlMinutes > 0
        ? db_format_timestamp($pdo, time() + ($ttlMinutes * 60))
        : null;

    $stmt = $pdo->prepare(
        "INSERT INTO room_uploads (filename, room_hash, expires_at) VALUES (?, ?, ?)"
    );
    $stmt->execute([$safe, $roomHash, $expiresAt]);
}

/**
 * Delete uploaded files by their stored filenames. Returns the filenames whose
 * file is now gone (deleted or already missing); files that fail to unlink are
 * omitted so their metadata row can be kept and retried later.
 */
function delete_upload_files(array $filenames): array
{
    $gone = [];
    foreach ($filenames as $raw) {
        $name = (string) $raw;
        $safe = basename($name);
        if ($safe === '' || $safe !== $name) {
            continue;
        }
        $path = upload_path($safe);
        if (!is_file($path) || @unlink($path)) {
            $gone[] = $name;
        }
    }
    return $gone;
}

/**
 * Delete expired files from uploads/ and remove their rows from room_uploads.
 * Returns the number of expired upload records removed.
 */
function purge_expired_uploads(PDO $pdo): int
{
    $now = db_format_timestamp($pdo, time());
    $stmt = $pdo->prepare(
        "SELECT u.filename FROM room_uploads u
         WHERE (u.expires_at IS NOT NULL AND u.expires_at < ?)
            OR NOT EXISTS (SELECT 1 FROM chat_rooms r WHERE r.room_hash = u.room_hash)
         LIMIT 5000"
    );
    $stmt->execute([$now]);
    $files = $stmt->fetchAll(PDO::FETCH_COLUMN);
    if (!$files) {
        return 0;
    }

    $deleted = 0;
    foreach (array_chunk($files, 500) as $chunk) {
        $gone = delete_upload_files($chunk);
        if (!$gone) {
            continue;
        }
        $in = implode(',', array_fill(0, count($gone), '?'));
        $del = $pdo->prepare("DELETE FROM room_uploads WHERE filename IN ($in)");
        $del->execute($gone);
        $deleted += $del->rowCount();
    }
    return $deleted;
}
