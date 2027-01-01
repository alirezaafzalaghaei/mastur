<?php

declare(strict_types=1);

/**
 * Mastur admin page.
 *
 * Standalone entry point - completely separate from index.php (the chat UI).
 * Privacy-first: no message contents, no usernames, no room passwords are ever shown here.
 *
 * Visit: https://yoursite.com/mastur/admin.php
 */

require_once __DIR__ . '/lib/bootstrap.php';

api_headers();

// Admin area must be explicitly configured.
$adminPass = (string) MASTUR_ADMIN_PASSWORD;
if ($adminPass === '') {
    http_response_code(403);
    die('Admin area is not configured. Set MASTUR_ADMIN_PASSWORD in config.php.');
}

start_admin_session();

$isAdmin = is_admin_session_active();
if ($isAdmin && empty($_SESSION['csrf'])) {
    $_SESSION['csrf'] = bin2hex(random_bytes(32));
}

// Logout (POST + CSRF protected)
$postAction = post_string('action');
if ($_SERVER['REQUEST_METHOD'] === 'POST' && $postAction === 'admin_logout' && $isAdmin) {
    $token = post_string('csrf');
    $expected = (string) ($_SESSION['csrf'] ?? '');
    if ($expected !== '' && hash_equals($expected, $token)) {
        $_SESSION = [];
        if (isset($_COOKIE[session_name()])) {
            $cookie = session_get_cookie_params();
            setcookie(session_name(), '', [
                'expires' => time() - 42000,
                'path' => $cookie['path'] ?: mastur_admin_cookie_path(),
                'domain' => $cookie['domain'] ?? '',
                'secure' => (bool) ($cookie['secure'] ?? false),
                'httponly' => (bool) ($cookie['httponly'] ?? true),
                'samesite' => $cookie['samesite'] ?? 'Strict',
            ]);
        }
        session_destroy();
        header('Location: admin.php');
        exit;
    }
    http_response_code(403);
    die('Bad CSRF token.');
}

function admin_login_throttle_file(): string
{
    $ip = (string) ($_SERVER['REMOTE_ADDR'] ?? 'unknown');
    $key = substr(hash('sha256', MASTUR_ROOT . '|' . $ip), 0, 24);
    return rtrim(sys_get_temp_dir(), DIRECTORY_SEPARATOR) . DIRECTORY_SEPARATOR . 'mastur-admin-login-' . $key . '.json';
}

function admin_login_blocked_for(): int
{
    $file = admin_login_throttle_file();
    $raw = @file_get_contents($file);
    if (!is_string($raw) || $raw === '') {
        return 0;
    }
    $data = json_decode($raw, true);
    if (!is_array($data)) {
        return 0;
    }
    $now = time();
    $blockedUntil = (int) ($data['blocked_until'] ?? 0);
    if ($blockedUntil > $now) {
        return max(1, $blockedUntil - $now);
    }
    $failures = (int) ($data['failures'] ?? 0);
    $last = (int) ($data['last'] ?? 0);
    if ($failures > 0 && $now - $last > 86400) {
        @unlink($file);
    }
    return 0;
}

function admin_login_record_failure(): int
{
    $file = admin_login_throttle_file();
    $fp = @fopen($file, 'c+');
    if ($fp === false) {
        return 0;
    }
    $remaining = 0;
    try {
        if (flock($fp, LOCK_EX)) {
            $raw = stream_get_contents($fp);
            $data = is_string($raw) && $raw !== '' ? json_decode($raw, true) : null;
            $now = time();
            $failures = (is_array($data) ? (int) ($data['failures'] ?? 0) : 0) + 1;
            $last = is_array($data) ? (int) ($data['last'] ?? 0) : 0;
            if ($last > 0 && $now - $last > 86400) {
                $failures = 1;
            }
            $blockedUntil = 0;
            if ($failures >= 5) {
                $remaining = min(900, 60 * (2 ** min(4, $failures - 5)));
                $blockedUntil = $now + $remaining;
            }
            $state = ['failures' => $failures, 'blocked_until' => $blockedUntil, 'last' => $now];
            ftruncate($fp, 0);
            rewind($fp);
            fwrite($fp, (string) json_encode($state));
            fflush($fp);
            flock($fp, LOCK_UN);
        }
    } finally {
        fclose($fp);
        @chmod($file, 0600);
    }
    return $remaining;
}

function admin_login_reset(): void
{
    @unlink(admin_login_throttle_file());
}

