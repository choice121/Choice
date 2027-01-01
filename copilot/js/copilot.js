// Choice GV v11 — Auto-Scrape 4/4 Pipeline + Multi-Key Vault + Dedicated Chat Workspace
// Calm, flat, zero-blur, zero-heat, offline-first. NO WebSockets, NO polling loops.

import {
  openCopilotDB,
  getAll,
  putMany,
  putOne,
  deleteOne,
  getMessagesForCustomer,
  getMeta,
  setMeta,
  enqueueOutbox,
} from '/copilot/js/db.js';

const RENDER_PAGE = 30;
const VISIBILITY_COOLDOWN_MS = 45_000;

const state = {
  sb: null,
  session: null,
  tab: 'queue',
  clients: [],
  curations: [],
  rules: [],
  takeoutReport: null,
  takeoutLoaded: false,
  poolsOverview: null,
  poolsLoaded: false,
  activeMatchCuration: null,
  reminders: null,
  outbox: [],
  vapidPublicKey: null,
  online: navigator.onLine,
  syncing: false,
  lastSyncMs: 0,
  queueLimit: RENDER_PAGE,
  doneLimit: RENDER_PAGE,
  queueQuery: '',
  queueWindow: (typeof localStorage !== 'undefined' && localStorage.getItem('gv_queue_window')) || '24h',
  doneQuery: '',
  activeId: null,
  activeMessages: [],
  wsFilter: 'all', // 'all' | 'messages' | 'ai'
  wsMode: 'reply', // 'reply' | 'ai'
  profileOpen: false,
  targetExpanded: false,
  pasteTargetId: null,
  pinHash: null,
  pinMode: 'unlock',
  pinBuf: '',
};

const $ = (id) => document.getElementById(id);

