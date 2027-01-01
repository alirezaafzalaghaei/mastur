<script lang="ts">
  import { onDestroy } from 'svelte';
  import BottomSheet from './BottomSheet.svelte';
  import Icon from '../icons/Icon.svelte';
  import PasswordInput from '../ui/PasswordInput.svelte';
  import { ApiError } from '../../core/api';
  import { formatTtlLabel, formatTtlShort, getConfig } from '../../core/config';
  import { configStore } from '../../state/config.svelte';
  import {
    decodeQrFromFile,
    decodeQrFromImageData,
    parseRoomInvite,
  } from '../../core/qr';
  import { errorMessage } from '../../core/utils';
  import { isSecureContextAvailable } from '../../core/secureContext';
  import { appStore } from '../../state/app.svelte';
  import { roomsStore } from '../../state/rooms.svelte';
  import { toastsStore } from '../../state/toasts.svelte';
  import { getLocale, t } from '../../i18n/index.svelte';

  interface Props { onClose: () => void; }
  let { onClose }: Props = $props();

  const initialCfg = getConfig();
  const cfg = $derived(configStore.value);
  let mode = $state<'join' | 'create' | 'scan'>('join');
  let name = $state('');
  let password = $state('');
  let ttlOptions = $derived(cfg.ttlOptions.length > 0 ? cfg.ttlOptions : [cfg.ttlDefault]);
  const initialTtlOptions =
    initialCfg.ttlOptions.length > 0 ? initialCfg.ttlOptions : [initialCfg.ttlDefault];
  let ttlIndex = $state(Math.max(0, initialTtlOptions.indexOf(initialCfg.ttlDefault)));
  let ttlMinutes = $derived(ttlOptions[ttlIndex] ?? cfg.ttlDefault);
  $effect(() => {
    if (ttlIndex > ttlOptions.length - 1) {
      ttlIndex = Math.max(0, ttlOptions.indexOf(cfg.ttlDefault));
    }
  });
  let error = $state('');
  let busy = $state(false);
  let creatingDots = $state('.');
  let dotsTimer: ReturnType<typeof setInterval> | null = null;
  let createAbort: AbortController | null = null;

  function startCreatingDots() {
    stopCreatingDots();
    creatingDots = '.';
    dotsTimer = setInterval(() => {
      creatingDots = creatingDots.length >= 3 ? '.' : creatingDots + '.';
    }, 400);
  }

  function stopCreatingDots() {
    if (dotsTimer) {
      clearInterval(dotsTimer);
      dotsTimer = null;
    }
  }

  // QR scanner state
  let videoEl: HTMLVideoElement | undefined = $state();
  let decoded = $state('');
  let scanning = $state(false);
  let joining = $state(false);
  let stream: MediaStream | null = null;
  let scanRaf = 0;
  let scanCanvas: HTMLCanvasElement | null = null;
  let destroyed = false;

  $effect(() => {
    if (mode !== 'scan') {
      stopCamera();
    }
  });

  onDestroy(() => {
    destroyed = true;
    stopCamera();
    stopCreatingDots();
    createAbort?.abort();
  });

  function stopCamera() {
    if (scanRaf) {
      cancelAnimationFrame(scanRaf);
      scanRaf = 0;
    }
    if (stream) {
      stream.getTracks().forEach((t) => t.stop());
      stream = null;
    }
    if (videoEl) {
      videoEl.srcObject = null;
    }
    scanning = false;
  }

  async function startCamera() {
    error = '';
    decoded = '';
    if (!navigator.mediaDevices?.getUserMedia) {
      const message = isSecureContextAvailable()
        ? t('errors.cameraUnavailable')
        : t('errors.httpsRequired');
      error = message;
      toastsStore.show(message, 'warning');
      return;
    }
    try {
      const nextStream = await navigator.mediaDevices.getUserMedia({
        video: { facingMode: { ideal: 'environment' } },
        audio: false,
      });
      if (destroyed || mode !== 'scan') {
        nextStream.getTracks().forEach((t) => t.stop());
        return;
      }
      stream = nextStream;
      scanning = true;
      await new Promise((r) => requestAnimationFrame(r));
      if (!videoEl || destroyed || mode !== 'scan') {
        stopCamera();
        return;
      }
      videoEl.srcObject = stream;
      await videoEl.play();
      scanLoop();
    } catch (err) {
      stopCamera();
      const name = err instanceof Error ? err.name : '';
      if (name === 'NotAllowedError' || name === 'PermissionDeniedError') {
        error = t('errors.cameraPermissionDenied');
      } else if (name === 'NotFoundError' || name === 'DevicesNotFoundError') {
        error = t('errors.cameraNotFound');
      } else {
        error = errorMessage(err, t('errors.couldNotAccessCamera'));
      }
    }
  }

  function scanLoop() {
    if (!scanning || !videoEl) return;
    if (videoEl.readyState >= 2 && videoEl.videoWidth > 0) {
      if (!scanCanvas) scanCanvas = document.createElement('canvas');
      scanCanvas.width = videoEl.videoWidth;
      scanCanvas.height = videoEl.videoHeight;
      const ctx = scanCanvas.getContext('2d', { willReadFrequently: true });
      if (ctx) {
        ctx.drawImage(videoEl, 0, 0, scanCanvas.width, scanCanvas.height);
        const imgData = ctx.getImageData(0, 0, scanCanvas.width, scanCanvas.height);
        void decodeQrFromImageData(imgData).then((res) => {
          if (res && scanning) {
            stopCamera();
            void handleDecoded(res);
          }
        });
      }
    }
    if (scanning) {
      scanRaf = requestAnimationFrame(scanLoop);
    }
  }

  async function handleDecoded(raw: string) {
    decoded = raw;
    error = '';
    const invite = parseRoomInvite(raw);
    if (!invite) {
      toastsStore.show(t('qr.notInvite'), 'info');
      return;
    }
    joining = true;
    try {
      await roomsStore.joinRoom(invite.room, invite.password, 'join');
      appStore.setActiveRoom(invite.room);
      toastsStore.show(t('room.joinedToast', { room: invite.room }), 'success');
      onClose();
    } catch (err) {
      error = errorMessage(err, t('errors.couldNotJoinRoom', { room: invite.room }));
    } finally {
      joining = false;
    }
  }

  async function onFileChange(e: Event) {
    const input = e.target as HTMLInputElement;
    error = '';
    decoded = '';
    const file = input.files?.[0];
    if (!file) {
      input.value = '';
      return;
    }
    try {
      const res = await decodeQrFromFile(file);
      if (!res) {
        error = t('room.errorNoQr');
        return;
      }
      await handleDecoded(res);
    } catch {
      error = t('room.errorDecodeImage');
    } finally {
      input.value = '';
    }
  }

  async function handleSubmit(e: SubmitEvent) {
    e.preventDefault();
    error = '';
    const roomName = name.trim();
    if (!roomName) {
      error = t('room.errorNameRequired');
      return;
    }
    if (mode === 'create' && password.length < cfg.passwordMin) {
      error = t('room.errorPasswordMin', { count: cfg.passwordMin });
      return;
    }
    if (!password) {
      error = t('room.errorPasswordRequired');
      return;
    }
    if (mode === 'scan') return;
    busy = true;
    const isCreate = mode === 'create';
    if (isCreate) {
      createAbort = new AbortController();
      startCreatingDots();
    }
    try {
      await roomsStore.joinRoom(
        roomName,
        password,
        mode,
        ttlMinutes,
        isCreate ? createAbort?.signal : undefined
      );
      appStore.setActiveRoom(roomName);
      toastsStore.show(isCreate ? t('room.createdToast', { room: roomName }) : t('room.joinedPlainToast', { room: roomName }), 'success');
      onClose();
    } catch (err) {
      if (err instanceof DOMException && err.name === 'AbortError') return;
      if (err instanceof ApiError && err.code === 'ABORTED') return;
      error = errorMessage(err, t('errors.failedEnterRoom'));
    } finally {
      stopCreatingDots();
      createAbort = null;
      busy = false;
    }
  }
