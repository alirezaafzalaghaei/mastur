<script lang="ts">
  import Icon from '../icons/Icon.svelte';
  import { formatRelativeTime } from '../../core/dateFormat';
  import { getCachedRoomSenders, getRoomSenderEmojis } from '../../core/colors';
  import {
    SIDEBAR_WIDTH_DEFAULT,
    SIDEBAR_WIDTH_MAX,
    SIDEBAR_WIDTH_MIN,
  } from '../../core/settings';
  import RoomAvatar from '../shared/RoomAvatar.svelte';
  import { longPress } from '../../actions/longPress';
  import { appStore } from '../../state/app.svelte';
  import { lockSession } from '../../state/session';
  import { roomsStore } from '../../state/rooms.svelte';
  import { settingsStore } from '../../state/settings.svelte';
  import { modalsStore } from '../../state/modals.svelte';
  import { draftsStore } from '../../state/drafts.svelte';
  import { messagesStore } from '../../state/messages.svelte';
  import { toastsStore } from '../../state/toasts.svelte';
  import { audioStore } from '../../state/audio.svelte';
  import { configStore } from '../../state/config.svelte';
  import { getLocale, t } from '../../i18n/index.svelte';
  import { isDocumentRtl } from '../../core/utils';

  const SIDEBAR_MIN = SIDEBAR_WIDTH_MIN;
  const SIDEBAR_MAX = SIDEBAR_WIDTH_MAX;
  const SIDEBAR_DEFAULT = SIDEBAR_WIDTH_DEFAULT;

  let collapsed = $derived(settingsStore.value.sidebarCollapsed);
  let hasSearch = $derived(roomsStore.searchQuery.trim().length > 0);
  let dragWidth = $state<number | null>(null);
  let sidebarWidth = $derived(dragWidth ?? settingsStore.value.sidebarWidth);
  let resizing = $state(false);
  let retrying = $state(false);
  const hasAdminNote = $derived(configStore.value.adminNote.length > 0);

  let menu = $state<{ roomName: string; x: number; y: number } | null>(null);
  let menuRoom = $derived(menu ? roomsStore.getByName(menu.roomName) : undefined);

  let isDark = $derived.by(() => {
    const t = settingsStore.value.theme;
    if (t === 'dark') return true;
    if (t === 'light') return false;
    return typeof window !== 'undefined' && window.matchMedia?.('(prefers-color-scheme: dark)').matches;
  });

  function isRtl(): boolean {
    return typeof document !== 'undefined' && document.documentElement.dir === 'rtl';
  }

  function clampWidth(px: number): number {
    return Math.min(SIDEBAR_MAX, Math.max(SIDEBAR_MIN, Math.round(px)));
  }

  function applyWidth(px: number) {
    dragWidth = null;
    settingsStore.update({ sidebarWidth: clampWidth(px) });
  }

  function startResize(e: PointerEvent) {
    e.preventDefault();
    resizing = true;
    const target = e.currentTarget as HTMLElement;
    target.setPointerCapture(e.pointerId);
    const startX = e.clientX;
    const startW = collapsed ? 68 : sidebarWidth;

    function onMove(ev: PointerEvent) {
      const delta = isRtl() ? startX - ev.clientX : ev.clientX - startX;
      const next = startW + delta;
      if (next < 160) {
        dragWidth = null;
        if (!settingsStore.value.sidebarCollapsed) {
          settingsStore.update({ sidebarCollapsed: true });
        }
      } else {
        if (settingsStore.value.sidebarCollapsed) {
          settingsStore.update({ sidebarCollapsed: false });
        }
        dragWidth = clampWidth(next);
      }
    }

    function onUp() {
      resizing = false;
      const width = dragWidth;
      dragWidth = null;
      if (!settingsStore.value.sidebarCollapsed && width !== null) {
        settingsStore.update({ sidebarWidth: width });
      }
      window.removeEventListener('pointermove', onMove);
      window.removeEventListener('pointerup', onUp);
      window.removeEventListener('pointercancel', onUp);
    }

    window.addEventListener('pointermove', onMove);
    window.addEventListener('pointerup', onUp);
    window.addEventListener('pointercancel', onUp);
  }

  function onResizerKeydown(e: KeyboardEvent) {
    const expandKey = isRtl() ? 'ArrowLeft' : 'ArrowRight';
    const shrinkKey = isRtl() ? 'ArrowRight' : 'ArrowLeft';
    if (collapsed) {
      if (e.key === expandKey || e.key === 'Home') {
        e.preventDefault();
        settingsStore.update({ sidebarCollapsed: false });
        applyWidth(e.key === 'Home' ? SIDEBAR_DEFAULT : SIDEBAR_MIN);
      }
      return;
    }
    if (e.key === shrinkKey) {
      e.preventDefault();
      applyWidth(sidebarWidth - 16);
    } else if (e.key === expandKey) {
      e.preventDefault();
      applyWidth(sidebarWidth + 16);
    } else if (e.key === 'Home') {
      e.preventDefault();
      applyWidth(SIDEBAR_DEFAULT);
    }
  }

  function toggleTheme() {
    settingsStore.update({ theme: isDark ? 'light' : 'dark' });
  }

  function toggleSound() {
    const next = !settingsStore.value.sound;
    settingsStore.update({ sound: next });
    toastsStore.show(next ? t('sidebar.soundEnabled') : t('sidebar.soundMuted'), 'info', 1400);
  }

  function latestMessageId(roomName: string): number {
    return messagesStore.getForRoom(roomName).reduce((max, m) => (m.id > max ? m.id : max), 0);
  }

  function openRoom(name: string) {
    appStore.setActiveRoom(name);
    const lastId = latestMessageId(name);
    void roomsStore.markRead(name, lastId || undefined).catch(() => {});
  }

  async function retryConnection() {
    if (retrying) return;
    retrying = true;
    try {
      if (appStore.activeRoom) {
        await messagesStore.fetchLatest(appStore.activeRoom);
      }
      toastsStore.show(appStore.online ? t('sidebar.connectionRefreshed') : t('sidebar.stillOffline'), appStore.online ? 'success' : 'warning', 1800);
    } catch {
      toastsStore.show(t('sidebar.couldNotReach'), 'error', 2000);
    } finally {
      retrying = false;
    }
  }

  function openMenuAt(roomName: string, clientX: number, clientY: number) {
    const menuW = 196;
    const menuH = 220;
    const x = Math.min(Math.max(8, clientX), window.innerWidth - menuW - 8);
    const y = Math.min(Math.max(8, clientY), window.innerHeight - menuH - 8);
    menu = { roomName, x, y };
  }

  function openRoomContextMenu(e: MouseEvent, roomName: string) {
    e.preventDefault();
    e.stopPropagation();
    openMenuAt(roomName, e.clientX, e.clientY);
  }

  function openRoomMenuButton(e: MouseEvent, roomName: string) {
    e.stopPropagation();
    const rect = (e.currentTarget as HTMLElement).getBoundingClientRect();
    openMenuAt(roomName, isDocumentRtl() ? rect.left : rect.right - 196, rect.bottom + 4);
  }

  function closeMenu() {
    menu = null;
  }

  async function togglePin(roomName: string) {
    const r = roomsStore.getByName(roomName);
    if (!r) return;
    const next = !r.pinned;
    try {
      await roomsStore.updateRoom(roomName, { pinned: next });
      toastsStore.show(next ? t('sidebar.pinnedToast', { room: roomName }) : t('sidebar.unpinnedToast', { room: roomName }), 'info', 1400);
    } catch {
      toastsStore.show(t('errors.storageWriteFailed'), 'error');
    }
    closeMenu();
  }

  async function toggleMute(roomName: string) {
    const r = roomsStore.getByName(roomName);
    if (!r) return;
    const next = !r.muted;
    try {
      await roomsStore.updateRoom(roomName, { muted: next });
      toastsStore.show(next ? t('sidebar.mutedToast', { room: roomName }) : t('sidebar.unmutedToast', { room: roomName }), 'info', 1400);
    } catch {
      toastsStore.show(t('errors.storageWriteFailed'), 'error');
    }
    closeMenu();
  }

  async function toggleArchive(roomName: string) {
    const r = roomsStore.getByName(roomName);
    if (!r) return;
    const next = !r.archived;
    try {
      await roomsStore.updateRoom(roomName, { archived: next });
      toastsStore.show(next ? t('sidebar.archivedToast', { room: roomName }) : t('sidebar.movedToChatsToast', { room: roomName }), 'info', 1600);
    } catch {
      toastsStore.show(t('errors.storageWriteFailed'), 'error');
    }
    closeMenu();
  }

  async function markRoomRead(roomName: string) {
    const lastId = latestMessageId(roomName);
    try {
      await roomsStore.markRead(roomName, lastId || undefined);
    } catch {
      toastsStore.show(t('errors.storageWriteFailed'), 'error');
    }
    closeMenu();
  }

  function formatAudioTime(sec: number): string {
    if (!Number.isFinite(sec) || sec < 0) return '0:00';
    const total = Math.floor(sec);
    const m = Math.floor(total / 60);
    const s = total % 60;
    return `${m}:${String(s).padStart(2, '0')}`;
  }

  function leaveRoomFromMenu(roomName: string) {
    closeMenu();
    modalsStore.open('leaveRoom', { roomName });
  }
