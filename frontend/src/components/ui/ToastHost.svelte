<script lang="ts">
  import { toastsStore } from '../../state/toasts.svelte';
  import Icon from '../icons/Icon.svelte';
  import { t } from '../../i18n/index.svelte';
</script>

{#if toastsStore.items.length > 0}
  <div class="toast-host" role="status" aria-live="polite">
    {#each toastsStore.items as toast (toast.id)}
      <div class="toast">
        <span>{toast.message}</span>
        <button class="toast-close" onclick={() => toastsStore.dismiss(toast.id)} aria-label={t('common.dismiss')}>
          <Icon name="close" size={14} />
        </button>
      </div>
    {/each}
  </div>
{/if}

<style>
  .toast-host {
    position: fixed;
    bottom: calc(108px + env(safe-area-inset-bottom, 0px));
    left: 50%;
    transform: translateX(-50%);
    z-index: 1200;
    display: flex;
    flex-direction: column;
    gap: 8px;
    width: min(92vw, 420px);
    pointer-events: none;
  }
  .toast {
    pointer-events: auto;
    display: flex;
    align-items: center;
    justify-content: space-between;
    gap: 12px;
    padding: 10px 14px;
    border-radius: var(--radius-md);
    background: #1e293b;
    color: #fff;
    box-shadow: var(--shadow-md);
    font-size: 0.9em;
    animation: sheet-up var(--dur-med) var(--ease-spring);
  }
  .toast-close {
    display: inline-flex;
    color: rgba(255, 255, 255, 0.8);
    padding: 2px;
  }
  .toast-close:hover { color: #fff; }
</style>