</script>

<BottomSheet title={mode === 'create' ? t('room.createRoom') : mode === 'scan' ? t('room.scanRoomQr') : t('room.joinRoom')} maxWidth="420px" {onClose}>
  <div class="tabs">
    <button class:active={mode === 'join'} onclick={() => { mode = 'join'; error = ''; }}>{t('room.join')}</button>
    <button
      class:active={mode === 'create'}
      disabled={!cfg.allowRoomCreation}
      title={!cfg.allowRoomCreation ? t('room.createDisabled') : ''}
      onclick={() => { mode = 'create'; error = ''; }}
    >{t('room.create')}</button>
    <button class:active={mode === 'scan'} onclick={() => { mode = 'scan'; error = ''; }}>{t('room.scan')}</button>
  </div>

  {#if mode === 'scan'}
    <div class="scan-area">
      {#if scanning}
        <div class="camera-wrap">
          <video bind:this={videoEl} playsinline muted></video>
          <div class="scan-frame" aria-hidden="true">
            <div class="scan-laser"></div>
          </div>
        </div>
        <button type="button" class="btn btn-secondary full-btn" onclick={stopCamera}>
          {t('room.stopCamera')}
        </button>
      {:else}
        <button type="button" class="btn btn-primary full-btn" onclick={() => void startCamera()}>
          <Icon name="qr" size={16} />
          <span>{t('room.startCamera')}</span>
        </button>
      {/if}

      <div class="divider"><span>{t('room.orChooseImage')}</span></div>

      <div class="field">
        <label for="qr-file" class="btn btn-secondary full-btn file-btn">
          <Icon name="paperclip" size={16} />
          <span>{t('room.chooseQrImage')}</span>
        </label>
        <input id="qr-file" type="file" accept="image/*" hidden onchange={onFileChange} />
      </div>

      {#if joining}
        <p class="hint">{t('room.joining')}</p>
      {/if}
      {#if decoded && !joining}
        <pre class="decoded">{decoded}</pre>
      {/if}
      {#if error}<p class="err">{error}</p>{/if}
    </div>
  {:else}
    <form onsubmit={handleSubmit}>
      <div class="field">
        <label for="rm-name">{t('room.nameLabel')}</label>
        <input
          id="rm-name"
          type="text"
          bind:value={name}
          maxlength={cfg.roomNameMax}
          placeholder={t('room.namePlaceholder')}
          dir="auto"
          data-autofocus
        />
      </div>
      <div class="field">
        <label for="rm-pass">{t('room.passwordLabel')}</label>
        <PasswordInput
          id="rm-pass"
          bind:value={password}
          maxlength={cfg.passwordMax}
          placeholder={mode === 'create' ? t('room.passwordMinPlaceholder', { count: cfg.passwordMin }) : t('room.passwordPlaceholder')}
        />
      </div>
      {#if mode === 'create'}
        <div class="field">
          <div class="ttl-header">
            <label for="rm-ttl">{t('room.lifespanLabel')}</label>
            <span class="ttl-value">{formatTtlLabel(ttlMinutes, getLocale())}</span>
          </div>
          <div class="ttl-slider-wrap">
            <input
              id="rm-ttl"
              class="ttl-range"
              type="range"
              min="0"
              max={Math.max(0, ttlOptions.length - 1)}
              step="1"
              bind:value={ttlIndex}
              aria-valuetext={formatTtlLabel(ttlMinutes, getLocale())}
            />
            <div class="ttl-stops" role="group" aria-label={t('room.lifespanStops')}>
              {#each ttlOptions as opt, idx}
                <button
                  type="button"
                  class="ttl-stop"
                  class:active={idx === ttlIndex}
                  class:passed={idx < ttlIndex}
                  onclick={() => (ttlIndex = idx)}
                  title={formatTtlLabel(opt, getLocale())}
                >
                  <span class="ttl-dot"></span>
                  <span class="ttl-stop-label">{opt === 0 ? t('ttl.forever') : formatTtlShort(opt, getLocale())}</span>
                </button>
              {/each}
            </div>
          </div>
        </div>
      {/if}
      {#if error}<p class="err">{error}</p>{/if}
      <button class="btn btn-primary full" type="submit" disabled={busy}>
        {busy ? (mode === 'create' ? t('room.creatingDots', { dots: creatingDots }) : t('room.connecting')) : mode === 'create' ? t('room.createOpen') : t('room.joinRoom')}
      </button>
    </form>
  {/if}
</BottomSheet>

<style>
  .tabs {
    display: grid;
    grid-template-columns: repeat(3, 1fr);
    gap: 6px;
    background: var(--bg-surface);
    padding: 4px;
    border-radius: var(--radius-md);
    margin-bottom: 16px;
  }
  .tabs button {
    padding: 8px;
    border-radius: var(--radius-sm);
    font-weight: 600;
    font-size: 0.9em;
    color: var(--text-secondary);
  }
  .tabs button.active {
    background: var(--bg-sidebar);
    color: var(--accent);
    box-shadow: var(--shadow-sm);
  }
  .tabs button:disabled { opacity: 0.45; cursor: not-allowed; }
  .full { width: 100%; margin-top: 4px; }
  .full-btn {
    width: 100%;
    display: inline-flex;
    align-items: center;
    justify-content: center;
    gap: 6px;
  }
  .scan-area {
    display: flex;
    flex-direction: column;
    gap: 12px;
  }
  .camera-wrap {
    position: relative;
    border-radius: var(--radius-md);
    overflow: hidden;
    background: #000;
    aspect-ratio: 4 / 3;
  }
  .camera-wrap video {
    width: 100%;
    height: 100%;
    object-fit: cover;
    display: block;
  }
  .scan-frame {
    position: absolute;
    inset: 14%;
    border: 2px solid rgba(255, 255, 255, 0.85);
    border-radius: var(--radius-md);
    box-shadow: 0 0 0 9999px rgba(0, 0, 0, 0.35);
    overflow: hidden;
    pointer-events: none;
  }
  .scan-laser {
    position: absolute;
    left: 0;
    right: 0;
    height: 2px;
    background: #22c55e;
    box-shadow: 0 0 10px #22c55e;
    animation: qr-laser 2s ease-in-out infinite;
  }
  @keyframes qr-laser {
    0%, 100% { top: 8%; }
    50% { top: 90%; }
  }
  .divider {
    display: flex;
    align-items: center;
    gap: 10px;
    color: var(--text-hint);
    font-size: 0.8em;
  }
  .divider::before,
  .divider::after {
    content: '';
    flex: 1;
    height: 1px;
    background: var(--border);
  }
  .decoded {
    background: var(--bg-surface);
    padding: 10px;
    border-radius: var(--radius-sm);
    font-size: 0.8em;
    overflow-x: auto;
    word-break: break-all;
    white-space: pre-wrap;
    margin: 0;
  }
  .hint {
    text-align: center;
  }
  .ttl-header {
    display: flex;
    align-items: center;
    justify-content: space-between;
    margin-bottom: 6px;
  }
  .ttl-header label { margin-bottom: 0; }
  .ttl-value {
    font-size: 0.85em;
    font-weight: 700;
    color: var(--accent);
  }
  .ttl-slider-wrap {
    position: relative;
    padding: 8px 4px 4px;
  }
  .ttl-range {
    position: absolute;
    left: 0;
    right: 0;
    top: 2px;
    width: 100%;
    height: 24px;
    opacity: 0;
    cursor: pointer;
    z-index: 2;
    margin: 0;
  }
  .ttl-stops {
    position: relative;
    display: flex;
    justify-content: space-between;
    align-items: flex-start;
    padding-top: 6px;
  }
  .ttl-stops::before {
    content: '';
    position: absolute;
    left: 8px;
    right: 8px;
    top: 12px;
    height: 3px;
    border-radius: 2px;
    background: var(--border);
  }
  .ttl-stop {
    position: relative;
    z-index: 3;
    display: flex;
    flex-direction: column;
    align-items: center;
    gap: 5px;
    padding: 0;
    background: transparent;
    border: none;
    cursor: pointer;
    min-width: 24px;
  }
  .ttl-dot {
    width: 14px;
    height: 14px;
    border-radius: 50%;
    background: var(--bg-sidebar);
    border: 2px solid var(--border);
    transition: transform 0.12s ease, border-color 0.12s ease, background 0.12s ease;
  }
  .ttl-stop.passed .ttl-dot {
    background: var(--accent);
    border-color: var(--accent);
  }
  .ttl-stop.active .ttl-dot {
    background: var(--accent);
    border-color: var(--accent);
    transform: scale(1.3);
    box-shadow: 0 0 0 4px var(--accent-soft, rgba(37, 99, 235, 0.2));
  }
  .ttl-stop-label {
    font-size: 0.7em;
    color: var(--text-hint);
    white-space: nowrap;
  }
  .ttl-stop.active .ttl-stop-label {
    color: var(--accent);
    font-weight: 700;
  }
</style>
