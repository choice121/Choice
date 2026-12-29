// ============================================================
// Import to Choice Properties — Background Service Worker v6.0
// Zero-Tab Batch Pre-Flight, Prohibited Profile Cache,
// Durable Background Job Rescue (survives tab/app close),
// Offline Retry Queue, Folder/Batch Management & Auto-Unheart.
// ============================================================

// Orion/Safari compatibility: some environments expose `browser` instead
// of `chrome`, and `chrome.storage.session` is not available.
if (typeof browser !== 'undefined' && typeof chrome === 'undefined') {
  try { globalThis.chrome = browser; } catch (_) {}
}

// Pure-string Zillow extractor support inside Service Worker
try {
  if (typeof importScripts === 'function' && !globalThis.CP_Extractors) {
    importScripts('shared-extractors.js');
  }
} catch (_) {}

// Polyfill AbortSignal.timeout for older browsers (Orion/Safari)
if (typeof AbortSignal !== 'undefined' && !AbortSignal.timeout) {
  AbortSignal.timeout = function (ms) {
    const controller = new AbortController();
    setTimeout(() => controller.abort(), ms);
    return controller.signal;
  };
}

const EDGE_URL = 'https://tlfmwetmhthpyrytrcfo.supabase.co/functions/v1/receive-pipeline-import';
const SECRET = 'cp_import_7Kx3m9P2w5';
const MAX_QUEUE_ITEMS = 75;
const MAX_BG_JOBS = 120;
const MAX_PAYLOAD_BYTES = 2 * 1024 * 1024;

const BG_JOBS_KEY = 'cp_bg_jobs';
const PENDING_UNHEARTS_KEY = 'cp_pending_unhearts';
const FAILED_UNHEARTS_KEY = 'cp_failed_unhearts';
const UNHEART_TEMPLATE_KEY = 'cp_zillow_unheart_tpl_v1';
const COMPANION_ALARM_NAME = 'cp_companion_tick';

const IS_MOBILE = typeof navigator !== 'undefined' && (
  /iPhone|iPad|iPod|Android/i.test(navigator.userAgent) ||
  (/Macintosh/i.test(navigator.userAgent) && (navigator.maxTouchPoints || 0) > 1)
);
const QUEUE_FLUSH_CONCURRENCY = IS_MOBILE ? 2 : 4;
const BG_JOB_CONCURRENCY = IS_MOBILE ? 2 : 3;
const PROHIBITED_CACHE_TTL_MS = 10 * 60 * 1000;

const DEFAULT_SETTINGS = {
  offlineQueue: true,
  autoSkipForSale: true,
  autoSkipDuplicates: true,
  autoSkipProhibited: true,
  autoUnheartAfterSave: true,
  mobileLiteMode: IS_MOBILE,
  bgTabFallback: false,
  companionWorker: !IS_MOBILE,
};

// Serialize chrome.storage.local read-modify-write sequences
let storageLock = Promise.resolve();
function withStorageLock(fn) {
  const next = storageLock.then(fn, fn);
  storageLock = next.catch(() => {});
  return next;
}

// ── Session count storage with fallback ──────────────────────
const _SESSION_KEY = '_cp_session_count';
const _SESSION_DATE_KEY = '_cp_session_date';

async function _getToday() {
  try { return new Date().toDateString(); } catch (_) { return ''; }
}

async function getCount() {
  try {
    if (chrome.storage && chrome.storage.session) {
      const data = await chrome.storage.session.get({ sessionCount: 0 });
      return data.sessionCount;
    }
  } catch (_) {}
  try {
    const today = await _getToday();
    const data = await chrome.storage.local.get({ [_SESSION_KEY]: 0, [_SESSION_DATE_KEY]: '' });
    if (data[_SESSION_DATE_KEY] !== today) {
      await chrome.storage.local.set({ [_SESSION_KEY]: 0, [_SESSION_DATE_KEY]: today });
      return 0;
    }
    return data[_SESSION_KEY] || 0;
  } catch (_) {}
  return 0;
}

async function incrementCount(delta = 1) {
  const step = Math.max(1, parseInt(delta, 10) || 1);
  try {
    if (chrome.storage && chrome.storage.session) {
      const n = (await getCount()) + step;
      await chrome.storage.session.set({ sessionCount: n });
      return n;
    }
  } catch (_) {}
  try {
    const today = await _getToday();
    const data = await chrome.storage.local.get({ [_SESSION_KEY]: 0, [_SESSION_DATE_KEY]: '' });
    const n = (data[_SESSION_KEY] || 0) + step;
    await chrome.storage.local.set({ [_SESSION_KEY]: n, [_SESSION_DATE_KEY]: today });
    return n;
  } catch (_) {}
  return 0;
}

async function getQueue() {
  try {
    const data = await chrome.storage.local.get({ cp_queue: [] });
    return Array.isArray(data.cp_queue) ? data.cp_queue : [];
  } catch (_) {
    return [];
  }
}

async function setQueue(queue) {
  try {
    await chrome.storage.local.set({ cp_queue: queue });
  } catch (_) {}
}

function queueItemKey(item) {
  return `${item.source || 'unknown'}|${item.source_listing_id || 'unknown'}`;
}

async function addQueueItem(item, errorMessage) {
  return withStorageLock(async () => {
    const queue = await getQueue();
    const existingIndex = queue.findIndex(q => queueItemKey(q) === queueItemKey(item));
    const now = Date.now();
    if (existingIndex >= 0) {
      queue[existingIndex] = Object.assign({}, queue[existingIndex], {
        _last_attempt_at: now,
        _last_error: errorMessage || queue[existingIndex]._last_error || 'Retry pending',
        _retry_count: (queue[existingIndex]._retry_count || 0) + 1,
      });
      await setQueue(queue);
      await updateBadge();
      return queue.length;
    }
    queue.push(Object.assign({}, item, {
      _queued_at: now,
      _last_attempt_at: now,
      _retry_count: 0,
      _last_error: errorMessage || null,
    }));
    const trimmed = queue.slice(-MAX_QUEUE_ITEMS);
    await setQueue(trimmed);
    await updateBadge();
    return trimmed.length;
  });
}

async function getBgJobs() {
  try {
    const data = await chrome.storage.local.get({ [BG_JOBS_KEY]: [] });
    return Array.isArray(data[BG_JOBS_KEY]) ? data[BG_JOBS_KEY] : [];
  } catch (_) {
    return [];
  }
}

async function setBgJobs(jobs) {
  try {
    await chrome.storage.local.set({ [BG_JOBS_KEY]: (jobs || []).slice(-MAX_BG_JOBS) });
  } catch (_) {}
}

async function getPendingUnhearts() {
  try {
    const data = await chrome.storage.local.get({ [PENDING_UNHEARTS_KEY]: [] });
    return Array.isArray(data[PENDING_UNHEARTS_KEY]) ? data[PENDING_UNHEARTS_KEY] : [];
  } catch (_) {
    return [];
  }
}

async function setPendingUnhearts(items) {
  try {
    await chrome.storage.local.set({ [PENDING_UNHEARTS_KEY]: (items || []).slice(-MAX_BG_JOBS) });
  } catch (_) {}
}

async function getFailedUnhearts() {
  try {
    const data = await chrome.storage.local.get({ [FAILED_UNHEARTS_KEY]: [] });
    return Array.isArray(data[FAILED_UNHEARTS_KEY]) ? data[FAILED_UNHEARTS_KEY] : [];
  } catch (_) {
    return [];
  }
}

async function setFailedUnhearts(items) {
  try {
    await chrome.storage.local.set({ [FAILED_UNHEARTS_KEY]: (items || []).slice(-MAX_BG_JOBS) });
  } catch (_) {}
}

async function getStoredUnheartTemplate() {
  try {
    const data = await chrome.storage.local.get({ [UNHEART_TEMPLATE_KEY]: null });
    const tpl = data[UNHEART_TEMPLATE_KEY];
    return (tpl && tpl.url && tpl.zpid) ? tpl : null;
  } catch (_) {
    return null;
  }
}

