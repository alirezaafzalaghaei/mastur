import type { ToastItem } from '../core/types';

let nextId = 1;
let items = $state<ToastItem[]>([]);

export const toastsStore = {
  get items() {
    return items;
  },
  show(message: string, type: ToastItem['type'] = 'info', timeoutMs = 3200): number {
    const id = nextId++;
    items = [...items, { id, message, type, timeoutMs }];
    if (timeoutMs > 0) {
      setTimeout(() => this.dismiss(id), timeoutMs);
    }
    return id;
  },
  dismiss(id: number): void {
    items = items.filter((t) => t.id !== id);
  },
};
