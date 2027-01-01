<script lang="ts">
  import { onDestroy } from 'svelte';
  import { KEYS, readJson, writeJson } from '../../core/storage';
  import { t } from '../../i18n/index.svelte';

  interface Props {
    onSelect: (emoji: string) => void;
  }
  let { onSelect }: Props = $props();

  const COMMON_EMOJIS = [
    '😐','😂','🤣','❤️','💋','😍','😘','🥰','🔥','🙈','😝','😎','😌',
    '🌹','🪻','😭','😔','🥺','🤔','😋','🦖','😱','🤦🏻‍♀️','🤦🏻‍♂️',
    '👍','🥹','😁','😡','💔','🙏','🤢','✋','🐠','🐈','🐼','🐓','🦟',
    '😀','😃','😄','😅','🙂','🙃','😉','😊','😇','😆','😗','😙',
    '😚','😜','🤪','🤨','🧐','🤓','😳','🥵','🥶','😰','😥','😓',
    '🤗','🤭','🤫','🤥','😶','😑','😬','🙄','😯','😲','😴','🤤',
    '😪','😵','🤯','🤠','🥳','🥸','😕','🙁','😟','😮','🤐','🥴',
    '😵‍💫','🤕','👌','🤌','🤏','✌️','🤞','🤟','🤘','🤙','👈','👉',
    '👆','👇','☝️','👋','🤚','🖐️','🖖','👏','🙌','🤝','💪','🫶',
    '🫡','💅','🤳','👀','💀','👻','👽','🤖','🎃','😈','👿','💩',
    '🤡','🤩','💯','💢','💥','💫','💦','💤','💨','🎉','🎊','🎁',
    '🏆','⚡','✅','❌','❓','❗','⚠️','🚀','☕','🍕','🍰','🍻',
    '🌙','☀️','🌈','⭐','🌸','🌻',
  ];

  const emojiOrder = new Map<string, number>();
  COMMON_EMOJIS.forEach((e, i) => {
    if (!emojiOrder.has(e)) emojiOrder.set(e, i);
  });

  function loadUsage(): Record<string, number> {
    const parsed = readJson<unknown>(KEYS.emojiUsage, {});
    return parsed && typeof parsed === 'object' ? (parsed as Record<string, number>) : {};
  }

  function sortByUsage(usage: Record<string, number>): string[] {
    return [...COMMON_EMOJIS].sort((a, b) => {
      const diff = (usage[b] || 0) - (usage[a] || 0);
      if (diff !== 0) return diff;
      return (emojiOrder.get(a) ?? 0) - (emojiOrder.get(b) ?? 0);
    });
  }

  let usage = $state<Record<string, number>>(loadUsage());
  let sorted = $state<string[]>(sortByUsage(loadUsage()));
  let sortTimer: ReturnType<typeof setTimeout> | null = null;
  let stripEl: HTMLDivElement | undefined = $state();

  function pick(emoji: string) {
    usage = { ...usage, [emoji]: (usage[emoji] || 0) + 1 };
    writeJson(KEYS.emojiUsage, usage);
    onSelect(emoji);
    if (sortTimer) clearTimeout(sortTimer);
    sortTimer = setTimeout(() => {
      sorted = sortByUsage(usage);
    }, 3000);
  }

  $effect(() => {
    const el = stripEl;
    if (!el) return;
    const onWheel = (e: WheelEvent) => {
      if (e.deltaY === 0 || e.deltaX !== 0) return;
      if (el.scrollWidth <= el.clientWidth) return;
      e.preventDefault();
      const dir = typeof document !== 'undefined' && document.documentElement.dir === 'rtl' ? -1 : 1;
      el.scrollLeft += dir * e.deltaY;
    };
    el.addEventListener('wheel', onWheel, { passive: false });
    return () => el.removeEventListener('wheel', onWheel);
  });

  onDestroy(() => {
    if (sortTimer) clearTimeout(sortTimer);
  });
</script>

<div class="emoji-strip" role="toolbar" aria-label={t('emoji.toolbar')} bind:this={stripEl}>
  {#each sorted as em (em)}
    <button
      type="button"
      class="emoji-option"
      title={usage[em] ? t('emoji.used', { count: usage[em] }) : undefined}
      onmousedown={(e) => e.preventDefault()}
      onclick={() => pick(em)}
    >{em}</button>
  {/each}
</div>

<style>
  .emoji-strip {
    display: flex;
    align-items: center;
    gap: 2px;
    padding: 5px 10px;
    border-top: 1px solid var(--border);
    background: var(--bg-sidebar);
    overflow-x: auto;
    overflow-y: hidden;
    white-space: nowrap;
    -webkit-overflow-scrolling: touch;
    scrollbar-width: none;
    -ms-overflow-style: none;
  }
  .emoji-strip::-webkit-scrollbar {
    width: 0;
    height: 0;
    display: none;
  }
  .emoji-option {
    flex: 0 0 auto;
    width: 34px;
    height: 34px;
    border-radius: var(--radius-sm);
    font-size: 1.35rem;
    line-height: 1;
    display: grid;
    place-items: center;
    transition: background 0.12s, transform 0.1s;
  }
  @media (hover: hover) {
    .emoji-option:hover {
      background: var(--bg-surface-hover);
      transform: scale(1.12);
    }
  }
  .emoji-option:active {
    background: var(--bg-surface-hover);
    transform: scale(0.94);
  }
  .emoji-option:focus,
  .emoji-option:focus-visible {
    outline: none;
  }
</style>