// Handle login POST
if ($_SERVER['REQUEST_METHOD'] === 'POST' && $postAction === 'admin_login') {
    $blockedFor = admin_login_blocked_for();
    if ($blockedFor > 0) {
        http_response_code(429);
        header('Retry-After: ' . $blockedFor);
        $loginError = 'Too many failed attempts. Try again in ' . $blockedFor . ' seconds.';
    } else {
        $password = post_string('password');
        if ($password !== '' && hash_equals($adminPass, $password)) {
            admin_login_reset();
            session_regenerate_id(true);
            mark_admin_session_active();
            $_SESSION['csrf'] = bin2hex(random_bytes(32));
            header('Location: admin.php');
            exit;
        }
        $remaining = admin_login_record_failure();
        usleep(300000); // small fixed delay on top of the per-IP throttle
        $loginError = $remaining > 0
            ? 'Too many failed attempts. Try again in ' . $remaining . ' seconds.'
            : 'Invalid password.';
    }
}
?>
<!DOCTYPE html>
<html lang="en">
<head>
    <meta charset="UTF-8">
    <meta name="viewport" content="width=device-width, initial-scale=1.0">
    <title>Mastur - Admin</title>
    <meta name="color-scheme" content="light dark">
    <meta name="theme-color" content="#eef2f7" media="(prefers-color-scheme: light)">
    <meta name="theme-color" content="#0a0f17" media="(prefers-color-scheme: dark)">
    <link rel="icon" type="image/svg+xml" href="assets/img/favicon.svg">
    <link rel="icon" href="assets/img/favicon.ico">
    <style>
        :root {
            color-scheme: light;
            --a-bg: #eef2f7;
            --a-card: #ffffff;
            --a-surface: #f5f7fb;
            --a-surface-hover: #edf2f8;
            --a-input-bg: #fbfcfe;
            --a-border: #dfe6ef;
            --a-border-strong: #c8d3e2;
            --a-text: #182230;
            --a-text-2: #3f4f64;
            --a-muted: #64748b;
            --a-accent: #1477b8;
            --a-accent-hover: #0f639b;
            --a-accent-text: #0d6ba4;
            --a-accent-soft: rgba(42, 171, 238, 0.13);
            --a-on-accent: #ffffff;
            --a-focus: rgba(42, 171, 238, 0.4);
            --a-danger: #c81e1e;
            --a-danger-hover: #a31515;
            --a-danger-soft: rgba(220, 38, 38, 0.08);
            --a-danger-border: rgba(220, 38, 38, 0.32);
            --a-success: #15803d;
            --a-success-soft: rgba(21, 128, 61, 0.10);
            --a-shadow-sm: 0 1px 2px rgba(15, 23, 42, 0.04), 0 1px 3px rgba(15, 23, 42, 0.04);
            --a-shadow-md: 0 2px 4px rgba(15, 23, 42, 0.04), 0 10px 26px rgba(15, 23, 42, 0.07);
            --a-shadow-lg: 0 20px 50px rgba(15, 23, 42, 0.16);
            --a-font-mono: ui-monospace, SFMono-Regular, Menlo, Monaco, Consolas, monospace;
        }
        @media (prefers-color-scheme: dark) {
            :root {
                color-scheme: dark;
                --a-bg: #0a0f17;
                --a-card: #111826;
                --a-surface: #172131;
                --a-surface-hover: #1d2a3d;
                --a-input-bg: #0d1521;
                --a-border: #243247;
                --a-border-strong: #344660;
                --a-text: #e8eef7;
                --a-text-2: #c3cfde;
                --a-muted: #91a3ba;
                --a-accent: #2563eb;
                --a-accent-hover: #1d4ed8;
                --a-accent-text: #71c6f4;
                --a-accent-soft: rgba(96, 165, 250, 0.14);
                --a-on-accent: #ffffff;
                --a-focus: rgba(96, 165, 250, 0.45);
                --a-danger: #f87171;
                --a-danger-hover: #fca5a5;
                --a-danger-soft: rgba(248, 113, 113, 0.12);
                --a-danger-border: rgba(248, 113, 113, 0.36);
                --a-success: #4ade80;
                --a-success-soft: rgba(74, 222, 128, 0.12);
                --a-shadow-sm: 0 1px 2px rgba(0, 0, 0, 0.25), 0 1px 3px rgba(0, 0, 0, 0.2);
                --a-shadow-md: 0 2px 4px rgba(0, 0, 0, 0.25), 0 12px 30px rgba(0, 0, 0, 0.32);
                --a-shadow-lg: 0 24px 60px rgba(0, 0, 0, 0.5);
            }
        }
        *, *::before, *::after { box-sizing: border-box; }
        html { -webkit-text-size-adjust: 100%; }
        body {
            margin: 0;
            min-height: 100vh;
            font-family: system-ui, -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, "Helvetica Neue", Arial, sans-serif;
            font-size: 14px;
            line-height: 1.5;
            color: var(--a-text);
            background-color: var(--a-bg);
            background-image: radial-gradient(900px 480px at 50% -240px, var(--a-accent-soft), transparent 70%);
            background-repeat: no-repeat;
            -webkit-font-smoothing: antialiased;
            text-rendering: optimizeLegibility;
        }
        h1, h2, p { margin: 0; }
        button, input, select { font: inherit; color: inherit; }
        button { cursor: pointer; }
        img { display: block; }
        code { font-family: var(--a-font-mono); font-size: 0.92em; }
        ::selection { background: var(--a-accent-soft); }
        :focus-visible { outline: 3px solid var(--a-focus); outline-offset: 2px; }

        /* Header */
        .topbar {
            position: sticky;
            top: 0;
            z-index: 20;
            background: var(--a-bg);
            background: color-mix(in srgb, var(--a-bg) 86%, transparent);
            backdrop-filter: blur(12px);
            -webkit-backdrop-filter: blur(12px);
            border-bottom: 1px solid var(--a-border);
        }
        .topbar-inner {
            display: flex;
            align-items: center;
            justify-content: space-between;
            gap: 16px;
            max-width: 1060px;
            margin: 0 auto;
            padding: 12px 20px;
        }
        .brand { display: flex; align-items: center; gap: 11px; min-width: 0; }
        .brand-mark { width: 38px; height: 38px; flex-shrink: 0; }
        .brand-copy { min-width: 0; }
        .brand-title-row { display: flex; align-items: center; gap: 8px; }
        .brand h1 { font-size: 18px; font-weight: 700; letter-spacing: -0.015em; line-height: 1.2; }
        .brand-badge {
            display: inline-flex;
            align-items: center;
            padding: 2px 7px;
            border-radius: 999px;
            background: var(--a-accent-soft);
            color: var(--a-accent-text);
            font-size: 11px;
            font-weight: 700;
            letter-spacing: 0.05em;
            line-height: 1.35;
            text-transform: uppercase;
        }
        .brand-sub { margin-top: 2px; font-size: 12.5px; color: var(--a-muted); line-height: 1.3; }
        .topbar-actions { display: flex; align-items: center; gap: 8px; flex-shrink: 0; }
        .inline-form { display: inline-flex; margin: 0; }
        .topbar-actions .btn { min-height: 36px; padding: 7px 12px; font-size: 13px; }

        .wrap { max-width: 1060px; margin: 0 auto; padding: 24px 20px 56px; }

        /* Buttons */
        .btn {
            display: inline-flex;
            align-items: center;
            justify-content: center;
            gap: 7px;
            min-height: 40px;
            padding: 8px 14px;
            border: 1px solid transparent;
            border-radius: 9px;
            font-size: 13.5px;
            font-weight: 600;
            line-height: 1.2;
            text-decoration: none;
            white-space: nowrap;
            transition: background 0.15s, border-color 0.15s, color 0.15s, box-shadow 0.15s, opacity 0.15s;
        }
        .btn svg { width: 16px; height: 16px; flex-shrink: 0; }
        .btn-primary {
            background: var(--a-accent);
            border-color: var(--a-accent);
            color: var(--a-on-accent);
            box-shadow: 0 1px 2px rgba(15, 23, 42, 0.12);
        }
        .btn-primary:hover { background: var(--a-accent-hover); border-color: var(--a-accent-hover); }
        .btn-secondary {
            background: var(--a-card);
            border-color: var(--a-border-strong);
            color: var(--a-text);
        }
        .btn-secondary:hover { background: var(--a-surface); border-color: var(--a-border-strong); }
        .btn-ghost {
            background: transparent;
            border-color: var(--a-border);
            color: var(--a-text-2);
        }
        .btn-ghost:hover { background: var(--a-surface); border-color: var(--a-border-strong); color: var(--a-text); }
        .btn-danger {
            background: transparent;
            border-color: var(--a-danger-border);
            color: var(--a-danger);
        }
        .btn-danger:hover { background: var(--a-danger-soft); border-color: var(--a-danger); }
        .btn-block { width: 100%; min-height: 46px; font-size: 14.5px; }
        .btn-sm { min-height: 34px; padding: 5px 11px; border-radius: 8px; font-size: 12.5px; }
        .btn:disabled { opacity: 0.5; cursor: not-allowed; }

        /* Tabs */
        .tabs {
            display: inline-flex;
            gap: 4px;
            margin-bottom: 20px;
            padding: 4px;
            border: 1px solid var(--a-border);
            border-radius: 12px;
            background: var(--a-card);
            box-shadow: var(--a-shadow-sm);
        }
        .tab-btn {
            display: inline-flex;
            align-items: center;
            justify-content: center;
            gap: 7px;
            padding: 8px 16px;
            border: 1px solid transparent;
            border-radius: 8px;
            background: transparent;
            color: var(--a-muted);
            font-size: 13.5px;
            font-weight: 600;
            line-height: 1.2;
            transition: background 0.15s, color 0.15s, box-shadow 0.15s;
        }
        .tab-btn svg { width: 16px; height: 16px; flex-shrink: 0; }
        .tab-btn:hover { background: var(--a-surface); color: var(--a-text); }
        .tab-btn.active {
            background: var(--a-accent);
            color: var(--a-on-accent);
            box-shadow: 0 1px 2px rgba(15, 23, 42, 0.14);
        }
        .tab-btn.active:hover { background: var(--a-accent-hover); color: var(--a-on-accent); }
        .tab-panel { display: none; }
        .tab-panel.active {
            display: flex;
            flex-direction: column;
            gap: 16px;
            animation: panel-in 0.18s ease-out;
        }
        @keyframes panel-in {
            from { opacity: 0; transform: translateY(4px); }
            to { opacity: 1; transform: translateY(0); }
        }

        /* Cards */
        .card {
            background: var(--a-card);
            border: 1px solid var(--a-border);
            border-radius: 14px;
            padding: 22px 24px;
            box-shadow: var(--a-shadow-sm);
        }
        .card-head { display: flex; align-items: flex-start; justify-content: space-between; gap: 16px; margin-bottom: 18px; }
        .card-title {
            display: flex;
            align-items: center;
            gap: 8px;
            flex-wrap: wrap;
            font-size: 16px;
            font-weight: 650;
            line-height: 1.3;
            letter-spacing: -0.01em;
        }
        .card-desc { margin-top: 5px; max-width: 68ch; font-size: 13px; line-height: 1.5; color: var(--a-muted); }
        .count-badge {
            display: inline-flex;
            align-items: center;
            justify-content: center;
            min-width: 25px;
            height: 22px;
            padding: 0 8px;
            border-radius: 999px;
            background: var(--a-accent-soft);
            color: var(--a-accent-text);
            font-size: 12px;
            font-weight: 700;
            line-height: 1;
            font-variant-numeric: tabular-nums;
        }

        /* Overview */
        .stats-grid { display: grid; grid-template-columns: repeat(4, minmax(0, 1fr)); gap: 12px; }
        .stat-box {
            display: flex;
            flex-direction: column;
            min-height: 114px;
            padding: 14px 16px 13px;
            border: 1px solid var(--a-border);
            border-radius: 11px;
            background: var(--a-surface);
        }
        .stat-head { display: flex; align-items: center; justify-content: space-between; gap: 8px; }
        .stat-label { font-size: 12.5px; font-weight: 600; line-height: 1.35; color: var(--a-muted); }
        .stat-icon {
            display: inline-flex;
            align-items: center;
            justify-content: center;
            width: 26px;
            height: 26px;
            flex-shrink: 0;
            border-radius: 8px;
            background: var(--a-accent-soft);
            color: var(--a-accent-text);
        }
        .stat-icon svg { width: 14px; height: 14px; }
        .stat {
            margin-top: 8px;
            font-size: 28px;
            font-weight: 700;
            line-height: 1.15;
            letter-spacing: -0.02em;
            color: var(--a-text);
            font-variant-numeric: tabular-nums;
        }
        .stat-sub {
            min-height: 22px;
            margin-top: auto;
            padding-top: 6px;
            font-size: 12px;
            line-height: 1.35;
            color: var(--a-muted);
        }
        .controls-grid { display: grid; grid-template-columns: repeat(3, minmax(0, 1fr)); gap: 12px; }
        .control-tile {
            padding: 14px 16px;
            border: 1px solid var(--a-border);
            border-radius: 11px;
            background: var(--a-surface);
        }
        .control-head { display: flex; align-items: flex-start; justify-content: space-between; gap: 12px; }
        .setting-title { font-size: 14px; font-weight: 600; line-height: 1.35; }
        .setting-desc { margin-top: 2px; font-size: 12.5px; line-height: 1.45; color: var(--a-muted); }
        .control-tile .setting-desc { margin-top: 4px; }
        .maintenance-body {
            display: flex;
            align-items: center;
            justify-content: space-between;
            gap: 16px;
            flex-wrap: wrap;
        }
        .maintenance-copy { min-width: 0; flex: 1 1 220px; }
        .maintenance-status {
            min-height: 19px;
            margin-top: 12px;
            font-size: 12.5px;
            line-height: 1.45;
            color: var(--a-muted);
        }

        /* Toggle switch */
        .toggle-switch { position: relative; display: inline-block; width: 42px; height: 24px; flex-shrink: 0; cursor: pointer; }
        .toggle-switch input { position: absolute; width: 0; height: 0; opacity: 0; }
        .toggle-switch .slider {
            position: absolute;
            inset: 0;
            border-radius: 999px;
            background: var(--a-border-strong);
            transition: background 0.18s;
        }
        .toggle-switch .slider::before {
            content: "";
            position: absolute;
            top: 3px;
            left: 3px;
            width: 18px;
            height: 18px;
            border-radius: 50%;
            background: #ffffff;
            box-shadow: 0 1px 2px rgba(15, 23, 42, 0.25);
            transition: transform 0.18s ease;
        }
        .toggle-switch input:checked + .slider { background: var(--a-accent); }
        .toggle-switch input:checked + .slider::before { transform: translateX(18px); }
        .toggle-switch input:focus-visible + .slider { outline: 3px solid var(--a-focus); outline-offset: 2px; }

        /* Forms */
        .field-grid { display: grid; gap: 18px 20px; }
        .field-grid.cols-3 { grid-template-columns: repeat(3, minmax(0, 1fr)); }
        .field-grid.cols-4 { grid-template-columns: repeat(4, minmax(0, 1fr)); }
        .field { display: flex; flex-direction: column; min-width: 0; }
        .field > label,
        .field > .field-label {
            display: block;
            margin-bottom: 7px;
            font-size: 13px;
            font-weight: 600;
            line-height: 1.35;
            color: var(--a-text);
        }
        input[type="password"],
        input[type="number"],
        input[type="text"],
        select {
            width: 100%;
            height: 40px;
            padding: 0 12px;
            border: 1px solid var(--a-border-strong);
            border-radius: 9px;
            background-color: var(--a-input-bg);
            color: var(--a-text);
            font-size: 14px;
            line-height: 1.3;
            transition: border-color 0.15s, box-shadow 0.15s, background-color 0.15s;
        }
        input[type="number"] { font-variant-numeric: tabular-nums; }
        select {
            padding-right: 34px;
            appearance: none;
            -webkit-appearance: none;
            background-image: url("data:image/svg+xml,%3Csvg xmlns='http://www.w3.org/2000/svg' width='16' height='16' viewBox='0 0 24 24' fill='none' stroke='%2364748b' stroke-width='2' stroke-linecap='round' stroke-linejoin='round'%3E%3Cpath d='m6 9 6 6 6-6'/%3E%3C/svg%3E");
            background-repeat: no-repeat;
            background-position: right 11px center;
            background-size: 14px;
            cursor: pointer;
        }
        select option { background: var(--a-card); color: var(--a-text); }
        textarea {
            width: 100%;
            min-height: 104px;
            padding: 10px 12px;
            border: 1px solid var(--a-border-strong);
            border-radius: 9px;
            background-color: var(--a-input-bg);
            color: var(--a-text);
            font-family: inherit;
            font-size: 14px;
            line-height: 1.5;
            resize: vertical;
            transition: border-color 0.15s, box-shadow 0.15s, background-color 0.15s;
        }
        textarea:hover { border-color: var(--a-muted); }
        textarea:focus {
            outline: none;
            border-color: var(--a-accent);
            background-color: var(--a-card);
            box-shadow: 0 0 0 3px var(--a-focus);
        }
        input[type="password"]:hover,
        input[type="number"]:hover,
        input[type="text"]:hover,
        select:hover { border-color: var(--a-muted); }
        input[type="password"]:focus,
        input[type="number"]:focus,
        input[type="text"]:focus,
        select:focus {
            outline: none;
            border-color: var(--a-accent);
            background-color: var(--a-card);
            box-shadow: 0 0 0 3px var(--a-focus);
        }
        ::placeholder { color: var(--a-muted); opacity: 0.7; }
        .hint { margin-top: 6px; font-size: 12.5px; line-height: 1.45; color: var(--a-muted); }
        .note { font-size: 12.5px; line-height: 1.5; color: var(--a-muted); }
        .limit-warning {
            margin: 16px 0 0;
            padding: 10px 12px;
            border: 1px solid var(--a-danger-border);
            border-radius: 9px;
            background: var(--a-danger-soft);
            color: var(--a-text);
            font-size: 12.5px;
            line-height: 1.5;
        }
        .ttl-layout {
            display: grid;
            grid-template-columns: minmax(0, 1.55fr) minmax(220px, 0.85fr);
            gap: 22px 24px;
            align-items: start;
        }
        .ttl-chips {
            display: flex;
            flex-wrap: wrap;
            align-content: flex-start;
            gap: 8px;
            min-height: 46px;
            margin-bottom: 10px;
            padding: 8px;
            border: 1px solid var(--a-border);
            border-radius: 10px;
            background: var(--a-surface);
        }
        .ttl-chip {
            display: inline-flex;
            align-items: center;
            gap: 6px;
            height: 28px;
            padding: 0 4px 0 10px;
            border: 1px solid var(--a-border-strong);
            border-radius: 999px;
            background: var(--a-card);
            color: var(--a-text);
            font-size: 12.5px;
            font-weight: 600;
            font-variant-numeric: tabular-nums;
        }
        .ttl-chip button {
            display: inline-flex;
            align-items: center;
            justify-content: center;
            width: 20px;
            height: 20px;
            padding: 0;
            border: 0;
            border-radius: 50%;
            background: transparent;
            color: var(--a-muted);
            font-size: 15px;
            line-height: 1;
            transition: background 0.15s, color 0.15s;
        }
        .ttl-chip button:hover { background: var(--a-danger-soft); color: var(--a-danger); }
        .ttl-add-row { display: flex; align-items: center; gap: 8px; flex-wrap: wrap; }
        .ttl-add-row input[type="number"] { flex: 0 0 88px; width: 88px; }
        .ttl-add-row select { flex: 1 1 130px; min-width: 0; }
        .ttl-add-row .btn { flex-shrink: 0; }
        .ttl-note { margin-top: 18px; padding-top: 14px; border-top: 1px solid var(--a-border); }
        .upload-types-field { margin-top: 20px; }
        .check-grid { display: grid; grid-template-columns: repeat(4, minmax(0, 1fr)); gap: 10px; margin-top: 8px; }
        .check-card {
            display: flex;
            align-items: flex-start;
            gap: 10px;
            margin: 0;
            padding: 12px 14px;
            border: 1px solid var(--a-border-strong);
            border-radius: 10px;
            background: var(--a-input-bg);
            cursor: pointer;
            transition: border-color 0.15s, background-color 0.15s, box-shadow 0.15s;
        }
        .check-card:hover { border-color: var(--a-accent); }
        .check-card input[type="checkbox"] {
            width: 16px;
            height: 16px;
            margin: 2px 0 0;
            flex-shrink: 0;
            accent-color: var(--a-accent);
            cursor: pointer;
        }
        .check-card:has(input:checked) { border-color: var(--a-accent); background: var(--a-accent-soft); }
        .check-card:focus-within { box-shadow: 0 0 0 3px var(--a-focus); }
        .check-copy { display: flex; flex-direction: column; gap: 2px; min-width: 0; }
        .check-title { font-size: 13.5px; font-weight: 600; line-height: 1.35; color: var(--a-text); }
        .check-desc { font-size: 12px; line-height: 1.4; color: var(--a-muted); }
        .save-bar {
            display: flex;
            align-items: center;
            justify-content: space-between;
            gap: 16px;
            flex-wrap: wrap;
            padding: 16px 20px;
            border: 1px solid var(--a-border);
            border-radius: 14px;
            background: var(--a-card);
            box-shadow: var(--a-shadow-sm);
        }
        .save-copy { min-width: 0; }
        .save-title { font-size: 14px; font-weight: 650; line-height: 1.35; }
        .save-desc { margin-top: 3px; font-size: 12.5px; line-height: 1.45; color: var(--a-muted); }
        .save-controls { display: flex; align-items: center; gap: 12px; flex-wrap: wrap; }
        .status-msg { font-size: 12.5px; font-weight: 600; line-height: 1.4; color: var(--a-success); }
        .status-msg:not(:empty) {
            display: inline-flex;
            align-items: center;
            padding: 4px 10px;
            border-radius: 999px;
            background: var(--a-success-soft);
        }

        /* Rooms table */
        .table-wrap {
            overflow-x: auto;
            -webkit-overflow-scrolling: touch;
            border: 1px solid var(--a-border);
            border-radius: 11px;
            background: var(--a-card);
        }
        .rooms-table { width: 100%; min-width: 600px; border-collapse: collapse; font-size: 13.5px; }
        .rooms-table th,
        .rooms-table td {
            padding: 11px 14px;
            text-align: left;
            vertical-align: middle;
            white-space: nowrap;
            border-bottom: 1px solid var(--a-border);
        }
        .rooms-table thead th {
            padding-top: 10px;
            padding-bottom: 10px;
            background: var(--a-surface);
            color: var(--a-muted);
            font-size: 11.5px;
            font-weight: 700;
            letter-spacing: 0.04em;
            text-transform: uppercase;
        }
        .rooms-table tbody tr:last-child td { border-bottom: none; }
        .rooms-table tbody tr:hover td:not(.empty-cell) { background: var(--a-surface); }
        .rooms-table th:nth-child(2),
        .rooms-table td:nth-child(2),
        .rooms-table th:nth-child(3),
        .rooms-table td:nth-child(3) { text-align: right; font-variant-numeric: tabular-nums; }
        .rooms-table th:last-child,
        .rooms-table td:last-child { width: 1%; text-align: right; }
        .rooms-table td:nth-child(4),
        .rooms-table td:nth-child(5) { color: var(--a-text-2); }
        .rooms-table code {
            display: inline-flex;
            align-items: center;
            padding: 3px 8px;
            border: 1px solid var(--a-border);
            border-radius: 6px;
            background: var(--a-surface);
            color: var(--a-text-2);
            font-size: 12px;
        }
        .rooms-table td.empty-cell {
            padding: 36px 16px;
            text-align: center;
            color: var(--a-muted);
            font-size: 13.5px;
        }

        /* Login */
        .login-shell { display: grid; place-items: center; min-height: 100vh; padding: 24px 16px; }
        .login-card {
            width: 100%;
            max-width: 420px;
            margin: 0;
            padding: 30px 28px 26px;
            border-radius: 16px;
            box-shadow: var(--a-shadow-lg);
        }
        .login-brand { display: flex; flex-direction: column; align-items: center; gap: 9px; margin-bottom: 22px; text-align: center; }
        .login-brand img { width: 54px; height: 54px; }
        .login-eyebrow {
            margin-top: 2px;
            font-size: 11.5px;
            font-weight: 700;
            letter-spacing: 0.08em;
            line-height: 1.3;
            text-transform: uppercase;
            color: var(--a-accent-text);
        }
        .login-card h1 { font-size: 22px; font-weight: 700; line-height: 1.25; letter-spacing: -0.02em; }
        .login-sub { margin-top: 5px; font-size: 13px; line-height: 1.5; color: var(--a-muted); }
        .login-sub code { font-size: 12px; }
        .login-card form { margin-top: 20px; }
        .login-card .field { margin-bottom: 16px; }
        .login-card input[type="password"] { height: 44px; padding: 0 13px; font-size: 15px; }
        .alert-error {
            display: flex;
            align-items: center;
            gap: 8px;
            margin-bottom: 14px;
            padding: 10px 12px;
            border: 1px solid var(--a-danger-border);
            border-radius: 9px;
            background: var(--a-danger-soft);
            color: var(--a-danger);
            font-size: 13px;
            font-weight: 500;
            line-height: 1.4;
        }
        .alert-error svg { width: 16px; height: 16px; flex-shrink: 0; }
        .login-note {
            margin-top: 18px;
            padding-top: 16px;
            border-top: 1px solid var(--a-border);
            font-size: 12.5px;
            line-height: 1.55;
            text-align: center;
            color: var(--a-muted);
        }

        /* Responsive */
        @media (max-width: 960px) {
            .field-grid.cols-4,
            .check-grid { grid-template-columns: repeat(2, minmax(0, 1fr)); }
        }
        @media (max-width: 860px) {
            .stats-grid { grid-template-columns: repeat(2, minmax(0, 1fr)); }
            .field-grid.cols-3 { grid-template-columns: repeat(2, minmax(0, 1fr)); }
        }
        @media (max-width: 760px) {
            .ttl-layout { grid-template-columns: 1fr; }
            .controls-grid { grid-template-columns: 1fr; }
        }
        @media (max-width: 700px) {
            .check-grid { grid-template-columns: 1fr; }
        }
        @media (max-width: 600px) {
            .field-grid.cols-3,
            .field-grid.cols-4 { grid-template-columns: 1fr; }
            .wrap { padding: 18px 14px 44px; }
            .card { padding: 18px 16px; border-radius: 12px; }
            .save-bar { padding: 14px 16px; }
            .save-controls { width: 100%; }
            .save-controls .btn { flex: 1; }
            .tabs { display: flex; width: 100%; }
            .tab-btn { flex: 1; padding: 9px 8px; }
            .brand-sub { display: none; }
            .topbar-inner { padding: 10px 14px; gap: 10px; }
            .brand-mark { width: 34px; height: 34px; }
            .brand h1 { font-size: 17px; }
            .topbar-actions .btn svg { display: none; }
        }
        @media (max-width: 560px) {
            .stat-box { min-height: 102px; }
            .login-card { padding: 26px 20px 22px; }
        }
        @media (max-width: 380px) {
            .brand-badge { display: none; }
            .topbar-actions .btn { padding: 7px 9px; }
        }
        @media (prefers-reduced-motion: reduce) {
            *, *::before, *::after {
                animation-duration: 0.01ms !important;
                transition-duration: 0.01ms !important;
            }
        }
    </style>
