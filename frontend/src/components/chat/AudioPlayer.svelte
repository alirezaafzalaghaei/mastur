<script lang="ts">
  import { audioStore } from '../../state/audio.svelte';
  import { roomsStore } from '../../state/rooms.svelte';
  import { getRoomKey } from '../../core/crypto';
  import { fetchAndDecryptMediaUrl } from '../../core/media';
  import Icon from '../icons/Icon.svelte';
  import { t } from '../../i18n/index.svelte';
  import { isDocumentRtl } from '../../core/utils';

  interface Props {
    src: string;
    name?: string;
    isOwn?: boolean;
    roomName?: string;
    voice?: boolean;
    mimeType?: string;
    durationHint?: number;
    waveform?: number[];
  }

  let {
    src,
    name = '',
    isOwn = false,
    roomName = '',
    voice = false,
    mimeType = 'audio/webm',
    durationHint = 0,
    waveform,
  }: Props = $props();

  let decryptedUrl = $state<string | null>(null);
  let decrypting = $state(false);
  let decryptError = $state(false);

  let effectiveSrc = $derived(voice ? (decryptedUrl ?? '') : src);
  let isCurrent = $derived(Boolean(effectiveSrc) && audioStore.src === effectiveSrc);
  let playing = $derived(isCurrent && audioStore.playing);
  let loading = $derived(decrypting || (isCurrent && audioStore.loading));
  let error = $derived(decryptError || (isCurrent && audioStore.error));
  let currentTime = $derived(isCurrent ? audioStore.currentTime : 0);
  let duration = $derived(isCurrent && audioStore.duration > 0 ? audioStore.duration : (durationHint || 0));
  let speed = $derived(audioStore.speed);

  // Use saved waveform for recorded voice notes; linked audio has no samples,
  // so render a deterministic placeholder waveform.
  let bars = $derived.by(() => {
    if (Array.isArray(waveform) && waveform.length > 0) {
      return waveform.map((v) =>
        Number.isFinite(v) ? Math.max(12, Math.min(100, Math.round(v))) : 20
      );
    }
    const count = 32;
    let seed = 0;
    for (let i = 0; i < src.length; i++) {
      seed = (seed * 31 + src.charCodeAt(i)) >>> 0;
    }
    const out: number[] = [];
    for (let i = 0; i < count; i++) {
      seed = (seed * 1664525 + 1013904223) >>> 0;
      const v = (seed % 100) / 100;
      // Gentle envelope so ends are slightly shorter
      const env = 0.45 + 0.55 * Math.sin(((i + 0.5) / count) * Math.PI);
      out.push(Math.round((0.22 + v * 0.78 * env) * 100));
    }
    return out;
  });

  let displayName = $derived.by(() => {
    if (voice) return t('message.voiceMessage');
    if (name.trim()) return name.trim();
    try {
      const clean = src.split(/[?#]/)[0];
      const seg = clean.substring(clean.lastIndexOf('/') + 1);
      return decodeURIComponent(seg || t('audio.audio'));
    } catch {
      return t('audio.audio');
    }
  });

  let downloadName = $derived.by(() => {
    if (voice) {
      if (name.trim() && /\.(webm|m4a|ogg|mp3|wav)$/i.test(name.trim())) {
        return name.trim();
      }
      if (mimeType?.includes('mp4') || mimeType?.includes('m4a')) return 'voice.m4a';
      if (mimeType?.includes('ogg')) return 'voice.ogg';
      if (mimeType?.includes('mpeg') || mimeType?.includes('mp3')) return 'voice.mp3';
      return 'voice.webm';
    }
    return displayName;
  });

  let ext = $derived.by(() => {
    if (voice) return t('audio.voiceBadge');
    const clean = src.split(/[?#]/)[0];
    const dot = clean.lastIndexOf('.');
    const fromUrl = dot >= 0 ? clean.slice(dot + 1).toUpperCase().slice(0, 5) : '';
    if (fromUrl && fromUrl !== 'BIN') return fromUrl;
    if (mimeType) {
      if (mimeType.includes('mp4') || mimeType.includes('m4a')) return 'M4A';
      if (mimeType.includes('mpeg') || mimeType.includes('mp3')) return 'MP3';
      if (mimeType.includes('ogg')) return 'OGG';
      if (mimeType.includes('wav')) return 'WAV';
      if (mimeType.includes('webm')) return 'WEBM';
    }
    return t('audio.audioBadge');
  });

  let progress = $derived(duration > 0 ? Math.min(1, Math.max(0, currentTime / duration)) : 0);

  function fmt(sec: number): string {
    if (!Number.isFinite(sec) || sec < 0) return '0:00';
    const total = Math.floor(sec);
    const m = Math.floor(total / 60);
    const s = total % 60;
    return `${m}:${String(s).padStart(2, '0')}`;
  }

  async function ensureDecryptedUrl(): Promise<string | null> {
    if (!voice) return src;
    if (decryptedUrl) return decryptedUrl;
    if (decrypting) return null;
    const room = roomsStore.getByName(roomName);
    if (!room) {
      decryptError = true;
      return null;
    }
    decrypting = true;
    decryptError = false;
    try {
      const key = await getRoomKey(room.name, room.password);
      decryptedUrl = await fetchAndDecryptMediaUrl(room.name, src, key, mimeType || 'audio/webm');
      return decryptedUrl;
    } catch {
      decryptError = true;
      return null;
    } finally {
      decrypting = false;
    }
  }

  async function togglePlay(e: MouseEvent) {
    e.stopPropagation();
    const url = await ensureDecryptedUrl();
    if (!url) return;
    void audioStore.toggle(url, displayName, durationHint);
  }

  function cycleSpeed(e: MouseEvent) {
    e.stopPropagation();
    audioStore.cycleSpeed();
  }

  async function seekFromEvent(e: MouseEvent) {
    e.stopPropagation();
    const target = e.currentTarget as HTMLElement;
    const rect = target.getBoundingClientRect();
    if (rect.width <= 0) return;
    const offset = isDocumentRtl() ? rect.right - e.clientX : e.clientX - rect.left;
    const ratio = Math.min(1, Math.max(0, offset / rect.width));
    if (isCurrent && duration > 0) {
      audioStore.seek(ratio);
      return;
    }
    const url = await ensureDecryptedUrl();
    if (!url) return;
    void audioStore.playAt(url, ratio, displayName, durationHint);
  }

  function onWaveformKeydown(e: KeyboardEvent) {
    if (!isCurrent || !duration) return;
    if (e.key === 'ArrowLeft') {
      e.preventDefault();
      audioStore.seek((currentTime - 5) / duration);
    } else if (e.key === 'ArrowRight') {
      e.preventDefault();
      audioStore.seek((currentTime + 5) / duration);
    }
  }
</script>

<!-- svelte-ignore a11y_click_events_have_key_events -->
<!-- svelte-ignore a11y_no_static_element_interactions -->
<div class="audio-card" class:own={isOwn} onclick={(e) => e.stopPropagation()} ondblclick={(e) => e.stopPropagation()}>

  <button
    type="button"
    class="play-btn"
    class:loading
    onclick={togglePlay}
    aria-label={playing ? t('audio.pauseAudio') : t('audio.playAudio')}
    title={playing ? t('audio.pause') : t('audio.play')}
  >
    {#if loading}
      <span class="spinner"></span>
    {:else if playing}
      <Icon name="pause" size={18} />
    {:else}
      <Icon name="play" size={18} />
    {/if}
  </button>

  <div class="audio-body">
    <div class="audio-top">
      <span class="audio-title" title={displayName} dir="auto">{displayName}</span>
      <span class="ext-badge">{ext}</span>
    </div>

    <div
      class="waveform"
      role="slider"
      tabindex="0"
      aria-label={t('audio.progress')}
      aria-valuemin={0}
      aria-valuemax={Math.round(duration || 100)}
      aria-valuenow={Math.round(currentTime)}
      onclick={seekFromEvent}
      onkeydown={onWaveformKeydown}
    >
      {#each bars as height, idx}
        {@const barProgress = (idx + 0.5) / bars.length}
        <span
          class="bar"
          class:active={barProgress <= progress}
          style="height: {height}%"
        ></span>
      {/each}
    </div>

    <div class="audio-meta">
      <span class="time-text">
        {#if error}
          <span class="err-text">{t('audio.failedToLoad')}</span>
        {:else if duration > 0}
          {fmt(currentTime)} / {fmt(duration)}
        {:else}
          {fmt(currentTime)}
        {/if}
      </span>

      <div class="audio-actions">
        <button
          type="button"
          class="speed-btn"
          onclick={cycleSpeed}
          title={t('audio.playbackSpeed')}
        >{speed}x</button>
        {#if !voice || decryptedUrl}
          <a
            class="dl-btn"
            href={effectiveSrc || src}
            target="_blank"
            rel="noopener noreferrer"
            download={downloadName}
            title={t('audio.openDownload')}
            aria-label={t('audio.download')}
            onclick={(e) => e.stopPropagation()}
          >
            <Icon name="download" size={14} />
          </a>
        {/if}
      </div>
    </div>
  </div>
</div>

<style>
  .audio-card {
    display: flex;
    align-items: center;
    gap: 11px;
    width: min(320px, 68vw);
    padding: 9px 11px;
    border-radius: var(--radius-md);
    background: color-mix(in srgb, var(--bg-sidebar) 55%, rgba(0, 0, 0, 0.06));
    border: 1px solid color-mix(in srgb, currentColor 14%, transparent);
    margin: 2px 0 4px;
    direction: ltr;
  }
  .audio-card.own {
    background: rgba(0, 0, 0, 0.16);
    border-color: rgba(255, 255, 255, 0.18);
  }
  .play-btn {
    flex-shrink: 0;
    width: 38px;
    height: 38px;
    border-radius: var(--radius-sm);
    display: inline-flex;
    align-items: center;
    justify-content: center;
    background: var(--accent);
    color: #fff;
    transition: opacity var(--dur-fast);
  }
  .audio-card.own .play-btn {
    background: rgba(255, 255, 255, 0.94);
    color: var(--accent);
  }
  .play-btn:hover {
    opacity: 0.9;
  }
  .play-btn:active {
    opacity: 0.8;
  }
  .spinner {
    width: 16px;
    height: 16px;
    border-radius: 50%;
    border: 2px solid currentColor;
    border-top-color: transparent;
    animation: audio-spin 0.7s linear infinite;
  }
  @keyframes audio-spin {
    to { transform: rotate(360deg); }
  }
  .audio-body {
    flex: 1;
    min-width: 0;
    display: flex;
    flex-direction: column;
    gap: 5px;
  }
  .audio-top {
    display: flex;
    align-items: center;
    justify-content: space-between;
    gap: 6px;
  }
  .audio-title {
    font-size: 0.84em;
    font-weight: 600;
    white-space: nowrap;
    overflow: hidden;
    text-overflow: ellipsis;
  }
  .ext-badge {
    flex-shrink: 0;
    font-size: 0.64em;
    font-weight: 700;
    letter-spacing: 0.04em;
    padding: 1px 5px;
    border-radius: var(--radius-sm);
    background: color-mix(in srgb, currentColor 14%, transparent);
    opacity: 0.85;
  }
  .waveform {
    display: flex;
    align-items: center;
    gap: 2px;
    height: 24px;
    cursor: pointer;
    padding: 2px 0;
  }
  .bar {
    flex: 1;
    min-width: 2px;
    border-radius: 1px;
    background: currentColor;
    opacity: 0.28;
    transition: opacity 120ms ease, background 120ms ease, transform 120ms ease;
  }
  .bar.active {
    opacity: 0.96;
    background: var(--accent);
  }
  .audio-card.own .bar.active {
    background: #fff;
  }
  .waveform:hover .bar {
    opacity: 0.45;
  }
  .waveform:hover .bar.active {
    opacity: 1;
  }
  .audio-meta {
    display: flex;
    align-items: center;
    justify-content: space-between;
    gap: 6px;
    font-size: 0.72em;
    opacity: 0.82;
  }
  .time-text {
    font-variant-numeric: tabular-nums;
  }
  .err-text {
    color: var(--danger);
    font-weight: 600;
  }
  .audio-actions {
    display: inline-flex;
    align-items: center;
    gap: 4px;
  }
  .speed-btn {
    font-size: 0.9em;
    font-weight: 700;
    padding: 1px 5px;
    border-radius: var(--radius-sm);
    background: color-mix(in srgb, currentColor 12%, transparent);
    transition: background var(--dur-fast);
  }
  .speed-btn:hover {
    background: color-mix(in srgb, currentColor 22%, transparent);
  }
  .dl-btn {
    display: inline-flex;
    align-items: center;
    justify-content: center;
    padding: 2px;
    border-radius: var(--radius-sm);
    color: inherit;
    text-decoration: none;
    opacity: 0.85;
    transition: opacity var(--dur-fast), background var(--dur-fast);
  }
  .dl-btn:hover {
    opacity: 1;
    background: color-mix(in srgb, currentColor 14%, transparent);
  }
</style>
