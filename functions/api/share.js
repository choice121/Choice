// Choice Properties — Cloudflare Pages Function Proxy & Middleware (/functions/api/share.js)
// Proxies share resolution requests through the site's own domain to avoid cross-origin
// CORS, preflight, or mobile browser restrictions when contacting Supabase.

export async function onRequestPost(context) {
  try {
    const supabaseUrl = context.env?.SUPABASE_URL || 'https://tlfmwetmhthpyrytrcfo.supabase.co';
    const supabaseKey = context.env?.SUPABASE_ANON_KEY || 'eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9.eyJpc3MiOiJzdXBhYmFzZSIsInJlZiI6InRsZm13ZXRtaHRocHlyeXRyY2ZvIiwicm9sZSI6ImFub24iLCJpYXQiOjE3NzUxODMwMjQsImV4cCI6MjA5MDc1OTAyNH0.sqjt9_oMKDoorA8Tzed1hlkH5zEQGZvFskAG3Qr9CFw';

    const bodyText = await context.request.text();
    const targetUrl = `${supabaseUrl.replace(/\/$/, '')}/functions/v1/property-share`;

    const resp = await fetch(targetUrl, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'apikey': supabaseKey,
        'Authorization': `Bearer ${supabaseKey}`,
      },
      body: bodyText,
    });

    const data = await resp.json().catch(() => ({ error: 'invalid_json_response' }));
    return new Response(JSON.stringify(data), {
      status: resp.status,
      headers: {
        'Content-Type': 'application/json',
        'Cache-Control': 'no-store, no-cache, must-revalidate',
        'Access-Control-Allow-Origin': '*',
      },
    });
  } catch (err) {
    return new Response(JSON.stringify({ error: err?.message || 'proxy_failed' }), {
      status: 500,
      headers: {
        'Content-Type': 'application/json',
        'Cache-Control': 'no-store',
        'Access-Control-Allow-Origin': '*',
      },
    });
  }
}

export async function onRequestOptions() {
  return new Response(null, {
    status: 204,
    headers: {
      'Access-Control-Allow-Origin': '*',
      'Access-Control-Allow-Methods': 'POST, OPTIONS',
      'Access-Control-Allow-Headers': 'content-type, apikey, authorization',
      'Access-Control-Max-Age': '86400',
    },
  });
}
