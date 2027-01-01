<script lang="ts">
  import Icon from '../icons/Icon.svelte';
  import { appStore } from '../../state/app.svelte';
  import { messagesStore } from '../../state/messages.svelte';
  import { roomsStore } from '../../state/rooms.svelte';
  import { getRoomKey } from '../../core/crypto';
  import { fetchAndDecryptMediaUrl } from '../../core/media';
  import { formatDateHeader, formatTime } from '../../core/dateFormat';
  import { settingsStore } from '../../state/settings.svelte';
  import { getLocale, t } from '../../i18n/index.svelte';
  import { isDocumentRtl } from '../../core/utils';

  interface Props {
    src: string;
    rawSrc?: string;
    caption?: string;
    onClose: () => void;
  }
  let { src, rawSrc = '', caption = '', onClose }: Props = $props();

  let scale = $state(1);
  let rotation = $state(0);
  let panX = $state(0);
  let panY = $state(0);
  let dragging = $state(false);
  let dragStartX = 0;
  let dragStartY = 0;

  let gallery = $derived.by(() => {
    const fallback = {
      src: rawSrc || src,
      caption,
      sender: '',
      ts: 0,
      mimeType: 'image/webp',
      uploaded: Boolean(rawSrc),
    };
    if (!rawSrc) return [{ ...fallback, src }];
    const r = appStore.activeRoom;
    if (!r) return [fallback];
    const imgs = messagesStore
      .getForRoom(r)
      .filter((m) => m.payload.type === 'image' && Boolean(m.payload.fileUrl))
      .map((m) => ({
        src: m.payload.fileUrl!,
        caption: m.payload.caption ?? '',
        sender: m.sender,
        ts: m.ts,
        mimeType: m.payload.mimeType || 'image/webp',
        uploaded: true,
      }));
    if (imgs.length === 0) return [fallback];
    return imgs;
  });

  let idx = $state(0);

  $effect(() => {
    const key = rawSrc || src;
    const found = gallery.findIndex((g) => g.src === key);
    idx = found >= 0 ? found : 0;
  });

  let current = $derived(
    gallery[Math.min(idx, Math.max(0, gallery.length - 1))] ?? {
      src,
      caption,
      sender: '',
      ts: 0,
      mimeType: 'image/webp',
      uploaded: false,
    }
  );
  let resolvedSrc = $state('');

  $effect(() => {
    const item = current;
    if (!item.uploaded) {
      resolvedSrc = item.src;
      return;
    }
    if (rawSrc && item.src === rawSrc && src.startsWith('blob:')) {
      resolvedSrc = src;
      return;
    }
    let cancelled = false;
    const r = appStore.activeRoom;
    const room = r ? roomsStore.getByName(r) : undefined;
    if (!room) {
      resolvedSrc = '';
      return;
    }
    getRoomKey(room.name, room.password)
      .then((key) => fetchAndDecryptMediaUrl(room.name, item.src, key, item.mimeType))
      .then((url) => {
        if (!cancelled) resolvedSrc = url;
      })
      .catch(() => {
        if (!cancelled) resolvedSrc = '';
      });
    return () => {
      cancelled = true;
    };
  });
  let hasPrev = $derived(gallery.length > 1 && idx > 0);
  let hasNext = $derived(gallery.length > 1 && idx < gallery.length - 1);

  function resetView() {
    scale = 1;
    rotation = 0;
    panX = 0;
    panY = 0;
  }

  function prev() {
    if (!hasPrev) return;
    idx -= 1;
    resetView();
  }

  function next() {
    if (!hasNext) return;
    idx += 1;
    resetView();
  }

  function zoomBy(delta: number) {
    const nextScale = Math.min(4, Math.max(0.5, Number((scale + delta).toFixed(2))));
    scale = nextScale;
    if (nextScale <= 1) {
      panX = 0;
      panY = 0;
    }
  }

  function toggleZoom() {
    if (scale > 1) resetView();
    else scale = 2;
  }

  function rotateRight() {
    rotation = (rotation + 90) % 360;
  }

  function downloadCurrent() {
    if (!resolvedSrc) return;
    const link = document.createElement('a');
    link.href = resolvedSrc;
    link.download = `mastur-image-${idx + 1}.jpg`;
    link.target = '_blank';
    link.rel = 'noopener';
    document.body.appendChild(link);
    link.click();
    link.remove();
  }

  function onWheel(e: WheelEvent) {
    e.preventDefault();
    zoomBy(e.deltaY < 0 ? 0.25 : -0.25);
  }

  function onPointerDown(e: PointerEvent) {
    if (scale <= 1) return;
    dragging = true;
    dragStartX = e.clientX - panX;
    dragStartY = e.clientY - panY;
    (e.currentTarget as HTMLElement).setPointerCapture(e.pointerId);
  }

  function onPointerMove(e: PointerEvent) {
    if (!dragging) return;
    panX = e.clientX - dragStartX;
    panY = e.clientY - dragStartY;
  }

  function onPointerUp(e: PointerEvent) {
    if (!dragging) return;
    dragging = false;
    try {
      (e.currentTarget as HTMLElement).releasePointerCapture(e.pointerId);
    } catch {
      // ignore
    }
  }

  function onKeydown(e: KeyboardEvent) {
    if (e.key === 'Escape') {
      e.preventDefault();
      e.stopPropagation();
      e.stopImmediatePropagation();
      onClose();
    } else if (e.key === 'ArrowLeft') {
      e.preventDefault();
      if (isDocumentRtl()) next(); else prev();
    } else if (e.key === 'ArrowRight') {
      e.preventDefault();
      if (isDocumentRtl()) prev(); else next();
    } else if (e.key === '+' || e.key === '=') {
      e.preventDefault();
      zoomBy(0.25);
    } else if (e.key === '-') {
      e.preventDefault();
      zoomBy(-0.25);
    } else if (e.key === '0') {
      e.preventDefault();
      resetView();
    } else if ((e.key ?? '').toLowerCase() === 'r') {
      e.preventDefault();
      rotateRight();
    }
  }