async function setStoredUnheartTemplate(tpl) {
  if (!tpl || !tpl.url || !tpl.zpid) return;
  try {
    await chrome.storage.local.set({ [UNHEART_TEMPLATE_KEY]: tpl });
  } catch (_) {}
}

async function updateBadge() {
  try {
    const [q, jobs, unhearts] = await Promise.all([getQueue(), getBgJobs(), getPendingUnhearts()]);
    const now = Date.now();
    const pendingJobs = jobs.filter(j => j && (j.state === 'ready_for_bg' || (j.claimedUntil && j.claimedUntil < now)));
    const totalPending = q.length + pendingJobs.length;
    if (totalPending > 0) {
      await chrome.action.setBadgeText({ text: String(totalPending) });
      await chrome.action.setBadgeBackgroundColor({ color: '#d97706' });
    } else if (unhearts.length > 0) {
      await chrome.action.setBadgeText({ text: String(unhearts.length) });
      await chrome.action.setBadgeBackgroundColor({ color: '#2563eb' });
    } else {
      const n = await getCount();
      if (n > 0) {
        await chrome.action.setBadgeText({ text: String(n) });
        await chrome.action.setBadgeBackgroundColor({ color: '#16a34a' });
      } else {
        await chrome.action.setBadgeText({ text: '' });
      }
    }
  } catch (_) {}
}

async function postPayload(payload) {
  const serialized = JSON.stringify(payload);
  if (serialized.length > MAX_PAYLOAD_BYTES) {
    throw new Error('Payload exceeds the 2 MB import limit');
  }
  const res = await fetch(EDGE_URL, {
    method: 'POST',
    mode: 'cors',
    headers: { 'Content-Type': 'application/json', 'x-import-secret': SECRET },
    body: serialized,
    signal: AbortSignal.timeout(22000),
  });
  let body;
  try {
    body = await res.json();
  } catch (_) {
    body = {};
  }
  if (!res.ok) {
    body = body && typeof body === 'object' ? body : {};
    body.ok = false;
    body.httpStatus = res.status;
    body.error = body.error || `Server rejected import (HTTP ${res.status})`;
  }
  return body;
}

async function postBatchPayload(batchPayload) {
  const serialized = JSON.stringify(batchPayload);
  if (serialized.length > MAX_PAYLOAD_BYTES) {
    return { ok: false, payloadTooLarge: true, error: 'Batch payload exceeds the 2 MB import limit' };
  }
  const res = await fetch(EDGE_URL + '?secret=' + encodeURIComponent(SECRET), {
    method: 'POST',
    mode: 'cors',
    headers: { 'Content-Type': 'application/json', 'x-import-secret': SECRET },
    body: serialized,
    signal: AbortSignal.timeout(28000),
  });
  let body;
  try {
    body = await res.json();
  } catch (_) {
    body = {};
  }
  if (!res.ok) {
    body = body && typeof body === 'object' ? body : {};
    body.ok = false;
    body.bridgeFailure = res.status >= 500 || res.status === 429;
    body.httpStatus = res.status;
    body.error = body.error || `Batch import rejected (HTTP ${res.status})`;
  }
  return body;
}

let queueFlushInFlight = null;
function flushQueue() {
  if (queueFlushInFlight) return queueFlushInFlight;
  queueFlushInFlight = flushQueueInternal().finally(() => {
    queueFlushInFlight = null;
  });
  return queueFlushInFlight;
}

async function flushQueueInternal() {
  const queue = await getQueue();
  if (queue.length === 0) return 0;

  let flushed = 0;
  let nextIndex = 0;
  const results = new Array(queue.length);
  const worker = async () => {
    while (nextIndex < queue.length) {
      const index = nextIndex++;
      const item = queue[index];
      try {
        const resp = await postPayload(item);
        if (resp && (resp.ok || resp.duplicate || resp.prohibited)) {
          results[index] = null;
          if (resp.ok || resp.duplicate) flushed++;
        } else {
          results[index] = Object.assign({}, item, {
            _last_attempt_at: Date.now(),
            _retry_count: (item._retry_count || 0) + 1,
            _last_error: (resp && resp.error) || 'Server rejected import',
          });
        }
      } catch (err) {
        results[index] = Object.assign({}, item, {
          _last_attempt_at: Date.now(),
          _retry_count: (item._retry_count || 0) + 1,
          _last_error: err && err.message ? err.message : 'Network error',
        });
      }
    }
  };
  await Promise.all(
    Array.from(
      { length: Math.min(QUEUE_FLUSH_CONCURRENCY, queue.length) },
      () => worker()
    )
  );
  const remaining = results.filter(Boolean);
  await withStorageLock(() => setQueue(remaining));

  if (flushed > 0) {
    await incrementCount(flushed);
  }
  await updateBadge();
  return flushed;
}

// ── Background Unheart Replay via Captured Zillow Template ───
function substituteZpidInTemplate(tpl, targetZpid) {
  if (!tpl || !tpl.url || !tpl.zpid) return null;
  const oldZ = String(tpl.zpid);
  const newZ = String(targetZpid);
  let nextUrl = String(tpl.url || '');
  if (oldZ && nextUrl.indexOf(oldZ) !== -1) {
    nextUrl = nextUrl.split(oldZ).join(newZ);
  }

  let nextBody = tpl.body != null ? String(tpl.body) : '';
  const oldNum = Number(oldZ);
  const newNum = Number(newZ);

  function replaceJsonNode(node) {
    if (Array.isArray(node)) return node.map(replaceJsonNode);
    if (node && typeof node === 'object') {
      const out = {};
      Object.keys(node).forEach((k) => {
        const v = node[k];
        if ((k === 'zpid' || k === 'propertyId' || k === 'homeId') && (String(v) === oldZ || v === oldNum)) {
          out[k] = typeof v === 'number' && !isNaN(newNum) ? newNum : newZ;
        } else if (Array.isArray(v) && (k === 'zpids' || k === 'propertyIds' || k === 'homeIds')) {
          out[k] = v.map((item) => {
            if (String(item) === oldZ || item === oldNum) {
              return typeof item === 'number' && !isNaN(newNum) ? newNum : newZ;
            }
            return item;
          });
        } else {
          out[k] = replaceJsonNode(v);
        }
      });
      return out;
    }
    if (typeof node === 'string' && node.indexOf(oldZ) !== -1) {
      return node.split(oldZ).join(newZ);
    }
    return node;
  }

  if (nextBody) {
    try {
      const parsed = JSON.parse(nextBody);
      nextBody = JSON.stringify(replaceJsonNode(parsed));
    } catch (_) {
      nextBody = nextBody.split(oldZ).join(newZ);
    }
  }

  const nextHeaders = Object.assign({}, tpl.headers || {});
  if (nextBody && nextBody.trim().charAt(0) === '{' && !nextHeaders['Content-Type'] && !nextHeaders['content-type']) {
    nextHeaders['Content-Type'] = 'application/json';
  }
  return {
    url: nextUrl,
    method: tpl.method || 'POST',
    headers: nextHeaders,
    body: nextBody || undefined
  };
}

function isConfirmedUnsaveResponseBg(bodyJson) {
  if (bodyJson == null) return true;
  if (typeof bodyJson !== 'object') return false;
  if (bodyJson.ok === false || bodyJson.success === false || bodyJson.removed === false || bodyJson.deleted === false || bodyJson.unhearted === false) {
    return false;
  }
  if (bodyJson.isFavorite === true || bodyJson.isSaved === true || bodyJson.saved === true) {
    return false;
  }
  const hasErrors = Array.isArray(bodyJson.errors) && bodyJson.errors.length > 0;
  if (bodyJson.data && typeof bodyJson.data === 'object') {
    const keys = Object.keys(bodyJson.data);
    for (let i = 0; i < keys.length; i++) {
      const val = bodyJson.data[keys[i]];
      if (val === false) return false;
      if (val && typeof val === 'object') {
        if (val.success === false || val.ok === false || val.removed === false || val.deleted === false) return false;
        if (val.isFavorite === true || val.isSaved === true || val.saved === true) return false;
      }
    }
    if (hasErrors && keys.length === 0) return false;
    if (hasErrors) {
      const hasPositive = keys.some(k => {
        const val = bodyJson.data[k];
        if (val === true) return true;
        if (val && typeof val === 'object') {
          return val.success === true || val.removed === true || val.deleted === true || val.isFavorite === false || val.isSaved === false;
        }
        return false;
      });
      if (!hasPositive) return false;
    }
    return true;
  }
  if (hasErrors) return false;
  return true;
}

