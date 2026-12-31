// Choice Properties — Cloudflare Pages middleware
// =================================================
// Generates a fresh CSP nonce per HTML request, rewrites the placeholder in
// the response body, and sets the Content-Security-Policy header for that
// response only. Replaces the previously hard-coded nonce that was baked
// into _headers and inline <script>/<style nonce="..."> attributes.
//
// Runs for every request (including static assets). Bails out fast on
// non-HTML responses so it adds zero work to css/js/image fetches.
//
// IMPORTANT: the static CSP rule has been removed from `_headers` so this
// middleware is the single source of truth for Content-Security-Policy.

// The build script (generate-config.js) stamps every inline <script> tag
// with nonce="__CSP_NONCE__" — this middleware replaces that stable
// placeholder with a fresh per-request value. (The legacy committed
// nonce 'VZEkWatH2Jtta2vFy8dRhA' is also rewritten so the source files
// remain readable in development.)
const PLACEHOLDER = '__CSP_NONCE__';
const LEGACY_PLACEHOLDER = 'VZEkWatH2Jtta2vFy8dRhA';

const CSP_TEMPLATE = [
  "default-src 'self'",
  "script-src 'self' 'unsafe-inline' 'unsafe-eval' https://cdn.jsdelivr.net https://cdnjs.cloudflare.com https://*.supabase.co",
  "style-src 'self' 'unsafe-inline' https://fonts.googleapis.com https://cdnjs.cloudflare.com",
  "font-src 'self' https://fonts.gstatic.com https://cdnjs.cloudflare.com data:",
  "img-src 'self' data: blob: https://ik.imagekit.io https://*.supabase.co https://tile.openstreetmap.org https://*.basemaps.cartocdn.com https://server.arcgisonline.com https://maps.geoapify.com https://images.unsplash.com https://*.zillowstatic.com https://photos.zillowstatic.com https://*.rdcpix.com https://ap.rdcpix.com https://*.realtor.com https://*.rentpath.com https://*.trulia.com https://*.apartments.com https://*.redfin.com https://*.opendoor.com https://images.opendoor.com https://*.rentprogress.com https://photos.rentprogress.com https://*.cjproperties.org https://*.cjrealestate.com https://*.appfolio.com https://*.invitationhomes.com https://*.cloudinary.com https://*.fastly.net https://*.amazonaws.com",
  "connect-src 'self' https://*.supabase.co https://*.supabase.in wss://*.supabase.co https://script.google.com https://script.googleusercontent.com https://api.ipify.org https://api.my-ip.io https://ipapi.co https://nominatim.openstreetmap.org https://api.geoapify.com https://upload.imagekit.io https://api.imagekit.io",
  "frame-src 'self' https://maps.google.com https://www.google.com",
  "worker-src 'self' blob:",
  "object-src 'none'",
  "base-uri 'self'",
].join('; ');

