// Choice Properties -- public lease PDF cryptographic verification page
// Reads ?t=<qr_verify_token> from the URL, calls GET /functions/v1/verify-lease?t=...
// Displays only masked PII returned by the server.

(function () {
  'use strict';

  function esc(s) {
    return String(s == null ? '' : s).replace(/[&<>"']/g, c => ({
      '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;',
    })[c]);
  }
  function el(html) {
    const t = document.createElement('template');
    t.innerHTML = html.trim();
    return t.content;
  }
  function fmtDate(iso) {
    if (!iso) return '—';
    try {
      const d = new Date(iso);
      if (Number.isNaN(d.getTime())) return iso;
      return d.toLocaleString('en-US', {
        year: 'numeric', month: 'short', day: '2-digit',
        hour: '2-digit', minute: '2-digit', timeZoneName: 'short',
      });
    } catch { return iso; }
  }
  function fmtDateShort(iso) {
    if (!iso) return '—';
    try {
      const d = new Date(iso);
      if (Number.isNaN(d.getTime())) return iso;
      return d.toLocaleDateString('en-US', { year: 'numeric', month: 'short', day: '2-digit' });
    } catch { return iso; }
  }
  function fmtBytes(n) {
    if (typeof n !== 'number' || !Number.isFinite(n)) return '—';
    if (n < 1024) return `${n} bytes`;
    const kb = (n / 1024).toFixed(1);
    return `${kb} KB (${n.toLocaleString('en-US')} bytes)`;
  }
  function roleLabel(r) {
    return ({
      tenant:       'Tenant',
      co_applicant: 'Co-Applicant',
      guarantor:    'Guarantor',
      co_signer:    'Co-Signer',
      management:   'Landlord',
      amendment:    'Amendment Signer',
    })[r] || r;
  }
  function eventLabel(e) {
    return ({
      pre_sign:      'Issued for signing',
      tenant_signed: 'Signed by tenant',
      co_signed:     'Signed by co-applicant',
      countersigned: 'Fully executed',
      amended:       'Amended',
      renewed:       'Renewed',
      manual:        'Manual revision',
    })[e] || e || '—';
  }

  function render(state) {
    const body = document.getElementById('verify-body');
    if (!body) return;

    if (state.kind === 'error') {
      body.innerHTML = '';
      body.appendChild(el(`
        <div class="err-box">
          <strong>Verification failed</strong>
          ${esc(state.message || 'An unexpected error occurred while verifying this lease.')}
        </div>
      `));
      return;
    }

    if (state.kind === 'loading') return;

    const r       = state.result || {};
    const cat     = r.doc_category || 'lease';
    const summary = r.summary || {};
    const docStatus = String(summary.status || 'issued').toLowerCase();
    const isVoid  = docStatus === 'void';
    const isSup   = docStatus === 'superseded';
    const hashOk  = r.hash_match === true;
    const ok      = hashOk && !isVoid;
    const reason  = r.reason || (ok ? 'PDF matches recorded SHA-256 digest' : 'PDF bytes differ from the recorded hash');

    const auditNote = isVoid
      ? `<div class="audit-note">
           <strong>Document Voided.</strong> This official record was formally voided${summary.voided_at ? ' on ' + esc(fmtDate(summary.voided_at)) : ''} and is no longer active.
           ${summary.void_reason ? '<br>Reason: ' + esc(summary.void_reason) : ''}
         </div>`
      : isSup
      ? `<div class="audit-note">
           <strong>Superseded Edition.</strong> While the file integrity matches SHA-256, a newer official edition has superseded this version.
         </div>`
      : !hashOk
      ? `<div class="audit-note">
           <strong>Integrity warning.</strong> The bytes of the PDF on file do not match the SHA-256 recorded
           when this document was finalized. This event has been logged for review.
           If you believe the document was tampered with, please contact support immediately.
         </div>`
      : '';

    let detailsHtml = '';
    if (cat === 'lease') {
      const signersHtml = (summary.signers || []).map(s => `
        <div class="signer-row">
          <div class="signer-role">${esc(roleLabel(s.role))}</div>
          <div class="signer-name">${esc(s.display_name || '—')}</div>
          <div class="signer-date">${esc(fmtDate(s.signed_at))}</div>
        </div>
      `).join('') || '<div class="signer-row"><div class="signer-role">—</div><div class="signer-name" style="color:var(--muted)">No signers on file yet</div><div class="signer-date"></div></div>';

      const consents = summary.esign_consents_by_role || {};
      const consentsList = Object.keys(consents).map(k => `${esc(roleLabel(k))} × ${esc(consents[k])}`).join(' &middot; ') || 'None recorded';

      detailsHtml = `
        <div class="info-grid">
          <div class="info-item">
            <span class="info-label">Document Type</span>
            <span class="info-val">${esc(summary.title || 'Residential Lease Agreement')}</span>
          </div>
          <div class="info-item">
            <span class="info-label">State</span>
            <span class="info-val">${esc(summary.state_code || '—')}</span>
          </div>
          <div class="info-item">
            <span class="info-label">Lease status</span>
            <span class="info-val">${esc((summary.lease_status || '—').toString().replace(/_/g, ' '))}</span>
          </div>
          <div class="info-item">
            <span class="info-label">PDF version</span>
            <span class="info-val">v${esc(summary.pdf_version ?? '1')}</span>
          </div>
          <div class="info-item">
            <span class="info-label">Event</span>
            <span class="info-val">${esc(eventLabel(summary.event))}</span>
          </div>
          <div class="info-item">
            <span class="info-label">Lease term</span>
            <span class="info-val">${esc(fmtDateShort(summary.lease_start_date))} → ${esc(fmtDateShort(summary.lease_end_date))}</span>
          </div>
          <div class="info-item">
            <span class="info-label">PDF generated</span>
            <span class="info-val">${esc(fmtDate(summary.created_at))}</span>
          </div>
          <div class="info-item">
            <span class="info-label">Audit Certificate</span>
            <span class="info-val">${summary.certificate_appended ? 'Embedded' : 'None'}</span>
          </div>
          <div class="info-item">
            <span class="info-label">E-SIGN consents</span>
            <span class="info-val">${consentsList}</span>
          </div>
        </div>

        <div class="signers">
          <h3>Signers on this version</h3>
          ${signersHtml}
        </div>
      `;
    } else {
      const amountVal = summary.amount != null
        ? new Intl.NumberFormat('en-US', { style: 'currency', currency: summary.currency || 'USD' }).format(Number(summary.amount))
        : null;
      const categoryLabel = cat === 'receipt' ? 'Official Payment Receipt' : 'Official Choice Properties Document';
      const kindDisplay = String(summary.receipt_type || summary.doc_kind || '').replace(/_/g, ' ');
      detailsHtml = `
        <div class="info-grid">
          <div class="info-item">
            <span class="info-label">Category</span>
            <span class="info-val">${esc(categoryLabel)}</span>
          </div>
          <div class="info-item">
            <span class="info-label">Document Title</span>
            <span class="info-val">${esc(summary.title || kindDisplay || 'Official Record')}</span>
          </div>
          <div class="info-item">
            <span class="info-label">Document Number</span>
            <span class="info-val" style="font-family:monospace">${esc(summary.doc_number || '—')}</span>
          </div>
          <div class="info-item">
            <span class="info-label">Status</span>
            <span class="info-val">${esc(String(summary.status || 'issued').toUpperCase())}</span>
          </div>
          <div class="info-item">
            <span class="info-label">Issued To</span>
            <span class="info-val">${esc(summary.recipient_masked || 'Verified Party')}</span>
          </div>
          <div class="info-item">
            <span class="info-label">Property</span>
            <span class="info-val">${esc(summary.property_masked || 'Property on file')}</span>
          </div>
          ${summary.state_code ? `<div class="info-item"><span class="info-label">State</span><span class="info-val">${esc(summary.state_code)}</span></div>` : ''}
          ${amountVal ? `<div class="info-item"><span class="info-label">Amount</span><span class="info-val">${esc(amountVal)}</span></div>` : ''}
          <div class="info-item">
            <span class="info-label">Issued At</span>
            <span class="info-val">${esc(fmtDate(summary.issued_at || summary.created_at))}</span>
          </div>
        </div>
      `;
    }

    const statusHeadline = isVoid
      ? 'Document VOIDED / Revoked'
      : isSup
      ? 'Document Verified (Superseded Edition)'
      : ok
      ? 'Document Verified Authentic'
      : 'Document NOT Verified';
    const sealBadge = isVoid
      ? 'VOIDED'
      : ok
      ? 'SHA-256 SEAL VALID'
      : 'HASH MISMATCH';

    body.innerHTML = '';
    body.appendChild(el(`
      <div class="verify-status ${ok ? 'ok' : 'fail'}">
        <div class="verify-status-main">
          <div class="vs-icon" aria-hidden="true">${ok ? '✓' : '✗'}</div>
          <div>
            <div class="vs-title">${statusHeadline}</div>
            <div class="vs-sub">${esc(reason)}</div>
          </div>
        </div>
        <span class="seal-badge ${ok ? 'ok' : 'fail'}">${sealBadge}</span>
      </div>

      ${detailsHtml}

      <div class="hash-block">
        <span class="h-label">Recorded SHA-256</span>
        ${esc(r.stored_sha256 || '—')}
        <br><br>
        <span class="h-label">Re-computed SHA-256</span>
        <span class="${hashOk ? '' : 'h-mismatch'}">${esc(r.recomputed_sha256 || '—')}</span>
        <br><br>
        <span class="h-label">Verified at</span>
        ${esc(fmtDate(r.verified_at))}
        ${typeof r.size_bytes === 'number' ? `<br><br><span class="h-label">PDF size</span>${esc(fmtBytes(r.size_bytes))}` : ''}
      </div>

      ${auditNote}
    `));
  }

  async function verify() {
    const params = new URLSearchParams(window.location.search);
    const token  = (params.get('t') || params.get('token') || '').trim();
    if (!token) {
      render({ kind: 'error', message: 'No verification token in the URL. The link should look like /verify-lease.html?t=...' });
      return;
    }

    const cfg = window.CONFIG || {};
    const supaUrl  = cfg.SUPABASE_URL;
    const supaAnon = cfg.SUPABASE_ANON_KEY;
    if (!supaUrl || !supaAnon) {
      render({ kind: 'error', message: 'Verification service is not configured. Please refresh the page; if the error persists contact support.' });
      return;
    }

    const url = supaUrl.replace(/\/+$/, '') + '/functions/v1/verify-lease?t=' + encodeURIComponent(token);
    let resp;
    try {
      resp = await fetch(url, {
        method:  'GET',
        headers: {
          'apikey':        supaAnon,
          'Authorization': 'Bearer ' + supaAnon,
          'Accept':        'application/json',
        },
      });
    } catch (e) {
      render({ kind: 'error', message: 'Network error while contacting the verification service. ' + (e && e.message ? e.message : '') });
      return;
    }

    let payload = null;
    try { payload = await resp.json(); } catch { /* may be empty on 5xx */ }

    if (!resp.ok || !payload) {
      const msg = (payload && (payload.error || payload.message)) || `Verification failed (HTTP ${resp.status}).`;
      render({ kind: 'error', message: msg });
      return;
    }

    render({ kind: 'result', result: payload });
  }

  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', verify);
  } else {
    verify();
  }
})();
