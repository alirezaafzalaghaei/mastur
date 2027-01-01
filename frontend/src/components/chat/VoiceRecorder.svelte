<script lang="ts">
  import { onDestroy, onMount } from 'svelte';
  import { toastsStore } from '../../state/toasts.svelte';
  import Icon from '../icons/Icon.svelte';
  import { t } from '../../i18n/index.svelte';
  import { isSecureContextAvailable } from '../../core/secureContext';

  interface Props {
    maxSeconds?: number;
    onSend: (blob: Blob, mimeType: string, duration: number, waveform: number[]) => void;
    onCancel: () => void;
  }

  const WAVEFORM_BARS = 32;

  let { maxSeconds = 120, onSend, onCancel }: Props = $props();

  let elapsed = $state(0);
  let level = $state(0);
  let stopping = $state(false);

  let mediaRecorder: MediaRecorder | null = null;
  let stream: MediaStream | null = null;
  let audioCtx: AudioContext | null = null;
  let rafId = 0;
  let timerId: ReturnType<typeof setInterval> | null = null;
  let chunks: BlobPart[] = [];
  let samples: number[] = [];
  let chosenMime = 'audio/webm';
  let startedAt = 0;
  let cancelled = false;

  function downsampleWaveform(raw: number[], count: number): number[] {
    if (raw.length === 0) return [];
    const buckets: number[] = [];
    for (let i = 0; i < count; i++) {
      const start = Math.floor((i * raw.length) / count);
      const end = Math.max(start + 1, Math.floor(((i + 1) * raw.length) / count));
      let peak = 0;
      for (let j = start; j < end && j < raw.length; j++) {
        if (raw[j] > peak) peak = raw[j];
      }
      buckets.push(peak);
    }
    const maxPeak = Math.max(...buckets, 0.001);
    return buckets.map((v) => Math.max(12, Math.min(100, Math.round((v / maxPeak) * 100))));
  }

  function pickMimeType(): string {
    if (typeof MediaRecorder === 'undefined') return '';
    const candidates = [
      'audio/webm;codecs=opus',
      'audio/webm',
      'audio/mp4',
      'audio/ogg;codecs=opus',
    ];
    for (const c of candidates) {
      if (MediaRecorder.isTypeSupported?.(c)) return c;
    }
    return '';
  }

  function fmt(sec: number): string {
    const s = Math.max(0, Math.floor(sec));
    const m = Math.floor(s / 60);
    const rem = s % 60;
    return `${String(m).padStart(2, '0')}:${String(rem).padStart(2, '0')}`;
  }

  function cleanup() {
    if (rafId) {
      cancelAnimationFrame(rafId);
      rafId = 0;
    }
    if (timerId) {
      clearInterval(timerId);
      timerId = null;
    }
    if (audioCtx) {
      audioCtx.close().catch(() => {});
      audioCtx = null;
    }
    if (stream) {
      for (const track of stream.getTracks()) track.stop();
      stream = null;
    }
    mediaRecorder = null;
  }

  async function start() {
    if (!navigator.mediaDevices?.getUserMedia || typeof MediaRecorder === 'undefined') {
      toastsStore.show(
        isSecureContextAvailable() ? t('voice.unsupported') : t('errors.httpsRequired'),
        'error'
      );
      onCancel();
      return;
    }
    try {
      const nextStream = await navigator.mediaDevices.getUserMedia({ audio: true });
      if (cancelled) {
        nextStream.getTracks().forEach((track) => track.stop());
        return;
      }
      stream = nextStream;
    } catch (err) {
      const name = err instanceof Error ? err.name : '';
      if (name === 'NotAllowedError' || name === 'PermissionDeniedError') {
        toastsStore.show(t('voice.permissionDenied'), 'warning');
      } else {
        toastsStore.show(t('voice.micError'), 'error');
      }
      onCancel();
      return;
    }

    const supported = pickMimeType();
    chosenMime = supported ? supported.split(';')[0] : 'audio/webm';
    const opts: MediaRecorderOptions = { audioBitsPerSecond: 24000 };
    if (supported) opts.mimeType = supported;

    try {
      mediaRecorder = new MediaRecorder(stream, opts);
    } catch {
      mediaRecorder = new MediaRecorder(stream);
    }

    chunks = [];
    samples = [];
    startedAt = Date.now();
    mediaRecorder.ondataavailable = (ev) => {
      if (ev.data && ev.data.size > 0) chunks.push(ev.data);
    };
    mediaRecorder.onstop = () => {
      const duration = Math.max(0.5, (Date.now() - startedAt) / 1000);
      const waveform = downsampleWaveform(samples, WAVEFORM_BARS);
      const blob = new Blob(chunks, { type: chosenMime });
      cleanup();
      if (!cancelled && blob.size > 0) {
        onSend(blob, chosenMime, duration, waveform);
      } else {
        onCancel();
      }
    };

    // Live level meter via Web Audio AnalyserNode
    try {
      const Ctx = window.AudioContext || (window as unknown as { webkitAudioContext: typeof AudioContext }).webkitAudioContext;
      if (Ctx) {
        audioCtx = new Ctx();
        const source = audioCtx.createMediaStreamSource(stream);
        const analyser = audioCtx.createAnalyser();
        analyser.fftSize = 256;
        source.connect(analyser);
        const data = new Uint8Array(analyser.frequencyBinCount);
        const tick = () => {
          analyser.getByteFrequencyData(data);
          let sum = 0;
          for (let i = 0; i < data.length; i++) sum += data[i];
          level = Math.min(1, sum / (data.length * 90));
          samples.push(level);
          rafId = requestAnimationFrame(tick);
        };
        rafId = requestAnimationFrame(tick);
      }
    } catch {
      // Non-fatal: continue recording without level meter
    }

    mediaRecorder.start(250);
    timerId = setInterval(() => {
      elapsed = (Date.now() - startedAt) / 1000;
      if (elapsed >= maxSeconds && !stopping) {
        finish();
      }
    }, 200);
  }

  function finish() {
    if (stopping) return;
    stopping = true;
    if (mediaRecorder && mediaRecorder.state !== 'inactive') {
      mediaRecorder.stop();
    } else {
      cleanup();
      onCancel();
    }
  }

  function cancel() {
    cancelled = true;
    if (mediaRecorder && mediaRecorder.state !== 'inactive') {
      mediaRecorder.stop();
    } else {
      cleanup();
      onCancel();
    }
  }

  function onWindowKeydown(e: KeyboardEvent) {
    if (e.key !== 'Escape') return;
    e.preventDefault();
    e.stopPropagation();
    e.stopImmediatePropagation();
    cancel();
  }

  onMount(() => {
    window.addEventListener('keydown', onWindowKeydown, true);
  });

  $effect(() => {
    void start();
  });

  onDestroy(() => {
    window.removeEventListener('keydown', onWindowKeydown, true);
    cancelled = true;
    if (mediaRecorder) {
      mediaRecorder.ondataavailable = null;
      mediaRecorder.onstop = null;
      if (mediaRecorder.state !== 'inactive') {
        try { mediaRecorder.stop(); } catch { /* ignore */ }
      }
    }
    cleanup();
  });
