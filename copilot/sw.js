// Choice Copilot — Dedicated Offline-First Service Worker + Native iPhone Web Push
const CACHE_NAME = 'cp-copilot-v1';
const APP_SHELL = [
  '/copilot/',
  '/copilot/index.html',
  '/copilot/manifest.json',
  '/copilot/css/copilot.css',
  '/copilot/js/db.js',
  '/copilot/js/copilot.js',
  '/copilot/icons/icon-180.png',
  '/copilot/icons/icon-192.png',
  '/copilot/icons/icon-512.png',
  '/copilot/icons/icon.svg',
  '/js/supabase.min.js',
];

self.addEventListener('install', (event) => {
  event.waitUntil(
    caches.open(CACHE_NAME)
      .then((cache) => Promise.allSettled(APP_SHELL.map((u) => cache.add(u).catch(() => {}))))
      .then(() => self.skipWaiting()),
  );
});

self.addEventListener('activate', (event) => {
  event.waitUntil(
    caches.keys()
      .then((keys) => Promise.all(keys.filter((k) => k.startsWith('cp-copilot-') && k !== CACHE_NAME).map((k) => caches.delete(k))))
      .then(() => self.clients.claim()),
  );
});

self.addEventListener('fetch', (event) => {
  const req = event.request;
  if (req.method !== 'GET') return;
  const url = new URL(req.url);
  if (url.origin !== self.location.origin) return;

  // Never cache dynamic API calls or runtime Supabase config
  if (url.pathname.startsWith('/api/') || url.pathname === '/config.js') {
    return;
  }

  // App shell navigation -> instant cache-first with background refresh so it opens offline in <50ms
  if (req.mode === 'navigate' && url.pathname.startsWith('/copilot')) {
    event.respondWith(
      caches.open(CACHE_NAME).then(async (cache) => {
        const cached = await cache.match('/copilot/index.html');
        const netPromise = fetch(req).then((resp) => {
          if (resp && resp.ok) cache.put('/copilot/index.html', resp.clone());
          return resp;
        }).catch(() => null);
        return cached || netPromise || new Response('Offline — Copilot Shell unavailable', { status: 503 });
      }),
    );
    return;
  }

  // Static copilot assets -> stale-while-revalidate
  if (url.pathname.startsWith('/copilot/') || url.pathname === '/js/supabase.min.js') {
    event.respondWith(
      caches.open(CACHE_NAME).then(async (cache) => {
        const cached = await cache.match(req, { ignoreSearch: true });
        const netFetch = fetch(req).then((resp) => {
          if (resp && resp.ok) cache.put(req, resp.clone());
          return resp;
        }).catch(() => null);
        return cached || netFetch;
      }),
    );
  }
});

// Native iOS 16.4+ Lock-Screen Web Push Handler
self.addEventListener('push', (event) => {
  let payload = {
    title: 'Choice Copilot',
    body: 'New client activity ready for review.',
    url: '/copilot/?tab=action',
    tag: 'choice-copilot',
  };
  try {
    if (event.data) {
      const parsed = event.data.json();
      if (parsed && typeof parsed === 'object') {
        payload = { ...payload, ...parsed };
      }
    }
  } catch {
    try {
      const txt = event.data?.text();
      if (txt) payload.body = txt;
    } catch {}
  }

  event.waitUntil(
    self.registration.showNotification(payload.title, {
      body: payload.body,
      icon: '/copilot/icons/icon-192.png',
      badge: '/copilot/icons/icon-192.png',
      tag: payload.tag || 'choice-copilot',
      renotify: true,
      data: { url: payload.url || '/copilot/' },
    }),
  );
});

self.addEventListener('notificationclick', (event) => {
  event.notification.close();
  const targetUrl = (event.notification.data && event.notification.data.url) || '/copilot/';
  event.waitUntil(
    self.clients.matchAll({ type: 'window', includeUncontrolled: true }).then((clients) => {
      for (const client of clients) {
        if (client.url.includes('/copilot') && 'focus' in client) {
          client.postMessage({ type: 'copilot:open-url', url: targetUrl });
          return client.focus();
        }
      }
      if (self.clients.openWindow) {
        return self.clients.openWindow(targetUrl);
      }
    }),
  );
});
