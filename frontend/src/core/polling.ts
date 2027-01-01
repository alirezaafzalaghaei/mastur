export interface PollResult {
  polled: boolean;
  newMessages: number;
}

interface PollerOptions {
  intervalMs: number;
  adaptive?: boolean;
  maxBackoffMs?: number;
  task: (signal: AbortSignal) => Promise<PollResult | void>;
  onError?: (err: unknown, consecutiveErrors: number) => void;
}

export const DEFAULT_DYNAMIC_BASE_MS = 3000;
export const IDLE_MAX_MS = 30_000;
export const HIDDEN_MULTIPLIER = 3;

export interface PollingConfig {
  intervalMs: number;
  adaptive: boolean;
}

export function resolvePollingConfig(setting: number | 'dynamic'): PollingConfig {
  return setting === 'dynamic'
    ? { intervalMs: DEFAULT_DYNAMIC_BASE_MS, adaptive: true }
    : { intervalMs: setting, adaptive: false };
}

const FIBONACCI = [1, 1, 2, 3, 5, 8, 13, 21, 34, 55, 89];

export function adaptiveDelayMs(baseMs: number, idleLevel: number): number {
  const index = Math.min(Math.max(idleLevel, 0), FIBONACCI.length - 1);
  const idleMax = Math.max(baseMs, IDLE_MAX_MS);
  return Math.min(idleMax, baseMs * FIBONACCI[index]);
}

export function pollDelayMs(opts: {
  baseMs: number;
  idleLevel: number;
  consecutiveErrors?: number;
  hidden?: boolean;
  maxBackoffMs?: number;
}): number {
  const errors = opts.consecutiveErrors ?? 0;
  const idleDelay = adaptiveDelayMs(opts.baseMs, opts.idleLevel);
  const errorDelay =
    errors > 0
      ? Math.min(opts.maxBackoffMs ?? 30_000, opts.baseMs * Math.pow(2, Math.min(errors, 4)))
      : 0;
  const delay = Math.max(idleDelay, errorDelay);
  return opts.hidden ? delay * HIDDEN_MULTIPLIER : delay;
}

type ActivityListener = () => void;
const activityListeners = new Set<ActivityListener>();

export function onPollingActivity(listener: ActivityListener): () => void {
  activityListeners.add(listener);
  return () => {
    activityListeners.delete(listener);
  };
}

export function notifyPollingActivity(): void {
  for (const listener of activityListeners) listener();
}

export class VisibilityPoller {
  private intervalMs: number;
  private adaptive: boolean;
  private maxBackoffMs: number;
  private task: (signal: AbortSignal) => Promise<PollResult | void>;
  private onError?: (err: unknown, consecutiveErrors: number) => void;
  private timer: ReturnType<typeof setTimeout> | null = null;
  private controller: AbortController | null = null;
  private running = false;
  private inFlight = false;
  private triggerPending = false;
  private consecutiveErrors = 0;
  private idleLevel = 0;
  private activityEpoch = 0;
  private unsubscribeActivity: (() => void) | null = null;

  constructor(opts: PollerOptions) {
    this.intervalMs = opts.intervalMs;
    this.adaptive = opts.adaptive ?? true;
    this.maxBackoffMs = opts.maxBackoffMs ?? 30000;
    this.task = opts.task;
    this.onError = opts.onError;
  }

  configure(intervalMs: number, adaptive: boolean): void {
    this.intervalMs = Math.max(1000, intervalMs);
    this.adaptive = adaptive;
    this.idleLevel = 0;
    this.activityEpoch += 1;
    if (this.running && !this.inFlight) {
      this.schedule(this.currentDelay());
    }
  }

  start(): void {
    if (this.running) return;
    this.running = true;
    document.addEventListener('visibilitychange', this.handleVisibility);
    if (!this.unsubscribeActivity) {
      this.unsubscribeActivity = onPollingActivity(() => this.notifyActivity());
    }
    void this.tick();
  }

  stop(): void {
    this.running = false;
    this.triggerPending = false;
    document.removeEventListener('visibilitychange', this.handleVisibility);
    if (this.unsubscribeActivity) {
      this.unsubscribeActivity();
      this.unsubscribeActivity = null;
    }
    if (this.timer) {
      clearTimeout(this.timer);
      this.timer = null;
    }
    if (this.controller) {
      this.controller.abort();
      this.controller = null;
    }
  }

  notifyActivity(): void {
    this.idleLevel = 0;
    this.activityEpoch += 1;
    if (this.running && !this.inFlight) {
      this.schedule(this.currentDelay());
    }
  }

  triggerNow(): void {
    if (!this.running) return;
    if (this.inFlight) {
      this.triggerPending = true;
      return;
    }
    if (this.timer) {
      clearTimeout(this.timer);
      this.timer = null;
    }
    void this.tick();
  }

  private handleVisibility = (): void => {
    if (!this.running) return;
    if (document.visibilityState === 'visible') {
      this.idleLevel = 0;
      this.activityEpoch += 1;
      this.triggerNow();
    }
  };

  private currentDelay(): number {
    return pollDelayMs({
      baseMs: this.intervalMs,
      idleLevel: this.idleLevel,
      consecutiveErrors: this.consecutiveErrors,
      hidden: document.visibilityState === 'hidden',
      maxBackoffMs: this.maxBackoffMs,
    });
  }

  private schedule(delay: number): void {
    if (this.timer) clearTimeout(this.timer);
    if (!this.running) return;
    this.timer = setTimeout(() => void this.tick(), delay);
  }

  private async tick(): Promise<void> {
    if (!this.running || this.inFlight) return;
    this.inFlight = true;
    const epoch = this.activityEpoch;
    const ctrl = new AbortController();
    this.controller = ctrl;

    try {
      const result = (await this.task(ctrl.signal)) ?? { polled: true, newMessages: 0 };
      this.consecutiveErrors = 0;
      if (result.polled) {
        if (result.newMessages > 0 || this.activityEpoch !== epoch) {
          this.idleLevel = 0;
        } else if (this.adaptive) {
          this.idleLevel = Math.min(this.idleLevel + 1, FIBONACCI.length - 1);
        }
      } else if (this.activityEpoch !== epoch) {
        this.idleLevel = 0;
      }
      this.schedule(this.currentDelay());
    } catch (err) {
      if (!ctrl.signal.aborted) {
        this.consecutiveErrors += 1;
        this.onError?.(err, this.consecutiveErrors);
        this.schedule(this.currentDelay());
      }
    } finally {
      this.inFlight = false;
      if (this.controller === ctrl) this.controller = null;
      if (this.running && this.triggerPending) {
        this.triggerPending = false;
        this.schedule(0);
      } else if (this.running && !this.timer) {
        // A stop()/start() pair while this tick was still finishing leaves no timer.
        this.schedule(this.currentDelay());
      }
    }
  }
}