</script>

<div class="voice-bar" role="region" aria-label={t('voice.recording')}>
  <button
    type="button"
    class="icon-btn cancel-btn"
    onclick={cancel}
    title={t('voice.cancelRecording')}
    aria-label={t('voice.cancelRecording')}
  >
    <Icon name="trash" size={20} />
  </button>

  <div class="rec-status">
    <span class="rec-dot" aria-hidden="true"></span>
    <span class="rec-time">{fmt(elapsed)} / {fmt(maxSeconds)}</span>
    <div class="level-track" aria-hidden="true">
      <div class="level-fill" style="width: {Math.round(Math.max(8, level * 100))}%"></div>
    </div>
  </div>

  <button
    type="button"
    class="icon-btn send-voice-btn"
    disabled={stopping}
    onclick={finish}
    title={t('voice.sendVoice')}
    aria-label={t('voice.sendVoice')}
  >
    <Icon name="send" size={20} />
  </button>
</div>

<style>
  .voice-bar {
    display: flex;
    align-items: center;
    gap: 10px;
    padding: 6px 10px;
    min-height: 48px;
    background: var(--bg-surface);
  }
  .rec-status {
    flex: 1;
    min-width: 0;
    display: flex;
    align-items: center;
    gap: 8px;
  }
  .rec-dot {
    width: 10px;
    height: 10px;
    border-radius: 50%;
    background: #ef4444;
    flex-shrink: 0;
    animation: rec-pulse 1s ease-in-out infinite;
  }
  @keyframes rec-pulse {
    0%, 100% { opacity: 1; transform: scale(1); }
    50% { opacity: 0.35; transform: scale(0.85); }
  }
  .rec-time {
    font-size: 0.88em;
    font-weight: 600;
    font-variant-numeric: tabular-nums;
    color: var(--text-main);
    flex-shrink: 0;
  }
  .level-track {
    flex: 1;
    min-width: 48px;
    height: 6px;
    border-radius: 3px;
    background: var(--border);
    overflow: hidden;
  }
  .level-fill {
    height: 100%;
    background: #ef4444;
    border-radius: 2px;
    transition: width 80ms linear;
  }
  .icon-btn {
    width: 38px;
    height: 38px;
    display: grid;
    place-items: center;
    border: none;
    background: transparent;
    padding: 0;
    flex-shrink: 0;
    cursor: pointer;
    transition: color var(--dur-fast), transform var(--dur-fast);
  }
  .icon-btn:active { transform: scale(0.9); }
  .cancel-btn { color: var(--danger, #ef4444); }
  .send-voice-btn { color: var(--accent, #2aabee); }
</style>
