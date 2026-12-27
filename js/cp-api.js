// ============================================================
// Choice Properties - Shared API Client (cp-api.js)
// All pages import this after config.js
// ============================================================

// ---- Dual-storage: persists the auth session in both localStorage AND a
// 72-hour cookie. On iOS Safari and Android Chrome, localStorage can be
// cleared by the browser's storage-pressure routines or when the user
// switches away for a long time. Keeping a cookie copy means the session
// survives those clears and the user stays logged in for the full 72 hours.
const _dualStorage = {
  _cn(key) {
    // Derive a safe, predictable cookie name from the storage key.
    return 'cpx_' + key.replace(/[^a-z0-9]/gi, '_');
  },
  getItem(key) {
    try {
      const v = localStorage.getItem(key);
      if (v !== null) return v;
    } catch {}
    // localStorage miss — try cookie fallback
    try {
      const cn = this._cn(key);
      const match = document.cookie.match('(?:^|; )' + cn + '=([^;]*)');
      if (match) {
        const v = decodeURIComponent(match[1]);
        // Restore to localStorage so future reads stay fast
        try { localStorage.setItem(key, v); } catch {}
        return v;
      }
    } catch {}
    return null;
  },
  setItem(key, value) {
    try { localStorage.setItem(key, value); } catch {}
    // Write cookie backup only if payload fits within safe cookie limit (~4 KB).
    // Supabase session JSON is typically 1-2 KB encoded, well within this range.
    try {
      const encoded = encodeURIComponent(value);
      if (encoded.length <= 3800) {
        const cn = this._cn(key);
        document.cookie =
          cn + '=' + encoded +
          '; max-age=' + (72 * 3600) +
          '; path=/; SameSite=Lax';
      }
    } catch {}
  },
  removeItem(key) {
    try { localStorage.removeItem(key); } catch {}
    try {
      const cn = this._cn(key);
      document.cookie = cn + '=; max-age=0; path=/; SameSite=Lax';
    } catch {}
  },
};

// Supabase client (lazy singleton)
// I-065: Guard against the defer/module race condition.
// config.js and supabase.min.js are loaded with `defer`. ES modules also defer,
// but the spec does not guarantee defer-script order relative to module execution
// across all browsers (particularly mobile Safari and older WebViews). If sb() is
// called before window.supabase or CONFIG is ready, we throw a clear error instead
// of a cryptic "Cannot read properties of undefined" that silently kills uploads.
let _sb = null;

function sb() {
  if (!_sb) {
    if (!window.supabase) {
      throw new Error(
        'Supabase SDK not loaded yet. ' +
        'Ensure supabase.min.js defer script runs before cp-api.js.'
      );
    }
    const resolvedConfig = (typeof CONFIG !== 'undefined' && CONFIG && CONFIG.SUPABASE_URL)
      ? CONFIG
      : (typeof window !== 'undefined' && window.CONFIG && window.CONFIG.SUPABASE_URL)
        ? window.CONFIG
        : (typeof window !== 'undefined' && window.CP_CONFIG && window.CP_CONFIG.SUPABASE_URL)
          ? window.CP_CONFIG
          : null;

    if (!resolvedConfig || !resolvedConfig.SUPABASE_URL) {
      throw new Error(
        'CONFIG not ready. ' +
        'Ensure config.js defer script runs before cp-api.js.'
      );
    }
    _sb = window.supabase.createClient(resolvedConfig.SUPABASE_URL, resolvedConfig.SUPABASE_ANON_KEY, {
      auth: {
        persistSession: true,
        autoRefreshToken: true,
        // PKCE returns a refresh token. Without flowType, the SDK falls back to
        // implicit on hash-callback paths (notably password recovery), and
        // implicit tokens have no refresh — that's what was causing landlord
        // sessions to silently expire after 1 hour.
        flowType: 'pkce',
        // detectSessionInUrl is intentionally OFF here. The shared landlord
        // client should not auto-consume URL fragments, because the landlord
        // login page handles the recovery hash explicitly with setSession().
        // (Default storageKey kept so existing logged-in users aren't kicked.)
        detectSessionInUrl: false,
        // Dual storage: writes session to localStorage AND a 72-h cookie so
        // the session survives iOS/Android localStorage clears.
        storage: _dualStorage,
      }
    });
    // I-406: autoRefreshToken fires on every page load. When a stored refresh token
    // has expired or is invalid (e.g. after a long absence), the Supabase client
    // makes a background POST to /auth/v1/token that can return 406, which the
    // browser logs as an uncaught network error even though auth recovers gracefully.
    // Subscribing here means the SDK knows something is listening and handles the
    // failure path cleanly; the subscription itself is a no-op.
    _sb.auth.onAuthStateChange(() => {});
  }
  return _sb;
}

// -- Normalized return shape -------------------------------
// Every public API method returns { ok, data, error }.
//   ok    - boolean, true on success
//   data  - payload on success, null on failure
//   error - human-readable string on failure, null on success
//
// Internal helper - wraps a Supabase { data, error } pair.
function _ok(data, error) {
  if (error) return { ok: false, data: null, error: error.message || String(error) };
  return { ok: true, data: data ?? null, error: null };
}

// ---- Weak-Network Resilience & Stale-While-Revalidate Cache ----
const Net = {
  getTier() {
    if (typeof navigator !== 'undefined' && navigator.onLine === false) return 'offline';
    try {
      const c = navigator.connection || navigator.mozConnection || navigator.webkitConnection;
      if (!c) return 'fast';
      if (c.saveData) return 'slow';
      const eff = String(c.effectiveType || '').toLowerCase();
      if (eff === 'slow-2g' || eff === '2g') return 'slow';
      if (eff === '3g') return 'medium';
      if (typeof c.downlink === 'number' && c.downlink > 0) {
        if (c.downlink < 0.75) return 'slow';
        if (c.downlink < 2.2) return 'medium';
      }
      if (typeof c.rtt === 'number' && c.rtt > 650) return 'slow';
      if (typeof c.rtt === 'number' && c.rtt > 300) return 'medium';
    } catch (_) {}
    return 'fast';
  },
  isSlow() {
    const t = Net.getTier();
    return t === 'slow' || t === 'offline';
  },
  isRetryableError(err) {
    if (!err) return false;
    const status = Number(err.status || err.statusCode || err.context?.status || 0);
    if (status === 408 || status === 429 || (status >= 500 && status <= 599)) return true;
    const msg = String(err.message || err.details || err || '').toLowerCase();
    return (
      msg.includes('failed to fetch') ||
      msg.includes('networkerror') ||
      msg.includes('network error') ||
      msg.includes('load failed') ||
      msg.includes('timed out') ||
      msg.includes('timeout') ||
      msg.includes('abort') ||
      msg.includes('connection') ||
      msg.includes('econnreset') ||
      msg.includes('temporarily') ||
      msg.includes('service unavailable') ||
      msg.includes('gateway')
    );
  },
  async waitIfOffline(maxWaitMs = 4500) {
    if (typeof navigator === 'undefined' || navigator.onLine !== false) return;
    await new Promise((resolve) => {
      const timer = setTimeout(() => {
        window.removeEventListener('online', onUp);
        resolve();
      }, maxWaitMs);
      function onUp() {
        clearTimeout(timer);
        resolve();
      }
      window.addEventListener('online', onUp, { once: true });
    });
  },
  async retry(fn, opts = {}) {
    const attempts = Math.max(1, opts.attempts || 3);
    const baseDelayMs = opts.baseDelayMs || 450;
    const timeoutMs = opts.timeoutMs || 30000;
    let lastErr = null;
    for (let i = 0; i < attempts; i++) {
      if (i > 0) await Net.waitIfOffline(4500);
      try {
        const res = await Promise.race([
          Promise.resolve().then(() => fn(i)),
          new Promise((_, rej) => setTimeout(() => rej(new Error('Request timed out on slow connection')), timeoutMs))
        ]);
        const resStatus = Number(res?.status || res?.error?.status || res?.error?.context?.status || 0);
        const isRetryStatus = resStatus === 408 || resStatus === 429 || (resStatus >= 500 && resStatus <= 599);
        if (res && typeof res === 'object' && 'error' in res && res.error && (isRetryStatus || Net.isRetryableError(res.error)) && i < attempts - 1) {
          lastErr = res.error;
        } else {
          return res;
        }
      } catch (err) {
        lastErr = err;
        if (i >= attempts - 1 || !Net.isRetryableError(err)) {
          throw err;
        }
      }
      const jitter = Math.round(Math.random() * 260);
      const delay = Math.min(5000, baseDelayMs * Math.pow(2, i)) + jitter;
      await new Promise((r) => setTimeout(r, delay));
    }
    throw lastErr || new Error('Network request failed');
  },
  _cachePrefix: 'cp_swr_v1:',
  cacheGet(key, maxAgeMs = 86400000) {
    try {
      const raw = localStorage.getItem(Net._cachePrefix + key);
      if (!raw) return null;
      const parsed = JSON.parse(raw);
      if (!parsed || typeof parsed.ts !== 'number') return null;
      if (maxAgeMs > 0 && (Date.now() - parsed.ts) > maxAgeMs) return null;
      return parsed;
    } catch (_) {
      return null;
    }
  },
  cacheSet(key, data, maxEntries = 14) {
    try {
      const fullKey = Net._cachePrefix + key;
      const payload = JSON.stringify({ ts: Date.now(), data });
      // Trim oldest SWR entries if storage grows beyond cap
      const keys = [];
      for (let i = 0; i < localStorage.length; i++) {
        const k = localStorage.key(i);
        if (k && k.startsWith(Net._cachePrefix)) keys.push(k);
      }
      if (keys.length >= maxEntries && !keys.includes(fullKey)) {
        const dated = keys.map((k) => {
          try {
            const p = JSON.parse(localStorage.getItem(k) || '{}');
            return { k, ts: Number(p.ts || 0) };
          } catch (_) { return { k, ts: 0 }; }
        }).sort((a, b) => a.ts - b.ts);
        while (dated.length >= maxEntries) {
          const oldest = dated.shift();
          if (oldest) localStorage.removeItem(oldest.k);
        }
      }
      localStorage.setItem(fullKey, payload);
    } catch (_) {
      // Ignore QuotaExceededError gracefully after freeing oldest cached items
      try {
        for (let i = localStorage.length - 1; i >= 0; i--) {
          const k = localStorage.key(i);
          if (k && k.startsWith(Net._cachePrefix)) {
            localStorage.removeItem(k);
            break;
          }
        }
      } catch (__) {}
    }
  }
};

// -- Auth helpers ------------------------------------------
// In-memory cache & resilient public caller for magic-link share collections.
// Keeps filtering/sorting instantaneous in memory and insulates public share
// resolution from stale/corrupt browser auth cookies or localStorage JWTs.
const _shareResolveCache = new Map();
const _shareResolveInflight = new Map();
const _SHARE_CACHE_TTL_MS = 10 * 60 * 1000;

function _getResolvedConfig() {
  if (typeof CONFIG !== 'undefined' && CONFIG && CONFIG.SUPABASE_URL && CONFIG.SUPABASE_ANON_KEY) return CONFIG;
  if (typeof window !== 'undefined' && window.CONFIG && window.CONFIG.SUPABASE_URL && window.CONFIG.SUPABASE_ANON_KEY) return window.CONFIG;
  if (typeof window !== 'undefined' && window.CP_CONFIG && window.CP_CONFIG.SUPABASE_URL && window.CP_CONFIG.SUPABASE_ANON_KEY) return window.CP_CONFIG;
  return null;
}

function _mapShareError(status, errCode, rawMsg) {
  if (errCode === 'share_expired' || status === 410) {
    return 'This shared property link has expired.';
  }
  if (errCode === 'share_not_found' || status === 404) {
    return 'This shared property link is invalid or no longer active.';
  }
  if (errCode === 'property_not_found') {
    return 'This property is not currently available.';
  }
  if (rawMsg && !/Edge Function returned a non-2xx status code/i.test(rawMsg)) {
    return rawMsg;
  }
  return 'Unable to load shared properties right now. Please try again.';
}

async function _invokePropertySharePublic(payload) {
  const endpoint = '/api/share';
  const res = await Net.retry(async () => {
    const resp = await fetch(endpoint, {
      method: 'POST',
      credentials: 'omit',
      cache: 'no-store',
      headers: {
        'Content-Type': 'application/json',
      },
      body: JSON.stringify(payload),
    });
    const json = await resp.clone().json().catch(() => null);
    if (!resp.ok) {
      const errCode = json?.error || '';
      const err = new Error(_mapShareError(resp.status, errCode, json?.message || resp.statusText));
      err.status = resp.status;
      err.errCode = errCode;
      return { data: null, error: err, status: resp.status };
    }
    if (json?.error) {
      const err = new Error(_mapShareError(200, json.error, json.message));
      err.status = 400;
      err.errCode = json.error;
      return { data: null, error: err, status: 400 };
    }
    return { data: json || {}, error: null, status: resp.status };
  }, { attempts: 3, timeoutMs: 25000 });

  if (!res?.error) {
    return { ok: true, status: 200, data: res?.data || {}, error: null };
  }

  // Fallback to direct Supabase function endpoint if proxy fails
  const cfg = _getResolvedConfig();
  if (!cfg) {
    const status = Number(res.status || res.error.status || 0);
    return { ok: false, status, data: null, error: res.error.message };
  }

  const directEndpoint = `${cfg.SUPABASE_URL.replace(/\/$/, '')}/functions/v1/property-share`;
  const anonKey = cfg.SUPABASE_ANON_KEY;

  const directRes = await Net.retry(async () => {
    const resp = await fetch(directEndpoint, {
      method: 'POST',
      credentials: 'omit',
      cache: 'no-store',
      headers: {
        'Content-Type': 'application/json',
        'apikey': anonKey,
        'Authorization': `Bearer ${anonKey}`,
      },
      body: JSON.stringify(payload),
    });
    const json = await resp.clone().json().catch(() => null);
    if (!resp.ok) {
      const errCode = json?.error || '';
      const err = new Error(_mapShareError(resp.status, errCode, json?.message || resp.statusText));
      err.status = resp.status;
      err.errCode = errCode;
      return { data: null, error: err, status: resp.status };
    }
    if (json?.error) {
      const err = new Error(_mapShareError(200, json.error, json.message));
      err.status = 400;
      err.errCode = json.error;
      return { data: null, error: err, status: 400 };
    }
    return { data: json || {}, error: null, status: resp.status };
  }, { attempts: 2, timeoutMs: 20000 });

  if (directRes?.error) {
    const status = Number(directRes.status || directRes.error.status || 0);
    return { ok: false, status, data: null, error: _mapShareError(status, directRes.error.errCode || '', directRes.error.message) };
  }
  return { ok: true, status: 200, data: directRes?.data || {}, error: null };
}