async function unheartZpidInBg(zpid, tpl) {
  const req = substituteZpidInTemplate(tpl, zpid);
  if (!req || !req.url) return { ok: false, transient: true, reason: 'No unheart template' };
  try {
    const res = await fetch(req.url, {
      method: req.method,
      credentials: 'include',
      headers: req.headers,
      body: req.body,
      signal: AbortSignal.timeout(12000),
    });
    if (res.status === 429 || res.status === 403 || res.status >= 500) {
      return { ok: false, transient: true, status: res.status, reason: `HTTP ${res.status}` };
    }
    if (!res.ok) return { ok: false, transient: false, status: res.status, reason: `HTTP ${res.status}` };
    const bodyJson = await res.json().catch(() => null);
    if (!isConfirmedUnsaveResponseBg(bodyJson)) {
      const errMsg = (bodyJson && Array.isArray(bodyJson.errors) && bodyJson.errors[0] && bodyJson.errors[0].message)
        ? bodyJson.errors[0].message
        : 'Zillow did not confirm unsave';
      return { ok: false, transient: false, reason: errMsg };
    }
    return { ok: true };
  } catch (err) {
    return { ok: false, transient: true, reason: err && err.message ? err.message : 'Network error' };
  }
}

async function queueUnheartZpids(zpids) {
  const list = Array.from(new Set((zpids || []).map(z => String(z || '').trim()).filter(Boolean)));
  if (!list.length) return 0;
  return withStorageLock(async () => {
    const existing = await getPendingUnhearts();
    const map = new Map(existing.map(item => [String(item.zpid), item]));
    const now = Date.now();
    for (const zpid of list) {
      if (!map.has(zpid)) {
        map.set(zpid, { zpid, addedAt: now, attempts: 0 });
      }
    }
    const next = Array.from(map.values()).slice(-MAX_BG_JOBS);
    await setPendingUnhearts(next);
    await updateBadge();
    return next.length;
  });
}

async function clearUnheartZpids(zpids) {
  const drop = new Set((zpids || []).map(z => String(z || '').trim()).filter(Boolean));
  if (!drop.size) return;
  await withStorageLock(async () => {
    const existing = await getPendingUnhearts();
    const next = existing.filter(item => item && !drop.has(String(item.zpid)));
    if (next.length !== existing.length) {
      await setPendingUnhearts(next);
      await updateBadge();
    }
  });
}

let unheartFlushInFlight = null;
function flushPendingUnheartsViaTemplate() {
  if (unheartFlushInFlight) return unheartFlushInFlight;
  unheartFlushInFlight = flushPendingUnheartsInternal().finally(() => {
    unheartFlushInFlight = null;
  });
  return unheartFlushInFlight;
}

async function flushPendingUnheartsInternal() {
  const [tpl, pending] = await Promise.all([getStoredUnheartTemplate(), getPendingUnhearts()]);
  if (!tpl || !pending.length) return { flushed: 0, remaining: pending.length };

  let flushed = 0;
  const succeeded = new Set();
  const failedPermanent = new Map();
  const retriesMap = new Map();

  for (let i = 0; i < pending.length; i++) {
    const entry = pending[i];
    if (!entry || !entry.zpid) continue;
    const zpid = String(entry.zpid);
    const res = await unheartZpidInBg(zpid, tpl);
    if (res.ok) {
      succeeded.add(zpid);
      flushed++;
    } else {
      const nextAttempts = (entry.attempts || 0) + 1;
      if (!res.transient || nextAttempts >= 6) {
        failedPermanent.set(zpid, {
          zpid,
          attempts: nextAttempts,
          reason: res.reason || (res.transient ? 'Retry limit reached' : 'Rejected by Zillow'),
          failedAt: Date.now(),
        });
      } else {
        retriesMap.set(zpid, nextAttempts);
      }
    }
    if (i < pending.length - 1) {
      await new Promise(r => setTimeout(r, 160));
    }
  }

  let remainingCount = 0;
  await withStorageLock(async () => {
    const [latest, existingFailed] = await Promise.all([getPendingUnhearts(), getFailedUnhearts()]);
    const next = latest
      .filter(item => item && !succeeded.has(String(item.zpid)) && !failedPermanent.has(String(item.zpid)))
      .map(item => retriesMap.has(String(item.zpid))
        ? Object.assign({}, item, { attempts: retriesMap.get(String(item.zpid)) })
        : item);
    remainingCount = next.length;
    await setPendingUnhearts(next);

    const failedMap = new Map(existingFailed.filter(Boolean).map(item => [String(item.zpid), item]));
    succeeded.forEach(id => failedMap.delete(id));
    failedPermanent.forEach((info, id) => failedMap.set(id, info));
    await setFailedUnhearts(Array.from(failedMap.values()));
  });
  await updateBadge();
  return { flushed, remaining: remainingCount, failed: failedPermanent.size };
}

// ── Durable Background Job Rescue Engine ─────────────────────
async function getProhibitedProfilesCached() {
  try {
    const cached = await chrome.storage.local.get({ cp_prohibited_profiles_cache: null });
    const entry = cached && cached.cp_prohibited_profiles_cache;
    if (entry && Array.isArray(entry.profiles) && (Date.now() - (entry.fetchedAt || 0)) < PROHIBITED_CACHE_TTL_MS) {
      return entry.profiles;
    }
  } catch (_) {}
  try {
    const res = await fetch(EDGE_URL + '?secret=' + encodeURIComponent(SECRET) + '&action=list_prohibited_profiles', {
      method: 'GET',
      headers: { 'x-import-secret': SECRET },
      signal: AbortSignal.timeout(6000),
    });
    const data = await res.json().catch(() => ({}));
    if (res.ok && data && data.ok && Array.isArray(data.profiles)) {
      try {
        await chrome.storage.local.set({
          cp_prohibited_profiles_cache: { profiles: data.profiles, fetchedAt: Date.now() },
        });
      } catch (_) {}
      return data.profiles;
    }
  } catch (_) {}
  return [];
}

