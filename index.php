<?php

declare(strict_types=1);

/**
 * Page front controller — loads the Vite-built Svelte 5 SPA from assets/dist/.
 *
 * The JSON API lives in api.php (one handler per action in app/handlers/).
 * Shared logic lives in lib/.
 */

require_once __DIR__ . '/lib/bootstrap.php';

api_headers();

try {
    $pdo = db_connect();
    $admin = get_admin_settings($pdo);
} catch (Throwable $e) {
    http_response_code(500);
    die('Database initialization error. Check config.php and the database schema (run install.php if needed).');
}

$clientConfig = mastur_client_config();
$ttlOptions = admin_ttl_options($admin);
$ttlDefault = (int) $admin['ttl_default'];
$clientConfig = array_merge($clientConfig, [
    'storagePrefix' => mastur_storage_prefix(),
    'allowRoomCreation' => !empty($admin['allow_room_creation']),
    'allowUploads' => !empty($admin['allow_uploads']),
    'readOnly' => !empty($admin['read_only']),
    'ttlOptions' => $ttlOptions,
    'ttlDefault' => $ttlDefault,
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
$manifestPath = __DIR__ . '/assets/dist/.vite/manifest.json';
$entry = null;
if (is_file($manifestPath)) {
    $manifest = json_decode((string) file_get_contents($manifestPath), true);
    if (is_array($manifest) && isset($manifest['src/main.ts'])) {
        $entry = $manifest['src/main.ts'];
    }
}
?>
<!DOCTYPE html>
<html lang="en">
<head>
    <meta charset="UTF-8">
    <meta name="viewport" content="width=device-width, initial-scale=1.0, viewport-fit=cover">
    <meta name="theme-color" content="#2AABEE">
    <meta name="mobile-web-app-capable" content="yes">
    <meta name="apple-mobile-web-app-status-bar-style" content="black-translucent">
    <title>Mastur</title>
    <link rel="icon" type="image/svg+xml" href="assets/img/favicon.svg">
    <link rel="icon" href="assets/img/favicon.ico">
    <link rel="manifest" href="assets/dist/manifest.webmanifest">
    <script nonce="<?= htmlspecialchars(csp_nonce(), ENT_QUOTES, 'UTF-8') ?>">
      window.MASTUR_CONFIG = <?= json_encode($clientConfig, JSON_UNESCAPED_SLASHES | JSON_UNESCAPED_UNICODE | JSON_HEX_TAG | JSON_HEX_AMP | JSON_HEX_APOS | JSON_HEX_QUOT) ?>;
      (function () {
        try {
          var prefix = <?= json_encode(mastur_storage_prefix(), JSON_UNESCAPED_SLASHES | JSON_HEX_TAG | JSON_HEX_AMP | JSON_HEX_APOS | JSON_HEX_QUOT) ?>;
          var raw = localStorage.getItem(prefix + 'chat_settings');
          var s = raw ? JSON.parse(raw) : {};
          var theme = s.theme || 'system';
          if (theme === 'system') {
            theme = window.matchMedia && window.matchMedia('(prefers-color-scheme: dark)').matches ? 'dark' : 'light';
          }
          document.documentElement.setAttribute('data-theme', theme);
          if (s.accent) document.documentElement.setAttribute('data-accent', s.accent);
          if (s.density) document.documentElement.setAttribute('data-density', s.density);
          if (s.bubbleStyle) document.documentElement.setAttribute('data-bubble', s.bubbleStyle);
          if (s.fontScale) document.documentElement.style.setProperty('--font-scale', String(s.fontScale));
          // Apply the saved UI language before first paint. New LTR languages
          // work automatically; add new RTL language codes to the list below.
          var language = typeof s.language === 'string' && /^[a-z]{2,3}(-[A-Za-z0-9]+)*$/.test(s.language) ? s.language : 'en';
          document.documentElement.lang = language;
          document.documentElement.dir = /^(ar|ckb|dv|fa|he|ku|ps|sd|ug|ur|yi)(-|$)/i.test(language) ? 'rtl' : 'ltr';
        } catch (e) {}
      })();
    </script>
<?php if (is_array($entry)): ?>
<?php foreach (($entry['css'] ?? []) as $cssFile): ?>
    <link rel="stylesheet" href="assets/dist/<?= htmlspecialchars($cssFile, ENT_QUOTES, 'UTF-8') ?>">
<?php endforeach; ?>
<?php endif; ?>
</head>
<body>
    <div id="app"></div>
<?php if (is_array($entry) && !empty($entry['file'])): ?>
    <script type="module" src="assets/dist/<?= htmlspecialchars($entry['file'], ENT_QUOTES, 'UTF-8') ?>"></script>
<?php else: ?>
    <div style="font-family:system-ui,sans-serif;max-width:480px;margin:48px auto;padding:24px;text-align:center;">
        <h1>Mastur build missing</h1>
        <p>Run <code>cd frontend &amp;&amp; npm install &amp;&amp; npm run build</code> to generate <code>assets/dist/</code>.</p>
    </div>
<?php endif; ?>
</body>
</html>
