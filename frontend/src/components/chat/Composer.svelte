<script lang="ts">
  import { untrack } from 'svelte';
  import type { MessagePayload, ReplyRef } from '../../core/types';
  import {
    formatUploadLimit,
    maxPlaintextBytesForStoredLimit,
    uploadTypeLabels,
    utf8ByteLength,
  } from '../../core/config';
  import { ApiError } from '../../core/api';
  import { getRoomKey, roomIdHash } from '../../core/crypto';
  import {
    compressAndStripImage,
    deriveMediaKey,
    encryptBlob,
    probeVideoDimensions,
    UPLOAD_ENCRYPTION_OVERHEAD,
  } from '../../core/media';
  import { formatBytes, errorMessage, normalizeMessageText } from '../../core/utils';
  import { KEYS, readString, writeString } from '../../core/storage';
  import { draftsStore } from '../../state/drafts.svelte';
  import { configStore } from '../../state/config.svelte';
  import { messagesStore } from '../../state/messages.svelte';
  import { roomsStore } from '../../state/rooms.svelte';
  import { settingsStore } from '../../state/settings.svelte';
  import { toastsStore } from '../../state/toasts.svelte';
  import Icon from '../icons/Icon.svelte';
  import EmojiPicker from './EmojiPicker.svelte';
  import VoiceRecorder from './VoiceRecorder.svelte';
  import { getLocale, t } from '../../i18n/index.svelte';

  class UploadCancelledError extends Error {
    constructor() {
      super('upload cancelled');
      this.name = 'UploadCancelledError';
    }
  }

  function isUploadCancelled(err: unknown): boolean {
    return err instanceof UploadCancelledError;
  }

  function handleRefreshingError(err: unknown): void {
    if (err instanceof ApiError && err.status === 403) void configStore.refresh();
  }

  interface Props {
    roomName: string;
    replyTo: ReplyRef | null;
    onClearReply: () => void;
    onRestoreReply?: (reply: ReplyRef | null) => void;
    onSent: () => void;
  }
  let { roomName, replyTo, onClearReply, onRestoreReply, onSent }: Props = $props();

  type UploadKind = 'image' | 'video' | 'zip';

  interface QueuedFile {
    id: string;
    file: File;
    kind: UploadKind;
    preview: string;
  }

  interface UploadResponse {
    file?: string;
  }

  let text = $state('');
  let uploading = $state(false);
  let recording = $state(false);
  let encrypting = $state(false);
  let uploadProgress = $state(0);
  let uploadXhr = $state<XMLHttpRequest | null>(null);
  let pendingQueue = $state<QueuedFile[]>([]);
  let sendToken = 0;
  let pendingFile = $derived(pendingQueue[0]?.file ?? null);
  let pendingKind = $derived(pendingQueue[0]?.kind ?? null);
  let emojiOpen = $state(
    typeof localStorage !== 'undefined' ? readString(KEYS.emojiBar) !== '0' : true
  );
  let fileInput: HTMLInputElement | undefined = $state();
  let textareaEl: HTMLTextAreaElement | undefined = $state();
  let wasFocused = $state(false);

  function isDesktop(): boolean {
    if (typeof window === 'undefined') return false;
    return window.matchMedia?.('(pointer: fine)').matches && window.innerWidth > 768;
  }

  function toggleEmojiBar() {
    emojiOpen = !emojiOpen;
    writeString(KEYS.emojiBar, emojiOpen ? '1' : '0');
  }

  const cfg = $derived(configStore.value);
  const readOnly = $derived(cfg.readOnly);
  const allowedTypes = $derived(cfg.allowedUploadTypes);
  const acceptAttr = $derived.by(() => {
    const parts: string[] = [];
    if (allowedTypes.image) parts.push('image/*');
    if (allowedTypes.video) parts.push('video/mp4,video/webm,video/quicktime');
    if (allowedTypes.zip) parts.push('.zip,.rar,application/zip,application/x-zip-compressed,application/x-rar-compressed,application/vnd.rar');
    return parts.join(',');
  });
  let allowedLabels = $derived(uploadTypeLabels(cfg, getLocale()));
  const uploadsAllowed = $derived(!readOnly && cfg.allowUploads);
  const uploadsEnabled = $derived(uploadsAllowed && acceptAttr.length > 0);
  const voiceEnabled = $derived(uploadsAllowed && allowedTypes.audio);
  const plaintextBudget = $derived(maxPlaintextBytesForStoredLimit(cfg.messageMaxStored));
  const FILE_URL_PLACEHOLDER = `uploads/${'0'.repeat(36)}`;

  function budgetPayload(): MessagePayload {
    const trimmed = normalizeMessageText(text);
    const reply = replyTo ?? undefined;
    if (pendingFile) {
      const isImg = pendingKind === 'image';
      return {
        type: isImg ? 'image' : 'file',
        fileUrl: FILE_URL_PLACEHOLDER,
        mimeType: isImg ? 'application/octet-stream' : (pendingFile.type || 'application/octet-stream'),
        fileName: pendingFile.name,
        fileSize: pendingFile.size,
        ...(isImg ? { width: 9999, height: 9999 } : {}),
        ...(trimmed ? { caption: trimmed } : {}),
        ...(reply ? { replyTo: reply } : {}),
      };
    }
    return {
      type: 'text',
      text: trimmed,
      ...(reply ? { replyTo: reply } : {}),
    };
  }

  function assertPayloadFits(payload: MessagePayload): void {
    const bytes = utf8ByteLength(JSON.stringify(payload));
    if (bytes > plaintextBudget) {
      throw new Error(t('errors.messageTooLong', { bytes, limit: plaintextBudget }));
    }
  }

  let payloadBytes = $derived(utf8ByteLength(JSON.stringify(budgetPayload())));
  let overBudget = $derived(payloadBytes > plaintextBudget);
  let showCounter = $derived(payloadBytes > plaintextBudget * 0.75);
  let hasContent = $derived(normalizeMessageText(text).length > 0 || pendingFile !== null);
  let canSend = $derived(hasContent && !uploading && !readOnly && !overBudget);

  const IMAGE_EXTS = new Set(['jpg', 'jpeg', 'png', 'gif', 'webp', 'bmp']);
  const VIDEO_EXTS = new Set(['mp4', 'webm', 'mov']);
  const ARCHIVE_EXTS = new Set(['zip', 'rar']);
  const ARCHIVE_MIMES = new Set([
    'application/zip',
    'application/x-zip-compressed',
    'application/x-rar',
    'application/x-rar-compressed',
    'application/vnd.rar',
  ]);

  function getUploadKind(file: File): UploadKind | null {
    const ext = file.name.split('.').pop()?.toLowerCase() ?? '';
    const mime = (file.type || '').toLowerCase();
    if (mime.startsWith('image/') || IMAGE_EXTS.has(ext)) return 'image';
    if (mime.startsWith('video/') || VIDEO_EXTS.has(ext)) return 'video';
    if (ARCHIVE_EXTS.has(ext) || ARCHIVE_MIMES.has(mime)) return 'zip';
    return null;
  }

  function clearPendingFile() {
    sendToken += 1;
    if (uploadXhr) {
      uploadXhr.abort();
      uploadXhr = null;
    }
    for (const item of pendingQueue) {
      URL.revokeObjectURL(item.preview);
    }
    pendingQueue = [];
    uploading = false;
    encrypting = false;
    uploadProgress = 0;
  }

  function removeQueuedFile(id: string) {
    const idx = pendingQueue.findIndex((q) => q.id === id);
    if (idx < 0) return;
    if (idx === 0 && uploading) {
      sendToken += 1;
      if (uploadXhr) {
        uploadXhr.abort();
        uploadXhr = null;
      }
      uploading = false;
      encrypting = false;
      uploadProgress = 0;
    }
    URL.revokeObjectURL(pendingQueue[idx].preview);
    pendingQueue = pendingQueue.filter((q) => q.id !== id);
  }

  $effect(() => {
    const currentRoom = roomName;
    untrack(() => {
      const draft = draftsStore.get(currentRoom);
      text = draft?.text ?? '';
      clearPendingFile();
      if (isDesktop()) {
        requestAnimationFrame(() => textareaEl?.focus());
      }
    });
  });

  $effect(() => {
    return () => {
      for (const item of pendingQueue) URL.revokeObjectURL(item.preview);
      if (uploadXhr) uploadXhr.abort();
    };
  });

  function onInput() {
    draftsStore.set(roomName, text, replyTo);
    if (textareaEl) {
      textareaEl.style.height = 'auto';
      textareaEl.style.height = Math.min(textareaEl.scrollHeight, 140) + 'px';
    }
  }

  function insertEmoji(em: string) {
    if (!textareaEl) {
      text += em;
      onInput();
      return;
    }
    const shouldRefocus = wasFocused || document.activeElement === textareaEl || isDesktop();
    const start = textareaEl.selectionStart ?? text.length;
    const end = textareaEl.selectionEnd ?? text.length;
    text = text.slice(0, start) + em + text.slice(end);
    onInput();
    if (shouldRefocus) {
      textareaEl.focus();
      const pos = start + em.length;
      textareaEl.setSelectionRange(pos, pos);
    }
  }

  export function stageFile(file: File): boolean {
    if (readOnly) {
      toastsStore.show(t('composer.readOnlyToast'), 'warning');
      return false;
    }
    if (!uploadsAllowed) {
      toastsStore.show(t('composer.uploadsDisabledToast'), 'warning');
      return false;
    }
    const kind = getUploadKind(file);
    if (!kind) {
      toastsStore.show(t('composer.unsupportedType'), 'warning');
      return false;
    }
    if (!allowedTypes[kind]) {
      toastsStore.show(t('composer.typeDisabled'), 'warning');
      return false;
    }
    if (file.size + UPLOAD_ENCRYPTION_OVERHEAD > cfg.maxUploadBytes) {
      toastsStore.show(t('composer.fileTooBig', { limit: formatUploadLimit(cfg.maxUploadBytes) }), 'warning');
      return false;
    }
    const item: QueuedFile = {
      id: `${Date.now()}-${Math.random().toString(36).slice(2, 8)}`,
      file,
      kind,
      preview: kind === 'image' ? URL.createObjectURL(file) : '',
    };
    pendingQueue = [...pendingQueue, item];
    uploadProgress = 0;
    requestAnimationFrame(() => textareaEl?.focus());
    return true;
  }

  export function stageFiles(files: FileList | File[]): void {
    for (const file of Array.from(files)) {
      stageFile(file);
    }
  }

  function uploadWithProgress(url: string, fd: FormData, token: number): Promise<UploadResponse> {
    return new Promise((resolve, reject) => {
      const xhr = new XMLHttpRequest();
      uploadXhr = xhr;
      xhr.open('POST', url);
      xhr.timeout = 30000;
      xhr.upload.onprogress = (ev) => {
        if (token === sendToken && ev.lengthComputable) {
          uploadProgress = Math.round((ev.loaded / ev.total) * 100);
        }
      };
      xhr.onload = () => {
        if (uploadXhr === xhr) uploadXhr = null;
        if (token !== sendToken) {
          reject(new UploadCancelledError());
          return;
        }
        if (xhr.status >= 200 && xhr.status < 300) {
          try {
            const parsed = JSON.parse(xhr.responseText) as UploadResponse & { error?: string };
            if (parsed?.error) reject(new ApiError(String(parsed.error)));
            else resolve(parsed);
          } catch {
            reject(new Error(t('composer.invalidServerResponse')));
          }
        } else {
          let msg = t('composer.uploadFailedStatus', { status: xhr.status });
          let code: string | undefined;
          let payload: unknown;
          try {
            const parsed = JSON.parse(xhr.responseText) as { error?: unknown; code?: unknown };
            payload = parsed;
            if (typeof parsed?.error === 'string' && parsed.error) msg = parsed.error;
            if (typeof parsed?.code === 'string') code = parsed.code;
          } catch {
            // Keep the generic status message.
          }
          reject(new ApiError(msg, xhr.status, code, payload));
        }
      };
      xhr.onerror = () => {
        if (uploadXhr === xhr) uploadXhr = null;
        reject(new Error(t('composer.networkErrorUpload')));
      };
      xhr.ontimeout = () => {
        if (uploadXhr === xhr) uploadXhr = null;
        reject(new Error(t('composer.uploadTimedOut')));
      };
      xhr.onabort = () => {
        if (uploadXhr === xhr) uploadXhr = null;
        reject(new UploadCancelledError());
      };
      xhr.send(fd);
    });
  }

  function uploadedFileUrl(res: UploadResponse): string {
    if (typeof res.file !== 'string' || !/^[a-f0-9]{32}\.bin$/.test(res.file)) {
      throw new Error(t('composer.invalidServerResponse'));
    }
    return `uploads/${res.file}`;
  }

  async function send() {
    if (readOnly || uploading || overBudget) return;
    const trimmed = normalizeMessageText(text);
    if (!trimmed && !pendingFile) return;

    const currentReply = replyTo;

    if (pendingQueue.length > 0) {
      const token = ++sendToken;
      const firstQueued = pendingQueue[0];
      const isPending = (id: string) => pendingQueue.some((q) => q.id === id);
      const assertActive = (id: string) => {
        if (token !== sendToken || !isPending(id)) throw new UploadCancelledError();
      };
      const room = roomsStore.getByName(roomName);
      if (!room) return;
      uploading = true;
      uploadProgress = 0;
      let isFirst = true;
      try {
        const roomHash = await roomIdHash(room.name);
        const roomKey = await getRoomKey(room.name, room.password);
        const mediaKey = await deriveMediaKey(roomKey);
        assertActive(firstQueued.id);
        while (pendingQueue.length > 0) {
          const item = pendingQueue[0];
          assertActive(item.id);
          const isImg = item.kind === 'image';
          encrypting = true;
          let plainBlob: Blob = item.file;
          let outMime = item.file.type || 'application/octet-stream';
          let width: number | undefined;
          let height: number | undefined;
          if (isImg) {
            const compressed = await compressAndStripImage(item.file, 1600, 0.82);
            plainBlob = compressed.blob;
            outMime = compressed.mimeType;
            width = compressed.width;
            height = compressed.height;
          } else if (item.kind === 'video') {
            const dims = await probeVideoDimensions(item.file);
            if (dims) {
              width = dims.width;
              height = dims.height;
            }
          }
          assertActive(item.id);
          const caption = isFirst ? trimmed || undefined : undefined;
          const reply = isFirst ? currentReply : null;
          const buildPayload = (fileUrl: string): MessagePayload =>
            isImg
              ? {
                  type: 'image',
                  fileUrl,
                  mimeType: outMime,
                  fileName: item.file.name,
                  fileSize: plainBlob.size,
                  ...(width ? { width } : {}),
                  ...(height ? { height } : {}),
                  caption,
                  ...(reply ? { replyTo: reply } : {}),
                }
              : {
                  type: 'file',
                  fileUrl,
                  mimeType: outMime,
                  fileName: item.file.name,
                  fileSize: plainBlob.size,
                  ...(width ? { width } : {}),
                  ...(height ? { height } : {}),
                  caption,
                  ...(reply ? { replyTo: reply } : {}),
                };
          assertPayloadFits(buildPayload(FILE_URL_PLACEHOLDER));
          const encBlob = await encryptBlob(plainBlob, mediaKey);
          encrypting = false;
          assertActive(item.id);
          if (encBlob.size > cfg.maxUploadBytes) {
            throw new Error(t('composer.fileTooBig', { limit: formatUploadLimit(cfg.maxUploadBytes) }));
          }

          const fd = new FormData();
          fd.set('kind', item.kind);
          fd.set('room_id', roomHash);
          fd.set('token', room.token);
          fd.set('file', encBlob, 'encrypted.bin');
          const endpoint = 'api.php?action=upload';
          const res = await uploadWithProgress(endpoint, fd, token);
          assertActive(item.id);
          const fileUrl = uploadedFileUrl(res);
          const payload = buildPayload(fileUrl);
          assertPayloadFits(payload);
          if (isFirst) {
            text = '';
            draftsStore.clear(roomName);
            onClearReply();
            if (textareaEl) textareaEl.style.height = 'auto';
          }
          isFirst = false;
          await messagesStore.sendMessage(roomName, payload);
          onSent();
          URL.revokeObjectURL(item.preview);
          pendingQueue = pendingQueue.filter((q) => q.id !== item.id);
          uploadProgress = 0;
        }
      } catch (err) {
        handleRefreshingError(err);
        if (token === sendToken) {
          if (!isUploadCancelled(err)) toastsStore.show(errorMessage(err, t('composer.uploadFailed')), 'error');
        }
      } finally {
        if (token === sendToken) {
          encrypting = false;
          uploading = false;
          uploadProgress = 0;
        }
      }
      return;
    }

    const payload: MessagePayload = {
      type: 'text',
      text: trimmed,
      ...(currentReply ? { replyTo: currentReply } : {}),
    };
    try {
      assertPayloadFits(payload);
    } catch (err) {
      toastsStore.show(errorMessage(err, t('composer.messageTooLong')), 'error');
      return;
    }
    const previousText = text;
    const previousReply = replyTo;
    const hadFocus = wasFocused || document.activeElement === textareaEl;
    text = '';
    draftsStore.clear(roomName);
    onClearReply();
    if (textareaEl) textareaEl.style.height = 'auto';
    try {
      await messagesStore.sendMessage(roomName, payload);
      onSent();
      if (hadFocus) requestAnimationFrame(() => textareaEl?.focus());
    } catch (err) {
      handleRefreshingError(err);
      if (!text.trim()) {
        text = previousText;
        if (previousReply) onRestoreReply?.(previousReply);
        draftsStore.set(roomName, text, previousReply);
        if (textareaEl) {
          textareaEl.style.height = 'auto';
          textareaEl.style.height = Math.min(textareaEl.scrollHeight, 140) + 'px';
        }
      }
      toastsStore.show(errorMessage(err, t('composer.couldNotSend')), 'error');
    }
  }

  async function sendVoiceNote(blob: Blob, mimeType: string, duration: number, waveform?: number[]) {
    recording = false;
    if (readOnly) return;
    const room = roomsStore.getByName(roomName);
    if (!room) return;
    if (!uploadsAllowed) {
      toastsStore.show(t('composer.uploadsDisabledToast'), 'warning');
      return;
    }
    if (!allowedTypes.audio) {
      toastsStore.show(t('composer.voiceDisabled'), 'warning');
      return;
    }
    if (blob.size + UPLOAD_ENCRYPTION_OVERHEAD > cfg.maxUploadBytes) {
      toastsStore.show(t('composer.voiceTooBig', { limit: formatUploadLimit(cfg.maxUploadBytes) }), 'warning');
      return;
    }
    const currentReply = replyTo;
    const token = ++sendToken;
    uploading = true;
    encrypting = true;
    uploadProgress = 0;
    try {
      const fileName = mimeType.includes('mp4') ? 'voice.m4a' : 'voice.webm';
      const buildPayload = (fileUrl: string): MessagePayload => ({
        type: 'audio',
        fileUrl,
        mimeType,
        duration,
        ...(waveform?.length ? { waveform } : {}),
        fileSize: blob.size,
        fileName,
        ...(currentReply ? { replyTo: currentReply } : {}),
      });
      assertPayloadFits(buildPayload(FILE_URL_PLACEHOLDER));
      const roomHash = await roomIdHash(room.name);
      const roomKey = await getRoomKey(room.name, room.password);
      const mediaKey = await deriveMediaKey(roomKey);
      const encBlob = await encryptBlob(blob, mediaKey);
      encrypting = false;
      if (token !== sendToken) throw new UploadCancelledError();
      if (encBlob.size > cfg.maxUploadBytes) {
        throw new Error(t('composer.voiceTooBig', { limit: formatUploadLimit(cfg.maxUploadBytes) }));
      }

      const fd = new FormData();
      fd.set('kind', 'audio');
      fd.set('room_id', roomHash);
      fd.set('token', room.token);
      fd.set('file', encBlob, 'voice.bin');
      const res = await uploadWithProgress('api.php?action=upload', fd, token);
      if (token !== sendToken) throw new UploadCancelledError();
      const fileUrl = uploadedFileUrl(res);
      const payload = buildPayload(fileUrl);
      assertPayloadFits(payload);
      onClearReply();
      await messagesStore.sendMessage(roomName, payload);
      onSent();
    } catch (err) {
      handleRefreshingError(err);
      if (token === sendToken) {
        if (!isUploadCancelled(err)) toastsStore.show(errorMessage(err, t('composer.voiceUploadFailed')), 'error');
      }
    } finally {
      if (token === sendToken) {
        encrypting = false;
        uploading = false;
        uploadProgress = 0;
      }
    }
  }

  function wrapSelection(before: string, after: string, placeholder = '') {
    if (!textareaEl) return;
    const start = textareaEl.selectionStart ?? text.length;
    const end = textareaEl.selectionEnd ?? text.length;
    const selected = text.slice(start, end);
    const inner = selected || placeholder;
    text = text.slice(0, start) + before + inner + after + text.slice(end);
    onInput();
    requestAnimationFrame(() => {
      if (!textareaEl) return;
      textareaEl.focus();
      if (selected && placeholder && before === '[') {
        const urlStart = start + before.length + selected.length + 2;
        textareaEl.setSelectionRange(urlStart, urlStart + 3);
      } else if (selected) {
        textareaEl.setSelectionRange(start + before.length, start + before.length + selected.length);
      } else {
        const pos = start + before.length;
        textareaEl.setSelectionRange(pos, pos + placeholder.length);
      }
    });
  }

  function onKeydown(e: KeyboardEvent) {
    if (readOnly) return;
    if ((e.ctrlKey || e.metaKey) && !e.altKey) {
      const k = (e.key ?? '').toLowerCase();
      if (k === 'b') {
        e.preventDefault();
        wrapSelection('**', '**');
        return;
      }
      if (k === 'i') {
        e.preventDefault();
        wrapSelection('*', '*');
        return;
      }
      if (k === 'e') {
        e.preventDefault();
        wrapSelection('`', '`');
        return;
      }
      if (k === 'k' && e.shiftKey) {
        e.preventDefault();
        wrapSelection('[', '](url)', t('composer.linkPlaceholder'));
        return;
      }
    }
    if (e.key === 'Enter' && !e.shiftKey && settingsStore.value.enterToSend) {
      if (e.isComposing || e.keyCode === 229) return;
      e.preventDefault();
      void send();
    }
  }

  function onPaste(e: ClipboardEvent) {
    if (readOnly) return;
    const img = Array.from(e.clipboardData?.items ?? []).find((i) => i.type.startsWith('image/'));
    if (img) {
      const file = img.getAsFile();
      if (file) {
        e.preventDefault();
        stageFile(file);
      }
    }
  }

  $effect(() => {
    if (typeof window === 'undefined') return;
    const onOnline = () => {
      if (pendingQueue.length === 0 || uploading || readOnly || overBudget) return;
      if (typeof navigator !== 'undefined' && navigator.onLine === false) return;
      void send();
    };
    window.addEventListener('online', onOnline);
    return () => window.removeEventListener('online', onOnline);
  });