function buildPayloadFromBgHydration(extracted, job) {
  let photoUrls = [];
  try {
    const rawImgs = typeof extracted.original_image_urls === 'string'
      ? JSON.parse(extracted.original_image_urls || '[]')
      : extracted.original_image_urls;
    if (Array.isArray(rawImgs)) {
      const seenU = new Set();
      rawImgs.forEach((item) => {
        const u = typeof item === 'string' ? item : (item && item.url);
        if (u && /^https?:\/\//i.test(u) && !seenU.has(u)) {
          seenU.add(u);
          photoUrls.push(u);
        }
      });
    }
  } catch (_) {}

  const cap = IS_MOBILE ? 25 : 50;
  photoUrls = photoUrls.slice(0, cap);

  const metaByUrl = {};
  if (Array.isArray(extracted.photo_metadata)) {
    extracted.photo_metadata.forEach((pm) => {
      if (pm && pm.url) metaByUrl[pm.url] = pm;
    });
  }
  const richPhotos = photoUrls.map((u) => {
    const pm = metaByUrl[u];
    if (!pm) return { url: u };
    const entry = { url: u };
    if (pm.caption) entry.caption = pm.caption;
    if (pm.room_label) entry.room_label = pm.room_label;
    if (pm.source_url) entry.source_url = pm.source_url;
    if (pm.media_type) entry.media_type = pm.media_type;
    return entry;
  });

  const rentVal = extracted.monthly_rent != null ? extracted.monthly_rent : extracted.rent;
  const bathsVal = extracted.bathrooms != null ? extracted.bathrooms : extracted.baths;
  const totalBathsVal = extracted.total_bathrooms != null ? extracted.total_bathrooms : bathsVal;
  const manifestVersion = (chrome.runtime && chrome.runtime.getManifest && chrome.runtime.getManifest().version) || '40.0.0';
  const nonce = 'bg-' + Date.now().toString(36) + '-' + Math.random().toString(36).slice(2, 8);

  const payload = {
    source: 'zillow',
    source_listing_id: extracted.source_listing_id || job.zpid,
    source_url: extracted.source_url || job.detailUrl,
    title: extracted.title,
    address: extracted.address,
    unit_number: extracted.unit_number || null,
    city: extracted.city,
    state: extracted.state,
    zip: extracted.zip,
    lat: extracted.lat,
    lng: extracted.lng,
    monthly_rent: rentVal,
    bedrooms: extracted.bedrooms != null ? extracted.bedrooms : extracted.beds,
    bathrooms: bathsVal,
    half_bathrooms: extracted.half_bathrooms,
    total_bathrooms: totalBathsVal,
    square_footage: extracted.square_footage != null ? extracted.square_footage : extracted.sqft,
    lot_size_sqft: extracted.lot_size_sqft || null,
    year_built: extracted.year_built || null,
    floors: extracted.floors || null,
    garage_spaces: extracted.garage_spaces || null,
    total_units: extracted.total_units || null,
    property_type: extracted.property_type || 'APARTMENT',
    property_subtype: extracted.property_subtype || null,
    description: extracted.description || null,
    original_description: extracted.original_description || extracted.description || null,
    showing_instructions: extracted.showing_instructions || null,
    available_date: extracted.available_date || null,
    minimum_lease_months: extracted.minimum_lease_months != null ? extracted.minimum_lease_months : null,
    lease_terms: typeof extracted.lease_terms === 'string' ? extracted.lease_terms : (extracted.lease_terms ? JSON.stringify(extracted.lease_terms) : null),
    pets_allowed: extracted.pets_allowed != null ? extracted.pets_allowed : null,
    pet_types_allowed: typeof extracted.pet_types_allowed === 'string' ? extracted.pet_types_allowed : (extracted.pet_types_allowed ? JSON.stringify(extracted.pet_types_allowed) : null),
    pet_weight_limit: extracted.pet_weight_limit != null ? extracted.pet_weight_limit : null,
    pet_details: extracted.pet_details || null,
    smoking_allowed: extracted.smoking_allowed != null ? extracted.smoking_allowed : null,
    application_fee: 50,
    security_deposit: extracted.security_deposit != null ? extracted.security_deposit : rentVal,
    pet_deposit: extracted.pet_deposit != null ? extracted.pet_deposit : null,
    admin_fee: extracted.admin_fee != null ? extracted.admin_fee : null,
    last_months_rent: extracted.last_months_rent || null,
    move_in_special: extracted.move_in_special || null,
    parking_fee: extracted.parking_fee || null,
    hoa_fee: extracted.hoa_fee || null,
    hoa_fee_frequency: extracted.hoa_fee_frequency || null,
    tax_annual_amount: extracted.tax_annual_amount != null ? extracted.tax_annual_amount : null,
    amenities: typeof extracted.amenities === 'string' ? extracted.amenities : JSON.stringify(extracted.amenities || []),
    appliances: typeof extracted.appliances === 'string' ? extracted.appliances : JSON.stringify(extracted.appliances || []),
    flooring: typeof extracted.flooring === 'string' ? extracted.flooring : (extracted.flooring ? JSON.stringify(extracted.flooring) : null),
    utilities_included: typeof extracted.utilities_included === 'string' ? extracted.utilities_included : JSON.stringify(extracted.utilities_included || []),
    parking: extracted.parking || null,
    ev_charging: extracted.ev_charging || null,
    heating_type: extracted.heating_type || null,
    cooling_type: extracted.cooling_type || null,
    laundry_type: extracted.laundry_type || null,
    has_basement: extracted.has_basement ?? null,
    has_central_air: extracted.has_central_air ?? null,
    neighborhood: extracted.neighborhood || null,
    county: extracted.county || null,
    location_context: extracted.location_context || null,
    virtual_tour_url: extracted.virtual_tour_url || null,
    agent_name: extracted.agent_name || null,
    broker_name: extracted.broker_name || null,
    listed_at: extracted.listed_at || null,
    source_last_updated_at: extracted.source_last_updated_at || null,
    source_status: extracted.source_status || null,
    folder_id: job.folder_id || null,
    folder_name: job.folder_name || null,
    batch_id: job.batch_id || null,
    original_image_urls: JSON.stringify(richPhotos),
    structural_details: extracted.structural_details || null,
    utility_details: extracted.utility_details || null,
    financial_details: extracted.financial_details || null,
    location_details: extracted.location_details || null,
    floor_plans: extracted.floor_plans || null,
    videos: extracted.videos || null,
    source_raw_payload: null,
    enforce_prohibited_block: job.enforce_prohibited_block !== false,
    field_provenance: {
      source: 'zillow',
      extractor_version: 'v' + manifestVersion,
      captured_at: new Date().toISOString(),
      save_nonce: nonce,
      hydration_tier: 'bg_worker_rescue',
      background_rescued: true,
      normalized_defaults: ['application_fee']
    },
    _import: 'browser-extension-v' + manifestVersion
  };
  return payload;
}

async function executeSingleBgJob(job, prohibitedProfiles) {
  let payload = job && job.payload ? job.payload : null;

  if (!payload && job && job.detailUrl && globalThis.CP_Extractors && globalThis.CP_Extractors.extractZillowFromHtml) {
    try {
      const res = await fetch(job.detailUrl, {
        method: 'GET',
        credentials: 'include',
        headers: { 'Accept': 'text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8' },
        signal: AbortSignal.timeout(15000),
      });
      if (res.status === 429 || res.status === 403) {
        return { outcome: 'retry', error: 'HTTP ' + res.status };
      }
      if (!res.ok) {
        return { outcome: 'retry', error: 'HDP fetch failed (' + res.status + ')' };
      }
      const html = await res.text();
      const parsed = globalThis.CP_Extractors.extractZillowFromHtml(html, job.detailUrl);
      if (parsed && parsed._blocked) {
        return { outcome: 'retry', error: 'Zillow challenge during background fetch' };
      }
      const merged = globalThis.CP_Extractors.hydrateZillowCardPayload(
        parsed,
        job.searchEntry || null,
        job.snapshot || null,
        job.detailUrl
      );
      if (globalThis.CP_Extractors.evaluateZillowEligibility) {
        const elig = globalThis.CP_Extractors.evaluateZillowEligibility(merged, prohibitedProfiles || []);
        if (elig.isNonRental && job.autoSkipForSale !== false && !job.forceExplicit) {
          return { outcome: 'done' };
        }
        if (elig.prohibitedMatch && elig.prohibitedMatch.matched && job.enforce_prohibited_block !== false) {
          return { outcome: 'done' };
        }
      }
      if (!merged || !merged.address) {
        return { outcome: 'retry', error: 'Missing address in background hydration' };
      }
      payload = buildPayloadFromBgHydration(merged, job);
    } catch (err) {
      return { outcome: 'retry', error: (err && err.message) || 'Background HDP fetch error' };
    }
  }

  if (!payload) {
    return { outcome: 'drop', error: 'No payload or detailUrl' };
  }

  try {
    const resp = await postPayload(payload);
    if (resp && (resp.ok || resp.duplicate || resp.prohibited)) {
      if (resp.ok) await incrementCount(1);
      if ((resp.ok || resp.duplicate) && job.autoUnheart && job.zpid) {
        await queueUnheartZpids([job.zpid]);
      }
      return { outcome: 'done' };
    }
    const errMsg = (resp && resp.error) || 'Server rejected background import';
    if (resp && resp.httpStatus >= 400 && resp.httpStatus < 500 && resp.httpStatus !== 429) {
      return { outcome: 'drop', error: errMsg };
    }
    return { outcome: 'retry', error: errMsg, builtPayload: payload };
  } catch (err) {
    return {
      outcome: 'retry',
      error: (err && err.message) || 'Network error',
      builtPayload: payload
    };
  }
}

let bgJobsPumpInFlight = null;
function pumpBgJobs() {
  if (bgJobsPumpInFlight) return bgJobsPumpInFlight;
  bgJobsPumpInFlight = pumpBgJobsInternal().finally(() => {
    bgJobsPumpInFlight = null;
  });
  return bgJobsPumpInFlight;
}

