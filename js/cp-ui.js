/* ============================================================
 * cp-ui.js — Shared UI helpers for ALL pages (dashboards + public)
 *   CP.UI.toast(msg, opts)        – transient bottom toast (ds-toast styling, dashboards)
 *   CP.UI.empty(el, opts)         – render empty-state
 *   CP.UI.skeleton(el, n)         – render skeleton loaders
 *   CP.UI.badge(status)           – consistent status pill HTML
 *   CP.UI.safeAvatar(name, opts)  – initials avatar, null-safe
 *   CP.UI.fmtDate(d)              – locale date, null-safe
 *   CP.UI.fmtMoney(n)             – USD formatter, null-safe
 *   CP.UI.fmtPhone(p)             – US phone formatter, null-safe
 *   CP.UI.esc(s)                  – HTML-escape, null-safe
 *
 * Public-page legacy helpers (added in v2 for issue #16 dedup):
 *   window.showToast(msg, type)   – legacy public-page toast (#toastContainer + .toast.{type} + FA icons)
 *                                   Used by index.html, listings.html, property.html.
 *   window.setupScrollTop()       – wires #scrollTopBtn to a smooth scroll-to-top
 *
 * Self-contained, no module imports — load via classic <script>.
 * Pairs with css/cp-design.css for visuals (was dashboard-system.css pre-Phase 2).
 * ========================================================== */
