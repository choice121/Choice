// Choice Properties - Tenant lease signing page (Phases 1.5 -> Executive Redesign)
//
// One page handles three signer flows, identified by the URL:
//   /lease-sign.html?token=...              -> primary tenant OR co-applicant
//   /lease-sign.html?amendment_token=...    -> amendment (addendum) signing
//   /lease-sign.html?token=...&lang=es      -> force Spanish UI

(function () {
  'use strict';

  function esc(s) {
    return String(s == null ? '' : s).replace(/[&<>"']/g, c => ({
      '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;',
    })[c]);
  }

  function formatLegalDocumentHtml(rawText) {
    const src = String(rawText || "").replace(/\r\n?/g, "\n");
    if (!src.trim()) return "";
    const lines = src.split("\n");
    const out = ["<div class=\"legal-doc\">"];
    let kvBuffer = [];
    const flushKv = () => {
      if (!kvBuffer.length) return;
      out.push("<div class=\"legal-kv-card\">");
      for (const kv of kvBuffer) {
        out.push(`<span class="legal-kv-k">${esc(kv.k)}</span><span class="legal-kv-v">${esc(kv.v)}</span>`);
      }
      out.push("</div>");
      kvBuffer = [];
    };
    for (let i = 0; i < lines.length; i++) {
      const trimmed = lines[i].replace(/^[ \t]+/, "").trimEnd();
      const t = trimmed.trim();
      if (!t) {
        flushKv();
        continue;
      }
      if (/^={5,}$/.test(t)) {
        flushKv();
        out.push("<hr class=\"legal-rule-gold\">");
        continue;
      }
      if (/^[-_~]{5,}$/.test(t)) {
        flushKv();
        out.push("<hr class=\"legal-rule\">");
        continue;
      }
      if (i < 6 && t.length <= 76 && /^[A-ZÁÉÍÓÚÑ][A-ZÁÉÍÓÚÑ\s\-—]{8,}(?:RESIDENTIAL LEASE AGREEMENT|LEASE AGREEMENT|CONTRATO DE ARRENDAMIENTO|COMPREHENSIVE)[A-ZÁÉÍÓÚÑ\s\-—]*$/.test(t)) {
        flushKv();
        out.push(`<h4 class="legal-masthead">${esc(t)}</h4>`);
        continue;
      }
      if ((/^This document is statute-derived/i.test(t) && /not a law firm/i.test(t)) || (/^Este documento se deriva/i.test(t) && /bufete/i.test(t))) {
        flushKv();
        out.push(`<div class="legal-disclaimer"><strong>Statutory Notice &amp; Review Disclosure</strong>${esc(t)}</div>`);
        continue;
      }
      const kvM = t.match(/^(LANDLORD|LANDLORD ADDRESS|TENANT|EMAIL|EMAIL ON FILE|PHONE|PHONE ON FILE|APPLICATION ID|ADDRESS|LEASE START|LEASE END|MONTHLY RENT|SECURITY DEPOSIT|MOVE-IN COSTS|PREMISES|APPLICABLE STATE|ARRENDADOR|ARRENDATARIO|INMUEBLE):\s*(.+)$/i);
      if (kvM) {
        kvBuffer.push({ k: kvM[1].toUpperCase(), v: kvM[2].trim() });
        continue;
      }
      flushKv();
      const isHeading =
        (/^(ARTICLE|SECTION|ARTÍCULO|SECCIÓN)\s+[A-Z0-9IVX]+/i.test(t)) ||
        (/^\d{1,2}\.\s+[A-ZÁÉÍÓÚÑ]{2,}[A-ZÁÉÍÓÚÑ0-9\s,&/\-'§.]{1,76}(?:\s*\([^)]{1,48}\))?:?$/.test(t)) ||
        (/^(PARTIES\s*&\s*PROPERTY|HOME SYSTEMS,\s*APPLIANCES\s*&\s*MAINTENANCE SCHEDULE|SPECIAL PROVISIONS(?:\s*&\s*MEMORANDUM[^:]*)?|REQUIRED ADDENDA AND DISCLOSURES|LANDLORD\s*\/\s*MANAGEMENT ACKNOWLEDGMENT|LANDLORD SIGNATURE|TENANT ELECTRONIC SIGNATURE BLOCK|ELECTRONIC SIGNATURES|LEAD WARNING STATEMENT|SEX OFFENDER REGISTRY NOTIFICATION|LESSOR'S DISCLOSURE(?:\s*\([^)]+\))?):?$/i.test(t)) ||
        (t.length <= 72 && /^[A-ZÁÉÍÓÚÑ][A-ZÁÉÍÓÚÑ0-9\s,&/\-'()]{3,64}:$/.test(t));
      if (isHeading) {
        out.push(`<div class="legal-clause-head">${esc(t)}</div>`);
        continue;
      }
      if (/^(\*|-|\([a-z0-9]+\)|[a-z]\.)\s+/i.test(t)) {
        out.push(`<p class="legal-sub">${esc(t)}</p>`);
        continue;
      }
      out.push(`<p class="legal-para">${esc(t)}</p>`);
    }
    flushKv();
    out.push("</div>");
    return out.join("");
  }

  // ---- Bilingual UI Dictionary (EN / ES) --------------------------------
  const SIGN_UI = {
    en: {
      'header_sub':          'Lease Signing Portal',
      'lang_switch':         'Espa\u00f1ol',
      'loading':             'Loading your lease\u2026',
      'loading_wait':        'Please wait a moment.',
      'err_no_token_title':  'No Signing Token',
      'err_no_token_body':   'This page requires a valid signing link from your email.',
      'err_conn_title':      'Connection Error',
      'err_conn_body':       'Could not connect to the signing server. Please try again.',
      'err_expired_title':   'Link Expired or Invalid',
      'err_already_title':   'Already Signed',
      'success_title':       'Lease Signed Successfully',
      'success_body':        'Thank you! Your signature has been recorded and a confirmation email is on its way to you.',
      'success_view':        'Open Resident Portal',
      'success_download':    'Download Signed PDF',
      'success_verify':      'Verify Document Cryptographic Seal \u2192',
      'status_pending_mgmt': 'Signed \u2014 Pending Management Countersignature',
      'status_awaiting_co':  'Signed \u2014 Awaiting Co-Signer Signature(s)',
      'status_amendment':    'Amendment Signed & Recorded',
      'status_completed':    'Fully Executed Lease',
      'step_1':              'E-SIGN Consent',
      'step_2':              'Review & Addenda',
      'step_3':              'Sign & Execute',
      'atag_heading':        'Your Lease at a Glance',
      'atag_monthly_rent':   'Monthly Rent',
      'atag_property':       'Property',
      'atag_lease_term':     'Lease Term',
      'atag_term_to':        'to',
      'atag_deposit':        'Security Deposit',
      'atag_credit_applied': 'Reservation Credit Applied: -{amt}',
      'atag_net_movein':     'Est. Net Move-In Balance: {amt}',
      'atag_notice':         'Written notice required to end the tenancy \u2014 check the lease for the exact number of days.',
      'atag_late':           'A late fee may apply if rent is not received by the due date \u2014 see the full lease for details.',
      'atag_pets':           'Occupancy and household terms are detailed in your lease addenda.',
      'card_subhead':        'Application ID:',
      'card_review':         'Please review carefully before signing.',
      'signer_primary':      'You are signing as the <strong>primary applicant</strong>',
      'signer_coapp':        'You are signing as the <strong>co-applicant (occupying)</strong>. The primary applicant has already signed.',
      'signer_guarantor':    'You are signing as the <strong>guarantor (non-occupying financial supporter)</strong>. The primary applicant has already signed.',
      'signer_cosigner':     'You are signing as the <strong>co-signer</strong>. The primary applicant has already signed.',
      'signer_amend':        'You are signing a <strong>lease amendment</strong>. Your existing lease remains in effect.',
      'label_tenant':        'Tenant',
      'label_property':      'Property',
      'label_start':         'Lease Start',
      'label_end':           'Lease End',
      'label_rent':          'Monthly Rent',
      'label_deposit':       'Security Deposit',
      'label_for_tenant':    'For Tenant',
      'lease_doc_label':     'Lease Agreement',
      'amend_doc_label':     'Amendment Document',
      'scroll_hint':         'Scroll to review full lease',
      'amend_notice':        'Amendment to your existing lease',
      'reader_expand':       'Expand',
      'reader_collapse':     'Collapse',
      'reader_jump':         'Jump to Sign \u2193',
      'addenda_intro':       '<strong>Required disclosures and addenda.</strong> The following documents form an integral part of your lease and are required by federal, state, or local law. <strong>Please review each one and check the acknowledgment box</strong> before signing the lease below.',
      'addenda_all_acked':   '\u2713 All {n} addenda acknowledged',
      'addenda_progress':    '{done} of {n} addenda acknowledged',
      'addendum_read':       'Read',
      'addendum_hide':       'Hide',
      'ack_label':           'I have read and agree to this addendum ({title}).',
      'sign_title':          'Sign Your Lease',
      'sign_title_coapp':    'Sign as Co-Applicant',
      'sign_title_guarantor':'Sign as Guarantor',
      'sign_title_cosigner': 'Sign as Co-Signer',
      'sign_title_amend':    'Sign Amendment',
      'sign_help':           'Type your full legal name as your electronic signature, optionally draw your signature below, then check the agreement box.',
      'sign_help_coapp':     'By signing as an occupying co-applicant you join the lease alongside the primary applicant.',
      'sign_help_guarantor': 'Review the agreement and required disclosures below, then enter your full legal name and electronic signature as the non-occupying guarantor.',
      'sign_help_cosigner':  'Review the agreement and required disclosures below, then enter your full legal name and electronic signature in your capacity as co-signer.',
      'sign_help_amend':     'Type your full legal name to sign this amendment. Your original lease is unaffected.',
      'email_label':         'Your Email Address (the one we contacted you at)',
      'name_label':          'Full Legal Name (as it appears on your ID)',
      'name_placeholder':    'e.g. Jane Marie Doe',
      'specimen_cap':        'Electronic Signature Specimen',
      'sig_preview_empty':   'Your signature will appear here',
      'draw_label':          'Draw your signature (optional)',
      'draw_hint':           'For added verification \u00b7 the typed name above is what is legally binding',
      'pad_undo':            'Undo stroke',
      'pad_clear':           'Clear drawing',
      'agree_label':         'I have read and agree to all terms and conditions of this lease agreement and to each of the required addenda above. I understand this constitutes a legally binding electronic signature under the federal E-SIGN Act.',
      'btn_sign':            'Sign Lease Agreement',
      'btn_sign_coapp':      'Sign as Co-Applicant',
      'btn_sign_guarantor':  'Sign as Guarantor',
      'btn_sign_cosigner':   'Sign as Co-Signer',
      'btn_sign_amend':      'Sign Amendment',
      'btn_submitting':      'Submitting\u2026',
      'err_conn':            'Connection error. Please try again.',
      'btn_consent_text':    'I Consent \u2014 Continue to the Document',
      'consent_submitting':  'Submitting\u2026',
      'household_signers':   'Household Signers ({done}/{total} signed)',
    },
    es: {
      'header_sub':          'Portal de Firma de Contrato',
      'lang_switch':         'English',
      'loading':             'Cargando su contrato\u2026',
      'loading_wait':        'Por favor espere un momento.',
      'err_no_token_title':  'Sin Token de Firma',
      'err_no_token_body':   'Esta p\u00e1gina requiere un enlace de firma v\u00e1lido de su correo electr\u00f3nico.',
      'err_conn_title':      'Error de Conexi\u00f3n',
      'err_conn_body':       'No se pudo conectar al servidor de firmas. Por favor intente de nuevo.',
      'err_expired_title':   'Enlace Vencido o No V\u00e1lido',
      'err_already_title':   'Ya Firmado',
      'success_title':       'Contrato Firmado Exitosamente',
      'success_body':        '\u00a1Gracias! Su firma ha sido registrada y un correo de confirmaci\u00f3n est\u00e1 en camino.',
      'success_view':        'Abrir Portal de Residente',
      'success_download':    'Descargar PDF Firmado',
      'success_verify':      'Verificar Sello Criptogr\u00e1fico del Documento \u2192',
      'status_pending_mgmt': 'Firmado \u2014 Pendiente de Contrafirma de Gerencia',
      'status_awaiting_co':  'Firmado \u2014 Esperando Firma(s) Adicional(es)',
      'status_amendment':    'Enmienda Firmada y Registrada',
      'status_completed':    'Contrato Completamente Ejecutado',
      'step_1':              'Consentimiento E-SIGN',
      'step_2':              'Revisar y Adendos',
      'step_3':              'Firmar Contrato',
      'atag_heading':        'Resumen de Su Contrato',
      'atag_monthly_rent':   'Renta Mensual',
      'atag_property':       'Propiedad',
      'atag_lease_term':     'Per\u00edodo de Arrendamiento',
      'atag_term_to':        'hasta',
      'atag_deposit':        'Dep\u00f3sito de Seguridad',
      'atag_credit_applied': 'Cr\u00e9dito de Reserva Aplicado: -{amt}',
      'atag_net_movein':     'Saldo Neto Est. de Mudanza: {amt}',
      'atag_notice':         'Se requiere aviso por escrito para terminar el arrendamiento \u2014 consulte el contrato para el n\u00famero exacto de d\u00edas.',
      'atag_late':           'Puede aplicarse un cargo por mora si la renta no se recibe en la fecha de vencimiento \u2014 consulte el contrato completo.',
      'atag_pets':           'Las condiciones de ocupaci\u00f3n se detallan en los adendos del contrato.',
      'card_subhead':        'ID de Solicitud:',
      'card_review':         'Por favor revise cuidadosamente antes de firmar.',
      'signer_primary':      'Usted est\u00e1 firmando como <strong>solicitante principal</strong>',
      'signer_coapp':        'Usted est\u00e1 firmando como <strong>co-solicitante (ocupante)</strong>. El solicitante principal ya firm\u00f3.',
      'signer_guarantor':    'Usted est\u00e1 firmando como <strong>garante (respaldo financiero sin ocupaci\u00f3n)</strong>. El solicitante principal ya firm\u00f3.',
      'signer_cosigner':     'Usted est\u00e1 firmando como <strong>co-firmante</strong>. El solicitante principal ya firm\u00f3.',
      'signer_amend':        'Usted est\u00e1 firmando una <strong>enmienda al contrato</strong>. Su contrato vigente permanece en efecto.',
      'label_tenant':        'Inquilino',
      'label_property':      'Propiedad',
      'label_start':         'Inicio del Contrato',
      'label_end':           'Fin del Contrato',
      'label_rent':          'Renta Mensual',
      'label_deposit':       'Dep\u00f3sito de Seguridad',
      'label_for_tenant':    'Para Inquilino',
      'lease_doc_label':     'Contrato de Arrendamiento',
      'amend_doc_label':     'Documento de Enmienda',
      'scroll_hint':         'Despl\u00e1cese para revisar el contrato completo',
      'amend_notice':        'Enmienda a su contrato vigente',
      'reader_expand':       'Expandir',
      'reader_collapse':     'Contraer',
      'reader_jump':         'Ir a Firmar \u2193',
      'addenda_intro':       '<strong>Divulgaciones y adendos requeridos.</strong> Los siguientes documentos forman parte integral de su contrato y son requeridos por ley federal, estatal o local. <strong>Por favor revise cada uno y marque la casilla de reconocimiento</strong> antes de firmar el contrato abajo.',
      'addenda_all_acked':   '\u2713 Los {n} adendos reconocidos',
      'addenda_progress':    '{done} de {n} adendos reconocidos',
      'addendum_read':       'Leer',
      'addendum_hide':       'Ocultar',
      'ack_label':           'He le\u00eddo y acepto este adendo ({title}).',
      'sign_title':          'Firme Su Contrato',
      'sign_title_coapp':    'Firmar como Co-Solicitante',
      'sign_title_guarantor':'Firmar como Garante',
      'sign_title_cosigner': 'Firmar como Co-Firmante',
      'sign_title_amend':    'Firmar Enmienda',
      'sign_help':           'Escriba su nombre legal completo como firma electr\u00f3nica, opcionalmente dibuje su firma abajo, luego marque la casilla de acuerdo.',
      'sign_help_coapp':     'Al firmar como co-solicitante ocupante, usted se une al contrato junto con el solicitante principal.',
      'sign_help_guarantor': 'Revise el acuerdo y las divulgaciones requeridas a continuaci\u00f3n y luego ingrese su nombre legal completo y firma electr\u00f3nica como garante sin ocupaci\u00f3n.',
      'sign_help_cosigner':  'Revise el acuerdo y las divulgaciones requeridas a continuaci\u00f3n y luego ingrese su nombre legal completo y firma electr\u00f3nica en su calidad de co-firmante.',
      'sign_help_amend':     'Escriba su nombre legal completo para firmar esta enmienda. Su contrato original no se ve afectado.',
      'email_label':         'Su Correo Electr\u00f3nico (el que usamos para contactarle)',
      'name_label':          'Nombre Legal Completo (como aparece en su identificaci\u00f3n)',
      'name_placeholder':    'p. ej. Jane Marie Doe',
      'specimen_cap':        'Esp\u00e9cimen de Firma Electr\u00f3nica',
      'sig_preview_empty':   'Su firma aparecer\u00e1 aqu\u00ed',
      'draw_label':          'Dibuje su firma (opcional)',
      'draw_hint':           'Para verificaci\u00f3n adicional \u00b7 el nombre escrito arriba es el que tiene validez legal',
      'pad_undo':            'Deshacer trazo',
      'pad_clear':           'Borrar dibujo',
      'agree_label':         'He le\u00eddo y acepto todos los t\u00e9rminos y condiciones de este contrato de arrendamiento y de cada uno de los adendos requeridos arriba. Entiendo que esto constituye una firma electr\u00f3nica legalmente vinculante bajo la Ley Federal E-SIGN.',
      'btn_sign':            'Firmar Contrato de Arrendamiento',
      'btn_sign_coapp':      'Firmar como Co-Solicitante',
      'btn_sign_guarantor':  'Firmar como Garante',
      'btn_sign_cosigner':   'Firmar como Co-Firmante',
      'btn_sign_amend':      'Firmar Enmienda',
      'btn_submitting':      'Enviando\u2026',
      'err_conn':            'Error de conexi\u00f3n. Por favor intente de nuevo.',
      'btn_consent_text':    'Doy Mi Consentimiento \u2014 Continuar al Documento',
      'consent_submitting':  'Enviando\u2026',
      'household_signers':   'Firmantes del Hogar ({done}/{total} firmados)',
    },
  };

  let _locale = 'en';

  function T(key, vars) {
    const dict = SIGN_UI[_locale] || SIGN_UI.en;
    const raw = dict[key] != null ? dict[key] : (SIGN_UI.en[key] != null ? SIGN_UI.en[key] : key);
    if (!vars) return raw;
    return raw.replace(/\{(\w+)\}/g, (_m, k) => (vars[k] != null ? String(vars[k]) : ''));
  }

  function detectLocale(app) {
    const urlLang = params.get('lang');
    const appLang = app && (app.negotiation_language || app.preferred_language);
    const raw = urlLang || appLang || 'en';
    const tag = String(raw).toLowerCase().split(/[-_]/)[0];
    _locale = (tag === 'es') ? 'es' : 'en';
    document.documentElement.lang = _locale;
  }

  // ---- URL params & Config ----------------------------------------------
  const params         = new URLSearchParams(location.search);
  const token          = params.get('token');
  const amendmentToken = params.get('amendment_token');

  const SERVER_BASE = typeof CONFIG !== 'undefined' && CONFIG.SUPABASE_URL
    ? CONFIG.SUPABASE_URL + '/functions/v1' : '';
  const ANON_KEY = typeof CONFIG !== 'undefined' ? (CONFIG.SUPABASE_ANON_KEY || '') : '';

  // ----- Session State ---------------------------------------------------
  let _mode = null;
  let _activeToken = null;
  let _appForLink = null;
  let _signerBtnText = null;
  let _loadedPayload = null;
  let _isAmendmentSession = false;

  let _addendaList = [];
  let _addendaSlugs = [];
  const _addendaAcked = new Set();

  let _consentRequired       = false;
  let _disclosureVersion     = null;
  let _signerEmailFromServer = '';

  // ----- Helpers ---------------------------------------------------------
  function showState(state) {
    ['loading', 'error', 'success', 'form'].forEach(s => {
      const el = document.getElementById('state-' + s);
      if (el) el.style.display = (s === state ? '' : 'none');
    });
  }

  function fmtMoney(v) {
    if (v == null || v === '') return '\u2014';
    const n = Number(v);
    if (!Number.isFinite(n)) return '\u2014';
    return '$' + n.toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
  }

  function fmtDate(d) {
    if (!d) return '\u2014';
    try { return new Date(d).toLocaleDateString('en-US', { year: 'numeric', month: 'long', day: 'numeric' }); }
    catch { return d; }
  }

  function numOrNull(v) {
    if (v == null || v === '') return null;
    const n = Number(v);
    return Number.isFinite(n) && n !== 0 ? n : null;
  }

  function computeMoveInMetrics(app) {
    const parts = [
      numOrNull(app.prorated_first_month) ?? numOrNull(app.first_month_rent) ?? numOrNull(app.monthly_rent),
      numOrNull(app.last_month_rent),
      numOrNull(app.security_deposit),
      numOrNull(app.admin_fee),
      numOrNull(app.key_deposit),
      numOrNull(app.parking_fee),
      numOrNull(app.cleaning_fee),
    ].filter(x => x != null);
    const gross = parts.length > 0 ? parts.reduce((a, b) => a + b, 0) : numOrNull(app.move_in_costs);
    const credit = app.holding_fee_paid === true
      ? Math.max(0, Number(app.holding_fee_credit_amount ?? app.holding_fee_amount ?? 0) || 0)
      : 0;
    const net = gross != null ? Math.max(0, Math.round((gross - credit) * 100) / 100) : null;
    return { gross, credit, net };
  }

  // ----- Step Progress Bar -----------------------------------------------
  function updateStepProgress(completedAll) {
    const p1 = document.getElementById('step-1-pill');
    const p2 = document.getElementById('step-2-pill');
    const p3 = document.getElementById('step-3-pill');
    const n1 = document.getElementById('step-1-num');
    const n2 = document.getElementById('step-2-num');
    const n3 = document.getElementById('step-3-num');
    if (!p1 || !p2 || !p3) return;

    const allAddendaDone = _addendaSlugs.length === 0 || _addendaSlugs.every(s => _addendaAcked.has(s));

    [p1, p2, p3].forEach(p => p.classList.remove('active', 'done'));
    n1.textContent = '1';
    n2.textContent = '2';
    n3.textContent = '3';

    if (completedAll) {
      [p1, p2, p3].forEach(p => p.classList.add('done'));
      n1.textContent = '\u2713'; n2.textContent = '\u2713'; n3.textContent = '\u2713';
      return;
    }

    if (_consentRequired) {
      p1.classList.add('active');
    } else {
      p1.classList.add('done');
      n1.textContent = '\u2713';
      if (allAddendaDone) {
        p2.classList.add('done');
        n2.textContent = '\u2713';
        p3.classList.add('active');
      } else {
        p2.classList.add('active');
      }
    }
  }

  // ---- Plain-language at-a-glance summary panel -------------------------
  function renderAtAGlance(app) {
    const section = document.getElementById('atag-section');
    if (!section || !app) return;

    const rentStr  = fmtMoney(app.monthly_rent);
    const propStr  = app.property_address || '\u2014';
    const startStr = fmtDate(app.lease_start_date);
    const endStr   = fmtDate(app.lease_end_date);
    const depStr   = fmtMoney(app.security_deposit);
    const { credit, net } = computeMoveInMetrics(app);

    const creditHtml = credit > 0
      ? `<div class="atag-credit-pill">\u2713 ${esc(T('atag_credit_applied', { amt: fmtMoney(credit) }))}</div>` +
        (net != null ? `<div class="atag-net-line">${esc(T('atag_net_movein', { amt: fmtMoney(net) }))}</div>` : '')
      : '';

    section.innerHTML = `
      <div class="atag-section" role="region" aria-label="${esc(T('atag_heading'))}">
        <div class="atag-header">
          <h3><span aria-hidden="true">&#128203;</span> ${esc(T('atag_heading'))}</h3>
        </div>
        <div class="atag-body">
          <div class="atag-fin-row">
            <div class="atag-fin-card">
              <div class="atag-rent-label">${esc(T('atag_monthly_rent'))}</div>
              <div class="atag-rent" aria-label="${esc(T('atag_monthly_rent'))}: ${esc(rentStr)}">${esc(rentStr)}</div>
            </div>
            <div class="atag-fin-card gold">
              <div class="atag-rent-label">${esc(T('atag_deposit'))}</div>
              <div class="atag-sub-val">${esc(depStr)}</div>
              ${creditHtml}
            </div>
          </div>
          <div class="atag-grid">
            <div class="atag-field">
              <span class="atag-label">${esc(T('atag_property'))}</span>
              <span class="atag-val">${esc(propStr)}</span>
            </div>
            <div class="atag-field">
              <span class="atag-label">${esc(T('atag_lease_term'))}</span>
              <span class="atag-val">${esc(startStr)} ${esc(T('atag_term_to'))} ${esc(endStr)}</span>
            </div>
          </div>
          <div class="atag-notices" role="list">
            <div class="atag-notice" role="listitem">
              <span class="atag-notice-icon" aria-hidden="true">i</span>
              <span>${esc(T('atag_notice'))}</span>
            </div>
            <div class="atag-notice" role="listitem">
              <span class="atag-notice-icon" aria-hidden="true">i</span>
              <span>${esc(T('atag_late'))}</span>
            </div>
          </div>
        </div>
      </div>`;
  }

  // ---- Apply locale to static page chrome -------------------------------
  function applyLocaleToChrome() {
    const setText = (id, text) => { const el = document.getElementById(id); if (el) el.textContent = text; };
    const setHtml = (id, html) => { const el = document.getElementById(id); if (el) el.innerHTML = html; };

    setText('header-sub-text',    T('header_sub'));
    setText('lang-toggle-btn',    T('lang_switch'));
    setText('loading-heading',    T('loading'));
    setText('loading-sub',        T('loading_wait'));
    setText('card-subhead-text',  T('card_subhead'));
    setText('card-review-text',   T('card_review'));
    setText('success-title',      T('success_title'));
    setText('success-message',    T('success_body'));
    setText('success-view-text',  T('success_view'));
    setText('success-download-text', T('success_download'));
    setText('verify-link-btn',    T('success_verify'));

    setText('step-1-label',       T('step_1'));
    setText('step-2-label',       T('step_2'));
    setText('step-3-label',       T('step_3'));

    const bodyEl = document.getElementById('lease-text-body');
    const expBtn = document.getElementById('reader-expand');
    if (expBtn && bodyEl) {
      expBtn.textContent = bodyEl.classList.contains('expanded') ? T('reader_collapse') : T('reader_expand');
    }
    setText('jump-to-sign', T('reader_jump'));

    setText('sign-section-title', T('sign_title'));
    setText('sign-section-help',  T('sign_help'));

    const emailLabel = document.getElementById('signer-email-label');
    if (emailLabel) emailLabel.textContent = T('email_label');
    const nameLabel = document.getElementById('sig-input-label');
    if (nameLabel) nameLabel.textContent = T('name_label');
    const sigIn = document.getElementById('sig-input');
    if (sigIn) sigIn.placeholder = T('name_placeholder');

    setText('sig-specimen-cap', T('specimen_cap'));
    const sigPrev = document.getElementById('sig-preview');
    if (sigPrev && !sigPrev.classList.contains('filled')) sigPrev.textContent = T('sig_preview_empty');

    const padLabelEl = document.getElementById('pad-label-text');
    if (padLabelEl) {
      const hintEl = padLabelEl.querySelector('#pad-hint-text');
      if (hintEl) hintEl.textContent = T('draw_hint');
      const mainSpan = padLabelEl.querySelector('span:not(#pad-hint-text)');
      if (mainSpan) mainSpan.textContent = T('draw_label');
    }
    const padUndoBtn = document.getElementById('pad-undo');
    if (padUndoBtn) padUndoBtn.textContent = T('pad_undo');
    const padClearBtn = document.getElementById('pad-clear');
    if (padClearBtn) {
      padClearBtn.textContent = T('pad_clear');
      padClearBtn.setAttribute('aria-label', T('pad_clear'));
    }

    setText('agree-label', T('agree_label'));
    const bst = document.getElementById('btn-sign-text');
    if (bst && !_mode) bst.textContent = T('btn_sign');

    setHtml('addenda-intro-text', T('addenda_intro'));
    setText('btn-consent-text',   T('btn_consent_text'));

    document.title = _locale === 'es'
      ? 'Firme Su Contrato \u2014 Choice Properties'
      : 'Sign Your Lease \u2014 Choice Properties';
  }

  function buildInfoGrid(app, mode) {
    const items = [
      [mode === 'amendment' ? T('label_for_tenant') : T('label_tenant'), `${app.first_name || ''} ${app.last_name || ''}`.trim()],
      [T('label_property'), app.property_address || '\u2014'],
      [T('label_start'),    fmtDate(app.lease_start_date)],
      [T('label_end'),      fmtDate(app.lease_end_date)],
      [T('label_rent'),     fmtMoney(app.monthly_rent)],
      [T('label_deposit'),  fmtMoney(app.security_deposit)],
    ];
    return items.map(([label, val]) =>
      `<div class="info-item"><span class="info-label">${esc(label)}</span><span class="info-val">${esc(val || '\u2014')}</span></div>`
    ).join('');
  }

  function detectApplicantKind(applicantType, roleLabel) {
    const t = String(applicantType || roleLabel || '').trim().toLowerCase().replace(/[\s-]+/g, '_');
    if (t.includes('guarantor')) return 'guarantor';
    if (t.includes('co_signer') || t.includes('cosigner')) return 'co_signer';
    return 'co_applicant';
  }

  function formatSignerStripRole(applicantType, roleLabel) {
    const kind = detectApplicantKind(applicantType, roleLabel);
    if (kind === 'guarantor') return 'Guarantor (Non-Occupying)';
    if (kind === 'co_signer') return 'Co-Signer';
    return 'Co-Applicant';
  }

  function applySignerMode(mode, signerName, roleLabel, applicantType) {
    const banner       = document.getElementById('signer-banner');
    const sectionTitle = document.getElementById('sign-section-title');
    const sectionHelp  = document.getElementById('sign-section-help');
    const labelEl      = document.getElementById('lease-text-label');
    const btnText      = document.getElementById('btn-sign-text');
    const successTitle = document.getElementById('success-title');

    banner.style.display = 'flex';
    if (mode === 'co_applicant') {
      const kind = detectApplicantKind(applicantType, roleLabel);
      const whoHtml = signerName ? ` (${esc(signerName)})` : '';
      banner.className = 'signer-banner coapp';
      if (kind === 'guarantor') {
        banner.innerHTML = `<span class="b-mark" aria-hidden="true">G</span><span>${T('signer_guarantor')}${whoHtml}</span>`;
        sectionTitle.textContent = T('sign_title_guarantor');
        sectionHelp.textContent  = T('sign_help_guarantor');
        _signerBtnText           = T('btn_sign_guarantor');
      } else if (kind === 'co_signer') {
        banner.innerHTML = `<span class="b-mark" aria-hidden="true">C</span><span>${T('signer_cosigner')}${whoHtml}</span>`;
        sectionTitle.textContent = T('sign_title_cosigner');
        sectionHelp.textContent  = T('sign_help_cosigner');
        _signerBtnText           = T('btn_sign_cosigner');
      } else {
        const roleTxt = roleLabel || 'Co-Applicant';
        banner.innerHTML = `<span class="b-mark" aria-hidden="true">2</span><span>${_locale === 'es' ? T('signer_coapp') : `You are signing as <strong>${esc(roleTxt)}</strong>${whoHtml}. The primary applicant has already signed.`}</span>`;
        sectionTitle.textContent = _locale === 'es' ? T('sign_title_coapp') : `Sign as ${roleTxt}`;
        sectionHelp.textContent  = T('sign_help_coapp');
        _signerBtnText           = _locale === 'es' ? T('btn_sign_coapp') : `Sign as ${roleTxt}`;
      }
      if (labelEl) labelEl.textContent = T('lease_doc_label');
      btnText.textContent      = _signerBtnText;
      successTitle.textContent = T('success_title');
    } else if (mode === 'amendment') {
      banner.className = 'signer-banner amend';
      banner.innerHTML = `<span class="b-mark" aria-hidden="true">+</span><span>${T('signer_amend')}</span>`;
      if (labelEl) labelEl.textContent = T('amend_doc_label');
      sectionTitle.textContent = T('sign_title_amend');
      sectionHelp.textContent  = T('sign_help_amend');
      _signerBtnText           = T('btn_sign_amend');
      btnText.textContent      = _signerBtnText;
      successTitle.textContent = T('success_title');
    } else {
      banner.className = 'signer-banner tenant';
      banner.innerHTML = `<span class="b-mark" aria-hidden="true">1</span><span>${T('signer_primary')}${signerName ? ` (${esc(signerName)})` : ''}.</span>`;
      if (labelEl) labelEl.textContent = T('lease_doc_label');
      sectionTitle.textContent = T('sign_title');
      sectionHelp.textContent  = T('sign_help');
      _signerBtnText           = T('btn_sign');
      btnText.textContent      = _signerBtnText;
      successTitle.textContent = T('success_title');
    }
  }

  function renderHouseholdSignersStrip(app, coApps, currentSigner) {
    const strip = document.getElementById('household-signers-strip');
    if (!strip) return;
    if (!Array.isArray(coApps) || !coApps.length) {
      strip.style.display = 'none';
      strip.innerHTML = '';
      return;
    }
    const items = [
      {
        name: `${app.first_name || ''} ${app.last_name || ''}`.trim() || 'Primary Applicant',
        role: 'Primary Applicant',
        signed: !!(app.tenant_signature || app.signature_timestamp),
        isCurrent: currentSigner?.type === 'tenant',
      },
      ...coApps.map(c => {
        const cleanRole = formatSignerStripRole(c.applicant_type, c.role);
        return {
          name: `${c.first_name || ''} ${c.last_name || ''}`.trim() || cleanRole,
          role: cleanRole,
          signed: !!(c.lease_signature || c.lease_signed_at),
          isCurrent: currentSigner?.applicant_id && c.id === currentSigner.applicant_id,
        };
      }),
    ];
    const doneCnt = items.filter(x => x.signed).length;
    strip.style.display = '';
    strip.innerHTML = `<div style="border:1px solid var(--border);border-radius:10px;padding:10px 14px;background:var(--surface-2)">
      <div style="font-size:.66rem;font-weight:700;text-transform:uppercase;letter-spacing:.07em;color:var(--muted);margin-bottom:8px">${esc(T('household_signers', { done: doneCnt, total: items.length }))}</div>
      <div style="display:flex;flex-wrap:wrap;gap:8px">
        ${items.map(s => `<span style="display:inline-flex;align-items:center;gap:6px;padding:5px 10px;border-radius:8px;font-size:.76rem;font-weight:600;background:${s.signed ? '#ecfdf5' : 'var(--surface)'};border:1px solid ${s.signed ? '#86efac' : (s.isCurrent ? 'var(--cp-gold)' : 'var(--border)')};color:${s.signed ? '#0d6e4e' : 'var(--text)'}">
          <span>${s.signed ? '\u2713' : '\u25cb'}</span>
          <span>${esc(s.name)}</span>
          <span style="font-weight:500;color:var(--muted)">(${esc(s.role)})</span>
        </span>`).join('')}
      </div>
    </div>`;
  }

  // ----- Addenda renderer ------------------------------------------------
  function pillClassForJurisdiction(j) {
    const x = String(j || '').toLowerCase();
    if (x === 'federal' || x === 'common') return 'addendum-jurisdiction-pill ' + x;
    return 'addendum-jurisdiction-pill';
  }
  function jurisdictionLabel(j) {
    const x = String(j || '').toLowerCase();
    if (x === 'federal') return 'Federal';
    if (x === 'common')  return 'All States';
    return String(j || '').toUpperCase();
  }

  function updateAddendaCounter() {
    const total = _addendaSlugs.length;
    const done  = _addendaAcked.size;
    const el = document.getElementById('addenda-counter');
    if (!el) return;
    if (total === 0) { el.textContent = ''; return; }
    if (done === total) {
      el.innerHTML = '<strong>' + T('addenda_all_acked', { n: total }) + '</strong>';
    } else {
      el.innerHTML = T('addenda_progress', { done, n: total });
    }
  }

  function renderAddenda(list, preserveAcked = false) {
    const section = document.getElementById('addenda-section');
    const listEl  = document.getElementById('addenda-list');
    if (!section || !listEl) return;

    _addendaList  = list || [];
    _addendaSlugs = _addendaList.map(a => a.slug);
    if (!preserveAcked) _addendaAcked.clear();

    if (!_addendaList.length) {
      section.style.display = 'none';
      updateAddendaCounter();
      updateSignBtn();
      updateStepProgress(false);
      return;
    }

    section.style.display = _consentRequired ? 'none' : '';
    listEl.innerHTML = _addendaList.map((a, i) => {
      const ackId  = 'ack-' + i;
      const bodyId = 'addbody-' + i;
      const ackLbl = T('ack_label', { title: a.title || '' });
      const isAcked = _addendaAcked.has(a.slug);
      return `
        <div class="addendum-card${isAcked ? ' acked' : ''}" data-slug="${esc(a.slug)}">
          <div class="addendum-head" data-toggle="${bodyId}">
            <span class="${pillClassForJurisdiction(a.jurisdiction)}">${esc(jurisdictionLabel(a.jurisdiction))}</span>
            <div class="addendum-titlebox">
              <div class="a-title">${esc(a.title)}</div>
              <div class="a-citation">Authority: ${esc(a.citation || '\u2014')}</div>
            </div>
            <button type="button" class="addendum-toggle" data-toggle="${bodyId}" aria-expanded="false" aria-controls="${bodyId}">${esc(T('addendum_read'))}</button>
          </div>
          <div class="addendum-body" id="${bodyId}" role="region" aria-label="${esc(a.title)}">${formatLegalDocumentHtml(a.body || '')}</div>
          <label class="addendum-ack" for="${ackId}">
            <input type="checkbox" id="${ackId}" data-slug="${esc(a.slug)}" aria-describedby="addenda-counter"${isAcked ? ' checked' : ''}>
            <span>${esc(ackLbl)}</span>
          </label>
        </div>`;
    }).join('');

    listEl.querySelectorAll('[data-toggle]').forEach(el => {
      el.addEventListener('click', (ev) => {
        if (ev.target && (ev.target.tagName === 'INPUT' || ev.target.closest('.addendum-ack'))) return;
        const id = el.getAttribute('data-toggle');
        const body = document.getElementById(id);
        if (body) {
          body.classList.toggle('expanded');
          const card = body.closest('.addendum-card');
          const toggleBtn = card ? card.querySelector('.addendum-toggle') : null;
          if (toggleBtn) {
            const expanded = body.classList.contains('expanded');
            toggleBtn.textContent = expanded ? T('addendum_hide') : T('addendum_read');
            toggleBtn.setAttribute('aria-expanded', String(expanded));
          }
        }
      });
    });

    listEl.querySelectorAll('input[type="checkbox"][data-slug]').forEach(cb => {
      cb.addEventListener('change', () => {
        const slug = cb.getAttribute('data-slug');
        if (cb.checked) _addendaAcked.add(slug);
        else _addendaAcked.delete(slug);
        const card = cb.closest('.addendum-card');
        if (card) card.classList.toggle('acked', cb.checked);
        updateAddendaCounter();
        updateSignBtn();
        updateStepProgress(false);
      });
    });

    updateAddendaCounter();
    updateSignBtn();
    updateStepProgress(false);
  }

  // ----- E-SIGN consent panel --------------------------------------------
  let _consentListenersBound = false;
  function renderConsentPanel(disclosure, signerEmail) {
    const introEl  = document.getElementById('consent-intro');
    const hwEl     = document.getElementById('ack-hardware-body');
    const paperEl  = document.getElementById('ack-paper-body');
    const wdEl     = document.getElementById('ack-withdrawal-body');
    const procEl   = document.getElementById('consent-procedures');

    if (introEl) introEl.textContent = disclosure.intro || '';
    if (hwEl)    hwEl.textContent    = disclosure.hardware_software || '';
    if (paperEl) paperEl.textContent = disclosure.paper_copy_right || '';
    if (wdEl)    wdEl.textContent    = disclosure.withdrawal_right || '';
    if (procEl) {
      procEl.innerHTML =
        '<strong>How to request a paper copy:</strong> ' + esc(disclosure.paper_copy_procedure || '') +
        '<br><strong>How to withdraw consent:</strong> ' + esc(disclosure.withdrawal_procedure || '');
    }

    const emailInputC = document.getElementById('consent-email');
    if (emailInputC && signerEmail && !emailInputC.value) emailInputC.value = signerEmail;

    document.getElementById('consent-section').style.display = '';
    document.querySelector('.lease-text-wrap').style.display = 'none';
    const addSec = document.getElementById('addenda-section');
    if (addSec) addSec.style.display = 'none';
    document.querySelector('.sign-section').style.display = 'none';

    const ackIds = ['ack-hardware', 'ack-paper', 'ack-withdrawal'];
    const btnC   = document.getElementById('btn-consent');
    const updateConsentBtn = () => {
      const allAcked = ackIds.every(id => document.getElementById(id).checked);
      const emailVal = (emailInputC?.value || '').trim();
      const hasEmail = /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(emailVal);
      const disabled = !(allAcked && hasEmail);
      btnC.disabled = disabled;
      btnC.setAttribute('aria-disabled', String(disabled));
    };

    if (!_consentListenersBound) {
      ackIds.forEach(id => {
        const cb = document.getElementById(id);
        cb.addEventListener('change', () => {
          cb.closest('.consent-ack').classList.toggle('checked', cb.checked);
          updateConsentBtn();
        });
      });
      if (emailInputC) emailInputC.addEventListener('input', updateConsentBtn);
      btnC.addEventListener('click', submitConsent);
      _consentListenersBound = true;
    }

    updateConsentBtn();
    const btnConsentText = document.getElementById('btn-consent-text');
    if (btnConsentText) btnConsentText.textContent = T('btn_consent_text');
    updateStepProgress(false);
  }

  async function submitConsent() {
    const btnC    = document.getElementById('btn-consent');
    const errEl   = document.getElementById('consent-error');
    const emailEl = document.getElementById('consent-email');
    const txtEl   = document.getElementById('btn-consent-text');
    if (!btnC || !errEl || !emailEl) return;

    btnC.disabled = true;
    btnC.setAttribute('aria-disabled', 'true');
    txtEl.textContent = T('consent_submitting');
    errEl.style.display = 'none';

    const body = {
      token:                          _activeToken,
      signer_email:                   emailEl.value.trim(),
      hardware_software_acknowledged: document.getElementById('ack-hardware').checked,
      paper_copy_right_acknowledged:  document.getElementById('ack-paper').checked,
      withdrawal_right_acknowledged:  document.getElementById('ack-withdrawal').checked,
      user_agent:                     navigator.userAgent,
      disclosure_version:             _disclosureVersion,
    };

    let resp, json;
    try {
      resp = await fetch(SERVER_BASE + '/record-esign-consent', {
        method:  'POST',
        headers: { 'Content-Type': 'application/json', 'apikey': ANON_KEY },
        body:    JSON.stringify(body),
      });
      json = await resp.json();
    } catch {
      errEl.textContent = T('err_conn');
      errEl.style.display = 'block';
      btnC.disabled = false;
      btnC.setAttribute('aria-disabled', 'false');
      txtEl.textContent = T('btn_consent_text');
      return;
    }

    if (!resp.ok || !json.success) {
      errEl.textContent = json.error || T('err_conn');
      errEl.style.display = 'block';
      btnC.disabled = false;
      btnC.setAttribute('aria-disabled', 'false');
      txtEl.textContent = T('btn_consent_text');
      return;
    }

    _consentRequired = false;
    document.getElementById('consent-section').style.display = 'none';
    document.querySelector('.lease-text-wrap').style.display = '';
    const addSec = document.getElementById('addenda-section');
    if (addSec && _addendaSlugs.length) addSec.style.display = '';
    document.querySelector('.sign-section').style.display = '';

    const emailInput2 = document.getElementById('signer-email');
    if (emailInput2 && !emailInput2.value) emailInput2.value = body.signer_email;

    updateSignBtn();
    updateStepProgress(false);
    setTimeout(resizeCanvas, 80);
  }

  // ----- Rerender localized dynamic panels -------------------------------
  function renderLoadedContent(preserveAcked) {
    if (!_loadedPayload) return;
    const json = _loadedPayload;
    const app  = json.app;

    applyLocaleToChrome();

    if (_isAmendmentSession) {
      applySignerMode('amendment', json.signer?.name);
      document.getElementById('form-prop').textContent  = json.amendment.title || 'Amendment';
      document.getElementById('form-appid').textContent = app.app_id || '\u2014';
      document.getElementById('info-grid').innerHTML    = buildInfoGrid(app, 'amendment');
      const rn = document.getElementById('rendered-notice');
      if (rn) rn.textContent = T('amend_notice');
      renderAddenda([], preserveAcked);
    } else {
      applySignerMode(_mode, json.signer?.name, json.signer_role_label || json.signer?.role, json.signer?.applicant_type);
      renderHouseholdSignersStrip(app, json.co_applicants || [], json.signer);
      document.getElementById('form-prop').textContent  = app.property_address || 'your property';
      document.getElementById('form-appid').textContent = app.app_id || '\u2014';
      document.getElementById('info-grid').innerHTML    = buildInfoGrid(app, _mode);
      const rn = document.getElementById('rendered-notice');
      if (json.rendered_lease && rn) rn.textContent = T('scroll_hint');
      renderAddenda(json.addenda || [], preserveAcked);
    }

    renderAtAGlance(app);
    updateStepProgress(false);
  }

  // ----- Loading ---------------------------------------------------------
  async function loadLease() {
    if (!token && !amendmentToken) {
      document.getElementById('err-title').textContent   = T('err_no_token_title');
      document.getElementById('err-message').textContent = T('err_no_token_body');
      showState('error');
      return;
    }

    _activeToken = token || amendmentToken;
    _isAmendmentSession = !!amendmentToken;
    const url = SERVER_BASE + (_isAmendmentSession ? '/get-amendment' : '/get-lease');

    let resp, json;
    try {
      resp = await fetch(url, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'apikey': ANON_KEY },
        body: JSON.stringify({ token: _activeToken }),
      });
      json = await resp.json();
    } catch {
      document.getElementById('err-title').textContent   = T('err_conn_title');
      document.getElementById('err-message').textContent = T('err_conn_body');
      showState('error');
      return;
    }

    if (!resp.ok) {
      document.getElementById('err-title').textContent =
        resp.status === 410 ? T('err_already_title') : T('err_expired_title');
      document.getElementById('err-message').textContent =
        json.error || 'This signing link is no longer valid.';
      showState('error');
      return;
    }

    const app = json.app;
    _appForLink = app;
    _loadedPayload = json;

    detectLocale(app);

    _consentRequired       = !!json.consent_required;
    _disclosureVersion     = json.esign_disclosure_version || null;
    _signerEmailFromServer = (json.signer && json.signer.email) || (app && app.email) || '';

    if (_isAmendmentSession) {
      _mode = 'amendment';
      document.getElementById('lease-text-body').innerHTML =
        formatLegalDocumentHtml(`${json.amendment.title}\n${"=".repeat(40)}\n\n${json.amendment.body}`);
    } else {
      _mode = json.signer?.type || 'tenant';
      const rendered = json.rendered_lease || '';
      document.getElementById('lease-text-body').innerHTML = rendered
        ? formatLegalDocumentHtml(rendered)
        : '<p class="legal-para">Lease template unavailable. Please contact Choice Properties.</p>';
    }

    renderLoadedContent(false);

    if (_consentRequired && json.esign_disclosure) {
      renderConsentPanel(json.esign_disclosure, _signerEmailFromServer);
    }

    showState('form');
    setTimeout(resizeCanvas, 80);
  }

  // ----- Header & Reader Controls ----------------------------------------
  const langToggleBtn  = document.getElementById('lang-toggle-btn');
  const themeToggleBtn = document.getElementById('theme-toggle-btn');
  const fontDecBtn     = document.getElementById('font-dec');
  const fontIncBtn     = document.getElementById('font-inc');
  const readerExpBtn   = document.getElementById('reader-expand');
  const jumpSignBtn    = document.getElementById('jump-to-sign');

  let _readerSizeRem = 0.82;
  if (fontDecBtn) {
    fontDecBtn.addEventListener('click', () => {
      _readerSizeRem = Math.max(0.70, +( _readerSizeRem - 0.06 ).toFixed(2));
      document.documentElement.style.setProperty('--reader-font-size', _readerSizeRem + 'rem');
    });
  }
  if (fontIncBtn) {
    fontIncBtn.addEventListener('click', () => {
      _readerSizeRem = Math.min(1.06, +( _readerSizeRem + 0.06 ).toFixed(2));
      document.documentElement.style.setProperty('--reader-font-size', _readerSizeRem + 'rem');
    });
  }
  if (readerExpBtn) {
    readerExpBtn.addEventListener('click', () => {
      const bodyEl = document.getElementById('lease-text-body');
      if (!bodyEl) return;
      const expanded = bodyEl.classList.toggle('expanded');
      readerExpBtn.textContent = expanded ? T('reader_collapse') : T('reader_expand');
    });
  }
  if (jumpSignBtn) {
    jumpSignBtn.addEventListener('click', () => {
      const pendingAddenda = _addendaSlugs.some(s => !_addendaAcked.has(s));
      const target = (pendingAddenda && document.getElementById('addenda-section')?.style.display !== 'none')
        ? document.getElementById('addenda-section')
        : document.getElementById('sign-section');
      if (target) target.scrollIntoView({ behavior: 'smooth', block: 'start' });
    });
  }

  if (langToggleBtn) {
    langToggleBtn.addEventListener('click', () => {
      _locale = _locale === 'es' ? 'en' : 'es';
      document.documentElement.lang = _locale;
      if (_loadedPayload) renderLoadedContent(true);
      else applyLocaleToChrome();
    });
  }

  if (themeToggleBtn) {
    themeToggleBtn.addEventListener('click', () => {
      const cur = document.documentElement.getAttribute('data-theme') || 'light';
      const next = cur === 'dark' ? 'light' : 'dark';
      document.documentElement.setAttribute('data-theme', next);
      themeToggleBtn.textContent = next === 'dark' ? '\u2600' : '\u263e';
    });
  }

  // ----- Canvas signature pad with stroke Undo ---------------------------
  const canvas  = document.getElementById('sig-canvas');
  const ctx     = canvas.getContext('2d');
  const undoBtn = document.getElementById('pad-undo');
  let _drawing = false, _hasInk = false;
  let _lastX = 0, _lastY = 0;
  let _resizeTimer = null;
  const _strokeHistory = [];

  function applyCtxStyle() {
    ctx.lineWidth = 2.1;
    ctx.lineCap = 'round';
    ctx.lineJoin = 'round';
    ctx.strokeStyle = '#0f2b46';
  }

  function updatePadButtons() {
    if (undoBtn) undoBtn.disabled = _strokeHistory.length === 0;
  }

  function resizeCanvas() {
    const ratio = window.devicePixelRatio || 1;
    const rect = canvas.getBoundingClientRect();
    if (!rect.width) return;
    const newW = Math.round(rect.width * ratio);
    const newH = Math.round(rect.height * ratio);
    if (canvas.width === newW && canvas.height === newH) {
      applyCtxStyle();
      return;
    }
    const snapshot = _hasInk ? canvas.toDataURL('image/png') : null;
    canvas.width = newW;
    canvas.height = newH;
    ctx.setTransform(1, 0, 0, 1, 0, 0);
    ctx.scale(ratio, ratio);
    applyCtxStyle();
    if (snapshot) {
      const img = new Image();
      img.onload = () => ctx.drawImage(img, 0, 0, rect.width, rect.height);
      img.src = snapshot;
    }
  }

  function onWindowResize() {
    clearTimeout(_resizeTimer);
    _resizeTimer = setTimeout(resizeCanvas, 150);
  }

  function evtPos(e) {
    const rect = canvas.getBoundingClientRect();
    const t = (e.touches && e.touches[0]) || e;
    return { x: t.clientX - rect.left, y: t.clientY - rect.top };
  }

  function startDraw(e) {
    e.preventDefault();
    if (!e.touches && canvas.width > 0) {
      // Save pre-stroke snapshot for undo
      if (_strokeHistory.length >= 20) _strokeHistory.shift();
      _strokeHistory.push(_hasInk ? canvas.toDataURL('image/png') : null);
      updatePadButtons();
    } else if (e.touches && canvas.width > 0) {
      if (_strokeHistory.length >= 20) _strokeHistory.shift();
      _strokeHistory.push(_hasInk ? canvas.toDataURL('image/png') : null);
      updatePadButtons();
    }
    _drawing = true;
    const p = evtPos(e);
    _lastX = p.x;
    _lastY = p.y;
  }

  function moveDraw(e) {
    if (!_drawing) return;
    e.preventDefault();
    const p = evtPos(e);
    ctx.beginPath();
    ctx.moveTo(_lastX, _lastY);
    ctx.lineTo(p.x, p.y);
    ctx.stroke();
    _lastX = p.x;
    _lastY = p.y;
    if (!_hasInk) {
      _hasInk = true;
      canvas.classList.add('filled');
    }
  }

  function endDraw(e) {
    if (e && e.preventDefault) e.preventDefault();
    _drawing = false;
  }

  function undoStroke() {
    if (_strokeHistory.length === 0) return;
    const prev = _strokeHistory.pop();
    const rect = canvas.getBoundingClientRect();
    ctx.clearRect(0, 0, canvas.width, canvas.height);
    if (!prev) {
      _hasInk = false;
      canvas.classList.remove('filled');
    } else {
      const img = new Image();
      img.onload = () => ctx.drawImage(img, 0, 0, rect.width, rect.height);
      img.src = prev;
      _hasInk = true;
      canvas.classList.add('filled');
    }
    updatePadButtons();
  }

  function clearPad() {
    _strokeHistory.length = 0;
    ctx.clearRect(0, 0, canvas.width, canvas.height);
    _hasInk = false;
    canvas.classList.remove('filled');
    updatePadButtons();
  }

  function getSignaturePngDataUrl() { return _hasInk ? canvas.toDataURL('image/png') : null; }

  canvas.addEventListener('pointerdown', startDraw);
  canvas.addEventListener('pointermove', moveDraw);
  canvas.addEventListener('pointerup', endDraw);
  canvas.addEventListener('pointercancel', endDraw);
  canvas.addEventListener('pointerleave', endDraw);
  canvas.addEventListener('touchstart', startDraw, { passive: false });
  canvas.addEventListener('touchmove', moveDraw, { passive: false });
  canvas.addEventListener('touchend', endDraw);

  canvas.addEventListener('keydown', e => {
    if (e.key === ' ' || e.key === 'Spacebar') { e.preventDefault(); clearPad(); }
  });

  if (undoBtn) undoBtn.addEventListener('click', undoStroke);
  document.getElementById('pad-clear').addEventListener('click', clearPad);
  window.addEventListener('resize', onWindowResize);
  document.addEventListener('visibilitychange', () => {
    if (document.visibilityState === 'visible') resizeCanvas();
  });
  setTimeout(resizeCanvas, 60);

  // ----- Form state ------------------------------------------------------
  const sigInput   = document.getElementById('sig-input');
  const emailInput = document.getElementById('signer-email');
  const sigPreview = document.getElementById('sig-preview');
  const specWrap   = document.getElementById('sig-specimen-wrap');
  const agreeCheck = document.getElementById('agree-check');
  const btnSign    = document.getElementById('btn-sign');

  function updateSignBtn() {
    const hasSig   = sigInput.value.trim().length >= 5;
    const hasEmail = /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(emailInput.value.trim());
    const hasAgree = agreeCheck.checked;
    const allAddendaAcked = _addendaSlugs.every(s => _addendaAcked.has(s));
    const disabled = !(hasSig && hasEmail && hasAgree && allAddendaAcked);
    btnSign.disabled = disabled;
    btnSign.setAttribute('aria-disabled', String(disabled));
  }

  sigInput.addEventListener('input', () => {
    const val = sigInput.value.trim();
    if (val) {
      sigPreview.textContent = val;
      sigPreview.classList.add('filled');
      if (specWrap) specWrap.classList.add('filled');
    } else {
      sigPreview.textContent = T('sig_preview_empty');
      sigPreview.classList.remove('filled');
      if (specWrap) specWrap.classList.remove('filled');
    }
    updateSignBtn();
  });
  emailInput.addEventListener('input', updateSignBtn);
  agreeCheck.addEventListener('change', updateSignBtn);
  btnSign.addEventListener('click', submitSignature);

  async function submitSignature() {
    const signature = sigInput.value.trim();
    if (!signature || !_mode || !_activeToken) return;

    btnSign.disabled = true;
    btnSign.setAttribute('aria-disabled', 'true');
    document.getElementById('btn-sign-text').textContent = T('btn_submitting');

    const errEl = document.getElementById('sign-error');
    errEl.style.display = 'none';

    const endpoint = _mode === 'co_applicant' ? '/sign-lease-co-applicant'
                   : _mode === 'amendment'    ? '/sign-amendment'
                   : '/sign-lease';

    const body = {
      token:                _activeToken,
      signature,
      signature_image:      getSignaturePngDataUrl(),
      applicant_email:      emailInput.value.trim(),
      user_agent:           navigator.userAgent,
      acknowledged_addenda: Array.from(_addendaAcked),
    };

    function resetBtn() {
      btnSign.disabled = false;
      btnSign.setAttribute('aria-disabled', 'false');
      document.getElementById('btn-sign-text').textContent =
        _signerBtnText || (_mode === 'co_applicant' ? T('btn_sign_coapp')
        : _mode === 'amendment'  ? T('btn_sign_amend')
        : T('btn_sign'));
    }

    let resp;
    try {
      resp = await fetch(SERVER_BASE + endpoint, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'apikey': ANON_KEY },
        body: JSON.stringify(body),
      });
    } catch {
      errEl.textContent = T('err_conn');
      errEl.style.display = 'block';
      resetBtn();
      return;
    }

    let json = {};
    try {
      json = await resp.json();
    } catch {
      if (resp.ok) {
        updateStepProgress(true);
        showState('success');
        return;
      }
      errEl.textContent = T('err_conn');
      errEl.style.display = 'block';
      resetBtn();
      return;
    }

    function wireSuccessView(resJson) {
      if (_appForLink && _appForLink.app_id) {
        const portalBtn = document.getElementById('portal-link-btn');
        if (portalBtn) portalBtn.href = '/tenant/portal.html?app_id=' + encodeURIComponent(_appForLink.app_id);
        try { sessionStorage.setItem('pendingPortalAppId', _appForLink.app_id); } catch (_) {}
      }

      const statusPill = document.getElementById('success-status-pill');
      if (statusPill) {
        const st = resJson?.lease_status;
        if (_mode === 'amendment') statusPill.textContent = T('status_amendment');
        else if (st === 'awaiting_co_sign' || (resJson && resJson.remaining_co_signers > 0)) statusPill.textContent = T('status_awaiting_co');
        else if (st === 'active' || st === 'fully_signed') statusPill.textContent = T('status_completed');
        else statusPill.textContent = T('status_pending_mgmt');
      }

      const dlBtn = document.getElementById('download-pdf-btn');
      if (dlBtn && resJson?.pdf_signed_url) {
        dlBtn.href = resJson.pdf_signed_url;
        dlBtn.style.display = 'inline-flex';
      }

      const verifyWrap = document.getElementById('verify-wrap');
      const verifyBtn  = document.getElementById('verify-link-btn');
      if (verifyWrap && verifyBtn && resJson?.verify_url) {
        verifyBtn.href = resJson.verify_url;
        verifyWrap.style.display = '';
      }
    }

    if (resp.status === 409 || json.already_signed) {
      wireSuccessView(json);
      updateStepProgress(true);
      showState('success');
      return;
    }

    if (!resp.ok || !json.success) {
      errEl.textContent = json.error || 'Signing failed. Please try again or contact support.';
      errEl.style.display = 'block';
      resetBtn();
      return;
    }

    wireSuccessView(json);
    updateStepProgress(true);
    showState('success');
  }

  // ----- Boot ------------------------------------------------------------
  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', loadLease);
  } else {
    let tries = 0;
    (function tryLoad() {
      if (typeof CONFIG !== 'undefined') { loadLease(); return; }
      if (++tries < 30) { setTimeout(tryLoad, 100); return; }
      loadLease();
    })();
  }
})();
