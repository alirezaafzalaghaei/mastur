import { isDocumentRtl } from '../core/utils.ts';

interface SwipeReplyOptions {
  enabled?: boolean;
  threshold?: number;
  onReply: () => void;
}

export function swipeReply(node: HTMLElement, options: SwipeReplyOptions) {
  let opts = options;
  let startX = 0;
  let startY = 0;
  let dx = 0;
  let tracking = false;
  let triggered = false;
  let horizontal = false;
  let threshold = opts.threshold ?? 56;
  const prevTouchAction = node.style.touchAction;
  node.style.touchAction = 'pan-y';

  function onPointerDown(e: PointerEvent) {
    if (opts.enabled === false || e.pointerType === 'mouse') return;
    startX = e.clientX;
    startY = e.clientY;
    dx = 0;
    tracking = true;
    triggered = false;
    horizontal = false;
    node.style.transition = 'none';
  }

  function onPointerMove(e: PointerEvent) {
    if (!tracking) return;
    const rtl = isDocumentRtl();
    const rawDx = (e.clientX - startX) * (rtl ? -1 : 1);
    const rawDy = e.clientY - startY;
    if (!horizontal) {
      if (Math.abs(rawDy) > Math.abs(rawDx) && Math.abs(rawDy) > 10) {
        tracking = false;
        node.style.transform = '';
        return;
      }
      if (rawDx > 10 && Math.abs(rawDx) > Math.abs(rawDy)) {
        horizontal = true;
      } else {
        return;
      }
    }
    if (e.cancelable) e.preventDefault();
    if (rawDx < 0) return;
    // rubberband damping
    dx = Math.min(82, rawDx * 0.65);
    node.style.transform = `translate3d(${rtl ? -dx : dx}px, 0, 0)`;
    if (dx >= threshold && !triggered) {
      triggered = true;
      navigator.vibrate?.(12);
    }
  }

  function finish() {
    if (!tracking) return;
    tracking = false;
    horizontal = false;
    node.style.transition = 'transform 180ms cubic-bezier(0.2, 0.8, 0.2, 1)';
    node.style.transform = '';
    if (triggered) {
      opts.onReply();
    }
  }

  node.addEventListener('pointerdown', onPointerDown, { passive: true });
  node.addEventListener('pointermove', onPointerMove, { passive: false });
  node.addEventListener('pointerup', finish, { passive: true });
  node.addEventListener('pointercancel', finish, { passive: true });

  return {
    update(next: SwipeReplyOptions) {
      opts = next;
      threshold = next.threshold ?? 56;
    },
    destroy() {
      node.style.touchAction = prevTouchAction;
      node.removeEventListener('pointerdown', onPointerDown);
      node.removeEventListener('pointermove', onPointerMove);
      node.removeEventListener('pointerup', finish);
      node.removeEventListener('pointercancel', finish);
    },
  };
}
