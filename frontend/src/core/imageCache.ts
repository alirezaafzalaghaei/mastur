const MAX_CACHED_IMAGES = 40;
const cache = new Map<string, string>();
const inflight = new Map<string, Promise<string>>();
let cacheEpoch = 0;

// Cross-origin images can neither be blob-fetched under `connect-src 'self'`
// nor read without CORS, so let the <img> element load them directly.
function isDirectUrl(url: string): boolean {
  if (!url || url.startsWith('data:') || url.startsWith('blob:')) return true;
  try {
    const target = new URL(url, typeof window !== 'undefined' ? window.location.href : undefined);
    return target.origin !== window.location.origin;
  } catch {
    return true;
  }
}

export function getCachedImageUrl(url: string): string | null {
  if (isDirectUrl(url)) return url;
  const hit = cache.get(url);
  if (!hit) return null;
  // Refresh LRU order
  cache.delete(url);
  cache.set(url, hit);
  return hit;
}

export function loadCachedImage(url: string): Promise<string> {
  if (isDirectUrl(url)) {
    return Promise.resolve(url);
  }
  const hit = getCachedImageUrl(url);
  if (hit) return Promise.resolve(hit);

  const pending = inflight.get(url);
  if (pending) return pending;

  const epoch = cacheEpoch;
  const p = fetch(url)
    .then((res) => {
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      return res.blob();
    })
    .then((blob) => {
      if (epoch !== cacheEpoch) throw new Error('Cache cleared');
      if (cache.size >= MAX_CACHED_IMAGES) {
        const oldestKey = cache.keys().next().value;
        if (oldestKey) {
          const oldestUrl = cache.get(oldestKey);
          if (oldestUrl) URL.revokeObjectURL(oldestUrl);
          cache.delete(oldestKey);
        }
      }
      const objectUrl = URL.createObjectURL(blob);
      cache.set(url, objectUrl);
      return objectUrl;
    })
    .catch(() => url)
    .finally(() => {
      inflight.delete(url);
    });

  inflight.set(url, p);
  return p;
}

export function clearImageCache(): void {
  cacheEpoch += 1;
  for (const objectUrl of cache.values()) {
    URL.revokeObjectURL(objectUrl);
  }
  cache.clear();
  inflight.clear();
}