async function pumpBgJobsInternal() {
  const now = Date.now();
  const jobs = await getBgJobs();
  const actionable = jobs.filter(j =>
    j && (j.state === 'ready_for_bg' || (j.claimedUntil && j.claimedUntil < now))
  );
  if (!actionable.length) {
    await flushPendingUnheartsViaTemplate();
    await updateBadge();
    return 0;
  }

  const prohibitedProfiles = await getProhibitedProfilesCached();
  let completedCount = 0;
  let nextIdx = 0;
  const updates = new Map(); // jobId -> null (remove) | updatedJob

  const worker = async () => {
    while (nextIdx < actionable.length) {
      const job = actionable[nextIdx++];
      const res = await executeSingleBgJob(job, prohibitedProfiles);
      if (res.outcome === 'done' || res.outcome === 'drop') {
        updates.set(job.jobId, null);
        if (res.outcome === 'done') completedCount++;
      } else {
        const attempts = (job.attempts || 0) + 1;
        if (attempts >= 3 && res.builtPayload) {
          await addQueueItem(res.builtPayload, res.error || 'Background sync queued');
          updates.set(job.jobId, null);
        } else if (attempts >= 4) {
          updates.set(job.jobId, null);
        } else {
          updates.set(job.jobId, Object.assign({}, job, {
            attempts,
            lastError: res.error || null,
            payload: res.builtPayload || job.payload || null,
            state: 'ready_for_bg',
            updatedAt: Date.now()
          }));
        }
      }
    }
  };

  await Promise.all(
    Array.from({ length: Math.min(BG_JOB_CONCURRENCY, actionable.length) }, () => worker())
  );

  await withStorageLock(async () => {
    const latest = await getBgJobs();
    const nextJobs = [];
    for (const j of latest) {
      if (!j || !j.jobId) continue;
      if (updates.has(j.jobId)) {
        const updated = updates.get(j.jobId);
        if (updated) nextJobs.push(updated);
      } else {
        nextJobs.push(j);
      }
    }
    await setBgJobs(nextJobs);
  });

  await flushPendingUnheartsViaTemplate();
  await updateBadge();
  return completedCount;
}

async function getCardSettings() {
  try {
    if (chrome.storage && chrome.storage.local) {
      const data = await chrome.storage.local.get({ cp_settings: DEFAULT_SETTINGS });
      return Object.assign({}, DEFAULT_SETTINGS, data.cp_settings || {});
    }
  } catch (_) {}
  return Object.assign({}, DEFAULT_SETTINGS);
}

async function setCardSettings(next) {
  const merged = Object.assign({}, DEFAULT_SETTINGS, next || {});
  try {
    if (chrome.storage && chrome.storage.local) {
      await chrome.storage.local.set({ cp_settings: merged });
    }
  } catch (_) {}
  try {
    if (chrome.tabs && chrome.tabs.query && chrome.tabs.sendMessage) {
      const tabs = await chrome.tabs.query({
        url: [
          'https://www.zillow.com/*',
          'https://m.zillow.com/*',
          'https://www.realtor.com/*',
          'https://www.apartments.com/*',
          'https://www.redfin.com/*',
          'https://m.redfin.com/*',
          'https://www.opendoor.com/*',
          'https://opendoor.com/*',
          'https://*.rentprogress.com/*',
          'https://rentprogress.com/*',
          'https://*.cjproperties.org/*',
          'https://cjproperties.org/*',
          'https://*.cjrealestate.com/*',
          'https://cjrealestate.com/*',
          'https://appfolio.com/*',
          'https://*.appfolio.com/*',
          'https://www.invitationhomes.com/*',
          'https://invitationhomes.com/*'
        ]
      });
      for (const tab of tabs || []) {
        if (tab && tab.id) {
          chrome.tabs.sendMessage(tab.id, { type: 'CP_SETTINGS_UPDATED', settings: merged }, () => {
            void chrome.runtime.lastError;
          });
        }
      }
    }
  } catch (_) {}
  return merged;
}

async function hydrateUrlInBgTab(targetUrl) {
  if (!chrome.tabs || !chrome.tabs.create) {
    return { ok: false, error: 'Tabs API unavailable' };
  }
  let createdTab = null;
  try {
    createdTab = await chrome.tabs.create({ url: targetUrl, active: false });
    const tabId = createdTab && createdTab.id;
    if (!tabId) return { ok: false, error: 'Could not open background tab' };

    await new Promise((resolve) => {
      let done = false;
      const finish = () => {
        if (done) return;
        done = true;
        try { chrome.tabs.onUpdated.removeListener(onUpdated); } catch (_) {}
        resolve();
      };
      const timer = setTimeout(finish, 9500);
      function onUpdated(updatedId, changeInfo) {
        if (updatedId === tabId && changeInfo && changeInfo.status === 'complete') {
          clearTimeout(timer);
          setTimeout(finish, 750);
        }
      }
      chrome.tabs.onUpdated.addListener(onUpdated);
    });

    const resp = await new Promise((resolve) => {
      const msgTimer = setTimeout(() => resolve(null), 4000);
      try {
        chrome.tabs.sendMessage(tabId, { type: 'EXTRACT_PAGE_LISTING' }, (res) => {
          clearTimeout(msgTimer);
          if (chrome.runtime.lastError) resolve(null);
          else resolve(res || null);
        });
      } catch (_) {
        clearTimeout(msgTimer);
        resolve(null);
      }
    });

    if (resp && resp.ok && resp.extracted) {
      return { ok: true, extracted: resp.extracted };
    }
    return { ok: false, error: 'Background tab extraction returned no listing' };
  } catch (err) {
    return { ok: false, error: err && err.message ? err.message : 'Background tab hydration error' };
  } finally {
    if (createdTab && createdTab.id) {
      try { await chrome.tabs.remove(createdTab.id); } catch (_) {}
    }
  }
}

