<script lang="ts">
  import { onDestroy } from 'svelte';
  import BottomSheet from './BottomSheet.svelte';
  import Icon from '../icons/Icon.svelte';
  import PasswordInput from '../ui/PasswordInput.svelte';
  import { hasBiometricCredential, isBiometricSupported, verifyBiometricAndGetPin } from '../../core/biometric';
  import { configStore } from '../../state/config.svelte';
  import { copyToClipboard, errorMessage, normalizeDigits, normalizeDisplayName } from '../../core/utils';
  import { isSecureContextAvailable } from '../../core/secureContext';
  import { appStore } from '../../state/app.svelte';
  import { clearSessionState, lockSession, unlockSession } from '../../state/session';
  import { modalsStore } from '../../state/modals.svelte';
  import { toastsStore } from '../../state/toasts.svelte';
  import { t } from '../../i18n/index.svelte';

  interface Props {
    mode?: 'auto' | 'edit';
    onClose?: () => void;
  }
  let { mode = 'auto', onClose }: Props = $props();

  const EMOJIS = ['🦊', '🐱', '🤖', '👻', '🐸', '🐼', '🐻', '🦁', '🐺', '🦄', '🦉', '🐙'];

  const DIAL_KEYS = [
    { d: '1', sub: '' },
    { d: '2', sub: 'ABC' },
    { d: '3', sub: 'DEF' },
    { d: '4', sub: 'GHI' },
    { d: '5', sub: 'JKL' },
    { d: '6', sub: 'MNO' },
    { d: '7', sub: 'PQRS' },
    { d: '8', sub: 'TUV' },
    { d: '9', sub: 'WXYZ' },
  ];

  const cfg = $derived(configStore.value);

  let name = $state(appStore.profile?.name ?? '');
  let emoji = $state(appStore.profile?.emoji ?? '🦊');
  let passphrase = $state('');
  let confirmPass = $state('');
  let error = $state('');
  let busy = $state(false);
  let nameWarning = $state(false);
  let showBackup = $state(false);
  let importText = $state('');
  let importError = $state('');
  let backupFileInput = $state<HTMLInputElement | null>(null);
  let holdTimer: ReturnType<typeof setTimeout> | null = null;
  let heldClear = false;

  onDestroy(() => {
    if (holdTimer) {
      clearTimeout(holdTimer);
      holdTimer = null;
    }
  });
  let bioReady = $state(hasBiometricCredential());
  let bioBusy = $state(false);
  const secureContext = isSecureContextAvailable();

  let isUnlock = $derived(mode === 'auto' && appStore.hasProfile && !appStore.unlocked);
  let isCreate = $derived(mode === 'auto' && !appStore.hasProfile);
  let isEdit = $derived(mode === 'edit' && appStore.unlocked);
  let pinsMatch = $derived(
    passphrase.length > 0 && confirmPass.length > 0 && passphrase === confirmPass
  );

  $effect(() => {
    if (isUnlock) {
      bioReady = hasBiometricCredential();
      void isBiometricSupported().then((ok) => {
        if (!ok) bioReady = false;
      });
    } else if (isCreate) {
      error = '';
      passphrase = '';
      confirmPass = '';
    }
  });

  async function handleBiometricUnlock() {
    if (busy || bioBusy) return;
    if (!bioReady) {
      if (!secureContext) toastsStore.show(t('errors.httpsRequired'), 'warning');
      return;
    }
    error = '';
    bioBusy = true;
    try {
      const pin = await verifyBiometricAndGetPin();
      if (!pin) {
        error = t('profile.errorFingerprintFailed');
        vibrateError();
        return;
      }
      const ok = await appStore.unlock(pin);
      if (!ok) {
        error = t('profile.errorSavedPinInvalid');
        vibrateError();
        return;
      }
      await unlockSession();
      toastsStore.show(t('profile.unlockedToast'), 'success');
      onClose?.();
    } finally {
      bioBusy = false;
    }
  }

  function vibrateError(): void {
    if (typeof navigator === 'undefined' || typeof navigator.vibrate !== 'function') return;
    try {
      navigator.vibrate([60, 50, 60]);
    } catch {
      // ignore unsupported vibration
    }
  }

  function handleUnlockKeydown(e: KeyboardEvent) {
    if (!isUnlock || showBackup || modalsStore.top) return;
    const target = e.target as HTMLElement | null;
    if (e.key === 'Enter') {
      if (target?.closest?.('button, a, input, textarea, select')) return;
      e.preventDefault();
      e.stopPropagation();
      if (!busy) {
        void handleSubmit(new SubmitEvent('submit'));
      }
      return;
    }
    if (target && (target.tagName === 'INPUT' || target.tagName === 'TEXTAREA')) return;
    const keyChars = Array.from(e.key);
    const digit = keyChars.length === 1 ? normalizeDigits(keyChars[0]) : '';
    if (digit.length === 1) {
      e.preventDefault();
      error = '';
      passphrase += digit;
    } else if (e.key === 'Backspace') {
      e.preventDefault();
      error = '';
      passphrase = passphrase.slice(0, -1);
    }
  }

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

  async function handleImportBackup() {
    importError = '';
    try {
      const res = await appStore.importProfileBackup(importText);
      if (!res.ok) {
        importError = res.error ?? t('profile.importFailed');
        if (mode === 'edit') toastsStore.show(importError, 'error');
        return;
      }
      clearSessionState();
      importText = '';
      showBackup = false;
      toastsStore.show(t('profile.backupImported'), 'success');
      onClose?.();
    } catch (err) {
      importError = errorMessage(err, t('profile.importFailed'));
      if (mode === 'edit') toastsStore.show(importError, 'error');
    }
  }

  async function handleImportFile(e: Event) {
    const input = e.target as HTMLInputElement;
    const file = input.files?.[0];
    if (!file) return;
    try {
      importText = await file.text();
      importError = '';
      await handleImportBackup();
    } catch {
      importError = t('profile.readBackupFailed');
    } finally {
      input.value = '';
    }
  }

  function pressDial(digit: string, e?: MouseEvent) {
    error = '';
    passphrase += digit;
    (e?.currentTarget as HTMLButtonElement | null)?.blur();
  }

  function startBackspace() {
    heldClear = false;
    holdTimer = setTimeout(() => {
      heldClear = true;
      passphrase = '';
      error = '';
    }, 550);
  }

  function endBackspace() {
    if (holdTimer) {
      clearTimeout(holdTimer);
      holdTimer = null;
    }
    if (!heldClear && passphrase.length > 0) {
      passphrase = passphrase.slice(0, -1);
      error = '';
    }
    heldClear = false;
  }

  async function saveProfileEdit(): Promise<void> {
    error = '';
    try {
      await appStore.updateProfile({ name: normalizeDisplayName(name), emoji });
    } catch (err) {
      error = errorMessage(err, t('profile.saveFailed'));
      return;
    }
    toastsStore.show(t('profile.profileUpdated'), 'success');
    onClose?.();
  }

  async function confirmNameChange(): Promise<void> {
    busy = true;
    try {
      nameWarning = false;
      await saveProfileEdit();
    } finally {
      busy = false;
    }
  }

  async function handleSubmit(e: SubmitEvent) {
    e.preventDefault();
    error = '';
    busy = true;
    try {
      if (isUnlock) {
        if (!passphrase) {
          error = t('profile.errorEnterPin');
          vibrateError();
          return;
        }
        const ok = await appStore.unlock(passphrase);
        if (!ok) {
          error = t('profile.errorIncorrectPin');
          vibrateError();
          passphrase = '';
          return;
        }
        await unlockSession();
        toastsStore.show(t('profile.unlockedToast'), 'success');
        onClose?.();
      } else if (isCreate) {
        if (!normalizeDisplayName(name)) {
          error = t('profile.errorNameRequired');
          return;
        }
        if (passphrase.length < 3) {
          error = t('profile.errorPinMin');
          return;
        }
        if (passphrase !== confirmPass) {
          error = t('profile.errorPinsMismatch');
          return;
        }
        try {
          await appStore.createProfile(name, emoji, passphrase);
          await unlockSession();
        } catch (err) {
          error = errorMessage(err, t('profile.createFailed'));
          return;
        }
        toastsStore.show(t('profile.profileCreated'), 'success');
        onClose?.();
      } else if (isEdit) {
        if (!normalizeDisplayName(name)) {
          error = t('profile.errorNameRequired');
          return;
        }
        if (normalizeDisplayName(name) !== (appStore.profile?.name ?? '')) {
          nameWarning = true;
          return;
        }
        await saveProfileEdit();
      }
    } catch (err) {
      error = errorMessage(err, t('profile.createFailed'));
    } finally {
      busy = false;
    }
  }
