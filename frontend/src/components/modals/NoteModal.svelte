<script lang="ts">
  import BottomSheet from './BottomSheet.svelte';
  import { configStore } from '../../state/config.svelte';
  import { t } from '../../i18n/index.svelte';

  interface Props {
    onClose: () => void;
  }
  let { onClose }: Props = $props();

  const note = $derived(configStore.value.adminNote);
</script>

<BottomSheet title={t('note.title')} {onClose}>
  {#if note}
    <p class="admin-note" dir="auto">{note}</p>
  {:else}
    <p class="admin-note empty">{t('note.empty')}</p>
  {/if}
</BottomSheet>

<style>
  .admin-note {
    margin: 0;
    font-size: 0.96em;
    line-height: 1.55;
    color: var(--text-main);
    white-space: pre-wrap;
    overflow-wrap: anywhere;
  }
  .admin-note.empty {
    color: var(--text-secondary);
  }
</style>