(function () {
  'use strict';

  window.CP = window.CP || {};
  if (window.CP.UI && window.CP.UI.__v >= 2) return; // idempotent

  // --- esc / formatters -------------------------------------
  function esc(s) {
    return String(s == null ? '' : s).replace(/[&<>"']/g, function (c) {
      return ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c];
    });
  }
  function fmtDate(d) {
    if (!d) return '—';
    try {
      var dt = (d instanceof Date) ? d : new Date(d);
      if (isNaN(dt.getTime())) return '—';
      return dt.toLocaleDateString('en-US', { month: 'short', day: 'numeric', year: 'numeric' });
    } catch (_) { return '—'; }
  }
  function fmtMoney(n) {
    if (n == null || n === '' || isNaN(Number(n))) return '—';
    try {
      return new Intl.NumberFormat('en-US', { style: 'currency', currency: 'USD', maximumFractionDigits: 0 }).format(Number(n));
    } catch (_) { return '$' + Number(n).toFixed(0); }
  }
  function fmtPhone(p) {
    if (!p) return '—';
    var d = String(p).replace(/\D/g, '');
    if (d.length === 11 && d[0] === '1') d = d.slice(1);
    if (d.length !== 10) return String(p);
    return '(' + d.slice(0, 3) + ') ' + d.slice(3, 6) + '-' + d.slice(6);
  }

  // --- badge -------------------------------------------------
  // Map a status string to a .ds-badge variant with consistent labels.
  function badge(status) {
    var s = String(status || 'pending').toLowerCase();
    var map = {
      pending:    'warning',
      submitted:  'info',
      approved:   'success',
      active:     'success',
      signed:     'success',
      paid:       'success',
      confirmed:  'success',
      denied:     'danger',
      rejected:   'danger',
      failed:     'danger',
      cancelled:  'danger',
      waitlisted: 'purple',
      draft:      'neutral',
      archived:   'neutral',
      sent:       'info',
      review:     'warning',
    };
    var variant = map[s] || 'neutral';
    return '<span class="ds-badge ds-badge--' + variant + '">' + esc(s) + '</span>';
  }

  // --- safeAvatar -------------------------------------------
  // Returns initials avatar HTML; never crashes on null/empty input.
  function safeAvatar(name, opts) {
    opts = opts || {};
    var size = opts.size || 36;
    var clean = String(name == null ? '' : name).trim();
    var initials = '?';
    if (clean) {
      var parts = clean.split(/\s+/).filter(Boolean);
      initials = (parts[0][0] || '') + (parts.length > 1 ? (parts[parts.length - 1][0] || '') : '');
      initials = initials.toUpperCase() || '?';
    }
    // Deterministic color from name
    var hue = 0; for (var i = 0; i < clean.length; i++) hue = (hue + clean.charCodeAt(i) * 7) % 360;
    var bg = 'hsl(' + hue + ', 60%, 92%)';
    var fg = 'hsl(' + hue + ', 55%, 30%)';
    return '<span aria-hidden="true" style="display:inline-flex;align-items:center;justify-content:center;'
      + 'width:' + size + 'px;height:' + size + 'px;border-radius:50%;'
      + 'background:' + bg + ';color:' + fg + ';font-weight:700;font-size:' + Math.round(size * 0.4) + 'px;'
      + 'flex:0 0 auto">' + esc(initials) + '</span>';
  }

  // --- skeleton ---------------------------------------------
  function skeleton(target, rows) {
    var el = (typeof target === 'string') ? document.querySelector(target) : target;
    if (!el) return;
    var n = Math.max(1, rows || 3);
    var html = '';
    for (var i = 0; i < n; i++) {
      html += '<div class="ds-skeleton ds-skeleton--title"></div>'
           +  '<div class="ds-skeleton ds-skeleton--text"></div>'
           +  '<div class="ds-skeleton ds-skeleton--text" style="width:80%"></div>';
    }
    el.innerHTML = html;
  }

  // --- empty state ------------------------------------------
  function empty(target, opts) {
    var el = (typeof target === 'string') ? document.querySelector(target) : target;
    if (!el) return;
    opts = opts || {};
    var icon  = opts.icon  || 'fa-inbox';
    var title = opts.title || 'Nothing here yet';
    var sub   = opts.sub   || '';
    var cta   = opts.cta;
    var ctaHtml = '';
    if (cta && cta.href) {
      ctaHtml = '<a class="ds-btn ds-btn--primary ds-btn--sm" href="' + esc(cta.href) + '">' + esc(cta.label || 'Get started') + '</a>';
    }
    el.innerHTML =
      '<div class="ds-empty">'
      + '<div class="ds-empty__icon"><i class="fas ' + esc(icon) + '"></i></div>'
      + '<div class="ds-empty__title">' + esc(title) + '</div>'
      + (sub ? '<div class="ds-empty__sub">' + esc(sub) + '</div>' : '')
      + ctaHtml
      + '</div>';
  }

  // --- toast -------------------------------------------------
  function toast(msg, opts) {
    opts = opts || {};
    var host = document.getElementById('ds-toast-host');
    if (!host) {
      host = document.createElement('div');
      host.id = 'ds-toast-host';
      host.className = 'ds-toast-host';
      host.setAttribute('role', 'status');
      host.setAttribute('aria-live', 'polite');
      document.body.appendChild(host);
    }
    var el = document.createElement('div');
    el.className = 'ds-toast' + (opts.type ? ' ds-toast--' + opts.type : '');
    el.textContent = String(msg == null ? '' : msg);
    host.appendChild(el);
    requestAnimationFrame(function () { el.classList.add('is-in'); });
    var dur = opts.duration || (opts.type === 'error' ? 5000 : 3200);
    setTimeout(function () {
      el.classList.remove('is-in');
      setTimeout(function () { el.remove(); }, 220);
    }, dur);
  }

  // --- legacy public-page toast (issue #16 dedup) -----------
  // Mirrors the inline showToast that used to live in property.html /
  // listings.html / index.html. Uses #toastContainer + .toast.{type} +
  // FontAwesome icons so the existing public CSS (.toast / .toast.success
  // / .toast.error / .toast.info) keeps working unchanged. Pages without
  // #toastContainer fall back to the dashboard CP.UI.toast above so the
  // helper is safe on any page.
  function showToast(msg, type) {
    type = type || 'info';
    var c = document.getElementById('toastContainer');
    if (!c) return toast(msg, { type: (type === 'error' ? 'error' : (type === 'success' ? 'success' : '')) });
    var t = document.createElement('div');
    t.className = 'toast ' + type;
    var icons = { success: 'check-circle', error: 'exclamation-circle', info: 'info-circle' };
    t.innerHTML = '<i class="fas fa-' + (icons[type] || 'info-circle') + '"></i> ' + msg;
    c.appendChild(t);
    var duration = (type === 'error') ? 5000 : 3200;
    setTimeout(function () {
      t.style.opacity = '0';
      t.style.transform = 'translateY(6px) scale(0.97)';
      t.style.transition = 'all 280ms';
      setTimeout(function () { t.remove(); }, 280);
    }, duration);
  }

  // --- legacy public-page scroll-top button (issue #16 dedup) -----
  // Wires #scrollTopBtn to a smooth scroll-to-top, with a .visible class
  // toggled at >400px scroll depth. No-op if the button isn't on the page.
  function setupScrollTop() {
    var btn = document.getElementById('scrollTopBtn');
    if (!btn) return;
    window.addEventListener('scroll', function () {
      btn.classList.toggle('visible', window.scrollY > 400);
    }, { passive: true });
    btn.addEventListener('click', function () {
      window.scrollTo({ top: 0, behavior: 'smooth' });
    });
  }

  // --- propertyUrl --------------------------------------------------
  // Returns the canonical destination: /property.html?id=PROPERTY_UUID
  // Accepts a property object (with id or property_id) or a raw ID string.
  function propertyUrl(p) {
    if (!p) return '/listings.html';
    var id = (typeof p === 'object') ? (p.id || p.property_id) : p;
    if (!id) return '/listings.html';
    return '/property.html?id=' + encodeURIComponent(String(id));
  }

  // --- Network Tier & Resilience Helpers (Weak/Slow Signal Support) ---
  function getNetworkTier() {
    if (typeof navigator !== 'undefined' && navigator.onLine === false) return 'offline';
    try {
      var c = navigator.connection || navigator.mozConnection || navigator.webkitConnection;
      if (!c) return 'fast';
      if (c.saveData) return 'slow';
      var eff = String(c.effectiveType || '').toLowerCase();
      if (eff === 'slow-2g' || eff === '2g') return 'slow';
      if (eff === '3g') return 'medium';
      if (typeof c.downlink === 'number' && c.downlink > 0) {
        if (c.downlink < 0.75) return 'slow';
        if (c.downlink < 2.2) return 'medium';
      }
      if (typeof c.rtt === 'number' && c.rtt > 650) return 'slow';
      if (typeof c.rtt === 'number' && c.rtt > 300) return 'medium';
    } catch (_) {}
    return 'fast';
  }

  function appendRetryParam(rawUrl, attempt) {
    if (!rawUrl || /^data:|^blob:/i.test(rawUrl)) return rawUrl;
    try {
      var u = new URL(rawUrl, location.origin);
      u.searchParams.set('_cpr', String(attempt));
      return u.toString();
    } catch (_) {
      var sep = rawUrl.indexOf('?') === -1 ? '?' : '&';
      return rawUrl.replace(/([?&])_cpr=\d+&?/g, '$1').replace(/[?&]$/, '') + sep + '_cpr=' + attempt;
    }
  }

  var _failedImages = new Set();

  function retryImageElement(img, isOnlineRecovery) {
    if (!img || img.tagName !== 'IMG') return;
    if (img.dataset.cpManualRetry === '1' || img.classList.contains('sniper-card-img') || img.id === 'zoom-img') return;

    var curSrc = img.getAttribute('src') || '';
    if (!curSrc && !img.dataset.cpOrigSrc) return;
    if (curSrc.indexOf('/assets/placeholder-property.jpg') !== -1 && !isOnlineRecovery) return;

    if (!img.dataset.cpOrigSrc) {
      img.dataset.cpOrigSrc = curSrc;
      if (img.getAttribute('srcset')) img.dataset.cpOrigSrcset = img.getAttribute('srcset');
    }

    var attempts = parseInt(img.dataset.cpRetries || '0', 10);
    if (isOnlineRecovery) attempts = 0;

    var maxRetries = 3;
    if (attempts < maxRetries && img.dataset.cpOrigSrc) {
      var nextAttempt = attempts + 1;
      img.dataset.cpRetries = String(nextAttempt);
      _failedImages.add(img);
      var delay = isOnlineRecovery ? (120 + Math.random() * 250) : (Math.min(4500, 750 * Math.pow(2, attempts)) + Math.random() * 250);
      clearTimeout(Number(img.dataset.cpRetryTimer || 0));
      var timerId = setTimeout(function () {
        if (!document.body || !document.body.contains(img)) {
          _failedImages.delete(img);
          return;
        }
        if (navigator.onLine === false) return; // Wait for 'online' event
        if (img.dataset.cpOrigSrcset) img.setAttribute('srcset', img.dataset.cpOrigSrcset);
        img.src = appendRetryParam(img.dataset.cpOrigSrc, nextAttempt);
      }, delay);
      img.dataset.cpRetryTimer = String(timerId);
      return;
    }

    // All retries exhausted — apply placeholder only for property/public card images
    var isPropMedia = img.closest('.property-card-img, .map-popup-card, .gallery-main, .gallery-grid, [data-cp-prop-img]') ||
      (document.body && document.body.dataset.portal === 'public' && !img.closest('.nav-logo, .footer-logo'));
    img.classList.add('cp-img-loaded');
    if (isPropMedia && img.getAttribute('src') !== '/assets/placeholder-property.jpg') {
      img.dataset.cpPlaceholderShown = '1';
      img.removeAttribute('srcset');
      img.src = '/assets/placeholder-property.jpg';
      _failedImages.add(img);
    }
  }

  function installResilientImages() {
    if (window.__CP_IMG_RETRY_BOUND__) return;
    window.__CP_IMG_RETRY_BOUND__ = true;

    document.addEventListener('load', function (e) {
      var t = e.target;
      if (!t || t.tagName !== 'IMG') return;
      if (t.dataset.cpPlaceholderShown !== '1') {
        _failedImages.delete(t);
        delete t.dataset.cpRetries;
      }
      t.classList.add('cp-img-loaded');
    }, true);

    document.addEventListener('error', function (e) {
      var t = e.target;
      if (!t || t.tagName !== 'IMG') return;
      retryImageElement(t, false);
    }, true);

    window.addEventListener('online', function () {
      var list = Array.from(_failedImages);
      list.forEach(function (img) {
        if (!document.body || !document.body.contains(img)) {
          _failedImages.delete(img);
          return;
        }
        delete img.dataset.cpPlaceholderShown;
        img.classList.remove('cp-img-loaded');
        retryImageElement(img, true);
      });
    });
  }

  function registerServiceWorker() {
    if (window.__CP_SW_REGISTERED__ || !('serviceWorker' in navigator)) return;
    window.__CP_SW_REGISTERED__ = true;
    var doReg = function () {
      navigator.serviceWorker.register('/sw.js', { scope: '/' }).catch(function () {});
    };
    if (document.readyState === 'complete') doReg();
    else window.addEventListener('load', doReg, { once: true });
  }

  installResilientImages();
  registerServiceWorker();

  // --- Non-blocking in-app dialog & link helpers -------------------------
  function _ensureDialogStyles() {
    if (document.getElementById('cp-ui-dialog-styles')) return;
    var s = document.createElement('style');
    s.id = 'cp-ui-dialog-styles';
    s.textContent =
      '.cp-dialog-backdrop{position:fixed;inset:0;z-index:100000;background:rgba(15,23,42,.62);backdrop-filter:blur(3px);display:flex;align-items:center;justify-content:center;padding:20px}' +
      '.cp-dialog-card{background:var(--surface,#fff);color:var(--text,#0f172a);border:1px solid var(--border,#e2e8f0);border-radius:14px;max-width:440px;width:100%;padding:24px;box-shadow:0 24px 60px rgba(0,0,0,.28);font-family:inherit}' +
      '.cp-dialog-title{margin:0 0 8px;font-size:1.05rem;font-weight:700;color:var(--text,#0f172a)}' +
      '.cp-dialog-msg{margin:0 0 18px;font-size:.9rem;line-height:1.55;color:var(--muted,#475569);white-space:pre-line}' +
      '.cp-dialog-input,.cp-dialog-select{width:100%;box-sizing:border-box;padding:10px 12px;border-radius:8px;border:1.5px solid var(--border,#cbd5e1);background:var(--bg,#fff);color:var(--text,#0f172a);font-size:.92rem;margin-bottom:18px;font-family:inherit}' +
      '.cp-dialog-actions{display:flex;justify-content:flex-end;gap:10px}' +
      '.cp-dialog-btn{border-radius:8px;padding:9px 16px;font-size:.86rem;font-weight:600;cursor:pointer;border:1px solid transparent}' +
      '.cp-dialog-btn--cancel{background:transparent;border-color:var(--border,#cbd5e1);color:var(--text,#334155)}' +
      '.cp-dialog-btn--ok{background:#0d2137;color:#fff}' +
      '.cp-dialog-btn--danger{background:#dc2626;color:#fff}';
    document.head.appendChild(s);
  }

  function confirmDialog(message, opts) {
    opts = opts || {};
    return new Promise(function (resolve) {
      _ensureDialogStyles();
      var prev = document.getElementById('_cpUiDialogOverlay');
      if (prev) prev.remove();

      var bd = document.createElement('div');
      bd.id = '_cpUiDialogOverlay';
      bd.className = 'cp-dialog-backdrop';
      bd.setAttribute('role', 'dialog');
      bd.setAttribute('aria-modal', 'true');

      var card = document.createElement('div');
      card.className = 'cp-dialog-card';
      if (opts.title) {
        var h = document.createElement('h3');
        h.className = 'cp-dialog-title';
        h.textContent = opts.title;
        card.appendChild(h);
      }
      var p = document.createElement('p');
      p.className = 'cp-dialog-msg';
      p.textContent = String(message || 'Are you sure?');
      card.appendChild(p);

      var actions = document.createElement('div');
      actions.className = 'cp-dialog-actions';
      var cancelBtn = document.createElement('button');
      cancelBtn.type = 'button';
      cancelBtn.className = 'cp-dialog-btn cp-dialog-btn--cancel';
      cancelBtn.textContent = opts.cancelLabel || 'Cancel';

      var okBtn = document.createElement('button');
      okBtn.type = 'button';
      okBtn.className = 'cp-dialog-btn ' + (opts.danger ? 'cp-dialog-btn--danger' : 'cp-dialog-btn--ok');
      okBtn.textContent = opts.confirmLabel || 'Confirm';

      actions.appendChild(cancelBtn);
      actions.appendChild(okBtn);
      card.appendChild(actions);
      bd.appendChild(card);
      document.body.appendChild(bd);

      var done = function (val) {
        document.removeEventListener('keydown', onKey);
        bd.remove();
        resolve(val);
      };
      var onKey = function (e) { if (e.key === 'Escape') done(false); };
      document.addEventListener('keydown', onKey);
      cancelBtn.addEventListener('click', function () { done(false); });
      okBtn.addEventListener('click', function () { done(true); });
      bd.addEventListener('click', function (e) { if (e.target === bd) done(false); });
      okBtn.focus();
    });
  }

  function promptDialog(messageOrOpts, defaultValue) {
    var opts = (typeof messageOrOpts === 'object' && messageOrOpts !== null)
      ? messageOrOpts
      : { message: messageOrOpts, defaultValue: defaultValue };
    return new Promise(function (resolve) {
      _ensureDialogStyles();
      var prev = document.getElementById('_cpUiDialogOverlay');
      if (prev) prev.remove();

      var bd = document.createElement('div');
      bd.id = '_cpUiDialogOverlay';
      bd.className = 'cp-dialog-backdrop';
      bd.setAttribute('role', 'dialog');
      bd.setAttribute('aria-modal', 'true');

      var card = document.createElement('form');
      card.className = 'cp-dialog-card';
      if (opts.title) {
        var h = document.createElement('h3');
        h.className = 'cp-dialog-title';
        h.textContent = opts.title;
        card.appendChild(h);
      }
      if (opts.message) {
        var p = document.createElement('p');
        p.className = 'cp-dialog-msg';
        p.textContent = String(opts.message);
        card.appendChild(p);
      }

      var field;
      if (Array.isArray(opts.options) && opts.options.length) {
        field = document.createElement('select');
        field.className = 'cp-dialog-select';
        opts.options.forEach(function (opt) {
          var o = document.createElement('option');
          if (typeof opt === 'object') {
            o.value = String(opt.value);
            o.textContent = String(opt.label);
          } else {
            o.value = String(opt);
            o.textContent = String(opt);
          }
          field.appendChild(o);
        });
        if (opts.defaultValue != null) field.value = String(opts.defaultValue);
      } else {
        field = document.createElement('input');
        field.type = 'text';
        field.className = 'cp-dialog-input';
        field.placeholder = opts.placeholder || '';
        field.value = opts.defaultValue != null ? String(opts.defaultValue) : '';
      }
      card.appendChild(field);

      var actions = document.createElement('div');
      actions.className = 'cp-dialog-actions';
      var cancelBtn = document.createElement('button');
      cancelBtn.type = 'button';
      cancelBtn.className = 'cp-dialog-btn cp-dialog-btn--cancel';
      cancelBtn.textContent = opts.cancelLabel || 'Cancel';

      var okBtn = document.createElement('button');
      okBtn.type = 'submit';
      okBtn.className = 'cp-dialog-btn cp-dialog-btn--ok';
      okBtn.textContent = opts.confirmLabel || 'Submit';

      actions.appendChild(cancelBtn);
      actions.appendChild(okBtn);
      card.appendChild(actions);
      bd.appendChild(card);
      document.body.appendChild(bd);

      var done = function (val) {
        document.removeEventListener('keydown', onKey);
        bd.remove();
        resolve(val);
      };
      var onKey = function (e) { if (e.key === 'Escape') done(null); };
      document.addEventListener('keydown', onKey);
      cancelBtn.addEventListener('click', function () { done(null); });
      bd.addEventListener('click', function (e) { if (e.target === bd) done(null); });
      card.addEventListener('submit', function (e) {
        e.preventDefault();
        done(field.value);
      });
      field.focus();
      if (field.select) field.select();
    });
  }

  function openUrl(url, newTab) {
    if (!url) return;
    if (newTab === false) {
      window.location.assign(url);
      return;
    }
    var a = document.createElement('a');
    a.href = url;
    a.target = '_blank';
    a.rel = 'noopener noreferrer';
    a.style.display = 'none';
    document.body.appendChild(a);
    a.click();
    a.remove();
  }

  window.CP.UI = Object.assign(window.CP.UI || {}, {
    __v: 3,
    esc: esc, fmtDate: fmtDate, fmtMoney: fmtMoney, fmtPhone: fmtPhone,
    badge: badge, safeAvatar: safeAvatar,
    skeleton: skeleton, empty: empty, toast: toast,
    showToast: showToast, setupScrollTop: setupScrollTop,
    confirm: confirmDialog, prompt: promptDialog, openUrl: openUrl,
    propertyUrl: propertyUrl,
    getNetworkTier: getNetworkTier,
    retryImageElement: retryImageElement
  });

  // Expose the legacy public-page helpers as bare globals so existing
  // call-sites in index.html / listings.html / property.html (and the
  // extracted js/property.js) keep working without any rewrite.
  window.showToast = showToast;
  window.setupScrollTop = setupScrollTop;
})();
