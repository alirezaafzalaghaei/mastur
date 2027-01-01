class AudioStore {
  src = $state<string | null>(null);
  name = $state('');
  playing = $state(false);
  loading = $state(false);
  error = $state(false);
  currentTime = $state(0);
  duration = $state(0);
  speed = $state(1);

  private activeEl: HTMLAudioElement | null = null;
  private cache = new Map<string, HTMLAudioElement>();
  private durationHints = new Map<string, number>();
  private pendingSeekRatio: number | null = null;
  private readonly MAX_CACHE = 12;
  private readonly SPEEDS = [1, 1.25, 1.5, 2];

  private resolveDuration(src: string, el: HTMLAudioElement): number {
    if (Number.isFinite(el.duration) && el.duration > 0) return el.duration;
    return this.durationHints.get(src) ?? 0;
  }

  private applyPendingSeek(el: HTMLAudioElement) {
    if (this.pendingSeekRatio === null || !this.duration) return;
    if (el.readyState < 1) return;
    const target = this.pendingSeekRatio * this.duration;
    this.pendingSeekRatio = null;
    try {
      el.currentTime = target;
      this.currentTime = target;
    } catch {
      // Ignore if media element is not yet seekable
    }
  }

  private getOrCreateEl(src: string): HTMLAudioElement {
    const existing = this.cache.get(src);
    if (existing) {
      // Refresh LRU order
      this.cache.delete(src);
      this.cache.set(src, existing);
      return existing;
    }

    // Evict oldest cached track if over limit (never evict active element)
    if (this.cache.size >= this.MAX_CACHE) {
      for (const [key, oldEl] of this.cache) {
        if (oldEl !== this.activeEl) {
          oldEl.pause();
          oldEl.src = '';
          this.cache.delete(key);
          this.durationHints.delete(key);
          break;
        }
      }
    }

    const el = new Audio();
    el.preload = 'metadata';
    el.src = src;

    el.addEventListener('play', () => {
      if (this.activeEl !== el) return;
      this.playing = true;
      this.loading = false;
      this.error = false;
    });
    el.addEventListener('pause', () => {
      if (this.activeEl !== el) return;
      this.playing = false;
      this.loading = false;
    });
    el.addEventListener('ended', () => {
      if (this.activeEl !== el) return;
      this.playing = false;
      this.pendingSeekRatio = null;
      this.currentTime = 0;
    });
    el.addEventListener('waiting', () => {
      if (this.activeEl !== el) return;
      if (this.playing) this.loading = true;
    });
    el.addEventListener('canplay', () => {
      if (this.activeEl !== el) return;
      this.loading = false;
      this.applyPendingSeek(el);
    });
    el.addEventListener('loadedmetadata', () => {
      if (this.activeEl !== el) return;
      const nextDur = this.resolveDuration(src, el);
      if (nextDur > 0) this.duration = nextDur;
      this.applyPendingSeek(el);
    });
    el.addEventListener('durationchange', () => {
      if (this.activeEl !== el) return;
      const nextDur = this.resolveDuration(src, el);
      if (nextDur > 0) this.duration = nextDur;
      this.applyPendingSeek(el);
    });
    el.addEventListener('timeupdate', () => {
      if (this.activeEl !== el) return;
      if (this.pendingSeekRatio !== null) return;
      this.currentTime = el.currentTime || 0;
      const nextDur = this.resolveDuration(src, el);
      if (nextDur > 0 && nextDur !== this.duration) this.duration = nextDur;
    });
    el.addEventListener('error', () => {
      if (this.activeEl !== el) return;
      this.error = true;
      this.loading = false;
      this.playing = false;
    });

    this.cache.set(src, el);
    return el;
  }

  async toggle(src: string, name = '', durationHint = 0) {
    this.error = false;
    if (Number.isFinite(durationHint) && durationHint > 0) {
      this.durationHints.set(src, durationHint);
    }

    if (this.src === src && this.activeEl) {
      const nextDur = this.resolveDuration(src, this.activeEl);
      if (nextDur > 0) this.duration = nextDur;
      if (this.activeEl.paused) {
        this.loading = true;
        try {
          this.activeEl.playbackRate = this.speed;
          await this.activeEl.play();
        } catch {
          this.error = true;
          this.loading = false;
        }
      } else {
        this.activeEl.pause();
      }
      return;
    }

    // Pause previous track without clearing its src so it stays cached in memory
    if (this.activeEl && !this.activeEl.paused) {
      this.activeEl.pause();
    }

    const el = this.getOrCreateEl(src);
    this.activeEl = el;
    this.src = src;
    this.name = name;
    this.pendingSeekRatio = null;
    this.currentTime = el.currentTime || 0;
    this.duration = this.resolveDuration(src, el);
    this.loading = true;
    el.playbackRate = this.speed;
    try {
      await el.play();
    } catch {
      this.error = true;
      this.loading = false;
    }
  }

  async playAt(src: string, ratio: number, name = '', durationHint = 0) {
    const clamped = Math.min(1, Math.max(0, ratio));
    this.error = false;
    if (Number.isFinite(durationHint) && durationHint > 0) {
      this.durationHints.set(src, durationHint);
    }

    if (this.src === src && this.activeEl) {
      const nextDur = this.resolveDuration(src, this.activeEl);
      if (nextDur > 0) this.duration = nextDur;
      this.seek(clamped);
      if (this.activeEl.paused) {
        this.loading = true;
        try {
          this.activeEl.playbackRate = this.speed;
          await this.activeEl.play();
        } catch {
          this.error = true;
          this.loading = false;
        }
      }
      return;
    }

    if (this.activeEl && !this.activeEl.paused) {
      this.activeEl.pause();
    }

    const el = this.getOrCreateEl(src);
    this.activeEl = el;
    this.src = src;
    this.name = name;
    this.duration = this.resolveDuration(src, el);
    this.pendingSeekRatio = clamped;
    this.currentTime = this.duration > 0 ? clamped * this.duration : 0;
    this.loading = true;
    el.playbackRate = this.speed;
    try {
      await el.play();
      this.applyPendingSeek(el);
    } catch {
      this.error = true;
      this.loading = false;
    }
  }

  seek(ratio: number) {
    if (!this.activeEl) return;
    const dur = this.duration > 0
      ? this.duration
      : (this.src ? this.resolveDuration(this.src, this.activeEl) : 0);
    if (!dur) return;
    const clamped = Math.min(1, Math.max(0, ratio));
    this.duration = dur;
    const target = clamped * dur;
    if (this.activeEl.readyState >= 1) {
      this.pendingSeekRatio = null;
      this.activeEl.currentTime = target;
      this.currentTime = target;
    } else {
      this.pendingSeekRatio = clamped;
      this.currentTime = target;
    }
  }

  cycleSpeed() {
    const idx = this.SPEEDS.indexOf(this.speed);
    this.speed = this.SPEEDS[(idx + 1) % this.SPEEDS.length];
    if (this.activeEl) this.activeEl.playbackRate = this.speed;
  }

  stop() {
    if (this.activeEl) {
      this.activeEl.pause();
    }
    this.activeEl = null;
    this.src = null;
    this.name = '';
    this.playing = false;
    this.loading = false;
    this.error = false;
    this.currentTime = 0;
    this.duration = 0;
    this.pendingSeekRatio = null;
  }

  clear() {
    this.stop();
    for (const el of this.cache.values()) {
      el.pause();
      el.src = '';
    }
    this.cache.clear();
    this.durationHints.clear();
  }
}

export const audioStore = new AudioStore();
