<script lang="ts">
  import BottomSheet from './BottomSheet.svelte';
  import PasswordInput from '../ui/PasswordInput.svelte';
  import { normalizeDigits, errorMessage } from '../../core/utils';
  import { appStore } from '../../state/app.svelte';
  import { toastsStore } from '../../state/toasts.svelte';
  import { t } from '../../i18n/index.svelte';

  interface Props { onClose: () => void; }
  let { onClose }: Props = $props();

  let oldPass = $state('');
  let newPass = $state('');
  let confirmPass = $state('');
  let error = $state('');
  let busy = $state(false);
  let pinsMatch = $derived(
    newPass.length > 0 && confirmPass.length > 0 && newPass === confirmPass
  );

  async function handleSubmit(e: SubmitEvent) {
    e.preventDefault();
    error = '';
    if (!/^[0-9]{3,}$/.test(newPass)) {
      error = t('changePass.errorMin');
      return;
    }
    if (newPass !== confirmPass) {
      error = t('changePass.errorMismatch');
      return;
    }
    busy = true;
    try {
      const res = await appStore.changePassphrase(oldPass, newPass);
      if (!res.ok) {
        error =
          res.error === 'wrong'
            ? t('changePass.errorWrong')
            : res.error === 'rooms'
              ? t('changePass.errorRooms')
              : t('changePass.errorStorage');
        return;
      }
      toastsStore.show(t('changePass.updatedToast'), 'success');
      onClose();
    } catch (err) {
      error = errorMessage(err, t('changePass.errorStorage'));
    } finally {
      busy = false;
    }
  }
</script>

<BottomSheet title={t('changePass.title')} {onClose}>
  <form onsubmit={handleSubmit}>
    <div class="field">
      <label for="cp-old">{t('changePass.currentPin')}</label>
      <PasswordInput
        id="cp-old"
        bind:value={oldPass}
        inputmode="numeric"
        pattern="[0-9]*"
        sanitize={normalizeDigits}
        autocomplete="current-password"
        autofocus
      />
    </div>
    <div class="field">
      <label for="cp-new">{t('changePass.newPin')}</label>
      <PasswordInput
        id="cp-new"
        bind:value={newPass}
        inputmode="numeric"
        pattern="[0-9]*"
        sanitize={normalizeDigits}
        autocomplete="new-password"
        match={pinsMatch}
      />
    </div>
    <div class="field">
      <label for="cp-new2">{t('changePass.confirmNewPin')}</label>
      <PasswordInput
        id="cp-new2"
        bind:value={confirmPass}
        inputmode="numeric"
        pattern="[0-9]*"
        sanitize={normalizeDigits}
        autocomplete="new-password"
        match={pinsMatch}
      />
    </div>
    {#if error}<p class="form-error">{error}</p>{/if}
    <button class="btn btn-primary full" type="submit" disabled={busy}>
      {busy ? t('changePass.updating') : t('changePass.update')}
    </button>
  </form>
</BottomSheet>

<style>
  .full { width: 100%; }
</style>
