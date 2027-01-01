<?php

declare(strict_types=1);

/**
 * DB-backed admin settings stored in `app_settings`.
 */

function admin_settings_defaults(): array
{
    return [
        // Access & moderation
        'allow_room_creation' => true,
        'allow_uploads' => true,
        'read_only' => false,
        'max_rooms' => 0,
        'max_room_members' => 0,
        'pow_bits' => 18,
        // Room lifespan (TTL) in minutes (0 = forever)
        'ttl_options' => '0,60,1440,10080,43200,525600',
        'ttl_default' => 1440,
        'ttl_max' => 525600,
        // Messages
        'page_size' => 100,
        'message_delay_seconds' => 1,
        // Uploads
        'max_upload_bytes' => 5242880,
        'allow_upload_image' => true,
        'allow_upload_video' => false,
        'allow_upload_zip' => false,
        'allow_upload_audio' => true,
        // Name & password limits (characters)
        'name_max' => 16,
        'room_name_max' => 50,
        'password_min' => 6,
        'password_max' => 200,
        // Admin note shown to users when they press the info button
        'admin_note' => '',
    ];
}

function admin_note_max_length(): int
{
    return 2000;
}

/** Normalize the admin note: LF line endings, trimmed, length capped. */
function normalize_admin_note(string $value): string
{
    $value = str_replace(["\r\n", "\r"], "\n", $value);
    $value = trim($value);
    if (mb_strlen($value, 'UTF-8') > admin_note_max_length()) {
        $value = mb_substr($value, 0, admin_note_max_length(), 'UTF-8');
    }
    return $value;
}

function admin_settings_bool_keys(): array
{
    return [
        'allow_room_creation',
        'allow_uploads',
        'read_only',
        'allow_upload_image',
        'allow_upload_video',
        'allow_upload_zip',
        'allow_upload_audio',
    ];
}

function admin_settings_int_bounds(): array
{
    return [
        'max_rooms' => [0, 100000],
        'max_room_members' => [0, 10000],
        'pow_bits' => [0, 28],
        'ttl_default' => [0, 5256000],
        'ttl_max' => [0, 5256000],
        'page_size' => [10, 500],
        'message_delay_seconds' => [0, 3600],
        'max_upload_bytes' => [10240, 33554432],
        'name_max' => [5, 16],
        'room_name_max' => [5, 100],
        'password_min' => [1, 100],
        'password_max' => [6, 500],
    ];
}

/** Parse stored allowed room lifetimes into sorted unique non-negative minutes. */
function admin_ttl_options(array $settings): array
{
    $values = array_values(array_unique(array_filter(
        array_map('intval', explode(',', (string) ($settings['ttl_options'] ?? ''))),
        static fn(int $v): bool => $v >= 0
    )));
    sort($values);
    return $values;
}

function get_admin_settings(PDO $pdo, bool $refresh = false): array
{
    static $cache = null;
    if (!$refresh && $cache !== null) {
        return $cache;
    }

    $settings = admin_settings_defaults();
    $rows = $pdo->query("SELECT setting_key, setting_value FROM app_settings")->fetchAll(PDO::FETCH_KEY_PAIR);

    foreach (admin_settings_bool_keys() as $k) {
        if (array_key_exists($k, $rows)) {
            $settings[$k] = $rows[$k] === '1';
        }
    }
    foreach (array_keys(admin_settings_int_bounds()) as $k) {
        if (array_key_exists($k, $rows)) {
            $settings[$k] = max(0, (int) $rows[$k]);
        }
    }
    if (array_key_exists('ttl_options', $rows) && trim((string) $rows['ttl_options']) !== '') {
        $settings['ttl_options'] = (string) $rows['ttl_options'];
    }
    if (array_key_exists('admin_note', $rows)) {
        $settings['admin_note'] = (string) $rows['admin_note'];
    }

    $cache = $settings;
    return $cache;
}

function save_admin_settings(PDO $pdo, array $patch): array
{
    $next = get_admin_settings($pdo);

    foreach (admin_settings_bool_keys() as $k) {
        if (array_key_exists($k, $patch)) {
            $next[$k] = (bool) $patch[$k];
        }
    }

    foreach (admin_settings_int_bounds() as $k => [$min, $max]) {
        if (array_key_exists($k, $patch)) {
            $next[$k] = max($min, min($max, (int) $patch[$k]));
        }
    }

    if (array_key_exists('admin_note', $patch)) {
        $next['admin_note'] = normalize_admin_note((string) $patch['admin_note']);
    }

    if (array_key_exists('ttl_options', $patch)) {
        $clean = array_values(array_unique(array_filter(
            array_map('intval', explode(',', (string) $patch['ttl_options'])),
            static fn(int $v): bool => $v >= 0 && $v <= 5256000
        )));
        sort($clean);
        if ($clean !== []) {
            $next['ttl_options'] = implode(',', $clean);
        }
    }

    $ttlValues = array_values(array_filter(
        array_map('intval', explode(',', (string) $next['ttl_options'])),
        static fn(int $v): bool => $v >= 0 && $v <= 5256000
    ));
    if ($ttlValues === []) {
        $ttlValues = [0];
        $next['ttl_options'] = '0';
    }
    if (!in_array((int) $next['ttl_default'], $ttlValues, true)) {
        // Removing the current default from ttl_options selects the first remaining option.
        if (array_key_exists('ttl_options', $patch) && !array_key_exists('ttl_default', $patch)) {
            $next['ttl_default'] = $ttlValues[0];
        } else {
            throw new InvalidArgumentException('Default lifetime must be one of the allowed lifetimes.');
        }
    }
    if ((int) $next['ttl_max'] < (int) $next['ttl_default']) {
        throw new InvalidArgumentException('Maximum lifetime cannot be less than the default lifetime.');
    }
    if ((int) $next['password_min'] > (int) $next['password_max']) {
        throw new InvalidArgumentException('Minimum password length cannot exceed maximum password length.');
    }

    $upsertSql = db_is_sqlite($pdo)
        ? "INSERT INTO app_settings (setting_key, setting_value, updated_at)
           VALUES (?, ?, CURRENT_TIMESTAMP)
           ON CONFLICT(setting_key) DO UPDATE SET setting_value = excluded.setting_value, updated_at = CURRENT_TIMESTAMP"
        : "INSERT INTO app_settings (setting_key, setting_value)
           VALUES (?, ?)
           ON DUPLICATE KEY UPDATE setting_value = VALUES(setting_value)";
    $stmt = $pdo->prepare($upsertSql);
    $pdo->beginTransaction();
    try {
        foreach ($next as $k => $v) {
            $stmt->execute([$k, is_bool($v) ? ($v ? '1' : '0') : (string) $v]);
        }
        $pdo->commit();
    } catch (Throwable $e) {
        $pdo->rollBack();
        throw $e;
    }

    get_admin_settings($pdo, true);
    return $next;
}
