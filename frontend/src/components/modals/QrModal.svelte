<script lang="ts">
  import BottomSheet from './BottomSheet.svelte';
  import Icon from '../icons/Icon.svelte';
  import { encodeRoomInvite, renderQrToCanvas } from '../../core/qr';
  import { sanitizeFilenameComponent } from '../../core/backup';
  import { copyToClipboard, errorMessage } from '../../core/utils';
  import { appStore } from '../../state/app.svelte';
  import { roomsStore } from '../../state/rooms.svelte';
  import { toastsStore } from '../../state/toasts.svelte';
  import { t } from '../../i18n/index.svelte';

  interface Props { onClose: () => void; }
  let { onClose }: Props = $props();

  let canvas: HTMLCanvasElement | undefined = $state();
  let error = $state('');

  let activeRoom = $derived(appStore.activeRoom ? roomsStore.getByName(appStore.activeRoom) : undefined);
  let exportPayload = $derived(
    activeRoom ? encodeRoomInvite(activeRoom.name, activeRoom.password) : ''
  );

  $effect(() => {
    if (canvas && exportPayload) {
      error = '';
      void renderQrToCanvas(canvas, exportPayload, 320).catch((err) => {
        error = errorMessage(err, t('errors.failedRenderQr'));
      });
    }
  });

  function saveQrImage() {
    if (!canvas || !activeRoom) return;
    const link = document.createElement('a');
    const safeName = sanitizeFilenameComponent(activeRoom.name) || 'room';
    link.download = `mastur-${safeName}.png`;
    link.href = canvas.toDataURL('image/png');
    document.body.appendChild(link);
    link.click();
    link.remove();
    toastsStore.show(t('qr.savedToast'), 'success', 1500);
  }

  async function copyPayload() {
    if (!activeRoom) return;
    const text = `${t('qr.clipboardRoom', { room: activeRoom.name })}\n${t('qr.clipboardPassword', { password: activeRoom.password })}`;
    if (await copyToClipboard(text)) {
      toastsStore.show(t('qr.copiedToast'), 'success', 1500);
    } else {
      toastsStore.show(t('qr.copyFailed'), 'error', 2000);
    }
  }
</script>

<BottomSheet title={t('qr.title')} maxWidth="420px" {onClose}>
  {#if activeRoom}
    <div class="qr-box">
      <canvas bind:this={canvas}></canvas>
    </div>
    <div class="qr-actions">
      <button type="button" class="btn btn-primary" onclick={saveQrImage}>
        <Icon name="down" size={16} />
        <span>{t('qr.savePng')}</span>
      </button>
      <button type="button" class="btn btn-secondary" onclick={copyPayload}>
        <Icon name="copy" size={16} />
        <span>{t('qr.copyText')}</span>
      </button>
    </div>
  {:else}
    <p class="hint">{t('qr.hint')}</p>
  {/if}

  {#if error}<p class="err">{error}</p>{/if}
</BottomSheet>

<style>
  .qr-box {
    display: flex;
    justify-content: center;
    padding: 12px;
    background: #ffffff;
    border-radius: var(--radius-md);
    margin-bottom: 12px;
    border: 1px solid var(--border);
  }
  .qr-box canvas {
    display: block;
    width: min(300px, 100%) !important;
    height: auto !important;
    image-rendering: pixelated;
  }
  .qr-actions {
    display: grid;
    grid-template-columns: 1fr 1fr;
    gap: 8px;
    margin-bottom: 12px;
  }
  .qr-actions button {
    display: inline-flex;
    align-items: center;
    justify-content: center;
    gap: 6px;
  }
  .hint {
    text-align: center;
  }
  .err { margin: 8px 0 0; }
</style>
