// Choice Copilot — Lightweight Offline-First Local-First iPhone Pocket Workspace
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

const SITE_BASE = 'https://choice-properties-site.pages.dev';

const state = {
  sb: null,
  session: null,
  tab: 'action',
  stageFilter: 'all',
  search: '',
  clients: [],
  curations: [],
  rules: [],
  outbox: [],
  counts: {},
  vapidPublicKey: null,
  activeCustomerId: null,
  activeCustomerDetail: null,
  draftDirty: false,
  online: navigator.onLine,
  syncing: false,
  realtimeChannel: null,
  pinBuffer: '',
  pinHash: null,
  locked: false,
};

const $ = (id) => document.getElementById(id);

function esc(str) {
  return String(str ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

function toast(msg, ms = 2400) {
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

async function copyClipboard(text) {
  const clean = String(text || '').trim();
  if (!clean) return false;
  try {
    if (navigator.clipboard && navigator.clipboard.writeText) {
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

async function sha256Hex(str) {
  const buf = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(String(str)));
  return Array.from(new Uint8Array(buf)).map((b) => b.toString(16).padStart(2, '0')).join('');
}

function stageBadgeHtml(stage) {
  const map = {
    needs_reply: ['Needs Reply', 'red'],
    curation_ready: ['Batch Ready', 'amber'],
    paid_review: ['Paid Review', 'green'],
    lease_pending: ['Lease Pending', 'blue'],
    app_unpaid: ['Unpaid App', 'amber'],
    scraping: ['Scraping...', 'blue'],
    follow_up: ['Follow-Up', 'blue'],
    active: ['Active', ''],
  };
  const [label, cls] = map[stage] || ['Active', ''];
  return `<span class="badge ${cls}">${esc(label)}</span>`;
}

function clientName(c) {
  if (!c) return 'Unknown Client';
  return c.full_name || c.alias || (c.phone_last4 ? `Client *${c.phone_last4}` : 'Prospect');
}

function updateConnectionUi() {
  const dot = $('connDot');
  const pill = $('syncPill');
  const qLen = state.outbox.length;
  if (!state.online) {
    dot.className = 'brand-dot offline';
    pill.className = qLen ? 'sync-pill queued' : 'sync-pill offline';
    pill.textContent = qLen ? `Offline · ${qLen} queued` : 'Offline';
  } else if (state.syncing) {
    dot.className = 'brand-dot syncing';
    pill.className = 'sync-pill';
    pill.textContent = 'Syncing...';
  } else if (qLen > 0) {
    dot.className = 'brand-dot syncing';
    pill.className = 'sync-pill queued';
    pill.textContent = `Queued (${qLen})`;
  } else {
    dot.className = 'brand-dot';
    pill.className = 'sync-pill';
    pill.textContent = 'Live';
  }
}

function updateBadges() {
  const needsReply = state.clients.filter((c) => c.workflow_stage === 'needs_reply').length;
  const curReady = state.curations.filter((c) => c.status === 'pending_approval').length;
  const actionTotal =
    needsReply +
    curReady +
    state.clients.filter((c) => ['paid_review', 'lease_pending', 'app_unpaid'].includes(c.workflow_stage)).length;

  const setB = (id, n) => {
    const el = $(id);
    if (!el) return;
    if (n > 0) {
      el.textContent = String(n > 99 ? '99+' : n);
      el.classList.remove('hidden');
    } else {
      el.classList.add('hidden');
    }
  };
  setB('badgeAction', actionTotal);
  setB('badgeChats', needsReply);
  setB('badgeCurations', curReady);
}

async function persistSessionBackup(session) {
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

async function ensureFreshSession(forceRefresh = false) {
  if (!state.sb) return state.session;
  const nowSec = Math.floor(Date.now() / 1000);
  const expSec = Number(state.session?.expires_at || 0);
  const needsRefresh = forceRefresh || !state.session?.access_token || (expSec && expSec - nowSec < 300);
  if (!needsRefresh) return state.session;
  if (!state.online) return state.session;

  try {
    const refreshToken = state.session?.refresh_token || (await getMeta('sb_session', null))?.refresh_token;
    const { data, error } = refreshToken
      ? await state.sb.auth.refreshSession({ refresh_token: refreshToken })
      : await state.sb.auth.refreshSession();
    if (!error && data?.session) {
      state.session = data.session;
      await persistSessionBackup(data.session);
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
  const headers = {
    'Content-Type': 'application/json',
    Authorization: `Bearer ${token}`,
    ...(opts.headers || {}),
  };
  const res = await fetch(path, { ...opts, headers });
  if (res.status === 401 && !_retried && state.online) {
    const refreshed = await ensureFreshSession(true);
    if (refreshed?.access_token) {
      return apiFetch(path, opts, true);
    }
    $('authModal').classList.remove('hidden');
  } else if (res.status === 403) {
    toast('Admin permission required for this account');
  }
  const data = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(data.error || `HTTP ${res.status}`);
  return data;
}

// ── Renderers ───────────────────────────────────────────────────────────────

function matchesSearch(c) {
  const q = state.search.trim().toLowerCase();
  if (!q) return true;
  const hay = [
    c.full_name,
    c.alias,
    c.phone_last4,
    c.contact_info,
    c.target_city,
    c.linked_app_id,
    c.matched_app_id,
    c.last_message_text,
    c.client_cue,
  ].filter(Boolean).join(' ').toLowerCase();
  return hay.includes(q);
}

function renderActionTab(feed) {
  const actionClients = state.clients
    .filter((c) => ['needs_reply', 'curation_ready', 'paid_review', 'lease_pending', 'app_unpaid', 'follow_up'].includes(c.workflow_stage))
    .filter(matchesSearch);

  const readyCurations = state.curations.filter((cur) => cur.status === 'pending_approval' || cur.status === 'scraping');

  if (actionClients.length === 0 && readyCurations.length === 0) {
    feed.innerHTML = '<div class="empty-state">All caught up. Zero pending replies or unreviewed batches right now.</div>';
    return;
  }

  let html = '';

  if (readyCurations.length > 0) {
    html += '<div style="font-size:12px;font-weight:700;color:#94a3b8;margin:2px 2px 8px">CURATED BATCHES FOR REVIEW</div>';
    for (const cur of readyCurations.slice(0, 6)) {
      const shareHref = cur.share_url || (cur.share_token ? `${SITE_BASE}/listings.html#share=${encodeURIComponent(cur.share_token)}` : '');
      const statusBadge = cur.status === 'pending_approval'
        ? '<span class="badge amber">Batch Ready</span>'
        : '<span class="badge blue">Scraping...</span>';
      html += `
        <div class="row-card">
          <div class="row-top">
            <div class="row-name">${esc(cur.target_city || 'Market')} ${cur.target_beds ? esc(cur.target_beds) + 'BR' : ''} ${statusBadge}</div>
            <div class="row-time">${relTime(cur.updated_at)}</div>
          </div>
          <div class="badge-row">
            <span class="badge">${esc(cur.verified_available_count || (cur.candidate_property_ids || []).length)} homes</span>
            ${cur.client_cue ? `<span class="badge blue">${esc(cur.client_cue)}</span>` : ''}
            ${cur.publish_max_rent ? `<span class="badge">≤ $${esc(cur.publish_max_rent)}/mo</span>` : ''}
          </div>
          <div class="btn-row">
            ${shareHref ? `<a class="btn sm" href="${esc(shareHref)}" target="_blank" rel="noopener">🌐 View in Browser</a>` : ''}
            ${cur.status === 'pending_approval' && cur.draft_client_message ? `<button class="btn sm green" data-approve-cur="${esc(cur.id)}">📋 Approve & Copy GV</button>` : ''}
          </div>
        </div>
      `;
    }
  }

  if (actionClients.length > 0) {
    html += '<div style="font-size:12px;font-weight:700;color:#94a3b8;margin:10px 2px 8px">PRIORITY CLIENT ACTIONS</div>';
    for (const c of actionClients) {
      html += `
        <div class="row-card" data-open-chat="${esc(c.id)}">
          <div class="row-top">
            <div class="row-name">
              ${c.needs_reply ? '<span class="unread-dot"></span>' : ''}
              <span>${esc(clientName(c))}</span>
            </div>
            <div class="row-time">${relTime(c.last_message_at || c.last_activity_at || c.updated_at)}</div>
          </div>
          <div class="badge-row">
            ${stageBadgeHtml(c.workflow_stage)}
            ${c.target_city ? `<span class="badge">${esc(c.target_city)}</span>` : ''}
            ${c.max_budget ? `<span class="badge">$${esc(c.max_budget)}</span>` : ''}
            ${c.matched_app_id ? `<span class="badge green">${esc(c.matched_app_id)}</span>` : ''}
          </div>
          ${c.last_message_text ? `<div class="row-preview">${esc(c.last_message_text)}</div>` : ''}
        </div>
      `;
    }
  }
  feed.innerHTML = html;
}

function renderChatsTab(feed) {
  const list = state.clients
    .filter((c) => c.last_message_text || c.total_messages > 0 || c.needs_reply)
    .filter(matchesSearch)
    .sort((a, b) => {
      if (a.needs_reply !== b.needs_reply) return a.needs_reply ? -1 : 1;
      return new Date(b.last_message_at || b.updated_at || 0).getTime() - new Date(a.last_message_at || a.updated_at || 0).getTime();
    });

  if (list.length === 0) {
    feed.innerHTML = '<div class="empty-state">No synced chats match your search.</div>';
    return;
  }

  feed.innerHTML = list.map((c) => `
    <div class="row-card" data-open-chat="${esc(c.id)}">
      <div class="row-top">
        <div class="row-name">
          ${c.needs_reply ? '<span class="unread-dot"></span>' : ''}
          <span>${esc(clientName(c))}</span>
        </div>
        <div class="row-time">${relTime(c.last_message_at || c.updated_at)}</div>
      </div>
      <div class="badge-row">
        ${stageBadgeHtml(c.workflow_stage)}
        ${c.last_channel ? `<span class="badge">${esc(c.last_channel)}</span>` : ''}
        ${c.client_cue ? `<span class="badge blue">${esc(c.client_cue)}</span>` : ''}
      </div>
      <div class="row-preview">${esc(c.last_message_text || 'Tap to view conversation & AI draft')}</div>
    </div>
  `).join('');
}

function renderClientsTab(feed) {
  const list = state.clients
    .filter((c) => state.stageFilter === 'all' || c.workflow_stage === state.stageFilter)
    .filter(matchesSearch);

  if (list.length === 0) {
    feed.innerHTML = '<div class="empty-state">No clients match this stage filter.</div>';
    return;
  }

  feed.innerHTML = list.map((c) => `
    <div class="row-card" data-open-client="${esc(c.id)}">
      <div class="row-top">
        <div class="row-name">
          <span>${esc(clientName(c))}</span>
          ${c.phone_last4 ? `<span class="badge">*${esc(c.phone_last4)}</span>` : ''}
        </div>
        <span class="badge blue">Score ${esc(c.priority_score || 0)}</span>
      </div>
      <div class="badge-row">
        ${stageBadgeHtml(c.workflow_stage)}
        ${c.target_city ? `<span class="badge">${esc(c.target_city)}</span>` : ''}
        ${c.target_beds ? `<span class="badge">${esc(c.target_beds)} bd</span>` : ''}
        ${c.max_budget ? `<span class="badge">≤ $${esc(c.max_budget)}</span>` : ''}
        ${c.client_cue ? `<span class="badge amber">${esc(c.client_cue)}</span>` : ''}
        ${c.matched_app_id ? `<span class="badge green">${esc(c.matched_app_id)} · ${esc(c.app_payment_status || 'unpaid')}</span>` : ''}
      </div>
      ${c.latest_note_text ? `<div class="row-preview">📝 ${esc(c.latest_note_text)}</div>` : ''}
    </div>
  `).join('');
}

function renderCurationsTab(feed) {
  const q = state.search.trim().toLowerCase();
  const list = state.curations.filter((cur) => {
    if (!q) return true;
    const hay = [cur.target_city, cur.target_state, cur.client_cue, cur.status, cur.draft_client_message].filter(Boolean).join(' ').toLowerCase();
    return hay.includes(q);
  });

  if (list.length === 0) {
    feed.innerHTML = '<div class="empty-state">No curated batches found.</div>';
    return;
  }

  feed.innerHTML = list.map((cur) => {
    const shareHref = cur.share_url || (cur.share_token ? `${SITE_BASE}/listings.html#share=${encodeURIComponent(cur.share_token)}` : '');
    const client = state.clients.find((c) => c.id === cur.customer_id);
    const scores = Array.isArray(cur.candidate_scores) ? cur.candidate_scores : [];
    const tier1 = scores.filter((s) => s.owner_tier === 'explicit_owner_landlord').length;
    const stCls = cur.status === 'pending_approval' ? 'amber' : (cur.status === 'scraping' ? 'blue' : 'green');

    return `
      <div class="row-card">
        <div class="row-top">
          <div class="row-name">${esc(client ? clientName(client) : (cur.target_city || 'Curated Batch'))}</div>
          <span class="badge ${stCls}">${esc(cur.status)}</span>
        </div>
        <div class="badge-row">
          <span class="badge">${esc(cur.target_city || '')}, ${esc(cur.target_state || '')}</span>
          ${cur.target_beds ? `<span class="badge">${esc(cur.target_beds)}+ bd</span>` : ''}
          ${cur.publish_max_rent ? `<span class="badge">≤ $${esc(cur.publish_max_rent)}</span>` : ''}
          <span class="badge green">${esc(cur.verified_available_count || (cur.candidate_property_ids || []).length)} homes</span>
          ${tier1 > 0 ? `<span class="badge blue">${tier1} Owner/Landlord</span>` : ''}
        </div>
        ${cur.draft_client_message ? `<div class="row-preview">${esc(cur.draft_client_message)}</div>` : ''}
        <div class="btn-row">
          ${shareHref ? `<a class="btn sm" href="${esc(shareHref)}" target="_blank" rel="noopener">🌐 View Batch in Browser</a>` : ''}
          ${cur.draft_client_message ? `<button class="btn sm green" data-approve-cur="${esc(cur.id)}">${cur.status === 'pending_approval' ? '✓ Approve & Copy GV' : '📋 Copy GV Invite'}</button>` : ''}
          ${cur.status === 'scraping' ? `<button class="btn sm primary" data-sync-cur="${esc(cur.id)}">↻ Check Scrape</button>` : ''}
        </div>
      </div>
    `;
  }).join('');
}

function renderActiveTab() {
  const chips = $('stageChips');
  if (chips) {
    chips.classList.toggle('hidden', state.tab !== 'clients');
  }
  document.querySelectorAll('.nav-tab').forEach((btn) => {
    btn.classList.toggle('active', btn.dataset.tab === state.tab);
  });
  const feed = $('mainFeed');
  if (!feed) return;
  if (state.tab === 'action') renderActionTab(feed);
  else if (state.tab === 'chats') renderChatsTab(feed);
  else if (state.tab === 'clients') renderClientsTab(feed);
  else renderCurationsTab(feed);
}

// ── Thread View & AI Coaching ───────────────────────────────────────────────

async function openThread(customerId) {
  state.activeCustomerId = customerId;
  state.draftDirty = false;
  const c = state.clients.find((x) => x.id === customerId) || { id: customerId };

  $('threadName').textContent = clientName(c);
  $('threadSub').textContent = [
    c.target_city,
    c.target_beds ? `${c.target_beds}bd` : null,
    c.max_budget ? `≤$${c.max_budget}` : null,
    c.workflow_stage,
  ].filter(Boolean).join(' · ') || 'Synced profile';

  $('memSummaryLine').textContent = `Memory: ${c.client_cue || 'standard'} ${c.matched_app_id ? '· App ' + c.matched_app_id : ''} ${c.note_count ? '· ' + c.note_count + ' notes' : ''}`;
  $('memDetailsBody').innerHTML = [
    c.contact_info ? `<div><strong>Contact:</strong> ${esc(c.contact_info)}</div>` : '',
    c.credit_concerns ? `<div><strong>Credit:</strong> ${esc(c.credit_concerns)}</div>` : '',
    c.eviction_history ? `<div><strong>History:</strong> ${esc(c.eviction_history)}</div>` : '',
    c.income_notes ? `<div><strong>Income:</strong> ${esc(c.income_notes)}</div>` : '',
    c.latest_note_text ? `<div><strong>Latest Note:</strong> ${esc(c.latest_note_text)}</div>` : '',
    c.share_url ? `<div><a href="${esc(c.share_url)}" target="_blank" rel="noopener" style="color:#60a5fa">Open Curated Batch Link →</a></div>` : '',
    `<div class="btn-row" style="margin-top:8px">
      ${c.phone_e164 ? `<a class="btn sm" href="tel:${esc(c.phone_e164)}">📞 Call</a><a class="btn sm" href="sms:${esc(c.phone_e164)}">💬 SMS</a>` : ''}
      ${c.contact_info ? `<button class="btn sm" id="copyContactBtn">📋 Copy Contact</button>` : ''}
      ${c.needs_reply ? `<button class="btn sm" id="dismissThreadBtn">✓ Mark Done</button>` : ''}
    </div>`,
  ].filter(Boolean).join('');
  const ccBtn = $('copyContactBtn');
  if (ccBtn) ccBtn.onclick = async () => { await copyClipboard(c.contact_info); toast('Contact copied!'); };
  const dmBtn = $('dismissThreadBtn');
  if (dmBtn) dmBtn.onclick = async () => {
    const idx = state.clients.findIndex((x) => x.id === customerId);
    if (idx >= 0) {
      state.clients[idx] = { ...state.clients[idx], needs_reply: false, workflow_stage: 'active' };
      await putOne('clients', state.clients[idx]);
      updateBadges();
      renderActiveTab();
    }
    if (state.online) {
      apiFetch(`/api/assistant/customers/${encodeURIComponent(customerId)}/dismiss`, { method: 'POST', body: '{}' }).catch(() => {});
    }
    toast('Marked as handled');
    $('threadBackBtn').click();
  };

  $('threadView').classList.add('open');
  $('threadView').setAttribute('aria-hidden', 'false');

  // 1. Instant local IndexedDB render
  const cachedMsgs = await getMessagesForCustomer(customerId);
  renderBubbles(cachedMsgs);

  // 2. Background hydrate full thread + AI draft if online
  if (state.online && state.session) {
    try {
      const detail = await apiFetch(`/api/assistant/customers/${encodeURIComponent(customerId)}`);
      if (detail?.customer) {
        const msgs = Array.isArray(detail.customer.messages) ? detail.customer.messages : [];
        if (msgs.length) {
          await putMany('messages', msgs, false);
          if (state.activeCustomerId === customerId) renderBubbles(msgs);
        }
        const lastInbound = [...msgs].reverse().find((m) => m.sender === 'customer');
        if (!state.draftDirty && !$('draftTextarea').value.trim()) {
          const reply = await apiFetch('/api/assistant/generate-reply', {
            method: 'POST',
            body: JSON.stringify({
              customerId,
              incomingMessage: lastInbound?.message_text || 'Checking on rental options',
            }),
          });
          if (reply?.draftText && state.activeCustomerId === customerId && !state.draftDirty) {
            $('draftTextarea').value = reply.draftText;
          }
        }
      }
    } catch {}
  }
}

function renderBubbles(msgs) {
  const sc = $('messagesScroll');
  if (!sc) return;
  if (!msgs || msgs.length === 0) {
    sc.innerHTML = '<div class="empty-state" style="padding:24px">No synced messages yet for this client.</div>';
    return;
  }
  sc.innerHTML = msgs.map((m) => {
    const cls = m.sender === 'customer' ? 'in' : 'out';
    return `
      <div class="bubble ${cls}">
        <div>${esc(m.message_text)}</div>
        <div class="bubble-meta">${esc(m.channel || 'sms')} · ${relTime(m.created_at)}</div>
      </div>
    `;
  }).join('');
  sc.scrollTop = sc.scrollHeight;
}

async function runTwist({ preset = '', instruction = '' }) {
  const cid = state.activeCustomerId;
  if (!cid) return;
  if (!state.online) {
    toast('Offline — AI twist needs signal, or edit text directly.');
    return;
  }
  const currentDraft = $('draftTextarea').value.trim();
  const saveRule = $('saveRuleCheck').checked;
  const btn = $('twistGoBtn');
  btn.disabled = true;
  btn.textContent = '...';
  try {
    const res = await apiFetch('/api/assistant/coach', {
      method: 'POST',
      body: JSON.stringify({
        customerId: cid,
        currentDraft,
        instruction,
        preset,
        saveRule,
      }),
    });
    if (res?.draftText) {
      $('draftTextarea').value = res.draftText;
      state.draftDirty = true;
    }
    if (res?.savedRule) {
      state.rules.unshift(res.savedRule);
      await putOne('rules', res.savedRule);
      $('saveRuleCheck').checked = false;
      $('twistInput').value = '';
      toast('Reply twisted & permanent rule saved');
    } else {
      toast('Draft updated');
    }
  } catch (err) {
    toast(err.message || 'Twist failed');
  } finally {
    btn.disabled = false;
    btn.textContent = 'Twist';
  }
}

async function logSentMessage(customerId, messageText) {
  const clean = String(messageText || '').trim();
  if (!clean) return;
  const localMsg = {
    id: 'local_' + Date.now(),
    customer_id: customerId,
    sender: 'assistant',
    channel: 'google_voice',
    message_text: clean,
    status: 'sent',
    created_at: new Date().toISOString(),
  };
  await putOne('messages', localMsg);
  if (state.activeCustomerId === customerId) {
    const msgs = await getMessagesForCustomer(customerId);
    renderBubbles(msgs);
  }
  // Optimistically mark client replied
  const idx = state.clients.findIndex((c) => c.id === customerId);
  if (idx >= 0) {
    state.clients[idx] = {
      ...state.clients[idx],
      needs_reply: false,
      last_sender: 'assistant',
      last_message_text: clean,
      last_message_at: localMsg.created_at,
      workflow_stage: state.clients[idx].workflow_stage === 'needs_reply' ? 'active' : state.clients[idx].workflow_stage,
    };
    await putOne('clients', state.clients[idx]);
    updateBadges();
    renderActiveTab();
  }

  if (state.online) {
    try {
      await apiFetch(`/api/assistant/customers/${encodeURIComponent(customerId)}/messages`, {
        method: 'POST',
        body: JSON.stringify({ sender: 'assistant', channel: 'google_voice', message_text: clean, status: 'sent' }),
      });
      toast('Logged sent message');
      return;
    } catch {}
  }
  await enqueueOutbox('log_sent', { customerId, message_text: clean });
  await refreshOutbox();
  toast('Saved offline — will sync automatically');
}

// ── Client Detail & Voice Note ──────────────────────────────────────────────

async function openClientDetail(customerId) {
  state.activeCustomerDetail = customerId;
  const c = state.clients.find((x) => x.id === customerId);
  if (!c) return;

  $('cdName').textContent = clientName(c);
  $('cdStage').textContent = `${c.workflow_stage || 'active'} · Priority ${c.priority_score || 0}`;
  $('clientDetailView').classList.add('open');
  $('clientDetailView').setAttribute('aria-hidden', 'false');

  const body = $('cdBody');
  const shareUrl = c.share_url || (c.share_token ? `${SITE_BASE}/listings.html#share=${encodeURIComponent(c.share_token)}` : '');
  body.innerHTML = `
    <div class="row-card">
      <div style="font-weight:700;font-size:14px">Stored Client Memory</div>
      <div style="font-size:13px;color:#cbd5e1;line-height:1.6">
        <div><strong>Contact:</strong> ${esc(c.contact_info || c.phone_e164 || c.email_lower || 'N/A')}</div>
        <div><strong>Target:</strong> ${esc(c.target_city || 'Any city')} · ${esc(c.target_beds || '?')} bd · ≤ $${esc(c.max_budget || '?')}</div>
        <div><strong>Situation Cue:</strong> ${esc(c.client_cue || 'default')}</div>
        <div><strong>Application:</strong> ${esc(c.matched_app_id || 'None')} (${esc(c.app_payment_status || 'N/A')})</div>
        ${c.credit_concerns ? `<div><strong>Credit Notes:</strong> ${esc(c.credit_concerns)}</div>` : ''}
        ${c.eviction_history ? `<div><strong>Eviction Notes:</strong> ${esc(c.eviction_history)}</div>` : ''}
      </div>
      <div class="btn-row">
        <button class="btn sm primary" id="cdCurateNowBtn">🏠 Curate Homes Now</button>
        ${shareUrl ? `<a class="btn sm" href="${esc(shareUrl)}" target="_blank" rel="noopener">🌐 View Batch</a>` : ''}
      </div>
    </div>

    <div class="row-card">
      <div style="font-weight:700;font-size:14px">🎙️ Add Memory Note (Auto-Extracts Preferences)</div>
      <div style="font-size:12px;color:#94a3b8">Tap iPhone microphone on your keyboard to dictate — updates budget, city, beds & situation cues automatically.</div>
      <textarea id="voiceNoteBox" class="draft-box" placeholder="e.g. Looking in Dallas for a 3 bed house max $1900, had eviction 2 years ago, prefers evening texts..."></textarea>
      <button class="btn primary" id="saveVoiceNoteBtn">Save Memory Note</button>
    </div>

    <div class="row-card" id="cdNotesWrap">
      <div style="font-weight:700;font-size:14px">Pinned Internal Notes</div>
      <div id="cdNotesList" style="font-size:13px;color:#cbd5e1">${c.latest_note_text ? esc(c.latest_note_text) : 'Loading notes...'}</div>
    </div>
  `;

  $('saveVoiceNoteBtn').onclick = async () => {
    const txt = $('voiceNoteBox').value.trim();
    if (!txt) return;
    $('saveVoiceNoteBtn').disabled = true;
    if (state.online) {
      try {
        const res = await apiFetch('/api/assistant/voice-note', {
          method: 'POST',
          body: JSON.stringify({ customerId, noteText: txt }),
        });
        $('voiceNoteBox').value = '';
        toast(Object.keys(res.detectedUpdates || {}).length ? 'Note saved & client memory updated' : 'Memory note saved');
        await runSync(true);
        openClientDetail(customerId);
        return;
      } catch {}
    }
    await enqueueOutbox('voice_note', { customerId, noteText: txt });
    await refreshOutbox();
    $('voiceNoteBox').value = '';
    toast('Note queued offline — will sync automatically');
    $('saveVoiceNoteBtn').disabled = false;
  };

  $('cdCurateNowBtn').onclick = async () => {
    if (!state.online) {
      toast('Need connection to match live catalog');
      return;
    }
    if (!c.target_city) {
      toast('Add a target city in Memory Note first');
      return;
    }
    $('cdCurateNowBtn').disabled = true;
    $('cdCurateNowBtn').textContent = 'Matching...';
    try {
      const res = await apiFetch('/api/assistant/curation-action', {
        method: 'POST',
        body: JSON.stringify({
          action: 'match_and_fill',
          customer_id: customerId,
          client_name: clientName(c),
          city: c.target_city || '',
          min_bedrooms: Number(c.target_beds) || 2,
          max_budget: Number(c.max_budget) || 2500,
          client_cue: c.client_cue || 'default',
          target_count: 5,
        }),
      });
      toast(res.ok ? `Matched ${res.count || 0} homes!` : (res.error || 'Match done'));
      await runSync(true);
      openClientDetail(customerId);
    } catch (e) {
      toast(e.message || 'Curate failed');
      $('cdCurateNowBtn').disabled = false;
      $('cdCurateNowBtn').textContent = '🏠 Curate Homes Now';
    }
  };

  if (state.online) {
    apiFetch(`/api/assistant/customers/${encodeURIComponent(customerId)}`).then((d) => {
      const notes = d?.customer?.notes || [];
      const nl = $('cdNotesList');
      if (nl && state.activeCustomerDetail === customerId) {
        nl.innerHTML = notes.length
          ? notes.map((n) => `<div style="padding:6px 0;border-bottom:1px solid rgba(255,255,255,0.06)">${esc(n.note_text)} <span style="font-size:11px;color:#94a3b8">· ${relTime(n.created_at)}</span></div>`).join('')
          : 'No internal notes recorded yet.';
      }
    }).catch(() => {});
  }
}

// ── Sync, Outbox Flush & Realtime ───────────────────────────────────────────

async function refreshOutbox() {
  state.outbox = await getAll('outbox');
  updateConnectionUi();
}

async function flushOutbox() {
  if (!state.online || !state.session) return;
  const items = await getAll('outbox');
  if (!items.length) return;
  for (const it of items) {
    try {
      if (it.actionType === 'log_sent') {
        await apiFetch(`/api/assistant/customers/${encodeURIComponent(it.payload.customerId)}/messages`, {
          method: 'POST',
          body: JSON.stringify({ sender: 'assistant', channel: 'google_voice', message_text: it.payload.message_text, status: 'sent' }),
        });
      } else if (it.actionType === 'voice_note') {
        await apiFetch('/api/assistant/voice-note', {
          method: 'POST',
          body: JSON.stringify(it.payload),
        });
      } else if (it.actionType === 'save_rule') {
        await apiFetch('/api/assistant/rules', {
          method: 'POST',
          body: JSON.stringify(it.payload),
        });
      } else if (it.actionType === 'approve_curation') {
        await apiFetch('/api/assistant/curation-action', {
          method: 'POST',
          body: JSON.stringify({ action: 'approve_curation', curation_id: it.payload.curationId }),
        });
      }
      await deleteOne('outbox', it.local_id);
    } catch {
      // Stop on first transient error; retry later
      break;
    }
  }
  await refreshOutbox();
}

let _syncTimer = null;
function scheduleSync(delay = 350) {
  clearTimeout(_syncTimer);
  _syncTimer = setTimeout(() => runSync(false), delay);
}

async function runSync(full = false) {
  if (!state.online || !state.session || state.syncing) return;
  state.syncing = true;
  updateConnectionUi();
  try {
    await flushOutbox();
    const lastSync = full ? null : await getMeta('last_sync_at', null);
    const qs = lastSync ? `?since=${encodeURIComponent(lastSync)}` : '';
    const data = await apiFetch(`/api/assistant/sync${qs}`);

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
    if (Array.isArray(data.recent_messages) && data.recent_messages.length) {
      await putMany('messages', data.recent_messages, false);
    }
    if (data.vapid_public_key) {
      state.vapidPublicKey = data.vapid_public_key;
      await setMeta('vapid_public_key', data.vapid_public_key);
      autoEnsurePushSubscription(data.vapid_public_key);
    }
    if (data.server_time) {
      await setMeta('last_sync_at', data.server_time);
    }
    updateBadges();
    renderActiveTab();
    if (state.activeCustomerId && $('threadView').classList.contains('open')) {
      const msgs = await getMessagesForCustomer(state.activeCustomerId);
      renderBubbles(msgs);
    }
  } catch (err) {
    console.warn('[copilot sync]', err);
  } finally {
    state.syncing = false;
    updateConnectionUi();
  }
}

function connectRealtime() {
  if (!state.sb || state.realtimeChannel) return;
  const ch = state.sb.channel('choice-copilot-live');
  for (const tbl of ['customer_conversations', 'customer_profiles', 'customer_internal_notes', 'client_curation_queue', 'applications', 'assistant_rule_feedback']) {
    ch.on('postgres_changes', { event: '*', schema: 'public', table: tbl }, () => {
      scheduleSync(300);
    });
  }
  ch.subscribe((status) => {
    if (status === 'SUBSCRIBED') updateConnectionUi();
  });
  state.realtimeChannel = ch;
}

// ── Rules Drawer & Web Push + PIN Lock ──────────────────────────────────────

function renderRulesModal() {
  const list = $('rulesList');
  if (!list) return;
  list.innerHTML = state.rules.length
    ? state.rules.map((r) => `
      <div style="display:flex;justify-content:space-between;align-items:center;gap:8px;padding:8px 10px;background:#090d16;border-radius:10px;font-size:13px">
        <span>${esc(r.rule_text)}</span>
        <button class="btn sm" data-del-rule="${esc(r.id)}" style="color:#fca5a5">✕</button>
      </div>
    `).join('')
    : '<div style="font-size:12px;color:#94a3b8">No custom rules taught yet.</div>';
}

function b64UrlToUint8Array(base64String) {
  const padding = '='.repeat((4 - (base64String.length % 4)) % 4);
  const base64 = (base64String + padding).replace(/-/g, '+').replace(/_/g, '/');
  const raw = atob(base64);
  const out = new Uint8Array(raw.length);
  for (let i = 0; i < raw.length; i++) out[i] = raw.charCodeAt(i);
  return out;
}

async function enableWebPush() {
  if (!('serviceWorker' in navigator) || !('PushManager' in window)) {
    toast('In iPhone Safari, tap Share → Add to Home Screen first to enable Push.');
    return;
  }
  const perm = await Notification.requestPermission();
  if (perm !== 'granted') {
    toast('Notification permission denied.');
    return;
  }
  let vapid = state.vapidPublicKey || (await getMeta('vapid_public_key', null));
  if (!vapid && state.online) {
    const k = await apiFetch('/api/assistant/vapid-public-key').catch(() => null);
    vapid = k?.publicKey;
  }
  if (!vapid) {
    toast('VAPID key not ready yet.');
    return;
  }
  const reg = await navigator.serviceWorker.ready;
  let sub = await reg.pushManager.getSubscription();
  if (!sub) {
    sub = await reg.pushManager.subscribe({
      userVisibleOnly: true,
      applicationServerKey: b64UrlToUint8Array(vapid),
    });
  }
  await apiFetch('/api/assistant/push/subscribe', {
    method: 'POST',
    body: JSON.stringify({ subscription: sub.toJSON(), deviceLabel: navigator.userAgent.includes('iPhone') ? 'iPhone Home Screen' : 'Mobile Copilot' }),
  });
  toast('Lock-screen alerts enabled!');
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
      sub = await reg.pushManager.subscribe({
        userVisibleOnly: true,
        applicationServerKey: expected,
      });
      await apiFetch('/api/assistant/push/subscribe', {
        method: 'POST',
        body: JSON.stringify({
          subscription: sub.toJSON(),
          deviceLabel: navigator.userAgent.includes('iPhone') ? 'iPhone Home Screen' : 'Mobile Copilot',
        }),
      });
    }
  } catch {}
}

function showPinLock(show) {
  state.locked = show;
  state.pinBuffer = '';
  document.querySelectorAll('#pinDots .pin-dot').forEach((d) => d.classList.remove('filled'));
  $('pinModal').classList.toggle('hidden', !show);
}

// ── Event Wiring & Boot ─────────────────────────────────────────────────────

function bindEvents() {
  document.querySelectorAll('.nav-tab').forEach((btn) => {
    btn.onclick = () => {
      state.tab = btn.dataset.tab;
      renderActiveTab();
    };
  });

  document.querySelectorAll('#stageChips .chip').forEach((chip) => {
    chip.onclick = () => {
      state.stageFilter = chip.dataset.stage;
      document.querySelectorAll('#stageChips .chip').forEach((c) => c.classList.toggle('active', c === chip));
      renderActiveTab();
    };
  });

  $('searchInput').oninput = (e) => {
    state.search = e.target.value;
    renderActiveTab();
  };

  $('mainFeed').onclick = async (e) => {
    const approveBtn = e.target.closest('[data-approve-cur]');
    if (approveBtn) {
      e.stopPropagation();
      const cid = approveBtn.dataset.approveCur;
      const cur = state.curations.find((x) => x.id === cid);
      if (cur?.draft_client_message) {
        await copyClipboard(cur.draft_client_message);
        toast('Copied invite + link for Google Voice!');
      }
      if (cur && cur.status === 'pending_approval') {
        cur.status = 'approved_sent';
        await putOne('curations', cur);
        updateBadges();
        renderActiveTab();
        if (state.online) {
          apiFetch('/api/assistant/curation-action', {
            method: 'POST',
            body: JSON.stringify({ action: 'approve_curation', curation_id: cid }),
          }).catch(async () => {
            await enqueueOutbox('approve_curation', { curationId: cid });
            await refreshOutbox();
          });
        } else {
          await enqueueOutbox('approve_curation', { curationId: cid });
          await refreshOutbox();
        }
      }
      return;
    }

    const syncBtn = e.target.closest('[data-sync-cur]');
    if (syncBtn) {
      e.stopPropagation();
      if (!state.online) return toast('Offline');
      syncBtn.disabled = true;
      apiFetch('/api/assistant/curation-action', {
        method: 'POST',
        body: JSON.stringify({ action: 'sync_scraping_queue', curation_id: syncBtn.dataset.syncCur }),
      }).then((r) => { toast(r?.synced_count ? `Synced ${r.synced_count} ready batch(es)!` : 'Still scraping — check back shortly'); return runSync(true); }).catch((err) => toast(err.message || 'Check failed')).finally(() => { syncBtn.disabled = false; });
      return;
    }

    const chatCard = e.target.closest('[data-open-chat]');
    if (chatCard) return openThread(chatCard.dataset.openChat);

    const clientCard = e.target.closest('[data-open-client]');
    if (clientCard) return openClientDetail(clientCard.dataset.openClient);
  };

  $('threadBackBtn').onclick = () => {
    $('threadView').classList.remove('open');
    $('threadView').setAttribute('aria-hidden', 'true');
    $('draftTextarea').value = '';
    state.activeCustomerId = null;
  };
  $('threadClientBtn').onclick = () => {
    if (state.activeCustomerId) openClientDetail(state.activeCustomerId);
  };
  $('clientBackBtn').onclick = () => {
    $('clientDetailView').classList.remove('open');
    $('clientDetailView').setAttribute('aria-hidden', 'true');
    state.activeCustomerDetail = null;
  };
  $('cdOpenChatBtn').onclick = () => {
    const cid = state.activeCustomerDetail;
    $('clientDetailView').classList.remove('open');
    if (cid) openThread(cid);
  };
  $('memToggleBtn').onclick = () => $('memDetailsBody').classList.toggle('hidden');

  $('draftTextarea').oninput = () => { state.draftDirty = true; };

  $('twistChips').onclick = (e) => {
    const chip = e.target.closest('[data-preset]');
    if (chip) runTwist({ preset: chip.dataset.preset, instruction: $('twistInput').value.trim() });
  };
  $('twistGoBtn').onclick = () => {
    const instr = $('twistInput').value.trim();
    if (!instr) return toast('Type a twist or tap a quick chip');
    runTwist({ instruction: instr });
  };

  $('copyGvBtn').onclick = async () => {
    const txt = $('draftTextarea').value.trim();
    if (!txt) return toast('Draft is empty');
    const ok = await copyClipboard(txt);
    toast(ok ? 'Copied! Paste into Google Voice' : 'Copy failed — select text manually');
  };

  $('markSentBtn').onclick = () => {
    const txt = $('draftTextarea').value.trim();
    if (!txt || !state.activeCustomerId) return;
    logSentMessage(state.activeCustomerId, txt);
    $('draftTextarea').value = '';
    state.draftDirty = false;
  };

  // Rules Modal
  $('rulesBtn').onclick = () => { renderRulesModal(); $('rulesModal').classList.remove('hidden'); };
  $('closeRulesBtn').onclick = () => $('rulesModal').classList.add('hidden');
  $('addRuleBtn').onclick = async () => {
    const ruleText = $('newRuleInput').value.trim();
    if (!ruleText) return;
    $('newRuleInput').value = '';
    if (state.online) {
      try {
        const res = await apiFetch('/api/assistant/rules', { method: 'POST', body: JSON.stringify({ rule_text: ruleText }) });
        if (res.rule) {
          state.rules.unshift(res.rule);
          await putOne('rules', res.rule);
          renderRulesModal();
          toast('Permanent AI rule saved');
          return;
        }
      } catch {}
    }
    const localRule = { id: 'local_r_' + Date.now(), rule_text: ruleText, active: true };
    state.rules.unshift(localRule);
    await putOne('rules', localRule);
    await enqueueOutbox('save_rule', { rule_text: ruleText });
    await refreshOutbox();
    renderRulesModal();
    toast('Rule queued offline');
  };
  $('rulesList').onclick = async (e) => {
    const del = e.target.closest('[data-del-rule]');
    if (!del) return;
    const id = del.dataset.delRule;
    state.rules = state.rules.filter((r) => r.id !== id);
    await deleteOne('rules', id);
    renderRulesModal();
    if (state.online && !id.startsWith('local_')) {
      apiFetch(`/api/assistant/rules/${encodeURIComponent(id)}`, { method: 'DELETE' }).catch(() => {});
    }
  };

  // Settings & PIN Modal
  $('settingsBtn').onclick = () => $('settingsModal').classList.remove('hidden');
  $('closeSettingsBtn').onclick = () => $('settingsModal').classList.add('hidden');
  $('enablePushBtn').onclick = () => enableWebPush().catch((e) => toast(e.message || 'Push setup failed'));
  $('testPushBtn').onclick = async () => {
    try {
      const r = await apiFetch('/api/assistant/push/test', { method: 'POST', body: JSON.stringify({}) });
      toast(r.sent > 0 ? `Sent test alert to ${r.sent} device(s)` : 'Enable Lock-Screen Push first');
    } catch (e) { toast(e.message || 'Test failed'); }
  };
  $('savePinBtn').onclick = async () => {
    const pin = $('setPinInput').value.replace(/\D/g, '').slice(0, 4);
    if (pin.length !== 4) return toast('Enter a 4-digit numeric PIN');
    const h = await sha256Hex(pin);
    state.pinHash = h;
    await setMeta('pin_hash', h);
    $('quickLockBtn').classList.remove('hidden');
    $('setPinInput').value = '';
    toast('4-digit PIN lock active');
  };
  $('clearPinBtn').onclick = async () => {
    state.pinHash = null;
    await setMeta('pin_hash', null);
    $('quickLockBtn').classList.add('hidden');
    toast('PIN lock disabled');
  };
  $('quickLockBtn').onclick = () => { if (state.pinHash) showPinLock(true); };
  $('forceResyncBtn').onclick = () => { $('settingsModal').classList.add('hidden'); runSync(true); };
  $('signOutBtn').onclick = async () => {
    if (state.sb) await state.sb.auth.signOut().catch(() => {});
    await setMeta('sb_session', null);
    state.session = null;
    $('settingsModal').classList.add('hidden');
    $('authModal').classList.remove('hidden');
  };

  // PIN keypad
  $('pinKeypad').onclick = async (e) => {
    const btn = e.target.closest('[data-k]');
    if (!btn) return;
    const k = btn.dataset.k;
    if (k === 'clear') state.pinBuffer = '';
    else if (k === 'del') state.pinBuffer = state.pinBuffer.slice(0, -1);
    else if (state.pinBuffer.length < 4) state.pinBuffer += k;

    const dots = document.querySelectorAll('#pinDots .pin-dot');
    dots.forEach((d, idx) => d.classList.toggle('filled', idx < state.pinBuffer.length));

    if (state.pinBuffer.length === 4) {
      const h = await sha256Hex(state.pinBuffer);
      if (h === state.pinHash) {
        showPinLock(false);
      } else {
        $('pinSubLabel').textContent = 'Incorrect PIN — try again';
        state.pinBuffer = '';
        dots.forEach((d) => d.classList.remove('filled'));
      }
    }
  };

  // Login modal
  $('loginSubmitBtn').onclick = async () => {
    const email = $('loginEmail').value.trim();
    const password = $('loginPassword').value;
    const errEl = $('loginError');
    errEl.classList.add('hidden');
    if (!email || !password) return;
    $('loginSubmitBtn').disabled = true;
    try {
      const { data, error } = await state.sb.auth.signInWithPassword({ email, password });
      if (error) throw error;
      state.session = data.session;
      await persistSessionBackup(data.session);
      $('authModal').classList.add('hidden');
      connectRealtime();
      runSync(true);
    } catch (err) {
      errEl.textContent = err.message || 'Sign-in failed';
      errEl.classList.remove('hidden');
    } finally {
      $('loginSubmitBtn').disabled = false;
    }
  };

  window.addEventListener('online', () => { state.online = true; updateConnectionUi(); runSync(false); });
  window.addEventListener('offline', () => { state.online = false; updateConnectionUi(); });
  document.addEventListener('visibilitychange', () => {
    if (document.visibilityState === 'visible' && state.online && state.session) scheduleSync(150);
  });
}

async function boot() {
  bindEvents();

  // 1. Register scoped Service Worker cleanly
  if ('serviceWorker' in navigator) {
    let reloadedForSw = false;
    navigator.serviceWorker.addEventListener('controllerchange', () => {
      if (reloadedForSw) return;
      reloadedForSw = true;
      window.location.reload();
    });
    navigator.serviceWorker.register('/copilot/sw.js', { scope: '/copilot/', updateViaCache: 'none' })
      .then((reg) => { reg.update().catch(() => {}); })
      .catch(() => {});
    navigator.serviceWorker.addEventListener('message', (ev) => {
      if (ev.data?.type === 'copilot:open-url' && ev.data.url) {
        const u = new URL(ev.data.url, window.location.origin);
        const tab = u.searchParams.get('tab');
        const cid = u.searchParams.get('customer');
        if (tab) { state.tab = tab; renderActiveTab(); }
        if (cid) openThread(cid);
      }
    });
  }

  // 2. INSTANT OFFLINE-FIRST HYDRATION (<30ms from IndexedDB)
  await openCopilotDB();
  const [clients, curations, rules, outbox, pinHash] = await Promise.all([
    getAll('clients'),
    getAll('curations'),
    getAll('rules'),
    getAll('outbox'),
    getMeta('pin_hash', null),
  ]);
  state.clients = clients.sort((a, b) => (b.priority_score || 0) - (a.priority_score || 0));
  state.curations = curations.sort((a, b) => new Date(b.updated_at || 0).getTime() - new Date(a.updated_at || 0).getTime());
  state.rules = rules;
  state.outbox = outbox;
  state.pinHash = pinHash;
  if (pinHash) {
    $('quickLockBtn').classList.remove('hidden');
    showPinLock(true);
  }
  updateConnectionUi();
  updateBadges();
  renderActiveTab();

  // Handle deep-link query params from push notifications
  const qParams = new URLSearchParams(window.location.search);
  if (qParams.get('tab')) { state.tab = qParams.get('tab'); renderActiveTab(); }
  if (qParams.get('customer')) openThread(qParams.get('customer'));

  // 3. Init Supabase Auth with permanent IndexedDB backup + silent auto-refresh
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
        persistSessionBackup(sess);
      }
    });

    const { data } = await state.sb.auth.getSession();
    state.session = data?.session || null;

    // Restore seamlessly from IndexedDB if iOS evicted localStorage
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
            await persistSessionBackup(state.session);
          }
        } else {
          state.session = backup;
        }
      }
    } else {
      await persistSessionBackup(state.session);
    }

    if (!state.session) {
      if (state.online) $('authModal').classList.remove('hidden');
    } else {
      await ensureFreshSession(false);
      connectRealtime();
      runSync(false);
    }
  }
}

boot();