function makeNonce() {
  const bytes = new Uint8Array(16);
  crypto.getRandomValues(bytes);
  let bin = '';
  for (let i = 0; i < bytes.length; i++) bin += String.fromCharCode(bytes[i]);
  // URL-safe, no padding — keeps the same character class as the placeholder.
  return btoa(bin).replace(/\+/g, '-').replace(/\//g, '_').replace(/=/g, '');
}

// Paths that exist on disk but must not be served from the CDN.
// Middleware runs BEFORE static asset matching, so this is the only reliable
// way to block them while destination_dir is "." (the repo root).
const BLOCKED_EXACT = new Set([
  '/SETUP.sql',
  '/MIGRATION_SCHEMA.sql',
  '/MISSING_SCHEMA.sql',
  '/GAS-EMAIL-RELAY.gs',
  '/generate-config.js',
  '/ARCHITECTURE.md',
  '/FIXES.md',
  '/SECURITY.md',
  '/MIGRATION_PATTERNS.md',
  '/PROJECT_STATUS.md',
  '/KNOWN_ISSUES.md',
  '/README.md',
]);
const BLOCKED_PREFIXES = [
  '/scripts/',
  '/supabase/',
  '/.agents/',
  '/.local/',
  '/.github/',
  '/.githooks/',
  '/db/',
];

function isBlocked(pathname) {
  if (BLOCKED_EXACT.has(pathname)) return true;
  for (const p of BLOCKED_PREFIXES) if (pathname.startsWith(p)) return true;
  // Any *.sql, *.gs, or top-level *.md file falls through to here too:
  if (/^\/[^/]+\.(sql|gs)$/i.test(pathname)) return true;
  return false;
}

export async function onRequest(context) {
  const url = new URL(context.request.url);
  if (isBlocked(url.pathname)) {
    return new Response('Not Found', {
      status: 404,
      headers: { 'content-type': 'text/plain; charset=utf-8', 'cache-control': 'no-store' },
    });
  }

  const response = await context.next();

  // Only rewrite successful HTML responses. Skip 3xx redirects, non-HTML
  // assets, and anything we can't safely re-buffer.
  const ct = response.headers.get('Content-Type') || '';
  if (!ct.toLowerCase().includes('text/html')) return response;
  if (response.status >= 300 && response.status < 400) return response;
  if (response.status === 204 || response.status === 205) return response;

  const nonce = makeNonce();
  const csp = CSP_TEMPLATE.replace('__NONCE__', nonce);

  let html;
  try {
    html = await response.text();
  } catch (_) {
    // Body already consumed or stream error — return original response with CSP.
    const fallbackHeaders = new Headers(response.headers);
    fallbackHeaders.set('Content-Security-Policy', csp);
    return new Response(response.body, {
      status: response.status,
      statusText: response.statusText,
      headers: fallbackHeaders,
    });
  }

  // Use split/join — cheaper than a global regex over large HTML bodies.
  if (html.includes(PLACEHOLDER)) {
    html = html.split(PLACEHOLDER).join(nonce);
  }
  if (html.includes(LEGACY_PLACEHOLDER)) {
    html = html.split(LEGACY_PLACEHOLDER).join(nonce);
  }

  // --- OPEN GRAPH INJECTION (legacy /property & /property.html fallback only; /rent/* handles its own head) ---
  if (url.pathname === '/property.html' || url.pathname === '/property') {
    const idParam = (url.searchParams.get('id') || '').trim();
    const idOk = /^(?:prop_[a-z0-9_]+|prop-[a-z0-9]{6,32}|[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})$/i.test(idParam);
    const supabaseUrl = context.env?.SUPABASE_URL;
    const supabaseKey = context.env?.SUPABASE_ANON_KEY;

    if (idOk && supabaseUrl && supabaseKey) {
      try {
        const fetchRes = await fetch(
          `${supabaseUrl}/rest/v1/properties?id=ilike.${encodeURIComponent(idParam)}&status=eq.active&select=title,monthly_rent,property_photos(url,display_order)`,
          {
            headers: {
              apikey: supabaseKey,
              Authorization: `Bearer ${supabaseKey}`,
            },
          }
        );

        if (fetchRes.ok) {
          const props = await fetchRes.json().catch(() => []);
          if (Array.isArray(props) && props.length > 0) {
            const p = props[0];
            const esc = (v) => String(v ?? '')
              .replace(/&/g, '&amp;')
              .replace(/</g, '&lt;')
              .replace(/>/g, '&gt;')
              .replace(/"/g, '&quot;')
              .replace(/'/g, '&#39;');
            const title = p.title || 'Property for Rent';
            const price = p.monthly_rent ? `$${p.monthly_rent}/mo` : '';
            const pageTitle = price ? `${price} - ${title} | Choice Properties` : `${title} | Choice Properties`;

            let photoUrl = '';
            if (Array.isArray(p.property_photos) && p.property_photos.length > 0) {
              p.property_photos.sort((a, b) => (a.display_order || 0) - (b.display_order || 0));
              photoUrl = p.property_photos[0].url || '';
            }

            html = html.replace('<title>Property — Choice Properties</title>', `<title>${esc(pageTitle)}</title>`);
            html = html.replace('id="ogTitle"       content="Rental Property — Choice Properties"', `id="ogTitle"       content="${esc(pageTitle)}"`);
            html = html.replace('id="twTitle"       content="Rental Property"', `id="twTitle"       content="${esc(pageTitle)}"`);
            if (photoUrl) {
              html = html.replace('id="ogImage"       content=""', `id="ogImage"       content="${esc(photoUrl)}"`);
              html = html.replace('id="twImage"       content=""', `id="twImage"       content="${esc(photoUrl)}"`);
            }
          }
        }
      } catch (_) {
        // Silently fail and serve default HTML
      }
    }
  }
  // ----------------------------

  const headers = new Headers(response.headers);
  headers.set('Content-Security-Policy', csp);
  // Body length changed — let the runtime recompute it.
  headers.delete('Content-Length');

  return new Response(html, {
    status: response.status,
    statusText: response.statusText,
    headers,
  });
}