const Auth = {
  async getUser() {
    // I-406: auth.getUser() always makes a server round-trip to validate the JWT.
    // For anonymous visitors (nothing in localStorage) this triggers an unnecessary
    // network request that can surface as a 406/401 console error when a stale token
    // exists. Check the local session first; only hit the server if we have a token.
    const { data: sd } = await sb().auth.getSession();
    if (!sd?.session) return null;
    const { data } = await sb().auth.getUser();
    return data?.user || null;
  },
  async getSession()    { const { data } = await sb().auth.getSession(); return data?.session || null; },
  // Returns a valid access token, or null if the session is invalid/expired.
  //
  // Strategy (updated):
  //   1. Read the cached session. If the access token has > 5 min remaining,
  //      return it immediately — no network call needed.
  //   2. Only call refreshSession() when the token is absent or within 5 min
  //      of expiry. This eliminates the “refresh token already used” race that
  //      caused random logouts when multiple tabs or concurrent API calls each
  //      triggered their own refresh rotation simultaneously.
  //   3. On network failure, fall back to the cached token rather than signing
  //      out — a connectivity blip should not kill an active session.
  //   4. Only sign out when Supabase explicitly rejects the refresh token
  //      (confirmed auth failure), not on transient network errors.
  //
  // I-407: In-flight lock coalesces concurrent callers into a single refresh
  // so they all share the result rather than each firing a separate rotation.
  _refreshLock: null,
  async getAccessToken() {
    if (Auth._refreshLock) return Auth._refreshLock;
    Auth._refreshLock = (async () => {
      // Step 1 — read cached session (no network call).
      let session = null;
      try {
        const { data: sd } = await sb().auth.getSession();
        session = sd?.session ?? null;
      } catch {}

      // Step 2 — return cached token if still fresh (> 5 min remaining).
      // Avoids unnecessary refresh-token rotations on every API call.
      if (session?.access_token && session.expires_at) {
        const secsLeft = session.expires_at - Math.floor(Date.now() / 1000);
        if (secsLeft > 300) return session.access_token;
      }

      // Step 3 — token missing or near expiry: refresh it now.
      let token = null;
      let refreshFailed = false;
      try {
        const { data: rd, error: re } = await sb().auth.refreshSession();
        token = rd?.session?.access_token ?? null;
        // I-064: only flag auth failure when the server explicitly rejected the token.
        if (!token && re) refreshFailed = true;
      } catch { /* network failure — fall through */ }

      // Step 4 — network failure fallback: return the cached token so the
      // request can still attempt to proceed rather than killing the session.
      if (!token && session?.access_token) {
        token = session.access_token;
      }

      if (!token) {
        // I-064: Only sign out on confirmed auth rejection, not network issues.
        if (refreshFailed) await sb().auth.signOut().catch(() => {});
        return null;
      }

      return token;
    })();
    try { return await Auth._refreshLock; }
    finally { Auth._refreshLock = null; }
  },
  async signOut() {
    await sb().auth.signOut();
    // Route to the correct login page based on current URL path
    const path = location.pathname;
    if (path.includes('/admin/'))                                                { location.href = '/admin/login.html'; }
    else if (path.includes('/tenant/') || path.includes('/lease-sign') || path.includes('/verify-lease')) { location.href = '/tenant/portal.html?signed_out=1'; }
    else                                                                         { location.href = '/landlord/login.html'; }
  },
  async isAdmin()       {
    const user = await Auth.getUser();
    if (!user) return false;
    const { data } = await sb().from('admin_roles').select('id').eq('user_id', user.id).maybeSingle();
    return !!data;
  },
  async requireLandlord(redirectTo = '../landlord/login.html') {
    const user = await Auth.getUser();
    if (!user) { location.href = redirectTo; return null; }
    // SECURITY DEFINER RPC — direct select('*') would 401 under
    // 000013 column GRANTs (PII cols are not granted to authenticated).
    const { data } = await sb().rpc('get_my_landlord_profile');
    if (!data || !data.id) { location.href = redirectTo; return null; }
    return data;
  },
  async requireAdmin(redirectTo = '/admin/login.html') {
    const isAdmin = await Auth.isAdmin();
    if (!isAdmin) { location.href = redirectTo; return false; }
    return true;
  },
};

// -- Edge Function caller ----------------------------------
// Returns { ok, data, error } - never throws.
async function callEdgeFunction(name, payload) {
  try {
    const session = await Auth.getSession();
    const token = session?.access_token || CONFIG.SUPABASE_ANON_KEY;
    const res = await fetch(`${CONFIG.SUPABASE_URL}/functions/v1/${name}`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'apikey': CONFIG.SUPABASE_ANON_KEY,
        'Authorization': `Bearer ${token}`,
      },
      body: JSON.stringify(payload),
    });
    let json = {};
    try { json = await res.json(); } catch (_) {}
    if (!res.ok) {
      const msg = json.error || json.message || res.statusText || `HTTP ${res.status}`;
      return { ok: false, data: null, error: msg };
    }
    // Edge Functions return { success, error, ...payload } - unwrap into our shape.
    if ('success' in json) {
      if (!json.success) return { ok: false, data: null, error: json.error || 'Unknown error' };
      const { success: _s, error: _e, ...rest } = json;
      return { ok: true, data: Object.keys(rest).length ? rest : null, error: null };
    }
    return { ok: true, data: json, error: null };
  } catch (err) {
    return { ok: false, data: null, error: err.message || String(err) };
  }
}
// -- Properties API ----------------------------------------
// Phase 3c cutover (2026-04-22): the legacy `properties.photo_urls` and
// `properties.photo_file_ids` columns were dropped. The `property_photos`
// table is now the source of truth. To keep every existing UI render site
// (card-builder.js, property.html, listings.html map, admin/landlord pages)
// working unchanged, every Properties fetch embeds `property_photos` and
// then derives the two legacy array shapes on the row before returning.
//
// PostgREST embeds the rows as `row.property_photos` (an array of objects).
// We sort by display_order client-side so the gallery order is stable.
function _attachPhotoArrays(row) {
  if (!row || typeof row !== 'object') return row;
  const photos = Array.isArray(row.property_photos) ? row.property_photos.slice() : [];
  photos.sort((a, b) => (a.display_order ?? 0) - (b.display_order ?? 0));
  row.photo_urls     = photos.map(p => p.url).filter(Boolean);
  row.photo_file_ids = photos.map(p => p.file_id ?? null);
  if (row.landlords && !row.landlords.avatar_url) {
    row.landlords.avatar_url = '/assets/avatar-placeholder.svg';
  }
  return row;
}

// Client-safe property column allowlist — synchronized with
// supabase/functions/_shared/batch-publishing.ts (CLIENT_SAFE_PROPERTY_FIELDS)
// and js/property.js (CLIENT_SAFE_PROPERTY_SELECT). Zero select('*') or landlord joins.
const CLIENT_SAFE_PROPERTY_COLUMNS = [
  'id', 'status', 'title', 'description',
  'address', 'unit_number', 'city', 'state',
  'zip', 'county', 'neighborhood', 'location_context',
  'lat', 'lng', 'property_type', 'property_subtype',
  'year_built', 'floors', 'total_units', 'bedrooms',
  'bathrooms', 'half_bathrooms', 'total_bathrooms', 'square_footage',
  'lot_size_sqft', 'garage_spaces', 'monthly_rent', 'security_deposit',
  'last_months_rent', 'application_fee', 'admin_fee', 'cleaning_fee',
  'cleaning_fee_refundable', 'key_deposit', 'move_in_special', 'hoa_fee',
  'hoa_fee_frequency', 'parking', 'parking_fee', 'ev_charging',
  'amenities', 'appliances', 'utilities_included', 'utility_details',
  'structural_details', 'location_details', 'flooring', 'heating_type',
  'cooling_type', 'laundry_type', 'has_basement', 'has_central_air',
  'floor_plans', 'minimum_income_multiplier', 'minimum_credit_score', 'required_documents',
  'default_rent_due_day', 'default_proration_method', 'default_late_fee_flat', 'default_late_fee_daily',
  'maintenance_profile', 'maintenance_facts_raw', 'public_context', 'featured',
  'created_at', 'updated_at',
];
const PROPERTIES_SELECT_PUBLIC =
  `${CLIENT_SAFE_PROPERTY_COLUMNS.join(', ')}, property_photos(id, url, file_id, display_order, is_hero, caption, room_label, media_type)`;
// Admin-only select fragment (used exclusively by getListingsAdmin under authenticated admin RLS).
const PROPERTIES_SELECT_ADMIN =
  '*, landlords(contact_name, business_name, avatar_url, verified), property_photos(id, url, file_id, display_order, is_hero, caption, room_label, media_type)';

// ── Property type normalization ─────────────────────────────────────────────
// The scraper writes UPPER_SNAKE values (SINGLE_FAMILY, TOWNHOMES, APARTMENT,
// CONDOS) while manual publishes write lowercase (house, apartment, townhouse).
// The frontend filter bar sends canonical lowercase (house, apartment, condo,
// townhouse). This map translates a canonical filter value into the set of
// DB values that should match it.
const _TYPE_FILTER_MAP = {
  house:     ['house', 'single_family', 'SINGLE_FAMILY', 'single-family'],
  apartment: ['apartment', 'APARTMENT'],
  condo:     ['condo', 'condos', 'CONDOS', 'CONDO'],
  townhouse: ['townhouse', 'townhomes', 'TOWNHOMES', 'TOWNHOUSE'],
  duplex:    ['duplex', 'DUPLEX'],
  multi_family: ['multi_family', 'MULTI_FAMILY', 'multi-family'],
  mobile_home:  ['mobile_home', 'MOBILE_HOME', 'mobile-home'],
  studio:    ['studio', 'STUDIO'],
};

// Normalize a single property_type value to a canonical lowercase slug.
function _normalizePropertyType(t) {
  if (!t) return '';
  const s = String(t).toLowerCase().replace(/[\s-]+/g, '_');
  const map = {
    single_family: 'single_family', house: 'single_family',
    apartment: 'apartment', townhome: 'townhouse', townhomes: 'townhouse',
    townhouse: 'townhouse', condo: 'condo', condos: 'condo',
    duplex: 'duplex', studio: 'studio', mobile_home: 'mobile_home',
    multi_family: 'multi_family', land: 'land', commercial: 'commercial',
    other: 'other',
  };
  return map[s] || s;
}

// Build an .or() filter string for a canonical type filter value.
function _typeFilterOr(canonicalType) {
  const variants = _TYPE_FILTER_MAP[canonicalType];
  if (!variants || !variants.length) return null;
  return variants.map(v => `property_type.eq.${v}`).join(',');
}

// ── Normalized advanced filter helpers (shared across DB queries & in-memory share branches) ─
const _LAUNDRY_PATTERNS = {
  'in-unit':    ['%in-unit%', '%in unit%', '%in_unit%', '%inside%'],
  'hookups':    ['%hookup%', '%w/d hookup%'],
  'shared':     ['%shared%', '%building%', '%on-site%', '%common%'],
  'laundromat': ['%laundromat%'],
  'none':       ['none', '%no laundry%'],
};
function _laundryMatches(rawVal, filterSlug) {
  if (!filterSlug) return true;
  const v = String(rawVal || '').toLowerCase();
  if (!v) return false;
  const f = String(filterSlug).toLowerCase();
  if (f === 'in-unit') return /in[-_\s]?unit|inside/.test(v);
  if (f === 'hookups') return /hookup/.test(v);
  if (f === 'shared') return /shared|building|on-site|common/.test(v);
  if (f === 'laundromat') return /laundromat/.test(v);
  if (f === 'none') return /^none$|no laundry/.test(v);
  return v.includes(f);
}
function _applyLaundryFilter(q, filterSlug) {
  const pats = _LAUNDRY_PATTERNS[String(filterSlug || '').toLowerCase()];
  if (pats && pats.length) {
    return q.or(pats.map(p => (p.includes('%') ? `laundry_type.ilike.${p}` : `laundry_type.eq.${p}`)).join(','));
  }
  return q.ilike('laundry_type', `%${filterSlug}%`);
}

const _HEATING_PATTERNS = {
  'gas-forced-air': ['%gas%', '%forced air%', '%forced_air%'],
  'electric':       ['%electric%'],
  'baseboard':      ['%baseboard%'],
  'radiant':        ['%radiant%'],
  'heat-pump':      ['%heat pump%', '%heat_pump%'],
  'boiler':         ['%boiler%'],
};
function _heatingMatches(rawVal, filterSlug) {
  if (!filterSlug) return true;
  const v = String(rawVal || '').toLowerCase();
  if (!v) return false;
  const f = String(filterSlug).toLowerCase();
  if (f === 'gas-forced-air') return /gas|forced[\s_-]?air/.test(v);
  if (f === 'heat-pump') return /heat[\s_-]?pump/.test(v);
  return v.includes(f.replace(/-/g, ' ')) || v.includes(f);
}
function _applyHeatingFilter(q, filterSlug) {
  const pats = _HEATING_PATTERNS[String(filterSlug || '').toLowerCase()];
  if (pats && pats.length) {
    return q.or(pats.map(p => `heating_type.ilike.${p}`).join(','));
  }
  return q.ilike('heating_type', `%${filterSlug}%`);
}

function _petTypeMatches(arr, filterPet) {
  if (!filterPet) return true;
  const needle = String(filterPet).toLowerCase().trim();
  const list = Array.isArray(arr) ? arr : (typeof arr === 'string' ? [arr] : []);
  return list.some(item => String(item || '').toLowerCase().includes(needle));
}
function _applyPetTypeFilter(q, filterPet) {
  const raw = String(filterPet || '').trim();
  if (!raw) return q;
  const variants = [...new Set([raw, raw.toLowerCase(), raw.replace(/\s+/g, '_').toLowerCase()])];
  return q.or(variants.map(v => `pet_types_allowed.cs.${JSON.stringify([v])}`).join(','));
}

const _AMENITY_VARIANTS = {
  garage:       { tags: ['garage', 'attached_garage', 'detached_garage', 'Attached Garage', 'Detached Garage', 'Garage'], extra: ['garage_spaces.gt.0', 'parking.ilike.%garage%'] },
  central_air:  { tags: ['central_air', 'central air', 'Central Air', 'Central A/C'], extra: ['has_central_air.eq.true', 'cooling_type.ilike.%central%'] },
  washer_dryer: { tags: ['washer_dryer', 'in_unit_laundry', 'Washer/Dryer', 'Washer', 'Dryer'], extra: ['laundry_type.ilike.%in-unit%', 'laundry_type.ilike.%in unit%', 'appliances.cs.{"Washer"}', 'appliances.cs.{"Dryer"}'] },
  dishwasher:   { tags: ['dishwasher', 'Dishwasher'], extra: ['appliances.cs.{"Dishwasher"}', 'appliances.cs.{"dishwasher"}'] },
  hardwood:     { tags: ['hardwood', 'hardwood_floors', 'Hardwood', 'Hardwood Floors'], extra: ['flooring.cs.{"Hardwood"}', 'flooring.cs.{"hardwood"}', 'flooring.cs.{"Hardwood Floors"}'] },
  basement:     { tags: ['basement', 'Basement', 'Finished Basement', 'Full Basement'], extra: ['has_basement.eq.true'] },
  fenced_yard:  { tags: ['fenced_yard', 'Fenced Yard', 'Fenced'], extra: [] },
  balcony:      { tags: ['balcony', 'patio', 'deck', 'Balcony', 'Patio', 'Deck'], extra: [] },
  fireplace:    { tags: ['fireplace', 'Fireplace'], extra: [] },
  pool:         { tags: ['pool', 'community_pool', 'Pool', 'Swimming Pool', 'Community Pool'], extra: [] },
  ev_charging:  { tags: ['ev_charging', 'EV Charging'], extra: ['ev_charging.not.is.null,ev_charging.neq.none'] },
};
function _amenityMatches(row, filterAmenity) {
  if (!filterAmenity) return true;
  const f = String(filterAmenity).toLowerCase().trim();
  const hay = []
    .concat(Array.isArray(row.amenities) ? row.amenities : [])
    .concat(Array.isArray(row.appliances) ? row.appliances : [])
    .concat(Array.isArray(row.flooring) ? row.flooring : [])
    .map(x => String(x || '').toLowerCase());
  if (f === 'garage') return (row.garage_spaces > 0) || /garage/i.test(row.parking || '') || hay.some(x => x.includes('garage'));
  if (f === 'central_air') return row.has_central_air === true || /central/i.test(row.cooling_type || '') || hay.some(x => /central[\s_]?a/.test(x));
  if (f === 'washer_dryer') return /in[-_\s]?unit|washer/i.test(row.laundry_type || '') || hay.some(x => /washer|dryer|laundry/.test(x));
  if (f === 'dishwasher') return hay.some(x => x.includes('dishwasher'));
  if (f === 'hardwood') return hay.some(x => x.includes('hardwood'));
  if (f === 'basement') return row.has_basement === true || hay.some(x => x.includes('basement'));
  if (f === 'fenced_yard') return hay.some(x => x.includes('fenced'));
  if (f === 'balcony') return hay.some(x => /balcony|patio|deck/.test(x));
  if (f === 'fireplace') return hay.some(x => x.includes('fireplace'));
  if (f === 'pool') return hay.some(x => x.includes('pool'));
  if (f === 'ev_charging') return (!!row.ev_charging && !/^none$/i.test(row.ev_charging)) || hay.some(x => x.includes('ev'));
  return hay.some(x => x.includes(f.replace(/_/g, ' ')) || x.includes(f));
}
function _applyAmenityFilter(q, filterAmenity) {
  const f = String(filterAmenity || '').toLowerCase().trim();
  if (!f) return q;
  const spec = _AMENITY_VARIANTS[f];
  const clauses = [];
  if (spec) {
    spec.tags.forEach(t => clauses.push(`amenities.cs.${JSON.stringify([t])}`));
    spec.extra.forEach(e => { if (!e.includes(',')) clauses.push(e); });
    if (f === 'ev_charging') {
      clauses.push('ev_charging.ilike.%level%', 'ev_charging.ilike.%240%', 'ev_charging.ilike.%charger%', 'ev_charging.ilike.%yes%');
    }
  } else {
    clauses.push(`amenities.cs.${JSON.stringify([f])}`);
  }
  return q.or(clauses.join(','));
}

