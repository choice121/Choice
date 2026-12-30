/**
 * cp-household-share.js — Shared Share Hub UI helper for household member invites.
 * Supports Copy Link, pre-filled Text (sms:), WhatsApp/Native Share, offline QR code,
 * Hand Device Privately (?handoff=1), EN/ES localization, completion banner,
 * and optional Edit Email / Resend / Rotate controls.
 */
(function (global) {
  'use strict';

  var I18N = {
    en: {
      hi: 'Hi',
      forProp: ' for ',
      shareMsgPrefix: 'Hi ',
      shareMsgMid: ', please complete your private portion of our Choice Properties rental application',
      shareMsgTail: ' using this link: ',
      copyLink: 'Copy Link',
      copied: 'Copied!',
      textLinkTo: function (name) { return name ? ('Text Link to ' + name) : 'Text Link'; },
      share: 'Share',
      whatsapp: 'WhatsApp',
      qrCode: 'Show QR',
      handOff: 'Hand Off Privately',
      qrScanPrefix: 'Scan with ',
      qrScanSuffix: "'s phone camera to open privately.",
      qrTheir: 'their',
      generateLink: 'Generate Link',
      resendEmail: 'Resend Email',
      editEmail: 'Edit Email',
      newLink: 'New Link',
      switchPrimary: 'Switch to Primary Entry',
      switchInvited: 'Switch to Private Link',
      saveSend: 'Save & Send',
      confirmSwitch: 'Confirm Switch',
      cancel: 'Cancel',
      memberDefault: 'Household Member',
      roleDefault: 'Co-Applicant',
      statusCompleted: 'Completed & Consented',
      statusExpired: 'Link Expired',
      statusOpened: function (n) { return 'Opened (' + n + 'x)'; },
      statusNotSent: 'Link Needed',
      statusNotOpened: 'Not Opened Yet',
      confirmOpened: function (n) { return 'This member already opened their private link (' + n + 'x). Switch to Primary Entry anyway?'; },
      confirmShared: 'An active private link was already shared for this member. Switch to Primary Entry anyway?',
      actionFailed: 'Action failed.',
      invalidEmail: 'Enter a valid email address.',
      emailUpdateFailed: 'Could not update email.',
      allCompleteTitle: 'All Household Invites Complete',
      allCompleteDesc: function (n) { return n === 1 ? 'Your household member has completed their details and signed consent.' : 'All ' + n + ' invited household members have completed their details and signed consent.'; },
      shareTitle: 'Choice Properties Application Link',
    },
    es: {
      hi: 'Hola',
      forProp: ' para ',
      shareMsgPrefix: 'Hola ',
      shareMsgMid: ', por favor completa tu parte privada de nuestra solicitud de alquiler en Choice Properties',
      shareMsgTail: ' usando este enlace: ',
      copyLink: 'Copiar Enlace',
      copied: '¡Copiado!',
      textLinkTo: function (name) { return name ? ('Enviar Texto a ' + name) : 'Enviar por Texto'; },
      share: 'Compartir',
      whatsapp: 'WhatsApp',
      qrCode: 'Ver QR',
      handOff: 'Entregar Dispositivo',
      qrScanPrefix: 'Escanea con la cámara del teléfono de ',
      qrScanSuffix: ' para abrirlo en privado.',
      qrTheir: 'esta persona',
      generateLink: 'Generar Enlace',
      resendEmail: 'Reenviar Correo',
      editEmail: 'Editar Correo',
      newLink: 'Nuevo Enlace',
      switchPrimary: 'Cambiar a Ingreso Principal',
      switchInvited: 'Cambiar a Enlace Privado',
      saveSend: 'Guardar y Enviar',
      confirmSwitch: 'Confirmar Cambio',
      cancel: 'Cancelar',
      memberDefault: 'Miembro del Hogar',
      roleDefault: 'Co-Solicitante',
      statusCompleted: 'Completado y Autorizado',
      statusExpired: 'Enlace Vencido',
      statusOpened: function (n) { return 'Abierto (' + n + 'x)'; },
      statusNotSent: 'Enlace Pendiente',
      statusNotOpened: 'Sin Abrir Aún',
      confirmOpened: function (n) { return 'Esta persona ya abrió su enlace privado (' + n + 'x). ¿Cambiar a ingreso por el solicitante principal?'; },
      confirmShared: 'Ya se compartió un enlace privado activo. ¿Cambiar a ingreso por el solicitante principal?',
      actionFailed: 'La acción falló.',
      invalidEmail: 'Ingresa un correo electrónico válido.',
      emailUpdateFailed: 'No se pudo actualizar el correo.',
      allCompleteTitle: 'Todas las Invitaciones Completadas',
      allCompleteDesc: function (n) { return n === 1 ? 'El miembro invitado completó sus datos y firmó su consentimiento.' : 'Los ' + n + ' miembros invitados completaron sus datos y firmaron su consentimiento.'; },
      shareTitle: 'Enlace de Solicitud Choice Properties',
    },
  };

  function getLang(opts) {
    var raw = (opts && opts.lang) || (typeof document !== 'undefined' && document.documentElement && document.documentElement.lang) || 'en';
    return String(raw).toLowerCase().indexOf('es') === 0 ? 'es' : 'en';
  }

  function esc(s) {
    return String(s == null ? '' : s)
      .replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;').replace(/'/g, '&#39;');
  }

  function isIos() {
    return /iPad|iPhone|iPod/.test(navigator.userAgent || '');
  }

  function buildShareMessage(member, propertyAddress, lang) {
    var t = I18N[lang === 'es' ? 'es' : 'en'];
    var name = member.first_name || member.name || t.hi;
    var prop = propertyAddress ? (t.forProp + propertyAddress) : '';
    return t.shareMsgPrefix + name + t.shareMsgMid + prop + t.shareMsgTail + member.invite_url;
  }

  function buildSmsHref(member, propertyAddress, lang) {
    var body = encodeURIComponent(buildShareMessage(member, propertyAddress, lang));
    var sep = isIos() ? '&' : '?';
    var phone = String(member.phone || '').replace(/[^\d+]/g, '');
    return 'sms:' + phone + sep + 'body=' + body;
  }

  function buildWhatsAppHref(member, propertyAddress, lang) {
    return 'https://wa.me/?text=' + encodeURIComponent(buildShareMessage(member, propertyAddress, lang));
  }

  function buildHandoffUrl(inviteUrl) {
    if (!inviteUrl) return '';
    try {
      var u = new URL(inviteUrl, window.location.origin);
      u.searchParams.set('handoff', '1');
      return u.toString();
    } catch (_) {
      return inviteUrl + (inviteUrl.indexOf('?') === -1 ? '?handoff=1' : '&handoff=1');
    }
  }

  function copyText(text, btn, labelIdle, labelDone) {
    var done = function () {
      if (!btn) return;
      btn.textContent = labelDone || 'Copied!';
      setTimeout(function () { btn.textContent = labelIdle || 'Copy Link'; }, 1600);
    };
    if (navigator.clipboard && navigator.clipboard.writeText) {
      navigator.clipboard.writeText(text).then(done).catch(function () { fallbackCopy(text); done(); });
    } else {
      fallbackCopy(text);
      done();
    }
  }

  function fallbackCopy(text) {
    var ta = document.createElement('textarea');
    ta.value = text;
    ta.style.position = 'fixed';
    ta.style.opacity = '0';
    document.body.appendChild(ta);
    ta.select();
    try { document.execCommand('copy'); } catch (_) {}
    document.body.removeChild(ta);
  }

  function linkStatusBadge(member, t) {
    var st = member.link_state || (member.screening_consent ? 'completed' : (member.open_count > 0 ? 'opened' : 'not_opened'));
    if (st === 'completed') return { cls: 'background:#dcfce7;color:#166534;border:1px solid #86efac', text: t.statusCompleted };
    if (st === 'expired') return { cls: 'background:#fee2e2;color:#991b1b;border:1px solid #fca5a5', text: t.statusExpired };
    if (st === 'opened') return { cls: 'background:#dbeafe;color:#1e40af;border:1px solid #93c5fd', text: t.statusOpened(Number(member.open_count) || 1) };
    if (st === 'not_sent') return { cls: 'background:#f1f5f9;color:#475569;border:1px solid #cbd5e1', text: t.statusNotSent };
    return { cls: 'background:#fef3c7;color:#92400e;border:1px solid #fcd34d', text: t.statusNotOpened };
  }

  /**
   * Renders a clean, self-contained Share Hub inside `container`.
   * opts: { members, propertyAddress, lang?, onAction?(action, member, extra) }
   */
  function renderHub(container, opts) {
    if (!container) return;
    opts = opts || {};
    var members = Array.isArray(opts.members) ? opts.members : [];
    if (!members.length) {
      container.innerHTML = '';
      return;
    }
    var lang = getLang(opts);
    var t = I18N[lang];
    var prop = opts.propertyAddress || '';
    var allowManage = typeof opts.onAction === 'function';
    var btnStyle = 'display:inline-flex;align-items:center;justify-content:center;gap:5px;padding:7px 11px;border-radius:8px;border:1px solid #cbd5e1;background:#fff;color:#0f172a;font-size:12px;font-weight:600;text-decoration:none;cursor:pointer;line-height:1.2;font-family:inherit';
    var primaryBtnStyle = 'display:inline-flex;align-items:center;justify-content:center;gap:5px;padding:7px 11px;border-radius:8px;border:1px solid #1d4ed8;background:#1d4ed8;color:#fff;font-size:12px;font-weight:600;text-decoration:none;cursor:pointer;line-height:1.2;font-family:inherit';

    var completedCount = members.filter(function (m) {
      return m.screening_consent === true || m.link_state === 'completed';
    }).length;
    var allCompleteBanner = '';
    if (completedCount === members.length && members.length > 0) {
      allCompleteBanner = '<div role="status" aria-live="polite" style="display:flex;align-items:flex-start;gap:10px;margin-top:8px;padding:11px 13px;border-radius:10px;background:#ecfdf5;border:1px solid #86efac;color:#14532d">'
        + '<span aria-hidden="true" style="display:inline-flex;align-items:center;justify-content:center;width:22px;height:22px;border-radius:999px;background:#16a34a;color:#fff;font-size:12px;font-weight:700;flex-shrink:0">&#10003;</span>'
        + '<div style="font-size:12.5px;line-height:1.4">'
        + '<div style="font-weight:700;color:#14532d">' + esc(t.allCompleteTitle) + '</div>'
        + '<div style="color:#166534">' + esc(t.allCompleteDesc(members.length)) + '</div>'
        + '</div></div>';
    }

    var cards = members.map(function (m, idx) {
      var badge = linkStatusBadge(m, t);
      var url = m.invite_url || '';
      var done = m.screening_consent === true || m.link_state === 'completed';
      var showShare = !done && Boolean(url);
      var roleText = m.role_label || m.role || t.roleDefault;
      var emailLine = m.email ? (' · ' + esc(m.email)) : '';

      var actionsHtml = '';
      if (showShare) {
        var firstNameForBtn = String(m.first_name || '').trim() || String(m.name || '').trim().split(/\s+/)[0] || '';
        actionsHtml += '<div style="display:flex;flex-wrap:wrap;gap:6px;margin-top:10px">'
          + '<a href="' + esc(buildSmsHref(m, prop, lang)) + '" data-hub-sms="' + idx + '" style="' + primaryBtnStyle + '">' + esc(t.textLinkTo(firstNameForBtn)) + '</a>'
          + '<button type="button" data-hub-copy="' + idx + '" style="' + btnStyle + '">' + esc(t.copyLink) + '</button>'
          + '<button type="button" data-hub-qr="' + idx + '" style="' + btnStyle + '">' + esc(t.qrCode) + '</button>'
          + (typeof navigator.share === 'function'
              ? '<button type="button" data-hub-native="' + idx + '" style="' + btnStyle + '">' + esc(t.share) + '</button>'
              : '<a href="' + esc(buildWhatsAppHref(m, prop, lang)) + '" target="_blank" rel="noopener" style="' + btnStyle + '">' + esc(t.whatsapp) + '</a>')
          + '<a href="' + esc(buildHandoffUrl(url)) + '" style="' + btnStyle + '">' + esc(t.handOff) + '</a>'
          + '</div>'
          + '<div data-hub-qr-box="' + idx + '" style="display:none;margin-top:10px;padding:12px;border:1px solid #e2e8f0;border-radius:10px;background:#fff;text-align:center">'
          + '<div data-hub-qr-svg="' + idx + '" style="display:inline-block"></div>'
          + '<div style="font-size:11px;color:#475569;margin-top:6px">' + esc(t.qrScanPrefix + (m.first_name || t.qrTheir) + t.qrScanSuffix) + '</div>'
          + '</div>';
      }

      var manageHtml = '';
      if (allowManage && !done) {
        manageHtml += '<div style="display:flex;flex-wrap:wrap;gap:6px;margin-top:8px;padding-top:8px;border-top:1px dashed #e2e8f0">'
          + (url ? '' : '<button type="button" data-hub-act="generate" data-idx="' + idx + '" style="' + primaryBtnStyle + '">' + esc(t.generateLink) + '</button>')
          + '<button type="button" data-hub-act="resend" data-idx="' + idx + '" style="' + btnStyle + '">' + esc(t.resendEmail) + '</button>'
          + '<button type="button" data-hub-act="edit-email" data-idx="' + idx + '" style="' + btnStyle + '">' + esc(t.editEmail) + '</button>'
          + '<button type="button" data-hub-act="rotate" data-idx="' + idx + '" style="' + btnStyle + '">' + esc(t.newLink) + '</button>'
          + (m.submission_method === 'invited'
              ? '<button type="button" data-hub-act="switch-primary" data-idx="' + idx + '" style="' + btnStyle + '">' + esc(t.switchPrimary) + '</button>'
              : '<button type="button" data-hub-act="switch-invited" data-idx="' + idx + '" style="' + btnStyle + '">' + esc(t.switchInvited) + '</button>')
          + '</div>'
          + '<div data-hub-email-box="' + idx + '" style="display:none;margin-top:8px;gap:6px;flex-wrap:wrap;align-items:center">'
          + '<input type="email" data-hub-email-input="' + idx + '" value="' + esc(m.email || '') + '" placeholder="correct@email.com" style="flex:1;min-width:170px;padding:7px 10px;border:1px solid #cbd5e1;border-radius:8px;font-size:12px;color:#0f172a;background:#fff">'
          + '<button type="button" data-hub-email-save="' + idx + '" style="' + primaryBtnStyle + '">' + esc(t.saveSend) + '</button>'
          + '</div>'
          + '<div data-hub-confirm-box="' + idx + '" style="display:none;margin-top:8px;padding:8px 10px;border-radius:8px;background:#fffbeb;border:1px solid #fcd34d;font-size:11.5px;color:#92400e">'
          + '<div data-hub-confirm-text="' + idx + '" style="margin-bottom:6px"></div>'
          + '<div style="display:flex;gap:6px;flex-wrap:wrap">'
          + '<button type="button" data-hub-confirm-yes="' + idx + '" style="padding:5px 10px;border-radius:7px;border:1px solid #b45309;background:#b45309;color:#fff;font-size:11.5px;font-weight:600;cursor:pointer;font-family:inherit">' + esc(t.confirmSwitch) + '</button>'
          + '<button type="button" data-hub-confirm-no="' + idx + '" style="' + btnStyle + ';padding:5px 10px;font-size:11.5px">' + esc(t.cancel) + '</button>'
          + '</div></div>'
          + '<div data-hub-msg="' + idx + '" role="status" aria-live="polite" style="font-size:11.5px;margin-top:6px;color:#475569;display:none"></div>';
      }

      return '<div style="border:1px solid #cbd5e1;border-radius:12px;padding:12px;background:#f8fafc;color:#0f172a;margin-top:8px">'
        + '<div style="display:flex;justify-content:space-between;align-items:flex-start;gap:8px;flex-wrap:wrap">'
        + '<div style="min-width:0"><div style="font-size:13.5px;font-weight:700;color:#0f172a">' + esc(m.name || m.first_name || t.memberDefault) + '</div>'
        + '<div style="font-size:11.5px;color:#475569">' + esc(roleText) + emailLine + '</div></div>'
        + '<span style="font-size:11px;font-weight:700;padding:3px 9px;border-radius:999px;white-space:nowrap;' + badge.cls + '">' + esc(badge.text) + '</span>'
        + '</div>'
        + actionsHtml
        + manageHtml
        + '</div>';
    }).join('');

    container.innerHTML = allCompleteBanner + cards;

    container.querySelectorAll('[data-hub-copy]').forEach(function (btn) {
      btn.addEventListener('click', function () {
        var m = members[Number(btn.dataset.hubCopy)];
        if (m && m.invite_url) copyText(m.invite_url, btn, t.copyLink, t.copied);
      });
    });

    container.querySelectorAll('[data-hub-native]').forEach(function (btn) {
      btn.addEventListener('click', function () {
        var m = members[Number(btn.dataset.hubNative)];
        if (!m || !m.invite_url || !navigator.share) return;
        navigator.share({
          title: t.shareTitle,
          text: buildShareMessage(m, prop, lang),
          url: m.invite_url,
        }).catch(function () {});
      });
    });

    container.querySelectorAll('[data-hub-qr]').forEach(function (btn) {
      btn.addEventListener('click', function () {
        var idx = btn.dataset.hubQr;
        var m = members[Number(idx)];
        var box = container.querySelector('[data-hub-qr-box="' + idx + '"]');
        var svgEl = container.querySelector('[data-hub-qr-svg="' + idx + '"]');
        if (!box || !svgEl || !m || !m.invite_url) return;
        var open = box.style.display === 'block';
        box.style.display = open ? 'none' : 'block';
        if (!open && global.CPQR && !svgEl.firstChild) {
          global.CPQR.render(svgEl, m.invite_url, { size: 176, margin: 3 });
        }
      });
    });

    if (allowManage) {
      var showMsg = function (idx, text, isErr) {
        var el = container.querySelector('[data-hub-msg="' + idx + '"]');
        if (!el) return;
        el.textContent = text;
        el.style.color = isErr ? '#b91c1c' : '#15803d';
        el.style.display = 'block';
      };

      container.querySelectorAll('[data-hub-act]').forEach(function (btn) {
        btn.addEventListener('click', async function () {
          var idx = Number(btn.dataset.idx);
          var act = btn.dataset.hubAct;
          var m = members[idx];
          if (!m) return;
          if (act === 'edit-email') {
            var eb = container.querySelector('[data-hub-email-box="' + idx + '"]');
            if (eb) eb.style.display = eb.style.display === 'flex' ? 'none' : 'flex';
            return;
          }
          if (act === 'switch-primary' && (Number(m.open_count || 0) > 0 || Boolean(m.invite_url))) {
            var cb = container.querySelector('[data-hub-confirm-box="' + idx + '"]');
            var ct = container.querySelector('[data-hub-confirm-text="' + idx + '"]');
            if (cb && ct) {
              ct.textContent = Number(m.open_count || 0) > 0
                ? t.confirmOpened(Number(m.open_count))
                : t.confirmShared;
              cb.style.display = 'block';
              return;
            }
          }
          btn.disabled = true;
          try {
            var res = await opts.onAction(act, m);
            if (res && res.message) showMsg(idx, res.message, false);
          } catch (err) {
            showMsg(idx, (err && err.message) || t.actionFailed, true);
          } finally {
            btn.disabled = false;
          }
        });
      });

      container.querySelectorAll('[data-hub-confirm-no]').forEach(function (btn) {
        btn.addEventListener('click', function () {
          var cb = container.querySelector('[data-hub-confirm-box="' + btn.dataset.hubConfirmNo + '"]');
          if (cb) cb.style.display = 'none';
        });
      });

      container.querySelectorAll('[data-hub-confirm-yes]').forEach(function (btn) {
        btn.addEventListener('click', async function () {
          var idx = Number(btn.dataset.hubConfirmYes);
          var m = members[idx];
          var cb = container.querySelector('[data-hub-confirm-box="' + idx + '"]');
          if (cb) cb.style.display = 'none';
          if (!m) return;
          btn.disabled = true;
          try {
            var res = await opts.onAction('switch-primary', m);
            if (res && res.message) showMsg(idx, res.message, false);
          } catch (err) {
            showMsg(idx, (err && err.message) || t.actionFailed, true);
          } finally {
            btn.disabled = false;
          }
        });
      });

      container.querySelectorAll('[data-hub-email-save]').forEach(function (btn) {
        btn.addEventListener('click', async function () {
          var idx = Number(btn.dataset.hubEmailSave);
          var m = members[idx];
          var inp = container.querySelector('[data-hub-email-input="' + idx + '"]');
          var email = inp ? inp.value.trim() : '';
          if (!m || !email) { showMsg(idx, t.invalidEmail, true); return; }
          btn.disabled = true;
          try {
            var res = await opts.onAction('update-email', m, { email: email });
            if (res && res.message) showMsg(idx, res.message, false);
          } catch (err) {
            showMsg(idx, (err && err.message) || t.emailUpdateFailed, true);
          } finally {
            btn.disabled = false;
          }
        });
      });
    }
  }

  global.CPHouseholdShare = {
    renderHub: renderHub,
    buildSmsHref: buildSmsHref,
    buildWhatsAppHref: buildWhatsAppHref,
    buildHandoffUrl: buildHandoffUrl,
    copyText: copyText,
  };
})(typeof window !== 'undefined' ? window : globalThis);
