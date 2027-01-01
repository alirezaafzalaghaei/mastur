<script lang="ts">
  import type { ChatMessage } from '../../core/types';
  import { formatTime } from '../../core/dateFormat';
  import { stringToColor } from '../../core/colors';
  import { renderRichText, extractMediaFromText, isBigEmoji as isBigEmojiText } from '../../core/richText';
  import { swipeReply } from '../../actions/swipeReply';
  import { cachedImg } from '../../actions/cachedImg';
  import { longPress } from '../../actions/longPress';
  import { copyToClipboard } from '../../core/utils';
  import { settingsStore } from '../../state/settings.svelte';
  import { messagesStore } from '../../state/messages.svelte';
  import { modalsStore } from '../../state/modals.svelte';
  import { roomsStore } from '../../state/rooms.svelte';
  import { toastsStore } from '../../state/toasts.svelte';
  import { getRoomKey } from '../../core/crypto';
  import { fetchAndDecryptMediaUrl } from '../../core/media';
  import Icon from '../icons/Icon.svelte';
  import AudioPlayer from './AudioPlayer.svelte';
  import { getLocale, t } from '../../i18n/index.svelte';

  interface Props {
    msg: ChatMessage;
    isOwn: boolean;
    searchQuery?: string;
    isActiveMatch?: boolean;
    isHighlighted?: boolean;
    onReply: (msg: ChatMessage) => void;
    onJumpToMessage?: (id: number, clientId?: string) => void;
    onContextMenu?: (e: MouseEvent | PointerEvent, msg: ChatMessage) => void;
  }
  let {
    msg,
    isOwn,
    searchQuery = '',
    isActiveMatch = false,
    isHighlighted = false,
    onReply,
    onJumpToMessage,
    onContextMenu,
  }: Props = $props();

  let starred = $derived(msg.id > 0 && messagesStore.isStarred(msg.room, msg.id));

  let uploadUrl = $derived(msg.payload.fileUrl || '');
  let fileExt = $derived(
    (msg.payload.fileName || uploadUrl).split('?')[0].split('.').pop()?.toLowerCase() ?? ''
  );
  let isVideoUpload = $derived(
    msg.payload.type === 'file' &&
    (
      ['mp4', 'webm', 'mov'].includes(fileExt) ||
      Boolean(msg.payload.mimeType?.startsWith('video/'))
    )
  );
  let isFileUpload = $derived(msg.payload.type === 'file' && !isVideoUpload);
  let displayFileName = $derived(msg.payload.fileName || uploadUrl.split('/').pop() || t('message.fileFallback'));

  let bubbleEl = $state<HTMLElement | null>(null);
  let decryptedImgUrl = $state<string | null>(null);
  let imgDecryptError = $state(false);
  let imgInView = $state(typeof IntersectionObserver === 'undefined');
  let mediaPlaceholderStyle = $derived.by(() => {
    const w = msg.payload.width;
    const h = msg.payload.height;
    if (
      typeof w !== 'number' ||
      typeof h !== 'number' ||
      !Number.isFinite(w) ||
      !Number.isFinite(h) ||
      w <= 0 ||
      h <= 0
    ) {
      return '';
    }
    const ratio = Math.min(10, Math.max(0.1, w / h));
    return `aspect-ratio: ${Number(ratio.toFixed(4))};`;
  });
  let decryptedVideoUrl = $state<string | null>(null);
  let videoDecrypting = $state(false);
  let retrying = $state(false);

  async function handleRetry() {
    if (retrying) return;
    retrying = true;
    try {
      await messagesStore.retryMessage(msg.room, msg);
    } finally {
      retrying = false;
    }
  }
  let fileDecrypting = $state(false);

  $effect(() => {
    const isEncImg = msg.payload.type === 'image' && Boolean(uploadUrl);
    if (!isEncImg) return;
    if (imgInView) return;
    if (!bubbleEl || typeof IntersectionObserver === 'undefined') {
      imgInView = true;
      return;
    }
    const observer = new IntersectionObserver(
      (entries) => {
        if (entries.some((entry) => entry.isIntersecting)) {
          imgInView = true;
          observer.disconnect();
        }
      },
      { rootMargin: '300px 0px' }
    );
    observer.observe(bubbleEl);
    return () => observer.disconnect();
  });

  $effect(() => {
    const isEncImg = msg.payload.type === 'image' && Boolean(uploadUrl);
    if (!isEncImg || !imgInView) return;
    let cancelled = false;
    const room = roomsStore.getByName(msg.room);
    if (!room) {
      imgDecryptError = true;
      return;
    }
    getRoomKey(room.name, room.password)
      .then((key) => fetchAndDecryptMediaUrl(room.name, uploadUrl, key, msg.payload.mimeType || 'image/webp'))
      .then((url) => {
        if (!cancelled) {
          decryptedImgUrl = url;
          imgDecryptError = false;
        }
      })
      .catch(() => {
        if (!cancelled) imgDecryptError = true;
      });
    return () => {
      cancelled = true;
    };
  });

  async function handleDecryptVideo(e: MouseEvent) {
    e.preventDefault();
    e.stopPropagation();
    if (videoDecrypting || !uploadUrl) return;
    const room = roomsStore.getByName(msg.room);
    if (!room) {
      toastsStore.show(t('message.unableDecryptVideoMissingKey'), 'error');
      return;
    }
    videoDecrypting = true;
    try {
      const key = await getRoomKey(room.name, room.password);
      decryptedVideoUrl = await fetchAndDecryptMediaUrl(room.name, uploadUrl, key, msg.payload.mimeType || 'video/mp4');
    } catch {
      toastsStore.show(t('message.unableDecryptVideo'), 'error');
    } finally {
      videoDecrypting = false;
    }
  }

  async function handleEncryptedFileDownload(e: MouseEvent) {
    e.preventDefault();
    e.stopPropagation();
    if (fileDecrypting || !uploadUrl) return;
    const room = roomsStore.getByName(msg.room);
    if (!room) {
      toastsStore.show(t('message.unableDecryptFileMissingKey'), 'error');
      return;
    }
    fileDecrypting = true;
    try {
      const key = await getRoomKey(room.name, room.password);
      const objUrl = await fetchAndDecryptMediaUrl(room.name, uploadUrl, key, msg.payload.mimeType || 'application/octet-stream');
      const a = document.createElement('a');
      a.href = objUrl;
      a.download = displayFileName;
      document.body.appendChild(a);
      a.click();
      a.remove();
    } catch {
      toastsStore.show(t('message.unableDecryptFile'), 'error');
    } finally {
      fileDecrypting = false;
    }
  }

  function formatFileSize(bytes?: number): string {
    if (!bytes) return '';
    if (bytes < 1024) return `${bytes} B`;
    if (bytes < 1048576) return `${(bytes / 1024).toFixed(1)} KB`;
    return `${(bytes / 1048576).toFixed(2)} MB`;
  }

  let isBigEmoji = $derived.by(() => {
    if (
      msg.decryptError ||
      msg.payload.type === 'image' ||
      msg.payload.type === 'file' ||
      msg.payload.replyTo
    ) {
      return false;
    }
    return isBigEmojiText(msg.payload.text ?? '');
  });

  let media = $derived(
    msg.payload.type === 'image' || !settingsStore.value.richText
      ? { audios: [], images: [], videos: [], remainingText: msg.payload.text ?? '' }
      : extractMediaFromText(msg.payload.text ?? '')
  );

  let html = $derived.by(() => {
    void getLocale();
    return renderRichText(media.remainingText, {
      richText: settingsStore.value.richText,
      highlightQuery: searchQuery,
    });
  });

  function onContentClick(e: MouseEvent) {
    const btn = (e.target as HTMLElement).closest('.copy-code-btn') as HTMLButtonElement | null;
    if (!btn) return;
    const code = btn.closest('.code-block')?.querySelector('code')?.textContent ?? '';
    void copyToClipboard(code).then((ok) => {
      if (!ok) {
        toastsStore.show(t('message.couldNotCopyCode'), 'error', 1500);
        return;
      }
      btn.textContent = t('richText.copied');
      setTimeout(() => (btn.textContent = t('richText.copy')), 1500);
      toastsStore.show(t('message.codeCopied'), 'success', 1500);
    });
  }

  function handleContext(e: MouseEvent) {
    if (!onContextMenu) return;
    e.preventDefault();
    onContextMenu(e, msg);
  }

  function handleLongPress(e: PointerEvent) {
    if (!onContextMenu) return;
    onContextMenu(e, msg);
  }

  function openMenuFromButton(e: MouseEvent) {
    if (!onContextMenu) return;
    e.stopPropagation();
    const rect = (e.currentTarget as HTMLElement).getBoundingClientRect();
    const synthetic = new MouseEvent('contextmenu', {
      clientX: rect.right,
      clientY: rect.bottom + 4,
      bubbles: false,
      cancelable: true,
    });
    onContextMenu(synthetic, msg);
  }