</head>
<body>
<?php if (!$isAdmin): ?>
<main class="login-shell">
    <section class="card login-card">
        <div class="login-brand">
            <img src="assets/img/favicon.svg" alt="" width="54" height="54">
            <span class="login-eyebrow">Mastur Admin</span>
            <h1>Sign in to continue</h1>
            <p class="login-sub">Enter the administrator password configured in <code>config.php</code>.</p>
        </div>
        <?php if (!empty($loginError)): ?>
            <p class="alert-error" role="alert">
                <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><circle cx="12" cy="12" r="10"/><line x1="12" y1="8" x2="12" y2="12"/><line x1="12" y1="16" x2="12.01" y2="16"/></svg>
                <span><?= htmlspecialchars($loginError, ENT_QUOTES, 'UTF-8') ?></span>
            </p>
        <?php endif; ?>
        <form method="post" action="admin.php">
            <input type="hidden" name="action" value="admin_login">
            <div class="field">
                <label for="admin-password">Admin password</label>
                <input type="password" id="admin-password" name="password" required autocomplete="current-password" autofocus>
            </div>
            <button class="btn btn-primary btn-block" type="submit">Sign in</button>
        </form>
        <p class="login-note">The admin area is separate from the chat. No message contents, usernames, or room passwords are shown here.</p>
    </section>