function esc(v) {
  return String(v ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

function toast(msg, ms = 2200) {
  const el = $('toastEl');
  if (!el) return;
  el.textContent = msg;
  el.classList.add('show');
  clearTimeout(toast._t);
  toast._t = setTimeout(() => el.classList.remove('show'), ms);
}

function relTime(iso) {
  if (!iso) return '';
  const diff = Math.max(0, Date.now() - new Date(iso).getTime());
  const min = Math.floor(diff / 60000);
  if (min < 1) return 'now';
  if (min < 60) return `${min}m`;
  const hr = Math.floor(min / 60);
  if (hr < 24) return `${hr}h`;
  return `${Math.floor(hr / 24)}d`;
}

function cleanDisplayText(v) {
  return String(v || '')
    .replace(/<?https?:\/\/voice\.google\.com\/?\s*>?\s*/gi, '')
    .replace(/[ \t]{2,}/g, ' ')
    .trim();
}
function autoGrow(el, minH = 54, maxH = 175) {
  if (!el) return;
  el.style.height = 'auto';
  const next = Math.max(minH, Math.min(el.scrollHeight, maxH));
  el.style.height = next + 'px';
}
function msgRealTimeMs(m) {
  const raw = m?.metadata?.received_at || m?.created_at || 0;
  const t = new Date(raw).getTime();
  return Number.isFinite(t) ? t : 0;
}
function clientLangOf(c) {
  const code = String(c?.preferred_language || '').trim().toLowerCase();
  if (code && code !== 'en') {
    return {
      code,
      label: String(c?.preferred_language_label || (code === 'es' ? 'Spanish' : code.toUpperCase())).trim(),
    };
  }
  const arr = Array.isArray(state.activeMessages) && state.activeId === c?.id ? state.activeMessages : [];
  for (let i = arr.length - 1; i >= 0; i--) {
    const m = arr[i];
    if (m?.sender === 'customer' && m?.metadata?.detected_language && m.metadata.detected_language !== 'en') {
      const mc = String(m.metadata.detected_language).trim().toLowerCase();
      return {
        code: mc,
        label: String(m.metadata.language_label || (mc === 'es' ? 'Spanish' : mc.toUpperCase())).trim(),
      };
    }
  }
  return null;
}
function latestDraftMetaOf(c) {
  const arr = Array.isArray(state.activeMessages) && state.activeId === c?.id ? state.activeMessages : [];
  for (let i = arr.length - 1; i >= 0; i--) {
    const m = arr[i];
    if (m?.status === 'draft') {
      return {
        text: m.message_text || '',
        english: m.metadata?.english_text || '',
        targetLang: m.metadata?.target_language || '',
        langLabel: m.metadata?.language_label || '',
      };
    }
  }
  return {
    text: c?.latest_draft_text || '',
    english: c?.latest_draft_english || '',
    targetLang: c?.latest_draft_language || '',
    langLabel: c?.preferred_language_label || '',
  };
}
function syncBilingualComposer(c) {
  const lang = clientLangOf(c);
  const engWrap = $('engDraftWrap');
  const targetLbl = $('draftTargetLabel');
  const draftEl = $('draftInput');
  if (lang) {
    engWrap.classList.remove('hidden');
    targetLbl.classList.remove('hidden');
    $('engDraftLabel').textContent = 'English (for you)';
    $('draftTargetText').textContent = lang.label + ' · ready to copy';
    $('translateBtn').textContent = 'To ' + lang.label;
    $('toggleTargetBtn').textContent = state.targetExpanded ? 'Hide' : 'Edit';
    draftEl.classList.toggle('compact-preview', !state.targetExpanded);
    draftEl.placeholder = 'Tap Draft to write an English + ' + lang.label + ' reply...';
    autoGrow($('engDraftInput'), 58, 170);
    if (state.targetExpanded) autoGrow(draftEl, 58, 160);
    else draftEl.style.height = '44px';
  } else {
    engWrap.classList.add('hidden');
    targetLbl.classList.add('hidden');
    draftEl.classList.remove('compact-preview');
    $('engDraftInput').value = '';
    draftEl.placeholder = 'Tap Draft to write a reply for this client...';
    autoGrow(draftEl, 64, 175);
  }
}
function labelOf(c) {
  if (!c) return 'Caller';
  if (c.display_label) return c.display_label;
  if (c.full_name && c.full_name.trim()) return c.full_name.trim();
  if (c.phone_last4) return `GV #${c.phone_last4}`;
  if (c.alias && c.alias !== 'New Renter') return c.alias;
  return 'Google Voice Caller';
}

function initialsOf(c) {
  const lang = c?.preferred_language && c.preferred_language !== 'en' ? String(c.preferred_language).toUpperCase() : '';
  if (lang) return lang;
  const lbl = labelOf(c);
  if (/^GV\s*#/i.test(lbl) || /^Caller\s*\(/i.test(lbl)) return 'GV';
  const words = lbl.replace(/[^A-Za-z\s]/g, '').trim().split(/\s+/).filter(Boolean);
  if (words.length >= 2) return (words[0][0] + words[1][0]).toUpperCase();
  if (words.length === 1) return words[0].slice(0, 2).toUpperCase();
  return 'GV';
}

function statusOf(c) {
  if (c?.triage_status) return c.triage_status;
  if (c?.needs_reply) return c?.latest_draft_text ? 'draft_ready' : 'needs_reply';
  return 'done';
}

async function copyText(text) {
  const clean = String(text || '').trim();
  if (!clean) return false;
  try {
    if (navigator.clipboard?.writeText) {
      await navigator.clipboard.writeText(clean);
      return true;
    }
  } catch {}
  try {
    const ta = document.createElement('textarea');
    ta.value = clean;
    ta.setAttribute('readonly', '');
    ta.style.cssText = 'position:fixed;top:-999px;left:-999px;opacity:0;';
    document.body.appendChild(ta);
    ta.select();
    const ok = document.execCommand('copy');
    ta.remove();
    return ok;
  } catch {
    return false;
  }
}

async function sha256(str) {
  const buf = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(String(str)));
  return Array.from(new Uint8Array(buf)).map((b) => b.toString(16).padStart(2, '0')).join('');
}

function b64UrlToUint8Array(base64String) {
  const pad = '='.repeat((4 - (base64String.length % 4)) % 4);
  const raw = atob((base64String + pad).replace(/-/g, '+').replace(/_/g, '/'));
  const out = new Uint8Array(raw.length);
  for (let i = 0; i < raw.length; i++) out[i] = raw.charCodeAt(i);
  return out;
}

// ── Status & Badges ──────────────────────────────────────────────────────────
function updateStatusUi() {
  const dot = $('connDot');
  const txt = $('syncStatus');
  const qLen = state.outbox.length;
  if (!state.online) {
    dot.className = 'status-dot offline';
    txt.textContent = qLen ? `Offline · ${qLen}` : 'Offline';
  } else if (state.syncing) {
    dot.className = 'status-dot syncing';
    txt.textContent = 'Syncing';
  } else if (qLen > 0) {
    dot.className = 'status-dot syncing';
    txt.textContent = `${qLen} queued`;
  } else {
    dot.className = 'status-dot';
    txt.textContent = state.lastSyncMs ? relTime(new Date(state.lastSyncMs).toISOString()) : 'Live';
  }
}

function updateCounts() {
  const n = queueItemsForWindow().length;
  const b = $('badgeQueue');
  if (n > 0) { b.textContent = n > 99 ? '99+' : String(n); b.classList.remove('hidden'); }
  else b.classList.add('hidden');
}

// ── Permanent Stay-Logged-In Session ─────────────────────────────────────────
async function backupSession(session) {
  if (!session?.refresh_token) return;
  try {
    await setMeta('sb_session', {
      access_token: session.access_token,
      refresh_token: session.refresh_token,
      expires_at: session.expires_at || null,
      user_email: session.user?.email || null,
    });
  } catch {}
}

async function ensureFreshSession(force = false) {
  if (!state.sb) return state.session;
  const nowSec = Math.floor(Date.now() / 1000);
  const expSec = Number(state.session?.expires_at || 0);
  const stale = force || !state.session?.access_token || (expSec > 0 && expSec - nowSec < 300);
  if (!stale || !state.online) return state.session;
  try {
    const saved = state.session?.refresh_token || (await getMeta('sb_session', null))?.refresh_token;
    const { data, error } = saved
      ? await state.sb.auth.refreshSession({ refresh_token: saved })
      : await state.sb.auth.refreshSession();
    if (!error && data?.session) {
      state.session = data.session;
      await backupSession(data.session);
      return state.session;
    }
    if (error && /invalid_grant|refresh_token_not_found|session_not_found/i.test(String(error.message || ''))) {
      await setMeta('sb_session', null);
      state.session = null;
      return null;
    }
  } catch {}
  return state.session;
}

async function apiFetch(path, opts = {}, _retried = false) {
  await ensureFreshSession(false);
  const token = state.session?.access_token;
  if (!token) throw new Error('Not signed in');
  const res = await fetch(path, {
    ...opts,
    headers: {
      'Content-Type': 'application/json',
      Authorization: `Bearer ${token}`,
      ...(opts.headers || {}),
    },
  });
  if (res.status === 401 && !_retried && state.online) {
    const refreshed = await ensureFreshSession(true);
    if (refreshed?.access_token) return apiFetch(path, opts, true);
    $('authModal').classList.remove('hidden');
  }
  const data = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(data.error || `Request failed (${res.status})`);
  return data;
}

// ── Offline Outbox ───────────────────────────────────────────────────────────
async function flushOutbox() {
  if (!state.online || !state.session || !state.outbox.length) return;
  for (const item of [...state.outbox]) {
    try {
      if (item.actionType === 'dismiss') {
        await apiFetch(`/api/assistant/customers/${encodeURIComponent(item.payload.customerId)}/dismiss`, { method: 'POST', body: '{}' });
      } else if (item.actionType === 'reopen') {
        await apiFetch(`/api/assistant/customers/${encodeURIComponent(item.payload.customerId)}/reopen`, { method: 'POST', body: '{}' });
      } else if (item.actionType === 'log_copied') {
        await apiFetch(`/api/assistant/customers/${encodeURIComponent(item.payload.customerId)}/log-copied`, {
          method: 'POST',
          body: JSON.stringify({
            text: item.payload.text,
            english_text: item.payload.english_text || null,
            target_language: item.payload.target_language || null,
            language_label: item.payload.language_label || null,
          }),
        });
      } else if (item.actionType === 'add_rule') {
        await apiFetch('/api/assistant/rules', { method: 'POST', body: JSON.stringify(item.payload) });
      } else if (item.actionType === 'delete_rule') {
        await apiFetch(`/api/assistant/rules/${encodeURIComponent(item.payload.id)}`, { method: 'DELETE' });
      }
      await deleteOne('outbox', item.local_id);
      state.outbox = state.outbox.filter((o) => o.local_id !== item.local_id);
    } catch {
      break;
    }
  }
  updateStatusUi();
}

// ── On-Demand Delta Sync (zero background sockets) ───────────────────────────
async function runSync(full = false) {
  if (state.syncing || !state.online || !state.session) return;
  state.syncing = true;
  updateStatusUi();
  try {
    await flushOutbox();
    const since = full ? null : await getMeta('last_gv_sync_at', null);
    const qs = new URLSearchParams({ source: 'google_voice', limit: '80' });
    if (since) qs.set('since', since);
    const data = await apiFetch(`/api/assistant/sync?${qs.toString()}`);

    if (Array.isArray(data.clients)) { state.clients = data.clients; await putMany('clients', data.clients, true); }
    if (Array.isArray(data.curations)) { state.curations = data.curations; await putMany('curations', data.curations, true); }
    if (Array.isArray(data.rules)) { state.rules = data.rules; await putMany('rules', data.rules, true); }
    if (data.reminder_settings) { state.reminders = data.reminder_settings; await setMeta('reminder_settings', data.reminder_settings); }
    if (Array.isArray(data.recent_messages)) { await putMany('messages', data.recent_messages, !since); }
    if (data.vapid_public_key) {
      state.vapidPublicKey = data.vapid_public_key;
      await setMeta('vapid_public_key', data.vapid_public_key);
      autoEnsurePushSubscription(data.vapid_public_key);
    }
    if (data.server_time) await setMeta('last_gv_sync_at', data.server_time);
    state.lastSyncMs = Date.now();
    await setMeta('last_sync_ms', state.lastSyncMs);

    updateCounts();
    renderActiveTab();
    if (state.activeId && !$('chatView').classList.contains('hidden')) {
      const c = state.clients.find((x) => x.id === state.activeId);
      if (c) {
        state.activeMessages = await getMessagesForCustomer(state.activeId);
        renderWorkspaceHeader(c);
        renderTimeline(c);
        syncBilingualComposer(c);
      }
    }
  } catch (err) {
    console.warn('[gv sync]', err.message);
  } finally {
    state.syncing = false;
    updateStatusUi();
    updateAccountLabels();
  }
}

async function refreshActiveCustomerDetail(cid) {
  if (!state.online || !state.session || !cid) return;
  try {
    const out = await apiFetch(`/api/assistant/customers/${encodeURIComponent(cid)}`);
    const custObj = out?.customer || (out?.id ? out : null);
    const msgsArr = Array.isArray(out?.messages) ? out.messages : (Array.isArray(custObj?.messages) ? custObj.messages : null);
    if (custObj) {
      const idx = state.clients.findIndex((x) => x.id === cid);
      if (idx >= 0) {
        const { messages: _m, notes: _n, ...slim } = custObj;
        state.clients[idx] = { ...state.clients[idx], ...slim };
        await putOne('clients', state.clients[idx]);
      }
    }
    if (msgsArr) {
      await putMany('messages', msgsArr, false);
      if (state.activeId === cid) {
        state.activeMessages = msgsArr;
        const c = state.clients.find((x) => x.id === cid);
        if (c) {
          renderWorkspaceHeader(c);
          renderTimeline(c);
          syncBilingualComposer(c);
          const dm = latestDraftMetaOf(c);
          if (!$('draftInput').value.trim() && dm.text) $('draftInput').value = dm.text;
          if (!$('engDraftInput').value.trim() && dm.english) $('engDraftInput').value = dm.english;
        }
      }
    }
  } catch {}
}

// ── Web Push ─────────────────────────────────────────────────────────────────
async function enableWebPush() {
  if (!('serviceWorker' in navigator) || !('PushManager' in window)) {
    toast('Add to your iPhone Home Screen first to enable alerts.');
    return;
  }
  const perm = await Notification.requestPermission();
  if (perm !== 'granted') { toast('Notification permission denied.'); return; }
  let vapid = state.vapidPublicKey || (await getMeta('vapid_public_key', null));
  if (!vapid && state.online) {
    const k = await apiFetch('/api/assistant/vapid-public-key').catch(() => null);
    vapid = k?.publicKey;
  }
  if (!vapid) { toast('Push key not configured.'); return; }
  const reg = await navigator.serviceWorker.ready;
  let sub = await reg.pushManager.getSubscription();
  const expected = b64UrlToUint8Array(vapid);
  const matches = sub?.options?.applicationServerKey
    ? (() => {
        const cur = new Uint8Array(sub.options.applicationServerKey);
        return cur.length === expected.length && cur.every((v, i) => v === expected[i]);
      })()
    : false;
  if (!sub || !matches) {
    if (sub) await sub.unsubscribe().catch(() => {});
    sub = await reg.pushManager.subscribe({ userVisibleOnly: true, applicationServerKey: expected });
  }
  await apiFetch('/api/assistant/push/subscribe', {
    method: 'POST',
    body: JSON.stringify({
      subscription: sub.toJSON(),
      deviceLabel: /iPhone/i.test(navigator.userAgent) ? 'iPhone Home Screen' : 'Mobile GV',
    }),
  });
  $('enablePushBtn').textContent = 'Enabled';
  toast('Alerts enabled');
}

async function autoEnsurePushSubscription(vapidKey) {
  if (!vapidKey || !('serviceWorker' in navigator) || !('PushManager' in window)) return;
  if (typeof Notification === 'undefined' || Notification.permission !== 'granted') return;
  try {
    const reg = await navigator.serviceWorker.ready;
    let sub = await reg.pushManager.getSubscription();
    const expected = b64UrlToUint8Array(vapidKey);
    let matches = false;
    if (sub?.options?.applicationServerKey) {
      const actual = new Uint8Array(sub.options.applicationServerKey);
      matches = actual.length === expected.length && actual.every((v, i) => v === expected[i]);
    }
    if (!sub || !matches) {
      if (sub) await sub.unsubscribe().catch(() => {});
      sub = await reg.pushManager.subscribe({ userVisibleOnly: true, applicationServerKey: expected });
      await apiFetch('/api/assistant/push/subscribe', {
        method: 'POST',
        body: JSON.stringify({
          subscription: sub.toJSON(),
          deviceLabel: /iPhone/i.test(navigator.userAgent) ? 'iPhone Home Screen' : 'Mobile GV',
        }),
      });
    }
    $('enablePushBtn').textContent = 'Enabled';
  } catch {}
}

// ── Queue & Done Cards ───────────────────────────────────────────────────────
function filterList(items, query) {
  const q = query.trim().toLowerCase();
  if (!q) return items;
  return items.filter((c) =>
    [c.display_label, c.full_name, c.alias, c.phone_e164, c.phone_last4, c.target_city, c.summary_line, c.last_message_text, c.last_message_english]
      .some((v) => String(v || '').toLowerCase().includes(q)),
  );
}

function realTimeMs(c) {
  const t = new Date(c?.last_message_at || c?.last_sent_at || c?.created_at || 0).getTime();
  return Number.isFinite(t) ? t : 0;
}
function queueItemsForWindow() {
  const now = Date.now();
  const maxAgeMs = state.queueWindow === '24h' ? 24 * 3600_000
    : state.queueWindow === '48h' ? 48 * 3600_000
    : Infinity;
  return state.clients
    .filter((c) => {
      const st = statusOf(c);
      if (st !== 'needs_reply' && st !== 'draft_ready') return false;
      if (maxAgeMs === Infinity) return true;
      const ms = realTimeMs(c);
      return ms === 0 || (now - ms) <= maxAgeMs;
    })
    .sort((a, b) => {
      const aLow = funnelStageOf(a).low ? 1 : 0;
      const bLow = funnelStageOf(b).low ? 1 : 0;
      if (aLow !== bLow) return aLow - bLow;
      return realTimeMs(b) - realTimeMs(a);
    });
}
function criteriaStateOf(c) {
  const city = Boolean(String(c?.target_city || '').trim());
  const beds = Number(c?.target_beds) > 0;
  const budget = Number(c?.max_budget) > 0;
  const moveIn = Boolean(String(c?.move_in_date || c?.target_move_in_date || '').trim());
  const count = (city ? 1 : 0) + (beds ? 1 : 0) + (budget ? 1 : 0) + (moveIn ? 1 : 0);
  return { city, beds, budget, moveIn, count };
}

function isShortAckText(txt) {
  const clean = cleanDisplayText(txt || '').trim();
  if (!clean) return false;
  return /^(ok(ay)?|thanks?|thank you|thx|ty|got it|sounds good|alright|appreciate it|will do|gracias|perfecto|de acuerdo)[\s!.?]*$/i.test(clean);
}

function funnelStageOf(c) {
  const txt = cleanDisplayText(c?.last_message_english || c?.last_message_text || '');
  const st = statusOf(c);
  if (isShortAckText(txt) && st !== 'done') {
    return { key: 'thanks', label: 'Thanks', low: true };
  }
  if (st === 'done' && (c?.last_sent_status === 'sent' || c?.last_sent_status === 'copied' || c?.last_direction === 'staff')) {
    return { key: 'replied', label: 'Replied', low: false };
  }
  if (/tiktok|tik tok|facebook|fb\b|instagram|ig\b|saw your video|saw your post|reel|social/i.test(txt)) {
    return { key: 'tiktok', label: 'TikTok', low: false };
  }
  if (/app fee|application fee|paid|payment|cash app|zelle|venmo|paypal|apple pay|chime|applied|\$50|50\s*fee|holding deposit/i.test(txt)) {
    return { key: 'fee', label: 'App / $50', low: false };
  }
  if (/verify|verifying|availability|still available|is it available/i.test(txt) && c?.last_direction === 'staff') {
    return { key: 'verifying', label: 'Verifying', low: false };
  }
  if (/batch|list|homes for you|here are/i.test(txt) && c?.last_direction === 'staff') {
    return { key: 'list_sent', label: 'List Sent', low: false };
  }
  if (criteriaStateOf(c).count === 4) {
    return { key: 'ready', label: 'Ready 4/4', low: false };
  }
  if (isShortAckText(txt)) {
    return { key: 'thanks', label: 'Thanks', low: true };
  }
  return { key: 'info', label: 'Needs Info', low: false };
}

function renderCriteriaStrip(c) {
  const el = $('criteriaStrip');
  if (!el) return;
  const st = criteriaStateOf(c);
  const pill = (ok, label, val) =>
    `<span class="crit-pill ${ok ? 'ok' : ''}">${ok ? '✓ ' : ''}${esc(val || label)}</span>`;
  const moveInVal = String(c?.move_in_date || c?.target_move_in_date || '').trim();
  const html = [
    pill(st.city, 'City', c?.target_city),
    pill(st.beds, 'Beds', c?.target_beds ? (c.target_beds + ' bd') : ''),
    pill(st.budget, 'Budget', c?.max_budget ? ('$' + Number(c.max_budget).toLocaleString()) : ''),
    pill(st.moveIn, 'Move-in', moveInVal ? moveInVal.slice(0, 12) : ''),
    `<span class="crit-score tnum ${st.count === 4 ? 'ready' : ''}">${st.count}/4 ${st.count === 4 ? 'Ready' : 'Info'}</span>`,
    `<button class="crit-match-btn" id="openMatchSheetBtn" type="button">Match Homes</button>`,
  ].join('');
  el.innerHTML = html;
}

function cardHtml(c, showQuickDone = false) {
  const st = statusOf(c);
  const stage = funnelStageOf(c);
  const stLabel = stage.low ? 'Low' : (st === 'draft_ready' ? 'Reply ready' : st === 'needs_reply' ? 'Needs reply' : 'Done');
  const stClass = stage.low ? 'low' : st;
  const time = relTime(c.last_message_at || c.last_activity_at || c.updated_at);
  const rawPrev = c.last_message_english || c.last_message_text || '';
  const preview = rawPrev ? cleanDisplayText(rawPrev) : 'No messages yet, tap to start';
  const langCode = c.preferred_language && c.preferred_language !== 'en' ? String(c.preferred_language).toUpperCase() : '';
  const langChip = langCode ? `<span class="lang-chip">${esc(langCode)}</span>` : '';
  const summary = c.summary_line ? `<div class="card-summary">${esc(c.summary_line)}</div>` : '';
  const stageChip = `<span class="stage-badge ${esc(stage.key)} ${stage.low ? 'low' : ''}">${esc(stage.label)}</span>`;
  const aiMeta = c.ai_chat_count > 0 ? `<span class="status-chip ai">AI · ${c.ai_chat_count}</span>` : '';
  const copiedMeta = c.last_sent_at
    ? `<span class="meta-note">${c.last_sent_status === 'sent' ? 'Replied' : 'Copied'} ${esc(relTime(c.last_sent_at))}</span>`
    : '';
  const openBtn = `<button class="queue-card${stage.low ? ' is-low' : ''}" type="button" data-open-id="${esc(c.id)}">
    <span class="avatar ${langCode ? 'lang' : stClass}">${esc(initialsOf(c))}</span>
    <span class="card-main">
      <span class="card-top">
        <span class="card-name">${esc(labelOf(c))}${langChip}</span>
        <span class="card-time tnum">${esc(time)}</span>
      </span>
      ${summary}
      <span class="card-preview">${esc(preview)}</span>
      <span class="card-footer">
        <span class="status-chip ${stClass}">${stLabel}</span>
        ${stageChip}
        ${aiMeta}
        ${copiedMeta}
      </span>
    </span>
  </button>`;
  if (!showQuickDone) return openBtn;
  return `<div class="card-row-wrap">${openBtn}<button class="quick-done-btn" type="button" data-quick-done-id="${esc(c.id)}" aria-label="Mark replied" title="Mark replied">✓</button></div>`;
}

function renderQueue() {
  const allUnreplied = state.clients.filter((c) => {
    const st = statusOf(c);
    return st === 'needs_reply' || st === 'draft_ready';
  });
  const inWindow = queueItemsForWindow();
  const items = filterList(inWindow, state.queueQuery);
  document.querySelectorAll('.window-chip').forEach((b) => b.classList.toggle('active', b.dataset.window === state.queueWindow));
  const hiddenCount = Math.max(0, allUnreplied.length - inWindow.length);
  $('queueWindowNote').textContent = hiddenCount > 0 ? (hiddenCount + ' older hidden') : 'Latest first';
  const list = $('queueList');
  if (!items.length) {
    list.innerHTML = `<div class="empty-state">
      <p class="empty-title">${state.queueQuery ? 'No matches' : 'All caught up'}</p>
      <p class="empty-sub">${state.queueQuery ? 'Try a different name, city, or phone number.' : (hiddenCount > 0 ? ('No unanswered texts in the last ' + state.queueWindow + '. Tap All to see ' + hiddenCount + ' older.') : 'No waiting Google Voice inquiries right now.')}</p>
      ${state.queueQuery ? '' : '<button class="btn primary sm" type="button" id="emptyPasteBtn">+ Paste Inquiry</button>'}
    </div>`;
    $('queueMoreWrap').classList.add('hidden');
    return;
  }
  list.innerHTML = items.slice(0, state.queueLimit).map((c) => cardHtml(c, true)).join('');
  $('queueMoreWrap').classList.toggle('hidden', items.length <= state.queueLimit);
}

function renderDone() {
  const all = state.clients.filter((c) => statusOf(c) === 'done');
  const items = filterList(all, state.doneQuery);
  const list = $('doneList');
  if (!items.length) {
    list.innerHTML = `<div class="empty-state">
      <p class="empty-title">${state.doneQuery ? 'No matches' : 'Nothing handled yet'}</p>
      <p class="empty-sub">Inquiries marked Done live here with their full message and AI history.</p>
    </div>`;
    $('doneMoreWrap').classList.add('hidden');
    return;
  }
  items.sort((a, b) => realTimeMs(b) - realTimeMs(a));
  list.innerHTML = items.slice(0, state.doneLimit).map((c) => cardHtml(c, false)).join('');
  $('doneMoreWrap').classList.toggle('hidden', items.length <= state.doneLimit);
}

function renderReminderControls() {
  const s = state.reminders;
  if (!s) return;
  $('remEnabled').checked = s.enabled !== false;
  $('remNudgeMin').value = String(s.nudge_after_minutes || 30);
  $('remQuietEnabled').checked = s.quiet_hours_enabled !== false;
  $('remQuietStart').value = String(s.quiet_start_hour ?? 22);
  $('remQuietEnd').value = String(s.quiet_end_hour ?? 8);
  $('remNotifyDrafts').checked = s.notify_drafts !== false;
  $('remNotifyUnreplied').checked = s.notify_unreplied !== false;
  $('remNotifyBatches').checked = s.notify_batches !== false;
  $('remStatusNote').textContent = s.enabled === false ? 'Paused' : (s.last_sent_at ? 'Last ' + relTime(s.last_sent_at) : 'Active');
}

function renderRules() {
  const el = $('rulesList');
  el.innerHTML = state.rules.length
    ? state.rules.map((r) => `
      <div class="list-item">
        <span>${esc(r.rule_text)}</span>
        <button class="btn sm danger" type="button" data-del-rule="${esc(r.id)}">Remove</button>
      </div>
    `).join('')
    : '<p class="helper-text">No custom rules saved yet.</p>';

  const bEl = $('batchesList');
  const ready = state.curations.filter((c) => c.share_url || c.status === 'scraping' || c.status === 'pending_strategy').slice(0, 10);
  bEl.innerHTML = ready.length
    ? ready.map((b) => {
        const label = [b.target_city, b.target_state].filter(Boolean).join(', ') || 'Property Batch';
        const cnt = b.verified_available_count ? `${b.verified_available_count} homes · ${b.status}` : b.status;
        const useBtn = (b.share_url && b.customer_id)
          ? `<button class="btn xs primary" type="button" data-use-batch-id="${esc(b.id)}" data-use-cust-id="${esc(b.customer_id)}">Reply</button>`
          : '';
        const copyBtn = b.share_url
          ? `<button class="btn sm" type="button" data-copy-batch="${esc(b.share_url)}">Copy</button>`
          : '';
        const openBtn = b.share_url
          ? `<a class="btn sm" href="${esc(b.share_url)}" target="_blank" rel="noopener">Open</a>`
          : '';
        return `<div class="list-item">
          <div>
            <div style="font-weight:600">${esc(label)}</div>
            <div class="helper-text" style="margin-top:2px">${esc(cnt)}</div>
          </div>
          <div style="display:flex;gap:6px;flex-shrink:0">${useBtn}${copyBtn}${openBtn}</div>
        </div>`;
      }).join('')
    : '<p class="helper-text">No curated property batches ready yet.</p>';

  renderTakeoutReport();
  renderReminderControls();
  renderPoolsCard();
  updateAccountLabels();
  if (!state.takeoutLoaded && state.online && state.session) {
    state.takeoutLoaded = true;
    apiFetch('/api/assistant/takeout/latest').then((out) => {
      if (out?.report) { state.takeoutReport = out.report; renderTakeoutReport(); }
    }).catch(() => {});
  }
  if (!state.poolsLoaded && state.online && state.session) {
    state.poolsLoaded = true;
    loadPoolsOverview().catch(() => {});
  }
}

function renderPoolsCard() {
  const ov = state.poolsOverview;
  const st = ov?.settings || state.reminders;
  if (st && $('autoScrapeEnabled')) {
    $('autoScrapeEnabled').checked = st.auto_scrape_enabled !== false;
    $('autoScrapeCooldown').value = String(st.auto_scrape_cooldown_hours || 24);
    $('autoScrapeTarget').value = String(st.auto_scrape_target_count || 10);
    $('autoScrapeStatus').textContent = st.auto_scrape_enabled === false ? 'Paused' : 'Active';
  }
  if ($('watermarkGuardEnabled')) {
    $('watermarkGuardEnabled').checked = st?.watermark_guard_enabled !== false;
  }
  if ($('watermarkGuardStats') && ov?.watermark) {
    const wm = ov.watermark;
    $('watermarkGuardStats').textContent = `Blocklist: ${wm.blocked_brands ?? 0} brands · ${wm.clean_homes ?? 0} clean · ${wm.blocked_homes ?? 0} blocked`;
  }
  if ($('apifyPoolSummary')) {
    if (!ov) {
      $('apifyPoolSummary').textContent = state.online ? 'Tap Probe or + Keys to load' : 'Offline';
    } else {
      const a = ov.apify || {};
      $('apifyPoolSummary').textContent = `${a.active_count || 0}/${a.total_count || 0} active · $${Number(a.remaining_usd_approx || 0).toFixed(2)} left`;
    }
  }
  if ($('geminiPoolSummary')) {
    if (!ov) {
      $('geminiPoolSummary').textContent = state.online ? 'Tap Probe or + Keys to load' : 'Offline';
    } else {
      const g = ov.gemini || {};
      const gKeys = Array.isArray(g.keys) ? g.keys : [];
      const usableG = g.usable_count ?? g.usable_keys ?? g.active_count ?? 0;
      const totalG = g.configured_key_count ?? g.total_keys ?? gKeys.length;
      const reqs = gKeys.reduce((acc, k) => acc + Number(k.daily_requests || 0), 0);
      $('geminiPoolSummary').textContent = `${usableG}/${totalG} active · ${reqs} today`;
    }
  }
  const kList = $('poolsKeyList');
  if (!kList) return;
  if (!ov) { kList.innerHTML = ''; return; }
  const rows = [];
  for (const k of (ov.apify?.keys || [])) {
    const ok = k.status === 'active' || k.status === 'warning_80pct';
    const rem = k.remaining_usd != null ? `$${Number(k.remaining_usd).toFixed(2)}` : (k.status || 'unknown');
    rows.push(`<div class="pool-key-row">
      <div>
        <div><strong>Apify</strong> · ${esc(k.label || k.token_suffix || 'Key')}</div>
        <div class="helper-text tnum">${esc(k.token_suffix || '')} · ${esc(rem)} <span class="pool-badge ${ok ? 'ok' : 'warn'}">${esc(k.status || '')}</span></div>
      </div>
      <div class="pool-actions">
        <button class="btn xs" type="button" data-pool-toggle="apify" data-key-id="${esc(k.id || '')}" data-key-fp="${esc(k.key_fingerprint || '')}" data-next-enabled="${k.enabled ? '0' : '1'}">${k.enabled ? 'Off' : 'On'}</button>
        <button class="btn xs danger" type="button" data-pool-del="apify" data-key-id="${esc(k.id || '')}" data-key-fp="${esc(k.key_fingerprint || '')}">Del</button>
      </div>
    </div>`);
  }
  for (const k of (ov.gemini?.keys || [])) {
    const ok = Boolean(k.usable_now) || k.status === 'healthy' || k.status === 'active' || k.status === 'warning_80pct';
    const capTxt = `${Number(k.daily_requests || 0)}/${Number(k.daily_soft_cap || 900)}`;
    rows.push(`<div class="pool-key-row">
      <div>
        <div><strong>Gemini</strong> · ${esc(k.key_label || k.label || k.token_suffix || 'Key')}</div>
        <div class="helper-text tnum">${esc(k.token_suffix || '')} · ${esc(capTxt)} <span class="pool-badge ${ok ? 'ok' : 'warn'}">${esc(k.status || '')}</span></div>
      </div>
      <div class="pool-actions">
        ${k.id ? `<button class="btn xs" type="button" data-pool-toggle="gemini" data-key-id="${esc(k.id)}" data-key-fp="${esc(k.key_fingerprint || '')}" data-next-enabled="${k.enabled ? '0' : '1'}">${k.enabled ? 'Off' : 'On'}</button>
        <button class="btn xs danger" type="button" data-pool-del="gemini" data-key-id="${esc(k.id)}" data-key-fp="${esc(k.key_fingerprint || '')}">Del</button>` : ''}
      </div>
    </div>`);
  }
  kList.innerHTML = rows.join('');
}

async function loadPoolsOverview() {
  if (!state.online || !state.session) return;
  const ov = await apiFetch('/api/assistant/pools');
  if (ov?.ok) {
    state.poolsOverview = ov;
    if (ov.settings) { state.reminders = ov.settings; await setMeta('reminder_settings', ov.settings); }
    renderPoolsCard();
  }
}

function renderMatchShareBox(curation) {
  state.activeMatchCuration = curation || null;
  const card = $('matchShareCard');
  if (!card) return;
  if (!curation || (!curation.share_url && curation.status !== 'scraping' && curation.status !== 'pending_strategy')) {
    card.classList.add('hidden');
    return;
  }
  card.classList.remove('hidden');
  $('matchShareStatus').textContent = curation.share_url ? 'Share Ready' : (curation.status || 'Queued');
  const lines = [];
  if (curation.verified_available_count) lines.push(`<strong>${esc(curation.verified_available_count)} verified homes</strong> in ${esc(curation.target_city || 'area')}`);
  if (curation.share_url) lines.push(`Link: ${esc(curation.share_url)}`);
  if (!curation.share_url && curation.status === 'scraping') lines.push('Background Zillow scrape in progress (auto-notifies when ready).');
  if (!curation.share_url && curation.status === 'pending_strategy') lines.push('Queued for background Zillow worker.');
  if (curation.last_error) lines.push(`Note: ${esc(curation.last_error)}`);
  $('matchShareDetails').innerHTML = lines.join('<br>');
  $('matchUseReplyBtn').disabled = !curation.share_url;
  $('matchCopyUrlBtn').disabled = !curation.share_url;
  $('matchOpenUrlBtn').href = curation.share_url || '#';
  $('matchOpenUrlBtn').classList.toggle('hidden', !curation.share_url);
}

async function openMatchSheet(c) {
  if (!c) return;
  $('matchTitle').textContent = `Match Homes · ${labelOf(c)}`;
  const st = criteriaStateOf(c);
  const moveStr = c.move_in_date || c.target_move_in_date || 'Missing';
  $('matchCriteriaBox').innerHTML = [
    `City: <strong>${esc(c.target_city || 'Missing')}</strong> · Beds: <strong>${esc(c.target_beds || 'Missing')}</strong>`,
    `Budget: <strong>${c.max_budget ? '$' + Number(c.max_budget).toLocaleString() : 'Missing'}</strong> · Move-in: <strong>${esc(moveStr)}</strong>`,
    st.count < 4 ? '<span style="color:var(--new)">Add all 4 details first in Details above.</span>' : 'Checking existing catalog...',
  ].join('<br>');
  const existing = state.curations.find((x) => x.customer_id === c.id && (x.share_url || x.status === 'scraping' || x.status === 'pending_strategy')) || null;
  renderMatchShareBox(existing);
  $('matchCatalogBtn').disabled = st.count < 4;
  $('matchScrapeBtn').disabled = st.count < 4;
  $('matchSheet').classList.remove('hidden');

  if (st.count === 4 && state.online) {
    try {
      const maxB = Number(c.max_budget || 1500);
      const minB = Math.max(600, Math.round((maxB * 0.7) / 50) * 50);
      const prev = await apiFetch('/api/assistant/curation-action', {
        method: 'POST',
        body: JSON.stringify({
          action: 'preview_strategy',
          city: c.target_city,
          min_beds: c.target_beds,
          scrape_min_rent: minB,
          scrape_max_rent: maxB,
          publish_min_rent: minB,
          publish_max_rent: maxB,
          include_adjacent: true,
        }),
      });
      if (prev?.ok) {
        $('matchCriteriaBox').innerHTML = [
          `City: <strong>${esc(c.target_city)}</strong> · Beds: <strong>${esc(c.target_beds)}+</strong> · Max: <strong>$${maxB.toLocaleString()}</strong>`,
          `Catalog matches right now: <strong>${esc(prev.available_count ?? 0)} homes</strong> (${esc(prev.fresh_available_count ?? 0)} fresh) — $0 Apify`,
        ].join('<br>');
      }
    } catch (_) {}
  }
}

async function applyCurationToComposer(curationId, customerId) {
  if (!curationId || !state.online) { toast('Connect to load draft'); return; }
  const out = await apiFetch(`/api/assistant/curations/${encodeURIComponent(curationId)}/draft-reply`, {
    method: 'POST',
    body: JSON.stringify({ customer_id: customerId || state.activeId || null }),
  });
  if (!out?.ok || !out?.draftText) throw new Error(out?.error || 'Could not build draft');
  const targetCid = out.customerId || customerId || state.activeId;
  if (targetCid && targetCid !== state.activeId) {
    await openWorkspace(targetCid);
  }
  const c = state.clients.find((x) => x.id === (targetCid || state.activeId));
  $('draftInput').value = out.draftText;
  if (out.englishText) $('engDraftInput').value = out.englishText;
  if (c) {
    c.latest_draft_text = out.draftText;
    if (out.englishText) c.latest_draft_english = out.englishText;
    await putOne('clients', c);
    syncBilingualComposer(c);
  }
  state.wsMode = 'reply';
  $('replyModePane').classList.remove('hidden');
  $('aiModePane').classList.add('hidden');
  document.querySelectorAll('.mode-btn').forEach((b) => b.classList.toggle('active', b.dataset.mode === 'reply'));
  $('matchSheet').classList.add('hidden');
  toast('Property link loaded in Reply — tap Copy');
}

function renderTakeoutReport() {
  const wrap = $('takeoutResults');
  const rep = state.takeoutReport;
  if (!wrap) return;
  if (!rep || !rep.stats || !rep.stats.totalThreads) {
    wrap.classList.add('hidden');
    return;
  }
  const st = rep.stats;
  const ai = rep.ai_analysis || {};
  $('takeoutBadge').textContent = (st.totalThreads || 0) + ' chats';
  const topTopics = Object.entries(st.topicCounts || {})
    .filter(([k]) => k !== 'thanks_ack')
    .sort((a, b) => b[1] - a[1])
    .slice(0, 6)
    .map(([k, v]) => esc(k.replace('_', ' ')) + ' (' + v + ')')
    .join(' · ');
  const rulesHtml = Array.isArray(ai.proposedRules) && ai.proposedRules.length
    ? '<div class="takeout-block"><div class="takeout-subhead">Suggested AI Rules</div>' +
      ai.proposedRules.map((r) =>
        '<div class="list-item"><span style="font-size:13px">' + esc(r) + '</span>' +
        '<button class="btn xs" type="button" data-add-takeout-rule="' + esc(r) + '">Add</button></div>'
      ).join('') + '</div>'
    : '';
  const voiceHtml = ai.voiceProfile
    ? '<div class="takeout-block"><div class="takeout-subhead">Your Writing Style</div><div>' + esc(ai.voiceProfile) + '</div></div>'
    : '';
  const topicsHtml = topTopics
    ? '<div class="takeout-block"><div class="takeout-subhead">Top Client Topics</div><div>' + topTopics + '</div></div>'
    : '';
  wrap.innerHTML =
    '<div class="takeout-stats-grid">' +
      '<div class="takeout-stat"><div class="takeout-num tnum">' + esc(st.totalThreads) + '</div><div class="takeout-lbl">Chats</div></div>' +
      '<div class="takeout-stat"><div class="takeout-num tnum">' + esc(st.replyRatePct || 0) + '%</div><div class="takeout-lbl">Replied</div></div>' +
      '<div class="takeout-stat"><div class="takeout-num tnum">' + esc(st.spanishThreads || 0) + '</div><div class="takeout-lbl">Spanish</div></div>' +
    '</div>' +
    '<div class="helper-text" style="margin:0">' + esc(st.earliestDate || '?') + ' → ' + esc(st.latestDate || '?') +
      (st.medianReplyMinutes != null ? ' · Median reply ' + esc(st.medianReplyMinutes) + 'm' : '') +
      (st.medianOwnerWords != null ? ' · ~' + esc(st.medianOwnerWords) + ' words/reply' : '') +
    '</div>' +
    voiceHtml + topicsHtml + rulesHtml;
  wrap.classList.remove('hidden');
}

function updateAccountLabels() {
  $('accountEmailLabel').textContent = state.session?.user?.email || 'Stays signed in automatically';
  $('pinStateLabel').textContent = state.pinHash ? 'On' : 'Off';
  $('pinToggleBtn').textContent = state.pinHash ? 'Remove' : 'Set PIN';
  $('lockBtn').hidden = !state.pinHash;
  $('lastSyncLabel').textContent = state.lastSyncMs ? `Synced ${relTime(new Date(state.lastSyncMs).toISOString())} ago` : 'Syncs on open or pull';
}

function renderActiveTab() {
  $('tabQueue').classList.toggle('hidden', state.tab !== 'queue');
  $('tabDone').classList.toggle('hidden', state.tab !== 'done');
  $('tabRules').classList.toggle('hidden', state.tab !== 'rules');
  document.querySelectorAll('.tab-btn').forEach((b) => b.classList.toggle('active', b.dataset.tab === state.tab));
  if (state.tab === 'queue') renderQueue();
  else if (state.tab === 'done') renderDone();
  else renderRules();
}

// ── Dedicated Customer Chat Workspace ────────────────────────────────────────
function renderWorkspaceHeader(c) {
  const isDone = statusOf(c) === 'done';
  $('wsAvatar').textContent = initialsOf(c);
  const wsLangObj = clientLangOf(c);
  $('wsAvatar').className = `avatar sm ${wsLangObj ? 'lang' : statusOf(c)}`;
  $('wsName').textContent = labelOf(c);
  const wsLang = clientLangOf(c);
  const wsBaseSub = c.phone_e164 || (c.phone_last4 ? `Ends in ${c.phone_last4} · Google Voice` : 'Google Voice');
  $('wsSub').textContent = wsLang ? `${wsBaseSub} · ${wsLang.label}` : wsBaseSub;
  $('wsDoneBtn').textContent = isDone ? 'Reopen' : 'Done';
  $('wsSummaryLine').textContent = c.summary_line || 'Tap to add or edit client details';
  $('profileChevron').textContent = state.profileOpen ? 'Hide ▴' : 'Details ▾';
  $('profileEditor').classList.toggle('hidden', !state.profileOpen);

  const phone = c.phone_e164 || '';
  $('wsCallBtn').href = phone ? `tel:${encodeURIComponent(phone)}` : '#';
  $('wsCallBtn').classList.toggle('hidden', !phone);
  $('wsCopyNumBtn').disabled = !phone && !c.phone_last4;

  // Populate editable fields when editor opens
  $('edName').value = c.full_name || '';
  $('edCity').value = c.target_city || '';
  $('edBeds').value = c.target_beds ?? '';
  $('edBudget').value = c.max_budget ?? '';
  $('edMoveIn').value = c.move_in_date || c.target_move_in_date || '';
  $('edPets').value = c.pet_details || (c.has_pets ? 'Yes' : '');
  $('edNotes').value = c.additional_notes || '';
  renderCriteriaStrip(c);
}

function renderTimeline(c) {
  const tl = $('wsTimeline');
  const all = state.activeMessages
    .filter((m) => m.status !== 'draft')
    .sort((a, b) => msgRealTimeMs(a) - msgRealTimeMs(b));
  const visible = all.filter((m) => {
    const isAi = m.sender === 'operator_ai' || m.status === 'ai_reply';
    if (state.wsFilter === 'messages') return !isAi;
    if (state.wsFilter === 'ai') return isAi;
    return true;
  });
  if (!visible.length) {
    const sub = state.wsFilter === 'ai'
      ? 'Ask your AI anything about this client below. Every prompt and answer saves right here.'
      : 'No messages logged yet. Paste a message, save a note, or draft a friendly opener right away.';
    tl.innerHTML = `<div class="quickstart-card"><p class="quickstart-title">${state.wsFilter === 'ai' ? 'Start talking to your AI' : 'Ready to get started'}</p><p class="quickstart-sub">${sub}</p><div class="qs-grid"><button class="btn sm" type="button" data-qs="paste">Paste Message</button><button class="btn sm" type="button" data-qs="opener">Draft Opener</button><button class="btn sm" type="button" data-qs="move_in">Ask Move-In</button><button class="btn sm" type="button" data-qs="summarize">Summarize</button></div></div>`;
    return;
  }
  tl.innerHTML = visible.map((m) => {
    const t = relTime(m.metadata?.received_at || m.created_at);
    if (m.sender === 'customer') {
      const orig = cleanDisplayText(m.message_text || '');
      const enTr = m.metadata?.english_translation ? cleanDisplayText(m.metadata.english_translation) : '';
      const lLbl = m.metadata?.language_label || 'Original';
      if (enTr && m.metadata?.detected_language && m.metadata.detected_language !== 'en') {
        return `<div class="msg-wrap customer"><div class="msg-role">${esc(labelOf(c))} · ${esc(lLbl)} · ${esc(t)}</div><div class="msg-bubble"><div class="msg-text">${esc(enTr)}</div><div class="msg-sub-orig">${esc(lLbl)}: ${esc(orig)}</div></div></div>`;
      }
      return `<div class="msg-wrap customer"><div class="msg-role">${esc(labelOf(c))} · ${esc(t)}</div><div class="msg-bubble"><div class="msg-text">${esc(orig)}</div></div></div>`;
    }
    if (m.sender === 'staff' || m.status === 'copied' || m.status === 'sent') {
      const lLbl = m.metadata?.language_label || '';
      const isBilingual = Boolean(m.metadata?.english_text && lLbl);
      const lbl = m.status === 'copied'
        ? (isBilingual ? `Copied ${esc(lLbl)} ✓` : 'Copied ✓')
        : 'Sent';
      const subHtml = m.metadata?.english_text
        ? `<div class="msg-sub-orig">English: ${esc(m.metadata.english_text)}</div>`
        : '';
      return `<div class="msg-wrap staff"><div class="msg-role">${lbl} · ${esc(t)}</div><div class="msg-bubble"><div class="msg-text">${esc(m.message_text || '')}</div>${subHtml}</div></div>`;
    }
    if (m.sender === 'operator_ai') {
      return `<div class="msg-wrap ai operator_ai"><div class="msg-role">You → AI · ${esc(t)}</div><div class="msg-bubble"><div class="msg-text">${esc(m.message_text || '')}</div></div></div>`;
    }
    return `<div class="msg-wrap ai"><div class="msg-role">AI Assistant · ${esc(t)}</div><div class="msg-bubble"><div class="msg-text">${esc(m.message_text || '')}</div></div></div>`;
  }).join('');
  tl.scrollTop = tl.scrollHeight;
}

function setComposerMode(mode) {
  state.wsMode = mode;
  document.querySelectorAll('.mode-btn').forEach((b) => b.classList.toggle('active', b.dataset.mode === mode));
  $('replyModePane').classList.toggle('hidden', mode !== 'reply');
  $('aiModePane').classList.toggle('hidden', mode !== 'ai');
}

async function openWorkspace(cid) {
  const c = state.clients.find((x) => x.id === cid);
  if (!c) return;
  state.activeId = cid;
  state.wsFilter = 'all';
  state.profileOpen = false;
  state.targetExpanded = false;
  document.querySelectorAll('.filter-chip').forEach((b) => b.classList.toggle('active', b.dataset.filter === 'all'));
  setComposerMode('reply');
  $('copyReplyBtn').textContent = 'Copy';
  $('copyReplyBtn').className = 'btn primary lg primary-flex';

  state.activeMessages = await getMessagesForCustomer(cid);
  const dm = latestDraftMetaOf(c);
  $('draftInput').value = dm.text || c.latest_draft_text || '';
  $('engDraftInput').value = dm.english || c.latest_draft_english || '';
  syncBilingualComposer(c);
  renderWorkspaceHeader(c);
  renderTimeline(c);
  $('chatView').classList.remove('hidden');

  // Quietly refresh full timeline in background so AI & history are always up to date
  refreshActiveCustomerDetail(cid);
}

function closeWorkspace() {
  state.activeId = null;
  $('chatView').classList.add('hidden');
}

async function toggleDoneActive() {
  const c = state.clients.find((x) => x.id === state.activeId);
  if (!c) return;
  const doneNow = statusOf(c) === 'done';
  c.triage_status = doneNow ? (c.latest_draft_text ? 'draft_ready' : 'needs_reply') : 'done';
  c.needs_reply = !doneNow;
  c.last_message_status = doneNow ? 'received' : 'dismissed';
  await putOne('clients', c);
  updateCounts();
  renderActiveTab();
  closeWorkspace();
  toast(doneNow ? 'Moved back to Queue' : 'Marked done');

  if (!state.online) {
    const it = await enqueueOutbox(doneNow ? 'reopen' : 'dismiss', { customerId: c.id });
    state.outbox.push(it);
    updateStatusUi();
    return;
  }
  apiFetch(`/api/assistant/customers/${encodeURIComponent(c.id)}/${doneNow ? 'reopen' : 'dismiss'}`, { method: 'POST', body: '{}' })
    .catch(async () => {
      const it = await enqueueOutbox(doneNow ? 'reopen' : 'dismiss', { customerId: c.id });
      state.outbox.push(it);
      updateStatusUi();
    });
}

async function sendAiChat({ prompt = '', preset = '' } = {}) {
  const c = state.clients.find((x) => x.id === state.activeId);
  if (!c) return;
  if (!state.online) { toast('Connect to talk to your AI'); return; }
  const btn = $('aiSendBtn');
  btn.disabled = true;
  btn.textContent = '...';
  try {
    const saveRule = $('aiSaveRule').checked;
    const out = await apiFetch(`/api/assistant/customers/${encodeURIComponent(c.id)}/ai-chat`, {
      method: 'POST',
      body: JSON.stringify({
        prompt,
        preset,
        currentDraft: $('draftInput').value.trim(),
        saveRule,
      }),
    });
    if (out.promptMessage) { state.activeMessages.push(out.promptMessage); await putOne('messages', out.promptMessage); }
    if (out.aiMessage) { state.activeMessages.push(out.aiMessage); await putOne('messages', out.aiMessage); }
    if (out.updatedDraft) {
      $('draftInput').value = out.updatedDraft;
      c.latest_draft_text = out.updatedDraft;
      if (out.englishDraft) {
        $('engDraftInput').value = out.englishDraft;
        c.latest_draft_english = out.englishDraft;
      }
      if (out.targetLanguage && out.targetLanguage !== 'en') {
        c.preferred_language = out.targetLanguage;
        c.preferred_language_label = out.languageLabel || 'Spanish';
      }
      if (c.needs_reply) c.triage_status = 'draft_ready';
      await putOne('clients', c);
      syncBilingualComposer(c);
      renderWorkspaceHeader(c);
      renderActiveTab();
    }
    if (out.savedRule) {
      state.rules.unshift(out.savedRule);
      await putOne('rules', out.savedRule);
      $('aiSaveRule').checked = false;
      toast('Saved AI reply & rule');
    } else if (out.updatedDraft) {
      toast('Draft updated. Tap Reply to copy.');
    }
    c.ai_chat_count = (c.ai_chat_count || 0) + 2;
    await putOne('clients', c);
    $('aiPromptInput').value = '';
    renderTimeline(c);
  } catch (err) {
    toast(err.message || 'AI chat failed');
  } finally {
    btn.disabled = false;
    btn.textContent = 'Send';
  }
}

async function generateDraftActive() {
  const c = state.clients.find((x) => x.id === state.activeId);
  if (!c) return;
  if (!state.online) { toast('Connect to draft a reply'); return; }
  const lastCustomer = [...state.activeMessages].reverse().find((m) => m.sender === 'customer');
  const incoming = cleanDisplayText(lastCustomer?.message_text || c.last_message_text || '');
  if (!incoming) {
    setComposerMode('ai');
    return sendAiChat({ preset: 'opener' });
  }
  const btn = $('draftReplyBtn');
  btn.disabled = true;
  btn.textContent = '...';
  try {
    const out = await apiFetch('/api/assistant/generate-reply', {
      method: 'POST',
      body: JSON.stringify({ customerId: c.id, incomingMessage: incoming }),
    });
    if (out.draftText) {
      $('draftInput').value = out.draftText;
      c.latest_draft_text = out.draftText;
      if (out.englishText && out.targetLanguage && out.targetLanguage !== 'en') {
        $('engDraftInput').value = out.englishText;
        c.latest_draft_english = out.englishText;
        c.preferred_language = out.targetLanguage;
        c.preferred_language_label = out.languageLabel || 'Spanish';
      }
      if (c.needs_reply) c.triage_status = 'draft_ready';
      await putOne('clients', c);
      syncBilingualComposer(c);
      renderWorkspaceHeader(c);
      renderActiveTab();
      toast(out.targetLanguage && out.targetLanguage !== 'en' ? ('English + ' + (out.languageLabel || 'Spanish') + ' ready') : 'Draft ready');
    }
  } catch (err) {
    toast(err.message || 'Could not draft');
  } finally {
    btn.disabled = false;
    btn.textContent = 'Draft';
  }
}

function openPasteSheet(targetId = null) {
  state.pasteTargetId = targetId;
  $('pasteTitle').textContent = targetId ? 'Add Message' : 'Quick Paste';
  $('pasteCallerWrap').classList.toggle('hidden', Boolean(targetId));
  $('pasteText').value = '';
  $('pasteCaller').value = '';
  $('pasteSheet').classList.remove('hidden');
}

// ── PIN ──────────────────────────────────────────────────────────────────────
function renderPinDots() {
  document.querySelectorAll('#pinDots .pin-dot').forEach((d, i) => d.classList.toggle('filled', i < state.pinBuf.length));
}
function openPinModal(mode) {
  state.pinMode = mode;
  state.pinBuf = '';
  $('pinTitle').textContent = mode === 'set' ? 'Set 4-Digit PIN' : 'Enter PIN';
  $('pinSub').textContent = mode === 'set' ? 'Locks this device view' : 'Unlock Choice GV';
  renderPinDots();
  $('pinModal').classList.remove('hidden');
}

// ── Events ───────────────────────────────────────────────────────────────────
function bindEvents() {
  document.querySelectorAll('.tab-btn').forEach((b) => b.addEventListener('click', () => { state.tab = b.dataset.tab; renderActiveTab(); }));
  $('refreshBtn').addEventListener('click', () => runSync(false));
  $('lockBtn').addEventListener('click', () => openPinModal('unlock'));
  $('quickPasteOpenBtn').addEventListener('click', () => openPasteSheet(null));

  $('queueSearch').addEventListener('input', (e) => { state.queueQuery = e.target.value; state.queueLimit = RENDER_PAGE; renderQueue(); });
  $('doneSearch').addEventListener('input', (e) => { state.doneQuery = e.target.value; state.doneLimit = RENDER_PAGE; renderDone(); });
  $('queueMoreBtn').addEventListener('click', () => { state.queueLimit += RENDER_PAGE; renderQueue(); });
  $('doneMoreBtn').addEventListener('click', () => { state.doneLimit += RENDER_PAGE; renderDone(); });

  $('queueWindowBar').addEventListener('click', (e) => {
    const b = e.target.closest('[data-window]');
    if (!b) return;
    state.queueWindow = b.dataset.window;
    try { localStorage.setItem('gv_queue_window', state.queueWindow); } catch {}
    state.queueLimit = RENDER_PAGE;
    updateCounts();
    renderQueue();
  });
  $('queueList').addEventListener('click', async (e) => {
    if (e.target.closest('#emptyPasteBtn')) return openPasteSheet(null);
    const qd = e.target.closest('[data-quick-done-id]');
    if (qd) {
      e.stopPropagation();
      const cid = qd.dataset.quickDoneId;
      const c = state.clients.find((x) => x.id === cid);
      if (!c) return;
      c.triage_status = 'done';
      c.needs_reply = false;
      c.last_message_status = 'dismissed';
      await putOne('clients', c);
      updateCounts();
      renderQueue();
      toast('Marked replied');
      if (state.online) {
        apiFetch(`/api/assistant/customers/${encodeURIComponent(cid)}/dismiss`, { method: 'POST', body: '{}' }).catch(async () => {
          const it = await enqueueOutbox('dismiss', { customerId: cid });
          state.outbox.push(it);
        });
      } else {
        const it = await enqueueOutbox('dismiss', { customerId: cid });
        state.outbox.push(it);
      }
      return;
    }
    const row = e.target.closest('[data-open-id]');
    if (row) openWorkspace(row.dataset.openId);
  });
  $('doneList').addEventListener('click', (e) => {
    const row = e.target.closest('[data-open-id]');
    if (row) openWorkspace(row.dataset.openId);
  });

  // Pull-to-refresh
  let pullY = 0;
  let pulling = false;
  const scroller = $('mainScroll');
  scroller.addEventListener('touchstart', (e) => {
    if (scroller.scrollTop <= 0 && e.touches.length === 1) { pullY = e.touches[0].clientY; pulling = true; }
  }, { passive: true });
  scroller.addEventListener('touchmove', (e) => {
    if (pulling && e.touches[0].clientY - pullY > 64) $('pullHint').classList.add('active');
  }, { passive: true });
  scroller.addEventListener('touchend', () => {
    if ($('pullHint').classList.contains('active')) { $('pullHint').classList.remove('active'); runSync(false); }
    pulling = false;
  }, { passive: true });

  // Workspace header & profile editor
  $('wsBackBtn').addEventListener('click', closeWorkspace);
  $('wsDoneBtn').addEventListener('click', toggleDoneActive);
  $('toggleTargetBtn').addEventListener('click', () => {
    state.targetExpanded = !state.targetExpanded;
    const c = state.clients.find((x) => x.id === state.activeId);
    if (c) syncBilingualComposer(c);
  });
  $('engDraftInput').addEventListener('input', () => autoGrow($('engDraftInput'), 58, 170));
  $('draftInput').addEventListener('input', () => {
    const c = state.clients.find((x) => x.id === state.activeId);
    if (!c || !clientLangOf(c) || state.targetExpanded) autoGrow($('draftInput'), 58, 175);
  });
  $('profileToggleBtn').addEventListener('click', () => {
    state.profileOpen = !state.profileOpen;
    const c = state.clients.find((x) => x.id === state.activeId);
    if (c) renderWorkspaceHeader(c);
  });
  $('criteriaStrip').addEventListener('click', (e) => {
    const c = state.clients.find((x) => x.id === state.activeId);
    if (!c) return;
    if (e.target.closest('#openMatchSheetBtn')) {
      openMatchSheet(c);
      return;
    }
    state.profileOpen = !state.profileOpen;
    renderWorkspaceHeader(c);
  });
  $('wsCopyNumBtn').addEventListener('click', async () => {
    const c = state.clients.find((x) => x.id === state.activeId);
    if (await copyText(c?.phone_e164 || c?.phone_last4 || '')) toast('Number copied');
  });
  $('wsPasteIntoBtn').addEventListener('click', () => openPasteSheet(state.activeId));
  $('edSaveBtn').addEventListener('click', async () => {
    const c = state.clients.find((x) => x.id === state.activeId);
    if (!c) return;
    const patch = {
      full_name: $('edName').value.trim() || null,
      target_city: $('edCity').value.trim() || null,
      target_beds: $('edBeds').value ? Number($('edBeds').value) : null,
      max_budget: $('edBudget').value ? Number($('edBudget').value) : null,
      move_in_date: $('edMoveIn').value.trim() || null,
      pet_details: $('edPets').value.trim() || null,
      has_pets: Boolean($('edPets').value.trim()),
      additional_notes: $('edNotes').value.trim() || null,
    };
    Object.assign(c, patch);
    c.display_label = patch.full_name
      ? (c.phone_last4 && !patch.full_name.includes(c.phone_last4) ? `${patch.full_name} (*${c.phone_last4})` : patch.full_name)
      : c.display_label;
    c.summary_line = [
      patch.target_beds ? `${patch.target_beds} bd` : null,
      patch.max_budget ? `$${Number(patch.max_budget).toLocaleString()} max` : null,
      patch.target_city || null,
      patch.move_in_date ? `Move-in ${patch.move_in_date}` : null,
    ].filter(Boolean).join(' · ') || null;
    await putOne('clients', c);
    state.profileOpen = false;
    renderWorkspaceHeader(c);
    renderActiveTab();
    if (state.online) {
      await apiFetch(`/api/assistant/customers/${encodeURIComponent(c.id)}`, { method: 'PUT', body: JSON.stringify(patch) }).catch(() => {});
    }
    toast('Details saved');
  });

  // Timeline filter chips
  document.querySelectorAll('.filter-chip').forEach((b) => {
    b.addEventListener('click', () => {
      state.wsFilter = b.dataset.filter;
      document.querySelectorAll('.filter-chip').forEach((x) => x.classList.toggle('active', x === b));
      const c = state.clients.find((x) => x.id === state.activeId);
      if (c) renderTimeline(c);
    });
  });

  // Quick start buttons when history is empty
  $('wsTimeline').addEventListener('click', (e) => {
    const b = e.target.closest('[data-qs]');
    if (!b) return;
    const act = b.dataset.qs;
    if (act === 'paste') openPasteSheet(state.activeId);
    else { setComposerMode('ai'); sendAiChat({ preset: act }); }
  });

  // Composer mode toggle
  document.querySelectorAll('.mode-btn').forEach((b) => b.addEventListener('click', () => setComposerMode(b.dataset.mode)));

  // Reply mode: COPY ONLY (zero Google Voice automation)
  $('copyReplyBtn').addEventListener('click', async () => {
    const c = state.clients.find((x) => x.id === state.activeId);
    const txt = $('draftInput').value.trim();
    if (!txt) { toast('Tap Draft first'); return; }
    const lang = c ? clientLangOf(c) : null;
    const engTxt = lang ? $('engDraftInput').value.trim() : '';
    await copyText(txt);
    $('copyReplyBtn').textContent = lang ? ('Copied ' + lang.label + ' · Replied ✓') : 'Copied · Replied ✓';
    $('copyReplyBtn').className = 'btn ok lg primary-flex';
    toast(lang ? (lang.label + ' copied & marked replied') : 'Copied & marked replied');
    setTimeout(() => {
      if ($('copyReplyBtn')) {
        $('copyReplyBtn').textContent = 'Copy';
        $('copyReplyBtn').className = 'btn primary lg primary-flex';
      }
    }, 2000);

    // Log copied reply (+ English meaning for non-English threads) cleanly in timeline
    if (c) {
      const meta = lang ? {
        english_text: engTxt || null,
        target_language: lang.code,
        language_label: lang.label,
      } : {};
      const localMsg = {
        id: 'tmp_copy_' + Date.now(),
        customer_id: c.id,
        sender: 'staff',
        status: 'copied',
        channel: 'google_voice',
        message_text: txt,
        metadata: meta,
        created_at: new Date().toISOString(),
      };
      state.activeMessages.push(localMsg);
      c.last_sent_at = localMsg.created_at;
      c.last_sent_status = 'copied';
      c.last_direction = 'staff';
      c.needs_reply = false;
      c.triage_status = 'done';
      await putOne('clients', c);
      updateCounts();
      renderWorkspaceHeader(c);
      renderActiveTab();
      renderTimeline(c);
      const payload = { text: txt, ...meta };
      if (state.online) {
        apiFetch(`/api/assistant/customers/${encodeURIComponent(c.id)}/log-copied`, { method: 'POST', body: JSON.stringify(payload) }).catch(async () => {
          const it = await enqueueOutbox('log_copied', { customerId: c.id, ...payload });
          state.outbox.push(it);
        });
      } else {
        const it = await enqueueOutbox('log_copied', { customerId: c.id, ...payload });
        state.outbox.push(it);
      }
    }
  });
  // Translate edited English box -> client language (Spanish, etc.)
  $('translateBtn').addEventListener('click', async () => {
    const c = state.clients.find((x) => x.id === state.activeId);
    if (!c) return;
    if (!state.online) { toast('Connect to translate'); return; }
    const eng = $('engDraftInput').value.trim();
    if (!eng) { toast('Write your English reply first'); return; }
    const lang = clientLangOf(c) || { code: 'es', label: 'Spanish' };
    const btn = $('translateBtn');
    btn.disabled = true;
    btn.textContent = '...';
    try {
      const out = await apiFetch('/api/assistant/translate', {
        method: 'POST',
        body: JSON.stringify({
          customerId: c.id,
          englishText: eng,
          targetLanguageCode: lang.code,
          targetLanguageLabel: lang.label,
          saveDraft: true,
        }),
      });
      if (out.translatedText) {
        $('draftInput').value = out.translatedText;
        c.latest_draft_text = out.translatedText;
        c.latest_draft_english = eng;
        await putOne('clients', c);
        toast(lang.label + ' updated. Tap Copy.');
      }
    } catch (err) {
      toast(err.message || 'Translate failed');
    } finally {
      btn.disabled = false;
      btn.textContent = 'To ' + lang.label;
    }
  });
  $('draftReplyBtn').addEventListener('click', generateDraftActive);

  // Ask AI mode
  document.querySelectorAll('.mini-chip').forEach((b) => b.addEventListener('click', () => sendAiChat({ preset: b.dataset.preset })));
  $('aiSendBtn').addEventListener('click', () => {
    const txt = $('aiPromptInput').value.trim();
    if (!txt) { toast('Type what you want the AI to do'); return; }
    sendAiChat({ prompt: txt });
  });

  // Quick Paste Sheet
  $('pasteCloseBtn').addEventListener('click', () => $('pasteSheet').classList.add('hidden'));
  $('pasteClipBtn').addEventListener('click', async () => {
    try {
      const txt = await navigator.clipboard.readText();
      if (txt) { $('pasteText').value = txt; toast('Pasted'); }
      else toast('Clipboard is empty');
    } catch { toast('Tap inside the box and choose Paste'); }
  });
  $('pasteSubmitBtn').addEventListener('click', async () => {
    if (!state.online) { toast('Connect to save & draft'); return; }
    const text = cleanDisplayText($('pasteText').value);
    if (!text) { toast('Paste a message first'); return; }
    const btn = $('pasteSubmitBtn');
    btn.disabled = true;
    btn.textContent = 'Saving...';
    try {
      if (state.pasteTargetId) {
        const cid = state.pasteTargetId;
        await apiFetch(`/api/assistant/customers/${encodeURIComponent(cid)}/messages`, {
          method: 'POST',
          body: JSON.stringify({ sender: 'customer', message_text: text, channel: 'google_voice', status: 'received' }),
        });
        $('pasteSheet').classList.add('hidden');
        await runSync(false);
        await openWorkspace(cid);
        await generateDraftActive();
      } else {
        const caller = $('pasteCaller').value.trim();
        const body = { text };
        if (caller) {
          if (/\d{4}/.test(caller)) body.phone = caller;
          else body.alias = caller;
        }
        const out = await apiFetch('/api/assistant/quick-draft', { method: 'POST', body: JSON.stringify(body) });
        $('pasteSheet').classList.add('hidden');
        await runSync(false);
        if (out.customer_id) await openWorkspace(out.customer_id);
      }
      toast('Saved & draft ready');
    } catch (err) {
      toast(err.message || 'Failed to save');
    } finally {
      btn.disabled = false;
      btn.textContent = 'Save & Draft Reply';
    }
  });

  // Rules & Smart Reminders
  // Private Google Voice Takeout ZIP / HTML Importer
  $('takeoutUploadBtn').addEventListener('click', () => {
    if (!state.online) { toast('Connect to upload & analyze'); return; }
    $('takeoutFileInput').click();
  });
  $('takeoutFileInput').addEventListener('change', async (e) => {
    const files = e.target.files;
    if (!files || !files.length) return;
    const btn = $('takeoutUploadBtn');
    const stEl = $('takeoutStatus');
    btn.disabled = true;
    btn.textContent = 'Reading locally…';
    stEl.textContent = 'Starting private browser scan…';
    try {
      const { parseTakeoutFiles } = await import('/copilot/js/takeout.js');
      const parsed = await parseTakeoutFiles(files, (msg) => { stEl.textContent = msg; });
      stEl.textContent = 'Parsed ' + parsed.stats.totalThreads + ' chats (' + parsed.stats.totalMessages + ' messages). Saving insights…';
      btn.textContent = 'Analyzing…';
      const out = await apiFetch('/api/assistant/takeout/analyze', {
        method: 'POST',
        body: JSON.stringify(parsed),
      });
      if (out?.report) {
        state.takeoutReport = out.report;
        state.takeoutLoaded = true;
        renderTakeoutReport();
        stEl.textContent = 'Saved! Tell me "Done" in chat so we can review all patterns together.';
        toast('Takeout analyzed & saved');
      }
    } catch (err) {
      stEl.textContent = err.message || 'Could not read that file.';
      toast(err.message || 'Upload failed');
    } finally {
      btn.disabled = false;
      btn.textContent = 'Upload Takeout .zip or .html';
      e.target.value = '';
    }
  });
  $('takeoutResults').addEventListener('click', async (e) => {
    const b = e.target.closest('[data-add-takeout-rule]');
    if (!b) return;
    const txt = b.dataset.addTakeoutRule;
    b.disabled = true;
    b.textContent = 'Added';
    const out = await apiFetch('/api/assistant/rules', { method: 'POST', body: JSON.stringify({ rule_text: txt, category: 'tone' }) }).catch(() => null);
    if (out?.rule) { state.rules.unshift(out.rule); await putOne('rules', out.rule); renderRules(); toast('Rule added'); }
  });
  $('addRuleBtn').addEventListener('click', async () => {
    const txt = $('newRuleInput').value.trim();
    if (!txt) return;
    $('newRuleInput').value = '';
    if (!state.online) {
      const it = await enqueueOutbox('add_rule', { rule_text: txt, category: 'tone' });
      state.outbox.push(it);
      updateStatusUi();
      toast('Rule queued offline');
      return;
    }
    const out = await apiFetch('/api/assistant/rules', { method: 'POST', body: JSON.stringify({ rule_text: txt, category: 'tone' }) }).catch(() => null);
    if (out?.rule) { state.rules.unshift(out.rule); await putOne('rules', out.rule); renderRules(); toast('Rule saved'); }
  });
  $('rulesList').addEventListener('click', async (e) => {
    const b = e.target.closest('[data-del-rule]');
    if (!b) return;
    const id = b.dataset.delRule;
    state.rules = state.rules.filter((r) => r.id !== id);
    await deleteOne('rules', id);
    renderRules();
    if (!state.online) {
      const it = await enqueueOutbox('delete_rule', { id });
      state.outbox.push(it);
      return;
    }
    apiFetch(`/api/assistant/rules/${encodeURIComponent(id)}`, { method: 'DELETE' }).catch(() => {});
  });
  $('batchesList').addEventListener('click', async (e) => {
    const useBtn = e.target.closest('[data-use-batch-id]');
    if (useBtn) {
      useBtn.disabled = true;
      try {
        await applyCurationToComposer(useBtn.dataset.useBatchId, useBtn.dataset.useCustId);
      } catch (err) { toast(err.message || 'Could not load reply'); }
      finally { useBtn.disabled = false; }
      return;
    }
    const b = e.target.closest('[data-copy-batch]');
    if (b && await copyText(b.dataset.copyBatch)) toast('Batch link copied');
  });

  // Auto-Scrape & Key Pools controls
  $('saveAutoScrapeBtn').addEventListener('click', async () => {
    if (!state.online) { toast('Connect to save'); return; }
    try {
      const out = await apiFetch('/api/assistant/pools', {
        method: 'POST',
        body: JSON.stringify({
          pool: 'settings',
          auto_scrape_enabled: $('autoScrapeEnabled').checked,
          watermark_guard_enabled: $('watermarkGuardEnabled') ? $('watermarkGuardEnabled').checked : true,
          auto_scrape_cooldown_hours: Number($('autoScrapeCooldown').value || 24),
          auto_scrape_target_count: Number($('autoScrapeTarget').value || 10),
        }),
      });
      state.poolsOverview = out;
      if (out.settings) { state.reminders = out.settings; await setMeta('reminder_settings', out.settings); }
      renderPoolsCard();
      toast('Auto-scrape settings saved');
    } catch (err) { toast(err.message || 'Save failed'); }
  });
  $('runQueueNowBtn').addEventListener('click', async () => {
    if (!state.online) { toast('Connect to run queue'); return; }
    const btn = $('runQueueNowBtn');
    btn.disabled = true;
    btn.textContent = 'Running...';
    try {
      const out = await apiFetch('/api/assistant/curation-action', {
        method: 'POST',
        body: JSON.stringify({ action: 'process_auto_queue', max_jobs: 3 }),
      });
      toast(`Processed ${out?.processed_count ?? 0} client job(s)`);
      runSync(false);
    } catch (err) { toast(err.message || 'Queue run failed'); }
    finally { btn.disabled = false; btn.textContent = 'Run Queue Now'; }
  });
  $('probeApifyBtn').addEventListener('click', async () => {
    if (!state.online) return;
    $('probeApifyBtn').disabled = true;
    try {
      const out = await apiFetch('/api/assistant/pools', { method: 'POST', body: JSON.stringify({ pool: 'apify', action: 'probe_keys' }) });
      state.poolsOverview = out;
      renderPoolsCard();
      toast('Apify keys probed');
    } catch (err) { toast(err.message || 'Probe failed'); }
    finally { $('probeApifyBtn').disabled = false; }
  });
  $('probeGeminiBtn').addEventListener('click', async () => {
    if (!state.online) return;
    $('probeGeminiBtn').disabled = true;
    try {
      const out = await apiFetch('/api/assistant/pools', { method: 'POST', body: JSON.stringify({ pool: 'gemini', action: 'probe_gemini_keys' }) });
      state.poolsOverview = out;
      renderPoolsCard();
      toast('Gemini keys probed');
    } catch (err) { toast(err.message || 'Probe failed'); }
    finally { $('probeGeminiBtn').disabled = false; }
  });
  const openBulk = (pool) => {
    $('bulkPoolSelect').value = pool;
    $('bulkKeysText').value = '';
    $('bulkKeyPrefix').value = '';
    $('bulkKeyCountNote').textContent = 'Keys are validated live and AES-256 encrypted before saving.';
    $('bulkKeysSheet').classList.remove('hidden');
  };
  $('openApifyBulkBtn').addEventListener('click', () => openBulk('apify'));
  $('openGeminiBulkBtn').addEventListener('click', () => openBulk('gemini'));
  $('bulkCloseBtn').addEventListener('click', () => $('bulkKeysSheet').classList.add('hidden'));
  $('bulkKeysText').addEventListener('input', () => {
    const cnt = $('bulkKeysText').value.split(/[\r\n,;]+/).map((x) => x.trim()).filter((x) => x.length >= 12).length;
    $('bulkKeyCountNote').textContent = cnt ? `Ready to validate & encrypt ${cnt} key(s).` : 'Paste 1 to 20 API keys, one per line.';
  });
  $('bulkKeysSaveBtn').addEventListener('click', async () => {
    if (!state.online) { toast('Connect to save keys'); return; }
    const pool = $('bulkPoolSelect').value;
    const tokens = $('bulkKeysText').value.trim();
    if (!tokens) { toast('Paste at least 1 key'); return; }
    const btn = $('bulkKeysSaveBtn');
    btn.disabled = true;
    btn.textContent = 'Validating & Encrypting...';
    try {
      const out = await apiFetch('/api/assistant/pools', {
        method: 'POST',
        body: JSON.stringify({
          pool,
          action: pool === 'apify' ? 'add_keys_bulk' : 'add_gemini_keys_bulk',
          tokens,
          label: $('bulkKeyPrefix').value.trim() || undefined,
          validate_live: true,
        }),
      });
      state.poolsOverview = out;
      renderPoolsCard();
      $('bulkKeysSheet').classList.add('hidden');
      const r = out.result || {};
      toast(`Added ${r.added_count ?? 1} key(s)${r.rejected_count ? ` (${r.rejected_count} rejected)` : ''}`);
    } catch (err) { toast(err.message || 'Key import failed'); }
    finally { btn.disabled = false; btn.textContent = 'Validate & Encrypt Keys'; }
  });
  $('poolsKeyList').addEventListener('click', async (e) => {
    const tBtn = e.target.closest('[data-pool-toggle]');
    const dBtn = e.target.closest('[data-pool-del]');
    const btn = tBtn || dBtn;
    if (!btn || !state.online) return;
    btn.disabled = true;
    const pool = btn.dataset.poolToggle || btn.dataset.poolDel;
    const action = tBtn
      ? (pool === 'apify' ? 'update_key' : 'update_gemini_key')
      : (pool === 'apify' ? 'delete_key' : 'delete_gemini_key');
    try {
      const out = await apiFetch('/api/assistant/pools', {
        method: 'POST',
        body: JSON.stringify({
          pool,
          action,
          id: btn.dataset.keyId || undefined,
          key_fingerprint: btn.dataset.keyFp || undefined,
          ...(tBtn ? { enabled: btn.dataset.nextEnabled === '1', reset_status: btn.dataset.nextEnabled === '1' } : {}),
        }),
      });
      state.poolsOverview = out;
      renderPoolsCard();
      toast(tBtn ? 'Key updated' : 'Key removed');
    } catch (err) { toast(err.message || 'Update failed'); btn.disabled = false; }
  });

  // Match Homes Sheet listeners
  $('matchCloseBtn').addEventListener('click', () => $('matchSheet').classList.add('hidden'));
  $('matchRefreshBtn').addEventListener('click', () => {
    const c = state.clients.find((x) => x.id === state.activeId);
    if (c) openMatchSheet(c);
  });
  const runClientMatch = async (runNow) => {
    const c = state.clients.find((x) => x.id === state.activeId);
    if (!c || !state.online) { toast('Connect to match homes'); return; }
    const btn = runNow ? $('matchScrapeBtn') : $('matchCatalogBtn');
    const orig = btn.textContent;
    btn.disabled = true;
    btn.textContent = runNow ? 'Matching...' : 'Checking...';
    try {
      const out = await apiFetch('/api/assistant/curation-action', {
        method: 'POST',
        body: JSON.stringify({
          action: 'enqueue_for_customer',
          customer_id: c.id,
          run_now: runNow,
          force: true,
        }),
      });
      if (out?.curation) {
        const idx = state.curations.findIndex((x) => x.id === out.curation.id);
        if (idx >= 0) state.curations[idx] = out.curation;
        else state.curations.unshift(out.curation);
        await putMany('curations', state.curations, true);
        renderMatchShareBox(out.curation);
      }
      if (out?.share_url) toast(`Matched ${out.count || ''} homes — tap Use in Reply!`);
      else if (out?.staged || out?.queued) toast('Background Zillow scrape queued');
      else toast(out?.reason || 'Match updated');
    } catch (err) { toast(err.message || 'Match failed'); }
    finally { btn.disabled = false; btn.textContent = orig; }
  };
  $('matchCatalogBtn').addEventListener('click', () => runClientMatch(false));
  $('matchScrapeBtn').addEventListener('click', () => runClientMatch(true));
  $('matchCopyUrlBtn').addEventListener('click', async () => {
    if (state.activeMatchCuration?.share_url && await copyText(state.activeMatchCuration.share_url)) {
      toast('Share link copied');
    }
  });
  $('matchUseReplyBtn').addEventListener('click', async () => {
    const c = state.clients.find((x) => x.id === state.activeId);
    const cur = state.activeMatchCuration;
    if (!c || !cur?.id) return;
    $('matchUseReplyBtn').disabled = true;
    try {
      await applyCurationToComposer(cur.id, c.id);
    } catch (err) { toast(err.message || 'Could not build reply'); }
    finally { $('matchUseReplyBtn').disabled = false; }
  });
  $('remSaveBtn').addEventListener('click', async () => {
    if (!state.online) { toast('Connect to save'); return; }
    const patch = {
      enabled: $('remEnabled').checked,
      nudge_after_minutes: Number($('remNudgeMin').value || 30),
      quiet_hours_enabled: $('remQuietEnabled').checked,
      quiet_start_hour: Number($('remQuietStart').value ?? 22),
      quiet_end_hour: Number($('remQuietEnd').value ?? 8),
      notify_drafts: $('remNotifyDrafts').checked,
      notify_unreplied: $('remNotifyUnreplied').checked,
      notify_batches: $('remNotifyBatches').checked,
    };
    try {
      const out = await apiFetch('/api/assistant/reminders', { method: 'PUT', body: JSON.stringify(patch) });
      if (out.settings) { state.reminders = out.settings; await setMeta('reminder_settings', out.settings); renderReminderControls(); }
      toast('Reminder settings saved');
    } catch (err) { toast(err.message || 'Could not save'); }
  });
  $('remPreviewBtn').addEventListener('click', async () => {
    if (!state.online) { toast('Connect to send summary'); return; }
    try {
      const out = await apiFetch('/api/assistant/reminders/check', { method: 'POST', body: JSON.stringify({ reason: 'manual', force: true }) });
      if (out.sent) toast(`Sent: ${out.title || 'Summary alert'}`);
      else if (out.reason === 'nothing_pending') toast('Nothing pending right now');
      else toast('Tap Enable under Lock-Screen Alerts first');
    } catch (err) { toast(err.message || 'Preview failed'); }
  });
  $('enablePushBtn').addEventListener('click', () => enableWebPush().catch((e) => toast(e.message || 'Push failed')));
  $('pinToggleBtn').addEventListener('click', async () => {
    if (state.pinHash) { state.pinHash = null; await setMeta('pin_hash', null); updateAccountLabels(); toast('PIN removed'); }
    else openPinModal('set');
  });
  $('archiveOldBtn').addEventListener('click', async () => {
    if (!state.online) { toast('Connect to archive old messages'); return; }
    const btn = $('archiveOldBtn');
    btn.disabled = true;
    btn.textContent = '...';
    try {
      const out = await apiFetch('/api/assistant/archive-old', { method: 'POST', body: JSON.stringify({ hours: 24 }) });
      await runSync(true);
      toast('Archived ' + (out.archived_messages || 0) + ' old message(s)');
    } catch (err) {
      toast(err.message || 'Archive failed');
    } finally {
      btn.disabled = false;
      btn.textContent = 'Archive';
    }
  });
  $('forceResyncBtn').addEventListener('click', () => runSync(true));
  $('signOutBtn').addEventListener('click', async () => {
    await setMeta('sb_session', null);
    if (state.sb) await state.sb.auth.signOut().catch(() => {});
    state.session = null;
    $('authModal').classList.remove('hidden');
  });

  // Auth
  $('authForm').addEventListener('submit', async (e) => {
    e.preventDefault();
    if (!state.sb) return;
    $('authError').textContent = '';
    const btn = $('authSubmitBtn');
    btn.disabled = true;
    try {
      const { data, error } = await state.sb.auth.signInWithPassword({ email: $('authEmail').value.trim(), password: $('authPassword').value });
      if (error || !data?.session) throw new Error(error?.message || 'Sign-in failed');
      state.session = data.session;
      await backupSession(data.session);
      $('authModal').classList.add('hidden');
      $('authPassword').value = '';
      runSync(true);
    } catch (err) { $('authError').textContent = err.message || 'Sign-in failed'; }
    finally { btn.disabled = false; }
  });

  // PIN keypad
  document.querySelectorAll('.pin-key').forEach((k) => {
    k.addEventListener('click', async () => {
      const v = k.dataset.pin;
      if (v === 'cancel') { if (state.pinMode === 'set') $('pinModal').classList.add('hidden'); return; }
      if (v === 'del') { state.pinBuf = state.pinBuf.slice(0, -1); renderPinDots(); return; }
      if (state.pinBuf.length >= 4) return;
      state.pinBuf += v;
      renderPinDots();
      if (state.pinBuf.length === 4) {
        const h = await sha256(state.pinBuf);
        if (state.pinMode === 'set') { state.pinHash = h; await setMeta('pin_hash', h); $('pinModal').classList.add('hidden'); updateAccountLabels(); toast('PIN enabled'); }
        else if (h === state.pinHash) $('pinModal').classList.add('hidden');
        else { state.pinBuf = ''; renderPinDots(); toast('Wrong PIN'); }
      }
    });
  });

  window.addEventListener('online', () => { state.online = true; updateStatusUi(); runSync(false); });
  window.addEventListener('offline', () => { state.online = false; updateStatusUi(); });
  document.addEventListener('visibilitychange', () => {
    if (document.visibilityState === 'visible' && state.online && state.session && Date.now() - state.lastSyncMs > VISIBILITY_COOLDOWN_MS) {
      runSync(false);
    }
  });
}

async function boot() {
  bindEvents();
  if ('serviceWorker' in navigator) {
    let reloaded = false;
    navigator.serviceWorker.addEventListener('controllerchange', () => {
      if (reloaded) return; reloaded = true; window.location.reload();
    });
    navigator.serviceWorker.register('/copilot/sw.js', { scope: '/copilot/', updateViaCache: 'none' })
      .then((reg) => reg.update().catch(() => {})).catch(() => {});
    navigator.serviceWorker.addEventListener('message', (ev) => {
      if (ev.data?.type === 'copilot:open-url' && ev.data.url) {
        const u = new URL(ev.data.url, window.location.origin);
        const tab = u.searchParams.get('tab');
        const cid = u.searchParams.get('customer');
        if (tab && ['queue', 'done', 'rules'].includes(tab)) { state.tab = tab; renderActiveTab(); }
        if (cid) openWorkspace(cid);
        runSync(false);
      }
    });
  }

  await openCopilotDB();
  const [clients, curations, rules, outbox, pinHash, lastSyncMs, reminderCache] = await Promise.all([
    getAll('clients'), getAll('curations'), getAll('rules'), getAll('outbox'),
    getMeta('pin_hash', null), getMeta('last_sync_ms', 0), getMeta('reminder_settings', null),
  ]);
  state.clients = clients;
  state.curations = curations;
  state.rules = rules;
  state.outbox = outbox;
  state.pinHash = pinHash;
  state.lastSyncMs = Number(lastSyncMs) || 0;
  state.reminders = reminderCache;

  if (pinHash) openPinModal('unlock');
  updateStatusUi();
  updateCounts();
  renderActiveTab();

  const qp = new URLSearchParams(window.location.search);
  if (qp.get('tab') && ['queue', 'done', 'rules'].includes(qp.get('tab'))) { state.tab = qp.get('tab'); renderActiveTab(); }
  if (qp.get('customer')) openWorkspace(qp.get('customer'));

  const cfg = window.CP_CONFIG || window.CONFIG;
  if (cfg?.SUPABASE_URL && cfg?.SUPABASE_ANON_KEY && window.supabase?.createClient) {
    state.sb = window.supabase.createClient(cfg.SUPABASE_URL, cfg.SUPABASE_ANON_KEY, {
      auth: { persistSession: true, autoRefreshToken: true, detectSessionInUrl: false, storageKey: 'choice-copilot-auth' },
    });
    state.sb.auth.onAuthStateChange((_ev, sess) => { if (sess) { state.session = sess; backupSession(sess); } });
    const { data } = await state.sb.auth.getSession();
    state.session = data?.session || null;
    if (!state.session) {
      const backup = await getMeta('sb_session', null);
      if (backup?.refresh_token) {
        if (state.online) {
          const restored = await state.sb.auth.setSession({ access_token: backup.access_token || '', refresh_token: backup.refresh_token }).catch(() => ({ data: { session: null } }));
          if (restored?.data?.session) { state.session = restored.data.session; await backupSession(state.session); }
        } else { state.session = backup; }
      }
    } else { await backupSession(state.session); }
    if (!state.session) { if (state.online) $('authModal').classList.remove('hidden'); }
    else { updateAccountLabels(); await ensureFreshSession(false); runSync(false); }
  }
}

boot();
