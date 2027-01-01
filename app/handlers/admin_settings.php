<?php

declare(strict_types=1);

/**
 * action=admin_settings - read or update DB-backed runtime admin settings.
 * GET  -> returns current settings JSON.
 * POST -> updates provided fields (CSRF protected) and returns updated settings JSON.
 */
function handle_admin_settings(PDO $pdo): void
{
    require_admin_session();

    if (($_SERVER['REQUEST_METHOD'] ?? '') === 'POST') {
        require_admin_csrf();

        $patch = [];
        foreach (admin_settings_bool_keys() as $k) {
            if (array_key_exists($k, $_POST) && is_string($_POST[$k])) {
                $patch[$k] = ($_POST[$k] === '1');
            }
        }
        foreach (array_keys(admin_settings_int_bounds()) as $k) {
            if (array_key_exists($k, $_POST) && is_string($_POST[$k])) {
                $patch[$k] = (int) $_POST[$k];
            }
        }
        if (array_key_exists('ttl_options', $_POST) && is_string($_POST['ttl_options'])) {
            $patch['ttl_options'] = $_POST['ttl_options'];
        }
        if (array_key_exists('admin_note', $_POST) && is_string($_POST['admin_note'])) {
            $patch['admin_note'] = $_POST['admin_note'];
        }

        try {
            $settings = save_admin_settings($pdo, $patch);
        } catch (InvalidArgumentException $e) {
            api_fail($e->getMessage(), 400, 'INVALID_SETTINGS');
        } catch (Throwable $e) {
            api_fail("Could not save settings.", 500, "ADMIN_SAVE_SETTINGS_FAILED");
        }
        api_send_json($settings);
    }

    api_send_json(get_admin_settings($pdo));
}
