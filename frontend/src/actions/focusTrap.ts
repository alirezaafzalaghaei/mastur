const FOCUSABLE =
  'a[href], button:not([disabled]), input:not([disabled]), select:not([disabled]), textarea:not([disabled]), [tabindex]:not([tabindex="-1"])';

export function focusTrap(node: HTMLElement, active = true) {
  let prevFocused: HTMLElement | null = null;
  let rafId = 0;

  function onKeydown(e: KeyboardEvent) {
    if (!active || e.key !== 'Tab') return;
    const items = Array.from(node.querySelectorAll<HTMLElement>(FOCUSABLE)).filter(
      (el) => el.offsetParent !== null
    );
    if (items.length === 0) return;
    const first = items[0];
    const last = items[items.length - 1];
    if (e.shiftKey && document.activeElement === first) {
      e.preventDefault();
      last.focus();
    } else if (!e.shiftKey && document.activeElement === last) {
      e.preventDefault();
      first.focus();
    }
  }

  function activate() {
    prevFocused = document.activeElement as HTMLElement | null;
    node.addEventListener('keydown', onKeydown);
    rafId = requestAnimationFrame(() => {
      rafId = 0;
      const target =
        node.querySelector<HTMLElement>('[data-autofocus]') ??
        Array.from(node.querySelectorAll<HTMLElement>(FOCUSABLE)).find(
          (el) => el.offsetParent !== null
        );
      target?.focus();
    });
  }

  function deactivate() {
    if (rafId) {
      cancelAnimationFrame(rafId);
      rafId = 0;
    }
    node.removeEventListener('keydown', onKeydown);
    prevFocused?.focus?.();
  }

  if (active) activate();

  return {
    update(next: boolean) {
      if (next === active) return;
      active = next;
      if (active) activate();
      else deactivate();
    },
    destroy() {
      deactivate();
    },
  };
}
