<script lang="ts">
  import type { HTMLInputAttributes } from 'svelte/elements';
  import Icon from '../icons/Icon.svelte';
  import { t } from '../../i18n/index.svelte';

  interface Props {
    id: string;
    value?: string;
    placeholder?: string;
    autocomplete?: HTMLInputAttributes['autocomplete'];
    inputmode?: 'numeric' | 'text';
    pattern?: string;
    maxlength?: number;
    autofocus?: boolean;
    match?: boolean;
    sanitize?: (value: string) => string;
  }

  let {
    id,
    value = $bindable(''),
    placeholder = '',
    autocomplete,
    inputmode,
    pattern,
    maxlength,
    autofocus = false,
    match = false,
    sanitize,
  }: Props = $props();

  let visible = $state(false);

  function handleInput(e: Event) {
    const input = e.currentTarget as HTMLInputElement;
    const next = sanitize ? sanitize(input.value) : input.value;
    if (input.value !== next) input.value = next;
    value = next;
  }
</script>

<div class={match ? 'password-wrap match' : 'password-wrap'}>
  <input
    {id}
    type={visible ? 'text' : 'password'}
    {value}
    {placeholder}
    {autocomplete}
    {inputmode}
    {pattern}
    {maxlength}
    data-autofocus={autofocus ? '' : undefined}
    oninput={handleInput}
  />
  <button
    type="button"
    class="eye-btn"
    tabindex="-1"
    aria-label={visible ? t('password.hide') : t('password.show')}
    title={visible ? t('password.hide') : t('password.show')}
    aria-pressed={visible}
    onclick={() => (visible = !visible)}
  >
    <Icon name={visible ? 'eye-off' : 'eye'} size={18} />
  </button>
</div>

<style>
  .password-wrap {
    position: relative;
    display: flex;
    align-items: center;
    width: 100%;
  }
  .password-wrap input {
    width: 100%;
    box-sizing: border-box;
    padding-inline-end: 42px;
  }
  .password-wrap input::-ms-reveal,
  .password-wrap input::-ms-clear {
    display: none;
  }
  .password-wrap.match input {
    border-color: #22c55e;
  }
  .password-wrap.match input:focus {
    border-color: #22c55e;
    box-shadow: 0 0 0 2px color-mix(in srgb, #22c55e 22%, transparent);
  }
  .eye-btn {
    position: absolute;
    inset-inline-end: 4px;
    top: 50%;
    transform: translateY(-50%);
    width: 34px;
    height: 34px;
    display: inline-flex;
    align-items: center;
    justify-content: center;
    color: var(--text-hint);
    border-radius: var(--radius-sm, 6px);
    transition: color 0.15s, background 0.15s;
  }
  .eye-btn:hover {
    color: var(--text-main);
    background: var(--bg-surface-hover);
  }
</style>