</script>

<svelte:window
  onkeydown={(e) => {
    if (e.key === 'Escape' && menu) {
      e.preventDefault();
      e.stopImmediatePropagation();
      closeMenu();
    }
  }}
  onclick={() => {
    if (menu) closeMenu();
  }}
/>

<div class="sidebar-wrap" class:collapsed class:resizing style={!collapsed ? `--sidebar-w: ${sidebarWidth}px` : undefined}>
  <aside class="sidebar" class:collapsed>
    {#if !appStore.online && !collapsed}
      <div class="net-status" role="status" aria-live="polite">
        <span class="net-dot" aria-hidden="true"></span>
        <span class="net-text">{t('sidebar.offlineReconnecting')}</span>
        <button
          type="button"
          class="net-retry"
          class:spinning={retrying}
          disabled={retrying}
          onclick={retryConnection}
          title={t('sidebar.retryConnection')}
          aria-label={t('sidebar.retryConnection')}
        >
          <Icon name="refresh" size={13} />
        </button>
      </div>
    {/if}

    <header class="sb-header">
      {#if !collapsed}
        <button
          type="button"
          class="profile-btn"
          onclick={() => modalsStore.open('profile', { mode: 'edit' })}
          title={t('sidebar.editProfile')}
        >
          <span class="avatar-emoji">{appStore.profile?.emoji ?? '😎'}</span>
          <span class="profile-meta">
            <span class="profile-name" dir="auto">{appStore.profile?.name ?? 'Mastur'}</span>
            <small class="profile-sub">{t('sidebar.anonymousEncrypted')}</small>
          </span>
        </button>
      {:else}
        <button
          type="button"
          class="icon-btn"
          onclick={() => modalsStore.open('profile', { mode: 'edit' })}
          title={appStore.profile?.name ?? t('sidebar.profile')}
          aria-label={appStore.profile?.name ?? t('sidebar.profile')}
        >
          <span>{appStore.profile?.emoji ?? '😎'}</span>
        </button>
      {/if}

      <div class="sb-actions">
        {#if !collapsed}
          <button class="icon-btn" onclick={() => modalsStore.open('room')} title={t('sidebar.joinOrCreate')} aria-label={t('common.newRoom')}>
            <Icon name="plus" size={19} />
          </button>
        {/if}
        <button
          class="icon-btn collapse-btn"
          onclick={() => settingsStore.update({ sidebarCollapsed: !collapsed })}
          title={collapsed ? t('sidebar.expandSidebar') : t('sidebar.collapseSidebar')}
          aria-label={collapsed ? t('sidebar.expandSidebar') : t('sidebar.collapseSidebar')}
        >
          <Icon name="sidebar" size={18} />
        </button>
      </div>
    </header>

    {#if !collapsed}
      {#if audioStore.src}
        {@const pct = audioStore.duration > 0 ? Math.min(100, Math.max(0, (audioStore.currentTime / audioStore.duration) * 100)) : 0}
        {@const rawPlayerTitle = audioStore.name?.trim() ?? ''}
        {@const playerTitle = rawPlayerTitle || t('sidebar.audio')}
        <div class="sb-player">
          <button
            type="button"
            class="sb-player-btn"
            onclick={() => audioStore.src && void audioStore.toggle(audioStore.src, audioStore.name)}
            aria-label={audioStore.playing ? t('sidebar.pauseAudio') : t('sidebar.playAudio')}
            title={audioStore.playing ? t('sidebar.pause') : t('sidebar.play')}
          >
            {#if audioStore.playing}
              <Icon name="pause" size={14} />
            {:else}
              <Icon name="play" size={14} />
            {/if}
          </button>

          <div class="sb-player-mid">
            <div class="sb-player-head">
              <div class="sb-player-title" title={playerTitle} dir="auto">{playerTitle}</div>
              <span class="sb-player-time">
                {formatAudioTime(audioStore.currentTime)}{#if audioStore.duration > 0} / {formatAudioTime(audioStore.duration)}{/if}
              </span>
            </div>
            <!-- svelte-ignore a11y_click_events_have_key_events -->
            <!-- svelte-ignore a11y_no_static_element_interactions -->
            <div
              class="sb-player-progress"
              role="slider"
              tabindex="0"
              aria-label={t('sidebar.audioProgress')}
              aria-valuemin={0}
              aria-valuemax={Math.round(audioStore.duration || 100)}
              aria-valuenow={Math.round(audioStore.currentTime)}
              onclick={(e) => {
                if (!audioStore.duration) return;
                const rect = (e.currentTarget as HTMLElement).getBoundingClientRect();
                if (rect.width <= 0) return;
                const offset = isDocumentRtl() ? rect.right - e.clientX : e.clientX - rect.left;
                audioStore.seek(offset / rect.width);
              }}
              onkeydown={(e) => {
                if (!audioStore.duration) return;
                const ratio = audioStore.currentTime / audioStore.duration;
                if (e.key === 'ArrowLeft') {
                  e.preventDefault();
                  audioStore.seek(Math.max(0, ratio - 5 / audioStore.duration));
                } else if (e.key === 'ArrowRight') {
                  e.preventDefault();
                  audioStore.seek(Math.min(1, ratio + 5 / audioStore.duration));
                } else if (e.key === 'Home') {
                  e.preventDefault();
                  audioStore.seek(0);
                } else if (e.key === 'End') {
                  e.preventDefault();
                  audioStore.seek(1);
                }
              }}
            >
              <div class="sb-player-fill" style="width: {pct}%"></div>
            </div>
          </div>

          <button
            type="button"
            class="sb-player-close"
            onclick={() => audioStore.stop()}
            aria-label={t('sidebar.closePlayer')}
            title={t('sidebar.closePlayer')}
          >
            <Icon name="close" size={14} />
          </button>
        </div>
      {/if}

      <div class="sb-search">
        <Icon name="search" size={16} />
        <input
          type="text"
          placeholder={roomsStore.searchRegex ? t('sidebar.searchRoomsRegex') : t('sidebar.searchRooms')}
          value={roomsStore.searchQuery}
          oninput={(e) => roomsStore.setSearch((e.target as HTMLInputElement).value)}
          onkeydown={(e) => {
            if (e.key === 'Escape' && roomsStore.searchQuery) {
              e.preventDefault();
              e.stopPropagation();
              roomsStore.setSearch('');
            }
          }}
        />
        {#if hasSearch}
          <button
            type="button"
            class="search-clear"
            aria-label={t('sidebar.clearSearch')}
            onclick={() => roomsStore.setSearch('')}
          >
            <Icon name="close" size={14} />
          </button>
        {/if}
        <button
          type="button"
          class="regex-btn"
          class:active={roomsStore.searchRegex}
          title={roomsStore.searchRegex ? t('sidebar.regexEnabled') : t('sidebar.enableRegex')}
          aria-label={t('sidebar.toggleRegex')}
          aria-pressed={roomsStore.searchRegex}
          onclick={() => roomsStore.toggleSearchRegex()}
        >
          .*
        </button>
      </div>

      <div class="sb-tabs" role="tablist" aria-label={t('sidebar.roomList')}>
        <button
          role="tab"
          aria-selected={roomsStore.tab === 'chats'}
          class:active={roomsStore.tab === 'chats'}
          onclick={() => roomsStore.setTab('chats')}
        >
          {t('sidebar.chats')}
          <span class="tab-count">{roomsStore.chatsCount}</span>
        </button>
        <button
          role="tab"
          aria-selected={roomsStore.tab === 'archived'}
          class:active={roomsStore.tab === 'archived'}
          onclick={() => roomsStore.setTab('archived')}
        >
          {t('sidebar.archived')}
          <span class="tab-count">{roomsStore.archivedCount}</span>
        </button>
      </div>
    {/if}

    <div class="room-list" role="list">
      {#each roomsStore.filtered as room (room.name)}
        {@const active = appStore.activeRoom === room.name}
        {@const draft = draftsStore.get(room.name)}
        <div
          class="room-item-wrap"
          class:active
          role="listitem"
          oncontextmenu={(e) => openRoomContextMenu(e, room.name)}
          use:longPress={{
            durationMs: 480,
            onLongPress: (detail) => openMenuAt(room.name, detail.x, detail.y),
          }}
        >
          <button
            type="button"
            class="room-item"
            class:active
            onclick={() => openRoom(room.name)}
            title={room.name}
          >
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
              size={48}
              ttlMinutes={room.ttlMinutes}
            />
            {#if !collapsed}
              <div class="room-body">
                <div class="room-top">
                  <span class="room-name" dir="auto">
                    {room.name}
                    {#if room.pinned}
                      <span class="pin-icon" title={t('sidebar.pinned')}><Icon name="pin" size={12} /></span>
                    {/if}
                    {#if room.muted}
                      <span class="muted-icon" title={t('sidebar.muted')}><Icon name="bell-off" size={12} /></span>
                    {/if}
                  </span>
                  {#if room.lastMessageTime}
                    <span class="room-time">{formatRelativeTime(room.lastMessageTime, getLocale())}</span>
                  {/if}
                </div>
                <div class="room-bottom">
                  <span class="room-preview" dir="auto">
                    {#if draft?.text}
                      <span class="draft-tag">{t('sidebar.draftTag')}</span> {draft.text}
                    {:else}
                      {room.lastMessagePreview ?? t('sidebar.noMessagesYet')}
                    {/if}
                  </span>
                  {#if room.unread}
                    <span class="unread-badge" class:muted={room.muted}>{room.unread}</span>
                  {:else if room.lastMessageOwn}
                    <span class="own-check" title={t('sidebar.sentByYou')} aria-hidden="true">
                      <Icon name="check-check" size={14} />
                    </span>
                  {/if}
                </div>
              </div>
            {/if}
          </button>

          {#if !collapsed}
            <button
              type="button"
              class="room-more-btn"
              aria-label={t('sidebar.roomActionsFor', { room: room.name })}
              title={t('sidebar.roomActions')}
              onclick={(e) => openRoomMenuButton(e, room.name)}
            >
              <Icon name="more" size={16} />
            </button>
          {/if}
        </div>
      {:else}
        {#if !collapsed}
          {#if hasSearch}
            <div class="empty-rooms">
              <p class="empty-title">{t('sidebar.noSearchResultsTitle')}</p>
              <p class="empty-sub">{t('sidebar.noSearchResultsSub')}</p>
              <button class="btn btn-secondary" onclick={() => roomsStore.setSearch('')}>
                {t('sidebar.clearSearch')}
              </button>
            </div>
          {:else if roomsStore.tab === 'archived'}
            <div class="empty-rooms">
              <p class="empty-title">{t('sidebar.noArchivedTitle')}</p>
              <p class="empty-sub">{t('sidebar.noArchivedSub')}</p>
            </div>
          {:else}
            <div class="empty-rooms">
              <p class="empty-title">{t('sidebar.noRoomsTitle')}</p>
              <p class="empty-sub">{t('sidebar.noRoomsSub')}</p>
              <button class="btn btn-primary" onclick={() => modalsStore.open('room')}>
                {t('sidebar.createFirstRoom')}
              </button>
            </div>
          {/if}
        {/if}
      {/each}
    </div>

    <footer class="sb-footer">
      {#if collapsed}
        <button class="icon-btn" onclick={() => modalsStore.open('room')} title={t('common.newRoom')} aria-label={t('common.newRoom')}>
          <Icon name="plus" size={19} />
        </button>
        {#if hasAdminNote}
          <button
            class="icon-btn"
            onclick={() => modalsStore.open('note')}
            title={t('common.adminNote')}
            aria-label={t('common.adminNote')}
          >
            <Icon name="info" size={18} />
          </button>
        {/if}
        <button class="icon-btn" onclick={() => modalsStore.open('settings')} title={t('common.settings')} aria-label={t('common.settings')}>
          <Icon name="settings" size={18} />
        </button>
      {:else}
        <button class="footer-btn" onclick={() => lockSession()}>
          <Icon name="lock" size={16} />
          <span>{t('sidebar.lock')}</span>
        </button>
        <div class="footer-actions">
          <button
            class="icon-btn"
            onclick={toggleTheme}
            title={isDark ? t('sidebar.switchLight') : t('sidebar.switchDark')}
            aria-label={t('sidebar.toggleTheme')}
          >
            <Icon name={isDark ? 'sun' : 'moon'} size={17} />
          </button>
          <button
            class="icon-btn"
            onclick={toggleSound}
            title={settingsStore.value.sound ? t('sidebar.muteSounds') : t('sidebar.enableSounds')}
            aria-label={t('sidebar.toggleSound')}
          >
            <Icon name={settingsStore.value.sound ? 'bell' : 'bell-off'} size={17} />
          </button>
          {#if hasAdminNote}
            <button
              class="icon-btn"
              onclick={() => modalsStore.open('note')}
              title={t('common.adminNote')}
              aria-label={t('common.adminNote')}
            >
              <Icon name="info" size={17} />
            </button>
          {/if}
          <button
            class="icon-btn"
            onclick={() => modalsStore.open('settings')}
            title={t('common.settings')}
            aria-label={t('common.settings')}
          >
            <Icon name="settings" size={17} />
          </button>
        </div>
      {/if}
    </footer>
  </aside>

  <!-- svelte-ignore a11y_no_noninteractive_tabindex -->
  <!-- svelte-ignore a11y_no_noninteractive_element_interactions -->
  <div
    class="sidebar-resizer"
    role="separator"
    tabindex="0"
    aria-orientation="vertical"
    aria-label={t('sidebar.resizeRoomList')}
    aria-valuemin={SIDEBAR_MIN}
    aria-valuemax={SIDEBAR_MAX}
    aria-valuenow={collapsed ? 68 : sidebarWidth}
    title={collapsed ? t('sidebar.resizeHintCollapsed') : t('sidebar.resizeHintExpanded')}
    onpointerdown={startResize}
    ondblclick={() => {
      if (collapsed) settingsStore.update({ sidebarCollapsed: false });
      applyWidth(SIDEBAR_DEFAULT);
    }}
    onkeydown={onResizerKeydown}
  ></div>
</div>

{#if menu && menuRoom}
  <!-- svelte-ignore a11y_click_events_have_key_events -->
  <div
    class="room-menu"
    role="menu"
    tabindex="-1"
    style="left: {menu.x}px; top: {menu.y}px"
    onclick={(e) => e.stopPropagation()}
  >
    <button type="button" role="menuitem" class="menu-item" onclick={() => togglePin(menuRoom.name)}>
      <Icon name="pin" size={15} />
      <span>{menuRoom.pinned ? t('sidebar.unpinRoom') : t('sidebar.pinRoom')}</span>
    </button>
    <button type="button" role="menuitem" class="menu-item" onclick={() => toggleMute(menuRoom.name)}>
      <Icon name={menuRoom.muted ? 'bell' : 'bell-off'} size={15} />
      <span>{menuRoom.muted ? t('sidebar.unmuteRoom') : t('sidebar.muteRoom')}</span>
    </button>
    <button type="button" role="menuitem" class="menu-item" onclick={() => toggleArchive(menuRoom.name)}>
      <Icon name="archive" size={15} />
      <span>{menuRoom.archived ? t('sidebar.unarchiveRoom') : t('sidebar.archiveRoom')}</span>
    </button>
    {#if menuRoom.unread}
      <button type="button" role="menuitem" class="menu-item" onclick={() => markRoomRead(menuRoom.name)}>
        <Icon name="check-check" size={15} />
        <span>{t('sidebar.markAsRead')}</span>
      </button>
    {/if}
    <div class="menu-sep"></div>
    <button type="button" role="menuitem" class="menu-item danger" onclick={() => leaveRoomFromMenu(menuRoom.name)}>
      <Icon name="trash" size={15} />
      <span>{t('sidebar.leaveRoom')}</span>
    </button>
  </div>
{/if}

<style>
  .sidebar-wrap {
    position: relative;
    display: flex;
    height: 100%;
    flex-shrink: 0;
  }
  .sidebar {
    width: var(--sidebar-w, 320px);
    min-width: 250px;
    max-width: 560px;
    height: 100%;
    display: flex;
    flex-direction: column;
    background: var(--bg-sidebar);
    border-inline-end: 1px solid var(--border);
    transition: width var(--dur-med) var(--ease-out);
  }
  .sidebar-wrap.resizing .sidebar {
    transition: none;
    user-select: none;
  }
  .sidebar.collapsed {
    width: 68px;
    min-width: 68px;
  }
  .sidebar-resizer {
    position: absolute;
    top: 0;
    inset-inline-end: -3px;
    width: 6px;
    height: 100%;
    padding: 0;
    border: none;
    background: transparent;
    cursor: col-resize;
    z-index: 10;
    transition: background var(--dur-fast);
  }
  .sidebar-resizer:hover,
  .sidebar-resizer:focus-visible,
  .sidebar-wrap.resizing .sidebar-resizer {
    background: color-mix(in srgb, var(--accent) 45%, transparent);
    outline: none;
  }

  .net-status {
    display: flex;
    align-items: center;
    gap: 8px;
    padding: 7px 12px;
    background: color-mix(in srgb, var(--warning) 18%, var(--bg-sidebar));
    border-bottom: 1px solid color-mix(in srgb, var(--warning) 35%, var(--border));
    font-size: 0.8em;
    color: var(--text-main);
  }
  .net-dot {
    width: 8px;
    height: 8px;
    border-radius: 50%;
    background: var(--warning);
    flex-shrink: 0;
    animation: pulse 1.6s ease-in-out infinite;
  }
  .net-text {
    flex: 1;
    min-width: 0;
    font-weight: 500;
  }
  .net-retry {
    display: inline-flex;
    align-items: center;
    justify-content: center;
    width: 24px;
    height: 24px;
    flex-shrink: 0;
    border-radius: 50%;
    background: var(--bg-sidebar);
    border: 1px solid var(--border);
    color: var(--accent);
    cursor: pointer;
  }
  .net-retry:hover:not(:disabled) {
    background: var(--accent-soft);
  }
  .net-retry.spinning :global(svg) {
    animation: sb-retry-spin 0.8s linear infinite;
  }
  @keyframes sb-retry-spin {
    to { transform: rotate(360deg); }
  }
  @keyframes pulse {
    0%, 100% { opacity: 1; }
    50% { opacity: 0.4; }
  }

  .sb-header {
    display: flex;
    align-items: center;
    justify-content: space-between;
    padding: 10px 10px 10px 12px;
    border-bottom: 1px solid var(--border);
    gap: 6px;
  }
  .sidebar.collapsed .sb-header {
    flex-direction: column;
    align-items: center;
    padding: 10px 6px;
  }
  .sidebar.collapsed .profile-btn {
    width: 42px;
    height: 42px;
    padding: 0;
    gap: 0;
    justify-content: center;
    border-radius: 50%;
  }
  .sidebar.collapsed .avatar-emoji {
    display: grid;
    place-items: center;
    line-height: 1;
  }
  .profile-btn {
    display: flex;
    align-items: center;
    gap: 9px;
    min-width: 0;
    padding: 4px 6px;
    border-radius: var(--radius-md);
    text-align: start;
  }
  .profile-btn:hover { background: var(--bg-surface-hover); }
  .avatar-emoji { font-size: 1.35em; flex-shrink: 0; }
  .profile-meta {
    display: flex;
    flex-direction: column;
    min-width: 0;
    line-height: 1.2;
  }
  .profile-name {
    font-weight: 700;
    font-size: 0.95em;
    white-space: nowrap;
    overflow: hidden;
    text-overflow: ellipsis;
  }
  .profile-sub {
    font-size: 0.72em;
    color: var(--text-hint);
    white-space: nowrap;
    overflow: hidden;
    text-overflow: ellipsis;
  }
  .sb-actions {
    display: flex;
    align-items: center;
    gap: 1px;
    flex-shrink: 0;
  }
  .sb-player {
    display: flex;
    align-items: center;
    gap: 8px;
    padding: 6px 12px 7px;
    border-bottom: 1px solid var(--border);
    background: transparent;
    direction: ltr;
  }
  .sb-player-btn {
    flex-shrink: 0;
    width: 28px;
    height: 28px;
    border-radius: 50%;
    display: inline-flex;
    align-items: center;
    justify-content: center;
    background: var(--accent);
    color: #fff;
  }
  .sb-player-mid {
    flex: 1;
    min-width: 0;
    display: flex;
    flex-direction: column;
    gap: 4px;
  }
  .sb-player-head {
    display: flex;
    align-items: center;
    justify-content: space-between;
    gap: 8px;
    min-width: 0;
  }
  .sb-player-title {
    font-size: 0.78em;
    font-weight: 600;
    white-space: nowrap;
    overflow: hidden;
    text-overflow: ellipsis;
  }
  .sb-player-time {
    flex-shrink: 0;
    font-size: 0.7em;
    font-variant-numeric: tabular-nums;
    color: var(--text-hint);
  }
  .sb-player-progress {
    height: 4px;
    border-radius: var(--radius-sm);
    background: color-mix(in srgb, var(--accent) 24%, transparent);
    overflow: hidden;
    cursor: pointer;
  }
  .sb-player-fill {
    height: 100%;
    background: var(--accent);
    transition: width 120ms linear;
  }
  .sb-player-close {
    flex-shrink: 0;
    display: inline-flex;
    align-items: center;
    justify-content: center;
    width: 24px;
    height: 24px;
    border-radius: 50%;
    color: var(--text-hint);
  }
  .sb-player-close:hover {
    background: var(--bg-surface-hover);
    color: var(--text-main);
  }
  .sb-search {
    display: flex;
    align-items: center;
    gap: 8px;
    margin: 10px 12px 6px;
    padding: 7px 12px;
    border-radius: var(--radius-pill);
    background: var(--bg-surface);
    color: var(--text-hint);
  }
  .sb-search input {
    border: none;
    background: transparent;
    width: 100%;
    outline: none;
    font-size: 0.9em;
    color: var(--text-main);
  }
  .search-clear {
    display: inline-flex;
    align-items: center;
    justify-content: center;
    padding: 2px;
    border-radius: 50%;
    color: var(--text-hint);
  }
  .search-clear:hover {
    background: var(--bg-surface-hover);
    color: var(--text-main);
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
  .sb-tabs {
    display: flex;
    gap: 4px;
    padding: 4px 12px 8px;
  }
  .sb-tabs button {
    flex: 1;
    display: inline-flex;
    align-items: center;
    justify-content: center;
    gap: 6px;
    padding: 6px 8px;
    border-radius: var(--radius-sm);
    font-size: 0.85em;
    font-weight: 600;
    color: var(--text-hint);
  }
  .sb-tabs button.active {
    background: var(--accent-soft);
    color: var(--accent);
  }
  .tab-count {
    font-size: 0.78em;
    font-weight: 700;
    padding: 0 6px;
    border-radius: var(--radius-sm);
    background: rgba(127, 127, 127, 0.14);
    color: inherit;
    min-width: 18px;
    text-align: center;
  }
  .sb-tabs button.active .tab-count {
    background: color-mix(in srgb, var(--accent) 18%, transparent);
  }
  .room-list {
    flex: 1;
    overflow-y: auto;
    padding: 4px 0;
  }
  .room-item-wrap {
    position: relative;
    display: flex;
    align-items: center;
    border-radius: 0;
    transition: background var(--dur-fast);
  }
  .room-item-wrap:not(.active):not(:last-child)::after {
    content: '';
    position: absolute;
    bottom: 0;
    inset-inline-start: 72px;
    inset-inline-end: 0;
    height: 1px;
    background: color-mix(in srgb, var(--border) 65%, transparent);
    pointer-events: none;
  }
  .room-item-wrap:hover {
    background: var(--bg-surface-hover);
  }
  .room-item-wrap.active {
    background: var(--accent);
    color: #fff;
  }
  .room-item-wrap.active .room-name,
  .room-item-wrap.active .room-time,
  .room-item-wrap.active .room-preview,
  .room-item-wrap.active .pin-icon,
  .room-item-wrap.active .muted-icon,
  .room-item-wrap.active .room-more-btn {
    color: #fff;
  }
  .room-item-wrap.active .room-time,
  .room-item-wrap.active .room-preview {
    opacity: 0.9;
  }
  .room-item-wrap.active .draft-tag {
    color: #ffe4e6;
  }
  .room-item-wrap.active .unread-badge {
    background: #fff;
    color: var(--accent);
  }
  .room-item-wrap.active .room-more-btn:hover {
    background: rgba(255, 255, 255, 0.2);
    color: #fff;
  }
  .room-item {
    display: flex;
    align-items: center;
    gap: 12px;
    flex: 1;
    min-width: 0;
    padding: 9px 12px;
    border-radius: 0;
    text-align: start;
  }
  .sidebar.collapsed .room-item {
    justify-content: center;
    padding: 8px 4px;
  }
  .room-more-btn {
    opacity: 0;
    display: inline-flex;
    align-items: center;
    justify-content: center;
    width: 28px;
    height: 28px;
    margin-inline-end: 6px;
    border-radius: 50%;
    color: var(--text-hint);
    flex-shrink: 0;
    transition: opacity var(--dur-fast), background var(--dur-fast);
  }
  .room-item-wrap:hover .room-more-btn,
  .room-more-btn:focus-visible {
    opacity: 1;
  }
  .room-more-btn:hover {
    background: var(--bg-sidebar);
    color: var(--text-main);
  }
  .pin-icon {
    display: inline-flex;
    color: var(--accent);
    flex-shrink: 0;
  }
  .room-body {
    flex: 1;
    min-width: 0;
    display: flex;
    flex-direction: column;
    gap: 2px;
  }
  .room-top, .room-bottom {
    display: flex;
    align-items: center;
    justify-content: space-between;
    gap: 8px;
  }
  .room-name {
    display: inline-flex;
    align-items: center;
    gap: 5px;
    font-size: 0.96em;
    font-weight: 700;
    color: var(--text-main);
    white-space: nowrap;
    overflow: hidden;
    text-overflow: ellipsis;
  }
  .muted-icon {
    display: inline-flex;
    color: var(--text-hint);
    flex-shrink: 0;
  }
  .room-time {
    font-size: 0.76em;
    color: var(--text-hint);
    flex-shrink: 0;
  }
  .room-preview {
    font-size: 0.84em;
    color: var(--text-hint);
    white-space: nowrap;
    overflow: hidden;
    text-overflow: ellipsis;
  }
  .draft-tag { color: var(--danger); font-weight: 600; }
  .unread-badge {
    background: var(--accent);
    color: #fff;
    font-size: 0.75em;
    font-weight: 700;
    padding: 2px 7px;
    min-width: 22px;
    text-align: center;
    border-radius: 999px;
    flex-shrink: 0;
  }
  .unread-badge.muted { background: var(--text-hint); }
  .own-check {
    display: inline-flex;
    align-items: center;
    color: var(--text-hint);
    flex-shrink: 0;
  }
  .room-item-wrap.active .own-check {
    color: #fff;
    opacity: 0.9;
  }
  .empty-rooms {
    padding: 28px 18px;
    text-align: center;
    color: var(--text-hint);
  }
  .empty-title {
    margin: 0 0 6px;
    font-weight: 600;
    color: var(--text-main);
  }
  .empty-sub {
    margin: 0 0 14px;
    font-size: 0.86em;
    line-height: 1.4;
  }
  .sb-footer {
    display: flex;
    align-items: center;
    justify-content: space-between;
    min-height: 55px;
    box-sizing: border-box;
    padding: 8px 12px;
    border-top: 1px solid var(--border);
  }
  .sidebar.collapsed .sb-footer {
    flex-direction: column;
    gap: 4px;
    padding: 8px 4px;
  }
  .footer-actions {
    display: flex;
    align-items: center;
    gap: 1px;
  }
  .footer-actions .icon-btn {
    width: 30px;
    height: 30px;
  }
  .footer-btn {
    display: inline-flex;
    align-items: center;
    gap: 6px;
    padding: 6px 10px;
    border-radius: var(--radius-sm);
    font-size: 0.84em;
    color: var(--text-secondary);
  }
  .footer-btn:hover { background: var(--bg-surface-hover); color: var(--text-main); }

  .room-menu {
    position: fixed;
    z-index: 1200;
    min-width: 192px;
    padding: 5px;
    border-radius: var(--radius-md);
    background: var(--bg-sidebar);
    border: 1px solid var(--border);
    box-shadow: var(--shadow-lg, 0 12px 32px rgba(0, 0, 0, 0.22));
    animation: fade-in var(--dur-fast);
  }
  .menu-item {
    display: flex;
    align-items: center;
    gap: 9px;
    width: 100%;
    padding: 8px 10px;
    border-radius: var(--radius-sm);
    font-size: 0.88em;
    color: var(--text-main);
    text-align: start;
  }
  .menu-item:hover {
    background: var(--bg-surface-hover);
  }
  .menu-item.danger {
    color: var(--danger);
  }
  .menu-item.danger:hover {
    background: color-mix(in srgb, var(--danger) 12%, transparent);
  }
  .menu-sep {
    height: 1px;
    margin: 4px 6px;
    background: var(--border);
  }

  @media (max-width: 768px) {
    .sidebar-wrap {
      width: 100%;
    }
    .sidebar {
      width: 100%;
      max-width: 100%;
      min-width: 0;
      border-inline-end: none;
    }
    .sidebar-resizer,
    .collapse-btn {
      display: none;
    }
    .room-more-btn {
      opacity: 0.7;
    }
  }
</style>
