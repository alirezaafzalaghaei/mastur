<script lang="ts">
  import { onMount } from 'svelte';
  import BottomSheet from './BottomSheet.svelte';
  import { roomsStore } from '../../state/rooms.svelte';
  import { appStore } from '../../state/app.svelte';
  import { t } from '../../i18n/index.svelte';

  interface Props { onClose: () => void; }
  let { onClose }: Props = $props();

  let query = $state('');
  let selectedIdx = $state(0);
  let inputEl: HTMLInputElement | undefined = $state();

  onMount(() => {
    requestAnimationFrame(() => inputEl?.focus());
  });

  let results = $derived(
    roomsStore.items.filter((r) => {
      const q = query.trim().toLowerCase();
      return !q || r.name.toLowerCase().includes(q) || (r.lastMessagePreview ?? '').toLowerCase().includes(q);
    })
  );

  function openRoom(name: string) {
    appStore.setActiveRoom(name);
    onClose();
  }

  function onKeydown(e: KeyboardEvent) {
    if (e.key === 'ArrowDown') {
      e.preventDefault();
      selectedIdx = Math.min(results.length - 1, selectedIdx + 1);
    } else if (e.key === 'ArrowUp') {
      e.preventDefault();
      selectedIdx = Math.max(0, selectedIdx - 1);
    } else if (e.key === 'Enter' && results[selectedIdx]) {
      e.preventDefault();
      openRoom(results[selectedIdx].name);
    }
  }
</script>

<BottomSheet title={t('quick.title')} maxWidth="440px" {onClose}>
  <input
    bind:this={inputEl}
    class="qs-input"
    type="text"
    placeholder={t('quick.placeholder')}
    bind:value={query}
    oninput={() => (selectedIdx = 0)}
    onkeydown={onKeydown}
    data-autofocus
  />
  <div class="qs-list">
    {#each results as room, i (room.name)}
      <button
        type="button"
        class="qs-item"
        class:selected={i === selectedIdx}
        onclick={() => openRoom(room.name)}
      >
        <span class="qs-avatar">{room.name.slice(0, 1).toUpperCase()}</span>
        <span class="qs-meta">
          <span class="qs-name" dir="auto">{room.name}</span>
          {#if room.lastMessagePreview}
            <span class="qs-preview" dir="auto">{room.lastMessagePreview}</span>
          {/if}
        </span>
        {#if room.unread}
          <span class="badge">{room.unread}</span>
        {/if}
      </button>
    {:else}
      <p class="empty">{t('quick.empty')}</p>
    {/each}
  </div>
</BottomSheet>

<style>
  .qs-input {
    width: 100%;
    padding: 10px 12px;
    border-radius: var(--radius-md);
    border: 1px solid var(--border);
    background: var(--bg-surface);
    margin-bottom: 10px;
  }
  .qs-list {
    display: flex;
    flex-direction: column;
    gap: 2px;
    max-height: 320px;
    overflow-y: auto;
  }
  .qs-item {
    display: flex;
    align-items: center;
    gap: 10px;
    padding: 8px 10px;
    border-radius: var(--radius-md);
    text-align: start;
    width: 100%;
  }
  .qs-item.selected,
  .qs-item:hover {
    background: var(--accent-soft);
  }
  .qs-avatar {
    width: 34px;
    height: 34px;
    border-radius: 50%;
    background: var(--accent);
    color: #fff;
    display: grid;
    place-items: center;
    font-weight: 700;
    flex-shrink: 0;
  }
  .qs-meta {
    display: flex;
    flex-direction: column;
    min-width: 0;
    flex: 1;
  }
  .qs-name { font-weight: 600; font-size: 0.94em; }
  .qs-preview {
    font-size: 0.82em;
    color: var(--text-hint);
    white-space: nowrap;
    overflow: hidden;
    text-overflow: ellipsis;
  }
  .badge {
    background: var(--accent);
    color: #fff;
    font-size: 0.75em;
    font-weight: 700;
    padding: 2px 7px;
    border-radius: var(--radius-sm);
  }
  .empty { text-align: center; color: var(--text-hint); margin: 16px 0; font-size: 0.9em; }
</style>
