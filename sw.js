// Choice Properties — Weak-Network & App-Shell Service Worker (sw.js)
// Accelerates repeat loads and recovers gracefully on weak/intermittent signal
// without reducing image quality or serving stale runtime config/auth data.

const CACHE_STATIC = 'cp-static-v4';
const CACHE_PAGES = 'cp-pages-v5';
const CACHE_FONTS = 'cp-fonts-v1';

const PRECACHE_URLS = [
  '/css/cp-design.css',
  '/css/cp-marketing.css',
  '/js/cp-ui.js',
  '/js/cp-api.js',
  '/js/card-builder.js',
  '/assets/placeholder-property.jpg',
  '/assets/favicon.svg',
  '/assets/avatar-placeholder.svg',
];

self.addEventListener('install', (event) => {
  event.waitUntil(
    caches.open(CACHE_STATIC)
      .then((cache) => Promise.allSettled(PRECACHE_URLS.map((u) => cache.add(u).catch(() => {}))))
      .then(() => self.skipWaiting())
  );
});

self.addEventListener('activate', (event) => {
  const valid = new Set([CACHE_STATIC, CACHE_PAGES, CACHE_FONTS]);
  event.waitUntil(
    caches.keys()
      .then((keys) => Promise.all(keys.filter((k) => !valid.has(k)).map((k) => caches.delete(k))))
      .then(() => self.clients.claim())
  );
});

function isStaticAsset(pathname) {
  return (
    pathname.startsWith('/css/') ||
    pathname.startsWith('/js/') ||
    pathname.startsWith('/assets/') ||
    pathname.startsWith('/webfonts/') ||
    pathname.startsWith('/components/')
  );
}

self.addEventListener('fetch', (event) => {
  const req = event.request;
  if (req.method !== 'GET') return;

  let url;
  try {
    url = new URL(req.url);
  } catch (_) {
    return;
  }

  // Never intercept API calls, auth endpoints, or runtime config (except fallback on offline config)
  if (
    url.hostname.includes('supabase.co') ||
    url.hostname.includes('supabase.in') ||
    url.hostname.includes('ik.imagekit.io') ||
    url.pathname.startsWith('/api/') ||
    url.pathname.startsWith('/functions/') ||
    /\.(?:zip|crx|xpi|dmg|pkg|exe|msi|xml)$/i.test(url.pathname) ||
    url.pathname === '/extension-meta.json'
  ) {
    return;
  }

  // Config files: strictly network-first, cache fallback ONLY if network fails completely
  if (url.origin === self.location.origin && (url.pathname === '/config.js' || url.pathname === '/apply/config.js')) {
    event.respondWith(
      fetch(req)
        .then((res) => {
          if (res && res.ok) {
            const copy = res.clone();
            caches.open(CACHE_STATIC).then((c) => c.put(req, copy)).catch(() => {});
          }
          return res;
        })
        .catch(() => caches.match(req))
    );
    return;
  }

  // External CDN stylesheets / fonts / JS libraries (FontAwesome, Google Fonts, Supabase UMD)
  if (
    url.origin !== self.location.origin &&
    (url.hostname === 'fonts.googleapis.com' ||
      url.hostname === 'fonts.gstatic.com' ||
      url.hostname === 'cdnjs.cloudflare.com' ||
      url.hostname === 'cdn.jsdelivr.net')
  ) {
    event.respondWith(
      caches.open(CACHE_FONTS).then(async (cache) => {
        const cached = await cache.match(req);
        const netPromise = fetch(req)
          .then((res) => {
            if (res && (res.ok || res.type === 'opaque')) {
              cache.put(req, res.clone()).catch(() => {});
            }
            return res;
          })
          .catch(() => null);
        if (cached) {
          event.waitUntil(netPromise);
          return cached;
        }
        const netRes = await netPromise;
        return netRes || Response.error();
      })
    );
    return;
  }

  if (url.origin !== self.location.origin) return;

  // Same-origin CSS/JS/assets: Stale-While-Revalidate (instant paint on weak connections)
  if (isStaticAsset(url.pathname)) {
    event.respondWith(
      caches.open(CACHE_STATIC).then(async (cache) => {
        const cached = await cache.match(req);
        const netPromise = fetch(req)
          .then((res) => {
            if (res && res.ok) {
              cache.put(req, res.clone()).catch(() => {});
            }
            return res;
          })
          .catch(() => null);
        if (cached) {
          event.waitUntil(netPromise);
          return cached;
        }
        const netRes = await netPromise;
        return netRes || caches.match(url.pathname) || Response.error();
      })
    );
    return;
  }

  // HTML navigations: Network-First with timeout race -> instant cached fallback when signal stalls/offline
  if (req.mode === 'navigate' || (req.headers.get('accept') || '').includes('text/html')) {
    event.respondWith(
      (async () => {
        const cache = await caches.open(CACHE_PAGES);
        const cached = await cache.match(req) || await cache.match(url.pathname);
        const netFetch = fetch(req)
          .then((res) => {
            if (res && res.ok) {
              cache.put(req, res.clone()).catch(() => {});
            }
            return res;
          })
          .catch(() => null);

        if (cached) {
          // Give network up to 4.5s for fresh HTML (fresh CSP nonce); otherwise serve cached copy & revalidate
          const raced = await Promise.race([
            netFetch,
            new Promise((resolve) => setTimeout(() => resolve(null), 4500)),
          ]);
          if (raced) return raced;
          event.waitUntil(netFetch);
          return cached;
        }

        const netRes = await netFetch;
        return netRes || Response.error();
      })()
    );
  }
});
