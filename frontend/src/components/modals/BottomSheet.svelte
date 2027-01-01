<script lang="ts">
  import type { Snippet } from 'svelte';
  import { focusTrap } from '../../actions/focusTrap';
  import Icon from '../icons/Icon.svelte';
  import { t } from '../../i18n/index.svelte';

  interface Props {
    title?: string;
    maxWidth?: string;
    closable?: boolean;
    onClose?: () => void;
    children: Snippet;
  }

  let { title = '', maxWidth = '440px', closable = true, onClose, children }: Props = $props();

  let dragY = $state(0);
  let dragging = $state(false);
  let startY = 0;

  function onHandleDown(e: PointerEvent) {
    if (!closable || e.pointerType === 'mouse') return;
    dragging = true;
    startY = e.clientY;
    dragY = 0;
  }
  function onHandleMove(e: PointerEvent) {
    if (!dragging) return;
    dragY = Math.max(0, e.clientY - startY);
  }
  function onHandleUp() {
    if (!dragging) return;
    dragging = false;
    if (dragY > 90) onClose?.();
    dragY = 0;
  }

  function onBackdropClick(e: MouseEvent) {
    if (closable && e.target === e.currentTarget) {
      onClose?.();
    }
  }
</script>

<!-- svelte-ignore a11y_click_events_have_key_events -->
<!-- svelte-ignore a11y_no_static_element_interactions -->
<div class="backdrop" onclick={onBackdropClick}>
  <div
    class="sheet"
    role="dialog"
    aria-modal="true"
    aria-label={title || t('common.dialog')}
    style="max-width:{maxWidth}; transform: translateY({dragY}px);"
    use:focusTrap={true}
  >
    <div
      class="grab-area"
      onpointerdown={onHandleDown}
      onpointermove={onHandleMove}
      onpointerup={onHandleUp}
      onpointercancel={onHandleUp}
    >
      <div class="grab-bar"></div>
    </div>
    {#if title || closable}
      <header class="sheet-header">
        <h2>{title}</h2>
        {#if closable}
          <button class="icon-btn" onclick={() => onClose?.()} title={t('common.close')} aria-label={t('common.close')}>
            <Icon name="close" size={18} />
          </button>
        {/if}
      </header>
    {/if}
    <div class="sheet-body">
      {@render children()}
    </div>
  </div>
</div>

<style>
  .backdrop {
    position: fixed;
    inset: 0;
    z-index: 900;
    background: rgba(10, 15, 22, 0.55);
    display: flex;
    align-items: center;
    justify-content: center;
    padding: 16px;
    animation: fade-in var(--dur-fast) var(--ease-out);
  }
  .sheet {
    width: 100%;
    max-height: 90dvh;
    background: var(--bg-sidebar);
    border: 1px solid var(--border);
    border-radius: var(--radius-lg);
    box-shadow: var(--shadow-lg);
    display: flex;
    flex-direction: column;
    overflow: hidden;
    animation: sheet-up var(--dur-med) var(--ease-spring);
  }
  .grab-area {
    display: none;
    justify-content: center;
    padding: 10px 0 4px;
    touch-action: none;
  }
  .grab-bar {
    width: 36px;
    height: 3px;
    border-radius: 2px;
    background: var(--border);
  }
  .sheet-header {
    display: flex;
    align-items: center;
    justify-content: space-between;
    padding: 14px 18px;
    border-bottom: 1px solid var(--border);
  }
  .sheet-header h2 {
    margin: 0;
    font-size: 1.08em;
    font-weight: 700;
  }
  .sheet-body {
    padding: 18px;
    overflow-y: auto;
  }
  @media (max-width: 640px) {
    .backdrop {
      align-items: flex-end;
      padding: 0;
    }
    .sheet {
      max-width: 100% !important;
      border-bottom-left-radius: 0;
      border-bottom-right-radius: 0;
      border-bottom: none;
      max-height: 92dvh;
    }
    .grab-area {
      display: flex;
    }
  }
</style>
