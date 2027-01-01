// Mastur App Service Worker
// Caches the app shell and same-origin static assets so the UI can launch and
// render offline. NEVER caches api.php responses, uploads, admin/install pages,
// or decrypted content.
// Served from the install root so it controls the app page and its assets.
// Cache names are scoped to the install path so several Mastur instances can
// share one origin without sharing or deleting each other's caches.

function resolveInstancePath() {
  const pathname = self.location.pathname || '';
  const suffix = '/sw.js';
  let base = pathname.endsWith(suffix) ? pathname.slice(0, -suffix.length) : '';
  base = base.replace(/\/+/g, '/').replace(/\/+$/, '');
  if (!base) return '/';
  return base.startsWith('/') ? base : `/${base}`;
}

const INSTANCE_PATH = resolveInstancePath();
const CACHE_NAME = `mastur-shell:${INSTANCE_PATH}`;

function scopeUrl() {
  return new URL(self.registration.scope);
}

async function fetchAndCache(cache, url, collected) {
  if (collected.has(url)) return;
  collected.add(url);
  try {
    const cached = await cache.match(url);
    if (cached) return;
    const res = await fetch(url, { credentials: 'same-origin' });
    if (!res.ok) return;
    const contentType = (res.headers.get('content-type') || '').toLowerCase();
    await cache.put(url, res.clone());

    if (contentType.includes('text/css')) {
      const css = await res.text();
      const re = /url\(\s*(['"]?)([^'")\s]+)\1\s*\)/g;
      let match;
      const nested = [];
      while ((match = re.exec(css))) {
        const raw = match[2];
        if (!raw || raw.startsWith('data:')) continue;
        try {
          const nestedUrl = new URL(raw, url);
          if (nestedUrl.origin !== scopeUrl().origin) continue;
          if (!nestedUrl.pathname.startsWith(`${scopeUrl().pathname}assets/`)) continue;
          nested.push(nestedUrl.href);
        } catch {
          // Ignore malformed CSS urls.
        }
      }
      await Promise.all(nested.map((u) => fetchAndCache(cache, u, collected)));
    } else if (url.endsWith('.webmanifest') || contentType.includes('manifest+json')) {
      const json = await res.json().catch(() => null);
      const icons = Array.isArray(json && json.icons) ? json.icons : [];
      const nested = [];
      for (const icon of icons) {
        if (!icon || typeof icon.src !== 'string') continue;
        try {
          const iconUrl = new URL(icon.src, url);
          if (iconUrl.origin !== scopeUrl().origin) continue;
          if (!iconUrl.pathname.startsWith(scopeUrl().pathname)) continue;
          nested.push(iconUrl.href);
        } catch {
          // Ignore malformed manifest entries.
        }
      }
      await Promise.all(nested.map((u) => fetchAndCache(cache, u, collected)));
    }
  } catch {
    // Precache is best effort; runtime caching fills gaps when online.
  }
}

async function precacheShell() {
  const cache = await caches.open(CACHE_NAME);
  const scope = scopeUrl();
  const shellUrl = scope.href;
  let shellRes;
  try {
    shellRes = await fetch(shellUrl, { cache: 'no-store', credentials: 'same-origin' });
  } catch {
    return;
  }
  if (!shellRes.ok) return;
  const contentType = (shellRes.headers.get('content-type') || '').toLowerCase();
  if (!contentType.includes('text/html')) return;
  const html = await shellRes.clone().text();
  await cache.put(shellUrl, shellRes);

  const urls = [];
  const re = /(?:src|href)=["']([^"']+)["']/g;
  let match;
  while ((match = re.exec(html))) {
    try {
      const url = new URL(match[1], scope);
      if (url.origin !== scope.origin) continue;
      if (!url.pathname.startsWith(`${scope.pathname}assets/`)) continue;
      urls.push(url.href);
    } catch {
      // Ignore malformed attributes.
    }
  }
  for (const rel of [
    'assets/img/favicon.svg',
    'assets/img/favicon.ico',
    'assets/img/icon-192.png',
    'assets/img/icon-512.png',
    'assets/audio/ping.mp3',
  ]) {
    urls.push(new URL(rel, scope).href);
  }
  const collected = new Set();
  await Promise.all(urls.map((url) => fetchAndCache(cache, url, collected)));
}

async function handleNavigation(request) {
  const cache = await caches.open(CACHE_NAME);
  const shellUrl = scopeUrl().href;
  try {
    const res = await fetch(request);
    const contentType = (res.headers.get('content-type') || '').toLowerCase();
    if (res.ok && contentType.includes('text/html')) {
      await cache.put(shellUrl, res.clone());
    }
    return res;
  } catch {
    const cached = (await cache.match(shellUrl)) || (await cache.match(request));
    if (cached) return cached;
    return new Response('Offline and the app shell has not been cached yet.', {
      status: 503,
      headers: { 'Content-Type': 'text/plain; charset=utf-8' },
    });
  }
}

self.addEventListener('install', (event) => {
  event.waitUntil(
    precacheShell()
      .catch(() => {})
      .then(() => self.skipWaiting())
  );
});

self.addEventListener('activate', (event) => {
  event.waitUntil(self.clients.claim());
});

self.addEventListener('fetch', (event) => {
  const request = event.request;
  if (request.method !== 'GET') return;
  let url;
  try {
    url = new URL(request.url);
  } catch {
    return;
  }
  if (url.origin !== self.location.origin) return;
  if (url.pathname.endsWith('/sw.js')) return;
  if (url.pathname.endsWith('api.php') || url.pathname.includes('/uploads/')) return;

  const scope = scopeUrl();
  if (!url.pathname.startsWith(scope.pathname)) return;

  // App shell navigation (install root or index.php): network-first so online
  // reloads pick up fresh runtime config, offline falls back to cached shell.
  if (
    request.mode === 'navigate' &&
    (url.pathname === scope.pathname || url.pathname === `${scope.pathname}index.php`)
  ) {
    event.respondWith(handleNavigation(request));
    return;
  }

  // Same-origin static assets under the install path: cache-first, except
  // the web manifest which is network-first so online reloads get fresh icons.
  if (url.pathname.startsWith(`${scope.pathname}assets/`)) {
    if (url.pathname.endsWith('.webmanifest')) {
      event.respondWith((async () => {
        const cache = await caches.open(CACHE_NAME);
        try {
          const res = await fetch(request);
          if (res.ok) await cache.put(request, res.clone());
          const cached = await cache.match(request);
          return res.ok ? res : cached || res;
        } catch {
          const cached = await cache.match(request);
          if (cached) return cached;
          return new Response('', { status: 503 });
        }
      })());
      return;
    }
    event.respondWith(
      caches.open(CACHE_NAME).then(async (cache) => {
        const cached = await cache.match(request);
        if (cached) return cached;
        const res = await fetch(request);
        if (res.ok) {
          cache.put(request, res.clone()).catch(() => {});
        }
        return res;
      })
    );
  }
});
