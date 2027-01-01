<?php

declare(strict_types=1);

/**
 * action=client_config - public runtime settings that can change while a client
 * stays open (read-only mode, uploads, limits, TTL options). No secrets or
 * per-request information are returned.
 */
function handle_client_config(PDO $pdo): void
{
    $admin = get_admin_settings($pdo);
    api_send_json([
        'messageMaxStored' => MASTUR_MESSAGE_MAX_STORED,
        'allowRoomCreation' => !empty($admin['allow_room_creation']),
        'allowUploads' => !empty($admin['allow_uploads']),
        'readOnly' => !empty($admin['read_only']),
        'ttlOptions' => admin_ttl_options($admin),
        'ttlDefault' => (int) $admin['ttl_default'],
        'ttlMax' => (int) $admin['ttl_max'],
        'pageSize' => (int) $admin['page_size'],
        'maxUploadBytes' => (int) $admin['max_upload_bytes'],
        'nameMax' => (int) $admin['name_max'],
        'roomNameMax' => (int) $admin['room_name_max'],
        'passwordMin' => (int) $admin['password_min'],
        'passwordMax' => (int) $admin['password_max'],
        'adminNote' => (string) $admin['admin_note'],
        'allowedUploadTypes' => [
            'image' => !empty($admin['allow_upload_image']),
            'video' => !empty($admin['allow_upload_video']),
            'zip' => !empty($admin['allow_upload_zip']),
            'audio' => !empty($admin['allow_upload_audio']),
        ],
    ]);
}
