<script lang="ts">
  import { onMount } from 'svelte';
  import { resolvePollingConfig, VisibilityPoller } from './core/polling';
  import { setupKeyboardViewport } from './actions/keyboardViewport';
  import { appStore } from './state/app.svelte';
  import { configStore } from './state/config.svelte';
  import { lockSession } from './state/session';
  import { settingsStore } from './state/settings.svelte';
  import { roomsStore } from './state/rooms.svelte';
  import { messagesStore } from './state/messages.svelte';
  import { draftsStore } from './state/drafts.svelte';
  import { modalsStore } from './state/modals.svelte';
  import { toastsStore } from './state/toasts.svelte';
  import { markBiometricAsked, registerBiometric } from './core/biometric';
  import { ensureLocalDbReady } from './core/db';
  import { errorMessage } from './core/utils';
  import { t } from './i18n/index.svelte';
  import Icon from './components/icons/Icon.svelte';
  import Sidebar from './components/sidebar/Sidebar.svelte';
  import ChatPane from './components/chat/ChatPane.svelte';
  import ToastHost from './components/ui/ToastHost.svelte';
  import ProfileModal from './components/modals/ProfileModal.svelte';
  import ChangePassModal from './components/modals/ChangePassModal.svelte';
  import DangerModals from './components/modals/DangerModals.svelte';
  import SettingsModal from './components/modals/SettingsModal.svelte';
  import RoomModal from './components/modals/RoomModal.svelte';
  import MembersModal from './components/modals/MembersModal.svelte';
  import LeaveRoomModal from './components/modals/LeaveRoomModal.svelte';
  import QrModal from './components/modals/QrModal.svelte';
  import QuickSwitcher from './components/modals/QuickSwitcher.svelte';
  import Lightbox from './components/modals/Lightbox.svelte';
  import NoteModal from './components/modals/NoteModal.svelte';

  let ready = $state(false);
  let initError = $state('');
  let initializing = $state(false);
  let poller: VisibilityPoller | null = null;
  let pollerReady = $state(false);

  async function initialize(): Promise<void> {
    if (initializing) return;
    initializing = true;
    try {
      await appStore.init();
      try {
        await ensureLocalDbReady();
      } catch {
        // IndexedDB is optional; stores degrade to memory.
      }
      await Promise.all([draftsStore.init(appStore.localKey), messagesStore.init()]);
      initError = '';
      ready = true;
    } catch (err) {
      ready = false;
      initError = errorMessage(err, t('app.loadLocalFailed'));
    } finally {
      initializing = false;
    }
  }

  function handleResetDone(): void {
    if (initError) void initialize();
  }

  onMount(() => {
    settingsStore.init();
    const cleanupKb = setupKeyboardViewport();

    void initialize();
    void configStore.refresh();
    const onVisibility = () => {
      if (document.visibilityState === 'visible') void configStore.refresh();
    };
    document.addEventListener('visibilitychange', onVisibility);
    // Admin settings change rarely; skip the periodic refresh — a stale value
    // only surfaces as a one-off validation error until the next reload.
    // const configTimer = setInterval(() => {
    //   if (appStore.unlocked) void configStore.refresh();
    // }, 60_000);

    const initialPolling = resolvePollingConfig(settingsStore.value.pollingMs);
    poller = new VisibilityPoller({
      intervalMs: initialPolling.intervalMs,
      adaptive: initialPolling.adaptive,
      task: async (signal) => {
        if (!appStore.unlocked) return { polled: false, newMessages: 0 };
        await messagesStore.flushOutbox();
        return messagesStore.pollAllRooms(signal);
      },
    });
    pollerReady = true;

    const onKeydown = (e: KeyboardEvent) => {
      const target = e.target as HTMLElement | null;
      const isEditable = Boolean(
        target &&
          (target.tagName === 'INPUT' ||
            target.tagName === 'TEXTAREA' ||
            target.tagName === 'SELECT' ||
            target.isContentEditable)
      );
      const mod = e.ctrlKey || e.metaKey;
      const key = (e.key ?? '').toLowerCase();

      if (e.key === 'Escape' && modalsStore.top) {
        e.preventDefault();
        modalsStore.close();
        return;
      }

      if (!appStore.unlocked) return;

      if (mod && !e.shiftKey && key === 'k') {
        e.preventDefault();
        modalsStore.open('quickSwitcher');
      } else if (mod && (key === ',' || key === '/')) {
        e.preventDefault();
        modalsStore.open('settings');
      } else if (mod && e.shiftKey && key === 'n') {
        e.preventDefault();
        modalsStore.open('room');
      } else if (mod && e.shiftKey && key === 'q') {
        e.preventDefault();
        modalsStore.open('qr');
      } else if (mod && e.shiftKey && key === 'p') {
        e.preventDefault();
        modalsStore.open('profile', { mode: 'edit' });
      } else if (mod && key === 'f') {
        const searchBtn = document.querySelector<HTMLButtonElement>('.pane-chat button[aria-label*="earch" i], .pane-chat button[title*="earch" i]');
        const searchInput = document.querySelector<HTMLInputElement>('.pane-chat input[type="search"], .pane-chat input[placeholder*="earch" i]');
        if (searchInput) {
          e.preventDefault();
          searchInput.focus();
          searchInput.select();
        } else if (searchBtn) {
          e.preventDefault();
          searchBtn.click();
        } else {
          const sideSearch = document.querySelector<HTMLInputElement>('.pane-sidebar input[type="search"], .pane-sidebar input[placeholder*="earch" i]');
          if (sideSearch) {
            e.preventDefault();
            sideSearch.focus();
            sideSearch.select();
          }
        }
      } else if (!mod && !e.altKey && !isEditable && !modalsStore.top && key === '/') {
        const sideSearch = document.querySelector<HTMLInputElement>('.pane-sidebar input[type="search"], .pane-sidebar input[placeholder*="earch" i]');
        if (sideSearch) {
          e.preventDefault();
          sideSearch.focus();
          sideSearch.select();
        }
      } else if (e.altKey && !mod && (e.key === 'ArrowUp' || e.key === 'ArrowDown')) {
        const list = roomsStore.filtered;
        if (list.length === 0) return;
        e.preventDefault();
        const curIdx = list.findIndex((r) => r.name === appStore.activeRoom);
        const delta = e.key === 'ArrowDown' ? 1 : -1;
        const nextIdx = curIdx < 0 ? 0 : (curIdx + delta + list.length) % list.length;
        appStore.setActiveRoom(list[nextIdx].name);
      }
    };
    const onPopState = () => {
      if (modalsStore.handlePopState()) return;
      if (appStore.mobileView === 'chat') {
        appStore.handleMobilePopState();
      }
    };
    const onReconnected = () => {
      void configStore.refresh();
      if (appStore.unlocked) poller?.triggerNow();
    };

    window.addEventListener('keydown', onKeydown);
    window.addEventListener('popstate', onPopState);
    window.addEventListener('mastur:reconnected', onReconnected);

    return () => {
      cleanupKb();
      poller?.stop();
      document.removeEventListener('visibilitychange', onVisibility);
      // clearInterval(configTimer);
      window.removeEventListener('keydown', onKeydown);
      window.removeEventListener('popstate', onPopState);
      window.removeEventListener('mastur:reconnected', onReconnected);
    };
  });

  $effect(() => {
    const unlocked = appStore.unlocked;
    const cfg = resolvePollingConfig(settingsStore.value.pollingMs);
    void pollerReady;
    if (!poller) return;
    poller.configure(cfg.intervalMs, cfg.adaptive);
    if (unlocked) poller.start();
    else poller.stop();
  });

  $effect(() => {
    const unread = roomsStore.totalUnread;
    document.title = unread > 0 ? `(${unread}) Mastur` : 'Mastur';
  });

  // Inactivity auto-lock timer (1–5 minutes)
  $effect(() => {
    const minutes = settingsStore.value.autoLockMinutes;
    if (!appStore.unlocked || !minutes || minutes <= 0) return;

    let timer: ReturnType<typeof setTimeout>;
    const ms = minutes * 60_000;
    const reset = () => {
      clearTimeout(timer);
      timer = setTimeout(() => {
        if (appStore.unlocked) lockSession();
      }, ms);
    };

    reset();
    const events: (keyof WindowEventMap)[] = ['pointerdown', 'keydown', 'touchstart', 'wheel'];
    for (const ev of events) window.addEventListener(ev, reset, { passive: true });
    return () => {
      clearTimeout(timer);
      for (const ev of events) window.removeEventListener(ev, reset);
    };
  });
