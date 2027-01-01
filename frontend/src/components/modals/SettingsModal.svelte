<script lang="ts">
  import { onMount } from 'svelte';
  import BottomSheet from './BottomSheet.svelte';
  import Icon from '../icons/Icon.svelte';
  import { ACCENTS } from '../../core/settings';
  import { getLocale, t } from '../../i18n/index.svelte';
  import { LANGUAGES, formatNumber } from '../../i18n/translate';
  import type { Language } from '../../core/types';
  import { estimateStorageUsage } from '../../core/storage';
  import { clearCachedMessages } from '../../core/db';
  import {
    clearBiometric,
    hasBiometricCredential,
    isBiometricSupported,
    registerBiometric,
  } from '../../core/biometric';
  import { appStore } from '../../state/app.svelte';
  import { roomsStore } from '../../state/rooms.svelte';
  import { messagesStore } from '../../state/messages.svelte';
  import { settingsStore } from '../../state/settings.svelte';
  import { modalsStore } from '../../state/modals.svelte';
  import { toastsStore } from '../../state/toasts.svelte';
  import { hasSourceArchive, SOURCE_ARCHIVE_URL } from '../../core/source';
  import { isSecureContextAvailable } from '../../core/secureContext';

  interface Props { onClose: () => void; }
  let { onClose }: Props = $props();

  let usedMb = $state<number | null>(null);
  let quotaMb = $state<number | null>(null);
  let usedPct = $state(0);
  let usedLabel = $derived(
    usedMb === null
      ? t('settings.calculating')
      : t('settings.storageUsed', {
          used: formatNumber(usedMb, getLocale(), {
            minimumFractionDigits: 2,
            maximumFractionDigits: 2,
          }),
          quota: quotaMb === null ? '—' : formatNumber(quotaMb, getLocale()),
        })
  );
  let notifyPerm = $state<NotificationPermission | 'unsupported'>(
    typeof window !== 'undefined' && 'Notification' in window ? Notification.permission : 'unsupported'
  );
  let showShortcuts = $state(false);
  let showFormatting = $state(false);
  let syncing = $state(false);
  let bioSupported = $state(false);
  let bioEnabled = $state(hasBiometricCredential());
  let bioBusy = $state(false);
  let sourceAvailable = $state(false);

  let notifyPermLabel = $derived(
    notifyPerm === 'granted'
      ? t('settings.permGranted')
      : notifyPerm === 'denied'
        ? t('settings.permDenied')
        : notifyPerm === 'unsupported'
          ? t('settings.permUnsupported')
          : t('settings.permDefault')
  );

  let failedCount = $derived.by(() => {
    let n = 0;
    for (const list of Object.values(messagesStore.byRoom)) {
      for (const m of list) {
        if (m.status === 'failed') n += 1;
      }
    }
    return n;
  });

  let starredTotal = $derived(messagesStore.getAllStarred().length);

  onMount(async () => {
    void hasSourceArchive().then((exists) => {
      sourceAvailable = exists;
    });
    const [{ usedBytes, quotaBytes }, supported] = await Promise.all([
      estimateStorageUsage(),
      isBiometricSupported(),
    ]);
    bioSupported = supported;
    bioEnabled = hasBiometricCredential();
    usedMb = Math.round((usedBytes / (1024 * 1024)) * 100) / 100;
    quotaMb = quotaBytes ? Math.round(quotaBytes / (1024 * 1024)) : null;
    usedPct = quotaBytes ? Math.min(100, Math.round((usedBytes / quotaBytes) * 100)) : 0;
  });

  async function toggleBiometric() {
    if (bioEnabled) {
      clearBiometric();
      bioEnabled = false;
      toastsStore.show(t('settings.bioCleared'), 'info', 1800);
      return;
    }
    if (!bioSupported) {
      toastsStore.show(
        isSecureContextAvailable()
          ? t('settings.fingerprintHintUnsupported')
          : t('errors.httpsRequired'),
        'warning'
      );
      return;
    }
    const pin = appStore.sessionPassphrase;
    if (!pin) {
      toastsStore.show(t('settings.bioLockFirst'), 'warning');
      return;
    }
    bioBusy = true;
    try {
      const ok = await registerBiometric(pin, appStore.profile?.name ?? t('common.user'));
      if (ok) {
        bioEnabled = true;
        toastsStore.show(t('app.bioEnabledToast'), 'success');
      } else {
        toastsStore.show(t('settings.bioFailed'), 'warning');
      }
    } finally {
      bioBusy = false;
    }
  }

  async function updateNotifyMode(next: 'off' | 'site' | 'name' | 'full', selectEl?: HTMLSelectElement) {
    if (next === 'off') {
      settingsStore.update({ notifications: 'off' });
      return;
    }
    if (!isSecureContextAvailable()) {
      toastsStore.show(t('errors.httpsRequired'), 'warning');
      if (selectEl) selectEl.value = settingsStore.value.notifications;
      return;
    }
    if (notifyPerm === 'unsupported') {
      toastsStore.show(t('settings.notifyUnsupported'), 'warning');
      if (selectEl) selectEl.value = settingsStore.value.notifications;
      return;
    }
    if (notifyPerm === 'default') {
      const res = await Notification.requestPermission();
      notifyPerm = res;
      if (res !== 'granted') {
        toastsStore.show(t('settings.notifyDenied'), 'warning');
        settingsStore.update({ notifications: 'off' });
        if (selectEl) selectEl.value = 'off';
        return;
      }
    } else if (notifyPerm === 'denied') {
      toastsStore.show(t('settings.notifyBlocked'), 'warning');
      if (selectEl) selectEl.value = settingsStore.value.notifications;
      return;
    }
    settingsStore.update({ notifications: next });
    toastsStore.show(t('settings.notifyUpdated'), 'success', 1500);
  }

  async function refreshNow() {
    if (!appStore.activeRoom) {
      toastsStore.show(t('settings.openRoomFirst'), 'info');
      return;
    }
    syncing = true;
    try {
      await messagesStore.fetchLatest(appStore.activeRoom);
      toastsStore.show(t('settings.synced'), 'success', 1500);
    } catch {
      toastsStore.show(t('settings.refreshFailed'), 'error');
    } finally {
      syncing = false;
    }
  }

  async function retryFailed() {
    if (!appStore.online) {
      toastsStore.show(t('app.offlineQueued'), 'info', 1500);
      return;
    }
    syncing = true;
    try {
      await messagesStore.flushOutbox();
      toastsStore.show(t('settings.retried'), 'success', 1500);
    } catch {
      toastsStore.show(t('settings.flushFailed'), 'error');
    } finally {
      syncing = false;
    }
  }

  function resetPreferences() {
    settingsStore.reset();
    toastsStore.show(t('settings.prefsReset'), 'info', 1500);
  }

  async function toggleMessageCache(enabled: boolean) {
    settingsStore.update({ cacheMessages: enabled });
    if (!enabled) {
      try {
        await clearCachedMessages();
      } catch {
        settingsStore.update({ cacheMessages: true });
        toastsStore.show(t('settings.cacheClearFailed'), 'error');
        return;
      }
    }
    toastsStore.show(
      enabled ? t('settings.cacheEnabled') : t('settings.cacheDisabled'),
      'info',
      1500
    );
  }
