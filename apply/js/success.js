(function () {
  'use strict';

  var OFFICIAL_PHONE_E164 = '+17077063137';
  var OFFICIAL_WA_NUMBER = '17077063137';

  var COPY = {
    en: {
      langBtn: 'Español',
      heading: 'Application Submitted',
      subtitle: 'Saved securely. Choose how to complete your next step below.',
      refLabel: 'Application Reference',
      copy: 'Copy',
      copied: 'Copied',
      feeLabel: 'Application Fee',
      feeWaived: '$0.00 (Waived)',
      feeCreditApplied: function (rem) {
        return rem !== null && Number.isFinite(rem)
          ? '$0.00 (1 Credit Applied · ' + rem + ' left)'
          : '$0.00 (1 Credit Applied)';
      },
      preferred: 'Preferred:',
      timelineFee: 'Confirm your application reference with our leasing team below to receive payment instructions and your official receipt.',
      timelineFeeHousehold: 'Send the private link in Step 1 below. Once everyone finishes, complete payment in Step 2.',
      timelineFree: 'Your application is in review. Decisions are typically made within 24–48 hours — we will update you shortly.',
      shareStepKicker: 'Step 1',
      shareStepTitle: 'Send Private Link by Text',
      shareStepSub: 'Tap below to open Messages with the private link ready to send, or copy it directly.',
      sharePortalNoteHtml: 'Saved automatically — you can manage household links anytime inside <strong>Open Resident Portal</strong> below.',
      payKickerSolo: 'Next Step',
      payKickerHousehold: 'Step 2: Complete Payment',
      payTitle: 'Send Details to Complete Payment',
      payDesc: 'Choose a contact option below. Your Application ID opens pre-filled so our team can confirm your application and follow up with next steps.',
      payGateText: 'Wait until all household members finish Step 1 above before sending. These buttons are also saved in your Resident Portal.',
      paySmsTitle: 'Text Message (SMS)',
      paySmsDesc: 'Send via standard text message',
      payWaTitle: 'WhatsApp',
      payWaDesc: 'Open WhatsApp with details pre-filled',
      payImessageTitle: 'iMessage',
      payImessageDescApple: 'Best for iPhone, iPad & Mac',
      payImessageDescOther: 'Opens your default messaging app',
      copyMsg: 'Copy Message',
      copiedMsg: 'Message Copied!',
      desktopTip: 'On desktop? Copy the message or open WhatsApp above.',
      previewSummary: 'Preview pre-filled message',
      portalCta: 'Open Resident Portal',
      creditPolicy: 'Credit Policy',
      holdPolicy: 'Holding Deposit Policy',
      privacyPolicy: 'Privacy Policy',
      inboxTipHtml: 'Track updates, manage household links, and upload supporting documents anytime in your Resident Portal.',
      browseListings: 'Browse Listings',
      viewListing: 'View Listing',
      textUs: 'Text Us Now',
      contactUs: 'Contact Us',
      docsUploaded: function (ok, total) {
        return ok + '/' + total + ' supporting ' + (total === 1 ? 'document' : 'documents') + ' attached';
      },
      invitedNote: function (n) {
        return n + ' private ' + (n === 1 ? 'link' : 'links') + ' ready below';
      },
      modeLabel: {
        centralized: 'Combined (one payment for household)',
        split: 'Split (each adult pays separately)',
        member_covered: 'Designated Member covers fee'
      }
    },
    es: {
      langBtn: 'English',
      heading: 'Solicitud Enviada',
      subtitle: 'Guardada de forma segura. Elija cómo completar su siguiente paso abajo.',
      refLabel: 'Referencia de Solicitud',
      copy: 'Copiar',
      copied: 'Copiado',
      feeLabel: 'Tarifa de Solicitud',
      feeWaived: '$0.00 (Exenta)',
      feeCreditApplied: function (rem) {
        return rem !== null && Number.isFinite(rem)
          ? '$0.00 (1 Crédito Aplicado · ' + rem + ' restante' + (rem === 1 ? '' : 's') + ')'
          : '$0.00 (1 Crédito Aplicado)';
      },
      preferred: 'Preferido:',
      timelineFee: 'Confirma tu referencia de solicitud con nuestro equipo abajo para recibir tus instrucciones de pago y tu recibo oficial.',
      timelineFeeHousehold: 'Envía el enlace privado en el Paso 1 abajo. Cuando todos terminen, completa el pago en el Paso 2.',
      timelineFree: 'Su solicitud está en revisión. Las decisiones suelen emitirse en 24–48 horas — le notificaremos con una actualización.',
      shareStepKicker: 'Paso 1',
      shareStepTitle: 'Envíe el Enlace Privado por Texto',
      shareStepSub: 'Toca abajo para abrir Mensajes con el enlace listo para enviar, o cópialo directamente.',
      sharePortalNoteHtml: 'Guardado automáticamente — puede administrar sus enlaces del hogar en <strong>Abrir Portal del Residente</strong> abajo.',
      payKickerSolo: 'Siguiente Paso',
      payKickerHousehold: 'Paso 2: Completar el Pago',
      payTitle: 'Envíe sus Datos para Completar el Pago',
      payDesc: 'Elija una opción de contacto abajo. Su Referencia se abre pre-llenada para que nuestro equipo confirme su solicitud y le envíe los siguientes pasos.',
      payGateText: 'Espere a que todos terminen el Paso 1 antes de enviar. Estos botones también quedan guardados en su Portal del Residente.',
      paySmsTitle: 'Mensaje de Texto (SMS)',
      paySmsDesc: 'Enviar por mensaje de texto estándar',
      payWaTitle: 'WhatsApp',
      payWaDesc: 'Abre WhatsApp con los datos listos',
      payImessageTitle: 'iMessage',
      payImessageDescApple: 'Ideal para iPhone, iPad y Mac',
      payImessageDescOther: 'Abre su app de mensajería predeterminada',
      copyMsg: 'Copiar Mensaje',
      copiedMsg: '¡Mensaje Copiado!',
      desktopTip: '¿En computadora? Copie el mensaje o use WhatsApp arriba.',
      previewSummary: 'Ver vista previa del mensaje',
      portalCta: 'Abrir Portal del Residente',
      creditPolicy: 'Política de Crédito',
      holdPolicy: 'Política de Depósito de Reserva',
      privacyPolicy: 'Política de Privacidad',
      inboxTipHtml: 'Siga el estado, administre enlaces del hogar y suba documentos en cualquier momento desde su Portal del Residente.',
      browseListings: 'Ver Propiedades',
      viewListing: 'Ver Anuncio',
      textUs: 'Envíenos un Texto',
      contactUs: 'Contáctenos',
      docsUploaded: function (ok, total) {
        return ok + '/' + total + ' ' + (total === 1 ? 'documento de respaldo adjunto' : 'documentos de respaldo adjuntos');
      },
      invitedNote: function (n) {
        return n + ' ' + (n === 1 ? 'enlace privado listo abajo' : 'enlaces privados listos abajo');
      },
      modeLabel: {
        centralized: 'Combinado (un solo pago del hogar)',
        split: 'Dividido (cada adulto paga por separado)',
        member_covered: 'Miembro designado cubre la tarifa'
      }
    }
  };

  function safeParse(raw) {
    try { return raw ? JSON.parse(raw) : null; } catch (_) { return null; }
  }

  function isAppleDevice() {
    return /(Mac|iPhone|iPod|iPad)/i.test(navigator.userAgent || navigator.platform || '');
  }

  function buildSmsHref(phoneE164, message) {
    var sep = isAppleDevice() ? '&' : '?';
    return 'sms:' + phoneE164 + sep + 'body=' + encodeURIComponent(message);
  }

  function buildWhatsAppHref(waNumber, message) {
    return 'https://wa.me/' + waNumber + '?text=' + encodeURIComponent(message);
  }

  function buildPaymentMessage(ctx) {
    var isEs = ctx.lang === 'es';
    var t = COPY[ctx.lang] || COPY.en;
    var lines = [];

    if (isEs) {
      lines.push('Hola Choice Properties, acabo de enviar mi solicitud de alquiler y estoy listo(a) para completar el pago de la tarifa. Por favor envíenme las instrucciones para mi método preferido.');
    } else {
      lines.push('Hi Choice Properties, I just submitted my rental application and I am ready to complete my application fee payment. Please send payment instructions for my preferred method.');
    }

    lines.push('');
    lines.push((isEs ? 'Referencia: ' : 'Application ID: ') + ctx.appId);
    if (ctx.propertyAddress) {
      lines.push((isEs ? 'Propiedad: ' : 'Property: ') + ctx.propertyAddress);
    }
    if (ctx.primaryName) {
      lines.push((isEs ? 'Solicitante: ' : 'Applicant: ') + ctx.primaryName);
    }

    if (ctx.householdCount > 1) {
      var names = [];
      if (ctx.primaryName) names.push(ctx.primaryName);
      if (Array.isArray(ctx.householdMembers)) {
        ctx.householdMembers.forEach(function (m) {
          if (m && m.name) names.push(m.name + (m.role ? ' (' + m.role + ')' : ''));
        });
      }
      lines.push(
        (isEs ? 'Hogar: ' : 'Household: ') +
        ctx.householdCount +
        (isEs ? ' adultos' : ' adults') +
        (names.length ? ' — ' + names.join(', ') : '')
      );
      if (ctx.paymentMode && t.modeLabel[ctx.paymentMode]) {
        var modeStr = t.modeLabel[ctx.paymentMode];
        if (ctx.paymentMode === 'member_covered' && ctx.feePayerName) {
          modeStr += ' (' + ctx.feePayerName + ')';
        }
        lines.push((isEs ? 'Modo de Pago: ' : 'Payment Mode: ') + modeStr);
      }
    }

    if (ctx.paymentPrefs.length > 0) {
      lines.push((isEs ? 'Método Preferido: ' : 'Preferred Payment: ') + ctx.paymentPrefs.join(' / '));
    }

    var payableNow = typeof ctx.primaryAmountDue === 'number' ? ctx.primaryAmountDue : ctx.totalFeeDue;
    if (ctx.creditApplied || ctx.totalFeeDue <= 0) {
      lines.push((isEs ? 'Total: ' : 'Total Amount: ') + (isEs ? '$0.00 (Crédito Aplicado — Todo el Hogar)' : '$0.00 (Credit Applied — Entire Household)'));
    } else if (payableNow > 0) {
      if (ctx.paymentMode === 'split' && ctx.totalFeeDue > payableNow) {
        lines.push((isEs ? 'Mi Parte a Pagar: ' : 'My Share Due: ') + '$' + Number(payableNow).toFixed(2) + (isEs ? ' (Total del hogar: $' : ' (Household total: $') + Number(ctx.totalFeeDue).toFixed(2) + ')');
      } else {
        lines.push((isEs ? 'Total: ' : 'Total Amount: ') + '$' + Number(payableNow).toFixed(2));
      }
    }

    return lines.join('\n');
  }

  function loadContext() {
    var params = new URLSearchParams(window.location.search);
    var summary = null;
    try {
      summary = safeParse(sessionStorage.getItem('lastSuccessSummary'));
    } catch (_) {}

    var appId = (
      params.get('app_id') ||
      params.get('id') ||
      (summary && summary.appId) ||
      sessionStorage.getItem('lastSuccessAppId') ||
      sessionStorage.getItem('pendingPortalAppId') ||
      ''
    ).trim();

    var email = (params.get('email') || (summary && summary.email) || '').trim();
    var trackUrl = (summary && summary.trackUrl) || '';
    if (!trackUrl) {
      trackUrl = appId
        ? '/tenant/portal.html?app_id=' + encodeURIComponent(appId) + (email ? '&email=' + encodeURIComponent(email) : '')
        : '/tenant/portal.html';
    }

    var lang = ((params.get('lang') || (summary && summary.lang) || 'en')).toLowerCase().startsWith('es') ? 'es' : 'en';
    var hashParams = new URLSearchParams((window.location.hash || '').replace(/^#/, ''));
    var shareToken = (
      hashParams.get('share') ||
      params.get('share') ||
      (summary && summary.shareToken) ||
      (function () { try { return sessionStorage.getItem('cp_active_share_token') || sessionStorage.getItem('cp_last_share_token') || ''; } catch (_) { return ''; } })() ||
      ''
    ).trim();

    var storedPropCtx = null;
    try { storedPropCtx = safeParse(sessionStorage.getItem('cp_property_context')); } catch (_) {}

    var propertyId = (
      (summary && summary.propertyId) ||
      params.get('property_id') ||
      (storedPropCtx && storedPropCtx.id) ||
      ''
    ).trim();

    var sourceUrl = (summary && summary.sourceUrl) || '';
    if (!sourceUrl && propertyId) {
      sourceUrl = '/property.html?id=' + encodeURIComponent(propertyId);
    }
    if (sourceUrl && shareToken && sourceUrl.indexOf('#share=') === -1 && sourceUrl.indexOf('property') !== -1) {
      sourceUrl += '#share=' + encodeURIComponent(shareToken);
    }

    var householdMembers = Array.isArray(summary && summary.householdMembers) ? summary.householdMembers : [];
    var householdCount = Number(summary && summary.householdCount) || (1 + householdMembers.length);

    return {
      appId: appId || 'CP-SUBMITTED',
      hasRealId: Boolean(appId),
      email: email,
      primaryName: (summary && summary.primaryName) || '',
      householdMembers: householdMembers,
      householdCount: householdCount,
      paymentMode: (summary && summary.paymentMode) || 'centralized',
      feePayerName: (summary && summary.feePayerName) || '',
      feePayerRole: (summary && summary.feePayerRole) || '',
      trackUrl: trackUrl,
      propertyId: propertyId,
      propertyAddress: (summary && summary.propertyAddress) || '',
      sourceUrl: sourceUrl,
      shareToken: shareToken,
      totalFeeDue: (function () {
        if (params.has('fee') && Number.isFinite(Number(params.get('fee')))) return Number(params.get('fee'));
        if (summary && typeof summary.totalFeeDue === 'number') return summary.totalFeeDue;
        return params.get('credit') === '1' ? 0 : 50;
      })(),
      primaryAmountDue: (function () {
        if (params.get('credit') === '1' || Boolean(summary && summary.creditApplied)) return 0;
        if (summary && typeof summary.primaryAmountDue === 'number') return summary.primaryAmountDue;
        var mode = (summary && summary.paymentMode) || 'centralized';
        var role = String((summary && summary.feePayerRole) || '').toLowerCase();
        var total = (params.has('fee') && Number.isFinite(Number(params.get('fee'))))
          ? Number(params.get('fee'))
          : ((summary && typeof summary.totalFeeDue === 'number') ? summary.totalFeeDue : 50);
        if (mode === 'split') return Math.min(Number(summary && summary.perPersonFee) || 50, total);
        if (mode === 'member_covered' && role && role !== 'primary') return 0;
        return total;
      })(),
      creditApplied: Boolean((summary && summary.creditApplied) || params.get('credit') === '1'),
      remainingCreditsAfter: (function () {
        if (summary && typeof summary.remainingCreditsAfter === 'number') return summary.remainingCreditsAfter;
        if (params.has('rem') && Number.isFinite(Number(params.get('rem')))) return Number(params.get('rem'));
        return null;
      })(),
      paymentPrefs: Array.isArray(summary && summary.paymentPrefs) ? summary.paymentPrefs.filter(Boolean) : [],
      contactMethods: Array.isArray(summary && summary.contactMethods) ? summary.contactMethods.filter(Boolean) : [],
      docSummary: (summary && summary.docSummary) || null,
      invitedCount: (summary && Number(summary.invitedCount)) || 0,
      pendingInvites: Array.isArray(summary && summary.pendingInvites) ? summary.pendingInvites : [],
      lang: lang
    };
  }

  function clearAppDraftAndReceiptKeys() {
    try {
      sessionStorage.removeItem('lastSuccessAppId');
      sessionStorage.removeItem('lastSuccessPortalUrl');
      sessionStorage.removeItem('lastSuccessSummary');
    } catch (_) {}
  }

  function setText(id, val) {
    var el = document.getElementById(id);
    if (el) el.textContent = val;
  }

  function copyString(text, onDone) {
    if (navigator.clipboard && navigator.clipboard.writeText) {
      navigator.clipboard.writeText(text).then(onDone).catch(function () {
        fallbackCopy(text, onDone);
      });
    } else {
      fallbackCopy(text, onDone);
    }
  }

  function fallbackCopy(text, onDone) {
    var ta = document.createElement('textarea');
    ta.value = text;
    ta.style.position = 'fixed';
    ta.style.opacity = '0';
    document.body.appendChild(ta);
    ta.select();
    try { document.execCommand('copy'); } catch (_) {}
    document.body.removeChild(ta);
    onDone();
  }

  var currentPayMessage = '';

  function render(ctx) {
    var t = COPY[ctx.lang] || COPY.en;
    document.documentElement.lang = ctx.lang;
    var hasPendingInvites = Boolean(ctx.pendingInvites && ctx.pendingInvites.length > 0 && window.CPHouseholdShare);

    setText('successLangText', t.langBtn);
    setText('successHeading', t.heading);
    setText('successSubtitle', t.subtitle);
    setText('referenceLabel', t.refLabel);
    setText('referenceCode', ctx.appId);
    setText('copyRefText', t.copy);
    setText('feeLabel', t.feeLabel);
    setText('prefsCaption', t.preferred);
    setText('portalCtaText', t.portalCta);
    setText('browseListingsText', t.browseListings);
    setText('backToListingText', t.viewListing);
    setText('textUsText', t.textUs);
    setText('contactUsText', t.contactUs);
    setText('successCreditPolicyLink', t.creditPolicy);
    setText('successHoldPolicyLink', t.holdPolicy);
    setText('successPrivacyPolicyLink', t.privacyPolicy);
    var inboxTipEl = document.getElementById('inboxTipText');
    if (inboxTipEl && t.inboxTipHtml) inboxTipEl.innerHTML = t.inboxTipHtml;

    var propPill = document.getElementById('propertyPill');
    var propAddrEl = document.getElementById('propertyAddressText');
    if (propPill && propAddrEl) {
      if (ctx.propertyAddress) {
        propAddrEl.textContent = ctx.propertyAddress;
        propPill.hidden = false;
      } else {
        propPill.hidden = true;
      }
    }

    var payableNow = typeof ctx.primaryAmountDue === 'number' ? ctx.primaryAmountDue : ctx.totalFeeDue;
    var coveredByOther = !ctx.creditApplied && ctx.totalFeeDue > 0 && payableNow === 0 && ctx.paymentMode === 'member_covered';
    var feeAmountEl = document.getElementById('feeAmount');
    if (feeAmountEl) {
      if (ctx.creditApplied || ctx.totalFeeDue <= 0) {
        feeAmountEl.textContent = ctx.creditApplied ? t.feeCreditApplied(ctx.remainingCreditsAfter) : t.feeWaived;
      } else if (coveredByOther) {
        var payerLbl = ctx.feePayerName || (ctx.lang === 'es' ? 'co-solicitante' : 'co-applicant');
        feeAmountEl.textContent = ctx.lang === 'es'
          ? '$0.00 hoy · Cubierto por ' + payerLbl
          : '$0.00 due from you · Covered by ' + payerLbl;
      } else if (ctx.paymentMode === 'split' && ctx.totalFeeDue > payableNow) {
        feeAmountEl.textContent = '$' + Number(payableNow).toFixed(2) + (ctx.lang === 'es' ? ' (tu parte)' : ' (your share)');
      } else {
        feeAmountEl.textContent = '$' + Number(payableNow).toFixed(2);
      }
    }

    var prefsRow = document.getElementById('prefsRow');
    var prefsChips = document.getElementById('prefsChips');
    if (prefsRow && prefsChips) {
      prefsChips.replaceChildren();
      if (ctx.paymentPrefs.length > 0 && payableNow > 0) {
        ctx.paymentPrefs.slice(0, 3).forEach(function (pref, idx) {
          var chip = document.createElement('span');
          chip.className = 'pref-chip' + (idx === 0 ? ' pref-chip--primary' : '');
          chip.textContent = (idx + 1) + '. ' + pref;
          prefsChips.appendChild(chip);
        });
        prefsRow.hidden = false;
      } else {
        prefsRow.hidden = true;
      }
    }

    var nextStepEl = document.getElementById('nextStepSummary');
    if (nextStepEl) {
      if (ctx.creditApplied || ctx.totalFeeDue <= 0) {
        nextStepEl.textContent = t.timelineFree;
      } else if (coveredByOther) {
        var whoCovers = ctx.feePayerName || (ctx.lang === 'es' ? 'el pagador designado' : 'your designated fee payer');
        nextStepEl.textContent = ctx.lang === 'es'
          ? whoCovers + ' recibirá las instrucciones para pagar el total de $' + Number(ctx.totalFeeDue).toFixed(2) + ' al completar su enlace.'
          : whoCovers + ' will receive payment instructions for the $' + Number(ctx.totalFeeDue).toFixed(2) + ' household total after completing their link.';
      } else {
        nextStepEl.textContent = hasPendingInvites ? t.timelineFeeHousehold : t.timelineFee;
      }
    }

    var extraNoteRow = document.getElementById('extraNoteRow');
    var extraNoteText = document.getElementById('extraNoteText');
    if (extraNoteRow && extraNoteText) {
      var notes = [];
      if (ctx.docSummary && ctx.docSummary.total > 0) {
        notes.push(t.docsUploaded(ctx.docSummary.uploadedCount || 0, ctx.docSummary.total));
      }
      if (ctx.invitedCount > 0) {
        notes.push(t.invitedNote(ctx.invitedCount));
      }
      if (notes.length > 0) {
        extraNoteText.textContent = notes.join(' · ');
        extraNoteRow.hidden = false;
      } else {
        extraNoteRow.hidden = true;
      }
    }

    var hubCard = document.getElementById('householdShareHubCard');
    var hubMount = document.getElementById('householdShareHubMount');
    if (hubCard && hubMount) {
      if (hasPendingInvites) {
        hubCard.hidden = false;
        setText('shareHubKicker', t.shareStepKicker);
        setText('shareHubHeading', t.shareStepTitle);
        setText('shareHubSub', t.shareStepSub);
        var noteEl = document.getElementById('shareHubPortalNote');
        if (noteEl) noteEl.innerHTML = t.sharePortalNoteHtml;
        window.CPHouseholdShare.renderHub(hubMount, {
          members: ctx.pendingInvites,
          propertyAddress: ctx.propertyAddress,
          lang: ctx.lang,
        });
      } else {
        hubCard.hidden = true;
      }
    }

    // Copied chat-card 3-channel payment completion CTA
    var payCard = document.getElementById('paymentStepCard');
    var payGate = document.getElementById('paymentGateBanner');
    var showPayCard = false;
    if (payCard) {
      if (payableNow > 0) {
        showPayCard = true;
        currentPayMessage = buildPaymentMessage(ctx);
        payCard.hidden = false;
        payCard.classList.toggle('is-gated', hasPendingInvites);
        setText('paymentStepKickerText', hasPendingInvites ? t.payKickerHousehold : t.payKickerSolo);
        setText('paymentStepTitle', t.payTitle);
        setText('paymentStepDesc', t.payDesc);
        setText('payGateText', t.payGateText);
        if (payGate) payGate.hidden = !hasPendingInvites;

        setText('paySmsTitle', t.paySmsTitle);
        setText('paySmsDesc', t.paySmsDesc);
        setText('payWaTitle', t.payWaTitle);
        setText('payWaDesc', t.payWaDesc);
        setText('payImessageTitle', t.payImessageTitle);
        setText('payImessageDesc', isAppleDevice() ? t.payImessageDescApple : t.payImessageDescOther);
        setText('copyPayMsgText', t.copyMsg);
        setText('payDesktopTip', t.desktopTip);
        setText('previewMsgSummary', t.previewSummary);

        var smsHref = buildSmsHref(OFFICIAL_PHONE_E164, currentPayMessage);
        var waHref = buildWhatsAppHref(OFFICIAL_WA_NUMBER, currentPayMessage);
        var smsEl = document.getElementById('paySmsLink');
        var waEl = document.getElementById('payWaLink');
        var imEl = document.getElementById('payImessageLink');
        if (smsEl) smsEl.setAttribute('href', smsHref);
        if (waEl) waEl.setAttribute('href', waHref);
        if (imEl) imEl.setAttribute('href', smsHref);

        var previewEl = document.getElementById('payMsgPreview');
        if (previewEl) previewEl.textContent = currentPayMessage;
      } else {
        payCard.hidden = true;
      }
    }

    var textUsLink = document.getElementById('textUsLink');
    var contactUsLink = document.getElementById('contactUsLink');
    if (textUsLink) textUsLink.hidden = showPayCard;
    if (contactUsLink) contactUsLink.hidden = showPayCard;

    var portalCta = document.getElementById('portalCta');
    if (portalCta) portalCta.href = ctx.trackUrl;

    var backLink = document.getElementById('backToListingLink');
    if (backLink) {
      if (ctx.sourceUrl) {
        backLink.href = ctx.sourceUrl;
        backLink.hidden = false;
      } else {
        backLink.hidden = true;
      }
    }
  }

  document.addEventListener('DOMContentLoaded', function () {
    var ctx = loadContext();
    render(ctx);

    var copyRefBtn = document.getElementById('copyRefBtn');
    if (copyRefBtn) {
      copyRefBtn.addEventListener('click', function () {
        copyString(ctx.appId, function () {
          var t = COPY[ctx.lang] || COPY.en;
          copyRefBtn.classList.add('copied');
          setText('copyRefText', t.copied);
          setTimeout(function () {
            copyRefBtn.classList.remove('copied');
            setText('copyRefText', t.copy);
          }, 1800);
        });
      });
    }

    var copyPayMsgBtn = document.getElementById('copyPayMsgBtn');
    if (copyPayMsgBtn) {
      copyPayMsgBtn.addEventListener('click', function () {
        var msg = currentPayMessage || buildPaymentMessage(ctx);
        copyString(msg, function () {
          var t = COPY[ctx.lang] || COPY.en;
          copyPayMsgBtn.classList.add('copied');
          setText('copyPayMsgText', t.copiedMsg);
          setTimeout(function () {
            copyPayMsgBtn.classList.remove('copied');
            setText('copyPayMsgText', t.copyMsg);
          }, 2200);
        });
      });
    }

    var langBtn = document.getElementById('successLangToggle');
    if (langBtn) {
      langBtn.addEventListener('click', function () {
        ctx.lang = ctx.lang === 'en' ? 'es' : 'en';
        render(ctx);
      });
    }

    var browseLink = document.getElementById('browseListingsLink');
    if (browseLink) browseLink.addEventListener('click', clearAppDraftAndReceiptKeys);

    var backLink = document.getElementById('backToListingLink');
    if (backLink) backLink.addEventListener('click', clearAppDraftAndReceiptKeys);
  });
})();
