// =====================================================================
// Choice Properties — Real-Time Application Stage & Friction Tracker
// Zero-dependency client SDK for /apply/start.html & /apply/index.html.
//
// Privacy Contract:
//   • NEVER reads, buffers, or transmits SSN, Gov ID numbers, DOB, bank/card
//     values, passwords, CSRF tokens, or raw uploaded file blobs.
//   • Only tracks stage progression, timing, safe field keys, validation error
//     reasons, device/source context, and voluntary name/email/phone snapshot.
//   • Non-blocking: any network error fails silently without hurting UX.
// =====================================================================
(function () {
  'use strict';

  var STORAGE_KEY = 'cp_app_session_id';
  var STARTED_KEY = 'cp_app_session_started';
  var SENSITIVE_RE = /(ssn|social.?security|gov.*id|id.?num|driver.?licen|passport|itin|dob|birth|bank|routing|account.?num|card.?num|cvv|cvc|pin|password|secret|csrf|token|base64|_docfile)/i;

  function genSessionId() {
    if (window.crypto && typeof window.crypto.randomUUID === 'function') {
      return 'ses_' + window.crypto.randomUUID().replace(/-/g, '');
    }
    return 'ses_' + Date.now().toString(36) + '_' + Math.random().toString(36).slice(2, 14);
  }

  function getOrCreateSessionId(forceNew) {
    try {
      var existing = localStorage.getItem(STORAGE_KEY);
      if (!forceNew && existing && /^[A-Za-z0-9_-]{12,128}$/.test(existing)) {
        return existing;
      }
      var next = genSessionId();
      localStorage.setItem(STORAGE_KEY, next);
      localStorage.setItem(STARTED_KEY, String(Date.now()));
      return next;
    } catch (_) {
      return genSessionId();
    }
  }

  function detectDevice() {
    var ua = navigator.userAgent || '';
    var w = window.innerWidth || screen.width || 1200;
    var device = 'desktop';
    if (/iPad|Tablet|PlayBook|Silk/i.test(ua) || (w >= 640 && w <= 1024 && /Android/i.test(ua))) {
      device = 'tablet';
    } else if (/Mobi|Android|iPhone|iPod/i.test(ua) || w < 640) {
      device = 'mobile';
    }
    var browser = 'Other';
    if (/Edg\//i.test(ua)) browser = 'Edge';
    else if (/OPR\//i.test(ua)) browser = 'Opera';
    else if (/CriOS|Chrome\//i.test(ua)) browser = 'Chrome';
    else if (/FxiOS|Firefox\//i.test(ua)) browser = 'Firefox';
    else if (/Safari\//i.test(ua)) browser = 'Safari';
    var os = 'Other';
    if (/iPhone|iPad|iPod/i.test(ua)) os = 'iOS';
    else if (/Android/i.test(ua)) os = 'Android';
    else if (/Mac OS X/i.test(ua)) os = 'macOS';
    else if (/Windows/i.test(ua)) os = 'Windows';
    else if (/Linux/i.test(ua)) os = 'Linux';
    return {
      device_type: device,
      browser: browser,
      os: os,
      viewport: Math.round(window.innerWidth || 0) + 'x' + Math.round(window.innerHeight || 0),
    };
  }

  function getRefDomain() {
    try {
      if (!document.referrer) return null;
      var u = new URL(document.referrer);
      if (u.hostname === location.hostname) return 'internal';
      return u.hostname.slice(0, 120);
    } catch (_) {
      return null;
    }
  }

  function readPropertyContext() {
    var params = new URLSearchParams(window.location.search);
    var hashParams = new URLSearchParams((window.location.hash || '').slice(1));
    var stored = null;
    try {
      var raw = sessionStorage.getItem('cp_property_context');
      if (raw) stored = JSON.parse(raw);
    } catch (_) {}

    var shareToken = hashParams.get('share') || params.get('share') || (stored && stored.share_token) || '';
    var isPrivate = params.get('pp') === '1'
      || Boolean(shareToken)
      || Boolean(stored && stored.status === 'private_placement')
      || (function () { try { return sessionStorage.getItem('cp_is_private_placement') === '1'; } catch (_) { return false; } })();
    var isResume = Boolean(params.get('resume'));
    var source = isResume ? 'resume' : (isPrivate ? 'private_share' : ((params.get('id') || (stored && stored.id)) ? 'public' : 'direct'));

    return {
      property_id: params.get('id') || (stored && stored.id) || null,
      property_address: params.get('addr') || params.get('pn') || (stored && (stored.address || stored.title)) || null,
      property_city: params.get('city') || (stored && stored.city) || null,
      property_state: params.get('state') || (stored && stored.state) || null,
      is_private_placement: isPrivate,
      share_source: source,
      utm_source: params.get('utm_source') || null,
      utm_medium: params.get('utm_medium') || null,
      utm_campaign: params.get('utm_campaign') || null,
      draft_token: params.get('resume') || null,
    };
  }

  function getEndpoint() {
    var cfg = window.CP_CONFIG || {};
    if (!cfg.SUPABASE_URL) return '';
    return String(cfg.SUPABASE_URL).replace(/\/$/, '') + '/functions/v1/track-application-event';
  }

  function sanitizeFieldKey(el) {
    if (!el) return null;
    var raw = el.getAttribute && (el.getAttribute('name') || el.id || el.getAttribute('data-field'));
    if (!raw) return null;
    var clean = String(raw).trim().slice(0, 80);
    if (!clean || SENSITIVE_RE.test(clean)) return null;
    return clean;
  }

  function sanitizeReason(msg) {
    if (!msg) return null;
    return String(msg)
      .replace(/[A-Z0-9._%+-]+@[A-Z0-9.-]+\.[A-Z]{2,}/gi, '[email]')
      .replace(/\b\d{6,}\b/g, '[number]')
      .replace(/\s+/g, ' ')
      .trim()
      .slice(0, 160);
  }

  function createTracker() {
    var sessionId = getOrCreateSessionId(false);
    var device = detectDevice();
    var ctx = readPropertyContext();
    var queue = [];
    var flushTimer = null;
    var heartbeatTimer = null;
    var currentStep = /\/start(\.html)?$/i.test(location.pathname) ? 0 : 1;
    var stepEnteredAt = Date.now();
    var stepTimings = {};
    var touchedOnce = {};
    var interactedOnce = {};
    var startTs = Date.now();
    try {
      var savedStart = Number(localStorage.getItem(STARTED_KEY));
      if (Number.isFinite(savedStart) && savedStart > 0 && Date.now() - savedStart < 7 * 86400 * 1000) {
        startTs = savedStart;
      }
    } catch (_) {}
    var activeMsBase = 0;
    var submitted = false;
    var locale = (document.documentElement.lang || '').toLowerCase().startsWith('es') ? 'es' : 'en';
    var contactCache = { applicant_name: null, applicant_email: null, applicant_phone: null };
    var extraMeta = {};

    function snapshotSession(override) {
      // Accumulate current step active time
      var now = Date.now();
      if (!document.hidden && !submitted) {
        var elapsed = Math.max(0, Math.min(now - stepEnteredAt, 30 * 60 * 1000));
        stepTimings[String(currentStep)] = (stepTimings[String(currentStep)] || 0) + elapsed;
        stepEnteredAt = now;
        activeMsBase += elapsed;
      }
      var freshCtx = readPropertyContext();
      var base = {
        property_id: freshCtx.property_id || ctx.property_id,
        property_address: freshCtx.property_address || ctx.property_address,
        property_city: freshCtx.property_city || ctx.property_city,
        property_state: freshCtx.property_state || ctx.property_state,
        is_private_placement: freshCtx.is_private_placement || ctx.is_private_placement,
        share_source: freshCtx.share_source || ctx.share_source,
        draft_token: extraMeta.draft_token || freshCtx.draft_token || ctx.draft_token,
        locale: locale,
        device_type: device.device_type,
        browser: device.browser,
        os: device.os,
        viewport: device.viewport,
        referrer_domain: getRefDomain(),
        utm_source: ctx.utm_source,
        utm_medium: ctx.utm_medium,
        utm_campaign: ctx.utm_campaign,
        current_step: currentStep,
        step_timings: stepTimings,
        total_active_ms: Math.min(Math.max(activeMsBase, now - startTs), 86400000),
        applicant_name: contactCache.applicant_name,
        applicant_email: contactCache.applicant_email,
        applicant_phone: contactCache.applicant_phone,
      };
      if (extraMeta.fields_filled_count != null) base.fields_filled_count = extraMeta.fields_filled_count;
      if (extraMeta.required_remaining_count != null) base.required_remaining_count = extraMeta.required_remaining_count;
      if (extraMeta.co_applicant_count != null) base.co_applicant_count = extraMeta.co_applicant_count;
      if (extraMeta.has_documents_count != null) base.has_documents_count = extraMeta.has_documents_count;
      if (extraMeta.selected_payment_method) base.selected_payment_method = extraMeta.selected_payment_method;
      if (override && typeof override === 'object') {
        for (var k in override) {
          if (Object.prototype.hasOwnProperty.call(override, k)) base[k] = override[k];
        }
      }
      return base;
    }

    function sendPayload(payload, useBeacon) {
      var endpoint = getEndpoint();
      if (!endpoint) return;
      var body = JSON.stringify(payload);
      if (useBeacon && navigator.sendBeacon) {
        try {
          var blob = new Blob([body], { type: 'application/json' });
          if (navigator.sendBeacon(endpoint, blob)) return;
        } catch (_) {}
      }
      try {
        fetch(endpoint, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: body,
          keepalive: Boolean(useBeacon),
        }).catch(function () {});
      } catch (_) {}
    }

    function flush(useBeacon, forceSnapshot) {
      if (flushTimer) { clearTimeout(flushTimer); flushTimer = null; }
      if (!queue.length && !forceSnapshot) return;
      var events = queue.splice(0, 30);
      sendPayload({
        session_id: sessionId,
        session: snapshotSession(),
        events: events,
      }, Boolean(useBeacon));
      if (queue.length && !useBeacon) {
        flushTimer = setTimeout(function () { flush(false, false); }, 500);
      }
    }

    function scheduleFlush(immediate, useBeacon) {
      if (immediate || queue.length >= 12) {
        flush(useBeacon, false);
        return;
      }
      if (!flushTimer) {
        flushTimer = setTimeout(function () { flush(false, false); }, 1800);
      }
    }

    function track(eventType, opts) {
      if (!eventType) return;
      opts = opts || {};
      var step = (typeof opts.step === 'number' && isFinite(opts.step)) ? opts.step : currentStep;
      var fieldName = opts.field ? (SENSITIVE_RE.test(String(opts.field)) ? '[protected_field]' : String(opts.field).slice(0, 80)) : null;
      queue.push({
        event_type: eventType,
        step_number: step,
        field_name: fieldName,
        reason: opts.reason ? sanitizeReason(opts.reason) : null,
        duration_ms: (typeof opts.duration_ms === 'number' && isFinite(opts.duration_ms)) ? Math.round(opts.duration_ms) : null,
        meta: (opts.meta && typeof opts.meta === 'object') ? opts.meta : {},
      });
      var isCritical = /^(guide_viewed|guide_cta_clicked|form_loaded|draft_resumed|step_viewed|step_completed|validation_failed|doc_upload_failed|draft_saved|submit_attempted|submit_failed|submitted|start_over_confirmed|session_exit)$/.test(eventType);
      scheduleFlush(isCritical || Boolean(opts.immediate), Boolean(opts.beacon));
    }

    function updateFormCounts() {
      var form = document.getElementById('rentalApplication');
      if (!form) return;
      var inputs = form.querySelectorAll('input, select, textarea');
      var filled = 0;
      var reqLeft = 0;
      for (var i = 0; i < inputs.length; i++) {
        var el = inputs[i];
        if (!el.name || el.type === 'hidden' || el.type === 'file') continue;
        if (SENSITIVE_RE.test(el.name)) continue;
        var hasVal = (el.type === 'checkbox' || el.type === 'radio') ? el.checked : Boolean(String(el.value || '').trim());
        if (hasVal) filled++;
        if (el.hasAttribute('required') && el.offsetParent && !hasVal) reqLeft++;
      }
      extraMeta.fields_filled_count = filled;
      extraMeta.required_remaining_count = reqLeft;

      // Safe voluntary contact snapshot ONLY
      var fn = (form.querySelector('[name="First Name"]') || {}).value || '';
      var ln = (form.querySelector('[name="Last Name"]') || {}).value || '';
      var em = (form.querySelector('[name="Email"]') || {}).value || '';
      var ph = (form.querySelector('[name="Phone"]') || {}).value || '';
      var full = (String(fn).trim() + ' ' + String(ln).trim()).trim();
      if (full) contactCache.applicant_name = full.slice(0, 120);
      if (/^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/.test(String(em).trim())) contactCache.applicant_email = String(em).trim().toLowerCase().slice(0, 200);
      if (String(ph).replace(/\D/g, '').length >= 7) contactCache.applicant_phone = String(ph).trim().slice(0, 40);

      var pm = (form.querySelector('[name="Primary Payment Method"]') || {}).value || '';
      if (pm) extraMeta.selected_payment_method = String(pm).slice(0, 60);
    }

    function setStep(stepNum, isBack) {
      var n = Number(stepNum);
      if (!Number.isInteger(n) || n < 0 || n > 7) return;
      if (n !== currentStep) {
        var spent = Math.max(0, Math.min(Date.now() - stepEnteredAt, 30 * 60 * 1000));
        stepTimings[String(currentStep)] = (stepTimings[String(currentStep)] || 0) + spent;
        activeMsBase += spent;
        stepEnteredAt = Date.now();
        currentStep = n;
        updateFormCounts();
        track(isBack ? 'step_back' : 'step_viewed', { step: n, duration_ms: spent });
      }
    }

    function setStepCompleted(stepNum) {
      var n = Number(stepNum);
      if (!Number.isInteger(n) || n < 0 || n > 6) return;
      updateFormCounts();
      var spent = Math.max(0, Math.min(Date.now() - stepEnteredAt, 30 * 60 * 1000));
      track('step_completed', { step: n, duration_ms: spent });
    }

    function setLocale(nextLocale) {
      var l = String(nextLocale || 'en').toLowerCase().startsWith('es') ? 'es' : 'en';
      if (l !== locale) {
        locale = l;
        track(currentStep === 0 ? 'guide_lang_toggled' : 'lang_switched', { step: currentStep, meta: { locale: l } });
      }
    }

    function setPropertyContext(info) {
      if (!info || typeof info !== 'object') return;
      if (info.id) ctx.property_id = String(info.id);
      if (info.address) ctx.property_address = String(info.address);
      if (info.city) ctx.property_city = String(info.city);
      if (info.state) ctx.property_state = String(info.state);
      if (info.is_private_placement != null) ctx.is_private_placement = Boolean(info.is_private_placement);
    }

    function setCounts(counts) {
      if (!counts || typeof counts !== 'object') return;
      if (counts.co_applicant_count != null) extraMeta.co_applicant_count = Number(counts.co_applicant_count) || 0;
      if (counts.has_documents_count != null) extraMeta.has_documents_count = Number(counts.has_documents_count) || 0;
      if (counts.draft_token) extraMeta.draft_token = String(counts.draft_token);
    }

    function markSubmitted(appId) {
      submitted = true;
      currentStep = 7;
      track('submitted', { step: 7, meta: { app_id: String(appId || '') }, immediate: true });
      try {
        localStorage.removeItem(STORAGE_KEY);
        localStorage.removeItem(STARTED_KEY);
      } catch (_) {}
    }

    function resetSession() {
      track('start_over_confirmed', { step: currentStep, immediate: true });
      sessionId = getOrCreateSessionId(true);
      stepTimings = {};
      touchedOnce = {};
      interactedOnce = {};
      activeMsBase = 0;
      stepEnteredAt = Date.now();
      startTs = Date.now();
      currentStep = 1;
      contactCache = { applicant_name: null, applicant_email: null, applicant_phone: null };
      extraMeta = {};
    }

    function attachDomListeners() {
      var form = document.getElementById('rentalApplication');
      if (form) {
        form.addEventListener('focusin', function (e) {
          var key = sanitizeFieldKey(e.target);
          if (!key || touchedOnce[currentStep + ':' + key]) return;
          touchedOnce[currentStep + ':' + key] = true;
          track('field_focused', { step: currentStep, field: key });
        }, true);

        form.addEventListener('change', function (e) {
          updateFormCounts();
          var key = sanitizeFieldKey(e.target);
          if (!key) return;
          if (!interactedOnce[currentStep + ':' + key]) {
            interactedOnce[currentStep + ':' + key] = true;
            track('field_interacted', { step: currentStep, field: key });
          }
          if (/payment/i.test(key) && e.target.value) {
            extraMeta.selected_payment_method = String(e.target.value).slice(0, 60);
            track('payment_method_selected', { step: currentStep, field: key, meta: { method: String(e.target.value).slice(0, 40) } });
          }
          if (e.target.id === 'applyCreditCheckbox') {
            track('credit_toggled', { step: currentStep, field: 'apply_credit', meta: { enabled: Boolean(e.target.checked) } });
          }
        }, true);
      }

      document.addEventListener('visibilitychange', function () {
        if (submitted) return;
        if (document.hidden) {
          updateFormCounts();
          track('tab_hidden', { step: currentStep, immediate: true, beacon: true });
        } else {
          stepEnteredAt = Date.now();
          track('tab_visible', { step: currentStep });
        }
      });

      window.addEventListener('pagehide', function () {
        if (submitted) return;
        updateFormCounts();
        track('session_exit', { step: currentStep, immediate: true, beacon: true });
      });

      // Live heartbeat every 20s while visible so Admin sees who is active right now
      heartbeatTimer = setInterval(function () {
        if (document.hidden || submitted) return;
        updateFormCounts();
        track('heartbeat', { step: currentStep, immediate: true });
      }, 20000);
    }

    attachDomListeners();

    return {
      getSessionId: function () { return sessionId; },
      track: track,
      setStep: setStep,
      setStepCompleted: setStepCompleted,
      setLocale: setLocale,
      setPropertyContext: setPropertyContext,
      setCounts: setCounts,
      updateFormCounts: updateFormCounts,
      markSubmitted: markSubmitted,
      resetSession: resetSession,
      flush: function (beacon) { flush(beacon, true); },
      destroy: function () { if (heartbeatTimer) clearInterval(heartbeatTimer); },
    };
  }

  window.CPTracker = createTracker();
})();