chrome.runtime.onMessage.addListener((msg, _sender, sendResponse) => {
  if (!msg || !msg.type) return;

  if (msg.type === 'SAVED') {
    (async () => {
      const n = await incrementCount(msg.count || 1);
      await updateBadge();
      sendResponse({ ok: true, count: n });
    })();
    return true;
  }

  if (msg.type === 'ENQUEUE_BG_IMPORT_JOBS') {
    (async () => {
      try {
        const incoming = Array.isArray(msg.jobs) ? msg.jobs : [];
        if (!incoming.length) {
          sendResponse({ ok: true, count: 0 });
          return;
        }
        const now = Date.now();
        const total = await withStorageLock(async () => {
          const existing = await getBgJobs();
          const map = new Map(existing.map(j => [j.jobId, j]));
          for (const job of incoming) {
            if (!job || !job.jobId) continue;
            map.set(job.jobId, Object.assign({}, job, {
              state: job.state || 'foreground_active',
              claimedUntil: job.claimedUntil || (now + 45000),
              attempts: job.attempts || 0,
              createdAt: now,
              updatedAt: now
            }));
          }
          const next = Array.from(map.values()).slice(-MAX_BG_JOBS);
          await setBgJobs(next);
          await updateBadge();
          return next.length;
        });
        sendResponse({ ok: true, count: total });
      } catch (err) {
        sendResponse({ ok: false, error: String(err) });
      }
    })();
    return true;
  }

  if (msg.type === 'MARK_BG_IMPORT_JOBS') {
    (async () => {
      try {
        const jobIds = Array.isArray(msg.jobIds) ? msg.jobIds : [];
        const status = msg.status || 'completed';
        if (!jobIds.length) {
          sendResponse({ ok: true });
          return;
        }
        const idSet = new Set(jobIds.map(String));
        await withStorageLock(async () => {
          const existing = await getBgJobs();
          let next;
          if (status === 'completed' || status === 'dropped') {
            next = existing.filter(j => j && !idSet.has(String(j.jobId)));
          } else if (status === 'heartbeat') {
            const extendUntil = Date.now() + 45000;
            next = existing.map(j => (j && idSet.has(String(j.jobId)))
              ? Object.assign({}, j, { claimedUntil: extendUntil, updatedAt: Date.now() })
              : j);
          } else {
            next = existing;
          }
          await setBgJobs(next);
          await updateBadge();
        });
        sendResponse({ ok: true });
      } catch (err) {
        sendResponse({ ok: false, error: String(err) });
      }
    })();
    return true;
  }

  if (msg.type === 'HANDOFF_BG_IMPORT_JOBS') {
    (async () => {
      try {
        const jobIds = Array.isArray(msg.jobIds) ? new Set(msg.jobIds.map(String)) : null;
        await withStorageLock(async () => {
          const existing = await getBgJobs();
          const next = existing.map((j) => {
            if (!j) return j;
            if (!jobIds || jobIds.has(String(j.jobId))) {
              return Object.assign({}, j, { state: 'ready_for_bg', claimedUntil: 0, updatedAt: Date.now() });
            }
            return j;
          });
          await setBgJobs(next);
          await updateBadge();
        });
        if (Array.isArray(msg.unheartZpids) && msg.unheartZpids.length) {
          await queueUnheartZpids(msg.unheartZpids);
        }
        // Kick off immediately so SW stays alive across tab/window close
        pumpBgJobs().catch(() => {});
        sendResponse({ ok: true });
      } catch (err) {
        sendResponse({ ok: false, error: String(err) });
      }
    })();
    return true;
  }

  if (msg.type === 'SET_UNHEART_TEMPLATE') {
    (async () => {
      await setStoredUnheartTemplate(msg.template);
      flushPendingUnheartsViaTemplate().catch(() => {});
      sendResponse({ ok: true });
    })();
    return true;
  }

  if (msg.type === 'GET_UNHEART_TEMPLATE') {
    (async () => {
      const template = await getStoredUnheartTemplate();
      const pendingUnhearts = await getPendingUnhearts();
      sendResponse({ ok: true, template, pendingUnhearts });
    })();
    return true;
  }

  if (msg.type === 'QUEUE_UNHEART_ZPIDS') {
    (async () => {
      const count = await queueUnheartZpids(msg.zpids);
      if (msg.flushNow) {
        flushPendingUnheartsViaTemplate().catch(() => {});
      }
      sendResponse({ ok: true, count });
    })();
    return true;
  }

  if (msg.type === 'CLEAR_UNHEART_ZPIDS') {
    (async () => {
      await clearUnheartZpids(msg.zpids);
      sendResponse({ ok: true });
    })();
    return true;
  }

  if (msg.type === 'FLUSH_BG_UNHEARTS') {
    (async () => {
      const res = await flushPendingUnheartsViaTemplate();
      sendResponse({ ok: true, ...res });
    })();
    return true;
  }

  if (msg.type === 'GET_FAILED_UNHEARTS') {
    (async () => {
      const [pending, failed] = await Promise.all([getPendingUnhearts(), getFailedUnhearts()]);
      sendResponse({ ok: true, pendingUnhearts: pending, failedUnhearts: failed });
    })();
    return true;
  }

  if (msg.type === 'RETRY_FAILED_UNHEARTS') {
    (async () => {
      const failed = await getFailedUnhearts();
      const ids = Array.isArray(msg.zpids) && msg.zpids.length
        ? msg.zpids.map(z => String(z || '').trim()).filter(Boolean)
        : failed.map(f => f && String(f.zpid)).filter(Boolean);
      await withStorageLock(async () => {
        const dropSet = new Set(ids);
        await setFailedUnhearts(failed.filter(f => f && !dropSet.has(String(f.zpid))));
      });
      const count = await queueUnheartZpids(ids);
      const res = await flushPendingUnheartsViaTemplate();
      sendResponse({ ok: true, requeued: ids.length, pendingCount: count, ...res });
    })();
    return true;
  }

  if (msg.type === 'GET_BG_STATUS') {
    (async () => {
      const [queue, jobs, unhearts] = await Promise.all([
        getQueue(),
        getBgJobs(),
        getPendingUnhearts(),
      ]);
      sendResponse({
        ok: true,
        queueCount: queue.length,
        bgJobsCount: jobs.length,
        pendingUnheartsCount: unhearts.length,
      });
    })();
    return true;
  }

  if (msg.type === 'SUBMIT_BATCH_IMPORT') {
    (async () => {
      try {
        const listings = Array.isArray(msg.listings) ? msg.listings : [];
        if (!listings.length) {
          sendResponse({ ok: true, total: 0, saved: 0, duplicates: 0, prohibited: 0, failed: 0, results: [] });
          return;
        }
        const resp = await postBatchPayload({
          action: 'import_batch',
          listings,
          batch_id: msg.batch_id || null,
          folder_id: msg.folder_id || null,
          folder_name: msg.folder_name || null,
          enforce_prohibited_block: msg.enforce_prohibited_block !== false,
        });
        if (resp && resp.ok) {
          if (resp.saved > 0) {
            await incrementCount(resp.saved);
            await updateBadge();
            resp._counted = true;
          }
          sendResponse(resp);
          return;
        }
        sendResponse({
          ...(resp || {}),
          ok: false,
          error: (resp && resp.error) || 'Batch import failed',
        });
      } catch (err) {
        sendResponse({
          ok: false,
          bridgeFailure: true,
          httpStatus: 0,
          error: err && err.message ? err.message : 'Batch import network error',
        });
      }
    })();
    return true;
  }

  if (msg.type === 'QUEUE_UPDATED') {
    (async () => {
      await updateBadge();
      const flushed = await flushQueue();
      const rescued = await pumpBgJobs();
      sendResponse({ ok: true, flushed, rescued });
    })();
    return true;
  }

  if (msg.type === 'QUEUE_PAYLOAD') {
    (async () => {
      try {
        const queueLength = await addQueueItem(msg.payload, msg.error);
        sendResponse({ ok: true, queued: true, queueLength });
      } catch (err) {
        sendResponse({ ok: false, error: String(err) });
      }
    })();
    return true;
  }

  if (msg.type === 'UPLOAD_PAYLOAD') {
    (async () => {
      let networkError = 'Network error';
      try {
        const resp = await postPayload(msg.payload);
        if (resp && (resp.ok || resp.duplicate || resp.prohibited)) {
          sendResponse(resp);
          return;
        }
        sendResponse({
          ...(resp || {}),
          ok: false,
          error: resp?.error || 'Server rejected import',
        });
        return;
      } catch (err) {
        networkError = err && err.message ? err.message : 'Network error';
        if (!msg.settings?.offlineQueue) {
          sendResponse({ ok: false, error: networkError });
          return;
        }
      }

      if (msg.settings?.offlineQueue) {
        try {
          const queueLength = await addQueueItem(msg.payload, networkError);
          sendResponse({ ok: false, queued: true, queueLength });
        } catch (queueErr) {
          sendResponse({ ok: false, error: String(queueErr) });
        }
      } else {
        sendResponse({ ok: false, error: 'Network error' });
      }
    })();
    return true;
  }

  if (msg.type === 'FLUSH_QUEUE') {
    (async () => {
      const [flushed, rescued, unheartRes] = await Promise.all([
        flushQueue(),
        pumpBgJobs(),
        flushPendingUnheartsViaTemplate()
      ]);
      sendResponse({ ok: true, flushed, rescued, unheartsFlushed: unheartRes.flushed });
    })();
    return true;
  }

  if (msg.type === 'LIST_FOLDERS') {
    (async () => {
      try {
        const res = await fetch(EDGE_URL + '?secret=' + encodeURIComponent(SECRET) + '&action=list_folders', {
          method: 'GET',
          headers: { 'x-import-secret': SECRET },
        });
        const data = await res.json().catch(() => ({}));
        if (res.ok && data && Array.isArray(data.folders)) {
          try {
            if (chrome.storage && chrome.storage.local) {
              await chrome.storage.local.set({ cp_folders_cache: data.folders });
            }
          } catch (_) {}
          sendResponse({ ok: true, folders: data.folders });
        } else {
          sendResponse({ ok: false, error: (data && data.error) || 'Failed to list folders' });
        }
      } catch (err) {
        sendResponse({ ok: false, error: String(err) });
      }
    })();
    return true;
  }

  if (msg.type === 'CREATE_FOLDER') {
    (async () => {
      try {
        const name = msg.name != null ? String(msg.name) : '';
        const description = msg.description != null ? String(msg.description) : '';
        const res = await fetch(EDGE_URL, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json', 'x-import-secret': SECRET },
          body: JSON.stringify({
            action: 'create_folder',
            name: name,
            description: description,
            color: msg.color || '#6366f1',
            icon: msg.icon || '📁',
          }),
        });
        const data = await res.json().catch(() => ({}));
        if (res.ok && data && data.ok && data.id) {
          const newFolder = {
            id: data.id,
            name: data.name != null ? String(data.name) : name,
            description: description,
            batch_id: data.batch_id || null,
            batch_uuid: data.batch_uuid || null,
            is_disposable_batch: Boolean(data.is_disposable_batch),
            icon: data.icon || msg.icon || '📁',
            color: data.color || msg.color || '#6366f1',
          };
          try {
            if (chrome.storage && chrome.storage.local) {
              const stored = await chrome.storage.local.get({ cp_folders_cache: [] });
              const list = Array.isArray(stored.cp_folders_cache) ? stored.cp_folders_cache : [];
              const filtered = list.filter(f => f && f.id !== newFolder.id);
              filtered.unshift(newFolder);
              await chrome.storage.local.set({
                cp_folders_cache: filtered,
                cp_default_folder: {
                  id: newFolder.id,
                  name: newFolder.name,
                  description: newFolder.description,
                  batch_id: newFolder.batch_id,
                  is_disposable_batch: newFolder.is_disposable_batch,
                }
              });
            }
          } catch (_) {}
          sendResponse({ ok: true, folder: newFolder, id: newFolder.id, name: newFolder.name });
        } else {
          sendResponse({
            ok: false,
            code: (data && data.error) || null,
            error: (data && (data.message || data.error)) || 'Folder creation failed'
          });
        }
      } catch (err) {
        sendResponse({ ok: false, error: String(err) });
      }
    })();
    return true;
  }

  if (msg.type === 'GET_DEFAULT_FOLDER') {
    (async () => {
      try {
        if (chrome.storage && chrome.storage.local) {
          const data = await chrome.storage.local.get({ cp_default_folder: null, cp_folders_cache: [] });
          sendResponse({
            ok: true,
            defaultFolder: data.cp_default_folder || null,
            folders: Array.isArray(data.cp_folders_cache) ? data.cp_folders_cache : [],
          });
          return;
        }
      } catch (_) {}
      sendResponse({ ok: true, defaultFolder: null, folders: [] });
    })();
    return true;
  }

  if (msg.type === 'SET_DEFAULT_FOLDER') {
    (async () => {
      try {
        const folder = msg.folder || null;
        if (chrome.storage && chrome.storage.local) {
          await chrome.storage.local.set({ cp_default_folder: folder });
        }
        sendResponse({ ok: true, defaultFolder: folder });
      } catch (err) {
        sendResponse({ ok: false, error: String(err) });
      }
    })();
    return true;
  }

  if (msg.type === 'CHECK_LISTING') {
    (async () => {
      try {
        const sourceId = msg.source_listing_id ? String(msg.source_listing_id) : '';
        const source = msg.source ? String(msg.source) : 'zillow';
        if (!sourceId) {
          sendResponse({ ok: false, error: 'source_listing_id is required' });
          return;
        }
        let checkUrl = EDGE_URL
          + '?secret=' + encodeURIComponent(SECRET)
          + '&action=check_listing'
          + '&source=' + encodeURIComponent(source)
          + '&source_listing_id=' + encodeURIComponent(sourceId);
        if (msg.batch_id) checkUrl += '&batch_id=' + encodeURIComponent(String(msg.batch_id));
        if (msg.folder_id) checkUrl += '&folder_id=' + encodeURIComponent(String(msg.folder_id));
        if (msg.folder_name) checkUrl += '&folder_name=' + encodeURIComponent(String(msg.folder_name));
        if (msg.address) checkUrl += '&address=' + encodeURIComponent(String(msg.address));
        if (msg.city) checkUrl += '&city=' + encodeURIComponent(String(msg.city));
        if (msg.state) checkUrl += '&state=' + encodeURIComponent(String(msg.state));
        const res = await fetch(checkUrl, {
          method: 'GET',
          headers: { 'x-import-secret': SECRET },
          signal: AbortSignal.timeout(5000),
        });
        const data = await res.json().catch(() => ({}));
        if (res.ok && data && data.ok) {
          sendResponse(data);
        } else {
          sendResponse({ ok: false, error: (data && data.error) || 'Check failed' });
        }
      } catch (err) {
        sendResponse({ ok: false, error: String(err) });
      }
    })();
    return true;
  }

  if (msg.type === 'CHECK_LISTINGS_BATCH') {
    (async () => {
      try {
        const ids = Array.isArray(msg.source_listing_ids) ? msg.source_listing_ids.slice(0, 100) : [];
        if (ids.length === 0) {
          sendResponse({ ok: true, results: {} });
          return;
        }
        const res = await fetch(EDGE_URL + '?secret=' + encodeURIComponent(SECRET), {
          method: 'POST',
          headers: { 'Content-Type': 'application/json', 'x-import-secret': SECRET },
          body: JSON.stringify({
            action: 'check_listings_batch',
            source: msg.source || 'zillow',
            source_listing_ids: ids,
            addresses: (msg.addresses && typeof msg.addresses === 'object') ? msg.addresses : undefined,
            batch_id: msg.batch_id || null,
            folder_id: msg.folder_id || null,
            folder_name: msg.folder_name || null,
          }),
          signal: AbortSignal.timeout(8000),
        });
        const data = await res.json().catch(() => ({}));
        if (res.ok && data && data.ok) {
          sendResponse(data);
        } else {
          sendResponse({ ok: false, error: (data && data.error) || 'Batch check failed' });
        }
      } catch (err) {
        sendResponse({ ok: false, error: String(err) });
      }
    })();
    return true;
  }

  if (msg.type === 'LIST_PROHIBITED_PROFILES') {
    (async () => {
      try {
        if (!msg.force && chrome.storage && chrome.storage.local) {
          const cached = await chrome.storage.local.get({ cp_prohibited_profiles_cache: null });
          const entry = cached && cached.cp_prohibited_profiles_cache;
          if (entry && Array.isArray(entry.profiles) && (Date.now() - (entry.fetchedAt || 0)) < PROHIBITED_CACHE_TTL_MS) {
            sendResponse({ ok: true, profiles: entry.profiles, cached: true });
            return;
          }
        }
        const res = await fetch(EDGE_URL + '?secret=' + encodeURIComponent(SECRET) + '&action=list_prohibited_profiles', {
          method: 'GET',
          headers: { 'x-import-secret': SECRET },
          signal: AbortSignal.timeout(6000),
        });
        const data = await res.json().catch(() => ({}));
        if (res.ok && data && data.ok && Array.isArray(data.profiles)) {
          try {
            if (chrome.storage && chrome.storage.local) {
              await chrome.storage.local.set({
                cp_prohibited_profiles_cache: { profiles: data.profiles, fetchedAt: Date.now() },
              });
            }
          } catch (_) {}
          sendResponse({ ok: true, profiles: data.profiles });
        } else {
          sendResponse({ ok: false, error: (data && data.error) || 'Failed to load prohibited profiles' });
        }
      } catch (err) {
        sendResponse({ ok: false, error: String(err) });
      }
    })();
    return true;
  }

  if (msg.type === 'GET_CARD_SETTINGS') {
    (async () => {
      const settings = await getCardSettings();
      sendResponse({ ok: true, settings });
    })();
    return true;
  }

  if (msg.type === 'SET_CARD_SETTINGS') {
    (async () => {
      const settings = await setCardSettings(msg.settings);
      sendResponse({ ok: true, settings });
    })();
    return true;
  }

  if (msg.type === 'HYDRATE_URL_IN_BG_TAB') {
    (async () => {
      if (!msg.url || !/^https:\/\/(?:www|m)\.zillow\.com\//i.test(String(msg.url))) {
        sendResponse({ ok: false, error: 'Unsupported URL for background hydration' });
        return;
      }
      const result = await hydrateUrlInBgTab(String(msg.url));
      sendResponse(result);
    })();
    return true;
  }

  if (msg.type === 'UPSERT_QUERY_HASH') {
    (async () => {
      try {
        const res = await upsertQueryHash(msg);
        sendResponse(res);
      } catch (err) {
        sendResponse({ ok: false, error: String(err) });
      }
    })();
    return true;
  }

  if (msg.type === 'RUN_COMPANION_POLL') {
    (async () => {
      try {
        const res = await runCompanionQueueTick(true);
        sendResponse(res);
      } catch (err) {
        sendResponse({ ok: false, error: String(err) });
      }
    })();
    return true;
  }

  if (msg.type === 'GET_COMPANION_STATUS') {
    (async () => {
      try {
        const res = await fetch(EDGE_URL + '?secret=' + encodeURIComponent(SECRET) + '&action=list_companion_jobs&limit=5', {
          method: 'GET',
          headers: { 'x-import-secret': SECRET },
          signal: AbortSignal.timeout(6000),
        });
        const data = await res.json().catch(() => ({}));
        sendResponse(res.ok ? data : { ok: false, error: data.error || 'Status failed' });
      } catch (err) {
        sendResponse({ ok: false, error: String(err) });
      }
    })();
    return true;
  }
});

