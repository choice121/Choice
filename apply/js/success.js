(function () {
  'use strict';

  var COPY = {
    en: {
      langBtn: 'Español',
      heading: 'Application Submitted',
      subtitle: 'Saved securely — confirmation sent to your email.',
      subtitleNoEmail: 'Your rental application has been saved securely.',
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
      timelineFee: function (channels) {
        var via = channels ? (' via ' + channels) : '';
        return 'Someone from our team will contact you shortly' + via + ' to coordinate your fee. Decisions are typically made within 24–48 hours of payment confirmation.';
      },
      timelineFree: 'Your application is in review. Decisions are typically made within 24–48 hours — we will contact you with an update.',
      portalCta: 'Open Resident Portal',
      creditPolicy: 'Credit Policy',
      holdPolicy: 'Holding Deposit Policy',
      privacyPolicy: 'Privacy Policy',
      inboxTipHtml: 'Can\'t find our confirmation email? Check your Spam or Junk folder, mark it <strong>Not spam</strong>, and reply once so approval and lease updates go straight to your inbox.',
      browseListings: 'Browse Listings',
      viewListing: 'View Listing',
      backToListing: 'Back to Listing',
      textUs: 'Text Us Now',
      contactUs: 'Contact Us',
      docsUploaded: function (ok, total) {
        return ok + '/' + total + ' supporting document(s) attached';
      },
      invitedNote: function (n) {
        return n + ' private link(s) ready to text below';
      }
    },
    es: {
      langBtn: 'English',
      heading: 'Solicitud Enviada',
      subtitle: 'Guardada de forma segura — confirmación enviada a su correo.',
      subtitleNoEmail: 'Su solicitud de alquiler ha sido guardada de forma segura.',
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
      timelineFee: function (channels) {
        var via = channels ? (' por ' + channels) : '';
        return 'Alguien de nuestro equipo se comunicará con usted en breve' + via + ' para coordinar su tarifa. Las decisiones suelen emitirse en 24–48 horas tras confirmar el pago.';
      },
      timelineFree: 'Su solicitud está en revisión. Las decisiones suelen emitirse en 24–48 horas — le notificaremos con una actualización.',
      portalCta: 'Abrir Portal del Residente',
      creditPolicy: 'Política de Crédito',
      holdPolicy: 'Política de Depósito de Reserva',
      privacyPolicy: 'Política de Privacidad',
      inboxTipHtml: '¿No ve nuestro correo de confirmación? Revise su carpeta de Spam o Correo no deseado, márquelo como <strong>No es spam</strong> y responda una vez para que las actualizaciones lleguen directo a su bandeja principal.',
      browseListings: 'Ver Propiedades',
      viewListing: 'Ver Anuncio',
      backToListing: 'Volver al Anuncio',
      textUs: 'Envíenos un Texto',
      contactUs: 'Contáctenos',
      docsUploaded: function (ok, total) {
        return ok + '/' + total + ' documento(s) de respaldo adjuntos';
      },
      invitedNote: function (n) {
        return n + ' enlace(s) privado(s) listo(s) para enviar por texto abajo';
      }
    }
  };

  function safeParse(raw) {
    try { return raw ? JSON.parse(raw) : null; } catch (_) { return null; }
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

    return {
      appId: appId || 'CP-SUBMITTED',
      hasRealId: Boolean(appId),
      email: email,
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

  function render(ctx) {
    var t = COPY[ctx.lang] || COPY.en;
    document.documentElement.lang = ctx.lang;

    setText('successLangText', t.langBtn);
    setText('successHeading', t.heading);
    setText('successSubtitle', ctx.email ? t.subtitle : t.subtitleNoEmail);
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

    var browseLink = document.getElementById('browseListingsLink');
    var browseSep = document.getElementById('browseListingsSep');
    if (browseLink && browseSep) {
      browseLink.hidden = false;
      browseSep.hidden = false;
    }
    var contactLink = document.getElementById('contactUsLink');
    var contactSep = document.getElementById('contactUsSep');
    if (contactLink && contactSep) {
      contactLink.hidden = false;
      contactSep.hidden = false;
    }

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

    var feeAmountEl = document.getElementById('feeAmount');
    if (feeAmountEl) {
      feeAmountEl.textContent = ctx.totalFeeDue > 0
        ? '$' + Number(ctx.totalFeeDue).toFixed(2)
        : (ctx.creditApplied ? t.feeCreditApplied(ctx.remainingCreditsAfter) : t.feeWaived);
    }

    var prefsRow = document.getElementById('prefsRow');
    var prefsChips = document.getElementById('prefsChips');
    if (prefsRow && prefsChips) {
      prefsChips.replaceChildren();
      if (ctx.paymentPrefs.length > 0 && ctx.totalFeeDue > 0) {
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
      var channels = ctx.contactMethods.slice(0, 2).join(' / ');
      nextStepEl.textContent = ctx.totalFeeDue > 0 ? t.timelineFee(channels) : t.timelineFree;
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
      if (ctx.pendingInvites && ctx.pendingInvites.length > 0 && window.CPHouseholdShare) {
        hubCard.hidden = false;
        setText('shareHubHeading', ctx.lang === 'es'
          ? 'Envíe el Enlace Privado por Texto'
          : 'Send Private Link by Text');
        setText('shareHubSub', ctx.lang === 'es'
          ? 'Toca abajo para abrir Mensajes con el enlace privado listo para enviar. También puedes copiarlo, mostrar el código QR o entregar tu dispositivo si están contigo.'
          : 'Tap below to open your Messages app with the private link already typed in — just hit Send. You can also copy the link, show a QR code, or hand off your device if they are right next to you.');
        var noteEl = document.getElementById('shareHubPortalNote');
        if (noteEl) {
          noteEl.innerHTML = ctx.lang === 'es'
            ? 'Si recarga o cierra esta pestaña, puede volver a abrir, copiar, enviar por texto o administrar todos los enlaces en cualquier momento desde <strong>Abrir Portal del Residente</strong>.'
            : 'If you refresh or close this tab, you can reopen, text, copy, or manage all household links anytime inside <strong>Open Resident Portal</strong> below.';
        }
        window.CPHouseholdShare.renderHub(hubMount, {
          members: ctx.pendingInvites,
          propertyAddress: ctx.propertyAddress,
          lang: ctx.lang,
        });
      } else {
        hubCard.hidden = true;
      }
    }

    var portalCta = document.getElementById('portalCta');
    if (portalCta) portalCta.href = ctx.trackUrl;

    var backLink = document.getElementById('backToListingLink');
    var backSep = document.getElementById('backToListingSep');
    if (backLink && backSep) {
      if (ctx.sourceUrl) {
        backLink.href = ctx.sourceUrl;
        backLink.hidden = false;
        backSep.hidden = false;
      } else {
        backLink.hidden = true;
        backSep.hidden = true;
      }
    }
  }

  document.addEventListener('DOMContentLoaded', function () {
    var ctx = loadContext();
    render(ctx);

    var copyBtn = document.getElementById('copyRefBtn');
    if (copyBtn) {
      copyBtn.addEventListener('click', function () {
        var code = ctx.appId;
        var done = function () {
          var t = COPY[ctx.lang] || COPY.en;
          copyBtn.classList.add('copied');
          setText('copyRefText', t.copied);
          setTimeout(function () {
            copyBtn.classList.remove('copied');
            setText('copyRefText', t.copy);
          }, 1800);
        };
        if (navigator.clipboard && navigator.clipboard.writeText) {
          navigator.clipboard.writeText(code).then(done).catch(function () {
            var ta = document.createElement('textarea');
            ta.value = code;
            ta.style.position = 'fixed';
            ta.style.opacity = '0';
            document.body.appendChild(ta);
            ta.select();
            try { document.execCommand('copy'); } catch (_) {}
            document.body.removeChild(ta);
            done();
          });
        } else {
          done();
        }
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
    if (browseLink) {
      browseLink.addEventListener('click', clearAppDraftAndReceiptKeys);
    }

    var backLink = document.getElementById('backToListingLink');
    if (backLink) {
      backLink.addEventListener('click', clearAppDraftAndReceiptKeys);
    }
  });
})();
