/**
 * js/tenant/co-applicant-consent.js
 *
 * Lean Member-Mode Controller driving the REAL Choice Properties
 * RentalApplication engine (apply/js/script.js) on the mirrored
 * /co-applicant-consent.html page.
 *
 * Zero duplicated form HTML, CSS, masking, validation, Geoapify, upload UI,
 * summary cards, legal declarations, submission overlay, or success card.
 *
 * Supports:
 *   - ?sync_token=...  (pre-submit household-sync workflow)
 *   - ?token=...       (post-submit confirm-co-applicant-screening workflow)
 *   - ?handoff=1       (in-person handoff on primary applicant's device)
 */
(function () {
  'use strict';

  window.__CP_MEMBER_MODE = true;

  // Draft persistence allowlist — NEVER include SSN, mb-ssn, or government ID numbers.
  const DRAFT_FIELD_IDS = [
    'firstName', 'middleName', 'lastName', 'dob', 'phone', 'secondaryPhone',
    'housingStatus', 'currentAddress', 'residencyStart', 'rentAmount', 'reasonLeaving',
    'landlordName', 'landlordPhone', 'landlordPhoneExt',
    'previousHousingStatus', 'previousAddress', 'previousResidencyStart',
    'previousLandlordName', 'previousLandlordPhone',
    'totalOccupants', 'occupantNames',
    'hasVehicle', 'vehicleMake', 'vehicleModel', 'vehicleYear', 'vehiclePlate',
    'employmentStatus', 'employer', 'employerAddress', 'jobTitle',
    'employmentStartDate', 'employmentDuration', 'supervisorName',
    'supervisorPhone', 'supervisorPhoneExt', 'monthlyIncome', 'otherIncome',
    'governmentIdType',
    'everEvicted', 'hasBankruptcy', 'bankruptcyExplain',
    'hasCriminalHistory', 'criminalExplain',
    'ref1Name', 'ref1Phone', 'ref1PhoneExt', 'ref1Relationship',
    'ref2Name', 'ref2Phone', 'ref2PhoneExt', 'ref2Relationship',
    'emergencyName', 'emergencyPhone', 'emergencyPhoneExt', 'emergencyRelationship',
    'preferredTimeNotes',
    'primaryPaymentMethod', 'alternativePaymentMethod', 'thirdChoicePaymentMethod',
  ];

  const ROLE_COPY = {
    en: {
      co_applicant: {
        badge: 'Co-Applicant',
        title: 'Co-Applicant Application Section',
        desc: 'Please complete your personal, residency, employment, and verification details. Your income and history are evaluated together with the household.',
      },
      guarantor: {
        badge: 'Guarantor (Non-Occupying)',
        title: 'Guarantor Financial Verification',
        desc: 'As a non-occupying guarantor, you are providing financial backing for this lease. You do not need to complete occupancy or vehicle details.',
      },
      co_signer: {
        badge: 'Co-Signer',
        title: 'Co-Signer Financial Verification',
        desc: 'As a co-signer, you are sharing responsibility for the lease obligations. Please complete your verification and financial details below.',
      },
    },
    es: {
      co_applicant: {
        badge: 'Co-Solicitante',
        title: 'Sección de Co-Solicitante',
        desc: 'Complete sus datos personales, residencia, empleo y verificación. Sus ingresos e historial se evalúan junto con el hogar.',
      },
      guarantor: {
        badge: 'Garante (No Ocupante)',
        title: 'Verificación Financiera de Garante',
        desc: 'Como garante no ocupante, usted respalda financieramente este contrato. No necesita completar datos de ocupación ni vehículos.',
      },
      co_signer: {
        badge: 'Co-Firmante',
        title: 'Verificación Financiera de Co-Firmante',
        desc: 'Como co-firmante, comparte la responsabilidad del contrato. Complete su verificación y datos financieros a continuación.',
      },
    },
  };

  const DOC_SLOT_MAP = {
    government_id_front: 'gov_id_front',
    government_id_back: 'gov_id_back',
    pay_stub: 'pay_stub',
    bank_statement: 'bank_statement',
    guarantor_support: 'guarantor_support',
    applicant_upload: 'other',
  };

  function el(id) {
    return document.getElementById(id);
  }

  function escapeHtml(str) {
    return String(str == null ? '' : str)
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;')
      .replace(/'/g, '&#39;');
  }

  function safeVal(id) {
    const node = el(id);
    return node ? String(node.value || '').trim() : '';
  }

  function setVal(id, value) {
    if (value == null || value === '') return;
    const node = el(id);
    if (!node) return;
    node.value = String(value);
  }

  function normRole(type) {
    const raw = String(type || 'co_applicant').toLowerCase().replace(/[\s-]+/g, '_');
    if (raw === 'guarantor') return 'guarantor';
    if (raw === 'co_signer' || raw === 'cosigner') return 'co_signer';
    return 'co_applicant';
  }

  function simpleHash(str) {
    let h = 2166136261;
    const s = String(str || '');
    for (let i = 0; i < s.length; i++) {
      h ^= s.charCodeAt(i);
      h = Math.imul(h, 16777619);
    }
    return (h >>> 0).toString(36);
  }

  function mapServerDocToSlot(doc) {
    const dt = String(doc?.doc_type || 'applicant_upload').toLowerCase();
    const side = String(doc?.doc_side || '').toLowerCase();
    let slotKey = 'other';
    if (dt === 'government_id') {
      slotKey = side === 'back' ? 'gov_id_back' : 'gov_id_front';
    } else if (DOC_SLOT_MAP[dt]) {
      slotKey = DOC_SLOT_MAP[dt];
    }
    const name = doc?.original_file_name || doc?.file_name || 'Document';
    const isImage = /\.(jpe?g|png|webp|gif)$/i.test(name) || /^image\//i.test(doc?.file_type || doc?.mime_type || '');
    return {
      id: doc?.id || null,
      file_name: name,
      doc_type: dt,
      doc_side: side || null,
      _slotKey: slotKey,
      isImage,
    };
  }

  function getSupabaseEndpoints() {
    const cfg = window.CP_CONFIG || {};
    const url = String(cfg.SUPABASE_URL || '').replace(/\/$/, '');
    const anonKey = String(cfg.SUPABASE_ANON_KEY || '');
    return {
      baseUrl: url ? `${url}/functions/v1` : '',
      anonKey,
    };
  }

  function setScreenState(state) {
    const loading = el('memberLoadingState');
    const error = el('memberErrorState');
    const completed = el('memberCompletedState');
    const form = el('rentalApplication');
    const progress = el('consent-progress-wrap');
    const propBanner = el('memberPropertyBanner');
    const roleBanner = el('memberRoleBanner');

    if (loading) loading.style.display = state === 'loading' ? 'block' : 'none';
    if (error) error.style.display = state === 'error' ? 'block' : 'none';
    if (completed) completed.style.display = state === 'completed' ? 'block' : 'none';
    if (form) form.style.display = state === 'form' ? 'block' : 'none';
    if (progress) progress.style.display = state === 'form' ? 'block' : 'none';
    if (propBanner) propBanner.style.display = state === 'form' ? 'flex' : 'none';
    if (roleBanner) roleBanner.style.display = state === 'form' ? 'flex' : 'none';
  }

  function showErrorScreen(title, msg) {
    const tEl = el('memberErrorTitle');
    const mEl = el('memberErrorMsg');
    if (tEl) tEl.textContent = title;
    if (mEl) mEl.textContent = msg;
    setScreenState('error');
  }

  function showCompletedScreen(title, msg, isHandoff) {
    const tEl = el('memberCompletedTitle');
    const mEl = el('memberCompletedMsg');
    const actions = el('memberCompletedActions');
    if (tEl) tEl.textContent = title;
    if (mEl) mEl.textContent = msg;
    if (isHandoff && actions) {
      actions.innerHTML = '';
      const retBtn = document.createElement('button');
      retBtn.type = 'button';
      retBtn.className = 'btn-next';
      retBtn.style.cssText = 'width:auto;display:inline-flex;align-items:center;gap:8px;';
      retBtn.innerHTML = '<i class="fas fa-arrow-left"></i> Return to Primary Applicant';
      retBtn.addEventListener('click', () => {
        if (window.history.length > 1) window.history.back();
        else window.location.href = '/apply/?ack=1';
      });
      actions.appendChild(retBtn);
    }
    setScreenState('completed');
  }

  function hideFieldGroup(id) {
    const node = el(id);
    if (!node) return;
    const grp = node.closest('.form-group');
    if (grp) grp.classList.add('cp-member-hidden');
    else node.classList.add('cp-member-hidden');
    node.removeAttribute('required');
  }

  function saveMemberDraft(draftKey) {
    try {
      const payload = {};
      DRAFT_FIELD_IDS.forEach((id) => {
        const node = el(id);
        if (!node) return;
        if (node.type === 'checkbox') payload[id] = Boolean(node.checked);
        else payload[id] = node.value;
      });
      // Save radio values (SSN Mode, Ever Evicted, Has Bankruptcy, Has Criminal History)
      ['SSN Mode', 'Ever Evicted', 'Has Bankruptcy', 'Has Criminal History'].forEach((name) => {
        const checked = document.querySelector(`input[name="${name}"]:checked`);
        if (checked) payload[`__radio_${name}`] = checked.value;
      });
      // Save multi-checkboxes (contact preferences)
      ['Preferred Contact Method', 'Preferred Time'].forEach((name) => {
        const checked = Array.from(document.querySelectorAll(`input[name="${name}"]:checked`)).map((n) => n.value);
        payload[`__multi_${name}`] = checked;
      });
      sessionStorage.setItem(draftKey, JSON.stringify(payload));
    } catch (_) {}
  }

  function restoreMemberDraft(draftKey) {
    try {
      const raw = sessionStorage.getItem(draftKey);
      if (!raw) return;
      const payload = JSON.parse(raw);
      if (!payload || typeof payload !== 'object') return;
      DRAFT_FIELD_IDS.forEach((id) => {
        if (!(id in payload)) return;
        const node = el(id);
        if (!node) return;
        if (node.type === 'checkbox') node.checked = Boolean(payload[id]);
        else if (payload[id] != null && String(payload[id]) !== '') node.value = String(payload[id]);
      });
      ['SSN Mode', 'Ever Evicted', 'Has Bankruptcy', 'Has Criminal History'].forEach((name) => {
        const v = payload[`__radio_${name}`];
        if (!v) return;
        const radio = document.querySelector(`input[name="${name}"][value="${CSS.escape(String(v))}"]`);
        if (radio) radio.checked = true;
      });
      ['Preferred Contact Method', 'Preferred Time'].forEach((name) => {
        const vals = payload[`__multi_${name}`];
        if (!Array.isArray(vals)) return;
        document.querySelectorAll(`input[name="${name}"]`).forEach((cb) => {
          cb.checked = vals.includes(cb.value);
        });
      });
    } catch (_) {}
  }

  function clearMemberDraft(draftKey) {
    try { sessionStorage.removeItem(draftKey); } catch (_) {}
  }

  function isMemberFeePayer(data) {
    const mode = String(data.household_payment_mode || 'centralized').toLowerCase();
    if (mode === 'split') return true;
    if (mode === 'member_covered') {
      if (data.fee_payer_uid && data.member_uid && data.fee_payer_uid === data.member_uid) return true;
      if (data.fee_payer_email && data.applicant_email &&
          String(data.fee_payer_email).toLowerCase() === String(data.applicant_email).toLowerCase()) {
        return true;
      }
    }
    return false;
  }

  function renderMemberPaymentSection(data, lang) {
    const paySection = el('paymentPreferencesSection');
    const coveredBanner = el('memberFeeCoveredBanner');
    const feeBanner = el('memberFeeResponsibilityBanner');
    const hhModeCard = el('householdPaymentModeCard');
    const primarySel = el('primaryPaymentMethod');
    const mirrorPrimary = el('mb-pay-primary');

    if (hhModeCard) hhModeCard.style.display = 'none';

    const mode = String(data.household_payment_mode || 'centralized').toLowerCase();
    const isPayer = isMemberFeePayer(data);
    const payerName = data.fee_payer_name || data.primary_name || (lang === 'es' ? 'el solicitante principal' : 'the primary applicant');

    if (isPayer) {
      if (paySection) paySection.style.display = '';
      if (coveredBanner) coveredBanner.style.display = 'none';
      if (primarySel) primarySel.setAttribute('required', 'required');
      if (feeBanner) {
        feeBanner.style.display = 'flex';
        const label = mode === 'member_covered'
          ? (lang === 'es' ? 'Usted cubre la tarifa total de evaluación del hogar ($50 por adulto)' : 'You are designated to cover the household screening fee ($50 per adult)')
          : (lang === 'es' ? 'Su tarifa individual de solicitud: $50 (dividida)' : 'Your individual application fee: $50 (split household fee)');
        feeBanner.innerHTML = '';
        const span = document.createElement('span');
        span.innerHTML = '<i class="fas fa-wallet" style="margin-right:6px;"></i>';
        span.appendChild(document.createTextNode(label));
        feeBanner.appendChild(span);
      }
      const prefs = data.payment_preferences || {};
      if (prefs.primary_payment_method && !safeVal('primaryPaymentMethod')) {
        setVal('primaryPaymentMethod', prefs.primary_payment_method);
      }
      if (prefs.alternative_payment_method && !safeVal('alternativePaymentMethod')) {
        setVal('alternativePaymentMethod', prefs.alternative_payment_method);
      }
      if (prefs.third_choice_payment_method && !safeVal('thirdChoicePaymentMethod')) {
        setVal('thirdChoicePaymentMethod', prefs.third_choice_payment_method);
      }
      if (mirrorPrimary && primarySel) mirrorPrimary.value = primarySel.value || '';
    } else {
      if (paySection) paySection.style.display = 'none';
      if (feeBanner) feeBanner.style.display = 'none';
      if (primarySel) primarySel.removeAttribute('required');
      if (coveredBanner) {
        coveredBanner.style.display = 'flex';
        coveredBanner.innerHTML = '';
        const icon = document.createElement('i');
        icon.className = 'fas fa-check-circle';
        const body = document.createElement('div');
        const strong = document.createElement('strong');
        strong.style.display = 'block';
        strong.style.marginBottom = '2px';
        strong.textContent = lang === 'es'
          ? 'Tarifa de solicitud coordinada por otro integrante'
          : 'Application Fee Coordinated For You';
        const p = document.createElement('span');
        p.textContent = lang === 'es'
          ? `Su tarifa de solicitud ($50) se coordina junto con ${payerName}. No necesita seleccionar un método de pago aquí.`
          : `Your $50 screening fee is being coordinated together with ${payerName}. No payment method is needed from you here.`;
        body.append(strong, p);
        coveredBanner.append(icon, body);
      }
      if (mirrorPrimary) mirrorPrimary.value = '';
    }
  }

  function renderBanners(data, lang) {
    const roleKey = normRole(data.applicant_type || data.applicant_role);
    const copy = (ROLE_COPY[lang] || ROLE_COPY.en)[roleKey] || ROLE_COPY.en.co_applicant;
    const addrEl = el('memberPropertyAddrText');
    const badgeEl = el('memberRoleBadgeText');
    const titleEl = el('memberRoleBannerTitle');
    const descEl = el('memberRoleBannerDesc');
    if (addrEl) addrEl.textContent = data.property_address || 'Rental Property';
    if (badgeEl) badgeEl.textContent = copy.badge;
    if (titleEl) titleEl.textContent = copy.title;
    if (descEl) descEl.textContent = copy.desc;
  }

  function renderSsnOnFileBadge(data, lang) {
    const ssnGroup = el('ssnInputGroup');
    if (!ssnGroup) return;
    let badge = el('memberSsnOnFileBadge');
    if (!data.has_ssn) {
      if (badge) badge.remove();
      return;
    }
    if (!badge) {
      badge = document.createElement('div');
      badge.id = 'memberSsnOnFileBadge';
      badge.className = 'cp-ssn-on-file';
      ssnGroup.appendChild(badge);
    }
    const last4 = data.ssn_last4 ? `••••-${data.ssn_last4}` : '';
    badge.innerHTML = '';
    const icon = document.createElement('i');
    icon.className = 'fas fa-shield-alt';
    badge.appendChild(icon);
    badge.appendChild(document.createTextNode(
      lang === 'es'
        ? `SSN ya registrado de forma segura ${last4 ? '(' + last4 + ')' : ''}. Solo escriba si desea reemplazarlo.`
        : `SSN securely on file ${last4 ? '(' + last4 + ')' : ''}. Leave blank to keep existing.`
    ));
  }

  function prefillFromServerProfile(data) {
    const p = data.profile || {};
    const nameParts = String(data.applicant_name || '').trim().split(/\s+/);
    setVal('propertyAddress', data.property_address || '');
    const propAddrEl = el('propertyAddress');
    if (propAddrEl) {
      propAddrEl.readOnly = true;
      propAddrEl.style.background = '#f8fafc';
    }

    setVal('firstName', p.first_name || nameParts[0] || '');
    setVal('middleName', p.middle_name || '');
    setVal('lastName', p.last_name || (nameParts.length > 1 ? nameParts.slice(1).join(' ') : ''));
    setVal('email', data.applicant_email || p.email || '');
    const emailEl = el('email');
    if (emailEl && emailEl.value) {
      emailEl.readOnly = true;
      emailEl.style.background = '#f8fafc';
    }
    setVal('dob', p.dob || '');
    setVal('phone', p.phone || '');
    setVal('secondaryPhone', p.secondary_phone || '');

    setVal('housingStatus', p.housing_status || '');
    setVal('currentAddress', p.current_address || '');
    setVal('residencyStart', p.residency_start_date || p.residency_start || '');
    setVal('rentAmount', p.current_rent_amount || p.rent_amount || '');
    setVal('reasonLeaving', p.reason_for_leaving || '');
    setVal('landlordName', p.current_landlord_name || '');
    setVal('landlordPhone', p.landlord_phone || '');
    setVal('landlordPhoneExt', p.landlord_phone_ext || '');

    setVal('previousHousingStatus', p.previous_housing_status || '');
    setVal('previousAddress', p.previous_address || '');
    setVal('previousResidencyStart', p.previous_residency_start || '');
    setVal('previousLandlordName', p.previous_landlord_name || '');
    setVal('previousLandlordPhone', p.previous_landlord_phone || '');

    setVal('employmentStatus', p.employment_status || '');
    setVal('employer', p.employer || '');
    setVal('employerAddress', p.employer_address || '');
    setVal('jobTitle', p.job_title || '');
    setVal('employmentStartDate', p.employment_start_date || '');
    setVal('employmentDuration', p.employment_duration || '');
    setVal('supervisorName', p.supervisor_name || '');
    setVal('supervisorPhone', p.supervisor_phone || '');
    setVal('supervisorPhoneExt', p.supervisor_phone_ext || '');
    setVal('monthlyIncome', p.monthly_income != null ? p.monthly_income : '');
    setVal('otherIncome', p.other_income != null ? p.other_income : '');

    if (p.ssn_mode === 'alternative_id') {
      const r = document.querySelector('input[name="SSN Mode"][value="alternative_id"]');
      if (r) r.checked = true;
    }
    setVal('governmentIdType', p.government_id_type || '');
    setVal('governmentIdNumber', p.government_id_number || '');

    setVal('ref1Name', p.reference_1_name || '');
    setVal('ref1Phone', p.reference_1_phone || '');
    setVal('ref1PhoneExt', p.reference_1_phone_ext || '');
    setVal('ref1Relationship', p.reference_1_relationship || '');
    setVal('ref2Name', p.reference_2_name || '');
    setVal('ref2Phone', p.reference_2_phone || '');
    setVal('ref2PhoneExt', p.reference_2_phone_ext || '');
    setVal('ref2Relationship', p.reference_2_relationship || '');

    setVal('emergencyName', p.emergency_contact_name || '');
    setVal('emergencyPhone', p.emergency_contact_phone || '');
    setVal('emergencyPhoneExt', p.emergency_contact_phone_ext || '');
    setVal('emergencyRelationship', p.emergency_contact_relationship || '');

    if (p.ever_evicted) {
      const r = document.querySelector(`input[name="Ever Evicted"][value="${CSS.escape(String(p.ever_evicted))}"]`);
      if (r) r.checked = true;
    }
    if (p.has_bankruptcy) {
      const r = document.querySelector(`input[name="Has Bankruptcy"][value="${CSS.escape(String(p.has_bankruptcy))}"]`);
      if (r) r.checked = true;
    }
    setVal('bankruptcyExplain', p.bankruptcy_explanation || '');
    if (p.has_criminal_history) {
      const r = document.querySelector(`input[name="Has Criminal History"][value="${CSS.escape(String(p.has_criminal_history))}"]`);
      if (r) r.checked = true;
    }
    setVal('criminalExplain', p.criminal_history_explanation || '');

    if (Array.isArray(p.contact_method)) {
      document.querySelectorAll('input[name="Preferred Contact Method"]').forEach((cb) => {
        cb.checked = p.contact_method.includes(cb.value);
      });
    }
    if (Array.isArray(p.preferred_time)) {
      document.querySelectorAll('input[name="Preferred Time"]').forEach((cb) => {
        cb.checked = p.preferred_time.includes(cb.value);
      });
    }
    setVal('preferredTimeNotes', p.preferred_time_notes || '');
  }

  function collectMemberProfile(app, data) {
    const ssnMode = app._getPrimarySsnMode ? app._getPrimarySsnMode() : 'last4';
    const rawSsnDigits = safeVal('ssn').replace(/\D/g, '');
    const contactMethods = Array.from(document.querySelectorAll('input[name="Preferred Contact Method"]:checked')).map((c) => c.value);
    const preferredTimes = Array.from(document.querySelectorAll('input[name="Preferred Time"]:checked')).map((c) => c.value);
    const everEvicted = document.querySelector('input[name="Ever Evicted"]:checked')?.value || '';
    const hasBankruptcy = document.querySelector('input[name="Has Bankruptcy"]:checked')?.value || '';
    const hasCriminal = document.querySelector('input[name="Has Criminal History"]:checked')?.value || '';

    const profile = {
      first_name: safeVal('firstName'),
      middle_name: safeVal('middleName'),
      last_name: safeVal('lastName'),
      email: safeVal('email') || data.applicant_email || '',
      phone: safeVal('phone'),
      secondary_phone: safeVal('secondaryPhone'),
      dob: safeVal('dob'),
      ssn_mode: ssnMode,
      government_id_type: safeVal('governmentIdType'),
      government_id_number: safeVal('governmentIdNumber'),
      housing_status: safeVal('housingStatus'),
      current_address: safeVal('currentAddress'),
      residency_start_date: safeVal('residencyStart'),
      residency_duration: safeVal('residencyDuration'),
      current_rent_amount: safeVal('rentAmount'),
      current_landlord_name: safeVal('landlordName'),
      landlord_phone: safeVal('landlordPhone'),
      landlord_phone_ext: safeVal('landlordPhoneExt'),
      reason_for_leaving: safeVal('reasonLeaving'),
      previous_housing_status: safeVal('previousHousingStatus'),
      previous_address: safeVal('previousAddress'),
      previous_residency_duration: safeVal('previousResidencyDuration'),
      previous_landlord_name: safeVal('previousLandlordName'),
      previous_landlord_phone: safeVal('previousLandlordPhone'),
      employment_status: safeVal('employmentStatus'),
      employer: safeVal('employer'),
      employer_address: safeVal('employerAddress'),
      job_title: safeVal('jobTitle'),
      employment_start_date: safeVal('employmentStartDate'),
      employment_duration: safeVal('employmentDuration'),
      supervisor_name: safeVal('supervisorName'),
      supervisor_phone: safeVal('supervisorPhone'),
      supervisor_phone_ext: safeVal('supervisorPhoneExt'),
      monthly_income: safeVal('monthlyIncome'),
      other_income: safeVal('otherIncome'),
      reference_1_name: safeVal('ref1Name'),
      reference_1_phone: safeVal('ref1Phone'),
      reference_1_phone_ext: safeVal('ref1PhoneExt'),
      reference_1_relationship: safeVal('ref1Relationship'),
      reference_2_name: safeVal('ref2Name'),
      reference_2_phone: safeVal('ref2Phone'),
      reference_2_phone_ext: safeVal('ref2PhoneExt'),
      reference_2_relationship: safeVal('ref2Relationship'),
      emergency_contact_name: safeVal('emergencyName'),
      emergency_contact_phone: safeVal('emergencyPhone'),
      emergency_contact_phone_ext: safeVal('emergencyPhoneExt'),
      emergency_contact_relationship: safeVal('emergencyRelationship'),
      ever_evicted: everEvicted,
      has_bankruptcy: hasBankruptcy,
      bankruptcy_explanation: safeVal('bankruptcyExplain'),
      has_criminal_history: hasCriminal,
      criminal_history_explanation: safeVal('criminalExplain'),
      contact_method: contactMethods,
      preferred_time: preferredTimes,
      preferred_time_notes: safeVal('preferredTimeNotes'),
    };
    if (ssnMode !== 'alternative_id' && rawSsnDigits.length >= 4) {
      profile.ssn = rawSsnDigits.slice(-4);
    }
    return profile;
  }

  function collectPaymentPrefs(data) {
    if (!isMemberFeePayer(data)) return null;
    const p1 = safeVal('primaryPaymentMethod');
    const p2 = safeVal('alternativePaymentMethod');
    const p3 = safeVal('thirdChoicePaymentMethod');
    if (!p1 && !p2 && !p3) return null;
    return {
      primary_payment_method: p1 || null,
      alternative_payment_method: p2 || null,
      third_choice_payment_method: p3 || null,
    };
  }

  function renderMethodASummary(container, data, lang) {
    const p = data.profile || {};
    const name = data.applicant_name || [p.first_name, p.last_name].filter(Boolean).join(' ') || '—';
    const role = (ROLE_COPY[lang] || ROLE_COPY.en)[normRole(data.applicant_type || data.applicant_role)]?.badge || 'Co-Applicant';
    const ssnDisplay = data.has_ssn
      ? (data.ssn_last4 ? `•••-••-${data.ssn_last4}` : (lang === 'es' ? 'En archivo (protegido)' : 'On file (encrypted)'))
      : (p.ssn_mode === 'alternative_id' ? (p.government_id_type || 'Alternative Gov ID') : '—');

    const rows = [
      [lang === 'es' ? 'Propiedad' : 'Property', data.property_address || '—'],
      [lang === 'es' ? 'Solicitante Principal' : 'Primary Applicant', data.primary_name || '—'],
      [lang === 'es' ? 'Su Nombre' : 'Your Name', name],
      [lang === 'es' ? 'Rol' : 'Role', role],
      [lang === 'es' ? 'Correo' : 'Email', data.applicant_email || '—'],
      [lang === 'es' ? 'Teléfono' : 'Phone', p.phone || '—'],
      [lang === 'es' ? 'Identificación / SSN' : 'SSN / ID Verification', ssnDisplay],
      [lang === 'es' ? 'Empleador' : 'Employer', p.employer || p.employment_status || '—'],
      [lang === 'es' ? 'Ingreso Mensual' : 'Monthly Income', p.monthly_income ? `$${Number(p.monthly_income).toLocaleString('en-US')}/mo` : '—'],
    ];

    const group = document.createElement('div');
    group.className = 'summary-group';
    const header = document.createElement('div');
    header.className = 'summary-header';
    const hTitle = document.createElement('span');
    hTitle.textContent = lang === 'es' ? 'Resumen Enviado para Su Autorización' : 'Information Submitted on Your Behalf';
    header.appendChild(hTitle);

    const content = document.createElement('div');
    content.className = 'summary-content';
    rows.forEach(([label, value]) => {
      const item = document.createElement('div');
      item.className = 'summary-item';
      const lbl = document.createElement('div');
      lbl.className = 'summary-label';
      lbl.textContent = label;
      const val = document.createElement('div');
      val.className = 'summary-value';
      val.textContent = value;
      item.append(lbl, val);
      content.appendChild(item);
    });

    group.append(header, content);
    container.replaceChildren(group);
  }

  function animateSubmissionProgress(stepIndex, message) {
    const progressEl = el('submissionProgress');
    const msgEl = el('submissionMessage');
    if (progressEl) progressEl.style.display = 'block';
    if (msgEl) msgEl.textContent = message;
    for (let i = 1; i <= 4; i++) {
      const seg = el('progressSegment' + i);
      const item = el('stepItem' + i);
      if (seg) seg.classList.toggle('active', i <= stepIndex);
      if (item) {
        item.classList.toggle('active', i === stepIndex);
        item.classList.toggle('completed', i < stepIndex);
      }
    }
  }

  function showMemberSuccessState(postJson, data, isHandoff, lang) {
    const progressEl = el('submissionProgress');
    const formEl = el('rentalApplication');
    const stepWrap = el('consent-progress-wrap');
    const roleBanner = el('memberRoleBanner');
    const propBanner = el('memberPropertyBanner');
    const successEl = el('successState');

    if (progressEl) progressEl.style.display = 'none';
    if (formEl) formEl.style.display = 'none';
    if (stepWrap) stepWrap.style.display = 'none';
    if (roleBanner) roleBanner.style.display = 'none';
    if (propBanner) propBanner.style.display = 'none';
    if (!successEl) return;

    const appIdEl = el('successAppId');
    const confId = (postJson && postJson.confirmation_id) || data.app_id || 'SUBMITTED';
    if (appIdEl) appIdEl.textContent = confId;

    const titleEl = successEl.querySelector('.success-header h2');
    const subEl = successEl.querySelector('.success-subtitle');
    if (titleEl) {
      titleEl.textContent = lang === 'es' ? '¡Sección Completada!' : 'Section Completed!';
    }
    if (subEl) {
      subEl.textContent = lang === 'es'
        ? `Gracias por completar su verificación para ${data.property_address || 'Choice Properties'}.`
        : `Thank you for completing your verification for ${data.property_address || 'Choice Properties'}.`;
    }

    const cm = el('summaryContactMethod');
    const ct = el('summaryContactTimes');
    const checkedMethods = Array.from(document.querySelectorAll('input[name="Preferred Contact Method"]:checked')).map((n) => n.value);
    const checkedTimes = Array.from(document.querySelectorAll('input[name="Preferred Time"]:checked')).map((n) => n.value);
    if (cm) cm.textContent = checkedMethods.length ? checkedMethods.join(', ') : (lang === 'es' ? 'Correo electrónico' : 'Email');
    if (ct) ct.textContent = checkedTimes.length ? checkedTimes.join(', ') : (lang === 'es' ? 'Cualquier horario' : 'Flexible');

    const copyBtn = successEl.querySelector('.copy-btn');
    if (copyBtn && typeof window.copyAppId === 'function') {
      copyBtn.onclick = () => window.copyAppId();
    }

    const actions = successEl.querySelector('.action-buttons');
    if (actions) {
      actions.innerHTML = '';
      if (isHandoff) {
        const retBtn = document.createElement('button');
        retBtn.type = 'button';
        retBtn.className = 'btn-new';
        retBtn.innerHTML = '<i class="fas fa-arrow-left"></i> ' + escapeHtml(lang === 'es' ? 'Regresar al Solicitante Principal' : 'Return to Primary Applicant');
        retBtn.addEventListener('click', () => {
          if (window.history.length > 1) window.history.back();
          else window.location.href = '/apply/?ack=1';
        });
        actions.appendChild(retBtn);
      } else {
        const portalLink = document.createElement('a');
        portalLink.href = '/tenant/portal.html';
        portalLink.className = 'btn-new';
        portalLink.style.textDecoration = 'none';
        portalLink.style.display = 'inline-flex';
        portalLink.style.alignItems = 'center';
        portalLink.style.justifyContent = 'center';
        portalLink.style.gap = '8px';
        portalLink.innerHTML = '<i class="fas fa-user-circle"></i> ' + escapeHtml(lang === 'es' ? 'Ir al Portal de Residentes' : 'Go to Resident Portal');
        actions.appendChild(portalLink);
      }
    }

    successEl.style.display = 'block';
    window.scrollTo({ top: 0, behavior: 'smooth' });
  }

  async function initMemberMode(app) {
    const qs = new URLSearchParams(window.location.search);
    const syncToken = (qs.get('sync_token') || '').trim();
    const consentToken = (qs.get('token') || '').trim();
    const isSyncMode = Boolean(syncToken);
    const isHandoff = qs.get('handoff') === '1';
    const activeToken = syncToken || consentToken;

    if (!activeToken) {
      showErrorScreen(
        'Missing Verification Link',
        'Please open the private link sent to you by the primary applicant or Choice Properties.'
      );
      return;
    }

    setScreenState('loading');

    const { baseUrl, anonKey } = getSupabaseEndpoints();
    if (!baseUrl || !anonKey) {
      showErrorScreen(
        'Configuration Unavailable',
        'The application verification service is temporarily unavailable. Please try again shortly.'
      );
      return;
    }

    let resp;
    let data;
    try {
      if (isSyncMode) {
        resp = await fetch(`${baseUrl}/household-sync`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json', apikey: anonKey },
          body: JSON.stringify({ action: 'get_member_by_token', token: syncToken }),
        });
        const syncJson = await resp.json().catch(() => ({}));
        if (resp.ok && syncJson && syncJson.success && syncJson.member) {
          const m = syncJson.member;
          const sess = syncJson.session || {};
          data = {
            valid: true,
            app_id: 'PENDING-SUBMIT',
            property_address: sess.property_address || 'Rental Property',
            preferred_language: sess.preferred_language || 'en',
            primary_name: sess.primary_name || 'Primary Applicant',
            member_uid: m.member_uid,
            applicant_name: `${m.first_name || ''} ${m.last_name || ''}`.trim() || m.email,
            applicant_email: m.email || '',
            applicant_type: m.applicant_type || 'co_applicant',
            applicant_role: m.role || 'Co-Applicant',
            submission_method: 'invited',
            info_completed: m.status === 'completed',
            household_payment_mode: sess.household_payment_mode || 'centralized',
            fee_payer_uid: sess.fee_payer_uid || 'primary',
            fee_payer_name: sess.fee_payer_name || sess.primary_name || 'Primary Applicant',
            fee_payer_email: sess.fee_payer_email || '',
            payment_preferences: m.payment_preferences || null,
            has_ssn: Boolean(m.ssn_last4),
            ssn_last4: m.ssn_last4 || null,
            profile: { first_name: m.first_name, last_name: m.last_name, email: m.email, phone: m.phone, ...(m.payload || {}) },
            documents: Array.isArray(syncJson.documents) ? syncJson.documents : [],
            expires_at: sess.expires_at,
          };
        } else {
          data = syncJson;
        }
      } else {
        resp = await fetch(`${baseUrl}/confirm-co-applicant-screening?token=${encodeURIComponent(consentToken)}`, {
          method: 'GET',
          headers: { apikey: anonKey },
        });
        data = await resp.json().catch(() => ({}));
      }
    } catch (_) {
      showErrorScreen(
        'Connection Error',
        'Could not connect to the verification server. Please check your internet connection and try again.'
      );
      return;
    }

    if (!resp.ok || !data || !data.valid) {
      showErrorScreen(
        'Link Expired or Invalid',
        (data && data.error) || 'This private application link is no longer active. Please ask the primary applicant to resend your invite.'
      );
      return;
    }

    if (data.info_completed) {
      showCompletedScreen(
        'Section Already Completed',
        'Thank you! Your information and screening authorization have already been submitted for this application.',
        isHandoff
      );
      return;
    }

    const lang = (data.preferred_language === 'es' || qs.get('lang') === 'es') ? 'es' : 'en';
    app.state.language = lang;
    app._hasSsnOnFile = Boolean(data.has_ssn);
    app._ssnLast4 = data.ssn_last4 || null;
    app._memberServerDocs = (data.documents || []).map(mapServerDocToSlot);

    const isMethodA = String(data.submission_method || '').toLowerCase() === 'primary_entered';
    const roleKey = normRole(data.applicant_type || data.applicant_role);
    const isNonOccupying = roleKey === 'guarantor' || roleKey === 'co_signer';

    // Hide primary-only fields inside the mirrored form (keeping identical markup!)
    hideFieldGroup('requestedMoveIn');
    hideFieldGroup('desiredLeaseTerm');
    if (isNonOccupying) {
      hideFieldGroup('totalOccupants');
      hideFieldGroup('occupantNames');
      hideFieldGroup('hasVehicle');
      const vDetails = el('vehicleDetails');
      if (vDetails) vDetails.classList.add('cp-member-hidden');
    }

    // Set step sequence directly on the shared RentalApplication engine
    app._stepSequence = isMethodA ? [6] : [1, 2, 3, 5, 6];

    // Pre-fill server data first, then overlay any unsent non-sensitive draft
    const draftKey = `cp_member_draft_${simpleHash(activeToken)}`;
    prefillFromServerProfile(data);
    restoreMemberDraft(draftKey);

    // Re-sync conditional UI inside the real engine after prefill/draft restore
    if (app._syncHousingStatusUi) {
      const hEl = el('housingStatus');
      if (hEl) app._syncHousingStatusUi(hEl.value);
    }
    if (app._toggleEmployerSection) {
      const empEl = el('employmentStatus');
      if (empEl) app._toggleEmployerSection(empEl.value);
    }
    if (app._syncDisclosureExplanations) app._syncDisclosureExplanations();
    if (app._syncPrimarySsnModeUi) app._syncPrimarySsnModeUi();

    renderBanners(data, lang);
    renderSsnOnFileBadge(data, lang);
    renderMemberPaymentSection(data, lang);

    // Hide Back button on Method A (single review + consent step)
    if (isMethodA) {
      const sec6Prev = document.querySelector('#section6 .btn-prev');
      if (sec6Prev) sec6Prev.style.display = 'none';
      app._memberSummaryOverride = (summaryContainer) => {
        renderMethodASummary(summaryContainer, data, app.state.language || 'en');
      };
    }

    // Sync EN/ES changes inside the shared engine
    app._onMemberLangChange = (nextLang) => {
      renderBanners(data, nextLang);
      renderSsnOnFileBadge(data, nextLang);
      renderMemberPaymentSection(data, nextLang);
    };
    if (typeof app._applyLanguage === 'function') {
      app._applyLanguage(lang);
    }

    // Keep #mb-pay-primary synced on every change
    const primarySel = el('primaryPaymentMethod');
    if (primarySel) {
      primarySel.addEventListener('change', () => {
        const m = el('mb-pay-primary');
        if (m) m.value = primarySel.value || '';
      });
    }

    // Autosave non-sensitive draft to sessionStorage ONLY (never localStorage, never SSN)
    const formEl = el('rentalApplication');
    if (formEl) {
      const saveDebounced = app.debounce(() => saveMemberDraft(draftKey), 400);
      formEl.addEventListener('input', saveDebounced);
      formEl.addEventListener('change', saveDebounced);
    }

    // Immediate signed-URL document uploads rendered inside the exact /apply/ #docSlotsGrid
    app._memberUploadHandler = async (slot, rawFiles, showUploadErr) => {
      const curLang = app.state.language || 'en';
      const MAX_SIZE = 10 * 1024 * 1024;
      const authField = isSyncMode ? { sync_token: syncToken } : { consent_token: consentToken };

      for (const origFile of Array.from(rawFiles || [])) {
        const isAllowed = /\.(pdf|jpe?g|png|webp)$/i.test(origFile.name)
          || /^(application\/pdf|image\/(jpeg|jpg|png|webp))$/i.test(origFile.type || '');
        if (!isAllowed) {
          showUploadErr(curLang === 'es'
            ? `"${origFile.name}" no es un archivo válido (acepta PDF, JPG, PNG, WebP).`
            : `"${origFile.name}" is not a supported format (PDF, JPG, PNG, WebP accepted).`);
          continue;
        }
        if (origFile.size > MAX_SIZE) {
          showUploadErr(curLang === 'es'
            ? `"${origFile.name}" supera el límite de 10 MB.`
            : `"${origFile.name}" exceeds the 10 MB per-file limit.`);
          continue;
        }
        try {
          const compressed = app._compressImageFile ? await app._compressImageFile(origFile) : origFile;
          const reqResp = await fetch(`${baseUrl}/request-upload-url`, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json', apikey: anonKey },
            body: JSON.stringify({
              ...authField,
              file_name: compressed.name,
              file_type: compressed.type || 'application/octet-stream',
              doc_type: slot.docType,
              ...(slot.docSide ? { doc_side: slot.docSide } : {}),
            }),
          });
          const reqJson = await reqResp.json().catch(() => ({}));
          if (!reqResp.ok || !reqJson.signed_url) {
            throw new Error(reqJson.error || 'Could not initialize document upload.');
          }
          const putResp = await fetch(reqJson.signed_url, {
            method: 'PUT',
            headers: { 'Content-Type': compressed.type || 'application/octet-stream' },
            body: compressed,
          });
          if (!putResp.ok) {
            throw new Error('Storage upload failed. Please try again.');
          }
          const markResp = await fetch(`${baseUrl}/request-upload-url`, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json', apikey: anonKey },
            body: JSON.stringify({
              action: 'mark_uploaded',
              document_id: reqJson.document_id,
              ...authField,
              file_size: compressed.size,
            }),
          });
          if (!markResp.ok) {
            throw new Error('Could not finalize uploaded document.');
          }
          app._memberServerDocs.push({
            id: reqJson.document_id,
            file_name: compressed.name,
            doc_type: slot.docType,
            doc_side: slot.docSide || null,
            _slotKey: slot.key,
            isImage: /^image\//i.test(compressed.type || ''),
          });
          if (typeof app._rerenderUploadedFiles === 'function') app._rerenderUploadedFiles();
        } catch (err) {
          showUploadErr(err.message || 'Upload failed. Please try again.');
        }
      }
    };

    // Unified submission handler using the exact /apply/ #submissionProgress + #successState
    app._memberSubmitHandler = async () => {
      const curLang = app.state.language || 'en';
      const declErr = el('declarationError');
      if (declErr) declErr.style.display = 'none';

      // Validate all visible steps in sequence (Method B)
      if (!isMethodA) {
        for (const stepNum of [1, 2, 3, 5]) {
          if (!app.validateStep(stepNum)) {
            app.goToSection(stepNum);
            return;
          }
        }
      }

      // Validate the 4 required legal declarations (identical to /apply/)
      const requiredChecks = ['certifyCorrect', 'authorizeVerify', 'feeAcknowledge', 'agreeTermsPrivacy'];
      const missing = requiredChecks.filter((id) => !el(id)?.checked);
      if (missing.length > 0) {
        if (declErr) {
          declErr.textContent = curLang === 'es'
            ? 'Por favor acepte todas las declaraciones legales requeridas antes de enviar.'
            : 'Please accept all required legal declarations before submitting.';
          declErr.style.display = 'block';
          declErr.scrollIntoView({ behavior: 'smooth', block: 'center' });
        }
        return;
      }

      const submitBtn = el('mainSubmitBtn');
      if (submitBtn) submitBtn.disabled = true;

      const profilePayload = isMethodA ? undefined : collectMemberProfile(app, data);
      const paymentPrefs = collectPaymentPrefs(data);

      animateSubmissionProgress(1, curLang === 'es' ? 'Preparando su información...' : 'Preparing your information...');
      if (formEl) formEl.style.display = 'none';
      const stepWrap = el('consent-progress-wrap');
      if (stepWrap) stepWrap.style.display = 'none';

      try {
        animateSubmissionProgress(2, curLang === 'es' ? 'Validando verificación...' : 'Validating verification details...');
        let postResp;
        let postJson;
        if (isSyncMode) {
          animateSubmissionProgress(3, curLang === 'es' ? 'Guardando de forma segura...' : 'Submitting securely...');
          postResp = await fetch(`${baseUrl}/household-sync`, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json', apikey: anonKey },
            body: JSON.stringify({
              action: 'complete_member',
              token: syncToken,
              screening_consent: true,
              consent_version: '2.0',
              member_payload: profilePayload || {},
              ...(paymentPrefs ? { payment_preferences: paymentPrefs } : {}),
            }),
          });
          postJson = await postResp.json().catch(() => ({}));
          if (!postResp.ok || !postJson.success) {
            throw new Error(postJson.error || 'Could not save your details. Please try again.');
          }
        } else {
          animateSubmissionProgress(3, curLang === 'es' ? 'Enviando autorización...' : 'Submitting authorization...');
          const reqBody = { token: consentToken, consent: true };
          if (profilePayload) reqBody.profile = profilePayload;
          if (paymentPrefs) reqBody.payment_preferences = paymentPrefs;
          postResp = await fetch(`${baseUrl}/confirm-co-applicant-screening`, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json', apikey: anonKey },
            body: JSON.stringify(reqBody),
          });
          postJson = await postResp.json().catch(() => ({}));
          if (!postResp.ok || !postJson.success) {
            throw new Error(postJson.error || 'Could not record consent. Please try again.');
          }
        }

        animateSubmissionProgress(4, curLang === 'es' ? '¡Completado!' : 'Complete!');
        clearMemberDraft(draftKey);
        showMemberSuccessState(postJson, data, isHandoff, curLang);
      } catch (err) {
        const progressEl = el('submissionProgress');
        if (progressEl) progressEl.style.display = 'none';
        if (formEl) formEl.style.display = 'block';
        if (stepWrap) stepWrap.style.display = 'block';
        if (submitBtn) submitBtn.disabled = false;
        if (declErr) {
          declErr.textContent = err.message || 'An error occurred. Please try again.';
          declErr.style.display = 'block';
          declErr.scrollIntoView({ behavior: 'smooth', block: 'center' });
        }
      }
    };

    // Show the mirrored form and land cleanly on the first step in the sequence
    setScreenState('form');
    const firstStep = app._stepSequence[0];
    app.goToSection(firstStep);
    if (typeof app._rerenderUploadedFiles === 'function') app._rerenderUploadedFiles();
  }

  window.__CP_ON_APPLY_READY = function (app) {
    initMemberMode(app);
  };
})();