// ── Passive GraphQL Query-Hash Sync (deduped in worker memory) ───────────────
const _sentQueryHashes = new Set();
async function upsertQueryHash(msg) {
  const portal = String(msg.portal || 'zillow').toLowerCase().slice(0, 40);
  const opName = String(msg.operation_name || '').slice(0, 120);
  const hash = String(msg.query_hash || '').slice(0, 160);
  if (!opName || !hash || !/^[a-zA-Z0-9_-]{8,160}$/.test(hash)) {
    return { ok: false, skipped: true };
  }
  const key = portal + '|' + opName + '|' + hash;
  if (_sentQueryHashes.has(key)) return { ok: true, deduped: true };
  _sentQueryHashes.add(key);
  if (_sentQueryHashes.size > 200) _sentQueryHashes.clear();
  const res = await postPayload({
    action: 'upsert_portal_query_hash',
    portal,
    operation_name: opName,
    query_hash: hash,
    endpoint_url: msg.endpoint_url || null,
  });
  return res;
}

// ── Browser Companion Queue Worker (residential IP + logged-in session) ──────
let _companionBusy = false;
let _lastCompanionPoll = 0;

async function runCompanionQueueTick(manual = false) {
  if (_companionBusy) return { ok: true, busy: true };
  if (!manual && (Date.now() - _lastCompanionPoll) < 60000) return { ok: true, throttled: true };
  const settings = await getCardSettings();
  if (!manual && settings.companionWorker === false) return { ok: true, disabled: true };

  _companionBusy = true;
  _lastCompanionPoll = Date.now();
  try {
    const claim = await postPayload({
      action: 'claim_companion_job',
      worker_id: IS_MOBILE ? 'orion-mobile-ext' : 'chrome-desktop-ext',
    });
    const job = claim && claim.job;
    if (!job || !job.id || !job.target_url) return { ok: true, job: null };

    const targetUrl = String(job.target_url);
    if (!/^https:\/\/(?:www|m)\.zillow\.com\//i.test(targetUrl)) {
      await postPayload({
        action: 'complete_companion_job',
        job_id: job.id,
        skipped: true,
        result_summary: { reason: 'non_zillow_url_skipped_in_sw' },
      });
      return { ok: true, jobId: job.id, skipped: true };
    }

    const htmlRes = await fetch(targetUrl, {
      method: 'GET',
      credentials: 'include',
      headers: { Accept: 'text/html,application/xhtml+xml' },
      signal: AbortSignal.timeout(15000),
    });
    if (!htmlRes.ok) {
      await postPayload({
        action: 'fail_companion_job',
        job_id: job.id,
        error_message: `HTTP ${htmlRes.status} while fetching listing HTML`,
      });
      return { ok: false, jobId: job.id, status: htmlRes.status };
    }
    const html = await htmlRes.text();
    const ext = globalThis.CP_Extractors;
    if (!ext || typeof ext.extractZillowFromHtml !== 'function') {
      await postPayload({
        action: 'fail_companion_job',
        job_id: job.id,
        error_message: 'CP_Extractors.extractZillowFromHtml unavailable',
      });
      return { ok: false, jobId: job.id };
    }
    if (ext.isZillowBotBlockedHtml && ext.isZillowBotBlockedHtml(html)) {
      await postPayload({
        action: 'fail_companion_job',
        job_id: job.id,
        error_message: 'bot_challenge_detected_retry_later',
      });
      return { ok: false, jobId: job.id, challenge: true };
    }
    const extracted = ext.extractZillowFromHtml(html, targetUrl);
    if (!extracted || !extracted.address) {
      await postPayload({
        action: 'fail_companion_job',
        job_id: job.id,
        error_message: 'could_not_parse_listing_html',
      });
      return { ok: false, jobId: job.id };
    }

    let importResult = null;
    if (job.job_type === 'hydrate_missing_detail' || job.job_type === 'verify_dual_listed') {
      const payload = Object.assign({}, extracted, {
        batch_id: job.batch_id || undefined,
        folder_id: job.folder_id || undefined,
      });
      importResult = await postPayload(payload);
    }

    await postPayload({
      action: 'complete_companion_job',
      job_id: job.id,
      result_summary: {
        job_type: job.job_type,
        monthly_rent: extracted.monthly_rent ?? null,
        source_status: extracted.source_status ?? null,
        is_dual_listed: Boolean(extracted.is_dual_listed),
        missing_detail_stage: Boolean(extracted.missing_detail_stage),
        imported_ok: importResult ? Boolean(importResult.ok) : null,
        hydrated_at: new Date().toISOString(),
      },
    });
    return { ok: true, jobId: job.id, monthly_rent: extracted.monthly_rent ?? null };
  } catch (err) {
    return { ok: false, error: String(err) };
  } finally {
    _companionBusy = false;
  }
}

