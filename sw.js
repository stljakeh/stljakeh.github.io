/* St. Louis Sports Ledger Service Worker
   - Enables full-app standalone PWA navigation and offline fallback.
   - Network-first (bypassing browser HTTP cache) for HTML, CSS, and JS so
     app updates take effect immediately on reload/resume.
   - Live data snapshots (/Sports/data/*) and /api/* always go straight to
     the network and are never cached in the service worker. */

const CACHE_NAME = 'stl-ledger-v13';
const SHELL_ASSETS = [
  '/',
  '/manifest.webmanifest',
  '/favicon.svg',
  '/favicon.ico',
  '/apple-touch-icon.png',
  '/pwa-192x192.png',
  '/pwa-512x512.png',
  '/Sports/dashboard.html',
  '/Sports/others.html',
  '/Sports/coaches.html',
  '/Sports/former-players.html',
  '/Sports/news.html',
  '/Sports/standings.html',
  '/Sports/rosters.html',
  '/Sports/stats.html'
];

self.addEventListener('install', (event) => {
  event.waitUntil(
    caches.open(CACHE_NAME).then((cache) =>
      Promise.allSettled(
        SHELL_ASSETS.map((url) =>
          fetch(url, { cache: 'no-store', credentials: 'same-origin' }).then((resp) => {
            if (resp && resp.ok && !resp.redirected) return cache.put(url, resp);
          })
        )
      )
    )
  );
  self.skipWaiting();
});

self.addEventListener('activate', (event) => {
  event.waitUntil(
    caches.keys()
      .then((keys) => Promise.all(keys.filter((k) => k !== CACHE_NAME).map((k) => caches.delete(k))))
      .then(() => self.clients.claim())
  );
});

self.addEventListener('message', (event) => {
  if (event.data && event.data.type === 'SKIP_WAITING') {
    self.skipWaiting();
  }
});

function fetchFresh(req, isNavigate) {
  const opts = { cache: 'no-store', credentials: 'same-origin' };
  if (isNavigate) opts.redirect = 'follow';
  return fetch(req.url, opts);
}

function cleanRedirectedResponse(resp) {
  if (!resp || !resp.redirected) return resp;
  return new Response(resp.body, {
    status: resp.status,
    statusText: resp.statusText,
    headers: resp.headers
  });
}

self.addEventListener('fetch', (event) => {
  const req = event.request;
  if (req.method !== 'GET') return;

  const url = new URL(req.url);
  if (url.origin !== self.location.origin) return;
  if (url.pathname.startsWith('/api/') || url.pathname.startsWith('/Sports/data/')) return;

  // Network-first (no-store) for navigations so updated HTML loads immediately
  if (req.mode === 'navigate') {
    event.respondWith(
      fetchFresh(req, true)
        .then((resp) => {
          if (!resp || resp.status >= 500) {
            throw new Error('upstream ' + (resp ? resp.status : 'error'));
          }
          if (resp.ok && !resp.redirected) {
            const copy = resp.clone();
            caches.open(CACHE_NAME).then((c) => c.put(req, copy));
          }
          return cleanRedirectedResponse(resp);
        })
        .catch(() =>
          caches.match(req).then((cached) => cached || caches.match('/Sports/dashboard.html'))
        )
    );
    return;
  }

  // Cache-first for static brand icons and images
  if (/\.(png|jpg|jpeg|webp|svg|ico)$/i.test(url.pathname)) {
    event.respondWith(
      caches.match(req).then((cached) => {
        if (cached) return cached;
        return fetch(req).then((resp) => {
          if (resp && resp.ok) {
            const copy = resp.clone();
            caches.open(CACHE_NAME).then((c) => c.put(req, copy));
          }
          return resp;
        });
      })
    );
    return;
  }

  // Network-first (no-store) with offline fallback for JS, CSS, and manifest
  event.respondWith(
    fetchFresh(req, false)
      .then((resp) => {
        if (!resp || resp.status >= 500) {
          throw new Error('upstream ' + (resp ? resp.status : 'error'));
        }
        if (resp.ok && !resp.redirected) {
          const copy = resp.clone();
          caches.open(CACHE_NAME).then((c) => c.put(req, copy));
        }
        return cleanRedirectedResponse(resp);
      })
      .catch(() => caches.match(req))
  );
});

/* Web Push handlers (ready for Cloudflare Worker + VAPID push sender) */
self.addEventListener('push', (event) => {
  let payload = {};
  try {
    payload = event.data ? event.data.json() : {};
  } catch (e) {
    payload = { body: event.data ? event.data.text() : 'Score update available.' };
  }
  const title = payload.title || 'St. Louis Sports Ledger';
  const options = {
    body: payload.body || 'New update available.',
    icon: payload.icon || '/pwa-192x192.png',
    badge: payload.badge || '/pwa-192x192.png',
    tag: payload.tag || 'stl-ledger-update',
    data: { url: payload.url || '/Sports/dashboard.html' }
  };
  event.waitUntil(self.registration.showNotification(title, options));
});

self.addEventListener('notificationclick', (event) => {
  event.notification.close();
  const rawUrl = (event.notification.data && event.notification.data.url) || '/Sports/dashboard.html';
  let targetUrl = '/Sports/dashboard.html';
  try {
    const parsed = new URL(rawUrl, self.location.origin);
    if (parsed.origin === self.location.origin) {
      targetUrl = parsed.href;
    }
  } catch (e) {}
  event.waitUntil(
    self.clients.matchAll({ type: 'window', includeUncontrolled: true }).then((clientsArr) => {
      for (const client of clientsArr) {
        if (client.url && new URL(client.url).origin === self.location.origin && 'focus' in client) {
          if ('navigate' in client) client.navigate(targetUrl);
          return client.focus();
        }
      }
      if (self.clients.openWindow) return self.clients.openWindow(targetUrl);
    })
  );
});
