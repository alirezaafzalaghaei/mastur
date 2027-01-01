<script lang="ts">
  import { getRoomAvatarEmojis, stringToColor, stringToSoftBg } from '../../core/colors';
  import { formatTtlLabel, formatTtlShort } from '../../core/config';
  import { getLocale, t } from '../../i18n/index.svelte';

  let {
    name,
    emojis = [],
    size = 42,
    ttlMinutes = 0,
  }: {
    name: string;
    emojis?: string[];
    size?: number;
    ttlMinutes?: number | null;
  } = $props();

  const totalCount = $derived(Math.max(emojis.length, 1));
  const shownEmojis = $derived(
    getRoomAvatarEmojis(name, Math.min(totalCount, 4), emojis)
  );
  const hasMore = $derived(totalCount > 4);
  const extraCount = $derived(totalCount - 4);
  const ttlShort = $derived(
    typeof ttlMinutes === 'number' && ttlMinutes > 0 ? formatTtlShort(ttlMinutes, getLocale()) : ''
  );
  const badgeSize = $derived(size >= 44 ? 20 : 18);
  const layoutClass = $derived(
    shownEmojis.length === 1
      ? 'count-1'
      : shownEmojis.length === 2
        ? 'count-2'
        : shownEmojis.length === 3
          ? 'count-3'
          : 'count-4'
  );
</script>

<span
  class="room-avatar-collage {layoutClass}"
  style="width:{size}px;height:{size}px;background:{stringToSoftBg(name, 20)};border-color:color-mix(in srgb, {stringToColor(name)} 28%, transparent);"
  aria-hidden="true"
>
  {#each shownEmojis as emoji, i (i + '-' + emoji)}
    <span class="cell cell-{i}">{emoji}</span>
  {/each}
  {#if hasMore}
    <span class={`more-badge${ttlShort ? ' top-right' : ''}`} title={t('avatar.members', { count: totalCount })}>+{extraCount > 9 ? '' : extraCount}</span>
  {/if}
  {#if ttlShort}
    <span
      class={`ttl-badge${ttlShort.length >= 3 ? ' compact' : ''}`}
      style="width:{badgeSize}px;height:{badgeSize}px;background:color-mix(in srgb, {stringToColor(name)} 78%, #000 22%);"
      title={t('avatar.lifespan', { label: formatTtlLabel(ttlMinutes ?? 0, getLocale()) })}
    >
      <svg class="ttl-ring" viewBox="0 0 24 24" aria-hidden="true">
        <circle
          cx="12"
          cy="12"
          r="9.5"
          fill="none"
          stroke="currentColor"
          stroke-width="2"
          stroke-linecap="round"
          stroke-dasharray="30 4 4 4 4 4 4 5.7"
          transform="rotate(90 12 12)"
        />
      </svg>
      <span class="ttl-text">{ttlShort}</span>
    </span>
  {/if}
</span>

<style>
  .room-avatar-collage {
    position: relative;
    display: inline-grid;
    flex-shrink: 0;
    border-radius: 50%;
    border: 1.5px solid transparent;
    overflow: visible;
    user-select: none;
    box-sizing: border-box;
    line-height: 1;
  }

  .cell {
    display: grid;
    place-items: center;
    line-height: 1;
  }

  /* 1 emoji: centered */
  .count-1 {
    place-items: center;
  }
  .count-1 .cell {
    font-size: 1.25em;
  }

  /* 2 emojis: diagonal split */
  .count-2 .cell {
    position: absolute;
    font-size: 0.88em;
  }
  .count-2 .cell-0 {
    top: 14%;
    left: 14%;
  }
  .count-2 .cell-1 {
    bottom: 14%;
    right: 14%;
  }

  /* 3 emojis: triangle (top center, bottom-left, bottom-right) */
  .count-3 .cell {
    position: absolute;
    font-size: 0.74em;
  }
  .count-3 .cell-0 {
    top: 10%;
    left: 50%;
    transform: translateX(-50%);
  }
  .count-3 .cell-1 {
    bottom: 14%;
    left: 13%;
  }
  .count-3 .cell-2 {
    bottom: 14%;
    right: 13%;
  }

  /* 4+ emojis: 2x2 grid */
  .count-4 {
    grid-template-columns: 1fr 1fr;
    grid-template-rows: 1fr 1fr;
    place-items: center;
    padding: 4px;
    gap: 1px;
  }
  .count-4 .cell {
    font-size: 0.68em;
  }

  .more-badge {
    position: absolute;
    inset-inline-end: -3px;
    bottom: -3px;
    min-width: 16px;
    height: 16px;
    padding: 0 3px;
    border-radius: 999px;
    background: var(--accent);
    color: var(--accent-contrast, #fff);
    font-size: 9.5px;
    font-weight: 700;
    line-height: 16px;
    text-align: center;
    box-shadow: 0 0 0 2px var(--bg-sidebar);
    box-sizing: border-box;
  }

  .more-badge.top-right {
    top: -3px;
    bottom: auto;
  }

  .ttl-badge {
    position: absolute;
    inset-inline-end: -3px;
    bottom: -3px;
    display: grid;
    place-items: center;
    border-radius: 50%;
    color: #fff;
    box-shadow: 0 0 0 1.5px var(--bg-sidebar);
    box-sizing: border-box;
    pointer-events: auto;
  }

  .ttl-ring {
    position: absolute;
    inset: 0;
    width: 100%;
    height: 100%;
    pointer-events: none;
  }

  .ttl-text {
    position: relative;
    font-size: 7.5px;
    font-weight: 700;
    line-height: 1;
    letter-spacing: -0.04em;
    font-variant-numeric: tabular-nums;
    text-align: center;
    padding-top: 0.5px;
  }

  .ttl-badge.compact .ttl-text {
    font-size: 6px;
    letter-spacing: -0.06em;
  }
</style>
