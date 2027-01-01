interface LongPressOptions {
  durationMs?: number;
  /** Default true. Set false to ignore mouse/pen and only react to touch. */
  mouse?: boolean;
  onLongPress: (e: PointerEvent) => void;
}

export function longPress(node: HTMLElement, options: LongPressOptions) {
  let opts = options;
  let timer: ReturnType<typeof setTimeout> | null = null;
  let startX = 0;
  let startY = 0;
  let suppressClick = false;

  function cancel() {
    if (timer) {
      clearTimeout(timer);
      timer = null;
    }
  }

  function onClickCapture(e: MouseEvent) {
    if (!suppressClick) return;
    suppressClick = false;
    e.preventDefault();
    e.stopImmediatePropagation();
  }

  function onPointerDown(e: PointerEvent) {
    suppressClick = false;
    if (e.pointerType === 'mouse' && opts.mouse === false) return;
    if (e.pointerType === 'mouse' && e.button !== 0) return;
    startX = e.clientX;
    startY = e.clientY;
    timer = setTimeout(() => {
      navigator.vibrate?.(15);
      suppressClick = true;
      timer = null;
      opts.onLongPress(e);
    }, opts.durationMs ?? 450);
  }

  function onPointerMove(e: PointerEvent) {
    if (!timer) return;
    if (Math.hypot(e.clientX - startX, e.clientY - startY) > 10) {
      cancel();
    }
  }

  node.addEventListener('pointerdown', onPointerDown, { passive: true });
  node.addEventListener('pointermove', onPointerMove, { passive: true });
  node.addEventListener('pointerup', cancel, { passive: true });
  node.addEventListener('pointercancel', cancel, { passive: true });
  node.addEventListener('click', onClickCapture, true);

  return {
    update(next: LongPressOptions) {
      opts = next;
    },
    destroy() {
      cancel();
      node.removeEventListener('pointerdown', onPointerDown);
      node.removeEventListener('pointermove', onPointerMove);
      node.removeEventListener('pointerup', cancel);
      node.removeEventListener('pointercancel', cancel);
      node.removeEventListener('click', onClickCapture, true);
    },
  };
}