</script>

<div class="app-shell" class:mobile-chat={appStore.mobileView === 'chat'}>
  {#if initError}
    <div class="init-error" role="alert">
      <div class="init-error-card">
        <div class="init-error-icon"><Icon name="info" size={26} /></div>
        <h1>{t('app.initErrorTitle')}</h1>
        <p class="init-error-detail">{initError}</p>
        <p>{t('app.initErrorBody')}</p>
        <div class="init-error-actions">
          <button type="button" class="btn btn-primary full" onclick={() => void initialize()} disabled={initializing}>
            {initializing ? t('app.retrying') : t('common.retry')}
          </button>
          <button type="button" class="btn btn-danger-outline full" onclick={() => modalsStore.open('danger')}>
            {t('app.backupReset')}
          </button>
        </div>
      </div>
    </div>
  {:else if ready && appStore.unlocked}
    <div class="split-pane">
      <div class="pane-sidebar">
        <Sidebar />
      </div>
      <div class="pane-chat">
        <ChatPane />
      </div>
    </div>
  {:else if ready}
    <ProfileModal mode="auto" />
  {/if}
</div>

{#each modalsStore.stack as modal (modal.name)}
  {#if modal.name === 'profile'}
    <ProfileModal mode={(modal.props?.mode as 'auto' | 'edit') ?? 'edit'} onClose={() => modalsStore.close('profile')} />
  {:else if modal.name === 'changePass'}
    <ChangePassModal onClose={() => modalsStore.close('changePass')} />
  {:else if modal.name === 'danger'}
    <DangerModals onClose={() => modalsStore.close('danger')} onResetDone={handleResetDone} />
  {:else if modal.name === 'settings'}
    <SettingsModal onClose={() => modalsStore.close('settings')} />
  {:else if modal.name === 'room'}
    <RoomModal onClose={() => modalsStore.close('room')} />
  {:else if modal.name === 'members'}
    <MembersModal
      roomName={modal.props?.roomName as string | undefined}
      onClose={() => modalsStore.close('members')}
    />
  {:else if modal.name === 'leaveRoom'}
    <LeaveRoomModal
      roomName={modal.props?.roomName as string | undefined}
      onClose={() => modalsStore.close('leaveRoom')}
    />
  {:else if modal.name === 'qr'}
    <QrModal onClose={() => modalsStore.close('qr')} />
  {:else if modal.name === 'quickSwitcher'}
    <QuickSwitcher onClose={() => modalsStore.close('quickSwitcher')} />
  {:else if modal.name === 'note'}
    <NoteModal onClose={() => modalsStore.close('note')} />
  {:else if modal.name === 'lightbox'}
    <Lightbox
      src={String(modal.props?.src ?? '')}
      rawSrc={modal.props?.rawSrc ? String(modal.props.rawSrc) : ''}
      caption={String(modal.props?.caption ?? '')}
      onClose={() => modalsStore.close('lightbox')}
    />
  {/if}
{/each}

<ToastHost />

{#if appStore.showBioPrompt && appStore.unlocked}
  <div class="bio-backdrop" role="dialog" aria-modal="true" aria-labelledby="bio-prompt-title">
    <div class="bio-card">
      <div class="bio-icon"><Icon name="fingerprint" size={28} /></div>
      <h3 id="bio-prompt-title">{t('app.bioPromptTitle')}</h3>
      <p>{t('app.bioPromptPrefix')}<strong>{t('app.bioPromptStrong')}</strong>{t('app.bioPromptSuffix')}</p>
      <div class="bio-actions">
        <button
          type="button"
          class="btn btn-ghost"
          onclick={() => {
            markBiometricAsked();
            appStore.dismissBioPrompt();
          }}
        >{t('app.notNow')}</button>
        <button
          type="button"
          class="btn btn-primary"
          onclick={async () => {
            const ok = await registerBiometric(appStore.sessionPassphrase, appStore.profile?.name ?? t('common.user'));
            appStore.dismissBioPrompt();
            if (ok) {
              toastsStore.show(t('app.bioEnabledToast'), 'success');
            } else {
              markBiometricAsked();
              toastsStore.show(t('app.bioSkippedToast'), 'info');
            }
          }}
        >{t('app.enable')}</button>
      </div>
    </div>
  </div>
{/if}

<style>
  .app-shell {
    height: var(--app-h, 100dvh);
    width: 100%;
    display: flex;
    flex-direction: column;
    overflow: hidden;
  }
  .split-pane {
    flex: 1;
    display: flex;
    min-height: 0;
    width: 100%;
  }
  .pane-sidebar {
    height: 100%;
    flex-shrink: 0;
  }
  .pane-chat {
    flex: 1;
    height: 100%;
    min-width: 0;
  }

  @media (max-width: 768px) {
    .pane-sidebar,
    .pane-chat {
      width: 100%;
    }
    .app-shell:not(.mobile-chat) .pane-chat {
      display: none;
    }
    .app-shell.mobile-chat .pane-sidebar {
      display: none;
    }
  }

  .bio-backdrop {
    position: fixed;
    inset: 0;
    z-index: 400;
    background: rgba(0, 0, 0, 0.45);
    display: flex;
    align-items: center;
    justify-content: center;
    padding: 16px;
  }
  .bio-card {
    width: 100%;
    max-width: 340px;
    background: var(--bg-surface);
    border: 1px solid var(--border);
    border-radius: var(--radius-lg);
    padding: 20px;
    text-align: center;
  }
  .bio-icon {
    width: 52px;
    height: 52px;
    border-radius: 50%;
    margin: 0 auto 12px;
    display: grid;
    place-items: center;
    background: var(--accent-soft);
    color: var(--accent);
  }
  .bio-card h3 {
    margin: 0 0 8px;
    font-size: 1.05rem;
  }
  .bio-card p {
    margin: 0 0 16px;
    font-size: 0.88rem;
    color: var(--text-secondary);
    line-height: 1.45;
  }
  .bio-actions {
    display: grid;
    grid-template-columns: 1fr 1fr;
    gap: 8px;
  }

  .init-error {
    flex: 1;
    display: grid;
    place-items: center;
    padding: 16px;
    background: var(--bg-app);
  }
  .init-error-card {
    width: 100%;
    max-width: 420px;
    background: var(--bg-sidebar);
    border: 1px solid var(--border);
    border-radius: var(--radius-lg);
    padding: 24px;
    text-align: center;
    box-shadow: var(--shadow-lg);
  }
  .init-error-icon {
    width: 52px;
    height: 52px;
    border-radius: 50%;
    margin: 0 auto 12px;
    display: grid;
    place-items: center;
    background: var(--accent-soft);
    color: var(--accent);
  }
  .init-error-card h1 {
    margin: 0 0 10px;
    font-size: 1.15rem;
  }
  .init-error-card p {
    margin: 0 0 10px;
    color: var(--text-secondary);
    font-size: 0.9rem;
    line-height: 1.5;
  }
  .init-error-detail {
    color: var(--danger) !important;
    word-break: break-word;
  }
  .init-error-actions {
    display: grid;
    gap: 8px;
    margin-top: 18px;
  }
</style>