</main>
<?php else: ?>
<header class="topbar">
    <div class="topbar-inner">
        <div class="brand">
            <img class="brand-mark" src="assets/img/favicon.svg" alt="" width="38" height="38">
            <div class="brand-copy">
                <div class="brand-title-row">
                    <h1>Mastur</h1>
                    <span class="brand-badge">Admin</span>
                </div>
                <p class="brand-sub">Room controls &amp; server maintenance</p>
            </div>
        </div>
        <div class="topbar-actions">
            <button type="button" class="btn btn-ghost" id="btn-refresh">
                <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M21 12a9 9 0 1 1-2.64-6.36"/><path d="M21 3v6h-6"/></svg>
                Refresh
            </button>
            <form method="post" action="admin.php" class="inline-form">
                <input type="hidden" name="action" value="admin_logout">
                <input type="hidden" name="csrf" value="<?= htmlspecialchars((string) $_SESSION['csrf'], ENT_QUOTES, 'UTF-8') ?>">
                <button type="submit" class="btn btn-ghost">
                    <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M9 21H5a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2h4"/><polyline points="16 17 21 12 16 7"/><line x1="21" y1="12" x2="9" y2="12"/></svg>
                    Logout
                </button>
            </form>
        </div>
    </div>
</header>

<main class="wrap">
    <nav class="tabs" role="tablist" aria-label="Admin sections">
        <button type="button" class="tab-btn active" id="tab-btn-overview" role="tab" aria-selected="true" aria-controls="tab-overview" data-tab="overview">
            <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><rect x="3" y="3" width="7" height="7" rx="1.5"/><rect x="14" y="3" width="7" height="7" rx="1.5"/><rect x="3" y="14" width="7" height="7" rx="1.5"/><rect x="14" y="14" width="7" height="7" rx="1.5"/></svg>
            <span>Overview</span>
        </button>
        <button type="button" class="tab-btn" id="tab-btn-settings" role="tab" aria-selected="false" aria-controls="tab-settings" data-tab="settings">
            <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><line x1="4" y1="7" x2="13" y2="7"/><circle cx="16" cy="7" r="2.5"/><line x1="18.5" y1="7" x2="20" y2="7"/><line x1="4" y1="17" x2="5.5" y2="17"/><circle cx="8" cy="17" r="2.5"/><line x1="10.5" y1="17" x2="20" y2="17"/></svg>
            <span>Settings</span>
        </button>
        <button type="button" class="tab-btn" id="tab-btn-rooms" role="tab" aria-selected="false" aria-controls="tab-rooms" data-tab="rooms">
            <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M21 15a2 2 0 0 1-2 2H8l-4 4V5a2 2 0 0 1 2-2h13a2 2 0 0 1 2 2z"/></svg>
            <span>Rooms</span>
        </button>
    </nav>

    <!-- OVERVIEW TAB -->
    <section class="tab-panel active" id="tab-overview" role="tabpanel" aria-labelledby="tab-btn-overview">
        <div class="card">
            <div class="card-head">
                <div>
                    <h2 class="card-title">Statistics</h2>
                    <p class="card-desc">Current totals across every room.</p>
                </div>
            </div>
            <div class="stats-grid">
                <div class="stat-box">
                    <div class="stat-head">
                        <span class="stat-label">Rooms</span>
                        <span class="stat-icon" aria-hidden="true"><svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="m12 2 9 5-9 5-9-5 9-5Z"/><path d="m3 12 9 5 9-5"/><path d="m3 17 9 5 9-5"/></svg></span>
                    </div>
                    <div class="stat" id="stat-rooms">-</div>
                    <div class="stat-sub"></div>
                </div>
                <div class="stat-box">
                    <div class="stat-head">
                        <span class="stat-label">Members</span>
                        <span class="stat-icon" aria-hidden="true"><svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M16 21v-2a4 4 0 0 0-4-4H6a4 4 0 0 0-4 4v2"/><circle cx="9" cy="7" r="4"/><path d="M22 21v-2a4 4 0 0 0-3-3.87"/><path d="M16 3.13a4 4 0 0 1 0 7.75"/></svg></span>
                    </div>
                    <div class="stat" id="stat-members">-</div>
                    <div class="stat-sub"></div>
                </div>
                <div class="stat-box">
                    <div class="stat-head">
                        <span class="stat-label">Messages</span>
                        <span class="stat-icon" aria-hidden="true"><svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M21 15a2 2 0 0 1-2 2H8l-4 4V5a2 2 0 0 1 2-2h13a2 2 0 0 1 2 2z"/></svg></span>
                    </div>
                    <div class="stat" id="stat-messages">-</div>
                    <div class="stat-sub" id="stat-messages-24h"></div>
                </div>
                <div class="stat-box">
                    <div class="stat-head">
                        <span class="stat-label">Uploads</span>
                        <span class="stat-icon" aria-hidden="true"><svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M21 15v4a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2v-4"/><path d="m17 8-5-5-5 5"/><path d="M12 3v12"/></svg></span>
                    </div>
                    <div class="stat" id="stat-uploads">-</div>
                    <div class="stat-sub" id="stat-uploads-size"></div>
                </div>
            </div>
        </div>

        <div class="card">
            <div class="card-head">
                <div>
                    <h2 class="card-title">Quick controls</h2>
                    <p class="card-desc">Instant switches for room creation, uploads, and posting.</p>
                </div>
            </div>
            <div class="controls-grid">
                <div class="control-tile">
                    <div class="control-head">
                        <div class="setting-title">Allow new rooms</div>
                        <label class="toggle-switch">
                            <input type="checkbox" id="opt-allow-rooms" aria-label="Allow new rooms">
                            <span class="slider"></span>
                        </label>
                    </div>
                    <div class="setting-desc">Existing rooms keep working when off.</div>
                </div>
                <div class="control-tile">
                    <div class="control-head">
                        <div class="setting-title">Allow file uploads</div>
                        <label class="toggle-switch">
                            <input type="checkbox" id="opt-allow-uploads" aria-label="Allow file uploads">
                            <span class="slider"></span>
                        </label>
                    </div>
                    <div class="setting-desc">Temporarily block new file uploads.</div>
                </div>
                <div class="control-tile">
                    <div class="control-head">
                        <div class="setting-title">Read-only mode</div>
                        <label class="toggle-switch">
                            <input type="checkbox" id="opt-read-only" aria-label="Read-only mode">
                            <span class="slider"></span>
                        </label>
                    </div>
                    <div class="setting-desc">Blocks sending new messages across all rooms.</div>
                </div>
            </div>
        </div>

        <div class="card">
            <div class="card-head">
                <div>
                    <h2 class="card-title">Maintenance</h2>
                </div>
            </div>
            <div class="maintenance-body">
                <div class="maintenance-copy">
                    <div class="setting-title">Purge expired content</div>
                    <div class="setting-desc">Deletes messages older than each room's TTL setting, plus expired uploads.</div>
                </div>
                <button type="button" class="btn btn-secondary" id="btn-cleanup">
                    <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M3 6h18"/><path d="M8 6V4a2 2 0 0 1 2-2h4a2 2 0 0 1 2 2v2"/><path d="M19 6l-1 14a2 2 0 0 1-2 2H8a2 2 0 0 1-2-2L5 6"/><path d="M10 11v6M14 11v6"/></svg>
                    Run cleanup
                </button>
            </div>
            <p class="maintenance-status" id="cleanup-status" role="status" aria-live="polite"></p>
        </div>
    </section>

    <!-- SETTINGS TAB -->
    <section class="tab-panel" id="tab-settings" role="tabpanel" aria-labelledby="tab-btn-settings">
        <div class="card">
            <div class="card-head">
                <div>
                    <h2 class="card-title">Room &amp; member limits</h2>
                    <p class="card-desc">Set how many rooms can exist and how many members each room can hold.</p>
                </div>
            </div>
            <div class="field-grid cols-3">
                <div class="field">
                    <label for="opt-max-rooms">Max total rooms</label>
                    <input type="number" id="opt-max-rooms" min="0" max="100000">
                    <p class="hint">Use 0 for unlimited.</p>
                </div>
                <div class="field">
                    <label for="opt-max-members">Max members per room</label>
                    <input type="number" id="opt-max-members" min="0" max="10000">
                    <p class="hint">Use 0 for unlimited.</p>
                </div>
                <div class="field">
                    <label for="opt-pow-bits">Proof-of-Work bits</label>
                    <input type="number" id="opt-pow-bits" min="0" max="28">
                    <p class="hint">0 disables it. 16 is instant, 18–20 takes ~1–2s on a phone, 24+ is slow.</p>
                </div>
            </div>
        </div>

        <div class="card">
            <div class="card-head">
                <div>
                    <h2 class="card-title">Room lifespan</h2>
                    <p class="card-desc">Choose which expirations are offered when someone creates a room.</p>
                </div>
            </div>
            <div class="ttl-layout">
                <div class="field">
                    <div class="field-label">Allowed lifetimes</div>
                    <input type="hidden" id="opt-ttl-options">
                    <div class="ttl-chips" id="ttl-chips"></div>
                    <div class="ttl-add-row">
                        <input type="number" id="ttl-add-value" min="0" max="5256000" placeholder="1" value="1" aria-label="Lifetime value">
                        <select id="ttl-add-unit" aria-label="Lifetime unit">
                            <option value="0">Forever</option>
                            <option value="1">Minutes</option>
                            <option value="60" selected>Hours</option>
                            <option value="1440">Days</option>
                            <option value="10080">Weeks</option>
                            <option value="43200">Months (30d)</option>
                            <option value="525600">Years</option>
                        </select>
                        <button type="button" class="btn btn-secondary" id="btn-add-ttl">+ Add</button>
                    </div>
                </div>
                <div class="field">
                    <label for="opt-ttl-default">Default lifetime</label>
                    <select id="opt-ttl-default"></select>
                    <p class="hint">Pre-selected when creating a room. Must be one of the allowed lifetimes.</p>
                </div>
            </div>
            <p class="note ttl-note">Changes are stored in the <code>app_settings</code> database table and synced with the Create Room slider.</p>
        </div>

        <div class="card">
            <div class="card-head">
                <div>
                    <h2 class="card-title">Messages &amp; uploads</h2>
                    <p class="card-desc">Control history pagination, message pacing, and upload restrictions.</p>
                </div>
            </div>
            <div class="field-grid cols-3">
                <div class="field">
                    <label for="opt-page-size">Messages per page</label>
                    <input type="number" id="opt-page-size" min="10" max="500">
                    <p class="hint">Loaded when opening a room.</p>
                </div>
                <div class="field">
                    <label for="opt-message-delay">Message delay</label>
                    <input type="number" id="opt-message-delay" min="0" max="3600">
                    <p class="hint">Seconds between messages. 0 turns the limit off.</p>
                </div>
                <div class="field">
                    <label for="opt-max-upload-mb">Max upload size (MB)</label>
                    <input type="number" id="opt-max-upload-mb" min="0.01" max="32" step="0.1">
                    <p class="hint">Up to 32 MB. Effective size: <span id="opt-max-upload-hint">5.0 MB</span></p>
                </div>
            </div>
            <div class="field upload-types-field">
                <div class="field-label">Allowed upload file types</div>
                <div class="check-grid">
                    <label class="check-card">
                        <input type="checkbox" id="opt-type-image">
                        <span class="check-copy">
                            <span class="check-title">Images</span>
                            <span class="check-desc">JPG, PNG, GIF, WEBP</span>
                        </span>
                    </label>
                    <label class="check-card">
                        <input type="checkbox" id="opt-type-video">
                        <span class="check-copy">
                            <span class="check-title">Videos</span>
                            <span class="check-desc">MP4, WEBM, MOV</span>
                        </span>
                    </label>
                    <label class="check-card">
                        <input type="checkbox" id="opt-type-zip">
                        <span class="check-copy">
                            <span class="check-title">Archives</span>
                            <span class="check-desc">ZIP, RAR</span>
                        </span>
                    </label>
                    <label class="check-card">
                        <input type="checkbox" id="opt-type-audio">
                        <span class="check-copy">
                            <span class="check-title">Voice messages</span>
                            <span class="check-desc">Recorded audio</span>
                        </span>
                    </label>
                </div>
            </div>
        </div>

        <div class="card">
            <div class="card-head">
                <div>
                    <h2 class="card-title">Names &amp; passwords</h2>
                    <p class="card-desc">Character limits for display names, room names, and room passwords.</p>
                </div>
            </div>
            <div class="field-grid cols-4">
                <div class="field">
                    <label for="opt-name-max">Display name max</label>
                    <input type="number" id="opt-name-max" min="5" max="16">
                    <p class="hint">5–16 characters.</p>
                </div>
                <div class="field">
                    <label for="opt-room-name-max">Room name max</label>
                    <input type="number" id="opt-room-name-max" min="5" max="100">
                    <p class="hint">5–100 characters.</p>
                </div>
                <div class="field">
                    <label for="opt-password-min">Password min</label>
                    <input type="number" id="opt-password-min" min="1" max="100">
                    <p class="hint">For newly created rooms.</p>
                </div>
                <div class="field">
                    <label for="opt-password-max">Password max</label>
                    <input type="number" id="opt-password-max" min="6" max="500">
                    <p class="hint">Up to 500 characters.</p>
                </div>
            </div>
            <p class="limit-warning" role="note">
                <strong>Heads up:</strong> lowering these limits does not change existing data. Profiles with display names longer than the new maximum will fail to send messages until renamed, and existing rooms with longer room names or passwords cannot be re-entered on join because the inputs are capped at the new maximums.
            </p>
        </div>

        <div class="card">
            <div class="card-head">
                <div>
                    <h2 class="card-title">Admin note</h2>
                    <p class="card-desc">Shown to users when they press the info button at the bottom of the room list. Leave it empty to hide the button.</p>
                </div>
            </div>
            <div class="field">
                <label for="opt-admin-note">Note text</label>
                <textarea id="opt-admin-note" maxlength="<?= admin_note_max_length() ?>" rows="5" placeholder="Write a short message for users…"></textarea>
                <p class="hint">Plain text, up to <?= admin_note_max_length() ?> characters. Line breaks are preserved.</p>
            </div>
        </div>

        <div class="save-bar">
            <div class="save-copy">
                <div class="save-title">Apply settings</div>
                <p class="save-desc">Saved values are applied immediately to new requests and rooms.</p>
            </div>
            <div class="save-controls">
                <span class="status-msg" id="settings-status" role="status" aria-live="polite"></span>
                <button type="button" class="btn btn-primary" id="btn-save-settings">
                    <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><polyline points="20 6 9 17 4 12"/></svg>
                    Save all settings
                </button>
            </div>
        </div>
    </section>

    <!-- ROOMS TAB -->
    <section class="tab-panel" id="tab-rooms" role="tabpanel" aria-labelledby="tab-btn-rooms">
        <div class="card">
            <div class="card-head">
                <div>
                    <h2 class="card-title">Rooms <span class="count-badge" id="rooms-count">…</span></h2>
                    <p class="card-desc">Only anonymous room hashes and counts are shown — no usernames, passwords, or message contents are accessible.</p>
                </div>
            </div>
            <div class="table-wrap">
                <table class="rooms-table">
                    <thead>
                        <tr>
                            <th>Room ID</th>
                            <th>Members</th>
                            <th>Messages</th>
                            <th>TTL</th>
                            <th>Last activity</th>
                            <th aria-label="Actions"></th>
                        </tr>
                    </thead>
                    <tbody id="rooms-body">
                        <tr><td colspan="6" class="empty-cell">Loading rooms…</td></tr>
                    </tbody>
                </table>
            </div>
        </div>
    </section>
