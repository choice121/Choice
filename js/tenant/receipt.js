(function () {
  const params = new URLSearchParams(window.location.search);
  const hashParams = new URLSearchParams((window.location.hash || '').replace(/^#/, ''));
  const rawAppId = (params.get('app_id') || '').trim();
  const appId = /^cp-/i.test(rawAppId) ? rawAppId.toUpperCase() : rawAppId;
  const type = (params.get('type') || '').trim();
  const receiptId = (params.get('receipt_id') || '').trim();
  const applicantId = (params.get('applicant_id') || '').trim();
  const receiptToken = (hashParams.get('rt') || '').trim();

  if (receiptToken && window.history?.replaceState) {
    try {
      if (appId) sessionStorage.setItem('cpReceiptToken:' + appId, receiptToken);
      window.history.replaceState(null, '', window.location.pathname + window.location.search);
    } catch (_) {}
  }

  const paper = document.getElementById('receipt-paper');
  const state = document.getElementById('receipt-state');
  const printButton = document.getElementById('print-receipt');
  const printPageBtn = document.getElementById('print-page-btn');
  const copyBtn = document.getElementById('copy-receipt-no');
  const backLink = document.getElementById('portal-back-link');
  const langEnBtn = document.getElementById('lang-en');
  const langEsBtn = document.getElementById('lang-es');

  let _ctx = null;
  let _locale = 'en';

  function esc(value) {
    return String(value ?? '').replace(/[&<>"']/g, char => ({
      '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;'
    })[char]);
  }
  function money(value) {
    return new Intl.NumberFormat('en-US', { style: 'currency', currency: 'USD' }).format(Number(value || 0));
  }
  function fmtDate(value, loc) {
    if (!value) return loc === 'es' ? 'No registrado' : 'Not recorded';
    const parsed = new Date(value);
    if (Number.isNaN(parsed.getTime())) return loc === 'es' ? 'No registrado' : 'Not recorded';
    return parsed.toLocaleString(loc === 'es' ? 'es-US' : 'en-US', {
      year: 'numeric', month: 'long', day: 'numeric', hour: 'numeric', minute: '2-digit', timeZoneName: 'short'
    });
  }
  const VALID_RECEIPT_TYPES = new Set([
    'application_fee',
    'holding_deposit',
    'move_in_balance',
    'security_deposit',
    'monthly_rent',
    'late_fee',
    'refund',
  ]);
  const RECEIPT_SERIAL_CODE = {
    application_fee: 'APP',
    holding_deposit: 'HOLD',
    move_in_balance: 'MOV',
    security_deposit: 'SEC',
    monthly_rent: 'RNT',
    late_fee: 'LATE',
    refund: 'REF',
  };
  function formatDisplayReceiptNumber(raw, receiptType, refAppId) {
    const m = String(refAppId || '').match(/(\d{4})\d{4}-([A-Z0-9]{4,})/i);
    const year = m ? m[1] : String(new Date().getUTCFullYear());
    const code = m ? m[2].slice(0, 6).toUpperCase() : String(raw || '').replace(/[^A-Z0-9]/gi, '').slice(-6).toUpperCase();
    const kind = RECEIPT_SERIAL_CODE[receiptType] || 'APP';
    const tsMatch = String(raw || '').match(/(\d{4})$/);
    const check = tsMatch ? tsMatch[1] : '';
    return `REC-${year}-${kind}-${code}${check ? '-' + check : ''}`;
  }
  function showToast(msg) {
    document.querySelector('.copy-toast')?.remove();
    const el = document.createElement('div');
    el.className = 'copy-toast';
    el.textContent = msg;
    document.body.appendChild(el);
    setTimeout(() => el.remove(), 2200);
  }
  function getStoredFallbackAppId() {
    if (appId) return appId;
    try {
      const s = sessionStorage.getItem('pendingPortalAppId') || sessionStorage.getItem('lastSuccessAppId');
      if (s) return /^cp-/i.test(s) ? s.toUpperCase() : s;
    } catch (_) {}
    return '';
  }
  function readCachedReceiptToken(targetAppId) {
    if (receiptToken) return receiptToken;
    if (!targetAppId) return '';
    try {
      return sessionStorage.getItem('cpReceiptToken:' + (/^cp-/i.test(targetAppId) ? targetAppId.toUpperCase() : targetAppId)) || '';
    } catch (_) {
      return '';
    }
  }
  function showError(message) {
    const targetApp = getStoredFallbackAppId();
    const portalHref = '/tenant/portal.html' + (targetApp ? '?app_id=' + encodeURIComponent(targetApp) : '');
    state.innerHTML = esc(message) + ` <a href="${portalHref}">Open Resident Portal</a>.`;
  }

  async function performAutoLogin(targetAppId) {
    if (!targetAppId && !receiptId && !applicantId) return { session: null, receiptToken: '' };
    try {
      const res = await fetch('/api/tenant/auto-login', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          ...(targetAppId ? { app_id: targetAppId } : {}),
          ...(receiptId ? { receipt_id: receiptId } : {}),
          ...(applicantId ? { applicant_id: applicantId } : {}),
        }),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok || !data.ok) return { session: null, receiptToken: '' };
      const resolvedAppId = data.app_id || targetAppId;
      const freshRt = data.receipt_access_token || '';
      if (freshRt && resolvedAppId) {
        try { sessionStorage.setItem('cpReceiptToken:' + (/^cp-/i.test(resolvedAppId) ? resolvedAppId.toUpperCase() : resolvedAppId), freshRt); } catch (_) {}
      }
      let nextSession = null;
      if (data.token_hash && window.CP?.sb()) {
        const { data: otpData, error: otpErr } = await CP.sb().auth.verifyOtp({
          token_hash: data.token_hash,
          type: data.verification_type || 'magiclink',
        });
        if (!otpErr && otpData?.session) nextSession = otpData.session;
      }
      return { session: nextSession, receiptToken: freshRt };
    } catch (_) {
      return { session: null, receiptToken: '' };
    }
  }

  function renderReceipt(app, storedReceipt, downloadUrl, memberOverride) {
    _ctx = { app, storedReceipt, downloadUrl, memberOverride };
    const es = _locale === 'es';
    langEnBtn.classList.toggle('active', !es);
    langEsBtn.classList.toggle('active', es);

    const receiptType = storedReceipt?.receipt_type || type || 'application_fee';
    const isHolding = receiptType === 'holding_deposit';
    const isRefund = receiptType === 'refund';
    const paid = storedReceipt
      ? ['issued', 'active'].includes(storedReceipt.status)
      : (isHolding ? app.holding_fee_paid === true : (memberOverride ? memberOverride.payment_status === 'paid' : app.payment_status === 'paid'));
    if (!paid) {
      showError(es ? 'No se encontró un pago registrado para este recibo.' : 'No recorded payment was found for this receipt.');
      return;
    }

    const amount = storedReceipt ? storedReceipt.amount : isHolding
      ? app.holding_fee_amount
      : (memberOverride ? (memberOverride.payment_amount ?? memberOverride.screening_fee_amount ?? 50) : (app.payment_amount_collected ?? app.payment_amount_recorded ?? app.application_fee));
    const amountNumber = Number(amount);
    if (!Number.isFinite(amountNumber) || amountNumber < 0) {
      showError(es ? 'El registro de pago no contiene un monto válido.' : 'The payment record does not contain a valid amount.');
      return;
    }

    const appRef = String(app.app_id || appId);
    const serialType = RECEIPT_SERIAL_CODE[receiptType] || 'APP';
    const paidAt = storedReceipt?.paid_at || (isHolding
      ? (app.holding_fee_paid_at || app.payment_confirmed_at || app.payment_date)
      : (memberOverride?.payment_confirmed_at || app.payment_confirmed_at || app.payment_date));
    const paidTimestamp = paidAt ? Date.parse(paidAt) : 0;
    const rawSerial = storedReceipt?.receipt_number || `CP-REC-${serialType}-${appRef}-${paidTimestamp}`;
    const displayNo = formatDisplayReceiptNumber(rawSerial, receiptType, appRef);
    const issuedAt = storedReceipt?.issued_at || new Date().toISOString();
    const memberName = memberOverride ? `${memberOverride.first_name || ''} ${memberOverride.last_name || ''}`.trim() : '';
    const name = memberName || `${app.first_name || ''} ${app.last_name || ''}`.trim() || (es ? 'Residente' : 'Resident');
    const email = app.email || '';
    const method = storedReceipt?.payment_method
      || (memberOverride?.payment_card_last4 ? `${memberOverride.payment_card_brand || 'Card'} •••• ${memberOverride.payment_card_last4}` : null)
      || app.payment_method_confirmed
      || app.payment_method_recorded
      || (es ? 'No registrado' : 'Not recorded');
    const reference = storedReceipt?.transaction_ref
      || memberOverride?.payment_transaction_ref
      || app.payment_transaction_ref
      || app.payment_notes
      || (es ? 'No proporcionada' : 'Not provided');
    const address = app.property_address || (es ? 'Dirección no registrada' : 'Property address not recorded');
    const portalHref = `/tenant/portal.html?app_id=${encodeURIComponent(appRef)}`;
    backLink.href = portalHref;
    backLink.innerHTML = es ? '&larr; Portal del Residente' : '&larr; Resident Portal';
    copyBtn.textContent = es ? 'Copiar # Recibo' : 'Copy Receipt #';
    printPageBtn.textContent = es ? 'Imprimir' : 'Print';

    const TITLE_MAP = {
      application_fee:  { en: 'Residential Application Screening Fee', es: 'Tarifa de Evaluación de Solicitud' },
      holding_deposit:  { en: 'Property Reservation Holding Deposit', es: 'Depósito de Reserva de Propiedad' },
      move_in_balance:  { en: 'Move-In Settlement Payment', es: 'Pago de Liquidación de Mudanza' },
      security_deposit: { en: 'Refundable Security Deposit Receipt', es: 'Recibo de Depósito de Garantía Reembolsable' },
      monthly_rent:     { en: 'Monthly Residential Rent Receipt', es: 'Recibo Oficial de Renta Mensual' },
      late_fee:         { en: 'Late Payment Fee Receipt', es: 'Recibo de Cargo por Pago Tardío' },
      refund:           { en: 'Official Refund Issued Receipt', es: 'Recibo Oficial de Reembolso Emitido' },
    };
    const SUB_MAP = {
      application_fee:  { en: 'Activates formal verification & underwriting review (24–48 hrs).', es: 'Activa revisión formal de verificación (24–48 horas).' },
      holding_deposit:  { en: '100% credited toward move-in costs upon lease execution; 100% refundable prior to lease signing.', es: '100% acreditado hacia costos de mudanza al ejecutar contrato; 100% reembolsable antes de firmar.' },
      move_in_balance:  { en: 'Applied directly toward itemized lease move-in charges.', es: 'Aplicado directamente a los cargos de mudanza del contrato.' },
      security_deposit: { en: 'Held per statutory lease terms and itemized at move-out.', es: 'Resguardado conforme a la ley estatal y liquidado al finalizar el contrato.' },
      monthly_rent:     { en: 'Recorded as satisfied rental installment on resident ledger.', es: 'Registrado como pago de renta mensual completado.' },
      late_fee:         { en: 'Recorded late charge assessment on resident account.', es: 'Cargo por mora registrado en la cuenta del residente.' },
      refund:           { en: '100% refund confirmed and logged by Choice Properties.', es: 'Reembolso confirmado y registrado por Choice Properties.' },
    };
    const kindTitle = (TITLE_MAP[receiptType]?.[es ? 'es' : 'en']) || TITLE_MAP.application_fee[es ? 'es' : 'en'];
    const kindSub = (SUB_MAP[receiptType]?.[es ? 'es' : 'en']) || SUB_MAP.application_fee[es ? 'es' : 'en'];

    const rawBreakdown = Array.isArray(storedReceipt?.fee_breakdown) && storedReceipt.fee_breakdown.length
      ? storedReceipt.fee_breakdown
      : (Array.isArray(app.fee_breakdown) ? app.fee_breakdown : []);
    const creditApplied = receiptType === 'application_fee' && Boolean(app.credit_applied_id);

    const ledgerRows = (receiptType === 'application_fee' && rawBreakdown.length)
      ? rawBreakdown.map(row => {
          const lbl = row.name || row.label || row.role_label || (es ? 'Evaluación de Solicitante' : 'Applicant Screening');
          const role = row.role_label || row.roleLabel || '';
          const note = row.note ? ` — ${row.note}` : '';
          return `<tr>
            <td><strong>${esc(lbl)}</strong>${role && role !== lbl ? ` <span style="color:#5e7184">(${esc(role)})</span>` : ''}<span style="color:#5e7184;font-size:12px">${esc(note)}</span></td>
            <td class="amt">${esc(money(row.fee ?? 0))}</td>
          </tr>`;
        }).join('')
      : `<tr>
          <td><strong>${esc(kindTitle)}</strong><div style="color:#5e7184;font-size:12px;margin-top:2px">${esc(address)}${storedReceipt?.notes ? ' · ' + esc(storedReceipt.notes) : ''}</div></td>
          <td class="amt">${esc(money(amountNumber))}</td>
        </tr>`;

    const creditRowHtml = creditApplied
      ? `<tr class="credit-row">
          <td>${es ? 'Crédito de Solicitud Aplicado' : 'Application Credit Applied'}</td>
          <td class="amt">&minus;${esc(money(amountNumber))}</td>
        </tr>`
      : '';

    let contextHtml = '';
    if (isHolding) {
      const gross = app.move_in_costs != null && app.move_in_costs !== ''
        ? Number(app.move_in_costs)
        : (Number(app.monthly_rent || 0) + Number(app.security_deposit ?? app.monthly_rent ?? 0));
      const rem = gross > 0 ? Math.max(0, Math.round((gross - amountNumber) * 100) / 100) : null;
      const holdDays = app.holding_period_days != null && Number(app.holding_period_days) > 0 ? Number(app.holding_period_days) : null;
      const holdWindowText = holdDays
        ? (es ? `${holdDays} días (según su acuerdo de reserva)` : `${holdDays} days (per your written reservation offer)`)
        : (es ? 'Según su acuerdo escrito de reserva' : 'Per your written reservation agreement');
      const mathGrid = gross > 0
        ? `<div class="movein-grid">
            <div class="movein-tile"><span>${es ? 'Total estimado mudanza' : 'Est. Move-In Total'}</span><strong>${esc(money(gross))}</strong></div>
            <div class="movein-tile credit"><span>${es ? 'Crédito de reserva (100%)' : 'Holding Credit (100%)'}</span><strong>&minus;${esc(money(amountNumber))}</strong></div>
            <div class="movein-tile"><span>${es ? 'Saldo restante estimado' : 'Est. Balance Remaining'}</span><strong>${esc(money(rem))}</strong></div>
          </div>`
        : '';
      contextHtml = `<section class="context-box">
        <div class="context-title">${es ? 'Resumen de Reserva y Crédito de Mudanza' : 'Reservation &amp; Move-In Credit Summary'}</div>
        ${mathGrid}
        <ul class="context-list">
          <li>${es ? `<strong>Período de reserva exclusiva:</strong> ${esc(holdWindowText)}.` : `<strong>Exclusive hold window:</strong> ${esc(holdWindowText)}.`}</li>
          <li>${es ? '<strong>Garantía de reembolso:</strong> 100% reembolsable por cualquier motivo &mdash; incluso si decide no continuar &mdash; en cualquier momento antes de firmar el contrato.' : '<strong>Pre-lease refund guarantee:</strong> 100% fully refundable for any reason &mdash; including deciding not to proceed &mdash; anytime prior to lease signing.'}</li>
        </ul>
      </section>`;
    } else if (receiptType === 'application_fee') {
      contextHtml = `<section class="context-box">
        <div class="context-title">${es ? 'Próximos Pasos y Política de Solicitud' : 'What Happens Next &amp; Application Policy'}</div>
        <ul class="context-list">
          <li>${es ? '<strong>Revisión activa (24–48 horas):</strong> Su tarifa está confirmada y su expediente avanza a verificación formal.' : '<strong>Active review (24–48 hours):</strong> Your fee is confirmed and your application has moved into formal verification.'}</li>
          <li>${es ? '<strong>Política de créditos:</strong> Las tarifas no son reembolsables una vez iniciada la revisión; las solicitudes pagadas no aprobadas califican para <strong>2 créditos reutilizables</strong> (vigencia 30 días).' : '<strong>Credit protection:</strong> Application fees are non-refundable once review begins; paid applications not approved qualify for <strong>2 reusable application credits</strong> (30-day expiry).'}</li>
        </ul>
      </section>`;
    } else if (isRefund) {
      contextHtml = `<section class="context-box">
        <div class="context-title">${es ? 'Confirmación de Reembolso' : 'Refund Disbursement Record'}</div>
        <ul class="context-list">
          <li>${es ? 'Este comprobante confirma que el reembolso indicado fue autorizado y registrado por Choice Properties.' : 'This official receipt confirms the refund amount above has been issued and recorded on your account ledger.'}</li>
          ${storedReceipt?.notes ? `<li><strong>${es ? 'Detalle:' : 'Details:'}</strong> ${esc(storedReceipt.notes)}</li>` : ''}
        </ul>
      </section>`;
    } else {
      contextHtml = `<section class="context-box">
        <div class="context-title">${es ? 'Registro de Cuenta y Verificación' : 'Account Ledger &amp; Record Summary'}</div>
        <ul class="context-list">
          <li>${es ? 'Este pago ha sido verificado e ingresado en el libro contable oficial de arrendamiento de Choice Properties.' : 'This payment has been verified and posted to your official Choice Properties lease ledger.'}</li>
          ${storedReceipt?.notes ? `<li><strong>${es ? 'Notas:' : 'Ledger Notes:'}</strong> ${esc(storedReceipt.notes)}</li>` : ''}
        </ul>
      </section>`;
    }

    const shaDisplay = storedReceipt?.sha256 ? String(storedReceipt.sha256).slice(0, 24).toUpperCase() + '…' : '';

    paper.innerHTML = `
      <div class="watermark" aria-hidden="true"><span>${es ? (isRefund ? 'REEMBOLSADO · OFICIAL' : 'PAGADO · OFICIAL') : (isRefund ? 'REFUNDED · OFFICIAL RECORD' : 'PAID · OFFICIAL RECORD')}</span></div>
      <div class="receipt-content">
        <header class="masthead">
          <div class="brand-block">
            <svg class="brand-crest" viewBox="0 0 48 48" role="img" aria-label="Choice Properties emblem">
              <rect x="2" y="2" width="44" height="44" rx="4" fill="#0a1e33" stroke="#b8924a" stroke-width="1.8"/>
              <path d="M12 22L24 12l12 10" fill="none" stroke="#b8924a" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"/>
              <text x="24" y="34" text-anchor="middle" fill="#b8924a" font-family="Georgia,serif" font-size="14" font-weight="700" letter-spacing="0.5">CP</text>
            </svg>
            <div>
              <div class="brand-name">CHOICE PROPERTIES</div>
              <div class="brand-sub">${es ? 'Operaciones de Arrendamiento Residencial' : 'Residential Leasing Operations'}</div>
            </div>
          </div>
          <div class="mast-right">
            <div class="mast-eyebrow">${es ? 'Recibo Oficial de Pago' : 'Official Payment Receipt'}</div>
            <div class="mast-no">${esc(displayNo)}</div>
            <div class="mast-date">${es ? 'Emitido' : 'Issued'} ${esc(fmtDate(issuedAt, _locale))}</div>
          </div>
        </header>

        <div class="sheet-body">
          <div class="confirm-bar" role="list" aria-label="Payment confirmation progress">
            <div class="confirm-step" role="listitem">&#10003; ${es ? (isRefund ? '1. Reembolso Autorizado' : '1. Pago Iniciado') : (isRefund ? '1. Refund Authorized' : '1. Payment Initiated')}</div>
            <div class="confirm-step" role="listitem">&#10003; ${es ? '2. Verificado y Registrado' : '2. Verified &amp; Recorded'}</div>
            <div class="confirm-step" role="listitem">&#10003; ${es ? '3. Recibo Oficial Emitido' : '3. Official Receipt Issued'}</div>
          </div>

          <section class="amount-hero">
            <div>
              <div class="amount-label">${es ? (isRefund ? 'Monto Reembolsado' : 'Monto Recibido') : (isRefund ? 'Amount Refunded' : 'Amount Received')}</div>
              <div class="amount-value">${esc(money(amountNumber))}<span class="amount-currency">USD</span></div>
            </div>
            <div class="hero-meta">
              <div class="hero-kind">${esc(kindTitle)}</div>
              <div class="hero-sub">${esc(kindSub)}</div>
              <div class="status-badge">&#10003; ${es ? 'Confirmado y Registrado' : 'Confirmed &amp; Recorded'}</div>
            </div>
          </section>

          <section class="columns">
            <div>
              <div class="section-eyebrow">${es ? 'Datos del Titular y Propiedad' : 'Billed To &amp; Property'}</div>
              <div class="kv-row"><div class="kv-label">${es ? 'Recibido de' : 'Received From'}</div><div class="kv-val">${esc(name)}</div></div>
              ${email ? `<div class="kv-row"><div class="kv-label">${es ? 'Correo Electrónico' : 'Email Address'}</div><div class="kv-val">${esc(email)}</div></div>` : ''}
              <div class="kv-row"><div class="kv-label">${es ? 'Propiedad' : 'Property'}</div><div class="kv-val">${esc(address)}</div></div>
              <div class="kv-row"><div class="kv-label">${es ? 'ID de Solicitud' : 'Application Reference'}</div><div class="kv-val mono">${esc(appRef)}</div></div>
            </div>
            <div>
              <div class="section-eyebrow">${es ? 'Registro de la Transacción' : 'Transaction Record'}</div>
              <div class="kv-row"><div class="kv-label">${es ? 'Fecha Confirmada' : 'Date Confirmed'}</div><div class="kv-val">${esc(fmtDate(paidAt, _locale))}</div></div>
              <div class="kv-row"><div class="kv-label">${es ? 'Método de Pago' : 'Payment Method'}</div><div class="kv-val">${esc(method)}</div></div>
              <div class="kv-row"><div class="kv-label">${es ? 'Referencia Externa' : 'External Reference'}</div><div class="kv-val mono">${esc(reference)}</div></div>
              <div class="kv-row"><div class="kv-label">${es ? 'Moneda y Estado' : 'Currency &amp; Status'}</div><div class="kv-val">${es ? 'USD · Confirmado en Libro Oficial' : 'USD · Confirmed on Official Ledger'}</div></div>
            </div>
          </section>

          <section class="ledger-section" aria-label="Itemized ledger">
            <div class="section-eyebrow">${es ? 'Desglose Financiero' : 'Itemized Payment Ledger'}</div>
            <table class="ledger-table">
              <thead>
                <tr>
                  <th>${es ? 'Descripción' : 'Description'}</th>
                  <th class="amt">${es ? 'Importe' : 'Amount'}</th>
                </tr>
              </thead>
              <tbody>
                ${ledgerRows}
                ${creditRowHtml}
              </tbody>
              <tfoot>
                <tr>
                  <td>${es ? 'Total Pagado y Confirmado' : 'Total Paid &amp; Confirmed'}</td>
                  <td class="amt">${esc(money(amountNumber))} USD</td>
                </tr>
              </tfoot>
            </table>
          </section>

          ${contextHtml}

          <section class="verify-band">
            <div class="verify-text">
              <div class="verify-title">${es ? 'Autenticidad y Verificación del Registro' : 'Ledger Authenticity &amp; Verification'}</div>
              <div>${es
                ? 'Este recibo oficial confirma que la transacción indicada fue registrada en el libro de Choice Properties. Conserve esta copia para sus registros.'
                : 'This official receipt confirms the transaction recorded above on the Choice Properties ledger. Retain this copy for your records.'}</div>
              <div class="verify-hash">LEDGER ID: ${esc(rawSerial)}${shaDisplay ? ` · SHA-256: ${esc(shaDisplay)}` : ''}${storedReceipt?.qr_verify_token ? ` · <a href="/verify-lease.html?t=${encodeURIComponent(storedReceipt.qr_verify_token)}" target="_blank" rel="noopener noreferrer" style="color:#0d6e4e;font-weight:700">${es ? 'Verificar Sello Criptográfico ↗' : 'Verify Authentic Seal ↗'}</a>` : ''}</div>
            </div>
            <svg class="receipt-seal" viewBox="0 0 120 120" role="img" aria-label="Choice Properties official verified seal">
              <circle cx="60" cy="60" r="56" fill="#ffffff" stroke="#0f2b46" stroke-width="2.2"/>
              <circle cx="60" cy="60" r="49" fill="none" stroke="#b8924a" stroke-width="1.3" stroke-dasharray="3,2"/>
              <circle cx="60" cy="60" r="42" fill="#ecf7f3" stroke="#a8dac8" stroke-width="0.8"/>
              <path d="M44 59l10 10 22-24" fill="none" stroke="#0d6e4e" stroke-width="4" stroke-linecap="round" stroke-linejoin="round"/>
              <text x="60" y="30" text-anchor="middle" fill="#0f2b46" font-size="6.8" font-weight="800" letter-spacing="0.8">CHOICE PROPERTIES</text>
              <text x="60" y="84" text-anchor="middle" fill="#0d6e4e" font-size="8.2" font-weight="800" letter-spacing="1">${es ? 'VERIFICADO' : 'VERIFIED'}</text>
              <text x="60" y="96" text-anchor="middle" fill="#b8924a" font-size="5.6" font-weight="700" letter-spacing="0.8">${es ? 'REGISTRO OFICIAL' : 'OFFICIAL RECORD'}</text>
            </svg>
          </section>
        </div>

        <footer class="receipt-footer">
          <div>
            <strong>Choice Properties</strong> &middot;
            <a href="/rental-application-policy.html">${es ? 'Política de Solicitud' : 'Application Policy'}</a> &middot;
            <a href="/application-credit-policy.html">${es ? 'Créditos' : 'Credit Policy'}</a> &middot;
            <a href="/holding-deposit-policy.html">${es ? 'Reserva' : 'Holding Deposit'}</a>
          </div>
          <div>${esc(displayNo)} &middot; <a href="${portalHref}">${es ? 'Abrir Portal' : 'Open Portal'}</a></div>
        </footer>
      </div>`;

    paper.hidden = false;
    state.hidden = true;
    copyBtn.disabled = false;
    printPageBtn.disabled = false;
    printButton.disabled = false;
    printButton.textContent = downloadUrl
      ? (es ? 'Descargar PDF Oficial' : 'Download Official PDF')
      : (es ? 'Guardar / Imprimir PDF' : 'Download / Print PDF');

    copyBtn.onclick = () => {
      navigator.clipboard?.writeText(displayNo).then(
        () => showToast((es ? 'Copiado: ' : 'Copied: ') + displayNo),
        () => showToast(displayNo)
      );
    };
    printPageBtn.onclick = () => window.print();
    printButton.onclick = () => {
      if (!downloadUrl) { window.print(); return; }
      const a = document.createElement('a');
      a.href = downloadUrl;
      a.target = '_blank';
      a.rel = 'noopener noreferrer';
      a.style.display = 'none';
      document.body.appendChild(a);
      a.click();
      a.remove();
    };
  }

  langEnBtn.addEventListener('click', () => { _locale = 'en'; if (_ctx) renderReceipt(_ctx.app, _ctx.storedReceipt, _ctx.downloadUrl, _ctx.memberOverride); });
  langEsBtn.addEventListener('click', () => { _locale = 'es'; if (_ctx) renderReceipt(_ctx.app, _ctx.storedReceipt, _ctx.downloadUrl, _ctx.memberOverride); });

  async function load() {
    if (!receiptId && (!appId || !VALID_RECEIPT_TYPES.has(type))) {
      showError('This receipt link is incomplete or invalid.');
      return;
    }

    const started = Date.now();
    while (!window.CP?.Auth || !window.CP?.sb) {
      if (Date.now() - started > 8000) throw new Error('Secure portal services did not load. Please refresh this page.');
      await new Promise(resolve => setTimeout(resolve, 60));
    }

    const effectiveAppId = getStoredFallbackAppId();
    let effectiveReceiptToken = readCachedReceiptToken(effectiveAppId);
    let session = null;
    try { session = await CP.Auth.getSession(); } catch (_) {}

    let didAutoLogin = false;
    if (!session && !effectiveReceiptToken) {
      didAutoLogin = true;
      const autoRes = await performAutoLogin(effectiveAppId);
      if (autoRes.session) session = autoRes.session;
      if (autoRes.receiptToken) effectiveReceiptToken = autoRes.receiptToken;
    }

    async function fetchReceiptFunction(activeSession, activeToken) {
      const headers = {
        'Content-Type': 'application/json',
        'apikey': CONFIG.SUPABASE_ANON_KEY,
      };
      if (activeSession?.access_token) {
        headers['Authorization'] = 'Bearer ' + activeSession.access_token;
      }
      const bodyPayload = receiptId
        ? { receipt_id: receiptId, ...(activeToken ? { receipt_token: activeToken } : {}) }
        : {
            app_id: appId || effectiveAppId,
            receipt_type: type,
            ...(applicantId ? { applicant_id: applicantId } : {}),
            ...(activeToken ? { receipt_token: activeToken } : {}),
          };

      const resp = await fetch(CONFIG.SUPABASE_URL + '/functions/v1/download-payment-receipt', {
        method: 'POST',
        headers,
        body: JSON.stringify(bodyPayload),
      });
      const jsonBody = await resp.json().catch(() => ({}));
      return { resp, jsonBody };
    }

    let { resp: receiptResponse, jsonBody: receiptResult } = await fetchReceiptFunction(session, effectiveReceiptToken);
    if (!receiptResponse.ok && !didAutoLogin && (receiptResponse.status === 401 || receiptResponse.status === 403 || receiptResponse.status === 404)) {
      didAutoLogin = true;
      const autoRes = await performAutoLogin(effectiveAppId);
      if (autoRes.session) session = autoRes.session;
      if (autoRes.receiptToken) effectiveReceiptToken = autoRes.receiptToken;
      if (session || effectiveReceiptToken) {
        const retried = await fetchReceiptFunction(session, effectiveReceiptToken);
        receiptResponse = retried.resp;
        receiptResult = retried.jsonBody;
      }
    }

    if (receiptResponse.ok && receiptResult.receipt && receiptResult.application) {
      const appLang = String(receiptResult.application.negotiation_language || receiptResult.application.preferred_language || '').toLowerCase();
      _locale = appLang.startsWith('es') ? 'es' : 'en';
      renderReceipt(receiptResult.application, receiptResult.receipt, receiptResult.signed_url, null);
      return;
    }
    if (receiptId) {
      showError(receiptResult.error || 'This receipt could not be loaded automatically.');
      return;
    }

    if (!receiptId) {
      const appSelect = 'app_id,first_name,last_name,email,property_address,fee_breakdown,application_fee,payment_status,payment_date,payment_confirmed_at,payment_amount_recorded,payment_amount_collected,payment_method_recorded,payment_method_confirmed,payment_transaction_ref,payment_notes,holding_fee_amount,holding_fee_paid,holding_fee_paid_at,holding_period_days,monthly_rent,security_deposit,move_in_costs,credit_applied_id,preferred_language,negotiation_language';
      let { data, error } = await CP.sb().from('applications')
        .select(appSelect)
        .eq('app_id', appId)
        .maybeSingle();
      if (!data && !error && appId) {
        const escaped = appId.replace(/[\\%_]/g, m => '\\' + m);
        const ciRes = await CP.sb().from('applications')
          .select(appSelect)
          .ilike('app_id', escaped)
          .maybeSingle();
        data = ciRes.data;
        error = ciRes.error;
      }
      if (error || !data) {
        showError(receiptResult.error || 'This receipt is not available for the signed-in account.');
        return;
      }
      let memberOverride = null;
      if (applicantId) {
        const { data: mData } = await CP.sb().from('application_applicants')
          .select('id,first_name,last_name,screening_fee_amount,payment_status,payment_amount,payment_transaction_ref,payment_card_brand,payment_card_last4,payment_confirmed_at')
          .eq('id', applicantId)
          .maybeSingle();
        memberOverride = mData || null;
      }
      const appLang = String(data.negotiation_language || data.preferred_language || '').toLowerCase();
      _locale = appLang.startsWith('es') ? 'es' : 'en';
      renderReceipt(data, null, null, memberOverride);
    }
  }

  load().catch(error => showError(error.message || 'Could not load this receipt.'));
})();
