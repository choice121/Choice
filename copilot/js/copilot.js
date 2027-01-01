// Choice GV — Zero-heat, offline-first, Google-Voice-only triage queue.
// No always-on WebSockets, no polling loops, no heavy blurs or animations.
// All parsing, sorting, and AI drafting execute on the server.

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

const GV_APP_URL = 'https://voice.google.com/u/0/messages';
const RENDER_PAGE = 30;
const VISIBILITY_SYNC_COOLDOWN_MS = 45_000;

const state = {
  sb: null,
  session: null,
  tab: 'queue',
  clients: [],
  curations: [],
  rules: [],
  reminders: null,
  outbox: [],
  vapidPublicKey: null,
  online: navigator.onLine,
  syncing: false,
  lastSyncMs: 0,
  queueLimit: RENDER_PAGE,
  doneLimit: RENDER_PAGE,
  doneQuery: '',
  activeId: null,
  activeMessages: [],
  showEarlier: false,
  pinHash: null,
  pinMode: 'unlock', // 'unlock' | 'set'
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

function displayName(c) {
  if (!c) return 'Caller';
  if (c.full_name && c.full_name.trim()) return c.full_name.trim();
  if (c.phone_e164) return c.phone_e164;
  if (c.phone_last4) return `Caller *${c.phone_last4}`;
  if (c.alias && c.alias !== 'New Renter') return c.alias;
  return 'Google Voice Inquiry';
}

function displaySub(c) {
  if (!c) return 'Google Voice';
  const parts = [];
  if (c.phone_e164) parts.push(c.phone_e164);
  else if (c.phone_last4) parts.push(`Ends in ${c.phone_last4}`);
  if (c.source_channel === 'google_voice' || !c.source_channel) parts.push('Google Voice');
  return parts.join(' · ') || 'Google Voice';
}

function triageStatusOf(c) {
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

// ── Connection & Status UI ───────────────────────────────────────────────────
function updateStatusUi() {
  const dot = $('connDot');
  const txt = $('syncStatus');
  const qLen = state.outbox.length;
  if (!state.online) {
    dot.className = 'status-dot offline';
    txt.textContent = qLen ? `Offline · ${qLen} pending` : 'Offline';
  } else if (state.syncing) {
    dot.className = 'status-dot syncing';
    txt.textContent = 'Syncing';
  } else if (qLen > 0) {
    dot.className = 'status-dot syncing';
    txt.textContent = `${qLen} queued`;
  } else {
    dot.className = 'status-dot';
    txt.textContent = state.lastSyncMs ? `Synced ${relTime(new Date(state.lastSyncMs).toISOString())}` : 'Ready';
  }
}

function updateCounts() {
  const queueCount = state.clients.filter((c) => {
    const s = triageStatusOf(c);
    return s === 'needs_reply' || s === 'draft_ready';
  }).length;
  const badge = $('badgeQueue');
  if (queueCount > 0) {
    badge.textContent = queueCount > 99 ? '99+' : String(queueCount);
    badge.classList.remove('hidden');
  } else {
    badge.classList.add('hidden');
  }
}

// ── Persistent Session (Stay Logged In Indefinitely) ─────────────────────────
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

// ── Offline Outbox (flush once online) ───────────────────────────────────────
async function flushOutbox() {
  if (!state.online || !state.session || state.outbox.length === 0) return;
  const items = [...state.outbox];
  for (const item of items) {
    try {
      if (item.actionType === 'dismiss') {
        await apiFetch(`/api/assistant/customers/${encodeURIComponent(item.payload.customerId)}/dismiss`, { method: 'POST', body: '{}' });
      } else if (item.actionType === 'reopen') {
        await apiFetch(`/api/assistant/customers/${encodeURIComponent(item.payload.customerId)}/reopen`, { method: 'POST', body: '{}' });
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

// ── On-Demand Delta Sync (NO background WebSockets!) ─────────────────────────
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

    if (Array.isArray(data.clients)) {
      state.clients = data.clients;
      await putMany('clients', data.clients, true);
    }
    if (Array.isArray(data.curations)) {
      state.curations = data.curations;
      await putMany('curations', data.curations, true);
    }
    if (Array.isArray(data.rules)) {
      state.rules = data.rules;
      await putMany('rules', data.rules, true);
    }
    if (data.reminder_settings) {
      state.reminders = data.reminder_settings;
      await setMeta('reminder_settings', data.reminder_settings);
    }
    if (Array.isArray(data.recent_messages)) {
      await putMany('messages', data.recent_messages, !since);
    }
    if (data.vapid_public_key) {
      state.vapidPublicKey = data.vapid_public_key;
      await setMeta('vapid_public_key', data.vapid_public_key);
      autoEnsurePushSubscription(data.vapid_public_key);
    }
    if (data.server_time) {
      await setMeta('last_gv_sync_at', data.server_time);
    }
    state.lastSyncMs = Date.now();
    await setMeta('last_sync_ms', state.lastSyncMs);

    updateCounts();
    renderActiveTab();
    if (state.activeId && !$('detailSheet').classList.contains('hidden')) {
      const updated = state.clients.find((c) => c.id === state.activeId);
      if (updated) {
        state.activeMessages = await getMessagesForCustomer(state.activeId);
        renderDetail(updated);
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

// ── Web Push (auto-rotates subscription when VAPID key changes) ──────────────
async function enableWebPush() {
  if (!('serviceWorker' in navigator) || !('PushManager' in window)) {
    toast('Add this page to your iPhone Home Screen first to enable alerts.');
    return;
  }
  const perm = await Notification.requestPermission();
  if (perm !== 'granted') {
    toast('Notification permission denied.');
    return;
  }
  let vapid = state.vapidPublicKey || (await getMeta('vapid_public_key', null));
  if (!vapid && state.online) {
    const out = await apiFetch('/api/assistant/vapid-public-key').catch(() => null);
    vapid = out?.publicKey;
  }
  if (!vapid) {
    toast('Push key not configured on server yet.');
    return;
  }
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

// ── Rendering (flat, capped at 30 items, minimal DOM) ────────────────────────
function rowHtml(c) {
  const status = triageStatusOf(c);
  const statusLabel = status === 'needs_reply' ? 'New' : status === 'draft_ready' ? 'Draft ready' : 'Done';
  const preview = c.last_message_text ? c.last_message_text.trim() : (c.summary_line || 'No message preview');
  const time = relTime(c.last_message_at || c.last_activity_at || c.updated_at);
  const facts = c.summary_line && c.last_message_text ? `<span class="row-facts">${esc(c.summary_line)}</span>` : '';
  return `<button class="queue-row" type="button" data-open-id="${esc(c.id)}">
    <span class="row-indicator ${status}"></span>
    <span class="row-body">
      <span class="row-top">
        <span class="row-name">${esc(displayName(c))}</span>
        <span class="row-time tnum">${esc(time)}</span>
      </span>
      <span class="row-preview">${esc(preview)}</span>
      <span class="row-meta">
        <span class="row-state ${status}">${statusLabel}</span>
        ${facts}
      </span>
    </span>
  </button>`;
}

function renderQueue() {
  const items = state.clients.filter((c) => {
    const s = triageStatusOf(c);
    return s === 'needs_reply' || s === 'draft_ready';
  });
  const list = $('queueList');
  if (items.length === 0) {
    list.innerHTML = `<div class="empty-state">
      <p class="empty-title">Queue is clear</p>
      <p class="empty-sub">No pending Google Voice inquiries right now. Tap <strong>+ Paste</strong> anytime to draft a reply with zero Google account activity.</p>
      <button class="btn primary sm" type="button" id="emptyPasteBtn">+ Paste Inquiry</button>
    </div>`;
    $('queueMoreWrap').classList.add('hidden');
    return;
  }
  const visible = items.slice(0, state.queueLimit);
  list.innerHTML = visible.map(rowHtml).join('');
  $('queueMoreWrap').classList.toggle('hidden', items.length <= state.queueLimit);
}

function renderDone() {
  const q = state.doneQuery.trim().toLowerCase();
  const items = state.clients.filter((c) => {
    if (triageStatusOf(c) !== 'done') return false;
    if (!q) return true;
    return [c.full_name, c.alias, c.phone_e164, c.phone_last4, c.last_message_text, c.summary_line]
      .some((v) => String(v || '').toLowerCase().includes(q));
  });
  const list = $('doneList');
  if (items.length === 0) {
    list.innerHTML = `<div class="empty-state">
      <p class="empty-title">Nothing here yet</p>
      <p class="empty-sub">Handled Google Voice inquiries appear here and can be reopened anytime.</p>
    </div>`;
    $('doneMoreWrap').classList.add('hidden');
    return;
  }
  const visible = items.slice(0, state.doneLimit);
  list.innerHTML = visible.map(rowHtml).join('');
  $('doneMoreWrap').classList.toggle('hidden', items.length <= state.doneLimit);
}

function renderRules() {
  const el = $('rulesList');
  if (!state.rules.length) {
    el.innerHTML = '<p class="helper-text">No custom rules saved yet.</p>';
  } else {
    el.innerHTML = state.rules.map((r) => `
      <div class="list-item">
        <span>${esc(r.rule_text)}</span>
        <button class="btn sm danger" type="button" data-del-rule="${esc(r.id)}">Remove</button>
      </div>
    `).join('');
  }

  const bEl = $('batchesList');
  const ready = state.curations.filter((c) => c.share_url).slice(0, 6);
  if (!ready.length) {
    bEl.innerHTML = '<p class="helper-text">No curated property batches ready yet.</p>';
  } else {
    bEl.innerHTML = ready.map((b) => {
      const label = [b.target_city, b.target_state].filter(Boolean).join(', ') || 'Property Batch';
      const cnt = b.verified_available_count ? `${b.verified_available_count} homes` : b.status;
      return `<div class="list-item">
        <div>
          <div style="font-weight:600">${esc(label)}</div>
          <div class="helper-text" style="margin-top:2px">${esc(cnt)}</div>
        </div>
        <div style="display:flex;gap:6px;flex-shrink:0">
          <button class="btn sm" type="button" data-copy-batch="${esc(b.share_url)}">Copy</button>
          <a class="btn sm" href="${esc(b.share_url)}" target="_blank" rel="noopener">Open</a>
        </div>
      </div>`;
    }).join('');
  }
  renderReminderControls();
  updateAccountLabels();
}

function renderReminderControls() {
  const s = state.reminders;
  if (!s) return;
  if ($('remEnabled')) $('remEnabled').checked = s.enabled !== false;
  if ($('remNudgeMin')) $('remNudgeMin').value = String(s.nudge_after_minutes || 30);
  if ($('remQuietEnabled')) $('remQuietEnabled').checked = s.quiet_hours_enabled !== false;
  if ($('remQuietStart')) $('remQuietStart').value = String(s.quiet_start_hour ?? 22);
  if ($('remQuietEnd')) $('remQuietEnd').value = String(s.quiet_end_hour ?? 8);
  if ($('remNotifyDrafts')) $('remNotifyDrafts').checked = s.notify_drafts !== false;
  if ($('remNotifyUnreplied')) $('remNotifyUnreplied').checked = s.notify_unreplied !== false;
  if ($('remNotifyBatches')) $('remNotifyBatches').checked = s.notify_batches !== false;
  if ($('remStatusNote')) {
    $('remStatusNote').textContent = s.enabled === false
      ? 'Paused'
      : (s.last_sent_at ? 'Last ' + relTime(s.last_sent_at) + ' ago' : 'Active');
  }
}

function updateAccountLabels() {
  $('accountEmailLabel').textContent = state.session?.user?.email || 'Stays signed in automatically';
  $('pinStateLabel').textContent = state.pinHash ? 'On' : 'Off';
  $('pinToggleBtn').textContent = state.pinHash ? 'Remove' : 'Set PIN';
  $('lockBtn').hidden = !state.pinHash;
  $('lastSyncLabel').textContent = state.lastSyncMs
    ? `Last synced ${relTime(new Date(state.lastSyncMs).toISOString())} ago`
    : 'Syncs only on open or pull';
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

// ── Action Briefing Sheet ────────────────────────────────────────────────────
function renderDetail(c) {
  if (!c) return;
  const status = triageStatusOf(c);
  const isDone = status === 'done';

  $('detailName').textContent = displayName(c);
  $('detailSub').textContent = displaySub(c);
  $('detailDoneBtn').textContent = isDone ? 'Reopen' : 'Done';
  $('sheetMarkDoneBtn').textContent = isDone ? 'Reopen' : 'Mark Done';

  const phone = c.phone_e164 || '';
  $('detailCallBtn').href = phone ? `tel:${encodeURIComponent(phone)}` : '#';
  $('detailCallBtn').classList.toggle('hidden', !phone);
  $('detailCopyNumBtn').disabled = !phone && !c.phone_last4;

  const factsCard = $('detailFactsCard');
  if (c.summary_line) {
    $('detailFacts').textContent = c.summary_line;
    factsCard.classList.remove('hidden');
  } else {
    factsCard.classList.add('hidden');
  }

  $('detailMsgText').textContent = c.last_message_text || 'No Google Voice message text yet.';
  $('detailMsgTime').textContent = relTime(c.last_message_at || c.created_at);

  const earlier = state.activeMessages.filter((m) => m.id !== c.last_message_id && m.status !== 'draft');
  const eWrap = $('earlierWrap');
  if (earlier.length > 0) {
    eWrap.classList.remove('hidden');
    $('toggleEarlierBtn').textContent = state.showEarlier ? 'Hide earlier' : `Show earlier (${earlier.length})`;
    const eList = $('earlierList');
    eList.classList.toggle('hidden', !state.showEarlier);
    if (state.showEarlier) {
      eList.innerHTML = earlier.slice(-10).map((m) => `
        <div class="earlier-item">
          <div class="earlier-meta">${m.sender === 'customer' ? 'Caller' : 'Reply'} · ${esc(relTime(m.created_at))}</div>
          ${esc(m.message_text || '')}
        </div>
      `).join('');
    }
  } else {
    eWrap.classList.add('hidden');
  }

  // Only populate draft box if empty or switching cards
  if (!$('draftInput').dataset.forId || $('draftInput').dataset.forId !== c.id) {
    $('draftInput').value = c.latest_draft_text || '';
    $('draftInput').dataset.forId = c.id;
    $('draftModelLabel').textContent = c.latest_draft_text ? 'Saved draft' : '';
  }
}

async function openDetail(id) {
  const c = state.clients.find((x) => x.id === id);
  if (!c) return;
  state.activeId = id;
  state.showEarlier = false;
  state.activeMessages = await getMessagesForCustomer(id);
  $('draftInput').dataset.forId = '';
  renderDetail(c);
  $('detailSheet').classList.remove('hidden');
}

function closeDetail() {
  state.activeId = null;
  $('detailSheet').classList.add('hidden');
}

async function toggleDoneForActive() {
  const c = state.clients.find((x) => x.id === state.activeId);
  if (!c) return;
  const currentlyDone = triageStatusOf(c) === 'done';
  const nextStatus = currentlyDone ? (c.latest_draft_text ? 'draft_ready' : 'needs_reply') : 'done';

  // Optimistic local update
  c.triage_status = nextStatus;
  c.needs_reply = !currentlyDone;
  c.last_message_status = currentlyDone ? 'received' : 'dismissed';
  await putOne('clients', c);
  updateCounts();
  renderActiveTab();
  closeDetail();
  toast(currentlyDone ? 'Moved back to Queue' : 'Marked done');

  if (!state.online) {
    const item = await enqueueOutbox(currentlyDone ? 'reopen' : 'dismiss', { customerId: c.id });
    state.outbox.push(item);
    updateStatusUi();
    return;
  }
  try {
    await apiFetch(`/api/assistant/customers/${encodeURIComponent(c.id)}/${currentlyDone ? 'reopen' : 'dismiss'}`, {
      method: 'POST',
      body: '{}',
    });
  } catch {
    const item = await enqueueOutbox(currentlyDone ? 'reopen' : 'dismiss', { customerId: c.id });
    state.outbox.push(item);
    updateStatusUi();
  }
}

async function generateDraftForActive() {
  const c = state.clients.find((x) => x.id === state.activeId);
  if (!c) return;
  if (!state.online) { toast('Connect to generate a draft'); return; }
  const msg = c.last_message_text || '';
  if (!msg) { toast('No message text to reply to'); return; }
  const btn = $('generateDraftBtn');
  btn.disabled = true;
  btn.textContent = 'Drafting...';
  try {
    const out = await apiFetch('/api/assistant/generate-reply', {
      method: 'POST',
      body: JSON.stringify({ customerId: c.id, incomingMessage: msg }),
    });
    const draft = out.draftText || '';
    $('draftInput').value = draft;
    $('draftInput').dataset.forId = c.id;
    $('draftModelLabel').textContent = out.modelUsed || 'Ready';
    c.latest_draft_text = draft;
    if (c.needs_reply) c.triage_status = 'draft_ready';
    await putOne('clients', c);
    renderActiveTab();
  } catch (err) {
    toast(err.message || 'Could not draft reply');
  } finally {
    btn.disabled = false;
    btn.textContent = 'Generate';
  }
}

async function applyCoach({ preset = '', instruction = '' } = {}) {
  const c = state.clients.find((x) => x.id === state.activeId);
  if (!c) return;
  if (!state.online) { toast('Connect to adjust replies'); return; }
  const currentDraft = $('draftInput').value.trim();
  const saveRule = $('coachSaveRule').checked;
  const btn = $('coachApplyBtn');
  btn.disabled = true;
  btn.textContent = '...';
  try {
    const out = await apiFetch('/api/assistant/coach', {
      method: 'POST',
      body: JSON.stringify({
        customerId: c.id,
        currentDraft,
        instruction,
        preset,
        saveRule,
      }),
    });
    if (out.draftText) {
      $('draftInput').value = out.draftText;
      $('draftModelLabel').textContent = out.modelUsed || 'Adjusted';
      c.latest_draft_text = out.draftText;
      await putOne('clients', c);
    }
    if (saveRule && out.savedRule) {
      state.rules.unshift(out.savedRule);
      await putOne('rules', out.savedRule);
      $('coachSaveRule').checked = false;
      toast('Reply updated & rule saved');
    } else {
      toast('Reply adjusted');
    }
    $('coachInput').value = '';
  } catch (err) {
    toast(err.message || 'Could not adjust reply');
  } finally {
    btn.disabled = false;
    btn.textContent = 'Apply';
  }
}

// ── PIN Lock ─────────────────────────────────────────────────────────────────
function renderPinDots() {
  document.querySelectorAll('#pinDots .pin-dot').forEach((d, i) => {
    d.classList.toggle('filled', i < state.pinBuf.length);
  });
}
function openPinModal(mode) {
  state.pinMode = mode;
  state.pinBuf = '';
  $('pinTitle').textContent = mode === 'set' ? 'Set 4-Digit PIN' : 'Enter PIN';
  $('pinSub').textContent = mode === 'set' ? 'Locks this device view only' : 'Unlock Choice GV';
  renderPinDots();
  $('pinModal').classList.remove('hidden');
}

// ── Events ───────────────────────────────────────────────────────────────────
function bindEvents() {
  // Tabs
  document.querySelectorAll('.tab-btn').forEach((b) => {
    b.addEventListener('click', () => {
      state.tab = b.dataset.tab;
      renderActiveTab();
    });
  });

  // Top bar
  $('refreshBtn').addEventListener('click', () => runSync(false));
  $('lockBtn').addEventListener('click', () => openPinModal('unlock'));
  $('quickPasteOpenBtn').addEventListener('click', () => {
    $('pasteText').value = '';
    $('pasteCaller').value = '';
    $('pasteSheet').classList.remove('hidden');
  });

  // Queue & Done delegation
  $('queueList').addEventListener('click', (e) => {
    if (e.target.closest('#emptyPasteBtn')) {
      $('pasteSheet').classList.remove('hidden');
      return;
    }
    const row = e.target.closest('[data-open-id]');
    if (row) openDetail(row.dataset.openId);
  });
  $('doneList').addEventListener('click', (e) => {
    const row = e.target.closest('[data-open-id]');
    if (row) openDetail(row.dataset.openId);
  });
  $('queueMoreBtn').addEventListener('click', () => { state.queueLimit += RENDER_PAGE; renderQueue(); });
  $('doneMoreBtn').addEventListener('click', () => { state.doneLimit += RENDER_PAGE; renderDone(); });
  $('doneSearch').addEventListener('input', (e) => { state.doneQuery = e.target.value; state.doneLimit = RENDER_PAGE; renderDone(); });

  // Simple pull-to-refresh (zero RAF loops)
  let pullStartY = 0;
  let pulling = false;
  const scroller = $('mainScroll');
  scroller.addEventListener('touchstart', (e) => {
    if (scroller.scrollTop <= 0 && e.touches.length === 1) {
      pullStartY = e.touches[0].clientY;
      pulling = true;
    }
  }, { passive: true });
  scroller.addEventListener('touchmove', (e) => {
    if (!pulling) return;
    if (e.touches[0].clientY - pullStartY > 64) {
      $('pullHint').classList.add('active');
    }
  }, { passive: true });
  scroller.addEventListener('touchend', () => {
    if ($('pullHint').classList.contains('active')) {
      $('pullHint').classList.remove('active');
      runSync(false);
    }
    pulling = false;
  }, { passive: true });

  // Detail Sheet
  $('detailCloseBtn').addEventListener('click', closeDetail);
  $('detailDoneBtn').addEventListener('click', toggleDoneForActive);
  $('sheetMarkDoneBtn').addEventListener('click', toggleDoneForActive);
  $('detailCopyNumBtn').addEventListener('click', async () => {
    const c = state.clients.find((x) => x.id === state.activeId);
    const num = c?.phone_e164 || c?.phone_last4 || '';
    if (await copyText(num)) toast('Number copied');
  });
  $('detailSmsBtn').addEventListener('click', () => {
    const c = state.clients.find((x) => x.id === state.activeId);
    if (!c?.phone_e164) { toast('No phone number saved'); return; }
    window.location.href = `sms:${encodeURIComponent(c.phone_e164)}`;
  });
  $('toggleEarlierBtn').addEventListener('click', () => {
    state.showEarlier = !state.showEarlier;
    const c = state.clients.find((x) => x.id === state.activeId);
    if (c) renderDetail(c);
  });
  $('generateDraftBtn').addEventListener('click', generateDraftForActive);
  $('copyOnlyBtn').addEventListener('click', async () => {
    if (await copyText($('draftInput').value)) toast('Reply copied');
    else toast('Nothing to copy');
  });
  $('copyOpenGvBtn').addEventListener('click', async () => {
    const text = $('draftInput').value.trim();
    if (!text) { toast('Draft a reply first'); return; }
    await copyText(text);
    toast('Copied — opening Google Voice');
    setTimeout(() => { window.location.href = GV_APP_URL; }, 180);
  });
  document.querySelectorAll('.preset-btn').forEach((b) => {
    b.addEventListener('click', () => applyCoach({ preset: b.dataset.preset }));
  });
  $('coachApplyBtn').addEventListener('click', () => {
    const txt = $('coachInput').value.trim();
    if (!txt) { toast('Type how to adjust the reply'); return; }
    applyCoach({ instruction: txt });
  });

  // Quick Paste Sheet
  $('pasteCloseBtn').addEventListener('click', () => $('pasteSheet').classList.add('hidden'));
  $('pasteClipBtn').addEventListener('click', async () => {
    try {
      const txt = await navigator.clipboard.readText();
      if (txt) { $('pasteText').value = txt; toast('Pasted'); }
      else toast('Clipboard is empty');
    } catch {
      toast('Tap inside the box and choose Paste');
    }
  });
  $('pasteDraftBtn').addEventListener('click', async () => {
    if (!state.online) { toast('Connect to draft from pasted text'); return; }
    const text = $('pasteText').value.trim();
    if (!text) { toast('Paste a Google Voice message first'); return; }
    const caller = $('pasteCaller').value.trim();
    const btn = $('pasteDraftBtn');
    btn.disabled = true;
    btn.textContent = 'Drafting...';
    try {
      const body = { text };
      if (caller) {
        if (/\d{4}/.test(caller)) body.phone = caller;
        else body.alias = caller;
      }
      const out = await apiFetch('/api/assistant/quick-draft', {
        method: 'POST',
        body: JSON.stringify(body),
      });
      $('pasteSheet').classList.add('hidden');
      await runSync(false);
      if (out.customer_id) {
        await openDetail(out.customer_id);
        if (out.draft) $('draftInput').value = out.draft;
      }
      toast('Draft ready');
    } catch (err) {
      toast(err.message || 'Could not draft reply');
    } finally {
      btn.disabled = false;
      btn.textContent = 'Draft Reply';
    }
  });

  // Rules & Settings
  $('addRuleBtn').addEventListener('click', async () => {
    const txt = $('newRuleInput').value.trim();
    if (!txt) return;
    $('newRuleInput').value = '';
    if (!state.online) {
      const item = await enqueueOutbox('add_rule', { rule_text: txt, category: 'tone' });
      state.outbox.push(item);
      updateStatusUi();
      toast('Rule queued offline');
      return;
    }
    try {
      const out = await apiFetch('/api/assistant/rules', {
        method: 'POST',
        body: JSON.stringify({ rule_text: txt, category: 'tone' }),
      });
      if (out.rule) {
        state.rules.unshift(out.rule);
        await putOne('rules', out.rule);
        renderRules();
      }
      toast('Rule saved');
    } catch (err) {
      toast(err.message || 'Could not save rule');
    }
  });
  $('rulesList').addEventListener('click', async (e) => {
    const b = e.target.closest('[data-del-rule]');
    if (!b) return;
    const id = b.dataset.delRule;
    state.rules = state.rules.filter((r) => r.id !== id);
    await deleteOne('rules', id);
    renderRules();
    if (!state.online) {
      const item = await enqueueOutbox('delete_rule', { id });
      state.outbox.push(item);
      updateStatusUi();
      return;
    }
    apiFetch(`/api/assistant/rules/${encodeURIComponent(id)}`, { method: 'DELETE' }).catch(() => {});
  });
  $('batchesList').addEventListener('click', async (e) => {
    const b = e.target.closest('[data-copy-batch]');
    if (!b) return;
    if (await copyText(b.dataset.copyBatch)) toast('Batch link copied');
  });

  $('enablePushBtn').addEventListener('click', () => enableWebPush().catch((e) => toast(e.message || 'Push failed')));
  $('testPushBtn').addEventListener('click', async () => {
    try {
      const out = await apiFetch('/api/assistant/push/test', { method: 'POST', body: '{}' });
      toast(out.sent > 0 ? `Sent test alert (${out.sent})` : 'No active alert subscription — tap Enable first');
    } catch (e) {
      toast(e.message || 'Test failed');
    }
  });
  $('pinToggleBtn').addEventListener('click', async () => {
    if (state.pinHash) {
      state.pinHash = null;
      await setMeta('pin_hash', null);
      updateAccountLabels();
      toast('PIN removed');
    } else {
      openPinModal('set');
    }
  });
  $('remSaveBtn')?.addEventListener('click', async () => {
    if (!state.online) { toast('Connect to save reminder settings'); return; }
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
    const btn = $('remSaveBtn');
    btn.disabled = true;
    try {
      const out = await apiFetch('/api/assistant/reminders', { method: 'PUT', body: JSON.stringify(patch) });
      if (out.settings) {
        state.reminders = out.settings;
        await setMeta('reminder_settings', out.settings);
        renderReminderControls();
      }
      toast('Reminder settings saved');
    } catch (err) {
      toast(err.message || 'Could not save');
    } finally {
      btn.disabled = false;
    }
  });
  $('remPreviewBtn')?.addEventListener('click', async () => {
    if (!state.online) { toast('Connect to send summary'); return; }
    const btn = $('remPreviewBtn');
    btn.disabled = true;
    try {
      const out = await apiFetch('/api/assistant/reminders/check', {
        method: 'POST',
        body: JSON.stringify({ reason: 'manual', force: true }),
      });
      if (out.sent) toast('Summary alert sent');
      else if (out.reason === 'nothing_pending') toast('Nothing pending right now');
      else toast('Enable Lock-Screen Alerts below first');
    } catch (err) {
      toast(err.message || 'Could not send summary');
    } finally {
      btn.disabled = false;
    }
  });
  $('forceResyncBtn').addEventListener('click', () => runSync(true));
  $('signOutBtn').addEventListener('click', async () => {
    await setMeta('sb_session', null);
    if (state.sb) await state.sb.auth.signOut().catch(() => {});
    state.session = null;
    $('authModal').classList.remove('hidden');
  });

  // Auth form
  $('authForm').addEventListener('submit', async (e) => {
    e.preventDefault();
    if (!state.sb) return;
    $('authError').textContent = '';
    const btn = $('authSubmitBtn');
    btn.disabled = true;
    btn.textContent = 'Signing in...';
    try {
      const { data, error } = await state.sb.auth.signInWithPassword({
        email: $('authEmail').value.trim(),
        password: $('authPassword').value,
      });
      if (error || !data?.session) throw new Error(error?.message || 'Sign-in failed');
      state.session = data.session;
      await backupSession(data.session);
      $('authModal').classList.add('hidden');
      $('authPassword').value = '';
      runSync(true);
    } catch (err) {
      $('authError').textContent = err.message || 'Sign-in failed';
    } finally {
      btn.disabled = false;
      btn.textContent = 'Sign In';
    }
  });

  // PIN keypad
  document.querySelectorAll('.pin-key').forEach((k) => {
    k.addEventListener('click', async () => {
      const v = k.dataset.pin;
      if (v === 'cancel') {
        if (state.pinMode === 'set') $('pinModal').classList.add('hidden');
        return;
      }
      if (v === 'del') { state.pinBuf = state.pinBuf.slice(0, -1); renderPinDots(); return; }
      if (state.pinBuf.length >= 4) return;
      state.pinBuf += v;
      renderPinDots();
      if (state.pinBuf.length === 4) {
        const h = await sha256(state.pinBuf);
        if (state.pinMode === 'set') {
          state.pinHash = h;
          await setMeta('pin_hash', h);
          $('pinModal').classList.add('hidden');
          updateAccountLabels();
          toast('PIN enabled');
        } else if (h === state.pinHash) {
          $('pinModal').classList.add('hidden');
        } else {
          state.pinBuf = '';
          renderPinDots();
          toast('Wrong PIN');
        }
      }
    });
  });

  // Network & visibility — zero timers, zero background sockets
  window.addEventListener('online', () => { state.online = true; updateStatusUi(); runSync(false); });
  window.addEventListener('offline', () => { state.online = false; updateStatusUi(); });
  document.addEventListener('visibilitychange', () => {
    if (document.visibilityState === 'visible' && state.online && state.session) {
      if (Date.now() - state.lastSyncMs > VISIBILITY_SYNC_COOLDOWN_MS) {
        runSync(false);
      }
    }
  });
}

// ── Boot (instant local render first, network second) ────────────────────────
async function boot() {
  bindEvents();

  if ('serviceWorker' in navigator) {
    let reloaded = false;
    navigator.serviceWorker.addEventListener('controllerchange', () => {
      if (reloaded) return;
      reloaded = true;
      window.location.reload();
    });
    navigator.serviceWorker.register('/copilot/sw.js', { scope: '/copilot/', updateViaCache: 'none' })
      .then((reg) => reg.update().catch(() => {}))
      .catch(() => {});
    navigator.serviceWorker.addEventListener('message', (ev) => {
      if (ev.data?.type === 'copilot:open-url' && ev.data.url) {
        const u = new URL(ev.data.url, window.location.origin);
        const tab = u.searchParams.get('tab');
        const cid = u.searchParams.get('customer');
        if (tab && ['queue', 'done', 'rules'].includes(tab)) { state.tab = tab; renderActiveTab(); }
        if (cid) openDetail(cid);
        runSync(false);
      }
    });
  }

  await openCopilotDB();
  const [clients, curations, rules, outbox, pinHash, lastSyncMs, reminderCache] = await Promise.all([
    getAll('clients'),
    getAll('curations'),
    getAll('rules'),
    getAll('outbox'),
    getMeta('pin_hash', null),
    getMeta('last_sync_ms', 0),
    getMeta('reminder_settings', null),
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

  // Deep-link from push alert
  const qp = new URLSearchParams(window.location.search);
  const qTab = qp.get('tab');
  if (qTab && ['queue', 'done', 'rules'].includes(qTab)) { state.tab = qTab; renderActiveTab(); }
  if (qp.get('customer')) openDetail(qp.get('customer'));

  // Init Supabase Auth with permanent IndexedDB backup (zero Realtime sockets!)
  const cfg = window.CP_CONFIG || window.CONFIG;
  if (cfg?.SUPABASE_URL && cfg?.SUPABASE_ANON_KEY && window.supabase?.createClient) {
    state.sb = window.supabase.createClient(cfg.SUPABASE_URL, cfg.SUPABASE_ANON_KEY, {
      auth: {
        persistSession: true,
        autoRefreshToken: true,
        detectSessionInUrl: false,
        storageKey: 'choice-copilot-auth',
      },
    });
    state.sb.auth.onAuthStateChange((_ev, sess) => {
      if (sess) {
        state.session = sess;
        backupSession(sess);
      }
    });
    const { data } = await state.sb.auth.getSession();
    state.session = data?.session || null;

    if (!state.session) {
      const backup = await getMeta('sb_session', null);
      if (backup?.refresh_token) {
        if (state.online) {
          const restored = await state.sb.auth.setSession({
            access_token: backup.access_token || '',
            refresh_token: backup.refresh_token,
          }).catch(() => ({ data: { session: null } }));
          if (restored?.data?.session) {
            state.session = restored.data.session;
            await backupSession(state.session);
          }
        } else {
          state.session = backup;
        }
      }
    } else {
      await backupSession(state.session);
    }

    if (!state.session) {
      if (state.online) $('authModal').classList.remove('hidden');
    } else {
      updateAccountLabels();
      await ensureFreshSession(false);
      runSync(false);
    }
  }
}

boot();
