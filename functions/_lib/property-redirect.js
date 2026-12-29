// Shared legacy /property & /property.html -> /rent/<state>/<city>/<slug>/ 301 handler

const ID_RE = /^(?:prop_[a-z0-9_]+|prop-[a-z0-9]{6,32}|[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})$/i;

function slugSeg(s) {
  return String(s || '')
    .toLowerCase()
    .normalize('NFKD')
    .replace(/[\u0300-\u036f]/g, '')
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 60);
}

function fetchShell(env, request, url) {
  // Always request /property.html directly from ASSETS so /property does not
  // trigger Cloudflare's automatic .html stripping redirect loop.
  const shellUrl = new URL('/property.html' + url.search, request.url);
  return env.ASSETS.fetch(new Request(shellUrl.toString(), {
    method: request.method,
    headers: request.headers,
  }));
}

export async function handleLegacyPropertyGet({ request, env }) {
  const url = new URL(request.url);
  const id = (url.searchParams.get('id') || '').trim();

  if (!id || !ID_RE.test(id)) {
    return fetchShell(env, request, url);
  }

  const SUPA = env.SUPABASE_URL;
  const ANON = env.SUPABASE_ANON_KEY;
  const SITE = env.SITE_URL || url.origin;

  if (!SUPA || !ANON) return fetchShell(env, request, url);

  const res = await fetch(
    `${SUPA}/rest/v1/properties?id=ilike.${encodeURIComponent(id)}` +
      `&status=eq.active&select=id,city,state,bedrooms,property_type`,
    { headers: { apikey: ANON, Authorization: `Bearer ${ANON}` } }
  );

  if (!res.ok) return fetchShell(env, request, url);
  const rows = await res.json().catch(() => []);
  if (!Array.isArray(rows) || rows.length === 0) return fetchShell(env, request, url);
  const p = rows[0];

  const beds = p.bedrooms == null ? 'home' : (p.bedrooms === 0 ? 'studio' : `${p.bedrooms}br`);
  const path =
    `/rent/${(p.state || '').toLowerCase().slice(0, 2)}` +
    `/${slugSeg(p.city) || 'us'}` +
    `/${beds}-${slugSeg(p.property_type) || 'home'}-${String(p.id).toLowerCase()}/`;

  url.searchParams.delete('id');
  const extra = url.searchParams.toString();
  const target = `${SITE}${path}${extra ? '?' + extra : ''}`;

  return new Response(null, {
    status: 301,
    headers: {
      location: target,
      'cache-control': 'public, max-age=86400, s-maxage=86400',
    },
  });
}
