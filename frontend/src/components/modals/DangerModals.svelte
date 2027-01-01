<script lang="ts">
  import BottomSheet from './BottomSheet.svelte';
  import { copyToClipboard } from '../../core/utils';
  import { appStore } from '../../state/app.svelte';
  import { roomsStore } from '../../state/rooms.svelte';
  import { messagesStore } from '../../state/messages.svelte';
  import { toastsStore } from '../../state/toasts.svelte';
  import { t } from '../../i18n/index.svelte';

  interface Props {
    onClose: () => void;
    onResetDone?: () => void;
  }
  let { onClose, onResetDone }: Props = $props();

  let confirmText = $state('');
  let busy = $state(false);

  async function handleCopyBackup() {
    const b64 = appStore.exportProfileBackup();
    if (!b64) {
      toastsStore.show(t('profile.noBackup'), 'error');
      return;
    }
    if (await copyToClipboard(b64)) {
      toastsStore.show(t('profile.backupCopied'), 'success');
    } else {
      toastsStore.show(t('profile.backupCopyFailed'), 'error');
    }
  }

  function handleDownloadBackup() {
    if (appStore.downloadProfileBackup()) {
      toastsStore.show(t('profile.backupDownloaded'), 'success');
    } else {
      toastsStore.show(t('profile.noBackup'), 'error');
    }
  }

  async function handleReset() {
    busy = true;
    try {
      roomsStore.clear();
      messagesStore.clear();
      const res = await appStore.resetAll();
      if (!res.ok) {
        toastsStore.show(res.error ?? t('danger.clearFailed'), 'error', 5000);
        return;
      }
      toastsStore.show(t('danger.clearedToast'), 'info');
      onResetDone?.();
    } finally {
      busy = false;
    }
  }

  // Keep the global Escape shortcut from dismissing the sheet while erasing.
  $effect(() => {
    if (!busy || typeof window === 'undefined') return;
    const onKeydown = (e: KeyboardEvent) => {
      if (e.key !== 'Escape') return;
      e.preventDefault();
      e.stopPropagation();
      e.stopImmediatePropagation();
    };
    window.addEventListener('keydown', onKeydown, true);
    return () => window.removeEventListener('keydown', onKeydown, true);
  });
</script>

<BottomSheet title={t('danger.title')} closable={!busy} {onClose}>
  <p class="warn-text">
    {t('danger.warn')}
  </p>
  <div class="backup-strip">
    <span class="backup-label">{t('danger.saveBackup')}</span>
    <div class="backup-actions">
      <button type="button" class="btn btn-secondary" onclick={handleCopyBackup}>{t('danger.copyBackup')}</button>
      <button type="button" class="btn btn-secondary" onclick={handleDownloadBackup}>{t('danger.downloadFile')}</button>
    </div>
  </div>
  <div class="field">
    <label for="reset-confirm">{t('danger.typeResetBefore')} <strong>{t('danger.resetWord')}</strong> {t('danger.typeResetAfter')}</label>
    <input id="reset-confirm" type="text" bind:value={confirmText} placeholder="RESET" data-autofocus />
  </div>
  <div class="actions">
    <button class="btn btn-ghost" onclick={onClose} disabled={busy}>{t('common.cancel')}</button>
    <button class="btn btn-danger" disabled={busy || confirmText !== 'RESET'} onclick={handleReset}>
      {busy ? t('danger.erasing') : t('danger.erase')}
    </button>
  </div>
</BottomSheet>

<style>
  .warn-text {
    margin: 0 0 14px;
    color: var(--text-secondary);
    line-height: 1.5;
    font-size: 0.92em;
  }
  .backup-strip {
    margin: 0 0 14px;
    padding: 10px 12px;
    border-radius: var(--radius-md);
    border: 1px solid var(--border);
    background: var(--bg-surface);
    display: flex;
    flex-direction: column;
    gap: 8px;
  }
  .backup-label {
    font-size: 0.84em;
    color: var(--text-secondary);
  }
  .backup-actions {
    display: flex;
    gap: 8px;
  }
  .backup-actions .btn {
    flex: 1;
    font-size: 0.85em;
    padding: 7px 10px;
  }
  .actions {
    display: flex;
    justify-content: flex-end;
    gap: 8px;
  }
</style>