</script>

<svelte:window onkeydown={handleUnlockKeydown} />

{#if isUnlock}
  <div class="unlock-fullscreen">
    <form class="unlock-form" onsubmit={handleSubmit}>
      <div class="unlock-stage">
        <div class="unlock-hero">
          <div class="avatar-ring">
            <div class="unlock-avatar">{appStore.profile?.emoji ?? '🦊'}</div>
            <span class="lock-badge" aria-hidden="true"><Icon name="lock" size={20} /></span>
          </div>
          <div class="unlock-name" dir="auto">{appStore.profile?.name ?? t('common.user')}</div>
          <p class="unlock-sub">{t('profile.tapPin')}</p>
        </div>

        <div class="pin-display" class:has-error={Boolean(error)} aria-label={t('profile.digitsEntered', { count: passphrase.length })}>
          {#if passphrase.length === 0}
            <span class="pin-placeholder">○ ○ ○ ○</span>
          {:else}
            {#each Array.from({ length: Math.min(passphrase.length, 16) }) as _, idx (idx)}
              <span class="pin-dot"></span>
            {/each}
            {#if passphrase.length > 16}
              <span class="pin-more">+{passphrase.length - 16}</span>
            {/if}
          {/if}
        </div>
        {#if error}
          <p class="form-error unlock-error" role="alert">{error}</p>
        {/if}

        <div class="dial-pad" role="group" aria-label={t('profile.pinKeypad')}>
          {#each DIAL_KEYS as k}
            <button type="button" class="dial-btn" onclick={(e) => pressDial(k.d, e)}>
              <span class="dial-num">{k.d}</span>
              {#if k.sub}
                <span class="dial-sub">{k.sub}</span>
              {/if}
            </button>
          {/each}
          <button
            type="button"
            class="dial-btn dial-bio"
            aria-label={bioReady ? t('profile.unlockFingerprint') : t('profile.fingerprintUnavailable')}
            title={bioReady ? t('profile.unlockFingerprint') : t('profile.fingerprintNotEnabled')}
            disabled={busy || bioBusy || (!bioReady && secureContext)}
            onclick={() => void handleBiometricUnlock()}
          ><Icon name="fingerprint" size={22} /></button>
          <button type="button" class="dial-btn" onclick={(e) => pressDial('0', e)}>
            <span class="dial-num">0</span>
            <span class="dial-sub">+</span>
          </button>
          <button
            type="button"
            class="dial-btn dial-backspace"
            aria-label={t('profile.deleteDigit')}
            title={t('profile.backspaceHint')}
            onpointerdown={startBackspace}
            onpointerup={endBackspace}
            onpointerleave={() => { if (holdTimer) { clearTimeout(holdTimer); holdTimer = null; } }}
          ><Icon name="backspace" size={20} /></button>
        </div>
      </div>

      <button class="btn btn-primary full unlock-cta" type="submit" disabled={busy || passphrase.length === 0}>
        {busy ? t('profile.unlocking') : t('profile.unlock')}
      </button>

      <div class="sub-actions unlock-links">
        <button type="button" class="link-btn" onclick={() => (showBackup = !showBackup)}>
          {showBackup ? t('profile.hideImport') : t('profile.importBackup')}
        </button>
        <span class="dot-sep" aria-hidden="true">·</span>
        <button type="button" class="link-btn danger" onclick={() => modalsStore.open('danger')}>
          {t('profile.forgotPin')}
        </button>
      </div>
      {#if showBackup}
        <div class="backup-panel">
          <textarea
            class="backup-textarea"
            rows="3"
            bind:value={importText}
            placeholder={t('profile.backupPlaceholder')}
          ></textarea>
          {#if importError}<p class="form-error">{importError}</p>{/if}
          <p class="pass-hint">{t('profile.backupWeakPinNote')}</p>
          <div class="backup-row">
            <button type="button" class="btn btn-primary" disabled={!importText.trim()} onclick={handleImportBackup}>
              {t('profile.importBackupButton')}
            </button>
            <button type="button" class="btn btn-ghost" onclick={() => backupFileInput?.click()}>
              {t('profile.loadFile')}
            </button>
            <input
              bind:this={backupFileInput}
              type="file"
              accept=".mastur"
              hidden
              onchange={handleImportFile}
            />
          </div>
        </div>
      {/if}
    </form>
  </div>
{:else if isCreate}
  <div class="unlock-fullscreen register-fullscreen">
    <form class="unlock-form register-form" onsubmit={handleSubmit}>
      <div class="register-hero">
        <div class="avatar-ring">
          <div class="unlock-avatar">{emoji}</div>
        </div>
        <h1 class="register-title">{t('profile.createProfile')}</h1>
        <p class="unlock-sub">{t('profile.createSub')}</p>
      </div>

      {#if appStore.profileIncomplete}
        <p class="form-error" role="alert">{t('profile.incompleteData')}</p>
      {/if}

      <div class="emoji-grid-2x6" role="radiogroup" aria-label={t('profile.chooseAvatar')}>
        {#each EMOJIS as em}
          <button
            type="button"
            class="emoji-opt"
            class:selected={emoji === em}
            role="radio"
            aria-checked={emoji === em}
            data-autofocus={emoji === em ? '' : undefined}
            onclick={() => (emoji = em)}
          >{em}</button>
        {/each}
      </div>

      <div class="register-fields">
        <div class="field">
          <label for="prof-name">{t('profile.displayName')}</label>
          <input id="prof-name" type="text" bind:value={name} maxlength={cfg.nameMax} placeholder={t('profile.yourName')} />
        </div>

        <div class="field-row-2">
          <div class="field">
            <label for="prof-pass-new">{t('profile.pinLabel')}</label>
            <PasswordInput
              id="prof-pass-new"
              bind:value={passphrase}
              inputmode="numeric"
              pattern="[0-9]*"
              autocomplete="new-password"
              placeholder={t('profile.digitsOnly')}
              sanitize={normalizeDigits}
              match={pinsMatch}
            />
          </div>
          <div class="field">
            <label for="prof-pass2">{t('profile.confirmPin')}</label>
            <PasswordInput
              id="prof-pass2"
              bind:value={confirmPass}
              inputmode="numeric"
              pattern="[0-9]*"
              autocomplete="new-password"
              placeholder={t('profile.repeatPin')}
              sanitize={normalizeDigits}
              match={pinsMatch}
            />
          </div>
        </div>
      </div>

      <p class="pass-hint register-hint">
        {t('profile.pinHint')}
      </p>

      {#if error}
        <p class="form-error">{error}</p>
      {/if}

      <button class="btn btn-primary full unlock-cta" type="submit" disabled={busy}>
        {busy ? t('profile.creating') : t('profile.startChatting')}
      </button>

      <div class="unlock-footer-links">
        <button type="button" class="link-btn" onclick={() => (showBackup = !showBackup)}>
          {showBackup ? t('profile.hideImportBackup') : t('profile.haveBackup')}
        </button>
      </div>

      {#if showBackup}
        <div class="backup-panel">
          <textarea
            class="backup-textarea"
            rows="3"
            bind:value={importText}
            placeholder={t('profile.backupPlaceholder')}
          ></textarea>
          {#if importError}<p class="form-error">{importError}</p>{/if}
          <p class="pass-hint">{t('profile.backupWeakPinNote')}</p>
          <div class="backup-row">
            <button type="button" class="btn btn-primary" disabled={!importText.trim()} onclick={handleImportBackup}>
              {t('profile.importBackupButton')}
            </button>
            <button type="button" class="btn btn-ghost" onclick={() => backupFileInput?.click()}>
              {t('profile.loadFile')}
            </button>
            <input
              bind:this={backupFileInput}
              type="file"
              accept=".mastur"
              hidden
              onchange={handleImportFile}
            />
          </div>
        </div>
      {/if}
    </form>
  </div>
{:else}
<BottomSheet
  title={t('profile.editProfile')}
  closable={isEdit}
  {onClose}
>
  {#if isEdit && nameWarning}
    <div class="name-warning" role="alertdialog" aria-labelledby="name-warning-title">
      <h3 id="name-warning-title">{t('profile.changeNameTitle')}</h3>
      <p>{t('profile.changeNameBody')}</p>
      <div class="name-warning-actions">
        <button type="button" class="btn btn-ghost" onclick={() => (nameWarning = false)} disabled={busy}>{t('common.cancel')}</button>
        <button type="button" class="btn btn-primary" onclick={() => void confirmNameChange()} disabled={busy}>
          {busy ? t('profile.saving') : t('profile.changeName')}
        </button>
      </div>
    </div>
  {:else}
  <form onsubmit={handleSubmit}>

    {#if isEdit}
      <div class="emoji-grid-2x6" role="radiogroup" aria-label={t('profile.chooseAvatar')}>
        {#each EMOJIS as em}
          <button
            type="button"
            class="emoji-opt"
            class:selected={emoji === em}
            role="radio"
            aria-checked={emoji === em}
            data-autofocus={emoji === em ? '' : undefined}
            onclick={() => (emoji = em)}
          >{em}</button>
        {/each}
      </div>

      <div class="field">
        <label for="prof-name">{t('profile.displayName')}</label>
        <input id="prof-name" type="text" bind:value={name} maxlength={cfg.nameMax} placeholder={t('profile.yourName')} />
      </div>
    {/if}

    {#if error}
      <p class="form-error">{error}</p>
    {/if}

    <button class="btn btn-primary full" type="submit" disabled={busy}>
      {busy ? t('profile.saving') : t('profile.saveChanges')}
    </button>

    {#if isEdit}
      <div class="profile-actions">
        <button type="button" class="btn btn-secondary full" onclick={() => (showBackup = !showBackup)}>
          {showBackup ? t('profile.hideBackup') : t('profile.backupRestore')}
        </button>
        {#if showBackup}
          <div class="backup-panel">
            <div class="backup-row">
              <button type="button" class="btn btn-secondary" onclick={handleCopyBackup}>{t('profile.copyBackup')}</button>
              <button type="button" class="btn btn-secondary" onclick={handleDownloadBackup}>{t('profile.downloadFile')}</button>
            </div>
            <textarea
              class="backup-textarea"
              rows="3"
              bind:value={importText}
              placeholder={t('profile.restorePlaceholder')}
            ></textarea>
            {#if importError}<p class="form-error">{importError}</p>{/if}
            <p class="pass-hint">{t('profile.backupWeakPinNote')}</p>
            <div class="backup-row">
              <button type="button" class="btn btn-primary" disabled={!importText.trim()} onclick={handleImportBackup}>
                {t('profile.importBackupButton')}
              </button>
              <button type="button" class="btn btn-ghost" onclick={() => backupFileInput?.click()}>
                {t('profile.loadFile')}
              </button>
              <input
                bind:this={backupFileInput}
                type="file"
                accept=".mastur"
                hidden
                onchange={handleImportFile}
              />
            </div>
          </div>
        {/if}
        <button type="button" class="btn btn-secondary full" onclick={() => modalsStore.open('changePass')}>
          {t('profile.changePin')}
        </button>
        <button type="button" class="btn btn-secondary full" onclick={() => { lockSession(); onClose?.(); toastsStore.show(t('common.appLocked'), 'info'); }}>
          {t('profile.lockNow')}
        </button>
        <button type="button" class="btn btn-danger-outline full" onclick={() => modalsStore.open('danger')}>
          {t('profile.logoutClear')}
        </button>
      </div>
    {/if}

  </form>
  {/if}
</BottomSheet>
{/if}

<style>
  .unlock-fullscreen {
    position: fixed;
    inset: 0;
    z-index: 200;
    display: flex;
    align-items: center;
    justify-content: center;
    padding: 16px;
    background:
      radial-gradient(circle at 18% 12%, color-mix(in srgb, var(--accent) 22%, transparent), transparent 48%),
      radial-gradient(circle at 82% 88%, color-mix(in srgb, var(--accent) 16%, transparent), transparent 50%),
      var(--bg-app);
    overflow-y: auto;
  }
  .unlock-form {
    width: 100%;
    max-width: 360px;
    max-height: 100dvh;
    display: flex;
    flex-direction: column;
    align-items: stretch;
  }
  .unlock-stage {
    position: relative;
    padding: 20px 14px 12px;
    border-radius: var(--radius-lg);
    background: var(--bg-surface);
    border: 1px solid var(--border);
    margin-bottom: 14px;
  }
  .unlock-hero {
    display: flex;
    flex-direction: column;
    align-items: center;
    margin-bottom: 14px;
  }
  .avatar-ring {
    position: relative;
    padding: 3px;
    border-radius: 50%;
    border: 2px solid var(--accent);
    margin-bottom: 10px;
  }
  .unlock-avatar {
    width: 68px;
    height: 68px;
    border-radius: 50%;
    background: var(--bg-sidebar, var(--bg-surface));
    display: grid;
    place-items: center;
    font-size: 2.15rem;
    border: 2px solid var(--bg-sidebar, var(--bg-surface));
  }
  .lock-badge {
    position: absolute;
    inset-inline-end: -2px;
    bottom: -2px;
    width: 24px;
    height: 24px;
    border-radius: 50%;
    background: var(--bg-sidebar, var(--bg-surface));
    border: 1px solid var(--border);
    display: grid;
    place-items: center;
    font-size: 0.72rem;
  }
  .unlock-name {
    font-weight: 800;
    font-size: 1.12rem;
    letter-spacing: -0.01em;
  }
  .unlock-sub {
    margin: 3px 0 0;
    font-size: 0.82rem;
    color: var(--text-hint);
  }
  .pin-display {
    display: flex;
    align-items: center;
    justify-content: center;
    gap: 10px;
    min-height: 36px;
    max-width: 240px;
    margin: 0 auto 16px;
    padding: 6px 14px;
    border-radius: var(--radius-md);
    background: var(--bg-app);
    border: 1px solid var(--border);
    flex-wrap: wrap;
    transition: border-color var(--dur-fast);
  }
  .pin-display.has-error {
    border-color: var(--danger);
    animation: shake 280ms ease-in-out;
  }
  .pin-placeholder {
    color: var(--text-hint);
    letter-spacing: 0.12em;
    font-size: 0.92rem;
    opacity: 0.55;
  }
  .pin-dot {
    width: 10px;
    height: 10px;
    border-radius: 50%;
    background: var(--accent);
    animation: pop 150ms cubic-bezier(0.22, 1.4, 0.36, 1);
  }
  .pin-more {
    font-size: 0.78rem;
    color: var(--text-hint);
    font-weight: 700;
  }
  @keyframes pop {
    from { transform: scale(0.3); opacity: 0.3; }
    to { transform: scale(1); opacity: 1; }
  }
  @keyframes shake {
    0%, 100% { transform: translateX(0); }
    20% { transform: translateX(-6px); }
    40% { transform: translateX(6px); }
    60% { transform: translateX(-4px); }
    80% { transform: translateX(4px); }
  }
  .dial-pad {
    display: grid;
    grid-template-columns: repeat(3, 66px);
    justify-content: center;
    gap: 8px 12px;
    margin: 2px auto 6px;
  }
  .dial-btn {
    width: 66px;
    height: 56px;
    border-radius: var(--radius-md);
    background: var(--bg-app);
    border: 1px solid var(--border);
    color: var(--text-main);
    display: flex;
    flex-direction: column;
    align-items: center;
    justify-content: center;
    gap: 1px;
    transition: background 140ms, border-color 140ms;
    user-select: none;
    touch-action: manipulation;
    outline: none;
    -webkit-tap-highlight-color: transparent;
  }
  .dial-num {
    font-size: 1.32rem;
    font-weight: 700;
    line-height: 1.1;
  }
  .dial-sub {
    font-size: 0.58rem;
    font-weight: 700;
    letter-spacing: 0.1em;
    color: var(--text-hint);
    line-height: 1;
  }
  @media (hover: hover) and (pointer: fine) {
    .dial-btn:hover {
      background: var(--bg-surface-hover);
      border-color: var(--accent);
    }
    .dial-backspace:hover {
      background: var(--bg-surface-hover);
      border-color: var(--border);
    }
  }
  .dial-btn:active {
    background: var(--accent-soft);
    border-color: var(--accent);
  }
  .dial-backspace {
    font-size: 1.3rem;
    color: var(--text-secondary);
    background: transparent;
    border-color: transparent;
  }
  .dial-bio {
    color: var(--accent);
    background: transparent;
    border-color: transparent;
  }
  .dial-bio:active:not(:disabled) {
    background: var(--accent-soft);
    border-color: transparent;
  }
  .dial-bio:disabled {
    opacity: 0.35;
    cursor: not-allowed;
  }
  .unlock-cta {
    border-radius: var(--radius-md);
    height: 44px;
    font-size: 1rem;
    font-weight: 700;
    letter-spacing: 0.02em;
    background: var(--accent);
    transition: background 140ms, opacity 140ms;
  }
  .unlock-cta:hover:not(:disabled) {
    background: var(--accent-hover);
  }
  .unlock-cta:active:not(:disabled) {
    opacity: 0.9;
  }
  .unlock-cta:disabled {
    opacity: 0.45;
    cursor: not-allowed;
  }
  .emoji-opt {
    font-size: 1.4em;
    padding: 8px 0;
    border-radius: var(--radius-md);
    border: 2px solid transparent;
    background: var(--bg-surface);
  }
  .emoji-opt.selected {
    border-color: var(--accent);
    background: var(--accent-soft);
  }
  .pass-hint {
    margin: 0 0 10px;
    font-size: 0.8em;
    color: var(--text-hint);
    line-height: 1.4;
  }
  .full { width: 100%; margin-top: 6px; }
  .profile-actions {
    margin-top: 12px;
    padding-top: 12px;
    border-top: 1px solid var(--border);
    display: flex;
    flex-direction: column;
    gap: 4px;
  }
  .btn-danger-outline {
    background: transparent;
    border: 1px solid var(--danger);
    color: var(--danger);
    padding: 9px 14px;
    border-radius: var(--radius-md);
    font-weight: 600;
  }
  .btn-danger-outline:hover {
    background: color-mix(in srgb, var(--danger) 12%, transparent);
  }
  .form-error {
    text-align: center;
  }
  .unlock-error {
    margin: -8px 0 12px;
  }
  .sub-actions {
    margin-top: 12px;
    text-align: center;
  }
  .link-btn {
    font-size: 0.86em;
    color: var(--text-hint);
  }
  .link-btn.danger:hover { color: var(--danger); }
  .unlock-links {
    display: flex;
    align-items: center;
    justify-content: center;
    gap: 8px;
  }
  .dot-sep {
    color: var(--text-hint);
    opacity: 0.5;
  }
  .backup-panel {
    margin-top: 8px;
    padding: 10px;
    border-radius: var(--radius-md);
    border: 1px solid var(--border);
    background: var(--bg-surface);
    display: flex;
    flex-direction: column;
    gap: 8px;
  }
  .backup-row {
    display: flex;
    gap: 8px;
    flex-wrap: wrap;
  }
  .backup-row .btn {
    flex: 1;
    min-width: 110px;
    font-size: 0.85em;
    padding: 7px 10px;
  }
  .backup-textarea {
    width: 100%;
    resize: vertical;
    font-family: ui-monospace, SFMono-Regular, Menlo, Monaco, Consolas, monospace;
    font-size: 0.78em;
    padding: 8px;
    border-radius: var(--radius-sm, 6px);
    border: 1px solid var(--border);
    background: var(--bg-app);
    color: var(--text-main);
    box-sizing: border-box;
  }
  .register-form {
    max-width: 420px;
    width: 100%;
    gap: 16px;
  }
  .register-hero {
    display: flex;
    flex-direction: column;
    align-items: center;
    text-align: center;
    gap: 6px;
  }
  .register-title {
    margin: 6px 0 0;
    font-size: 1.45em;
    font-weight: 700;
    color: var(--text-main);
  }
  .emoji-grid-2x6 {
    display: grid;
    grid-template-columns: repeat(6, 1fr);
    gap: 8px;
    width: 100%;
    margin: 2px 0;
  }
  .emoji-grid-2x6 .emoji-opt {
    aspect-ratio: 1;
    width: 100%;
    height: auto;
    font-size: 1.45em;
    border-radius: var(--radius-md);
    display: grid;
    place-items: center;
    background: color-mix(in srgb, var(--text-main) 6%, transparent);
    border: 2px solid transparent;
    cursor: pointer;
    transition: border-color 0.12s ease, background 0.12s ease;
  }
  .emoji-grid-2x6 .emoji-opt:hover {
    transform: scale(1.06);
    background: color-mix(in srgb, var(--accent) 12%, transparent);
  }
  .emoji-grid-2x6 .emoji-opt.selected {
    border-color: var(--accent);
    background: color-mix(in srgb, var(--accent) 18%, transparent);
    transform: scale(1.05);
  }
  .register-fields {
    width: 100%;
    display: flex;
    flex-direction: column;
    gap: 12px;
  }
  .field-row-2 {
    display: grid;
    grid-template-columns: 1fr 1fr;
    gap: 10px;
  }
  .register-hint {
    text-align: center;
    margin: -4px 0 0;
  }
  .name-warning {
    display: flex;
    flex-direction: column;
    gap: 12px;
  }
  .name-warning h3 {
    margin: 0;
    font-size: 1.05em;
  }
  .name-warning p {
    margin: 0;
    color: var(--text-secondary);
    font-size: 0.9em;
    line-height: 1.5;
  }
  .name-warning-actions {
    display: grid;
    grid-template-columns: 1fr 1fr;
    gap: 8px;
  }
</style>
