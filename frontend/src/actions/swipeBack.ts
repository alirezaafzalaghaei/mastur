import { isDocumentRtl } from '../core/utils.ts';

interface SwipeBackOptions {
  enabled?: boolean;
  onBack: () => void;
}

export function swipeBack(node: HTMLElement, options: SwipeBackOptions) {
  let opts = options;
  let startX = 0;
  let startY = 0;
  let tracking = false;

  function onTouchStart(e: TouchEvent) {
    if (opts.enabled === false || e.touches.length !== 1) return;
    const t = e.touches[0];
    const rtl = isDocumentRtl();
    if (rtl) {
      if (t.clientX < window.innerWidth - 28) return;
    } else if (t.clientX > 28) {
      return;
    }
    startX = t.clientX;
    startY = t.clientY;
    tracking = true;
  }

  function onTouchEnd(e: TouchEvent) {
    if (!tracking) return;
    tracking = false;
    const t = e.changedTouches[0];
    const dx = (t.clientX - startX) * (isDocumentRtl() ? -1 : 1);
    const dy = Math.abs(t.clientY - startY);
    if (dx > 72 && dy < 60) {
      opts.onBack();
    }
  }

  node.addEventListener('touchstart', onTouchStart, { passive: true });
  node.addEventListener('touchend', onTouchEnd, { passive: true });

  return {
    update(next: SwipeBackOptions) {
      opts = next;
    },
    destroy() {
      node.removeEventListener('touchstart', onTouchStart);
      node.removeEventListener('touchend', onTouchEnd);
    },
  };
}
