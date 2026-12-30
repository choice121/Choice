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
    const cfg = window.CP_CONFIG || (typeof CONFIG !== 'undefined' ? CONFIG : window.CONFIG) || {};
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

  const OFFICIAL_PHONE_E164 = '+17077063137';
  const OFFICIAL_WA_NUMBER = '17077063137';

  function parseBoolRadio(val) {
    if (typeof val === 'boolean') return val;
    const s = String(val ?? '').trim().toLowerCase();
    if (s === 'yes' || s === 'true' || s === '1' || s === 'sí' || s === 'si') return true;
    if (s === 'no' || s === 'false' || s === '0') return false;
    return undefined;
  }

  function isMemberFeePayer(data) {
    if (data && data.credit_applied) return false;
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

  function getMemberAmountDue(data, postJson) {
    if (data?.credit_applied || postJson?.credit_applied) return 0;
    const mode = String((postJson && postJson.household_payment_mode) || data.household_payment_mode || 'centralized').toLowerCase();
    if (!isMemberFeePayer({ ...data, ...(postJson || {}) })) return 0;
    if (mode === 'member_covered') {
      const hhTotal = Number(postJson?.household_total_fee ?? data.household_total_fee ?? data.screening_fee_amount ?? 50);
      return Number.isFinite(hhTotal) && hhTotal > 0 ? hhTotal : 50;
    }
    const perMember = Number(postJson?.amount_due_for_member ?? postJson?.screening_fee_amount ?? data.screening_fee_amount ?? 50);
    return Number.isFinite(perMember) && perMember > 0 ? perMember : 50;
  }

  function getMemberRoleCopy(data, lang) {
    const roleKey = normRole(data.applicant_type || data.applicant_role);
    const isMethodA = String(data.submission_method || '').toLowerCase() === 'primary_completed';
    if (isMethodA) {
      return lang === 'es' ? {
        estimate: 'Tiempo estimado: ~2 minutos',
        overview: 'Solo revise la información ingresada en su nombre y firme su autorización. No necesita volver a llenar el formulario.',
        submitLabel: 'Confirmar y Autorizar Evaluación',
      } : {
        estimate: 'Estimated time: ~2 minutes',
        overview: 'Simply review the information submitted on your behalf and confirm your authorization — no need to refill anything.',
        submitLabel: 'Confirm & Authorize Screening',
      };
    }
    if (roleKey === 'guarantor' || roleKey === 'co_signer') {
      return lang === 'es' ? {
        estimate: 'Tiempo estimado: 6–8 minutos',
        overview: roleKey === 'guarantor'
          ? 'Como garante no ocupante, solo completa sus datos personales, dirección actual, ingresos y verificación.'
          : 'Como co-firmante, solo completa sus datos personales, dirección actual, ingresos y verificación.',
        submitLabel: data._isSyncMode ? 'Guardar y Notificar al Principal' : 'Enviar Mi Sección',
      } : {
        estimate: 'Estimated time: 6–8 minutes',
        overview: roleKey === 'guarantor'
          ? 'As a non-occupying guarantor, you only complete your personal details, current address, income, and verification.'
          : 'As a co-signer, you only complete your personal details, current address, income, and verification.',
        submitLabel: data._isSyncMode ? 'Save My Section & Notify Primary' : 'Submit My Verification',
      };
    }
    return lang === 'es' ? {
      estimate: 'Tiempo estimado: 10–12 minutos',
      overview: 'Complete su propia sección de forma privada. Su información se vincula automáticamente a la solicitud del hogar.',
      submitLabel: data._isSyncMode ? 'Guardar y Notificar al Principal' : 'Enviar Mi Sección',
    } : {
      estimate: 'Estimated time: 10–12 minutes',
      overview: 'Complete your own section privately. Your details link automatically to the household application.',
      submitLabel: data._isSyncMode ? 'Save My Section & Notify Primary' : 'Submit My Application Section',
    };
  }

  function applyMemberCopyPolish(app, data, lang) {
    const roleKey = normRole(data.applicant_type || data.applicant_role);
    const isMethodA = String(data.submission_method || '').toLowerCase() === 'primary_completed';
    const isNonOccupying = roleKey === 'guarantor' || roleKey === 'co_signer';
    const rc = getMemberRoleCopy(data, lang);

    // Time estimate tailored to mode/role
    const timeEl = document.querySelector('.time-estimate span');
    if (timeEl) timeEl.textContent = rc.estimate;

    // Replace primary 6-step explainer accordion with a calm 1-line overview
    const sec1 = el('section1');
    if (sec1) {
      const s1Title = sec1.querySelector('[data-i18n="propertyHeader"], h2');
      if (s1Title) {
        s1Title.textContent = lang === 'es' ? 'Su Información Personal' : 'Your Personal Information';
        s1Title.removeAttribute('data-i18n');
      }
      const s1Sub = sec1.querySelector('[data-i18n="primaryApplicantInfo"], .subsection-title');
      if (s1Sub) {
        s1Sub.textContent = lang === 'es' ? 'Sus Datos Personales' : 'Your Details';
        s1Sub.removeAttribute('data-i18n');
      }
    }
    const explainer = sec1 ? sec1.querySelector('.process-explainer-details') : null;
    if (explainer) explainer.classList.add('cp-member-hidden');
    const targetParent = isMethodA ? el('section6') : sec1;
    let concise = el('memberConciseOverview');
    if (!concise && targetParent) {
      concise = document.createElement('div');
      concise.id = 'memberConciseOverview';
      concise.className = 'member-concise-overview';
      targetParent.insertBefore(concise, targetParent.firstChild);
    }
    if (concise) {
      concise.innerHTML = '';
      const ic = document.createElement('i');
      ic.className = 'fas fa-circle-info';
      const txt = document.createElement('span');
      txt.textContent = rc.overview;
      concise.append(ic, txt);
    }

    // Remove redundant Property Address heading/input inside Step 1 (already shown in #memberPropertyBanner)
    const propAddrEl = el('propertyAddress');
    const propGroup = propAddrEl ? propAddrEl.closest('.form-group') : null;
    if (propGroup) propGroup.classList.add('cp-member-hidden');
    const propHeading = sec1 ? sec1.querySelector('[data-i18n="propertyInfo"]') : null;
    if (propHeading) propHeading.classList.add('cp-member-hidden');

    // Remove false "required" visual asterisk on Step 5 Contact Preferences in member mode
    const contactPrefs = document.querySelector('#section5 .contact-preferences');
    if (contactPrefs) {
      contactPrefs.querySelectorAll('label.required').forEach((lbl) => {
        lbl.classList.remove('required');
      });
    }

    // Tailor Legal Declaration #2 so invited members only authorize their OWN screening
    const authLabel = document.querySelector('label[for="authorizeVerify"]');
    if (authLabel) {
      authLabel.textContent = lang === 'es'
        ? 'Autorizo a Choice Properties y a sus agentes designados — incluido el propietario, servicios de verificación de empleo e ingresos y agencias de informes al consumidor (verificación de crédito y antecedentes) — a verificar la información proporcionada únicamente sobre mí. Si se toma una acción adversa basada en un informe, recibiré el nombre y contacto de la agencia, una copia del informe y un Resumen de Mis Derechos bajo la FCRA.'
        : 'I authorize Choice Properties and its designated agents — including the property landlord, employment and income verification services, and consumer reporting agencies (credit and background checks) — to verify my own information provided in this submission. If adverse action is taken based on a consumer report, I will receive the reporting agency’s name and contact info, a copy of the report, and a Summary of My Rights under the FCRA.';
    }

    // Tailor primary Submit button label
    const submitSpan = document.querySelector('#mainSubmitBtn span');
    if (submitSpan) submitSpan.textContent = rc.submitLabel;

    // Configure role-aware step labels & intros inside the shared RentalApplication engine
    app._memberStepLabelOverrides = {
      en: {
        1: 'Your Information',
        2: isNonOccupying ? 'Current Address' : 'Residency & Occupancy',
        6: isMethodA ? 'Review & Authorize' : 'Documents, Review & Submit',
      },
      es: {
        1: 'Sus Datos',
        2: isNonOccupying ? 'Dirección Actual' : 'Residencia y Ocupación',
        6: isMethodA ? 'Revisar y Autorizar' : 'Documentos, Revisión y Envío',
      },
    };
    app._memberStepIntroOverrides = {
      en: {
        1: 'Confirm your name, email, phone, and date of birth.',
        2: isNonOccupying
          ? 'As a non-occupying supporter, we only need your current residential address (not occupancy details).'
          : 'Tell us where you currently live so we can verify your housing history.',
        6: isMethodA
          ? 'Review what the primary applicant entered on your behalf, attach optional docs, and confirm below.'
          : 'Double-check your answers, attach optional documents to speed up approval, and submit below.',
      },
      es: {
        1: 'Confirme su nombre, correo, teléfono y fecha de nacimiento.',
        2: isNonOccupying
          ? 'Como garante o co-firmante no ocupante, solo necesitamos su dirección actual.'
          : 'Indique dónde vive actualmente para verificar su historial de vivienda.',
        6: isMethodA
          ? 'Revise los datos ingresados en su nombre, adjunte documentos opcionales y confirme abajo.'
          : 'Revise sus respuestas, adjunte documentos opcionales y envíe abajo.',
      },
    };
    app._memberWhatYouNeedItems = (curLang) => {
      if (isNonOccupying) {
        return curLang === 'es' ? [
          'Últimos 4 dígitos de SSN o ID oficial',
          'Su dirección residencial actual',
          'Comprobante o monto de ingreso mensual',
          'Opcional: foto de ID y talones de pago',
        ] : [
          'Last 4 digits of SSN (or Gov ID / ITIN)',
          'Your current residential address',
          'Monthly income & employer details',
          'Optional: ID & pay stub photos to speed review',
        ];
      }
      return curLang === 'es' ? [
        'Últimos 4 dígitos de SSN o ID oficial',
        'Dirección actual y contacto del propietario',
        'Ingreso mensual y empleo actual',
        'Opcional: fotos de ID y talones de pago',
      ] : [
        'Last 4 digits of SSN (or Gov ID / ITIN)',
        'Current address & landlord contact',
        'Monthly income & employment details',
        'Optional: ID & pay stub photos to speed review',
      ];
    };

    // Update Step 6 fee summary pill & description
    const isPayer = isMemberFeePayer(data);
    const mode = String(data.household_payment_mode || 'centralized').toLowerCase();
    const payerName = data.fee_payer_name || data.primary_name || (lang === 'es' ? 'el solicitante principal' : 'the primary applicant');
    const duePill = el('memberDuePill');
    const feeTitle = document.querySelector('.fee-info h4');
    const feeDesc = el('feeBreakdownDesc');
    const policyReminder = document.querySelector('#section6 .policy-reminder');
    const selectedMethod = safeVal('primaryPaymentMethod');

    if (isPayer) {
      if (feeTitle) {
        feeTitle.textContent = mode === 'member_covered'
          ? (lang === 'es' ? 'Tarifa del Hogar Designada a Usted' : 'Household Screening Fee (Designated to You)')
          : (lang === 'es' ? 'Su Tarifa Individual de Solicitud: $50' : 'Your Individual Application Fee: $50');
      }
      if (feeDesc) {
        feeDesc.textContent = lang === 'es'
          ? 'No paga dentro de este formulario. Nuestro equipo coordinará el pago después del envío usando su método preferido.'
          : 'You do not pay inside this form. Our leasing team will coordinate payment after submission using your selected method.';
      }
      if (duePill) {
        duePill.className = 'cp-member-due-pill is-due';
        duePill.style.display = 'inline-flex';
        duePill.innerHTML = '';
        const ic = document.createElement('i');
        ic.className = 'fas fa-wallet';
        duePill.appendChild(ic);
        duePill.appendChild(document.createTextNode(
          mode === 'member_covered'
            ? (lang === 'es'
                ? `Designado a cubrir el total del hogar${selectedMethod ? ' · ' + selectedMethod : ''}`
                : `Covering full household fee${selectedMethod ? ' · ' + selectedMethod : ''}`)
            : (lang === 'es'
                ? `Su tarifa hoy: $50${selectedMethod ? ' · ' + selectedMethod : ''}`
                : `Your fee today: $50${selectedMethod ? ' · ' + selectedMethod : ''}`)
        ));
      }
      if (policyReminder) policyReminder.style.display = '';
    } else {
      if (feeTitle) {
        feeTitle.textContent = lang === 'es'
          ? 'Tarifa de Solicitud: $0 de su parte'
          : 'Application Fee: $0 due from you';
      }
      if (feeDesc) {
        feeDesc.textContent = lang === 'es'
          ? `Su tarifa de evaluación ($50) está siendo coordinada junto con ${payerName}. No necesita pagar ni elegir método de pago aquí.`
          : `Your $50 screening fee is being coordinated by ${payerName}. No payment or payment method is needed from you here.`;
      }
      if (duePill) {
        duePill.className = 'cp-member-due-pill';
        duePill.style.display = 'inline-flex';
        duePill.innerHTML = '';
        const ic = document.createElement('i');
        ic.className = 'fas fa-check-circle';
        duePill.appendChild(ic);
        duePill.appendChild(document.createTextNode(
          lang === 'es'
            ? `$0 a pagar hoy · Coordinado por ${payerName}`
            : `$0 due from you · Covered by ${payerName}`
        ));
      }
      if (policyReminder) policyReminder.style.display = 'none';
    }
  }

  function buildMemberChecklistItems(app, data, lang) {
    const isMethodA = String(data.submission_method || '').toLowerCase() === 'primary_completed';
    const isPayer = isMemberFeePayer(data);
    const payerName = data.fee_payer_name || data.primary_name || (lang === 'es' ? 'el solicitante principal' : 'the primary applicant');
    const docCount = Array.isArray(app._memberServerDocs) ? app._memberServerDocs.length : 0;
    const payMethod = safeVal('primaryPaymentMethod');

    if (isMethodA) {
      return [
        {
          kind: 'ok',
          title: lang === 'es' ? 'Resumen Listo' : 'Summary Ready',
          sub: lang === 'es' ? 'Revise sus datos arriba' : 'Review details above',
        },
        {
          kind: docCount > 0 ? 'ok' : 'info',
          title: lang === 'es' ? 'Documentos' : 'Documents',
          sub: docCount > 0
            ? (lang === 'es' ? `${docCount} archivo(s) subido(s)` : `${docCount} file(s) uploaded`)
            : (lang === 'es' ? 'Opcional — ayuda a agilizar' : 'Optional — speeds up review'),
        },
        {
          kind: isPayer ? (payMethod ? 'ok' : 'warn') : 'ok',
          title: lang === 'es' ? 'Tarifa de Solicitud' : 'Application Fee',
          sub: isPayer
            ? (payMethod || (lang === 'es' ? 'Elija método de pago' : 'Select payment method'))
            : (lang === 'es' ? `$0 — cubierto por ${payerName}` : `$0 — covered by ${payerName}`),
        },
      ];
    }

    const hasName = Boolean(safeVal('firstName') && safeVal('lastName'));
    const hasAddr = Boolean(safeVal('currentAddress'));
    const incRaw = safeVal('monthlyIncome').replace(/[^0-9.]/g, '');
    const ssnReady = Boolean(data.has_ssn || safeVal('ssn').replace(/\D/g, '').length >= 4 || safeVal('governmentIdNumber'));

    return [
      {
        kind: hasName ? 'ok' : 'warn',
        title: lang === 'es' ? 'Datos Personales' : 'Personal Info',
        sub: hasName ? (lang === 'es' ? 'Listo' : 'Completed') : (lang === 'es' ? 'Revise Paso 1' : 'Check Step 1'),
      },
      {
        kind: hasAddr ? 'ok' : 'warn',
        title: lang === 'es' ? 'Dirección Actual' : 'Current Address',
        sub: hasAddr ? (lang === 'es' ? 'Listo' : 'Completed') : (lang === 'es' ? 'Revise Paso 2' : 'Check Step 2'),
      },
      {
        kind: incRaw ? 'ok' : 'info',
        title: lang === 'es' ? 'Ingresos' : 'Income',
        sub: incRaw ? `$${Number(incRaw).toLocaleString('en-US')}/mo` : (lang === 'es' ? 'Verifique si aplica' : 'Verify if applicable'),
      },
      {
        kind: ssnReady ? 'ok' : 'warn',
        title: lang === 'es' ? 'Identidad' : 'Identity / SSN',
        sub: ssnReady
          ? (data.has_ssn ? (lang === 'es' ? 'En archivo (protegido)' : 'On file (encrypted)') : (lang === 'es' ? 'Listo' : 'Completed'))
          : (lang === 'es' ? 'Revise verificación' : 'Check verification step'),
      },
      {
        kind: docCount > 0 ? 'ok' : 'info',
        title: lang === 'es' ? 'Documentos' : 'Documents',
        sub: docCount > 0
          ? (lang === 'es' ? `${docCount} archivo(s) subido(s)` : `${docCount} file(s) uploaded`)
          : (lang === 'es' ? 'Opcional — acelera revisión' : 'Optional — speeds up review'),
      },
      {
        kind: isPayer ? (payMethod ? 'ok' : 'warn') : 'ok',
        title: lang === 'es' ? 'Tarifa de Solicitud' : 'Application Fee',
        sub: isPayer
          ? (payMethod ? `$50 · ${payMethod}` : (lang === 'es' ? 'Elija método de pago' : 'Select payment method'))
          : (lang === 'es' ? `$0 — cubierto por ${payerName}` : `$0 — covered by ${payerName}`),
      },
    ];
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

    const setYesNoRadio = (name, raw) => {
      const b = parseBoolRadio(raw);
      if (b === undefined) return;
      const targetVal = b ? 'Yes' : 'No';
      const r = document.querySelector(`input[name="${name}"][value="${targetVal}"]`);
      if (r) r.checked = true;
    };
    setYesNoRadio('Ever Evicted', p.ever_evicted);
    setYesNoRadio('Has Bankruptcy', p.has_bankruptcy);
    setVal('bankruptcyExplain', p.bankruptcy_explanation || '');
    setYesNoRadio('Has Criminal History', p.has_criminal_history);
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
    const everEvicted = parseBoolRadio(document.querySelector('input[name="Ever Evicted"]:checked')?.value);
    const hasBankruptcy = parseBoolRadio(document.querySelector('input[name="Has Bankruptcy"]:checked')?.value);
    const hasCriminal = parseBoolRadio(document.querySelector('input[name="Has Criminal History"]:checked')?.value);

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
      ...(everEvicted !== undefined ? { ever_evicted: everEvicted } : {}),
      ...(hasBankruptcy !== undefined ? { has_bankruptcy: hasBankruptcy } : {}),
      bankruptcy_explanation: safeVal('bankruptcyExplain'),
      ...(hasCriminal !== undefined ? { has_criminal_history: hasCriminal } : {}),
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
    const primaryName = data.primary_name || (lang === 'es' ? 'el solicitante principal' : 'the primary applicant');
    const isPayer = isMemberFeePayer(data);
    const payerName = data.fee_payer_name || primaryName;

    if (titleEl) {
      titleEl.textContent = data._isSyncMode
        ? (lang === 'es' ? '¡Su Sección Está Guardada!' : 'Your Section Is Saved!')
        : (lang === 'es' ? '¡Sección Completada!' : 'Section Completed!');
    }
    if (subEl) {
      subEl.textContent = data._isSyncMode
        ? (lang === 'es'
            ? `Ahora avise a ${primaryName} que terminó para que pueda enviar la solicitud completa.`
            : `Let ${primaryName} know you're done so they can submit the full household application.`)
        : (lang === 'es'
            ? `Gracias por completar su verificación para ${data.property_address || 'Choice Properties'}.`
            : `Thank you for completing your verification for ${data.property_address || 'Choice Properties'}.`);
    }

    // Tailor the Next Steps box for covered members ($0 due) and pre-submit sync_token mode
    const nextStepRows = successEl.querySelectorAll('.next-steps-box .step-row');
    const memberDue = getMemberAmountDue(data, postJson);
    const creditApplied = Boolean(data?.credit_applied || postJson?.credit_applied);
    if (nextStepRows[0]) {
      const st = nextStepRows[0].querySelector('strong');
      const sp = nextStepRows[0].querySelector('p');
      if (data._isSyncMode) {
        if (st) st.textContent = lang === 'es' ? `Avise a ${primaryName}` : `Let ${primaryName} Know You’re Done`;
        if (sp) sp.textContent = lang === 'es'
          ? 'Su información y documentos ya están vinculados de forma segura a su solicitud. Cuando el solicitante principal envíe, todo entrará junto.'
          : 'Your details and documents are now securely attached to their application. Once the primary applicant submits, everything goes in together.';
      } else if (creditApplied) {
        if (st) st.textContent = lang === 'es' ? 'Tarifa Cubierta ($0.00)' : 'Application Fee Covered ($0.00)';
        if (sp) sp.textContent = lang === 'es'
          ? 'Un crédito de solicitud cubre a todo el hogar. No se requiere ningún pago.'
          : 'An application credit covers the entire household. No payment is needed.';
      } else if (!isPayer || memberDue <= 0) {
        if (st) st.textContent = lang === 'es' ? 'No Se Requiere Pago de Su Parte' : 'No Payment Needed From You';
        if (sp) sp.textContent = lang === 'es'
          ? `Su tarifa de evaluación está siendo coordinada por ${payerName}. No necesita realizar ningún pago aquí.`
          : `Your screening fee is being coordinated by ${payerName}. You do not need to submit payment here.`;
      } else {
        if (st) st.textContent = lang === 'es'
          ? `Complete su pago de $${memberDue.toFixed(2)}`
          : `Complete Your $${memberDue.toFixed(2)} Screening Fee`;
        if (sp) sp.textContent = lang === 'es'
          ? 'Use uno de los botones de abajo para enviar un mensaje listo con su monto exacto y método preferido.'
          : 'Use one of the buttons below to send a ready-made message with your exact amount and preferred payment method.';
      }
    }

    // Add 1-tap "Pay Now via Text / WhatsApp" box for split or designated member_covered payers (post-submit only)
    const existingPayCta = el('memberPayActionBox');
    if (existingPayCta) existingPayCta.remove();
    if (!data._isSyncMode && isPayer && memberDue > 0 && !creditApplied) {
      const nextBox = successEl.querySelector('.next-steps-box');
      if (nextBox) {
        const payPref = safeVal('primaryPaymentMethod') || data.payment_preferences?.primary_payment_method || '';
        const payLines = [
          lang === 'es' ? 'Hola Choice Properties — Pago de Tarifa de Solicitud' : 'Hi Choice Properties — Application Fee Payment',
          (lang === 'es' ? 'Solicitud ID: ' : 'Application ID: ') + (postJson?.app_id || data.app_id || ''),
          data.property_address ? ((lang === 'es' ? 'Propiedad: ' : 'Property: ') + data.property_address) : '',
          (lang === 'es' ? 'Pagador: ' : 'Payer: ') + (data.applicant_name || [safeVal('firstName'), safeVal('lastName')].filter(Boolean).join(' ') || 'Co-Applicant'),
          payPref ? ((lang === 'es' ? 'Método Preferido: ' : 'Preferred Payment: ') + payPref) : '',
          (lang === 'es' ? 'Monto a Pagar: ' : 'Amount Due: ') + '$' + memberDue.toFixed(2),
        ].filter(Boolean).join('\n');
        const payBox = document.createElement('div');
        payBox.id = 'memberPayActionBox';
        payBox.className = 'cp-notify-primary-box';
        const pStrong = document.createElement('strong');
        pStrong.textContent = lang === 'es'
          ? `Enviar Pago — $${memberDue.toFixed(2)}`
          : `Coordinate Payment — $${memberDue.toFixed(2)}`;
        const pPre = document.createElement('p');
        pPre.style.whiteSpace = 'pre-line';
        pPre.textContent = payLines;
        const pBtns = document.createElement('div');
        pBtns.className = 'cp-notify-actions';
        const pSms = document.createElement('a');
        pSms.className = 'cp-notify-btn';
        pSms.href = `sms:${OFFICIAL_PHONE_E164}?&body=${encodeURIComponent(payLines)}`;
        pSms.innerHTML = `<i class="fas fa-comment-sms"></i> ${escapeHtml(lang === 'es' ? 'Pagar por Texto' : 'Text to Pay')}`;
        const pWa = document.createElement('a');
        pWa.className = 'cp-notify-btn is-secondary';
        pWa.target = '_blank';
        pWa.rel = 'noopener';
        pWa.href = `https://wa.me/${OFFICIAL_WA_NUMBER}?text=${encodeURIComponent(payLines)}`;
        pWa.innerHTML = `<i class="fab fa-whatsapp"></i> WhatsApp`;
        const pCopy = document.createElement('button');
        pCopy.type = 'button';
        pCopy.className = 'cp-notify-btn is-secondary';
        pCopy.innerHTML = `<i class="fas fa-copy"></i> ${escapeHtml(lang === 'es' ? 'Copiar' : 'Copy Message')}`;
        pCopy.addEventListener('click', () => {
          if (navigator.clipboard && navigator.clipboard.writeText) {
            navigator.clipboard.writeText(payLines).then(() => {
              pCopy.innerHTML = `<i class="fas fa-check"></i> ${escapeHtml(lang === 'es' ? '¡Copiado!' : 'Copied!')}`;
            }).catch(() => {});
          }
        });
        pBtns.append(pSms, pWa, pCopy);
        payBox.append(pStrong, pPre, pBtns);
        nextBox.after(payBox);
      }
    }

    // Add 1-tap "Text / Copy Message for Primary Applicant" box in pre-submit sync mode
    const existingNotify = el('memberNotifyPrimaryBox');
    if (existingNotify) existingNotify.remove();
    if (data._isSyncMode && !isHandoff) {
      const nextBox = successEl.querySelector('.next-steps-box');
      if (nextBox) {
        const msg = lang === 'es'
          ? `¡Hola ${primaryName}! Ya completé mi sección de la solicitud de alquiler para ${data.property_address || 'la propiedad'}. ¡Ya puedes enviarla!`
          : `Hi ${primaryName}, I just finished my section of the rental application for ${data.property_address || 'our property'}. You're all set to submit!`;
        const box = document.createElement('div');
        box.id = 'memberNotifyPrimaryBox';
        box.className = 'cp-notify-primary-box';
        const strong = document.createElement('strong');
        strong.textContent = lang === 'es' ? `¿Quiere avisar a ${primaryName}?` : `Ready to let ${primaryName} know?`;
        const p = document.createElement('p');
        p.textContent = msg;
        const btns = document.createElement('div');
        btns.className = 'cp-notify-actions';
        const smsLink = document.createElement('a');
        smsLink.className = 'cp-notify-btn';
        smsLink.href = `sms:?&body=${encodeURIComponent(msg)}`;
        smsLink.innerHTML = `<i class="fas fa-comment-sms"></i> ${escapeHtml(lang === 'es' ? 'Enviar Mensaje' : 'Text ' + primaryName)}`;
        const copyMsgBtn = document.createElement('button');
        copyMsgBtn.type = 'button';
        copyMsgBtn.className = 'cp-notify-btn is-secondary';
        copyMsgBtn.innerHTML = `<i class="fas fa-copy"></i> ${escapeHtml(lang === 'es' ? 'Copiar Mensaje' : 'Copy Message')}`;
        copyMsgBtn.addEventListener('click', () => {
          if (navigator.clipboard && navigator.clipboard.writeText) {
            navigator.clipboard.writeText(msg).then(() => {
              copyMsgBtn.innerHTML = `<i class="fas fa-check"></i> ${escapeHtml(lang === 'es' ? '¡Copiado!' : 'Copied!')}`;
            }).catch(() => {});
          }
        });
        btns.append(smsLink, copyMsgBtn);
        box.append(strong, p, btns);
        nextBox.after(box);
      }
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
        retBtn.innerHTML = '<i class="fas fa-hand-point-left"></i> ' + escapeHtml(lang === 'es' ? `Devolver a ${primaryName}` : `Hand Device Back to ${primaryName}`);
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
    const hs = new URLSearchParams((window.location.hash || '').replace(/^#/, ''));
    const syncToken = (qs.get('sync_token') || hs.get('sync_token') || '').trim();
    const consentToken = (hs.get('token') || qs.get('token') || '').trim();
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
    data._isSyncMode = isSyncMode;
    app.state.language = lang;
    app._hasSsnOnFile = Boolean(data.has_ssn);
    app._ssnLast4 = data.ssn_last4 || null;
    app._memberServerDocs = (data.documents || []).map(mapServerDocToSlot);
    app._memberUploadingSlots = {};

    const isMethodA = String(data.submission_method || '').toLowerCase() === 'primary_completed';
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

    if (typeof app._applyLanguage === 'function') {
      app._applyLanguage(lang);
    }
    renderBanners(data, lang);
    renderSsnOnFileBadge(data, lang);
    renderMemberPaymentSection(data, lang);
    app._memberChecklistItems = (curLang) => buildMemberChecklistItems(app, data, curLang);
    applyMemberCopyPolish(app, data, lang);
    if (typeof app._renderWhatYouNeedCard === 'function') app._renderWhatYouNeedCard();
    if (typeof app._updateStepIntros === 'function') app._updateStepIntros();
    if (typeof app.updateProgressBar === 'function') app.updateProgressBar();

    // Hide Back button on Method A (single review + consent step)
    if (isMethodA) {
      const sec6Prev = document.querySelector('#section6 .btn-prev');
      if (sec6Prev) sec6Prev.style.display = 'none';
      app._memberSummaryOverride = (summaryContainer) => {
        renderMethodASummary(summaryContainer, data, app.state.language || 'en');
        if (typeof app._renderPreSubmitChecklist === 'function') app._renderPreSubmitChecklist();
      };
    }

    // Sync EN/ES changes inside the shared engine
    app._onMemberLangChange = (nextLang) => {
      renderBanners(data, nextLang);
      renderSsnOnFileBadge(data, nextLang);
      renderMemberPaymentSection(data, nextLang);
      applyMemberCopyPolish(app, data, nextLang);
      if (typeof app._renderWhatYouNeedCard === 'function') app._renderWhatYouNeedCard();
      if (typeof app._updateStepIntros === 'function') app._updateStepIntros();
      if (typeof app.updateProgressBar === 'function') app.updateProgressBar();
      if (typeof app._renderPreSubmitChecklist === 'function') app._renderPreSubmitChecklist();
    };

    // Keep #mb-pay-primary & Step 6 due pill synced on every change
    const primarySel = el('primaryPaymentMethod');
    if (primarySel) {
      primarySel.addEventListener('change', () => {
        const m = el('mb-pay-primary');
        if (m) m.value = primarySel.value || '';
        applyMemberCopyPolish(app, data, app.state.language || 'en');
        if (typeof app._renderPreSubmitChecklist === 'function') app._renderPreSubmitChecklist();
      });
    }

    // Autosave non-sensitive draft to sessionStorage ONLY (never localStorage, never SSN)
    const formEl = el('rentalApplication');
    if (formEl) {
      const saveDebounced = app.debounce(() => saveMemberDraft(draftKey), 400);
      formEl.addEventListener('input', saveDebounced);
      formEl.addEventListener('change', saveDebounced);
    }

    // Immediate signed-URL document uploads with inline spinner + single-slot replace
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
        app._memberUploadingSlots[slot.key] = origFile.name;
        if (typeof app._rerenderUploadedFiles === 'function') app._rerenderUploadedFiles();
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
          if (!slot.multi) {
            app._memberServerDocs = app._memberServerDocs.filter((d) => d._slotKey !== slot.key);
          }
          app._memberServerDocs.push({
            id: reqJson.document_id,
            file_name: compressed.name,
            doc_type: slot.docType,
            doc_side: slot.docSide || null,
            _slotKey: slot.key,
            isImage: /^image\//i.test(compressed.type || ''),
          });
        } catch (err) {
          showUploadErr(err.message || 'Upload failed. Please try again.');
        } finally {
          delete app._memberUploadingSlots[slot.key];
          if (typeof app._rerenderUploadedFiles === 'function') app._rerenderUploadedFiles();
          if (typeof app._renderPreSubmitChecklist === 'function') app._renderPreSubmitChecklist();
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
