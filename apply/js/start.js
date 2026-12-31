(function () {
  'use strict';

  var STR = {
    en: {
      langLabel: 'Español',
      heroEyebrow: 'Application Guide',
      heroTitle: 'What to Expect Before You Apply',
      heroSubtitle: 'Review the steps and helpful details to have ready before starting your rental application. Your progress saves automatically as you move through each section.',
      propCardHeading: 'Applying For',
      fallbackPropTitle: 'Choice Properties Rental Application',
      browseListings: 'Browse Listings',
      backToProperty: 'Back to Property Listing',
      trackApp: 'Already Applied? Track Status',
      noPropTitle: 'No specific property selected yet',
      noPropDesc: 'We recommend choosing a listing first so your rent, application fee, and property address carry over automatically — or you can enter the property address directly on Step 1.',
      roadmapTitle: 'How the Application Process Works',
      step1Title: 'Complete Your Application',
      step1Body: 'Estimated time: 15–20 minutes across 6 organized sections. Your answers save automatically in your browser while you complete the form.',
      step2Title: 'Add Household & Preferences',
      step2Body: 'Include any additional adults on the lease and select your preferred contact and payment options.',
      step3Title: 'Submit & Track Progress',
      step3Body: 'Review and submit your application to receive your reference ID, immediate next step, and Resident Portal access.',
      feesTitle: 'Fee & Household Rules',
      prepTitle: 'What Helpful Details to Have Ready',
      privacyHeading: 'How Your Information Is Protected',
      privacyBody: 'All data is transmitted over HTTPS. We collect only the last 4 digits of your Social Security Number (never full 9-digit SSNs) or an accepted alternative government ID, and uploaded documents are stored in private access-controlled buckets (never cached as unencrypted browser drafts). We also record step-by-step progress metrics to improve the form (never SSNs, IDs, or uploaded files). Read our <a href="/privacy.html" target="_blank" rel="noopener">Privacy Policy</a> and <a href="/rental-application-policy.html" target="_blank" rel="noopener">Rental Application Policy</a>.',
      continueBtnLabel: 'I Understand — Continue to Application',
      ctaNote: 'Average completion time: 15–20 minutes · Drafts auto-save in your browser',
      feeItem1: '<strong>Standard Fee:</strong> $50 per adult applicant, co-applicant, guarantor, or co-signer (subject to state limits).',
      feeItem2: '<strong>Flexible Household Entry:</strong> Enter household members\' details yourself or send them a private link by text after submitting.',
      feeItem3: '<strong>Flexible Payment Options:</strong> Choose your preferred option(s) in Step 5 from Cash App, Venmo, PayPal, Apple Pay, Chime, or Debit / Credit Card.',
      feeItem4: '<strong>30-Day Credit Protection:</strong> If an application is not approved after payment (or withdrawn before review begins), you receive <strong>2 reusable application credits</strong> valid for 30 days (max 2 active) toward another Choice Properties home (<a href="/application-credit-policy.html" target="_blank" rel="noopener">Credit Policy</a>).',
      feeItem5: '<strong>After Approval (Holding Deposit):</strong> When offered, you can reserve an approved home for the hold period stated in your written offer with a holding deposit — 100% credited toward your move-in total and 100% refundable anytime before lease signing (<a href="/holding-deposit-policy.html" target="_blank" rel="noopener">Holding Deposit Policy</a>).',
      prepItem1: '<strong>Identity Verification:</strong> Last 4 digits of SSN, or Alternative Government ID / ITIN / Passport option.',
      prepItem2: '<strong>Residency History:</strong> Current residential address and landlord or housing contact details (if applicable).',
      prepItem3: '<strong>Income &amp; Contacts:</strong> Employer address, start date, supervisor contact, gross monthly income, two references, and an emergency contact.',
      prepItem4: '<strong>Non-Blocking Uploads:</strong> Photos or PDFs of your ID (front/back) and income proof can be attached on Step 6 or uploaded later in your portal — skipping uploads never blocks submission.',
      footerQuestionsLabel: 'Questions?',
      footerTextLink: 'Text Us Now',
      footerContactLink: 'Contact Us'
    },
    es: {
      langLabel: 'English',
      heroEyebrow: 'Guía de Solicitud',
      heroTitle: 'Qué Esperar Antes de Solicitar',
      heroSubtitle: 'Revise los pasos y datos útiles antes de comenzar su solicitud de alquiler. Su progreso se guarda automáticamente en cada sección.',
      propCardHeading: 'Propiedad Seleccionada',
      fallbackPropTitle: 'Solicitud de Alquiler — Choice Properties',
      browseListings: 'Ver Propiedades',
      backToProperty: 'Volver a la Propiedad',
      trackApp: '¿Ya Solicitó? Ver Estado',
      noPropTitle: 'Aún no hay una propiedad seleccionada',
      noPropDesc: 'Recomendamos elegir una propiedad primero para que la renta, la tarifa de solicitud y la dirección se completen automáticamente — o puede ingresar la dirección en el Paso 1.',
      roadmapTitle: 'Cómo Funciona el Proceso de Solicitud',
      step1Title: 'Complete Su Solicitud',
      step1Body: 'Tiempo estimado: 15–20 minutos en 6 secciones organizadas. Sus respuestas se guardan automáticamente en su navegador.',
      step2Title: 'Agregue Hogar y Preferencias',
      step2Body: 'Incluya a otros adultos en el contrato y elija sus preferencias de contacto y pago.',
      step3Title: 'Envíe y Siga Su Progreso',
      step3Body: 'Revise y envíe su solicitud para obtener su número de referencia, el siguiente paso inmediato y acceso al Portal del Residente.',
      feesTitle: 'Reglas de Tarifas y Hogar',
      prepTitle: 'Detalles Útiles para Tener a Mano',
      privacyHeading: 'Cómo Protegemos Su Información',
      privacyBody: 'Todos los datos se transmiten por HTTPS. Solo solicitamos los últimos 4 dígitos de su Número de Seguro Social (nunca el SSN completo de 9 dígitos) o una identificación oficial alternativa, y sus documentos se guardan en carpetas privadas con control de acceso (nunca como archivos sin cifrar en borradores locales). También registramos métricas de progreso paso a paso para mejorar el formulario (nunca SSN, identificaciones ni archivos). Consulte nuestra <a href="/privacy.html" target="_blank" rel="noopener">Política de Privacidad</a> y nuestra <a href="/rental-application-policy.html" target="_blank" rel="noopener">Política de Solicitud de Alquiler</a>.',
      continueBtnLabel: 'Entendido — Continuar a la Solicitud',
      ctaNote: 'Tiempo promedio: 15–20 minutos · El borrador se guarda automáticamente',
      feeItem1: '<strong>Tarifa Estándar:</strong> $50 por cada solicitante adulto, co-solicitante, garante o co-firmante (sujeto a límites estatales).',
      feeItem2: '<strong>Registro Flexible del Hogar:</strong> Ingrese los datos usted mismo o envíe un enlace privado por texto después de enviar.',
      feeItem3: '<strong>Opciones de Pago Flexibles:</strong> Elija sus opciones preferidas en el Paso 5 entre Cash App, Venmo, PayPal, Apple Pay, Chime o Tarjeta de Débito / Crédito.',
      feeItem4: '<strong>Protección de Crédito por 30 Días:</strong> Si la solicitud no es aprobada tras el pago (o se retira antes de iniciar la revisión), recibe <strong>2 créditos reutilizables de solicitud</strong> vigentes durante 30 días (máx. 2 activos) para otra vivienda de Choice Properties (<a href="/application-credit-policy.html" target="_blank" rel="noopener">Política de Crédito</a>).',
      feeItem5: '<strong>Después de la Aprobación (Depósito de Reserva):</strong> Si se extiende una oferta, puede reservar una vivienda aprobada por el plazo indicado por escrito con un depósito de reserva — 100% acreditado al total de mudanza y 100% reembolsable en cualquier momento antes de firmar el contrato (<a href="/holding-deposit-policy.html" target="_blank" rel="noopener">Política de Depósito de Reserva</a>).',
      prepItem1: '<strong>Verificación de Identidad:</strong> Últimos 4 dígitos del SSN, o identificación oficial alternativa / ITIN / Pasaporte.',
      prepItem2: '<strong>Historial de Residencia:</strong> Dirección residencial actual y datos de contacto del arrendador o vivienda (si aplica).',
      prepItem3: '<strong>Ingresos y Contactos:</strong> Dirección del empleador, fecha de inicio, contacto del supervisor, ingreso bruto mensual, dos referencias y un contacto de emergencia.',
      prepItem4: '<strong>Carga de Documentos Opcional:</strong> Puede adjuntar fotos o PDFs de su identificación y comprobantes de ingresos en el Paso 6 o subirlos después en su portal.',
      footerQuestionsLabel: '¿Preguntas?',
      footerTextLink: 'Envíenos un Texto',
      footerContactLink: 'Contáctenos'
    }
  };

  function readContext() {
    var params = new URLSearchParams(window.location.search);
    var stored = null;
    try {
      var raw = sessionStorage.getItem('cp_property_context');
      if (raw) stored = JSON.parse(raw);
    } catch (_) {}

    var id = params.get('id') || params.get('property') || (stored && stored.id) || '';
    var title = params.get('pn') || params.get('addr') || (stored && (stored.title || stored.address)) || '';
    var city = params.get('city') || (stored && stored.city) || '';
    var state = params.get('state') || (stored && stored.state) || '';
    var zip = params.get('zip') || (stored && stored.zip) || '';
    var rent = params.get('rent') || (stored && stored.monthly_rent) || '';
    var feeDisplay = (stored && stored.application_fee_display) ? String(stored.application_fee_display).toLowerCase() : 'structured_only';
    var fee = params.get('fee') || (feeDisplay === 'waived' ? '0' : (stored && stored.application_fee != null ? String(stored.application_fee) : '50'));
    var beds = params.get('beds') || (stored && stored.bedrooms) || '';
    var baths = params.get('baths') || (stored && stored.bathrooms) || '';
    var source = params.get('source') || '';
    var rawShareToken = new URLSearchParams(window.location.hash.slice(1)).get('share')
      || params.get('share')
      || (stored && stored.share_token)
      || '';
    var shareToken = (rawShareToken
      || (function () { try { return sessionStorage.getItem('cp_active_share_token') || sessionStorage.getItem('cp_last_share_token') || ''; } catch (_) { return ''; } })()
    ).trim();

    if (shareToken) {
      try { sessionStorage.setItem('cp_active_share_token', shareToken); } catch (_) {}
    }

    if (!source && id) {
      source = '/property.html?id=' + encodeURIComponent(id) + (shareToken ? '#share=' + encodeURIComponent(shareToken) : '');
    } else if (source && shareToken && source.indexOf('#share=') === -1 && source.indexOf('property') !== -1) {
      source += '#share=' + encodeURIComponent(shareToken);
    }

    var hasStoredDep = stored && stored.security_deposit !== null && stored.security_deposit !== undefined && stored.security_deposit !== '';
    var deposit = params.get('deposit') !== null ? params.get('deposit') : (hasStoredDep ? String(stored.security_deposit) : '');
    var adminFee = params.get('admin_fee') || (stored && stored.admin_fee) || '';
    var cleaningFee = (stored && stored.cleaning_fee) || '';
    var keyDeposit = (stored && stored.key_deposit) || '';
    var lastMonth = params.get('last_months_rent') || (stored && stored.last_months_rent) || '';
    var minIncomeMult = (stored && stored.minimum_income_multiplier) || '';

    return {
      params: params,
      id: id,
      title: title,
      cityStateZip: [city, state].filter(Boolean).join(', ') + (zip ? ' ' + zip : ''),
      rent: rent,
      deposit: deposit,
      adminFee: adminFee,
      cleaningFee: cleaningFee,
      keyDeposit: keyDeposit,
      lastMonth: lastMonth,
      minIncomeMult: minIncomeMult,
      fee: fee,
      beds: beds,
      baths: baths,
      source: source,
      shareToken: shareToken
    };
  }

  function buildTargetUrl(ctx, lang) {
    var nextParams = new URLSearchParams(ctx.params.toString());
    nextParams.set('ack', '1');
    if (lang === 'es') {
      nextParams.set('lang', 'es');
    } else if (!ctx.params.has('lang')) {
      nextParams.delete('lang');
    }
    var hash = window.location.hash || '';
    return '/apply/index.html?' + nextParams.toString() + hash;
  }

  function setText(id, val) {
    var el = document.getElementById(id);
    if (el && val != null) el.textContent = val;
  }

  function applyLanguage(lang, ctx) {
    var s = STR[lang] || STR.en;
    document.documentElement.lang = lang;
    setText('startLangLabel', s.langLabel);
    setText('heroEyebrow', s.heroEyebrow);
    setText('heroTitle', s.heroTitle);
    setText('heroSubtitle', s.heroSubtitle);
    setText('propCardHeading', s.propCardHeading);
    setText('trackAppLabel', s.trackApp);
    setText('noPropTitle', s.noPropTitle);
    setText('noPropDesc', s.noPropDesc);
    setText('roadmapTitle', s.roadmapTitle);
    setText('step1Title', s.step1Title);
    setText('step1Body', s.step1Body);
    setText('step2Title', s.step2Title);
    setText('step2Body', s.step2Body);
    setText('step3Title', s.step3Title);
    setText('step3Body', s.step3Body);
    setText('feesTitle', s.feesTitle);
    setText('prepTitle', s.prepTitle);
    setText('privacyHeading', s.privacyHeading);
    var pBody = document.getElementById('privacyBody');
    if (pBody) pBody.innerHTML = s.privacyBody;
    setText('continueBtnLabel', s.continueBtnLabel);
    ['feeItem1', 'feeItem2', 'feeItem3', 'feeItem4', 'feeItem5', 'prepItem1', 'prepItem2', 'prepItem3', 'prepItem4'].forEach(function (id) {
      var el = document.getElementById(id);
      if (el && s[id]) el.innerHTML = s[id];
    });
    setText('footerQuestionsLabel', s.footerQuestionsLabel);
    setText('footerTextLink', s.footerTextLink);
    setText('footerContactLink', s.footerContactLink);
    var ctaNoteSpan = document.querySelector('#ctaNote span');
    if (ctaNoteSpan) ctaNoteSpan.textContent = s.ctaNote;

    if (!ctx.title) setText('propTitle', s.fallbackPropTitle);
    var backLabel = document.getElementById('backToListingLabel');
    if (backLabel) {
      backLabel.textContent = ctx.source ? s.backToProperty : s.browseListings;
    }
    var secondaryBtn = document.getElementById('secondaryBrowseBtn');
    if (secondaryBtn) {
      secondaryBtn.style.display = '';
      secondaryBtn.textContent = ctx.source ? s.backToProperty : s.browseListings;
      secondaryBtn.href = ctx.source || '/listings.html';
    }
    var continueBtn = document.getElementById('continueApplyBtn');
    if (continueBtn) {
      continueBtn.href = buildTargetUrl(ctx, lang);
    }
  }

  async function hydrateContextFromPropertyId(ctx) {
    if (!ctx.id || (ctx.title && ctx.rent)) return ctx;
    var cfg = window.CP_CONFIG || window.CONFIG;
    if (!cfg || !cfg.SUPABASE_URL || !cfg.SUPABASE_ANON_KEY) return ctx;
    try {
      var propData = null;
      if (ctx.shareToken) {
        var shareRes = await fetch(cfg.SUPABASE_URL + '/functions/v1/property-share', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json', apikey: cfg.SUPABASE_ANON_KEY, Authorization: 'Bearer ' + cfg.SUPABASE_ANON_KEY },
          body: JSON.stringify({ action: 'resolve_property', property_id: ctx.id, token: ctx.shareToken })
        });
        if (shareRes.ok) {
          var sj = await shareRes.json().catch(function () { return null; });
          if (sj && sj.property) propData = sj.property;
        }
      }
      if (!propData) {
        var restRes = await fetch(
          cfg.SUPABASE_URL + '/rest/v1/properties?id=eq.' + encodeURIComponent(ctx.id) +
          '&status=eq.active&select=id,title,address,city,state,zip,monthly_rent,security_deposit,application_fee,application_fee_display,bedrooms,bathrooms,admin_fee,cleaning_fee,key_deposit,last_months_rent,minimum_income_multiplier,status&limit=1',
          { headers: { apikey: cfg.SUPABASE_ANON_KEY, Authorization: 'Bearer ' + cfg.SUPABASE_ANON_KEY } }
        );
        if (restRes.ok) {
          var rows = await restRes.json().catch(function () { return []; });
          if (Array.isArray(rows) && rows[0]) propData = rows[0];
        }
      }
      if (!propData) {
        var privRes = await fetch(cfg.SUPABASE_URL + '/functions/v1/property-share', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json', apikey: cfg.SUPABASE_ANON_KEY, Authorization: 'Bearer ' + cfg.SUPABASE_ANON_KEY },
          body: JSON.stringify({ action: 'resolve_property', property_id: ctx.id, token: ctx.shareToken || '' })
        });
        if (privRes.ok) {
          var pj = await privRes.json().catch(function () { return null; });
          if (pj && pj.property) propData = pj.property;
        }
      }
      if (propData) {
        ctx.title = ctx.title || propData.title || propData.address || '';
        ctx.cityStateZip = ctx.cityStateZip.trim() ? ctx.cityStateZip : ([propData.city, propData.state].filter(Boolean).join(', ') + (propData.zip ? ' ' + propData.zip : ''));
        ctx.rent = ctx.rent || (propData.monthly_rent != null ? String(propData.monthly_rent) : '');
        ctx.deposit = ctx.deposit || (propData.security_deposit != null ? String(propData.security_deposit) : '');
        ctx.beds = ctx.beds || (propData.bedrooms != null ? String(propData.bedrooms) : '');
        ctx.baths = ctx.baths || (propData.bathrooms != null ? String(propData.bathrooms) : '');
        ctx.adminFee = ctx.adminFee || (propData.admin_fee != null ? String(propData.admin_fee) : '');
        ctx.cleaningFee = ctx.cleaningFee || (propData.cleaning_fee != null ? String(propData.cleaning_fee) : '');
        ctx.keyDeposit = ctx.keyDeposit || (propData.key_deposit != null ? String(propData.key_deposit) : '');
        ctx.lastMonth = ctx.lastMonth || (propData.last_months_rent != null ? String(propData.last_months_rent) : '');
        ctx.minIncomeMult = ctx.minIncomeMult || (propData.minimum_income_multiplier != null ? String(propData.minimum_income_multiplier) : '');
        if (!ctx.params.get('pn') && ctx.title) ctx.params.set('pn', ctx.title);
        if (!ctx.params.get('addr') && propData.address) ctx.params.set('addr', propData.address);
        if (!ctx.params.get('city') && propData.city) ctx.params.set('city', propData.city);
        if (!ctx.params.get('state') && propData.state) ctx.params.set('state', propData.state);
        if (!ctx.params.get('zip') && propData.zip) ctx.params.set('zip', propData.zip);
        if (!ctx.params.get('rent') && ctx.rent) ctx.params.set('rent', ctx.rent);
        if (!ctx.params.get('deposit') && ctx.deposit) ctx.params.set('deposit', ctx.deposit);
        if (!ctx.params.get('beds') && ctx.beds) ctx.params.set('beds', ctx.beds);
        if (!ctx.params.get('baths') && ctx.baths) ctx.params.set('baths', ctx.baths);
        try {
          sessionStorage.setItem('cp_property_context', JSON.stringify(Object.assign({}, propData, { share_token: ctx.shareToken || null })));
        } catch (_) {}
      }
    } catch (_) {}
    return ctx;
  }

  document.addEventListener('DOMContentLoaded', async function () {
    var ctx = await hydrateContextFromPropertyId(readContext());
    var initialLang = (ctx.params.get('lang') || '').toLowerCase().startsWith('es') ? 'es' : 'en';

    var propTitleEl = document.getElementById('propTitle');
    if (propTitleEl && ctx.title) {
      propTitleEl.textContent = ctx.title;
    }

    function renderMetaChips(lang) {
      var metaEl = document.getElementById('propMeta');
      if (!metaEl) return;
      var isEs = lang === 'es';
      var chips = [];
      if (ctx.cityStateZip.trim()) chips.push(ctx.cityStateZip.trim());
      if (ctx.rent) chips.push('$' + Number(String(ctx.rent).replace(/[^0-9.]/g, '') || 0).toLocaleString() + (isEs ? '/mes' : '/mo'));
      if (ctx.beds || ctx.baths) {
        var bedLabel = isEs ? ' Hab.' : ' Bed';
        var bathLabel = isEs ? (Number(ctx.baths) === 1 ? ' Baño' : ' Baños') : ' Bath';
        var spec = [ctx.beds ? ctx.beds + bedLabel : '', ctx.baths ? ctx.baths + bathLabel : ''].filter(Boolean).join(' · ');
        if (spec) chips.push(spec);
      }
      var feeNum = Number(ctx.fee);
      var feeAmt = Number.isFinite(feeNum) && feeNum >= 0 ? feeNum : 50;
      chips.push('$' + feeAmt + (isEs ? ' / adulto' : ' / adult fee'));
      var rentNum = Number(String(ctx.rent || '').replace(/[^0-9.]/g, '')) || 0;
      var depRaw = String(ctx.deposit !== undefined && ctx.deposit !== null ? ctx.deposit : '').replace(/[^0-9.]/g, '');
      var depNum = depRaw !== '' && Number.isFinite(Number(depRaw)) ? Number(depRaw) : rentNum;
      if (rentNum > 0) {
        var estTotal = rentNum + depNum + (Number(ctx.adminFee) || 0) + (Number(ctx.cleaningFee) || 0) + (Number(ctx.keyDeposit) || 0) + (Number(ctx.lastMonth) || 0);
        chips.push((isEs ? 'Mudanza est. ~$' : 'Est. move-in ~$') + estTotal.toLocaleString());
        var mult = Number(ctx.minIncomeMult);
        if (Number.isFinite(mult) && mult > 0) {
          chips.push((isEs ? 'Ingreso mín. ' : 'Income guide: ') + mult + '× ($' + Math.round(rentNum * mult).toLocaleString() + (isEs ? '/mes)' : '/mo)'));
        }
      }
      metaEl.innerHTML = chips.map(function (c) {
        var span = document.createElement('span');
        span.className = 'meta-chip';
        span.textContent = c;
        return span.outerHTML;
      }).join('');
    }
    renderMetaChips(initialLang);

    var backLink = document.getElementById('backToListingLink');
    if (backLink && ctx.source) {
      backLink.href = ctx.source;
    }

    var noPropAlert = document.getElementById('noPropAlert');
    if (noPropAlert && !ctx.id && !ctx.title) {
      noPropAlert.style.display = 'flex';
    }

    var currentLang = initialLang;
    applyLanguage(currentLang, ctx);

    if (window.CPTracker) {
      window.CPTracker.setPropertyContext({
        id: ctx.id || null,
        address: ctx.title || null,
      });
      window.CPTracker.setLocale(currentLang);
      window.CPTracker.track('guide_viewed', { step: 0, meta: { has_property: Boolean(ctx.id) } });
    }

    try {
      var rawDraft = localStorage.getItem('choicePropertiesRentalApp');
      if (rawDraft) {
        var parsedDraft = JSON.parse(rawDraft);
        var hasData = parsedDraft && (parsedDraft.formData || parsedDraft.currentStep > 1);
        var rb = document.getElementById('resumeDraftBanner');
        var rBtn = document.getElementById('resumeDraftBtn');
        if (rb && hasData) {
          rb.style.display = 'flex';
          if (rBtn) rBtn.href = buildTargetUrl(ctx, currentLang);
        }
      }
    } catch (_) {}
    var continueBtnTrack = document.getElementById('continueApplyBtn');
    if (continueBtnTrack) {
      continueBtnTrack.addEventListener('click', function () {
        if (window.CPTracker) {
          window.CPTracker.track('guide_cta_clicked', { step: 0, immediate: true, beacon: true });
        }
      });
    }

    var langBtn = document.getElementById('startLangToggle');
    if (langBtn) {
      langBtn.addEventListener('click', function () {
        currentLang = currentLang === 'en' ? 'es' : 'en';
        applyLanguage(currentLang, ctx);
        renderMetaChips(currentLang);
        if (window.CPTracker) window.CPTracker.setLocale(currentLang);
      });
    }
  });
})();
