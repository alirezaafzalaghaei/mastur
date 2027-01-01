<script lang="ts">
  import { untrack } from 'svelte';
  import type { ChatMessage, ReplyRef } from '../../core/types';
  import { dateKey, formatDateHeader, formatTime } from '../../core/dateFormat';
  import {
    formatTtlLabel,
    formatUploadLimit,
    uploadTypeLabels,
  } from '../../core/config';
  import {
    getCachedRoomSenders,
    getRoomSenderEmojis,
    hasFetchedRoomMembers,
    roomBackdropColor,
  } from '../../core/colors';
  import RoomAvatar from '../shared/RoomAvatar.svelte';
  import { resolveTheme } from '../../core/settings';
  import { matchesQuery } from '../../core/search';
  import { swipeBack } from '../../actions/swipeBack';
  import { copyToClipboard } from '../../core/utils';
  import { appStore } from '../../state/app.svelte';
  import { configStore } from '../../state/config.svelte';
  import { lockSession } from '../../state/session';
  import { messagesStore, formatMessagePreview } from '../../state/messages.svelte';
  import { draftsStore } from '../../state/drafts.svelte';
  import { roomsStore } from '../../state/rooms.svelte';
  import { settingsStore } from '../../state/settings.svelte';
  import { modalsStore } from '../../state/modals.svelte';
  import { toastsStore } from '../../state/toasts.svelte';
  import Icon from '../icons/Icon.svelte';
  import MessageBubble from './MessageBubble.svelte';
  import Composer from './Composer.svelte';
  import { getLocale, t } from '../../i18n/index.svelte';
  import { formatNumber } from '../../i18n/translate';

  let roomName = $derived(appStore.activeRoom);
  let room = $derived(roomName ? roomsStore.getByName(roomName) : undefined);
  let messages = $derived(roomName ? messagesStore.getForRoom(roomName) : []);
  const cfg = $derived(configStore.value);
  const readOnly = $derived(cfg.readOnly);
  let uploadLabels = $derived(uploadTypeLabels(cfg, getLocale()));
  const uploadLimitLabel = $derived(formatUploadLimit(cfg.maxUploadBytes));
  const uploadsEnabled = $derived(cfg.allowUploads && !readOnly && uploadLabels.length > 0);

  let replyTo = $state<ReplyRef | null>(null);
  let searchOpen = $state(false);
  let searchQuery = $state('');
  let searchRegex = $state(false);
  let activeMatchIdx = $state(0);
  let starredPanelOpen = $state(false);
  let headerMenuOpen = $state(false);
  let scrollEl: HTMLDivElement | undefined = $state();
  let contentEl: HTMLDivElement | undefined = $state();
  let searchInputEl: HTMLInputElement | undefined = $state();
  let composerRef: { stageFile: (file: File) => boolean; stageFiles?: (files: FileList | File[]) => void } | undefined = $state();
  let isDarkTheme = $derived(resolveTheme(settingsStore.value.theme) === 'dark');
  let chatBackdrop = $derived(roomName ? roomBackdropColor(roomName, isDarkTheme) : undefined);
  let dragDepth = $state(0);
  let dragActive = $derived(dragDepth > 0);
  let atBottom = $state(true);
  let loadingRoom = $state(false);
  let initialLastReadId = $state(0);
  let highlightedKey = $state<string | null>(null);
  let newWhileScrolledUp = $state(0);
  let lastSeenMsgCount = $state(0);

  // Keep the view glued to the newest message while content height changes
  // (decrypting images, lazy media, late layout). Only active while the user
  // has not scrolled away from the bottom.
  let stickToBottom = true;
  let smoothScrolling = false;
  let smoothTimer: ReturnType<typeof setTimeout> | undefined;
  let smoothEndHandler: (() => void) | null = null;
  let touchStartY = 0;
  let openSeq = 0;
  let opening = false;
  let olderErrorShown = false;
  let olderAbort: AbortController | null = null;

  function scrollToRoomPosition(r: string) {
    requestAnimationFrame(() => {
      if (!scrollEl || roomName !== r || !stickToBottom) return;
      scrollEl.scrollTop = scrollEl.scrollHeight;
      atBottom = true;
      newWhileScrolledUp = 0;
    });
  }

  function clearSmoothScroll() {
    smoothScrolling = false;
    if (smoothTimer) {
      clearTimeout(smoothTimer);
      smoothTimer = undefined;
    }
    if (smoothEndHandler && scrollEl) {
      scrollEl.removeEventListener('scrollend', smoothEndHandler);
    }
    smoothEndHandler = null;
  }

  function finishSmoothScroll() {
    clearSmoothScroll();
    if (stickToBottom && scrollEl) {
      scrollEl.scrollTop = scrollEl.scrollHeight;
    }
  }

  function cancelAutoScroll() {
    stickToBottom = false;
    clearSmoothScroll();
  }

  let msgCtx = $state<{ msg: ChatMessage; x: number; y: number } | null>(null);

  let allStarred = $derived(starredPanelOpen ? messagesStore.getAllStarred() : []);
  let roomStarredCount = $derived(
    roomName ? messages.filter((m) => m.id > 0 && messagesStore.isStarred(roomName, m.id)).length : 0
  );

  let matchKeys = $derived.by(() => {
    const q = searchQuery.trim();
    if (!q) return [] as string[];
    const keys: string[] = [];
    for (const m of messages) {
      const text = `${m.payload.text ?? m.payload.caption ?? ''} ${m.sender ?? ''}`;
      if (matchesQuery(text, q, searchRegex)) {
        keys.push(m.id > 0 ? `id:${m.id}` : `cid:${m.clientId ?? ''}`);
      }
    }
    return keys;
  });

  let activeMatchKey = $derived(
    matchKeys.length > 0 ? matchKeys[Math.min(activeMatchIdx, matchKeys.length - 1)] : null
  );

  let unreadDividerMsgKey = $derived.by(() => {
    if (!initialLastReadId || messages.length === 0) return null;
    const firstUnread = messages.find((m) => m.id > initialLastReadId && !m.own);
    if (!firstUnread) return null;
    return firstUnread.id > 0 ? `id:${firstUnread.id}` : `cid:${firstUnread.clientId ?? ''}`;
  });

  let dayGroups = $derived.by(() => {
    const groups: Array<{ key: string; label: string; items: ChatMessage[] }> = [];
    for (const m of messages) {
      const k = dateKey(m.ts);
      const last = groups[groups.length - 1];
      if (!last || last.key !== k) {
        groups.push({ key: k, label: formatDateHeader(m.ts, getLocale()), items: [m] });
      } else {
        last.items.push(m);
      }
    }
    return groups;
  });

  let unreadBadgeCount = $derived(Math.max(room?.unread ?? 0, newWhileScrolledUp));

  function msgKey(m: ChatMessage): string {
    return m.id > 0 ? `id:${m.id}` : `cid:${m.clientId ?? ''}`;
  }

  $effect(() => {
    appStore.setReadingRoom(atBottom && roomName ? roomName : null);
  });

  $effect(() => {
    const r = roomName;
    if (!r) {
      openSeq++;
      opening = false;
      olderAbort?.abort();
      olderAbort = null;
      return;
    }
    untrack(() => {
      olderAbort?.abort();
      olderAbort = null;
      replyTo = draftsStore.get(r)?.replyTo ?? null;
      searchOpen = false;
      searchQuery = '';
      activeMatchIdx = 0;
      headerMenuOpen = false;
      msgCtx = null;
      newWhileScrolledUp = 0;
      olderErrorShown = false;
      atBottom = true;
      stickToBottom = true;
      clearSmoothScroll();
      const curRoom = roomsStore.getByName(r);
      initialLastReadId = curRoom?.lastReadId ?? 0;

      const cachedCount = messagesStore.getForRoom(r).length;
      loadingRoom = cachedCount === 0;
      lastSeenMsgCount = cachedCount;

      const seq = ++openSeq;
      opening = true;
      let remaining = 2;
      const settleOpen = () => {
        if (seq !== openSeq || roomName !== r) return;
        remaining -= 1;
        if (remaining <= 0) opening = false;
      };

      scrollToRoomPosition(r);

      void messagesStore.hydrateRoom(r)
        .then(() => {
          if (seq !== openSeq || roomName !== r) return;
          loadingRoom = false;
          lastSeenMsgCount = messagesStore.getForRoom(r).length;
          scrollToRoomPosition(r);
        })
        .catch(() => {
          if (seq === openSeq && roomName === r) loadingRoom = false;
        })
        .finally(settleOpen);
      void messagesStore.fetchLatest(r)
        .then(() => {
          if (seq !== openSeq || roomName !== r) return;
          loadingRoom = false;
          const list = messagesStore.getForRoom(r);
          lastSeenMsgCount = list.length;
          const lastId = list.reduce((max, m) => (m.id > max ? m.id : max), 0);
          if (atBottom) {
            if (lastId > 0) {
              void roomsStore.markRead(r, lastId).catch(() => {});
            } else {
              void roomsStore.markRead(r).catch(() => {});
            }
          }
          scrollToRoomPosition(r);
        })
        .catch(() => {
          if (seq === openSeq && roomName === r) loadingRoom = false;
        })
        .finally(settleOpen);
      void messagesStore.fetchRoomInfo(r);
      if (!hasFetchedRoomMembers(r)) {
        void roomsStore.fetchRoomMembers(r).catch(() => {
          // best effort; retries on next open or explicit members view
        });
      }
    });
  });

  $effect(() => {
    const count = messages.length;
    if (opening) return;
    if (count > lastSeenMsgCount) {
      if (!atBottom) {
        // The message store tracks persisted unread for the active room while
        // the user is scrolled up; no local-only counter is needed here.
      } else if (settingsStore.value.autoScroll) {
        scrollToBottom(true);
      } else {
        stickToBottom = false;
        atBottom = false;
        newWhileScrolledUp += count - lastSeenMsgCount;
      }
      lastSeenMsgCount = count;
    }
  });

  $effect(() => {
    const target = contentEl;
    if (!target || typeof ResizeObserver === 'undefined') return;
    const ro = new ResizeObserver(() => {
      if (!scrollEl || !stickToBottom || smoothScrolling) return;
      const maxTop = scrollEl.scrollHeight - scrollEl.clientHeight;
      if (maxTop > 0 && scrollEl.scrollTop < maxTop - 1) {
        scrollEl.scrollTop = scrollEl.scrollHeight;
      }
    });
    ro.observe(target);
    return () => ro.disconnect();
  });

  $effect(() => {
    if (searchOpen) {
      requestAnimationFrame(() => searchInputEl?.focus());
    }
  });

  $effect(() => {
    void searchQuery;
    activeMatchIdx = matchKeys.length > 0 ? matchKeys.length - 1 : 0;
  });

  function markCurrentRoomRead() {
    if (!roomName) return;
    const list = messagesStore.getForRoom(roomName);
    const lastId = list.reduce((max, m) => (m.id > max ? m.id : max), 0);
    if (lastId > 0) {
      initialLastReadId = lastId;
      void roomsStore.markRead(roomName, lastId).catch(() => {});
    } else {
      void roomsStore.markRead(roomName).catch(() => {});
    }
  }

  function scrollToBottom(smooth = true) {
    newWhileScrolledUp = 0;
    atBottom = true;
    stickToBottom = true;
    markCurrentRoomRead();
    requestAnimationFrame(() => {
      if (!scrollEl) return;
      if (!smooth) {
        scrollEl.scrollTop = scrollEl.scrollHeight;
        return;
      }
      clearSmoothScroll();
      smoothScrolling = true;
      smoothEndHandler = finishSmoothScroll;
      scrollEl.addEventListener('scrollend', smoothEndHandler, { once: true });
      smoothTimer = setTimeout(finishSmoothScroll, 800);
      scrollEl.scrollTo({
        top: scrollEl.scrollHeight,
        behavior: 'smooth',
      });
    });
  }

  function onScroll() {
    if (!scrollEl) return;
    const isBottom = scrollEl.scrollHeight - scrollEl.scrollTop - scrollEl.clientHeight < 120;
    atBottom = isBottom;
    if (isBottom) {
      stickToBottom = true;
      newWhileScrolledUp = 0;
      markCurrentRoomRead();
    }
    if (
      scrollEl.scrollTop < 60 &&
      roomName &&
      messagesStore.hasMore(roomName) &&
      !messagesStore.isLoadingOlder(roomName)
    ) {
      const prevH = scrollEl.scrollHeight;
      const controller = new AbortController();
      olderAbort?.abort();
      olderAbort = controller;
      void messagesStore.fetchOlder(roomName, controller.signal)
        .then((added) => {
          if (added > 0 && scrollEl) {
            requestAnimationFrame(() => {
              if (scrollEl) scrollEl.scrollTop = scrollEl.scrollHeight - prevH;
            });
          }
        })
        .catch(() => {
          if (controller.signal.aborted) return;
          if (!olderErrorShown) {
            olderErrorShown = true;
            toastsStore.show(t('chat.couldNotLoadOlder'), 'error', 2200);
          }
        })
        .finally(() => {
          if (olderAbort === controller) olderAbort = null;
        });
    }
  }

  function jumpSearch(delta: number) {
    if (matchKeys.length === 0) return;
    activeMatchIdx = (activeMatchIdx + delta + matchKeys.length) % matchKeys.length;
    const key = matchKeys[activeMatchIdx];
    scrollToKey(key);
  }

  function scrollToKey(key: string) {
    cancelAutoScroll();
    requestAnimationFrame(() => {
      if (!scrollEl) return;
      const selector = key.startsWith('id:')
        ? `[data-msg-id="${key.slice(3)}"]`
        : `[data-client-id="${key.slice(4)}"]`;
      const el = scrollEl.querySelector(selector) as HTMLElement | null;
      if (el) {
        el.scrollIntoView({ behavior: 'smooth', block: 'center' });
        highlightedKey = key;
        setTimeout(() => {
          if (highlightedKey === key) highlightedKey = null;
        }, 1500);
      }
    });
  }

  function jumpToMessage(id: number, clientId?: string) {
    if (id > 0) scrollToKey(`id:${id}`);
    else if (clientId) scrollToKey(`cid:${clientId}`);
  }

  function jumpToStarred(targetRoom: string, msg: ChatMessage) {
    starredPanelOpen = false;
    if (targetRoom !== roomName) {
      appStore.setActiveRoom(targetRoom);
      setTimeout(() => jumpToMessage(msg.id, msg.clientId), 250);
    } else {
      jumpToMessage(msg.id, msg.clientId);
    }
  }

  function persistReply(next: ReplyRef | null) {
    if (!roomName) return;
    const draft = draftsStore.get(roomName);
    if (draft || next) draftsStore.set(roomName, draft?.text ?? '', next);
  }

  function clearReply() {
    replyTo = null;
    persistReply(null);
  }

  function restoreReply(next: ReplyRef | null) {
    replyTo = next;
    persistReply(next);
  }

  function startReply(msg: ChatMessage) {
    if (readOnly) return;
    replyTo = {
      id: msg.id,
      clientId: msg.clientId,
      sender: msg.sender,
      text: formatMessagePreview(msg.payload, false).slice(0, 120),
    };
    persistReply(replyTo);
    scrollToKey(msgKey(msg));
  }

  function cycleReply(direction: 'up' | 'down') {
    if (!roomName || messages.length === 0) return;
    if (!replyTo) {
      if (direction === 'up') {
        startReply(messages[messages.length - 1]);
      }
      return;
    }
    const idx = messages.findIndex((m) =>
      replyTo && (replyTo.id ?? 0) > 0 ? m.id === replyTo.id : m.clientId === replyTo?.clientId
    );
    if (idx === -1) {
      startReply(messages[messages.length - 1]);
      return;
    }
    const nextIdx = direction === 'up' ? idx - 1 : idx + 1;
    if (nextIdx < 0) return;
    if (nextIdx >= messages.length) {
      clearReply();
      return;
    }
    startReply(messages[nextIdx]);
  }

  function openMsgContext(e: MouseEvent | PointerEvent, msg: ChatMessage) {
    const menuW = 196;
    const menuH = 260;
    const x = Math.min(Math.max(8, e.clientX), window.innerWidth - menuW - 8);
    const y = Math.min(Math.max(8, e.clientY), window.innerHeight - menuH - 8);
    msgCtx = { msg, x, y };
  }

  function copyMessageText(msg: ChatMessage) {
    const text = msg.payload.text ?? msg.payload.caption ?? '';
    if (!text) return;
    void copyToClipboard(text).then((ok) => {
      toastsStore.show(
        ok ? t('chat.messageCopied') : t('common.copyFailed'),
        ok ? 'success' : 'error',
        1500
      );
    });
  }

  function showMessageInfo(msg: ChatMessage) {
    const statusLabel = msg.status === 'failed' ? t('chat.statusFailed') : msg.status === 'pending' ? t('chat.statusPending') : t('chat.statusSent');
    const locale = getLocale();
    toastsStore.show(
      t('chat.messageInfoToast', {
        sender: msg.sender,
        date: formatDateHeader(msg.ts, locale),
        time: formatTime(msg.ts, settingsStore.value.timeFormat, locale),
        status: statusLabel,
        id: msg.id > 0 ? t('chat.messageInfoId', { id: formatNumber(msg.id, locale, { useGrouping: false }) }) : '',
      }),
      'info',
      3500
    );
  }

  function markRoomRead() {
    if (!roomName || !room) return;
    const last = messages[messages.length - 1];
    void roomsStore.updateRoom(roomName, {
      unread: 0,
      ...(last?.id ? { lastReadId: last.id } : {}),
    }).catch(() => {});
    initialLastReadId = last?.id ?? 0;
    newWhileScrolledUp = 0;
    headerMenuOpen = false;
  }

  function leaveCurrent() {
    headerMenuOpen = false;
    if (!roomName) return;
    modalsStore.open('leaveRoom', { roomName });
  }

  function hasFiles(e: DragEvent): boolean {
    return Array.from(e.dataTransfer?.types ?? []).includes('Files');
  }

  function onDragEnter(e: DragEvent) {
    if (!roomName || !uploadsEnabled || !hasFiles(e)) return;
    e.preventDefault();
    dragDepth += 1;
  }

  function onDragOver(e: DragEvent) {
    if (!roomName || !uploadsEnabled || !hasFiles(e)) return;
    e.preventDefault();
    if (e.dataTransfer) e.dataTransfer.dropEffect = 'copy';
  }

  function onDragLeave(e: DragEvent) {
    if (!hasFiles(e)) return;
    dragDepth = Math.max(0, dragDepth - 1);
  }

  function onDrop(e: DragEvent) {
    dragDepth = 0;
    if (!roomName || !uploadsEnabled || !hasFiles(e)) return;
    e.preventDefault();
    const files = e.dataTransfer?.files;
    if (!files || files.length === 0) return;
    if (composerRef?.stageFiles) composerRef.stageFiles(files);
    else composerRef?.stageFile(files[0]);
  }
