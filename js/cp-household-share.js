/**
 * cp-household-share.js — Shared Share Hub UI helper for household member invites.
 * Supports Copy Link, pre-filled Text (sms:), WhatsApp/Native Share, offline QR code,
 * Hand Device Privately (?handoff=1), and optional Edit Email / Resend / Rotate controls.
 */
(function (global) {
  'use strict';

  function esc(s) {
    return String(s == null ? '' : s)
      .replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;').replace(/'/g, '&#39;');
  }

  function isIos() {
    return /iPad|iPhone|iPod/.test(navigator.userAgent || '');
  }

  function buildShareMessage(member, propertyAddress) {
    var name = member.first_name || member.name || 'Hi';
    var prop = propertyAddress ? (' for ' + propertyAddress) : '';
    return 'Hi ' + name + ', please complete your private portion of our Choice Properties rental application' + prop + ' using this link: ' + member.invite_url;
  }

  function buildSmsHref(member, propertyAddress) {
    var body = encodeURIComponent(buildShareMessage(member, propertyAddress));
    var sep = isIos() ? '&' : '?';
    var phone = String(member.phone || '').replace(/[^\d+]/g, '');
    return 'sms:' + phone + sep + 'body=' + body;
  }

  function buildWhatsAppHref(member, propertyAddress) {
    return 'https://wa.me/?text=' + encodeURIComponent(buildShareMessage(member, propertyAddress));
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

  function linkStatusBadge(member) {
    var st = member.link_state || (member.screening_consent ? 'completed' : (member.open_count > 0 ? 'opened' : 'not_opened'));
    if (st === 'completed') return { cls: 'background:#dcfce7;color:#166534;border:1px solid #86efac', text: 'Completed & Consented' };
    if (st === 'expired') return { cls: 'background:#fee2e2;color:#991b1b;border:1px solid #fca5a5', text: 'Link Expired' };
    if (st === 'opened') return { cls: 'background:#dbeafe;color:#1e40af;border:1px solid #93c5fd', text: 'Opened (' + (Number(member.open_count) || 1) + 'x)' };
    if (st === 'not_sent') return { cls: 'background:#f1f5f9;color:#475569;border:1px solid #cbd5e1', text: 'Link Needed' };
    return { cls: 'background:#fef3c7;color:#92400e;border:1px solid #fcd34d', text: 'Not Opened Yet' };
  }

  /**
   * Renders a clean, self-contained Share Hub inside `container`.
   * opts: { members, propertyAddress, onAction?(action, member, extra) }
   */
  function renderHub(container, opts) {
    if (!container) return;
    opts = opts || {};
    var members = Array.isArray(opts.members) ? opts.members : [];
    if (!members.length) {
      container.innerHTML = '';
      return;
    }
    var prop = opts.propertyAddress || '';
    var allowManage = typeof opts.onAction === 'function';
    var btnStyle = 'display:inline-flex;align-items:center;justify-content:center;gap:5px;padding:7px 11px;border-radius:8px;border:1px solid #cbd5e1;background:#fff;color:#0f172a;font-size:12px;font-weight:600;text-decoration:none;cursor:pointer;line-height:1.2;font-family:inherit';
    var primaryBtnStyle = 'display:inline-flex;align-items:center;justify-content:center;gap:5px;padding:7px 11px;border-radius:8px;border:1px solid #1d4ed8;background:#1d4ed8;color:#fff;font-size:12px;font-weight:600;text-decoration:none;cursor:pointer;line-height:1.2;font-family:inherit';

    var cards = members.map(function (m, idx) {
      var badge = linkStatusBadge(m);
      var url = m.invite_url || '';
      var done = m.screening_consent === true || m.link_state === 'completed';
      var showShare = !done && Boolean(url);
      var roleText = m.role_label || m.role || 'Co-Applicant';
      var emailLine = m.email ? (' · ' + esc(m.email)) : '';

      var actionsHtml = '';
      if (showShare) {
        actionsHtml += '<div style="display:flex;flex-wrap:wrap;gap:6px;margin-top:10px">'
          + '<button type="button" data-hub-copy="' + idx + '" style="' + primaryBtnStyle + '">Copy Link</button>'
          + '<a href="' + esc(buildSmsHref(m, prop)) + '" style="' + btnStyle + '">Text (SMS)</a>'
          + (typeof navigator.share === 'function'
              ? '<button type="button" data-hub-native="' + idx + '" style="' + btnStyle + '">Share</button>'
              : '<a href="' + esc(buildWhatsAppHref(m, prop)) + '" target="_blank" rel="noopener" style="' + btnStyle + '">WhatsApp</a>')
          + '<button type="button" data-hub-qr="' + idx + '" style="' + btnStyle + '">QR Code</button>'
          + '<a href="' + esc(buildHandoffUrl(url)) + '" style="' + btnStyle + '">Hand Off Privately</a>'
          + '</div>'
          + '<div data-hub-qr-box="' + idx + '" style="display:none;margin-top:10px;padding:12px;border:1px solid #e2e8f0;border-radius:10px;background:#fff;text-align:center">'
          + '<div data-hub-qr-svg="' + idx + '" style="display:inline-block"></div>'
          + '<div style="font-size:11px;color:#475569;margin-top:6px">Scan with ' + esc(m.first_name || 'their') + '\'s phone camera to open privately.</div>'
          + '</div>';
      }

      var manageHtml = '';
      if (allowManage && !done) {
        manageHtml += '<div style="display:flex;flex-wrap:wrap;gap:6px;margin-top:8px;padding-top:8px;border-top:1px dashed #e2e8f0">'
          + (url ? '' : '<button type="button" data-hub-act="generate" data-idx="' + idx + '" style="' + primaryBtnStyle + '">Generate Link</button>')
          + '<button type="button" data-hub-act="resend" data-idx="' + idx + '" style="' + btnStyle + '">Resend Email</button>'
          + '<button type="button" data-hub-act="edit-email" data-idx="' + idx + '" style="' + btnStyle + '">Edit Email</button>'
          + '<button type="button" data-hub-act="rotate" data-idx="' + idx + '" style="' + btnStyle + '">New Link</button>'
          + (m.submission_method === 'invited'
              ? '<button type="button" data-hub-act="switch-primary" data-idx="' + idx + '" style="' + btnStyle + '">Switch to Primary Entry</button>'
              : '<button type="button" data-hub-act="switch-invited" data-idx="' + idx + '" style="' + btnStyle + '">Switch to Private Link</button>')
          + '</div>'
          + '<div data-hub-email-box="' + idx + '" style="display:none;margin-top:8px;gap:6px;flex-wrap:wrap;align-items:center">'
          + '<input type="email" data-hub-email-input="' + idx + '" value="' + esc(m.email || '') + '" placeholder="correct@email.com" style="flex:1;min-width:170px;padding:7px 10px;border:1px solid #cbd5e1;border-radius:8px;font-size:12px;color:#0f172a;background:#fff">'
          + '<button type="button" data-hub-email-save="' + idx + '" style="' + primaryBtnStyle + '">Save &amp; Send</button>'
          + '</div>'
          + '<div data-hub-confirm-box="' + idx + '" style="display:none;margin-top:8px;padding:8px 10px;border-radius:8px;background:#fffbeb;border:1px solid #fcd34d;font-size:11.5px;color:#92400e">'
          + '<div data-hub-confirm-text="' + idx + '" style="margin-bottom:6px"></div>'
          + '<div style="display:flex;gap:6px;flex-wrap:wrap">'
          + '<button type="button" data-hub-confirm-yes="' + idx + '" style="padding:5px 10px;border-radius:7px;border:1px solid #b45309;background:#b45309;color:#fff;font-size:11.5px;font-weight:600;cursor:pointer;font-family:inherit">Confirm Switch</button>'
          + '<button type="button" data-hub-confirm-no="' + idx + '" style="' + btnStyle + 'padding:5px 10px;font-size:11.5px">Cancel</button>'
          + '</div></div>'
          + '<div data-hub-msg="' + idx + '" style="font-size:11.5px;margin-top:6px;color:#475569;display:none"></div>';
      }

      return '<div style="border:1px solid #cbd5e1;border-radius:12px;padding:12px;background:#f8fafc;color:#0f172a;margin-top:8px">'
        + '<div style="display:flex;justify-content:space-between;align-items:flex-start;gap:8px;flex-wrap:wrap">'
        + '<div style="min-width:0"><div style="font-size:13.5px;font-weight:700;color:#0f172a">' + esc(m.name || m.first_name || 'Household Member') + '</div>'
        + '<div style="font-size:11.5px;color:#475569">' + esc(roleText) + emailLine + '</div></div>'
        + '<span style="font-size:11px;font-weight:700;padding:3px 9px;border-radius:999px;white-space:nowrap;' + badge.cls + '">' + esc(badge.text) + '</span>'
        + '</div>'
        + actionsHtml
        + manageHtml
        + '</div>';
    }).join('');

    container.innerHTML = cards;

    container.querySelectorAll('[data-hub-copy]').forEach(function (btn) {
      btn.addEventListener('click', function () {
        var m = members[Number(btn.dataset.hubCopy)];
        if (m && m.invite_url) copyText(m.invite_url, btn, 'Copy Link', 'Copied!');
      });
    });

    container.querySelectorAll('[data-hub-native]').forEach(function (btn) {
      btn.addEventListener('click', function () {
        var m = members[Number(btn.dataset.hubNative)];
        if (!m || !m.invite_url || !navigator.share) return;
        navigator.share({
          title: 'Choice Properties Application Link',
          text: buildShareMessage(m, prop),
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
                ? 'This member already opened their private link (' + Number(m.open_count) + 'x). Switch to Primary Entry anyway?'
                : 'An active private link was already shared for this member. Switch to Primary Entry anyway?';
              cb.style.display = 'block';
              return;
            }
          }
          btn.disabled = true;
          try {
            var res = await opts.onAction(act, m);
            if (res && res.message) showMsg(idx, res.message, false);
          } catch (err) {
            showMsg(idx, (err && err.message) || 'Action failed.', true);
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
            showMsg(idx, (err && err.message) || 'Action failed.', true);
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
          if (!m || !email) { showMsg(idx, 'Enter a valid email address.', true); return; }
          btn.disabled = true;
          try {
            var res = await opts.onAction('update-email', m, { email: email });
            if (res && res.message) showMsg(idx, res.message, false);
          } catch (err) {
            showMsg(idx, (err && err.message) || 'Could not update email.', true);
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