</script>

<div class="composer-wrap">
  {#if readOnly}
    <div class="readonly-bar" role="status">
      {t('composer.readOnly')}
    </div>
  {:else}
  {#if replyTo}
    <div class="reply-bar">
      <div class="reply-info" dir="auto">
        <span class="reply-label">{t('composer.replyingTo', { sender: replyTo.sender })}</span>
        <span class="reply-snippet">{replyTo.text}</span>
      </div>
      <button class="icon-btn" onclick={onClearReply} title={t('composer.cancelReply')} aria-label={t('composer.cancelReply')}>
        <Icon name="close" size={16} />
      </button>
    </div>
  {/if}

  {#if pendingQueue.length > 0}
    {#each pendingQueue as item, idx (item.id)}
      <div class="upload-tray">
        {#if item.preview}
          <img src={item.preview} alt={t('composer.preview')} class="tray-thumb" />
        {:else}
          <div class="tray-thumb tray-file-badge">{item.file.name.split('.').pop()?.toUpperCase() || t('message.fileBadgeFallback')}</div>
        {/if}
        <div class="tray-meta">
          <div class="tray-name">{item.file.name}</div>
          <div class="tray-sub">
            {#if uploading && idx === 0}
              {t('composer.uploading', { progress: uploadProgress })}
            {:else}
              {t('composer.readyToSend', { size: formatBytes(item.file.size) })}
            {/if}
          </div>
          {#if uploading && idx === 0}
            <div class="tray-progress">
              <div class="tray-progress-fill" style="width: {uploadProgress}%"></div>
            </div>
          {/if}
        </div>
        <button
          type="button"
          class="icon-btn tray-cancel"
          onclick={() => removeQueuedFile(item.id)}
          title={uploading && idx === 0 ? t('composer.cancelUpload') : t('composer.removeAttachment')}
          aria-label={uploading && idx === 0 ? t('composer.cancelUpload') : t('composer.removeAttachment')}
        >
          <Icon name="close" size={16} />
        </button>
      </div>
    {/each}
  {/if}

  {#if emojiOpen}
    <EmojiPicker onSelect={insertEmoji} />
  {/if}

  {#if recording}
    <VoiceRecorder
      maxSeconds={120}
      onSend={(blob, mime, dur, waveform) => void sendVoiceNote(blob, mime, dur, waveform)}
      onCancel={() => (recording = false)}
    />
  {:else}
    <div class="composer">
      <input
        bind:this={fileInput}
        type="file"
        accept={acceptAttr}
        multiple
        hidden
        onchange={(e) => {
          const files = (e.target as HTMLInputElement).files;
          if (files && files.length > 0) stageFiles(files);
          (e.target as HTMLInputElement).value = '';
        }}
      />
      <button
        type="button"
        class="icon-btn"
        disabled={uploading || !uploadsEnabled}
        onclick={() => fileInput?.click()}
        title={uploadsEnabled ? t('composer.attach', { types: allowedLabels.join(', ') }) : t('composer.uploadsDisabled')}
        aria-label={uploadsEnabled ? t('composer.attach', { types: allowedLabels.join(', ') }) : t('composer.uploadsDisabled')}
      >
        <Icon name="paperclip" size={22} />
      </button>

      <div class="composer-box">
        <textarea
          bind:this={textareaEl}
          rows="1"
          dir="auto"
          autocomplete="off"
          autocorrect="on"
          autocapitalize="sentences"
          spellcheck={true}
          disabled={uploading}
          placeholder={encrypting ? t('composer.placeholderEncrypting') : uploading ? t('composer.placeholderUploading', { progress: uploadProgress }) : pendingFile ? t('composer.placeholderCaption') : t('composer.placeholderMessage')}
          bind:value={text}
          onfocus={() => (wasFocused = true)}
          onblur={() => (wasFocused = false)}
          oninput={onInput}
          onkeydown={onKeydown}
          onpaste={onPaste}
        ></textarea>
        {#if showCounter}
          <span
            class="char-counter"
            class:near-limit={overBudget || payloadBytes > plaintextBudget * 0.92}
            title={t('composer.byteBudget')}
          >
            {payloadBytes}/{plaintextBudget} B
          </span>
        {/if}
      </div>

      <button
        type="button"
        class="icon-btn"
        class:emoji-active={emojiOpen}
        onmousedown={(e) => e.preventDefault()}
        onclick={toggleEmojiBar}
        title={t('composer.emoji')}
        aria-label={t('composer.toggleEmoji')}
        aria-pressed={emojiOpen}
      >
        <Icon name="smile" size={22} />
      </button>

      {#if hasContent}
        <button
          type="button"
          class="icon-btn send-btn"
          disabled={!canSend}
          onmousedown={(e) => e.preventDefault()}
          onclick={() => void send()}
          aria-label={t('composer.sendMessage')}
          title={t('composer.send')}
        >
          <Icon name="send" size={22} />
        </button>
      {:else if voiceEnabled}
        <button
          type="button"
          class="icon-btn mic-btn"
          disabled={uploading}
          onclick={() => (recording = true)}
          aria-label={t('composer.recordVoice')}
          title={t('composer.voiceMessage')}
        >
          <Icon name="mic" size={22} />
        </button>
      {/if}
    </div>
  {/if}
  {/if}
</div>

<style>
  .composer-wrap {
    background: var(--bg-surface);
    border-top: 1px solid var(--border);
    padding-bottom: env(safe-area-inset-bottom, 0px);
  }
  .readonly-bar {
    padding: 14px 16px;
    text-align: center;
    color: var(--text-secondary);
    font-size: 0.9em;
    font-weight: 600;
  }
  .reply-bar {
    display: flex;
    align-items: center;
    justify-content: space-between;
    padding: 6px 14px;
    border-bottom: 1px solid var(--border);
    background: var(--bg-surface);
  }
  .reply-info {
    display: flex;
    flex-direction: column;
    min-width: 0;
    border-inline-start: 3px solid var(--accent);
    padding-inline-start: 8px;
  }
  .reply-label { font-size: 0.78em; font-weight: 700; color: var(--accent); }
  .reply-snippet {
    font-size: 0.82em;
    color: var(--text-hint);
    white-space: nowrap;
    overflow: hidden;
    text-overflow: ellipsis;
  }
  .upload-tray {
    display: flex;
    align-items: center;
    gap: 10px;
    padding: 8px 14px;
    border-bottom: 1px solid var(--border);
    background: var(--bg-surface);
  }
  .tray-thumb {
    width: 48px;
    height: 48px;
    border-radius: var(--radius-sm);
    object-fit: cover;
    border: 1px solid var(--border);
    flex-shrink: 0;
  }
  .tray-file-badge {
    display: grid;
    place-items: center;
    background: var(--bg-sidebar);
    color: var(--accent);
    font-size: 0.7em;
    font-weight: 700;
  }
  .tray-meta {
    flex: 1;
    min-width: 0;
    display: flex;
    flex-direction: column;
    gap: 2px;
  }
  .tray-name {
    font-size: 0.86em;
    font-weight: 600;
    white-space: nowrap;
    overflow: hidden;
    text-overflow: ellipsis;
  }
  .tray-sub {
    font-size: 0.76em;
    color: var(--text-hint);
  }
  .tray-progress {
    height: 3px;
    border-radius: 0;
    background: var(--border);
    overflow: hidden;
    margin-top: 2px;
  }
  .tray-progress-fill {
    height: 100%;
    background: var(--accent);
    transition: width 120ms linear;
  }
  .tray-cancel {
    flex-shrink: 0;
  }
  .composer {
    display: flex;
    align-items: flex-end;
    gap: 2px;
    padding: 5px 8px;
    min-height: 48px;
    background: var(--bg-surface);
  }
  .composer-box {
    flex: 1;
    display: flex;
    align-items: flex-end;
    gap: 6px;
    background: transparent;
    border: none;
    border-radius: 0;
    padding: 0 4px;
    min-width: 0;
  }
  textarea {
    flex: 1;
    resize: none;
    border: none;
    background: transparent;
    padding: 9px 6px;
    max-height: 140px;
    line-height: 1.4;
    font-size: 0.96em;
    outline: none;
    color: var(--text-main);
  }
  textarea::placeholder {
    color: var(--text-hint);
  }
  .char-counter {
    font-size: 0.72em;
    color: var(--text-hint);
    padding-bottom: 10px;
    flex-shrink: 0;
    white-space: nowrap;
  }
  .char-counter.near-limit {
    color: var(--danger);
    font-weight: 600;
  }
  .icon-btn {
    width: 38px;
    height: 38px;
    display: grid;
    place-items: center;
    border: none;
    background: transparent;
    color: var(--text-hint);
    padding: 0;
    flex-shrink: 0;
    cursor: pointer;
    border-radius: 0;
    transition: color var(--dur-fast), transform var(--dur-fast);
  }
  .icon-btn:hover:not(:disabled) {
    color: var(--text-main);
  }
  .icon-btn:disabled {
    opacity: 0.4;
    cursor: default;
  }
  .icon-btn:active:not(:disabled) {
    transform: scale(0.9);
  }
  .emoji-active {
    color: var(--accent, #2aabee);
  }
  .send-btn {
    color: var(--accent, #2aabee);
  }
  .send-btn:hover:not(:disabled) {
    color: var(--accent, #2aabee);
    opacity: 0.85;
  }
  .mic-btn {
    color: var(--text-hint);
  }
</style>