</script>

<svelte:window
  onclick={() => {
    headerMenuOpen = false;
    msgCtx = null;
  }}
  onkeydown={(e) => {
    const mod = e.ctrlKey || e.metaKey;
    const key = (e.key ?? '').toLowerCase();
    const target = e.target as HTMLElement | null;
    const isEditable = Boolean(
      target &&
        (target.tagName === 'INPUT' ||
          target.tagName === 'TEXTAREA' ||
          target.tagName === 'SELECT' ||
          target.isContentEditable)
    );
    if (
      !mod &&
      !e.altKey &&
      !isEditable &&
      (e.key === 'PageUp' || e.key === 'Home' || e.key === 'ArrowUp' || (e.key === ' ' && e.shiftKey))
    ) {
      cancelAutoScroll();
    }
    if (e.key === 'Escape' && !e.defaultPrevented && !modalsStore.top) {
      if (headerMenuOpen || msgCtx) {
        headerMenuOpen = false;
        msgCtx = null;
        return;
      }
      if (starredPanelOpen) starredPanelOpen = false;
      else if (searchOpen) {
        searchQuery = '';
        searchOpen = false;
      } else if (replyTo) {
        clearReply();
      } else if (roomName) {
        appStore.setActiveRoom(null);
        appStore.showMobileList();
        requestAnimationFrame(() => {
          const sidebarEl = document.querySelector<HTMLElement>(
            '.sidebar input[type="search"], .sidebar .search-input, .sidebar .room-item-wrap, .sidebar'
          );
          sidebarEl?.focus();
        });
      }
      return;
    }
    if (mod && e.key === 'ArrowUp' && roomName) {
      e.preventDefault();
      cycleReply('up');
    } else if (mod && e.key === 'ArrowDown' && roomName) {
      e.preventDefault();
      cycleReply('down');
    } else if (mod && key === 'f' && roomName) {
      e.preventDefault();
      searchOpen = true;
      requestAnimationFrame(() => searchInputEl?.focus());
    } else if (mod && e.key === ',') {
      e.preventDefault();
      modalsStore.open('settings');
    } else if (mod && e.shiftKey && key === 'l') {
      e.preventDefault();
      lockSession();
      toastsStore.show(t('common.appLocked'), 'info');
    } else if (mod && key === 'm' && roomName) {
      e.preventDefault();
      markRoomRead();
      toastsStore.show(t('chat.markedAsRead'), 'success', 1200);
    }
  }}
