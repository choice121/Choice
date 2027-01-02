/**
 * Choice Properties — AI Rental Inquiry Assistant Admin Module
 */

(function () {
  'use strict';

  // State
  let currentCustomer = null;
  let activeDraft = null;
  let activeOptions = [];
  let detectedUpdates = null;
  let activeProperties = [];
  let activeQueueTab = 'pending_replies';
  let cachedQueues = { pending_replies: [], pending_curations: [], future_move_ins: [], favorites_followups: [], follow_ups: [], catalog_health: null };

  async function getAuthHeaders(extra = {}) {
    const headers = { ...extra };
    try {
      const token = await window.CP?.Auth?.getAccessToken?.();
      if (token) headers['Authorization'] = 'Bearer ' + token;
    } catch (_) {}
    return headers;
  }

  async function apiFetch(url, options = {}) {
    const headers = await getAuthHeaders(options.headers || {});
    return fetch(url, { ...options, headers });
  }

  async function curationFetch(action, payload = {}) {
    const cfg = window.CONFIG || {};
    const sbUrl = (cfg.SUPABASE_URL || '').replace(/\/+$/, '');
    const anonKey = cfg.SUPABASE_ANON_KEY || '';
    if (!sbUrl) throw new Error('Supabase configuration unavailable');
    const headers = await getAuthHeaders({
      'Content-Type': 'application/json',
      ...(anonKey ? { apikey: anonKey } : {}),
    });
    const res = await fetch(sbUrl + '/functions/v1/client-curation', {
      method: 'POST',
      headers,
      body: JSON.stringify({ action, ...payload }),
    });
    const data = await res.json().catch(() => ({}));
    if (!res.ok || data.ok === false) {
      throw new Error(data.error || 'Request failed (' + res.status + ')');
    }
    return data;
  }

  function notify(msg, type) {
    if (window.AdminShell && typeof window.AdminShell.toast === 'function') {
      window.AdminShell.toast(msg, type || '');
    } else if (copyStatus) {
      copyStatus.textContent = msg;
      setTimeout(() => { if (copyStatus.textContent === msg) copyStatus.textContent = ''; }, 3500);
    }
  }

  // DOM Elements
  const searchInput = document.getElementById('cust-search-input');
  const searchBtn = document.getElementById('cust-search-btn');
  const newCustBtn = document.getElementById('btn-new-cust');
  const viewPoliciesBtn = document.getElementById('btn-view-policies');
  const backupRestoreBtn = document.getElementById('btn-backup-restore');
  const collisionAlert = document.getElementById('collision-alert');
  const collisionMsg = document.getElementById('collision-msg');
  const collisionActions = document.getElementById('collision-actions');

  // Profile DOM
  const pName = document.getElementById('p-name');
  const pIdBadge = document.getElementById('p-id-badge');
  const pActivity = document.getElementById('p-activity');
  const pEditBtn = document.getElementById('btn-edit-profile');
  const pSpecsSec = document.getElementById('p-specs-section');
  const pStatusSec = document.getElementById('p-status-section');
  const pNotesSec = document.getElementById('p-notes-section');
  const pEmptyState = document.getElementById('p-empty-state');
  const pCity = document.getElementById('p-city');
  const pBedsBaths = document.getElementById('p-beds-baths');
  const pBudget = document.getElementById('p-budget');
  const pMovein = document.getElementById('p-movein');
  const pType = document.getElementById('p-type');
  const pPets = document.getElementById('p-pets');
  const pAppStatus = document.getElementById('p-app-status');
  const pFeeStatus = document.getElementById('p-fee-status');
  const pQualBox = document.getElementById('p-qual-box');
  const pQualText = document.getElementById('p-qual-text');
  const pNotesList = document.getElementById('p-notes-list');
  const newNoteInput = document.getElementById('new-note-input');
  const addNoteBtn = document.getElementById('btn-add-note');
  const recentList = document.getElementById('recent-customers-list');

  // Generator DOM
  const msgInput = document.getElementById('incoming-message-input');
  const operatorNotesInput = document.getElementById('operator-notes-input');
  const generateBtn = document.getElementById('btn-generate-ai');
  const modelTag = document.getElementById('ai-model-tag');
  const draftSlot = document.getElementById('draft-output-slot');
  const draftText = document.getElementById('draft-response-text');
  const draftCount = document.getElementById('draft-char-count');
  const copyBtn = document.getElementById('btn-copy-draft');
  const markSentBtn = document.getElementById('btn-mark-sent');
  const saveDraftBtn = document.getElementById('btn-save-draft');
  const copyStatus = document.getElementById('copy-status');
  const detectedBanner = document.getElementById('detected-updates-banner');
  const detectedText = document.getElementById('detected-updates-text');
  const applyDetectedBtn = document.getElementById('btn-apply-detected');
  const propMatcherSelect = document.getElementById('property-matcher-select');
  const chatContainer = document.getElementById('chat-messages-container');
  const addManualIncomingBtn = document.getElementById('btn-add-incoming-manual');

  // Modals
  const modalCust = document.getElementById('modal-customer');
  const formCust = document.getElementById('form-customer');
  const modalCustTitle = document.getElementById('modal-cust-title');
  const modalPolicies = document.getElementById('modal-policies');
  const formPolicies = document.getElementById('form-policies');
  const modalBackup = document.getElementById('modal-backup');
  const exportDownloadBtn = document.getElementById('btn-export-download');
  const importUploadBtn = document.getElementById('btn-import-upload');
  const importFileInput = document.getElementById('import-file-input');

  // Initial Load
  init();

  async function init() {
    setupEventListeners();
    // Wait briefly for CP session hydration if just navigated
    try { await window.CP?.Auth?.getAccessToken?.(); } catch (_) {}
    await Promise.all([
      loadRecentCustomers(),
      loadActiveProperties(),
      loadQueues(),
      loadQualityScorecard(),
    ]);
  }

  function setupEventListeners() {
    searchBtn.addEventListener('click', () => performLookup(searchInput.value));
    searchInput.addEventListener('keydown', (e) => {
      if (e.key === 'Enter') performLookup(searchInput.value);
    });

    newCustBtn.addEventListener('click', () => openCustomerModal(null));
    pEditBtn.addEventListener('click', () => openCustomerModal(currentCustomer));

    addNoteBtn.addEventListener('click', handleAddNote);
    newNoteInput.addEventListener('keydown', (e) => {
      if (e.key === 'Enter') handleAddNote();
    });

    generateBtn.addEventListener('click', handleGenerateReply);
    copyBtn.addEventListener('click', handleCopyDraft);
    markSentBtn.addEventListener('click', handleMarkSent);
    saveDraftBtn.addEventListener('click', handleSaveDraft);
    applyDetectedBtn.addEventListener('click', handleApplyDetectedUpdates);

    addManualIncomingBtn.addEventListener('click', handleAddManualIncoming);

    viewPoliciesBtn.addEventListener('click', openPoliciesModal);
    formPolicies.addEventListener('submit', handleSavePolicies);

    backupRestoreBtn.addEventListener('click', () => modalBackup.classList.add('active'));
    exportDownloadBtn.addEventListener('click', handleExportDownload);
    importUploadBtn.addEventListener('click', handleImportUpload);

    // Prompt shortcut chips
    document.querySelectorAll('.as-action-chip').forEach(chip => {
      chip.addEventListener('click', () => {
        msgInput.value = chip.getAttribute('data-prompt');
        msgInput.focus();
      });
    });

    // Property matcher dropdown
    propMatcherSelect.addEventListener('change', () => {
      const val = propMatcherSelect.value;
      if (!val) return;
      msgInput.value += (msgInput.value ? '\n\n' : '') + val;
      propMatcherSelect.value = '';
    });

    // Form Customer Submit
    formCust.addEventListener('submit', handleSaveCustomerForm);

    // CSP-safe modal close buttons
    document.querySelectorAll('[data-close-modal]').forEach(btn => {
      btn.addEventListener('click', () => {
        const id = btn.getAttribute('data-close-modal');
        if (id) document.getElementById(id)?.classList.remove('active');
      });
    });

    // Queue tabs + refresh
    document.querySelectorAll('[data-qtab]').forEach(tab => {
      tab.addEventListener('click', () => {
        activeQueueTab = tab.getAttribute('data-qtab') || 'pending_replies';
        document.querySelectorAll('[data-qtab]').forEach(t => t.classList.toggle('active', t === tab));
        renderActiveQueue();
      });
    });
    document.getElementById('btn-refresh-queues')?.addEventListener('click', () => { loadQueues(); loadQualityScorecard(); });
    document.getElementById('btn-run-delta-refresh')?.addEventListener('click', async () => {
      const btn = document.getElementById('btn-run-delta-refresh');
      if (btn) { btn.disabled = true; btn.textContent = 'Refreshing…'; }
      try {
        const res = await curationFetch('warm_market_delta_refresh', { limit: 10 });
        notify(`Checked ${res.checked || 0}: ${res.available_count || 0} available, ${res.retired_count || 0} off-market, ${res.price_changed_count || 0} rent changes.`, 'success');
        await Promise.all([loadQueues(), loadQualityScorecard()]);
      } catch (err) {
        notify('Delta refresh failed: ' + err.message, 'error');
      } finally {
        if (btn) { btn.disabled = false; btn.textContent = 'Refresh 10 Stale Homes'; }
      }
    });
    document.getElementById('btn-run-stage1-enrich')?.addEventListener('click', async () => {
      const btn = document.getElementById('btn-run-stage1-enrich');
      if (btn) { btn.disabled = true; btn.textContent = 'Enriching…'; }
      try {
        const cfg = window.CONFIG || {};
        const sbUrl = (cfg.SUPABASE_URL || '').replace(/\/+$/, '');
        if (!sbUrl) throw new Error('Supabase configuration unavailable');
        const headers = await getAuthHeaders({
          'Content-Type': 'application/json',
          ...(cfg.SUPABASE_ANON_KEY ? { apikey: cfg.SUPABASE_ANON_KEY } : {}),
        });
        const r = await fetch(sbUrl + '/functions/v1/enrich-description', {
          method: 'POST',
          headers,
          body: JSON.stringify({ action: 'enrich_batch_structured', limit: 150 }),
        });
        const j = await r.json();
        if (!r.ok || !j.ok) throw new Error(j.error || 'enrich_failed');
        notify(`Enriched ${j.updated_count || 0} homes (${j.owner_priority_count || 0} owner/landlord).`, 'success');
        await loadQualityScorecard();
      } catch (err) {
        notify('Stage-1 enrich failed: ' + err.message, 'error');
      } finally {
        if (btn) { btn.disabled = false; btn.textContent = 'Run Stage-1 Enrich'; }
      }
    });

    // Pre-Scrape Match & Two-Range Builder buttons
    document.getElementById('btn-preview-strategy')?.addEventListener('click', handlePreviewStrategy);
    document.getElementById('btn-build-curation')?.addEventListener('click', handleBuildCuration);
  }

  async function loadRecentCustomers() {
    try {
      const res = await apiFetch('/api/assistant/customers');
      const data = await res.json();
      if (data.ok && data.customers) {
        renderRecentList(data.customers);
      }
    } catch (e) {
      recentList.innerHTML = '<div style="font-size:0.8rem;color:var(--muted)">Failed to load directory.</div>';
    }
  }

  function renderRecentList(customers) {
    if (!customers || customers.length === 0) {
      recentList.innerHTML = '<div style="font-size:0.8rem;color:var(--muted)">No customer records yet.</div>';
      return;
    }

    recentList.innerHTML = customers.slice(0, 8).map(c => {
      const name = c.alias || c.full_name || 'Customer';
      const idStr = c.phone_last4 ? `#${c.phone_last4}` : 'ID';
      const city = c.target_city || 'Location unset';
      const budget = c.max_budget ? `$${c.max_budget.toLocaleString()}` : '';
      return `
        <div class="as-recent-item" data-id="${c.id}" style="display:flex;align-items:center;justify-content:space-between;padding:8px 10px;background:var(--surface-2);border-radius:6px;cursor:pointer;transition:all 0.15s">
          <div>
            <span style="font-weight:700;font-size:0.85rem;color:var(--text)">${name}</span>
            <span class="as-id-badge" style="margin-left:6px;font-size:0.7rem">${idStr}</span>
            <div style="font-size:0.75rem;color:var(--muted)">${city} ${budget ? '• ' + budget : ''}</div>
          </div>
          <svg class="i i-sm" style="color:var(--muted)"><use href="#i-arrow"/></svg>
        </div>
      `;
    }).join('');

    recentList.querySelectorAll('.as-recent-item').forEach(el => {
      el.addEventListener('click', () => loadCustomerById(el.getAttribute('data-id')));
    });
  }

  async function loadActiveProperties() {
    try {
      const res = await apiFetch('/api/assistant/active-properties');
      const data = await res.json();
      if (data.ok && data.properties) {
        activeProperties = data.properties;
        propMatcherSelect.innerHTML = '<option value="">Insert Verified Listing Link...</option>' +
          activeProperties.map(p => {
            const label = `${p.address || p.title} (${p.bedrooms}b/${p.bathrooms}ba • $${p.price})`;
            const link = `https://choice-properties-site.pages.dev/property.html?id=${p.id}`;
            return `<option value="${link}">${label}</option>`;
          }).join('');
      }
    } catch (e) {}
  }

  async function performLookup(query) {
    if (!query || !query.trim()) return;
    const clean = query.trim();

    collisionAlert.classList.remove('active');

    try {
      const res = await apiFetch('/api/assistant/customers/lookup', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ identifier: clean })
      });
      const data = await res.json();

      if (data.collision) {
        // Collision detected!
        renderCollisionAlert(data.phone_last4, data.matches);
        return;
      }

      if (data.found && data.customer) {
        renderCustomerProfile(data.customer);
      } else {
        // Offer to create
        const createNew = window.AdminShell?.confirm
          ? await window.AdminShell.confirm({
              title: 'Create Customer Profile',
              message: `No profile found for "${clean}". Would you like to create a new customer profile?`,
              ok: 'Create Profile'
            })
          : false;
        if (createNew) {
          const isDigits = /^\d{4}$/.test(clean);
          openCustomerModal({
            phone_last4: isDigits ? clean : '',
            alias: !isDigits ? clean : ''
          });
        }
      }
    } catch (e) {
      notify('Error looking up customer: ' + e.message, 'error');
    }
  }

  function renderCollisionAlert(last4, matches) {
    collisionAlert.classList.add('active');
    collisionMsg.innerHTML = `Found <strong>${matches.length}</strong> different customer profiles sharing 4-digit identifier <strong>#${last4}</strong>. Disambiguate below:`;
    
    collisionActions.innerHTML = matches.map(m => `
      <button class="as-btn as-btn-sm as-btn-brand btn-pick-match" data-id="${m.id}">
        ${m.alias || m.full_name || 'Customer'} (${m.target_city || 'City unset'})
      </button>
    `).join('') + `
      <button class="as-btn as-btn-sm btn-link-all" style="background:#ef4444;color:#fff">
        Link Both as Same Person
      </button>
    `;

    collisionActions.querySelectorAll('.btn-pick-match').forEach(btn => {
      btn.addEventListener('click', () => {
        collisionAlert.classList.remove('active');
        loadCustomerById(btn.getAttribute('data-id'));
      });
    });

    const linkAllBtn = collisionActions.querySelector('.btn-link-all');
    if (linkAllBtn && matches.length >= 2) {
      linkAllBtn.addEventListener('click', async () => {
        const mergeOk = window.AdminShell?.confirm
          ? await window.AdminShell.confirm({
              title: 'Merge Customer Profiles',
              message: `Are you sure you want to merge these ${matches.length} records into one profile?`,
              ok: 'Merge Profiles',
              danger: true
            })
          : false;
        if (mergeOk) {
          const primaryId = matches[0].id;
          const secondaryId = matches[1].id;
          const res = await apiFetch('/api/assistant/customers/link', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ primaryId, secondaryId })
          });
          const d = await res.json();
          if (d.ok) {
            collisionAlert.classList.remove('active');
            renderCustomerProfile(d.customer);
            loadRecentCustomers();
          }
        }
      });
    }
  }

  async function loadCustomerById(id) {
    try {
      const res = await apiFetch(`/api/assistant/customers/${id}`);
      const data = await res.json();
      if (data.ok && data.customer) {
        renderCustomerProfile(data.customer);
      }
    } catch (e) {
      notify('Failed to load customer: ' + e.message, 'error');
    }
  }

  function renderCustomerProfile(cust) {
    currentCustomer = cust;

    pEmptyState.style.display = 'none';
    pSpecsSec.style.display = 'block';
    pStatusSec.style.display = 'block';
    pNotesSec.style.display = 'block';
    pEditBtn.style.display = 'inline-flex';

    pName.textContent = cust.alias || cust.full_name || 'Customer Profile';
    pIdBadge.textContent = cust.phone_last4 ? `#${cust.phone_last4}` : 'NO LAST-4';
    pActivity.textContent = `Last active ${new Date(cust.last_activity_at || cust.created_at).toLocaleString()}`;

    // Specs
    pCity.textContent = cust.target_city || '—';
    const beds = cust.target_beds != null ? `${cust.target_beds} Beds` : '';
    const baths = cust.target_baths != null ? `${cust.target_baths} Baths` : '';
    pBedsBaths.textContent = (beds && baths) ? `${beds} / ${baths}` : (beds || baths || '—');
    pBudget.textContent = cust.max_budget ? `$${cust.max_budget.toLocaleString()}/mo` : '—';
    pMovein.textContent = cust.move_in_date || '—';
    pType.textContent = (cust.property_type || 'single_family').replace('_', ' ').toUpperCase();
    pPets.textContent = cust.has_pets ? 'Yes (Dogs/Cats)' : 'No';

    // Status
    const statusMap = {
      not_started: { label: 'App: Not Started', cls: 'pill-muted' },
      submitted: { label: 'App: Submitted', cls: 'pill-info' },
      fee_pending: { label: 'App: Fee Pending', cls: 'pill-warning' },
      in_review: { label: 'App: In Review (24–48h)', cls: 'pill-info' },
      approved: { label: 'App: Approved', cls: 'pill-success' },
      denied: { label: 'App: Denied (30-Day Reapply)', cls: 'pill-danger' }
    };
    const sInfo = statusMap[cust.application_status] || { label: cust.application_status, cls: 'pill-muted' };
    pAppStatus.textContent = sInfo.label;
    pAppStatus.className = `pill ${sInfo.cls}`;

    const feeMap = {
      not_confirmed: { label: 'Fee: Not Confirmed', cls: 'pill-muted' },
      paid: { label: 'Fee: $50 Paid', cls: 'pill-success' },
      unpaid: { label: 'Fee: $50 Unpaid', cls: 'pill-warning' }
    };
    const fInfo = feeMap[cust.application_fee_status] || { label: 'Fee: $50 Pending', cls: 'pill-warning' };
    pFeeStatus.textContent = fInfo.label;
    pFeeStatus.className = `pill ${fInfo.cls}`;

    // Qualification notes
    const quals = [];
    if (cust.credit_concerns) quals.push(`Credit: ${cust.credit_concerns}`);
    if (cust.eviction_history) quals.push(`Eviction: ${cust.eviction_history}`);
    if (cust.income_notes) quals.push(`Income: ${cust.income_notes}`);
    if (quals.length > 0) {
      pQualBox.style.display = 'block';
      pQualText.innerHTML = quals.map(q => `<div>• ${escapeHtml(q)}</div>`).join('');
    } else {
      pQualBox.style.display = 'none';
    }

    // Notes
    renderNotesList(cust.notes || []);

    // Conversation feed
    renderMessagesFeed(cust.messages || []);

    // Auto-fill Match & Pricing Builder from customer profile
    const mbCity = document.getElementById('mb-city');
    const mbState = document.getElementById('mb-state');
    const mbBeds = document.getElementById('mb-beds');
    const mbBaths = document.getElementById('mb-baths');
    const mbPubMax = document.getElementById('mb-pub-max');
    const mbPubMin = document.getElementById('mb-pub-min');
    const mbScrapeMin = document.getElementById('mb-scrape-min');
    const mbScrapeMax = document.getElementById('mb-scrape-max');
    const mbCue = document.getElementById('mb-cue');
    const mbMoveWin = document.getElementById('mb-movein-window');
    const mbMoveDate = document.getElementById('mb-movein-date');
    if (mbCity && cust.target_city) {
      const parts = String(cust.target_city).split(',');
      mbCity.value = parts[0].trim();
      if (mbState && parts[1]) mbState.value = parts[1].trim().slice(0, 2).toUpperCase();
    }
    if (mbBeds && cust.target_beds) mbBeds.value = cust.target_beds;
    if (mbBaths && cust.target_baths) mbBaths.value = cust.target_baths;
    if (cust.max_budget) {
      const maxB = Number(cust.max_budget);
      const minB = Math.max(500, maxB - 250);
      if (mbPubMax) mbPubMax.value = maxB;
      if (mbPubMin) mbPubMin.value = minB;
      if (mbScrapeMin) mbScrapeMin.value = minB;
      if (mbScrapeMax) mbScrapeMax.value = maxB + 200;
    }
    if (mbCue) {
      if (cust.client_cue) mbCue.value = cust.client_cue;
      else if (cust.eviction_history) mbCue.value = 'eviction_friendly';
      else if (cust.credit_concerns) mbCue.value = 'credit_building';
      else mbCue.value = 'standard';
    }
    if (mbMoveWin && cust.move_in_window) mbMoveWin.value = cust.move_in_window;
    if (mbMoveDate) mbMoveDate.value = cust.target_move_in_date || cust.move_in_date || '';

    // Filter properties dropdown by customer city if set
    if (cust.target_city) {
      const cityFiltered = activeProperties.filter(p => (p.city || '').toLowerCase().includes(cust.target_city.toLowerCase()));
      if (cityFiltered.length > 0) {
        propMatcherSelect.innerHTML = `<option value="">Available Homes in ${cust.target_city} (${cityFiltered.length})...</option>` +
          cityFiltered.map(p => {
            const label = `${p.address} (${p.bedrooms}b/${p.bathrooms}ba • $${p.price})`;
            const link = `https://choice-properties-site.pages.dev/property.html?id=${p.id}`;
            return `<option value="${link}">${label}</option>`;
          }).join('');
      }
    }
  }

  function renderNotesList(notes) {
    if (!notes || notes.length === 0) {
      pNotesList.innerHTML = '<div style="font-size:0.78rem;color:var(--muted)">No private staff notes yet.</div>';
      return;
    }

    pNotesList.innerHTML = notes.map(n => `
      <div style="background:var(--surface-2);border-radius:6px;padding:6px 10px;font-size:0.8rem;display:flex;align-items:flex-start;justify-content:space-between;gap:8px">
        <div>
          <span style="color:#e2e8f0">${escapeHtml(n.note_text)}</span>
          <div style="font-size:0.68rem;color:var(--muted-2);margin-top:2px">${n.author || 'Staff'} • ${new Date(n.created_at).toLocaleDateString()}</div>
        </div>
        <button class="btn-del-note" data-id="${n.id}" style="background:none;border:none;color:var(--muted);cursor:pointer;padding:2px">
          <svg class="i i-sm"><use href="#i-x"/></svg>
        </button>
      </div>
    `).join('');

    pNotesList.querySelectorAll('.btn-del-note').forEach(btn => {
      btn.addEventListener('click', () => handleDeleteNote(btn.getAttribute('data-id')));
    });
  }

  function renderMessagesFeed(messages) {
    if (!messages || messages.length === 0) {
      chatContainer.innerHTML = '<div style="text-align:center;padding:30px 10px;color:var(--muted);font-size:0.85rem">No conversation history loaded for this customer.</div>';
      return;
    }

    chatContainer.innerHTML = messages.map(m => {
      const isCust = m.sender === 'customer';
      const isDraft = m.status === 'draft';
      const bubbleCls = isCust ? 'as-bubble-cust' : (isDraft ? 'as-bubble-draft' : 'as-bubble-staff');
      const senderLabel = isCust ? 'Customer' : (isDraft ? 'Assistant Draft (Pending Review)' : 'Choice Properties');
      const channelLabel = (m.channel || 'SMS').toUpperCase();

      return `
        <div class="as-chat-bubble ${bubbleCls}">
          <div class="as-bubble-meta">
            <span>${senderLabel} • ${channelLabel}</span>
            <span>${new Date(m.created_at).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })}</span>
          </div>
          <div style="white-space:pre-wrap">${escapeHtml(m.message_text)}</div>
          ${isDraft ? `
            <div style="margin-top:8px;display:flex;gap:6px">
              <button class="as-btn as-btn-sm as-btn-brand btn-approve-feed-draft" data-id="${m.id}" data-text="${escapeHtml(m.message_text)}">
                Send / Mark as Sent
              </button>
            </div>
          ` : ''}
        </div>
      `;
    }).join('');

    chatContainer.querySelectorAll('.btn-approve-feed-draft').forEach(b => {
      b.addEventListener('click', async () => {
        const id = b.getAttribute('data-id');
        await apiFetch(`/api/assistant/customers/${currentCustomer.id}/messages/${id}`, {
          method: 'PATCH',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ status: 'sent' })
        });
        loadCustomerById(currentCustomer.id);
      });
    });

    chatContainer.scrollTop = chatContainer.scrollHeight;
  }

  async function handleAddNote() {
    if (!currentCustomer) return notify('Select or create a customer profile first', 'error');
    const noteText = newNoteInput.value.trim();
    if (!noteText) return;

    try {
      const res = await apiFetch(`/api/assistant/customers/${currentCustomer.id}/notes`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ note_text: noteText, author: 'Staff' })
      });
      const data = await res.json();
      if (data.ok) {
        newNoteInput.value = '';
        loadCustomerById(currentCustomer.id);
      }
    } catch (e) {
      notify('Failed to add note: ' + e.message, 'error');
    }
  }

  async function handleDeleteNote(noteId) {
    if (!currentCustomer) return;
    try {
      await apiFetch(`/api/assistant/customers/${currentCustomer.id}/notes/${noteId}`, {
        method: 'DELETE'
      });
      loadCustomerById(currentCustomer.id);
    } catch (e) {}
  }

  async function handleAddManualIncoming() {
    if (!currentCustomer) return notify('Select a customer first', 'error');
    const sheetData = window.AdminShell?.formSheet
      ? await window.AdminShell.formSheet({
          title: 'Log Incoming Message',
          submit: 'Log Message',
          fields: [
            {
              name: 'message_text',
              label: 'Customer Incoming Message',
              type: 'textarea',
              rows: 4,
              required: true,
              placeholder: 'Paste or enter the customer message...'
            }
          ]
        })
      : null;
    const text = sheetData?.message_text;
    if (!text || !text.trim()) return;

    try {
      await apiFetch(`/api/assistant/customers/${currentCustomer.id}/messages`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          sender: 'customer',
          message_text: text.trim(),
          channel: 'sms',
          status: 'received'
        })
      });
      loadCustomerById(currentCustomer.id);
      loadRecentCustomers();
    } catch (e) {
      notify('Failed to log message: ' + e.message, 'error');
    }
  }

  async function handleGenerateReply() {
    if (!currentCustomer) {
      return notify('Please identify or select a customer profile first!', 'error');
    }
    const incoming = msgInput.value.trim();
    if (!incoming) {
      return notify('Please enter or paste the customer message to generate a response!', 'error');
    }

    generateBtn.disabled = true;
    generateBtn.innerHTML = '<svg class="i i-sm spin"><use href="#i-refresh"/></svg> Generating...';
    draftSlot.classList.remove('active');
    detectedBanner.style.display = 'none';

    try {
      // 1. Log incoming message if not already logged
      await apiFetch(`/api/assistant/customers/${currentCustomer.id}/messages`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          sender: 'customer',
          message_text: incoming,
          channel: 'sms',
          status: 'received'
        })
      });

      // 2. Generate AI response
      const res = await apiFetch('/api/assistant/generate-reply', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          customerId: currentCustomer.id,
          incomingMessage: incoming,
          operatorNotes: operatorNotesInput ? operatorNotesInput.value.trim() : ''
        })
      });

      const data = await res.json();
      if (!data.ok) throw new Error(data.error || 'Generation failed');

      activeDraft = data.draftText;
      activeOptions = Array.isArray(data.options) && data.options.length ? data.options : [{ label: 'Option 1: Balanced', text: data.draftText }];
      detectedUpdates = data.detectedUpdates || {};
      modelTag.textContent = data.modelUsed || 'Zero-Key CSR Engine';
      const stagePill = document.getElementById('reply-stage-pill');
      const stageLabel = document.getElementById('reply-stage-label');
      if (stagePill && stageLabel && data.stage) {
        stageLabel.textContent = 'Stage: ' + String(data.stage).replace(/_/g, ' ').toUpperCase();
        stagePill.style.display = 'block';
      }
      renderReplyOptions();
      draftText.textContent = activeDraft;
      draftCount.textContent = `${activeDraft.length} chars`;
      draftSlot.classList.add('active');
      loadQueues();

      if (data.hasDetectedUpdates) {
        detectedBanner.style.display = 'inline-flex';
        const parts = [];
        if (detectedUpdates.max_budget) parts.push(`Budget: $${detectedUpdates.max_budget.toLocaleString()}`);
        if (detectedUpdates.target_beds) parts.push(`Beds: ${detectedUpdates.target_beds}`);
        if (detectedUpdates.target_baths) parts.push(`Baths: ${detectedUpdates.target_baths}`);
        if (detectedUpdates.target_city) parts.push(`City: ${detectedUpdates.target_city}`);
        if (detectedUpdates.move_in_date) parts.push(`Move-in: ${detectedUpdates.move_in_date}`);
        detectedText.textContent = `Detected preference update: ${parts.join(', ')}`;
      }

      loadCustomerById(currentCustomer.id);
      loadRecentCustomers();
    } catch (e) {
      notify('Error generating reply: ' + e.message, 'error');
    } finally {
      generateBtn.disabled = false;
      generateBtn.innerHTML = '<svg class="i i-sm"><use href="#i-spark"/></svg> Generate AI Response';
    }
  }

  function handleCopyDraft() {
    const text = draftText.innerText || draftText.textContent;
    navigator.clipboard.writeText(text).then(() => {
      copyStatus.textContent = '✓ Copied to clipboard!';
      setTimeout(() => copyStatus.textContent = '', 3000);
    });
  }

  async function handleMarkSent() {
    if (!currentCustomer) return;
    const text = (draftText.innerText || draftText.textContent).trim();
    if (!text) return;

    try {
      await apiFetch(`/api/assistant/customers/${currentCustomer.id}/messages`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          sender: 'assistant',
          message_text: text,
          channel: 'sms',
          status: 'sent'
        })
      });
      draftSlot.classList.remove('active');
      msgInput.value = '';
      copyStatus.textContent = '✓ Marked as sent!';
      setTimeout(() => copyStatus.textContent = '', 3000);
      loadCustomerById(currentCustomer.id);
    } catch (e) {
      notify('Failed to mark message as sent: ' + e.message, 'error');
    }
  }

  async function handleSaveDraft() {
    if (!currentCustomer) return;
    const text = (draftText.innerText || draftText.textContent).trim();
    if (!text) return;

    try {
      await apiFetch(`/api/assistant/customers/${currentCustomer.id}/messages`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          sender: 'assistant',
          message_text: text,
          channel: 'sms',
          status: 'draft'
        })
      });
      copyStatus.textContent = '✓ Saved as draft!';
      setTimeout(() => copyStatus.textContent = '', 3000);
      loadCustomerById(currentCustomer.id);
    } catch (e) {
      notify('Failed to save draft: ' + e.message, 'error');
    }
  }

  async function handleApplyDetectedUpdates() {
    if (!currentCustomer || !detectedUpdates) return;
    try {
      await apiFetch(`/api/assistant/customers/${currentCustomer.id}`, {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(detectedUpdates)
      });
      detectedBanner.style.display = 'none';
      loadCustomerById(currentCustomer.id);
      copyStatus.textContent = '✓ Profile preferences updated!';
      setTimeout(() => copyStatus.textContent = '', 3000);
    } catch (e) {
      notify('Failed to update preferences: ' + e.message, 'error');
    }
  }

  // Customer Modal handlers
  function openCustomerModal(existing) {
    formCust.reset();
    if (existing && existing.id) {
      modalCustTitle.textContent = 'Edit Customer Profile';
      document.getElementById('cust-form-id').value = existing.id;
      document.getElementById('cust-form-last4').value = existing.phone_last4 || '';
      document.getElementById('cust-form-alias').value = existing.alias || '';
      document.getElementById('cust-form-fullname').value = existing.full_name || '';
      document.getElementById('cust-form-city').value = existing.target_city || '';
      document.getElementById('cust-form-type').value = existing.property_type || 'single_family';
      document.getElementById('cust-form-beds').value = existing.target_beds || '';
      document.getElementById('cust-form-baths').value = existing.target_baths || '';
      document.getElementById('cust-form-budget').value = existing.max_budget || '';
      document.getElementById('cust-form-movein').value = existing.move_in_date || '';
      document.getElementById('cust-form-pets').value = existing.has_pets ? 'true' : 'false';
      document.getElementById('cust-form-credit').value = existing.credit_concerns || '';
      document.getElementById('cust-form-eviction').value = existing.eviction_history || '';
      document.getElementById('cust-form-status').value = existing.application_status || 'not_started';
      document.getElementById('cust-form-fee-status').value = existing.application_fee_status || 'not_confirmed';
    } else {
      modalCustTitle.textContent = 'New Customer Profile';
      document.getElementById('cust-form-id').value = '';
      if (existing) {
        if (existing.phone_last4) document.getElementById('cust-form-last4').value = existing.phone_last4;
        if (existing.alias) document.getElementById('cust-form-alias').value = existing.alias;
      }
    }
    modalCust.classList.add('active');
  }

  async function handleSaveCustomerForm(e) {
    e.preventDefault();
    const id = document.getElementById('cust-form-id').value;
    const payload = {
      phone_last4: document.getElementById('cust-form-last4').value.trim() || null,
      alias: document.getElementById('cust-form-alias').value.trim() || null,
      full_name: document.getElementById('cust-form-fullname').value.trim() || null,
      target_city: document.getElementById('cust-form-city').value.trim() || null,
      property_type: document.getElementById('cust-form-type').value,
      target_beds: document.getElementById('cust-form-beds').value ? Number(document.getElementById('cust-form-beds').value) : null,
      target_baths: document.getElementById('cust-form-baths').value ? Number(document.getElementById('cust-form-baths').value) : null,
      max_budget: document.getElementById('cust-form-budget').value ? Number(document.getElementById('cust-form-budget').value) : null,
      move_in_date: document.getElementById('cust-form-movein').value.trim() || null,
      has_pets: document.getElementById('cust-form-pets').value === 'true',
      credit_concerns: document.getElementById('cust-form-credit').value.trim() || null,
      eviction_history: document.getElementById('cust-form-eviction').value.trim() || null,
      application_status: document.getElementById('cust-form-status').value,
      application_fee_status: document.getElementById('cust-form-fee-status').value
    };

    try {
      let res;
      if (id) {
        res = await apiFetch(`/api/assistant/customers/${id}`, {
          method: 'PUT',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify(payload)
        });
      } else {
        res = await apiFetch('/api/assistant/customers', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify(payload)
        });
      }
      const data = await res.json();
      if (data.ok && data.customer) {
        modalCust.classList.remove('active');
        renderCustomerProfile(data.customer);
        loadRecentCustomers();
      }
    } catch (err) {
      notify('Error saving profile: ' + err.message, 'error');
    }
  }

  // Policies Modal
  async function openPoliciesModal() {
    try {
      const res = await apiFetch('/api/assistant/policies');
      const data = await res.json();
      if (data.ok && data.policies) {
        document.getElementById('pol-fee').value = data.policies.application_fee || 50;
        document.getElementById('pol-review-window').value = data.policies.review_window_hours || '24–48 hours';
        document.getElementById('pol-reapply-days').value = data.policies.reapplication_days || 30;
        document.getElementById('pol-reapply-count').value = data.policies.reapplication_count || 2;
        document.getElementById('pol-deposit').value = data.policies.security_deposit_rule || 'Equal to 1x monthly rent in DB';
        document.getElementById('pol-pets').value = data.policies.pet_policy || 'Pet friendly';
        modalPolicies.classList.add('active');
      }
    } catch (e) {
      notify('Failed to load policies: ' + e.message, 'error');
    }
  }

  async function handleSavePolicies(e) {
    e.preventDefault();
    const payload = {
      application_fee: Number(document.getElementById('pol-fee').value) || 50,
      review_window_hours: document.getElementById('pol-review-window').value.trim(),
      reapplication_days: Number(document.getElementById('pol-reapply-days').value) || 30,
      reapplication_count: Number(document.getElementById('pol-reapply-count').value) || 2,
      security_deposit_rule: document.getElementById('pol-deposit').value.trim(),
      pet_policy: document.getElementById('pol-pets').value.trim()
    };

    try {
      const res = await apiFetch('/api/assistant/policies', {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ policies: payload })
      });
      const data = await res.json();
      if (data.ok) {
        notify('Central policies updated successfully!', 'success');
        modalPolicies.classList.remove('active');
      }
    } catch (err) {
      notify('Failed to save policies: ' + err.message, 'error');
    }
  }

  // Backup & Restore
  async function handleExportDownload() {
    try {
      const res = await apiFetch('/api/assistant/export');
      const data = await res.json();
      if (data.ok && data.export) {
        const str = JSON.stringify(data.export, null, 2);
        const blob = new Blob([str], { type: 'application/json' });
        const url = URL.createObjectURL(blob);
        const a = document.createElement('a');
        a.href = url;
        a.download = `choice-properties-customer-memory-${new Date().toISOString().slice(0, 10)}.json`;
        a.click();
        URL.revokeObjectURL(url);
      }
    } catch (e) {
      notify('Export failed: ' + e.message, 'error');
    }
  }

  async function handleImportUpload() {
    const file = importFileInput.files[0];
    if (!file) return notify('Please select a JSON backup file to import', 'error');

    const reader = new FileReader();
    reader.onload = async (e) => {
      try {
        const jsonContent = JSON.parse(e.target.result);
        const res = await apiFetch('/api/assistant/import', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ backup: jsonContent })
        });
        const data = await res.json();
        if (data.ok) {
          notify(`Successfully restored ${data.customers_count} customer profiles!`, 'success');
          modalBackup.classList.remove('active');
          loadRecentCustomers();
        } else {
          notify('Import failed: ' + (data.error || 'Unknown error'), 'error');
        }
      } catch (err) {
        notify('Invalid JSON file: ' + err.message, 'error');
      }
    };
    reader.readAsText(file);
  }

  function renderReplyOptions() {
    const grid = document.getElementById('reply-options-grid');
    if (!grid) return;
    if (!activeOptions || activeOptions.length === 0) {
      grid.style.display = 'none';
      grid.innerHTML = '';
      return;
    }
    grid.style.display = 'grid';
    grid.innerHTML = activeOptions.map((opt, idx) => `
      <button type="button" class="as-opt-btn${idx === 0 ? ' active' : ''}" data-opt-idx="${idx}">
        <div style="font-weight:700;color:#60a5fa;margin-bottom:4px">${escapeHtml(opt.label || ('Option ' + (idx + 1)))}</div>
        <div style="color:#cbd5e1;display:-webkit-box;-webkit-line-clamp:3;-webkit-box-orient:vertical;overflow:hidden">${escapeHtml(opt.text)}</div>
      </button>
    `).join('');
    grid.querySelectorAll('.as-opt-btn').forEach(btn => {
      btn.addEventListener('click', () => {
        const idx = Number(btn.getAttribute('data-opt-idx'));
        const picked = activeOptions[idx];
        if (!picked) return;
        grid.querySelectorAll('.as-opt-btn').forEach(b => b.classList.toggle('active', b === btn));
        activeDraft = picked.text;
        draftText.textContent = activeDraft;
        draftCount.textContent = `${activeDraft.length} chars`;
      });
    });
  }

  async function loadQualityScorecard() {
    const el = document.getElementById('quality-scorecard-stats');
    if (!el) return;
    try {
      const data = await curationFetch('quality_scorecard');
      const s = data.scorecard?.summary || {};
      const sc = data.scorecard || {};
      const pool = data.apify_pool || {};
      const aiPool = data.ai_pool || {};
      const aiKeys = Array.isArray(aiPool.keys) ? aiPool.keys : [];
      const activeAi = aiKeys[0] || null;
      const aiLabel = !activeAi
        ? '<span class="pill pill-warn" style="font-size:0.65rem">Gemini Unset</span>'
        : activeAi.status === 'healthy'
        ? `<span class="pill pill-success" style="font-size:0.65rem">${activeAi.is_dedicated_enrichment ? 'Dedicated' : 'Shared Test'} · ${activeAi.daily_requests ?? 0}/${activeAi.daily_soft_cap ?? 900}</span>`
        : `<span class="pill pill-warn" style="font-size:0.65rem">${escapeHtml(activeAi.status)} · ${activeAi.daily_requests ?? 0}/${activeAi.daily_soft_cap ?? 900}</span>`;
      const poolAlert = pool.low_pool_alert ? ' <span class="pill pill-warn" style="font-size:0.65rem">Low Keys</span>' : '';
      el.innerHTML =
        `Owners: <strong>${s.total_owner_priority_count ?? 0}</strong> (${sc.owner_priority_pct ?? 0}%) &bull; ` +
        `Avg Enrich: <strong>${s.avg_enrichment_score ?? 0}/100</strong> &bull; ` +
        `Slug URLs: <strong>${s.full_slug_url_count ?? 0}</strong> &bull; ` +
        `Fresh (48h): <strong>${s.fresh_verified_48h ?? 0}</strong> &bull; ` +
        `Loc Insights: <strong>${s.with_location_insights_count ?? s.has_location_intel_count ?? 0}</strong> &bull; ` +
        `Apify: <strong>${pool.usable_keys ?? 0} keys</strong> (~${pool.remaining_usd_approx ?? 0})${poolAlert} &bull; ` +
        `Gemini: ${aiLabel}`;
    } catch (e) {
      el.textContent = 'Quality Scorecard unavailable (' + e.message + ')';
    }
  }

  async function loadQueues() {
    const body = document.getElementById('queues-panel-body');
    try {
      const data = await curationFetch('list_queues');
      cachedQueues = {
        pending_replies: data.pending_replies || [],
        pending_curations: data.pending_curations || [],
        future_move_ins: data.future_move_ins || [],
        favorites_followups: data.favorites_followups || [],
        follow_ups: data.follow_ups || [],
        catalog_health: data.catalog_health || null,
      };
      const setTxt = (id, v) => { const el = document.getElementById(id); if (el) el.textContent = String(v); };
      setTxt('qcount-replies', cachedQueues.pending_replies.length);
      setTxt('qcount-curations', cachedQueues.pending_curations.length);
      setTxt('qcount-future', cachedQueues.future_move_ins.length);
      setTxt('qcount-favorites', cachedQueues.favorites_followups.length);
      setTxt('qcount-followups', cachedQueues.follow_ups.length);
      const hp = document.getElementById('catalog-health-pill');
      if (hp && cachedQueues.catalog_health) {
        const h = cachedQueues.catalog_health;
        hp.textContent = `Catalog: ${h.total_catalog} total (${h.active_public ?? 0} public, ${h.private_placement ?? 0} private) • ${h.fresh_verified_48h} verified (48h) • ${h.with_zillow_ref ?? 0} Zillow refs`;
      }
      renderActiveQueue();
    } catch (e) {
      if (body) body.innerHTML = `<div style="font-size:0.82rem;color:var(--muted)">Sign in as Admin to load approval queues (${escapeHtml(e.message)}).</div>`;
    }
  }

  function renderActiveQueue() {
    const body = document.getElementById('queues-panel-body');
    if (!body) return;

    if (activeQueueTab === 'pending_curations') {
      const list = cachedQueues.pending_curations || [];
      if (!list.length) {
        body.innerHTML = '<div style="font-size:0.82rem;color:var(--muted)">No staged curated lists waiting for approval. Use the Match &amp; Pricing Builder below to build one.</div>';
        return;
      }
      body.innerHTML = list.map(q => `
        <div class="as-qcard" data-qid="${escapeHtml(q.id)}">
          <div style="display:flex;justify-content:space-between;align-items:center;gap:6px">
            <strong style="font-size:0.88rem">${escapeHtml(q.target_city || 'Market')}${q.target_state ? ', ' + escapeHtml(q.target_state) : ''}</strong>
            <span class="pill pill-info" style="font-size:0.68rem">${escapeHtml(q.status)}</span>
          </div>
          <div style="font-size:0.78rem;color:var(--muted)">
            ${q.verified_available_count || 0} verified homes &bull; Scrape $${q.scrape_min_rent || 0}&ndash;$${q.scrape_max_rent || 0} &rarr; Publish $${q.publish_min_rent || 0}&ndash;$${q.publish_max_rent || 0}
            ${q.batch_id ? ` &bull; Batch #${escapeHtml(q.batch_id)}` : ''}
          </div>
          ${Array.isArray(q.candidate_scores) && q.candidate_scores.length ? `<div style="display:flex;gap:4px;flex-wrap:wrap;margin-top:2px">${q.candidate_scores.slice(0, 4).map(cs => {
            const tierLbl = cs.owner_tier === 'explicit_owner_landlord' ? 'Owner' : cs.owner_tier === 'likely_private_landlord' ? 'Private' : cs.owner_tier === 'management_company' ? 'PM' : cs.owner_tier === 'agent_or_broker' ? 'Agent' : 'Unver';
            const cls = (cs.owner_tier === 'explicit_owner_landlord' || cs.owner_tier === 'likely_private_landlord') ? 'pill-success' : 'pill-muted';
            return `<span class="pill ${cls}" style="font-size:0.64rem" title="${escapeHtml((cs.fit_reasons || []).join(' • '))}">${escapeHtml(cs.address || 'Home')}: ${cs.fit_score ?? 0}/100 &bull; ${tierLbl}</span>`;
          }).join('')}</div>` : ''}
          ${q.share_url ? `<a href="${escapeHtml(q.share_url)}" target="_blank" rel="noopener" style="font-size:0.76rem;color:#60a5fa;word-break:break-all">${escapeHtml(q.share_url)}</a>` : ''}
          <textarea class="as-search-input q-msg-edit" data-qid="${escapeHtml(q.id)}" rows="3" style="font-size:0.78rem;padding:8px">${escapeHtml(q.draft_client_message || '')}</textarea>
          <div style="display:flex;gap:6px;flex-wrap:wrap">
            ${q.status === 'scraping' && q.batch_id ? `<button type="button" class="as-btn as-btn-sm btn-q-sync-scrape" data-qid="${escapeHtml(q.id)}">Sync Scraped Homes</button>` : ''}
            <button type="button" class="as-btn as-btn-sm as-btn-brand btn-q-approve" data-qid="${escapeHtml(q.id)}">Approve &amp; Copy Message</button>
            <button type="button" class="as-btn as-btn-sm btn-q-dismiss" data-qid="${escapeHtml(q.id)}">Dismiss</button>
          </div>
        </div>
      `).join('');

      body.querySelectorAll('.btn-q-approve').forEach(btn => {
        btn.addEventListener('click', async () => {
          const qid = btn.getAttribute('data-qid');
          const ta = body.querySelector(`.q-msg-edit[data-qid="${qid}"]`);
          const msg = ta ? ta.value.trim() : '';
          btn.disabled = true;
          try {
            await curationFetch('approve_curation', { curation_id: qid, draft_client_message: msg });
            if (msg) await navigator.clipboard.writeText(msg).catch(() => {});
            notify('Approved & copied message for Google Voice!', 'success');
            await loadQueues();
            if (currentCustomer) await loadCustomerById(currentCustomer.id);
          } catch (err) {
            notify('Approve failed: ' + err.message, 'error');
            btn.disabled = false;
          }
        });
      });
      body.querySelectorAll('.btn-q-sync-scrape').forEach(btn => {
        btn.addEventListener('click', async () => {
          const qid = btn.getAttribute('data-qid');
          btn.disabled = true;
          try {
            const res = await curationFetch('sync_scraping_queue', { curation_id: qid });
            if (res.synced_count > 0) {
              notify(`Synced ${res.synced[0]?.total_count || 0} homes into Pending Approval!`, 'success');
            } else {
              notify('Batch is still scraping/validating — try again shortly.', 'info');
            }
            await loadQueues();
          } catch (err) {
            notify('Sync failed: ' + err.message, 'error');
            btn.disabled = false;
          }
        });
      });
      body.querySelectorAll('.btn-q-dismiss').forEach(btn => {
        btn.addEventListener('click', async () => {
          const qid = btn.getAttribute('data-qid');
          btn.disabled = true;
          try {
            await curationFetch('dismiss_curation', { curation_id: qid });
            await loadQueues();
          } catch (err) {
            notify('Dismiss failed: ' + err.message, 'error');
            btn.disabled = false;
          }
        });
      });
      return;
    }

    const list = cachedQueues[activeQueueTab] || [];
    if (!list.length) {
      body.innerHTML = '<div style="font-size:0.82rem;color:var(--muted)">Nothing queued in this view right now.</div>';
      return;
    }
    const fmtStatus = (v) => String(v || '').replace(/_/g, ' ').replace(/\b\w/g, (m) => m.toUpperCase());
    body.innerHTML = list.slice(0, 12).map(c => {
      const name = c.alias || c.full_name || 'Customer';
      const idStr = c.phone_last4 ? '#' + c.phone_last4 : 'Lead';
      const favCount = Array.isArray(c.interested_property_ids) ? c.interested_property_ids.length : 0;
      const moveNote = c.target_move_in_date || c.move_in_date || c.move_in_window || '';
      const badges = [];
      if (c.linked_app_id) badges.push(`<span class="pill pill-info" style="font-size:0.66rem">App ${escapeHtml(c.linked_app_id)}</span>`);
      if (c.application_status) badges.push(`<span class="pill pill-muted" style="font-size:0.66rem">${escapeHtml(fmtStatus(c.application_status))}</span>`);
      if (c.application_fee_status) {
        const feeCls = c.application_fee_status === 'paid' ? 'pill-success' : 'pill-muted';
        badges.push(`<span class="pill ${feeCls}" style="font-size:0.66rem">Fee: ${escapeHtml(fmtStatus(c.application_fee_status))}</span>`);
      }
      if (c.holding_status) {
        const holdCls = c.holding_status === 'refund_pending_24h' ? 'pill-warn' : (c.holding_status === 'paid' || c.holding_status === 'verified' ? 'pill-success' : 'pill-muted');
        const amt = c.holding_amount ? ` $${Number(c.holding_amount).toLocaleString()}` : '';
        badges.push(`<span class="pill ${holdCls}" style="font-size:0.66rem">Hold: ${escapeHtml(fmtStatus(c.holding_status))}${amt}</span>`);
      }
      if (Number(c.credit_balance) > 0) {
        badges.push(`<span class="pill pill-success" style="font-size:0.66rem">${Number(c.credit_balance)} Credit${Number(c.credit_balance) === 1 ? '' : 's'}</span>`);
      }
      if (c.tour_status) {
        const tourTxt = c.tour_code ? `Tour ${c.tour_code}: ${fmtStatus(c.tour_status)}` : `Tour: ${fmtStatus(c.tour_status)}`;
        badges.push(`<span class="pill pill-info" style="font-size:0.66rem">${escapeHtml(tourTxt)}</span>`);
      }
      if (c.last_email_type) {
        badges.push(`<span class="pill pill-muted" style="font-size:0.66rem">Email: ${escapeHtml(fmtStatus(c.last_email_type))}</span>`);
      }
      if (favCount > 0) {
        badges.push(`<span class="pill pill-info" style="font-size:0.66rem">&#9829; ${favCount} Fav${favCount === 1 ? '' : 's'}</span>`);
      }
      const nextText = c.next_action || c.curation_stage || '';
      const nextColor = c.holding_status === 'refund_pending_24h' ? '#fbbf24' : '#93c5fd';
      return `
        <div class="as-qcard">
          <div style="display:flex;justify-content:space-between;align-items:center;gap:6px">
            <strong style="font-size:0.88rem">${escapeHtml(name)} <span class="as-id-badge">${escapeHtml(idStr)}</span></strong>
            <span class="pill pill-muted" style="font-size:0.68rem">${escapeHtml(c.source_channel || 'google_voice')}</span>
          </div>
          <div style="font-size:0.78rem;color:var(--muted)">
            ${escapeHtml(c.target_city || 'City TBD')} &bull; ${c.target_beds || '?'}bd ${c.max_budget ? '&bull; $' + Number(c.max_budget).toLocaleString() : ''}
            ${moveNote ? '&bull; Move: ' + escapeHtml(moveNote) : ''}
          </div>
          ${badges.length ? `<div style="display:flex;gap:4px;flex-wrap:wrap;margin-top:2px">${badges.join('')}</div>` : ''}
          ${nextText ? `<div style="font-size:0.76rem;color:${nextColor}">${escapeHtml(nextText)}</div>` : ''}
          <div>
            <button type="button" class="as-btn as-btn-sm as-btn-brand btn-q-open-cust" data-id="${escapeHtml(c.id)}">Open Customer</button>
          </div>
        </div>
      `;
    }).join('');
    body.querySelectorAll('.btn-q-open-cust').forEach(btn => {
      btn.addEventListener('click', () => loadCustomerById(btn.getAttribute('data-id')));
    });
  }

  function readBuilderPayload() {
    return {
      customer_id: currentCustomer ? currentCustomer.id : undefined,
      client_name: currentCustomer ? (currentCustomer.alias || currentCustomer.full_name || '') : undefined,
      city: (document.getElementById('mb-city')?.value || '').trim(),
      state: (document.getElementById('mb-state')?.value || '').trim().toUpperCase(),
      min_beds: Number(document.getElementById('mb-beds')?.value || 3),
      min_baths: Number(document.getElementById('mb-baths')?.value || 1),
      client_cue: document.getElementById('mb-cue')?.value || 'standard',
      move_in_window: document.getElementById('mb-movein-window')?.value || 'immediate',
      target_move_in_date: (document.getElementById('mb-movein-date')?.value || '').trim(),
      scrape_min_rent: Number(document.getElementById('mb-scrape-min')?.value || 1000),
      scrape_max_rent: Number(document.getElementById('mb-scrape-max')?.value || 1500),
      publish_min_rent: Number(document.getElementById('mb-pub-min')?.value || 1000),
      publish_max_rent: Number(document.getElementById('mb-pub-max')?.value || 1500),
      target_min_rent: Number(document.getElementById('mb-pub-min')?.value || 1000),
      target_max_rent: Number(document.getElementById('mb-pub-max')?.value || 1500),
      target_count: Number(document.getElementById('mb-qty')?.value || 12),
      include_adjacent: !!document.getElementById('mb-adjacent')?.checked,
      auto_top_up: !!document.getElementById('mb-autoscape')?.checked,
    };
  }

  async function handlePreviewStrategy() {
    const payload = readBuilderPayload();
    if (!payload.city) return notify('Enter a target city first.', 'error');
    const box = document.getElementById('mb-preview-box');
    const btn = document.getElementById('btn-preview-strategy');
    if (btn) btn.disabled = true;
    try {
      const data = await curationFetch('preview_strategy', payload);
      const inv = data.inventory_summary || {};
      const pp = data.pricing_preview || {};
      const samples = (pp.sample_adjustments || []).map(s =>
        `<li>${escapeHtml(s.address)} — Original <strong>$${s.original_rent}</strong> &rarr; Published <strong>$${s.adjusted_rent}</strong></li>`
      ).join('');
      if (box) {
        box.classList.add('active');
        box.innerHTML = `
          <div style="font-weight:700;margin-bottom:6px;color:#86efac">Strategy Recommendation: ${escapeHtml(String(data.recommended_strategy || '').replace(/_/g, ' ').toUpperCase())}</div>
          <div style="margin-bottom:8px;line-height:1.5">
            Target-tier matches: <strong>${inv.exact_city_at_target || 0}</strong> &bull;
            Scrape-tier matches ($${pp.scrape_range?.min}&ndash;$${pp.scrape_range?.max}): <strong>${inv.exact_city_at_scrape_range || 0}</strong> &bull;
            Verified fresh (48h): <strong>${inv.fresh_verified_48h_at_scrape || 0}</strong> &bull;
            Needs live check: <strong>${inv.stale_needs_availability_check || 0}</strong> &bull;
            Adjacent matches: <strong>${inv.adjacent_cities_available || 0}</strong> &bull;
            Post-scrape &ldquo;no evictions&rdquo; excluded: <strong>${inv.excluded_eviction_conflicts || 0}</strong> &bull;
            Apify top-up gap: <strong>${inv.apify_top_up_gap || 0}</strong>
          </div>
          ${samples ? `<div style="font-weight:700;font-size:0.76rem;color:var(--muted);margin-bottom:4px">Sample Two-Range Price Preview (Scrape &rarr; Publish):</div><ul style="margin:0 0 0 18px;padding:0">${samples}</ul>` : ''}
        `;
      }
    } catch (err) {
      notify('Preview failed: ' + err.message, 'error');
    } finally {
      if (btn) btn.disabled = false;
    }
  }

  async function handleBuildCuration() {
    const payload = readBuilderPayload();
    if (!payload.city) return notify('Enter a target city first.', 'error');
    const btn = document.getElementById('btn-build-curation');
    const box = document.getElementById('mb-preview-box');
    if (btn) { btn.disabled = true; btn.textContent = 'Checking Availability & Staging…'; }
    try {
      const data = await curationFetch('match_and_fill', payload);
      if (box) {
        box.classList.add('active');
        box.innerHTML = `
          <div style="font-weight:700;color:#86efac;margin-bottom:4px">Staged ${data.count || 0} Verified Homes into Pending Curations</div>
          <div style="font-size:0.8rem;color:var(--muted)">
            Off-market retired: ${data.retired_off_market_count || 0} &bull; Post-scrape eviction conflicts excluded: ${data.excluded_eviction_conflicts || 0}
          </div>
          ${data.share_url ? `<div style="margin-top:6px"><a href="${escapeHtml(data.share_url)}" target="_blank" rel="noopener" style="color:#60a5fa">${escapeHtml(data.share_url)}</a></div>` : ''}
        `;
      }
      activeQueueTab = 'pending_curations';
      document.querySelectorAll('[data-qtab]').forEach(t => t.classList.toggle('active', t.getAttribute('data-qtab') === 'pending_curations'));
      await loadQueues();
      notify('Curated list staged in Pending Curations for your approval!', 'success');
    } catch (err) {
      notify('Build curation failed: ' + err.message, 'error');
    } finally {
      if (btn) { btn.disabled = false; btn.textContent = 'Build & Stage Curated List'; }
    }
  }

  function escapeHtml(str) {
    if (!str) return '';
    return String(str)
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;')
      .replace(/'/g, '&#039;');
  }

})();