// Resume durable background jobs, offline queue, pending unhearts & Companion Queue on wakeups
function wakeBackgroundSync() {
  Promise.all([
    flushQueue().catch(() => {}),
    pumpBgJobs().catch(() => {}),
    flushPendingUnheartsViaTemplate().catch(() => {}),
    runCompanionQueueTick(false).catch(() => {})
  ]).catch(() => {});
}

function ensureCompanionAlarm() {
  try {
    if (IS_MOBILE || !chrome.alarms || !chrome.alarms.create) return;
    chrome.alarms.get(COMPANION_ALARM_NAME, (existing) => {
      if (!existing) {
        chrome.alarms.create(COMPANION_ALARM_NAME, { periodInMinutes: 3 });
      }
    });
  } catch (_) {}
}

try {
  if (chrome.alarms && chrome.alarms.onAlarm) {
    chrome.alarms.onAlarm.addListener((alarm) => {
      if (alarm && alarm.name === COMPANION_ALARM_NAME) {
        wakeBackgroundSync();
      }
    });
  }
  if (chrome.runtime && chrome.runtime.onStartup) {
    chrome.runtime.onStartup.addListener(() => {
      ensureCompanionAlarm();
      wakeBackgroundSync();
    });
  }
  if (chrome.runtime && chrome.runtime.onInstalled) {
    chrome.runtime.onInstalled.addListener(() => {
      ensureCompanionAlarm();
      wakeBackgroundSync();
    });
  }
  ensureCompanionAlarm();
  if (chrome.tabs && chrome.tabs.onUpdated) {
    let lastTabWake = 0;
    chrome.tabs.onUpdated.addListener((_id, changeInfo) => {
      if (changeInfo && changeInfo.status === 'complete' && (Date.now() - lastTabWake) > 5000) {
        lastTabWake = Date.now();
        wakeBackgroundSync();
      }
    });
  }
  if (typeof navigator !== 'undefined' && navigator.onLine !== undefined) {
    self.addEventListener('online', wakeBackgroundSync);
  }
} catch (_) {}