/>

<main
  class="chat-pane"
  style:background-color={chatBackdrop}
  ondragenter={onDragEnter}
  ondragover={onDragOver}
  ondragleave={onDragLeave}
  ondrop={onDrop}
  use:swipeBack={{ enabled: true, onBack: () => appStore.showMobileList() }}
>
  {#if roomName && room}
    <header class="chat-header">
      <button class="icon-btn mobile-back" onclick={() => appStore.showMobileList()} title={t('common.back')} aria-label={t('common.back')}>
        <Icon name="back" size={20} />
      </button>
      <button
        type="button"
        class="room-info-btn"
        onclick={() => modalsStore.open('members', { roomName })}
        title={t('chat.viewMembers')}
      >
        <div class="room-header-row">
          <RoomAvatar
            name={room.name}
            emojis={(() => {
              void roomsStore.avatarCacheVersion;
              const live = [
                ...messagesStore.getForRoom(room.name).map((m) => m.sender),
                ...(room.lastMessageSender ? [room.lastMessageSender] : []),
              ];
              const cached = getCachedRoomSenders(room.name);
              return getRoomSenderEmojis(
                cached.length > 0 ? cached : live,
                appStore.profile?.name,
                appStore.profile?.emoji,
                room.name
              );
            })()}
            size={38}
            ttlMinutes={room.ttlMinutes}
          />
          <div class="header-meta">
            <div class="room-title" dir="auto">
              <span class="room-hash" aria-hidden="true">#</span> {room.name}
              {#if room.muted}
                <span class="header-muted" title={t('chat.mutedRoom')}><Icon name="bell-off" size={13} /></span>
              {/if}
            </div>
            {#if typeof room.ttlMinutes === 'number'}
              <div class="room-sub">{t('chat.lifespan', { label: formatTtlLabel(room.ttlMinutes, getLocale()) })}</div>
            {/if}
          </div>
        </div>
      </button>
      <div class="header-actions">
        <button
          class="icon-btn"
          class:active-filter={searchOpen}
          onclick={() => (searchOpen = !searchOpen)}
          title={t('chat.searchInChat')}
          aria-label={t('chat.search')}
          aria-pressed={searchOpen}
        >
          <Icon name="search" size={18} />
        </button>
        <button
          class="icon-btn"
          class:active-filter={starredPanelOpen}
          onmousedown={(e) => e.preventDefault()}
          onclick={() => (starredPanelOpen = !starredPanelOpen)}
          title={t('chat.starredInRoom', { count: roomStarredCount })}
          aria-label={t('chat.starredMessages')}
          aria-pressed={starredPanelOpen}
        >
          <Icon name="star" size={18} />
        </button>
        <div class="more-wrap">
          <button
            class="icon-btn"
            onmousedown={(e) => e.preventDefault()}
            onclick={(e) => {
              e.stopPropagation();
              headerMenuOpen = !headerMenuOpen;
            }}
            title={t('chat.moreOptions')}
            aria-label={t('chat.moreOptions')}
            aria-expanded={headerMenuOpen}
          >
            <Icon name="more" size={18} />
          </button>
          {#if headerMenuOpen}
            <!-- svelte-ignore a11y_click_events_have_key_events -->
            <!-- svelte-ignore a11y_no_static_element_interactions -->
            <div class="header-menu" onclick={(e) => e.stopPropagation()}>
              <button type="button" onclick={() => { headerMenuOpen = false; modalsStore.open('members', { roomName }); }}>
                <Icon name="users" size={16} />
                <span>{t('chat.roomMembers')}</span>
              </button>
              <button type="button" onclick={() => { headerMenuOpen = false; starredPanelOpen = true; }}>
                <Icon name="star" size={16} />
                <span>{t('chat.starredMessages')}</span>
              </button>
              <button type="button" onclick={() => { headerMenuOpen = false; modalsStore.open('qr'); }}>
                <Icon name="qr" size={16} />
                <span>{t('chat.shareQr')}</span>
              </button>
              <button type="button" onclick={markRoomRead}>
                <Icon name="check-check" size={16} />
                <span>{t('chat.markAsRead')}</span>
              </button>
              <div class="menu-sep"></div>
              <button type="button" class="danger-item" onclick={leaveCurrent}>
                <Icon name="trash" size={16} />
                <span>{t('chat.leaveRoom')}</span>
              </button>
            </div>
          {/if}
        </div>
      </div>
    </header>

    {#if searchOpen}
      <div class="search-bar">
        <Icon name="search" size={16} />
        <input
          bind:this={searchInputEl}
          type="text"
          placeholder={searchRegex ? t('chat.searchRegexPlaceholder') : t('chat.searchPlaceholder')}
          bind:value={searchQuery}
          onkeydown={(e) => {
            if (e.key === 'Enter') {
              e.preventDefault();
              jumpSearch(e.shiftKey ? -1 : 1);
            } else if (e.key === 'Escape') {
              e.preventDefault();
              e.stopPropagation();
              if (searchQuery) {
                searchQuery = '';
              } else {
                searchOpen = false;
              }
            }
          }}
        />
        {#if searchQuery.trim()}
          <span class="search-count">
            {#if matchKeys.length === 0}
              0 / 0
            {:else}
              {activeMatchIdx + 1} / {matchKeys.length}
            {/if}
          </span>
        {/if}
        <button
          type="button"
          class="regex-btn"
          class:active={searchRegex}
          title={searchRegex ? t('chat.regexEnabled') : t('chat.enableRegex')}
          aria-label={t('chat.toggleRegex')}
          aria-pressed={searchRegex}
          onclick={() => (searchRegex = !searchRegex)}
        >
          .*
        </button>
        <button class="icon-btn" onclick={() => jumpSearch(-1)} disabled={matchKeys.length === 0} title={t('chat.prevMatch')} aria-label={t('chat.prevMatch')}>
          <Icon name="up" size={16} />
        </button>
        <button class="icon-btn" onclick={() => jumpSearch(1)} disabled={matchKeys.length === 0} title={t('chat.nextMatch')} aria-label={t('chat.nextMatch')}>
          <Icon name="down" size={16} />
        </button>
        <button class="icon-btn" onclick={() => { searchQuery = ''; searchOpen = false; }} title={t('chat.closeSearch')} aria-label={t('chat.closeSearch')}>
          <Icon name="close" size={16} />
        </button>
      </div>
    {/if}

    <!-- svelte-ignore a11y_no_static_element_interactions -->
    <div
      class="messages-scroll"
      bind:this={scrollEl}
      onscroll={onScroll}
      onwheel={(e) => {
        if (e.deltaY < 0) cancelAutoScroll();
      }}
      ontouchstart={(e) => {
        touchStartY = e.touches[0]?.clientY ?? 0;
      }}
      ontouchmove={(e) => {
        if ((e.touches[0]?.clientY ?? 0) > touchStartY) cancelAutoScroll();
      }}
      onpointerdown={(e) => {
        if (!scrollEl || e.target !== scrollEl) return;
        const rect = scrollEl.getBoundingClientRect();
        if (e.clientX - rect.left >= scrollEl.clientWidth) cancelAutoScroll();
      }}
    >
      <div class="messages-inner" bind:this={contentEl}>
      {#if roomName && messagesStore.isLoadingOlder(roomName)}
        <div class="loading-older">{t('chat.loadingOlder')}</div>
      {/if}

      {#if loadingRoom && messages.length === 0}
        <div class="skeleton-wrap" aria-label={t('chat.loadingMessages')}>
          {#each [1, 2, 3, 4, 5] as n (n)}
            <div class="skel-row" class:own={n % 2 === 0}>
              <div class="skel-bubble" style="width: {n % 3 === 0 ? '42%' : n % 2 === 0 ? '56%' : '34%'}"></div>
            </div>
          {/each}
        </div>
      {:else}
        {#each dayGroups as group (group.key)}
          <section class="day-group">
            <div class="date-pill-wrap">
              <span class="date-pill">{group.label}</span>
            </div>
            {#each group.items as msg (msg.clientId || (msg.id > 0 ? msg.id : msg.ts))}
              {@const key = msgKey(msg)}
              {#if unreadDividerMsgKey === key}
                <div class="unread-divider">
                  <span>{t('chat.unreadMessages')}</span>
                </div>
              {/if}
              <MessageBubble
                {msg}
                isOwn={msg.own === true}
                {searchQuery}
                isActiveMatch={activeMatchKey === key}
                isHighlighted={highlightedKey === key}
                onReply={startReply}
                onJumpToMessage={jumpToMessage}
                onContextMenu={openMsgContext}
              />
            {/each}
          </section>
        {:else}
          <div class="empty-chat">
            <p>{t('chat.noMessages')}</p>
          </div>
        {/each}
      {/if}
      </div>
    </div>

    {#if starredPanelOpen}
      <aside class="starred-drawer" aria-label={t('chat.starredMessages')}>
        <div class="starred-head">
          <div class="starred-title">
            <Icon name="star" size={16} />
            <span>{t('chat.starredTitle', { count: allStarred.length })}</span>
          </div>
          <button class="icon-btn" onclick={() => (starredPanelOpen = false)} title={t('chat.closeStarred')} aria-label={t('chat.closeStarred')}>
            <Icon name="close" size={16} />
          </button>
        </div>
        <div class="starred-list">
          {#each allStarred as item (`${item.room}#${item.msg.id}`)}
            <button type="button" class="starred-item" onclick={() => jumpToStarred(item.room, item.msg)}>
              <div class="starred-meta">
                <span class="starred-room">{item.room}</span>
                <span class="starred-time">{formatDateHeader(item.msg.ts, getLocale())}</span>
              </div>
              <div class="starred-sender">{item.msg.sender}</div>
              <div class="starred-text" dir="auto">
                {formatMessagePreview(item.msg.payload, true)}
              </div>
            </button>
          {:else}
            <div class="starred-empty">
              <p>{t('chat.noStarredTitle')}</p>
              <span>{t('chat.noStarredSub')}</span>
            </div>
          {/each}
        </div>
      </aside>
    {/if}

    {#if !atBottom}
      <button class="jump-bottom" onmousedown={(e) => e.preventDefault()} onclick={() => scrollToBottom(true)} aria-label={t('chat.jumpToBottom')}>
        <Icon name="down" size={20} />
        {#if unreadBadgeCount > 0}
          <span class="scroll-badge">{unreadBadgeCount > 99 ? '99+' : unreadBadgeCount}</span>
        {/if}
      </button>
    {/if}

    {#if msgCtx}
      <!-- svelte-ignore a11y_click_events_have_key_events -->
      <!-- svelte-ignore a11y_no_static_element_interactions -->
      <div
        class="ctx-menu"
        style="left: {msgCtx.x}px; top: {msgCtx.y}px;"
        onclick={(e) => e.stopPropagation()}
      >
        <button type="button" onclick={() => { startReply(msgCtx!.msg); msgCtx = null; }}>
          <Icon name="reply" size={15} />
          <span>{t('chat.reply')}</span>
        </button>
        {#if msgCtx.msg.payload.text || msgCtx.msg.payload.caption}
          <button type="button" onclick={() => { copyMessageText(msgCtx!.msg); msgCtx = null; }}>
            <Icon name="copy" size={15} />
            <span>{t('chat.copyText')}</span>
          </button>
        {/if}
        {#if msgCtx.msg.id > 0}
          {@const isStarred = messagesStore.isStarred(msgCtx.msg.room, msgCtx.msg.id)}
          <button type="button" onclick={() => { messagesStore.toggleStar(msgCtx!.msg.room, msgCtx!.msg.id); msgCtx = null; }}>
            <Icon name="star" size={15} />
            <span>{isStarred ? t('chat.unstar') : t('chat.star')}</span>
          </button>
        {/if}
        {#if msgCtx.msg.status === 'failed'}
          <button type="button" onclick={() => { void messagesStore.retryMessage(msgCtx!.msg.room, msgCtx!.msg); msgCtx = null; }}>
            <Icon name="refresh" size={15} />
            <span>{t('chat.retrySend')}</span>
          </button>
          {#if msgCtx.msg.clientId && msgCtx.msg.id === 0}
            <button type="button" onclick={() => { void messagesStore.discardMessage(msgCtx!.msg.room, msgCtx!.msg); msgCtx = null; }}>
              <Icon name="trash" size={15} />
              <span>{t('chat.discardFailed')}</span>
            </button>
          {/if}
        {/if}
        <div class="menu-sep"></div>
        <button type="button" onclick={() => { showMessageInfo(msgCtx!.msg); msgCtx = null; }}>
          <Icon name="info" size={15} />
          <span>{t('chat.messageInfo')}</span>
        </button>
      </div>
    {/if}

    {#if dragActive && uploadsEnabled}
      <div class="drop-overlay" aria-hidden="true">
        <div class="drop-card">
          <Icon name="paperclip" size={28} />
          <b>{t('chat.dropFiles')}</b>
          <span>{t('chat.dropFilesSub', { types: uploadLabels.join(', '), limit: uploadLimitLabel })}</span>
        </div>
      </div>
    {/if}

    <Composer
      bind:this={composerRef}
      {roomName}
      {replyTo}
      onClearReply={clearReply}
      onRestoreReply={restoreReply}
      onSent={() => scrollToBottom(true)}
    />
  {:else}
    <div class="placeholder">
      <div class="welcome-card">
        <div class="icon-disc" aria-hidden="true">
          <Icon name="shield" size={28} />
        </div>
        <h2>{appStore.profile?.name ? t('chat.welcomeNamed', { name: appStore.profile.name }) : t('chat.welcome')}</h2>
        <p>{t('chat.welcomeBody')}</p>
        <ul class="welcome-tips">
          <li><b>{t('chat.welcomeTip1Title')}</b> {t('chat.welcomeTip1Body')}</li>
          <li><b>{t('chat.welcomeTip2Title')}</b> {t('chat.welcomeTip2Body')}</li>
          <li><b>{t('chat.welcomeTip3Title')}</b> {t('chat.welcomeTip3Body')}</li>
        </ul>
      </div>
    </div>
  {/if}
</main>

<style>
  .chat-pane {
    position: relative;
    flex: 1;
    height: 100%;
    display: flex;
    flex-direction: column;
    min-width: 0;
    background-color: var(--bg-chat);
    background-image: var(--bg-chat-pattern);
    background-size: 260px 260px;
    background-repeat: repeat;
  }
  .chat-header {
    display: flex;
    align-items: center;
    gap: 10px;
    padding: 8px 14px;
    background: var(--bg-sidebar);
    border-bottom: 1px solid var(--border);
  }
  .mobile-back { display: none; }
  .room-info-btn {
    flex: 1;
    min-width: 0;
    text-align: start;
    padding: 4px 6px;
    border-radius: var(--radius-sm);
  }
  .room-info-btn:hover { background: var(--bg-surface-hover); }
  .active-filter {
    color: var(--warning) !important;
    background: color-mix(in srgb, var(--warning) 16%, transparent);
  }
  .room-header-row {
    display: flex;
    align-items: center;
    gap: 10px;
    min-width: 0;
  }
  .header-meta {
    min-width: 0;
    flex: 1;
  }
  .room-hash {
    opacity: 0.55;
    font-weight: 600;
  }
  .header-muted {
    display: inline-flex;
    align-items: center;
    margin-inline-start: 4px;
    opacity: 0.7;
    vertical-align: middle;
  }
  .room-title {
    font-weight: 700;
    white-space: nowrap;
    overflow: hidden;
    text-overflow: ellipsis;
  }
  .room-sub { font-size: 0.78em; color: var(--text-hint); }
  .header-actions { display: flex; align-items: center; gap: 2px; }
  .more-wrap { position: relative; }
  .header-menu,
  .ctx-menu {
    min-width: 192px;
    padding: 6px;
    border-radius: var(--radius-md);
    background: var(--bg-sidebar);
    border: 1px solid var(--border);
    box-shadow: var(--shadow-lg, 0 10px 30px rgba(0, 0, 0, 0.2));
    z-index: 40;
    display: flex;
    flex-direction: column;
    gap: 2px;
  }
  .header-menu {
    position: absolute;
    inset-inline-end: 0;
    top: calc(100% + 6px);
  }
  .ctx-menu {
    position: fixed;
  }
  .header-menu button,
  .ctx-menu button {
    display: flex;
    align-items: center;
    gap: 10px;
    width: 100%;
    padding: 8px 10px;
    border-radius: var(--radius-sm);
    font-size: 0.88em;
    color: var(--text-main);
    text-align: start;
  }
  .header-menu button:hover,
  .ctx-menu button:hover {
    background: var(--bg-surface-hover);
  }
  .menu-sep {
    height: 1px;
    background: var(--border);
    margin: 4px 2px;
  }
  .danger-item {
    color: var(--danger) !important;
  }
  .search-bar {
    display: flex;
    align-items: center;
    gap: 6px;
    padding: 6px 14px;
    background: var(--bg-sidebar);
    border-bottom: 1px solid var(--border);
    color: var(--text-hint);
  }
  .search-bar input {
    flex: 1;
    border: none;
    background: transparent;
    outline: none;
    color: var(--text-main);
    font-size: 0.92em;
  }
  .regex-btn {
    display: inline-flex;
    align-items: center;
    justify-content: center;
    padding: 3px 5px;
    border: none;
    border-radius: 0;
    background: transparent;
    color: var(--text-hint);
    font-family: var(--font-mono);
    font-size: 11px;
    font-weight: 700;
    line-height: 1;
    cursor: pointer;
    flex-shrink: 0;
    transition: color var(--dur-fast) var(--ease-out);
  }
  .regex-btn:hover {
    background: transparent;
    color: var(--text-main);
  }
  .regex-btn:focus-visible {
    outline: none;
    background: transparent;
    color: var(--text-main);
  }
  .regex-btn.active {
    color: var(--accent);
    background: transparent;
  }
  .regex-btn.active:hover,
  .regex-btn.active:focus-visible {
    background: transparent;
    color: var(--accent-hover);
  }
  .search-count {
    font-size: 0.78em;
    font-weight: 600;
    color: var(--text-secondary);
    padding: 0 6px;
    white-space: nowrap;
  }
  .messages-scroll {
    flex: 1;
    overflow-y: auto;
    overflow-x: hidden;
    padding: 12px 0;
  }
  .messages-inner {
    display: flex;
    flex-direction: column;
    min-height: 100%;
  }
  .loading-older {
    text-align: center;
    font-size: 0.82em;
    color: var(--text-hint);
    padding: 8px;
  }
  .skeleton-wrap {
    display: flex;
    flex-direction: column;
    gap: 12px;
    padding: 14px 16px;
  }
  .skel-row { display: flex; }
  .skel-row.own { justify-content: flex-end; }
  .skel-bubble {
    height: 44px;
    border-radius: var(--radius-lg);
    background: linear-gradient(90deg, var(--bg-surface-hover) 25%, color-mix(in srgb, var(--bg-surface-hover) 60%, var(--bg-sidebar)) 50%, var(--bg-surface-hover) 75%);
    background-size: 200% 100%;
    animation: skel-shimmer 1.3s ease-in-out infinite;
  }
  @keyframes skel-shimmer {
    0% { background-position: 200% 0; }
    100% { background-position: -200% 0; }
  }
  .unread-divider {
    display: flex;
    align-items: center;
    justify-content: center;
    margin: 12px 16px;
    position: relative;
  }
  .unread-divider::before {
    content: '';
    position: absolute;
    left: 0;
    right: 0;
    height: 1px;
    background: color-mix(in srgb, var(--accent) 45%, transparent);
  }
  .unread-divider span {
    position: relative;
    padding: 2px 10px;
    border-radius: var(--radius-sm);
    font-size: 0.74em;
    font-weight: 700;
    background: var(--bg-sidebar);
    color: var(--accent);
    border: 1px solid color-mix(in srgb, var(--accent) 35%, transparent);
  }
  .day-group {
    position: relative;
  }
  .date-pill-wrap {
    position: sticky;
    top: 6px;
    z-index: 2;
    display: flex;
    justify-content: center;
    margin: 10px 0;
    pointer-events: none;
  }
  .date-pill {
    padding: 3px 10px;
    border-radius: var(--radius-sm);
    font-size: 0.76em;
    font-weight: 600;
    background: rgba(15, 23, 42, 0.72);
    color: #fff;
  }
  .empty-chat {
    flex: 1;
    display: grid;
    place-items: center;
    color: var(--text-hint);
  }
  .starred-drawer {
    position: absolute;
    top: 57px;
    inset-inline-end: 0;
    bottom: 0;
    width: min(320px, 90vw);
    background: var(--bg-sidebar);
    border-inline-start: 1px solid var(--border);
    box-shadow: var(--shadow-lg, 0 10px 30px rgba(0, 0, 0, 0.2));
    z-index: 25;
    display: flex;
    flex-direction: column;
  }
  .starred-head {
    display: flex;
    align-items: center;
    justify-content: space-between;
    padding: 10px 12px;
    border-bottom: 1px solid var(--border);
  }
  .starred-title {
    display: flex;
    align-items: center;
    gap: 6px;
    font-weight: 700;
    font-size: 0.92em;
    color: var(--warning);
  }
  .starred-list {
    flex: 1;
    overflow-y: auto;
    padding: 8px;
    display: flex;
    flex-direction: column;
    gap: 6px;
  }
  .starred-item {
    display: flex;
    flex-direction: column;
    gap: 2px;
    padding: 8px 10px;
    border-radius: var(--radius-sm);
    background: var(--bg-surface-hover);
    text-align: start;
    transition: background var(--dur-fast) var(--ease-out);
  }
  .starred-item:hover {
    background: var(--accent-soft);
  }
  .starred-meta {
    display: flex;
    justify-content: space-between;
    font-size: 0.74em;
    color: var(--text-hint);
  }
  .starred-room {
    font-weight: 700;
    color: var(--accent);
  }
  .starred-sender {
    font-size: 0.8em;
    font-weight: 600;
  }
  .starred-text {
    font-size: 0.85em;
    color: var(--text-secondary);
    display: -webkit-box;
    -webkit-line-clamp: 2;
    line-clamp: 2;
    -webkit-box-orient: vertical;
    overflow: hidden;
  }
  .starred-empty {
    padding: 28px 16px;
    text-align: center;
    color: var(--text-hint);
    font-size: 0.86em;
  }
  .starred-empty p { margin: 0 0 6px; font-weight: 600; color: var(--text-secondary); }
  .jump-bottom {
    position: absolute;
    inset-inline-end: 18px;
    bottom: 132px;
    width: 36px;
    height: 36px;
    border-radius: var(--radius-md);
    background: var(--bg-sidebar);
    border: 1px solid var(--border);
    box-shadow: var(--shadow-md);
    display: grid;
    place-items: center;
    color: var(--text-main);
    z-index: 10;
  }
  .scroll-badge {
    position: absolute;
    top: -6px;
    inset-inline-end: -4px;
    min-width: 18px;
    height: 18px;
    padding: 0 5px;
    border-radius: var(--radius-sm);
    background: var(--accent);
    color: #fff;
    font-size: 0.68em;
    font-weight: 700;
    display: grid;
    place-items: center;
  }
  .placeholder {
    flex: 1;
    display: grid;
    place-items: center;
    padding: 20px;
  }
  .welcome-card {
    width: 100%;
    max-width: 520px;
    padding: 0 24px;
    text-align: center;
  }
  .welcome-card .icon-disc {
    width: 72px;
    height: 72px;
    margin: 0 auto 18px;
    border-radius: 50%;
    display: grid;
    place-items: center;
    background: color-mix(in srgb, var(--accent) 16%, transparent);
    color: var(--text-secondary);
  }
  .welcome-card h2 {
    margin: 0 0 10px;
    font-size: 1.5em;
    font-weight: 700;
    color: var(--text-main);
  }
  .welcome-card > p {
    margin: 0 auto 24px;
    max-width: 440px;
    font-size: 0.94em;
    line-height: 1.55;
    color: var(--text-secondary);
  }
  .welcome-tips {
    list-style: none;
    margin: 0;
    padding: 0;
    display: flex;
    flex-direction: column;
    gap: 10px;
    text-align: start;
    font-size: 0.9em;
    color: var(--text-secondary);
    line-height: 1.4;
  }
  .welcome-tips li {
    padding: 12px 16px;
    border-radius: var(--radius-md);
    background: color-mix(in srgb, var(--text-main) 6%, transparent);
  }
  .welcome-tips li b {
    color: var(--text-main);
  }

  .drop-overlay {
    position: absolute;
    inset: 0;
    z-index: 35;
    display: grid;
    place-items: center;
    background: color-mix(in srgb, var(--bg-chat) 88%, transparent);
    pointer-events: none;
  }
  .drop-card {
    display: flex;
    flex-direction: column;
    align-items: center;
    gap: 6px;
    padding: 28px 36px;
    border-radius: var(--radius-lg);
    border: 2px dashed var(--accent);
    background: var(--bg-sidebar);
    box-shadow: var(--shadow-md);
    color: var(--accent);
  }
  .drop-card b {
    font-size: 1.05em;
    color: var(--text-main);
  }
  .drop-card span {
    font-size: 0.82em;
    color: var(--text-hint);
  }

  @media (max-width: 768px) {
    .mobile-back { display: inline-flex; }
  }
</style>