const Properties = {
  // getListings - server-side filtered, sorted, paginated query for the listings page.
  // filters: { q, type, beds, min_beds, min_baths, min_rent, max_rent, pets, parking, available, sort, page, per_page }
  // Returns { ok, data: { rows, total, page, per_page, total_pages }, error }
  async resolveShare(rawToken, opts = {}) {
    const token = String(rawToken || '').trim().replace(/\/+$/, '');
    if (!token) return { ok: false, data: null, error: 'Missing share token.' };
    const forceRefresh = !!opts.forceRefresh;
    const cached = !forceRefresh ? _shareResolveCache.get(token) : null;
    if (cached && (Date.now() - cached.ts) < _SHARE_CACHE_TTL_MS) {
      return { ok: true, data: { properties: cached.rows.map(r => ({ ...r })) }, error: null };
    }
    try {
      let inflight = !forceRefresh ? _shareResolveInflight.get(token) : null;
      if (!inflight) {
        inflight = _invokePropertySharePublic({ action: 'resolve', token }).finally(() => {
          if (_shareResolveInflight.get(token) === inflight) {
            _shareResolveInflight.delete(token);
          }
        });
        _shareResolveInflight.set(token, inflight);
      }
      const res = await inflight;
      if (!res?.ok) {
        return { ok: false, data: null, error: res?.error || 'Unable to load shared properties.' };
      }
      const resolvedRows = Array.isArray(res.data?.properties) ? res.data.properties.slice() : [];
      _shareResolveCache.set(token, { ts: Date.now(), rows: resolvedRows });
      return { ok: true, data: { properties: resolvedRows.map(r => ({ ...r })) }, error: null };
    } catch (err) {
      return { ok: false, data: null, error: err?.message || String(err) };
    }
  },

  async resolveSharedProperty(propertyId, rawToken = '') {
    const cleanId = String(propertyId || '').trim().toLowerCase();
    if (!cleanId) return { ok: false, data: null, error: 'Missing property ID.' };
    const token = String(rawToken || '').trim().replace(/\/+$/, '');
    try {
      const res = await _invokePropertySharePublic({
        action: 'resolve_property',
        property_id: cleanId,
        token: token || undefined,
      });
      if (!res?.ok) {
        return { ok: false, data: null, error: res?.error || 'Property not found.' };
      }
      return { ok: true, data: res.data, error: null };
    } catch (err) {
      return { ok: false, data: null, error: err?.message || String(err) };
    }
  },

  async getListings(filters = {}) {
    const PAGE_SIZE = filters.per_page || 24;
    const page = Math.max(1, filters.page || 1);
    const from = (page - 1) * PAGE_SIZE;
    const to   = from + PAGE_SIZE - 1;

    if (filters.share_token || (filters.target_ids && Array.isArray(filters.target_ids) && filters.target_ids.length > 0)) {
      let rows = [];
      if (filters.share_token) {
        const res = await Properties.resolveShare(filters.share_token, { forceRefresh: !!filters.force_refresh });
        if (!res.ok) return { ok: false, data: null, error: res.error };
        rows = Array.isArray(res.data?.properties) ? res.data.properties.slice() : [];
      } else {
        // Legacy ID-only links can resolve public listings, never private ones.
        try {
          const { data, error } = await Net.retry(() => sb().rpc('get_properties_by_ids', { p_ids: filters.target_ids }));
          if (error) return { ok: false, data: null, error: error.message };
          rows = (data || []).slice();
        } catch (err) {
          return { ok: false, data: null, error: err?.message || String(err) };
        }
      }

      const propIds = rows.map(r => r.id).filter(Boolean);

      if (!filters.share_token && propIds.length > 0) {
        // Hydrate property_photos and landlords so cards have full imagery & landlord verification
        const landlordIds = [...new Set(rows.map(r => r.landlord_id).filter(Boolean))];
        try {
          const [photosRes, landlordsRes] = await Promise.all([
            Net.retry(() => sb()
              .from('property_photos')
              .select('id, property_id, url, file_id, display_order, is_hero, caption, room_label, media_type')
              .in('property_id', propIds)
              .order('display_order', { ascending: true })),
            landlordIds.length > 0
              ? Net.retry(() => sb()
                  .from('landlords')
                  .select('id, user_id, contact_name, business_name, avatar_url, verified, tagline')
                  .in('id', landlordIds))
              : Promise.resolve({ data: [] })
          ]);

          const photosByProp = {};
          (photosRes.data || []).forEach(ph => {
            if (!photosByProp[ph.property_id]) photosByProp[ph.property_id] = [];
            photosByProp[ph.property_id].push(ph);
          });

          const landlordsById = {};
          (landlordsRes.data || []).forEach(l => {
            landlordsById[l.id] = l;
          });

          rows.forEach(r => {
            r.property_photos = photosByProp[r.id] || [];
            if (r.landlord_id && landlordsById[r.landlord_id]) {
              r.landlords = landlordsById[r.landlord_id];
            }
          });
        } catch (fetchErr) {
          console.warn('[cp-api] error hydrating photos or landlords for target_ids:', fetchErr);
        }
      }

      rows = rows.map(_attachPhotoArrays);

      if (filters.ids && Array.isArray(filters.ids) && filters.ids.length > 0) {
        const idSet = new Set(filters.ids.map(x => String(x).toLowerCase()));
        rows = rows.filter(r => idSet.has(String(r.id).toLowerCase()));
      }
      if (filters.share_token) {
        if (filters.sort === "price_asc" || filters.sort === "rent-asc") {
          rows.sort((a, b) => (Number(a.monthly_rent) || 0) - (Number(b.monthly_rent) || 0));
        } else if (filters.sort === "price_desc" || filters.sort === "rent-desc") {
          rows.sort((a, b) => (Number(b.monthly_rent) || 0) - (Number(a.monthly_rent) || 0));
        } else if (filters.sort === "beds_desc" || filters.sort === "beds-desc") {
          rows.sort((a, b) => (Number(b.bedrooms) || 0) - (Number(a.bedrooms) || 0));
        } else if (filters.sort === "sqft_desc" || filters.sort === "sqft-desc") {
          rows.sort((a, b) => (Number(b.square_footage) || 0) - (Number(a.square_footage) || 0));
        }
      }
      if (!filters.share_token) {
        if (filters.city) {
          const cLower = String(filters.city).toLowerCase().trim();
          rows = rows.filter(r => String(r.city || "").toLowerCase() === cLower);
        }
        if (filters.state) {
          const sLower = String(filters.state).toLowerCase().trim();
          rows = rows.filter(r => String(r.state || "").toLowerCase() === sLower);
        }
        // In-memory search & filter support for tailored selections
        if (filters.q) {
          const qLower = String(filters.q).toLowerCase().trim();
          if (qLower) {
            rows = rows.filter(r =>
              String(r.title || '').toLowerCase().includes(qLower) ||
              String(r.address || '').toLowerCase().includes(qLower) ||
              String(r.city || '').toLowerCase().includes(qLower) ||
              String(r.state || '').toLowerCase().includes(qLower) ||
              String(r.zip || '').toLowerCase().includes(qLower) ||
              String(r.neighborhood || '').toLowerCase().includes(qLower)
            );
          }
        }
        if (filters.beds !== undefined && filters.beds !== '') {
          const b = parseInt(filters.beds, 10);
          if (Number.isFinite(b)) {
            if (b === 4) rows = rows.filter(r => (Number(r.bedrooms) || 0) >= 4);
            else rows = rows.filter(r => r.bedrooms != null && Number(r.bedrooms) === b);
          }
        } else if (filters.min_beds !== undefined && filters.min_beds !== '') {
          const mb = parseInt(filters.min_beds, 10);
          if (Number.isFinite(mb)) {
            rows = rows.filter(r => (Number(r.bedrooms) || 0) >= mb);
          }
        }
        if (filters.min_baths !== undefined && filters.min_baths !== '') {
          const mb = parseFloat(filters.min_baths);
          if (Number.isFinite(mb)) rows = rows.filter(r => (Number(r.bathrooms) || 0) >= mb);
        }
        if (filters.min_rent !== undefined && filters.min_rent !== '') {
          const minR = parseInt(filters.min_rent, 10);
          if (Number.isFinite(minR)) rows = rows.filter(r => (Number(r.monthly_rent) || 0) >= minR);
        }
        if (filters.max_rent !== undefined && filters.max_rent !== '') {
          const maxR = parseInt(filters.max_rent, 10);
          if (Number.isFinite(maxR)) rows = rows.filter(r => (Number(r.monthly_rent) || 0) <= maxR);
        }
        if (filters.min_sqft !== undefined && filters.min_sqft !== '') {
          const minS = parseInt(filters.min_sqft, 10);
          if (Number.isFinite(minS)) rows = rows.filter(r => (Number(r.square_footage) || 0) >= minS);
        }
        if (filters.max_sqft !== undefined && filters.max_sqft !== '') {
          const maxS = parseInt(filters.max_sqft, 10);
          if (Number.isFinite(maxS)) rows = rows.filter(r => r.square_footage != null && Number(r.square_footage) <= maxS);
        }
        if (filters.type && filters.type !== 'all' && !['pets','parking','available'].includes(filters.type)) {
          const typeVariants = (_TYPE_FILTER_MAP[filters.type] || [filters.type]).map(v => String(v).toLowerCase());
          const targetNorm = _normalizePropertyType(filters.type);
          rows = rows.filter(r => {
            const rawLower = String(r.property_type || '').toLowerCase();
            return typeVariants.includes(rawLower) || _normalizePropertyType(r.property_type) === targetNorm;
          });
        }
        if (filters.type === 'pets') {
          rows = rows.filter(r => r.pets_allowed === true);
        }
        if (filters.type === 'parking') {
          rows = rows.filter(r => r.parking && String(r.parking).trim() !== '' && !/^none$/i.test(String(r.parking).trim()));
        }
        if (filters.laundry_type) {
          rows = rows.filter(r => _laundryMatches(r.laundry_type, filters.laundry_type));
        }
        if (filters.heating_type) {
          rows = rows.filter(r => _heatingMatches(r.heating_type, filters.heating_type));
        }
        if (filters.pet_type) {
          rows = rows.filter(r => _petTypeMatches(r.pet_types_allowed, filters.pet_type));
        }
        if (filters.amenity) {
          rows = rows.filter(r => _amenityMatches(r, filters.amenity));
        }

        // Sort
        if (filters.sort === 'rent-asc' || filters.sort === 'price_asc') {
          rows.sort((a, b) => (Number(a.monthly_rent) || 0) - (Number(b.monthly_rent) || 0));
        } else if (filters.sort === 'rent-desc' || filters.sort === 'price_desc') {
          rows.sort((a, b) => (Number(b.monthly_rent) || 0) - (Number(a.monthly_rent) || 0));
        } else if (filters.sort === 'beds-desc' || filters.sort === 'beds_desc') {
          rows.sort((a, b) => (Number(b.bedrooms) || 0) - (Number(a.bedrooms) || 0));
        } else if (filters.sort === 'sqft-desc' || filters.sort === 'sqft_desc') {
          rows.sort((a, b) => (Number(b.square_footage) || 0) - (Number(a.square_footage) || 0));
        }


      }

      const totalFiltered = rows.length;
      const totalPages = Math.max(1, Math.ceil(totalFiltered / PAGE_SIZE));
      const safePage = Math.min(page, totalPages);
      const sliceFrom = (safePage - 1) * PAGE_SIZE;
      const pagedRows = totalFiltered > PAGE_SIZE ? rows.slice(sliceFrom, sliceFrom + PAGE_SIZE) : rows;

      return {
        ok: true,
        error: null,
        data: {
          rows: pagedRows,
          total: totalFiltered,
          page: safePage,
          per_page: PAGE_SIZE,
          total_pages: totalPages,
        },
      };
    }

    let q = sb()
      .from('properties')
      .select(PROPERTIES_SELECT_PUBLIC, { count: 'exact' });

    q = q.eq('status', 'active');

    // Text search - uses the GIN-indexed search_tsv generated column.
    // Falls back to ilike on title only if the term contains characters
    // that would break tsquery (e.g. bare punctuation).
    if (filters.q) {
      const term = filters.q.trim();
      const safeForTs = /^[\w\s\-']+$/.test(term);
      if (safeForTs) {
        q = q.textSearch('search_tsv', term, { type: 'websearch', config: 'english' });
      } else {
        q = q.ilike('title', `%${term}%`);
      }
    }

    // Property type pill (apartment / house / condo / townhouse)
    // Normalizes the canonical filter value to match ALL DB variants
    // (e.g. "house" matches "house", "SINGLE_FAMILY", "single_family").
    if (filters.type && filters.type !== 'all' && !['pets','parking','available'].includes(filters.type)) {
      const typeOr = _typeFilterOr(filters.type);
      if (typeOr) q = q.or(typeOr);
      else        q = q.eq('property_type', filters.type);
    }
    // Special pills
    if (filters.type === 'pets')      q = q.eq('pets_allowed', true);
    if (filters.type === 'parking')   q = q.not('parking', 'is', null).neq('parking', '').neq('parking', 'None');
    // C1 FIX: "Move-in Ready" must also match properties where available_date IS NULL
    // (those are immediately available - landlords who didn't set a date).
    if (filters.type === 'available') q = q.or(`available_date.is.null,available_date.lte.${new Date().toISOString().slice(0,10)}`);

    // Bedrooms - exact match from quick filter, gte from advanced min_beds
    if (filters.beds !== undefined && filters.beds !== '') {
      const beds = parseInt(filters.beds);
      if (beds === 4) { q = q.gte('bedrooms', 4); }
      else            { q = q.eq('bedrooms', beds); }
    } else if (filters.min_beds !== undefined && filters.min_beds !== '') {
      q = q.gte('bedrooms', parseInt(filters.min_beds));
    }

    // Bathrooms
    if (filters.min_baths !== undefined && filters.min_baths !== '') {
      q = q.gte('bathrooms', parseFloat(filters.min_baths));
    }

    // Rent & Sqft range
    if (filters.min_rent !== undefined && filters.min_rent !== '') {
      q = q.gte('monthly_rent', parseInt(filters.min_rent));
    }
    if (filters.max_rent !== undefined && filters.max_rent !== '') {
      q = q.lte('monthly_rent', parseInt(filters.max_rent));
    }
    if (filters.min_sqft !== undefined && filters.min_sqft !== '') {
      q = q.gte('square_footage', parseInt(filters.min_sqft));
    }
    if (filters.max_sqft !== undefined && filters.max_sqft !== '') {
      q = q.lte('square_footage', parseInt(filters.max_sqft));
    }

    // Location filters — used by the dynamic city/state location pages
    if (filters.city)  q = q.ilike('city',  filters.city);
    if (filters.state) q = q.eq('state', filters.state);

    // Geospatial bounds
    if (filters.min_lat !== undefined) q = q.gte('lat', parseFloat(filters.min_lat));
    if (filters.max_lat !== undefined) q = q.lte('lat', parseFloat(filters.max_lat));
    if (filters.min_lng !== undefined) q = q.gte('lng', parseFloat(filters.min_lng));
    if (filters.max_lng !== undefined) q = q.lte('lng', parseFloat(filters.max_lng));

    // Laundry, heating, pet type, and amenity filters (normalized against scraped DB labels)
    if (filters.laundry_type) q = _applyLaundryFilter(q, filters.laundry_type);
    if (filters.heating_type) q = _applyHeatingFilter(q, filters.heating_type);
    if (filters.pet_type)     q = _applyPetTypeFilter(q, filters.pet_type);
    if (filters.amenity)      q = _applyAmenityFilter(q, filters.amenity);

    // Sort
    switch (filters.sort) {
      case 'price_asc':  q = q.order('monthly_rent',   { ascending: true });  break;
      case 'price_desc': q = q.order('monthly_rent',   { ascending: false }); break;
      case 'beds_desc':  q = q.order('bedrooms',       { ascending: false }); break;
      case 'sqft_desc':  q = q.order('square_footage', { ascending: false, nullsFirst: false }); break;
      default:
        // High-performance indexed sort by creation date
        q = q.order('created_at', { ascending: false });
        break;
    }

    // Pagination
    q = q.range(from, to);

    try {
      const { data, error, count } = await Net.retry(() => q);
      if (error) return { ok: false, data: null, error: error.message };
      const total = count ?? 0;
      return {
        ok: true,
        error: null,
        data: {
          rows:        (data || []).map(_attachPhotoArrays),
          total,
          page,
          per_page:    PAGE_SIZE,
          total_pages: Math.ceil(total / PAGE_SIZE),
        },
      };
    } catch (err) {
      return { ok: false, data: null, error: err?.message || String(err) };
    }
  },

  // getListingsAdmin — same shape as getListings but no status='active' constraint.
  // Uses the authenticated session so RLS properties_admin_all fires automatically.
  async getListingsAdmin(filters = {}) {
    const PAGE_SIZE = filters.per_page || 24;
    const page = Math.max(1, filters.page || 1);
    const from = (page - 1) * PAGE_SIZE;
    const to   = from + PAGE_SIZE - 1;

    let q = sb()
      .from('properties')
      .select(PROPERTIES_SELECT_ADMIN, { count: 'exact' });

    if (filters.status && filters.status !== 'all') q = q.eq('status', filters.status);
    if (filters.landlord) q = q.eq('landlord_id', filters.landlord);
    if (filters.ids && Array.isArray(filters.ids)) {
      if (filters.ids.length === 0) {
        return { ok: true, error: null, data: { rows: [], total: 0, page: 1, per_page: PAGE_SIZE, total_pages: 1 } };
      }
      q = q.in('id', filters.ids);
    }
    if (filters.city) q = q.ilike('city', String(filters.city).trim());
    if (filters.state) q = q.ilike('state', String(filters.state).trim());

    if (filters.q) {
      const term = filters.q.trim();
      const safeForTs = /^[\w\s\-']+$/.test(term);
      if (safeForTs) q = q.textSearch('search_tsv', term, { type: 'websearch', config: 'english' });
      else           q = q.ilike('title', `%${term}%`);
    }
    if (filters.type && filters.type !== 'all' && !['pets','parking','available'].includes(filters.type)) {
      const typeOr = _typeFilterOr(filters.type);
      if (typeOr) q = q.or(typeOr);
      else        q = q.eq('property_type', filters.type);
    }
    if (filters.type === 'pets')      q = q.eq('pets_allowed', true);
    if (filters.type === 'parking')   q = q.not('parking', 'is', null).neq('parking', '').neq('parking', 'None');
    if (filters.type === 'available') q = q.or(`available_date.is.null,available_date.lte.${new Date().toISOString().slice(0,10)}`);

    if (filters.beds !== undefined && filters.beds !== '') {
      const beds = parseInt(filters.beds);
      if (beds === 4) q = q.gte('bedrooms', 4);
      else            q = q.eq('bedrooms', beds);
    } else if (filters.min_beds !== undefined && filters.min_beds !== '') {
      q = q.gte('bedrooms', parseInt(filters.min_beds));
    }
    if (filters.min_baths !== undefined && filters.min_baths !== '') q = q.gte('bathrooms', parseFloat(filters.min_baths));
    if (filters.min_rent) q = q.gte('monthly_rent', parseInt(filters.min_rent));
    if (filters.max_rent) q = q.lte('monthly_rent', parseInt(filters.max_rent));
    if (filters.min_sqft) q = q.gte('square_footage', parseInt(filters.min_sqft));
    if (filters.max_sqft) q = q.lte('square_footage', parseInt(filters.max_sqft));
    if (filters.laundry_type) q = _applyLaundryFilter(q, filters.laundry_type);
    if (filters.heating_type) q = _applyHeatingFilter(q, filters.heating_type);
    if (filters.pet_type)     q = _applyPetTypeFilter(q, filters.pet_type);
    if (filters.amenity)      q = _applyAmenityFilter(q, filters.amenity);

    switch (filters.sort) {
      case 'price_asc':  q = q.order('monthly_rent',   { ascending: true });  break;
      case 'price_desc': q = q.order('monthly_rent',   { ascending: false }); break;
      case 'beds_desc':  q = q.order('bedrooms',       { ascending: false }); break;
      case 'sqft_desc':  q = q.order('square_footage', { ascending: false, nullsFirst: false }); break;
      default:
        q = q.order('created_at', { ascending: false });
        break;
    }
    q = q.range(from, to);

    try {
      const { data, error, count } = await Net.retry(() => q);
      if (error) return { ok: false, data: null, error: error.message };
      const total = count ?? 0;
      return {
        ok: true, error: null,
        data: {
          rows:        (data || []).map(_attachPhotoArrays),
          total,
          page,
          per_page:    PAGE_SIZE,
          total_pages: Math.ceil(total / PAGE_SIZE),
        },
      };
    } catch (err) {
      return { ok: false, data: null, error: err?.message || String(err) };
    }
  },

  async getAll(filters = {}) {
    let q = sb().from('properties').select(PROPERTIES_SELECT_PUBLIC)
      .order('created_at', { ascending: false });
    if (filters.status)    q = q.eq('status', filters.status);
    if (filters.landlord)  q = q.eq('landlord_id', filters.landlord);
    if (filters.bedrooms !== undefined && filters.bedrooms !== '') q = q.gte('bedrooms', filters.bedrooms);
    if (filters.max_rent)  q = q.lte('monthly_rent', filters.max_rent);
    if (filters.state)     q = q.eq('state', filters.state);
    try {
      const { data, error } = await Net.retry(() => q);
      return _ok((data || []).map(_attachPhotoArrays), error);
    } catch (err) {
      return _ok([], err);
    }
  },
  async getOne(id) {
    // Strictly client-safe column allowlist (explicit columns only; no wildcard or landlord join).
    try {
      const { data, error } = await Net.retry(() =>
        sb().from('properties').select(PROPERTIES_SELECT_PUBLIC).eq('id', id).single()
      );
      if (data) _attachPhotoArrays(data);
      return _ok(data, error);
    } catch (err) {
      return _ok(null, err);
    }
  },
  // I-026: NOTE - this method is not currently used by new-listing.html.
  // That page calls generate_property_id() RPC + .insert() directly so it
  // can cache the propId in localStorage for retry-safe photo uploads.
  // If you update the insert payload shape here, update new-listing.html too.
  // Future: accept an optional pre-generated id param to unify both paths.
  async create(payload)   {
    const { data: newId, error: idErr } = await sb().rpc('generate_property_id');
    if (idErr || !newId) return { ok: false, data: null, error: idErr?.message || 'Failed to generate property ID' };
    const { data, error } = await sb().from('properties').insert({ ...payload, id: newId }).select().single();
    return _ok(data, error);
  },
  async update(id, payload) {
    const { data, error } = await sb().from('properties').update(payload).eq('id', id).select().single();
    return _ok(data, error);
  },
  async delete(id)        { return this.deleteCascade(id); },
  // Cascading property delete (single)
  async deleteCascade(id) {
    if (!id) return { ok: false, error: 'Property ID is required' };
    return this.deleteCascadeBulk([id]);
  },

  // Cascading property delete (bulk) — bulletproof with RPC and direct admin fallback
  async deleteCascadeBulk(ids = []) {
    const list = Array.isArray(ids) ? ids.map(x => String(x).trim()).filter(Boolean) : [];
    if (!list.length) return { ok: true, data: { deleted: 0, deleted_ids: [], file_ids: [] }, error: null };

    // Attempt 1: authoritative SECURITY DEFINER RPC
    try {
      const client = sb();
      if (client) {
        const { data, error } = await client.rpc('delete_properties_cascade', { p_ids: list });
        let parsed = data;
        if (typeof parsed === 'string') {
          try { parsed = JSON.parse(parsed); } catch (_) {}
        }
        if (!error && parsed && (parsed.ok === true || parsed.deleted !== undefined)) {
          return { ok: true, data: parsed, error: null };
        }
        if (error) {
          console.warn('[CP.Properties.deleteCascadeBulk] RPC returned error, attempting direct fallback:', error);
        }
      }
    } catch (rpcEx) {
      console.warn('[CP.Properties.deleteCascadeBulk] RPC call threw exception:', rpcEx);
    }

    // Attempt 2: Direct REST cascading delete using backend credentials
    try {
      const cfg = (typeof CONFIG !== 'undefined' && CONFIG && CONFIG.SUPABASE_URL)
        ? CONFIG
        : (typeof window !== 'undefined' && window.CONFIG && window.CONFIG.SUPABASE_URL)
          ? window.CONFIG
          : (typeof window !== 'undefined' && window.CP_CONFIG && window.CP_CONFIG.SUPABASE_URL)
            ? window.CP_CONFIG
            : null;

      const supaUrl = cfg?.SUPABASE_URL ? cfg.SUPABASE_URL.replace(/\/$/, '') : '';
      const supaKey = cfg?.SUPABASE_ANON_KEY || '';

      if (!supaUrl || !supaKey) {
        throw new Error('Supabase credentials not configured for direct delete fallback');
      }

      // Obtain authenticated token if session exists
      let authToken = supaKey;
      try {
        const authModule = (typeof Auth !== 'undefined' && Auth && typeof Auth.getSession === 'function')
          ? Auth
          : (typeof window !== 'undefined' && window.CP && window.CP.Auth && typeof window.CP.Auth.getSession === 'function')
            ? window.CP.Auth
            : null;

        if (authModule) {
          const sess = await authModule.getSession().catch(() => null);
          if (sess?.access_token) authToken = sess.access_token;
        }
      } catch (_) {}

      const headers = {
        'apikey': supaKey,
        'Authorization': `Bearer ${authToken}`,
        'Content-Type': 'application/json'
      };

      // Safely quote IDs for PostgREST in filter
      const quotedIds = list.map(x => `"${x.replace(/"/g, '')}"`).join(',');

      // Collect photo file_ids for ImageKit cleanup
      let fileIds = [];
      try {
        const photoQueryRes = await fetch(`${supaUrl}/rest/v1/property_photos?property_id=in.(${quotedIds})&select=file_id`, { headers });
        if (photoQueryRes.ok) {
          const phRows = await photoQueryRes.json();
          fileIds = (phRows || []).map(r => r.file_id).filter(Boolean);
        }
      } catch (_) {}

      // 1. Delete property_photos
      await fetch(`${supaUrl}/rest/v1/property_photos?property_id=in.(${quotedIds})`, {
        method: 'DELETE',
        headers
      }).catch(() => {});

      // 2. Delete saved_properties
      await fetch(`${supaUrl}/rest/v1/saved_properties?property_id=in.(${quotedIds})`, {
        method: 'DELETE',
        headers
      }).catch(() => {});

      // 3. Delete inquiries
      await fetch(`${supaUrl}/rest/v1/inquiries?property_id=in.(${quotedIds})`, {
        method: 'DELETE',
        headers
      }).catch(() => {});

      // 4. Unlink applications
      await fetch(`${supaUrl}/rest/v1/applications?property_id=in.(${quotedIds})`, {
        method: 'PATCH',
        headers,
        body: JSON.stringify({ property_id: null })
      }).catch(() => {});

      // 5. Delete properties
      const delPropRes = await fetch(`${supaUrl}/rest/v1/properties?id=in.(${quotedIds})`, {
        method: 'DELETE',
        headers: { ...headers, 'Prefer': 'return=representation' }
      });

      if (!delPropRes.ok) {
        const errText = await delPropRes.text();
        throw new Error(`Direct delete failed (HTTP ${delPropRes.status}): ${errText}`);
      }

      const deletedRows = await delPropRes.json().catch(() => []);
      const count = Array.isArray(deletedRows) ? deletedRows.length : list.length;
      const actualDeletedIds = Array.isArray(deletedRows) ? deletedRows.map(r => r.id) : list;

      return {
        ok: true,
        data: {
          ok: true,
          deleted: count,
          deleted_ids: actualDeletedIds,
          file_ids: fileIds
        },
        error: null
      };
    } catch (directErr) {
      console.error('[CP.Properties.deleteCascadeBulk] Direct delete failed:', directErr);
      return { ok: false, data: null, error: directErr.message || String(directErr) };
    }
  },
  async incrementView(id) { return sb().rpc('increment_counter', { p_table: 'properties', p_id: id, p_column: 'views_count' }); },
};

// -- Saved Properties API ----------------------------------
// C4 FIX: Connects the heart/save button to the saved_properties DB table
// for authenticated users (saves persist across devices).  Falls back to
// localStorage for anonymous visitors so the experience still works.
// The DB trigger trg_saves_count() auto-updates properties.saves_count on INSERT/DELETE.
const SavedProperties = {
  // Load saved property IDs for the current user.
  // Authenticated - DB query; anonymous - localStorage.
  // Always returns a Set<string>.
  async getIds() {
    const user = await Auth.getUser();
    if (!user) return new Set(JSON.parse(localStorage.getItem('cp_saved') || '[]'));
    const { data, error } = await sb()
      .from('saved_properties')
      .select('property_id')
      .eq('user_id', user.id);
    if (error) return new Set(JSON.parse(localStorage.getItem('cp_saved') || '[]'));
    return new Set((data || []).map(r => r.property_id));
  },

  // Toggle save state for one property.
  // Returns { saved: boolean }.
  async toggle(propertyId) {
    const user = await Auth.getUser();
    if (!user) {
      // Anonymous - localStorage only
      const ids = new Set(JSON.parse(localStorage.getItem('cp_saved') || '[]'));
      const saved = !ids.has(propertyId);
      if (saved) ids.add(propertyId); else ids.delete(propertyId);
      localStorage.setItem('cp_saved', JSON.stringify([...ids]));
      return { saved };
    }
    // Authenticated - check DB first to determine current state
    const { data: existing } = await sb()
      .from('saved_properties')
      .select('id')
      .eq('user_id', user.id)
      .eq('property_id', propertyId)
      .maybeSingle();
    let saved;
    if (existing) {
      // Currently saved - unsave (delete row; trigger decrements saves_count)
      await sb().from('saved_properties').delete().eq('id', existing.id);
      saved = false;
    } else {
      // Not saved - save (insert row; trigger increments saves_count)
      await sb().from('saved_properties').insert({ user_id: user.id, property_id: propertyId });
      saved = true;
    }
    // Keep localStorage in sync so anonymous fallback stays accurate
    const ids = new Set(JSON.parse(localStorage.getItem('cp_saved') || '[]'));
    if (saved) ids.add(propertyId); else ids.delete(propertyId);
    localStorage.setItem('cp_saved', JSON.stringify([...ids]));
    return { saved };
  },
};

// -- Inquiries API -----------------------------------------
const Inquiries = {
  async submit(payload)       {
    // Client-side throttle: max 1 inquiry per 60 s per browser session.
    // The send-inquiry Edge Function enforces a stricter server-side IP rate limit
    // (5 per 5 min), so this is just a fast-path guard for accidental double-submits.
    const THROTTLE_KEY = 'cp_inquiry_last';
    const last = parseInt(localStorage.getItem(THROTTLE_KEY) || '0', 10);
    if (Date.now() - last < 60000) {
      return { ok: false, data: null, error: 'Please wait a moment before sending another inquiry.' };
    }
    // C-04 FIX: All inquiry submissions now go through the Edge Function only.
    // The Edge Function uses the service-role key for the DB insert, so the anon
    // role no longer needs INSERT on the inquiries table. This closes the bypass
    // where anyone with the public anon key could insert directly via the REST API,
    // circumventing server-side rate limiting entirely.
    const result = await callEdgeFunction('send-inquiry', {
      type:            'new_inquiry',
      tenant_name:     payload.tenant_name,
      tenant_email:    payload.tenant_email,
      tenant_language: payload.tenant_language || (typeof localStorage !== 'undefined' ? localStorage.getItem('cp_lang') : null) || 'en',
      message:         payload.message,
      property_id:     payload.property_id,
      tenant_phone:    payload.tenant_phone || null,
      // Pass all remaining fields so the Edge Function can do the full insert
      insert_payload:  payload,
    });
    if (result?.ok) {
      localStorage.setItem(THROTTLE_KEY, String(Date.now()));
    }
    return result;
  },
  async getForLandlord(landlordId) {
    // Single query: PostgREST !inner join filters inquiries to only those
    // whose property.landlord_id matches - no separate property-ID fetch needed.
    const { data, error } = await sb()
      .from('inquiries')
      .select('*, properties!inner(id, title, address, landlord_id)')
      .eq('properties.landlord_id', landlordId)
      .order('created_at', { ascending: false });
    return _ok(data || [], error);
  },
  async markRead(id) { return sb().from('inquiries').update({ read: true }).eq('id', id); },
};

// -- Landlords API -----------------------------------------
const Landlords = {
  async getProfile(userId)  {
    // userId param is honoured for backwards compatibility but the RPC
    // ignores it — it always returns auth.uid()'s own row. All current
    // call sites pass the current user's id (Auth.getUser().id) anyway.
    const { data, error } = await sb().rpc('get_my_landlord_profile');
    if (error) return _ok(null, error);
    return _ok(data && data.id ? data : null, null);
  },
  async update(id, payload) {
    // SECURITY DEFINER RPC enforces own-row ownership and field whitelist.
    // The id param is kept for signature stability — RPC routes by auth.uid().
    const { data, error } = await sb().rpc('update_my_landlord_profile', { payload });
    return _ok(data, error);
  },
  async getAll(filters = {})            {
    const perPage = filters.perPage || 50;
    const page    = filters.page    || 0;
    // Admin RPC enforces admin role check. Direct .select('*') would 401
    // for non-admin authenticated users (and even admins under 000013
    // column GRANTs since admin_roles is checked at row level, not column).
    const { data, error } = await sb().rpc('admin_list_landlords', { p_page: page, p_per_page: perPage });
    if (error) return { ok: false, data: null, error: error.message };
    return { ok: true, data: data?.rows || [], error: null, count: data?.total || 0, page, perPage };
  },
};

// -- Email Logs API ----------------------------------------
const EmailLogs = {
  async getAll(filters = {}) {
    const perPage = filters.perPage || 50;
    const page    = filters.page    || 0;
    let q = sb().from('email_logs')
      .select('*', { count: 'exact' })
      .order('created_at', { ascending: false })
      .range(page * perPage, (page + 1) * perPage - 1);
    if (filters.app_id)  q = q.eq('app_id', filters.app_id);
    if (filters.type)    q = q.eq('type', filters.type);
    if (filters.status)  q = q.eq('status', filters.status);
    const { data, error, count } = await q;
    if (error) return { ok: false, data: null, error: error.message };
    return { ok: true, data: data || [], error: null, count: count || 0, page, perPage };
  },
};


// -- UI utilities ------------------------------------------
const UI = {
  fmt: {
    currency: (n) => `$${parseFloat(n || 0).toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`,
    date:     (d) => d ? new Date(d).toLocaleDateString('en-US', { year: 'numeric', month: 'short', day: 'numeric' }) : '-',
    dateTime: (d) => d ? new Date(d).toLocaleString('en-US', { year: 'numeric', month: 'short', day: 'numeric', hour: '2-digit', minute: '2-digit' }) : '-',
    status:   (s) => s ? s.replace(/_/g, ' ').replace(/\b\w/g, c => c.toUpperCase()) : '-',
    phone:    (p) => p ? p.replace(/(\d{3})(\d{3})(\d{4})/, '($1) $2-$3') : '',
  },
  statusBadge(status) {
    const map = {
      pending:                  'badge-warning',
      under_review:             'badge-info',
      additional_info_required: 'badge-warning',
      approved:                 'badge-success',
      denied:                   'badge-danger',
      withdrawn:                'badge-secondary',
      waitlisted:               'badge-secondary',
    };
    const labels = {
      pending:                  'Pending',
      under_review:             'Under Review',
      additional_info_required: 'Additional Info Required',
      approved:                 'Approved',
      denied:                   'Not Approved',
      withdrawn:                'Withdrawn',
      waitlisted:               'Waitlisted',
    };
    return `<span class="badge ${map[status] || 'badge-secondary'}">${labels[status] || UI.fmt.status(status)}</span>`;
  },
  paymentBadge(status) {
    const map = { unpaid:'badge-danger', paid:'badge-success', waived:'badge-info', refunded:'badge-warning' };
    return `<span class="badge ${map[status] || 'badge-secondary'}">${UI.fmt.status(status)}</span>`;
  },
  leaseBadge(status) {
    const map = { none:'badge-secondary', sent:'badge-info', signed:'badge-success', awaiting_co_sign:'badge-warning', co_signed:'badge-success', voided:'badge-danger', expired:'badge-warning' };
    return `<span class="badge ${map[status] || 'badge-secondary'}">${UI.fmt.status(status)}</span>`;
  },
  toast(msg, type = 'info', duration = 4000) {
    const t = document.createElement('div');
    t.className = `cp-toast cp-toast-${type}`;
    t.textContent = msg;
    document.body.appendChild(t);
    requestAnimationFrame(() => t.classList.add('show'));
    setTimeout(() => { t.classList.remove('show'); setTimeout(() => t.remove(), 300); }, duration);
  },
  loading(el, on) {
    if (on) { el.dataset.origText = el.textContent; el.disabled = true; el.textContent = 'Loading...'; }
    else    { el.textContent = el.dataset.origText || el.textContent; el.disabled = false; }
  },
  // Promise-based confirm dialog - replaces native confirm() with inline modal
  cpConfirm(message, { confirmLabel = 'Confirm', cancelLabel = 'Cancel', danger = false } = {}) {
    return new Promise((resolve) => {
      const existing = document.getElementById('_cpConfirmOverlay');
      if (existing) existing.remove();

      const overlay = document.createElement('div');
      overlay.id = '_cpConfirmOverlay';
      overlay.style.cssText = 'position:fixed;inset:0;background:rgba(0,0,0,.65);z-index:99999;display:flex;align-items:center;justify-content:center;padding:20px;';

      const btnColor = danger ? '#dc2626' : 'var(--gold,#c9a84c)';
      const dialog = document.createElement('div');
      dialog.style.cssText = 'background:var(--surface,#1a2332);border:1px solid var(--border,#2a3a4a);border-radius:12px;max-width:440px;width:100%;padding:28px;box-shadow:0 24px 64px rgba(0,0,0,.5);';
      const body = document.createElement('div');
      body.style.cssText = 'font-size:.95rem;font-weight:600;color:var(--text,#e8eaf0);line-height:1.6;margin-bottom:24px;';
      body.textContent = message;
      const actions = document.createElement('div');
      actions.style.cssText = 'display:flex;justify-content:flex-end;gap:10px;';
      const cancelBtn = document.createElement('button');
      cancelBtn.id = '_cpConfirmCancel';
      cancelBtn.style.cssText = 'background:transparent;border:1px solid var(--border,#2a3a4a);color:var(--muted,#8892a2);border-radius:6px;padding:9px 18px;font-size:.82rem;font-weight:600;cursor:pointer;';
      cancelBtn.textContent = cancelLabel;
      const okBtn = document.createElement('button');
      okBtn.id = '_cpConfirmOk';
      okBtn.style.cssText = `background:${btnColor};border:none;color:${danger ? '#fff' : '#0e1825'};border-radius:6px;padding:9px 18px;font-size:.82rem;font-weight:600;cursor:pointer;`;
      okBtn.textContent = confirmLabel;
      actions.replaceChildren(cancelBtn, okBtn);
      dialog.replaceChildren(body, actions);
      overlay.replaceChildren(dialog);

      document.body.appendChild(overlay);

      const cleanup = (val) => { overlay.remove(); resolve(val); };
      document.getElementById('_cpConfirmOk').addEventListener('click', () => cleanup(true));
      document.getElementById('_cpConfirmCancel').addEventListener('click', () => cleanup(false));
      overlay.addEventListener('click', (e) => { if (e.target === overlay) cleanup(false); });
    });
  },

  // -- LQIP - returns a tiny blurred ImageKit URL for blur-up loading ---------
  // Usage: img.style.backgroundImage = `url(${CP.UI.lqipUrl(url)})`;
  // Returns null if ImageKit is not configured (safe to ignore).
  lqipUrl(url) {
    if (!url || !window.CONFIG || !CONFIG.IMAGEKIT_URL || CONFIG.IMAGEKIT_URL === '') return null;
    if (!url.startsWith(CONFIG.IMAGEKIT_URL)) return null;
    const base = url.replace(/\/tr:[^/]+/, '');
    return base.replace(CONFIG.IMAGEKIT_URL, CONFIG.IMAGEKIT_URL + '/tr:w-30,bl-20,q-20,f-webp');
  },

  // -- Table skeleton rows (shimmer placeholders while data loads) ----------
  // Usage: tbody.innerHTML = CP.UI.skeletonRows(5, 6);
  // cols  - number of <td> cells per row (match your table's column count)
  // rows  - number of placeholder rows to show (default 5)
  skeletonRows(rows = 5, cols = 4) {
    const cells = Array(cols).fill('<td><div class="sk-cell"></div></td>').join('');
    return Array(rows).fill(`<tr class="sk-row">${cells}</tr>`).join('');
  },

  // -- Empty state for tables (no results) ---------------------------------
  // Usage (table): tbody.innerHTML = CP.UI.emptyState('No applications yet', '*', cols);
  // Usage (div):   container.innerHTML = CP.UI.emptyState('No messages yet', '*');
  // If cols is provided, wraps in a single <tr><td colspan="cols"> for table use.
  emptyState(message, icon = '*', cols = 0) {
    const inner = `<div class="cp-empty-state"><span class="cp-empty-icon">${icon}</span><span class="cp-empty-msg">${message}</span></div>`;
    return cols ? `<tr><td colspan="${cols}">${inner}</td></tr>` : inner;
  },

  // -- Error state for tables / divs (load failure) -------------------------
  // Usage (table): tbody.innerHTML = CP.UI.errorState('Failed to load data', cols);
  // Usage (div):   container.innerHTML = CP.UI.errorState('Failed to load data');
  errorState(message = 'Failed to load data. Please refresh and try again.', cols = 0) {
    const inner = `<div class="cp-error-state"><span class="cp-error-icon">!</span><span class="cp-error-msg">${message}</span></div>`;
    return cols ? `<tr><td colspan="${cols}">${inner}</td></tr>` : inner;
  },
};

// -- XSS-safe HTML escape ---------------------------------
// Use esc() whenever injecting user-supplied text into innerHTML.
function esc(str) {
  if (str == null) return '';
  return String(str)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

// -- Landlord helper functions -----------------------------
// Defined here so they live in one place and are accessible
// via both window.CP (inline scripts) and ES named exports below.

function buildApplyURL(property, shareToken = '') {
  // -- Layer 1: sessionStorage (same-origin only) ----------------------------
  // Stores full context for same-origin use. Legacy cross-origin forms
  // cannot read sessionStorage - they rely entirely on the URL params below.
  // landlord_id is included here only - never in the URL.
  try {
    sessionStorage.setItem('cp_property_context', JSON.stringify({
      id:               property.id,
      title:            property.title,
      address:          property.address,
      city:             property.city,
      state:            property.state,
      zip:              property.zip              || '',
      monthly_rent:     property.monthly_rent     || null,
      security_deposit: property.security_deposit || null,
      application_fee:  property.application_fee  != null ? property.application_fee  : 50,
      available_date:   property.available_date   || null,
      landlord_id:      property.landlord_id      || null,
      bedrooms:         property.bedrooms         || null,
      bathrooms:        property.bathrooms        || null,
      lease_terms:      property.lease_terms      || [],
      minimum_lease_months: property.minimum_lease_months || null,
      pets_allowed:     property.pets_allowed     ?? false,
      pet_types_allowed:property.pet_types_allowed|| [],
      pet_weight_limit: property.pet_weight_limit || null,
      pet_deposit:      property.pet_deposit      || null,
      pet_details:      property.pet_details      || null,
      smoking_allowed:  property.smoking_allowed  ?? false,
      utilities_included: property.utilities_included || [],
      parking:          property.parking          || null,
      parking_fee:      property.parking_fee      || null,
      garage_spaces:    property.garage_spaces    || null,
      ev_charging:      property.ev_charging      || null,
      laundry_type:     property.laundry_type     || null,
      heating_type:     property.heating_type     || null,
      cooling_type:     property.cooling_type     || null,
      last_months_rent: property.last_months_rent || null,
      admin_fee:        property.admin_fee        || null,
      cleaning_fee:     property.cleaning_fee     || null,
      key_deposit:      property.key_deposit      || null,
      minimum_income_multiplier: property.minimum_income_multiplier || null,
      minimum_credit_score: property.minimum_credit_score || null,
      default_rent_due_day: property.default_rent_due_day || 1,
      default_proration_method: property.default_proration_method || 'daily',
      move_in_special:  property.move_in_special  || null,
      status:           property.status           || null,
      share_token:      shareToken                || null,
    }));
  } catch (_) {
    // sessionStorage unavailable (private browsing) - URL params are the fallback.
  }

  // -- Layer 2: URL query params (cross-origin safe) -------------------------
  // Structured, machine-readable values so the apply form can:
  //   -¢ Pre-fill fields from the property data
  //   -¢ Restrict choices to only what this property allows (lease terms, pets, etc.)
  //   -¢ Enforce move-in date minimums from available_date
  //   -¢ Show/hide sections based on boolean flags (pets, smoking)
  //
  // landlord_id is NEVER included - resolved server-side from property_id.
  // Arrays use pipe "|" as a separator for multi-value params.
  const p = new URLSearchParams();

  // -- Identity & location ---------------------------------------------------
  p.set('id',    property.id);
  if (property.title)   p.set('pn',    property.title.substring(0, 120));
  if (property.address) p.set('addr',  property.address.substring(0, 100));
  if (property.city)    p.set('city',  property.city);
  if (property.state)   p.set('state', property.state);
  if (property.zip)     p.set('zip',   property.zip);

  // -- Financials ------------------------------------------------------------
  if (property.monthly_rent)     p.set('rent',    property.monthly_rent);
  if (property.security_deposit) p.set('deposit', property.security_deposit);
  p.set('fee', (property.application_fee != null && Number(property.application_fee) > 0) ? property.application_fee : 50); // Choice Properties standard: always $50

  // -- Unit details ----------------------------------------------------------
  if (property.bedrooms  != null) p.set('beds',  property.bedrooms);
  if (property.bathrooms != null) p.set('baths', property.bathrooms);

  // -- Availability & lease terms --------------------------------------------
  // avail: ISO date string - the form uses as the minimum allowed move-in date.
  // terms: pipe-separated list of allowed lease term options - the form builds a
  //        constrained dropdown/radio group from this, hiding disallowed options.
  // min_months: numeric minimum - fallback when lease_terms array is empty.
  if (property.available_date) p.set('avail', property.available_date);

  if (property.lease_terms && property.lease_terms.length) {
    const terms = Array.isArray(property.lease_terms)
      ? property.lease_terms.join('|')
      : property.lease_terms;
    p.set('terms', terms);
  } else if (property.minimum_lease_months) {
    p.set('terms',      `${property.minimum_lease_months} months`);
    p.set('min_months', property.minimum_lease_months);
  }
  if (property.minimum_lease_months) p.set('min_months', property.minimum_lease_months);

  // -- Pet policy ------------------------------------------------------------
  // pets: boolean string "true"/"false" - shows/hides the pet section.
  // pet_types: pipe-separated allowed pet types - used for form validation.
  // pet_weight: numeric max weight in lbs - validated on the form.
  // pet_deposit: numeric - displayed as expected cost in the pet section.
  p.set('pets', property.pets_allowed ? 'true' : 'false');
  if (property.pets_allowed) {
    if (property.pet_types_allowed && property.pet_types_allowed.length) {
      const types = Array.isArray(property.pet_types_allowed)
        ? property.pet_types_allowed.join('|')
        : property.pet_types_allowed;
      p.set('pet_types', types);
    }
    if (property.pet_weight_limit) p.set('pet_weight',  property.pet_weight_limit);
    if (property.pet_deposit)      p.set('pet_deposit', property.pet_deposit);
    if (property.pet_details)      p.set('pet_details', property.pet_details.substring(0, 200));
  }

  // -- Smoking policy --------------------------------------------------------
  // smoking: boolean string "true"/"false" - pre-sets and locks the field.
  p.set('smoking', property.smoking_allowed ? 'true' : 'false');

  // -- Utilities & parking ---------------------------------------------------
  // utilities: pipe-separated list - displayed as included utilities context.
  // parking: text value - displayed as parking info context.
  if (property.utilities_included && property.utilities_included.length) {
    const utils = Array.isArray(property.utilities_included)
      ? property.utilities_included.join('|')
      : property.utilities_included;
    p.set('utilities', utils);
  }
  if (property.parking)     p.set('parking',     property.parking);
  if (property.parking_fee) p.set('parking_fee', property.parking_fee);
  if (property.garage_spaces) p.set('garage_spaces', property.garage_spaces);
  if (property.ev_charging && property.ev_charging !== 'none') p.set('ev_charging', property.ev_charging);
  if (property.laundry_type) p.set('laundry_type', property.laundry_type);
  if (property.heating_type) p.set('heating_type', property.heating_type);
  if (property.cooling_type) p.set('cooling_type', property.cooling_type);

  // -- Financial move-in costs ---------------------------------------------------
  if (property.last_months_rent) p.set('last_months_rent', property.last_months_rent);
  if (property.admin_fee)        p.set('admin_fee',        property.admin_fee);
  if (property.move_in_special)  p.set('move_in_special',  property.move_in_special.substring(0, 200));

  // -- Resolve target base URL -----------------------------------------------
  const rawBase = (typeof CONFIG !== 'undefined' && CONFIG.APPLY_FORM_URL)
    ? String(CONFIG.APPLY_FORM_URL).replace(/\/$/, '')
    : '/apply/start.html';
  const base = (!rawBase || rawBase === '/apply' || rawBase === '/apply/index.html')
    ? '/apply/start.html'
    : rawBase;

  if (property.status === 'private_placement' || Boolean(shareToken)) {
    p.set('pp', '1');
  }

  // 9C-2: pass current page URL so apply form & success screen can link back to the original listing
  try {
    const sourceUrl = new URL(window.location.href);
    if (shareToken && !sourceUrl.hash.includes('share=')) {
      sourceUrl.hash = `share=${encodeURIComponent(shareToken)}`;
    } else if (!shareToken) {
      sourceUrl.hash = '';
    }
    p.set('source', sourceUrl.toString().substring(0, 380));
  } catch (_) {}

    // B2: Guard URL length — if over 7000 chars, drop optional free-text fields and retry
      let _finalUrl = `${base}?${p.toString()}`;
      if (_finalUrl.length > 7000) {
        console.warn('[buildApplyURL] URL length ' + _finalUrl.length + ' chars — dropping optional params to reduce size');
        ['pet_details', 'move_in_special', 'utilities', 'parking', 'laundry_type', 'heating_type', 'cooling_type'].forEach(k => p.delete(k));
        _finalUrl = `${base}?${p.toString()}`;
        if (_finalUrl.length > 7000) {
          console.warn('[buildApplyURL] URL still ' + _finalUrl.length + ' chars after reduction — may truncate on some browsers');
        }
      }
      if (/^[A-Za-z0-9_-]{43}$/.test(shareToken)) {
        _finalUrl += `#share=${encodeURIComponent(shareToken)}`;
      }
      return _finalUrl;
    }

async function incrementCounter(table, id, column) {
  return sb().rpc('increment_counter', { p_table: table, p_id: id, p_column: column });
}

async function getSession()         { return Auth.getSession(); }
async function getLandlordProfile() { const user = await Auth.getUser(); if (!user) return null; return (await Landlords.getProfile(user.id)).data; }
async function requireAuth(r)       { return Auth.requireLandlord(r); }
async function signIn(e, p)         { const { data, error } = await sb().auth.signInWithPassword({ email: e, password: p }); if (error) throw error; return data; }
async function signUp(email, password, profile) {
  const { data, error } = await sb().auth.signUp({ email, password, options: { data: profile } });
  if (error) throw error;
  if (data.user) {
    const { error: pe } = await sb().from('landlords').insert({ user_id: data.user.id, email, contact_name: profile.contact_name, business_name: profile.business_name || null, phone: profile.phone || null, account_type: profile.account_type || 'landlord', avatar_url: profile.avatar_url || null });
    if (pe) {
      // Auth user was created but profile insert failed. Sign out the orphaned session
      // so the user can retry registration cleanly without being stuck in a half-logged-in state.
      await sb().auth.signOut();
      throw new Error('Account setup failed: ' + pe.message + '. Please try registering again.');
    }
  }
  return data;
}
async function signOut() {
  await sb().auth.signOut();
  const isAdminPath = window.location.pathname.includes('/admin/');
  window.location.href = isAdminPath ? '/admin/login.html' : '/landlord/login.html';
}
async function resetPassword(email, redirectPath = '/landlord/login.html') { const { error } = await sb().auth.resetPasswordForEmail(email, { redirectTo: `${window.location.origin}${redirectPath}` }); if (error) throw error; }
async function updateNav() {
  let session = null;
  if (typeof window !== 'undefined' && window.supabase) {
    try {
      session = await Auth.getSession();
    } catch (_) {
      session = null;
    }
  }
  const authLink   = document.getElementById('navAuthLink');
  const drawerLink = document.getElementById('drawerAuthLink');
  if (session) {
    if (authLink)   { authLink.href   = '/landlord/dashboard.html'; authLink.textContent   = 'My Dashboard'; }
    if (drawerLink) { drawerLink.href = '/landlord/dashboard.html'; drawerLink.textContent = 'My Dashboard'; }
  } else {
    if (authLink)   { authLink.href   = '/landlord/register.html'; authLink.textContent   = 'List Your Property'; }
    if (drawerLink) { drawerLink.href = '/landlord/login.html';    drawerLink.textContent = 'Landlord Login'; }
  }
}

// -- Single source of truth: window.CP --------------------
// Admin pages, apply.js, and inline <script> blocks all read
// from window.CP. ES exports below are thin re-exports - they
// add no logic of their own, so there is only ONE place to
// edit when adding or changing any function.

  // ── Applications API ─────────────────────────────────────────
  // Reads/writes to the Supabase applications table.
  // Used by admin pages: applications.html, leases.html, move-ins.html.
  // These are admin-only methods used by admin/applications.html, leases.html, move-ins.html.
  function _isMissingColumnError(error) {
    if (!error) return false;
    const msg = String(error.message || error.details || error.hint || error || '');
    const code = String(error.code || '');
    return code === 'PGRST204' || code === '42703' || code === 'PGRST202' || code === '42883' ||
      /could not find the .* column|column .* does not exist|schema cache/i.test(msg);
  }

  const JURISDICTION_FEE_NOTES = {
    NY: 'New York notice: Statutory tenant screening fee cap ($20 per applicant under NY Real Property Law § 238-a) may apply based on property location; coordinator verifies final compliant amount prior to collection.',
    VT: 'Vermont notice: Vermont prohibits charging tenants application screening fees (9 V.S.A. § 4456a); coordinator waives or adjusts fee prior to screening.',
    MA: 'Massachusetts notice: Direct landlord-collected application fees are restricted under M.G.L. c. 186 § 15B unless collected by a licensed broker; coordinator confirms eligibility before billing.',
    CA: 'California notice: Screening fees are capped at actual out-of-pocket screening/processing costs up to the statutory CPI-adjusted maximum (Cal. Civ. Code § 1950.6), with itemized receipt provided upon confirmation.',
    WA: 'Washington notice: Tenant screening disclosures include the consumer reporting agency details and itemized screening fee receipt prior to billing (RCW 59.18.257).',
    MN: 'Minnesota notice: Screening fees cover actual credit/background verification costs and are refundable if screening is not run (Minn. Stat. § 504B.173).',
    CO: 'Colorado notice: Portable screening report rights apply under C.R.S. § 38-12-904; fees are only billed if no qualifying portable report is provided.',
    OR: 'Oregon notice: Screening charges cover actual third-party report/processing costs and carry itemized receipt protections (ORS 90.295).',
    IL: 'Illinois notice: Cook County / Chicago Just Housing & reusable screening rules may adjust fee collection prior to screening.',
    MD: 'Maryland notice: Screening fee portions exceeding $25 actual verification costs are subject to statutory return requirements (Md. Code, Real Prop. § 8-213).',
  };

  const HouseholdRules = {
    normalizeApplicantType(input, isPrimary = false) {
      if (isPrimary) return 'primary';
      const raw = String(input || '').trim().toLowerCase().replace(/[\s-]+/g, '_');
      if (raw === 'primary' || raw === 'primary_applicant') return 'primary';
      if (raw.includes('guarantor')) return 'guarantor';
      if (raw.includes('co_signer') || raw.includes('cosigner') || raw === 'signer') return 'co_signer';
      return 'co_applicant';
    },
    normalizeSubmissionMethod(input) {
      const raw = String(input || '').trim().toLowerCase();
      if (raw === 'invited' || raw === 'invite' || raw === 'method_b' || raw === 'private_link' || raw === 'self_complete') {
        return 'invited';
      }
      return 'primary_completed';
    },
    isOccupyingRole(applicantType) {
      return applicantType === 'primary' || applicantType === 'co_applicant';
    },
    getRoleDisplayLabel(applicantType, locale = 'en') {
      if (locale === 'es') {
        if (applicantType === 'primary') return 'Solicitante Principal';
        if (applicantType === 'guarantor') return 'Garante (No Ocupante)';
        if (applicantType === 'co_signer') return 'Co-Firmante (Apoyo Financiero)';
        return 'Co-Solicitante (Ocupante)';
      }
      if (applicantType === 'primary') return 'Primary Applicant';
      if (applicantType === 'guarantor') return 'Guarantor (Non-Occupying)';
      if (applicantType === 'co_signer') return 'Co-Signer (Financial Support)';
      return 'Co-Applicant (Occupying Adult)';
    },
    getShortRoleLabel(applicantType, locale = 'en') {
      if (locale === 'es') {
        if (applicantType === 'primary') return 'Principal';
        if (applicantType === 'guarantor') return 'Garante';
        if (applicantType === 'co_signer') return 'Co-Firmante';
        return 'Co-Solicitante';
      }
      if (applicantType === 'primary') return 'Primary';
      if (applicantType === 'guarantor') return 'Guarantor';
      if (applicantType === 'co_signer') return 'Co-Signer';
      return 'Co-Applicant';
    },
    parseMoneyAmount(value) {
      if (typeof value === 'number') return Number.isFinite(value) && value > 0 ? value : 0;
      const cleaned = String(value ?? '').replace(/[^0-9.]/g, '');
      if (!cleaned) return 0;
      const n = Number.parseFloat(cleaned);
      return Number.isFinite(n) && n > 0 ? n : 0;
    },
    getJurisdictionFeeNote(stateCode) {
      const code = String(stateCode || '').trim().toUpperCase().slice(0, 2);
      return JURISDICTION_FEE_NOTES[code] || null;
    },
    calculateHouseholdApplicationFee(members = [], options = {}) {
      const locale = options.locale === 'es' ? 'es' : 'en';
      const rawBase = options.perPersonFee;
      const perPersonFee = rawBase === 0 ? 0 : (Number.isFinite(Number(rawBase)) && Number(rawBase) > 0 ? Number(rawBase) : 50);
      const creditApplied = Boolean(options.creditApplied);

      const normalized = (Array.isArray(members) ? members : []).map((m, idx) => {
        const isPrim = Boolean(m?.is_primary) || idx === 0 || HouseholdRules.normalizeApplicantType(m?.applicant_type || m?.role, false) === 'primary';
        const type = HouseholdRules.normalizeApplicantType(m?.applicant_type || m?.role, isPrim);
        const method = isPrim ? 'primary_completed' : HouseholdRules.normalizeSubmissionMethod(m?.submission_method);
        const fullName = [m?.first_name, m?.last_name].map(s => String(s || '').trim()).filter(Boolean).join(' ')
          || HouseholdRules.getShortRoleLabel(type, locale);
        return { index: m?.applicant_index ?? idx, type, method, name: fullName };
      });

      if (!normalized.some(m => m.type === 'primary')) {
        normalized.unshift({
          index: 0,
          type: 'primary',
          method: 'primary_completed',
          name: HouseholdRules.getShortRoleLabel('primary', locale),
        });
      }

      let coApplicantCount = 0;
      let guarantorCount = 0;
      let coSignerCount = 0;
      let occupyingAdultCount = 0;
      let standardFee = 0;

      const feeBreakdown = normalized.map((m) => {
        let itemStandardFee = perPersonFee;
        let includedFree = false;
        let note = '';

        if (m.type === 'primary') {
          occupyingAdultCount += 1;
          note = locale === 'es' ? 'Evaluación del solicitante principal ($50)' : 'Primary applicant screening ($50)';
        } else if (m.type === 'co_applicant') {
          coApplicantCount += 1;
          occupyingAdultCount += 1;
          note = locale === 'es'
            ? 'Evaluación de co-solicitante ocupante ($50)'
            : 'Occupying co-applicant screening ($50)';
        } else if (m.type === 'guarantor') {
          guarantorCount += 1;
          note = locale === 'es' ? 'Evaluación financiera de garante ($50)' : 'Guarantor financial screening ($50)';
        } else {
          coSignerCount += 1;
          note = locale === 'es' ? 'Evaluación financiera de co-firmante ($50)' : 'Co-signer financial screening ($50)';
        }

        standardFee += itemStandardFee;
        const fee = creditApplied ? 0 : itemStandardFee;
        if (creditApplied && itemStandardFee > 0) {
          note = locale === 'es' ? `${note} (Cubierto por crédito)` : `${note} (Waived via credit)`;
        }

        return {
          applicant_index: m.index,
          name: m.name,
          applicant_type: m.type,
          role_label: HouseholdRules.getRoleDisplayLabel(m.type, locale),
          submission_method: m.method,
          is_occupant: HouseholdRules.isOccupyingRole(m.type),
          standard_fee: itemStandardFee,
          fee,
          included_free: includedFree,
          note,
        };
      });

      const additionalCount = coApplicantCount + guarantorCount + coSignerCount;
      const screenedAdultCount = 1 + additionalCount;
      const totalFee = creditApplied ? 0 : standardFee;

      return {
        perPersonFee,
        standardFee,
        totalFee,
        creditApplied,
        occupyingAdultCount,
        coApplicantCount,
        guarantorCount,
        coSignerCount,
        additionalCount,
        screenedAdultCount,
        feeBreakdown,
        jurisdictionFeeNote: HouseholdRules.getJurisdictionFeeNote(options.stateCode),
      };
    },
    calculateHouseholdFinancials(members = [], listedRent) {
      let primaryMonthlyIncome = 0;
      let coApplicantMonthlyIncome = 0;
      let guarantorMonthlyIncome = 0;
      let coSignerMonthlyIncome = 0;
      let occupyingAdultCount = 0;
      let coApplicantCount = 0;
      let guarantorCount = 0;
      let coSignerCount = 0;

      (Array.isArray(members) ? members : []).forEach((m, idx) => {
        const isPrim = Boolean(m?.is_primary) || idx === 0;
        const type = HouseholdRules.normalizeApplicantType(m?.applicant_type || m?.role, isPrim);
        const total = HouseholdRules.parseMoneyAmount(m?.monthly_income) + HouseholdRules.parseMoneyAmount(m?.other_income);
        if (type === 'primary') {
          occupyingAdultCount += 1;
          primaryMonthlyIncome += total;
        } else if (type === 'co_applicant') {
          occupyingAdultCount += 1;
          coApplicantCount += 1;
          coApplicantMonthlyIncome += total;
        } else if (type === 'guarantor') {
          guarantorCount += 1;
          guarantorMonthlyIncome += total;
        } else {
          coSignerCount += 1;
          coSignerMonthlyIncome += total;
        }
      });

      const householdMonthlyIncome = primaryMonthlyIncome + coApplicantMonthlyIncome;
      const totalFinancialSupport = householdMonthlyIncome + guarantorMonthlyIncome + coSignerMonthlyIncome;
      const rentNum = HouseholdRules.parseMoneyAmount(listedRent);
      const rentVal = rentNum > 0 ? rentNum : null;

      return {
        primaryMonthlyIncome,
        coApplicantMonthlyIncome,
        householdMonthlyIncome,
        guarantorMonthlyIncome,
        coSignerMonthlyIncome,
        totalFinancialSupport,
        occupyingAdultCount: Math.max(1, occupyingAdultCount),
        coApplicantCount,
        guarantorCount,
        coSignerCount,
        listedRent: rentVal,
        householdRentRatio: rentVal ? householdMonthlyIncome / rentVal : null,
        combinedSupportRentRatio: rentVal ? totalFinancialSupport / rentVal : null,
      };
    },
  };

  const _APP_BASE_COLS =
    'id,app_id,created_at,updated_at,status,payment_status,payment_date,' +
    'admin_notes,application_fee,property_id,property_address,' +
    'first_name,last_name,email,phone,dob,ssn,' +
    'requested_move_in_date,desired_lease_term,' +
    'current_address,residency_duration,current_rent_amount,reason_for_leaving,' +
    'current_landlord_name,landlord_phone,' +
    'previous_address,previous_residency_duration,previous_landlord_name,previous_landlord_phone,' +
    'employment_status,employer,employer_address,job_title,employment_start_date,employment_duration,' +
    'supervisor_name,supervisor_phone,' +
    'monthly_income,other_income,' +
    'has_bankruptcy,bankruptcy_explanation,has_criminal_history,criminal_history_explanation,' +
    'government_id_type,government_id_number,' +
    'reference_1_name,reference_1_phone,reference_2_name,reference_2_phone,' +
    'emergency_contact_name,emergency_contact_phone,emergency_contact_relationship,' +
    'primary_payment_method,primary_payment_method_other,' +
    'alternative_payment_method,alternative_payment_method_other,' +
    'third_choice_payment_method,third_choice_payment_method_other,' +
    'has_pets,pet_details,total_occupants,additional_occupants,ever_evicted,smoker,' +
    'preferred_contact_method,preferred_time,' +
    'vehicle_make,vehicle_model,vehicle_year,vehicle_license_plate,' +
    'has_co_applicant,co_applicant_count,combined_monthly_income,co_applicant_ssn,' +
    'co_applicant_consent,co_applicant_email,co_applicant_first_name,co_applicant_last_name,' +
    'credit_applied_id,last_contacted_at,last_contacted_by,' +
    'tenant_sign_token,co_applicant_lease_token,' +
    'landlord_email,document_urls,' +
    'lease_status,lease_sent_date,lease_signed_date,lease_start_date,lease_end_date,' +
    'monthly_rent,security_deposit,move_in_costs,lease_notes,lease_pdf_url,' +
    'tenant_signature,signature_timestamp,' +
    'move_in_status,move_in_date_actual,move_in_notes,move_in_confirmed_by,' +
    'payment_amount_recorded,payment_method_recorded,payment_notes,' +
    'holding_fee_requested,holding_fee_requested_at,holding_fee_amount,' +
    'holding_fee_due_date,holding_fee_paid,holding_fee_paid_at,' +
    'management_signed,management_signer_name,management_signed_at,management_notes,' +
    'management_cosigned,management_cosigned_by,management_cosigned_at,' +
    'first_month_rent,last_month_rent,pet_deposit,pet_rent,admin_fee,' +
    'key_deposit,parking_fee,cleaning_fee,cleaning_fee_refundable,' +
    'lease_late_fee_flat,lease_state_code,lease_landlord_name,lease_landlord_address,' +
    'rent_due_day_of_month,rent_proration_method,' +
    'utility_responsibilities,move_out_date_actual,prorated_first_month';

  const _APP_EXTENDED_COLS = _APP_BASE_COLS +
    ',household_monthly_income,guarantor_monthly_income,co_signer_monthly_income,' +
    'total_financial_support,occupying_adult_count,guarantor_count,co_signer_count,' +
    'fee_breakdown,jurisdiction_fee_note,household_payment_mode,additional_info_note,' +
    'payment_confirmed_at,payment_amount_collected,payment_method_confirmed,' +
    'application_payment_state,payment_provider,payment_transaction_ref,' +
    'payment_card_brand,payment_card_last4,payment_failure_code,payment_failure_reason,' +
    'payment_attempts_count,payment_assistance_required,payment_assistance_requested_at,' +
    'selected_payment_method,external_payment_reference,payment_submitted_at,' +
    'holding_fee_credit_amount';

  const _APPLICANT_BASE_COLS =
    'id,application_id,app_id,applicant_index,applicant_type,is_primary,role,' +
    'first_name,last_name,email,phone,dob,ssn_last4,government_id_type,government_id_number,' +
    'current_address,residency_duration,current_rent_amount,reason_for_leaving,' +
    'current_landlord_name,landlord_phone,previous_address,previous_residency_duration,' +
    'previous_landlord_name,previous_landlord_phone,employment_status,employer,employer_address,' +
    'job_title,employment_start_date,employment_duration,supervisor_name,supervisor_phone,' +
    'monthly_income,other_income,has_bankruptcy,bankruptcy_explanation,' +
    'has_criminal_history,criminal_history_explanation,ever_evicted,smoker,' +
    'reference_1_name,reference_1_phone,reference_1_relationship,' +
    'reference_2_name,reference_2_phone,reference_2_relationship,' +
    'emergency_contact_name,emergency_contact_phone,emergency_contact_relationship,' +
    'screening_consent,screening_consent_timestamp,screening_consent_version,' +
    'lease_signature,lease_signed_at,created_at,updated_at';

  const _APPLICANT_EXTENDED_COLS = _APPLICANT_BASE_COLS +
    ',submission_method,info_completed,info_completed_at,housing_status,is_occupant,' +
    'screening_fee_amount,screening_status,financial_support_notes,' +
    'payment_status,application_payment_state,payment_amount,payment_provider,' +
    'payment_transaction_ref,payment_card_brand,payment_card_last4,' +
    'payment_failure_code,payment_failure_reason,payment_attempts_count,' +
    'payment_assistance_required,payment_confirmed_at,' +
    'selected_payment_method,external_payment_reference,payment_submitted_at';

  const _LANDLORD_APP_BASE_COLS =
    'id,app_id,created_at,updated_at,status,payment_status,payment_date,application_fee,' +
    'property_id,property_address,' +
    'first_name,last_name,email,phone,dob,' +
    'requested_move_in_date,desired_lease_term,' +
    'employment_status,employer,job_title,monthly_income,combined_monthly_income,' +
    'has_bankruptcy,has_criminal_history,' +
    'has_pets,pet_details,total_occupants,smoker,' +
    'has_co_applicant,co_applicant_count,admin_notes,' +
    'lease_status,lease_start_date,lease_end_date,monthly_rent,' +
    'move_in_status,move_in_date_actual';

  const _LANDLORD_APP_EXTENDED_COLS = _LANDLORD_APP_BASE_COLS +
    ',household_monthly_income,guarantor_monthly_income,co_signer_monthly_income,' +
    'total_financial_support,occupying_adult_count,guarantor_count,co_signer_count,' +
    'fee_breakdown,jurisdiction_fee_note';

  const Applications = {
    async getAll(filters = {}) {
      const buildQuery = (cols) => {
        let q = sb().from('applications').select(cols).order('created_at', { ascending: false });
        if (filters.status && filters.status !== 'all') q = q.eq('status', filters.status);
        else q = q.neq('status', 'archived');
        if (filters.lease_status && filters.lease_status !== 'all') q = q.eq('lease_status', filters.lease_status);
        if (filters.move_in_status && filters.move_in_status !== 'all') q = q.eq('move_in_status', filters.move_in_status);
        if (filters.payment_status && ['paid', 'unpaid', 'waived', 'refunded'].includes(filters.payment_status)) {
          q = q.eq('payment_status', filters.payment_status);
        }
        if (filters.property_id) q = q.eq('property_id', filters.property_id);
        if (filters.search) {
          const s = filters.search.trim().replace(/'/g, "''");
          q = q.or(`first_name.ilike.%${s}%,last_name.ilike.%${s}%,email.ilike.%${s}%,app_id.ilike.%${s}%,property_address.ilike.%${s}%`);
        }
        if (filters.limit)  q = q.limit(filters.limit);
        if (filters.offset && filters.limit) q = q.range(filters.offset, filters.offset + filters.limit - 1);
        return q;
      };

      let { data, error } = await buildQuery(_APP_EXTENDED_COLS);
      if (error && _isMissingColumnError(error)) {
        ({ data, error } = await buildQuery(_APP_BASE_COLS));
      }
      return _ok(data || [], error);
    },

    async getOne(id) {
      const { data, error } = await sb().from('applications').select('*').eq('id', id).single();
      return _ok(data, error);
    },

    // Internal: fire a status/payment notification email via the send-email
    // edge function. Failures are logged but never block the underlying DB
    // update — the admin will see the new state immediately and can use the
    // "Resend" button if email delivery failed.
    async _sendNotification(appRowOrId, type, extra) {
      try {
        // Resolve to app_id (the public ref) if caller passed the row's UUID.
        let appId = null;
        if (appRowOrId && typeof appRowOrId === 'object') {
          appId = appRowOrId.app_id;
        } else {
          const { data } = await sb().from('applications').select('app_id').eq('id', appRowOrId).maybeSingle();
          appId = data?.app_id || null;
        }
        if (!appId) return { ok: false, error: 'No app_id resolvable for notification' };
        return await callEdgeFunction('send-email', { app_id: appId, type, ...(extra || {}) });
      } catch (err) {
        return { ok: false, error: err?.message || String(err) };
      }
    },

    // STATUS_EMAIL_TYPES: which statuses trigger an automated tenant email.
    // Keep this in sync with supported types in supabase/functions/send-email/index.ts.
    _STATUS_EMAIL_TYPES: {
      under_review: 'under_review',
      additional_info_required: 'additional_info_required',
      approved: 'approved',
      denied: 'denied',
      waitlisted: 'waitlisted',
    },

    async updateStatus(id, status, adminNotes, options) {
      const opts = options || {};
      const now = new Date().toISOString();
      const basePatch = { status, updated_at: now };
      if (adminNotes !== undefined) basePatch.admin_notes = adminNotes;
      const extPatch = { ...basePatch };
      if (opts.additional_info_note !== undefined) extPatch.additional_info_note = opts.additional_info_note;
      let { data, error } = await sb().from('applications').update(extPatch).eq('id', id).select('id,app_id,status,admin_notes,additional_info_note,updated_at').single();
      if (error && _isMissingColumnError(error)) {
        ({ data, error } = await sb().from('applications').update(basePatch).eq('id', id).select('id,app_id,status,admin_notes,updated_at').single());
      }
      const result = _ok(data, error);
      // Fire automated status email unless caller opts out.
      if (result.ok && opts.sendEmail !== false) {
        const type = Applications._STATUS_EMAIL_TYPES[status];
        if (type) {
          const emailMsg = opts.additional_info_note || adminNotes;
          const email = await Applications._sendNotification(data, type, emailMsg ? { message: emailMsg } : undefined);
          result.emailSent = !!email.ok;
          if (!email.ok) result.emailError = email.error;
        }
      }
      return result;
    },

    async updatePayment(id, paymentStatus, options) {
      const opts = options || {};
      const now = new Date().toISOString();
      const basePatch = { payment_status: paymentStatus, payment_date: paymentStatus === 'paid' ? now : null, updated_at: now };
      const canonicalState = (paymentStatus === 'paid' || paymentStatus === 'waived')
        ? 'Payment Confirmed'
        : (paymentStatus === 'unpaid' ? 'Payment Required' : 'Awaiting Payment');
      const legacyState = (paymentStatus === 'paid' || paymentStatus === 'waived')
        ? 'Payment Successful'
        : 'Awaiting Payment';
      const extPatch = {
        ...basePatch,
        application_payment_state: canonicalState,
      };
      let { data, error } = await sb().from('applications').update(extPatch).eq('id', id).select('id,app_id,payment_status,payment_date').single();
      if (error && (String(error.code || '') === '23514' || /check constraint/i.test(String(error.message || '')))) {
        ({ data, error } = await sb().from('applications').update({ ...basePatch, application_payment_state: legacyState }).eq('id', id).select('id,app_id,payment_status,payment_date').single());
      }
      if (error && _isMissingColumnError(error)) {
        ({ data, error } = await sb().from('applications').update(basePatch).eq('id', id).select('id,app_id,payment_status,payment_date').single());
      }
      const result = _ok(data, error);
      if (result.ok && paymentStatus === 'paid' && opts.sendEmail !== false) {
        const email = await Applications._sendNotification(data, 'payment_confirmed');
        result.emailSent = !!email.ok;
        if (!email.ok) result.emailError = email.error;
      }
      return result;
    },

    async updatePaymentWithDetails(id, paymentStatus, amount, method, notes, options) {
      const opts = options || {};
      const now = new Date().toISOString();
      const basePatch = {
        payment_status: paymentStatus,
        payment_date: paymentStatus === 'paid' ? now : null,
        updated_at: now,
      };
      if (amount != null) {
        basePatch.payment_amount_recorded = amount;
        basePatch.payment_amount_collected = amount;
      }
      if (method) {
        basePatch.payment_method_recorded = method;
        basePatch.payment_method_confirmed = method;
      }
      if (notes) basePatch.payment_notes = notes;
      if (paymentStatus === 'paid') basePatch.payment_confirmed_at = now;
      const canonicalState = (paymentStatus === 'paid' || paymentStatus === 'waived') ? 'Payment Confirmed' : 'Payment Required';
      const legacyState = (paymentStatus === 'paid' || paymentStatus === 'waived') ? 'Payment Successful' : 'Awaiting Payment';
      const extPatch = {
        ...basePatch,
        application_payment_state: canonicalState,
        payment_assistance_required: false,
      };
      let { data, error } = await sb().from('applications')
        .update(extPatch).eq('id', id)
        .select('id,app_id,payment_status,payment_date,payment_confirmed_at,payment_amount_recorded,payment_amount_collected,payment_method_recorded,payment_method_confirmed,payment_notes').single();
      if (error && (String(error.code || '') === '23514' || /check constraint/i.test(String(error.message || '')))) {
        ({ data, error } = await sb().from('applications')
          .update({ ...basePatch, application_payment_state: legacyState, payment_assistance_required: false }).eq('id', id)
          .select('id,app_id,payment_status,payment_date,payment_confirmed_at,payment_amount_recorded,payment_amount_collected,payment_method_recorded,payment_method_confirmed,payment_notes').single());
      }
      if (error && _isMissingColumnError(error)) {
        ({ data, error } = await sb().from('applications')
          .update(basePatch).eq('id', id)
          .select('id,app_id,payment_status,payment_date,payment_confirmed_at,payment_amount_recorded,payment_amount_collected,payment_method_recorded,payment_method_confirmed,payment_notes').single());
      }
      const result = _ok(data, error);
      if (result.ok && paymentStatus === 'paid' && opts.sendEmail !== false) {
        const email = await Applications._sendNotification(data, 'payment_confirmed', {
          amount_collected: amount,
          payment_method:  method,
        });
        result.emailSent = !!email.ok;
        if (!email.ok) result.emailError = email.error;
      }
      return result;
    },

    async getLandlordApplications(landlordId) {
      const run = (cols) => sb().from('applications').select(cols).eq('landlord_id', landlordId).order('created_at', { ascending: false });
      let { data, error } = await run(_LANDLORD_APP_EXTENDED_COLS);
      if (error && _isMissingColumnError(error)) {
        ({ data, error } = await run(_LANDLORD_APP_BASE_COLS));
      }
      return _ok(data || [], error);
    },

    async getLandlordApplicationsByProperty(propertyIds) {
      if (!propertyIds || !propertyIds.length) return _ok([], null);
      const run = (cols) => sb().from('applications').select(cols).in('property_id', propertyIds).order('created_at', { ascending: false });
      let { data, error } = await run(_LANDLORD_APP_EXTENDED_COLS);
      if (error && _isMissingColumnError(error)) {
        ({ data, error } = await run(_LANDLORD_APP_BASE_COLS));
      }
      return _ok(data || [], error);
    },

    // Safe applicant rows (strictly excludes ssn_encrypted and ssn_hash).
    async getApplicants(appId) {
      if (!appId) return _ok([], null);
      const run = (cols) => sb().from('application_applicants').select(cols).eq('app_id', appId).order('applicant_index', { ascending: true });
      let { data, error } = await run(_APPLICANT_EXTENDED_COLS);
      if (error && _isMissingColumnError(error)) {
        ({ data, error } = await run(_APPLICANT_BASE_COLS));
      }
      return _ok(data || [], error);
    },

    // Updates an applicant's role and recalculates separated household income & itemized fee totals.
    async updateApplicantRole(applicationId, applicantId, newType, options = {}) {
      const normalizedType = HouseholdRules.normalizeApplicantType(newType, false);
      if (!applicantId || !applicationId || normalizedType === 'primary') {
        return { ok: false, data: null, error: 'Valid non-primary applicant and target role required.' };
      }

      try {
        const { data: rpcData, error: rpcErr } = await sb().rpc('admin_update_applicant_role', {
          p_application_id: applicationId,
          p_applicant_id: applicantId,
          p_new_type: normalizedType,
          p_actor: options.actor || 'admin',
        });
        if (!rpcErr && rpcData && rpcData.success !== false) {
          return _ok(rpcData, null);
        }
        if (rpcErr && !_isMissingColumnError(rpcErr)) {
          return _ok(null, rpcErr);
        }
      } catch (err) {
        if (!_isMissingColumnError(err)) {
          return { ok: false, data: null, error: err?.message || String(err) };
        }
      }

      const now = new Date().toISOString();
      const roleLabel = HouseholdRules.getRoleDisplayLabel(normalizedType, 'en');
      const isOccupant = HouseholdRules.isOccupyingRole(normalizedType);
      const patchFull = { applicant_type: normalizedType, role: roleLabel, is_occupant: isOccupant, updated_at: now };
      let { error: upErr } = await sb().from('application_applicants').update(patchFull).eq('id', applicantId);
      if (upErr && _isMissingColumnError(upErr)) {
        const patchBase = { applicant_type: normalizedType, role: roleLabel, updated_at: now };
        ({ error: upErr } = await sb().from('application_applicants').update(patchBase).eq('id', applicantId));
      }
      if (upErr) return _ok(null, upErr);

      const { data: appRow } = await sb().from('applications')
        .select('id,app_id,credit_applied_id,monthly_rent,lease_state_code').eq('id', applicationId).maybeSingle();
      if (appRow && appRow.app_id) {
        const membersRes = await Applications.getApplicants(appRow.app_id);
        const members = membersRes.ok ? (membersRes.data || []) : [];
        const fin = HouseholdRules.calculateHouseholdFinancials(members, appRow.monthly_rent);
        const feeSummary = HouseholdRules.calculateHouseholdApplicationFee(members, {
          creditApplied: !!appRow.credit_applied_id,
          stateCode: appRow.lease_state_code,
        });
        const extAppPatch = {
          co_applicant_count: feeSummary.additionalCount,
          has_co_applicant: feeSummary.additionalCount > 0,
          application_fee: feeSummary.totalFee,
          combined_monthly_income: fin.householdMonthlyIncome,
          household_monthly_income: fin.householdMonthlyIncome,
          guarantor_monthly_income: fin.guarantorMonthlyIncome,
          co_signer_monthly_income: fin.coSignerMonthlyIncome,
          total_financial_support: fin.totalFinancialSupport,
          occupying_adult_count: fin.occupyingAdultCount,
          guarantor_count: fin.guarantorCount,
          co_signer_count: fin.coSignerCount,
          fee_breakdown: feeSummary.feeBreakdown,
          updated_at: now,
        };
        const { error: appUpErr } = await sb().from('applications').update(extAppPatch).eq('id', applicationId);
        if (appUpErr && _isMissingColumnError(appUpErr)) {
          await sb().from('applications').update({
            co_applicant_count: feeSummary.additionalCount,
            has_co_applicant: feeSummary.additionalCount > 0,
            application_fee: feeSummary.totalFee,
            combined_monthly_income: fin.householdMonthlyIncome,
            updated_at: now,
          }).eq('id', applicationId);
        }
        return _ok({ success: true, fee_summary: feeSummary, financials: fin }, null);
      }
      return _ok({ success: true }, null);
    },

    async revealApplicantSsn(applicantId, reason) {
      return callEdgeFunction('reveal-applicant-ssn', {
        applicant_id: applicantId,
        reason: reason,
      });
    },

    async markContacted(id, appId, actorEmail) {
      const now = new Date().toISOString();
      const { data, error } = await sb()
        .from('applications')
        .update({
          last_contacted_at: now,
          last_contacted_by: actorEmail || 'admin',
          updated_at: now,
        })
        .eq('id', id)
        .select('id,app_id,last_contacted_at,last_contacted_by')
        .single();
      if (!error && data) {
        try {
          await sb().from('admin_actions').insert({
            action: 'mark_contacted',
            target_type: 'application',
            target_id: data.app_id || appId || String(id),
            metadata: { app_id: data.app_id || appId, actor: actorEmail || 'admin' },
          });
        } catch (_) {}
      }
      return _ok(data, error);
    },

    async sendCoApplicantConsent(applicationId, applicantId) {
      return callEdgeFunction('send-co-applicant-consent', {
        application_id: applicationId,
        ...(applicantId ? { applicant_id: applicantId } : {}),
      });
    },

    async resendSigningLink(payload) {
      return callEdgeFunction('resend-signing-link', payload);
    },

    async getDocuments(appId) {
      if (!appId) return _ok([], null);
      const { data, error } = await sb()
        .from('application_documents')
        .select(
          'id,app_id,application_id,applicant_id,bucket,storage_path,original_file_name,' +
          'mime_type,doc_type,status,review_status,reviewed_by,reviewed_at,review_notes,' +
          'file_size_bytes,uploaded_by_email,created_at,updated_at'
        )
        .eq('app_id', appId)
        .order('created_at', { ascending: false });
      return _ok(data || [], error);
    },

    async updateDocumentReview(docId, reviewStatus, notes, reviewerEmail) {
      const now = new Date().toISOString();
      const { data, error } = await sb()
        .from('application_documents')
        .update({
          review_status: reviewStatus,
          review_notes: notes || null,
          reviewed_by: reviewerEmail || null,
          reviewed_at: now,
          updated_at: now,
        })
        .eq('id', docId)
        .select('id,review_status,review_notes,reviewed_by,reviewed_at')
        .single();
      return _ok(data, error);
    },

    async getCreditsForEmail(email) {
      if (!email || !String(email).trim()) return _ok([], null);
      const { data, error } = await sb()
        .from('application_credits')
        .select('id,email,original_app_id,total_credits,remaining_credits,issued_at,expires_at,status,used_app_ids,notes')
        .ilike('email', String(email).trim())
        .order('issued_at', { ascending: false });
      return _ok(data || [], error);
    },

    async saveNotes(id, adminNotes) {
      const { data, error } = await sb().from('applications').update({ admin_notes: adminNotes, updated_at: new Date().toISOString() }).eq('id', id).select('id,admin_notes').single();
      return _ok(data, error);
    },

    async updateMoveIn(id, moveInStatus, moveInDateActual, moveInNotes) {
      const patch = { move_in_status: moveInStatus, updated_at: new Date().toISOString() };
      if (moveInDateActual) patch.move_in_date_actual = moveInDateActual;
      if (moveInNotes !== undefined) patch.move_in_notes = moveInNotes;
      const { data, error } = await sb().from('applications').update(patch).eq('id', id).select('id,move_in_status,move_in_date_actual,move_in_notes').single();
      return _ok(data, error);
    },

    async sendMessage(appId, message, sender = 'admin', senderName = 'Choice Properties') {
      return callEdgeFunction('send-message', {
        app_id: appId,
        message,
        sender,
        sender_name: senderName,
      });
    },

    async manageReservation(action, payload) {
      return callEdgeFunction('manage-reservation', {
        action,
        ...(payload || {}),
      });
    },

    async getCounts() {
      const { data, error } = await sb().from('applications').select('status,lease_status,move_in_status,payment_status,created_at');
      if (error) return _ok(null, error);
      const now = new Date();
      const som = new Date(now.getFullYear(), now.getMonth(), 1).toISOString();
      const rows = data || [];
      return _ok({
        total:                    rows.length,
        pending:                  rows.filter(r => r.status === 'pending').length,
        under_review:             rows.filter(r => r.status === 'under_review').length,
        additional_info_required: rows.filter(r => r.status === 'additional_info_required').length,
        approved:                 rows.filter(r => r.status === 'approved').length,
        denied:                   rows.filter(r => r.status === 'denied').length,
        waitlisted:               rows.filter(r => r.status === 'waitlisted').length,
        this_month:               rows.filter(r => r.created_at >= som).length,
        lease_pending:            rows.filter(r => !r.lease_status || r.lease_status === 'none').length,
        lease_sent:               rows.filter(r => r.lease_status === 'sent').length,
        lease_signed:             rows.filter(r => r.lease_status === 'signed').length,
        movein_pending:           rows.filter(r => r.move_in_status === 'pending').length,
        movein_confirmed:         rows.filter(r => r.move_in_status === 'confirmed').length,
        unpaid_approved:          rows.filter(r => r.payment_status === 'unpaid' && r.status === 'approved').length,
        unpaid_submitted:         rows.filter(r => r.payment_status === 'unpaid' && r.status !== 'withdrawn' && r.status !== 'archived').length,
      }, null);
    },
  };
  
window.CP_esc = esc;
// IMPORTANT: merge — do not replace.
// cp-ui.js (loaded as a classic defer script before this module) installs
// window.CP.UI with the public-page helpers (esc, propertyUrl, fmtDate,
// safeAvatar, showToast, setupScrollTop, badge, …). Replacing window.CP
// here would wipe those out, leaving `CP.UI.esc` undefined on
// /property.html and crashing renderProperty the moment it tries to
// HTML-escape the address — which is exactly the "Some details could not
// be displayed. Please refresh." regression we just chased.
//
// So:
//   1. Merge top-level CP entries (services, helpers) onto whatever
//      cp-ui.js already put there.
//   2. Merge cp-api.js's UI methods (lqipUrl, statusBadge, paymentBadge,
//      cpConfirm, fmt, …) into the existing CP.UI object so the public
//      helpers (esc, propertyUrl, …) stay alive.
// ── Locations namespace ───────────────────────────────────────────────────────
// Wraps the get_locations, get_location_notifications, and
// dismiss_location_notification RPCs for the hub page and admin dashboard.
const Locations = {
  async getAll() {
    const { data, error } = await Net.retry(() => sb().rpc('get_locations'));
    return _ok(data || [], error);
  },
  async getNotifications() {
    const { data, error } = await sb().rpc('get_location_notifications');
    return _ok(data || [], error);
  },
  async dismiss(city, state) {
    const { data, error } = await sb().rpc('dismiss_location_notification', {
      p_city: city, p_state: state,
    });
    return _ok(data, error);
  },
};

const Tours = {
  async call(action, payload) {
    return callEdgeFunction('manage-tours', { action, ...(payload || {}) });
  },
  list(filters) { return this.call('list', filters); },
  get(tourId) { return this.call('get', { tour_id: tourId }); },
  getForApp(appId) { return this.call('get_for_app', { app_id: appId }); },
  createDirect(payload) { return this.call('create_direct', payload); },
  createInvite(payload) { return this.call('create_invite', payload); },
  confirm(payload) { return this.call('confirm', payload); },
  reschedule(payload) { return this.call('reschedule', payload); },
  resendInvite(payload) { return this.call('resend_invite', payload); },
  sendReminder(tourId) { return this.call('send_reminder', { tour_id: tourId }); },
  cancel(payload) { return this.call('cancel', payload); },
  complete(payload) { return this.call('complete', payload); },
  verifyAttendee(payload) { return this.call('verify_attendee', payload); },
  logSms(payload) { return this.call('log_sms', payload); },
  downloadIcs(tourId) { return this.call('download_ics', { tour_id: tourId }); },
};

const deleteCascade = (id) => Properties.deleteCascade(id);
const deleteCascadeBulk = (ids) => Properties.deleteCascadeBulk(ids);

window.CP = Object.assign(window.CP || {}, {
  Applications, HouseholdRules, sb, Auth, Properties, SavedProperties, Inquiries, Landlords, EmailLogs,
  Locations, Tours, Net,
  buildApplyURL, incrementCounter,
  getSession, getLandlordProfile, requireAuth,
  signIn, signUp, signOut, resetPassword, updateNav,
  deleteCascade,
  deleteCascadeBulk,
});
window.CP.Properties = Properties;
window.CP.HouseholdRules = HouseholdRules;
window.CP.Net = Net;
window.CP.deleteCascade = deleteCascade;
window.CP.deleteCascadeBulk = deleteCascadeBulk;
window.CP.UI = Object.assign(window.CP.UI || {}, UI);

// -- ES Module exports -------------------------------------
// Landlord pages and property.html import these by name.
// Each export delegates to the function defined above - no
// duplicated logic, no separate window.* assignments needed.
// Dynamic Proxy for exported supabase object
// Prevents null reference errors if module evaluates before config.js/supabase.min.js defer scripts
const supabaseProxy = new Proxy({}, {
  get(_target, prop) {
    const client = sb();
    const val = client[prop];
    if (typeof val === 'function') {
      return val.bind(client);
    }
    return val;
  },
  set(_target, prop, value) {
    const client = sb();
    client[prop] = value;
    return true;
  }
});

export { supabaseProxy as supabase, sb };
export { Properties, HouseholdRules, Net, Locations, deleteCascade, deleteCascadeBulk, SavedProperties, buildApplyURL, incrementCounter, getSession, getLandlordProfile, requireAuth, signIn, signUp, signOut, resetPassword, updateNav };