</script>

<div
  class="msg-row"
  bind:this={bubbleEl}
  class:own={isOwn}
  class:active-match={isActiveMatch}
  class:highlighted={isHighlighted}
  data-msg-id={msg.id > 0 ? msg.id : undefined}
  data-client-id={msg.clientId}
  use:swipeReply={{ enabled: true, onReply: () => onReply(msg) }}
>
  {#if msg.status === 'failed'}
    <button
      type="button"
      class="retry-btn"
      class:spinning={retrying}
      disabled={retrying}
      onclick={() => void handleRetry()}
      title={t('message.retrySending')}
      aria-label={t('message.retrySending')}
    >
      <Icon name="refresh" size={14} />
    </button>
  {/if}
  <!-- svelte-ignore a11y_click_events_have_key_events -->
  <!-- svelte-ignore a11y_no_static_element_interactions -->
  <div
    class="bubble"
    class:own={isOwn}
    class:failed={msg.status === 'failed'}
    class:decrypt-failed={msg.decryptError}
    class:big-emoji-bubble={isBigEmoji}
    oncontextmenu={handleContext}
    use:longPress={{ durationMs: 420, mouse: false, onLongPress: handleLongPress }}
  >
    {#if !isOwn && !isBigEmoji}
      <div class="sender" dir="auto" style="color:{stringToColor(msg.sender)}">{msg.sender}</div>
    {/if}

    {#if msg.payload.replyTo}
      <button
        type="button"
        class="reply-quote"
        dir="auto"
        onclick={() => onJumpToMessage?.(msg.payload.replyTo!.id ?? 0, msg.payload.replyTo!.clientId)}
        title={t('message.replyJumpTitle')}
      >
        <span class="reply-sender">{msg.payload.replyTo.sender}</span>
        <span class="reply-text">{msg.payload.replyTo.text}</span>
      </button>
    {/if}

    {#if msg.payload.type === 'audio' && uploadUrl}
      <AudioPlayer
        src={uploadUrl}
        voice
        name={msg.payload.fileName || t('message.voiceMessage')}
        {isOwn}
        roomName={msg.room}
        mimeType={msg.payload.mimeType}
        durationHint={msg.payload.duration}
        waveform={msg.payload.waveform}
      />
    {:else if isFileUpload && uploadUrl}
      <button
        type="button"
        class="file-card"
        disabled={fileDecrypting}
        onclick={handleEncryptedFileDownload}
        ondblclick={(e) => e.stopPropagation()}
      >
        <span class="file-badge">{displayFileName.split('.').pop()?.toUpperCase().slice(0, 5) || t('message.fileBadgeFallback')}</span>
        <span class="file-meta">
          <span class="file-name" dir="auto">{displayFileName}</span>
          <span class="file-size">
            {#if fileDecrypting}
              {t('message.decrypting')}
            {:else}
              {formatFileSize(msg.payload.fileSize)}
            {/if}
          </span>
        </span>
        <span class="file-dl" aria-hidden="true">{fileDecrypting ? '…' : '↓'}</span>
      </button>
      {#if msg.payload.caption}
        <div class="text" dir="auto">{msg.payload.caption}</div>
      {/if}
    {:else if isVideoUpload && uploadUrl}
      {#if decryptedVideoUrl}
        <div class="video-card video-decrypted">
          <!-- svelte-ignore a11y_media_has_caption -->
          <video
            src={decryptedVideoUrl}
            controls
            playsinline
            preload="metadata"
            onclick={(e) => e.stopPropagation()}
            ondblclick={(e) => e.stopPropagation()}
          ></video>
        </div>
      {:else if videoDecrypting}
        <div
          class="video-placeholder is-img-loading"
          style={mediaPlaceholderStyle}
          role="status"
          aria-busy="true"
          aria-label={t('message.decryptingVideo')}
        >
          <span class="decrypting-label">{t('message.decryptingVideoLabel')}</span>
        </div>
      {:else}
        <button
          type="button"
          class="file-card"
          onclick={handleDecryptVideo}
          ondblclick={(e) => e.stopPropagation()}
        >
          <span class="file-badge">{fileExt.toUpperCase().slice(0, 4) || t('message.videoBadgeFallback')}</span>
          <span class="file-meta">
            <span class="file-name" dir="auto">{displayFileName}</span>
            <span class="file-size">{formatFileSize(msg.payload.fileSize) || t('message.tapToPlay')}</span>
          </span>
          <span class="file-dl" aria-hidden="true">▶</span>
        </button>
      {/if}
      {#if msg.payload.caption}
        <div class="text" dir="auto">{msg.payload.caption}</div>
      {/if}
    {:else if msg.payload.type === 'image' && uploadUrl}
      {#if imgDecryptError}
        <div class="text" style="opacity:0.7;font-style:italic;">{t('message.unableDecryptMedia')}</div>
      {:else if decryptedImgUrl}
        <button
          type="button"
          class="img-card"
          onclick={() => modalsStore.open('lightbox', { src: decryptedImgUrl!, rawSrc: uploadUrl, caption: msg.payload.caption ?? '' })}
          aria-label={t('message.openImage')}
        >
          <img
            class="img-decrypted"
            src={decryptedImgUrl}
            alt={msg.payload.caption ?? t('message.imageAlt')}
            width={msg.payload.width}
            height={msg.payload.height}
            loading="lazy"
          />
          <span class="img-overlay" aria-hidden="true">
            <span class="img-expand-badge">
              <Icon name="expand" size={16} />
            </span>
          </span>
        </button>
      {:else}
        <div
          class="img-card img-decrypting is-img-loading"
          style={mediaPlaceholderStyle}
          role="status"
          aria-busy="true"
          aria-label={t('message.decryptingImage')}
        >
          <span class="decrypting-label">{t('message.decryptingImageLabel')}</span>
        </div>
      {/if}
      {#if msg.payload.caption}
        <div class="text" dir="auto">{msg.payload.caption}</div>
      {/if}
    {:else if msg.decryptError}
      <div class="text decrypt-error" title={t('message.decryptErrorTooltip')}>
        {t('message.unableDecryptMessage')}
      </div>
    {:else if isBigEmoji}
      <div class="big-emoji" dir="auto">{msg.payload.text?.trim()}</div>
    {:else}
      {#if media.remainingText}
        <div class="text" dir="auto" onclick={onContentClick}>{@html html}</div>
      {/if}
      {#if media.images.length > 0}
        <div class="media-stack">
          {#each media.images as img (img.url)}
            <button
              type="button"
              class="img-card"
              onclick={() => modalsStore.open('lightbox', { src: img.url, caption: img.label ?? '' })}
              aria-label={t('message.openImage')}
            >
              <img use:cachedImg={img.url} alt={img.label ?? t('message.linkedImageAlt')} loading="lazy" />
              <span class="img-overlay" aria-hidden="true">
                <span class="img-expand-badge">
                  <Icon name="expand" size={16} />
                </span>
              </span>
            </button>
          {/each}
        </div>
      {/if}
      {#if media.videos.length > 0}
        <div class="media-stack">
          {#each media.videos as video (video.url)}
            <div class="video-card">
              <!-- svelte-ignore a11y_media_has_caption -->
              <video
                src={video.url}
                controls
                playsinline
                preload="metadata"
                onclick={(e) => e.stopPropagation()}
                ondblclick={(e) => e.stopPropagation()}
              ></video>
              {#if video.label}
                <div class="video-label" dir="auto">{video.label}</div>
              {/if}
            </div>
          {/each}
        </div>
      {/if}
      {#if media.audios.length > 0}
        <div class="media-stack">
          {#each media.audios as audio (audio.url)}
            <AudioPlayer src={audio.url} name={audio.label} {isOwn} />
          {/each}
        </div>
      {/if}
    {/if}

    <div class="meta" class:big-emoji-meta={isBigEmoji}>
      {#if starred}
        <span class="star-mark" title={t('message.starredTitle')}><Icon name="star" size={12} /></span>
      {/if}
      <span class="time">{formatTime(msg.ts, settingsStore.value.timeFormat, getLocale())}</span>
      {#if isOwn}
        <span class="status" title={msg.status === 'failed' ? t('chat.statusFailed') : msg.status === 'pending' ? t('chat.statusPending') : t('chat.statusSent')}>
          {#if msg.status === 'pending'}◷
          {:else if msg.status === 'failed'}!
          {:else}<Icon name="check" size={12} />{/if}
        </span>
      {/if}
    </div>

    <div class="hover-actions">
      <button type="button" title={t('chat.reply')} onclick={() => onReply(msg)}><Icon name="reply" size={14} /></button>
      {#if msg.id > 0}
        <button type="button" title={starred ? t('chat.unstar') : t('chat.star')} onclick={() => messagesStore.toggleStar(msg.room, msg.id)}>
          <Icon name="star" size={14} />
        </button>
      {/if}
      {#if onContextMenu}
        <button type="button" title={t('message.moreActions')} onclick={openMenuFromButton}><Icon name="more" size={14} /></button>
      {/if}
    </div>
  </div>
</div>

<style>
  .msg-row {
    display: flex;
    align-items: flex-end;
    gap: 6px;
    padding: 0 12px;
    margin-bottom: var(--msg-gap);
    transform-origin: bottom left;
    animation: msg-in var(--dur-med) var(--ease-spring) backwards;
    transition: background var(--dur-fast);
    border-radius: var(--radius-sm);
  }
  .msg-row.own {
    justify-content: flex-end;
    transform-origin: bottom right;
  }
  :global([dir='rtl']) .msg-row {
    transform-origin: bottom right;
  }
  :global([dir='rtl']) .msg-row.own {
    transform-origin: bottom left;
  }
  .msg-row.active-match .bubble {
    outline: 2px solid var(--warning);
    outline-offset: 2px;
  }
  .msg-row.highlighted {
    animation: msg-flash 1.4s ease-out;
  }
  @keyframes msg-flash {
    0% { background: color-mix(in srgb, var(--accent) 26%, transparent); }
    100% { background: transparent; }
  }
  .bubble {
    position: relative;
    max-width: min(78%, 620px);
    padding: var(--msg-py) var(--msg-px);
    border-radius: var(--radius-lg);
    border-end-start-radius: 0;
    background: var(--bg-bubble-in);
    color: var(--text-bubble-in);
    border: 1px solid var(--border);
    word-break: break-word;
  }
  .bubble.own {
    border-end-start-radius: var(--radius-lg);
    border-end-end-radius: 0;
    background: var(--bg-bubble-out);
    color: var(--text-bubble-out);
    border-color: transparent;
  }
  .bubble.big-emoji-bubble {
    background: transparent;
    box-shadow: none;
    padding: 2px 6px;
    color: var(--text-main);
  }
  .big-emoji {
    font-size: 3em;
    line-height: 1.15;
    letter-spacing: 2px;
    user-select: text;
  }
  .big-emoji-meta {
    background: rgba(15, 23, 42, 0.55);
    color: #fff;
    padding: 2px 6px;
    border-radius: var(--radius-sm);
    width: fit-content;
    margin-inline-start: auto;
    opacity: 0.92;
  }
  .bubble.failed {
    opacity: 0.85;
    outline: 1px solid var(--danger);
  }
  .bubble.decrypt-failed {
    border-color: color-mix(in srgb, var(--danger) 45%, var(--border));
  }
  .text.decrypt-error {
    color: var(--danger);
    font-style: italic;
    opacity: 0.85;
  }
  .sender {
    font-size: 0.78em;
    font-weight: 700;
    line-height: 1.25;
    color: var(--accent);
    margin-bottom: 1px;
  }
  .reply-quote {
    display: flex;
    flex-direction: column;
    width: 100%;
    text-align: start;
    padding: 3px 7px;
    margin-bottom: 3px;
    border-inline-start: 3px solid currentColor;
    background: rgba(0, 0, 0, 0.08);
    border-radius: var(--radius-sm);
    font-size: 0.8em;
    line-height: 1.3;
    cursor: pointer;
    transition: background var(--dur-fast);
  }
  .reply-quote:hover {
    background: rgba(0, 0, 0, 0.14);
  }
  .reply-sender { font-weight: 700; }
  .reply-text {
    white-space: nowrap;
    overflow: hidden;
    text-overflow: ellipsis;
    opacity: 0.85;
  }
  .text {
    line-height: 1.38;
    user-select: text;
    -webkit-user-select: text;
  }
  .text :global(a) {
    color: inherit;
    text-decoration: underline;
  }
  .text :global(mark) {
    background: #fde047;
    color: #0f172a;
    border-radius: 3px;
    padding: 0 2px;
  }
  .media-stack {
    display: flex;
    flex-direction: column;
    gap: 6px;
    margin-top: 4px;
  }
  .video-card {
    position: relative;
    width: 100%;
    max-width: 100%;
    min-width: 0;
    border-radius: var(--radius-md);
    overflow: hidden;
    background: #000;
    border: 1px solid color-mix(in srgb, currentColor 12%, transparent);
  }
  .video-decrypted {
    animation: media-decrypt-fade 200ms ease-out;
  }
  .video-placeholder {
    position: relative;
    display: block;
    width: 100%;
    max-width: 100%;
    min-width: 0;
    max-height: 360px;
    border-radius: var(--radius-md);
    overflow: hidden;
    background: var(--bg-surface);
    border: 1px solid color-mix(in srgb, currentColor 12%, transparent);
  }
  .video-card video {
    display: block;
    width: 100%;
    max-width: 100%;
    max-height: 360px;
    background: #000;
  }
  .video-label {
    padding: 5px 8px;
    font-size: 0.8em;
    color: #fff;
    background: rgba(15, 23, 42, 0.72);
    white-space: nowrap;
    overflow: hidden;
    text-overflow: ellipsis;
  }
  .file-card {
    display: flex;
    align-items: center;
    gap: 10px;
    padding: 8px 10px;
    border-radius: var(--radius-sm);
    background: var(--bg-surface);
    border: 1px solid var(--border);
    color: var(--text-main);
    text-decoration: none;
    min-width: 190px;
    max-width: 280px;
  }
  .file-card:hover {
    border-color: var(--accent);
  }
  .file-badge {
    width: 40px;
    height: 40px;
    border-radius: var(--radius-sm);
    background: var(--accent-soft, rgba(37, 99, 235, 0.14));
    color: var(--accent);
    display: grid;
    place-items: center;
    font-size: 0.72em;
    font-weight: 800;
    flex-shrink: 0;
  }
  .file-meta {
    flex: 1;
    min-width: 0;
    display: flex;
    flex-direction: column;
    gap: 2px;
  }
  .file-name {
    font-size: 0.88em;
    font-weight: 600;
    white-space: nowrap;
    overflow: hidden;
    text-overflow: ellipsis;
  }
  .file-size {
    font-size: 0.74em;
    color: var(--text-hint);
  }
  .file-dl {
    font-size: 1.1em;
    font-weight: 700;
    color: var(--accent);
    flex-shrink: 0;
  }
  .img-card {
    position: relative;
    display: block;
    width: 100%;
    max-width: 100%;
    min-width: 0;
    border-radius: var(--radius-md);
    overflow: hidden;
    margin-bottom: 4px;
    background: var(--bg-surface);
    border: 1px solid color-mix(in srgb, currentColor 12%, transparent);
    cursor: zoom-in;
  }
  .img-decrypting {
    max-height: 360px;
    cursor: default;
  }
  .decrypting-label {
    position: absolute;
    width: 1px;
    height: 1px;
    margin: -1px;
    padding: 0;
    border: 0;
    clip: rect(0 0 0 0);
    clip-path: inset(50%);
    overflow: hidden;
    white-space: nowrap;
  }
  .img-card:global(.is-img-loading),
  .video-placeholder:global(.is-img-loading) {
    min-height: 150px;
    min-width: 200px;
    background: linear-gradient(
      90deg,
      color-mix(in srgb, var(--bg-surface) 92%, var(--text-main)) 25%,
      color-mix(in srgb, var(--bg-surface) 82%, var(--text-main)) 50%,
      color-mix(in srgb, var(--bg-surface) 92%, var(--text-main)) 75%
    );
    background-size: 200% 100%;
    animation: img-shimmer 1.3s ease-in-out infinite;
  }
  .img-card:global(.is-img-loading)::before,
  .video-placeholder:global(.is-img-loading)::before {
    content: '';
    position: absolute;
    left: 50%;
    top: 50%;
    width: 28px;
    height: 28px;
    margin: -14px 0 0 -14px;
    border-radius: 50%;
    border: 2.5px solid color-mix(in srgb, var(--accent) 25%, transparent);
    border-top-color: var(--accent);
    animation: img-spin 0.75s linear infinite;
    z-index: 2;
    pointer-events: none;
  }
  .img-card:global(.is-img-loading)::after,
  .video-placeholder:global(.is-img-loading)::after {
    content: '';
    position: absolute;
    left: 0;
    bottom: 0;
    height: 2px;
    width: 40%;
    background: var(--accent);
    animation: img-progress 1.2s ease-in-out infinite;
    z-index: 2;
    pointer-events: none;
  }
  .img-decrypted {
    animation: media-decrypt-fade 200ms ease-out;
  }
  .img-card img {
    display: block;
    width: 100%;
    max-width: 100%;
    max-height: 360px;
    height: auto;
    object-fit: cover;
    transition: transform 280ms ease, opacity 320ms ease, filter 320ms ease;
  }
  .img-card img:global(.img-loading) {
    opacity: 0;
    filter: blur(12px);
    transform: scale(1.03);
    min-height: 150px;
  }
  .img-card img:global(.img-loaded) {
    opacity: 1;
    filter: blur(0);
    transform: scale(1);
  }
  .img-card img:global(.img-error) {
    opacity: 0.7;
  }
  @keyframes media-decrypt-fade {
    from { opacity: 0; }
    to { opacity: 1; }
  }
  @keyframes img-shimmer {
    0% { background-position: 200% 0; }
    100% { background-position: -200% 0; }
  }
  @keyframes img-spin {
    to { transform: rotate(360deg); }
  }
  @keyframes img-progress {
    0% { transform: translateX(-100%); }
    100% { transform: translateX(350%); }
  }
  .img-overlay {
    position: absolute;
    inset: 0;
    display: flex;
    align-items: flex-start;
    justify-content: flex-end;
    padding: 8px;
    background: linear-gradient(180deg, rgba(15, 23, 42, 0.28) 0%, transparent 45%);
    opacity: 0;
    transition: opacity 180ms ease;
    pointer-events: none;
  }
  .img-expand-badge {
    width: 28px;
    height: 28px;
    border-radius: var(--radius-sm);
    display: inline-flex;
    align-items: center;
    justify-content: center;
    background: rgba(15, 23, 42, 0.72);
    color: #fff;
  }
  .img-card:hover img {
    transform: scale(1.03);
  }
  .img-card:hover .img-overlay {
    opacity: 1;
  }
  .meta {
    display: flex;
    align-items: center;
    justify-content: flex-end;
    gap: 4px;
    margin-top: 1px;
    font-size: 0.66em;
    line-height: 1.1;
    opacity: 0.72;
  }
  .retry-btn {
    display: inline-flex;
    align-items: center;
    justify-content: center;
    width: 28px;
    height: 28px;
    flex-shrink: 0;
    border-radius: 50%;
    background: var(--danger);
    color: #fff;
    border: none;
    cursor: pointer;
    box-shadow: var(--shadow-sm);
    transition: transform var(--dur-fast), opacity var(--dur-fast);
  }
  .retry-btn:hover {
    opacity: 0.9;
    transform: scale(1.05);
  }
  .retry-btn:active {
    transform: scale(0.95);
  }
  .retry-btn.spinning :global(svg) {
    animation: retry-spin 0.8s linear infinite;
  }
  .retry-btn:disabled {
    opacity: 0.75;
    cursor: default;
  }
  @keyframes retry-spin {
    to { transform: rotate(360deg); }
  }
  .hover-actions {
    position: absolute;
    top: -12px;
    inset-inline-end: 6px;
    display: none;
    align-items: center;
    gap: 2px;
    padding: 2px 3px;
    border-radius: var(--radius-sm);
    background: var(--bg-sidebar);
    border: 1px solid var(--border);
    color: var(--text-secondary);
    z-index: 3;
  }
  .bubble:hover .hover-actions {
    display: flex;
  }
  .hover-actions button {
    display: inline-flex;
    padding: 4px;
    border-radius: var(--radius-sm);
  }
  .hover-actions button:hover {
    background: var(--bg-surface-hover);
    color: var(--accent);
  }
</style>
