// ============================================================
// property.js — page-specific logic for /property.html
// Extracted from inline <script type="module"> in property.html
// as part of issue #16 (separate concerns + de-duplicate helpers).
// Loaded as: <script type="module" src="/js/property.js?v=...">.
// ============================================================
import { supabase, Properties, buildApplyURL, incrementCounter, getSession, SavedProperties } from '/js/cp-api.js?v=20261215_share_fix';
import { updateNav as _updateNav } from '/js/cp-api.js?v=20261215_share_fix';

// Shared helpers — defined globally by /js/cp-ui.js (loaded before this module).
//   - esc:            HTML-escape, null-safe (CP.UI.esc)
//   - showToast:      legacy public-page toast, uses #toastContainer
//   - setupScrollTop: scroll-to-top button wiring (not used on this page,
//                     but available if needed)
const esc = (s) => (window.CP?.UI?.esc ? window.CP.UI.esc(s) : String(s ?? '').replace(/&/g,'&amp;').replace(/</g,'&lt;').replace(/>/g,'&gt;').replace(/"/g,'&quot;').replace(/'/g,'&#39;'));
const showToast = (msg, type = 'info') => {
  if (typeof window.showToast === 'function') {
    window.showToast(msg, type);
  } else if (window.CP?.UI?.showToast) {
    window.CP.UI.showToast(msg, type);
  } else {
    console.log('[Toast]', type, msg);
  }
};

// Extended nav init — wires both navAuthLink and drawerAuthLink, populates contacts
async function updateNav() {
  try {
    await _updateNav();
  } catch (e) {
    console.warn('[property] updateNav non-fatal error:', e);
  }
  // Wire drawerAuthLink to match navAuthLink after _updateNav resolves
  const navLink    = document.getElementById('navAuthLink');
  const drawerLink = document.getElementById('drawerAuthLink');
  if (navLink && drawerLink) {
    drawerLink.href = navLink.href;
    drawerLink.textContent = navLink.textContent;
  }
  // Populate CONFIG-driven contacts (never expose raw phone digits or email text publicly)
  if (window.CONFIG) {
    const digits = (CONFIG.COMPANY_PHONE || '').replace(/\D/g, '').replace(/^1(?=\d{10}$)/, '');
    const smsHref = digits ? `sms:+1${digits}` : '/chat.html';
    const df = document.getElementById('drawerFooterEmail');
    if (df) { df.href = smsHref; df.textContent = 'Text Us Now'; }
    document.querySelectorAll('[data-cfg-email]').forEach(el => {
      el.href = '/chat.html';
      if (/[@\d]/.test(el.textContent || '') || !el.textContent.trim()) el.textContent = 'Reach Out to Us';
    });
    document.querySelectorAll('[data-cfg-phone]').forEach(el => {
      el.href = smsHref;
      if (/\d{3}/.test(el.textContent || '') || !el.textContent.trim()) {
        el.innerHTML = el.querySelector('i') ? '<i class="fas fa-comment-sms" aria-hidden="true"></i> Text Us Now' : 'Text Us Now';
      }
    });
  }
}

updateNav();

const params    = new URLSearchParams(window.location.search);
const isPreview = params.get('preview') === 'true';
const isEmbedded = params.get('embedded') === 'true';
const urlShareToken = (params.get('share') || new URLSearchParams(window.location.hash.slice(1)).get('share') || '').trim().replace(/\/+$/, '');
let _propertyMap = null;
let _propertyTileLayer = null;
let _propertyMarker = null;
let _propertyMapData = null;
let _mapThemeObserver = null;
let _nearbyMarkerLayer = null;
let _nearbyLegendControl = null;
let _locationSnapshot = null;
let _propertyLatLng = null;

function isDarkTheme() {
  const t = document.documentElement.getAttribute('data-theme');
  if (t === 'dark') return true;
  if (t === 'light') return false;
  return !!(window.matchMedia && window.matchMedia('(prefers-color-scheme: dark)').matches);
}

function updateSaveBtnUI(btn, isSaved) {
  if (!btn) return;
  btn.classList.toggle('saved', !!isSaved);
  if (isSaved) {
    btn.innerHTML = '<i class="fas fa-heart"></i><span> Saved</span>';
  } else {
    btn.innerHTML = '<i class="far fa-heart"></i><span> Save</span>';
  }
}
if (isEmbedded) {
  document.body.setAttribute('data-embedded', 'true');
}

// Resolve the property id from either:
//   1) the legacy ?id=PROP-XXXXXXXX query string, or
//   2) the trailing token of the canonical slug URL — either:
//      - old format: prop-xxxxxxxx  (short alphanumeric)
//      - new format: full UUID      (xxxxxxxx-xxxx-xxxx-xxxx-xxxxxxxxxxxx)
//      e.g. `/rent/<state>/<city>/<beds>-<type>-<uuid>/`
//      (rendered by functions/rent/[state]/[city]/[slug].js).
// Matching the same regex the edge function uses keeps the two
// in lock-step. Without this fallback, every click on a card on
// the live site shows "Property not found." and redirects to
// /listings.html because the canonical URL has no ?id=.
function resolvePropertyId() {
  const fromQuery = (params.get('id') || '').trim();
  if (fromQuery) return fromQuery.toLowerCase();
  const m = window.location.pathname.match(/(prop-[a-z0-9]{8}|[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})\/?$/i);
  return m ? m[1].toLowerCase() : '';
}
const propertyId = resolvePropertyId();
const shareToken = urlShareToken || (propertyId ? (function(){ try { return sessionStorage.getItem('cp_share_token_for_' + propertyId.toLowerCase()) || ''; } catch(_){ return ''; } })() : '');
if (shareToken && propertyId) {
  try { sessionStorage.setItem('cp_share_token_for_' + propertyId.toLowerCase(), shareToken); } catch (_) {}
}

if (!propertyId && !isPreview) {
  // Gracefully degrade instead of hard redirecting
  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', () => renderUnavailable('not_found'));
  } else {
    renderUnavailable('not_found');
  }
}

let currentProperty  = null;
let photoIndex       = 0;
let allPhotos        = [];
let _isAdminViewer   = false;
function loadSavedPropertyIds() {
  try {
    const parsed = JSON.parse(window.localStorage.getItem('cp_saved') || '[]');
    return new Set(Array.isArray(parsed) ? parsed.filter(id => typeof id === 'string') : []);
  } catch (e) {
    // Saved-state is optional. Corrupt or unavailable browser storage must not
    // stop the property module before it starts loading the listing itself.
    console.warn('[property] saved-state unavailable; continuing without it', e);
    return new Set();
  }
}
let savedIds = loadSavedPropertyIds();

if (isPreview) {
  // ── Preview mode — load from sessionStorage ──
  const raw = sessionStorage.getItem('cp_listing_preview');
  if (!raw) { window.location.href = '/index.html'; } else {
    const previewProp = JSON.parse(raw);
    // Inject preview banner
    const banner = document.createElement('div');
    banner.id = 'previewBanner';
    banner.style.cssText = 'position:fixed;top:0;left:0;right:0;z-index:9999;background:#f59e0b;color:#0a1628;padding:10px 20px;display:flex;align-items:center;justify-content:space-between;gap:12px;flex-wrap:wrap;box-shadow:0 2px 12px rgba(0,0,0,0.2);font-family:"Inter",sans-serif;font-size:14px;font-weight:600';
    banner.innerHTML = `
      <span><i class="fas fa-eye" style="margin-right:6px"></i>Preview Mode — This listing has not been published yet.</span>
      <button id="previewBannerBack" style="background:#0a1628;color:#f59e0b;border:none;border-radius:6px;padding:6px 14px;font-size:13px;font-weight:700;cursor:pointer">← Back to Editor</button>`;
    document.body.prepend(banner);
    banner.querySelector('#previewBannerBack').addEventListener('click', () => history.back());
    document.body.style.paddingTop = '48px';
    currentProperty = previewProp;
    renderProperty(previewProp);
    // Disable apply buttons in preview mode
    requestAnimationFrame(() => {
      ['applyBtn','mobApplyBtn'].forEach(id => {
        const el = document.getElementById(id);
        if (el) {
          el.href = '#';
          el.style.pointerEvents = 'none';
          el.style.opacity = '0.5';
          el.title = 'Apply button disabled in preview mode';
          el.addEventListener('click', e => e.preventDefault());
        }
      });
    });
  }
} else {
  loadProperty(propertyId);
}

let _propLoadTimer = setTimeout(() => {
  console.warn('[property] loadProperty timed out after 7s');
  renderUnavailable('not_found');
}, 7000);

async function loadProperty(id) {
  if (!id) {
    if (_propLoadTimer) { clearTimeout(_propLoadTimer); _propLoadTimer = null; }
    renderUnavailable('not_found');
    return;
  }
  const cleanId = String(id).trim().toLowerCase();


  // Phase 1 — DB lookup with deferred-ready client polling
  let prop = null;
  let client = null;
  for (let i = 0; i < 80; i++) {
    try {
      client = (window.CP && typeof window.CP.sb === 'function' ? window.CP.sb() : null) || supabase;
      if (client && typeof client.from === 'function') {
        const testFrom = client.from;
        if (typeof testFrom === 'function') break;
      }
    } catch (_) {}
    await new Promise(r => setTimeout(r, 50));
  }

  if (!client || typeof client.from !== 'function') {
    console.error('[property] Supabase client failed to initialize after retry');
    renderUnavailable('not_found');
    return;
  }

  try {
    // 1. If a client shareToken is present, attempt collection resolution first
    if (shareToken) {
      try {
        const res = await Properties.resolveShare(shareToken);
        const rows = res?.ok && Array.isArray(res.data?.properties) ? res.data.properties : null;
        if (rows) {
          window.__CP_SHARED_PROPERTIES__ = rows;
          window.__CP_ACTIVE_SHARE_TOKEN__ = shareToken;
          try {
            rows.forEach((item) => {
              if (item && item.id) {
                sessionStorage.setItem('cp_share_token_for_' + String(item.id).toLowerCase(), shareToken);
              }
            });
          } catch (_) {}
          prop = rows.find((item) => String(item.id).toLowerCase() === cleanId) || null;
        }
      } catch (stErr) {
        console.warn('[property] share token batch resolve failed, falling back to direct property lookup:', stErr);
      }
    }

    // 2. Direct property query using explicit client-safe projection
    const CLIENT_SAFE_PROPERTY_SELECT = [
      'id', 'status', 'title', 'description', 'address', 'unit_number', 'city', 'state', 'zip',
      'county', 'neighborhood', 'location_context', 'lat', 'lng', 'property_type', 'property_subtype',
      'year_built', 'floors', 'total_units', 'bedrooms', 'bathrooms', 'half_bathrooms', 'total_bathrooms',
      'square_footage', 'lot_size_sqft', 'garage_spaces', 'monthly_rent', 'security_deposit',
      'last_months_rent', 'application_fee', 'admin_fee', 'cleaning_fee', 'cleaning_fee_refundable',
      'key_deposit', 'move_in_special', 'hoa_fee', 'hoa_fee_frequency', 'parking', 'parking_fee',
      'ev_charging', 'amenities', 'appliances', 'utilities_included', 'utility_details',
      'structural_details', 'location_details', 'flooring', 'heating_type', 'cooling_type',
      'laundry_type', 'has_basement', 'has_central_air', 'floor_plans', 'minimum_income_multiplier',
      'minimum_credit_score', 'required_documents', 'default_rent_due_day', 'default_proration_method',
      'default_late_fee_flat', 'default_late_fee_daily', 'maintenance_profile', 'maintenance_facts_raw',
      'deposit_policy', 'move_in_special_config', 'screening_policy', 'lease_terms',
      'minimum_lease_months', 'lease_term_options', 'application_fee_display', 'benefit_summary',
      'description_mode', 'public_context', 'featured', 'created_at', 'updated_at',
    ].join(', ');

    if (!prop) {
      try {
        const { data, error } = await client
          .from('properties')
          .select(`${CLIENT_SAFE_PROPERTY_SELECT}, property_photos(id, url, file_id, display_order, is_hero, caption, room_label, media_type)`)
          .eq('id', cleanId)
          .single();
        if (!error && data) {
          prop = data;
        }
      } catch (_) {}
    }

    // 3. Unlisted / private_placement direct resolution via property-share Edge Function
    if (!prop) {
      try {
        const edgeRes = await Properties.resolveSharedProperty(cleanId, shareToken || '');
        const edgeData = edgeRes?.ok ? edgeRes.data : null;
        if (edgeData?.property) {
          prop = edgeData.property;
          if (Array.isArray(edgeData.collection) && edgeData.collection.length > 0) {
            window.__CP_SHARED_PROPERTIES__ = [prop, ...edgeData.collection];
          }
          if (shareToken) {
            window.__CP_ACTIVE_SHARE_TOKEN__ = shareToken;
            try {
              sessionStorage.setItem('cp_share_token_for_' + cleanId, shareToken);
              if (Array.isArray(edgeData.collection)) {
                edgeData.collection.forEach((item) => {
                  if (item && item.id) {
                    sessionStorage.setItem('cp_share_token_for_' + String(item.id).toLowerCase(), shareToken);
                  }
                });
              }
            } catch (_) {}
          }
        }
      } catch (edgeErr) {
        console.warn('[property] edge single property resolve failed:', edgeErr);
      }
    }

    // 4. Fallback RPC for active listings
    if (!prop) {
      try {
        const { data: rpcData, error: rpcErr } = await client.rpc('get_properties_by_ids', { p_ids: [cleanId] });
        if (!rpcErr && Array.isArray(rpcData) && rpcData.length > 0) {
          prop = rpcData[0];
          const photosRes = await client
            .from('property_photos')
            .select('id, url, file_id, display_order, is_hero, caption, room_label, media_type')
            .eq('property_id', cleanId)
            .order('display_order', { ascending: true });
          prop.property_photos = photosRes.data || [];
        }
      } catch (_) {}
    }

    if (!prop) {
      console.error('[property] lookup failed for id=', cleanId);
      renderUnavailable('not_found');
      return;
    }
  } catch (e) {
    console.error('[property] unexpected error resolving property id=', cleanId, e);
    renderUnavailable('not_found');
    return;
  }

  // Phase 3c: derive photo_urls / photo_file_ids from the property_photos join
  // (the legacy array columns were dropped; property_photos is now the source of truth)
  if (Array.isArray(prop.property_photos)) {
    const _sorted = prop.property_photos.slice().sort((a, b) => (a.display_order ?? 0) - (b.display_order ?? 0));
    prop._sorted_photos = _sorted;
    prop.photo_urls     = _sorted.map(p => p.url).filter(Boolean);
    prop.photo_file_ids = _sorted.map(p => p.file_id ?? null);
  } else {
    prop._sorted_photos = [];
    prop.photo_urls     = [];
    prop.photo_file_ids = [];
  }

  // Only wait for authentication when a listing is not public and not private_placement.
  // Active and private_placement listings are readable without an admin session.
  // Draft, archived, maintenance listings strictly require admin / landlord owner session.
  let viewerSession = null;
  const isPublicOrPrivate = (prop.status === 'active' || prop.status === 'private_placement');
  if (!isPublicOrPrivate) {
    try {
      viewerSession = await getSession();
      if (viewerSession?.user) {
        try {
          _isAdminViewer = !!(await (window.CP?.Auth?.isAdmin?.() ?? false));
        } catch (_) {
          _isAdminViewer = false;
        }
      }
    } catch (e) {
      console.warn('[property] session check failed; treating as anonymous', e);
      renderUnavailable(prop.status, prop.city);
      return;
    }

    if (!_isAdminViewer) {
      const viewerId = viewerSession?.user?.id || null;
      let ownerId = prop.landlords?.user_id || null;
      if (!ownerId && viewerId) {
        try {
          const { data: ownerRow } = await client
            .from('properties')
            .select('landlords(user_id)')
            .eq('id', cleanId)
            .maybeSingle();
          ownerId = ownerRow?.landlords?.user_id || null;
        } catch (_) {}
      }
      const isOwner = viewerId && ownerId && viewerId === ownerId;
      if (!isOwner) {
        renderUnavailable(prop.status, prop.city);
        return;
      }
    }
  }

  if (_propLoadTimer) {
    clearTimeout(_propLoadTimer);
    _propLoadTimer = null;
  }
  currentProperty = prop;


  // Render as soon as the public property row is available. Session refreshes
  // and ancillary analytics are deliberately kept off the critical path.
  // If anything in renderProperty throws, the row
  // really does exist, so DO NOT show "Property not found." and DO NOT
  // redirect away — that destroys the user's session for what is
  // almost certainly a UI bug. Surface the real error to the console
  // and the error reporter so we can fix it.
  try {
    renderProperty(prop);
    if (_isAdminViewer) initAdminPropertyPanel(prop);
  } catch (e) {
    console.error('[property] renderProperty crashed:', e);
    if (typeof window.cpReportError === 'function') {
      try { window.cpReportError(e); } catch (_) { /* swallow */ }
    }
    showToast('Some details could not be displayed. Please refresh.', 'error');
  }

  // Admin tools are optional on an active public listing; discover admin
  // privileges in the background so auth latency cannot hold up the page.
  if ((prop.status === 'active' || prop.status === 'private_placement') && !_isAdminViewer) {
    getSession()
      .then(session => session?.user ? (window.CP?.Auth?.isAdmin?.() ?? false) : false)
      .then(isAdmin => {
        if (isAdmin) {
          _isAdminViewer = true;
          initAdminPropertyPanel(prop);
        }
      })
      .catch(e => console.warn('[property] admin status check failed (non-fatal)', e));
  }

  // View counting is best-effort and must never delay visible property details.
  incrementCounter('properties', id, 'views_count')
    .catch(e => console.warn('[property] increment_counter failed (non-fatal)', e));

  // Refresh save state from Supabase for authenticated users (non-blocking).
  // Wrapped so a thrown TypeError (e.g. SavedProperties undefined in a
  // partial-import edge case) cannot bubble up and trigger a redirect.
  try {
    SavedProperties.getIds().then(ids => {
      savedIds = ids;
      const saveBtn = document.getElementById('savePropBtn');
      if (saveBtn) {
        updateSaveBtnUI(saveBtn, savedIds.has(prop.id));
      }
    }).catch(err => console.warn('[property] saved-state load failed', err));
  } catch (e) {
    console.warn('[property] saved-state init failed', e);
  }
}

function renderUnavailable(status, cityFromProp = null) {
  document.title = 'Listing Unavailable — Choice Properties';
  const gallery = document.getElementById('gallery');
  if (gallery) gallery.style.display = 'none';
  
  let msg = 'This listing has been paused or removed by the landlord.';
  if (status === 'rented') msg = 'This property has already been rented.';
  else if (status === 'not_found') msg = 'We could not find the property you are looking for. It may have been removed or the link is incorrect.';

  // Try to extract city from URL or use the property city if available
  const pathParts = window.location.pathname.split('/').filter(Boolean);
  let citySuggestion = cityFromProp || '';
  let searchUrl = '/listings.html';
  let searchLabel = 'Browse Available Listings';

  if (!citySuggestion && pathParts.length >= 3 && pathParts[0] === 'rent') {
    const rawCity = pathParts[2];
    citySuggestion = rawCity.split('-').map(w => w.charAt(0).toUpperCase() + w.slice(1)).join(' ');
  }
  if (citySuggestion) {
    searchUrl = `/listings.html?q=${encodeURIComponent(citySuggestion)}`;
    searchLabel = `View similar rentals in ${citySuggestion}`;
  }
  const _uShare = shareToken || window.__CP_ACTIVE_SHARE_TOKEN__ || '';
  if (_uShare) {
    searchUrl = `/listings.html#share=${encodeURIComponent(_uShare)}`;
    searchLabel = 'Back to Curated Selection';
  } else if (params.get('from_status') === 'private_placement') {
    searchUrl = '/listings.html';
    searchLabel = 'Browse Available Listings';
  }

  const detailEl = document.querySelector('.property-detail') || document.querySelector('.prop-split-content');
  if (detailEl) {
    detailEl.innerHTML = `
      <div class="container" style="padding:80px 16px;text-align:center;max-width:540px;margin:0 auto">
        <div style="font-size:48px;margin-bottom:16px;color:var(--m-brand)"><i class="fas fa-house-circle-exclamation"></i></div>
        <h1 style="font-size:1.5rem;font-weight:700;color:var(--m-ink);margin-bottom:12px">
          This listing is not currently available.
        </h1>
        <p style="color:var(--m-muted);font-size:15px;margin-bottom:32px">
          ${msg}
        </p>
        <div style="display:flex;flex-direction:column;gap:12px;align-items:center">
          <a href="${searchUrl}" class="btn btn-primary" style="display:inline-block;width:100%;max-width:300px">
            ${searchLabel}
          </a>
          <button id="retryBtn" class="btn btn-outline" style="display:inline-block;width:100%;max-width:300px;cursor:pointer">
            <i class="fas fa-redo" style="margin-right:6px"></i>Retry Loading
          </button>
        </div>
      </div>`;
    
    // Explicitly bind retry button to avoid module scope issues with inline onclick
    const retryBtn = document.getElementById('retryBtn');
    if (retryBtn) {
      retryBtn.addEventListener('click', () => {
        window.location.reload();
      });
    }
  }
}

/* ── Amenity icon helpers ── */
// Convert database slugs (underscored or space-separated) to clean human-readable labels.
// Specific overrides win; everything else gets Title Cased from the slug.
const AMENITY_LABELS = {
  // HVAC / utilities
  central_air: 'Central A/C', central_heat: 'Central Heat', forced_air: 'Forced Air',
  heat_pump: 'Heat Pump', radiant_heat: 'Radiant Heat', window_ac: 'Window A/C',
  // Laundry
  washer_dryer: 'Washer/Dryer', washer_dryer_hookup: 'W/D Hookup',
  in_unit_laundry: 'In-Unit Laundry', laundry_in_building: 'Laundry In Building',
  // Outdoor
  private_yard: 'Private Yard', fenced_yard: 'Fenced Yard', community_outdoor_space: 'Community Outdoor Space',
  patio: 'Patio', deck: 'Deck', balcony: 'Balcony',
  // Location features
  cul_de_sac: 'Cul-de-Sac', lake: 'Lake Access', park: 'Near Park',
  shopping: 'Near Shopping', farm: 'Farm Setting', ranch: 'Ranch', single_story: 'Single Story',
  // Kitchen
  granite_kitchen: 'Granite Kitchen', modern_kitchen: 'Modern Kitchen',
  granite_countertops: 'Granite Countertops', stainless_appliances: 'Stainless Appliances',
  // Community amenities
  community_security_features: 'Gated / Security', community_pool: 'Community Pool',
  fitness_center: 'Fitness Center', clubhouse: 'Clubhouse', dog_park: 'Dog Park',
  // Garage / parking
  attached_garage: 'Attached Garage', detached_garage: 'Detached Garage',
  carport: 'Carport', driveway: 'Driveway',
  // Misc
  private_entrance: 'Private Entrance', double_vanity: 'Double Vanity',
  ceramic_tile: 'Ceramic Tile', hardwood_floors: 'Hardwood Floors',
  vaulted_ceilings: 'Vaulted Ceilings', walk_in_closet: 'Walk-in Closet',
  smart_home: 'Smart Home', ev_charging: 'EV Charging',
};
function amenityLabel(raw) {
  if (!raw) return '';
  const key = raw.toLowerCase().replace(/[\s-]+/g, '_');
  if (AMENITY_LABELS[key]) return AMENITY_LABELS[key];
  // Title-case: replace underscores/hyphens with spaces, capitalise each word
  return raw.replace(/[_-]/g, ' ').replace(/\b\w/g, c => c.toUpperCase());
}

function amenityIcon(text) {
  const t = text.toLowerCase();
  if (/wi.?fi|internet|wireless/.test(t))              return 'fa-wifi';
  if (/gym|fitness|workout/.test(t))                   return 'fa-dumbbell';
  if (/pool|swimming/.test(t))                         return 'fa-water-ladder';
  if (/air.?cond|a\/c|cooling|central air/.test(t))   return 'fa-snowflake';
  if (/\bheat\b|furnace|radiant/.test(t))              return 'fa-fire';
  if (/laundry|washer|dryer/.test(t))                  return 'fa-shirt';
  if (/dishwasher/.test(t))                            return 'fa-sink';
  if (/parking|garage|driveway/.test(t))               return 'fa-car-side';
  if (/pet|dog|cat/.test(t))                           return 'fa-paw';
  if (/balcony|patio|deck|terrace/.test(t))            return 'fa-umbrella-beach';
  if (/storage|closet/.test(t))                        return 'fa-box';
  if (/elevator|lift/.test(t))                         return 'fa-elevator';
  if (/security|camera|doorbell|alarm/.test(t))        return 'fa-shield-halved';
  if (/hardwood|flooring/.test(t))                     return 'fa-layer-group';
  if (/microwave|oven|stove|range/.test(t))            return 'fa-utensils';
  if (/refrigerator|fridge/.test(t))                   return 'fa-temperature-low';
  if (/smoke|carbon monoxide/.test(t))                 return 'fa-triangle-exclamation';
  if (/cable|tv|television/.test(t))                   return 'fa-tv';
  if (/furnish|furniture/.test(t))                     return 'fa-couch';
  if (/yard|garden|lawn|outdoor/.test(t))              return 'fa-seedling';
  if (/wheel|accessible|handicap/.test(t))             return 'fa-wheelchair';
  if (/concierge|doorman/.test(t))                     return 'fa-user-tie';
  if (/solar|green|eco/.test(t))                       return 'fa-leaf';
  if (/rooftop|roof/.test(t))                          return 'fa-building';
  return 'fa-circle-check';
}
function amenityIconColor(text) {
  const t = text.toLowerCase();
  if (/wi.?fi|internet|wireless|cable|tv/.test(t))     return 'icon-sky';
  if (/pool|swimming|balcony|patio|deck|yard/.test(t)) return 'icon-teal';
  if (/gym|fitness|workout/.test(t))                   return 'icon-purple';
  if (/pet|dog|cat/.test(t))                           return 'icon-rose';
  if (/solar|green|eco|yard|garden|lawn/.test(t))      return 'icon-green';
  if (/smoke|carbon|alarm|security/.test(t))           return 'icon-amber';
  return '';
}

function renderProperty(p) {
  if (_propLoadTimer) {
    clearTimeout(_propLoadTimer);
    _propLoadTimer = null;
  }
  document.getElementById('gallery')?.classList.remove('skeleton-loading');
  document.title = `${p.title} — Choice Properties`;


  // Build apply URL early — used by both the structured data potentialAction
  // and the Apply button wiring later in this function.
  const applyURL = buildApplyURL(p, shareToken);

  // OG meta
  const ogImg  = CONFIG.img(p.photo_urls?.[0] || '', 'og') || '/assets/placeholder-property.jpg';
  const ogDesc = `${p.bedrooms === 0 ? 'Studio' : (p.bedrooms + ' bed')} · ${p.bathrooms} bath · ${p.monthly_rent != null ? '$' + Number(p.monthly_rent).toLocaleString() + '/mo' : 'Rent TBD'} · ${p.address}, ${p.city}, ${p.state}`;
  ['ogTitle','twTitle'].forEach(id => setMeta(id, `${p.title} — Choice Properties`));
  ['ogDescription','twDescription'].forEach(id => setMeta(id, ogDesc));
  ['ogImage','twImage'].forEach(id => setMeta(id, ogImg));
  document.querySelector('meta[name="description"]')?.setAttribute('content', ogDesc);

  const isPrivateView = p.status === 'private_placement' || Boolean(shareToken);

  if (isPrivateView) {
    let robotsMeta = document.querySelector('meta[name="robots"]');
    if (!robotsMeta) {
      robotsMeta = document.createElement('meta');
      robotsMeta.name = 'robots';
      document.head.appendChild(robotsMeta);
    }
    robotsMeta.content = 'noindex, nofollow';
    const existingCanon = document.querySelector('link[rel="canonical"]');
    if (existingCanon) existingCanon.remove();
    setMeta('ogUrl', '');
    document.querySelectorAll('script[type="application/ld+json"]').forEach(el => el.remove());
  } else {
    // Phase C: canonical URL — always points to the keyword-rich slug URL.
    // The slug-router edge function (functions/rent/[state]/[city]/[slug].js)
    // injects this into the initial HTML for crawlers, but for legacy
    // /property.html?id=… requests that bypass the redirector (e.g. backend
    // unavailable), this client-side fallback makes sure search engines and
    // social cards still see the canonical URL.
    const canonicalUrl = (window.CP?.UI?.propertyUrl)
      ? new URL(window.CP.UI.propertyUrl(p), window.location.origin).href
      : window.location.href;
    let canonLink = document.querySelector('link[rel="canonical"]');
    if (!canonLink) {
      canonLink = document.createElement('link');
      canonLink.rel = 'canonical';
      document.head.appendChild(canonLink);
    }
    canonLink.href = canonicalUrl;
    setMeta('ogUrl', canonicalUrl);

    // ── I-059: Structured data — RealEstateListing schema for Google Rich Results ──
    // Added: potentialAction (RentalAction), numberOfRooms, floorSize, leaseLength,
    // amenityFeature, and BreadcrumbList. These fields are required or strongly
    // recommended for Google's RentalListing rich result eligibility.
    const sd = document.createElement('script');
    sd.type = 'application/ld+json';
    const amenities = [];
    if (p.parking)      amenities.push({ "@type": "LocationFeatureSpecification", "name": "Parking",        "value": p.parking });
    if (p.laundry_type) amenities.push({ "@type": "LocationFeatureSpecification", "name": "Laundry",        "value": p.laundry_type });
    if (p.heating_type) amenities.push({ "@type": "LocationFeatureSpecification", "name": "Heating",        "value": p.heating_type });
    if (p.cooling_type && p.cooling_type !== 'None' && p.cooling_type !== '')
                        amenities.push({ "@type": "LocationFeatureSpecification", "name": "Air Conditioning","value": p.cooling_type });
    if (p.ev_charging && p.ev_charging !== 'none')
                        amenities.push({ "@type": "LocationFeatureSpecification", "name": "EV Charging",     "value": p.ev_charging });
    sd.textContent = JSON.stringify({
      "@context": "https://schema.org",
      "@type": "RealEstateListing",
      "name": p.title,
      "description": p.description || undefined,
      "url": canonicalUrl,
      "image": p.photo_urls?.[0] ? CONFIG.img(p.photo_urls[0], 'og') : undefined,
      "datePosted": p.created_at ? p.created_at.split('T')[0] : undefined,
      "address": {
        "@type": "PostalAddress",
        "streetAddress": p.address,
        "addressLocality": p.city,
        "addressRegion": p.state,
        "postalCode": p.zip || undefined,
        "addressCountry": "US"
      },
      "geo": (p.lat && p.lng) ? {
        "@type": "GeoCoordinates",
        "latitude": p.lat,
        "longitude": p.lng
      } : undefined,
      "offers": {
        "@type": "Offer",
        "price": p.monthly_rent,
        "priceCurrency": "USD",
        "availability": "https://schema.org/InStock",
        "priceSpecification": {
          "@type": "UnitPriceSpecification",
          "price": p.monthly_rent,
          "priceCurrency": "USD",
          "unitCode": "MON",
          "referenceQuantity": { "@type": "QuantitativeValue", "value": 1, "unitCode": "MON" }
        }
      },
      "numberOfRooms": p.bedrooms,
      "numberOfBathroomsTotal": p.bathrooms,
      "floorSize": p.square_footage ? {
        "@type": "QuantitativeValue",
        "value": p.square_footage,
        "unitCode": "FTK"
      } : undefined,
      "amenityFeature": amenities.length ? amenities : undefined,
      "potentialAction": {
        "@type": "RentAction",
        "name": "Apply for Lease",
        "target": {
          "@type": "EntryPoint",
          "urlTemplate": applyURL,
          "actionPlatform": [
            "https://schema.org/DesktopWebPlatform",
            "https://schema.org/MobileWebPlatform"
          ]
        }
      }
    });
    document.head.appendChild(sd);

    // BreadcrumbList — separate JSON-LD block, also recommended by Google
    const bcSd = document.createElement('script');
    bcSd.type = 'application/ld+json';
    bcSd.textContent = JSON.stringify({
      "@context": "https://schema.org",
      "@type": "BreadcrumbList",
      "itemListElement": [
        { "@type": "ListItem", "position": 1, "name": "Home",     "item": window.location.origin + "/" },
        { "@type": "ListItem", "position": 2, "name": "Listings", "item": window.location.origin + "/listings.html" },
        { "@type": "ListItem", "position": 3, "name": p.title,    "item": window.location.href }
      ]
    });
    document.head.appendChild(bcSd);
    // ── End I-059 ─────────────────────────────────────────────
  }

  const breadcrumbCityEl = document.getElementById('breadcrumbCity');
  if (breadcrumbCityEl) {
    breadcrumbCityEl.textContent = `${p.city}, ${p.state}`;
  }
  try {
    const usp = new URLSearchParams(window.location.search);
    const fromP = usp.get('from_p') || usp.get('p');
    const backToResults = document.getElementById('backToResults');
    const propKey = String(p.id || propertyId || '').toLowerCase();
    const activeToken = shareToken || window.__CP_ACTIVE_SHARE_TOKEN__ || (propKey ? (function(){ try { return sessionStorage.getItem('cp_share_token_for_' + propKey) || ''; } catch(_){ return ''; } })() : '');
    if (backToResults) {
      if (activeToken) {
        backToResults.href = `/listings.html#share=${encodeURIComponent(activeToken)}`;
        backToResults.innerHTML = '<i class="fas fa-arrow-left" style="font-size:10px;margin-right:4px"></i> Curated Selection';
      } else if (fromP) {
        backToResults.href = `/listings.html?p=${encodeURIComponent(fromP)}`;
        backToResults.innerHTML = '<i class="fas fa-arrow-left" style="font-size:10px;margin-right:4px"></i> Tailored Selection';
      } else if (p.status === 'private_placement') {
        // Standalone unlisted listing — hide back to results so client doesn't navigate to public browse
        backToResults.style.display = 'none';
        const sep = backToResults.nextElementSibling;
        if (sep && sep.classList.contains('breadcrumb-separator')) sep.style.display = 'none';
      }
    }
  } catch (_) {}

  // TEMPORARY DIRECTIVE: Image reordering is disabled.
  // All images must be ordered exactly as they came from the original source.
  // The interior-first reordering function is preserved for reference but disabled.
  function optimizePhotoOrder(photos) {
    const PHOTO_REORDERING_ENABLED = false;
    if (!PHOTO_REORDERING_ENABLED) {
      return photos; // Ordered exactly as it came from the original
    }
    if (!photos || !Array.isArray(photos) || photos.length < 3) return photos;
    const reordered = photos.slice();
    const exterior = reordered.shift();
    const insertIdx = Math.min(3, reordered.length);
    reordered.splice(insertIdx, 0, exterior);
    return reordered;
  }

  // Gallery
  allPhotos = p.photo_urls?.length ? optimizePhotoOrder(p.photo_urls) : ['/assets/placeholder-property.jpg'];
  try {
    renderGallery(allPhotos);
  } catch (e) {
    console.warn('[property] renderGallery non-fatal error:', e);
    document.getElementById('gallery')?.classList.remove('skeleton-loading');
  }

  // Move-in special banner — inject between gallery strip and detail content
  if (p.move_in_special) {
    const _existingBanner = document.getElementById('moveInSpecialBanner');
    if (!_existingBanner) {
      const _banner = document.createElement('div');
      _banner.id = 'moveInSpecialBanner';
      _banner.className = 'prop-special-inline';
      _banner.innerHTML = `<i class="fas fa-tag" style="font-size:.8rem"></i><span>${esc(p.move_in_special)}</span>`;
      const _priceEl = document.getElementById('detailPrice');
      if (_priceEl) _priceEl.insertAdjacentElement('afterend', _banner);
      else document.getElementById('propSplitContent')?.insertAdjacentElement('afterbegin', _banner);
    }
  }

  // Header
  const existingPpBadge = document.getElementById('privatePlacementBadge');
  if (existingPpBadge) existingPpBadge.remove();

  document.getElementById('detailPrice').innerHTML = `${p.monthly_rent != null ? '$' + Number(p.monthly_rent).toLocaleString() : 'TBD'}<span>/month</span>`;
  const _addrUnitRaw = p.unit_number ? ` ${String(p.unit_number).trim()}` : '';
  const _streetLine = `${String(p.address || '').trim()}${_addrUnitRaw}`;
  const _cityLine = [p.city, [p.state, p.zip].filter(Boolean).join(' ')].filter(Boolean).join(', ');
  const _normCmp = (s) => String(s || '').toLowerCase().replace(/[^a-z0-9]/g, '');
  const _titleDupesAddr = !p.title || (_streetLine && _normCmp(p.title).startsWith(_normCmp(_streetLine)) && _normCmp(p.title).includes(_normCmp(p.city)));
  document.getElementById('detailTitle').textContent = _titleDupesAddr ? (_streetLine || p.title || '') : p.title;
  document.getElementById('detailAddress').innerHTML = _titleDupesAddr
    ? `<i class="fas fa-map-marker-alt"></i> ${esc(_cityLine)}`
    : `<i class="fas fa-map-marker-alt"></i> ${esc(_streetLine)}${_cityLine ? ', ' + esc(_cityLine) : ''}`;

  const existingChipRow = document.getElementById('detailHeaderChips');
  if (existingChipRow) existingChipRow.remove();

  const headerChips = [];
  if (p.laundry_type)     headerChips.push({ icon: 'fa-shirt', label: p.laundry_type });
  if (p.parking)          headerChips.push({ icon: 'fa-car', label: p.parking });
  if (p.ev_charging && p.ev_charging !== 'none') headerChips.push({ icon: 'fa-charging-station', label: 'EV Charging' });
  if (p.move_in_special)  headerChips.push({ icon: 'fa-tag', label: p.move_in_special });
  if (headerChips.length) {
    const chipRow = document.createElement('div');
    chipRow.id = 'detailHeaderChips';
    chipRow.className = 'prop-req-list';
    chipRow.innerHTML = headerChips.map(c => `
      <div class="prop-req-item"><i class="fas ${c.icon}"></i><span>${esc(c.label)}</span></div>`).join('');
    document.getElementById('detailAddress').insertAdjacentElement('afterend', chipRow);
  }

  // Neighborhood / location context — shown below the address
  if (p.neighborhood || p.location_context) {
    const nbrEl = document.createElement('div');
    nbrEl.style.cssText = 'font-size:13px;color:var(--m-muted,#64748b);margin-top:5px;line-height:1.6;display:flex;flex-wrap:wrap;gap:4px;align-items:center';
    const parts = [];
    if (p.neighborhood)     parts.push(`<span><i class="fas fa-location-dot" style="color:var(--m-gold,#c9a55c);margin-right:3px;font-size:11px"></i>${esc(p.neighborhood)}</span>`);
    if (p.location_context) parts.push(`<span>${esc(p.location_context)}</span>`);
    nbrEl.innerHTML = parts.join('<span style="color:var(--m-border-strong,#cbd5e1);margin:0 2px">·</span>');
    document.getElementById('detailAddress').insertAdjacentElement('afterend', nbrEl);
  }

  // Meta row
  const metas = [];
  if (p.bedrooms != null) metas.push({ label:'Bedrooms', value: p.bedrooms === 0 ? 'Studio' : p.bedrooms, icon:'fa-bed' });
  if (p.bathrooms) {
    const numBaths = Number(p.bathrooms);
    const bathVal = (p.half_bathrooms && Number.isInteger(numBaths))
      ? `${p.bathrooms} + ½`
      : p.bathrooms;
    metas.push({ label:'Bathrooms', value: bathVal, icon:'fa-bath' });
  }
  if (p.square_footage)   metas.push({ label:'Sq. Ft.', value: p.square_footage.toLocaleString(), icon:'fa-ruler-combined' });
  if (p.property_type)    metas.push({ label:'Type', value: fmtPropType(p.property_type), icon:'fa-home' });
  if (p.property_subtype) metas.push({ label:'Style', value: p.property_subtype, icon:'fa-building' });
  if (p.laundry_type)     metas.push({ label:'Laundry', value: p.laundry_type, icon:'fa-shirt' });
  if (p.parking)          metas.push({ label:'Parking', value: p.parking, icon:'fa-car' });
  if (p.year_built)       metas.push({ label:'Year Built', value: p.year_built, icon:'fa-calendar-days' });
  if (p.floors > 1)       metas.push({ label:'Floors', value: p.floors, icon:'fa-layer-group' });
  if (p.lot_size_sqft)    metas.push({ label:'Lot Size', value: Number(p.lot_size_sqft).toLocaleString() + ' sqft', icon:'fa-ruler' });
  if (p.has_basement === true)    metas.push({ label:'Basement',    value:'Yes', icon:'fa-dungeon' });
  if (p.has_central_air === true) metas.push({ label:'Central Air', value:'Yes', icon:'fa-snowflake' });
  if (p.ev_charging && p.ev_charging !== 'none') metas.push({ label:'EV Charging', value: String(p.ev_charging).replace(/_/g, ' ').replace(/\b\w/g, c => c.toUpperCase()), icon:'fa-charging-station' });
  document.getElementById('detailMeta').innerHTML = metas.map(m => `
    <div class="detail-meta-item">
      <div class="detail-meta-icon"><i class="fas ${m.icon}"></i></div>
      <div class="detail-meta-text">
        <div class="detail-meta-label">${m.label}</div>
        <div class="detail-meta-value">${esc(m.value)}</div>
      </div>
    </div>`).join('');

  const descEl = document.getElementById('detailDesc');
  const descText = p.description || 'No additional description provided.';
  const descParas = descText.split(/\n+/).map(s => s.trim()).filter(Boolean);
  const bodyCopy = descParas.length
    ? descParas.map(s => `<p>${s.replace(/&/g,'&amp;').replace(/</g,'&lt;').replace(/>/g,'&gt;')}</p>`).join('')
    : `<p>${esc('This property is presented with a clear, application-first experience and a straightforward leasing process.')}</p>`;
  descEl.innerHTML = bodyCopy;
  if (descText.length > 300) {
    descEl.classList.add('truncated');
    const rmBtn = document.createElement('button');
    rmBtn.className = 'detail-read-more';
    rmBtn.innerHTML = '<i class="fas fa-chevron-down" style="font-size:11px"></i> Read more';
    rmBtn.addEventListener('click', () => {
      descEl.classList.remove('truncated');
      rmBtn.remove();
    });
    descEl.insertAdjacentElement('afterend', rmBtn);
  }
  const isBrandedTourUrl = (u) => /insidemaps\.com/i.test(String(u || ''));
  if (p.virtual_tour_url && !isBrandedTourUrl(p.virtual_tour_url)) {
    const vtBtn = document.createElement('button');
    vtBtn.type = 'button';
    vtBtn.className = 'btn btn-outline';
    vtBtn.style.cssText = 'display:inline-flex;align-items:center;gap:8px;margin-top:14px;font-size:.875rem;cursor:pointer';
    vtBtn.innerHTML = '<i class="fas fa-cube" style="color:#0284c7"></i> Explore 3D Virtual Tour';
    vtBtn.addEventListener('click', () => openVirtualTourModal(p));
    descEl.closest('.detail-section').appendChild(vtBtn);

    // Also wire up hero mosaic tour button if present
    const mosaicTourBtn = document.getElementById('mosaicTourBtn');
    if (mosaicTourBtn) {
      mosaicTourBtn.style.display = 'inline-flex';
      mosaicTourBtn.onclick = (e) => {
        e.stopPropagation();
        openVirtualTourModal(p);
      };
    }
  }

  // Render additional source media (floor plans & videos) when present
  const safeMediaItems = (raw) => {
    let arr = raw;
    if (typeof arr === 'string') {
      try { arr = JSON.parse(arr); } catch (_) { arr = []; }
    }
    if (!Array.isArray(arr)) return [];
    return arr.map((item, idx) => {
      if (typeof item === 'string' && /^https?:\/\//i.test(item.trim())) {
        return { url: item.trim(), label: `Item ${idx + 1}` };
      }
      if (item && typeof item === 'object' && typeof item.url === 'string' && /^https?:\/\//i.test(item.url.trim())) {
        return { url: item.url.trim(), label: item.title || item.label || item.name || `Item ${idx + 1}` };
      }
      return null;
    }).filter((item) => item && !isBrandedTourUrl(item.url));
  };
  const fpItems = safeMediaItems(p.floor_plans);
  const vidItems = safeMediaItems(p.videos);
  if (fpItems.length || vidItems.length) {
    const mediaWrap = document.createElement('div');
    mediaWrap.id = 'extraMediaLinks';
    mediaWrap.style.cssText = 'display:flex;flex-wrap:wrap;gap:8px;margin-top:12px;';
    mediaWrap.innerHTML = [
      ...fpItems.map((fp, i) => `<a href="${esc(fp.url)}" target="_blank" rel="noopener noreferrer" class="btn btn-outline" style="display:inline-flex;align-items:center;gap:6px;font-size:.82rem;text-decoration:none"><i class="fas fa-ruler-combined" style="color:#0284c7"></i> Floor Plan${fpItems.length > 1 ? ' ' + (i + 1) : ''}</a>`),
      ...vidItems.map((vd, i) => `<a href="${esc(vd.url)}" target="_blank" rel="noopener noreferrer" class="btn btn-outline" style="display:inline-flex;align-items:center;gap:6px;font-size:.82rem;text-decoration:none"><i class="fas fa-video" style="color:#0284c7"></i> Video Tour${vidItems.length > 1 ? ' ' + (i + 1) : ''}</a>`),
    ].join('');
    descEl.closest('.detail-section')?.appendChild(mediaWrap);
  }

  let hasAmenities = false, hasUtilities = false, hasLease = false;

  const cleanChipList = (list) => list.filter(item => {
    const s = String(item ?? '').trim();
    return s.length > 1 && !/^[\[\]",\\]+$/.test(s) && !/^(yes|no|true|false)$/i.test(s) && !/smok/i.test(s);
  });

  const safeArr = (val) => {
    if (!val) return [];
    let arr = val;
    if (typeof arr === 'string') {
      const trimmed = arr.trim();
      if (!trimmed || trimmed === '[]') return [];
      try {
        const parsed = JSON.parse(trimmed);
        arr = typeof parsed === 'string' ? JSON.parse(parsed) : parsed;
      } catch (_) {
        arr = trimmed.split(',').map(s => s.trim()).filter(Boolean);
      }
    }
    return Array.isArray(arr) ? arr : [];
  };

  p.amenities = cleanChipList(safeArr(p.amenities));
  p.appliances = cleanChipList(safeArr(p.appliances));
  p.flooring = cleanChipList(safeArr(p.flooring));
  p.utilities_included = safeArr(p.utilities_included);
  p.pet_types_allowed = safeArr(p.pet_types_allowed);

  if (p.amenities?.length) {
    hasAmenities = true;
    const amenityItems = p.amenities
      .map(a => `<div class="amenity-item"><i class="fas ${amenityIcon(a)} ${amenityIconColor(a)}"></i>${esc(amenityLabel(a))}</div>`);
    if (amenityItems.length) {
      document.getElementById('amenitiesGrid').innerHTML = amenityItems.join('');
    } else {
      document.getElementById('amenitiesGrid').innerHTML = '<div class="amenity-item"><i class="fas fa-info-circle"></i>Additional amenities will be listed here as they are confirmed.</div>';
    }
  }
  if (p.appliances?.length) {
    hasAmenities = true;
    document.getElementById('appliancesSection').style.display = '';
    document.getElementById('appliancesGrid').innerHTML = p.appliances
      .map(a => `<div class="amenity-item"><i class="fas ${amenityIcon(a)}"></i>${esc(amenityLabel(a))}</div>`).join('');
  }
  if (p.flooring?.length) {
    hasAmenities = true;
    const flooringSec = document.getElementById('appliancesSection');
    let flooringDiv = document.getElementById('flooringSection');
    if (!flooringDiv) {
      flooringDiv = document.createElement('div');
      flooringDiv.id = 'flooringSection';
      flooringDiv.style.marginTop = '20px';
      flooringDiv.innerHTML = `
        <div style="font-size:.7rem;font-weight:700;letter-spacing:.08em;text-transform:uppercase;color:var(--m-muted-2);margin-bottom:10px">Flooring</div>
        <div class="amenities-grid" id="flooringGrid"></div>`;
      flooringSec.insertAdjacentElement('afterend', flooringDiv);
    }
    flooringDiv.style.display = '';
    document.getElementById('flooringGrid').innerHTML = p.flooring
      .map(f => `<div class="amenity-item"><i class="fas fa-layer-group"></i>${esc(amenityLabel(f))}</div>`).join('');
  }

  const _CP_UTILITY_LABELS = [
    ['electric',            'Electric'],
    ['gas',                 'Gas'],
    ['heating_fuel',        'Heating Fuel (Propane / Oil)'],
    ['water',               'Water'],
    ['well_water',          'Well Water'],
    ['sewer',               'Sewer'],
    ['septic_service',      'Septic Service'],
    ['trash',               'Trash / Garbage'],
    ['valet_trash',         'Valet Trash'],
    ['recycling',           'Recycling'],
    ['stormwater_drainage', 'Stormwater / Drainage'],
    ['internet',            'Internet'],
    ['cable',               'Cable / Satellite TV'],
    ['rbp_tech_package',    'Resident Benefits / Tech Pkg'],
    ['hoa',                 'HOA Dues'],
    ['lawn_care',           'Lawn Care'],
    ['snow_removal',        'Snow Removal'],
    ['pest_control',        'Pest Control'],
    ['pool_maintenance',    'Pool Maintenance'],
    ['gutter_cleaning',     'Gutter Cleaning'],
    ['hvac_filter_service', 'HVAC Filter Service'],
    ['renters_insurance',   'Renters Insurance'],
  ];
  const utilDetails = (p.utility_details && typeof p.utility_details === 'object') ? p.utility_details : {};
  const normalizedMatrix = {};
  const rawMatrix = (utilDetails.utility_matrix && typeof utilDetails.utility_matrix === 'object' && !Array.isArray(utilDetails.utility_matrix))
    ? utilDetails.utility_matrix
    : ((utilDetails.matrix && typeof utilDetails.matrix === 'object' && !Array.isArray(utilDetails.matrix))
        ? utilDetails.matrix
        : {});
  const _mapUtilKey = (raw) => {
    const t = String(raw || '').toLowerCase();
    if (/electric/.test(t)) return 'electric';
    if (/\bgas\b|natural gas/.test(t)) return 'gas';
    if (/propane|heating\s*oil|fuel\s*oil/.test(t)) return 'heating_fuel';
    if (/well\s*water|private\s*well/.test(t)) return 'well_water';
    if (/water/.test(t)) return 'water';
    if (/septic/.test(t)) return 'septic_service';
    if (/sewer/.test(t)) return 'sewer';
    if (/valet\s*trash/.test(t)) return 'valet_trash';
    if (/trash|garbage|refuse/.test(t)) return 'trash';
    if (/recycl/.test(t)) return 'recycling';
    if (/storm\s*water|drainage/.test(t)) return 'stormwater_drainage';
    if (/internet|wi-?fi|broadband|fiber/.test(t)) return 'internet';
    if (/cable|satellite|\btv\b/.test(t)) return 'cable';
    if (/resident\s*benefit|rbp|tech\s*package/.test(t)) return 'rbp_tech_package';
    if (/\bhoa\b|homeowner/.test(t)) return 'hoa';
    if (/lawn|yard|landscap/.test(t)) return 'lawn_care';
    if (/snow/.test(t)) return 'snow_removal';
    if (/pest|extermin/.test(t)) return 'pest_control';
    if (/pool/.test(t)) return 'pool_maintenance';
    if (/gutter/.test(t)) return 'gutter_cleaning';
    if (/hvac\s*filter|air\s*filter/.test(t)) return 'hvac_filter_service';
    if (/renters?\s*insurance/.test(t)) return 'renters_insurance';
    return null;
  };
  const _normResp = (v) => {
    if (v && typeof v === 'object') return _normResp(v.responsibility);
    const s = String(v || '').trim().toLowerCase();
    if (s === 'tenant' || s === 'landlord' || s === 'shared') return s;
    return 'n/a';
  };
  Object.keys(rawMatrix).forEach(k => {
    const val = rawMatrix[k];
    const resp = _normResp(val);
    const obj = (val && typeof val === 'object') ? val : {};
    const notes = typeof obj.notes === 'string' ? obj.notes.trim() : '';
    const billing = typeof obj.billing_method === 'string' ? obj.billing_method.trim().toLowerCase() : '';
    const amount = (obj.monthly_amount != null && Number.isFinite(Number(obj.monthly_amount))) ? Number(obj.monthly_amount) : null;
    const tier = typeof obj.verification_tier === 'string' ? obj.verification_tier.trim().toLowerCase() : '';
    if (billing === 'not_applicable') return;
    if (resp !== 'n/a' || notes || billing || amount != null) {
      normalizedMatrix[k] = { responsibility: resp, notes, billing_method: billing, monthly_amount: amount, verification_tier: tier };
    }
  });
  const markIncluded = (val) => {
    const clean = String(val || '').trim();
    if (!clean || /^(yes|no|true|false|none)$/i.test(clean) || /smok/i.test(clean)) return;
    const key = _mapUtilKey(clean);
    if (key && !normalizedMatrix[key]) {
      normalizedMatrix[key] = { responsibility: 'landlord', notes: 'Included in rent', billing_method: 'included', verification_tier: 'confirmed' };
    }
  };
  (p.utilities_included || []).forEach(markIncluded);
  safeArr(utilDetails.utilities_included_confirmed).forEach(markIncluded);

  const matrixRowsHtml = [];
  const respBadge = (r, billing) => {
    if (billing === 'hoa_covered') return '<span style="display:inline-block;padding:2px 8px;border-radius:4px;font-size:11px;font-weight:700;background:rgba(16,185,129,.14);color:#047857">Covered via HOA</span>';
    if (billing === 'confirm_in_lease') return '<span style="display:inline-block;padding:2px 8px;border-radius:4px;font-size:11px;font-weight:600;color:var(--m-muted)">Confirm in lease</span>';
    if (r === 'landlord') return '<span style="display:inline-block;padding:2px 8px;border-radius:4px;font-size:11px;font-weight:700;background:rgba(16,185,129,.14);color:#047857">Included (Landlord)</span>';
    if (r === 'tenant')   return '<span style="display:inline-block;padding:2px 8px;border-radius:4px;font-size:11px;font-weight:700;background:rgba(59,130,246,.14);color:#1d4ed8">Tenant</span>';
    if (r === 'shared')   return '<span style="display:inline-block;padding:2px 8px;border-radius:4px;font-size:11px;font-weight:700;background:rgba(245,158,11,.16);color:#b45309">Shared</span>';
    return '<span style="display:inline-block;padding:2px 8px;border-radius:4px;font-size:11px;font-weight:600;color:var(--m-muted)">Confirm in lease</span>';
  };
  const billingLabelMap = {
    flat_monthly_fee: 'Flat monthly fee',
    rubs_shared: 'RUBS / allocated share',
    owner_account_billback: 'Owner account bill-back',
    direct_provider: 'Direct provider account',
    hoa_covered: 'Included via HOA',
    included: 'Included in rent',
  };
  const hasAnyMatrix = Object.keys(normalizedMatrix).length > 0;
  if (hasAnyMatrix) {
    _CP_UTILITY_LABELS.forEach(([key, label]) => {
      const entry = normalizedMatrix[key];
      if (!entry) return;
      const noteParts = [];
      if (entry.monthly_amount != null && entry.monthly_amount > 0) {
        noteParts.push(`$${Number(entry.monthly_amount).toLocaleString()}/mo`);
      }
      if (entry.billing_method && billingLabelMap[entry.billing_method]) {
        noteParts.push(billingLabelMap[entry.billing_method]);
      }
      if (entry.notes) noteParts.push(entry.notes);
      const tierTag = entry.verification_tier === 'standard_default'
        ? ' <span style="display:inline-block;margin-left:4px;padding:1px 6px;border-radius:3px;font-size:10px;background:rgba(15,43,70,.06);color:var(--m-muted)">Typical · confirm in lease</span>'
        : '';
      matrixRowsHtml.push(
        `<tr>` +
          `<td style="padding:8px 10px;border-bottom:1px solid var(--m-border,rgba(0,0,0,.08));font-weight:600;font-size:13px">${esc(label)}</td>` +
          `<td style="padding:8px 10px;border-bottom:1px solid var(--m-border,rgba(0,0,0,.08))">${respBadge(entry.responsibility, entry.billing_method)}</td>` +
          `<td style="padding:8px 10px;border-bottom:1px solid var(--m-border,rgba(0,0,0,.08));font-size:12px;color:var(--m-muted)">${esc(noteParts.join(' · ') || '—')}${tierTag}</td>` +
        `</tr>`
      );
    });
  }

  const utilRows = [];
  const fmtUtilVal = (v) => Array.isArray(v) ? v.map(x => String(x).trim()).filter(Boolean).join(', ') : String(v ?? '').trim();
  const utilServiceMap = [
    ['electric', 'Electric Service', 'fa-plug'],
    ['gas', 'Gas Service', 'fa-fire-flame-simple'],
    ['water_source', 'Water Source', 'fa-droplet'],
    ['sewer', 'Sewer Service', 'fa-faucet-drip'],
    ['utilities', 'Utility Hookups / Services', 'fa-network-wired'],
  ];
  utilServiceMap.forEach(([key, label, icon]) => {
    const val = fmtUtilVal(utilDetails[key]);
    if (val && !/^(none|no|false)$/i.test(val) && !/smok/i.test(val)) {
      utilRows.push(`<div class="amenity-item"><i class="fas ${icon}"></i>${label}: ${esc(val)}</div>`);
    }
  });
  const _handledUtilKeys = new Set(['electric', 'gas', 'water_source', 'sewer', 'utilities', 'utility_matrix', 'matrix', 'utilities_included_confirmed']);
  Object.keys(utilDetails).forEach((k) => {
    if (_handledUtilKeys.has(k)) return;
    if (/(?:pet|smok|lease_term|available_date|zestimate|agent|broker|source|admin|showing|listing_id)/i.test(k)) return;
    const rawVal = utilDetails[k];
    if (rawVal != null && typeof rawVal === 'object' && !Array.isArray(rawVal)) return;
    const val = fmtUtilVal(rawVal);
    if (!val || /^(none|no|false|null)$/i.test(val) || /smok|pet/i.test(val)) return;
    const lbl = k.replace(/_/g, ' ').replace(/\b\w/g, c => c.toUpperCase());
    utilRows.push(`<div class="amenity-item"><i class="fas fa-bolt"></i>${esc(lbl)}: ${esc(val)}</div>`);
  });
  if (p.ev_charging && p.ev_charging !== 'none') {
    utilRows.push(`<div class="amenity-item"><i class="fas fa-charging-station icon-teal"></i>EV Charging: ${esc(amenityLabel(p.ev_charging))}</div>`);
  }

  if (matrixRowsHtml.length || utilRows.length) {
    hasUtilities = true;
    const gridEl = document.getElementById('utilitiesGrid');
    const matrixBlock = matrixRowsHtml.length
      ? `<div style="grid-column:1/-1;overflow-x:auto;border:1px solid var(--m-border,rgba(0,0,0,.1));border-radius:10px;background:var(--m-surface,transparent)">` +
          `<table style="width:100%;border-collapse:collapse;text-align:left">` +
            `<thead><tr style="background:rgba(15,43,70,.05)">` +
              `<th style="padding:8px 10px;font-size:11px;text-transform:uppercase;letter-spacing:.05em;color:var(--m-muted)">Utility / Service</th>` +
              `<th style="padding:8px 10px;font-size:11px;text-transform:uppercase;letter-spacing:.05em;color:var(--m-muted)">Paid By</th>` +
              `<th style="padding:8px 10px;font-size:11px;text-transform:uppercase;letter-spacing:.05em;color:var(--m-muted)">Billing / Notes</th>` +
            `</tr></thead><tbody>${matrixRowsHtml.join('')}</tbody>` +
          `</table>` +
        `</div>` +
        `<div style="grid-column:1/-1;font-size:12px;color:var(--m-muted);line-height:1.5">Final utility responsibilities and any provider accounts are confirmed in your written lease agreement before signing. Heating, cooling, laundry, and parking details appear below under Property Details.</div>`
      : '';
    gridEl.innerHTML = matrixBlock + utilRows.join('');
  }

  const leaseItems = [];
  const feeDisplay = String(p.application_fee_display || 'structured_only').toLowerCase();
  const leaseAppFee = feeDisplay === 'waived' ? 0 : ((p.application_fee != null && Number(p.application_fee) >= 0) ? Number(p.application_fee) : 50);
  if (feeDisplay === 'waived') {
    leaseItems.push(`<div class="amenity-item"><i class="fas fa-receipt icon-green"></i>Application Fee: Waived ($0)</div>`);
  } else if (feeDisplay === 'coordinator_disclosed') {
    leaseItems.push(`<div class="amenity-item"><i class="fas fa-receipt"></i>Application Fee: Confirmed by leasing coordinator</div>`);
  } else if (feeDisplay !== 'hidden') {
    leaseItems.push(`<div class="amenity-item"><i class="fas fa-receipt"></i>Application Fee: $${leaseAppFee.toLocaleString()} / adult</div>`);
  }
  const scrPol = (p.screening_policy && typeof p.screening_policy === 'object') ? p.screening_policy : {};
  const leaseOpts = Array.isArray(p.lease_term_options) ? p.lease_term_options.filter(Boolean) : [];
  if (leaseOpts.length) {
    leaseItems.push(`<div class="amenity-item"><i class="fas fa-calendar-check"></i>Lease Term Options: ${esc(leaseOpts.join(', '))}</div>`);
  } else if (p.lease_terms) {
    leaseItems.push(`<div class="amenity-item"><i class="fas fa-calendar-check"></i>Lease Terms: ${esc(String(p.lease_terms))}</div>`);
  } else if (p.minimum_lease_months) {
    leaseItems.push(`<div class="amenity-item"><i class="fas fa-calendar-check"></i>Min. Lease Term: ${Number(p.minimum_lease_months)} months</div>`);
  }
  if (p.last_months_rent) leaseItems.push(`<div class="amenity-item"><i class="fas fa-calendar-alt"></i>Last Month's Rent: $${Number(p.last_months_rent).toLocaleString()}</div>`);
  if (p.admin_fee) leaseItems.push(`<div class="amenity-item"><i class="fas fa-receipt"></i>Admin / Move-in Fee: $${Number(p.admin_fee).toLocaleString()}</div>`);
  if (p.cleaning_fee) leaseItems.push(`<div class="amenity-item"><i class="fas fa-broom"></i>Cleaning Fee: $${Number(p.cleaning_fee).toLocaleString()}${p.cleaning_fee_refundable === true ? ' (refundable)' : (p.cleaning_fee_refundable === false ? ' (non-refundable)' : '')}</div>`);
  if (p.key_deposit) leaseItems.push(`<div class="amenity-item"><i class="fas fa-key"></i>Key Deposit: $${Number(p.key_deposit).toLocaleString()}</div>`);
  if (p.hoa_fee != null && Number(p.hoa_fee) > 0) {
    const hoaFreq = p.hoa_fee_frequency ? ` / ${esc(p.hoa_fee_frequency)}` : '';
    leaseItems.push(`<div class="amenity-item"><i class="fas fa-building"></i>HOA Fee: $${Number(p.hoa_fee).toLocaleString()}${hoaFreq}</div>`);
  }
  const specialLabel = (p.move_in_special_config && p.move_in_special_config.label) ? p.move_in_special_config.label : p.move_in_special;
  if (specialLabel) leaseItems.push(`<div class="amenity-item" style="grid-column:1/-1"><i class="fas fa-tag icon-green"></i><span><strong>Move-in Special:</strong> ${esc(specialLabel)}</span></div>`);
  if (p.benefit_summary) leaseItems.push(`<div class="amenity-item" style="grid-column:1/-1"><i class="fas fa-star icon-green"></i><span><strong>Placement Highlight:</strong> ${esc(p.benefit_summary)}</span></div>`);
  if (p.showing_instructions && !isPrivateView) leaseItems.push(`<div class="amenity-item" style="grid-column:1/-1"><i class="fas fa-key"></i><span><strong>Showings:</strong> ${esc(p.showing_instructions)}</span></div>`);
  const incomeFlex = scrPol.income_policy === 'flexible';
  const effIncomeMult = scrPol.minimum_income_multiplier != null
    ? Number(scrPol.minimum_income_multiplier)
    : (p.minimum_income_multiplier != null ? Number(p.minimum_income_multiplier) : (incomeFlex ? null : 2.5));
  if (effIncomeMult && effIncomeMult > 0) {
    leaseItems.push(`<div class="amenity-item"><i class="fas fa-coins icon-amber"></i>Min. Income: ${effIncomeMult}× rent/mo${p.monthly_rent ? ' ($' + Math.round(Number(p.monthly_rent) * effIncomeMult).toLocaleString() + '/mo)' : ''}</div>`);
  } else if (incomeFlex) {
    leaseItems.push(`<div class="amenity-item"><i class="fas fa-coins icon-amber"></i>Income: Flexible verified income review</div>`);
  }
  const creditScoreVal = scrPol.minimum_credit_score ?? p.minimum_credit_score;
  if (scrPol.credit_policy === 'no_credit_check') {
    leaseItems.push(`<div class="amenity-item"><i class="fas fa-chart-line icon-sky"></i>Credit: No credit check required</div>`);
  } else if (scrPol.credit_policy === 'no_minimum_score') {
    leaseItems.push(`<div class="amenity-item"><i class="fas fa-chart-line icon-sky"></i>Credit: No minimum score required</div>`);
  } else if (creditScoreVal) {
    leaseItems.push(`<div class="amenity-item"><i class="fas fa-chart-line icon-sky"></i>Min. Credit Score: ${creditScoreVal}+</div>`);
  }
  if (leaseItems.length) {
    hasLease = true;
    document.getElementById('leaseGrid').innerHTML = leaseItems.join('');
  }

  // Show tabbed section and configure visible tabs
  const detailTabsSection = document.getElementById('detailTabsSection');
  const detailTabsBar = document.getElementById('detailTabs');
  const panelAmenities = document.getElementById('panelAmenities');
  if (hasAmenities || hasUtilities || hasLease) {
    detailTabsSection.style.display = '';
    if (detailTabsBar) detailTabsBar.style.display = 'none';
    const tabConfig = [
      { tabId: 'tabAmenities', panelId: 'panelAmenities', has: hasAmenities },
      { tabId: 'tabUtilities', panelId: 'panelUtilities', has: hasUtilities },
      { tabId: 'tabLease',     panelId: 'panelLease',     has: hasLease     },
    ];
    tabConfig.forEach(({ panelId, has }) => {
      const panelEl = document.getElementById(panelId);
      if (!panelEl) return;
      panelEl.classList.toggle('active', Boolean(has));
      panelEl.style.display = has ? 'block' : 'none';
    });
    const utilSub = document.getElementById('utilitiesSubhead');
    if (utilSub) utilSub.style.marginTop = hasAmenities ? '22px' : '0';
    const leaseSub = document.getElementById('leaseSubhead');
    if (leaseSub) leaseSub.style.marginTop = (hasAmenities || hasUtilities) ? '22px' : '0';
  } else {
    detailTabsSection.style.display = '';
    detailTabsBar.style.display = 'none';
    document.querySelectorAll('.detail-tab').forEach(t => { t.classList.remove('active'); t.setAttribute('aria-selected', 'false'); });
    document.querySelectorAll('.detail-tab-panel').forEach(pl => pl.classList.remove('active'));
    if (panelAmenities) {
      panelAmenities.classList.add('active');
      panelAmenities.innerHTML = `
        <div class="prop-denied-box" style="margin-top:0">
          <strong>Full feature &amp; utility sheet confirmed before signing.</strong>
          <p style="margin:10px 0 0;color:var(--m-muted);line-height:1.65">
            Exact utility responsibilities, appliances, and home systems are verified and itemized directly in your written lease agreement so there are no surprises before you sign.
          </p>
        </div>`;
    }
  }

  // Map — Leaflet if lat/lng, fallback to Google embed
  renderMap(p);

  // Open in Maps button
  const mapOpenBtn = document.getElementById('mapOpenBtn');
  if (mapOpenBtn) {
    const mapAddr = encodeURIComponent(`${p.address}, ${p.city}, ${p.state} ${p.zip || ''}`);
    const isIOS = /iPad|iPhone|iPod/.test(navigator.userAgent) ||
                  (navigator.platform === 'MacIntel' && navigator.maxTouchPoints > 1);
    mapOpenBtn.href = isIOS
      ? `maps://maps.apple.com/?q=${mapAddr}`
      : `https://maps.google.com/maps?q=${mapAddr}`;
    mapOpenBtn.style.display = '';
  }

  // Sidebar
  const rentStr = p.monthly_rent != null ? '$' + Number(p.monthly_rent).toLocaleString() : 'TBD';
  const priceHtml = `${rentStr}<span>/month</span>`;
  const sbPrice = document.getElementById('sidebarPrice');
  if (sbPrice) sbPrice.innerHTML = priceHtml;
  const sbStickyPrice = document.getElementById('sidebarStickyPrice');
  if (sbStickyPrice) sbStickyPrice.innerHTML = `${rentStr}<span>/mo</span>`;

  const _availEl = document.getElementById('sidebarAvail');
  const _availStickyEl = document.getElementById('sidebarStickyAvail');
  if (_availEl) _availEl.style.display = 'none';
  if (_availStickyEl) _availStickyEl.style.display = 'none';
  document.getElementById('sidebarRent').textContent = rentStr;
  const _depEl = document.getElementById('sidebarDeposit');
  if (_depEl) {
    const _depPol = (p.deposit_policy && typeof p.deposit_policy === 'object') ? p.deposit_policy : null;
    const _hasExplicitDep = p.security_deposit !== null && p.security_deposit !== undefined && p.security_deposit !== '' && Number.isFinite(Number(p.security_deposit)) && Number(p.security_deposit) >= 0;
    const _depAmt = _depPol && (_depPol.mode === 'zero_deposit' || _depPol.mode === 'deposit_alternative')
      ? 0
      : (_hasExplicitDep
          ? Number(p.security_deposit)
          : (p.monthly_rent != null && Number(p.monthly_rent) > 0 ? Number(p.monthly_rent) : null));
    if (_depAmt === 0) {
      _depEl.textContent = _depPol && _depPol.mode === 'deposit_alternative' ? '$0 (deposit alternative)' : '$0 — None required';
    } else if (_depAmt != null) {
      const _splitTxt = (_depPol && Number(_depPol.installments) > 1) ? ` (split ×${Number(_depPol.installments)})` : '';
      _depEl.textContent = `$${_depAmt.toLocaleString()}${_splitTxt}`;
    } else {
      _depEl.textContent = 'Confirmed in lease';
    }
  }
  const _feeDisp = String(p.application_fee_display || 'structured_only').toLowerCase();
  const _appFee = _feeDisp === 'waived'
    ? 0
    : ((p.application_fee != null && Number(p.application_fee) >= 0) ? Number(p.application_fee) : 50);
  const _sidebarFeeEl = document.getElementById('sidebarFee');
  if (_sidebarFeeEl) {
    const _feeRow = _sidebarFeeEl.closest('tr');
    if (_feeDisp === 'hidden') {
      if (_feeRow) _feeRow.style.display = 'none';
    } else if (_feeDisp === 'waived') {
      if (_feeRow) _feeRow.style.display = '';
      _sidebarFeeEl.textContent = 'Waived ($0)';
    } else if (_feeDisp === 'coordinator_disclosed') {
      if (_feeRow) _feeRow.style.display = '';
      _sidebarFeeEl.textContent = 'Per coordinator';
    } else {
      if (_feeRow) _feeRow.style.display = '';
      _sidebarFeeEl.textContent = `$${_appFee.toLocaleString()}`;
    }
  }
  const _feeAmtEl = document.getElementById('applyFeeAmt');
  if (_feeAmtEl) {
    if (_feeDisp === 'waived') _feeAmtEl.textContent = 'no application fee';
    else if (_feeDisp === 'hidden' || _feeDisp === 'coordinator_disclosed') _feeAmtEl.textContent = 'next steps';
    else _feeAmtEl.textContent = `$${_appFee.toLocaleString()} application fee`;
  }
  if (p.last_months_rent) {
    document.getElementById('sidebarLastMonthRow').style.display = '';
    document.getElementById('sidebarLastMonth').textContent = `$${Number(p.last_months_rent).toLocaleString()}`;
  }
  if (p.admin_fee) {
    document.getElementById('sidebarAdminFeeRow').style.display = '';
    document.getElementById('sidebarAdminFee').textContent = `$${Number(p.admin_fee).toLocaleString()}`;
  }
  if (p.cleaning_fee) {
    const cr = document.getElementById('sidebarCleaningFeeRow');
    const ce = document.getElementById('sidebarCleaningFee');
    if (cr && ce) {
      cr.style.display = '';
      const tag = p.cleaning_fee_refundable === true ? ' (refundable)' : (p.cleaning_fee_refundable === false ? ' (non-refundable)' : '');
      ce.textContent = `$${Number(p.cleaning_fee).toLocaleString()}${tag}`;
    }
  }
  if (p.key_deposit) {
    const kr = document.getElementById('sidebarKeyDepositRow');
    const ke = document.getElementById('sidebarKeyDeposit');
    if (kr && ke) {
      kr.style.display = '';
      ke.textContent = `$${Number(p.key_deposit).toLocaleString()}`;
    }
  }
  if (p.parking_fee) {
    const pr = document.getElementById('sidebarParkingFeeRow');
    const pe = document.getElementById('sidebarParkingFee');
    if (pr && pe) {
      pr.style.display = '';
      pe.textContent = `$${Number(p.parking_fee).toLocaleString()}/mo`;
    }
  }
  const _sidebarSpecialLabel = (p.move_in_special_config && p.move_in_special_config.label) ? p.move_in_special_config.label : p.move_in_special;
  if (_sidebarSpecialLabel) {
    document.getElementById('sidebarMoveInSpecialRow').style.display = '';
    document.getElementById('sidebarMoveInSpecial').textContent = _sidebarSpecialLabel;
  }
  // Surface structured recurring monthly programs/fees cleanly in the cost table
  try {
    const _rp = (p.maintenance_profile && typeof p.maintenance_profile === 'object' && p.maintenance_profile.recurring_programs) || {};
    const _tbody = document.querySelector('#costsSection .prop-cost-table tbody');
    if (_tbody) {
      _tbody.querySelectorAll('.prop-cost-addon-row').forEach(el => el.remove());
      const _addons = [
        [_rp.internet_service_fee_monthly, 'Internet Service Package', 'monthly fee'],
        [_rp.technology_fee_monthly, 'Technology Fee', 'monthly fee'],
        [_rp.pool_maintenance_fee_monthly, 'Pool Maintenance', 'monthly fee'],
        [_rp.septic_maintenance_fee_monthly, 'Septic Maintenance', 'monthly fee'],
      ];
      let _monthlyExtra = Number(p.parking_fee) > 0 ? Number(p.parking_fee) : 0;
      for (const [val, label, note] of _addons) {
        const num = Number(val);
        if (!Number.isFinite(num) || num <= 0) continue;
        _monthlyExtra += num;
        const amt = Number.isInteger(num) ? `$${num.toLocaleString()}/mo` : `$${num.toFixed(2)}/mo`;
        const tr = document.createElement('tr');
        tr.className = 'prop-cost-addon-row';
        tr.innerHTML = `<td>${esc(label)} <span class="prop-cost-addon-note">(${esc(note)})</span></td><td>${esc(amt)}</td>`;
        const _totRow = document.getElementById('sidebarMonthlyTotalRow') || document.getElementById('sidebarMoveInSpecialRow');
        if (_totRow && _totRow.parentNode === _tbody) _tbody.insertBefore(tr, _totRow);
        else _tbody.appendChild(tr);
      }
      const _totRow = document.getElementById('sidebarMonthlyTotalRow');
      const _totEl  = document.getElementById('sidebarMonthlyTotal');
      if (_totRow && _totEl && Number(p.monthly_rent) > 0 && _monthlyExtra > 0) {
        const _estMon = Number(p.monthly_rent) + _monthlyExtra;
        _totRow.style.display = '';
        _totEl.textContent = (Number.isInteger(_estMon) ? `$${_estMon.toLocaleString()}/mo` : `$${_estMon.toFixed(2)}/mo`);
      } else if (_totRow) {
        _totRow.style.display = 'none';
      }
    }
  } catch (e) { console.warn('[property] recurring add-ons error:', e); }
  try { renderMoveInEstimator(p); } catch (e) { console.warn('[property] renderMoveInEstimator error:', e); }
  try { wirePropertyJumpNav(); } catch (e) { console.warn('[property] wirePropertyJumpNav error:', e); }



  // Apply button — wire URL with full property context for form prefill
  const _wireApply = (id) => {
    const btn = document.getElementById(id);
    if (!btn) return;
    btn.href = applyURL;
    btn.addEventListener('click', (e) => {
      e.preventDefault();
      window.location.href = applyURL;
    });
  };
  _wireApply('applyBtn');
  _wireApply('sidebarApplyBtn');
  _wireApply('csCardApply');
  try {
    const _draftRaw = localStorage.getItem('choicePropertiesRentalApp');
    if (_draftRaw) {
      const _draft = JSON.parse(_draftRaw);
      const _draftFd = _draft?.formData || _draft || {};
      const _draftAddr = String(_draftFd['Property Address'] || _draft?.propertyContext?.address || '').toLowerCase();
      const _draftPid  = String(_draft?.propertyContext?.id || '').toLowerCase();
      const _matchesThisProp = (_draftPid && _draftPid === String(p.id).toLowerCase()) ||
        (p.address && _draftAddr && _draftAddr.includes(String(p.address).toLowerCase()));
      if (_matchesThisProp && (p.status === 'active' || p.status === 'private_placement')) {
        ['applyBtn', 'sidebarApplyBtn', 'csCardApply', 'mobApplyBtn'].forEach(id => {
          const el = document.getElementById(id);
          if (el) el.innerHTML = 'Resume Application <i class="fas fa-arrow-right" style="font-size:13px"></i>';
        });
        const strip = document.getElementById('applyStrip');
        if (strip && !document.getElementById('resumeAppNotice')) {
          const notice = document.createElement('div');
          notice.id = 'resumeAppNotice';
          notice.className = 'cp-resume-notice';
          notice.innerHTML = '<i class="fas fa-circle-check"></i><span>Your saved application draft for this home is ready to continue.</span>';
          strip.insertAdjacentElement('afterend', notice);
        }
      }
    }
  } catch (_) {}

  // Wire "Track your application" link directly to tenant portal
  const _trackLink = document.getElementById('trackAppLink');
  if (_trackLink) {
    _trackLink.href = '/tenant/portal.html';
  }

  // Guard apply button for non-active listings (allow active and private_placement)
  if (p.status !== 'active' && p.status !== 'private_placement') {
    ['applyBtn', 'sidebarApplyBtn', 'csCardApply'].forEach(id => {
      const btn = document.getElementById(id);
      if (btn) {
        btn.removeAttribute('href');
        btn.style.pointerEvents = 'none';
        btn.style.opacity       = '0.5';
        btn.style.cursor        = 'not-allowed';
        btn.innerHTML = `<i class="fas fa-ban" style="font-size:14px"></i> ${p.status === 'rented' ? 'No Longer Available' : 'Not Currently Available'}`;
      }
    });
    const unavailHtml = `<i class="fas fa-circle" style="color:#c0392b"></i> ${p.status === 'rented' ? 'Rented' : 'Unavailable'}`;
    const _availEl = document.getElementById('sidebarAvail');
    if (_availEl) _availEl.innerHTML = unavailHtml;
    const _availStickyEl = document.getElementById('sidebarStickyAvail');
    if (_availStickyEl) _availStickyEl.innerHTML = unavailHtml;
  }

  // Mobile sticky Apply bar — for active and private_placement listings
  if (p.status === 'active' || p.status === 'private_placement') {
    document.getElementById('mobBarRent').textContent = `${p.monthly_rent != null ? '$' + Number(p.monthly_rent).toLocaleString() + '/mo' : 'Rent TBD'}`;
    _wireApply('mobApplyBtn');
    document.getElementById('mobile-apply-bar').classList.add('active');
    document.body.classList.add('mob-bar-active');
  }

  // Save button state
  const saveBtn = document.getElementById('savePropBtn');
  updateSaveBtnUI(saveBtn, savedIds.has(p.id));
  saveBtn.addEventListener('click', () => toggleSave(p.id, saveBtn));

  // ── Enrichment sections ──
  try { renderRenterRequirements(p); } catch (e) { console.warn('[property] renderRenterRequirements error:', e); }
  try { renderPropFacts(p); } catch (e) { console.warn('[property] renderPropFacts error:', e); }
  try { renderScoresSection(p); } catch (e) { console.warn('[property] renderScoresSection error:', e); }
  try { loadSimilarListings(p); } catch (e) { console.warn('[property] loadSimilarListings error:', e); }
}

/* ── Leaflet mini-map (lazy-loaded via IntersectionObserver) ── */
// M-10: Leaflet CSS+JS (~180KB gzipped) is only injected when the map
// container scrolls into the viewport, saving bandwidth on every page visit.
const LEAFLET_CSS = 'https://cdnjs.cloudflare.com/ajax/libs/leaflet/1.9.4/leaflet.min.css';
const LEAFLET_JS  = 'https://cdnjs.cloudflare.com/ajax/libs/leaflet/1.9.4/leaflet.min.js';

function loadLeaflet() {
  return new Promise((resolve, reject) => {
    if (window.L) { resolve(); return; }
    // Inject CSS first (non-blocking)
    if (!document.querySelector(`link[href="${LEAFLET_CSS}"]`)) {
      const link = document.createElement('link');
      link.rel = 'stylesheet';
      link.href = LEAFLET_CSS;
      link.crossOrigin = 'anonymous';
      document.head.appendChild(link);
    }
    // Inject JS and resolve when loaded
    const script = document.createElement('script');
    script.src = LEAFLET_JS;
    script.crossOrigin = 'anonymous';
    script.onload = resolve;
    script.onerror = reject;
    document.head.appendChild(script);
  });
}

function openVirtualTourModal(p) {
  if (!p || !p.virtual_tour_url) return;
  let modal = document.getElementById('virtualTourModal');
  if (!modal) {
    const wrap = document.createElement('div');
    wrap.innerHTML = `
      <div id="virtualTourModal" class="vt-modal" role="dialog" aria-modal="true" aria-labelledby="vtModalAddress" style="display:none;position:fixed;top:0;left:0;right:0;bottom:0;z-index:99999;align-items:center;justify-content:center">
        <div id="vtModalBackdrop" style="position:absolute;inset:0;background:rgba(15,23,42,0.85);backdrop-filter:blur(8px);-webkit-backdrop-filter:blur(8px)"></div>
        <div id="vtModalDialog" class="vt-modal-dialog" style="position:relative;width:94vw;max-width:1100px;height:82vh;background:#0f172a;border:1px solid rgba(255,255,255,0.12);border-radius:18px;box-shadow:0 25px 50px -12px rgba(0,0,0,0.5);display:flex;flex-direction:column;overflow:hidden;z-index:1">
          <div style="display:flex;align-items:center;justify-content:space-between;padding:14px 20px;border-bottom:1px solid rgba(255,255,255,0.08);background:#090d16">
            <div style="display:flex;align-items:center;gap:10px">
              <span style="display:inline-flex;align-items:center;justify-content:center;width:32px;height:32px;border-radius:8px;background:rgba(2,132,199,0.2);color:#38bdf8;font-size:15px"><i class="fas fa-cube"></i></span>
              <div>
                <div style="font-size:11px;font-weight:700;text-transform:uppercase;letter-spacing:0.06em;color:#38bdf8">Interactive 3D Virtual Walkthrough</div>
                <div id="vtModalAddress" style="font-size:14px;font-weight:600;color:#f8fafc">Property Tour</div>
              </div>
            </div>
            <div style="display:flex;align-items:center;gap:8px">
              <button id="vtFullscreenBtn" type="button" aria-label="Toggle Fullscreen" style="background:rgba(255,255,255,0.08);border:1px solid rgba(255,255,255,0.12);color:#e2e8f0;padding:6px 12px;border-radius:8px;font-size:12px;cursor:pointer;display:inline-flex;align-items:center;gap:6px">
                <i class="fas fa-expand"></i> Fullscreen
              </button>
              <button id="vtCloseBtn" type="button" aria-label="Close Tour" style="background:rgba(255,255,255,0.08);border:1px solid rgba(255,255,255,0.12);color:#e2e8f0;width:32px;height:32px;border-radius:8px;cursor:pointer;display:inline-flex;align-items:center;justify-content:center;font-size:14px">
                <i class="fas fa-times"></i>
              </button>
            </div>
          </div>
          <div id="vtModalBody" style="flex:1;width:100%;height:100%;position:relative;background:#000"></div>
        </div>
      </div>`;
    document.body.appendChild(wrap.firstElementChild);
    modal = document.getElementById('virtualTourModal');
  }

  const body = document.getElementById('vtModalBody');
  const addrEl = document.getElementById('vtModalAddress');
  const dialog = document.getElementById('vtModalDialog');
  const fullscreenBtn = document.getElementById('vtFullscreenBtn');
  const closeBtn = document.getElementById('vtCloseBtn');
  const backdrop = document.getElementById('vtModalBackdrop');
  if (!modal || !body) return;

  const url = String(p.virtual_tour_url).trim();
  if (addrEl) addrEl.textContent = `${p.address || ''}${p.city ? ', ' + p.city : ''}`;

  let playerHtml = '';
  // Check provider
  if (/youtube\.com|youtu\.be/i.test(url)) {
    const ytMatch = url.match(/(?:youtu\.be\/|v\/|u\/\w\/|embed\/|watch\?v=|\&v=)([^#\&\?]*)/);
    const ytId = (ytMatch && ytMatch[1]?.length === 11) ? ytMatch[1] : '';
    playerHtml = `<iframe src="https://www.youtube-nocookie.com/embed/${ytId}?autoplay=1&rel=0&modestbranding=1" allow="accelerometer; autoplay; clipboard-write; encrypted-media; gyroscope; picture-in-picture; web-share" allowfullscreen style="width:100%;height:100%;border:0"></iframe>`;
  } else if (/vimeo\.com/i.test(url)) {
    const vmMatch = url.match(/vimeo\.com\/(?:channels\/(?:\w+\/)?|groups\/([^\/]*)\/videos\/|album\/(\d+)\/video\/|video\/|)(\d+)/);
    const vmId = vmMatch ? vmMatch[3] : '';
    playerHtml = `<iframe src="https://player.vimeo.com/video/${vmId}?autoplay=1&title=0&byline=0&portrait=0" allow="autoplay; fullscreen; picture-in-picture" allowfullscreen style="width:100%;height:100%;border:0"></iframe>`;
  } else if (/\.(mp4|webm|mov)(\?.*)?$/i.test(url)) {
    playerHtml = `<video src="${esc(url)}" controls autoplay playsinline style="width:100%;height:100%;object-fit:contain;background:#000"></video>`;
  } else if (/matterport\.com/i.test(url)) {
    playerHtml = `<iframe src="${esc(url)}" allow="fullscreen; xr-spatial-tracking" allowfullscreen style="width:100%;height:100%;border:0"></iframe>`;
  } else if (/insidemaps\.com/i.test(url)) {
    playerHtml = `<iframe src="${esc(url)}" allow="fullscreen; xr-spatial-tracking" allowfullscreen style="width:100%;height:100%;border:0"></iframe>`;
  } else if (/zillow\.com\/(view-3d-home|view-imx)/i.test(url)) {
    // Clean embed for Zillow 3D / IMX walkthroughs
    let embedUrl = url;
    if (!embedUrl.includes('hidePhotos=')) {
      embedUrl += (embedUrl.includes('?') ? '&' : '?') + 'hidePhotos=true&initialViewType=pano';
    }
    playerHtml = `<iframe src="${esc(embedUrl)}" allow="fullscreen; accelerometer; gyroscope; spatial-tracking" allowfullscreen style="width:100%;height:100%;border:0"></iframe>`;
  } else {
    // Generic secure iframe fallback
    playerHtml = `<iframe src="${esc(url)}" allow="fullscreen; accelerometer; gyroscope; spatial-tracking" allowfullscreen style="width:100%;height:100%;border:0"></iframe>`;
  }

  body.innerHTML = playerHtml;
  modal.style.display = 'flex';
  modal.setAttribute('aria-hidden', 'false');
  document.body.style.overflow = 'hidden';

  function closeModal() {
    modal.style.display = 'none';
    modal.setAttribute('aria-hidden', 'true');
    body.innerHTML = '';
    document.body.style.overflow = '';
    if (dialog) dialog.classList.remove('fullscreen');
  }

  if (closeBtn) closeBtn.onclick = closeModal;
  if (backdrop) backdrop.onclick = closeModal;
  if (fullscreenBtn) {
    fullscreenBtn.onclick = () => {
      if (dialog) dialog.classList.toggle('fullscreen');
    };
  }

  const keyHandler = (e) => {
    if (e.key === 'Escape') {
      closeModal();
      document.removeEventListener('keydown', keyHandler);
    }
  };
  document.addEventListener('keydown', keyHandler);
}

function _buildPropertyMarkerIcon(p, dark) {
  const markerBg = dark ? '#1f1812' : '#0f172a';
  const markerColor = '#f5f1e8';
  const markerBorder = dark ? '2px solid #f4d27a' : '2px solid #ffffff';
  const markerShadow = dark ? '0 4px 16px rgba(0,0,0,0.55)' : '0 4px 14px rgba(0,0,0,0.35)';
  const iconColor = dark ? '#f4d27a' : '#38bdf8';
  return L.divIcon({
    className: '',
    html: `<div style="background:${markerBg};color:${markerColor};padding:6px 14px;border-radius:24px;font-weight:800;font-size:12px;font-family:'Plus Jakarta Sans',sans-serif;white-space:nowrap;border:${markerBorder};box-shadow:${markerShadow};display:inline-flex;align-items:center;gap:6px;cursor:pointer"><i class="fas fa-home" style="font-size:10px;color:${iconColor}"></i> ${p.monthly_rent != null ? '$' + Number(p.monthly_rent).toLocaleString() + '/mo' : 'Available'}</div>`,
    iconAnchor: [50, 16], iconSize: [100, 32]
  });
}

function _applyMapTheme() {
  if (!_propertyMap || !window.L) return;
  const dark = isDarkTheme();
  const mapEl = document.getElementById('propertyMiniMap');
  if (mapEl) mapEl.classList.toggle('cp-map-dark', dark);
  const tileUrl = 'https://server.arcgisonline.com/ArcGIS/rest/services/World_Street_Map/MapServer/tile/{z}/{y}/{x}';
  const attribution = 'Tiles &copy; Esri &mdash; Source: Esri, DeLorme, NAVTEQ';

  if (!_propertyTileLayer) {
    _propertyTileLayer = L.tileLayer(tileUrl, {
      attribution,
      maxZoom: 19
    }).addTo(_propertyMap);
  }

  if (_propertyMarker && _propertyMapData) {
    _propertyMarker.setIcon(_buildPropertyMarkerIcon(_propertyMapData, dark));
  }
}

function _initLeafletMap(p) {
  injectEnrichmentStyles();
  const container = document.getElementById('mapContainer');
  const lat = parseFloat(p.lat);
  const lng = parseFloat(p.lng);
  if (isNaN(lat) || isNaN(lng)) return;

  container.innerHTML = '<div id="propertyMiniMap" style="width:100%;height:100%"></div>';
  const map = L.map('propertyMiniMap', { zoomControl: true, scrollWheelZoom: false, touchZoom: true }).setView([lat, lng], 15);
  _propertyMap = map;
  _propertyMapData = p;
  _propertyLatLng = [lat, lng];

  const isDark = isDarkTheme();
  _applyMapTheme();

  const icon = _buildPropertyMarkerIcon(p, isDark);

  const popupHtml = `
    <div class="cp-map-popup">
      <div class="cp-map-popup-title">${esc(p.title || p.address)}</div>
      <div class="cp-map-popup-sub">${esc(p.address)}, ${esc(p.city)}, ${esc(p.state)}</div>
      <div class="cp-map-popup-meta">
        <span class="cp-map-popup-tag">Map location</span>
        ${p.monthly_rent ? `<span class="cp-map-popup-price">$${Number(p.monthly_rent).toLocaleString()}/mo</span>` : ''}
      </div>
    </div>
  `;
  _propertyMarker = L.marker([lat, lng], { icon }).addTo(map).bindPopup(popupHtml);
  if (_locationSnapshot) _renderNearbyMapMarkers(_locationSnapshot);

  if (!_mapThemeObserver) {
    _mapThemeObserver = new MutationObserver(() => _applyMapTheme());
    _mapThemeObserver.observe(document.documentElement, { attributes: true, attributeFilter: ['data-theme'] });
    if (window.matchMedia) {
      const mq = window.matchMedia('(prefers-color-scheme: dark)');
      if (mq.addEventListener) mq.addEventListener('change', () => _applyMapTheme());
    }
  }

  // Wire up "Open in Maps" button with OS-aware deep link
  const mapAddr = encodeURIComponent(`${p.address}, ${p.city}, ${p.state} ${p.zip || ''}`);
  const isIOS = /iPad|iPhone|iPod/.test(navigator.userAgent) ||
                (navigator.platform === 'MacIntel' && navigator.maxTouchPoints > 1);
  const mapsUrl = isIOS
    ? `maps://maps.apple.com/?q=${mapAddr}`
    : `https://maps.google.com/maps?q=${mapAddr}`;
  const openBtn = document.getElementById('mapOpenBtn');
  if (openBtn) { openBtn.href = mapsUrl; openBtn.style.display = 'inline-flex'; }

}

let _nearbyMarkersByKey = new Map();
const NEARBY_COLORS = {
  school: '#2563eb',
  park: '#16a34a',
  shopping: '#d97706',
  healthcare: '#dc2626',
  transit: '#7c3aed',
};

function _placeDomKey(place) {
  return String(place?.id || `${place?.category || ''}|${place?.name || ''}|${place?.lat || ''}`);
}

function _renderNearbyMapMarkers(snapshot, filterCategory = 'all', fitBounds = true) {
  if (!_propertyMap || !window.L || !Array.isArray(snapshot?.places)) return;
  if (_nearbyMarkerLayer) _nearbyMarkerLayer.remove();
  if (_nearbyLegendControl) _nearbyLegendControl.remove();
  _nearbyMarkerLayer = L.layerGroup();
  _nearbyMarkersByKey = new Map();
  const colors = NEARBY_COLORS;
  const visiblePlaces = filterCategory && filterCategory !== 'all'
    ? snapshot.places.filter((place) => place.category === filterCategory)
    : snapshot.places;
  visiblePlaces.forEach((place) => {
    const lat = Number(place.lat);
    const lng = Number(place.lng);
    if (!Number.isFinite(lat) || !Number.isFinite(lng)) return;
    const marker = L.circleMarker([lat, lng], {
      radius: 8,
      color: '#fff',
      weight: 2,
      fillColor: colors[place.category] || '#475569',
      fillOpacity: 0.95,
    });
    const distance = _formatStraightLineDistance(place.distance_m);
    const ratingPart = (place.rating != null && Number.isFinite(Number(place.rating)))
      ? ` · ★ ${Number(place.rating).toFixed(1)}${place.user_ratings_total ? ` (${Number(place.user_ratings_total).toLocaleString()})` : ''}`
      : '';
    marker.bindPopup(`
      <div class="cp-map-popup">
        <div class="cp-map-popup-title">${esc(place.name)}</div>
        <div class="cp-map-popup-sub">${esc(_nearbyCategoryLabel(place.category))} · about ${esc(distance)} direct distance${esc(ratingPart)}</div>
      </div>
    `);
    marker.addTo(_nearbyMarkerLayer);
    _nearbyMarkersByKey.set(_placeDomKey(place), marker);
  });
  _nearbyMarkerLayer.addTo(_propertyMap);

  const categories = [...new Set(visiblePlaces.map((place) => place.category).filter((category) => colors[category]))];
  if (categories.length) {
    _nearbyLegendControl = L.control({ position: 'bottomright' });
    _nearbyLegendControl.onAdd = () => {
      const legend = L.DomUtil.create('div', 'cp-map-legend');
      legend.setAttribute('aria-label', 'Nearby map marker legend');
      legend.innerHTML = categories.map((category) => `
        <div class="cp-map-legend-item">
          <span class="cp-map-legend-dot" style="background:${colors[category]}"></span>
          <span class="cp-map-legend-label">${esc(_nearbyCategoryLabel(category))}</span>
        </div>`).join('');
      return legend;
    };
    _nearbyLegendControl.addTo(_propertyMap);
  }

  if (!fitBounds) return;
  const boundsPoints = visiblePlaces
    .map((place) => [Number(place.lat), Number(place.lng)])
    .filter(([lat, lng]) => Number.isFinite(lat) && Number.isFinite(lng));
  if (_propertyLatLng) boundsPoints.push(_propertyLatLng);
  if (boundsPoints.length > 1) {
    _propertyMap.fitBounds(boundsPoints, { padding: [28, 28], maxZoom: 15 });
  }
}

function _nearbyCategoryLabel(category) {
  return ({
    school: 'School',
    park: 'Park',
    shopping: 'Shopping',
    healthcare: 'Healthcare',
    transit: 'Public transit',
  })[category] || 'Nearby place';
}

function _formatStraightLineDistance(distanceMeters) {
  const meters = Number(distanceMeters);
  if (!Number.isFinite(meters) || meters < 0) return 'distance unavailable';
  const miles = meters / 1609.344;
  return miles < 0.1
    ? `${Math.round(meters * 3.28084 / 10) * 10} ft`
    : `${miles.toFixed(1)} mi`;
}

function _mapAddressCard(p, addr) {
  return `
    <div style="display:flex;flex-direction:column;align-items:center;justify-content:center;height:100%;gap:14px;background:var(--m-surface-2,#f8f9fa);padding:32px 20px;text-align:center">
      <div style="width:52px;height:52px;background:var(--m-brand-pale);border-radius:50%;display:flex;align-items:center;justify-content:center;font-size:22px;color:var(--m-brand)">
        <i class="fas fa-map-marker-alt"></i>
      </div>
      <div>
        <div style="font-weight:700;font-size:1rem;color:var(--m-ink);margin-bottom:4px">${esc(p.address)}</div>
        <div style="color:var(--m-muted);font-size:.875rem">${esc(p.city)}, ${esc(p.state)} ${esc(p.zip||'')}</div>
      </div>
      <a href="https://maps.google.com/maps?q=${addr}" target="_blank" rel="noopener noreferrer"
         style="display:inline-flex;align-items:center;gap:6px;padding:8px 18px;background:var(--m-brand);color:#fff;border-radius:6px;font-size:.82rem;font-weight:600;text-decoration:none">
        <i class="fas fa-map"></i> Open in Google Maps
      </a>
    </div>`;
}

function renderMap(p) {
  const container = document.getElementById('mapContainer');
  if (p.lat && p.lng) {
    const lat = parseFloat(p.lat);
    const lng = parseFloat(p.lng);
    if (!isNaN(lat) && !isNaN(lng)) {
      const observer = new IntersectionObserver((entries, obs) => {
        if (!entries[0].isIntersecting) return;
        obs.disconnect();

        // Load the interactive map only when the map section is near the viewport.
        loadLeaflet()
          .then(() => _initLeafletMap(p))
          .catch((error) => {
            console.warn('[property] Interactive map failed to initialize; showing address card.', error);
            const _errAddr = encodeURIComponent(`${p.address}, ${p.city}, ${p.state} ${p.zip || ''}`);
            container.innerHTML = _mapAddressCard(p, _errAddr);
          });
      }, { rootMargin: '200px' });
      observer.observe(container);
      return;
    }
  }
  // No lat/lng — show address card
  document.getElementById('mapAddressLabel').textContent = `${p.address}, ${p.city}`;
  const _fbAddr = encodeURIComponent(`${p.address}, ${p.city}, ${p.state} ${p.zip || ''}`);
  container.innerHTML = _mapAddressCard(p, _fbAddr);
}

/* ── Gallery Mosaic ── */
function renderGallery(photos) {
  photoIndex = 0;
  const mainImg    = document.getElementById('mosaicMainImg');
  const mosaicMain = document.getElementById('mosaicMain');
  const mosaicSide = document.getElementById('mosaicSide');
  const expandBtn  = document.getElementById('mosaicExpandBtn');
  const mobileCount = document.getElementById('mosaicMobileCount');
  const prevBtn    = document.getElementById('mosaicPrev');
  const nextBtn    = document.getElementById('mosaicNext');

  // Remove skeleton once we have real photos to show
  document.getElementById('gallery').classList.remove('skeleton-loading');

  // Hero image — LCP candidate, load at high priority with srcset for retina
  const heroUrl = photos[0];
  mainImg.src    = CONFIG.img(heroUrl, 'gallery');
  if (CONFIG.IMAGEKIT_URL && heroUrl && heroUrl.startsWith(CONFIG.IMAGEKIT_URL)) {
    mainImg.srcset = `${CONFIG.img(heroUrl, 'card')} 600w, ${CONFIG.img(heroUrl, 'gallery')} 1200w, ${CONFIG.img(heroUrl, 'gallery_2x')} 2400w`;
  } else {
    mainImg.srcset = '';
  }
  mainImg.sizes  = '(max-width: 768px) 100vw, (max-width: 1280px) 65vw, 55vw';
  mainImg.alt    = 'Property photo 1';
  mainImg.setAttribute('referrerpolicy', 'no-referrer');
  mainImg.onerror = function() { this.onerror = null; this.srcset = ''; this.src = '/assets/placeholder-property.jpg'; };

  // LQIP blur-up for hero image — tiny blurred placeholder fades out once full image loads
  const heroLqip = lqipUrl(photos[0]);
  if (heroLqip) {
    const lqBg = document.createElement('div');
    lqBg.className = 'lqip-bg';
    lqBg.style.backgroundImage = `url('${heroLqip}')`;
    mosaicMain.insertBefore(lqBg, mainImg);
    const fadeLqip = () => lqBg.classList.add('faded');
    mainImg.addEventListener('load', fadeLqip, { once: true });
    if (mainImg.complete && mainImg.naturalWidth > 0) fadeLqip();
  }

  mosaicMain.addEventListener('click', () => openLightbox(0));
  mosaicMain.addEventListener('contextmenu', e => e.preventDefault());
  mosaicMain.addEventListener('dragstart', e => e.preventDefault());

  // Side 2×2 grid — use gallery preset for crisp quality, lazy-load each cell
  const sidePanels = photos.slice(1, 5);
  if (sidePanels.length > 0) {
    mosaicSide.innerHTML = sidePanels.map((url, i) => {
      const idx = i + 1;
      const isLast = (i === sidePanels.length - 1) && (photos.length > 5);
      const remaining = photos.length - 5;
      const lqUrl = lqipUrl(url);
      return `
        <div class="mosaic-cell" data-idx="${idx}">
          ${lqUrl ? `<div class="lqip-bg" style="background-image:url('${lqUrl}')"></div>` : ''}
          <img src="${CONFIG.img(url,'gallery')}"
               srcset="${CONFIG.img(url,'gallery')} 1x, ${CONFIG.img(url,'gallery_2x')} 2x"
               sizes="(max-width: 768px) 50vw, 25vw"
               alt="Property photo ${idx+1}"
               loading="${i === 0 ? 'eager' : 'lazy'}"
               ${i === 0 ? 'fetchpriority="high"' : ''}
               referrerpolicy="no-referrer"
               decoding="async">
          ${isLast ? `
            <div class="mosaic-cell-overlay">
              <span class="mosaic-overlay-icon"><i class="fas fa-images"></i></span>
              <span class="mosaic-overlay-label">+${remaining} more</span>
            </div>` : ''}
        </div>`;
    }).join('');
    // Adjust grid so there are never empty black cells
    if (sidePanels.length === 1) {
      mosaicSide.style.gridTemplateColumns = '1fr';
      mosaicSide.style.gridTemplateRows = '1fr';
    } else if (sidePanels.length === 2) {
      mosaicSide.style.gridTemplateColumns = '1fr';
      mosaicSide.style.gridTemplateRows = '1fr 1fr';
    } else if (sidePanels.length === 3) {
      mosaicSide.style.gridTemplateColumns = 'repeat(2, 1fr)';
      mosaicSide.style.gridTemplateRows = '1fr 1fr';
      const cells = mosaicSide.querySelectorAll('.mosaic-cell');
      if (cells[2]) cells[2].style.gridColumn = '1 / -1';
    }
    // 4 panels: default 2×2 layout from CSS
    // Fade out each cell's LQIP placeholder once its image loads;
    // wire CSP-safe onerror via JS (not HTML attribute — blocked by nonce CSP)
    mosaicSide.querySelectorAll('.mosaic-cell').forEach(cell => {
      cell.addEventListener('click', () => openLightbox(parseInt(cell.dataset.idx)));
      cell.addEventListener('contextmenu', e => e.preventDefault());
      cell.addEventListener('dragstart', e => e.preventDefault());
      const img = cell.querySelector('img');
      const bg  = cell.querySelector('.lqip-bg');
      if (img) {
        img.onerror = function() { this.onerror = null; this.srcset = ''; this.src = '/assets/placeholder-property.jpg'; };
        if (bg) {
          const fadeBg = () => bg.classList.add('faded');
          img.addEventListener('load', fadeBg, { once: true });
          if (img.complete && img.naturalWidth > 0) fadeBg();
        }
      }
    });
  } else {
    mosaicSide.style.display = 'none';
    document.getElementById('gallery').style.gridTemplateColumns = '1fr';
  }

  if (expandBtn) {
    expandBtn.innerHTML = `<i class="fas fa-images"></i> <span class="mosaic-expand-label">See All Photos</span> <span class="mosaic-photo-count">${photos.length}</span>`;
    expandBtn.addEventListener('click', (e) => {
      e.stopPropagation();
      openLightbox(0, true);
    });
  }

  if (mobileCount) mobileCount.textContent = `1 / ${photos.length}`;
  prevBtn.addEventListener('click', () => showPhoto((photoIndex - 1 + photos.length) % photos.length));
  nextBtn.addEventListener('click', () => showPhoto((photoIndex + 1) % photos.length));

  // Touch swipe on mosaic (mobile carousel) — velocity-aware
  let touchX = 0, touchT = 0;
  mosaicMain.addEventListener('touchstart', e => {
    touchX = e.touches[0].clientX;
    touchT = Date.now();
  }, { passive: true });
  mosaicMain.setAttribute('tabindex', '0');
  mosaicMain.addEventListener('keydown', e => {
    if (e.key === 'ArrowLeft') { e.preventDefault(); showPhoto((photoIndex - 1 + photos.length) % photos.length); }
    else if (e.key === 'ArrowRight') { e.preventDefault(); showPhoto((photoIndex + 1) % photos.length); }
  });
  mosaicMain.addEventListener('touchend', e => {
    const diff = touchX - e.changedTouches[0].clientX;
    const dt   = Date.now() - touchT;
    const vel  = Math.abs(diff) / dt; // px/ms
    if (Math.abs(diff) > 30 || vel > 0.3) {
      showPhoto((photoIndex + (diff > 0 ? 1 : -1) + photos.length) % photos.length);
    }
  }, { passive: true });

  // Keyboard — lightbox arrows + escape + space + fullscreen
  document.addEventListener('keydown', e => {
    const lb = document.getElementById('lightbox');
    if (lb && lb.classList.contains('open')) {
      if (e.key === 'ArrowLeft')  { e.preventDefault(); lightboxNav(-1); }
      else if (e.key === 'ArrowRight') { e.preventDefault(); lightboxNav(1); }
      else if (e.key === ' ') { e.preventDefault(); lightboxNav(1); }
      else if (e.key === 'f' || e.key === 'F') {
        if (!document.fullscreenElement) {
          lb.requestFullscreen?.().catch(() => {});
        } else {
          document.exitFullscreen?.().catch(() => {});
        }
      }
      else if (e.key === 'Escape') closeLightbox();
    }
  });

  document.getElementById('galleryExpand').addEventListener('click', () => openLightbox(photoIndex));

  // Build thumbnail strip
  buildGalleryStrip(photos);
}

/* ── Thumbnail Strip ── */
function buildGalleryStrip(photos) {
  const strip = document.getElementById('galleryStrip');
  if (!strip) return;
  if (photos.length < 2) { strip.style.display = 'none'; return; }

  strip.innerHTML = photos.map((url, i) => `
    <button class="gallery-strip-thumb${i === 0 ? ' active' : ''}"
            data-idx="${i}" role="listitem"
            aria-label="View photo ${i + 1}" aria-pressed="${i === 0 ? 'true' : 'false'}">
      <img src="${CONFIG.img(url, 'strip')}"
           srcset="${CONFIG.img(url, 'strip')} 1x, ${CONFIG.img(url, 'thumb')} 2x"
           alt="Photo ${i + 1}"
           loading="${i < 5 ? 'eager' : 'lazy'}"
           referrerpolicy="no-referrer"
           decoding="async">
    </button>`).join('');

  strip.querySelectorAll('.gallery-strip-thumb').forEach(btn => {
    btn.addEventListener('click', () => showPhoto(parseInt(btn.dataset.idx)));
  });
}

function syncStripActive(idx) {
  const thumbs = document.querySelectorAll('.gallery-strip-thumb');
  thumbs.forEach((t, i) => {
    const active = i === idx;
    t.classList.toggle('active', active);
    t.setAttribute('aria-pressed', active ? 'true' : 'false');
  });
  const activeThumb = document.querySelector('.gallery-strip-thumb.active');
  if (activeThumb) {
    activeThumb.scrollIntoView({ behavior: 'smooth', block: 'nearest', inline: 'center' });
  }
}

function showPhoto(idx) {
  photoIndex = idx;
  const mainImg = document.getElementById('mosaicMainImg');
  mainImg.style.opacity = '0';
  mainImg.style.transition = 'opacity 150ms';
  setTimeout(() => {
    const curUrl = allPhotos[idx];
    mainImg.src = CONFIG.img(curUrl, 'gallery');
    if (CONFIG.IMAGEKIT_URL && curUrl && curUrl.startsWith(CONFIG.IMAGEKIT_URL)) {
      mainImg.srcset = `${CONFIG.img(curUrl, 'card')} 600w, ${CONFIG.img(curUrl, 'gallery')} 1200w, ${CONFIG.img(curUrl, 'gallery_2x')} 2400w`;
    } else {
      mainImg.srcset = '';
    }
    mainImg.alt    = `Property photo ${idx + 1}`;
    mainImg.style.opacity = '1';
  }, 150);
  const mobileCount = document.getElementById('mosaicMobileCount');
  if (mobileCount) mobileCount.textContent = `${idx + 1} / ${allPhotos.length}`;
  syncStripActive(idx);
}

/* ── Lightbox ── */
let lightboxThumbsBuilt = false;
let _lbOpener = null;  // element that opened the lightbox — restored on close

// Focus trap — keep keyboard navigation inside the lightbox while open
function _lbFocusTrap(e) {
  const lb = document.getElementById('lightbox');
  if (!lb.classList.contains('open')) return;
  const focusable = lb.querySelectorAll(
    'button, [href], input, select, textarea, [tabindex]:not([tabindex="-1"])'
  );
  const first = focusable[0];
  const last  = focusable[focusable.length - 1];
  if (e.key === 'Tab') {
    if (e.shiftKey) {
      if (document.activeElement === first) { e.preventDefault(); last.focus(); }
    } else {
      if (document.activeElement === last)  { e.preventDefault(); first.focus(); }
    }
  }
}

function openLightbox(idx, openInGridView = false) {
  _lbOpener = document.activeElement;
  const lb = document.getElementById('lightbox');
  if (!lb) return;
  lb.classList.add('open');
  document.body.style.overflow = 'hidden';

  // Set property title and address meta in header
  if (currentProperty) {
    const titleEl = document.getElementById('lightboxPropTitle');
    const addrEl  = document.getElementById('lightboxPropAddr');
    if (titleEl) titleEl.textContent = currentProperty.title || 'Property Photos';
    if (addrEl)  addrEl.textContent  = `${currentProperty.address || ''}, ${currentProperty.city || ''}, ${currentProperty.state || ''}`;
  }

  if (!lightboxThumbsBuilt) {
    buildLightboxThumbs();
    buildLightboxGrid();
    lightboxThumbsBuilt = true;
  }

  if (openInGridView) {
    setLightboxViewMode('grid');
  } else {
    setLightboxViewMode('stage');
    lightboxShow(idx);
  }

  document.addEventListener('keydown', _lbFocusTrap);
  requestAnimationFrame(() => document.getElementById('lightboxClose')?.focus());
}

function closeLightbox() {
  const lb = document.getElementById('lightbox');
  if (!lb) return;
  lb.classList.remove('open');
  document.body.style.overflow = '';
  document.removeEventListener('keydown', _lbFocusTrap);
  if (_lbOpener && typeof _lbOpener.focus === 'function') _lbOpener.focus();
  _lbOpener = null;
}

let _lbViewMode = 'stage'; // 'stage' | 'grid'

function setLightboxViewMode(mode) {
  _lbViewMode = mode;
  const stageEl   = document.getElementById('lightboxStage');
  const thumbsEl  = document.getElementById('lightboxThumbs');
  const gridEl    = document.getElementById('lightboxGridView');
  const toggleBtn = document.getElementById('lbToggleGrid');
  const toggleTxt = document.getElementById('lbToggleGridText');

  if (mode === 'grid') {
    if (stageEl)  stageEl.style.display  = 'none';
    if (thumbsEl) thumbsEl.style.display = 'none';
    if (gridEl)   gridEl.style.display   = 'block';
    if (toggleTxt) toggleTxt.textContent = 'Single Photo';
    if (toggleBtn) {
      toggleBtn.classList.add('active');
      toggleBtn.innerHTML = '<i class="fas fa-image"></i> <span id="lbToggleGridText">Single Photo</span>';
    }
  } else {
    if (stageEl)  stageEl.style.display  = 'flex';
    if (thumbsEl) thumbsEl.style.display = 'flex';
    if (gridEl)   gridEl.style.display   = 'none';
    if (toggleTxt) toggleTxt.textContent = 'All Photos';
    if (toggleBtn) {
      toggleBtn.classList.remove('active');
      toggleBtn.innerHTML = '<i class="fas fa-th"></i> <span id="lbToggleGridText">All Photos</span>';
    }
  }
}

function buildLightboxThumbs() {
  const thumbsEl = document.getElementById('lightboxThumbs');
  if (!thumbsEl || !allPhotos.length) return;
  thumbsEl.innerHTML = allPhotos.map((url, i) =>
    `<button type="button" class="lightbox-thumb" data-idx="${i}" aria-label="View photo ${i + 1}">
      <img src="${CONFIG.img(url, 'thumb')}" alt="" loading="lazy" referrerpolicy="no-referrer" decoding="async">
    </button>`
  ).join('');
  thumbsEl.querySelectorAll('.lightbox-thumb').forEach(btn => {
    btn.addEventListener('click', () => {
      setLightboxViewMode('stage');
      lightboxShow(parseInt(btn.dataset.idx));
    });
  });
}

function buildLightboxGrid() {
  const container = document.getElementById('lightboxGridContainer');
  if (!container || !allPhotos.length) return;
  container.innerHTML = allPhotos.map((url, i) => `
    <div class="lightbox-grid-item" data-idx="${i}">
      <img src="${CONFIG.img(url, 'gallery')}" alt="Property photo ${i + 1}" loading="lazy" referrerpolicy="no-referrer" decoding="async">
      <div class="lightbox-grid-badge">${i + 1} of ${allPhotos.length}</div>
    </div>
  `).join('');

  container.querySelectorAll('.lightbox-grid-item').forEach(item => {
    item.addEventListener('click', () => {
      const idx = parseInt(item.dataset.idx, 10);
      setLightboxViewMode('stage');
      lightboxShow(idx);
    });
  });
}

let _lbNavDir = 0;  // -1 = prev, 1 = next, 0 = direct click

function lightboxShow(idx) {
  photoIndex = idx;
  const wrap    = document.getElementById('lightboxImgWrap');
  const img     = document.getElementById('lightboxImg');
  const spinner = document.getElementById('lbSpinner');
  const lqipBg  = document.getElementById('lbLqipBg');

  if (!img) return;

  // Directional slide-out animation on previous image
  if (_lbNavDir !== 0 && wrap) {
    const outClass = _lbNavDir > 0 ? 'slide-out-left' : 'slide-out-right';
    wrap.classList.remove('slide-in-left', 'slide-in-right', 'slide-out-left', 'slide-out-right');
    wrap.classList.add(outClass);
  }

  const slideInClass = _lbNavDir > 0 ? 'slide-in-left' : _lbNavDir < 0 ? 'slide-in-right' : null;

  // Show LQIP blur-up while the full image loads
  if (lqipBg) {
    const lqip = lqipUrl(allPhotos[idx]);
    if (lqip) {
      lqipBg.style.backgroundImage = `url('${lqip}')`;
      lqipBg.classList.remove('faded');
      lqipBg.classList.add('visible');
    } else {
      lqipBg.classList.remove('visible');
    }
  }

  setTimeout(() => {
    // Hide image and show spinner while new src loads
    img.classList.add('loading');
    if (spinner) spinner.classList.add('visible');

    if (wrap) wrap.classList.remove('slide-in-left', 'slide-in-right', 'slide-out-left', 'slide-out-right');

    // Full-quality lightbox image with srcset for retina screens
    const newSrc = CONFIG.img(allPhotos[idx], 'lightbox');
    img.src    = newSrc;
    const isIk = CONFIG.IMAGEKIT_URL && allPhotos[idx] && allPhotos[idx].startsWith(CONFIG.IMAGEKIT_URL);
    img.srcset = isIk ? `${CONFIG.img(allPhotos[idx], 'gallery')} 1200w, ${CONFIG.img(allPhotos[idx], 'gallery_2x')} 2400w, ${CONFIG.img(allPhotos[idx], 'lightbox')} 4000w` : '';
    img.sizes  = '100vw';
    img.alt    = `Property photo ${idx + 1}`;
    img.setAttribute('referrerpolicy', 'no-referrer');

    const reveal = () => {
      img.classList.remove('loading');
      if (spinner) spinner.classList.remove('visible');
      // Fade out the LQIP once the real image has loaded
      if (lqipBg) { lqipBg.classList.add('faded'); }
      if (slideInClass && wrap) {
        wrap.classList.add(slideInClass);
        const cleanup = () => { wrap.classList.remove(slideInClass); wrap.removeEventListener('animationend', cleanup); };
        wrap.addEventListener('animationend', cleanup, { once: true });
      }
      // Preload surrounding images for instant navigation
      preloadLightboxAdjacentImages(idx);
    };

    if (img.complete && img.naturalWidth > 0) {
      reveal();
    } else {
      img.addEventListener('load',  reveal, { once: true });
      img.addEventListener('error', () => {
        img.src    = '/assets/placeholder-property.jpg';
        img.srcset = '';
        reveal();
      }, { once: true });
    }
  }, _lbNavDir !== 0 ? 120 : 0);

  const counterEl = document.getElementById('lightboxCounter');
  if (counterEl) {
    const meta = currentProperty?._sorted_photos?.[idx];
    const cap = (meta?.caption || meta?.room_label || '').trim();
    counterEl.textContent = cap ? `${idx + 1} / ${allPhotos.length} — ${cap}` : `${idx + 1} / ${allPhotos.length}`;
  }

  // Sync lightbox filmstrip
  document.querySelectorAll('.lightbox-thumb').forEach((t, i) => {
    t.classList.toggle('active', i === idx);
  });
  const activeThumb = document.querySelector('.lightbox-thumb.active');
  if (activeThumb) {
    activeThumb.scrollIntoView({ behavior: 'smooth', block: 'nearest', inline: 'center' });
  }

  // Also sync the main page thumbnail strip so it tracks lightbox navigation
  syncStripActive(idx);
}

function lightboxNav(dir) {
  if (_lbViewMode === 'grid') {
    setLightboxViewMode('stage');
  }
  _lbNavDir = dir;
  lightboxShow((photoIndex + dir + allPhotos.length) % allPhotos.length);
  _lbNavDir = 0;
}

/* Lightbox swipe support — velocity-aware */
(function() {
  let lbTouchX = 0, lbTouchT = 0;
  const lb = document.getElementById('lightbox');
  if (!lb) return;
  lb.addEventListener('touchstart', e => {
    if (_lbViewMode === 'grid') return;
    lbTouchX = e.touches[0].clientX;
    lbTouchT = Date.now();
  }, { passive: true });
  lb.addEventListener('touchend', e => {
    if (_lbViewMode === 'grid') return;
    const diff = lbTouchX - e.changedTouches[0].clientX;
    const dt   = Date.now() - lbTouchT;
    const vel  = Math.abs(diff) / dt; // px/ms
    if (Math.abs(diff) > 30 || vel > 0.3) lightboxNav(diff > 0 ? 1 : -1);
  }, { passive: true });
})();

document.getElementById('lightboxClose')?.addEventListener('click', closeLightbox);
document.getElementById('lightboxPrev')?.addEventListener('click', () => lightboxNav(-1));
document.getElementById('lightboxNext')?.addEventListener('click', () => lightboxNav(1));
document.getElementById('lbToggleGrid')?.addEventListener('click', () => {
  setLightboxViewMode(_lbViewMode === 'grid' ? 'stage' : 'grid');
});
document.getElementById('lightbox')?.addEventListener('click', e => {
  if (e.target === document.getElementById('lightbox') ||
      e.target === document.getElementById('lightboxImgWrap')) closeLightbox();
});

/* ── Lightbox gestures: pinch-to-zoom, double-tap to zoom, wheel zoom ── */
(function initLightboxGestures() {
  const wrap = document.getElementById('lightboxImgWrap');
  const img  = document.getElementById('lightboxImg');
  if (!wrap || !img) return;

  let lastTap = 0;
  let startDist = 0;
  let baseScale = 1;
  let currScale = 1;
  let translateX = 0, translateY = 0;
  let lastX = 0, lastY = 0;
  let isPanning = false;

  function applyTransform() {
    img.style.transform = `translate(${translateX}px, ${translateY}px) scale(${currScale})`;
  }
  function clampTranslateValues() {
    // Temporarily remove transform to measure base rendered size
    const prev = img.style.transform;
    img.style.transform = '';
    const baseRect = img.getBoundingClientRect();
    img.style.transform = prev;
    const baseW = baseRect.width || wrap.clientWidth;
    const baseH = baseRect.height || wrap.clientHeight;
    const displayW = baseW * currScale;
    const displayH = baseH * currScale;
    const maxX = Math.max(0, (displayW - baseW) / 2);
    const maxY = Math.max(0, (displayH - baseH) / 2);
    const clampedX = Math.max(-maxX, Math.min(maxX, translateX));
    const clampedY = Math.max(-maxY, Math.min(maxY, translateY));
    return { clampedX, clampedY, maxX, maxY };
  }
  function resetTransform() {
    currScale = 1; translateX = 0; translateY = 0; img.style.transform = ''; img.style.transformOrigin = '50% 50%';
    wrap.classList.remove('zoomable'); wrap.classList.remove('grabbing');
  }

  function getDist(t0, t1) { const dx = t0.clientX - t1.clientX; const dy = t0.clientY - t1.clientY; return Math.hypot(dx, dy); }

  // Create zoom hint overlay (once)
  let zoomHint = document.querySelector('.zoom-hint');
  if (!zoomHint) {
    zoomHint = document.createElement('div');
    zoomHint.className = 'zoom-hint';
    zoomHint.textContent = 'Pinch to zoom • Drag to pan';
    wrap.appendChild(zoomHint);
  }
  function showZoomHint() { zoomHint.classList.add('visible'); clearTimeout(zoomHint._t); zoomHint._t = setTimeout(() => zoomHint.classList.remove('visible'), 1800); }

  // Touchstart: double-tap detection + pinch start + pan start
  wrap.addEventListener('touchstart', function (e) {
    if (e.touches.length === 1) {
      const now = Date.now();
      if (now - lastTap < 300) {
        // double-tap toggle
        const t = e.touches[0];
        const rect = img.getBoundingClientRect();
        const ox = ((t.clientX - rect.left) / rect.width) * 100;
        const oy = ((t.clientY - rect.top) / rect.height) * 100;
        if (currScale > 1.05) {
          resetTransform();
        } else {
          currScale = 2; img.style.transformOrigin = `${ox}% ${oy}%`;
          applyTransform(); wrap.classList.add('zoomable'); showZoomHint();
        }
        lastTap = 0;
        e.preventDefault();
        return;
      } else lastTap = now;

      // start pan candidate
      if (currScale > 1.01) {
        isPanning = true; lastX = e.touches[0].clientX; lastY = e.touches[0].clientY; wrap.classList.add('zoomable'); wrap.classList.remove('grabbing');
      }
    }
    if (e.touches.length === 2) {
      // pinch start
      startDist = getDist(e.touches[0], e.touches[1]);
      baseScale = currScale || 1;
      const rect = img.getBoundingClientRect();
      const cx = (e.touches[0].clientX + e.touches[1].clientX) / 2;
      const cy = (e.touches[0].clientY + e.touches[1].clientY) / 2;
      const ox = ((cx - rect.left) / rect.width) * 100;
      const oy = ((cy - rect.top) / rect.height) * 100;
      img.style.transformOrigin = `${ox}% ${oy}%`;
      img.style.transition = 'transform 0s';
    }
  }, { passive: false });

  wrap.addEventListener('touchmove', function (e) {
    if (e.touches.length === 2) {
      const d = getDist(e.touches[0], e.touches[1]);
      const scale = Math.max(1, Math.min(4, baseScale * (d / startDist)));
      currScale = scale;
      // When resizing, keep translate within reasonable limits
      applyTransform(); showZoomHint(); e.preventDefault();
    } else if (e.touches.length === 1 && isPanning) {
      const dx = e.touches[0].clientX - lastX; const dy = e.touches[0].clientY - lastY;
      lastX = e.touches[0].clientX; lastY = e.touches[0].clientY;
      translateX += dx; translateY += dy;
      applyTransform(); wrap.classList.add('grabbing'); e.preventDefault();
    }
  }, { passive: false });

  wrap.addEventListener('touchend', function (e) {
    isPanning = false; wrap.classList.remove('grabbing');
    // Clamp and animate back if out-of-bounds
    const { clampedX, clampedY } = clampTranslateValues();
    if (Math.abs(clampedX - translateX) > 0.5 || Math.abs(clampedY - translateY) > 0.5) {
      img.style.transition = 'transform 260ms cubic-bezier(.2,.9,.2,1)';
      translateX = clampedX; translateY = clampedY; applyTransform();
      setTimeout(() => { img.style.transition = ''; }, 300);
    } else if (currScale <= 1.05) {
      resetTransform();
    }
  });

  // Mouse pan (desktop) — click & drag when zoomed
  wrap.addEventListener('pointerdown', function (e) {
    if (e.pointerType === 'mouse' && currScale > 1.01) {
      isPanning = true; lastX = e.clientX; lastY = e.clientY; wrap.setPointerCapture(e.pointerId); wrap.classList.add('grabbing');
    }
  });
  wrap.addEventListener('pointermove', function (e) {
    if (isPanning && e.pointerType === 'mouse') {
      const dx = e.clientX - lastX; const dy = e.clientY - lastY; lastX = e.clientX; lastY = e.clientY; translateX += dx; translateY += dy; applyTransform();
    }
  });
  wrap.addEventListener('pointerup', function (e) {
    if (e.pointerType === 'mouse') {
      isPanning = false; wrap.classList.remove('grabbing');
      const { clampedX, clampedY } = clampTranslateValues();
      if (Math.abs(clampedX - translateX) > 0.5 || Math.abs(clampedY - translateY) > 0.5) {
        img.style.transition = 'transform 260ms cubic-bezier(.2,.9,.2,1)';
        translateX = clampedX; translateY = clampedY; applyTransform();
        setTimeout(() => { img.style.transition = ''; }, 300);
      }
    }
  });

  // Wheel zoom on desktop lightbox
  wrap.addEventListener('wheel', function (e) {
    if (!document.getElementById('lightbox').classList.contains('open')) return;
    const rect = img.getBoundingClientRect();
    const ox = ((e.clientX - rect.left) / rect.width) * 100;
    const oy = ((e.clientY - rect.top) / rect.height) * 100;
    img.style.transformOrigin = `${ox}% ${oy}%`;
    const delta = -e.deltaY * 0.0015;
    currScale = Math.max(1, Math.min(4, (currScale || 1) + delta));
    wrap.classList.toggle('zoomable', currScale > 1.01);
    // After scaling, ensure translate is within bounds
    const { clampedX, clampedY } = clampTranslateValues();
    translateX = clampedX; translateY = clampedY;
    applyTransform(); showZoomHint(); e.preventDefault();
  }, { passive: false });

})();

/* ── Inquiry ── */
document.getElementById('inqMessage').addEventListener('input', function() {
  document.getElementById('inqCharCount').textContent = this.value.length;
});

try {
  const _savedInq = JSON.parse(localStorage.getItem('cp_inquiry_contact') || 'null');
  const _savedApp = JSON.parse(localStorage.getItem('choicePropertiesRentalApp') || 'null');
  const _appFd = _savedApp?.formData || _savedApp || {};
  const _prefName  = _savedInq?.name  || [_appFd['First Name'], _appFd['Last Name']].filter(Boolean).join(' ') || '';
  const _prefEmail = _savedInq?.email || _appFd['Email'] || '';
  const _prefPhone = _savedInq?.phone || _appFd['Phone'] || '';
  const nEl = document.getElementById('inqName'), eEl = document.getElementById('inqEmail'), pEl = document.getElementById('inqPhone');
  if (nEl && !nEl.value && _prefName) nEl.value = _prefName;
  if (eEl && !eEl.value && _prefEmail) eEl.value = _prefEmail;
  if (pEl && !pEl.value && _prefPhone) pEl.value = _prefPhone;
} catch (_) {}
let inquiryCooldown = false;
document.getElementById('sendInquiryBtn').addEventListener('click', async () => {
  if (inquiryCooldown) { showToast('Please wait before sending another message.', 'info'); return; }

  const name    = document.getElementById('inqName').value.trim();
  const email   = document.getElementById('inqEmail').value.trim();
  const phone   = document.getElementById('inqPhone').value.trim();
  const message = document.getElementById('inqMessage').value.trim();
  if (!name || !email || !message) { showToast('Please fill in name, email, and message.', 'error'); return; }
  if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) { showToast('Please enter a valid email address.', 'error'); return; }

  const btn = document.getElementById('sendInquiryBtn');
  btn.disabled = true;
  btn.innerHTML = '<i class="fas fa-spinner fa-pulse"></i> Sending\u2026';

  // Use window.CP.Inquiries.submit() so the edge function fires confirmation + landlord emails.
  const { error } = (window.CP?.Inquiries?.submit)
    ? await window.CP.Inquiries.submit({
        property_id:  currentProperty.id,
        tenant_name:  name,
        tenant_email: email,
        tenant_phone: phone || null,
        message
      })
    : { error: new Error('Inquiries API not ready') };

  if (error) {
    showToast('Failed to send. Please try again.', 'error');
    btn.disabled = false;
    btn.innerHTML = '<i class="fas fa-paper-plane"></i> Send Message';
  } else {
    try { localStorage.setItem('cp_inquiry_contact', JSON.stringify({ name, email, phone })); } catch (_) {}
    showToast('Message sent! The landlord will be in touch soon.', 'success');
    btn.innerHTML = '<i class="fas fa-check"></i> Sent!';
    const confEl = document.getElementById('inqConfirmBanner');
    if (confEl) {
      confEl.style.display = '';
      confEl.innerHTML = '<strong><i class="fas fa-circle-check" style="margin-right:6px"></i>Message sent!</strong> We sent your inquiry for this home to the leasing team. Expect a response at <strong>' + esc(email) + '</strong>.';
    }
    document.getElementById('inqMessage').value = '';
    const ccEl = document.getElementById('inqCharCount');
    if (ccEl) ccEl.textContent = '0';

    // 60-second rate limit cooldown
    inquiryCooldown = true;
    let secs = 60;
    const countdown = setInterval(() => {
      secs--;
      if (secs <= 0) {
        clearInterval(countdown);
        inquiryCooldown = false;
        btn.innerHTML = '<i class="fas fa-paper-plane"></i> Send Message';
        btn.disabled = false;
      } else {
        btn.innerHTML = `<i class="fas fa-clock"></i> Wait ${secs}s`;
      }
    }, 1000);
  }
});

/* ── Detail Tabs ── */
document.getElementById('detailTabs')?.addEventListener('click', e => {
  const tab = e.target.closest('.detail-tab');
  if (!tab || tab.classList.contains('active')) return;
  document.querySelectorAll('.detail-tab').forEach(t => { t.classList.remove('active'); t.setAttribute('aria-selected', 'false'); });
  document.querySelectorAll('.detail-tab-panel').forEach(p => p.classList.remove('active'));
  tab.classList.add('active');
  tab.setAttribute('aria-selected', 'true');
  const panelId = tab.dataset.panel;
  document.getElementById(panelId)?.classList.add('active');
});

/* ── Contact Drawer (mobile) ── */
(function() {
  const contactCard     = document.getElementById('contactCard');
  const drawerOverlay   = document.getElementById('contactDrawerOverlay');
  const mobMsgBtn       = document.getElementById('mobMsgBtn');
  const drawerCloseBtn  = document.getElementById('contactDrawerCloseBtn');

  function openContactDrawer() {
    contactCard?.classList.add('drawer-open');
    drawerOverlay?.classList.add('active');
    document.body.style.overflow = 'hidden';
  }
  function closeContactDrawer() {
    contactCard?.classList.remove('drawer-open');
    drawerOverlay?.classList.remove('active');
    document.body.style.overflow = '';
  }

  mobMsgBtn?.addEventListener('click', openContactDrawer);
  drawerOverlay?.addEventListener('click', closeContactDrawer);
  drawerCloseBtn?.addEventListener('click', closeContactDrawer);
})();

/* ── Share & Save ── */
window.shareProp = () => {
  const propKey = String(currentProperty?.id || propertyId || '').toLowerCase();
  const activeToken = shareToken || window.__CP_ACTIVE_SHARE_TOKEN__ || (propKey ? (function(){ try { return sessionStorage.getItem('cp_share_token_for_' + propKey) || ''; } catch(_){ return ''; } })() : '');
  let shareUrl = `${window.location.origin}/property.html?id=${encodeURIComponent(currentProperty?.id || propertyId)}`;
  if (activeToken) {
    shareUrl += `#share=${encodeURIComponent(activeToken)}`;
  }
  const title = currentProperty?.title || 'Check out this property';
  if (navigator.share) {
    navigator.share({ title, url: shareUrl }).catch(() => {});
  } else if (navigator.clipboard) {
    navigator.clipboard.writeText(shareUrl)
      .then(() => showToast('Listing link copied to clipboard!', 'success'))
      .catch(() => showToast('Could not copy link', 'error'));
  }
};
document.getElementById('shareBtn')?.addEventListener('click', window.shareProp);

async function toggleSave(id, btn) {
  btn.disabled = true;
  try {
    const { saved } = await SavedProperties.toggle(id);
    if (saved) {
      savedIds.add(id);
      updateSaveBtnUI(btn, true);
      showToast('Property saved!', 'success');
    } else {
      savedIds.delete(id);
      updateSaveBtnUI(btn, false);
    }
  } catch(_) {
    // Fallback: localStorage only
    if (savedIds.has(id)) {
      savedIds.delete(id); updateSaveBtnUI(btn, false);
    } else {
      savedIds.add(id); updateSaveBtnUI(btn, true);
      showToast('Property saved!', 'success');
    }
    localStorage.setItem('cp_saved', JSON.stringify([...savedIds]));
  } finally {
    btn.disabled = false;
  }
}

/* ── Admin quick delete handler ───────────────────────────────────────────
   Resilient cascade deletion supporting API client, Supabase RPC, and REST.
   ──────────────────────────────────────────────────────────────────────── */
async function executeAdminDeleteProperty(prop, triggerBtn) {
  if (!prop || !prop.id) return;
  const title = prop.title || 'Untitled';
  const confirmed = await window.CP.UI.confirm(
    `Permanently delete this property?\n\n` +
    `"${title}" and all its photos will be deleted immediately.\n` +
    `This cannot be undone.`,
    { title: 'Delete Property', confirmLabel: 'Delete Permanently', danger: true }
  );
  if (!confirmed) return;

  if (triggerBtn) {
    triggerBtn.disabled = true;
    triggerBtn.innerHTML = '<i class="fas fa-spinner fa-spin"></i> Deleting…';
  }

  try {
    let delRes = null;

    // Tier 1: Authoritative client method
    const clientFn =
      (window.CP?.Properties && typeof window.CP.Properties.deleteCascade === 'function')
        ? window.CP.Properties.deleteCascade.bind(window.CP.Properties)
        : (window.CP && typeof window.CP.deleteCascade === 'function')
          ? window.CP.deleteCascade
          : (window.CP?.Properties && typeof window.CP.Properties.deleteCascadeBulk === 'function')
            ? (x) => window.CP.Properties.deleteCascadeBulk([x])
            : (window.CP && typeof window.CP.deleteCascadeBulk === 'function')
              ? (x) => window.CP.deleteCascadeBulk([x])
              : null;

    if (clientFn) {
      try {
        delRes = await clientFn(prop.id);
      } catch (cErr) {
        console.warn('[executeAdminDeleteProperty] Client method call failed:', cErr);
      }
    }

    // Tier 2: Direct Supabase RPC
    if (!delRes || !delRes.ok) {
      try {
        const client = (window.CP?.sb ? window.CP.sb() : null) || (typeof supabase !== 'undefined' ? supabase : null);
        if (client) {
          const { data, error } = await client.rpc('delete_properties_cascade', { p_ids: [prop.id] });
          let parsed = data;
          if (typeof parsed === 'string') {
            try { parsed = JSON.parse(parsed); } catch (_) {}
          }
          if (!error && parsed && (parsed.ok === true || parsed.deleted !== undefined)) {
            delRes = { ok: true, data: parsed, error: null };
          } else if (error) {
            console.warn('[executeAdminDeleteProperty] RPC error:', error);
          }
        }
      } catch (rpcErr) {
        console.warn('[executeAdminDeleteProperty] RPC exception:', rpcErr);
      }
    }

    // Tier 3: Direct REST cascade fallback
    if (!delRes || !delRes.ok) {
      try {
        const supaUrl = (typeof CONFIG !== 'undefined' && CONFIG?.SUPABASE_URL ? CONFIG.SUPABASE_URL : 'https://tlfmwetmhthpyrytrcfo.supabase.co').replace(/\/$/, '');
        const supaKey = (typeof CONFIG !== 'undefined' && CONFIG?.SUPABASE_ANON_KEY) || '';
        let authToken = supaKey;
        try {
          const sess = await (window.CP?.Auth?.getSession ? window.CP.Auth.getSession() : null).catch(() => null);
          if (sess?.access_token) authToken = sess.access_token;
        } catch (_) {}

        const headers = {
          'apikey': supaKey,
          'Authorization': `Bearer ${authToken}`,
          'Content-Type': 'application/json'
        };

        await fetch(`${supaUrl}/rest/v1/property_photos?property_id=eq.${encodeURIComponent(prop.id)}`, { method: 'DELETE', headers }).catch(() => {});
        await fetch(`${supaUrl}/rest/v1/saved_properties?property_id=eq.${encodeURIComponent(prop.id)}`, { method: 'DELETE', headers }).catch(() => {});
        await fetch(`${supaUrl}/rest/v1/inquiries?property_id=eq.${encodeURIComponent(prop.id)}`, { method: 'DELETE', headers }).catch(() => {});
        await fetch(`${supaUrl}/rest/v1/applications?property_id=eq.${encodeURIComponent(prop.id)}`, { method: 'PATCH', headers, body: JSON.stringify({ property_id: null }) }).catch(() => {});
        await fetch(`${supaUrl}/rest/v1/location_notifications?property_id=eq.${encodeURIComponent(prop.id)}`, { method: 'DELETE', headers }).catch(() => {});

        const delFetch = await fetch(`${supaUrl}/rest/v1/properties?id=eq.${encodeURIComponent(prop.id)}`, {
          method: 'DELETE',
          headers: { ...headers, 'Prefer': 'return=representation' }
        });
        if (delFetch.ok) {
          delRes = { ok: true, data: { deleted: 1, deleted_ids: [prop.id] }, error: null };
        } else {
          const txt = await delFetch.text();
          throw new Error(`REST delete failed (${delFetch.status}): ${txt}`);
        }
      } catch (restErr) {
        console.error('[executeAdminDeleteProperty] REST fallback failed:', restErr);
        if (!delRes) delRes = { ok: false, error: restErr.message || String(restErr) };
      }
    }

    if (!delRes || !delRes.ok) {
      const errMsg = delRes?.error || 'Unknown error occurred during deletion';
      if (typeof showToast === 'function') showToast('Delete failed: ' + errMsg, 'error');
      else window.CP?.UI?.toast?.('Delete failed: ' + errMsg, { type: 'error' });
      if (triggerBtn) {
        triggerBtn.disabled = false;
        triggerBtn.innerHTML = '<i class="fas fa-trash-can"></i> Delete';
      }
      return;
    }

    // Remote asset purge via ImageKit edge function (non-blocking)
    const fileIds = Array.isArray(delRes.data?.file_ids) ? delRes.data.file_ids.filter(Boolean) : [];
    if (typeof CONFIG !== 'undefined' && CONFIG.SUPABASE_URL) {
      let authKey = CONFIG.SUPABASE_ANON_KEY || '';
      try {
        const sess = await (window.CP?.Auth?.getSession ? window.CP.Auth.getSession() : null).catch(() => null);
        if (sess?.access_token) authKey = sess.access_token;
      } catch (_) {}

      fetch(`${CONFIG.SUPABASE_URL}/functions/v1/imagekit-delete`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'apikey': CONFIG.SUPABASE_ANON_KEY || authKey,
          'Authorization': `Bearer ${authKey}`
        },
        body: JSON.stringify({ fileIds, propertyId: prop.id })
      }).catch(e => console.warn('[property.js] ImageKit remote delete error:', e));
    }

    // Audit log (non-blocking)
    try {
      const sess = await window.CP.Auth.getSession();
      if (sess?.user?.id) {
        window.CP.sb().from('admin_actions').insert({
          action: 'property.hard_delete',
          target_type: 'property',
          target_id: prop.id,
          metadata: { title, deleted_at: new Date().toISOString() },
          user_id: sess.user.id
        }).catch(() => {});
      }
    } catch (_) {}

    if (typeof showToast === 'function') showToast(`"${title}" deleted successfully.`, 'success');
    else window.CP?.UI?.toast?.(`"${title}" deleted successfully.`, { type: 'success' });

    setTimeout(() => {
      window.location.href = getPostDeleteListingsUrl(prop);
    }, 1000);
  } catch (err) {
    const msg = err.message || String(err);
    if (typeof showToast === 'function') showToast('Unexpected error: ' + msg, 'error');
    else window.CP?.UI?.toast?.('Unexpected error: ' + msg, { type: 'error' });
    if (triggerBtn) {
      triggerBtn.disabled = false;
      triggerBtn.innerHTML = '<i class="fas fa-trash-can"></i> Delete';
    }
  }
}

function getActiveShareTokenForProp(p) {
  const uSearch = new URLSearchParams(window.location.search);
  const uHash = new URLSearchParams(window.location.hash.replace(/^#/, ''));
  const urlTok = uSearch.get('share') || uHash.get('share') || shareToken || window.__CP_ACTIVE_SHARE_TOKEN__ || '';
  if (urlTok) return urlTok;
  const key = String((p && p.id) || propertyId || '').toLowerCase();
  if (key) {
    try { return sessionStorage.getItem('cp_share_token_for_' + key) || ''; } catch (_) {}
  }
  return '';
}

function getPostDeleteListingsUrl(p) {
  const uSearch = new URLSearchParams(window.location.search);
  const shareTok = getActiveShareTokenForProp(p);
  if (shareTok) {
    return `/listings.html#share=${encodeURIComponent(shareTok)}`;
  }
  const fromP = uSearch.get('from_p') || uSearch.get('p');
  if (fromP) {
    return `/listings.html?p=${encodeURIComponent(fromP)}`;
  }
  const fromStatus = uSearch.get('from_status');
  if ((p && p.status === 'private_placement') || fromStatus === 'private_placement') {
    return '/listings.html?status=private_placement';
  }
  if (fromStatus && fromStatus !== 'active') {
    return `/listings.html?status=${encodeURIComponent(fromStatus)}`;
  }
  return '/listings.html';
}

function getAdminFullEditUrl(p) {
  const uSearch = new URLSearchParams(window.location.search);
  const shareTok = getActiveShareTokenForProp(p);
  const qp = new URLSearchParams();
  qp.set('id', (p && p.id) || propertyId || '');
  const fromStatus = uSearch.get('from_status');
  if (shareTok || (p && p.status === 'private_placement') || fromStatus === 'private_placement') {
    qp.set('from_status', 'private_placement');
  } else if (fromStatus && fromStatus !== 'active') {
    qp.set('from_status', fromStatus);
  }
  return `/admin/property-detail.html?${qp.toString()}${shareTok ? '#share=' + encodeURIComponent(shareTok) : ''}`;
}

function getAdminSniperMeta(p) {
  const shareTok = getActiveShareTokenForProp(p);
  const uSearch = new URLSearchParams(window.location.search);
  const isPriv = !!(shareTok || (p && p.status === 'private_placement') || uSearch.get('from_status') === 'private_placement');
  const url = shareTok
    ? `/admin/watermark-sniper.html?property_id=${encodeURIComponent(p.id)}#share=${encodeURIComponent(shareTok)}`
    : (p.batch_id
      ? `/admin/watermark-sniper.html?batch=${encodeURIComponent(p.batch_id)}&property_id=${encodeURIComponent(p.id)}`
      : `/admin/watermark-sniper.html?property_id=${encodeURIComponent(p.id)}&scope=${isPriv ? 'private_placement' : 'public'}`);
  const label = shareTok ? 'Snipe List' : (p.batch_id ? 'Snipe Batch' : 'Snipe Photos');
  return { url, label };
}

function syncAdminContextLinks(p) {
  const shareTok = getActiveShareTokenForProp(p);
  const uSearch = new URLSearchParams(window.location.search);
  const fromP = uSearch.get('from_p') || uSearch.get('p');
  const fromStatus = uSearch.get('from_status');
  const isPriv = !!(shareTok || (p && p.status === 'private_placement') || fromStatus === 'private_placement');

  const fullEditHref = getAdminFullEditUrl(p);
  document.querySelectorAll('[data-admin-full-edit="1"]').forEach(el => {
    el.setAttribute('href', fullEditHref);
  });

  const sniperMeta = getAdminSniperMeta(p);
  const bannerSniper = document.getElementById('adminPropSniperBtn');
  if (bannerSniper) {
    bannerSniper.setAttribute('href', sniperMeta.url);
    bannerSniper.innerHTML = `<i class="fas fa-crosshairs"></i> 🎯 ${esc(sniperMeta.label)}`;
  }
  document.querySelectorAll('[data-admin-sniper="1"]').forEach(el => {
    el.setAttribute('href', sniperMeta.url);
    el.innerHTML = `<i class="fas fa-crosshairs"></i> Watermark Sniper (${esc(sniperMeta.label)})`;
  });

  const backToResults = document.getElementById('backToResults');
  if (backToResults) {
    const sep = backToResults.nextElementSibling;
    if (shareTok) {
      backToResults.style.display = '';
      if (sep && sep.classList.contains('breadcrumb-separator')) sep.style.display = '';
      backToResults.href = `/listings.html#share=${encodeURIComponent(shareTok)}`;
      backToResults.innerHTML = '<i class="fas fa-arrow-left" style="font-size:10px;margin-right:4px"></i> Curated Selection';
    } else if (fromP) {
      backToResults.style.display = '';
      if (sep && sep.classList.contains('breadcrumb-separator')) sep.style.display = '';
      backToResults.href = `/listings.html?p=${encodeURIComponent(fromP)}`;
      backToResults.innerHTML = '<i class="fas fa-arrow-left" style="font-size:10px;margin-right:4px"></i> Tailored Selection';
    } else if (_isAdminViewer && isPriv) {
      backToResults.style.display = '';
      if (sep && sep.classList.contains('breadcrumb-separator')) sep.style.display = '';
      backToResults.href = '/listings.html?status=private_placement';
      backToResults.innerHTML = '<i class="fas fa-arrow-left" style="font-size:10px;margin-right:4px"></i> Private Placement';
    } else if (_isAdminViewer && fromStatus && fromStatus !== 'active') {
      backToResults.style.display = '';
      if (sep && sep.classList.contains('breadcrumb-separator')) sep.style.display = '';
      backToResults.href = `/listings.html?status=${encodeURIComponent(fromStatus)}`;
      backToResults.innerHTML = '<i class="fas fa-arrow-left" style="font-size:10px;margin-right:4px"></i> Listings';
    } else if (p && p.status === 'private_placement') {
      backToResults.style.display = 'none';
      if (sep && sep.classList.contains('breadcrumb-separator')) sep.style.display = 'none';
    } else {
      backToResults.style.display = '';
      if (sep && sep.classList.contains('breadcrumb-separator')) sep.style.display = '';
      backToResults.href = '/listings.html';
      backToResults.textContent = 'Listings';
    }
  }
}

/* ── Admin property panel ─────────────────────────────────────────────────
   Injected immediately after renderProperty() when _isAdminViewer is true.
   Provides:
   • Sticky admin banner: status inline toggle, "Edit" button → slide-in
     quick-edit drawer, "Delete" quick button, "Full Edit ↗" → admin/property-detail.html
   • Admin info section: metrics + admin notes
   • Quick-edit drawer: all core fields, photo reorder/delete, save + audit log, delete
   ──────────────────────────────────────────────────────────────────────── */
function initAdminPropertyPanel(prop) {
  const STATUSES = ['active','private_placement','rented','inactive','maintenance','draft','paused','archived'];
  const esc = s => String(s ?? '').replace(/&/g,'&amp;').replace(/</g,'&lt;').replace(/>/g,'&gt;').replace(/"/g,'&quot;');
  const fmtStatusLabel = s => s.replace(/_/g, ' ').replace(/\b\w/g, c => c.toUpperCase());

  // ── Inject drawer CSS once ──
  if (!document.getElementById('adminDrawerCSS')) {
    const style = document.createElement('style');
    style.id = 'adminDrawerCSS';
    style.textContent = `
      #adminEditOverlay{position:fixed;inset:0;background:rgba(0,0,0,.45);z-index:9990;display:none}
      #adminEditOverlay.open{display:block}
      #adminEditDrawer{position:fixed;right:0;top:0;bottom:0;width:min(580px,100%);background:#fff;z-index:9995;display:flex;flex-direction:column;box-shadow:-8px 0 40px rgba(0,0,0,.25);transform:translateX(100%);transition:transform .3s cubic-bezier(.4,0,.2,1)}
      #adminEditDrawer.open{transform:translateX(0)}
      .adw-header{display:flex;align-items:center;justify-content:space-between;padding:16px 20px;border-bottom:2px solid #1e293b;background:#0a1628;flex-shrink:0}
      .adw-header h3{margin:0;font-size:15px;font-weight:700;color:#e2e8f0;display:flex;align-items:center;gap:8px}
      .adw-close{background:none;border:none;color:#94a3b8;font-size:20px;cursor:pointer;width:34px;height:34px;border-radius:50%;display:flex;align-items:center;justify-content:center;line-height:1;flex-shrink:0}
      .adw-close:hover{background:rgba(255,255,255,.1);color:#fff}
      .adw-body{flex:1;overflow-y:auto;display:flex;flex-direction:column}
      .adw-dirty-bar{background:#f59e0b;color:#0a1628;text-align:center;font-size:11px;font-weight:800;padding:5px 8px;letter-spacing:.04em;display:none;flex-shrink:0}
      .adw-dirty-bar.show{display:block}
      .adw-section{padding:18px 20px;border-bottom:1px solid #f1f5f9}
      .adw-section-title{font-size:10px;font-weight:800;letter-spacing:.08em;text-transform:uppercase;color:#94a3b8;margin-bottom:12px;display:flex;align-items:center;gap:6px}
      .adw-row{display:grid;grid-template-columns:1fr 1fr;gap:10px;margin-bottom:10px}
      .adw-row.c1{grid-template-columns:1fr;margin-bottom:10px}
      .adw-row.c3{grid-template-columns:1fr 1fr 1fr}
      .adw-row:last-child{margin-bottom:0}
      .adw-field{display:flex;flex-direction:column;gap:4px}
      .adw-label{font-size:11px;font-weight:700;color:#374151;letter-spacing:.02em}
      .adw-input{border:1.5px solid #d1d5db;border-radius:8px;padding:8px 10px;font-size:13px;font-family:inherit;color:#1e293b;background:#fff;outline:none;transition:border-color 150ms;width:100%;box-sizing:border-box}
      .adw-input:focus{border-color:#006aff;box-shadow:0 0 0 3px rgba(0,106,255,.1)}
      textarea.adw-input{resize:none;overflow:hidden;line-height:1.65;min-height:120px}
      select.adw-input{cursor:pointer}
      /* ── Description box ── */
      .adw-desc-ta{resize:none;overflow:hidden;min-height:160px;line-height:1.7;font-size:14px;padding:14px 16px;border-width:2px;background:#fafcff;border-color:#c7d7f5;border-radius:10px;letter-spacing:.01em;color:#1a2133;caret-color:#006aff;-webkit-text-size-adjust:100%}
      .adw-desc-ta:focus{border-color:#006aff;background:#fff;box-shadow:0 0 0 4px rgba(0,106,255,.08)}
      .adw-desc-meta{display:flex;align-items:center;justify-content:space-between;margin-top:6px;gap:8px}
      .adw-desc-bar-wrap{flex:1;height:3px;background:#e2e8f0;border-radius:2px;overflow:hidden}
      .adw-desc-bar{height:100%;width:0%;background:#006aff;border-radius:2px;transition:width 120ms,background 120ms}
      .adw-desc-bar.warn{background:#f59e0b}
      .adw-desc-bar.over{background:#ef4444}
      .adw-desc-count{font-size:11px;color:#94a3b8;white-space:nowrap;flex-shrink:0}
      .adw-desc-draft{font-size:10px;font-weight:700;color:#f59e0b;letter-spacing:.04em;text-transform:uppercase;padding:2px 7px;border-radius:4px;background:rgba(245,158,11,.1);border:1px solid rgba(245,158,11,.25);display:none}
      .adw-desc-draft.show{display:inline-block}
      @media(max-width:600px){.adw-desc-ta{font-size:16px;min-height:200px;padding:14px}}
      .adw-photo-grid{display:grid;grid-template-columns:repeat(auto-fill,minmax(110px,1fr));gap:8px;margin-top:4px}
      .adw-photo-item{position:relative;aspect-ratio:4/3;border-radius:8px;overflow:hidden;border:2px solid #e2e8f0;background:#f8fafc}
      .adw-photo-item img{width:100%;height:100%;object-fit:cover;display:block;pointer-events:none}
      .adw-photo-order{position:absolute;bottom:4px;left:4px;background:rgba(0,0,0,.7);color:#fff;font-size:10px;font-weight:800;padding:2px 6px;border-radius:4px;pointer-events:none}
      .adw-photo-cover{position:absolute;top:4px;left:4px;background:rgba(16,185,129,.9);color:#fff;font-size:9px;font-weight:700;padding:2px 6px;border-radius:3px;pointer-events:none}
      .adw-photo-del{position:absolute;top:4px;right:4px;background:rgba(220,38,38,.9);color:#fff;border:none;border-radius:4px;width:22px;height:22px;display:flex;align-items:center;justify-content:center;cursor:pointer;font-size:11px;z-index:2}
      .adw-photo-del:hover{background:#b91c1c}
      .adw-photo-arrows{position:absolute;bottom:4px;right:4px;display:flex;gap:2px;z-index:2}
      .adw-photo-arr{background:rgba(0,0,0,.6);color:#fff;border:none;border-radius:3px;width:20px;height:20px;display:flex;align-items:center;justify-content:center;cursor:pointer;font-size:11px;padding:0}
      .adw-photo-arr:hover{background:rgba(0,106,255,.85)}
      .adw-upload-zone{border:2px dashed #cbd5e1;border-radius:10px;padding:18px 12px;text-align:center;cursor:pointer;transition:border-color 150ms,background 150ms;margin-top:10px;background:#f8fafc}
      .adw-upload-zone:hover,.adw-upload-zone.drag-over{border-color:#006aff;background:#eff6ff}
      .adw-upload-zone-icon{font-size:22px;color:#94a3b8;pointer-events:none}
      .adw-upload-zone-text{font-size:12px;color:#64748b;margin:5px 0 0;pointer-events:none;line-height:1.5}
      .adw-pending-grid{display:grid;grid-template-columns:repeat(auto-fill,minmax(82px,1fr));gap:6px;margin-top:8px}
      .adw-pending-item{position:relative;aspect-ratio:4/3;border-radius:6px;overflow:hidden;border:2px solid #e2e8f0;background:#1e293b}
      .adw-pending-item img{position:absolute;inset:0;width:100%;height:100%;object-fit:cover;opacity:.38;pointer-events:none}
      .adw-pending-overlay{position:absolute;inset:0;display:flex;flex-direction:column;align-items:center;justify-content:center;gap:2px;padding:4px}
      .adw-upload-prog{display:none;background:#f1f5f9;border-radius:8px;padding:10px 12px;margin-top:8px;border:1px solid #e2e8f0}
      .adw-upload-prog-bar-wrap{height:5px;background:#e2e8f0;border-radius:3px;overflow:hidden;margin:5px 0 3px}
      .adw-upload-prog-bar{height:100%;background:#006aff;width:0;transition:width 250ms;border-radius:3px}
      .adw-upload-prog-row{font-size:11px;color:#475569;display:flex;justify-content:space-between}
      .adw-footer{display:flex;gap:8px;padding:14px 20px;border-top:2px solid #e2e8f0;flex-shrink:0;background:#f8fafc;align-items:center}
      .adw-save-btn{background:#006aff;color:#fff;border:none;border-radius:8px;padding:10px 0;font-size:13px;font-weight:700;cursor:pointer;display:flex;align-items:center;justify-content:center;gap:6px;flex:1}
      .adw-save-btn:disabled{opacity:.6;cursor:not-allowed}
      .adw-save-btn:hover:not(:disabled){background:#0054cc}
      .adw-cancel-btn{background:#fff;color:#374151;border:1.5px solid #d1d5db;border-radius:8px;padding:10px 16px;font-size:13px;font-weight:600;cursor:pointer;white-space:nowrap}
      .adw-cancel-btn:hover{border-color:#9ca3af}
      .adw-delete-btn{background:#fee2e2;color:#dc2626;border:1.5px solid #fca5a5;border-radius:8px;padding:10px 14px;font-size:13px;font-weight:600;cursor:pointer;display:flex;align-items:center;gap:6px;white-space:nowrap;transition:background .15s,border-color .15s}
      .adw-delete-btn:hover:not(:disabled){background:#fecaca;border-color:#f87171}
      .adw-delete-btn:disabled{opacity:.5;cursor:not-allowed}
      .adw-full-link{background:#fff;color:#006aff;border:1.5px solid #006aff;border-radius:8px;padding:10px 14px;font-size:13px;font-weight:600;cursor:pointer;text-decoration:none;display:flex;align-items:center;gap:5px;white-space:nowrap}
      .adw-full-link:hover{background:#eff6ff}
      .adw-toggle-wrap{display:flex;align-items:center;gap:10px;padding:6px 0}
      .adw-toggle{position:relative;width:40px;height:22px;flex-shrink:0}
      .adw-toggle input{opacity:0;width:0;height:0;position:absolute}
      .adw-slider{position:absolute;inset:0;background:#d1d5db;border-radius:22px;cursor:pointer;transition:background .2s}
      .adw-slider::before{content:'';position:absolute;left:3px;top:3px;width:16px;height:16px;background:#fff;border-radius:50%;transition:transform .2s;box-shadow:0 1px 3px rgba(0,0,0,.2)}
      .adw-toggle input:checked+.adw-slider{background:#006aff}
      .adw-toggle input:checked+.adw-slider::before{transform:translateX(18px)}
      @media(max-width:480px){
        #adminEditDrawer{width:100%}
        .adw-row.c3{grid-template-columns:1fr 1fr}
        .adw-footer{flex-wrap:wrap;gap:8px}
        .adw-save-btn{order:-1;width:100%;flex:unset;padding:13px 0;font-size:14px}
        .adw-delete-btn{order:2;width:100%;justify-content:center;padding:11px 0}
        .adw-cancel-btn,.adw-full-link{flex:1;text-align:center;justify-content:center}
        .adw-input{font-size:16px}
        .adw-section{padding:14px 16px}
        .adw-label{font-size:12px}
      }
    `;
    document.head.appendChild(style);
  }

  // ── Smart Watermark Sniper URL & Full Edit URL ──
  const { url: _sniperUrl, label: _sniperLabel } = getAdminSniperMeta(prop);
  const _fullEditUrl = getAdminFullEditUrl(prop);

  // ── Admin banner ──
  const banner = document.createElement('div');
  banner.id = 'adminPropBanner';
  banner.style.cssText = 'background:#0a1628;color:#e2e8f0;padding:10px 14px;display:flex;align-items:center;gap:8px;flex-wrap:wrap;border-bottom:3px solid #006aff;z-index:90;position:relative;max-width:100%;box-sizing:border-box';
  banner.innerHTML = `
    <span style="background:#006aff;color:#fff;font-size:11px;font-weight:700;padding:2px 8px;border-radius:4px;letter-spacing:.05em;flex-shrink:0">ADMIN</span>
    <span id="adminBannerTitle" style="font-size:13px;font-weight:600;flex:1 1 120px;min-width:0;max-width:220px;overflow:hidden;text-overflow:ellipsis;white-space:nowrap" title="${esc(prop.title||'')}">${esc(prop.title||'Untitled')}</span>
    <div style="display:flex;align-items:center;gap:5px;flex-shrink:0">
      <span style="font-size:11px;color:#64748b">Status:</span>
      <select id="adminStatusSelect" style="background:#1e293b;color:#e2e8f0;border:1px solid #374151;border-radius:6px;padding:4px 8px;font-size:12px;font-weight:600;cursor:pointer">
        ${STATUSES.map(s => `<option value="${s}"${s===prop.status?' selected':''}>${fmtStatusLabel(s)}</option>`).join('')}
      </select>
      <button id="adminStatusSaveBtn" style="background:#10b981;color:#fff;border:none;border-radius:6px;padding:4px 10px;font-size:12px;font-weight:700;cursor:pointer;display:none">Save</button>
      <span id="adminStatusSpinner" style="color:#64748b;font-size:12px;display:none"><i class="fas fa-spinner fa-spin"></i></span>
    </div>
    <div style="display:flex;gap:6px;margin-left:auto;flex:1 1 auto;min-width:0;max-width:100%;flex-wrap:wrap">
      <a href="${esc(_sniperUrl)}" id="adminPropSniperBtn" style="background:rgba(220,38,38,0.2);color:#fca5a5;border:1px solid rgba(239,68,68,0.45);border-radius:6px;padding:5px 12px;font-size:12px;font-weight:700;text-decoration:none;display:flex;align-items:center;gap:5px" title="Open Watermark Sniper for this listing / batch">
        <i class="fas fa-crosshairs"></i> 🎯 ${esc(_sniperLabel)}
      </a>
      <button id="adminQuickEditBtn" style="background:#006aff;color:#fff;border:none;border-radius:6px;padding:5px 14px;font-size:12px;font-weight:700;cursor:pointer;display:flex;align-items:center;gap:5px">
        <i class="fas fa-pen"></i> Edit
      </button>
      <button id="adminDeletePropBtn" type="button" style="background:#dc2626;color:#fff;border:none;border-radius:6px;padding:5px 12px;font-size:12px;font-weight:700;cursor:pointer;display:flex;align-items:center;gap:5px" title="Permanently delete property">
        <i class="fas fa-trash-can"></i> Delete
      </button>
      <a href="${esc(_fullEditUrl)}" data-admin-full-edit="1" target="_blank" rel="noopener" style="background:#1e293b;color:#e2e8f0;border:1px solid #374151;border-radius:6px;padding:5px 12px;font-size:12px;font-weight:600;text-decoration:none;display:flex;align-items:center;gap:5px">
        <i class="fas fa-arrow-up-right-from-square"></i> Full Edit
      </a>
      <a href="/admin/applications.html?property=${esc(prop.id)}" style="background:#1e293b;color:#e2e8f0;border:1px solid #374151;border-radius:6px;padding:5px 12px;font-size:12px;font-weight:600;text-decoration:none;display:flex;align-items:center;gap:5px">
        <i class="fas fa-file-alt"></i> Apps
      </a>
      <a href="/admin/audit-log.html?target=${esc(prop.id)}" style="background:#1e293b;color:#e2e8f0;border:1px solid #374151;border-radius:6px;padding:5px 12px;font-size:12px;font-weight:600;text-decoration:none;display:flex;align-items:center;gap:5px">
        <i class="fas fa-history"></i> Log
      </a>
    </div>`;

  // Insert admin banner before the split container (not inside the sticky photo column)
  const split = document.getElementById('propSplit');
  if (split) split.parentNode.insertBefore(banner, split);
  else document.body.prepend(banner);

  // ── Status inline save ──
  const sel = document.getElementById('adminStatusSelect');
  const saveBtn = document.getElementById('adminStatusSaveBtn');
  const spinner = document.getElementById('adminStatusSpinner');
  let originalStatus = prop.status;

  sel?.addEventListener('change', () => {
    if (saveBtn) saveBtn.style.display = sel.value !== originalStatus ? '' : 'none';
  });
  saveBtn?.addEventListener('click', async () => {
    const newStatus = sel.value;
    saveBtn.disabled = true;
    if (spinner) spinner.style.display = '';
    try {
      const res = await window.CP.Properties.update(prop.id, { status: newStatus });
      if (!res.ok) throw new Error(res.error || 'Update failed');
      try {
        const session = await window.CP.Auth.getSession();
        if (session?.user?.id) {
          await window.CP.sb().from('admin_actions').insert({
            action:'property.status_change', target_type:'property', target_id:prop.id,
            metadata:{from:originalStatus, to:newStatus}, user_id:session.user.id,
          });
        }
      } catch(e) {}
      originalStatus = newStatus;
      prop.status = newStatus;
      saveBtn.style.display = 'none';
      syncAdminContextLinks(prop);
      if (typeof showToast === 'function') showToast(`Status → ${newStatus}`, 'success');
    } catch(e) {
      if (typeof showToast === 'function') showToast('Failed: ' + e.message, 'error');
      sel.value = originalStatus;
      saveBtn.style.display = 'none';
    } finally {
      saveBtn.disabled = false;
      if (spinner) spinner.style.display = 'none';
    }
  });

  // ── Admin info section ──
  const section = document.createElement('div');
  section.id = 'adminPropSection';
  section.style.cssText = 'background:var(--m-surface);border:1.5px solid var(--m-border);border-radius:12px;padding:20px;margin:24px 0';
  section.innerHTML = `
    <div style="font-size:11px;font-weight:800;letter-spacing:.08em;text-transform:uppercase;color:var(--m-soft);margin-bottom:16px;display:flex;align-items:center;justify-content:space-between;flex-wrap:wrap;gap:8px">
      <span><i class="fas fa-shield-halved" style="color:var(--m-brand)"></i> Admin Info</span>
      <button id="adminSectionEditBtn" style="background:var(--m-brand);color:#fff;border:none;border-radius:6px;padding:5px 14px;font-size:11px;font-weight:700;cursor:pointer;display:flex;align-items:center;gap:5px">
        <i class="fas fa-pen"></i> Edit Property
      </button>
    </div>
    <div style="display:grid;grid-template-columns:repeat(auto-fit,minmax(90px,1fr));gap:10px;margin-bottom:20px">
      <div style="background:var(--m-surface-2);border:1px solid var(--m-border);border-radius:8px;padding:10px;text-align:center">
        <div style="font-size:20px;font-weight:700;color:var(--m-ink)">${prop.views_count??0}</div>
        <div style="font-size:10px;color:var(--m-muted);margin-top:2px">Views</div>
      </div>
      <div style="background:var(--m-surface-2);border:1px solid var(--m-border);border-radius:8px;padding:10px;text-align:center">
        <div style="font-size:20px;font-weight:700;color:var(--m-ink)">${prop.applications_count??0}</div>
        <div style="font-size:10px;color:var(--m-muted);margin-top:2px">Applications</div>
      </div>
      <div style="background:var(--m-surface-2);border:1px solid var(--m-border);border-radius:8px;padding:10px;text-align:center">
        <div style="font-size:20px;font-weight:700;color:var(--m-ink)">${prop.saves_count??0}</div>
        <div style="font-size:10px;color:var(--m-muted);margin-top:2px">Saves</div>
      </div>
      <div style="background:var(--m-surface-2);border:1px solid var(--m-border);border-radius:8px;padding:10px;text-align:center">
        <div id="adminInqCountVal" style="font-size:20px;font-weight:700;color:var(--m-ink)">—</div>
        <div style="font-size:10px;color:var(--m-muted);margin-top:2px">Inquiries</div>
      </div>
    </div>
    <div>
      <label style="font-size:12px;font-weight:600;color:var(--m-ink);display:block;margin-bottom:6px">
        <i class="fas fa-sticky-note"></i> Admin Notes (internal)
      </label>
      <textarea id="adminNotesField" rows="3" maxlength="2000"
        style="width:100%;border:1.5px solid var(--m-border);border-radius:8px;padding:10px 12px;font-size:13px;line-height:1.5;resize:vertical;box-sizing:border-box;font-family:inherit;color:var(--m-ink);background:var(--m-surface);outline:none;transition:border-color 150ms"
        placeholder="Private admin notes — not visible to landlords or tenants…"
        onfocus="this.style.borderColor='var(--m-brand)'" onblur="this.style.borderColor='var(--m-border)'">${esc(prop.admin_notes||'')}</textarea>
      <div style="display:flex;justify-content:space-between;align-items:center;margin-top:6px">
        <span style="font-size:11px;color:var(--m-soft)">Not visible to landlords or tenants</span>
        <button id="adminNotesSaveBtn" style="background:var(--m-brand);color:#fff;border:none;border-radius:6px;padding:6px 16px;font-size:12px;font-weight:700;cursor:pointer">Save Notes</button>
      </div>
    </div>
    <div style="margin-top:14px;padding-top:14px;border-top:1px solid var(--m-border);display:flex;gap:10px;flex-wrap:wrap;align-items:center">
      <a href="${esc(_sniperUrl)}" data-admin-sniper="1" style="font-size:12px;color:#dc2626;text-decoration:none;display:flex;align-items:center;gap:4px;font-weight:700"><i class="fas fa-crosshairs"></i> Watermark Sniper (${esc(_sniperLabel)})</a>
      <span style="color:var(--m-border)">·</span>
      <a href="/admin/applications.html?property=${esc(prop.id)}" style="font-size:12px;color:var(--m-brand);text-decoration:none;display:flex;align-items:center;gap:4px;font-weight:600"><i class="fas fa-file-alt"></i> Applications</a>
      <span style="color:var(--m-border)">·</span>
      <a href="/admin/audit-log.html?target=${esc(prop.id)}" style="font-size:12px;color:var(--m-brand);text-decoration:none;display:flex;align-items:center;gap:4px;font-weight:600"><i class="fas fa-history"></i> Audit Log</a>
      <span style="color:var(--m-border)">·</span>
      <a href="${esc(_fullEditUrl)}" data-admin-full-edit="1" target="_blank" rel="noopener" style="font-size:12px;color:var(--m-brand);text-decoration:none;display:flex;align-items:center;gap:4px;font-weight:600"><i class="fas fa-arrow-up-right-from-square"></i> Full Edit</a>
    </div>`;

  const detailMain = document.getElementById('detailMain');
  const breadcrumb = detailMain?.querySelector('.detail-breadcrumb');
  if (breadcrumb) breadcrumb.parentNode.insertBefore(section, breadcrumb.nextSibling);
  else if (detailMain) detailMain.prepend(section);
  syncAdminContextLinks(prop);

  // Fetch real inquiries count — inquiries_count column doesn't exist on properties table
  (async () => {
    try {
      const { count } = await window.CP.sb()
        .from('inquiries')
        .select('id', { count: 'exact', head: true })
        .eq('property_id', prop.id);
      const el = document.getElementById('adminInqCountVal');
      if (el) el.textContent = count ?? 0;
    } catch(e) { /* non-fatal — leave placeholder dash */ }
  })();

  // Admin notes standalone save
  document.getElementById('adminNotesSaveBtn')?.addEventListener('click', async () => {
    const f = document.getElementById('adminNotesField');
    const b = document.getElementById('adminNotesSaveBtn');
    if (!f || !b) return;
    b.disabled = true; b.textContent = 'Saving…';
    try {
      const res = await window.CP.Properties.update(prop.id, { admin_notes: f.value });
      if (!res.ok) throw new Error(res.error || 'Save failed');
      prop.admin_notes = f.value;
      if (typeof showToast === 'function') showToast('Admin notes saved', 'success');
    } catch(e) {
      if (typeof showToast === 'function') showToast('Save failed: ' + e.message, 'error');
    } finally { b.disabled = false; b.textContent = 'Save Notes'; }
  });

  // ── Wire quick-edit drawer & admin actions ──
  const { open: openDrawer } = buildAdminEditDrawer(prop);
  document.getElementById('adminQuickEditBtn')?.addEventListener('click', openDrawer);
  document.getElementById('adminSectionEditBtn')?.addEventListener('click', openDrawer);
  document.getElementById('adminDeletePropBtn')?.addEventListener('click', (e) => {
    executeAdminDeleteProperty(prop, e.currentTarget);
  });
}

/* ── Quick-edit drawer (slide-in from right, wired by initAdminPropertyPanel) ── */
function buildAdminEditDrawer(prop) {
  const esc = s => String(s ?? '').replace(/&/g,'&amp;').replace(/</g,'&lt;').replace(/>/g,'&gt;').replace(/"/g,'&quot;');
  const US_STATES = ['AL','AK','AZ','AR','CA','CO','CT','DE','FL','GA','HI','ID','IL','IN','IA','KS','KY','LA','ME','MD','MA','MI','MN','MS','MO','MT','NE','NV','NH','NJ','NM','NY','NC','ND','OH','OK','OR','PA','RI','SC','SD','TN','TX','UT','VT','VA','WA','WV','WI','WY','DC'];
  const PROP_TYPE_OPTIONS = [
    { value: '',             label: '— Select Type —' },
    { value: 'SINGLE_FAMILY',label: 'Single Family' },
    { value: 'APARTMENT',    label: 'Apartment' },
    { value: 'TOWNHOUSE',    label: 'Townhouse' },
    { value: 'CONDO',        label: 'Condo' },
    { value: 'DUPLEX',       label: 'Duplex' },
    { value: 'MULTI_FAMILY', label: 'Multi-Family' },
    { value: 'STUDIO',       label: 'Studio' },
    { value: 'MOBILE_HOME',  label: 'Mobile Home' },
    { value: 'TRIPLEX',      label: 'Triplex' },
    { value: 'LOFT',         label: 'Loft' },
    { value: 'ROOM',         label: 'Room' },
    { value: 'LAND',         label: 'Land' },
    { value: 'COMMERCIAL',   label: 'Commercial' },
    { value: 'OTHER',        label: 'Other' },
  ];
  const _canonicalizePropType = (val) => {
    if (val == null || val === '') return '';
    const norm = String(val).trim().toLowerCase().replace(/[\s-]+/g, '_');
    const aliases = {
      single_family: 'SINGLE_FAMILY',
      single_family_residence: 'SINGLE_FAMILY',
      singlefamily: 'SINGLE_FAMILY',
      house: 'SINGLE_FAMILY',
      apartment: 'APARTMENT',
      apartments: 'APARTMENT',
      flat: 'APARTMENT',
      townhouse: 'TOWNHOUSE',
      townhome: 'TOWNHOUSE',
      townhomes: 'TOWNHOUSE',
      rowhouse: 'TOWNHOUSE',
      row_home: 'TOWNHOUSE',
      condo: 'CONDO',
      condos: 'CONDO',
      condominium: 'CONDO',
      duplex: 'DUPLEX',
      half_duplex: 'DUPLEX',
      '1/2_duplex': 'DUPLEX',
      multi_family: 'MULTI_FAMILY',
      multifamily: 'MULTI_FAMILY',
      fourplex: 'MULTI_FAMILY',
      four_plex: 'MULTI_FAMILY',
      quadplex: 'MULTI_FAMILY',
      studio: 'STUDIO',
      mobile_home: 'MOBILE_HOME',
      manufactured: 'MOBILE_HOME',
      triplex: 'TRIPLEX',
      loft: 'LOFT',
      room: 'ROOM',
      land: 'LAND',
      commercial: 'COMMERCIAL',
      other: 'OTHER',
    };
    return aliases[norm] || String(val).trim();
  };
  const STATUSES   = ['active','private_placement','rented','inactive','maintenance','draft','paused','archived'];
  const LAUNDRY    = ['','In-unit','Washer/Dryer Hookups','Shared (On-site)','Laundromat Nearby','None'];
  const HEATING    = ['','Central','Forced Air','Baseboard','Radiant','Heat Pump','Wall Unit','None'];
  const COOLING    = ['','Central AC','Window Units','Mini-Split','None'];
  const fmtStatusLabel = s => s.replace(/_/g, ' ').replace(/\b\w/g, c => c.toUpperCase());

  const _buildPreservingOptions = (items, currentRaw, emptyLabel = '— None —', labelFn = null) => {
    const cur = currentRaw == null ? '' : String(currentRaw);
    const hasExact = items.some(item => (typeof item === 'object' ? item.value : item) === cur);
    const list = items.slice();
    if (cur && !hasExact) {
      const insertAt = list.length && (typeof list[0] === 'object' ? list[0].value === '' : list[0] === '') ? 1 : 0;
      list.splice(insertAt, 0, { value: cur, label: labelFn ? labelFn(cur) : cur });
    }
    return list.map(item => {
      const val = typeof item === 'object' ? item.value : item;
      const lbl = typeof item === 'object' ? item.label : (val ? (labelFn ? labelFn(val) : val) : emptyLabel);
      return `<option value="${esc(val)}"${cur === val ? ' selected' : ''}>${esc(lbl)}</option>`;
    }).join('');
  };

  // Working photo array (sorted by display_order)
  let _photos = Array.isArray(prop.property_photos)
    ? prop.property_photos.slice().sort((a,b) => (a.display_order??0)-(b.display_order??0))
    : [];
  let _dirty = false;

  function imgThumb(url) {
    if (!url) return '/assets/placeholder-property.jpg';
    return window.CONFIG?.img ? window.CONFIG.img(url, 'strip') : url;
  }

  function renderPhotoGrid() {
    if (!_photos.length) return '<p style="color:#94a3b8;font-size:13px;margin:0">No photos yet. Use Full Edit to upload photos.</p>';
    return _photos.map((ph, i) => `
      <div class="adw-photo-item">
        <img src="${esc(imgThumb(ph.url))}" alt="Photo ${i+1}" loading="lazy">
        ${i===0 ? '<div class="adw-photo-cover">Cover</div>' : ''}
        <div class="adw-photo-order">${i+1}</div>
        <button class="adw-photo-del" data-del="${i}" title="Delete photo" type="button">✕</button>
        <div class="adw-photo-arrows">
          ${i>0 ? `<button class="adw-photo-arr" data-mv="${i}" data-dir="-1" type="button" title="Move earlier">↑</button>` : ''}
          ${i<_photos.length-1 ? `<button class="adw-photo-arr" data-mv="${i}" data-dir="1" type="button" title="Move later">↓</button>` : ''}
        </div>
      </div>`).join('');
  }

  // ── Build DOM ──
  const overlay = document.createElement('div');
  overlay.id = 'adminEditOverlay';
  const drawer = document.createElement('div');
  drawer.id = 'adminEditDrawer';

  const p = prop;
  const stateOpts   = _buildPreservingOptions(['', ...US_STATES], p.state || '', '— State —');
  const typeOpts    = _buildPreservingOptions(PROP_TYPE_OPTIONS, _canonicalizePropType(p.property_type), '— Select Type —');
  const statusOpts  = _buildPreservingOptions(STATUSES, p.status || '', '— Select Status —', fmtStatusLabel);
  const laundryOpts = _buildPreservingOptions(LAUNDRY, p.laundry_type || '', '— None —');
  const heatingOpts = _buildPreservingOptions(HEATING, p.heating_type || '', '— None —');
  const coolingOpts = _buildPreservingOptions(COOLING, p.cooling_type || '', '— None —');
  const availDate   = p.available_date ? p.available_date.split('T')[0] : '';

  drawer.innerHTML = `
    <div class="adw-header">
      <h3><i class="fas fa-pen" style="color:#006aff"></i> Edit Property</h3>
      <button class="adw-close" id="adwCloseBtn" type="button" aria-label="Close">✕</button>
    </div>
    <div class="adw-dirty-bar" id="adwDirtyBar">⚠ Unsaved changes</div>
    <div class="adw-body">

      <div class="adw-section">
        <div class="adw-section-title"><i class="fas fa-tag"></i> Basic Info</div>
        <div class="adw-row c1">
          <div class="adw-field">
            <label class="adw-label" for="adwTitle">Title</label>
            <input class="adw-input" id="adwTitle" type="text" value="${esc(p.title||'')}" maxlength="200" placeholder="Property title">
          </div>
        </div>
        <div class="adw-row">
          <div class="adw-field">
            <label class="adw-label" for="adwStatus">Status</label>
            <select class="adw-input" id="adwStatus">${statusOpts}</select>
          </div>
          <div class="adw-field">
            <label class="adw-label" for="adwPropType">Property Type</label>
            <select class="adw-input" id="adwPropType">${typeOpts}</select>
          </div>
        </div>
        <div class="adw-row">
          <div class="adw-field">
            <label class="adw-label" for="adwSubtype">Architectural Subtype</label>
            <input class="adw-input" id="adwSubtype" type="text" value="${esc(p.property_subtype||'')}" placeholder="e.g. Colonial, Ranch, Side-by-Side">
          </div>
          <div class="adw-field">
            <label class="adw-label" for="adwUnit">Unit / Apt #</label>
            <input class="adw-input" id="adwUnit" type="text" value="${esc(p.unit_number||'')}" placeholder="e.g. Apt 2B">
          </div>
        </div>
      </div>

      <div class="adw-section">
        <div class="adw-section-title"><i class="fas fa-dollar-sign"></i> Pricing &amp; Financial</div>
        <div class="adw-row c3">
          <div class="adw-field">
            <label class="adw-label" for="adwRent">Monthly Rent ($)</label>
            <input class="adw-input" id="adwRent" type="number" min="0" value="${p.monthly_rent??''}">
          </div>
          <div class="adw-field">
            <label class="adw-label" for="adwDeposit">Security Deposit ($)</label>
            <input class="adw-input" id="adwDeposit" type="number" min="0" value="${p.security_deposit??''}">
          </div>
          <div class="adw-field">
            <label class="adw-label" for="adwAppFee">App Fee ($)</label>
            <input class="adw-input" id="adwAppFee" type="number" min="0" value="${p.application_fee??''}">
          </div>
        </div>
        <div class="adw-row c3">
          <div class="adw-field">
            <label class="adw-label" for="adwHoaFee">HOA Fee ($)</label>
            <input class="adw-input" id="adwHoaFee" type="number" min="0" value="${p.hoa_fee??''}">
          </div>
          <div class="adw-field">
            <label class="adw-label" for="adwHoaFreq">HOA Frequency</label>
            <input class="adw-input" id="adwHoaFreq" type="text" value="${esc(p.hoa_fee_frequency||'')}" placeholder="monthly, annually">
          </div>
          <div class="adw-field">
            <label class="adw-label" for="adwTaxAnnual">Annual Tax ($)</label>
            <input class="adw-input" id="adwTaxAnnual" type="number" min="0" value="${p.tax_annual_amount??''}">
          </div>
        </div>
        <div class="adw-row">
          <div class="adw-field">
            <label class="adw-label" for="adwAvailDate">Available Date</label>
            <input class="adw-input" id="adwAvailDate" type="date" value="${esc(availDate)}">
          </div>
          <div class="adw-field">
            <label class="adw-label" for="adwMinLease">Min Lease (months)</label>
            <input class="adw-input" id="adwMinLease" type="number" min="1" value="${p.minimum_lease_months??''}">
          </div>
        </div>
      </div>

      <div class="adw-section">
        <div class="adw-section-title"><i class="fas fa-bed"></i> Specs &amp; Systems</div>
        <div class="adw-row c3">
          <div class="adw-field">
            <label class="adw-label" for="adwBeds">Bedrooms</label>
            <input class="adw-input" id="adwBeds" type="number" min="0" value="${p.bedrooms??''}">
          </div>
          <div class="adw-field">
            <label class="adw-label" for="adwBaths">Bathrooms</label>
            <input class="adw-input" id="adwBaths" type="number" min="0" step="0.5" value="${p.bathrooms??''}">
          </div>
          <div class="adw-field">
            <label class="adw-label" for="adwHalfBaths">Half Baths</label>
            <input class="adw-input" id="adwHalfBaths" type="number" min="0" value="${p.half_bathrooms??''}">
          </div>
        </div>
        <div class="adw-row c3">
          <div class="adw-field">
            <label class="adw-label" for="adwSqft">Sq Footage</label>
            <input class="adw-input" id="adwSqft" type="number" min="0" value="${p.square_footage??''}">
          </div>
          <div class="adw-field">
            <label class="adw-label" for="adwLotSize">Lot Size (sqft)</label>
            <input class="adw-input" id="adwLotSize" type="number" min="0" value="${p.lot_size_sqft??''}">
          </div>
          <div class="adw-field">
            <label class="adw-label" for="adwYearBuilt">Year Built</label>
            <input class="adw-input" id="adwYearBuilt" type="number" min="1800" max="2030" value="${p.year_built??''}">
          </div>
        </div>
        <div class="adw-row c3">
          <div class="adw-field">
            <label class="adw-label" for="adwFloors">Floors</label>
            <input class="adw-input" id="adwFloors" type="number" min="1" value="${p.floors??''}">
          </div>
          <div class="adw-field">
            <label class="adw-label" for="adwParking">Parking</label>
            <input class="adw-input" id="adwParking" type="text" value="${esc(p.parking||'')}" placeholder="2-car garage, driveway">
          </div>
          <div class="adw-field">
            <label class="adw-label" for="adwGarageSpaces">Garage Spaces</label>
            <input class="adw-input" id="adwGarageSpaces" type="number" min="0" value="${p.garage_spaces??''}">
          </div>
        </div>
        <div class="adw-row c3">
          <div class="adw-field">
            <label class="adw-label" for="adwLaundry">Laundry</label>
            <select class="adw-input" id="adwLaundry">${laundryOpts}</select>
          </div>
          <div class="adw-field">
            <label class="adw-label" for="adwHeating">Heating</label>
            <select class="adw-input" id="adwHeating">${heatingOpts}</select>
          </div>
          <div class="adw-field">
            <label class="adw-label" for="adwCooling">Cooling</label>
            <select class="adw-input" id="adwCooling">${coolingOpts}</select>
          </div>
        </div>
        <div class="adw-row c1">
          <div class="adw-field">
            <label class="adw-label" for="adwEvCharging">EV Charging</label>
            <input class="adw-input" id="adwEvCharging" type="text" value="${esc(p.ev_charging||'')}" placeholder="e.g. Level 2, 240V outlet, None">
          </div>
        </div>
      </div>

      <div class="adw-section">
        <div class="adw-section-title"><i class="fas fa-location-dot"></i> Address &amp; Location</div>
        <div class="adw-row c1">
          <div class="adw-field">
            <label class="adw-label" for="adwAddress">Street Address</label>
            <input class="adw-input" id="adwAddress" type="text" value="${esc(p.address||'')}" placeholder="123 Main St">
          </div>
        </div>
        <div class="adw-row c3">
          <div class="adw-field">
            <label class="adw-label" for="adwCity">City</label>
            <input class="adw-input" id="adwCity" type="text" value="${esc(p.city||'')}">
          </div>
          <div class="adw-field">
            <label class="adw-label" for="adwState">State</label>
            <select class="adw-input" id="adwState">${stateOpts}</select>
          </div>
          <div class="adw-field">
            <label class="adw-label" for="adwZip">ZIP</label>
            <input class="adw-input" id="adwZip" type="text" value="${esc(p.zip||'')}" maxlength="10">
          </div>
        </div>
        <div class="adw-row">
          <div class="adw-field">
            <label class="adw-label" for="adwCounty">County</label>
            <input class="adw-input" id="adwCounty" type="text" value="${esc(p.county||'')}">
          </div>
          <div class="adw-field">
            <label class="adw-label" for="adwNeighborhood">Neighborhood</label>
            <input class="adw-input" id="adwNeighborhood" type="text" value="${esc(p.neighborhood||'')}">
          </div>
        </div>
      </div>

      <div class="adw-section">
        <div class="adw-section-title"><i class="fas fa-list-check"></i> Features &amp; Utilities (comma-separated)</div>
        <div class="adw-row">
          <div class="adw-field">
            <label class="adw-label" for="adwAmenities">Amenities</label>
            <input class="adw-input" id="adwAmenities" type="text" value="${esc((p.amenities||[]).join(', '))}" placeholder="Fenced Yard, Patio, Fireplace">
          </div>
          <div class="adw-field">
            <label class="adw-label" for="adwAppliances">Appliances</label>
            <input class="adw-input" id="adwAppliances" type="text" value="${esc((p.appliances||[]).join(', '))}" placeholder="Refrigerator, Dishwasher, Microwave">
          </div>
        </div>
        <div class="adw-row">
          <div class="adw-field">
            <label class="adw-label" for="adwFlooring">Flooring</label>
            <input class="adw-input" id="adwFlooring" type="text" value="${esc((p.flooring||[]).join(', '))}" placeholder="Hardwood, Tile, Carpet">
          </div>
          <div class="adw-field">
            <label class="adw-label" for="adwUtilities">Utilities Included</label>
            <input class="adw-input" id="adwUtilities" type="text" value="${esc((p.utilities_included||[]).join(', '))}" placeholder="Water, Trash, Sewer">
          </div>
        </div>
      </div>

      <div class="adw-section">
        <div class="adw-section-title" style="justify-content:space-between;flex-wrap:wrap;gap:6px">
          <span><i class="fas fa-align-left"></i> Description</span>
          <span class="adw-desc-draft" id="adwDescDraft">Draft restored</span>
        </div>
        <div class="adw-field">
          <textarea class="adw-input adw-desc-ta" id="adwDesc" maxlength="5000" placeholder="Describe the property…">${esc(p.description||'')}</textarea>
          <div class="adw-desc-meta">
            <div class="adw-desc-bar-wrap"><div class="adw-desc-bar" id="adwDescBar"></div></div>
            <span class="adw-desc-count"><span id="adwDescCount">${(p.description||'').length}</span> / 5000</span>
          </div>
        </div>
      </div>

      <div class="adw-section">
        <div class="adw-section-title"><i class="fas fa-sliders"></i> Options</div>
        <div class="adw-toggle-wrap">
          <label class="adw-toggle">
            <input type="checkbox" id="adwFeatured"${p.featured?' checked':''}>
            <span class="adw-slider"></span>
          </label>
          <span style="font-size:13px;color:#374151;font-weight:500">Featured listing</span>
        </div>
      </div>

      <div class="adw-section">
        <div class="adw-section-title"><i class="fas fa-images"></i> Photos (<span id="adwPhotoCount">${_photos.length}</span>)</div>
        <div class="adw-photo-grid" id="adwPhotoGrid">${renderPhotoGrid()}</div>
        <div class="adw-upload-zone" id="adwUploadZone" role="button" tabindex="0" aria-label="Upload photos">
          <div class="adw-upload-zone-icon"><i class="fas fa-cloud-arrow-up"></i></div>
          <div class="adw-upload-zone-text">Drop photos here or <strong>click to browse</strong><br><span style="font-size:10.5px;color:#94a3b8">JPG, PNG, WebP · max 10 MB each</span></div>
          <input type="file" id="adwFileInput" accept="image/jpeg,image/png,image/webp,image/gif" multiple style="display:none">
        </div>
        <div class="adw-pending-grid" id="adwPendingGrid"></div>
        <div class="adw-upload-prog" id="adwUploadProg">
          <div class="adw-upload-prog-row"><span id="adwUploadText">Uploading…</span><span id="adwUploadPct">0%</span></div>
          <div class="adw-upload-prog-bar-wrap"><div class="adw-upload-prog-bar" id="adwUploadBar"></div></div>
        </div>
      </div>

      <div class="adw-section">
        <div class="adw-section-title"><i class="fas fa-sticky-note"></i> Admin Notes (internal only)</div>
        <div class="adw-field">
          <textarea class="adw-input" id="adwAdminNotes" rows="3" maxlength="2000" placeholder="Private admin notes…">${esc(p.admin_notes||'')}</textarea>
        </div>
      </div>

    </div>
    <div class="adw-footer">
      <button class="adw-cancel-btn" id="adwCancelBtn" type="button">Cancel</button>
      <button class="adw-delete-btn" id="adwDeleteBtn" type="button" title="Permanently delete property">
        <i class="fas fa-trash-can"></i> Delete
      </button>
      <a href="${esc(getAdminFullEditUrl(prop))}" data-admin-full-edit="1" target="_blank" rel="noopener" class="adw-full-link">
        <i class="fas fa-arrow-up-right-from-square"></i> Full Edit
      </a>
      <button class="adw-save-btn" id="adwSaveBtn" type="button">
        <i class="fas fa-floppy-disk"></i> Save Changes
      </button>
    </div>`;

  document.body.appendChild(overlay);
  document.body.appendChild(drawer);

  // Capture initial control states right after rendering so Save only updates genuinely changed fields
  const _ADW_FIELD_MAP = [
    ['adwTitle', 'title'],
    ['adwStatus', 'status'],
    ['adwPropType', 'property_type'],
    ['adwSubtype', 'property_subtype'],
    ['adwUnit', 'unit_number'],
    ['adwRent', 'monthly_rent'],
    ['adwDeposit', 'security_deposit'],
    ['adwAppFee', 'application_fee'],
    ['adwHoaFee', 'hoa_fee'],
    ['adwHoaFreq', 'hoa_fee_frequency'],
    ['adwTaxAnnual', 'tax_annual_amount'],
    ['adwBeds', 'bedrooms'],
    ['adwBaths', 'bathrooms'],
    ['adwHalfBaths', 'half_bathrooms'],
    ['adwSqft', 'square_footage'],
    ['adwLotSize', 'lot_size_sqft'],
    ['adwFloors', 'floors'],
    ['adwYearBuilt', 'year_built'],
    ['adwParking', 'parking'],
    ['adwGarageSpaces', 'garage_spaces'],
    ['adwLaundry', 'laundry_type'],
    ['adwHeating', 'heating_type'],
    ['adwCooling', 'cooling_type'],
    ['adwEvCharging', 'ev_charging'],
    ['adwAddress', 'address'],
    ['adwCity', 'city'],
    ['adwState', 'state'],
    ['adwZip', 'zip'],
    ['adwCounty', 'county'],
    ['adwNeighborhood', 'neighborhood'],
    ['adwAmenities', 'amenities'],
    ['adwAppliances', 'appliances'],
    ['adwFlooring', 'flooring'],
    ['adwUtilities', 'utilities_included'],
    ['adwAvailDate', 'available_date'],
    ['adwDesc', 'description'],
    ['adwAdminNotes', 'admin_notes'],
    ['adwFeatured', 'featured'],
  ];
  const _readCtrlRaw = (id) => {
    const el = document.getElementById(id);
    if (!el) return null;
    return el.type === 'checkbox' ? Boolean(el.checked) : String(el.value ?? '');
  };
  const _initialCtrlSnapshot = {};
  _ADW_FIELD_MAP.forEach(([id]) => { _initialCtrlSnapshot[id] = _readCtrlRaw(id); });

  // ── Draft backup key (per-property, sessionStorage only) ──
  const _DRAFT_KEY = `adw_desc_${prop.id}`;

  // ── Auto-grow textarea ──
  function _autoGrow(ta) {
    ta.style.height = 'auto';
    ta.style.height = Math.max(ta.scrollHeight, 160) + 'px';
  }

  // ── Open / close ──
  function openDrawer() {
    overlay.classList.add('open');
    drawer.classList.add('open');
    document.body.style.overflow = 'hidden';
    // Restore sessionStorage draft (only if DB version hasn't changed since draft was saved)
    const ta = document.getElementById('adwDesc');
    const draftEl = document.getElementById('adwDescDraft');
    if (ta) {
      try {
        const saved = sessionStorage.getItem(_DRAFT_KEY);
        if (saved && saved !== ta.value) {
          ta.value = saved;
          if (draftEl) draftEl.classList.add('show');
          _syncDescMeta(ta);
          markDirty();
        }
      } catch(e) {}
      _autoGrow(ta);
    }
    setTimeout(() => document.getElementById('adwTitle')?.focus(), 320);
  }
  async function closeDrawer() {
    if (_dirty && !(await window.CP.UI.confirm('You have unsaved changes. Close without saving?', { title: 'Unsaved Changes', confirmLabel: 'Discard Changes', danger: true }))) return;
    overlay.classList.remove('open');
    drawer.classList.remove('open');
    document.body.style.overflow = '';
  }

  overlay.addEventListener('click', closeDrawer);
  document.getElementById('adwCloseBtn').addEventListener('click', closeDrawer);
  document.getElementById('adwCancelBtn').addEventListener('click', closeDrawer);
  document.getElementById('adwDeleteBtn')?.addEventListener('click', (e) => {
    executeAdminDeleteProperty(prop, e.currentTarget);
  });
  document.addEventListener('keydown', e => {
    if (e.key === 'Escape' && drawer.classList.contains('open')) closeDrawer();
  });

  // ── Dirty tracking ──
  const dirtyBar = document.getElementById('adwDirtyBar');
  const markDirty = () => { _dirty = true; dirtyBar?.classList.add('show'); };
  drawer.querySelectorAll('.adw-input').forEach(el => {
    el.addEventListener('input', markDirty);
    el.addEventListener('change', markDirty);
  });
  document.getElementById('adwFeatured')?.addEventListener('change', markDirty);

  // ── Description — auto-grow + counter bar + draft backup ──
  function _syncDescMeta(ta) {
    const len = ta.value.length;
    const pct = Math.min(100, (len / 5000) * 100);
    const countEl = document.getElementById('adwDescCount');
    const barEl   = document.getElementById('adwDescBar');
    if (countEl) countEl.textContent = len;
    if (barEl) {
      barEl.style.width = pct + '%';
      barEl.classList.toggle('warn', pct >= 70 && pct < 90);
      barEl.classList.toggle('over', pct >= 90);
    }
    _autoGrow(ta);
  }

  let _draftTimer = null;
  const descTA = document.getElementById('adwDesc');
  if (descTA) {
    // Initial size + bar state
    _syncDescMeta(descTA);
    descTA.addEventListener('input', () => {
      _syncDescMeta(descTA);
      markDirty();
      // Debounced draft save
      clearTimeout(_draftTimer);
      _draftTimer = setTimeout(() => {
        try { sessionStorage.setItem(_DRAFT_KEY, descTA.value); } catch(e) {}
      }, 800);
    });
    // On mobile: scroll field into view when keyboard opens
    descTA.addEventListener('focus', () => {
      setTimeout(() => descTA.scrollIntoView({ behavior: 'smooth', block: 'nearest' }), 350);
    });
  }

  // ── Photo management ──
  const photoGrid = document.getElementById('adwPhotoGrid');

  function refreshPhotos(markDirtyState = true) {
    if (photoGrid) photoGrid.innerHTML = renderPhotoGrid();
    const countEl = document.getElementById('adwPhotoCount');
    if (countEl) countEl.textContent = _photos.length;
    bindPhotos();
    if (markDirtyState) markDirty();
  }
  function bindPhotos() {
    photoGrid?.querySelectorAll('[data-del]').forEach(btn => {
      btn.addEventListener('click', async () => {
        const idx = parseInt(btn.dataset.del);
        const ph  = _photos[idx];
        if (!ph) return;
        if (!(await window.CP.UI.confirm(`Delete photo ${idx+1}? This cannot be undone.`, { title: 'Delete Photo', confirmLabel: 'Delete Photo', danger: true }))) return;
        if (!ph.id) {
          _photos.splice(idx, 1);
          refreshPhotos(false);
          return;
        }

        // Quick-edit photo removal is immediate. Previously this only queued
        // the ID in memory, so tapping X appeared to do nothing unless the
        // user also found and pressed Save Changes.
        btn.disabled = true;
        btn.textContent = '…';
        try {
          const { data, error } = await window.CP.sb()
            .from('property_photos')
            .delete()
            .eq('id', ph.id)
            .select('id');
          if (error) throw new Error(error.message || 'Photo deletion failed');
          if (!Array.isArray(data) || data.length !== 1) {
            throw new Error('Photo could not be deleted. It may already be gone or you may not have permission.');
          }

          _photos.splice(idx, 1);
          refreshPhotos(false);

          // Keep display_order contiguous after an immediate deletion.
          const orderResults = await Promise.all(_photos.map((photo, order) =>
            window.CP.sb().from('property_photos')
              .update({ display_order: order })
              .eq('id', photo.id)
          ));
          const orderError = orderResults.find(result => result.error)?.error;
          if (orderError && typeof showToast === 'function') {
            showToast('Photo deleted, but gallery order could not be refreshed.', 'error');
          }

          // Best-effort ImageKit cleanup; the database row is already gone.
          if (ph.file_id && window.CONFIG?.SUPABASE_URL && window.CONFIG?.SUPABASE_ANON_KEY) {
            window.CP.Auth.getSession().then(session => {
              if (!session?.access_token) return;
              fetch(`${window.CONFIG.SUPABASE_URL}/functions/v1/imagekit-delete`, {
                method: 'POST',
                headers: {
                  'Content-Type': 'application/json',
                  'apikey': window.CONFIG.SUPABASE_ANON_KEY,
                  'Authorization': `Bearer ${session.access_token}`,
                },
                body: JSON.stringify({ fileId: ph.file_id }),
              }).catch(() => {});
            }).catch(() => {});
          }

          if (typeof showToast === 'function') showToast('Photo deleted.', 'success');
        } catch (error) {
          btn.disabled = false;
          btn.textContent = '✕';
          if (typeof showToast === 'function') {
            showToast('Photo deletion failed: ' + (error.message || error), 'error');
          }
        }
      });
    });
    photoGrid?.querySelectorAll('[data-mv]').forEach(btn => {
      btn.addEventListener('click', () => {
        const idx = parseInt(btn.dataset.mv);
        const dir = parseInt(btn.dataset.dir);
        const ni  = idx + dir;
        if (ni < 0 || ni >= _photos.length) return;
        [_photos[idx], _photos[ni]] = [_photos[ni], _photos[idx]];
        refreshPhotos();
      });
    });
  }
  bindPhotos();

  // ── Photo upload helpers ──────────────────────────────────────────────────
  const _pendingMap = new Map();
  let _uploading = false;

  async function _adwCompress(file, maxPx = 2048, quality = 0.92) {
    let bmp;
    try { bmp = await createImageBitmap(file); } catch {
      if (file.size > 4 * 1024 * 1024) throw new Error(`"${file.name}" is too large (${(file.size / 1048576).toFixed(1)} MB). Use a smaller image.`);
      return file;
    }
    const scale = Math.min(1, maxPx / Math.max(bmp.width, bmp.height));
    const canvas = document.createElement('canvas');
    canvas.width  = Math.round(bmp.width  * scale);
    canvas.height = Math.round(bmp.height * scale);
    canvas.getContext('2d').drawImage(bmp, 0, 0, canvas.width, canvas.height);
    bmp.close?.();
    return new Promise((res, rej) =>
      canvas.toBlob(b => b ? res(b) : rej(new Error('Compression failed')), 'image/jpeg', quality)
    );
  }

  function _adwToBase64(blob) {
    return new Promise((res, rej) => {
      const r = new FileReader();
      r.onload  = () => res(r.result);
      r.onerror = () => rej(new Error('Failed to read file'));
      r.readAsDataURL(blob);
    });
  }

  async function _adwUploadPhoto(file, onProgress) {
    if (!window.CONFIG?.SUPABASE_URL || !window.CONFIG?.SUPABASE_ANON_KEY)
      throw new Error('Upload service not configured');
    const { data: { session } } = await window.CP.sb().auth.getSession();
    if (!session?.access_token) throw new Error('Session expired — please log back in');
    onProgress?.(5);
    const compressed = await _adwCompress(file);
    onProgress?.(20);
    const base64 = await _adwToBase64(compressed);
    onProgress?.(35);
    const safeName = `${Date.now()}-${Math.random().toString(36).slice(2, 8)}.jpg`;
    const folder   = `/properties/${prop.id}`;
    return new Promise((resolve, reject) => {
      const xhr = new XMLHttpRequest();
      xhr.upload.onprogress = e => {
        if (e.lengthComputable) onProgress?.(40 + Math.round((e.loaded / e.total) * 45));
      };
      xhr.onload = () => {
        onProgress?.(100);
        let d; try { d = JSON.parse(xhr.responseText); } catch { d = {}; }
        if (d.success) resolve({ url: d.url, fileId: d.fileId ?? null });
        else reject(new Error(d.error || `Upload failed (HTTP ${xhr.status})`));
      };
      xhr.onerror   = () => reject(new Error('Network error — check connection'));
      xhr.ontimeout = () => reject(new Error('Upload timed out'));
      xhr.timeout   = 55_000;
      xhr.open('POST', `${window.CONFIG.SUPABASE_URL}/functions/v1/imagekit-upload`);
      xhr.setRequestHeader('apikey',        window.CONFIG.SUPABASE_ANON_KEY);
      xhr.setRequestHeader('Authorization', `Bearer ${session.access_token}`);
      xhr.setRequestHeader('Content-Type',  'application/json');
      xhr.send(JSON.stringify({ fileData: base64, fileName: safeName, folder }));
    });
  }

  function _adwAddPending(file) {
    if (['image/heic', 'image/heif'].includes(file.type.toLowerCase()) || /\.heic$/i.test(file.name)) {
      if (typeof showToast === 'function') showToast(`"${file.name}" is HEIC. Convert to JPG first.`, 'error'); return;
    }
    if (file.size > 10 * 1024 * 1024) {
      if (typeof showToast === 'function') showToast(`"${file.name}" exceeds the 10 MB limit.`, 'error'); return;
    }
    for (const f of _pendingMap.values()) { if (f.name === file.name && f.size === file.size) return; }
    const sid  = `adwp${Date.now()}${Math.random().toString(36).slice(2, 6)}`;
    _pendingMap.set(sid, file);

    const item = document.createElement('div');
    item.className = 'adw-pending-item';
    item.dataset.pendingId = sid;
    const shortName = file.name.length > 18 ? file.name.slice(0, 15) + '…' : file.name;
    item.innerHTML = `<div class="adw-pending-overlay" id="adw-ovl-${sid}">
      <i class="fas fa-clock" style="color:rgba(255,255,255,.8);font-size:13px"></i>
      <span style="color:#fff;font-size:.62rem;text-align:center;word-break:break-word;max-width:76px">${esc(shortName)}</span>
      <button data-rm-pending="${sid}" type="button" style="padding:1px 6px;border-radius:3px;font-size:.6rem;background:rgba(220,38,38,.85);color:#fff;border:none;cursor:pointer;margin-top:1px">✕ Remove</button>
    </div>`;
    const reader = new FileReader();
    reader.onload = ev => {
      const img = document.createElement('img'); img.src = ev.target.result; img.alt = '';
      item.insertBefore(img, item.firstChild);
    };
    reader.readAsDataURL(file);
    document.getElementById('adwPendingGrid')?.appendChild(item);
    markDirty();
  }

  // Pending grid — remove a queued file
  document.getElementById('adwPendingGrid')?.addEventListener('click', e => {
    const btn = e.target.closest('[data-rm-pending]');
    if (!btn || _uploading) return;
    const sid = btn.dataset.rmPending;
    _pendingMap.delete(sid);
    document.querySelector(`[data-pending-id="${sid}"]`)?.remove();
  });

  // File input
  const adwFileInput = document.getElementById('adwFileInput');
  adwFileInput?.addEventListener('change', e => {
    [...e.target.files].forEach(_adwAddPending);
    adwFileInput.value = '';
  });

  // Upload zone — click to browse
  const adwUploadZone = document.getElementById('adwUploadZone');
  adwUploadZone?.addEventListener('click', e => {
    if (!e.target.closest('[data-rm-pending]')) adwFileInput?.click();
  });
  adwUploadZone?.addEventListener('keydown', e => {
    if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); adwFileInput?.click(); }
  });
  adwUploadZone?.addEventListener('dragover',  e => { e.preventDefault(); adwUploadZone.classList.add('drag-over'); });
  adwUploadZone?.addEventListener('dragleave', () => adwUploadZone.classList.remove('drag-over'));
  adwUploadZone?.addEventListener('drop', e => {
    e.preventDefault(); adwUploadZone.classList.remove('drag-over');
    [...e.dataTransfer.files].forEach(_adwAddPending);
  });

  // ── Save ──
  document.getElementById('adwSaveBtn').addEventListener('click', async () => {
    const sb = document.getElementById('adwSaveBtn');
    sb.disabled = true;
    sb.innerHTML = '<i class="fas fa-spinner fa-spin"></i> Saving…';

    const num = (id) => {
      const v = document.getElementById(id)?.value;
      return v !== '' && v != null ? parseFloat(v) : null;
    };
    const int = (id) => {
      const v = document.getElementById(id)?.value;
      return v !== '' && v != null ? parseInt(v) : null;
    };
    const str = (id) => document.getElementById(id)?.value.trim() || null;
    const csvArr = (id) => {
      const v = document.getElementById(id)?.value || '';
      return v.split(',').map(s => s.trim()).filter(Boolean);
    };

    const allValues = {
      title:                str('adwTitle'),
      status:               document.getElementById('adwStatus')?.value || prop.status,
      property_type:        document.getElementById('adwPropType')?.value || null,
      property_subtype:     str('adwSubtype'),
      unit_number:          str('adwUnit'),
      monthly_rent:         num('adwRent'),
      security_deposit:     num('adwDeposit'),
      application_fee:      num('adwAppFee'),
      hoa_fee:              num('adwHoaFee'),
      hoa_fee_frequency:    str('adwHoaFreq'),
      tax_annual_amount:    num('adwTaxAnnual'),
      bedrooms:             int('adwBeds'),
      bathrooms:            num('adwBaths'),
      half_bathrooms:       int('adwHalfBaths'),
      square_footage:       int('adwSqft'),
      lot_size_sqft:        int('adwLotSize'),
      floors:               int('adwFloors'),
      year_built:           int('adwYearBuilt'),
      parking:              str('adwParking'),
      garage_spaces:        int('adwGarageSpaces'),
      laundry_type:         document.getElementById('adwLaundry')?.value || null,
      heating_type:         document.getElementById('adwHeating')?.value || null,
      cooling_type:         document.getElementById('adwCooling')?.value || null,
      ev_charging:          str('adwEvCharging'),
      address:              str('adwAddress'),
      city:                 str('adwCity'),
      state:                document.getElementById('adwState')?.value || null,
      zip:                  str('adwZip'),
      county:               str('adwCounty'),
      neighborhood:         str('adwNeighborhood'),
      amenities:            csvArr('adwAmenities'),
      appliances:           csvArr('adwAppliances'),
      flooring:             csvArr('adwFlooring'),
      utilities_included:   csvArr('adwUtilities'),
      available_date:       document.getElementById('adwAvailDate')?.value || null,
      description:          str('adwDesc'),
      admin_notes:          str('adwAdminNotes'),
      featured:             document.getElementById('adwFeatured')?.checked ?? false,
    };

    const payload = {};
    _ADW_FIELD_MAP.forEach(([id, field]) => {
      if (_readCtrlRaw(id) !== _initialCtrlSnapshot[id]) {
        payload[field] = allValues[field];
      }
    });

    try {
      const changedFieldKeys = Object.keys(payload);
      if (changedFieldKeys.length > 0) {
        const nowIso = new Date().toISOString();
        payload.updated_at = nowIso;
        const baseProv = (prop.field_provenance && typeof prop.field_provenance === 'object') ? { ...prop.field_provenance } : {};
        changedFieldKeys.forEach((k) => {
          const prev = JSON.stringify(prop[k] ?? null);
          const next = JSON.stringify(payload[k] ?? null);
          if (prev !== next) {
            baseProv[k] = { origin: 'admin_edited', edited_at: nowIso };
          }
        });
        payload.field_provenance = baseProv;

        // 1. Save only changed property fields
        const res = await window.CP.Properties.update(prop.id, payload);
        if (!res.ok) throw new Error(res.error || 'Property update failed');

        // Keep initial snapshot synced in case Save is triggered again without reload
        _ADW_FIELD_MAP.forEach(([id]) => { _initialCtrlSnapshot[id] = _readCtrlRaw(id); });
      }

      // 2. Persist photo order. Photo deletions are applied immediately when
      // the X button is tapped, so Save Changes only needs to preserve order.
      await Promise.all(_photos.map((ph, i) =>
        window.CP.sb().from('property_photos').update({ display_order: i }).eq('id', ph.id)
      ));

      // 3. Upload pending new photos
      if (_pendingMap.size > 0) {
        _uploading = true;
        const uploadProg = document.getElementById('adwUploadProg');
        const uploadBar  = document.getElementById('adwUploadBar');
        const uploadText = document.getElementById('adwUploadText');
        const uploadPct  = document.getElementById('adwUploadPct');
        if (uploadProg) uploadProg.style.display = '';

        const entries    = [..._pendingMap.entries()];
        const total      = entries.length;
        let   successCnt = 0;

        for (let idx = 0; idx < total; idx++) {
          const [sid, file] = entries[idx];
          const ovlEl  = document.getElementById(`adw-ovl-${sid}`);
          const itemEl = document.querySelector(`[data-pending-id="${sid}"]`);
          sb.innerHTML = `<i class="fas fa-spinner fa-spin"></i> Uploading ${idx + 1}/${total}…`;
          if (ovlEl) ovlEl.innerHTML = '<i class="fas fa-spinner fa-spin" style="color:#60a5fa;font-size:13px"></i>';

          const pctBase = Math.round((idx / total) * 100);
          if (uploadBar)  uploadBar.style.width  = pctBase + '%';
          if (uploadPct)  uploadPct.textContent  = pctBase + '%';
          if (uploadText) uploadText.textContent = `Uploading ${idx + 1} of ${total}…`;

          try {
            const result = await _adwUploadPhoto(file, (pct) => {
              const overall = Math.round(((idx + pct / 100) / total) * 100);
              if (uploadBar) uploadBar.style.width = overall + '%';
              if (uploadPct) uploadPct.textContent = overall + '%';
            });
            const { error: insErr } = await window.CP.sb()
              .rpc('add_property_photo', {
                p_property_id:  prop.id,
                p_url:          result.url,
                p_file_id:      result.fileId || null,
                p_display_order: null,
                p_is_hero:      false,
              });
            if (insErr) throw new Error(insErr.message);
            successCnt++;
            _pendingMap.delete(sid);
            if (ovlEl)  ovlEl.innerHTML = '<i class="fas fa-check-circle" style="color:#4ade80;font-size:15px"></i>';
            if (itemEl) itemEl.style.borderColor = 'rgba(34,197,94,.7)';
          } catch (err) {
            const msg = String(err?.message || err).slice(0, 70);
            if (ovlEl)  ovlEl.innerHTML = `<i class="fas fa-times-circle" style="color:#f87171;font-size:13px"></i><span style="color:#f87171;font-size:.6rem;text-align:center;word-break:break-word;max-width:76px">${esc(msg)}</span>`;
            if (itemEl) itemEl.style.borderColor = 'rgba(239,68,68,.6)';
          }
          if (idx < total - 1) await new Promise(r => setTimeout(r, 400));
        }

        if (uploadBar)  uploadBar.style.width  = '100%';
        if (uploadPct)  uploadPct.textContent  = '100%';
        _uploading = false;

        if (successCnt > 0) {
          if (typeof showToast === 'function') showToast(`${successCnt} photo${successCnt > 1 ? 's' : ''} uploaded!`, 'success');
          // Audit log for uploads (non-blocking)
          try {
            const session = await window.CP.Auth.getSession();
            if (session?.user?.id) {
              await window.CP.sb().from('admin_actions').insert({
                action: 'property.photo_upload', target_type: 'property',
                target_id: prop.id, metadata: { count: successCnt },
                user_id: session.user.id,
              });
            }
          } catch(e) {}
        } else {
          if (typeof showToast === 'function') showToast('Photo uploads failed — see errors above.', 'error');
        }

        // Fade out progress bar after a moment
        setTimeout(() => { if (uploadProg) uploadProg.style.display = 'none'; }, 1500);
      }

      // 4. Audit log for property edit
      try {
        const session = await window.CP.Auth.getSession();
        if (session?.user?.id) {
          await window.CP.sb().from('admin_actions').insert({
            action:'property.edit', target_type:'property', target_id:prop.id,
            metadata:{ edited_fields: Object.keys(payload).filter(k => payload[k] !== null && k !== 'updated_at') },
            user_id: session.user.id,
          });
        }
      } catch(e) {}

      // 5. Sync in-memory prop + visible UI
      Object.assign(prop, payload);
      syncAdminContextLinks(prop);

      // ── Admin chrome ──
      const bannerTitle = document.getElementById('adminBannerTitle');
      if (bannerTitle && payload.title) { bannerTitle.textContent = payload.title; bannerTitle.title = payload.title; }
      const bannerSel = document.getElementById('adminStatusSelect');
      if (bannerSel && payload.status) bannerSel.value = payload.status;
      const notesField = document.getElementById('adminNotesField');
      if (notesField && 'admin_notes' in payload) notesField.value = payload.admin_notes || '';

      // ── Live property page DOM patch (no refresh needed) ──
      const _esc2 = s => String(s ?? '').replace(/&/g,'&amp;').replace(/</g,'&lt;').replace(/>/g,'&gt;');
      // Title
      if (payload.title) {
        const el = document.getElementById('detailTitle');
        if (el) el.textContent = payload.title;
        document.title = payload.title + ' — Choice Properties';
      }
      // Price — every occurrence on the page
      if (payload.monthly_rent != null) {
        const rentFmt = '$' + Number(payload.monthly_rent).toLocaleString();
        const dp = document.getElementById('detailPrice');
        if (dp) dp.innerHTML = rentFmt + '<span>/month</span>';
        const sp = document.getElementById('sidebarPrice');
        if (sp) sp.innerHTML = rentFmt + '<span>/month</span>';
        const sr = document.getElementById('sidebarRent');
        if (sr) sr.textContent = rentFmt;
        const mb = document.getElementById('mobBarRent');
        if (mb) mb.textContent = rentFmt + '/mo';
      }
      // Address
      if (payload.address || payload.unit_number !== undefined || payload.city || payload.state || payload.zip) {
        const ae = document.getElementById('detailAddress');
        const unitSeg = payload.unit_number ? ' ' + _esc2(payload.unit_number) : '';
        if (ae) ae.innerHTML = '<i class="fas fa-map-marker-alt"></i> '
          + _esc2(payload.address||prop.address||'') + unitSeg + ', '
          + _esc2(payload.city||prop.city||'') + ', '
          + _esc2(payload.state||prop.state||'') + ' '
          + _esc2(payload.zip||prop.zip||'');
      }
      // Description — re-render paragraphs + truncation
      if (payload.description != null) {
        const de = document.getElementById('detailDesc');
        if (de) {
          const nxt = de.nextElementSibling;
          if (nxt?.classList.contains('detail-read-more')) nxt.remove();
          de.classList.remove('truncated');
          const paras = (payload.description||'').split(/\n+/).map(s=>s.trim()).filter(Boolean);
          de.innerHTML = paras.length
            ? paras.map(s=>`<p>${_esc2(s)}</p>`).join('')
            : '<p>No additional description provided.</p>';
          if ((payload.description||'').length > 300) {
            de.classList.add('truncated');
            const rm = document.createElement('button');
            rm.className = 'detail-read-more';
            rm.innerHTML = '<i class="fas fa-chevron-down" style="font-size:11px"></i> Read more';
            rm.addEventListener('click', () => { de.classList.remove('truncated'); rm.remove(); });
            de.insertAdjacentElement('afterend', rm);
          }
        }
      }

      // Clear sessionStorage draft on successful save
      try { sessionStorage.removeItem(_DRAFT_KEY); } catch(e) {}
      const draftEl2 = document.getElementById('adwDescDraft');
      if (draftEl2) draftEl2.classList.remove('show');

      _dirty = false;
      dirtyBar?.classList.remove('show');
      if (typeof showToast === 'function') showToast('Saved — page updated ✓', 'success');
      setTimeout(closeDrawer, 700);

    } catch(e) {
      _uploading = false;
      if (typeof showToast === 'function') showToast('Save failed: ' + e.message, 'error');
    } finally {
      sb.disabled = false;
      sb.innerHTML = '<i class="fas fa-floppy-disk"></i> Save Changes';
    }
  });

  return { open: openDrawer, close: closeDrawer };
}

// ─────────────────────────────────────────────────────────────────────────────
// ENRICHMENT SECTIONS
// ─────────────────────────────────────────────────────────────────────────────

/* ── Shared enrichment stylesheet (injected once) ───────────────────────── */
function injectEnrichmentStyles() {
  if (document.getElementById('cp-enrichment-styles')) return;
  const s = document.createElement('style');
  s.id = 'cp-enrichment-styles';
  s.textContent = `
    /* Renter requirement chips */
    .req-chip {
      display: flex;
      align-items: center;
      gap: 12px;
      padding: 12px 16px;
      border-radius: 12px;
      flex: 1;
      min-width: 170px;
      background: var(--m-surface-2);
      border: 1px solid var(--m-border);
      box-sizing: border-box;
    }
    .req-chip-label {
      font-size: 11px;
      font-weight: 700;
      letter-spacing: .05em;
      text-transform: uppercase;
      color: var(--m-muted);
      line-height: 1.2;
    }
    .req-chip-value {
      font-size: 13.5px;
      font-weight: 700;
      color: var(--m-ink);
      margin-top: 3px;
      line-height: 1.3;
    }
    .req-chip i { font-size: 16px; width: 20px; text-align: center; flex-shrink: 0; }
    
    .req-chip.req-emerald { border-color: rgba(16,185,129,.35); background: rgba(16,185,129,.08); }
    .req-chip.req-emerald i { color: #10b981; }
    .req-chip.req-emerald .req-chip-label { color: #059669; }
    .req-chip.req-emerald .req-chip-value { color: var(--m-ink); }

    .req-chip.req-rose { border-color: rgba(239,68,68,.35); background: rgba(239,68,68,.08); }
    .req-chip.req-rose i { color: #ef4444; }
    .req-chip.req-rose .req-chip-label { color: #e11d48; }
    .req-chip.req-rose .req-chip-value { color: var(--m-ink); }

    .req-chip.req-blue { border-color: rgba(0,106,255,.35); background: var(--m-brand-pale); }
    .req-chip.req-blue i { color: var(--m-brand); }
    .req-chip.req-blue .req-chip-label { color: var(--m-brand); }
    .req-chip.req-blue .req-chip-value { color: var(--m-ink); }

    .req-chip.req-amber { border-color: rgba(212,160,23,.35); background: var(--m-gold-pale); }
    .req-chip.req-amber i { color: var(--m-gold); }
    .req-chip.req-amber .req-chip-label { color: #b45309; }
    .req-chip.req-amber .req-chip-value { color: var(--m-ink); }

    /* Dark mode chips */
    html[data-theme="dark"] .req-chip {
      background: var(--m-surface-2) !important;
      border-color: var(--m-border) !important;
    }
    html[data-theme="dark"] .req-chip-label { color: var(--m-muted) !important; }
    html[data-theme="dark"] .req-chip-value { color: var(--m-ink) !important; }
    html[data-theme="dark"] .req-chip.req-emerald { background: rgba(16,185,129,.14) !important; }
    html[data-theme="dark"] .req-chip.req-emerald i { color: #34d399 !important; }
    html[data-theme="dark"] .req-chip.req-emerald .req-chip-label { color: #34d399 !important; }
    html[data-theme="dark"] .req-chip.req-rose { background: rgba(239,68,68,.14) !important; }
    html[data-theme="dark"] .req-chip.req-rose i { color: #fb7185 !important; }
    html[data-theme="dark"] .req-chip.req-rose .req-chip-label { color: #fb7185 !important; }
    html[data-theme="dark"] .req-chip.req-blue { background: rgba(59,130,246,.16) !important; }
    html[data-theme="dark"] .req-chip.req-blue i { color: #60a5fa !important; }
    html[data-theme="dark"] .req-chip.req-blue .req-chip-label { color: #60a5fa !important; }
    html[data-theme="dark"] .req-chip.req-amber { background: rgba(212,160,23,.14) !important; }
    html[data-theme="dark"] .req-chip.req-amber i { color: #fbbf24 !important; }
    html[data-theme="dark"] .req-chip.req-amber .req-chip-label { color: #fbbf24 !important; }
    @media (prefers-color-scheme: dark) {
      html:not([data-theme="light"]) .req-chip {
        background: var(--m-surface-2) !important;
        border-color: var(--m-border) !important;
      }
      html:not([data-theme="light"]) .req-chip-label { color: var(--m-muted) !important; }
      html:not([data-theme="light"]) .req-chip-value { color: var(--m-ink) !important; }
      html:not([data-theme="light"]) .req-chip.req-emerald { background: rgba(16,185,129,.14) !important; }
      html:not([data-theme="light"]) .req-chip.req-emerald i { color: #34d399 !important; }
      html:not([data-theme="light"]) .req-chip.req-emerald .req-chip-label { color: #34d399 !important; }
      html:not([data-theme="light"]) .req-chip.req-rose { background: rgba(239,68,68,.14) !important; }
      html:not([data-theme="light"]) .req-chip.req-rose i { color: #fb7185 !important; }
      html:not([data-theme="light"]) .req-chip.req-rose .req-chip-label { color: #fb7185 !important; }
      html:not([data-theme="light"]) .req-chip.req-blue { background: rgba(59,130,246,.16) !important; }
      html:not([data-theme="light"]) .req-chip.req-blue i { color: #60a5fa !important; }
      html:not([data-theme="light"]) .req-chip.req-blue .req-chip-label { color: #60a5fa !important; }
      html:not([data-theme="light"]) .req-chip.req-amber { background: rgba(212,160,23,.14) !important; }
      html:not([data-theme="light"]) .req-chip.req-amber i { color: #fbbf24 !important; }
      html:not([data-theme="light"]) .req-chip.req-amber .req-chip-label { color: #fbbf24 !important; }
    }

    /* Property detail cards */
    .pf-card { border:1px solid var(--m-border); border-radius:12px; overflow:hidden;
      margin-bottom:10px; background:var(--m-surface); }
    .pf-card-head { background:var(--m-surface-2); border-bottom:1px solid var(--m-border);
      padding:9px 14px; display:flex; align-items:center; gap:7px; }
    .pf-card-head-text { font-size:10.5px; font-weight:700; letter-spacing:.08em;
      text-transform:uppercase; color:var(--m-soft); }
    .pf-card-body { padding:0 14px; }
    .pf-row { display:flex; justify-content:space-between; align-items:center;
      padding:10px 0; border-bottom:1px solid var(--m-border); gap:8px; }
    .pf-row-last { border-bottom:none; }
    .pf-row-label { font-size:13px; color:var(--m-muted); flex-shrink:0; }
    .pf-row-value { font-size:13px; font-weight:600; color:var(--m-ink);
      text-align:right; word-break:break-word; max-width:58%; }

    /* Walk Score / Schools cards */
    .score-card { display:flex; align-items:center; gap:14px; padding:16px;
      border:1.5px solid var(--m-border); border-radius:12px; text-decoration:none;
      color:inherit; background:var(--m-surface-2); transition:border-color .15s, box-shadow .15s; }
    .score-card:hover { border-color:var(--m-brand); box-shadow:var(--m-shadow-sm); }
    .score-card-title { font-weight:700; font-size:14px; color:var(--m-ink); }
    .score-card-sub { font-size:12px; color:var(--m-muted); margin-top:2px; }
    .score-card-cta { font-size:11.5px; color:var(--m-brand); margin-top:5px; font-weight:600; }

    /* Similar listing cards */
    .similar-card { display:flex; border:1.5px solid var(--m-border); border-radius:12px;
      overflow:hidden; text-decoration:none; color:inherit; background:var(--m-surface);
      transition:border-color .15s, box-shadow .15s; }
    .similar-card:hover { border-color:var(--m-brand); box-shadow:var(--m-shadow-sm); }
    .similar-card-photo { width:96px; height:90px; flex-shrink:0;
      background:var(--m-surface-2); overflow:hidden; }
    .similar-card-photo img { width:100%; height:100%; object-fit:cover; display:block; }
    .similar-card-body { padding:11px 14px; flex:1; min-width:0; }
    .similar-card-price { font-size:15px; font-weight:800; color:var(--m-ink);
      letter-spacing:-.02em; line-height:1.2; }
    .similar-card-title { font-size:12.5px; font-weight:600; color:var(--m-ink); margin-top:3px;
      white-space:nowrap; overflow:hidden; text-overflow:ellipsis; }
    .similar-card-meta { font-size:11.5px; color:var(--m-muted); margin-top:2px; }
    .similar-card-addr { font-size:11px; color:var(--m-soft); margin-top:1px;
      white-space:nowrap; overflow:hidden; text-overflow:ellipsis; }

    /* Neighborhood Banner & Cards */
    .neighborhood-banner {
      background: var(--m-surface-2); border: 1px solid var(--m-border);
      border-radius: 12px; padding: 14px 18px; margin-bottom: 18px;
      display: flex; align-items: flex-start; gap: 14px;
    }
    .nb-icon-box {
      width: 38px; height: 38px; border-radius: 10px; background: rgba(0,106,255,.12);
      display: flex; align-items: center; justify-content: center; color: var(--m-brand);
      font-size: 17px; flex-shrink: 0;
    }
    .nb-title { font-size: 14.5px; font-weight: 700; color: var(--m-ink); }
    .nb-county-tag { font-size: 11.5px; font-weight: 600; background: var(--m-border); color: var(--m-muted); padding: 2px 8px; border-radius: 6px; }
    .nb-verified-tag { font-size: 11px; font-weight: 600; background: rgba(16,185,129,.14); color: #059669; padding: 2px 8px; border-radius: 6px; }
    .nb-desc { font-size: 13px; color: var(--m-muted); margin-top: 6px; line-height: 1.45; }
    .nb-sub { font-size: 12.5px; color: var(--m-soft); margin-top: 3px; }

    /* School Card Item */
    .school-card-item {
      display: flex; align-items: center; justify-content: space-between;
      background: var(--m-surface); padding: 11px 14px; border-radius: 10px;
      border: 1px solid var(--m-border); text-decoration: none; color: inherit;
      transition: all .15s ease;
    }
    .school-card-item:hover {
      border-color: var(--m-brand); transform: translateY(-1px);
      box-shadow: var(--m-shadow-sm);
    }
    .school-card-name { font-size: 13px; font-weight: 700; color: var(--m-ink); white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
    .school-card-type { font-size: 11px; color: var(--m-muted); margin-top: 2px; }
    .school-card-rating { font-size: 13px; font-weight: 800; padding: 2px 8px; border-radius: 6px; display: inline-block; }
    .school-card-explore { font-size: 10px; font-weight: 700; color: var(--m-brand); margin-top: 3px; opacity: 0.85; }
    .school-card-item:hover .school-card-explore { opacity: 1; text-decoration: underline; }

    /* Leaflet map legend & popup base styles (light defaults) */
    .cp-map-legend {
      padding: 8px 11px;
      background: rgba(255, 255, 255, 0.94);
      color: #0f172a;
      border: 1px solid rgba(15, 23, 42, 0.16);
      border-radius: 8px;
      box-shadow: 0 4px 14px rgba(0, 0, 0, 0.18);
      font: 12px/1.6 system-ui, -apple-system, sans-serif;
      backdrop-filter: blur(6px);
      -webkit-backdrop-filter: blur(6px);
    }
    .cp-map-legend-item {
      display: flex;
      align-items: center;
      gap: 7px;
      color: #0f172a;
      font-weight: 600;
    }
    .cp-map-legend-dot {
      width: 8px;
      height: 8px;
      border-radius: 50%;
      display: inline-block;
      flex-shrink: 0;
    }
    .cp-map-legend-label {
      color: #0f172a;
    }
    .cp-map-popup {
      font-family: inherit;
      min-width: 170px;
      color: #0f172a;
    }
    .cp-map-popup-title {
      font-weight: 800;
      font-size: 13px;
      color: #0f172a;
      line-height: 1.3;
    }
    .cp-map-popup-sub {
      font-size: 11.5px;
      color: #475569;
      margin-top: 2px;
      line-height: 1.4;
    }
    .cp-map-popup-meta {
      display: flex;
      align-items: center;
      justify-content: space-between;
      margin-top: 8px;
      padding-top: 6px;
      border-top: 1px solid rgba(15, 23, 42, 0.12);
    }
    .cp-map-popup-tag {
      font-size: 10.5px;
      font-weight: 700;
      color: #475569;
      background: rgba(148, 163, 184, 0.16);
      padding: 2px 7px;
      border-radius: 4px;
    }
    .cp-map-popup-price {
      font-size: 12px;
      font-weight: 800;
      color: #0f172a;
    }

    /* Leaflet dark theme styling */
    html[data-theme="dark"] .leaflet-popup-content-wrapper {
      background: #1f1812 !important; color: #f5f1e8 !important; border: 1px solid #3d3324 !important;
      box-shadow: 0 8px 24px rgba(0,0,0,0.55) !important;
    }
    html[data-theme="dark"] .leaflet-popup-content,
    html[data-theme="dark"] .leaflet-popup-content strong,
    html[data-theme="dark"] .cp-map-popup,
    html[data-theme="dark"] .cp-map-popup-title,
    html[data-theme="dark"] .cp-map-popup-price { color: #f5f1e8 !important; }
    html[data-theme="dark"] .cp-map-popup-sub { color: #b8aea0 !important; }
    html[data-theme="dark"] .cp-map-popup-meta { border-top-color: #3d3324 !important; }
    html[data-theme="dark"] .cp-map-popup-tag { background: rgba(245, 241, 232, 0.10) !important; color: #e0d8c8 !important; }
    html[data-theme="dark"] .leaflet-popup-tip { background: #1f1812 !important; border: 1px solid #3d3324 !important; }
    html[data-theme="dark"] .leaflet-popup-close-button { color: #b8aea0 !important; }
    html[data-theme="dark"] .leaflet-container { background: #181410 !important; }
    html[data-theme="dark"] .leaflet-container .leaflet-control-attribution {
      background: rgba(24, 20, 16, 0.90) !important; color: #b8aea0 !important;
      border-top-left-radius: 6px;
    }
    html[data-theme="dark"] .leaflet-container .leaflet-control-attribution a { color: #f4d27a !important; }
    html[data-theme="dark"] .leaflet-bar {
      border-color: #3d3324 !important; box-shadow: 0 2px 8px rgba(0,0,0,0.45) !important;
    }
    html[data-theme="dark"] .leaflet-bar a,
    html[data-theme="dark"] .leaflet-bar a:hover {
      background-color: #1f1812 !important; color: #f5f1e8 !important;
      border-bottom-color: #2e261c !important;
    }
    html[data-theme="dark"] .cp-map-legend {
      background: rgba(24, 20, 16, 0.94) !important; color: #f5f1e8 !important; border-color: #3d3324 !important;
      box-shadow: 0 4px 16px rgba(0,0,0,0.55) !important;
    }
    html[data-theme="dark"] .cp-map-legend-item,
    html[data-theme="dark"] .cp-map-legend-label {
      color: #f5f1e8 !important;
    }
    #propertyMiniMap.cp-map-dark { background: #141210 !important; }
    #propertyMiniMap.cp-map-dark .leaflet-tile-pane {
      filter: invert(92%) hue-rotate(180deg) brightness(94%) contrast(90%) saturate(75%);
    }
    @media (prefers-color-scheme: dark) {
      html:not([data-theme="light"]) .leaflet-popup-content-wrapper {
        background: #1f1812 !important; color: #f5f1e8 !important; border: 1px solid #3d3324 !important;
        box-shadow: 0 8px 24px rgba(0,0,0,0.55) !important;
      }
      html:not([data-theme="light"]) .leaflet-popup-content,
      html:not([data-theme="light"]) .leaflet-popup-content strong,
      html:not([data-theme="light"]) .cp-map-popup,
      html:not([data-theme="light"]) .cp-map-popup-title,
      html:not([data-theme="light"]) .cp-map-popup-price { color: #f5f1e8 !important; }
      html:not([data-theme="light"]) .cp-map-popup-sub { color: #b8aea0 !important; }
      html:not([data-theme="light"]) .cp-map-popup-meta { border-top-color: #3d3324 !important; }
      html:not([data-theme="light"]) .cp-map-popup-tag { background: rgba(245, 241, 232, 0.10) !important; color: #e0d8c8 !important; }
      html:not([data-theme="light"]) .leaflet-popup-tip { background: #1f1812 !important; border: 1px solid #3d3324 !important; }
      html:not([data-theme="light"]) .leaflet-popup-close-button { color: #b8aea0 !important; }
      html:not([data-theme="light"]) .leaflet-container { background: #181410 !important; }
      html:not([data-theme="light"]) .leaflet-container .leaflet-control-attribution {
        background: rgba(24, 20, 16, 0.90) !important; color: #b8aea0 !important;
        border-top-left-radius: 6px;
      }
      html:not([data-theme="light"]) .leaflet-container .leaflet-control-attribution a { color: #f4d27a !important; }
      html:not([data-theme="light"]) .leaflet-bar {
        border-color: #3d3324 !important; box-shadow: 0 2px 8px rgba(0,0,0,0.45) !important;
      }
      html:not([data-theme="light"]) .leaflet-bar a,
      html:not([data-theme="light"]) .leaflet-bar a:hover {
        background-color: #1f1812 !important; color: #f5f1e8 !important;
        border-bottom-color: #2e261c !important;
      }
      html:not([data-theme="light"]) .cp-map-legend {
        background: rgba(24, 20, 16, 0.94) !important; color: #f5f1e8 !important; border-color: #3d3324 !important;
        box-shadow: 0 4px 16px rgba(0,0,0,0.55) !important;
      }
      html:not([data-theme="light"]) .cp-map-legend-item,
      html:not([data-theme="light"]) .cp-map-legend-label {
        color: #f5f1e8 !important;
      }
    }
  `;
  document.head.appendChild(s);
}

/* ── Interactive Move-In & Monthly Cost Estimator ────────────────────────── */
function renderMoveInEstimator(p) {
  const mount = document.getElementById('moveInEstimatorMount');
  if (!mount) return;
  const monthlyRent = Number(p.monthly_rent) || 0;
  if (monthlyRent <= 0) return;

  const dueDay = Math.max(1, Math.min(28, Number(p.default_rent_due_day) || 1));
  const method = ['daily', '30day', 'none'].includes(String(p.default_proration_method || '').toLowerCase())
    ? String(p.default_proration_method).toLowerCase()
    : 'daily';
  const depPolicy = (p.deposit_policy && typeof p.deposit_policy === 'object') ? p.deposit_policy : null;
  const hasExplicitDep = p.security_deposit !== null && p.security_deposit !== undefined && p.security_deposit !== '' && Number.isFinite(Number(p.security_deposit)) && Number(p.security_deposit) >= 0;
  const securityDeposit = depPolicy && (depPolicy.mode === 'zero_deposit' || depPolicy.mode === 'deposit_alternative')
    ? 0
    : (depPolicy && depPolicy.mode === 'fixed_amount' && depPolicy.amount != null
        ? Math.max(0, Number(depPolicy.amount))
        : (depPolicy && depPolicy.mode === 'half_month_rent'
            ? Math.round(monthlyRent * 0.5)
            : (hasExplicitDep ? Number(p.security_deposit) : monthlyRent)));
  const adminFee = Math.max(0, Number(p.admin_fee) || 0);
  const lastMonthRent = Math.max(0, Number(p.last_months_rent) || 0);
  const cleaningFee = Math.max(0, Number(p.cleaning_fee) || 0);
  const keyDeposit = Math.max(0, Number(p.key_deposit) || 0);
  const parkingFee = Math.max(0, Number(p.parking_fee) || 0);
  const specialCfg = (p.move_in_special_config && typeof p.move_in_special_config === 'object') ? p.move_in_special_config : null;
  let moveInCredit = 0;
  if (specialCfg) {
    if (specialCfg.type === 'first_month_discount_flat' && Number(specialCfg.amount) > 0) {
      moveInCredit = Math.min(monthlyRent, Number(specialCfg.amount));
    } else if (specialCfg.type === 'first_month_discount_pct' && Number(specialCfg.percent) > 0) {
      moveInCredit = Math.round(monthlyRent * (Number(specialCfg.percent) / 100) * 100) / 100;
    } else if (specialCfg.type === 'free_weeks' && Number(specialCfg.weeks) > 0) {
      moveInCredit = Math.round(((monthlyRent * 12) / 52) * Number(specialCfg.weeks) * 100) / 100;
    } else if (specialCfg.type === 'waived_admin_fee' && adminFee > 0) {
      moveInCredit = adminFee;
    } else if (specialCfg.type === 'utility_credit' && Number(specialCfg.amount) > 0) {
      moveInCredit = Number(specialCfg.amount);
    }
  }
  const estFeeDisp = String(p.application_fee_display || 'structured_only').toLowerCase();
  const estAppFee = estFeeDisp === 'waived' ? 0 : ((p.application_fee != null && Number(p.application_fee) >= 0) ? Number(p.application_fee) : 50);
  const _rpEst = (p.maintenance_profile && typeof p.maintenance_profile === 'object' && p.maintenance_profile.recurring_programs) || {};
  const extraMonthlyFees = parkingFee +
    Math.max(0, Number(_rpEst.internet_service_fee_monthly) || 0) +
    Math.max(0, Number(_rpEst.technology_fee_monthly) || 0) +
    Math.max(0, Number(_rpEst.pool_maintenance_fee_monthly) || 0) +
    Math.max(0, Number(_rpEst.septic_maintenance_fee_monthly) || 0);

  // Mirror supabase/functions/_shared/proration.ts
  const calcProration = (isoDate) => {
    const m = new Date(isoDate + 'T00:00:00');
    if (isNaN(m.getTime())) {
      return { amount: monthlyRent, days: 0, divisor: 0, note: 'Full month rent estimate' };
    }
    const y = m.getFullYear(), mo = m.getMonth(), d = m.getDate();
    let ny = y, nmo = mo;
    if (d >= dueDay) { nmo += 1; if (nmo > 11) { nmo = 0; ny += 1; } }
    const nextDue = new Date(ny, nmo, dueDay);
    const end = new Date(nextDue); end.setDate(end.getDate() - 1);
    const days = Math.round((end.getTime() - m.getTime()) / 86400000) + 1;
    if (method === 'none' || days <= 0) {
      return { amount: monthlyRent, days: 0, divisor: 0, note: `Full month rent (due day: ${dueDay} of each month)` };
    }
    const divisor = method === '30day' ? 30 : new Date(y, mo + 1, 0).getDate();
    const isFullCycle = (d === dueDay && (method !== '30day' || divisor === 30));
    if (isFullCycle) {
      return { amount: monthlyRent, days, divisor, note: `Full first cycle (${days} days). Next regular rent due ${nextDue.toLocaleDateString('en-US', { month: 'short', day: 'numeric', year: 'numeric' })}.` };
    }
    const amt = Math.round((monthlyRent / divisor) * days * 100) / 100;
    return {
      amount: amt,
      days,
      divisor,
      note: `Prorated ${days} day(s) (${method === '30day' ? '30-day' : divisor + '-day calendar'} basis). Full $${monthlyRent.toLocaleString('en-US', { minimumFractionDigits: 2 })} resumes ${nextDue.toLocaleDateString('en-US', { month: 'short', day: 'numeric', year: 'numeric' })}.`
    };
  };

  // Utility summary line
  const ud = (p.utility_details && typeof p.utility_details === 'object') ? p.utility_details : {};
  const mx = (ud.utility_matrix && typeof ud.utility_matrix === 'object' && !Array.isArray(ud.utility_matrix))
    ? ud.utility_matrix
    : ((ud.matrix && typeof ud.matrix === 'object' && !Array.isArray(ud.matrix)) ? ud.matrix : {});
  const includedList = [];
  const tenantList = [];
  Object.entries(mx).forEach(([k, v]) => {
    const resp = v && typeof v === 'object' ? String(v.responsibility || '').toLowerCase() : String(v || '').toLowerCase();
    const billing = v && typeof v === 'object' ? String(v.billing_method || '').toLowerCase() : '';
    if (billing === 'not_applicable' || billing === 'confirm_in_lease') return;
    const label = k.replace(/_/g, ' ').replace(/\b\w/g, c => c.toUpperCase());
    if (resp === 'landlord') includedList.push(label);
    if (resp === 'tenant') tenantList.push(label);
  });
  (p.utilities_included || []).forEach(u => {
    const clean = String(u || '').trim();
    if (clean && !includedList.some(x => x.toLowerCase() === clean.toLowerCase())) includedList.push(clean);
  });
  const utilSummary = [
    includedList.length ? `Included: ${includedList.join(', ')}` : '',
    tenantList.length ? `Tenant pays: ${tenantList.join(', ')}` : '',
  ].filter(Boolean).join(' · ') || 'Utilities confirmed in your written lease before signing.';

  // Default to the 1st of next month
  const now = new Date();
  const def = new Date(now.getFullYear(), now.getMonth() + 1, 1);
  const defIso = `${def.getFullYear()}-${String(def.getMonth() + 1).padStart(2, '0')}-${String(def.getDate()).padStart(2, '0')}`;
  const fmt = (n) => '$' + Number(n || 0).toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
  const feeFooterNote = estFeeDisp === 'waived'
    ? 'Application fee is waived on this placement.'
    : (estFeeDisp === 'hidden' || estFeeDisp === 'coordinator_disclosed'
        ? 'Any separate application fee is confirmed by your leasing coordinator.'
        : `The $${estAppFee}/adult application fee is separate and not part of move-in costs.`);

  mount.innerHTML = `
    <div style="border:1px solid var(--m-border,rgba(15,43,70,.14));border-radius:12px;padding:14px 16px;background:var(--m-surface,rgba(15,43,70,.025))">
      <div style="display:flex;flex-wrap:wrap;align-items:center;justify-content:space-between;gap:10px;margin-bottom:10px">
        <div>
          <div style="font-size:11px;font-weight:700;letter-spacing:.06em;text-transform:uppercase;color:var(--m-gold,#b8924a)">Interactive Estimate</div>
          <div style="font-size:15px;font-weight:700;color:var(--m-text,#0f2b46)">Move-In &amp; Monthly Estimator</div>
        </div>
        <label style="display:flex;align-items:center;gap:8px;font-size:12px;font-weight:600;color:var(--m-muted)">
          <span>Est. start date</span>
          <input type="date" id="cpEstMoveInDate" value="${defIso}" style="padding:5px 8px;border:1px solid var(--m-border,rgba(0,0,0,.18));border-radius:6px;font-size:12px;background:var(--m-bg,#fff);color:var(--m-text,#0f2b46)">
        </label>
      </div>
      <div id="cpEstBody"></div>
      <div style="margin-top:10px;padding-top:9px;border-top:1px dashed var(--m-border,rgba(0,0,0,.12));font-size:11.5px;color:var(--m-muted);line-height:1.5">
        <strong>Ongoing monthly total:</strong> ${fmt(monthlyRent + extraMonthlyFees)}/mo${extraMonthlyFees > 0 ? ` (includes ${fmt(extraMonthlyFees)} recurring property fees)` : ''}<br>
        <strong>Utilities &amp; separate items:</strong> ${esc(utilSummary)}<br>
        <em>Estimate only — exact totals and proration are confirmed in your written lease before signing. ${esc(feeFooterNote)}</em>
      </div>
    </div>`;

  const renderEstBody = (iso) => {
    const body = document.getElementById('cpEstBody');
    if (!body) return;
    const pr = calcProration(iso);
    const depLabel = securityDeposit === 0
      ? (depPolicy && depPolicy.mode === 'deposit_alternative' ? 'Security Deposit (deposit alternative)' : 'Security Deposit (none required)')
      : (depPolicy && Number(depPolicy.installments) > 1 ? `Security Deposit (refundable · split ×${Number(depPolicy.installments)})` : 'Security Deposit (refundable)');
    const rows = [
      ['First Cycle Rent', fmt(pr.amount), false],
      [depLabel, fmt(securityDeposit), false],
    ];
    if (lastMonthRent > 0) rows.push(["Last Month's Rent", fmt(lastMonthRent), false]);
    if (adminFee > 0) rows.push(['Admin / Move-In Fee', fmt(adminFee), false]);
    if (cleaningFee > 0) rows.push([`Cleaning Fee${p.cleaning_fee_refundable === true ? ' (refundable)' : (p.cleaning_fee_refundable === false ? ' (non-refundable)' : '')}`, fmt(cleaningFee), false]);
    if (keyDeposit > 0) rows.push(['Key Deposit', fmt(keyDeposit), false]);
    if (moveInCredit > 0 && specialCfg) {
      rows.push([`Move-In Credit (${specialCfg.label})`, `-${fmt(moveInCredit)}`, true]);
    }
    const total = Math.max(0, pr.amount + securityDeposit + lastMonthRent + adminFee + cleaningFee + keyDeposit - moveInCredit);

    body.innerHTML = `
      <div style="display:grid;grid-template-columns:1fr auto;gap:5px 12px;font-size:13px;color:var(--m-text,#18212b)">
        ${rows.map(([lbl, val, isCredit]) => `<div style="color:${isCredit ? '#047857' : 'var(--m-muted)'}">${esc(lbl)}</div><div style="font-weight:600;text-align:right;color:${isCredit ? '#047857' : 'inherit'}">${val}</div>`).join('')}
        <div style="padding-top:7px;margin-top:4px;border-top:1px solid var(--m-border,rgba(0,0,0,.14));font-weight:700">Estimated Move-In Total</div>
        <div style="padding-top:7px;margin-top:4px;border-top:1px solid var(--m-border,rgba(0,0,0,.14));font-weight:800;font-size:15px;color:var(--m-brand,#0f2b46);text-align:right">${fmt(total)}</div>
      </div>
      <div style="margin-top:6px;font-size:11.5px;color:var(--m-muted);line-height:1.45">${esc(pr.note)}</div>`;
  };
  renderEstBody(defIso);
  const dateInput = document.getElementById('cpEstMoveInDate');
  if (dateInput) dateInput.addEventListener('change', (e) => renderEstBody(e.target.value || defIso));
}

/* ── Renter Requirements & How to Qualify Card ───────────────────────────── */
function renderRenterRequirements(p) {
  const section = document.getElementById('renterReqsSection');
  if (!section) return;
  injectEnrichmentStyles();

  const scrPol = (p.screening_policy && typeof p.screening_policy === 'object') ? p.screening_policy : {};
  const monthlyRent = Number(p.monthly_rent) || 0;
  const incomeFlex = scrPol.income_policy === 'flexible';
  const incomeMult = scrPol.minimum_income_multiplier != null
    ? Number(scrPol.minimum_income_multiplier)
    : (p.minimum_income_multiplier != null ? Number(p.minimum_income_multiplier) : (incomeFlex ? null : 2.5));
  const incomeTarget = (monthlyRent > 0 && incomeMult) ? Math.round(monthlyRent * incomeMult).toLocaleString() : null;
  const incomeHeadline = incomeMult ? `${incomeMult}× rent` : 'Flexible income';

  const creditScore = scrPol.minimum_credit_score ?? p.minimum_credit_score;
  let creditLabel = creditScore ? 'Min. credit score' : 'Credit screening';
  let creditVal = creditScore ? `${Number(creditScore).toLocaleString()}+` : 'Holistic review (income & rental history considered)';
  if (scrPol.credit_policy === 'no_credit_check') {
    creditLabel = 'Credit policy';
    creditVal = 'No credit check required';
  } else if (scrPol.credit_policy === 'no_minimum_score') {
    creditLabel = 'Credit policy';
    creditVal = 'No minimum score required';
  } else if (scrPol.credit_policy === 'alternative_credit') {
    creditLabel = 'Credit policy';
    creditVal = 'Alternative credit history welcome';
  } else if (scrPol.credit_policy === 'flexible_score' && !creditScore) {
    creditVal = 'Flexible credit review';
  }

  const evictionMap = {
    eviction_friendly: 'Eviction-friendly review',
    case_by_case: 'Past evictions reviewed case by case',
    older_than_12mo: 'Evictions older than 12 months considered',
    older_than_2yr: 'Evictions older than 2 years considered',
    none_recent_5yr: 'No recent evictions (last 5 years)',
  };
  const evictionText = scrPol.eviction_policy ? (evictionMap[scrPol.eviction_policy] || '') : '';

  const docs = (Array.isArray(scrPol.required_documents) && scrPol.required_documents.length)
    ? scrPol.required_documents
    : ((Array.isArray(p.required_documents) && p.required_documents.length)
        ? p.required_documents
        : [
            'Valid government-issued photo ID (front/back)',
            'Last 4 digits of SSN (or accepted alternative ID / ITIN / passport)',
            'Recent income proof (pay stubs, offer letter, or bank statements)',
            'Current & prior landlord contact info (last 24 months)',
          ]);
  const feeDisp = String(p.application_fee_display || 'structured_only').toLowerCase();
  const appFee = feeDisp === 'waived' ? 0 : ((p.application_fee != null && Number(p.application_fee) >= 0) ? Number(p.application_fee) : 50);
  const feeChipHtml = feeDisp === 'hidden'
    ? ''
    : `<div class="req-chip" style="border-color:rgba(16,185,129,.35)">
          <i class="fas fa-receipt" style="color:#059669"></i>
          <div>
            <div class="req-chip-label">Application fee</div>
            <div class="req-chip-value">${feeDisp === 'waived' ? 'Waived ($0)' : (feeDisp === 'coordinator_disclosed' ? 'Confirmed by coordinator' : `$${appFee}/adult · 30-day credit protection`)}</div>
          </div>
        </div>`;

  const flexBadges = [];
  if (scrPol.co_signers_accepted !== false) flexBadges.push('Co-signers');
  if (scrPol.guarantors_accepted !== false) flexBadges.push('Guarantors');
  if (scrPol.housing_vouchers_accepted !== false) flexBadges.push('Housing vouchers');
  if (scrPol.alternative_id_accepted !== false) flexBadges.push('Alternative ID');
  if (scrPol.self_employed_income_accepted !== false) flexBadges.push('Self-employed income');

  const suppOpts = Array.isArray(scrPol.supplemental_options) ? scrPol.supplemental_options.filter(Boolean) : [];
  const leaseOpts = Array.isArray(p.lease_term_options) ? p.lease_term_options.filter(Boolean) : [];

  section.style.display = '';
  section.innerHTML = `
    <details class="cp-reqs-accordion" open>
      <summary>
        <div>
          <div style="font-size:11px;font-weight:700;letter-spacing:.08em;text-transform:uppercase;color:var(--m-gold,#b8924a);margin-bottom:2px">Requirements &amp; How to Qualify</div>
          <div style="font-size:15.5px;font-weight:700;color:var(--m-text,#0f2b46)">${esc(incomeHeadline)}, credit &amp; checklist</div>
        </div>
        <i class="fas fa-chevron-down reqs-chevron" aria-hidden="true"></i>
      </summary>
      <div class="cp-reqs-body">
      ${p.benefit_summary ? `<div style="margin-bottom:12px;padding:9px 12px;border-radius:8px;background:rgba(16,185,129,.09);border:1px solid rgba(16,185,129,.25);font-size:13px;color:#065f46;font-weight:600"><i class="fas fa-check-circle" style="margin-right:6px"></i>${esc(String(p.benefit_summary))}</div>` : ''}
      <div style="display:flex;flex-wrap:wrap;gap:10px;margin-bottom:14px">
        <div class="req-chip req-amber">
          <i class="fas fa-coins"></i>
          <div>
            <div class="req-chip-label">${incomeMult ? 'Income guideline' : 'Income review'}</div>
            <div class="req-chip-value">${incomeMult ? `${incomeMult}× rent${incomeTarget ? ` ($${incomeTarget}/mo)` : ''}` : 'Flexible verified income'}</div>
          </div>
        </div>
        <div class="req-chip req-blue">
          <i class="fas fa-chart-line"></i>
          <div>
            <div class="req-chip-label">${esc(creditLabel)}</div>
            <div class="req-chip-value">${esc(creditVal)}</div>
          </div>
        </div>
        ${evictionText ? `<div class="req-chip" style="border-color:rgba(99,102,241,.3)"><i class="fas fa-shield-heart" style="color:#4f46e5"></i><div><div class="req-chip-label">Rental history</div><div class="req-chip-value">${esc(evictionText)}</div></div></div>` : ''}
        ${feeChipHtml}
      </div>
      ${leaseOpts.length ? `<div style="margin-bottom:12px;font-size:12.5px;color:var(--m-text,#0f2b46)"><strong>Lease term options:</strong> ${esc(leaseOpts.join(' · '))}</div>` : ''}
      <div style="display:grid;grid-template-columns:repeat(auto-fit,minmax(220px,1fr));gap:14px;font-size:12.5px;color:var(--m-muted);line-height:1.55">
        <div>
          <div style="font-weight:700;color:var(--m-text,#0f2b46);margin-bottom:5px"><i class="fas fa-file-lines" style="color:var(--m-gold,#b8924a);margin-right:6px"></i>Helpful Documents</div>
          <ul style="margin:0;padding-left:16px">
            ${docs.map(d => `<li style="margin-bottom:2px">${esc(String(d))}</li>`).join('')}
          </ul>
          ${flexBadges.length ? `<div style="margin-top:6px;font-size:11.5px">Accepted: ${esc(flexBadges.join(', '))}.</div>` : ''}
          ${suppOpts.length ? `<ul style="margin:6px 0 0;padding-left:16px;font-size:11.5px;color:#065f46">${suppOpts.map(s => `<li>${esc(String(s))}</li>`).join('')}</ul>` : ''}
        </div>
        <div>
          <div style="font-weight:700;color:var(--m-text,#0f2b46);margin-bottom:5px"><i class="fas fa-route" style="color:var(--m-gold,#b8924a);margin-right:6px"></i>How the Process Works</div>
          <ol style="margin:0;padding-left:16px">
            <li style="margin-bottom:2px"><strong>Apply online</strong> (no payment collected in the form)</li>
            <li style="margin-bottom:2px"><strong>${feeDisp === 'waived' ? 'Application review (fee waived)' : (feeDisp === 'hidden' || feeDisp === 'coordinator_disclosed' ? 'Coordinator follow-up &amp; review' : `Fee coordination &amp; receipt ($${appFee}/adult via your preferred method)`)}</strong></li>
            <li style="margin-bottom:2px"><strong>Review &amp; decision</strong> (typically 24–48 hours after receipt)</li>
            <li><strong>Written lease &amp; move-in</strong> (review exact total before signing)</li>
          </ol>
        </div>
      </div>
      ${scrPol.background_check_note ? `<div style="margin-top:10px;font-size:11.5px;color:var(--m-muted)">${esc(String(scrPol.background_check_note))}</div>` : ''}
      ${p.client_note ? `<div style="margin-top:12px;padding:10px 12px;border-radius:10px;background:rgba(184,146,74,.08);border:1px solid rgba(184,146,74,.25);font-size:12.5px;color:var(--m-text,#0f2b46);line-height:1.5"><strong>Additional note:</strong> ${esc(String(p.client_note))}</div>` : ''}
    </div>
    </details>`;
}

/* ── Expanded Property Facts ─────────────────────────────────────────────── */
function renderPropFacts(p) {
  const section = document.getElementById('propFactsSection');
  const divider = document.getElementById('dividerAfterFacts');
  if (!section) return;
  injectEnrichmentStyles();

  // ── Row / card helpers using shared CSS classes ────────────────────────
  const row = (label, value) => {
    if (value == null || value === '' || value === false) return '';
    return `<div class="pf-row">
      <span class="pf-row-label">${label}</span>
      <span class="pf-row-value">${esc(String(value))}</span>
    </div>`;
  };

  const card = (heading, icon, rawRows) => {
    const rows = rawRows.filter(Boolean);
    if (!rows.length) return '';
    rows[rows.length - 1] = rows[rows.length - 1].replace('class="pf-row"', 'class="pf-row pf-row-last"');
    return `
      <div class="pf-card">
        <div class="pf-card-head">
          <span style="display:inline-flex;align-items:center;gap:7px">
            <i class="fas ${icon}" style="color:#c9a55c;font-size:10px"></i>
            <span class="pf-card-head-text">${heading}</span>
          </span>
        </div>
        <div class="pf-card-body">${rows.join('')}</div>
      </div>`;
  };

  // ── Cards — unhidden structural, interior, systems & maintenance facts ─────
  const sd = (p.structural_details && typeof p.structural_details === 'object') ? p.structural_details : {};
  const isBannedStructText = (txt) => /\b(?:pet|pets|cat|cats|dog|dogs|smok|lease.?term|available|contact\s*(?:manager|agent|broker|landlord)|zillow|realtor|apartments\.com|trulia|redfin|zestimate|days\s*on)\b/i.test(String(txt || ''));
  const fmtStructVal = (v) => {
    if (v == null || v === false) return null;
    if (Array.isArray(v)) {
      const parts = v.map(x => fmtStructVal(x)).filter(Boolean);
      return parts.length ? parts.join(', ') : null;
    }
    if (typeof v === 'object') {
      const lbl = String(v.label || v.name || v.title || '').trim();
      const val = v.value ?? v.text ?? v.detail ?? null;
      if (lbl || val != null) {
        const valStr = val != null ? fmtStructVal(val) : '';
        if (isBannedStructText(lbl) || isBannedStructText(valStr)) return null;
        if (lbl && valStr) return `${lbl}: ${valStr}`;
        return valStr || null;
      }
      const pairs = Object.entries(v)
        .filter(([ok]) => !isBannedStructText(ok))
        .map(([ok, ov]) => {
          const fs = fmtStructVal(ov);
          if (!fs) return null;
          return `${ok.replace(/_/g, ' ')}: ${fs}`;
        })
        .filter(Boolean);
      return pairs.length ? pairs.join(' · ') : null;
    }
    if (typeof v === 'boolean') return 'Yes';
    const str = String(v).trim();
    if (!str || /^(false|none|no|null|undefined|n\/a|unknown)$/i.test(str) || isBannedStructText(str)) return null;
    return str;
  };

  // Parse structural_highlights [{ label, value }] safely without [object Object] or pet/contact noise
  let fallbackSubtypeFromHighlights = null;
  const highlightRows = [];
  if (Array.isArray(sd.structural_highlights)) {
    sd.structural_highlights.forEach((item) => {
      if (item && typeof item === 'object') {
        const lbl = String(item.label || item.name || item.title || '').trim();
        const val = fmtStructVal(item.value ?? item.text ?? '');
        if (!val || isBannedStructText(lbl)) return;
        if (/^(type|property\s*type|home\s*type)$/i.test(lbl)) {
          if (!p.property_subtype) fallbackSubtypeFromHighlights = val;
          return;
        }
        if (/^(parking|heating|cooling|laundry|year\s*built)$/i.test(lbl)) return;
        highlightRows.push(row(lbl || 'Highlight', val));
      } else {
        const val = fmtStructVal(item);
        if (val) highlightRows.push(row('Highlight', val));
      }
    });
  }

  // Interior: heating / cooling / laundry + any extra interior_features
  const interiorCard = card('Interior', 'fa-house', [
    row('Heating', p.heating_type),
    row('Cooling', p.cooling_type),
    row('Laundry', p.laundry_type),
    row('Interior Features', fmtStructVal(sd.interior_features)),
  ]);

  const handledStructKeys = new Set([
    'architectural_style', 'construction_materials', 'foundation_details', 'roof',
    'exterior_features', 'fencing', 'fireplace_features', 'pool_features', 'ev_charging',
    'interior_features', 'window_features', 'other_structures', 'lot_features',
    'structural_highlights',
  ]);
  const extraStructRows = Object.keys(sd)
    .filter((k) => !handledStructKeys.has(k) && !/(?:pet|smok|lease_term|available_date|zestimate|agent|broker|source|admin|showing|listing_id)/i.test(k))
    .map((k) => {
      const formatted = fmtStructVal(sd[k]);
      if (!formatted) return '';
      const label = k.replace(/_/g, ' ').replace(/\b\w/g, c => c.toUpperCase());
      return row(label, formatted);
    });

  const architectureCard = card('Home Architecture &amp; Systems', 'fa-compass-drafting', [
    row('Property Subtype', p.property_subtype || fallbackSubtypeFromHighlights),
    ...highlightRows,
    row('Architectural Style', fmtStructVal(sd.architectural_style)),
    row('Construction Materials', fmtStructVal(sd.construction_materials)),
    row('Foundation', fmtStructVal(sd.foundation_details)),
    row('Roof', fmtStructVal(sd.roof)),
    row('Windows', fmtStructVal(sd.window_features)),
    row('Exterior Features', fmtStructVal(sd.exterior_features)),
    row('Fencing', fmtStructVal(sd.fencing)),
    row('Lot Features', fmtStructVal(sd.lot_features)),
    row('Other Structures', fmtStructVal(sd.other_structures)),
    row('Fireplace', fmtStructVal(sd.fireplace_features)),
    row('Pool Features', fmtStructVal(sd.pool_features)),
    row('EV Charging', (p.ev_charging && p.ev_charging !== 'none') ? amenityLabel(p.ev_charging) : fmtStructVal(sd.ev_charging)),
    ...extraStructRows,
  ]);

  // Home Systems & Maintenance Card (rendered identically on public & private listings)
  const mp = (p.maintenance_profile && typeof p.maintenance_profile === 'object' && !Array.isArray(p.maintenance_profile))
    ? p.maintenance_profile
    : null;
  let maintenanceCard = '';
  if (mp) {
    const sys = mp.systems || {};
    const env = mp.exterior_envelope || {};
    const upk = mp.upkeep_responsibilities || {};
    const prog = mp.recurring_programs || {};
    const cond = mp.condition_and_safety || {};

    const fmtParty = (party) => {
      const map = { tenant: 'Tenant', landlord: 'Landlord', shared: 'Shared', hoa: 'HOA', program: 'Service Plan', mixed: 'Mixed' };
      return map[String(party || '').toLowerCase()] || null;
    };
    const maintBadge = (status) => status === 'unknown_confirm_in_lease'
      ? '<span style="display:inline-block;margin-left:6px;padding:1px 7px;border-radius:4px;font-size:10.5px;font-weight:700;background:rgba(245,158,11,.15);color:#b45309">Confirm in lease</span>'
      : '';
    const mRow = (label, rawText, status) => {
      const txt = String(rawText ?? '').trim();
      if (!txt && status !== 'unknown_confirm_in_lease') return '';
      const displayTxt = status === 'unknown_confirm_in_lease' ? 'Confirmed in written lease' : txt;
      return `<div class="pf-row">
        <span class="pf-row-label">${esc(label)}</span>
        <span class="pf-row-value">${esc(displayTxt)}${maintBadge(status)}</span>
      </div>`;
    };
    const upkText = (item) => {
      if (!item || typeof item !== 'object') return { text: '', status: '' };
      if (item.status === 'confirmed_absent') return { text: 'Not applicable', status: 'confirmed_absent' };
      const partyLbl = fmtParty(item.party);
      const extra = item.notes || '';
      const text = [partyLbl, extra].filter(Boolean).join(' — ');
      return { text, status: item.status };
    };
    const filterInfo = sys.hvac_filter_responsibility;
    const filterTxt = filterInfo
      ? [fmtParty(filterInfo.party), filterInfo.frequency ? `(${filterInfo.frequency})` : '', filterInfo.notes].filter(Boolean).join(' ')
      : '';

    const appRepair = upk.appliance_repair || {};
    const appTextParts = [];
    if (Array.isArray(appRepair.included_appliances) && appRepair.included_appliances.length) {
      appTextParts.push(`Included: ${appRepair.included_appliances.join(', ')}`);
    }
    if (Array.isArray(appRepair.tenant_supplied) && appRepair.tenant_supplied.length) {
      appTextParts.push(`Hookups / tenant-supplied: ${appRepair.tenant_supplied.join(', ')}`);
    }

    const maintRows = [
      mRow('Heating System', sys.hvac_heating?.value, sys.hvac_heating?.status),
      mRow('Cooling System', sys.hvac_cooling?.value, sys.hvac_cooling?.status),
      mRow('HVAC Air Filter Care', filterTxt, filterInfo?.status),
      mRow('Water Heater', sys.water_heater?.value, sys.water_heater?.status),
      mRow('Water Supply', sys.water_supply, ''),
      mRow('Sewer / Septic', sys.sewer_type, ''),
      mRow('Water Filtration / Softener', sys.water_softener_filtration?.value, sys.water_softener_filtration?.status),
      mRow('Sprinklers / Irrigation', env.sprinklers_irrigation?.value, env.sprinklers_irrigation?.status),
      (() => { const u = upkText(upk.lawn_care); return mRow('Lawn & Yard Care', u.text, u.status); })(),
      (() => { const u = upkText(upk.snow_removal); return mRow('Snow & Ice Removal', u.text, u.status); })(),
      (() => { const u = upkText(upk.pest_control); return mRow('Pest Control', u.text, u.status); })(),
      (() => { const u = upkText(upk.pool_spa_care); return mRow('Pool / Spa Care', u.text, u.status); })(),
      (() => { const u = upkText(upk.gutter_cleaning); return mRow('Gutter Cleaning', u.text, u.status); })(),
      appTextParts.length ? mRow('Appliance Coverage', appTextParts.join(' · '), '') : '',
      Array.isArray(prog.hoa_maintenance_coverage) && prog.hoa_maintenance_coverage.length
        ? mRow('HOA Maintenance Coverage', prog.hoa_maintenance_coverage.join('; '), '')
        : '',
      Array.isArray(cond.recent_updates) && cond.recent_updates.length
        ? mRow('Recent Updates', cond.recent_updates.join(', '), '')
        : '',
      Array.isArray(cond.safety_features) && cond.safety_features.length
        ? mRow('Safety Features', cond.safety_features.join(', '), '')
        : '',
      Array.isArray(cond.smart_home_features) && cond.smart_home_features.length
        ? mRow('Smart Home Hardware', cond.smart_home_features.join(', '), '')
        : '',
      Array.isArray(cond.accessibility) && cond.accessibility.length
        ? mRow('Accessibility', cond.accessibility.join(', '), '')
        : '',
    ];
    maintenanceCard = card('Home Systems &amp; Maintenance', 'fa-screwdriver-wrench', maintRows);
  }

  // Location metadata (county, neighborhood, school district, FEMA flood zone) is rendered inside the unified Location & Neighborhood section below
  const locationCard = '';

  // Parking & outdoor (lot_size_sqft excluded — already shown in meta strip)
  const parkingCard = card('Parking &amp; outdoor', 'fa-car', [
    row('Parking',       p.parking),
    row('Garage spaces', p.garage_spaces),
    row('Parking fee',   p.parking_fee ? '$' + Number(p.parking_fee).toLocaleString() + '/mo' : null),
  ]);

  const financialCard = card('Property Financial Disclosures', 'fa-file-invoice-dollar', [
    row('HOA Fee', (p.hoa_fee != null && Number(p.hoa_fee) > 0)
      ? '$' + Number(p.hoa_fee).toLocaleString() + (p.hoa_fee_frequency ? ' / ' + p.hoa_fee_frequency : '')
      : null),
  ]);

  const hasContent = interiorCard || architectureCard || maintenanceCard || locationCard || parkingCard || financialCard;
  if (!hasContent) return;

  // Show divider between Features tabs and this section when both are visible
  const tabsSec = document.getElementById('detailTabsSection');
  if (tabsSec && tabsSec.style.display !== 'none') {
    const fd = document.getElementById('dividerAfterFeatures');
    if (fd) fd.style.display = '';
  }

  section.style.display = '';
  if (divider) divider.style.display = '';

  section.innerHTML = `
    <div class="prop-section">
      <div class="prop-section-eyebrow">Property details</div>
      <div class="prop-section-head">More about <em>this home</em>.</div>
      ${interiorCard}
      ${maintenanceCard}
      ${architectureCard}
      ${locationCard}
      ${parkingCard}
      ${financialCard}
    </div>`;
  try { wirePropertyJumpNav(); } catch (_) {}
}

/* ── Neighborhood Intelligence & Scores ───────────────────────────────────── */
function renderScoresSection(p) {
  renderNeighborhoodIntelligence(p);
}

function renderNeighborhoodIntelligence(p) {
  const section = document.getElementById('scoresSection');
  const divider = document.getElementById('dividerAfterScores');
  if (!section) return;
  injectEnrichmentStyles();

  const city = (p.city || '').trim();
  const state = (p.state || '').trim();
  const addrSlug = encodeURIComponent(`${p.address || ''} ${city} ${state}`);
  const wsUrl = `https://www.walkscore.com/score/${addrSlug}`;

  // Parse Scores from location_context if captured
  let walkScore = p.walk_score ?? p.walkScore;
  let transitScore = p.transit_score ?? p.transitScore;
  let bikeScore = p.bike_score ?? p.bikeScore;

  const locationCtx = typeof p.location_context === 'string' ? p.location_context.trim() : '';
  if (locationCtx) {
    const wsMatch = locationCtx.match(/Walk score:\s*(\d+)/i);
    if (wsMatch) walkScore = wsMatch[1];
    const tsMatch = locationCtx.match(/Transit score:\s*(\d+)/i);
    if (tsMatch) transitScore = tsMatch[1];
    const bsMatch = locationCtx.match(/Bike score:\s*(\d+)/i);
    if (bsMatch) bikeScore = bsMatch[1];
  }

  const parseScore = (value) => {
    if (value == null || value === '') return null;
    const score = Number(value);
    return Number.isInteger(score) && score >= 0 && score <= 100 ? score : null;
  };
  walkScore = parseScore(walkScore);
  transitScore = parseScore(transitScore);
  bikeScore = parseScore(bikeScore);
  const qualifiedLocationCtx = locationCtx.replace(
    /(^|;\s*)Schools:\s*([^;]+)/gi,
    '$1Listing-reported school names (not independently verified): $2',
  );

  const rawNbr = (p.neighborhood || '').trim();
  const neighborhoodName = /^\d{5}$/.test(rawNbr) ? '' : rawNbr;
  const countyName = (p.county || '').trim();
  const ld = (p.location_details && typeof p.location_details === 'object') ? p.location_details : {};
  const pubCtx = (p.public_context && typeof p.public_context === 'object') ? p.public_context : {};
  const schoolDistrict = (ld.school_district || '').trim();
  const femaZone = (pubCtx.fema_flood_zone || '').trim();
  const femaSfha = pubCtx.fema_sfha === true;

  const femaBadge = femaZone
    ? (femaSfha
        ? `<span class="nb-flood-tag warn"><i class="fas fa-water" style="margin-right:4px"></i>FEMA Flood Zone ${esc(femaZone)} (High Risk)</span>`
        : `<span class="nb-flood-tag"><i class="fas fa-shield-halved" style="margin-right:4px"></i>FEMA Zone ${esc(femaZone)} · Minimal Flood Risk</span>`)
    : '';

  const hasBannerData = Boolean(neighborhoodName || countyName || schoolDistrict || femaBadge || qualifiedLocationCtx);
  const neighborhoodBannerHtml = hasBannerData ? `
    <div class="neighborhood-banner" id="neighborhoodSummaryBanner">
      <div class="nb-icon-box">
        <i class="fas fa-location-dot"></i>
      </div>
      <div style="flex:1;min-width:0">
        <div style="display:flex;align-items:center;gap:6px;flex-wrap:wrap">
          ${neighborhoodName ? `<span class="nb-title" id="nbTitleText">${esc(neighborhoodName)}</span>` : '<span class="nb-title" id="nbTitleText" style="display:none"></span>'}
          ${countyName ? `<span class="nb-county-tag">${esc(countyName)}</span>` : ''}
          ${schoolDistrict ? `<span class="nb-district-tag"><i class="fas fa-graduation-cap" style="margin-right:4px"></i>${esc(schoolDistrict)}</span>` : ''}
          ${femaBadge}
        </div>
        ${qualifiedLocationCtx ? `<div class="nb-desc">${esc(qualifiedLocationCtx)}</div>` : ''}
      </div>
    </div>
  ` : '';

  let wsDesc = '';
  if (walkScore != null) {
    const num = parseInt(walkScore, 10);
    if (!isNaN(num)) {
      if (num >= 90) wsDesc = "Walker's Paradise";
      else if (num >= 70) wsDesc = "Very Walkable";
      else if (num >= 50) wsDesc = "Somewhat Walkable";
      else wsDesc = "Car-Dependent";
    }
  }

  const hasAnyScore = (walkScore != null || transitScore != null || bikeScore != null);
  const scoresBlockHtml = hasAnyScore ? `
    <div style="display:grid;grid-template-columns:repeat(auto-fit,minmax(220px,1fr));gap:12px;margin-bottom:10px">
      <a href="${wsUrl}" target="_blank" rel="noopener noreferrer" class="score-card">
        <div style="width:44px;height:44px;border-radius:10px;background:rgba(0,106,255,0.12);display:flex;
          align-items:center;justify-content:center;font-size:22px;flex-shrink:0">🚶</div>
        <div style="flex:1;min-width:0">
          <div style="display:flex;align-items:center;justify-content:space-between">
            <div class="score-card-title">Listing-reported walkability</div>
            ${walkScore != null ? `<div style="font-weight:800;color:var(--m-brand);font-size:16px">${walkScore}</div>` : ''}
          </div>
          <div class="score-card-sub" style="display:flex;flex-wrap:wrap;gap:6px;margin-top:2px">
            ${wsDesc ? `<span><strong>${wsDesc}</strong></span>` : ''}
            ${transitScore != null ? `<span>· Transit: <strong>${transitScore}</strong></span>` : ''}
            ${bikeScore != null ? `<span>· Bike: <strong>${bikeScore}</strong></span>` : ''}
          </div>
          <div class="score-card-cta">Explore walkability &rarr;</div>
        </div>
      </a>
    </div>` : '';

  section.style.display = '';
  if (divider) divider.style.display = '';

  const reportedSchoolsRaw = Array.isArray(ld.schools) ? ld.schools : [];
  const reportedSchoolsHtml = reportedSchoolsRaw.length ? `
    <div class="pf-card" style="margin-top:12px">
      <div class="pf-card-head">
        <i class="fas fa-graduation-cap" style="color:var(--m-brand);font-size:11px"></i>
        <span class="pf-card-head-text">Listing-Reported School Information</span>
      </div>
      <div class="pf-card-body">
        ${reportedSchoolsRaw.map((sch, idx) => {
          const isObj = sch && typeof sch === 'object';
          const name = isObj ? (sch.name || sch.title || 'Reported School') : String(sch || '');
          if (!name) return '';
          const metaParts = isObj ? [sch.level || sch.type, sch.grades, sch.district, sch.distance != null ? `${sch.distance} mi` : null].filter(Boolean) : [];
          return `<div class="pf-row${idx === reportedSchoolsRaw.length - 1 ? ' pf-row-last' : ''}">
            <span class="pf-row-label" style="color:var(--m-ink);font-weight:600">${esc(name)}</span>
            ${metaParts.length ? `<span class="pf-row-value" style="font-weight:500;color:var(--m-muted)">${esc(metaParts.join(' · '))}</span>` : ''}
          </div>`;
        }).join('')}
      </div>
      <div style="padding:8px 14px;background:var(--m-surface-2);border-top:1px solid var(--m-border);font-size:11.5px;color:var(--m-muted)">
        Listing-reported school information — verify independently with the school district.
      </div>
    </div>` : '';

  section.innerHTML = `
    <div class="prop-section" style="padding-top:0">
      ${neighborhoodBannerHtml}
      ${scoresBlockHtml}
      ${reportedSchoolsHtml}
      <div id="nearbyPlacesPanel" class="nearby-explorer">
        <div class="nearby-explorer-head">
          <div style="font-weight:700;font-size:14.5px;color:var(--m-ink)">Nearby places &amp; essentials</div>
          <span style="font-size:11px;color:var(--m-muted)">Tap any place to locate on map</span>
        </div>
        <div id="nearbyPlacesContent" class="score-card-sub">Loading nearby essentials…</div>
      </div>
    </div>`;

  const triggerEl = document.getElementById('mapSection') || section;
  if ('IntersectionObserver' in window) {
    const observer = new IntersectionObserver((entries, obs) => {
      if (!entries[0]?.isIntersecting) return;
      obs.disconnect();
      loadPropertyLocationIntelligence(p);
    }, { rootMargin: '250px' });
    observer.observe(triggerEl);
  } else {
    loadPropertyLocationIntelligence(p);
  }
}

function _dedupNearbyClient(places) {
  const norm = (s) => String(s || '').toLowerCase().replace(/[^a-z0-9\s]/g, ' ').replace(/\s+/g, ' ').trim();
  const sorted = [...places].sort((a, b) => (Number(a.distance_m) || 0) - (Number(b.distance_m) || 0));
  const out = [];
  const seen = new Map();
  const hav = (aLat, aLng, bLat, bLng) => {
    const r = (d) => d * Math.PI / 180;
    const dLat = r(bLat - aLat), dLng = r(bLng - aLng);
    const x = Math.sin(dLat / 2) ** 2 + Math.cos(r(aLat)) * Math.cos(r(bLat)) * Math.sin(dLng / 2) ** 2;
    return 6371000 * 2 * Math.atan2(Math.sqrt(x), Math.sqrt(1 - x));
  };
  for (const pl of sorted) {
    const k = `${pl.category}|${norm(pl.name)}`;
    if (!norm(pl.name)) continue;
    const prevList = seen.get(k);
    if (!prevList) {
      seen.set(k, [pl]);
      out.push(pl);
      continue;
    }
    if (pl.category === 'transit' || pl.category === 'school') continue;
    if (prevList.some((prev) => hav(Number(prev.lat), Number(prev.lng), Number(pl.lat), Number(pl.lng)) < 500)) continue;
    prevList.push(pl);
    out.push(pl);
  }
  return out;
}

async function loadPropertyLocationIntelligence(p) {
  const panel = document.getElementById('nearbyPlacesContent');
  if (!panel || !p?.id || isPreview) return;
  if (p.lat == null || p.lng == null || !Number.isFinite(Number(p.lat)) || !Number.isFinite(Number(p.lng))) {
    panel.textContent = 'Nearby place information is unavailable because this listing has no coordinates.';
    return;
  }
  try {
    const client = (window.CP && typeof window.CP.sb === 'function' ? window.CP.sb() : null) || supabase;
    const { data, error } = await client.functions.invoke('property-location', {
      body: { property_id: String(p.id), share_token: shareToken || undefined },
    });
    if (error) throw error;
    if (!data || !Array.isArray(data.places)) throw new Error('Location service returned an invalid response');

    const cleanPlaces = _dedupNearbyClient(data.places);
    const cleanSnapshot = { ...data, places: cleanPlaces };
    _locationSnapshot = cleanSnapshot;
    _renderNearbyMapMarkers(cleanSnapshot, 'all', true);

    // Only populate fallback #mapNeighborhood if .neighborhood-banner didn't already show a neighborhood
    const nbTitle = document.getElementById('nbTitleText');
    const existingNbr = nbTitle && nbTitle.style.display !== 'none' ? nbTitle.textContent.trim() : '';
    const mapNeighborhood = document.getElementById('mapNeighborhood');
    const mapNeighborhoodText = document.getElementById('mapNeighborhoodText');
    if (data.neighborhood) {
      if (!existingNbr && nbTitle) {
        nbTitle.textContent = data.neighborhood;
        nbTitle.style.display = '';
      } else if (!existingNbr && mapNeighborhood && mapNeighborhoodText) {
        mapNeighborhoodText.textContent = `Approximate neighborhood: ${[data.neighborhood, data.city].filter(Boolean).join(', ')}`;
        mapNeighborhood.style.display = 'block';
      }
    }

    if (!cleanPlaces.length) {
      panel.innerHTML = '<div>No nearby place records were returned for this address.</div>';
      return;
    }

    const groups = [
      ['shopping', 'Grocery'],
      ['school', 'Schools'],
      ['park', 'Parks'],
      ['healthcare', 'Healthcare'],
      ['transit', 'Transit'],
    ];
    const fmtHours = (oh) => {
      if (Array.isArray(oh) && oh.length) {
        const clean = oh.map(x => String(x || '').trim()).filter(Boolean);
        return clean.slice(0, 1).join('');
      }
      if (typeof oh === 'string' && oh.trim()) return oh.trim();
      return '';
    };

    // Highlights = closest 1 per category present (compact 3-5 row default on mobile)
    const highlights = groups
      .map(([cat]) => cleanPlaces.find((pl) => pl.category === cat))
      .filter(Boolean);

    const presentGroups = groups.filter(([cat]) => cleanPlaces.some((pl) => pl.category === cat));
    let activeTab = 'highlights';

    const renderRow = (place, showCatPill) => {
      const key = _placeDomKey(place);
      const dotColor = NEARBY_COLORS[place.category] || '#475569';
      const hasRating = place.rating != null && Number.isFinite(Number(place.rating));
      const reviewCount = place.user_ratings_total != null && Number.isFinite(Number(place.user_ratings_total))
        ? ` (${Number(place.user_ratings_total).toLocaleString()})`
        : '';
      const hoursStr = fmtHours(place.opening_hours);
      const openTag = typeof place.open_now === 'boolean'
        ? `<span style="font-size:11px;font-weight:700;color:${place.open_now ? '#047857' : '#b45309'}">${place.open_now ? 'Open now' : 'Closed'}</span>`
        : '';
      const metaParts = [
        showCatPill ? `<span class="nearby-cat-pill">${esc(_nearbyCategoryLabel(place.category))}</span>` : '',
        hasRating ? `<span style="font-weight:700;color:#b45309">★ ${Number(place.rating).toFixed(1)}${esc(reviewCount)}</span>` : '',
        openTag,
        hoursStr ? `<span>${esc(hoursStr)}</span>` : '',
      ].filter(Boolean);

      return `
        <li class="nearby-row" data-place-key="${esc(key)}" tabindex="0" role="button">
          <div style="display:flex;align-items:flex-start;gap:10px;min-width:0">
            <span class="nearby-dot" style="background:${dotColor};margin-top:5px"></span>
            <div style="min-width:0">
              <div style="font-weight:600;color:var(--m-ink);font-size:13.5px">${esc(place.name)}</div>
              ${metaParts.length ? `<div style="display:flex;flex-wrap:wrap;gap:7px;align-items:center;font-size:11.5px;color:var(--m-muted);margin-top:2px">${metaParts.join('')}</div>` : ''}
            </div>
          </div>
          <span style="white-space:nowrap;font-size:12px;font-weight:700;color:var(--m-ink)">${esc(_formatStraightLineDistance(place.distance_m))}</span>
        </li>`;
    };

    const renderExplorer = () => {
      const tabsHtml = [
        `<button type="button" class="nearby-tab${activeTab === 'highlights' ? ' active' : ''}" data-cat="highlights">Highlights <span class="nearby-tab-count">${highlights.length}</span></button>`,
        ...presentGroups.map(([cat, label]) => {
          const cnt = cleanPlaces.filter((pl) => pl.category === cat).length;
          return `<button type="button" class="nearby-tab${activeTab === cat ? ' active' : ''}" data-cat="${cat}">${label} <span class="nearby-tab-count">${cnt}</span></button>`;
        }),
      ].join('');

      const listPlaces = activeTab === 'highlights'
        ? highlights
        : cleanPlaces.filter((pl) => pl.category === activeTab);

      panel.innerHTML = `
        <div class="nearby-tabs" role="tablist" aria-label="Nearby place categories">${tabsHtml}</div>
        <ul class="nearby-list">${listPlaces.map((pl) => renderRow(pl, activeTab === 'highlights')).join('')}</ul>
        <div style="margin-top:8px;font-size:11px;color:var(--m-muted);opacity:.85">Approximate straight-line distance · ${esc(data.attribution || '© Geoapify · © OpenStreetMap contributors')}</div>`;
    };

    renderExplorer();

    if (!panel.dataset.explorerWired) {
      panel.dataset.explorerWired = '1';
      panel.addEventListener('click', (e) => {
        const tab = e.target.closest('.nearby-tab');
        if (tab) {
          activeTab = tab.dataset.cat || 'highlights';
          renderExplorer();
          _renderNearbyMapMarkers(_locationSnapshot, activeTab === 'highlights' ? 'all' : activeTab, true);
          return;
        }
        const row = e.target.closest('.nearby-row');
        if (row) {
          const key = row.dataset.placeKey || '';
          panel.querySelectorAll('.nearby-row.active').forEach((r) => r.classList.remove('active'));
          row.classList.add('active');
          const marker = _nearbyMarkersByKey.get(key);
          const mapEl = document.getElementById('mapContainer');
          if (mapEl) mapEl.scrollIntoView({ behavior: 'smooth', block: 'center' });
          if (marker && _propertyMap) {
            const ll = marker.getLatLng();
            _propertyMap.setView(ll, Math.max(_propertyMap.getZoom(), 14), { animate: true });
            marker.openPopup();
          }
        }
      });
    }
  } catch (error) {
    console.warn('[property] Nearby place lookup failed:', error);
    panel.textContent = 'Nearby place information is temporarily unavailable.';
  }
}

/* ── Similar Listings (async) ────────────────────────────────────────────── */
async function loadSimilarListings(p) {
  const section = document.getElementById('similarSection');
  const divider = document.getElementById('dividerAfterSimilar');
  if (!section || !p.city) return;
  injectEnrichmentStyles();

  try {
    const propKey = String(p.id || propertyId || '').toLowerCase();
    const activeShareToken = shareToken || window.__CP_ACTIVE_SHARE_TOKEN__ || (propKey ? (function(){ try { return sessionStorage.getItem('cp_share_token_for_' + propKey) || ''; } catch(_){ return ''; } })() : '') || '';
    let similar = [];

    // 1. If property is part of an active private placement share link, show all remaining homes + collection pager
    let collectionRows = null;
    if (window.__CP_SHARED_PROPERTIES__ && Array.isArray(window.__CP_SHARED_PROPERTIES__) && window.__CP_SHARED_PROPERTIES__.length > 1) {
      collectionRows = window.__CP_SHARED_PROPERTIES__;
    } else if (activeShareToken) {
      try {
        const res = await Properties.resolveShare(activeShareToken);
        const rows = res?.ok && Array.isArray(res.data?.properties) ? res.data.properties : null;
        if (rows) {
          window.__CP_SHARED_PROPERTIES__ = rows;
          collectionRows = rows;
        }
      } catch (err) {
        console.warn('[property] share similar listings fetch error:', err);
      }
    }
    if (collectionRows && collectionRows.length > 1) {
      const idxInCol = collectionRows.findIndex(s => String(s.id).toLowerCase() === String(p.id).toLowerCase());
      const pagerEl = document.getElementById('collectionPager');
      if (pagerEl && idxInCol !== -1) {
        const prevItem = idxInCol > 0 ? collectionRows[idxInCol - 1] : null;
        const nextItem = idxInCol < collectionRows.length - 1 ? collectionRows[idxInCol + 1] : null;
        const sh = activeShareToken ? `#share=${encodeURIComponent(activeShareToken)}` : '';
        pagerEl.style.display = 'flex';
        pagerEl.innerHTML = `
          <a href="${prevItem ? `/property.html?id=${encodeURIComponent(prevItem.id)}${sh}` : '#'}" class="cp-collection-pager-btn${prevItem ? '' : ' disabled'}">
            <i class="fas fa-chevron-left"></i> Prev Home
          </a>
          <span>Selected Homes</span>
          <a href="${nextItem ? `/property.html?id=${encodeURIComponent(nextItem.id)}${sh}` : '#'}" class="cp-collection-pager-btn${nextItem ? '' : ' disabled'}">
            Next Home <i class="fas fa-chevron-right"></i>
          </a>`;
      }
      similar = collectionRows
        .filter(s => String(s.id).toLowerCase() !== String(p.id).toLowerCase())
        .slice(0, 24);
    }

    // 2. Standard fallback: For active public listings, query active properties from database
    if (!similar.length && p.status !== 'private_placement') {
      const { data } = await supabase
        .from('properties')
        .select('id, title, address, city, state, monthly_rent, bedrooms, bathrooms, property_type, property_photos(url, display_order, is_hero)')
        .eq('status', 'active')
        .eq('city', p.city)
        .neq('id', p.id)
        .limit(8);

      if (data?.length) {
        const rent = p.monthly_rent || 0;
        similar = data
          .slice()
          .sort((a, b) => Math.abs((a.monthly_rent || 0) - rent) - Math.abs((b.monthly_rent || 0) - rent))
          .slice(0, 4);
      }
    }

    if (!similar.length) return;

    const cards = similar.map(s => {
      const photos = Array.isArray(s.property_photos)
        ? s.property_photos.slice().sort((a, b) => (a.display_order || 0) - (b.display_order || 0))
        : [];
      const rawUrl   = photos[0]?.url || (Array.isArray(s.photo_urls) ? s.photo_urls[0] : '') || '';
      const photoUrl = rawUrl
        ? (window.CONFIG?.img ? CONFIG.img(rawUrl, 'card') : rawUrl)
        : '/assets/placeholder-property.jpg';
      const beds = s.bedrooms === 0 ? 'Studio' : s.bedrooms != null ? s.bedrooms + ' bed' : '';
      const baths = s.bathrooms ? s.bathrooms + ' bath' : '';
      const meta  = [beds, baths].filter(Boolean).join(' · ') || fmtPropType(s.property_type) || 'Rental';
      const shareSuffix = activeShareToken ? `#share=${encodeURIComponent(activeShareToken)}` : '';
      return `
        <a href="/property.html?id=${esc(s.id)}${shareSuffix}" class="similar-card">
          <div class="similar-card-photo">
            <img src="${esc(photoUrl)}" alt="${esc(s.title || 'Listing')}" loading="lazy">
          </div>
          <div class="similar-card-body">
            <div class="similar-card-price">
              ${s.monthly_rent != null
                ? '$' + Number(s.monthly_rent).toLocaleString() + '<span style="font-size:11px;font-weight:500;color:var(--m-muted)">/mo</span>'
                : 'TBD'}
            </div>
            <div class="similar-card-title">${esc(s.title || 'Rental')}</div>
            <div class="similar-card-meta">${esc(meta)}</div>
            <div class="similar-card-addr">${esc([s.address, s.city, s.state].filter(Boolean).join(', '))}</div>
          </div>
        </a>`;
    }).join('');

    section.style.display = '';
    if (divider) divider.style.display = '';

    const collectionLink = activeShareToken
      ? `/listings.html#share=${encodeURIComponent(activeShareToken)}`
      : `/listings.html?q=${encodeURIComponent(p.city)}`;
    const linkText = activeShareToken
      ? `See all homes in this collection <i class="fas fa-arrow-right" style="font-size:11px"></i>`
      : `See all rentals in ${esc(p.city)} <i class="fas fa-arrow-right" style="font-size:11px"></i>`;

    section.innerHTML = `
      <div class="prop-section">
        <div class="prop-section-eyebrow">Also available</div>
        <div class="prop-section-head">More in <em>${esc(p.city)}</em>.</div>
        <div class="similar-scroll-row">${cards}</div>
        <a href="${collectionLink}" style="display:inline-flex;align-items:center;gap:6px;
          margin-top:16px;font-size:13px;font-weight:600;color:var(--m-brand);text-decoration:none">
          ${linkText}
        </a>
      </div>`;
    // Wire onerror via JS — inline onerror attributes are blocked by CSP nonce policy
    section.querySelectorAll('.similar-card-photo img').forEach(img => {
      img.onerror = function() { this.onerror = null; this.src = '/assets/placeholder-property.jpg'; };
    });
  } catch(e) {
    console.warn('[similar listings] failed:', e);
  }
}

/* ── Mobile Sticky Section Jump Bar ─────────────────────────────────────── */
function wirePropertyJumpNav() {
  const nav = document.getElementById('propJumpNav');
  if (!nav) return;
  const links = Array.from(nav.querySelectorAll('.prop-jump-link'));
  const targets = [];
  for (const link of links) {
    const id = link.dataset.target;
    let el = document.getElementById(id);
    if (id === 'detailTabsSection' && el && el.style.display === 'none') {
      const facts = document.getElementById('propFactsSection');
      if (facts && facts.style.display !== 'none') el = facts;
    }
    const visible = Boolean(el && el.style.display !== 'none');
    link.style.display = visible ? '' : 'none';
    if (visible && el) {
      link.setAttribute('href', `#${el.id}`);
      targets.push({ link, el });
    }
  }
  if (!targets.length) return;
  if (!nav.dataset.wired) {
    nav.dataset.wired = '1';
    nav.addEventListener('click', (e) => {
      const a = e.target.closest('.prop-jump-link');
      if (!a) return;
      const href = a.getAttribute('href') || '';
      if (!href.startsWith('#')) return;
      const t = document.getElementById(href.slice(1));
      if (!t) return;
      e.preventDefault();
      links.forEach(l => l.classList.remove('active'));
      a.classList.add('active');
      t.scrollIntoView({ behavior: 'smooth', block: 'start' });
    });
    if ('IntersectionObserver' in window) {
      const io = new IntersectionObserver((entries) => {
        const vis = entries.filter(en => en.isIntersecting).sort((a, b) => a.boundingClientRect.top - b.boundingClientRect.top);
        if (!vis.length) return;
        const activeId = vis[0].target.id;
        links.forEach(l => {
          l.classList.toggle('active', l.getAttribute('href') === `#${activeId}`);
        });
      }, { rootMargin: '-120px 0px -55% 0px', threshold: [0, 0.2] });
      targets.forEach(({ el }) => io.observe(el));
    }
  }
}

/* ── Helpers ── */
function setMeta(id, val) { document.getElementById(id)?.setAttribute('content', val); }
function formatDate(str) {
  // Append T00:00:00 so JS parses as local time, not UTC midnight (avoids day-off bug)
  const d = new Date(str.includes('T') ? str : str + 'T00:00:00');
  return d.toLocaleDateString('en-US', { month: 'long', day: 'numeric', year: 'numeric' });
}
function capitalize(s) { return s.charAt(0).toUpperCase() + s.slice(1); }
function fmtPropType(t) {
  if (!t) return '';
  const map = {
    single_family: 'Single Family', apartment: 'Apartment', townhome: 'Townhome',
    townhouse: 'Townhouse', condo: 'Condo', duplex: 'Duplex', studio: 'Studio',
    mobile_home: 'Mobile Home', multi_family: 'Multi-Family', land: 'Land',
    commercial: 'Commercial', other: 'Other',
  };
  return map[t.toLowerCase()] || t.replace(/_/g, ' ').replace(/\b\w/g, c => c.toUpperCase());
}

/* ── LQIP helper — delegates to CP.UI.lqipUrl (defined in cp-api.js) ── */
function lqipUrl(url) {
  return (window.CP?.UI?.lqipUrl ? window.CP.UI.lqipUrl(url) : '') || '';
}

/* ── Preload ±2 adjacent lightbox images for instant prev/next navigation ── */
function preloadLightboxAdjacentImages(idx) {
  const n = allPhotos.length;
  if (n < 2) return;
  [-1, 1, -2, 2].forEach(offset => {
    const i = (idx + offset + n) % n;
    if (i !== idx) {
      const pre = new Image();
      pre.src = CONFIG.img(allPhotos[i], 'lightbox');
    }
  });
}
