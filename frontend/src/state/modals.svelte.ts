import type { ModalEntry, ModalName } from '../core/types';

let stack = $state<ModalEntry[]>([]);
let ignoreNextPop = false;

function hasModalHistoryState(): boolean {
  if (typeof window === 'undefined' || !window.history?.state) return false;
  return Boolean((window.history.state as { masturModal?: unknown }).masturModal);
}

export const modalsStore = {
  get stack() {
    return stack;
  },
  get top(): ModalEntry | null {
    return stack.length > 0 ? stack[stack.length - 1] : null;
  },
  open(name: ModalName, props?: Record<string, unknown>): void {
    const existing = stack.findIndex((m) => m.name === name);
    if (existing >= 0) {
      stack = stack.map((m, i) => (i === existing ? { name, props } : m));
      return;
    }
    stack = [...stack, { name, props }];
    // One shared history sentinel for the whole modal layer; extra modals do
    // not add entries, so closing a non-top modal cannot leave stale entries.
    if (
      typeof window !== 'undefined' &&
      window.history?.pushState &&
      !hasModalHistoryState()
    ) {
      window.history.pushState({ ...(window.history.state ?? {}), masturModal: true }, '');
    }
  },
  close(name?: ModalName): void {
    const topName = stack.length > 0 ? stack[stack.length - 1].name : null;
    if (!topName) return;
    const target = name ?? topName;
    const wasTop = target === topName;
    stack = name ? stack.filter((m) => m.name !== name) : stack.slice(0, -1);
    if (
      wasTop &&
      stack.length === 0 &&
      hasModalHistoryState() &&
      typeof window !== 'undefined' &&
      window.history?.back
    ) {
      ignoreNextPop = true;
      window.history.back();
    }
  },
  closeAll(): void {
    const count = stack.length;
    stack = [];
    if (
      count > 0 &&
      hasModalHistoryState() &&
      typeof window !== 'undefined' &&
      window.history?.back
    ) {
      ignoreNextPop = true;
      window.history.back();
    }
  },
  handlePopState(): boolean {
    if (ignoreNextPop) {
      ignoreNextPop = false;
      return true;
    }
    if (stack.length > 0) {
      stack = stack.slice(0, -1);
      if (
        stack.length > 0 &&
        typeof window !== 'undefined' &&
        window.history?.pushState
      ) {
        window.history.pushState({ ...(window.history.state ?? {}), masturModal: true }, '');
      }
      return true;
    }
    if (hasModalHistoryState()) {
      // Forward navigation into a leftover modal sentinel.
      if (typeof window !== 'undefined' && window.history?.back) {
        ignoreNextPop = true;
        window.history.back();
      }
      return true;
    }
    return false;
  },
};
