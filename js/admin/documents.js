/* Choice Properties — Admin Official Documents Center & Situational Letter Studio */
(function () {
  'use strict';

  function readyDeps() { return window.AdminShell && window.CP && CP.sb && CP.Auth; }
  function waitReady(ms) {
    return new Promise((res, rej) => {
      const start = Date.now();
      (function tick() {
        if (readyDeps()) return res();
        if (Date.now() - start > ms) return rej(new Error('Admin tools failed to load.'));
        setTimeout(tick, 80);
      })();
    });
  }

  let S = null;
  let _docs = [];
  let _apps = [];
  let _landlords = [];
  let _properties = [];

  const esc = (v) => (S && S.esc ? S.esc(v) : String(v ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c])));
  const fmtDate = (d) => (S && S.fmtDate ? S.fmtDate(d) : (d ? new Date(d).toLocaleDateString() : '—'));

  const TEMPLATES = [
    { kind: 'residency_verification', cat: 'Tenant Proof', title: 'Proof of Residency Letter', desc: 'For banks, DMV, schools, employers, or visa verification.', target: 'app_optional' },
    { kind: 'rental_verification_vor', cat: 'Tenant Proof', title: 'Verification of Rent (VOR)', desc: 'Certified tenancy & on-time payment history ledger.', target: 'app_optional' },
    { kind: 'zero_balance_clearance', cat: 'Tenant Proof', title: 'Zero-Balance Clearance ($0.00)', desc: 'Move-out good standing & zero balance owed certificate.', target: 'app_optional' },
    { kind: 'payment_arrangement', cat: 'Situational', title: 'Payment Plan Agreement', desc: 'Formal promise-to-pay & structured installment schedule.', target: 'app_optional' },
    { kind: 'holding_refund_release', cat: 'Situational', title: 'Holding 100% Refund Release', desc: 'Pre-lease cancellation & full holding deposit refund notice.', target: 'app_optional' },
    { kind: 'key_surrender_receipt', cat: 'Situational', title: 'Key Surrender Receipt', desc: 'Access device return log, forwarding address & closeout.', target: 'app_optional' },
    { kind: 'early_termination_release', cat: 'Situational', title: 'Early Termination & Release', desc: 'Mutual lease surrender & early release confirmation.', target: 'app_optional' },
    { kind: 'lease_violation_notice', cat: 'Compliance', title: 'Lease Violation Notice', desc: 'Formal breach cure notice with statutory timeframe.', target: 'app_optional' },
    { kind: 'violation_cleared_memo', cat: 'Compliance', title: 'Violation Resolved Memo', desc: 'Restores tenant file to compliant good standing.', target: 'app_optional' },
    { kind: 'vacate_acknowledgment', cat: 'Compliance', title: 'Intent to Vacate Receipt', desc: 'Move-out date & closeout inspection acknowledgment.', target: 'app_optional' },
    { kind: 'property_representation', cat: 'Trust Credential', title: 'Property Representation Cert', desc: 'QR-verifiable proof that Choice Properties manages the unit.', target: 'property_optional' },
    { kind: 'payment_authorization_memo', cat: 'Trust Credential', title: 'Anti-Scam Payment Protocol', desc: 'Official verified payment & anti-fraud protection memo.', target: 'app_optional' },
    { kind: 'landlord_annual_summary', cat: 'Landlord Trust', title: 'Annual 1099 Tax Summary', desc: 'Year-end owner gross rent, fees & net distribution rollup.', target: 'landlord' },
    { kind: 'maintenance_work_order', cat: 'Operations', title: 'Maintenance Work Order Proof', desc: 'Authorized vendor repair scope, amount & completion record.', target: 'property_optional' },
  ];

  const PRESETS = {
    bank_residency: {
      category: 'verification',
      title: 'Official Residency & Tenancy Confirmation',
      subject: 'Third-Party Address & Occupancy Verification',
      addressed_to: 'To Whom It May Concern (Financial Institution / Verification Officer)',
      body: 'This letter serves as official institutional confirmation from Choice Properties that the individual named above is an approved and verified resident at the referenced property address.\n\nOur residential leasing records reflect an active standing on file with verified occupancy and up-to-date account credentials as of the issue date shown above. Should your institution require independent verification of this letter, please scan the QR code below or visit our public verification portal using the SHA-256 document reference.',
      callout_title: 'Independent Verification Available',
      callout_tone: 'emerald',
      callout_text: 'Every official letter issued by Choice Properties carries a permanent SHA-256 cryptographic digest verifiable 24/7 via /verify-lease.html.',
      rows: [
        { label: 'Residency Verification Status', value: 'Confirmed in Good Standing' },
        { label: 'Verification Channel', value: 'Choice Properties Records Office (707-706-3137)' },
      ],
    },
    employer_attest: {
      category: 'verification',
      title: 'Official Housing & Relocation Attestation',
      subject: 'Residential Lease Confirmation for Employer / Relocation Office',
      addressed_to: 'Human Resources / Relocation Department',
      body: 'Choice Properties hereby confirms residential housing accommodations for the employee named above at the property address referenced in this letter.\n\nAll standard screening, residential occupancy terms, and official lease administration are managed directly through Choice Properties Residential Leasing Operations.',
      callout_title: 'Official Verification Contact',
      callout_tone: 'gold',
      callout_text: 'Verify authenticity directly by scanning the QR seal below.',
      rows: [
        { label: 'Housing Management', value: 'Choice Properties' },
        { label: 'Account Standing', value: 'Active / Verified' },
      ],
    },
    payment_accom: {
      category: 'financial',
      title: 'Official Payment Accommodation Memorandum',
      subject: 'Approved Ledger Scheduling & Grace Confirmation',
      addressed_to: 'Resident Account Holder',
      body: 'Choice Properties confirms approval of the payment accommodation outlined in this memorandum for the referenced residential account.\n\nAll payments submitted toward this schedule will receive a numbered, SHA-256 sealed Official Payment Receipt upon verification. Please retain this memorandum alongside your Tenant Portal ledger records.',
      callout_title: 'Receipt & Ledger Policy',
      callout_tone: 'gold',
      callout_text: 'Always verify payment receipts via your Tenant Portal or the official QR verification page.',
      rows: [
        { label: 'Accommodation Status', value: 'Approved by Administration' },
        { label: 'Official Fee Note', value: 'Standard $50 application fee (waived only when explicitly waived or covered by credit)' },
      ],
    },
    mutual_release: {
      category: 'settlement',
      title: 'Mutual Cancellation & Full Refund Confirmation',
      subject: 'Zero-Penalty Pre-Lease Release & Holding Deposit Return',
      addressed_to: 'Applicant / Prospective Resident',
      body: 'This letter confirms that the referenced reservation / holding file has been mutually released prior to lease execution. In accordance with Choice Properties\' Holding Deposit Policy, 100% of any paid holding deposit is refundable prior to lease signing even if an applicant elects not to proceed.\n\nNo early cancellation penalties or forfeiture charges apply.',
      callout_title: '100% Pre-Lease Refund Policy',
      callout_tone: 'emerald',
      callout_text: 'All holding deposits remain 100% refundable at any time prior to lease execution.',
      rows: [
        { label: 'Refund Eligibility', value: '100% Refundable (Pre-Lease)' },
        { label: 'Further Obligations', value: 'None — File Mutually Released' },
      ],
    },
    anti_scam: {
      category: 'compliance',
      title: 'Official Verified Communications & Payment Notice',
      subject: 'Client Protection & Anti-Impersonation Protocol',
      addressed_to: 'Prospective Resident / Authorized Property Contact',
      body: 'For your protection, Choice Properties issues this official verification notice confirming authentic leasing representation and verified payment confirmation procedures.\n\nAll official documents, leases, receipts, and representation letters issued by Choice Properties include a cryptographic QR seal verifiable at our official domain. Never trust unverified third-party solicitations or off-platform claims.',
      callout_title: 'Official Verification Line',
      callout_tone: 'gold',
      callout_text: 'Official Choice Properties Leasing Desk: 707-706-3137 · Always check QR verification seals before wiring or sending funds.',
      rows: [
        { label: 'Authorized Operator', value: 'Choice Properties' },
        { label: 'Official Phone', value: '707-706-3137' },
      ],
    },
    blank: {
      category: 'executive',
      title: '',
      subject: '',
      addressed_to: '',
      body: '',
      callout_title: '',
      callout_tone: 'gold',
      callout_text: '',
      rows: [],
    },
  };

  function addKvRow(label = '', value = '') {
    const list = document.getElementById('cl-kv-list');
    if (!list) return;
    const row = document.createElement('div');
    row.className = 'kv-row';
    row.innerHTML = `
      <input class="field-inp kv-label" placeholder="Field Label (e.g. Verified Term)" value="${esc(label)}">
      <input class="field-inp kv-val" placeholder="Field Value (e.g. 12 Months Active)" value="${esc(value)}">
      <button type="button" class="btn btn-ghost btn-sm kv-del" title="Remove">✕</button>
    `;
    row.querySelector('.kv-del').addEventListener('click', () => row.remove());
    list.appendChild(row);
  }

  function applyPreset(key) {
    const p = PRESETS[key];
    if (!p) return;
    document.getElementById('cl-category').value = p.category || 'executive';
    document.getElementById('cl-title').value = p.title || '';
    document.getElementById('cl-subject').value = p.subject || '';
    document.getElementById('cl-addressed-to').value = p.addressed_to || '';
    document.getElementById('cl-body').value = p.body || '';
    document.getElementById('cl-callout-title').value = p.callout_title || '';
    document.getElementById('cl-callout-tone').value = p.callout_tone || 'gold';
    document.getElementById('cl-callout-text').value = p.callout_text || '';
    const kvList = document.getElementById('cl-kv-list');
    kvList.innerHTML = '';
    (p.rows || []).forEach((r) => addKvRow(r.label, r.value));
  }

  function triggerDownload(url) {
    const a = document.createElement('a');
    a.href = url;
    a.target = '_blank';
    a.rel = 'noopener noreferrer';
    document.body.appendChild(a);
    a.click();
    a.remove();
  }

  function syncLinkTargets() {
    const mode = document.getElementById('cl-link-mode').value;
    document.getElementById('cl-target-app-wrap').style.display = mode === 'app' ? '' : 'none';
    document.getElementById('cl-target-ll-wrap').style.display = mode === 'landlord' ? '' : 'none';
    document.getElementById('cl-target-prop-wrap').style.display = mode === 'property' ? '' : 'none';
  }

  function populateSelectors() {
    const appSel = document.getElementById('cl-app-id');
    appSel.innerHTML = '<option value="">— Select Application —</option>' +
      _apps.map((a) => `<option value="${esc(a.app_id)}">${esc(a.app_id)} · ${esc(((a.first_name || '') + ' ' + (a.last_name || '')).trim())} (${esc(a.property_address || 'No address')})</option>`).join('');

    const llSel = document.getElementById('cl-landlord-id');
    llSel.innerHTML = '<option value="">— Select Landlord —</option>' +
      _landlords.map((l) => `<option value="${esc(l.id)}">${esc(l.contact_name || l.business_name || l.email)} (${esc(l.email || '')})</option>`).join('');

    const propSel = document.getElementById('cl-property-id');
    propSel.innerHTML = '<option value="">— Select Property —</option>' +
      _properties.map((p) => `<option value="${esc(p.id)}">${esc(p.address || p.title || p.id)}${p.city ? ', ' + esc(p.city) : ''}</option>`).join('');

    // Auto-fill recipient details when target changes
    appSel.addEventListener('change', () => {
      const a = _apps.find((x) => x.app_id === appSel.value);
      if (!a) return;
      document.getElementById('cl-recipient-name').value = `${a.first_name || ''} ${a.last_name || ''}`.trim();
      document.getElementById('cl-recipient-email').value = a.email || '';
      document.getElementById('cl-property-address').value = a.property_address || '';
    });
    llSel.addEventListener('change', () => {
      const l = _landlords.find((x) => x.id === llSel.value);
      if (!l) return;
      document.getElementById('cl-recipient-name').value = l.contact_name || l.business_name || '';
      document.getElementById('cl-recipient-email').value = l.email || '';
    });
    propSel.addEventListener('change', () => {
      const p = _properties.find((x) => x.id === propSel.value);
      if (!p) return;
      document.getElementById('cl-property-address').value = [p.address, [p.city, p.state].filter(Boolean).join(', '), p.zip].filter(Boolean).join(', ');
    });
  }

  async function loadLookups() {
    const sb = CP.sb();
    const [appsRes, llRes, propRes] = await Promise.allSettled([
      sb.from('applications').select('app_id,first_name,last_name,email,property_address').order('created_at', { ascending: false }).limit(120),
      sb.rpc('admin_list_landlords', { p_page: 0, p_per_page: 120 }),
      sb.from('properties').select('id,title,address,city,state,zip,landlord_id').order('created_at', { ascending: false }).limit(120),
    ]);
    if (appsRes.status === 'fulfilled' && Array.isArray(appsRes.value?.data)) _apps = appsRes.value.data;
    if (llRes.status === 'fulfilled') {
      const d = llRes.value?.data;
      _landlords = (d && d.rows) ? d.rows : (Array.isArray(d) ? d : []);
    }
    if (propRes.status === 'fulfilled' && Array.isArray(propRes.value?.data)) _properties = propRes.value.data;
    populateSelectors();

    // Respect ?app_id= deep link
    const deepApp = new URLSearchParams(location.search).get('app_id');
    if (deepApp) {
      document.getElementById('cl-link-mode').value = 'app';
      syncLinkTargets();
      const appSel = document.getElementById('cl-app-id');
      appSel.value = deepApp;
      appSel.dispatchEvent(new Event('change'));
      document.getElementById('vault-search').value = deepApp;
    }
  }

  async function openTemplateModal(tpl) {
    const fields = [];
    if (tpl.target === 'landlord') {
      fields.push({
        name: 'landlord_id',
        label: 'Landlord Account *',
        type: 'select',
        required: true,
        options: _landlords.map((l) => ({ value: l.id, label: (l.contact_name || l.business_name || l.email || l.id) })),
      });
    } else if (tpl.target === 'property_optional') {
      fields.push({
        name: 'property_id',
        label: 'Property Listing (optional)',
        type: 'select',
        value: '',
        options: [{ value: '', label: '— Enter manually below —' }].concat(
          _properties.map((p) => ({ value: p.id, label: [p.address, p.city, p.state].filter(Boolean).join(', ') }))
        ),
      });
    } else {
      fields.push({
        name: 'app_id',
        label: 'Linked Application File (optional)',
        type: 'select',
        value: '',
        options: [{ value: '', label: '— Standalone Recipient (enter below) —' }].concat(
          _apps.map((a) => ({ value: a.app_id, label: `${a.app_id} · ${(a.first_name || '')} ${(a.last_name || '')} (${a.property_address || ''})` }))
        ),
      });
    }

    fields.push({ name: 'recipient_name', label: 'Recipient Name (auto-filled if linked above)', placeholder: 'e.g. Jordan Mercer' });
    fields.push({ name: 'recipient_email', label: 'Recipient Email (optional)', placeholder: 'recipient@example.com' });
    fields.push({ name: 'property_address', label: 'Property Address (auto-filled if linked above)', placeholder: 'e.g. 608 Maple Ave, Yukon, OK 73099' });

    if (tpl.kind === 'residency_verification') {
      fields.push({ name: 'addressed_to', label: 'Addressed To', placeholder: 'e.g. Chase Bank / DMV / Employer Verification' });
      fields.push({ name: 'purpose', label: 'Verification Purpose', placeholder: 'e.g. Bank Account / Employment Relocation' });
    }
    if (['payment_arrangement', 'holding_refund_release', 'early_termination_release', 'maintenance_work_order'].includes(tpl.kind)) {
      fields.push({ name: 'amount', label: 'Amount ($)', type: 'number', placeholder: '0.00' });
    }
    if (['payment_arrangement', 'holding_refund_release', 'key_surrender_receipt', 'early_termination_release', 'lease_violation_notice', 'violation_cleared_memo', 'vacate_acknowledgment', 'maintenance_work_order', 'property_representation'].includes(tpl.kind)) {
      fields.push({ name: 'effective_date', label: 'Effective / Action Date (YYYY-MM-DD)', value: new Date().toISOString().slice(0, 10) });
    }
    if (tpl.kind === 'holding_refund_release') {
      fields.push({ name: 'payment_method', label: 'Refund Method', placeholder: 'e.g. Cash App / Venmo / ACH / Original Method' });
      fields.push({ name: 'transaction_ref', label: 'Refund Transaction Reference', placeholder: 'Optional ref #' });
    }
    if (tpl.kind === 'key_surrender_receipt') {
      fields.push({ name: 'forwarding_address', label: 'Tenant Forwarding Address', placeholder: 'Street, City, State ZIP' });
    }
    if (['lease_violation_notice', 'early_termination_release', 'holding_refund_release', 'payment_arrangement'].includes(tpl.kind)) {
      fields.push({ name: 'reason', label: 'Specific Reason / Terms Summary', type: 'textarea', rows: 2 });
    }
    if (tpl.kind === 'landlord_annual_summary') {
      fields.push({ name: 'tax_year', label: 'Tax Year', type: 'number', value: String(new Date().getUTCFullYear()) });
      fields.push({ name: 'management_fee_pct', label: 'Management Fee (%)', type: 'number', value: '8' });
    }
    if (tpl.kind === 'maintenance_work_order') {
      fields.push({ name: 'vendor_name', label: 'Vendor / Contractor Name', placeholder: 'e.g. Summit HVAC & Plumbing LLC' });
      fields.push({ name: 'work_order_scope', label: 'Scope of Work Performed', type: 'textarea', rows: 2, placeholder: 'Detailed description of inspection/repair…' });
    }
    fields.push({ name: 'locale', label: 'Language', type: 'select', value: 'en', options: [{ value: 'en', label: 'English (EN)' }, { value: 'es', label: 'Spanish / Español (ES)' }] });
    fields.push({ name: 'notes', label: 'Coordinator Notes (optional)', type: 'textarea', rows: 2 });
    fields.push({ name: 'send_email', type: 'checkbox', label: 'Delivery', checkLabel: 'Email verifiable PDF immediately (if email available)', value: true });

    const form = await S.formSheet({
      title: 'Generate ' + tpl.title,
      submit: 'Stamp & Issue PDF',
      fields,
    });
    if (!form) return;

    S.toast('Generating ' + tpl.title + '…');
    const payload = {
      action: 'issue',
      doc_kind: tpl.kind,
      app_id: form.app_id || undefined,
      landlord_id: form.landlord_id || undefined,
      property_id: form.property_id || undefined,
      recipient_name: (form.recipient_name || '').trim() || undefined,
      recipient_email: (form.recipient_email || '').trim() || undefined,
      property_address: (form.property_address || '').trim() || undefined,
      addressed_to: (form.addressed_to || '').trim() || undefined,
      purpose: (form.purpose || '').trim() || undefined,
      amount: form.amount ? Number(form.amount) : undefined,
      work_order_amount: tpl.kind === 'maintenance_work_order' && form.amount ? Number(form.amount) : undefined,
      effective_date: (form.effective_date || '').trim() || undefined,
      payment_method: (form.payment_method || '').trim() || undefined,
      transaction_ref: (form.transaction_ref || '').trim() || undefined,
      forwarding_address: (form.forwarding_address || '').trim() || undefined,
      reason: (form.reason || '').trim() || undefined,
      tax_year: form.tax_year || undefined,
      management_fee_pct: form.management_fee_pct != null ? Number(form.management_fee_pct) : undefined,
      vendor_name: (form.vendor_name || '').trim() || undefined,
      work_order_scope: (form.work_order_scope || '').trim() || undefined,
      locale: form.locale || 'en',
      notes: (form.notes || '').trim() || undefined,
      send_email: !!form.send_email,
    };

    const res = await S.callFn('/generate-document', payload);
    if (!res?.ok) {
      S.toast('Error: ' + (res?.json?.error || 'Could not generate PDF'), 'error');
      return;
    }
    S.toast((res.json?.document?.doc_number || 'PDF') + ' issued' + (res.json?.email_sent ? ' & emailed!' : '!'), 'success');
    if (res.json?.signed_url) triggerDownload(res.json.signed_url);
    loadVault();
  }

  function renderTemplates() {
    const grid = document.getElementById('tpl-grid');
    grid.innerHTML = TEMPLATES.map((t, idx) => `
      <button type="button" class="tpl-card" data-tpl-idx="${idx}">
        <span class="tpl-cat">${esc(t.cat)}</span>
        <span class="tpl-title">${esc(t.title)}</span>
        <span class="tpl-desc">${esc(t.desc)}</span>
      </button>
    `).join('');
    grid.querySelectorAll('[data-tpl-idx]').forEach((btn) => {
      btn.addEventListener('click', () => openTemplateModal(TEMPLATES[Number(btn.dataset.tplIdx)]));
    });
  }

  function updateKpis(docs) {
    const total = docs.length;
    const active = docs.filter((d) => d.status === 'issued').length;
    const proofs = docs.filter((d) => ['residency_verification', 'rental_verification_vor', 'zero_balance_clearance'].includes(d.doc_kind)).length;
    const situational = docs.filter((d) => [
      'payment_arrangement', 'holding_refund_release', 'key_surrender_receipt', 'early_termination_release',
      'lease_violation_notice', 'violation_cleared_memo', 'vacate_acknowledgment', 'custom_official_letter',
    ].includes(d.doc_kind)).length;
    const trust = docs.filter((d) => [
      'property_representation', 'payment_authorization_memo', 'landlord_annual_summary',
      'maintenance_work_order', 'landlord_authorization', 'landlord_statement',
    ].includes(d.doc_kind)).length;
    const voided = docs.filter((d) => d.status === 'void').length;

    document.getElementById('kpi-total').textContent = total;
    document.getElementById('kpi-active').textContent = active;
    document.getElementById('kpi-proofs').textContent = proofs;
    document.getElementById('kpi-situational').textContent = situational;
    document.getElementById('kpi-trust').textContent = trust;
    document.getElementById('kpi-voided').textContent = voided;
  }

  function renderVault() {
    const container = document.getElementById('vault-list');
    const q = document.getElementById('vault-search').value.trim().toLowerCase();
    const kind = document.getElementById('vault-kind').value;
    const st = document.getElementById('vault-status').value;

    const filtered = _docs.filter((d) => {
      if (kind && d.doc_kind !== kind) return false;
      if (st && d.status !== st) return false;
      if (!q) return true;
      const hay = [
        d.doc_number, d.title, d.doc_kind, d.app_id, d.recipient_name,
        d.recipient_email, d.property_address, d.issued_by,
      ].map((x) => String(x || '').toLowerCase()).join(' ');
      return hay.includes(q);
    });

    document.getElementById('page-sub').textContent = `${filtered.length} of ${_docs.length} official record${_docs.length === 1 ? '' : 's'}`;

    if (!filtered.length) {
      container.innerHTML = '<div class="empty-state">No issued documents match these filters.</div>';
      return;
    }

    container.innerHTML = filtered.map((d) => {
      const statusCls = d.status === 'issued' ? 'pill-ok' : (d.status === 'void' ? 'pill-danger' : 'pill-muted');
      const verifyUrl = d.qr_verify_token ? `${location.origin}/verify-lease.html?t=${encodeURIComponent(d.qr_verify_token)}` : '';
      return `
        <div class="doc-row">
          <div class="doc-row-main">
            <div class="doc-title-line">
              <span class="pill pill-gold">${esc((d.doc_kind || 'doc').replace(/_/g, ' '))}</span>
              <span class="pill ${statusCls}">${esc(String(d.status || 'issued').toUpperCase())}</span>
              ${d.locale ? `<span class="pill pill-muted">${esc(String(d.locale).toUpperCase())}</span>` : ''}
              <span class="doc-title">${esc(d.title || 'Official Document')}</span>
            </div>
            <div class="doc-meta">
              <span style="font-family:monospace">${esc(d.doc_number || '—')}</span>
              &middot; Issued ${esc(fmtDate(d.issued_at))}
              ${d.recipient_name ? ` &middot; To: <strong>${esc(d.recipient_name)}</strong>` : ''}
              ${d.app_id ? ` &middot; App: <span style="font-family:monospace">${esc(d.app_id)}</span>` : ''}
              ${d.property_address ? ` &middot; ${esc(d.property_address)}` : ''}
              ${d.status === 'void' && d.void_reason ? `<br><span style="color:#fca5a5">Void reason: ${esc(d.void_reason)}</span>` : ''}
            </div>
          </div>
          <div class="doc-actions">
            <button type="button" class="btn btn-primary btn-sm" data-dl-id="${esc(d.id)}">Download PDF</button>
            ${verifyUrl ? `<button type="button" class="btn btn-ghost btn-sm" data-copy-url="${esc(verifyUrl)}">Copy Verify Link</button>` : ''}
            ${verifyUrl ? `<a class="btn btn-ghost btn-sm" href="/verify-lease.html?t=${encodeURIComponent(d.qr_verify_token)}" target="_blank" rel="noopener noreferrer">Verify Seal ↗</a>` : ''}
            ${d.status === 'issued' ? `<button type="button" class="btn btn-ghost btn-sm" data-void-id="${esc(d.id)}" data-doc-no="${esc(d.doc_number)}">Void</button>` : ''}
          </div>
        </div>
      `;
    }).join('');
  }

  async function loadVault() {
    const res = await S.callFn('/generate-document', { action: 'list', limit: 200 });
    if (!res?.ok) {
      document.getElementById('vault-list').innerHTML = `<div class="empty-state">Could not load vault: ${esc(res?.json?.error || 'Error')}</div>`;
      return;
    }
    _docs = Array.isArray(res.json?.documents) ? res.json.documents : [];
    updateKpis(_docs);
    renderVault();
  }

  async function handleCustomSubmit(e) {
    e.preventDefault();
    const btn = document.getElementById('cl-submit-btn');
    btn.disabled = true;
    btn.textContent = 'Generating…';
    try {
      const linkMode = document.getElementById('cl-link-mode').value;
      const appId = linkMode === 'app' ? document.getElementById('cl-app-id').value : undefined;
      const landlordId = linkMode === 'landlord' ? document.getElementById('cl-landlord-id').value : undefined;
      const propertyId = linkMode === 'property' ? document.getElementById('cl-property-id').value : undefined;

      const summaryRows = [];
      document.querySelectorAll('#cl-kv-list .kv-row').forEach((r) => {
        const l = r.querySelector('.kv-label').value.trim();
        const v = r.querySelector('.kv-val').value.trim();
        if (l && v) summaryRows.push({ label: l, value: v });
      });

      const amtRaw = document.getElementById('cl-amount').value;
      const res = await S.callFn('/generate-document', {
        action: 'issue',
        doc_kind: 'custom_official_letter',
        category: document.getElementById('cl-category').value,
        app_id: appId || undefined,
        landlord_id: landlordId || undefined,
        property_id: propertyId || undefined,
        title: document.getElementById('cl-title').value.trim(),
        subject: document.getElementById('cl-subject').value.trim() || undefined,
        recipient_name: document.getElementById('cl-recipient-name').value.trim(),
        recipient_email: document.getElementById('cl-recipient-email').value.trim() || undefined,
        addressed_to: document.getElementById('cl-addressed-to').value.trim() || undefined,
        property_address: document.getElementById('cl-property-address').value.trim() || undefined,
        effective_date: document.getElementById('cl-effective-date').value || undefined,
        amount: amtRaw ? Number(amtRaw) : undefined,
        locale: document.getElementById('cl-locale').value,
        signatory_name: document.getElementById('cl-signatory').value.trim() || undefined,
        summary_rows: summaryRows.length ? summaryRows : undefined,
        body_text: document.getElementById('cl-body').value.trim(),
        callout_title: document.getElementById('cl-callout-title').value.trim() || undefined,
        callout_tone: document.getElementById('cl-callout-tone').value,
        callout_text: document.getElementById('cl-callout-text').value.trim() || undefined,
        send_email: document.getElementById('cl-send-email').checked,
      });
      if (!res?.ok) {
        S.toast('Error: ' + (res?.json?.error || 'Could not generate official letter'), 'error');
        return;
      }
      S.toast((res.json?.document?.doc_number || 'Official Letter') + ' generated' + (res.json?.email_sent ? ' & emailed!' : '!'), 'success');
      if (res.json?.signed_url) triggerDownload(res.json.signed_url);
      await loadVault();
    } finally {
      btn.disabled = false;
      btn.textContent = 'Generate Stamped Official PDF';
    }
  }

  document.addEventListener('DOMContentLoaded', async () => {
    try { await waitReady(8000); }
    catch (e) {
      document.getElementById('vault-list').innerHTML = `<div class="empty-state">${esc(e.message)}</div>`;
      return;
    }
    S = window.AdminShell;
    const ok = await S.requireAdmin();
    if (!ok) return;

    renderTemplates();
    addKvRow();

    // Tab switching
    const btnCustom = document.getElementById('tab-custom-btn');
    const btnTpls = document.getElementById('tab-templates-btn');
    const viewCustom = document.getElementById('view-custom');
    const viewTpls = document.getElementById('view-templates');
    btnCustom.addEventListener('click', () => {
      viewCustom.style.display = '';
      viewTpls.style.display = 'none';
      btnCustom.className = 'btn btn-primary btn-sm';
      btnTpls.className = 'btn btn-ghost btn-sm';
    });
    btnTpls.addEventListener('click', () => {
      viewCustom.style.display = 'none';
      viewTpls.style.display = '';
      btnTpls.className = 'btn btn-primary btn-sm';
      btnCustom.className = 'btn btn-ghost btn-sm';
    });

    document.querySelectorAll('[data-preset]').forEach((b) => {
      b.addEventListener('click', () => applyPreset(b.dataset.preset));
    });
    document.getElementById('cl-link-mode').addEventListener('change', syncLinkTargets);
    document.getElementById('cl-add-kv').addEventListener('click', () => addKvRow());
    document.getElementById('custom-letter-form').addEventListener('submit', handleCustomSubmit);

    document.getElementById('vault-search').addEventListener('input', renderVault);
    document.getElementById('vault-kind').addEventListener('change', renderVault);
    document.getElementById('vault-status').addEventListener('change', renderVault);
    document.getElementById('vault-refresh-btn').addEventListener('click', loadVault);

    document.getElementById('vault-list').addEventListener('click', async (e) => {
      const dlBtn = e.target.closest('[data-dl-id]');
      if (dlBtn) {
        const res = await S.callFn('/generate-document', { action: 'download', document_id: dlBtn.dataset.dlId });
        if (!res?.ok || !res.json?.signed_url) { S.toast('Could not download PDF', 'error'); return; }
        triggerDownload(res.json.signed_url);
        return;
      }
      const copyBtn = e.target.closest('[data-copy-url]');
      if (copyBtn) {
        try { await navigator.clipboard.writeText(copyBtn.dataset.copyUrl); S.toast('Verification link copied!', 'success'); }
        catch { S.toast('Copy failed — use Verify Seal link directly', 'warn'); }
        return;
      }
      const voidBtn = e.target.closest('[data-void-id]');
      if (voidBtn) {
        const form = await S.formSheet({
          title: 'Void Document ' + (voidBtn.dataset.docNo || ''),
          submit: 'Confirm Void',
          fields: [{ name: 'reason', label: 'Void Reason (recorded permanently)', required: true, placeholder: 'e.g. Superseded by updated verification / typo correction' }],
        });
        if (!form || !form.reason?.trim()) return;
        const res = await S.callFn('/generate-document', { action: 'void', document_id: voidBtn.dataset.voidId, reason: form.reason.trim() });
        if (!res?.ok) { S.toast('Error: ' + (res?.json?.error || 'Could not void document'), 'error'); return; }
        S.toast('Document voided permanently.', 'success');
        loadVault();
      }
    });

    S.on && S.on('refresh', loadVault);
    await Promise.all([loadLookups(), loadVault()]);
  });
})();
