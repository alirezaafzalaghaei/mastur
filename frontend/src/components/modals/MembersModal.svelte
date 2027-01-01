<script lang="ts">
  import { untrack } from 'svelte';
  import BottomSheet from './BottomSheet.svelte';
  import { getCachedSenderEmoji, stringToColor, stringToEmoji, stringToSoftBg } from '../../core/colors';
  import { formatDateTime, tryParseServerDate } from '../../core/dateFormat';
  import { errorMessage } from '../../core/utils';
  import { appStore } from '../../state/app.svelte';
  import { roomsStore, type MemberRow } from '../../state/rooms.svelte';
  import { getLocale, t, tn } from '../../i18n/index.svelte';

  interface Props {
    roomName?: string;
    onClose: () => void;
  }
  let { roomName, onClose }: Props = $props();

  let targetRoom = $derived(roomName ?? appStore.activeRoom ?? '');
  let members = $state<MemberRow[]>([]);
  let loading = $state(true);
  let error = $state('');
  let retryTick = $state(0);

  function formatJoinedAt(raw: string): string {
    if (!raw) return t('members.joinUnknown');
    const ts = tryParseServerDate(raw);
    if (ts === null) return raw;
    return formatDateTime(ts, getLocale());
  }

  let lastFetchedRoom = '';

  function retryLoad() {
    lastFetchedRoom = '';
    retryTick += 1;
  }

  $effect(() => {
    const rName = targetRoom;
    void retryTick;
    if (!rName) {
      loading = false;
      error = t('members.noRoom');
      return;
    }
    if (rName === lastFetchedRoom) return;
    lastFetchedRoom = rName;
    untrack(() => {
      const room = roomsStore.getByName(rName);
      if (!room) {
        loading = false;
        error = t('members.roomNotFound');
        return;
      }
      loading = true;
      error = '';
      void (async () => {
        try {
          const rawMembers = await roomsStore.fetchRoomMembers(room.name);
          if (targetRoom !== rName) return;
          const me = appStore.profile?.name;
          members = [...rawMembers].sort((a, b) => {
            const aIsMe = Boolean(me && a.username === me);
            const bIsMe = Boolean(me && b.username === me);
            if (aIsMe !== bIsMe) return aIsMe ? -1 : 1;
            const aTime = tryParseServerDate(a.joined_at);
            const bTime = tryParseServerDate(b.joined_at);
            if (aTime !== null && bTime !== null) return aTime - bTime;
            if ((aTime !== null) !== (bTime !== null)) return aTime !== null ? -1 : 1;
            return (a.username || '').localeCompare(b.username || '');
          });
        } catch (err) {
          if (targetRoom === rName) error = errorMessage(err, t('members.loadFailed'));
        } finally {
          if (targetRoom === rName) loading = false;
        }
      })();
    });
  });
</script>

<BottomSheet title={t('members.title', { room: targetRoom })} {onClose}>
  {#if loading}
    <p class="state-msg">{t('members.loading')}</p>
  {:else if error}
    <p class="state-msg err">{error}</p>
    <button class="btn btn-secondary full" type="button" onclick={retryLoad}>{t('common.retry')}</button>
  {:else if members.length === 0}
    <p class="state-msg">{t('members.empty')}</p>
  {:else}
    <div class="member-count">{tn('members.countOne', 'members.countOther', members.length)}</div>
    <ul class="member-list">
      {#each members as m (m.username + m.joined_at)}
        <li class="member-item">
          <div class="m-avatar" style="background:{stringToSoftBg(m.username, 20)};border:1.5px solid color-mix(in srgb, {stringToColor(m.username)} 28%, transparent);">{m.username === appStore.profile?.name && appStore.profile?.emoji ? appStore.profile.emoji : (m.avatar_id || getCachedSenderEmoji(targetRoom, m.username) || stringToEmoji(m.username))}</div>
          <div class="m-info">
            <div class="m-name" dir="auto">
              {m.username}
              {#if m.username === appStore.profile?.name}
                <span class="you-badge">{t('members.you')}</span>
              {/if}
            </div>
            <div class="m-date">{t('members.joined', { date: formatJoinedAt(m.joined_at) })}</div>
          </div>
        </li>
      {/each}
    </ul>
  {/if}
  <button class="btn btn-primary full" type="button" onclick={onClose}>{t('common.close')}</button>
</BottomSheet>

<style>
  .state-msg {
    text-align: center;
    color: var(--text-hint);
    padding: 18px 0;
    margin: 0;
  }
  .state-msg.err { color: var(--danger); }
  .member-count {
    font-size: 0.82em;
    font-weight: 600;
    color: var(--text-hint);
    margin-bottom: 8px;
  }
  .member-list {
    list-style: none;
    margin: 0 0 14px;
    padding: 0;
    max-height: 50vh;
    overflow-y: auto;
    display: flex;
    flex-direction: column;
    gap: 6px;
  }
  .member-item {
    display: flex;
    align-items: center;
    gap: 10px;
    padding: 8px 10px;
    border-radius: var(--radius-md);
    background: var(--bg-surface);
  }
  .m-avatar {
    width: 36px;
    height: 36px;
    border-radius: 50%;
    background: var(--accent);
    color: #fff;
    display: grid;
    place-items: center;
    font-weight: 700;
    flex-shrink: 0;
  }
  .m-info { min-width: 0; }
  .m-name {
    font-weight: 600;
    display: flex;
    align-items: center;
    gap: 6px;
  }
  .you-badge {
    font-size: 0.72em;
    padding: 1px 6px;
    border-radius: var(--radius-sm);
    background: var(--accent-soft);
    color: var(--accent);
    font-weight: 700;
  }
  .m-date {
    font-size: 0.76em;
    color: var(--text-hint);
  }
  .full { width: 100%; }
</style>