</main>

<script nonce="<?= htmlspecialchars(csp_nonce(), ENT_QUOTES, 'UTF-8') ?>">
    const CSRF = <?= json_encode($_SESSION['csrf']) ?>;
    const $ = (id) => document.getElementById(id);
    const api = async (action, opts = {}) => {
        try {
            return await fetch('api.php?action=' + action, { credentials: 'same-origin', ...opts });
        } catch {
            return new Response(JSON.stringify({ error: 'Network error. Please try again.' }), {
                status: 503,
                headers: { 'Content-Type': 'application/json' },
            });
        }
    };
    const postHeaders = { 'Content-Type': 'application/x-www-form-urlencoded', 'X-CSRF-Token': CSRF };

    function switchTab(name) {
        document.querySelectorAll('.tab-btn').forEach(b => {
            const active = b.dataset.tab === name;
            b.classList.toggle('active', active);
            b.setAttribute('aria-selected', active ? 'true' : 'false');
        });
        document.querySelectorAll('.tab-panel').forEach(p => p.classList.toggle('active', p.id === 'tab-' + name));
    }

    function formatBytes(bytes) {
        if (!bytes) return '0 B';
        if (bytes < 1024) return bytes + ' B';
        if (bytes < 1048576) return (bytes / 1024).toFixed(1) + ' KB';
        return (bytes / 1048576).toFixed(2) + ' MB';
    }

    function formatTtl(minutes) {
        if (!minutes) return 'Forever';
        if (minutes < 60) return minutes + 'm';
        if (minutes < 1440) return Math.round(minutes / 60) + 'h';
        return Math.round(minutes / 1440) + 'd';
    }

    function flashSettings(msg) {
        const el = $('settings-status');
        el.textContent = msg;
        clearTimeout(flashSettings._t);
        flashSettings._t = setTimeout(() => { el.textContent = ''; }, 3000);
    }

    let ttlList = [];
    let loadedSettings = null;

    function syncTtlHidden() {
        ttlList = Array.from(new Set(ttlList.filter(v => Number.isFinite(v) && v >= 0 && v <= 5256000))).sort((a, b) => a - b);
        $('opt-ttl-options').value = ttlList.join(',');
        const wrap = $('ttl-chips');
        wrap.innerHTML = '';
        const defSel = $('opt-ttl-default');
        const prevDef = parseInt(defSel.value, 10);
        defSel.innerHTML = '';
        for (const v of ttlList) {
            const chip = document.createElement('span');
            chip.className = 'ttl-chip';
            chip.innerHTML = '<span>' + formatTtl(v) + '</span><button type="button" aria-label="Remove">&times;</button>';
            chip.querySelector('button').addEventListener('click', () => {
                if (ttlList.length <= 1) return;
                ttlList = ttlList.filter(x => x !== v);
                syncTtlHidden();
            });
            wrap.appendChild(chip);

            const opt = document.createElement('option');
            opt.value = String(v);
            opt.textContent = formatTtl(v);
            defSel.appendChild(opt);
        }
        if (ttlList.includes(prevDef)) {
            defSel.value = String(prevDef);
        } else if (ttlList.length) {
            defSel.value = String(ttlList[0]);
        }
    }

    function addTtlOption() {
        const unit = parseInt($('ttl-add-unit').value, 10);
        let minutes = 0;
        if (unit > 0) {
            const val = parseInt($('ttl-add-value').value, 10);
            if (!Number.isFinite(val) || val < 1) return;
            minutes = val * unit;
        }
        if (minutes > 5256000) minutes = 5256000;
        if (!ttlList.includes(minutes)) {
            ttlList.push(minutes);
            syncTtlHidden();
        }
    }

    function syncQuickControls(s) {
        $('opt-allow-rooms').checked = !!s.allow_room_creation;
        $('opt-allow-uploads').checked = !!s.allow_uploads;
        $('opt-read-only').checked = !!s.read_only;
    }

    function applySettings(s) {
        loadedSettings = s;
        syncQuickControls(s);
        $('opt-max-rooms').value = s.max_rooms;
        $('opt-max-members').value = s.max_room_members;
        $('opt-pow-bits').value = s.pow_bits;
        ttlList = String(s.ttl_options)
            .split(',')
            .map(x => parseInt(x.trim(), 10))
            .filter(x => Number.isFinite(x) && x >= 0);
        syncTtlHidden();
        $('opt-ttl-default').value = String(Number(s.ttl_default));
        $('opt-page-size').value = s.page_size;
        $('opt-message-delay').value = s.message_delay_seconds;
        const uploadBytes = s.max_upload_bytes;
        $('opt-max-upload-mb').value = (uploadBytes / 1048576).toFixed(uploadBytes < 1048576 ? 2 : 1);
        updateUploadHint();
        $('opt-type-image').checked = !!s.allow_upload_image;
        $('opt-type-video').checked = !!s.allow_upload_video;
        $('opt-type-zip').checked = !!s.allow_upload_zip;
        $('opt-type-audio').checked = !!s.allow_upload_audio;
        $('opt-name-max').value = s.name_max;
        $('opt-room-name-max').value = s.room_name_max;
        $('opt-password-min').value = s.password_min;
        $('opt-password-max').value = s.password_max;
        $('opt-admin-note').value = s.admin_note;
    }

    async function loadStats() {
        const res = await api('admin_stats');
        if (res.status === 401) { location.reload(); return; }
        if (!res.ok) return;
        const d = await res.json().catch(() => null);
        if (!d) return;
        $('stat-rooms').textContent = d.rooms ?? '-';
        $('stat-members').textContent = d.members ?? '-';
        $('stat-messages').textContent = d.messages ?? '-';
        $('stat-messages-24h').textContent = d.messages_24h !== undefined ? d.messages_24h + ' in 24h' : '';
        $('stat-uploads').textContent = d.uploads_count ?? '-';
        $('stat-uploads-size').textContent = formatBytes(d.uploads_bytes ?? 0);
    }

    async function loadSettings() {
        const res = await api('admin_settings');
        if (!res.ok) return;
        const d = await res.json().catch(() => null);
        if (d) applySettings(d);
    }

    async function loadQuickControls() {
        const res = await api('admin_settings');
        if (!res.ok) return;
        const d = await res.json().catch(() => null);
        if (d) syncQuickControls(d);
    }

    async function saveFields(fields, applyAll = true) {
        const body = Object.entries(fields)
            .map(([k, v]) => encodeURIComponent(k) + '=' + encodeURIComponent(v))
            .join('&');
        const res = await api('admin_settings', { method: 'POST', headers: postHeaders, body });
        if (!res.ok) {
            let message = 'Failed to save settings.';
            try {
                const data = await res.json();
                if (data && typeof data.error === 'string') message = data.error;
            } catch {}
            alert(message);
            if (!applyAll) loadQuickControls();
            return;
        }
        const data = await res.json().catch(() => null);
        if (!data) {
            alert('Failed to save settings.');
            if (!applyAll) loadQuickControls();
            return;
        }
        if (applyAll) applySettings(data);
        else syncQuickControls(data);
        flashSettings('Saved to database');
    }

    function updateUploadHint() {
        const mb = Math.min(32, Math.max(0.01, parseFloat($('opt-max-upload-mb').value) || 0));
        const bytes = Math.round(mb * 1048576);
        $('opt-max-upload-hint').textContent = formatBytes(bytes);
    }

    function saveAllSettings() {
        const nextNameMax = parseInt($('opt-name-max').value, 10);
        const nextRoomNameMax = parseInt($('opt-room-name-max').value, 10);
        const nextPasswordMax = parseInt($('opt-password-max').value, 10);
        if (loadedSettings) {
            const warnings = [];
            if (Number.isFinite(nextNameMax) && nextNameMax > 0 && nextNameMax < Number(loadedSettings.name_max ?? 0)) {
                warnings.push('Display name max is lower than the current value: existing profiles with longer names will fail to send messages until renamed.');
            }
            if (Number.isFinite(nextRoomNameMax) && nextRoomNameMax > 0 && nextRoomNameMax < Number(loadedSettings.room_name_max ?? 0)) {
                warnings.push('Room name max is lower than the current value: existing rooms with longer names cannot be entered on join.');
            }
            if (Number.isFinite(nextPasswordMax) && nextPasswordMax > 0 && nextPasswordMax < Number(loadedSettings.password_max ?? 0)) {
                warnings.push('Password max is lower than the current value: existing rooms with longer passwords cannot be entered on join.');
            }
            if (warnings.length > 0 && !confirm(warnings.join('\n\n') + '\n\nSave settings anyway?')) {
                return;
            }
        }
        const mb = Math.min(32, Math.max(0.01, parseFloat($('opt-max-upload-mb').value) || 5));
        const uploadBytes = Math.min(33554432, Math.max(10240, Math.round(mb * 1048576)));
        saveFields({
            max_rooms: $('opt-max-rooms').value,
            max_room_members: $('opt-max-members').value,
            pow_bits: $('opt-pow-bits').value,
            ttl_options: $('opt-ttl-options').value,
            ttl_default: $('opt-ttl-default').value,
            ttl_max: String(ttlList.length ? Math.max(...ttlList) : 525600),
            page_size: $('opt-page-size').value,
            message_delay_seconds: $('opt-message-delay').value,
            max_upload_bytes: uploadBytes,
            allow_upload_image: $('opt-type-image').checked ? '1' : '0',
            allow_upload_video: $('opt-type-video').checked ? '1' : '0',
            allow_upload_zip: $('opt-type-zip').checked ? '1' : '0',
            allow_upload_audio: $('opt-type-audio').checked ? '1' : '0',
            name_max: $('opt-name-max').value,
            room_name_max: $('opt-room-name-max').value,
            password_min: $('opt-password-min').value,
            password_max: $('opt-password-max').value,
            admin_note: $('opt-admin-note').value,
        });
    }

    async function runCleanup() {
        const btn = $('btn-cleanup');
        btn.disabled = true;
        $('cleanup-status').textContent = 'Running cleanup…';
        try {
            const res = await api('admin_cleanup', { method: 'POST', headers: postHeaders });
            if (!res.ok) { $('cleanup-status').textContent = 'Cleanup failed.'; return; }
            const d = await res.json().catch(() => null);
            if (!d) { $('cleanup-status').textContent = 'Cleanup failed.'; return; }
            $('cleanup-status').textContent = 'Removed ' + (d.deleted_messages ?? 0) + ' expired message(s) and ' + (d.deleted_files ?? 0) + ' file(s).';
            loadStats();
            loadRooms();
        } catch {
            $('cleanup-status').textContent = 'Cleanup failed.';
        } finally {
            btn.disabled = false;
        }
    }

    async function loadRooms() {
        const res = await api('admin_rooms');
        if (!res.ok) return;
        const d = await res.json().catch(() => null);
        if (!d) return;
        const list = d.rooms || [];
        const total = typeof d.total === 'number' ? d.total : list.length;
        $('rooms-count').textContent = String(total);
        const body = $('rooms-body');
        if (!list.length) {
            body.innerHTML = '<tr><td colspan="6" class="empty-cell">No rooms yet.</td></tr>';
            return;
        }
        body.innerHTML = '';
        for (const r of list) {
            const tr = document.createElement('tr');
            const tdId = document.createElement('td');
            const code = document.createElement('code');
            code.textContent = r.short_id + '…';
            tdId.appendChild(code);

            const tdMembers = document.createElement('td');
            tdMembers.textContent = String(r.member_count);

            const tdMessages = document.createElement('td');
            tdMessages.textContent = String(r.message_count);

            const tdTtl = document.createElement('td');
            tdTtl.textContent = formatTtl(r.ttl_minutes);

            const tdLast = document.createElement('td');
            if (r.last_message_at) {
                const lastDate = new Date(r.last_message_at);
                tdLast.textContent = Number.isNaN(lastDate.getTime())
                    ? r.last_message_at
                    : lastDate.toLocaleString();
            } else {
                tdLast.textContent = '—';
            }

            const tdAct = document.createElement('td');
            const btn = document.createElement('button');
            btn.type = 'button';
            btn.className = 'btn btn-danger btn-sm';
            btn.textContent = 'Delete';
            btn.addEventListener('click', () => deleteRoom(r.room_hash, r.short_id));
            tdAct.appendChild(btn);

            tr.append(tdId, tdMembers, tdMessages, tdTtl, tdLast, tdAct);
            body.appendChild(tr);
        }
        if (total > list.length) {
            const noteRow = document.createElement('tr');
            const noteCell = document.createElement('td');
            noteCell.colSpan = 6;
            noteCell.className = 'empty-cell';
            noteCell.textContent = 'Showing the first ' + list.length + ' of ' + total + ' rooms. Delete rooms to bring the rest into view.';
            noteRow.appendChild(noteCell);
            body.appendChild(noteRow);
        }
    }

    async function deleteRoom(hash, shortId) {
        if (!confirm('Delete room ' + shortId + '… and all its messages and members?')) return;
        const res = await api('admin_rooms', {
            method: 'POST',
            headers: postHeaders,
            body: 'op=delete&room_hash=' + encodeURIComponent(hash),
        });
        if (!res.ok) { alert('Failed to delete room.'); return; }
        loadStats();
        loadRooms();
    }

    function refreshAll() {
        loadStats();
        loadSettings();
        loadRooms();
    }

    document.querySelectorAll('.tab-btn').forEach((btn) => {
        btn.addEventListener('click', () => switchTab(btn.dataset.tab || 'overview'));
    });
    const bind = (id, event, fn) => {
        const el = $(id);
        if (el) el.addEventListener(event, fn);
    };
    bind('btn-refresh', 'click', refreshAll);
    bind('opt-allow-rooms', 'change', (e) => saveFields({ allow_room_creation: e.target.checked ? '1' : '0' }, false));
    bind('opt-allow-uploads', 'change', (e) => saveFields({ allow_uploads: e.target.checked ? '1' : '0' }, false));
    bind('opt-read-only', 'change', (e) => saveFields({ read_only: e.target.checked ? '1' : '0' }, false));
    bind('btn-cleanup', 'click', runCleanup);
    bind('btn-add-ttl', 'click', addTtlOption);
    bind('opt-max-upload-mb', 'input', updateUploadHint);
    bind('btn-save-settings', 'click', saveAllSettings);

    refreshAll();
    setInterval(loadStats, 30000);
</script>
<?php endif; ?>
</body>
</html>
