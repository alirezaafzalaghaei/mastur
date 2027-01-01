<script lang="ts">
  import BottomSheet from './BottomSheet.svelte';
  import { appStore } from '../../state/app.svelte';
  import { roomsStore } from '../../state/rooms.svelte';
  import { toastsStore } from '../../state/toasts.svelte';
  import { t } from '../../i18n/index.svelte';

  interface Props {
    roomName?: string;
    onClose: () => void;
  }
  let { roomName, onClose }: Props = $props();

  let targetRoom = $derived(roomName ?? appStore.activeRoom ?? '');
  let busy = $state(false);

  async function confirmLeave() {
    if (!targetRoom) return;
    busy = true;
    try {
      const name = targetRoom;
      await roomsStore.leaveRoom(name);
      toastsStore.show(t('leave.leftToast', { room: name }), 'info');
      onClose();
    } catch {
      toastsStore.show(t('errors.storageWriteFailed'), 'error');
    } finally {
      busy = false;
    }
  }
</script>

<BottomSheet title={t('leave.title')} {onClose}>
  <p class="leave-note">
    {t('leave.noteBefore')} <strong dir="auto">{targetRoom}</strong> {t('leave.noteAfter')}
  </p>
  <div class="actions">
    <button type="button" class="btn btn-ghost" onclick={onClose} disabled={busy}>{t('common.cancel')}</button>
    <button type="button" class="btn btn-danger" onclick={() => void confirmLeave()} disabled={busy}>
      {busy ? t('leave.leaving') : t('leave.leaveRoom')}
    </button>
  </div>
</BottomSheet>

<style>
  .leave-note {
    margin: 0 0 18px;
    color: var(--text-secondary);
    line-height: 1.5;
    font-size: 0.94em;
  }
  .actions {
    display: flex;
    justify-content: flex-end;
    gap: 8px;
  }
</style>