</script>

<BottomSheet title={t('settings.title')} maxWidth="520px" {onClose}>
  <div class="section">
    <h3>{t('settings.appearance')}</h3>
    <div class="field">
      <label for="s-language">{t('language.label')}</label>
      <select
        id="s-language"
        data-autofocus
        value={settingsStore.value.language}
        onchange={(e) => settingsStore.update({ language: (e.target as HTMLSelectElement).value as Language })}
      >
        {#each LANGUAGES as lang}
          <option value={lang.id}>{t(lang.labelKey)}</option>
        {/each}
      </select>
    </div>
    <div class="field">
      <label for="s-theme">{t('settings.theme')}</label>
      <select
        id="s-theme"
        value={settingsStore.value.theme}
        onchange={(e) => settingsStore.update({ theme: (e.target as HTMLSelectElement).value as 'light' | 'dark' | 'system' })}
      >
        <option value="system">{t('settings.themeSystem')}</option>
        <option value="light">{t('settings.themeLight')}</option>
        <option value="dark">{t('settings.themeDark')}</option>
      </select>
    </div>

    <div class="field">
      <span class="label-text">{t('settings.accentColor')}</span>
      <div class="accent-row">
        {#each ACCENTS as a}
          <button
            type="button"
            class="accent-dot"
            class:active={settingsStore.value.accent === a.id}
            style="background:{a.color}"
            title={t(a.labelKey)}
            aria-label={t(a.labelKey)}
            onclick={() => settingsStore.update({ accent: a.id })}
          ></button>
        {/each}
      </div>
    </div>

    <div class="row-2">
      <div class="field">
        <label for="s-density">{t('settings.density')}</label>
        <select
          id="s-density"
          value={settingsStore.value.density}
          onchange={(e) => settingsStore.update({ density: (e.target as HTMLSelectElement).value as 'cozy' | 'compact' | 'ultra' })}
        >
          <option value="cozy">{t('settings.densityCozy')}</option>
          <option value="compact">{t('settings.densityCompact')}</option>
          <option value="ultra">{t('settings.densityUltra')}</option>
        </select>
      </div>
      <div class="field">
        <label for="s-bubble">{t('settings.bubbleStyle')}</label>
        <select
          id="s-bubble"
          value={settingsStore.value.bubbleStyle}
          onchange={(e) => settingsStore.update({ bubbleStyle: (e.target as HTMLSelectElement).value as 'accent' | 'classic' })}
        >
          <option value="accent">{t('settings.bubbleAccent')}</option>
          <option value="classic">{t('settings.bubbleClassic')}</option>
        </select>
      </div>
    </div>

    <div class="field">
      <div class="label-split">
        <label for="s-scale">{t('settings.fontScale', { percent: Math.round(settingsStore.value.fontScale * 100) })}</label>
        {#if Math.abs(settingsStore.value.fontScale - 1) > 0.01}
          <button type="button" class="mini-link" onclick={() => settingsStore.update({ fontScale: 1 })}>{t('settings.reset')}</button>
        {/if}
      </div>
      <input
        id="s-scale"
        type="range"
        min="0.85"
        max="1.25"
        step="0.05"
        value={settingsStore.value.fontScale}
        oninput={(e) => settingsStore.update({ fontScale: Number((e.target as HTMLInputElement).value) })}
      />
    </div>
  </div>

  <div class="section">
    <h3>{t('settings.chatNotifications')}</h3>
    <div class="row-2">
      <div class="field">
        <label for="s-time">{t('settings.timeFormat')}</label>
        <select
          id="s-time"
          value={settingsStore.value.timeFormat}
          onchange={(e) => settingsStore.update({ timeFormat: (e.target as HTMLSelectElement).value as '12h' | '24h' })}
        >
          <option value="24h">{t('settings.time24')}</option>
          <option value="12h">{t('settings.time12')}</option>
        </select>
      </div>
      <div class="field">
        <label for="s-poll">{t('settings.polling')}</label>
        <select
          id="s-poll"
          value={String(settingsStore.value.pollingMs)}
          onchange={(e) => {
            const v = (e.target as HTMLSelectElement).value;
            settingsStore.update({ pollingMs: v === 'dynamic' ? 'dynamic' : Number(v) });
          }}
        >
          <option value="dynamic">{t('settings.pollingDynamic')}</option>
          <option value="2000">{t('settings.polling2s')}</option>
          <option value="5000">{t('settings.polling5s')}</option>
          <option value="10000">{t('settings.polling10s')}</option>
          <option value="15000">{t('settings.polling15s')}</option>
          <option value="30000">{t('settings.polling30s')}</option>
          <option value="60000">{t('settings.polling60s')}</option>
        </select>
      </div>
    </div>

    <label class="toggle-row">
      <span>{t('settings.enterToSend')}</span>
      <input
        type="checkbox"
        checked={settingsStore.value.enterToSend}
        onchange={(e) => settingsStore.update({ enterToSend: (e.target as HTMLInputElement).checked })}
      />
    </label>
    <label class="toggle-row">
      <span>{t('settings.richText')}</span>
      <input
        type="checkbox"
        checked={settingsStore.value.richText}
        onchange={(e) => settingsStore.update({ richText: (e.target as HTMLInputElement).checked })}
      />
    </label>
    <label class="toggle-row">
      <span>{t('settings.autoScroll')}</span>
      <input
        type="checkbox"
        checked={settingsStore.value.autoScroll}
        onchange={(e) => settingsStore.update({ autoScroll: (e.target as HTMLInputElement).checked })}
      />
    </label>
    <label class="toggle-row">
      <span>{t('settings.sound')}</span>
      <input
        type="checkbox"
        checked={settingsStore.value.sound}
        onchange={(e) => settingsStore.update({ sound: (e.target as HTMLInputElement).checked })}
      />
    </label>
    <label class="toggle-row">
      <span>{t('settings.vibrate')}</span>
      <input
        type="checkbox"
        checked={settingsStore.value.vibrate}
        onchange={(e) => settingsStore.update({ vibrate: (e.target as HTMLInputElement).checked })}
      />
    </label>
    <div class="field">
      <label for="s-notify-mode" class="notify-label">
        {t('settings.notifications')}
        <small class="perm-pill" class:ok={notifyPerm === 'granted'} class:bad={notifyPerm === 'denied'}>
          {notifyPermLabel}
        </small>
      </label>
      <select
        id="s-notify-mode"
        value={settingsStore.value.notifications}
        onchange={(e) => {
          const el = e.target as HTMLSelectElement;
          void updateNotifyMode(el.value as 'off' | 'site' | 'name' | 'full', el);
        }}
      >
        <option value="off">{t('settings.notifOff')}</option>
        <option value="site">{t('settings.notifSite')}</option>
        <option value="name">{t('settings.notifName')}</option>
        <option value="full">{t('settings.notifFull')}</option>
      </select>
    </div>
  </div>

  <div class="section">
    <h3>{t('settings.liveStatus')}</h3>
    <div class="status-grid">
      <div class="stat-card">
        <span class="stat-val" class:online={appStore.online} class:offline={!appStore.online}>
          {appStore.online ? t('settings.online') : t('settings.offline')}
        </span>
        <span class="stat-lbl">{t('settings.server')}</span>
      </div>
      <div class="stat-card">
        <span class="stat-val">{roomsStore.chatsCount + roomsStore.archivedCount}</span>
        <span class="stat-lbl">{t('settings.rooms')}</span>
      </div>
      <div class="stat-card">
        <span class="stat-val">{starredTotal}</span>
        <span class="stat-lbl">{t('settings.starred')}</span>
      </div>
      <div class="stat-card">
        <span class="stat-val" class:warn={failedCount > 0}>{failedCount}</span>
        <span class="stat-lbl">{t('settings.failed')}</span>
      </div>
    </div>
    <div class="btn-row">
      <button type="button" class="btn btn-ghost" disabled={syncing} onclick={() => void refreshNow()}>
        <Icon name="refresh" size={15} />
        <span>{t('settings.refreshNow')}</span>
      </button>
      <button type="button" class="btn btn-ghost" disabled={syncing || failedCount === 0} onclick={() => void retryFailed()}>
        <Icon name="refresh" size={15} />
        <span>{t('settings.retryFailed', { count: failedCount })}</span>
      </button>
    </div>
  </div>

  <div class="section">
    <button type="button" class="accordion-head" onclick={() => (showFormatting = !showFormatting)} aria-expanded={showFormatting}>
      <span>{t('settings.formattingHelp')}</span>
      <Icon name={showFormatting ? 'up' : 'down'} size={16} />
    </button>
    {#if showFormatting}
      <div class="info-box">
        <div><code>**bold**</code> → <strong>{t('settings.formatBold')}</strong></div>
        <div><code>*italic*</code> → <em>{t('settings.formatItalic')}</em></div>
        <div><code>`inline code`</code> → <code>{t('settings.formatInlineCode')}</code></div>
        <div><code>```block```</code> → {t('settings.formatBlock')}</div>
        <div><code>https://...</code> → {t('settings.formatLink')}</div>
      </div>
    {/if}

    <button type="button" class="accordion-head" style="margin-top:8px" onclick={() => (showShortcuts = !showShortcuts)} aria-expanded={showShortcuts}>
      <span>{t('settings.shortcuts')}</span>
      <Icon name={showShortcuts ? 'up' : 'down'} size={16} />
    </button>
    {#if showShortcuts}
      <div class="shortcut-grid">
        <div class="sc-row"><span class="keys"><kbd>Enter</kbd></span><span class="desc">{t('settings.scSend')}</span></div>
        <div class="sc-row"><span class="keys"><kbd>Shift</kbd> + <kbd>Enter</kbd></span><span class="desc">{t('settings.scNewLine')}</span></div>
        <div class="sc-row"><span class="keys"><kbd>Ctrl</kbd> + <kbd>↑</kbd> / <kbd>↓</kbd></span><span class="desc">{t('settings.scSelectReply')}</span></div>
        <div class="sc-row"><span class="keys"><kbd>Ctrl</kbd> + <kbd>F</kbd></span><span class="desc">{t('settings.scSearchInChat')}</span></div>
        <div class="sc-row"><span class="keys"><kbd>Enter</kbd> <small>{t('settings.scInSearch')}</small></span><span class="desc">{t('settings.scNextMatch')}</span></div>
        <div class="sc-row"><span class="keys"><kbd>Shift</kbd> + <kbd>Enter</kbd> <small>{t('settings.scInSearch')}</small></span><span class="desc">{t('settings.scPrevMatch')}</span></div>
        <div class="sc-row"><span class="keys"><kbd>Ctrl</kbd> + <kbd>M</kbd></span><span class="desc">{t('settings.scMarkRead')}</span></div>
        <div class="sc-row"><span class="keys"><kbd>Ctrl</kbd> + <kbd>,</kbd></span><span class="desc">{t('settings.scOpenSettings')}</span></div>
        <div class="sc-row"><span class="keys"><kbd>Ctrl</kbd> + <kbd>Shift</kbd> + <kbd>L</kbd></span><span class="desc">{t('settings.scLockNow')}</span></div>
        <div class="sc-row"><span class="keys"><kbd>Esc</kbd></span><span class="desc">{t('settings.scCancelClose')}</span></div>
        <div class="sc-row"><span class="keys"><kbd>←</kbd> / <kbd>→</kbd> <small>{t('settings.scOnResizer')}</small></span><span class="desc">{t('settings.scResizeSidebar')}</span></div>
      </div>
    {/if}
  </div>

  <div class="section">
    <h3>{t('settings.storageSecurity')}</h3>
    <p class="hint">{usedLabel}</p>
    <div class="storage-bar" aria-hidden="true">
      <div class="storage-fill" style="width: {usedPct}%"></div>
    </div>
    <label class="toggle-row">
      <span>
        {t('settings.keepCache')}
        <small class="hint" style="display:block; margin-top:2px">{t('settings.keepCacheHint')}</small>
      </span>
      <input
        type="checkbox"
        checked={settingsStore.value.cacheMessages}
        onchange={(e) => void toggleMessageCache((e.target as HTMLInputElement).checked)}
      />
    </label>
    <div class="field">
      <label for="s-autolock">{t('settings.autoLock')}</label>
      <select
        id="s-autolock"
        value={settingsStore.value.autoLockMinutes}
        onchange={(e) => settingsStore.update({ autoLockMinutes: Number((e.target as HTMLSelectElement).value) })}
      >
        <option value={0}>{t('common.off')}</option>
        <option value={1}>{t('settings.autoLockOne')}</option>
        <option value={2}>{t('settings.autoLockOther', { count: 2 })}</option>
        <option value={3}>{t('settings.autoLockOther', { count: 3 })}</option>
        <option value={4}>{t('settings.autoLockOther', { count: 4 })}</option>
        <option value={5}>{t('settings.autoLockOther', { count: 5 })}</option>
      </select>
    </div>
    <div class="field" style="margin-top:10px">
      <div class="label-split">
        <span class="label-text">{t('settings.fingerprint')}</span>
        <small class="perm-pill" class:ok={bioEnabled}>
          {!bioSupported && !bioEnabled ? t('settings.permUnsupported') : bioEnabled ? t('settings.enabled') : t('common.off')}
        </small>
      </div>
      <p class="hint" style="margin:4px 0 8px">
        {!bioSupported && !bioEnabled
          ? t('settings.fingerprintHintUnsupported')
          : t('settings.fingerprintHintSaved')}
      </p>
      <button
        type="button"
        class="btn {bioEnabled ? 'btn-ghost' : 'btn-primary'}"
        style="width:100%; display:inline-flex; align-items:center; justify-content:center; gap:6px"
        disabled={bioBusy}
        onclick={() => void toggleBiometric()}
      >
        <Icon name="fingerprint" size={16} />
        <span>{bioBusy ? t('settings.waiting') : bioEnabled ? t('settings.clearFingerprint') : t('settings.enableFingerprint')}</span>
      </button>
    </div>
    <div class="btn-row" style="margin-top:12px">
      <button class="btn btn-ghost" onclick={() => modalsStore.open('changePass')}>{t('profile.changePin')}</button>
      <button class="btn btn-ghost" onclick={resetPreferences}>{t('settings.resetPreferences')}</button>
    </div>
    <div class="btn-row" style="margin-top:8px; grid-template-columns: 1fr">
      <button class="btn btn-danger" onclick={() => modalsStore.open('danger')}>{t('settings.resetLocalData')}</button>
    </div>
  </div>

  <div class="section">
    <h3>{t('settings.about')}</h3>
    <p class="hint privacy-note">{t('settings.privacyNote')}</p>
    {#if sourceAvailable}
      <a
        class="btn btn-ghost source-download"
        href={SOURCE_ARCHIVE_URL}
        download="mastur-release.zip"
      >
        <Icon name="download" size={15} />
        <span>{t('settings.downloadSource')}</span>
      </a>
    {/if}
  </div>
</BottomSheet>

<style>
  .section {
    padding-bottom: 14px;
    margin-bottom: 14px;
    border-bottom: 1px solid var(--border);
  }
  .section:last-child { border-bottom: none; margin-bottom: 0; padding-bottom: 0; }
  h3 {
    margin: 0 0 10px;
    font-size: 0.8em;
    text-transform: uppercase;
    letter-spacing: 0.06em;
    color: var(--text-hint);
  }
  .label-text {
    font-size: 0.85em;
    font-weight: 500;
    color: var(--text-secondary);
  }
  .label-split {
    display: flex;
    align-items: center;
    justify-content: space-between;
  }
  .mini-link {
    font-size: 0.78em;
    color: var(--accent);
    font-weight: 600;
  }
  .accent-row {
    display: flex;
    flex-wrap: wrap;
    gap: 8px;
    padding: 4px 0;
  }
  .accent-dot {
    width: 24px;
    height: 24px;
    border-radius: 50%;
    border: 2px solid transparent;
    transition: transform var(--dur-fast);
  }
  .accent-dot.active {
    border-color: var(--text-main);
    transform: scale(1.12);
  }
  .row-2 {
    display: grid;
    grid-template-columns: 1fr 1fr;
    gap: 10px;
  }
  .toggle-row {
    display: flex;
    align-items: center;
    justify-content: space-between;
    padding: 8px 0;
    font-size: 0.94em;
    cursor: pointer;
  }
  .toggle-row input {
    width: 18px;
    height: 18px;
    accent-color: var(--accent);
  }
  .notify-label {
    display: flex;
    align-items: center;
    gap: 8px;
  }
  .perm-pill {
    font-size: 0.7em;
    font-weight: 700;
    padding: 1px 7px;
    border-radius: var(--radius-sm);
    background: var(--bg-surface-hover);
    color: var(--text-hint);
    text-transform: uppercase;
  }
  .perm-pill.ok {
    background: color-mix(in srgb, #22c55e 18%, transparent);
    color: #16a34a;
  }
  .perm-pill.bad {
    background: color-mix(in srgb, var(--danger) 16%, transparent);
    color: var(--danger);
  }
  .status-grid {
    display: grid;
    grid-template-columns: repeat(4, 1fr);
    gap: 8px;
    margin-bottom: 10px;
  }
  .stat-card {
    display: flex;
    flex-direction: column;
    align-items: center;
    padding: 8px 6px;
    border-radius: var(--radius-sm);
    background: var(--bg-surface);
    border: 1px solid var(--border);
  }
  .stat-val {
    font-weight: 700;
    font-size: 0.95em;
  }
  .stat-val.online { color: #16a34a; }
  .stat-val.offline { color: var(--danger); }
  .stat-val.warn { color: var(--warning); }
  .stat-lbl {
    font-size: 0.72em;
    color: var(--text-hint);
  }
  .accordion-head {
    display: flex;
    align-items: center;
    justify-content: space-between;
    width: 100%;
    padding: 8px 10px;
    border-radius: var(--radius-sm);
    background: var(--bg-surface);
    font-weight: 600;
    font-size: 0.88em;
    color: var(--text-main);
  }
  .accordion-head:hover {
    background: var(--bg-surface-hover);
  }
  .info-box,
  .shortcut-grid {
    margin-top: 8px;
    padding: 10px 12px;
    border-radius: var(--radius-sm);
    background: var(--bg-surface);
    border: 1px solid var(--border);
    display: flex;
    flex-direction: column;
    gap: 6px;
    font-size: 0.84em;
    color: var(--text-secondary);
  }
  .shortcut-grid .sc-row {
    display: flex;
    align-items: center;
    justify-content: space-between;
    gap: 12px;
  }
  .shortcut-grid .keys {
    display: inline-flex;
    align-items: center;
    gap: 4px;
    flex-shrink: 0;
    color: var(--text-hint);
  }
  .shortcut-grid .keys small {
    font-size: 0.78em;
    margin-inline-start: 2px;
  }
  .shortcut-grid .desc {
    text-align: end;
  }
  .shortcut-grid kbd {
    padding: 2px 6px;
    border-radius: 5px;
    background: var(--bg-sidebar);
    border: 1px solid var(--border);
    font-family: inherit;
    font-size: 0.8em;
    font-weight: 600;
    color: var(--text-main);
  }
  .storage-bar {
    height: 6px;
    border-radius: var(--radius-sm);
    background: var(--border);
    overflow: hidden;
  }
  .storage-fill {
    height: 100%;
    background: var(--accent);
    transition: width 300ms ease;
  }
  .hint {
    margin: 0 0 8px;
  }
  .btn-row {
    display: grid;
    grid-template-columns: 1fr 1fr;
    gap: 8px;
  }
  .btn-row button {
    display: inline-flex;
    align-items: center;
    justify-content: center;
    gap: 6px;
  }
  .source-download {
    width: 100%;
    text-decoration: none;
  }
</style>