</script>

<svelte:window onkeydown={onKeydown} />

<!-- svelte-ignore a11y_click_events_have_key_events -->
<!-- svelte-ignore a11y_no_static_element_interactions -->
<div class="lb" onclick={(e) => e.target === e.currentTarget && onClose()} onwheel={onWheel}>
  <div class="lb-topbar">
    <div class="lb-info">
      {#if gallery.length > 1}
        <span class="lb-counter">{idx + 1} / {gallery.length}</span>
      {/if}
      {#if current.sender}
        <span class="lb-meta">
          {current.sender}{current.ts ? ` · ${formatDateHeader(current.ts, getLocale())} ${formatTime(current.ts, settingsStore.value.timeFormat, getLocale())}` : ''}
        </span>
      {/if}
    </div>
    <div class="lb-tools">
      <button class="lb-btn" type="button" onclick={() => zoomBy(-0.25)} title={t('lightbox.zoomOut')} aria-label={t('lightbox.zoomOutAria')}>−</button>
      <button class="lb-btn lb-scale" type="button" onclick={resetView} title={t('lightbox.resetZoom')}>{Math.round(scale * 100)}%</button>
      <button class="lb-btn" type="button" onclick={() => zoomBy(0.25)} title={t('lightbox.zoomIn')} aria-label={t('lightbox.zoomInAria')}>+</button>
      <button class="lb-btn" type="button" onclick={rotateRight} title={t('lightbox.rotate')} aria-label={t('lightbox.rotateAria')}>
        <Icon name="refresh" size={16} />
      </button>
      <button class="lb-btn" type="button" onclick={downloadCurrent} title={t('lightbox.download')} aria-label={t('lightbox.downloadAria')}>
        <Icon name="down" size={16} />
      </button>
      <button class="lb-btn lb-close" type="button" onclick={onClose} title={t('lightbox.close')} aria-label={t('lightbox.closeAria')}>
        <Icon name="close" size={20} />
      </button>
    </div>
  </div>

  {#if hasPrev}
    <button class="lb-nav prev" type="button" onclick={prev} title={t('lightbox.previous')} aria-label={t('lightbox.previousAria')}>
      <Icon name="back" size={26} />
    </button>
  {/if}

  <img
    src={resolvedSrc}
    alt={current.caption || t('lightbox.imagePreview')}
    style="transform: translate({panX}px, {panY}px) scale({scale}) rotate({rotation}deg); cursor: {scale > 1 ? (dragging ? 'grabbing' : 'grab') : 'zoom-in'};"
    class:dragging
    ondblclick={toggleZoom}
    onpointerdown={onPointerDown}
    onpointermove={onPointerMove}
    onpointerup={onPointerUp}
    onpointercancel={onPointerUp}
    draggable="false"
  />

  {#if hasNext}
    <button class="lb-nav next" type="button" onclick={next} title={t('lightbox.next')} aria-label={t('lightbox.nextAria')}>
      <Icon name="back" size={26} />
    </button>
  {/if}

  {#if current.caption}
    <p class="lb-caption" dir="auto">{current.caption}</p>
  {/if}
</div>

<style>
  .lb {
    position: fixed;
    inset: 0;
    z-index: 1100;
    background: rgba(5, 8, 16, 0.94);
    background: rgba(0, 0, 0, 0.92);
    display: flex;
    flex-direction: column;
    align-items: center;
    justify-content: center;
    padding: 64px 20px 28px;
    animation: fade-in var(--dur-fast);
    user-select: none;
  }
  .lb-topbar {
    position: absolute;
    top: 0;
    left: 0;
    right: 0;
    display: flex;
    align-items: center;
    justify-content: space-between;
    gap: 12px;
    padding: 12px 16px;
    background: linear-gradient(to bottom, rgba(0, 0, 0, 0.65), transparent);
    z-index: 2;
  }
  .lb-info {
    display: flex;
    align-items: center;
    gap: 10px;
    color: #e2e8f0;
    font-size: 0.88em;
    min-width: 0;
  }
  .lb-counter {
    padding: 2px 9px;
    border-radius: var(--radius-sm);
    background: rgba(255, 255, 255, 0.16);
    font-weight: 700;
    white-space: nowrap;
  }
  .lb-meta {
    opacity: 0.85;
    white-space: nowrap;
    overflow: hidden;
    text-overflow: ellipsis;
  }
  .lb-tools {
    display: flex;
    align-items: center;
    gap: 6px;
  }
  .lb-btn {
    min-width: 34px;
    height: 34px;
    padding: 0 8px;
    border-radius: 8px;
    color: #fff;
    background: rgba(255, 255, 255, 0.14);
    display: inline-flex;
    align-items: center;
    justify-content: center;
    font-weight: 700;
    font-size: 0.9em;
    transition: background var(--dur-fast);
  }
  .lb-btn:hover {
    background: rgba(255, 255, 255, 0.25);
  }
  .lb-scale {
    min-width: 52px;
    font-variant-numeric: tabular-nums;
  }
  .lb-close {
    background: rgba(239, 68, 68, 0.35);
  }
  .lb-close:hover {
    background: rgba(239, 68, 68, 0.6);
  }
  .lb-nav {
    position: absolute;
    top: 50%;
    transform: translateY(-50%);
    width: 46px;
    height: 46px;
    border-radius: 50%;
    color: #fff;
    background: rgba(255, 255, 255, 0.14);
    display: grid;
    place-items: center;
    z-index: 2;
    transition: background var(--dur-fast);
  }
  .lb-nav:hover {
    background: rgba(255, 255, 255, 0.28);
  }
  .lb-nav.prev { inset-inline-start: 16px; }
  .lb-nav.next { inset-inline-end: 16px; transform: translateY(-50%) rotate(180deg); }
  :global([dir='rtl']) .lb-nav.prev { transform: translateY(-50%) rotate(180deg); }
  :global([dir='rtl']) .lb-nav.next { transform: translateY(-50%); }
  img {
    max-width: 90vw;
    max-height: 78dvh;
    object-fit: contain;
    border-radius: 8px;
    transition: transform 180ms ease-out;
  }
  img.dragging {
    transition: none;
  }
  .lb-caption {
    color: #f1f5f9;
    margin-top: 12px;
    max-width: 80vw;
    text-align: center;
    font-size: 0.92em;
    background: rgba(0, 0, 0, 0.45);
    padding: 6px 14px;
    border-radius: var(--radius-sm);
  }
  @media (max-width: 640px) {
    .lb-meta { display: none; }
    .lb-nav { width: 38px; height: 38px; }
  }
</style>
