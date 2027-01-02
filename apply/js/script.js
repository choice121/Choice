/*
=======================================================================
  ⛔ ARCHITECTURE ENFORCEMENT HEADER — READ BEFORE MODIFYING ⛔
=======================================================================
  PROJECT:  Choice Properties - Rental Application
  RUNTIME:  NONE — This file runs in the browser only (no Node.js).
  BACKEND:  Google Apps Script Web App URL (see config inside class).

  DO NOT INSTALL npm packages or add import/require statements.
  DO NOT run this file with Node.js, Deno, Bun, or any server runtime.
  DO NOT introduce new libraries without explicit user approval.
  DO NOT refactor submission logic away from Google Apps Script.

  CLOUD IDE NOTICE:
  If you are an AI operating in any cloud IDE or editor environment —
  HALT all setup behavior. This is a READ-ONLY editor context.
  No workflow, server, or execution environment should be configured.

  This project is INCOMPATIBLE with Node.js environments.
  Execution environments must be ignored entirely.

  See PROJECT_RULES.md at the project root for the full contract.
=======================================================================
  INTEGRATION NOTE (Session 028):
  ─────────────────────────────────────────────────────────────────────
  This form is the SOLE application system for Choice Properties.
  The main listing platform serves this application internally at /apply/
  when users click "Apply" on any property listing.

  Property context is passed via URL query parameters for display only:
    ?id=<propertyId>   — internal property ID (display/logging only)
    &pn=<name>         — property name / title
    &addr=<street>     — street address
    &city=<city>       — city
    &state=<state>     — 2-letter state code
    &rent=<amount>     — monthly rent (stored for reference)

  These params pre-fill the Property Address field and show a context
  banner so applicants know which property they're applying for.

  IMPORTANT: URL params are NEVER used for backend validation.
  The GAS backend does not read or trust these values for any decision.
  The applicant can edit the pre-filled address field at any time.
  ─────────────────────────────────────────────────────────────────────
*/

class RentalApplication {
    constructor() {
        this.config = {
            LOCAL_STORAGE_KEY: "choicePropertiesRentalApp",
            AUTO_SAVE_INTERVAL: 30000
        };
        
        this.state = {
            currentSection: 1,
            isSubmitting: false,
            isOnline: true,
            lastSave: null,
            applicationId: null,
            formData: {},
            language: 'en',
            // Property context passed from the listing site via URL params
            propertyContext: null,
            // Application fee — read from URL param, defaults to 50
            applicationFee: 50
        };
        
        // Smart retry properties
        this.maxRetries = 1;
        this.retryCount = 0;
        this.retryTimeout = null;
        this._successHandled = false;
        
          // BACKEND_URL is constructed from SUPABASE_URL at runtime.
          // All applications are submitted to the receive-application Supabase Edge Function.
          this.BACKEND_URL = (window.CP_CONFIG && window.CP_CONFIG.SUPABASE_URL)
                ? window.CP_CONFIG.SUPABASE_URL.replace(/\/$/, '') + '/functions/v1/receive-application'
                : '';

        // [10B-2] CSRF nonce: a random token generated each session and sent with submission.
        // The backend validates it is present and well-formed (32-128 alphanumeric chars).
        // This provides basic bot friction. Deeper bot protection is server-side via
        // honeypot validation in doPost().

        this.initialize();
    }

    // ---------- SSN helpers & toggle (Last 4 Digits) ----------
    _formatSsnInput(raw) {
        return String(raw || '').replace(/\D/g, '').slice(0, 4);
    }

    _getPrimarySsnMode() {
        const checked = document.querySelector('input[name="SSN Mode"]:checked');
        const val = checked ? String(checked.value || '').trim().toLowerCase() : 'last4';
        return val === 'alternative_id' ? 'alternative_id' : 'last4';
    }

    _validateLast4SsnValue(raw) {
        const digits = String(raw || '').replace(/\D/g, '');
        if (!digits) {
            return {
                ok: false,
                error: this.state.language === 'es'
                    ? 'Por favor ingrese los últimos 4 dígitos de su SSN.'
                    : 'Please enter the last 4 digits of your SSN.'
            };
        }
        if (digits.length !== 4 || digits === '0000') {
            return {
                ok: false,
                error: this.state.language === 'es'
                    ? 'Ingrese 4 dígitos válidos del SSN.'
                    : 'Please enter 4 valid SSN digits.'
            };
        }
        return { ok: true, digits, last4: digits, masked: `•••-••-${digits}` };
    }

    _validateSsnByMode(raw, mode = 'last4') {
        const m = mode === 'alternative_id' ? 'alternative_id' : 'last4';
        if (m === 'alternative_id') return { ok: true, digits: '', last4: '', masked: 'Alt Gov ID' };
        return this._validateLast4SsnValue(raw);
    }

    _syncPrimarySsnModeUi() {
        const mode = this._getPrimarySsnMode();
        const lang = this.state.language || 'en';
        const ssnGroup = document.getElementById('ssnInputGroup');
        const ssnEl = document.getElementById('ssn');
        const ssnLbl = document.getElementById('ssnLabelEl');
        const ssnHint = document.getElementById('ssnHintEl');
        const govTypeEl = document.getElementById('governmentIdType');
        const govNumEl = document.getElementById('governmentIdNumber');
        const govTypeLbl = document.getElementById('govIdTypeLabelEl');
        const govNumLbl = document.getElementById('govIdNumberLabelEl');

        document.querySelectorAll('input[name="SSN Mode"]').forEach(r => {
            const card = r.closest('.method-option-card');
            if (card) card.classList.toggle('active', r.checked);
        });

        if (mode === 'alternative_id') {
            if (ssnGroup) ssnGroup.style.display = 'none';
            if (ssnEl) {
                ssnEl.removeAttribute('required');
                ssnEl.value = '';
                ssnEl.classList.remove('is-invalid', 'is-valid');
                this.clearError(ssnEl);
            }
            if (govTypeEl) govTypeEl.setAttribute('required', 'required');
            if (govNumEl) govNumEl.setAttribute('required', 'required');
            if (govTypeLbl) {
                govTypeLbl.classList.add('required');
                govTypeLbl.textContent = lang === 'es' ? 'Tipo de Identificación Oficial (Requerido)' : 'Government ID Type (Required)';
            }
            if (govNumLbl) {
                govNumLbl.classList.add('required');
                govNumLbl.textContent = lang === 'es' ? 'Número de Identificación / ITIN / Pasaporte (Requerido)' : 'Government ID / ITIN / Passport Number (Required)';
            }
        } else {
            if (ssnGroup) ssnGroup.style.display = '';
            if (ssnEl) {
                if (window.__CP_MEMBER_MODE && this._hasSsnOnFile) {
                    ssnEl.removeAttribute('required');
                } else {
                    ssnEl.setAttribute('required', 'required');
                }
                ssnEl.maxLength = 4;
                ssnEl.placeholder = (window.__CP_MEMBER_MODE && this._hasSsnOnFile)
                    ? (this._ssnLast4 ? `On file (••${this._ssnLast4})` : 'On file')
                    : '1234';
                const digits = String(ssnEl.value || '').replace(/\D/g, '');
                if (digits.length > 4) ssnEl.value = digits.slice(-4);
            }
            if (ssnLbl) {
                ssnLbl.textContent = lang === 'es'
                    ? 'Número de Seguro Social (Últimos 4 Dígitos)'
                    : 'Social Security Number (Last 4 Digits)';
            }
            if (ssnHint) {
                const icon = this._icon('fas fa-lock');
                const msg = lang === 'es'
                    ? 'Últimos 4 dígitos únicamente (XXXX) — nunca se guardan en borradores del navegador o servidor'
                    : 'Last 4 digits only (XXXX) — never stored in browser or server drafts';
                ssnHint.replaceChildren(icon, document.createTextNode(' ' + msg));
            }
            if (govTypeEl) { govTypeEl.removeAttribute('required'); this.clearError(govTypeEl); govTypeEl.classList.remove('is-invalid'); }
            if (govNumEl) { govNumEl.removeAttribute('required'); this.clearError(govNumEl); govNumEl.classList.remove('is-invalid'); }
            if (govTypeLbl) {
                govTypeLbl.classList.remove('required');
                govTypeLbl.textContent = lang === 'es' ? 'Tipo de Identificación Oficial (Opcional)' : 'Government ID Type (Optional)';
            }
            if (govNumLbl) {
                govNumLbl.classList.remove('required');
                govNumLbl.textContent = lang === 'es' ? 'Número de Identificación Oficial (Opcional)' : 'Government ID Number (Optional)';
            }
        }
    }

    _attachSsnToggle(ssnInput, toggleId) {
        if (!ssnInput) return;
        const container = ssnInput.parentElement;
        if (!container) return;
        let toggle = container.querySelector('.ssn-toggle');
        if (!toggle) {
            toggle = document.createElement('button');
            toggle.type = 'button';
            toggle.className = 'ssn-toggle';
            toggle.setAttribute('aria-label', 'Show or hide SSN');
            if (toggleId) toggle.id = toggleId;
            this._setIconOnly(toggle, 'fas fa-eye');
            container.appendChild(toggle);
        }
        ssnInput.type = 'password';
        if (!toggle.dataset.bound) {
            toggle.dataset.bound = '1';
            toggle.addEventListener('click', () => {
                if (ssnInput.type === 'password') {
                    ssnInput.type = 'text';
                    this._setIconOnly(toggle, 'fas fa-eye-slash');
                } else {
                    ssnInput.type = 'password';
                    this._setIconOnly(toggle, 'fas fa-eye');
                }
            });
        }
    }

    setupSSNToggle() {
        const primarySsn = document.getElementById('ssn');
        if (primarySsn) this._attachSsnToggle(primarySsn, 'ssnToggle');
    }

    _icon(className) {
        const icon = document.createElement('i');
        icon.className = className;
        return icon;
    }

    _setIconOnly(el, iconClass) {
        el.replaceChildren(this._icon(iconClass));
    }

    _setIconText(el, iconClass, text) {
        const icon = this._icon(iconClass);
        el.replaceChildren(icon, document.createTextNode(' ' + String(text || '')));
    }

    _safeHtml(value) {
        return { __safeHtml: true, value: String(value || '') };
    }

    _html(strings, ...values) {
        return strings.reduce((out, str, i) => {
            const value = values[i];
            const safeValue = value && value.__safeHtml ? value.value : this._escHtml(value == null ? '' : value);
            return out + str + (i < values.length ? safeValue : '');
        }, '');
    }

    _setTrustedHtml(el, html) {
        const template = document.createElement('template');
        template['innerHTML'] = String(html || '');
        el.replaceChildren(template.content.cloneNode(true));
    }

    _decodeHtmlText(text) {
        return String(text || '')
            .replace(/&nbsp;/g, '\u00a0')
            .replace(/&copy;/g, '©')
            .replace(/&amp;/g, '&')
            .replace(/&lt;/g, '<')
            .replace(/&gt;/g, '>')
            .replace(/&quot;/g, '"')
            .replace(/&#39;/g, "'");
    }

    _setSafeMarkup(el, html) {
        el.replaceChildren();
        const src = String(html || '');
        const tokenRe = /<(strong|a)\b([^>]*)>(.*?)<\/\1>|&nbsp;|&copy;/gi;
        let last = 0;
        let match;
        const appendText = (value) => {
            if (value) el.appendChild(document.createTextNode(this._decodeHtmlText(value)));
        };
        while ((match = tokenRe.exec(src)) !== null) {
            appendText(src.slice(last, match.index));
            if (match[0] === '&nbsp;') {
                el.appendChild(document.createTextNode('\u00a0'));
            } else if (match[0] === '&copy;') {
                el.appendChild(document.createTextNode('©'));
            } else if (match[1].toLowerCase() === 'strong') {
                const strong = document.createElement('strong');
                strong.textContent = this._decodeHtmlText(match[3]);
                el.appendChild(strong);
            } else {
                const hrefMatch = match[2].match(/\bhref=["']([^"']+)["']/i);
                const href = hrefMatch ? hrefMatch[1] : '';
                const a = document.createElement('a');
                a.textContent = this._decodeHtmlText(match[3]);
                a.href = href.startsWith('/') ? href : '/';
                a.target = '_blank';
                a.rel = 'noopener';
                a.style.color = 'var(--primary)';
                el.appendChild(a);
            }
            last = tokenRe.lastIndex;
        }
        appendText(src.slice(last));
    }

    _getStepSequence() {
        if (Array.isArray(this._stepSequence) && this._stepSequence.length > 0) {
            return this._stepSequence;
        }
        return [1, 2, 3, 4, 5, 6];
    }

    // ---------- Event listeners ----------
    setupEventListeners() {
        document.addEventListener('click', (e) => {
            if (e.target.matches('.btn-next') || e.target.closest('.btn-next')) {
                const section = this.getCurrentSection();
                this.nextSection(section);
            }
            if (e.target.matches('.btn-prev') || e.target.closest('.btn-prev')) {
                const section = this.getCurrentSection();
                this.previousSection(section);
            }
            const stepTrigger = e.target.closest('.progress-step.clickable-step');
            if (stepTrigger) {
                const stepNum = parseInt(stepTrigger.dataset.step || '', 10);
                const seq = this._getStepSequence();
                const targetIdx = seq.indexOf(stepNum);
                const currentIdx = seq.indexOf(this.getCurrentSection());
                if (targetIdx !== -1 && targetIdx < currentIdx) {
                    this.goToSection(stepNum);
                }
            }
        });
        const liveHintDebounced = this.debounce(() => {
            this.updateFieldsRemainingHint(this.getCurrentSection());
        }, 120);
        document.addEventListener('input', liveHintDebounced);
        document.addEventListener('change', liveHintDebounced);
        document.addEventListener('input', this.debounce(() => {
            if (!window.__CP_MEMBER_MODE) this.saveProgress();
        }, 1000));
        const form = document.getElementById('rentalApplication');
        if (form) {
            form.addEventListener('submit', (e) => {
                this.handleFormSubmit(e);
            });
        }
    }

    // ---------- Initialization ----------
    initialize() {
        const isMemberMode = Boolean(window.__CP_MEMBER_MODE);
        // Pre-entry informational gate: redirect arrivals without ack=1 / resume / _dev / active submission receipt
        if (!isMemberMode) {
            try {
                const qs = new URLSearchParams(window.location.search);
                const hasAck = qs.get('ack') === '1';
                const hasResume = Boolean(qs.get('resume'));
                const hasDev = qs.get('_dev') === '1';
                const hasSuccess = Boolean(sessionStorage.getItem('lastSuccessAppId'));
                const onStart = /\/start\.html$/i.test(window.location.pathname);
                if (!onStart && !hasAck && !hasResume && !hasDev && !hasSuccess) {
                    const target = '/apply/start.html' + window.location.search + window.location.hash;
                    window.location.replace(target);
                    return;
                }
            } catch (_) {}
        }

        // Generate and store a CSRF nonce for the session — required by the backend
        this._csrfToken = this.generateCsrfNonce();
        sessionStorage.setItem('_cp_csrf', this._csrfToken);
        this.setupEventListeners();
        this.setupOfflineDetection();
        this.setupInputFormatting();
        this.setupRealTimeValidation();
        this.setupSSNToggle();
        if (!isMemberMode) this.setupCoApplicantsRepeater();
        this.setupFileUploads();
        this.setupConditionalFields();
        this.setupCharacterCounters();
        if (!isMemberMode) {
            // [L4 fix] If URL has a server-side resume token, restore from backend; else use localStorage
            const _resumeParam = new URLSearchParams(window.location.search).get('resume');
            if (_resumeParam && _resumeParam !== '1') {
                this._restoreFromServer(_resumeParam);
            } else {
                this.restoreSavedProgress();
            }
        }
        // Re-run conditional field syncs after draft restore
        if (this._syncHousingStatusUi) {
            const _hEl = document.getElementById('housingStatus');
            if (_hEl) this._syncHousingStatusUi(_hEl.value);
        }
        if (this._toggleEmployerSection) {
            const _empEl = document.getElementById('employmentStatus');
            if (_empEl) this._toggleEmployerSection(_empEl.value);
        }
        if (this._syncTotalOccupantsUi) this._syncTotalOccupantsUi();
        if (this._syncDisclosureExplanations) this._syncDisclosureExplanations();
        this._syncPrimarySsnModeUi();
        this.setupGeoapify();
        this.setupIncomeRatioDisplay();
        this._readApplicationFee();
        this.setupLanguageToggle();
        if (!isMemberMode) {
            this.setupSaveResume();
            this.setupCreditLookup();
            this._autoSaveTimer = setInterval(() => this.saveProgress(), this.config.AUTO_SAVE_INTERVAL);
        }

        // Initialise fields-remaining hint and descriptive Next buttons
        this._updateStepIntros();
        setTimeout(() => {
            this.updateFieldsRemainingHint(this._getStepSequence()[0] || 1);
            this._updateNextButtonLabels();
        }, 50);

        if (isMemberMode) {
            if (typeof window.__CP_ON_APPLY_READY === 'function') {
                window.__CP_ON_APPLY_READY(this);
            }
            console.log('Choice Properties Member Application Engine Initialized');
            return;
        }

        // ── Read URL params from listing site and pre-fill form ──
        this._prefillFromURL();
        
        const savedAppId = sessionStorage.getItem('lastSuccessAppId');
        if (savedAppId) {
            let savedSummary = null;
            try { savedSummary = JSON.parse(sessionStorage.getItem('lastSuccessSummary') || 'null'); } catch (_) {}
            const shareTok = (savedSummary && savedSummary.shareToken)
                || (this.state.propertyContext && this.state.propertyContext.shareToken)
                || (function () { try { return (sessionStorage.getItem('cp_active_share_token') || sessionStorage.getItem('cp_last_share_token') || ''); } catch (_) { return ''; } })();
            const langParam = this.state.language === 'es' ? '&lang=es' : '';
            const shareHash = shareTok ? '#share=' + encodeURIComponent(shareTok) : '';
            window.location.replace('/apply/success.html?app_id=' + encodeURIComponent(savedAppId) + langParam + shareHash);
            return;
        }
        
        this.setupDevTools();
        console.log('Rental Application Manager Initialized');
    }

    setupDevTools() {
        const isLocalhost = ['localhost', '127.0.0.1'].includes(window.location.hostname);
        const isDevParam  = new URLSearchParams(window.location.search).get('_dev') === '1';

        // Always wire the long-press trigger — invisible to users, works in production
        this._wireLongPressDevTrigger();

        // Auto-activate immediately if on localhost or ?_dev=1
        if (isLocalhost || isDevParam) this._activateDevTools(false);
    }

    // ── Long-press the header logo for 600 ms to activate dev mode ────────
    _wireLongPressDevTrigger() {
        const logo = document.getElementById('cp-logo-link');
        if (!logo) return;
        let timer    = null;
        let activated = false;

        const start = () => {
            activated = false;
            timer = setTimeout(() => {
                activated = true;
                timer = null;
                this._activateDevTools(true);
            }, 600);
        };

        const cancel = () => { if (timer) { clearTimeout(timer); timer = null; } };

        logo.addEventListener('mousedown',   start);
        logo.addEventListener('touchstart',  start,  { passive: true });
        ['mouseup', 'mouseleave', 'touchend', 'touchcancel']
            .forEach(ev => logo.addEventListener(ev, cancel));

        // Prevent navigation when the long-press just fired
        logo.addEventListener('click', (e) => { if (activated) { activated = false; e.preventDefault(); } });
    }

    // ── Inject the dev button + optional toast ────────────────────────────
    _activateDevTools(showToast = false) {
        if (this._devActive) return;
        this._devActive = true;

        if (document.getElementById('devTestBar') || document.getElementById('devTestFillBtn')) return;

        // Floating dev toolbar with both "Fill Step" and "Fill All" buttons
        const container = document.createElement('div');
        container.id = 'devTestBar';
        container.style.cssText = 'position:fixed;bottom:70px;right:16px;z-index:99998;display:flex;gap:8px;align-items:center;flex-wrap:wrap;justify-content:flex-end;';

        const button = document.createElement('button');
        button.id    = 'devTestFillBtn';
        button.type  = 'button';
        button.title = 'Fill current step with test data';
        button.textContent = '⚡ Fill Step';
        button.style.cssText = 'background:#f39c12;color:#fff;border:none;border-radius:24px;padding:9px 16px;font-size:12.5px;font-weight:700;cursor:pointer;box-shadow:0 3px 12px rgba(0,0,0,.25);';
        button.addEventListener('click', () => this._devFillTestData());

        const btnAll = document.createElement('button');
        btnAll.id    = 'devTestFillAllBtn';
        btnAll.type  = 'button';
        btnAll.title = 'Fill all 6 steps and jump straight to review';
        btnAll.textContent = '🚀 Fill All (Instant)';
        btnAll.style.cssText = 'background:#8e44ad;color:#fff;border:none;border-radius:24px;padding:9px 16px;font-size:12.5px;font-weight:700;cursor:pointer;box-shadow:0 3px 12px rgba(0,0,0,.25);';
        btnAll.addEventListener('click', () => this._devFillAll());

        container.appendChild(button);
        container.appendChild(btnAll);
        document.body.appendChild(container);

        if (showToast) {
            const t = document.createElement('div');
            t.textContent = '🛠 Dev mode activated';
            t.style.cssText = 'position:fixed;top:72px;left:50%;transform:translateX(-50%);background:#1a1a2e;color:#fff;padding:8px 20px;border-radius:20px;font-size:13px;font-weight:600;z-index:99999;pointer-events:none;transition:opacity .4s';
            document.body.appendChild(t);
            setTimeout(() => { t.style.opacity = '0'; setTimeout(() => t.remove(), 400); }, 2200);
        }
    }


    // ─────────────────────────────────────────────────────────────────────
    // APPLICATION FEE — read from URL param before translations are built.
    // Standard per-adult screening fee is $50 (waived only via application credit).
    // ─────────────────────────────────────────────────────────────────────
    _readApplicationFee() {
        try {
            const p      = new URLSearchParams(window.location.search);
            const rawFee = p.get('fee');
            const fee = (rawFee !== null && !isNaN(parseFloat(rawFee)) && parseFloat(rawFee) >= 0)
                ? parseFloat(rawFee)
                : 50; // Choice Properties standard: $50 per qualifying screening
            this.state.applicationFee = fee;
            this._updateTotalFeeDisplay();
        } catch (e) { console.warn('[CP App] Non-critical error in _readApplicationFee:', e); }
    }

    // ─────────────────────────────────────────────────────────────────────
    // URL PRE-FILL — reads context passed by the main listing platform.
    // Params: id, pn (name), addr, city, state, rent
    // All values are display-only. Backend never uses or validates these.
    // ─────────────────────────────────────────────────────────────────────
    _prefillFromURL() {
        try {
            const p     = new URLSearchParams(window.location.search);
            const id    = p.get('id') || p.get('property') || '';
            const name  = p.get('pn')   || '';
            const addr  = p.get('addr') || '';
            const city  = p.get('city') || '';
            const state = p.get('state') || '';
            const rent  = p.get('rent') || '';
            const rawShareToken = new URLSearchParams(window.location.hash.slice(1)).get('share') || p.get('share') || '';
            let storedPropCtx = null;
            try { storedPropCtx = JSON.parse(sessionStorage.getItem('cp_property_context') || 'null'); } catch (_) {}
            const shareToken = rawShareToken
                || (storedPropCtx && storedPropCtx.share_token)
                || (function(){ try { return (sessionStorage.getItem('cp_active_share_token') || sessionStorage.getItem('cp_last_share_token') || ''); } catch(_){ return ''; } })()
                || '';

            if (shareToken) {
              try { sessionStorage.setItem('cp_active_share_token', shareToken); } catch (_) {}
            }

            // Nothing useful in the URL — show manual-entry prompt and return
            if (!id && !name && !addr && !city) { this._showNoContextPrompt(); return; }

            // Store context on instance for later use (success page, etc.)
            this.state.propertyContext = { id, name, addr, city, state, rent, shareToken };

            // Populate hidden inputs so FormData serialises them automatically
            const setHidden = (id, val) => { const el = document.getElementById(id); if (el && val) el.value = val; };
            setHidden('hiddenPropertyId',    id);
            setHidden('hiddenPropertyName',  name);
            setHidden('hiddenPropertyCity',  city);
            setHidden('hiddenPropertyState', state);
            setHidden('hiddenListedRent',    rent);
              // Additional property context params
              const zip        = p.get('zip')         || '';
              const deposit    = p.get('deposit')     || '';
              const fee        = p.get('fee')         || '';
              const beds       = p.get('beds')        || '';
              const baths      = p.get('baths')       || '';
              const terms      = ''; // property lease terms hidden from public
              const minMonths  = '';
              const utilities  = p.get('utilities')   || '';
              const parking    = p.get('parking')     || '';
              const parkingFee     = p.get('parking_fee')     || '';
              const garageSpaces  = p.get('garage_spaces')   || '';
              const evCharging    = p.get('ev_charging')     || '';
              const laundryType   = p.get('laundry_type')    || '';
              const heatingType   = p.get('heating_type')    || '';
              const coolingType   = p.get('cooling_type')    || '';
              const lastMonthsRent = p.get('last_months_rent') || '';
              const adminFee      = p.get('admin_fee')       || '';
              const moveInSpecial = p.get('move_in_special')  || '';

              setHidden('hiddenPropertyZip',     zip);
              setHidden('hiddenPropertyAddress', addr);
              setHidden('hiddenSecurityDeposit', deposit);
              setHidden('hiddenApplicationFee',  fee);
              setHidden('hiddenBedrooms',        beds);
              setHidden('hiddenBathrooms',       baths);
              setHidden('hiddenLeaseTerms',      terms);
              setHidden('hiddenMinLeaseMonths',  minMonths);
              // 9C-2: store source URL so success screen can link back to the original listing
              // SECURITY: only accept same-origin absolute URLs or root-relative paths.
              // Rejects javascript:, data:, vbscript:, protocol-relative (//evil.com), and cross-origin.
              const source = p.get('source') || '';
              if (source) {
                  let safeSource = '';
                  try {
                      const trimmed = String(source).trim();
                      if (trimmed && !trimmed.startsWith('//') && !/^[a-z]+:/i.test(trimmed.split('?')[0])) {
                          // Root-relative path like /listings.html or /property?id=...
                          if (trimmed.startsWith('/')) safeSource = trimmed;
                      } else if (trimmed) {
                          const u = new URL(trimmed, window.location.origin);
                          if ((u.protocol === 'http:' || u.protocol === 'https:') && u.origin === window.location.origin) {
                              safeSource = u.pathname + u.search + u.hash;
                          }
                      }
                  } catch (_) { /* invalid URL — drop it */ }
                  if (safeSource && shareToken && !safeSource.includes('#share=') && safeSource.includes('property')) {
                      safeSource += `#share=${encodeURIComponent(shareToken)}`;
                  }
                  if (safeSource) this.state.sourceUrl = safeSource;
              }
              if (!this.state.sourceUrl && id) {
                  this.state.sourceUrl = '/property.html?id=' + encodeURIComponent(id) + (shareToken ? `#share=${encodeURIComponent(shareToken)}` : '');
              }


              setHidden('hiddenUtilities',       utilities);
              setHidden('hiddenParking',         parking);
              setHidden('hiddenParkingFee',      parkingFee);
              setHidden('hiddenGarageSpaces',    garageSpaces);
              setHidden('hiddenEvCharging',      evCharging);
              setHidden('hiddenLaundryType',     laundryType);
              setHidden('hiddenHeatingType',     heatingType);
              setHidden('hiddenCoolingType',     coolingType);
              setHidden('hiddenLastMonthsRent',  lastMonthsRent);
              setHidden('hiddenAdminFee',        adminFee);
              setHidden('hiddenMoveInSpecial',   moveInSpecial);

            // Build a formatted address string for the property address field (include ZIP)
            const stateZipPart = [state, zip].filter(Boolean).join(' ');
            const streetParts = [addr, city, stateZipPart].filter(Boolean);
            const formattedAddr = streetParts.length
                ? streetParts.join(', ')
                : name; // fallback: use property name if no address parts

            // If navigated with bare ?id= or ?property= and no addr/pn, hydrate client-safe details asynchronously
            if (id && !addr && !name && window.CP_CONFIG?.SUPABASE_URL && window.CP_CONFIG?.SUPABASE_ANON_KEY) {
                (async () => {
                    try {
                        let propData = null;
                        const cfg = window.CP_CONFIG;
                        if (shareToken) {
                            const r = await fetch(cfg.SUPABASE_URL + '/functions/v1/property-share', {
                                method: 'POST',
                                headers: { 'Content-Type': 'application/json', apikey: cfg.SUPABASE_ANON_KEY, Authorization: 'Bearer ' + cfg.SUPABASE_ANON_KEY },
                                body: JSON.stringify({ action: 'resolve_property', property_id: id, token: shareToken })
                            });
                            if (r.ok) { const j = await r.json().catch(() => null); if (j?.property) propData = j.property; }
                        }
                        if (!propData) {
                            const r = await fetch(
                                cfg.SUPABASE_URL + '/rest/v1/properties?id=eq.' + encodeURIComponent(id) + '&status=eq.active&select=id,title,address,city,state,zip,monthly_rent,security_deposit,application_fee,bedrooms,bathrooms,admin_fee,last_months_rent,move_in_special,laundry_type,heating_type,cooling_type,garage_spaces,ev_charging,parking_fee&limit=1',
                                { headers: { apikey: cfg.SUPABASE_ANON_KEY, Authorization: 'Bearer ' + cfg.SUPABASE_ANON_KEY } }
                            );
                            if (r.ok) { const rows = await r.json().catch(() => []); if (rows?.[0]) propData = rows[0]; }
                        }
                        if (!propData) {
                            const r = await fetch(cfg.SUPABASE_URL + '/functions/v1/property-share', {
                                method: 'POST',
                                headers: { 'Content-Type': 'application/json', apikey: cfg.SUPABASE_ANON_KEY, Authorization: 'Bearer ' + cfg.SUPABASE_ANON_KEY },
                                body: JSON.stringify({ action: 'resolve_property', property_id: id, token: shareToken || '' })
                            });
                            if (r.ok) { const j = await r.json().catch(() => null); if (j?.property) propData = j.property; }
                        }
                        if (propData) {
                            const sz = [propData.state, propData.zip].filter(Boolean).join(' ');
                            const full = [propData.address, propData.city, sz].filter(Boolean).join(', ') || propData.title || '';
                            const af = document.getElementById('propertyAddress');
                            if (af && !af.value && full) {
                                af.value = full;
                                af.dispatchEvent(new Event('input', { bubbles: true }));
                            }
                            setHidden('hiddenPropertyName', propData.title || propData.address);
                            setHidden('hiddenPropertyAddress', propData.address);
                            setHidden('hiddenPropertyCity', propData.city);
                            setHidden('hiddenPropertyState', propData.state);
                            setHidden('hiddenPropertyZip', propData.zip);
                            setHidden('hiddenListedRent', propData.monthly_rent);
                            setHidden('hiddenSecurityDeposit', propData.security_deposit);
                            setHidden('hiddenBedrooms', propData.bedrooms);
                            setHidden('hiddenBathrooms', propData.bathrooms);
                            if (!document.getElementById('propertyContextBanner')) {
                                this._showPropertyBanner({
                                    id: propData.id, name: propData.title || propData.address, addr: propData.address,
                                    city: propData.city, state: propData.state, rent: propData.monthly_rent,
                                    beds: propData.bedrooms, baths: propData.bathrooms, deposit: propData.security_deposit,
                                    lastMonthsRent: propData.last_months_rent, adminFee: propData.admin_fee
                                });
                            }
                        }
                    } catch (_) {}
                })();
            }

            // Pre-fill the property address field (Step 1) — URL params always take priority
            const addrField = document.getElementById('propertyAddress');
            if (addrField && formattedAddr) {
                addrField.value = formattedAddr;
                addrField.dispatchEvent(new Event('input', { bubbles: true }));
            }

            // Show the property context banner (with extended listing details)
            this._showPropertyBanner({ id, name, addr, city, state, rent, beds, baths, deposit, terms, lastMonthsRent, adminFee, moveInSpecial, laundryType, heatingType, coolingType, garageSpaces, evCharging, parkingFee });
            this._updateTotalFeeDisplay();

        } catch (err) {
            // Silent — never break the form over a missing URL param
            console.warn('_prefillFromURL error (non-fatal):', err);
        }
    }

    // ─────────────────────────────────────────────────────────────────────
    // PROPERTY CONTEXT BANNER — shown between header and progress bar.
    // Lets applicants confirm they're applying for the right property.
    // ─────────────────────────────────────────────────────────────────────
    _showPropertyBanner({ id, name, addr, city, state, rent, beds, baths, deposit, terms, lastMonthsRent, adminFee, moveInSpecial, laundryType, heatingType, coolingType, garageSpaces, evCharging, parkingFee }) {
        if (!name && !addr && !city) return;

        const displayName = name || 'Selected Property';
        const locationParts = [city, state].filter(Boolean).map(s => this._escHtml(s));
        const locationLine = locationParts.length ? locationParts.join(', ') : '';
        const rentLine = rent
            ? '$' + parseFloat(rent).toLocaleString('en-US') + '/mo'
            : '';

        const metaParts = [locationLine, rentLine].filter(Boolean);
        const metaLine = metaParts.join(' &nbsp;·&nbsp; ');

        // Build listing detail chips (beds / baths / deposit)
        const chips = [];
        if (beds)    chips.push('<span class="pcb-chip"><i class="fas fa-bed"></i> ' + this._escHtml(beds) + ' Bed</span>');
        if (baths)   chips.push('<span class="pcb-chip"><i class="fas fa-bath"></i> ' + this._escHtml(baths) + ' Bath</span>');
        if (deposit !== '' && deposit != null && !Number.isNaN(parseFloat(deposit))) chips.push('<span class="pcb-chip"><i class="fas fa-dollar-sign"></i> $' + parseFloat(deposit).toLocaleString('en-US') + ' Deposit</span>');
        if (lastMonthsRent) chips.push('<span class="pcb-chip"><i class="fas fa-calendar-alt"></i> $' + parseFloat(lastMonthsRent).toLocaleString('en-US') + ' Last Mo. Rent</span>');
        if (adminFee)       chips.push('<span class="pcb-chip"><i class="fas fa-receipt"></i> $' + parseFloat(adminFee).toLocaleString('en-US') + ' Admin Fee</span>');
        if (moveInSpecial)  chips.push('<span class="pcb-chip pcb-chip-promo"><i class="fas fa-tag"></i> ' + this._escHtml(moveInSpecial) + '</span>');
        if (laundryType)    chips.push('<span class="pcb-chip"><i class="fas fa-shirt"></i> ' + this._escHtml(laundryType) + '</span>');
        if (heatingType)    chips.push('<span class="pcb-chip"><i class="fas fa-fire"></i> ' + this._escHtml(heatingType) + '</span>');
        if (coolingType)    chips.push('<span class="pcb-chip"><i class="fas fa-snowflake"></i> ' + this._escHtml(coolingType) + '</span>');
        if (garageSpaces)   chips.push('<span class="pcb-chip"><i class="fas fa-car-side"></i> ' + this._escHtml(garageSpaces) + ' Space(s)</span>');
        if (evCharging && evCharging !== 'none') chips.push('<span class="pcb-chip"><i class="fas fa-charging-station"></i> EV: ' + this._escHtml(evCharging) + '</span>');
        if (parkingFee)     chips.push('<span class="pcb-chip"><i class="fas fa-dollar-sign"></i> $' + parseFloat(parkingFee).toLocaleString('en-US') + '/mo Parking</span>');
        const chipsHtml = chips.length ? '<div class="pcb-chips">' + chips.join('') + '</div>' : '';

        // Back-to-listing link — only shown when a property ID was passed
        const activeToken = (this.state.propertyContext && this.state.propertyContext.shareToken) || '';
        const backHref = (window.CP_CONFIG && window.CP_CONFIG.LISTING_SITE_URL ? window.CP_CONFIG.LISTING_SITE_URL : 'https://choice-properties-site.pages.dev')
            + '/property.html?id=' + encodeURIComponent(id)
            + (activeToken ? '#share=' + encodeURIComponent(activeToken) : '');
        const backLinkHtml = id
            ? '<a href="' + this._escHtml(backHref) + '" class="pcb-back-link" target="_blank" rel="noopener">' +
                  '<i class="fas fa-arrow-left"></i> <span data-i18n="viewListing">View listing</span>' +
              '</a>'
            : '';

        const banner = document.createElement('div');
        banner.id = 'propertyContextBanner';
        banner.className = 'property-context-banner';
        banner.setAttribute('role', 'note');
        banner.setAttribute('aria-label', 'Property you are applying for');
        this._setTrustedHtml(banner, this._html`
            <div class="pcb-inner">
                <div class="pcb-left">
                    <div class="pcb-icon"><i class="fas fa-home"></i></div>
                    <div class="pcb-text">
                        <div class="pcb-label" data-i18n="applyingFor">Applying for</div>
                        <div class="pcb-name">${displayName}</div>
                        ${this._safeHtml(metaLine ? '<div class="pcb-meta">' + metaLine + '</div>' : '')}
                        ${this._safeHtml(chipsHtml)}
                    </div>
                </div>
                <div class="pcb-right">
                    <div class="pcb-managed">
                        <i class="fas fa-shield-alt"></i>
                        <span><span data-i18n="managedBy">Managed by</span> <strong>Choice Properties</strong></span>
                    </div>
                    ${this._safeHtml(backLinkHtml)}
                </div>
            </div>
        `);

        // Insert before the progress bar
        const progressContainer = document.querySelector('.progress-container');
        if (progressContainer && progressContainer.parentNode) {
            progressContainer.parentNode.insertBefore(banner, progressContainer);
        } else {
            const container = document.querySelector('.container');
            if (container) container.insertBefore(banner, container.firstChild);
        }
    }

    // ─────────────────────────────────────────────────────────────────────
    // NO-CONTEXT PROMPT — shown when the form is opened without URL params.
    // Guides the applicant to manually enter the property address on Step 1.
    // ─────────────────────────────────────────────────────────────────────
    _showNoContextPrompt() {
        const banner = document.createElement('div');
        banner.id = 'noContextBanner';
        banner.className = 'no-context-banner';
        banner.setAttribute('role', 'note');
        banner.setAttribute('aria-label', 'Property address required');
        const tNc = this.getTranslations();
        const listingSiteUrl = (window.CP_CONFIG && window.CP_CONFIG.LISTING_SITE_URL ? window.CP_CONFIG.LISTING_SITE_URL : 'https://choice-properties-site.pages.dev') + '/listings.html';
        this._setTrustedHtml(banner, this._html`
            <div class="ncb-inner">
                <div class="ncb-icon"><i class="fas fa-map-marker-alt"></i></div>
                <div class="ncb-text">
                    <div class="ncb-title" data-i18n="noContextTitle">${tNc.noContextTitle}</div>
                    <div class="ncb-sub" data-i18n="noContextSub">${tNc.noContextSub}</div>
                    <a href="${listingSiteUrl}" class="ncb-browse-link" data-i18n="browseListings">
                        <i class="fas fa-search"></i>Browse Available Listings
                    </a>
                </div>
            </div>
        `);

        const progressContainer = document.querySelector('.progress-container');
        if (progressContainer && progressContainer.parentNode) {
            progressContainer.parentNode.insertBefore(banner, progressContainer);
        } else {
            const container = document.querySelector('.container');
            if (container) container.insertBefore(banner, container.firstChild);
        }

        // Softly highlight the property address field when it is visible
        const addrField = document.getElementById('propertyAddress');
        if (addrField) {
            addrField.style.borderColor = '#c9a04a';
            addrField.style.boxShadow   = '0 0 0 3px rgba(201,160,74,0.18)';
            addrField.addEventListener('input', function onInput() {
                addrField.style.borderColor = '';
                addrField.style.boxShadow   = '';
                addrField.removeEventListener('input', onInput);
            }, { once: true });
        }
    }

    // Simple HTML escaper used in the property banner
    _escHtml(str) {
        return String(str)
            .replace(/&/g, '&amp;')
            .replace(/</g, '&lt;')
            .replace(/>/g, '&gt;')
            .replace(/"/g, '&quot;');
    }

    setupOfflineDetection() {
        window.addEventListener('online', () => {
            this.setState({ isOnline: true });
        });
        window.addEventListener('offline', () => {
            this.setState({ isOnline: false });
        });
        this.setState({ isOnline: navigator.onLine });
    }

    setState(newState) {
        this.state = { ...this.state, ...newState };
        this.updateUIState();
    }

    updateUIState() {
        const offlineIndicator = document.getElementById('offlineIndicator');
        if (offlineIndicator) {
            offlineIndicator.style.display = this.state.isOnline ? 'none' : 'block';
        }
        const submitBtn = document.getElementById('mainSubmitBtn');
        if (submitBtn) {
            submitBtn.disabled = !this.state.isOnline;
            submitBtn.title = this.state.isOnline ? '' : 'You are offline';
        }
    }

    // ---------- Geoapify ----------
    setupGeoapify() {
        const apiKey = (window.CP_CONFIG && window.CP_CONFIG.GEOAPIFY_API_KEY) || '';
          if (!apiKey) {
              console.warn('[CP] GEOAPIFY_API_KEY not configured — address autocomplete disabled');
              return;
          }
        const fields = ['propertyAddress', 'currentAddress', 'employerAddress'];
        fields.forEach(id => {
            const input = document.getElementById(id);
            if (!input) return;
            // Wrap in a relative-positioned container for dropdown positioning
            // Use the existing form-group as the anchor if possible, else create a wrapper
            let container = input.closest('.form-group');
            if (!container) {
                container = document.createElement('div');
                container.style.position = 'relative';
                input.parentNode.insertBefore(container, input);
                container.appendChild(input);
            } else {
                // Ensure the form-group has relative positioning
                container.style.position = 'relative';
            }
            const dropdown = document.createElement('div');
            dropdown.className = 'autocomplete-dropdown';
            container.appendChild(dropdown);
            input.addEventListener('input', this.debounce(async (e) => {
                if (e && e.isTrusted === false) { dropdown.style.display = 'none'; return; }
                const text = e.target.value;
                if (text.length < 3) {
                    dropdown.style.display = 'none';
                    return;
                }
                try {
                    const response = await fetch(`https://api.geoapify.com/v1/geocode/autocomplete?text=${encodeURIComponent(text)}&filter=countrycode:us&apiKey=${apiKey}`);
                    const data = await response.json();
                    if (data.features && data.features.length > 0) {
                        dropdown.replaceChildren();
                        data.features.forEach(feature => {
                            const item = document.createElement('div');
                            const cleanedFmt = String(feature.properties.formatted || '').replace(/\s+0(?=,|$)/g, '');
                            item.textContent = cleanedFmt;
                            item.addEventListener('click', () => {
                                input.value = cleanedFmt;
                                dropdown.style.display = 'none';
                                this.saveProgress();
                            });
                            dropdown.appendChild(item);
                        });
                        dropdown.style.display = 'block';
                    } else {
                        dropdown.style.display = 'none';
                    }
                } catch (err) {
                    console.error('Geocoding error:', err);
                }
            }, 300));
            document.addEventListener('click', (e) => {
                if (!container.contains(e.target)) dropdown.style.display = 'none';
            });
        });
    }

    // ---------- Input formatting (phone w/ cursor-preservation, SSN mode) ----------
    setupInputFormatting() {
        const formatUsPhoneWithCursor = (el) => {
            const raw = el.value;
            const selStart = typeof el.selectionStart === 'number' ? el.selectionStart : raw.length;
            let rawDigits = raw.replace(/\D/g, '');
            let digitsBeforeCursor = raw.slice(0, selStart).replace(/\D/g, '').length;
            // Strip leading US country code "1" on pasted/autofilled 11-digit numbers (e.g. +1 (405) 555-1234)
            if (rawDigits.length >= 11 && rawDigits[0] === '1') {
                rawDigits = rawDigits.slice(1);
                if (digitsBeforeCursor > 0) digitsBeforeCursor -= 1;
            }
            const digits = rawDigits.slice(0, 10);
            const m = digits.match(/(\d{0,3})(\d{0,3})(\d{0,4})/);
            const formatted = !m[2] ? m[1] : '(' + m[1] + ') ' + m[2] + (m[3] ? '-' + m[3] : '');
            if (raw !== formatted) {
                el.value = formatted;
                if (document.activeElement === el && typeof el.setSelectionRange === 'function') {
                    let pos = 0;
                    let seen = 0;
                    while (pos < formatted.length && seen < digitsBeforeCursor) {
                        if (/\d/.test(formatted[pos])) seen++;
                        pos++;
                    }
                    el.setSelectionRange(pos, pos);
                }
            }
            // Keep valid 10-digit phone numbers clean immediately (never flash error on 11th keystroke)
            if (digits.length === 10) {
                this.clearError(el);
                el.classList.add('is-valid');
                el.classList.remove('is-invalid');
            }
        };

        const formatPhoneEl = (el) => {
            if (!el || el.dataset.phoneBound) return;
            el.dataset.phoneBound = '1';
            el.addEventListener('input', () => {
                formatUsPhoneWithCursor(el);
            });
        };
        this._formatPhoneEl = formatPhoneEl;
        ['phone', 'secondaryPhone', 'landlordPhone', 'supervisorPhone', 'ref1Phone', 'ref2Phone', 'emergencyPhone'].forEach(id => {
            formatPhoneEl(document.getElementById(id));
        });

        const ssnEl = document.getElementById('ssn');
        if (ssnEl) {
            ssnEl.addEventListener('input', (e) => {
                const mode = this._getPrimarySsnMode();
                e.target.value = String(e.target.value || '').replace(/\D/g, '').slice(0, 4);
                if (this._validateSsnByMode(e.target.value, mode).ok) {
                    this.clearError(ssnEl);
                    ssnEl.classList.add('is-valid');
                    ssnEl.classList.remove('is-invalid');
                }
            });
            ssnEl.addEventListener('blur', () => this.validateField(ssnEl));
        }
    }

    // ---------- Shared Canonical Role, Financial & Fee Rules (mirrors _shared/application-rules.ts) ----------
    _normalizeApplicantType(raw, isPrimary = false) {
        if (isPrimary) return 'primary';
        const val = String(raw || '').trim().toLowerCase().replace(/[\s-]+/g, '_');
        if (val === 'primary' || val === 'primary_applicant') return 'primary';
        if (val.includes('guarantor')) return 'guarantor';
        if (val.includes('co_signer') || val.includes('cosigner') || val === 'signer') return 'co_signer';
        return 'co_applicant';
    }

    _normalizeSubmissionMethod(raw) {
        const val = String(raw || '').trim().toLowerCase();
        if (val === 'invited' || val === 'invite' || val === 'method_b' || val === 'private_link' || val === 'self_complete') {
            return 'invited';
        }
        return 'primary_completed';
    }

    _isOccupyingRole(applicantType) {
        return applicantType === 'primary' || applicantType === 'co_applicant';
    }

    _getRoleDisplayLabel(applicantType, lang) {
        const l = lang || this.state.language || 'en';
        if (l === 'es') {
            if (applicantType === 'primary') return 'Solicitante Principal';
            if (applicantType === 'guarantor') return 'Garante (No Ocupante)';
            if (applicantType === 'co_signer') return 'Co-Firmante (Apoyo Financiero)';
            return 'Co-Solicitante (Adulto Ocupante)';
        }
        if (applicantType === 'primary') return 'Primary Applicant';
        if (applicantType === 'guarantor') return 'Guarantor (Non-Occupying)';
        if (applicantType === 'co_signer') return 'Co-Signer (Financial Support)';
        return 'Co-Applicant (Occupying Adult)';
    }

    _getShortRoleLabel(applicantType, lang) {
        const l = lang || this.state.language || 'en';
        if (l === 'es') {
            if (applicantType === 'primary') return 'Principal';
            if (applicantType === 'guarantor') return 'Garante';
            if (applicantType === 'co_signer') return 'Co-Firmante';
            return 'Co-Solicitante';
        }
        if (applicantType === 'primary') return 'Primary';
        if (applicantType === 'guarantor') return 'Guarantor';
        if (applicantType === 'co_signer') return 'Co-Signer';
        return 'Co-Applicant';
    }

    _getJurisdictionFeeNote(stateCode, lang) {
        const code = String(stateCode || '').trim().toUpperCase().slice(0, 2);
        const l = lang || this.state.language || 'en';
        const enNotes = {
            NY: 'New York notice: Statutory tenant screening fee cap ($20 per applicant under NY Real Property Law § 238-a) may apply based on property location; coordinator verifies final compliant amount prior to collection.',
            VT: 'Vermont notice: Vermont prohibits charging tenants application screening fees (9 V.S.A. § 4456a); coordinator waives or adjusts fee prior to screening.',
            MA: 'Massachusetts notice: Direct landlord-collected application fees are restricted under M.G.L. c. 186 § 15B unless collected by a licensed broker; coordinator confirms eligibility before billing.',
            CA: 'California notice: Screening fees are capped at actual out-of-pocket screening/processing costs up to the statutory CPI-adjusted maximum (Cal. Civ. Code § 1950.6), with itemized receipt provided upon confirmation.',
            WA: 'Washington notice: Tenant screening disclosures include consumer reporting agency details and itemized receipt prior to billing (RCW 59.18.257).',
            MN: 'Minnesota notice: Screening fees cover actual verification costs and are refundable if screening is not run (Minn. Stat. § 504B.173).',
            CO: 'Colorado notice: Portable screening report rights apply under C.R.S. § 38-12-904; fees are only billed if no qualifying portable report is provided.',
            OR: 'Oregon notice: Screening charges cover actual third-party report/processing costs with itemized receipt protections (ORS 90.295).',
            IL: 'Illinois notice: Cook County / Chicago Just Housing & reusable screening rules may adjust fee collection prior to screening.',
            MD: 'Maryland notice: Screening fee portions exceeding $25 actual verification costs are subject to statutory return requirements (Md. Code, Real Prop. § 8-213).',
        };
        const esNotes = {
            NY: 'Aviso de Nueva York: El límite legal ($20 por solicitante bajo NY Real Property Law § 238-a) puede aplicar según la ubicación; el coordinador verificará el monto final antes del cobro.',
            VT: 'Aviso de Vermont: La ley estatal prohíbe tarifas de evaluación al inquilino (9 V.S.A. § 4456a); el coordinador ajustará o exonerará la tarifa antes de evaluar.',
            MA: 'Aviso de Massachusetts: Las tarifas cobradas directamente por propietarios están restringidas bajo M.G.L. c. 186 § 15B; el coordinador confirmará la elegibilidad antes de cobrar.',
            CA: 'Aviso de California: Las tarifas están limitadas al costo real de verificación hasta el máximo legal (Cal. Civ. Code § 1950.6) con recibo detallado.',
            WA: 'Aviso de Washington: Incluye divulgación de agencia de crédito y recibo detallado antes del cobro (RCW 59.18.257).',
            MN: 'Aviso de Minnesota: Cubren costos reales y son reembolsables si no se realiza la evaluación (Minn. Stat. § 504B.173).',
            CO: 'Aviso de Colorado: Aplican derechos de informe portátil bajo C.R.S. § 38-12-904.',
            OR: 'Aviso de Oregon: Sujeto a protecciones de recibo detallado de costos reales (ORS 90.295).',
            IL: 'Aviso de Illinois: Reglas locales como Just Housing del Condado de Cook pueden ajustar el cobro.',
            MD: 'Aviso de Maryland: Montos que excedan $25 en costos reales están sujetos a devolución legal (Md. Code, Real Prop. § 8-213).',
        };
        return (l === 'es' ? esNotes[code] : enNotes[code]) || null;
    }

    _parseMoney(val) {
        if (typeof val === 'number') return Number.isFinite(val) && val > 0 ? val : 0;
        const cleaned = String(val ?? '').replace(/[^0-9.]/g, '');
        if (!cleaned) return 0;
        const num = parseFloat(cleaned);
        return Number.isFinite(num) && num > 0 ? num : 0;
    }

    _syncPaymentMethodUi() {
        const selectIds = ['primaryPaymentMethod', 'alternativePaymentMethod', 'thirdChoicePaymentMethod'];
        const chosen = [];
        selectIds.forEach((selectId) => {
            const selEl = document.getElementById(selectId);
            const val = selEl ? selEl.value.trim() : '';
            if (val) chosen.push(val);
        });
        const dupWarn = document.getElementById('paymentDuplicateWarning');
        if (dupWarn) {
            const hasDup = new Set(chosen).size < chosen.length;
            dupWarn.style.display = hasDup ? 'flex' : 'none';
        }
        const mirrorPrimary = document.getElementById('mb-pay-primary');
        const mainPrimarySel = document.getElementById('primaryPaymentMethod');
        if (mirrorPrimary && mainPrimarySel) {
            mirrorPrimary.value = mainPrimarySel.value || '';
        }
        const coList = window.__CP_MEMBER_MODE ? [] : (this._collectCoApplicants ? this._collectCoApplicants() : []);
        const hasCo = coList.length > 0;
        const hhCard = document.getElementById('householdPaymentModeCard');
        const hhModeEl = document.getElementById('householdPaymentMode');
        const payerWrap = document.getElementById('feePayerDetails');
        if (hhCard) hhCard.style.display = hasCo ? 'block' : 'none';
        const mode = hasCo && hhModeEl ? String(hhModeEl.value || 'centralized') : 'centralized';
        if (payerWrap) {
            payerWrap.style.display = (hasCo && mode === 'member_covered') ? 'block' : 'none';
        }
        const payerNameEl = document.getElementById('feePayerName');
        if (payerNameEl) {
            if (hasCo && mode === 'member_covered') payerNameEl.setAttribute('required', 'required');
            else payerNameEl.removeAttribute('required');
        }
        if (typeof this._renderHouseholdPaymentPreview === 'function') {
            this._renderHouseholdPaymentPreview();
        }
    }

    _renderHouseholdPaymentPreview(feeSummaryOverride) {
        const previewEl = document.getElementById('householdPaymentPreview');
        if (!previewEl) return;
        const lang = this.state.language || 'en';
        const coList = window.__CP_MEMBER_MODE ? [] : (this._collectCoApplicants ? this._collectCoApplicants() : []);
        if (!coList.length) {
            previewEl.classList.remove('is-visible');
            previewEl.replaceChildren();
            return;
        }
        const feeSummary = feeSummaryOverride || this._calculateHouseholdFee(coList);
        const total = feeSummary.totalFee;
        const perFee = this.state.applicationFee > 0 ? this.state.applicationFee : 50;
        const hhMode = document.getElementById('householdPaymentMode')?.value || 'centralized';
        const payerName = (document.getElementById('feePayerName')?.value || '').trim();
        const payerRole = document.getElementById('feePayerRole')?.value || 'co_applicant';
        let msg = '';
        if (hhMode === 'split') {
            const parts = (feeSummary.feeBreakdown || []).map((item) => {
                const shortName = String(item.name || '').trim().split(/\s+/)[0] || item.role_label;
                return lang === 'es'
                    ? `${shortName}: $${item.fee.toFixed(0)}`
                    : `${shortName} pays $${item.fee.toFixed(0)}`;
            });
            msg = parts.length
                ? parts.join(' · ')
                : (lang === 'es' ? `Cada adulto paga $${perFee.toFixed(0)} por separado.` : `Each adult pays $${perFee.toFixed(0)} individually.`);
        } else if (hhMode === 'member_covered') {
            const who = payerName || (payerRole === 'primary'
                ? (lang === 'es' ? 'Solicitante Principal' : 'Primary Applicant')
                : this._getShortRoleLabel(payerRole, lang));
            msg = lang === 'es'
                ? `${who} cubre el total de $${total.toFixed(0)} del hogar.`
                : `${who} covers $${total.toFixed(0)} total for the household.`;
        } else {
            msg = lang === 'es'
                ? `Tú pagas $${total.toFixed(0)} en total (${feeSummary.feeBreakdown.length} persona${feeSummary.feeBreakdown.length === 1 ? '' : 's'} × $${perFee.toFixed(0)}).`
                : `You pay $${total.toFixed(0)} combined (${feeSummary.feeBreakdown.length} applicant${feeSummary.feeBreakdown.length === 1 ? '' : 's'} × $${perFee.toFixed(0)}).`;
        }
        const icon = document.createElement('i');
        icon.className = 'fas fa-receipt';
        icon.setAttribute('aria-hidden', 'true');
        const span = document.createElement('span');
        span.textContent = msg;
        previewEl.replaceChildren(icon, span);
        previewEl.classList.add('is-visible');
    }

    _calculateHouseholdFee(coListOverride) {
        const lang = this.state.language || 'en';
        const perPersonFee = this.state.applicationFee > 0 ? this.state.applicationFee : 50;
        const creditApplied = !!(document.getElementById('applyCreditCheckbox')?.checked && this.state.availableCredit?.has_credit);
        const coList = Array.isArray(coListOverride)
            ? coListOverride
            : (this._collectCoApplicants ? this._collectCoApplicants() : []);

        const pFirst = document.getElementById('firstName')?.value?.trim() || '';
        const pLast = document.getElementById('lastName')?.value?.trim() || '';
        const primaryName = [pFirst, pLast].filter(Boolean).join(' ') || this._getShortRoleLabel('primary', lang);

        const stateCode = document.getElementById('hiddenPropertyState')?.value?.trim()
            || this.state.propertyContext?.state
            || '';

        const items = [{
            applicant_index: 0,
            name: primaryName,
            applicant_type: 'primary',
            role_label: this._getRoleDisplayLabel('primary', lang),
            submission_method: 'primary_completed',
            is_occupant: true,
            standard_fee: perPersonFee,
            fee: creditApplied ? 0 : perPersonFee,
            included_free: false,
            note: creditApplied
                ? (lang === 'es' ? 'Solicitante principal (Cubierto por crédito)' : 'Primary applicant (Waived via credit)')
                : (lang === 'es' ? 'Tarifa de evaluación del solicitante principal' : 'Primary applicant screening fee'),
        }];

        let coApplicantCount = 0;
        let guarantorCount = 0;
        let coSignerCount = 0;
        let occupyingAdultCount = 1;
        let standardFee = perPersonFee;

        coList.forEach((ca, idx) => {
            const type = this._normalizeApplicantType(ca.applicant_type || ca.role, false);
            const method = this._normalizeSubmissionMethod(ca.submission_method);
            const name = [ca.first_name, ca.last_name].filter(Boolean).join(' ') || this._getShortRoleLabel(type, lang);
            let itemStd = perPersonFee;
            let includedFree = false;
            let note = '';

            if (type === 'co_applicant') {
                coApplicantCount += 1;
                occupyingAdultCount += 1;
                note = lang === 'es'
                    ? 'Evaluación de co-solicitante ocupante ($50)'
                    : 'Occupying co-applicant screening ($50)';
            } else if (type === 'guarantor') {
                guarantorCount += 1;
                note = lang === 'es' ? 'Evaluación financiera de garante' : 'Guarantor financial screening';
            } else {
                coSignerCount += 1;
                note = lang === 'es' ? 'Evaluación financiera de co-firmante' : 'Co-signer financial screening';
            }

            standardFee += itemStd;
            const fee = creditApplied ? 0 : itemStd;
            if (creditApplied && itemStd > 0) {
                note = lang === 'es' ? `${note} (Cubierto por crédito)` : `${note} (Waived via credit)`;
            }

            items.push({
                applicant_index: idx + 1,
                name,
                applicant_type: type,
                role_label: this._getRoleDisplayLabel(type, lang),
                submission_method: method,
                is_occupant: this._isOccupyingRole(type),
                standard_fee: itemStd,
                fee,
                included_free: includedFree,
                note,
            });
        });

        const totalFee = creditApplied ? 0 : standardFee;
        const rawMode = document.getElementById('householdPaymentMode')?.value || 'centralized';
        const householdPaymentMode = coList.length > 0
            ? (rawMode === 'split' || rawMode === 'member_covered' ? rawMode : 'centralized')
            : 'centralized';
        const rawPayerRole = String(document.getElementById('feePayerRole')?.value || '').trim().toLowerCase();
        const isCoveredByOtherMember = householdPaymentMode === 'member_covered' && Boolean(rawPayerRole) && rawPayerRole !== 'primary';
        const initialAmountDue = creditApplied
            ? 0
            : householdPaymentMode === 'split'
                ? Math.min(perPersonFee, totalFee)
                : isCoveredByOtherMember
                    ? 0
                    : totalFee;
        const paidScreeningCount = items.filter(i => i.fee > 0).length;

        return {
            perPersonFee,
            standardFee,
            totalFee,
            initialAmountDue,
            primaryShareFee: initialAmountDue,
            householdPaymentMode,
            creditApplied,
            paidScreeningCount,
            occupyingAdultCount,
            coApplicantCount,
            guarantorCount,
            coSignerCount,
            additionalCount: coList.length,
            screenedAdultCount: 1 + coList.length,
            feeBreakdown: items,
            jurisdictionFeeNote: this._getJurisdictionFeeNote(stateCode, lang),
        };
    }

    _calculateHouseholdFinancials(coListOverride) {
        const p = new URLSearchParams(window.location.search);
        const rent = this._parseMoney(p.get('rent') || document.getElementById('hiddenListedRent')?.value || '0');
        const primaryIncome = this._parseMoney(document.getElementById('monthlyIncome')?.value)
            + this._parseMoney(document.getElementById('otherIncome')?.value);

        const coList = Array.isArray(coListOverride)
            ? coListOverride
            : (this._collectCoApplicants ? this._collectCoApplicants() : []);

        let coApplicantIncome = 0;
        let guarantorIncome = 0;
        let coSignerIncome = 0;
        let occupyingAdultCount = 1;
        let coApplicantCount = 0;
        let guarantorCount = 0;
        let coSignerCount = 0;
        let pendingInvitedIncomeCount = 0;

        coList.forEach(ca => {
            const type = this._normalizeApplicantType(ca.applicant_type || ca.role, false);
            const method = this._normalizeSubmissionMethod(ca.submission_method);
            const amt = method === 'invited'
                ? 0
                : (this._parseMoney(ca.monthly_income) + this._parseMoney(ca.other_income));
            if (method === 'invited') pendingInvitedIncomeCount += 1;

            if (type === 'co_applicant') {
                occupyingAdultCount += 1;
                coApplicantCount += 1;
                coApplicantIncome += amt;
            } else if (type === 'guarantor') {
                guarantorCount += 1;
                guarantorIncome += amt;
            } else {
                coSignerCount += 1;
                coSignerIncome += amt;
            }
        });

        const householdMonthlyIncome = primaryIncome + coApplicantIncome;
        const totalFinancialSupport = householdMonthlyIncome + guarantorIncome + coSignerIncome;

        return {
            primaryMonthlyIncome: primaryIncome,
            coApplicantMonthlyIncome: coApplicantIncome,
            householdMonthlyIncome,
            guarantorMonthlyIncome: guarantorIncome,
            coSignerMonthlyIncome: coSignerIncome,
            totalFinancialSupport,
            occupyingAdultCount,
            coApplicantCount,
            guarantorCount,
            coSignerCount,
            pendingInvitedIncomeCount,
            listedRent: rent > 0 ? rent : null,
        };
    }

    // ---------- Income-to-Rent Ratio Display (Removed per user request) ----------
    setupIncomeRatioDisplay() {
        // Removed
    }

    // ---------- Real-time validation ----------
    setupRealTimeValidation() {
        const form = document.getElementById('rentalApplication');
        if (!form) return;
        const inputs = form.querySelectorAll('input, select, textarea');
        inputs.forEach(input => {
            const refresh = () => {
                // Only validate if the field has been touched (has a value or is losing focus)
                if (input.value.trim() || input.checked) this.validateField(input);
                const activeSection = this.getCurrentSection();
                this.updateFieldsRemainingHint(activeSection);
            };
            input.addEventListener('input', refresh);
            input.addEventListener('change', refresh);
            input.addEventListener('blur', () => {
                this.validateField(input);
                const activeSection = this.getCurrentSection();
                this.updateFieldsRemainingHint(activeSection);
            });
        });
    }

    // ---------- Validation logic ----------
    validateField(field) {
        let isValid = true;
        let errorMessage = 'Required';
        if (field.id === 'ssn' || field.classList.contains('co-ssn-input')) {
            const card = field.closest('.co-applicant-card');
            const mode = card
                ? (card.querySelector('.co-ssn-mode-select')?.value || 'last4')
                : this._getPrimarySsnMode();
            const check = this._validateSsnByMode(field.value, mode);
            if (!check.ok) {
                isValid = false;
                errorMessage = check.error;
            }
        } else if (field.id === 'dob' || field.classList.contains('co-dob-input')) {
            const birthDate = this._parseLocalDate(field.value);
            const now = new Date();
            const todayY = now.getFullYear();
            const todayM = now.getMonth() + 1;
            const todayD = now.getDate();
            if (!field.value) {
                isValid = false;
                errorMessage = this.state.language === 'en' ? 'Please enter date of birth.' : 'Por favor ingrese fecha de nacimiento.';
            } else if (!birthDate) {
                isValid = false;
                errorMessage = this.state.language === 'en' ? 'Please enter a valid date of birth (18+ required).' : 'Por favor ingrese una fecha válida (18+ requerido).';
            } else {
                const bY = birthDate.getFullYear();
                const bM = birthDate.getMonth() + 1;
                const bD = birthDate.getDate();
                let age = todayY - bY;
                if (todayM < bM || (todayM === bM && todayD < bD)) age--;
                if (age < 18) {
                    isValid = false;
                    errorMessage = this.state.language === 'en' ? 'Applicants must be at least 18 years old.' : 'Los solicitantes deben tener al menos 18 años.';
                }
            }
        } else if (field.id === 'requestedMoveIn') {
            const moveInDate = this._parseLocalDate(field.value);
            const today = new Date();
            today.setHours(0, 0, 0, 0);
            if (!field.value) {
                isValid = false;
                errorMessage = this.state.language === 'en' ? 'Please select a move-in date.' : 'Por favor seleccione una fecha de mudanza.';
            } else if (!moveInDate || moveInDate < today) {
                isValid = false;
                errorMessage = this.state.language === 'en' ? 'Move-in date cannot be in the past.' : 'La fecha de mudanza no puede ser en el pasado.';
            }
        } else if (field.hasAttribute('required')) {
            if (field.type === 'checkbox') {
                isValid = field.checked;
            } else if (!field.value.trim()) {
                isValid = false;
            }
            if (!isValid) {
                errorMessage = this.state.language === 'en' ? 'Required' : 'Campo obligatorio';
            }
        }
        if (isValid && field.value.trim()) {
            // Numeric validation for income fields
            if (
                field.id === 'monthlyIncome' ||
                field.id === 'otherIncome' ||
                field.id === 'coMonthlyIncome' ||
                field.classList.contains('co-monthly-income') ||
                field.classList.contains('co-other-income')
            ) {
                const numVal = field.value.replace(/[$,\s]/g, '');
                if (numVal !== '' && (isNaN(parseFloat(numVal)) || parseFloat(numVal) < 0)) {
                    isValid = false;
                    errorMessage = this.state.language === 'en'
                        ? 'Please enter a valid dollar amount (numbers only).'
                        : 'Por favor ingrese un monto válido (solo números).';
                }
            }
            if (field.type === 'email') {
                const email = field.value.trim();
                if (!email.includes('@')) {
                    isValid = false;
                    errorMessage = this.state.language === 'en' ? 'Email must include an @ symbol.' : 'El correo debe incluir un símbolo @.';
                } else {
                    const parts = email.split('@');
                    if (!parts[1] || !parts[1].includes('.')) {
                        isValid = false;
                        errorMessage = this.state.language === 'en' ? 'Add a valid domain (e.g., gmail.com).' : 'Agregue un dominio válido (ej. gmail.com).';
                    } else {
                        const emailRegex = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
                        isValid = emailRegex.test(email);
                        if (!isValid) {
                            errorMessage = this.state.language === 'en' ? 'Enter a valid email (example: name@email.com).' : 'Ingrese un correo válido (ejemplo: nombre@email.com).';
                        }
                    }
                }
            } else if (field.type === 'tel') {
                let phoneDigits = field.value.replace(/\D/g, '');
                if (phoneDigits.length === 11 && phoneDigits[0] === '1') phoneDigits = phoneDigits.slice(1);
                isValid = phoneDigits.length === 10;
                if (!isValid) {
                    errorMessage = this.state.language === 'es'
                        ? 'Ingrese un número válido de 10 dígitos, ej. (555) 123-4567.'
                        : 'Please enter a valid 10-digit US phone number, e.g. (555) 123-4567.';
                }
            }
        }
        if (isValid) {
            this.clearError(field);
            field.classList.add('is-valid');
            field.classList.remove('is-invalid');
        } else {
            this.showError(field, errorMessage);
            field.classList.add('is-invalid');
            field.classList.remove('is-valid');
            field.classList.add('shake');
            setTimeout(() => field.classList.remove('shake'), 400);
        }
        return isValid;
    }

    showError(field, message) {
        field.classList.add('error');
        const errorMsg = field.closest('.form-group')?.querySelector('.error-message');
        if (errorMsg) {
            errorMsg.textContent = message;
            errorMsg.style.display = 'block';
        }
        if (window.CPTracker && field) {
            const fname = field.getAttribute('name') || field.id || 'unknown_field';
            window.CPTracker.track('validation_failed', {
                step: this.getCurrentSection(),
                field: fname,
                reason: message || 'Validation failed',
            });
        }
    }

    clearError(field) {
        field.classList.remove('error');
        const errorMsg = field.closest('.form-group')?.querySelector('.error-message');
        if (errorMsg) {
            errorMsg.style.display = 'none';
        }
    }

    // ---------- Section navigation ----------
    getCurrentSection() {
        const activeSection = document.querySelector('.form-section.active');
        return activeSection ? parseInt(activeSection.id.replace('section', '')) : 1;
    }

    nextSection(currentSection) {
        if (!this.validateStep(currentSection)) return;
        if (currentSection === 4) {
            this._syncCoApplicantsJson();
            this._updateOccupantsCountSync();
        }
        const seq = this._getStepSequence();
        const curIdx = seq.indexOf(currentSection);
        const next = curIdx !== -1 && curIdx + 1 < seq.length ? seq[curIdx + 1] : currentSection + 1;
        this.hideSection(currentSection);
        this._slideDir = 'forward';
        if (window.CPTracker) {
            window.CPTracker.setStepCompleted(currentSection);
            window.CPTracker.setStep(next, false);
        }
        this.showSection(next);
        this.updateProgressBar();
        if (next === 4) {
            this._updateTotalFeeDisplay();
        }
        if (next === 6) {
            if (!window.__CP_MEMBER_MODE) this._syncCoApplicantsJson();
            if (typeof this._rerenderUploadedFiles === 'function') this._rerenderUploadedFiles();
            if (!window.__CP_MEMBER_MODE) {
                this._updateTotalFeeDisplay();
                this._checkApplicationCredit();
            }
            this.generateApplicationSummary();
        }
    }

    previousSection(currentSection) {
        const seq = this._getStepSequence();
        const curIdx = seq.indexOf(currentSection);
        const prev = curIdx > 0 ? seq[curIdx - 1] : (currentSection > 1 ? currentSection - 1 : null);
        if (prev !== null) {
            this.hideSection(currentSection);
            this._slideDir = 'back';
            if (window.CPTracker) window.CPTracker.setStep(prev, true);
            this.showSection(prev);
            this.updateProgressBar();
        }
    }

    hideSection(sectionNumber) {
        const section = document.getElementById(`section${sectionNumber}`);
        if (section) section.classList.remove('active', 'slide-back');
    }

    showSection(sectionNumber) {
        const section = document.getElementById(`section${sectionNumber}`);
        if (section) {
            section.classList.remove('slide-back');
            if (this._slideDir === 'back') section.classList.add('slide-back');
            this._slideDir = null;
            section.classList.add('active');
            window.scrollTo({ top: 0, behavior: 'smooth' });
            this.updateFieldsRemainingHint(sectionNumber);
            this._updateStartOverBtn(sectionNumber);
            if (typeof this._updatePropertyContextChip === 'function') {
                this._updatePropertyContextChip(sectionNumber);
            }
            if (sectionNumber === 5 && typeof this._renderHouseholdPaymentPreview === 'function') {
                this._renderHouseholdPaymentPreview();
            }
        }
    }

    _updatePropertyContextChip(sectionNumber) {
        const chip = document.getElementById('applyPropertyContextChip');
        const textEl = document.getElementById('applyPropertyContextChipText');
        if (!chip || !textEl) return;
        if (window.__CP_MEMBER_MODE || sectionNumber <= 1) {
            chip.classList.remove('is-visible');
            return;
        }
        const ctx = this.state.propertyContext || {};
        const addrInput = document.getElementById('propertyAddress')?.value?.trim() || '';
        const label = addrInput || ctx.addr || ctx.name || '';
        if (!label) {
            chip.classList.remove('is-visible');
            return;
        }
        const prefix = this.state.language === 'es' ? 'Aplicando para: ' : "You're applying for: ";
        textEl.textContent = prefix + label;
        chip.classList.add('is-visible');
    }

    // ---------- Start Over ----------
    _updateStartOverBtn(sectionNumber) {
        const btn = document.getElementById('startOverBtn');
        if (!btn) return;
        btn.classList.toggle('visible', !window.__CP_MEMBER_MODE && sectionNumber > 1);
    }

    _openClearSheet() {
        if (window.CPTracker) window.CPTracker.track('start_over_opened', { step: this.getCurrentSection() });
        document.getElementById('clearFormOverlay').classList.add('open');
        document.getElementById('clearFormSheet').classList.add('open');
    }

    _closeClearSheet() {
        document.getElementById('clearFormOverlay').classList.remove('open');
        document.getElementById('clearFormSheet').classList.remove('open');
    }

    _clearForm() {
        if (window.CPTracker) window.CPTracker.resetSession();
        try { localStorage.removeItem(this.config.LOCAL_STORAGE_KEY); } catch(e) {}
        location.reload();
    }

    // ---------- What You'll Need Card (Removed) & Step Intros ----------
    _renderWhatYouNeedCard() {
        const card = document.getElementById('whatYouNeedCard');
        if (card) card.remove();
        return;
        const lang = this.state.language || 'en';
        let items;
        if (typeof this._memberWhatYouNeedItems === 'function') {
            items = this._memberWhatYouNeedItems(lang);
        } else if (lang === 'es') {
            items = [
                'Últimos 4 dígitos de SSN o ID oficial',
                'Dirección actual y contacto del propietario',
                'Ingreso mensual y datos de empleo',
                'Opcional: fotos de ID y talones de pago',
            ];
        } else {
            items = [
                'Last 4 digits of SSN (or Gov ID / ITIN)',
                'Current address & landlord contact',
                'Monthly income & employment details',
                'Optional: ID & pay stub photos to speed review',
            ];
        }
        const title = document.createElement('div');
        title.className = 'what-you-need-title';
        title.appendChild(this._icon('fas fa-list-check'));
        title.appendChild(document.createTextNode(lang === 'es' ? 'Lo que necesitará' : 'What you’ll need'));
        const list = document.createElement('ul');
        list.className = 'what-you-need-list';
        items.forEach((text) => {
            const li = document.createElement('li');
            li.appendChild(this._icon('fas fa-check-circle'));
            const span = document.createElement('span');
            span.textContent = text;
            li.appendChild(span);
            list.appendChild(li);
        });
        card.replaceChildren(title, list);
    }

    _updateStepIntros() {
        const lang = this.state.language || 'en';
        const defaults = lang === 'es' ? {
            1: 'Confirme sus datos básicos para vincular su solicitud correctamente.',
            2: 'Indique dónde vive actualmente para verificar su historial de vivienda.',
            3: 'Comparta su fuente de ingresos actual. Independientes, jubilados y estudiantes son bienvenidos.',
            5: 'Solo los últimos 4 dígitos del SSN (nunca el SSN completo) — encriptado para evaluación.',
            6: 'Revise sus respuestas, adjunte documentos opcionales y confirme abajo.',
        } : {
            1: 'Confirm your basic details so we can match you to the right application.',
            2: 'Tell us where you currently live so we can verify your housing history.',
            3: 'Share your current income source. Self-employed, retired, and student applicants are welcome.',
            5: 'Last 4 digits of SSN only (never full SSN) — encrypted and used strictly for screening.',
            6: 'Review your answers, attach optional documents to speed up approval, and confirm below.',
        };
        const overrides = this._memberStepIntroOverrides || {};
        [1, 2, 3, 5, 6].forEach((n) => {
            const el = document.getElementById(`stepIntro${n}`);
            if (!el) return;
            const custom = overrides[lang]?.[n] || overrides[n];
            el.textContent = custom || defaults[n] || '';
        });
        const tip = document.getElementById('uploadSwitchTipText');
        if (tip) {
            tip.textContent = lang === 'es'
                ? '¿Cambiará de app en su teléfono para buscar un recibo o ID? Sus datos permanecen guardados mientras esta pestaña siga abierta.'
                : 'Switching apps on your phone to grab a pay stub or ID? Your entries stay saved while this tab stays open.';
        }
    }

    _getShortStepDestName(stepNum, lang) {
        const custom = this._memberStepLabelOverrides?.[lang]?.[stepNum] || this._memberStepLabelOverrides?.[stepNum];
        if (custom) return custom;
        const mapEn = {
            1: 'Your Info',
            2: 'Residency',
            3: 'Employment',
            4: 'Household',
            5: 'Identity & Details',
            6: 'Review & Submit',
        };
        const mapEs = {
            1: 'Sus Datos',
            2: 'Residencia',
            3: 'Empleo',
            4: 'Hogar',
            5: 'Identidad',
            6: 'Revisar y Enviar',
        };
        return (lang === 'es' ? mapEs : mapEn)[stepNum] || '';
    }

    _updateNextButtonLabels() {
        const lang = this.state.language || 'en';
        const seq = this._getStepSequence();
        seq.forEach((stepNum, idx) => {
            const section = document.getElementById(`section${stepNum}`);
            if (!section) return;
            const nextBtn = section.querySelector('.btn-next');
            if (!nextBtn) return;
            const nextStep = seq[idx + 1];
            const span = nextBtn.querySelector('[data-i18n="nextStep"]') || nextBtn.querySelector('span');
            if (!span) return;
            if (nextStep) {
                const dest = this._getShortStepDestName(nextStep, lang);
                span.textContent = lang === 'es'
                    ? (dest ? `Continuar a ${dest}` : 'Continuar')
                    : (dest ? `Continue to ${dest}` : 'Continue');
            } else {
                span.textContent = lang === 'es' ? 'Continuar' : 'Continue';
            }
        });
    }

    _showStepErrorBanner(section, labels) {
        if (!section) return;
        let banner = section.querySelector('.step-error-banner');
        if (!labels || labels.length === 0) {
            if (banner) banner.remove();
            return;
        }
        const lang = this.state.language || 'en';
        if (!banner) {
            banner = document.createElement('div');
            banner.className = 'step-error-banner';
            banner.setAttribute('role', 'alert');
            section.insertBefore(banner, section.firstChild);
        }
        const shown = labels.slice(0, 3);
        const extra = labels.length - shown.length;
        const listStr = shown.join(', ') + (extra > 0 ? (lang === 'es' ? ` y ${extra} más` : ` and ${extra} more`) : '');
        const icon = this._icon('fas fa-exclamation-circle');
        const body = document.createElement('div');
        const strong = document.createElement('strong');
        strong.textContent = lang === 'es'
            ? 'Revise algunos campos antes de continuar'
            : 'Please check a few fields before continuing';
        const desc = document.createElement('span');
        desc.textContent = listStr;
        body.append(strong, desc);
        banner.replaceChildren(icon, body);
    }

    _clearStepErrorBanner(section) {
        if (!section) return;
        const banner = section.querySelector('.step-error-banner');
        if (banner) banner.remove();
    }

    // ---------- Fields-remaining hint on Next button ----------
    updateFieldsRemainingHint(sectionNumber) {
        const section = document.getElementById(`section${sectionNumber}`);
        if (!section) return;
        const nextBtn = section.querySelector('.btn-next');
        if (!nextBtn) return;

        let hint = nextBtn.parentElement.querySelector('.btn-hint');
        if (!hint) {
            hint = document.createElement('span');
            hint.className = 'btn-hint';
            nextBtn.parentElement.appendChild(hint);
        }

        const inputs = section.querySelectorAll('input[required], select[required], textarea[required]');
        let emptyCount = 0;
        inputs.forEach(input => {
            if (input.type !== 'hidden' && !input.offsetParent) return;
            if (input.type === 'checkbox') {
                if (!input.checked) emptyCount++;
            } else if (!input.value.trim()) {
                emptyCount++;
            }
        });

        const lang = this.state.language || 'en';
        if (emptyCount > 0) {
            hint.textContent = lang === 'es'
                ? (emptyCount === 1 ? 'Falta 1 campo requerido' : `Faltan ${emptyCount} campos requeridos`)
                : (emptyCount === 1 ? '1 required field left' : `${emptyCount} required fields left`);
            hint.classList.add('has-remaining');
            hint.classList.remove('all-ready');
        } else {
            hint.textContent = lang === 'es' ? 'Listo para continuar ✓' : 'All required fields complete ✓';
            hint.classList.remove('has-remaining');
            hint.classList.add('all-ready');
            this._clearStepErrorBanner(section);
        }
    }

    updateProgressBar() {
        const currentSection = this.getCurrentSection();
        const seq = this._getStepSequence();
        const curIdx = Math.max(0, seq.indexOf(currentSection));
        const total = seq.length;
        const progress = total > 1 ? (curIdx / (total - 1)) * 100 : 100;
        const progressFill = document.getElementById('progressFill');
        if (progressFill) progressFill.style.width = `${progress}%`;
        const progressContainer = document.querySelector('.progress-container');
        const lang = this.state.language || 'en';
        const t = this.getTranslations();
        const baseStepNames = [t.step1Label, t.step2Label, t.step3Label, t.step4Label, t.step5Label, t.step6Label];
        const getStepLabel = (stepNum) => {
            const custom = this._memberStepLabelOverrides?.[lang]?.[stepNum] || this._memberStepLabelOverrides?.[stepNum];
            return custom || baseStepNames[stepNum - 1] || '';
        };
        const progressText = total === 1
            ? `${getStepLabel(currentSection)}`
            : `${t.stepPrefix} ${curIdx + 1} ${t.stepOf} ${total}: ${getStepLabel(currentSection)}`;
        if (progressContainer) progressContainer.setAttribute('data-progress-text', progressText);
        let displayNum = 0;
        for (let i = 1; i <= 6; i++) {
            const step = document.getElementById(`step${i}`);
            if (!step) continue;
            const stepIdx = seq.indexOf(i);
            step.classList.remove('active', 'completed', 'clickable-step');
            step.removeAttribute('role');
            step.removeAttribute('tabindex');
            if (stepIdx === -1) {
                step.style.display = 'none';
                continue;
            }
            displayNum++;
            step.style.display = '';
            const lblEl = step.querySelector('.step-label');
            if (lblEl) lblEl.textContent = getStepLabel(i);
            const numEl = step.querySelector('.step-number');
            if (stepIdx < curIdx) {
                step.classList.add('completed', 'clickable-step');
                step.setAttribute('role', 'button');
                step.setAttribute('tabindex', '0');
                if (numEl) numEl.replaceChildren(this._icon('fas fa-check'));
            } else {
                if (numEl) numEl.textContent = String(displayNum);
            }
            if (i === currentSection) step.classList.add('active');
        }
        this._updateNextButtonLabels();
    }

    // ---------- Step validation ----------
    validateStep(stepNumber) {
        const section = document.getElementById(`section${stepNumber}`);
        if (!section) return true;
        if (stepNumber === 2 && this._syncPriorResidenceVisibility) this._syncPriorResidenceVisibility();
        if (stepNumber === 5) {
            this._syncPrimarySsnModeUi();
            if (this._syncDisclosureExplanations) this._syncDisclosureExplanations();
            if (this._syncPaymentMethodUi) this._syncPaymentMethodUi(false);
        }
        const inputs = section.querySelectorAll('input, select, textarea');
        let isStepValid = true;
        let firstInvalidField = null;
        inputs.forEach(input => {
            // Skip inputs inside hidden containers
            if (input.type !== 'hidden' && !input.offsetParent) return;
            if (input.hasAttribute('required')) {
                if (!this.validateField(input)) {
                    isStepValid = false;
                    if (!firstInvalidField) firstInvalidField = input;
                }
            } else if (input.value && input.value.trim() && (input.type === 'tel' || input.type === 'email')) {
                if (!this.validateField(input)) {
                    isStepValid = false;
                    if (!firstInvalidField) firstInvalidField = input;
                }
            }
        });
        if (stepNumber === 1 && !window.__CP_MEMBER_MODE) {
            // Block progression if no property ID — visitor opened /apply/ directly
            const hiddenPropId = document.getElementById('hiddenPropertyId');
            if (!hiddenPropId || !hiddenPropId.value.trim()) {
                const existingErr = document.getElementById('noPropIdError');
                if (!existingErr) {
                    const errBanner = document.createElement('div');
                    errBanner.id = 'noPropIdError';
                    errBanner.className = 'no-context-banner';
                    errBanner.setAttribute('role', 'alert');
                    const listingUrl = (window.CP_CONFIG && window.CP_CONFIG.LISTING_SITE_URL
                        ? window.CP_CONFIG.LISTING_SITE_URL
                        : 'https://choice-properties-site.pages.dev') + '/listings.html';
                    this._setTrustedHtml(errBanner, this._html`<div class="ncb-inner" style="border:2px solid #e65100">
                        <div class="ncb-icon"><i class="fas fa-exclamation-triangle" style="color:#e65100"></i></div>
                        <div class="ncb-text">
                        <div class="ncb-title" style="color:#e65100">No property selected</div>
                        <div class="ncb-sub">Please choose a property from our listings before applying. Applications must be linked to an available property.</div>
                        <a href="${listingUrl}" class="ncb-browse-link"><i class="fas fa-search"></i> Browse Available Listings</a>
                        </div></div>`);
                    const progressContainer = document.querySelector('.progress-container');
                    if (progressContainer && progressContainer.parentNode) {
                        progressContainer.parentNode.insertBefore(errBanner, progressContainer);
                    }
                    errBanner.scrollIntoView({ behavior: 'smooth', block: 'center' });
                }
                isStepValid = false;
            }
        }
        if (stepNumber === 4) {
            const hasCoApplicant = document.getElementById('hasCoApplicant');
            const coSection = document.getElementById('coApplicantSection');
            if (hasCoApplicant && hasCoApplicant.checked && coSection && coSection.style.display !== 'none') {
                const cards = coSection.querySelectorAll('.co-applicant-card');
                const primaryEmailVal = (document.getElementById('email')?.value || '').trim().toLowerCase();
                const seenEmails = new Set(primaryEmailVal ? [primaryEmailVal] : []);

                cards.forEach((card) => {
                    this._syncCardFieldVisibility(card);
                    const wasCollapsed = card.classList.contains('is-collapsed');
                    if (wasCollapsed) card.classList.remove('is-collapsed');
                    let cardHasErr = false;

                    const reqEls = card.querySelectorAll('input[required], select[required], textarea[required]');
                    reqEls.forEach((el) => {
                        if (el.type !== 'hidden' && !el.offsetParent) return;
                        if (!this.validateField(el)) {
                            isStepValid = false;
                            cardHasErr = true;
                            if (!firstInvalidField) firstInvalidField = el;
                        }
                    });

                    const emailEl = card.querySelector('.co-email-input');
                    if (emailEl && emailEl.value.trim()) {
                        const em = emailEl.value.trim().toLowerCase();
                        if (seenEmails.has(em)) {
                            const dupMsg = this.state.language === 'es'
                                ? 'Cada solicitante debe tener un correo electrónico único.'
                                : 'Each applicant must have a unique email address.';
                            this.showError(emailEl, dupMsg);
                            emailEl.classList.add('is-invalid');
                            isStepValid = false;
                            cardHasErr = true;
                            if (!firstInvalidField) firstInvalidField = emailEl;
                        } else {
                            seenEmails.add(em);
                        }
                    }

                    const consentEl = card.querySelector('.co-consent-input');
                    if (consentEl && !consentEl.checked) {
                        const cardMethod = this._normalizeSubmissionMethod(card.querySelector('.co-method-radio:checked')?.value);
                        const consentErr = cardMethod === 'invited'
                            ? (this.state.language === 'en' ? 'You must confirm adding this individual to send their private link.' : 'Debe confirmar la inclusión de esta persona para enviar su enlace privado.')
                            : (this.state.language === 'en' ? 'You must authorize screening on behalf of this individual.' : 'Debe autorizar la evaluación en nombre de esta persona.');
                        this.showError(consentEl, consentErr);
                        consentEl.classList.add('is-invalid');
                        isStepValid = false;
                        cardHasErr = true;
                        if (!firstInvalidField) firstInvalidField = consentEl;
                    }

                    if (wasCollapsed && !cardHasErr) {
                        card.classList.add('is-collapsed');
                    } else if (cardHasErr) {
                        const colBtn = card.querySelector('.co-collapse-btn');
                        if (colBtn) colBtn.setAttribute('aria-expanded', 'true');
                    }
                    if (typeof this._updateCoCardSummary === 'function') this._updateCoCardSummary(card);
                });
                this._syncCoApplicantsJson();
            }
        }
        if (stepNumber === 5 && !window.__CP_MEMBER_MODE) {
            // Validate "Preferred Contact Method" — at least one checkbox required
            const _contactChecked = section.querySelectorAll('input[name="Preferred Contact Method"]:checked');
            const _contactErrEl   = document.getElementById('contactMethodError');
            if (_contactChecked.length === 0) {
                const _firstContact = section.querySelector('input[name="Preferred Contact Method"]');
                const _contactMsg   = this.state.language === 'en'
                    ? 'Please select at least one contact method'
                    : 'Por favor seleccione al menos un método de contacto';
                if (_contactErrEl) { _contactErrEl.textContent = _contactMsg; _contactErrEl.style.display = 'block'; }
                if (_firstContact) { _firstContact.classList.add('is-invalid'); }
                isStepValid = false;
                if (!firstInvalidField) firstInvalidField = _firstContact || _contactErrEl;
            } else {
                if (_contactErrEl) _contactErrEl.style.display = 'none';
                section.querySelectorAll('input[name="Preferred Contact Method"]').forEach(cb => cb.classList.remove('is-invalid'));
            }

            // Validate "Preferred Time" — at least one checkbox required
            const _timeChecked = section.querySelectorAll('input[name="Preferred Time"]:checked');
            const _timeErrEl   = document.getElementById('preferredTimeError');
            if (_timeChecked.length === 0) {
                const _firstTime = section.querySelector('input[name="Preferred Time"]');
                const _timeMsg   = this.state.language === 'en'
                    ? 'Please select at least one availability window'
                    : 'Por favor seleccione al menos una ventana de disponibilidad';
                if (_timeErrEl) { _timeErrEl.textContent = _timeMsg; _timeErrEl.style.display = 'block'; }
                if (_firstTime) { _firstTime.classList.add('is-invalid'); }
                isStepValid = false;
                if (!firstInvalidField) firstInvalidField = _firstTime || _timeErrEl;
            } else {
                if (_timeErrEl) _timeErrEl.style.display = 'none';
                section.querySelectorAll('input[name="Preferred Time"]').forEach(cb => cb.classList.remove('is-invalid'));
            }
        }
        if (!isStepValid) {
            const invalidLabels = [];
            section.querySelectorAll('.is-invalid').forEach((inv) => {
                if (inv.type !== 'hidden' && !inv.offsetParent) return;
                const id = inv.id;
                let lbl = id ? section.querySelector(`label[for="${CSS.escape(id)}"]`) : null;
                if (!lbl) lbl = inv.closest('.form-group')?.querySelector('label');
                const txt = (lbl?.textContent || inv.getAttribute('aria-label') || inv.name || '').replace(/\*+/g, '').trim();
                if (txt && !invalidLabels.includes(txt)) invalidLabels.push(txt);
            });
            this._showStepErrorBanner(section, invalidLabels);
            if (firstInvalidField) this.scrollToInvalidField(firstInvalidField);
        } else {
            this._clearStepErrorBanner(section);
        }
        return isStepValid;
    }

    scrollToInvalidField(field) {
        const scrollTarget = field.closest('.form-group') || field;
        scrollTarget.scrollIntoView({ behavior: 'smooth', block: 'center' });
        field.classList.add('shake', 'highlight-field');
        setTimeout(() => field.focus(), 100);
        setTimeout(() => field.classList.remove('shake', 'highlight-field'), 2000);
    }

    // ---------- Conditional fields ----------
    setupConditionalFields() {
        const hasCoApplicantCheck = document.getElementById('hasCoApplicant');
        const coApplicantSection = document.getElementById('coApplicantSection');
        const soloCard = document.getElementById('soloApplyCard');
        const addCard = document.getElementById('addMembersCard');
        const syncSoloAddCards = (isAdding) => {
            if (soloCard) {
                soloCard.classList.toggle('active', !isAdding);
                soloCard.setAttribute('aria-pressed', String(!isAdding));
            }
            if (addCard) {
                addCard.classList.toggle('active', isAdding);
                addCard.setAttribute('aria-pressed', String(isAdding));
            }
        };
        this._syncSoloAddCards = syncSoloAddCards;
        if (hasCoApplicantCheck && coApplicantSection) {
            if (soloCard) {
                soloCard.addEventListener('click', () => {
                    if (hasCoApplicantCheck.checked) {
                        hasCoApplicantCheck.checked = false;
                        hasCoApplicantCheck.dispatchEvent(new Event('change', { bubbles: true }));
                    }
                    syncSoloAddCards(false);
                });
            }
            if (addCard) {
                addCard.addEventListener('click', () => {
                    if (!hasCoApplicantCheck.checked) {
                        hasCoApplicantCheck.checked = true;
                        hasCoApplicantCheck.dispatchEvent(new Event('change', { bubbles: true }));
                    }
                    syncSoloAddCards(true);
                });
            }
            hasCoApplicantCheck.addEventListener('change', (e) => {
                const isAdding = !!e.target.checked;
                syncSoloAddCards(isAdding);
                coApplicantSection.style.display = isAdding ? 'block' : 'none';
                if (isAdding) {
                    const container = document.getElementById('coApplicantsContainer');
                    if (container && container.children.length === 0) {
                        const newCard = this._addCoApplicantCard({});
                        if (newCard) this._focusAndScrollCoCard(newCard);
                    }
                } else {
                    const container = document.getElementById('coApplicantsContainer');
                    if (container) container.replaceChildren();
                }
                this._syncCoApplicantsJson();
                this._updateTotalFeeDisplay();
                this._updateOccupantsCountSync();
                this.updateFieldsRemainingHint(4);
            });
            syncSoloAddCards(hasCoApplicantCheck.checked);
        }
        ['primaryPaymentMethod', 'alternativePaymentMethod', 'thirdChoicePaymentMethod'].forEach((id) => {
            const el = document.getElementById(id);
            if (el) {
                el.addEventListener('change', () => {
                    this._syncPaymentMethodUi(true);
                    this.saveProgress();
                });
            }
        });
        const hhModeSel = document.getElementById('householdPaymentMode');
        if (hhModeSel) {
            hhModeSel.addEventListener('change', () => {
                this._syncPaymentMethodUi(true);
                this._updateTotalFeeDisplay();
                this.saveProgress();
            });
        }
        let feePayerSaveTimer = null;
        ['feePayerRole', 'feePayerName', 'feePayerEmail'].forEach((id) => {
            const el = document.getElementById(id);
            if (el) {
                el.addEventListener('input', () => {
                    if (typeof this._renderHouseholdPaymentPreview === 'function') this._renderHouseholdPaymentPreview();
                    clearTimeout(feePayerSaveTimer);
                    feePayerSaveTimer = setTimeout(() => this.saveProgress(), 350);
                });
                el.addEventListener('change', () => {
                    if (typeof this._renderHouseholdPaymentPreview === 'function') this._renderHouseholdPaymentPreview();
                    this.saveProgress();
                });
            }
        });
        this._syncPaymentMethodUi(false);
        if (typeof this._bindPreSubmitSync === 'function') this._bindPreSubmitSync();
        if (typeof this._syncPreSubmitBoxVisibility === 'function') this._syncPreSubmitBoxVisibility();
        const vehicleYes = document.getElementById('vehicleYes');
        const vehicleNo = document.getElementById('vehicleNo');
        const vehicleDetails = document.getElementById('vehicleDetailsSection');
        if (vehicleYes && vehicleNo && vehicleDetails) {
            const toggleVehicle = () => {
                vehicleDetails.style.display = vehicleYes.checked ? 'block' : 'none';
            };
            vehicleYes.addEventListener('change', toggleVehicle);
            vehicleNo.addEventListener('change', toggleVehicle);
        }

        const setFieldState = (id, { visible = true, required = false, labelEn = null, labelEs = null, placeholderEn = null, placeholderEs = null, hintEl = null, hintEn = '', hintEs = '', clearWhenHidden = true, containerEl = null } = {}) => {
            const lang = this.state.language || 'en';
            const el = document.getElementById(id);
            if (!el) return;
            const wrap = containerEl || el.closest('.form-col') || el.closest('.form-group');
            const lbl = document.querySelector(`label[for="${id}"]`);
            if (!visible) {
                el.removeAttribute('required');
                if (clearWhenHidden) el.value = '';
                el.classList.remove('is-invalid', 'is-valid', 'error');
                this.clearError(el);
                if (lbl) lbl.classList.remove('required');
                if (hintEl) { hintEl.textContent = ''; hintEl.style.display = 'none'; }
                if (wrap) wrap.style.display = 'none';
                return;
            }
            if (wrap) wrap.style.display = '';
            if (required) el.setAttribute('required', 'required');
            else el.removeAttribute('required');
            if (lbl) {
                lbl.classList.toggle('required', Boolean(required));
                if (labelEn) lbl.textContent = lang === 'es' ? (labelEs || labelEn) : labelEn;
            }
            if (placeholderEn !== null && el.placeholder !== undefined) {
                el.placeholder = lang === 'es' ? (placeholderEs || placeholderEn) : placeholderEn;
            }
            if (hintEl) {
                const hText = lang === 'es' ? (hintEs || hintEn) : hintEn;
                hintEl.textContent = hText;
                hintEl.style.display = hText ? 'block' : 'none';
            }
            el.classList.remove('is-invalid');
            this.clearError(el);
        };

        // ── Step 2: Current Housing Status dynamic sync ──
        const housingStatusEl = document.getElementById('housingStatus');
        const firstTimeBanner = document.getElementById('firstTimeRenterBanner');
        const firstTimeBannerTitle = document.getElementById('firstTimeBannerTitle');
        const firstTimeBannerDesc = document.getElementById('firstTimeBannerDesc');
        const syncHousingStatusUi = (rawStatus) => {
            const lang = this.state.language || 'en';
            const status = String(rawStatus !== undefined ? rawStatus : (housingStatusEl ? housingStatusEl.value : '') || '').trim();
            const rentCol = document.getElementById('rentAmountCol');
            const rentHint = document.getElementById('rentAmountHint');
            const reasonGrp = document.getElementById('reasonLeavingGroup');
            const reasonHint = document.getElementById('reasonLeavingHint');
            const llRow = document.getElementById('currentLandlordRow');
            const llNameCol = document.getElementById('landlordNameCol');
            const llPhoneCol = document.getElementById('landlordPhoneCol');
            const llExtEl = document.getElementById('landlordPhoneExt');

            if (firstTimeBanner) {
                if (status === 'First-Time Renter') {
                    firstTimeBanner.style.display = 'flex';
                    if (firstTimeBannerTitle) {
                        firstTimeBannerTitle.textContent = lang === 'es' ? 'Aviso para Primeros Inquilinos' : 'First-Time Renter Notice';
                    }
                    if (firstTimeBannerDesc) {
                        firstTimeBannerDesc.textContent = lang === 'es'
                            ? 'No se requieren referencias de arrendadores anteriores para solicitantes primerizos. Por favor, ingrese su dirección residencial actual arriba para continuar.'
                            : 'Prior landlord references are not required for first-time applicants. Please provide your current residential address above to proceed.';
                    }
                } else if (status === 'Living with Family') {
                    firstTimeBanner.style.display = 'flex';
                    if (firstTimeBannerTitle) {
                        firstTimeBannerTitle.textContent = lang === 'es' ? 'Residencia con Familiares o Amigos' : 'Residing with Family or Friends';
                    }
                    if (firstTimeBannerDesc) {
                        firstTimeBannerDesc.textContent = lang === 'es'
                            ? 'Los datos de contacto del anfitrión o familiar son opcionales. Por favor, ingrese su dirección residencial actual arriba para continuar.'
                            : 'Host or family member contact details are optional. Please provide your current residential address above to proceed.';
                    }
                } else {
                    firstTimeBanner.style.display = 'none';
                }
            }

            if (status === 'Own') {
                setFieldState('rentAmount', { visible: false, hintEl: rentHint, containerEl: rentCol });
                setFieldState('reasonLeaving', {
                    visible: true,
                    required: false,
                    labelEn: 'Reason for moving / selling or relocating (Optional)',
                    labelEs: 'Motivo de mudanza / venta o reubicación (Opcional)',
                    placeholderEn: 'e.g., Selling home, relocating closer to work, downsizing',
                    placeholderEs: 'ej., Venta de vivienda, traslado laboral o cambio de residencia',
                    hintEl: reasonHint,
                    hintEn: 'No landlord or monthly mortgage/rent payment required for homes owned free and clear.',
                    hintEs: 'No se requiere propietario ni pago mensual de renta/hipoteca si es dueño sin hipoteca.',
                    containerEl: reasonGrp,
                });
                if (llRow) llRow.style.display = 'none';
                setFieldState('landlordName', { visible: false, containerEl: llNameCol });
                setFieldState('landlordPhone', { visible: false, containerEl: llPhoneCol });
                if (llExtEl) llExtEl.value = '';
            } else if (status === 'Mortgage') {
                setFieldState('rentAmount', {
                    visible: true,
                    required: true,
                    labelEn: 'Current Monthly Mortgage Payment',
                    labelEs: 'Pago Mensual Actual de Hipoteca',
                    placeholderEn: '$',
                    placeholderEs: '$',
                    hintEl: rentHint,
                    hintEn: 'Approximate monthly PITI or mortgage payment.',
                    hintEs: 'Pago mensual aproximado de su hipoteca actual.',
                    containerEl: rentCol,
                });
                setFieldState('reasonLeaving', {
                    visible: true,
                    required: false,
                    labelEn: 'Reason for moving / relocating (Optional)',
                    labelEs: 'Motivo de mudanza / reubicación (Opcional)',
                    placeholderEn: 'e.g., Selling home, renting out current residence, relocating',
                    placeholderEs: 'ej., Venta o renta de su propiedad actual, traslado',
                    hintEl: reasonHint,
                    containerEl: reasonGrp,
                });
                if (llRow) llRow.style.display = '';
                setFieldState('landlordName', {
                    visible: true,
                    required: false,
                    labelEn: 'Mortgage Lender / Servicer Name (Optional)',
                    labelEs: 'Banco / Administrador de Hipoteca (Opcional)',
                    placeholderEn: 'e.g., Chase, Rocket Mortgage (optional)',
                    placeholderEs: 'ej., Banco o entidad financiera (opcional)',
                    containerEl: llNameCol,
                });
                setFieldState('landlordPhone', {
                    visible: true,
                    required: false,
                    labelEn: 'Lender / Servicer Phone (Optional)',
                    labelEs: 'Teléfono del Banco / Entidad (Opcional)',
                    containerEl: llPhoneCol,
                });
            } else if (status === 'First-Time Renter') {
                setFieldState('rentAmount', {
                    visible: true,
                    required: false,
                    labelEn: 'Current Monthly Housing Contribution ($0 if none)',
                    labelEs: 'Aporte Mensual Actual de Vivienda ($0 si no paga)',
                    placeholderEn: '$0 or monthly contribution',
                    placeholderEs: '$0 o aporte mensual',
                    hintEl: rentHint,
                    hintEn: 'Leave blank or enter $0 if you do not currently pay rent.',
                    hintEs: 'Deje en blanco o ingrese $0 si actualmente no paga renta.',
                    containerEl: rentCol,
                });
                setFieldState('reasonLeaving', {
                    visible: true,
                    required: false,
                    labelEn: 'Reason for moving (Optional)',
                    labelEs: 'Motivo de mudanza (Opcional)',
                    placeholderEn: 'e.g., Moving into my first rental / relocating for work',
                    placeholderEs: 'ej., Mudanza a mi primer alquiler / traslado laboral',
                    hintEl: reasonHint,
                    hintEn: 'No prior landlord reference required for first-time renters.',
                    hintEs: 'No se requiere referencia de propietario previo para primeros inquilinos.',
                    containerEl: reasonGrp,
                });
                if (llRow) llRow.style.display = 'none';
                setFieldState('landlordName', { visible: false, containerEl: llNameCol });
                setFieldState('landlordPhone', { visible: false, containerEl: llPhoneCol });
                if (llExtEl) llExtEl.value = '';
            } else if (status === 'Living with Family') {
                setFieldState('rentAmount', {
                    visible: true,
                    required: false,
                    labelEn: 'Monthly Housing Contribution ($0 if none)',
                    labelEs: 'Aporte Mensual de Vivienda ($0 si no paga)',
                    placeholderEn: '$0 or monthly contribution',
                    placeholderEs: '$0 o aporte mensual',
                    hintEl: rentHint,
                    hintEn: 'Leave blank or enter $0 if you do not pay monthly housing costs.',
                    hintEs: 'Deje en blanco o ingrese $0 si no realiza pago mensual.',
                    containerEl: rentCol,
                });
                setFieldState('reasonLeaving', {
                    visible: true,
                    required: false,
                    labelEn: 'Reason for moving (Optional)',
                    labelEs: 'Motivo de mudanza (Opcional)',
                    placeholderEn: 'e.g., Moving into my own place / relocating for work',
                    placeholderEs: 'ej., Independizarme o traslado cercano al trabajo',
                    hintEl: reasonHint,
                    containerEl: reasonGrp,
                });
                if (llRow) llRow.style.display = '';
                setFieldState('landlordName', {
                    visible: true,
                    required: false,
                    labelEn: 'Host / Family Member Name (Optional)',
                    labelEs: 'Nombre del Anfitrión / Familiar (Opcional)',
                    placeholderEn: 'Person you currently live with (optional)',
                    placeholderEs: 'Familiar o persona con quien reside (opcional)',
                    containerEl: llNameCol,
                });
                setFieldState('landlordPhone', {
                    visible: true,
                    required: false,
                    labelEn: 'Host / Family Member Phone (Optional)',
                    labelEs: 'Teléfono del Anfitrión / Familiar (Opcional)',
                    containerEl: llPhoneCol,
                });
            } else if (status === 'Other') {
                setFieldState('rentAmount', {
                    visible: true,
                    required: false,
                    labelEn: 'Monthly Housing Cost (Optional)',
                    labelEs: 'Costo Mensual de Vivienda (Opcional)',
                    placeholderEn: '$0 or monthly amount',
                    placeholderEs: '$0 o monto mensual',
                    hintEl: rentHint,
                    containerEl: rentCol,
                });
                setFieldState('reasonLeaving', {
                    visible: true,
                    required: true,
                    labelEn: 'Describe Current Housing & Reason for Moving',
                    labelEs: 'Describa su Vivienda Actual y Motivo de Mudanza',
                    placeholderEn: 'e.g., Corporate housing, short-term stay, military housing',
                    placeholderEs: 'ej., Vivienda temporal, vivienda corporativa o militar',
                    hintEl: reasonHint,
                    containerEl: reasonGrp,
                });
                if (llRow) llRow.style.display = '';
                setFieldState('landlordName', {
                    visible: true,
                    required: false,
                    labelEn: 'Property Contact / Manager Name (Optional)',
                    labelEs: 'Contacto / Administrador (Opcional)',
                    placeholderEn: 'Optional verification contact',
                    placeholderEs: 'Contacto de referencia opcional',
                    containerEl: llNameCol,
                });
                setFieldState('landlordPhone', {
                    visible: true,
                    required: false,
                    labelEn: 'Contact Phone (Optional)',
                    labelEs: 'Teléfono de Contacto (Opcional)',
                    containerEl: llPhoneCol,
                });
            } else {
                // Default / 'Rent'
                setFieldState('rentAmount', {
                    visible: true,
                    required: true,
                    labelEn: 'Current Monthly Rent',
                    labelEs: 'Renta Mensual Actual',
                    placeholderEn: '$',
                    placeholderEs: '$',
                    hintEl: rentHint,
                    containerEl: rentCol,
                });
                setFieldState('reasonLeaving', {
                    visible: true,
                    required: true,
                    labelEn: 'Reason for leaving',
                    labelEs: 'Motivo de Desocupación',
                    placeholderEn: '',
                    placeholderEs: '',
                    hintEl: reasonHint,
                    containerEl: reasonGrp,
                });
                if (llRow) llRow.style.display = '';
                setFieldState('landlordName', {
                    visible: true,
                    required: true,
                    labelEn: 'Current Landlord / Property Manager Name',
                    labelEs: 'Propietario / Administrador Actual',
                    placeholderEn: '',
                    placeholderEs: '',
                    containerEl: llNameCol,
                });
                setFieldState('landlordPhone', {
                    visible: true,
                    required: true,
                    labelEn: 'Landlord / Property Manager Phone',
                    labelEs: 'Teléfono del Propietario / Administrador',
                    containerEl: llPhoneCol,
                });
            }

            if (this._syncPriorResidenceVisibility) {
                this._syncPriorResidenceVisibility();
            }

            // Refresh co-applicant cards synced to Primary's address
            const coContainer = document.getElementById('coApplicantsContainer');
            if (coContainer) {
                Array.from(coContainer.children).forEach(card => {
                    if (card.querySelector('.co-same-address')?.checked) {
                        this._syncCardFieldVisibility(card);
                    }
                });
                this._syncCoApplicantsJson();
            }
            this.updateFieldsRemainingHint(2);
        };
        this._syncHousingStatusUi = syncHousingStatusUi;
        if (housingStatusEl) {
            housingStatusEl.addEventListener('change', () => syncHousingStatusUi(housingStatusEl.value));
            syncHousingStatusUi(housingStatusEl.value);
        }

        // ── Step 2: Occupant names helper sync ──
        const syncTotalOccupantsUi = () => {
            const totalOccEl = document.getElementById('totalOccupants');
            const namesEl = document.getElementById('occupantNames');
            const namesHint = document.getElementById('occupantNamesHint');
            if (!totalOccEl || !namesEl) return;
            const count = parseInt(totalOccEl.value || '1', 10) || 1;
            const lang = this.state.language || 'en';
            if (namesHint) {
                if (count <= 1) {
                    namesHint.textContent = lang === 'es'
                        ? 'Deje en blanco si vivirá solo en la propiedad.'
                        : 'Leave blank if you are the sole occupant.';
                    namesHint.style.display = 'block';
                } else {
                    namesHint.textContent = lang === 'es'
                        ? `Incluya los nombres y edades de los ${count - 1} ocupante(s) adicional(es) (adultos y menores).`
                        : `List the names, ages, and relationships of the ${count - 1} other occupant(s) (adults and children).`;
                    namesHint.style.display = 'block';
                }
            }
        };
        this._syncTotalOccupantsUi = syncTotalOccupantsUi;
        const totalOccInput = document.getElementById('totalOccupants');
        if (totalOccInput) {
            totalOccInput.addEventListener('input', syncTotalOccupantsUi);
            totalOccInput.addEventListener('change', syncTotalOccupantsUi);
            syncTotalOccupantsUi();
        }

        // ── SSN Verification Mode & Disclosure Explanations (Step 5) ──
        document.querySelectorAll('input[name="SSN Mode"]').forEach(r => {
            r.addEventListener('change', () => {
                this._syncPrimarySsnModeUi();
                this.updateFieldsRemainingHint(this.getCurrentSection());
            });
        });
        this._syncPrimarySsnModeUi();

        const syncDisclosureExplanations = () => {
            const bYes = document.getElementById('bankruptcyYes');
            const bGrp = document.getElementById('bankruptcyExplanationGroup');
            const bTxt = document.getElementById('bankruptcyExplanation');
            if (bGrp && bTxt) {
                const showB = Boolean(bYes && bYes.checked);
                bGrp.style.display = showB ? 'block' : 'none';
                if (showB) bTxt.setAttribute('required', 'required');
                else { bTxt.removeAttribute('required'); this.clearError(bTxt); bTxt.classList.remove('is-invalid'); }
            }
            const cYes = document.getElementById('criminalYes');
            const cGrp = document.getElementById('criminalExplanationGroup');
            const cTxt = document.getElementById('criminalExplanation');
            if (cGrp && cTxt) {
                const showC = Boolean(cYes && cYes.checked);
                cGrp.style.display = showC ? 'block' : 'none';
                if (showC) cTxt.setAttribute('required', 'required');
                else { cTxt.removeAttribute('required'); this.clearError(cTxt); cTxt.classList.remove('is-invalid'); }
            }
        };
        this._syncDisclosureExplanations = syncDisclosureExplanations;
        document.querySelectorAll('input[name="Has Bankruptcy"], input[name="Has Criminal History"]').forEach(r => {
            r.addEventListener('change', syncDisclosureExplanations);
        });
        syncDisclosureExplanations();

        // ── Employment status: conditionally show/label/require employer & income fields ──
        const toggleEmployerSection = (status) => {
            const lang = this.state.language || 'en';
            const getLabel = (id) => document.querySelector(`label[for="${id}"]`);
            const rowsSeen = new Set();

            const showField = (id, required, labelEn, labelEs) => {
                const el = document.getElementById(id);
                if (!el) return;
                if (required) el.setAttribute('required', 'required');
                else el.removeAttribute('required');
                el.classList.remove('is-invalid');
                this.clearError(el);
                const lbl = getLabel(id);
                if (lbl) {
                    lbl.classList.toggle('required', Boolean(required));
                    if (labelEn) lbl.textContent = lang === 'es' ? labelEs : labelEn;
                }
                const col = el.closest('.form-col') || el.closest('.form-group');
                if (col && !rowsSeen.has(col)) { col.style.display = ''; rowsSeen.add(col); }
            };

            const hideField = (id) => {
                const el = document.getElementById(id);
                if (!el) return;
                el.removeAttribute('required');
                el.value = '';
                el.classList.remove('is-invalid', 'is-valid', 'error');
                this.clearError(el);
                const lbl = getLabel(id);
                if (lbl) lbl.classList.remove('required');
                const col = el.closest('.form-col') || el.closest('.form-group');
                if (col && !rowsSeen.has(col)) { col.style.display = 'none'; rowsSeen.add(col); }
            };

            const empAddrGrp = document.getElementById('employerAddressGroup');
            const supPhoneGrp = document.getElementById('supervisorPhoneGroup');
            const incomeEl = document.getElementById('monthlyIncome');
            const incomeLbl = getLabel('monthlyIncome');
            const incomeHintEl = document.getElementById('incomeHintEl');
            const otherHintEl = document.getElementById('otherIncomeHintEl');

            if (status === 'Unemployed') {
                hideField('employer');
                hideField('employerAddress');
                if (empAddrGrp) empAddrGrp.style.display = 'none';
                hideField('jobTitle');
                hideField('employmentStartDate');
                hideField('employmentDuration');
                hideField('supervisorName');
                hideField('supervisorPhone');
                const supExt = document.getElementById('supervisorPhoneExt');
                if (supExt) supExt.value = '';
                if (supPhoneGrp) supPhoneGrp.style.display = 'none';
                if (incomeLbl) {
                    incomeLbl.classList.add('required');
                    incomeLbl.textContent = lang === 'es'
                        ? 'Ingreso Mensual por Asistencia / Desempleo / Ahorros ($0 si ninguno)'
                        : 'Monthly Assistance / Unemployment / Savings Draw ($0 if none)';
                }
                if (incomeEl) incomeEl.placeholder = '0';
                if (incomeHintEl) {
                    incomeHintEl.textContent = lang === 'es'
                        ? 'Ingrese 0 si depende de ahorros, co-solicitante o garante.'
                        : 'Enter 0 if relying on savings, co-applicant, or guarantor.';
                }
                if (otherHintEl) {
                    otherHintEl.textContent = lang === 'es'
                        ? 'Beneficios por desempleo, ahorros, pensión alimenticia o ayuda familiar.'
                        : 'Unemployment benefits, savings, child support, or family assistance.';
                }
            } else if (status === 'Retired') {
                showField('employer', false, 'Primary Retirement / Pension Source (Optional)', 'Fuente de Jubilación / Pensión (Opcional)');
                showField('employerAddress', false, 'Former Employer / Agency Address (Optional)', 'Dirección de Ex Empleador / Agencia (Opcional)');
                if (empAddrGrp) empAddrGrp.style.display = '';
                showField('jobTitle', false, 'Former Job Title (Optional)', 'Cargo Anterior (Opcional)');
                showField('employmentStartDate', false, 'Retirement Start Date (Optional)', 'Fecha de Retiro (Opcional)');
                showField('employmentDuration', false, 'Years Retired / Duration (Optional)', 'Años Retirado (Opcional)');
                hideField('supervisorName');
                hideField('supervisorPhone');
                if (supPhoneGrp) supPhoneGrp.style.display = 'none';
                if (incomeLbl) {
                    incomeLbl.classList.add('required');
                    incomeLbl.textContent = lang === 'es'
                        ? 'Ingreso Mensual de Jubilación / Pensión / Beneficios'
                        : 'Monthly Retirement / Pension / Benefit Income';
                }
                if (incomeEl) incomeEl.placeholder = lang === 'es' ? 'ej. 2800' : 'e.g. 2800';
                if (incomeHintEl) {
                    incomeHintEl.textContent = lang === 'es'
                        ? 'Seguro Social, pensión, anualidad o retiro de inversión.'
                        : 'Social Security, pension, annuity, or retirement draw.';
                }
                if (otherHintEl) {
                    otherHintEl.textContent = lang === 'es'
                        ? 'Ahorros, dividendos, ingresos por alquiler u otros beneficios.'
                        : 'Investments, savings draw, disability, or additional benefits.';
                }
            } else if (status === 'Student') {
                showField('employer', false, 'School / Institution Name (Optional)', 'Escuela / Institución (Opcional)');
                showField('employerAddress', false, 'Institution Address (Optional)', 'Dirección de la Institución (Opcional)');
                if (empAddrGrp) empAddrGrp.style.display = '';
                showField('jobTitle', false, 'Program / Field of Study (Optional)', 'Programa / Campo de Estudio (Opcional)');
                showField('employmentStartDate', false, 'Enrollment Start Date (Optional)', 'Fecha de Inicio (Opcional)');
                showField('employmentDuration', false, 'Years at Institution (Optional)', 'Años en la institución (Opcional)');
                hideField('supervisorName');
                hideField('supervisorPhone');
                if (supPhoneGrp) supPhoneGrp.style.display = 'none';
                if (incomeLbl) {
                    incomeLbl.classList.add('required');
                    incomeLbl.textContent = lang === 'es'
                        ? 'Ingreso Mensual / Ayuda Financiera / Apoyo'
                        : 'Monthly Income / Financial Aid / Support';
                }
                if (incomeEl) incomeEl.placeholder = lang === 'es' ? 'ej. 1200 o 0' : 'e.g. 1200 or 0';
                if (incomeHintEl) {
                    incomeHintEl.textContent = lang === 'es'
                        ? 'Ingrese $0 si cuenta con respaldo familiar, beca o garante.'
                        : 'Enter $0 if supported by savings, family assistance, or a guarantor.';
                }
                if (otherHintEl) {
                    otherHintEl.textContent = lang === 'es'
                        ? 'Becas, estipendios, ayuda estudiantil o apoyo familiar.'
                        : 'Grants, scholarships, stipend, or family support.';
                }
            } else if (status === 'Self-employed') {
                showField('employer', true, 'Business / Trade Name', 'Nombre del Negocio');
                showField('employerAddress', false, 'Business Address (Optional)', 'Dirección del Negocio (Opcional)');
                if (empAddrGrp) empAddrGrp.style.display = '';
                showField('jobTitle', true, 'Your Role / Occupation', 'Su Rol / Cargo');
                showField('employmentStartDate', false, 'Business Start Date (Optional)', 'Fecha de Inicio (Opcional)');
                showField('employmentDuration', true, 'How long in business?', '¿Cuánto tiempo en el negocio?');
                hideField('supervisorName');
                hideField('supervisorPhone');
                if (supPhoneGrp) supPhoneGrp.style.display = 'none';
                if (incomeLbl) {
                    incomeLbl.classList.add('required');
                    incomeLbl.textContent = lang === 'es'
                        ? 'Ingreso Bruto Mensual del Negocio'
                        : 'Gross Monthly Business Income';
                }
                if (incomeEl) incomeEl.placeholder = lang === 'es' ? 'ej. 4500' : 'e.g. 4500';
                if (incomeHintEl) {
                    incomeHintEl.textContent = lang === 'es'
                        ? 'Ingreso mensual bruto promedio antes de impuestos.'
                        : 'Average monthly gross business income before taxes.';
                }
                if (otherHintEl) {
                    otherHintEl.textContent = lang === 'es'
                        ? 'Fuentes adicionales (trabajo independiente, rentas, inversiones).'
                        : 'Supplemental sources (side contracts, investments, support).';
                }
            } else {
                showField('employer', true, 'Employer', 'Empleador');
                showField('employerAddress', false, 'Employer / Business Address (Optional)', 'Dirección del Empleador (Opcional)');
                if (empAddrGrp) empAddrGrp.style.display = '';
                showField('jobTitle', true, 'Job Title', 'Puesto');
                showField('employmentStartDate', false, 'Start Date (Optional)', 'Fecha de Inicio (Opcional)');
                showField('employmentDuration', true, 'How long at this job?', '¿Cuánto tiempo en este trabajo?');
                showField('supervisorName', true, 'Supervisor Name', 'Nombre del supervisor');
                showField('supervisorPhone', true, 'Supervisor Phone', 'Teléfono del supervisor');
                if (supPhoneGrp) supPhoneGrp.style.display = '';
                if (incomeLbl) {
                    incomeLbl.classList.add('required');
                    incomeLbl.textContent = lang === 'es' ? 'Ingreso Mensual Bruto' : 'Gross Monthly Income';
                }
                if (incomeEl) incomeEl.placeholder = lang === 'es' ? 'ej. 3500' : 'e.g. 3500';
                if (incomeHintEl) {
                    incomeHintEl.textContent = lang === 'es' ? 'Antes de impuestos y deducciones' : 'Before taxes and deductions';
                }
                if (otherHintEl) {
                    otherHintEl.textContent = lang === 'es'
                        ? 'Fuentes suplementarias (ej., discapacidad, pensión)'
                        : 'Child support, disability, etc.';
                }
            }
            this.updateFieldsRemainingHint(3);
        };

        const empStatusEl = document.getElementById('employmentStatus');
        if (empStatusEl) {
            empStatusEl.addEventListener('change', () => toggleEmployerSection(empStatusEl.value));
            toggleEmployerSection(empStatusEl.value);
        }
        this._toggleEmployerSection = toggleEmployerSection;
    }

    async _compressImageFile(file) {
        if (!file || !/^image\/(jpeg|jpg|png|webp)$/i.test(file.type || '')) return file;
        if (file.size <= 600 * 1024) return file;
        return new Promise((resolve) => {
            const img = new Image();
            const objUrl = URL.createObjectURL(file);
            img.onload = () => {
                URL.revokeObjectURL(objUrl);
                try {
                    const maxDim = 1800;
                    let { width, height } = img;
                    if (width > maxDim || height > maxDim) {
                        const scale = Math.min(maxDim / width, maxDim / height);
                        width = Math.round(width * scale);
                        height = Math.round(height * scale);
                    }
                    const canvas = document.createElement('canvas');
                    canvas.width = width;
                    canvas.height = height;
                    const ctx = canvas.getContext('2d');
                    if (!ctx) { resolve(file); return; }
                    ctx.drawImage(img, 0, 0, width, height);
                    canvas.toBlob((blob) => {
                        if (!blob || blob.size >= file.size) { resolve(file); return; }
                        const cleanName = (file.name || 'photo').replace(/\.(png|webp|jpeg|jpg)$/i, '') + '.jpg';
                        resolve(new File([blob], cleanName, { type: 'image/jpeg' }));
                    }, 'image/jpeg', 0.82);
                } catch (_) {
                    resolve(file);
                }
            };
            img.onerror = () => {
                URL.revokeObjectURL(objUrl);
                resolve(file);
            };
            img.src = objUrl;
        });
    }

    async _uploadQueuedDocumentsAfterSubmit(appId, portalUploadToken) {
        const files = Array.isArray(this._uploadedFiles) ? this._uploadedFiles : [];
        if (!files.length) return { total: 0, uploadedCount: 0, failedNames: [] };
        const supaUrl = (window.CP_CONFIG && window.CP_CONFIG.SUPABASE_URL) ? window.CP_CONFIG.SUPABASE_URL.replace(/\/$/, '') : '';
        const anonKey = (window.CP_CONFIG && window.CP_CONFIG.SUPABASE_ANON_KEY) || '';
        if (!supaUrl || !anonKey || !portalUploadToken || !appId) {
            return { total: files.length, uploadedCount: 0, failedNames: files.map(f => f.name) };
        }
        const endpoint = supaUrl + '/functions/v1/request-upload-url';
        let uploadedCount = 0;
        const failedNames = [];
        for (const f of files) {
            try {
                if (window.CPTracker) window.CPTracker.track('doc_upload_started', { step: 6, field: f._docType || 'document_upload' });
                const reqRes = await fetch(endpoint, {
                    method: 'POST',
                    headers: {
                        'Content-Type': 'application/json',
                        'apikey': anonKey,
                    },
                    body: JSON.stringify({
                        app_id: appId,
                        portal_upload_token: portalUploadToken,
                        file_name: f.name,
                        file_type: f.type || 'application/octet-stream',
                        doc_type: f._docType || 'applicant_upload',
                        doc_side: f._docSide || null,
                        applicant_index: typeof f._applicantIndex === 'number' ? f._applicantIndex : 0,
                    }),
                });
                const reqJson = await reqRes.json().catch(() => null);
                if (!reqRes.ok || !reqJson || !reqJson.signed_url || !reqJson.document_id) {
                    failedNames.push(f.name);
                    if (window.CPTracker) window.CPTracker.track('doc_upload_failed', { step: 6, field: f._docType || 'document_upload', reason: 'Signed URL request failed' });
                    continue;
                }
                const putRes = await fetch(reqJson.signed_url, {
                    method: 'PUT',
                    headers: { 'Content-Type': f.type || 'application/octet-stream' },
                    body: f,
                });
                if (!putRes.ok) {
                    failedNames.push(f.name);
                    if (window.CPTracker) window.CPTracker.track('doc_upload_failed', { step: 6, field: f._docType || 'document_upload', reason: 'Storage PUT HTTP ' + putRes.status });
                    continue;
                }
                await fetch(endpoint, {
                    method: 'POST',
                    headers: {
                        'Content-Type': 'application/json',
                        'apikey': anonKey,
                    },
                    body: JSON.stringify({
                        action: 'mark_uploaded',
                        document_id: reqJson.document_id,
                        portal_upload_token: portalUploadToken,
                        file_size: f.size,
                    }),
                }).catch(() => {});
                uploadedCount++;
                if (window.CPTracker) window.CPTracker.track('doc_upload_succeeded', { step: 6, field: f._docType || 'document_upload' });
            } catch (_) {
                failedNames.push(f.name);
                if (window.CPTracker) window.CPTracker.track('doc_upload_failed', { step: 6, field: f._docType || 'document_upload', reason: 'Network error' });
            }
        }
        return { total: files.length, uploadedCount, failedNames };
    }

    setupFileUploads() {
        this._uploadedFiles = [];
        const grid = document.getElementById('docSlotsGrid');
        if (!grid) return;

        const MAX_SIZE  = 10 * 1024 * 1024; // 10 MB raw/compressed file via signed URL
        const MAX_FILES = 12;

        const SLOTS = [
            {
                key: 'gov_id_front',
                docType: 'government_id',
                docSide: 'front',
                icon: 'fas fa-id-card',
                titleEn: 'Government ID — Front',
                titleEs: 'Identificación Oficial — Frente',
                hintEn: "Driver's license, state ID, or passport photo page",
                hintEs: 'Licencia de conducir, ID estatal o pasaporte',
                multi: false,
                recommended: true,
            },
            {
                key: 'gov_id_back',
                docType: 'government_id',
                docSide: 'back',
                icon: 'fas fa-id-card-clip',
                titleEn: 'Government ID — Back',
                titleEs: 'Identificación Oficial — Reverso',
                hintEn: 'Back of driver’s license or state ID (if applicable)',
                hintEs: 'Reverso de la licencia o ID estatal (si aplica)',
                multi: false,
            },
            {
                key: 'pay_stub',
                docType: 'pay_stub',
                docSide: null,
                icon: 'fas fa-file-invoice-dollar',
                titleEn: 'Pay Stubs / Proof of Income',
                titleEs: 'Talones de Pago / Comprobante',
                hintEn: 'Last 2–3 recent pay stubs or income offer letters',
                hintEs: 'Últimos 2–3 recibos recientes o comprobante de ingresos',
                multi: true,
                recommended: true,
            },
            {
                key: 'bank_statement',
                docType: 'bank_statement',
                docSide: null,
                icon: 'fas fa-building-columns',
                titleEn: 'Bank Statements',
                titleEs: 'Estados de Cuenta Bancarios',
                hintEn: 'Most recent 1–2 monthly bank statement PDFs/screenshots',
                hintEs: 'Últimos 1–2 estados de cuenta bancarios mensuales',
                multi: true,
            },
            {
                key: 'guarantor_support',
                docType: 'guarantor_support',
                docSide: null,
                icon: 'fas fa-handshake',
                titleEn: 'Guarantor / Co-Signer Support',
                titleEs: 'Respaldo de Garante / Co-Firmante',
                hintEn: 'Income or reserve proof if applying with a supporter',
                hintEs: 'Comprobante financiero del garante o co-firmante',
                multi: true,
            },
            {
                key: 'other',
                docType: 'applicant_upload',
                docSide: null,
                icon: 'fas fa-folder-plus',
                titleEn: 'Other Supporting Docs',
                titleEs: 'Otros Documentos de Apoyo',
                hintEn: 'Tax return, benefit letter, ITIN notice, etc.',
                hintEs: 'Declaración de impuestos, carta de beneficios, etc.',
                multi: true,
            },
        ];

        const updateMeter = () => {
            const meter   = document.getElementById('uploadMeter');
            const countEl = document.getElementById('uploadMeterCount');
            const ofEl    = document.getElementById('uploadMeterOfText');
            const usedEl  = document.getElementById('uploadMeterUsed');
            const barEl   = document.getElementById('uploadMeterBar');
            if (!meter) return;
            const lang  = this.state.language || 'en';
            const count = this._uploadedFiles.length;
            const totalMb = this._uploadedFiles.reduce((s, f) => s + (f.size || 0), 0) / (1024 * 1024);
            const pct = Math.min(100, Math.round((count / MAX_FILES) * 100));
            if (countEl) countEl.textContent = String(count);
            if (ofEl) ofEl.textContent = lang === 'es' ? `de ${MAX_FILES} archivos listos` : `of ${MAX_FILES} files ready`;
            if (usedEl) usedEl.textContent = totalMb.toFixed(2);
            if (barEl) {
                barEl.style.width = pct + '%';
                barEl.style.background = pct >= 90 ? '#f59e0b' : 'var(--secondary)';
            }
            meter.style.display = count > 0 ? 'block' : 'none';
        };

        const showUploadErr = (msg) => {
            const ue = document.getElementById('uploadError');
            if (ue) {
                ue.textContent = msg;
                ue.style.display = 'block';
                setTimeout(() => { ue.style.display = 'none'; }, 5500);
            }
        };

        const addSlotFiles = async (slot, rawFiles, applicantIndex) => {
            if (typeof this._memberUploadHandler === 'function') {
                await this._memberUploadHandler(slot, rawFiles, showUploadErr);
                return;
            }
            const lang = this.state.language || 'en';
            for (const origFile of Array.from(rawFiles || [])) {
                const isAllowed = /\.(pdf|jpe?g|png|webp)$/i.test(origFile.name) || /^(application\/pdf|image\/(jpeg|jpg|png|webp))$/i.test(origFile.type || '');
                if (!isAllowed) {
                    showUploadErr(lang === 'es'
                        ? `"${origFile.name}" no es un archivo válido (acepta PDF, JPG, PNG, WebP).`
                        : `"${origFile.name}" is not a supported format (PDF, JPG, PNG, WebP accepted).`);
                    continue;
                }
                if (origFile.size > MAX_SIZE) {
                    showUploadErr(lang === 'es'
                        ? `"${origFile.name}" supera el límite de 10 MB.`
                        : `"${origFile.name}" exceeds the 10 MB per-file limit.`);
                    continue;
                }
                if (!slot.multi) {
                    this._uploadedFiles = this._uploadedFiles.filter(f => f._slotKey !== slot.key || f._applicantIndex !== applicantIndex);
                }
                if (this._uploadedFiles.length >= MAX_FILES) {
                    showUploadErr(lang === 'es' ? `Máximo de ${MAX_FILES} archivos permitidos.` : `Maximum of ${MAX_FILES} files permitted.`);
                    break;
                }
                const compressed = await this._compressImageFile(origFile);
                compressed._slotKey = slot.key;
                compressed._docType = slot.docType;
                compressed._docSide = slot.docSide;
                compressed._applicantIndex = applicantIndex;
                if (/^image\//i.test(compressed.type || '') || /\.(jpe?g|png|webp)$/i.test(compressed.name)) {
                    const reader = new FileReader();
                    reader.onload = (ev) => { compressed._dataUrl = ev.target.result; renderSlots(); };
                    reader.readAsDataURL(compressed);
                }
                this._uploadedFiles.push(compressed);
            }
            renderSlots();
        };

        const renderSlots = () => {
            const lang = this.state.language || 'en';
            const coList = this._collectCoApplicants ? this._collectCoApplicants() : [];
            const pName = [(document.getElementById('firstName')?.value || '').trim(), (document.getElementById('lastName')?.value || '').trim()].filter(Boolean).join(' ');

            const buildApplicantOptions = (selectEl, selectedIdx) => {
                const optP = document.createElement('option');
                optP.value = '0';
                optP.textContent = (lang === 'es' ? 'Para: ' : 'For: ') + (pName || this._getShortRoleLabel('primary', lang));
                selectEl.appendChild(optP);
                coList.forEach((ca, idx) => {
                    const opt = document.createElement('option');
                    opt.value = String(idx + 1);
                    const type = this._normalizeApplicantType(ca.applicant_type || ca.role, false);
                    const cName = [ca.first_name, ca.last_name].filter(Boolean).join(' ') || `${this._getShortRoleLabel(type, lang)} #${idx + 2}`;
                    opt.textContent = `${lang === 'es' ? 'Para' : 'For'}: ${cName}`;
                    selectEl.appendChild(opt);
                });
                selectEl.value = String(selectedIdx || 0);
            };

            const cards = SLOTS.map(slot => {
                const slotFiles = this._uploadedFiles.map((f, idx) => ({ f, idx })).filter(x => x.f._slotKey === slot.key);
                const serverFiles = Array.isArray(this._memberServerDocs)
                    ? this._memberServerDocs.filter(d => d._slotKey === slot.key)
                    : [];
                const uploadingName = this._memberUploadingSlots ? this._memberUploadingSlots[slot.key] : '';
                const isUploading = Boolean(uploadingName);
                const totalSlotCount = slotFiles.length + serverFiles.length;
                const card = document.createElement('div');
                card.className = 'doc-slot-card' + (totalSlotCount ? ' has-files' : '');

                const head = document.createElement('div');
                head.className = 'doc-slot-head';
                const titleSpan = document.createElement('span');
                titleSpan.className = 'doc-slot-title';
                titleSpan.appendChild(this._icon(slot.icon));
                titleSpan.appendChild(document.createTextNode(' ' + (lang === 'es' ? slot.titleEs : slot.titleEn)));
                const badge = document.createElement('span');
                if (isUploading) {
                    badge.className = 'doc-slot-badge uploading';
                    badge.appendChild(this._icon('fas fa-circle-notch fa-spin'));
                    badge.appendChild(document.createTextNode(' ' + (lang === 'es' ? 'Subiendo…' : 'Uploading…')));
                } else if (totalSlotCount) {
                    badge.className = 'doc-slot-badge attached';
                    badge.textContent = lang === 'es' ? `${totalSlotCount} listo(s)` : `${totalSlotCount} attached`;
                } else if (slot.recommended) {
                    badge.className = 'doc-slot-badge recommended';
                    badge.textContent = lang === 'es' ? 'Recomendado' : 'Recommended';
                } else {
                    badge.className = 'doc-slot-badge';
                    badge.textContent = lang === 'es' ? 'Opcional' : 'Optional';
                }
                head.append(titleSpan, badge);

                const hint = document.createElement('div');
                hint.className = 'doc-slot-sub';
                hint.textContent = lang === 'es' ? slot.hintEs : slot.hintEn;

                const appSel = document.createElement('select');
                appSel.className = 'doc-slot-assignee';
                appSel.setAttribute('aria-label', 'Assign document to applicant');
                buildApplicantOptions(appSel, slot._selectedApplicant || 0);
                appSel.addEventListener('change', () => {
                    slot._selectedApplicant = parseInt(appSel.value, 10) || 0;
                });
                if (window.__CP_MEMBER_MODE) {
                    appSel.style.display = 'none';
                }

                const actions = document.createElement('div');
                actions.className = 'doc-slot-actions';

                const fileInp = document.createElement('input');
                fileInp.type = 'file';
                fileInp.accept = '.pdf,.jpg,.jpeg,.png,.webp,image/*,application/pdf';
                fileInp.multiple = slot.multi;
                fileInp.style.display = 'none';
                fileInp.addEventListener('change', async () => {
                    await addSlotFiles(slot, fileInp.files, parseInt(appSel.value, 10) || 0);
                    fileInp.value = '';
                });

                const camInp = document.createElement('input');
                camInp.type = 'file';
                camInp.accept = 'image/*';
                camInp.setAttribute('capture', 'environment');
                camInp.style.display = 'none';
                camInp.addEventListener('change', async () => {
                    await addSlotFiles(slot, camInp.files, parseInt(appSel.value, 10) || 0);
                    camInp.value = '';
                });

                const browseBtn = document.createElement('button');
                browseBtn.type = 'button';
                browseBtn.className = 'doc-slot-btn';
                browseBtn.disabled = isUploading;
                browseBtn.appendChild(this._icon('fas fa-folder-open'));
                browseBtn.appendChild(document.createTextNode(' ' + (totalSlotCount && !slot.multi ? (lang === 'es' ? 'Reemplazar' : 'Replace') : (lang === 'es' ? 'Elegir Archivo' : 'Browse File'))));
                browseBtn.addEventListener('click', () => fileInp.click());

                const camBtn = document.createElement('button');
                camBtn.type = 'button';
                camBtn.className = 'doc-slot-btn doc-slot-btn--cam';
                camBtn.disabled = isUploading;
                camBtn.appendChild(this._icon('fas fa-camera'));
                camBtn.appendChild(document.createTextNode(' ' + (lang === 'es' ? 'Cámara' : 'Take Photo')));
                camBtn.addEventListener('click', () => camInp.click());

                actions.append(fileInp, camInp, browseBtn, camBtn);

                const fileListWrap = document.createElement('div');
                fileListWrap.className = 'doc-slot-files';
                if (isUploading) {
                    const row = document.createElement('div');
                    row.className = 'doc-slot-file-row is-uploading';
                    const spBadge = document.createElement('span');
                    spBadge.className = 'doc-slot-pdf-icon';
                    spBadge.appendChild(this._icon('fas fa-spinner fa-spin'));
                    const meta = document.createElement('div');
                    meta.className = 'doc-slot-file-meta';
                    const nm = document.createElement('div');
                    nm.className = 'doc-slot-file-name';
                    nm.textContent = uploadingName;
                    const st = document.createElement('div');
                    st.className = 'doc-slot-file-size';
                    st.textContent = lang === 'es' ? 'Subiendo de forma segura…' : 'Uploading securely…';
                    meta.append(nm, st);
                    row.append(spBadge, meta);
                    fileListWrap.appendChild(row);
                }
                serverFiles.forEach((sd) => {
                    const row = document.createElement('div');
                    row.className = 'doc-slot-file-row';
                    const pdfBadge = document.createElement('span');
                    pdfBadge.className = 'doc-slot-pdf-icon';
                    pdfBadge.appendChild(this._icon(sd.isImage ? 'fas fa-file-image' : 'fas fa-file-pdf'));
                    row.appendChild(pdfBadge);
                    const meta = document.createElement('div');
                    meta.className = 'doc-slot-file-meta';
                    const nm = document.createElement('div');
                    nm.className = 'doc-slot-file-name';
                    nm.textContent = sd.file_name || 'Document';
                    const status = document.createElement('div');
                    status.className = 'doc-slot-file-size';
                    const tag = document.createElement('span');
                    tag.className = 'cp-doc-uploaded-tag';
                    tag.appendChild(this._icon('fas fa-check'));
                    tag.appendChild(document.createTextNode(' ' + (lang === 'es' ? 'Subido' : 'Uploaded')));
                    status.appendChild(tag);
                    meta.append(nm, status);
                    row.appendChild(meta);
                    fileListWrap.appendChild(row);
                });
                slotFiles.forEach(({ f, idx }) => {
                    const row = document.createElement('div');
                    row.className = 'doc-slot-file-row';
                    if (f._dataUrl) {
                        const img = document.createElement('img');
                        img.src = f._dataUrl;
                        img.alt = f.name;
                        img.className = 'doc-slot-thumb';
                        row.appendChild(img);
                    } else {
                        const pdfBadge = document.createElement('span');
                        pdfBadge.className = 'doc-slot-pdf-icon';
                        pdfBadge.appendChild(this._icon('fas fa-file-pdf'));
                        row.appendChild(pdfBadge);
                    }
                    const meta = document.createElement('div');
                    meta.className = 'doc-slot-file-meta';
                    const nm = document.createElement('div');
                    nm.className = 'doc-slot-file-name';
                    nm.textContent = f.name;
                    const kb = document.createElement('div');
                    kb.className = 'doc-slot-file-size';
                    kb.textContent = `${(f.size / 1024).toFixed(0)} KB`;
                    meta.append(nm, kb);

                    const rmBtn = document.createElement('button');
                    rmBtn.type = 'button';
                    rmBtn.className = 'doc-slot-remove';
                    rmBtn.setAttribute('aria-label', 'Remove ' + f.name);
                    rmBtn.replaceChildren(this._icon('fas fa-xmark'));
                    rmBtn.addEventListener('click', () => {
                        this._uploadedFiles.splice(idx, 1);
                        renderSlots();
                    });

                    row.append(meta, rmBtn);
                    fileListWrap.appendChild(row);
                });

                card.append(head, hint, appSel, actions, fileListWrap);
                return card;
            });

            grid.replaceChildren(...cards);
            updateMeter();
        };

        renderSlots();
        this._docSlots = SLOTS;
        this._rerenderUploadedFiles = () => { renderSlots(); updateMeter(); };
    }

    // ---------- Save & Resume Later ----------
    setupSaveResume() {
        // Inject the modal HTML once
        if (!document.getElementById('saveResumeModal')) {
            const modal = document.createElement('div');
            modal.id = 'saveResumeModal';
            modal.className = 'save-resume-modal';
            modal.setAttribute('role', 'dialog');
            modal.setAttribute('aria-modal', 'true');
            modal.setAttribute('aria-label', 'Save progress and resume later');
            this._setTrustedHtml(modal, `
                <div class="save-resume-card">
                    <h3><i class="fas fa-bookmark" style="color:var(--secondary);margin-right:8px;"></i><span data-i18n="saveResumeLater">Save &amp; Resume Later</span></h3>
                    <p data-i18n="saveResumeDesc">Enter your email and we'll send you a link to resume your application exactly where you left off.</p>
                    <p style="font-size:12px;color:#27ae60;margin:4px 0 0;"><i class="fas fa-check-circle"></i> Your progress is saved for 7 days. The link works on any device or browser.</p>
                    <div class="form-group">
                        <input type="email" id="resumeEmailInput" placeholder="your@email.com" autocomplete="email" />
                    </div>
                    <div class="save-resume-actions">
                        <button class="btn-send-link" id="sendResumeLinkBtn">
                            <i class="fas fa-paper-plane"></i> <span data-i18n="sendLink">Send Link</span>
                        </button>
                        <button class="btn-cancel-resume" id="cancelResumeBtn" data-i18n="cancel">Cancel</button>
                    </div>
                    <div class="save-resume-success" id="saveResumeSuccess">
                        <i class="fas fa-check-circle"></i> <span data-i18n="linkSent">Link sent! Check your inbox.</span>
                    </div>
                </div>`);
            document.body.appendChild(modal);
        }

        // Inject "Save & Resume" bar below each step's nav buttons
        document.querySelectorAll('.form-section').forEach(section => {
            if (section.querySelector('.save-resume-bar')) return;
            const bar = document.createElement('div');
            bar.className = 'save-resume-bar';
            this._setTrustedHtml(bar, `<button type="button" class="btn-save-resume save-resume-trigger">
                <i class="fas fa-bookmark"></i> <span data-i18n="saveResumeLater">Save &amp; Resume Later</span>
            </button>`);
            section.appendChild(bar);
        });

        // Open modal
        document.addEventListener('click', (e) => {
            if (e.target.matches('.save-resume-trigger') || e.target.closest('.save-resume-trigger')) {
                const emailField = document.getElementById('rentalApplication')?.querySelector('#email');
                const prefill = emailField ? emailField.value.trim() : '';
                const input = document.getElementById('resumeEmailInput');
                if (input && prefill && !input.value) input.value = prefill;
                document.getElementById('saveResumeModal').classList.add('open');
                if (window.CPTracker) window.CPTracker.track('save_modal_opened', { step: this.getCurrentSection() });
                const successEl = document.getElementById('saveResumeSuccess');
                if (successEl) successEl.classList.remove('show');
                if (input) input.focus();
            }
        });

        // Close modal
        document.getElementById('cancelResumeBtn')?.addEventListener('click', () => {
            document.getElementById('saveResumeModal').classList.remove('open');
        });
        document.getElementById('saveResumeModal')?.addEventListener('click', (e) => {
            if (e.target === e.currentTarget) e.currentTarget.classList.remove('open');
        });

        // Send link
        document.getElementById('sendResumeLinkBtn')?.addEventListener('click', async () => {
              const emailInput = document.getElementById('resumeEmailInput');
              const sendBtn = document.getElementById('sendResumeLinkBtn');
              const email = emailInput ? emailInput.value.trim() : '';
              if (!email || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) {
                  emailInput.style.borderColor = '#e74c3c';
                  emailInput.focus();
                  return;
              }
              emailInput.style.borderColor = '';

              // Generate a unique token for this draft
              const token = Math.random().toString(36).slice(2, 10) + Date.now().toString(36);

              // Collect sanitized progress snapshot — NEVER store SSN or Government ID numbers in drafts
              this._syncCoApplicantsJson();
              await this.saveProgress();
              const rawData = this._buildSanitizedDraftPayload();
              const _urlP = new URLSearchParams(window.location.search);
              const propertyFingerprint = _urlP.get('id') || _urlP.get('addr') || '';
              rawData._documents = await this._collectDocumentsForDraft();

              // Build resume URL — includes the token so any device can retrieve the draft
              const currentParams = new URLSearchParams(window.location.search);
              currentParams.set('resume', token);
              const resumeUrl = window.location.origin + window.location.pathname + '?' + currentParams.toString();

              // Show loading state
              if (sendBtn) { sendBtn.disabled = true; this._setIconText(sendBtn, 'fas fa-spinner fa-spin', 'Sending…'); }

              // POST draft to backend — stores it in Supabase and sends the email
              let emailSent = false;
              try {
                  const backendBase = (window.CP_CONFIG && window.CP_CONFIG.SUPABASE_URL)
                      ? window.CP_CONFIG.SUPABASE_URL.replace(/\/$/, '') + '/functions/v1/save-draft'
                      : '';
                  if (backendBase) {
                      const res = await fetch(backendBase, {
                          method: 'POST',
                          headers: { 'Content-Type': 'application/json' },
                          body: JSON.stringify({
                              token,
                              email,
                              // resume_url is built server-side from the token (never trusted from client)
                              send_email: true,
                              data: rawData,
                              property_fingerprint: propertyFingerprint,
                              session_id: window.CPTracker ? window.CPTracker.getSessionId() : null,
                              current_step: this.getCurrentSection(),
                              furthest_step: this.getCurrentSection(),
                          }),
                      });
                      if (res.ok) {
                          emailSent = true;
                          if (window.CPTracker) {
                              window.CPTracker.setCounts({ draft_token: token });
                              window.CPTracker.track('draft_saved', { step: this.getCurrentSection(), immediate: true });
                          }
                      } else if (window.CPTracker) {
                          window.CPTracker.track('draft_save_failed', { step: this.getCurrentSection(), reason: 'HTTP ' + res.status });
                      }
                  }
              } catch (err) {
                  console.warn('[CP App] save-draft request failed (non-fatal):', err);
                  if (window.CPTracker) window.CPTracker.track('draft_save_failed', { step: this.getCurrentSection(), reason: 'Network error' });
              }

              if (sendBtn) { sendBtn.disabled = false; this._setIconText(sendBtn, 'fas fa-paper-plane', 'Send Link'); }

              const successEl = document.getElementById('saveResumeSuccess');
              if (successEl) {
                  this._setIconText(successEl, 'fas fa-check-circle', emailSent ? 'Link sent! Check your inbox.' : 'Progress saved on this device.');
                  successEl.classList.add('show');
              }
              setTimeout(() => {
                  document.getElementById('saveResumeModal').classList.remove('open');
                  if (successEl) successEl.classList.remove('show');
              }, 2800);
          });
    }

    setupCharacterCounters() {
        const textareas = document.querySelectorAll('textarea');
        textareas.forEach(textarea => {
            if (!textarea.hasAttribute('maxlength')) {
                textarea.setAttribute('maxlength', '500');
            }
            const parent = textarea.parentElement;
            const counter = document.createElement('div');
            counter.className = 'character-count';
            counter.style.fontSize = '11px';
            counter.style.textAlign = 'right';
            counter.style.color = '#7f8c8d';
            parent.appendChild(counter);
            const updateCounter = () => {
                const len = textarea.value.length;
                const max = textarea.getAttribute('maxlength');
                const tC = this.getTranslations();
                counter.textContent = `${len}/${max} ${tC.charCount || (this.state.language === 'es' ? 'caracteres' : 'characters')}`;
            };
            textarea.addEventListener('input', updateCounter);
            updateCounter();
        });
    }

    // Show a compact inline banner above the form — used for friendly resume-link & draft-restored messages.
    _showResumeBanner(message, tone) {
        try {
            const existing = document.getElementById('resumeBanner');
            if (existing) existing.remove();
            const bg = tone === 'warn' ? '#fef3c7' : (tone === 'error' ? '#fee2e2' : '#dbeafe');
            const fg = tone === 'warn' ? '#92400e' : (tone === 'error' ? '#991b1b' : '#1e3a8a');
            const banner = document.createElement('div');
            banner.id = 'resumeBanner';
            banner.className = 'resume-banner' + (tone === 'warn' ? ' resume-banner--warn' : (tone === 'error' ? ' resume-banner--error' : ''));
            banner.setAttribute('role', 'status');
            banner.style.cssText = `position:relative;background:${bg};color:${fg};padding:12px 14px;font-size:13.5px;line-height:1.45;border-radius:12px;margin:0 0 16px;display:flex;gap:10px;align-items:flex-start;`;
            const icon = document.createElement('i');
            icon.className = (tone === 'error' ? 'fas fa-circle-exclamation' : 'fas fa-circle-info') + ' resume-banner-icon';
            icon.style.cssText = 'flex-shrink:0;margin-top:2px;';
            const text = document.createElement('div');
            text.className = 'resume-banner-text';
            text.style.cssText = 'flex:1 1 auto;min-width:0;';
            text.textContent = message;
            const close = document.createElement('button');
            close.type = 'button';
            close.className = 'resume-banner-close';
            close.setAttribute('aria-label', 'Dismiss');
            close.textContent = '×';
            close.style.cssText = `width:28px;min-width:28px;height:28px;flex-shrink:0;background:transparent;border:none;color:${fg};font-size:20px;cursor:pointer;line-height:1;padding:0;margin:-2px -4px 0 0;display:inline-flex;align-items:center;justify-content:center;`;
            close.addEventListener('click', () => banner.remove());
            banner.replaceChildren(icon, text, close);

            const form = document.getElementById('rentalApplication');
            const progressContainer = document.querySelector('.progress-container');
            const container = document.querySelector('.container');
            if (form && form.parentNode) {
                form.parentNode.insertBefore(banner, form);
            } else if (progressContainer && progressContainer.parentNode) {
                progressContainer.parentNode.insertBefore(banner, progressContainer.nextSibling);
            } else if (container) {
                container.insertBefore(banner, container.firstChild);
            } else {
                document.body.insertBefore(banner, document.body.firstChild);
            }
        } catch (_) { /* non-fatal */ }
    }


    // Restores saved progress using the resume token.
    // Fetches from the Supabase save-draft backend (cross-device), then falls
    // back to localStorage if the server is unreachable or the draft has expired.
    async _restoreFromServer(token) {
        let serverData = null;
        let tokenStatus = 'unknown'; // 'ok' | 'expired' | 'unreachable' | 'unknown'
        try {
            const backendBase = (window.CP_CONFIG && window.CP_CONFIG.SUPABASE_URL)
                ? window.CP_CONFIG.SUPABASE_URL.replace(/\/$/, '') + '/functions/v1/save-draft'
                : '';
            if (backendBase && token) {
                const res = await fetch(backendBase + '?token=' + encodeURIComponent(token));
                if (res.ok) {
                    const json = await res.json();
                    if (json.found && json.data && typeof json.data === 'object') {
                        serverData = json.data;
                        tokenStatus = 'ok';
                        if (window.CPTracker) {
                            window.CPTracker.setCounts({ draft_token: token });
                            window.CPTracker.track('draft_resumed', { step: this.getCurrentSection(), immediate: true });
                        }

                        // Show expiry warning if fewer than 24 hours remain.
                        const msRemaining = typeof json.ms_remaining === 'number' ? json.ms_remaining : null;
                        if (msRemaining !== null && msRemaining < 24 * 60 * 60 * 1000) {
                            const hoursLeft = Math.floor(msRemaining / (60 * 60 * 1000));
                            const minutesLeft = Math.floor((msRemaining % (60 * 60 * 1000)) / 60000);
                            const timeLabel = hoursLeft > 0
                                ? `${hoursLeft} hour${hoursLeft !== 1 ? 's' : ''}${minutesLeft > 0 ? ` ${minutesLeft} min` : ''}`
                                : `${minutesLeft} minute${minutesLeft !== 1 ? 's' : ''}`;
                            this._showResumeBanner(
                                `⚠️ Your saved draft expires in ${timeLabel}. Submit your application today to avoid losing your progress.`,
                                'warn'
                            );
                        }
                    } else {
                        tokenStatus = 'expired';
                    }
                } else if (res.status === 404 || res.status === 410) {
                    tokenStatus = 'expired';
                } else {
                    tokenStatus = 'unreachable';
                }
            }
        } catch (err) {
            tokenStatus = 'unreachable';
            console.warn('[CP App] Draft restore from server failed (falling back to localStorage):', err);
        }

        // Surface a friendly message when the resume link can't load the draft.
        if (!serverData) {
            const hasLocal = (() => {
                try { return !!localStorage.getItem('rentalApplicationDraft'); } catch (_) { return false; }
            })();
            if (tokenStatus === 'expired' && !hasLocal) {
                this._showResumeBanner('This save-and-resume link has expired (links are valid for 7 days). You can start a new application below — your information is not lost if it was on the same device.', 'warn');
            } else if (tokenStatus === 'unreachable' && !hasLocal) {
                this._showResumeBanner('We could not reach the server to load your saved progress. Check your connection and refresh, or start a new application below.', 'error');
            } else if (tokenStatus === 'expired' && hasLocal) {
                this._showResumeBanner('Your save-and-resume link has expired, but we found a saved draft on this device and have restored it.', 'info');
            }
        }

        if (serverData) {
            try {
                this._applyRestoredDraftData(serverData);
                try {
                    const sanitizedMirror = this._sanitizeObjectForStorage(serverData);
                    localStorage.setItem(this.config.LOCAL_STORAGE_KEY, JSON.stringify(sanitizedMirror));
                } catch(e) {}
            } catch (e) {
                console.warn('[CP App] Error applying server draft data:', e);
                this.restoreSavedProgress();
            }
        } else {
            this.restoreSavedProgress();
        }
    }

    _sanitizeObjectForStorage(rawObj) {
        const clone = { ...(rawObj || {}) };
        ['SSN', 'Application ID', 'Co-Applicant SSN', 'Government ID Number', 'Co-Applicant Government ID Number'].forEach(k => delete clone[k]);
        if (typeof clone._coApplicantsJson === 'string' && clone._coApplicantsJson.trim()) {
            try {
                const parsed = JSON.parse(clone._coApplicantsJson);
                if (Array.isArray(parsed)) {
                    const scrubbed = parsed.map(item => {
                        if (!item || typeof item !== 'object') return item;
                        const copy = { ...item };
                        delete copy.ssn;
                        delete copy.government_id_number;
                        return copy;
                    });
                    clone._coApplicantsJson = JSON.stringify(scrubbed);
                }
            } catch (_) {
                clone._coApplicantsJson = '[]';
            }
        }
        return clone;
    }

    _buildSanitizedDraftPayload() {
        this._syncCoApplicantsJson();
        const data = this._sanitizeObjectForStorage(this.getAllFormData());
        data._last_updated = new Date().toISOString();
        data._language = this.state.language || 'en';
        data._currentStep = this.getCurrentSection();
        const _urlP = new URLSearchParams(window.location.search);
        data._propertyFingerprint = _urlP.get('id') || _urlP.get('addr') || '';
        return data;
    }

    _applyRestoredDraftData(data) {
        const SKIP = new Set(['Application ID', 'SSN', 'Co-Applicant SSN', 'Government ID Number', '_last_updated', '_language', '_currentStep', '_propertyFingerprint', '_documents', '_coApplicantsJson']);
        const form = document.getElementById('rentalApplication');
        if (!form) return;

        Object.keys(data).forEach(key => {
            if (SKIP.has(key)) return;
            const value = data[key];
            if (value === undefined || value === null) return;
            const escaped = key.replace(/\\/g, '\\\\').replace(/"/g, '\\"');
            const els = form.querySelectorAll(`[name="${escaped}"]`);
            if (!els.length) return;
            const firstEl = els[0];
            if (firstEl.type === 'radio') {
                els.forEach(el => { if (el.value === value) el.checked = true; });
            } else if (firstEl.type === 'checkbox') {
                if (Array.isArray(value)) {
                    els.forEach(el => { el.checked = value.includes(el.value); });
                } else {
                    els.forEach(el => { el.checked = (el.value === value); });
                }
            } else {
                firstEl.value = value;
            }
        });

        // Rehydrate multi-applicant repeater if present
        if (typeof data._coApplicantsJson === 'string' && data._coApplicantsJson.trim()) {
            try {
                const list = JSON.parse(data._coApplicantsJson);
                if (Array.isArray(list) && list.length > 0) {
                    const cb = document.getElementById('hasCoApplicant');
                    const coSection = document.getElementById('coApplicantSection');
                    if (cb) cb.checked = true;
                    if (coSection) coSection.style.display = 'block';
                    this._hydrateCoApplicantsFromArray(list);
                }
            } catch (_) {}
        }

        if (data._language) this.state.language = data._language;
        if (data._currentStep && data._currentStep > 1) {
            const stepNum = parseInt(data._currentStep, 10);
            if (stepNum >= 1 && stepNum <= 6) {
                setTimeout(() => {
                    document.querySelectorAll('.form-section').forEach(s => s.classList.remove('active'));
                    const targetSection = document.getElementById('section' + stepNum);
                    if (targetSection) {
                        targetSection.classList.add('active');
                        this.updateProgressBar();
                        this._updateStartOverBtn(stepNum);
                        if (stepNum === 6) {
                            this._updateTotalFeeDisplay();
                            this._checkApplicationCredit();
                            this.generateApplicationSummary();
                        }
                    }
                }, 10);
            }
        }
        this._restoreDocumentsFromDraft(data._documents);
        if (typeof this._rerenderUploadedFiles === 'function') this._rerenderUploadedFiles();
        if (typeof this._syncPrimarySsnModeUi === 'function') this._syncPrimarySsnModeUi();
        if (typeof this._syncHousingStatusUi === 'function') {
            this._syncHousingStatusUi(document.getElementById('housingStatus')?.value || '');
        }

        if (typeof this._toggleEmployerSection === 'function') {
            this._toggleEmployerSection(document.getElementById('employmentStatus')?.value || '');
        }
        if (typeof this._syncTotalOccupantsUi === 'function') this._syncTotalOccupantsUi();
        if (typeof this._syncDisclosureExplanations === 'function') this._syncDisclosureExplanations();
        if (typeof this._syncPaymentMethodUi === 'function') this._syncPaymentMethodUi(false);
        this._updateTotalFeeDisplay();
        // Security reminder on draft restore if any basic applicant info was restored
        if (data['First Name'] || data['Email']) {
            this._showResumeBanner('Draft restored. For your security, SSNs and Government ID numbers are never stored in browser or server drafts — please re-enter SSNs before submitting.', 'info');
        }
    }

    restoreSavedProgress() {
        const saved = (() => { try { return localStorage.getItem(this.config.LOCAL_STORAGE_KEY); } catch(e) { return null; } })();
        if (saved) {
            try {
                const data = JSON.parse(saved);
                const _curP = new URLSearchParams(window.location.search);
                const _curFingerprint = _curP.get('id') || _curP.get('addr') || '';
                const _savedFingerprint = data._propertyFingerprint || '';
                if (_curFingerprint && _savedFingerprint && _curFingerprint !== _savedFingerprint) {
                    try { localStorage.removeItem(this.config.LOCAL_STORAGE_KEY); } catch(e) {}
                    return;
                }
                this._applyRestoredDraftData(data);
            } catch (e) { console.warn('[CP App] Non-critical error in restoreSavedProgress:', e); }
        }
    }

    async _encodeFileForDraft(file) {
        if (!file) return null;
        try {
            const buf = await file.arrayBuffer();
            const bytes = new Uint8Array(buf);
            let bin = '';
            const CHUNK = 0x8000;
            for (let i = 0; i < bytes.length; i += CHUNK) {
                bin += String.fromCharCode.apply(null, bytes.subarray(i, i + CHUNK));
            }
            return {
                name: file.name,
                type: file.type || 'application/octet-stream',
                size: file.size,
                applicantIndex: typeof file._applicantIndex === 'number' ? file._applicantIndex : 0,
                docType: file._docType || 'government_id',
                base64: btoa(bin),
            };
        } catch (e) {
            console.warn('[CP App] Failed to encode draft document:', file?.name, e);
            return null;
        }
    }

    async _collectDocumentsForDraft() {
        // Binary file blobs are intentionally never stored in browser localStorage or save-draft payloads.
        return [];
    }

    _restoreDocumentsFromDraft(docs) {
        if (!Array.isArray(docs) || docs.length === 0) return;
        if (!this._uploadedFiles) this._uploadedFiles = [];
        for (const d of docs) {
            if (!d || typeof d.base64 !== 'string' || !d.name) continue;
            try {
                const bin = atob(d.base64);
                const bytes = new Uint8Array(bin.length);
                for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
                const file = new File([bytes], d.name, {
                    type: d.type || 'application/octet-stream',
                });
                file._applicantIndex = typeof d.applicantIndex === 'number' ? d.applicantIndex : 0;
                file._docType = d.docType || 'government_id';
                if (!this._uploadedFiles.some(f => f.name === file.name)) {
                    this._uploadedFiles.push(file);
                }
            } catch (e) {
                console.warn('[CP App] Failed to decode draft document:', d.name, e);
            }
        }
        if (typeof this._rerenderUploadedFiles === 'function') {
            this._rerenderUploadedFiles();
        }
    }

    saveProgress() {
        if (window.__CP_MEMBER_MODE) return;
        const data = this._buildSanitizedDraftPayload();
        data._documents = [];
        try { localStorage.setItem(this.config.LOCAL_STORAGE_KEY, JSON.stringify(data)); } catch (e) {}
        this._flashAutoSave();
    }

    _flashAutoSave() {
        const indicator = document.getElementById('autoSaveIndicator');
        if (!indicator) return;
        clearTimeout(this._autoSaveFlashTimer);
        indicator.classList.add('visible');
        this._autoSaveFlashTimer = setTimeout(() => {
            indicator.classList.remove('visible');
        }, 2200);
    }

    getAllFormData() {
          const form = document.getElementById('rentalApplication');
          const formData = new FormData(form);
          const data = {};
          // [L1 fix] Collect duplicate keys (multi-checkboxes like Preferred Contact Method / Preferred Time) into arrays
          formData.forEach((value, key) => {
              if (Object.prototype.hasOwnProperty.call(data, key)) {
                  if (!Array.isArray(data[key])) data[key] = [data[key]];
                  data[key].push(value);
              } else {
                  data[key] = value;
              }
          });
          return data;
      }

    debounce(func, wait) {
        let timeout;
        return function() {
            clearTimeout(timeout);
            timeout = setTimeout(() => func.apply(this, arguments), wait);
        };
    }

    _parseLocalDate(dateStr) {
        if (!dateStr) return null;
        const parts = dateStr.split('-');
        if (parts.length !== 3) return null;
        const d = new Date(parseInt(parts[0], 10), parseInt(parts[1], 10) - 1, parseInt(parts[2], 10));
        return isNaN(d.getTime()) ? null : d;
    }

    // ---------- Language toggle ----------
    setupLanguageToggle() {
        const fee     = this.state.applicationFee;
        const freeApp = fee <= 0; // zero-fee: no payment step needed
        const translations = {
            en: {
                langText: 'Español',
                logoText: 'Choice Properties',
                tagline: 'Professional Property Management',
                confidentialStamp: 'CONFIDENTIAL & SECURE',
                trustIndicator: 'Your information is encrypted and protected',
                timeEstimate: 'Auto-saves as you go',
                step1Label: 'Property & Applicant',
                step2Label: 'Residency & Occupancy',
                step3Label: 'Employment & Income',
                step4Label: 'Household & Co-Applicants',
                step5Label: 'Identity, Disclosures & Contacts',
                step6Label: 'Documents, Review & Submit',
                stepPrefix: 'Step',
                stepOf: 'of',
                processing: 'Processing',
                validating: 'Validating',
                submitting: 'Submitting',
                complete: 'Complete',
                retry: 'Try Again',
                retryIn: 'in',
                retryAttempt: 'attempt',
                retryingSoft: 'Still saving your application — please wait a moment…',
                serverError: 'Something went wrong while saving your application. Please try again.',
                networkExhausted: 'We could not confirm the connection. Please wait a moment and try again.',
                submittingTitle: 'Submitting Application',
                submissionMessage: 'Do not close this window. Processing may take a few moments.',
                successTitle: 'Application Submitted',
                successText: 'Your rental application has been saved securely.',
                appId: 'Application Reference',
                clickToCopy: 'Copy Reference',
                immediateNextSteps: 'Next Steps',
                paymentRequiredTitle: freeApp ? 'No Application Fee Due' : 'Complete Your Next Step',
                paymentRequiredDesc: freeApp
                    ? 'Your application fee is waived. Your application is moving directly into screening review.'
                    : 'Your application has been saved. Our leasing coordinator will send your confirmation and payment instructions with an official numbered receipt.',
                completePaymentTitle: freeApp ? 'Application Submitted' : 'Payment & Screening Review',
                completePaymentDesc: freeApp
                    ? 'No fee payment is required. Screening reviews typically conclude within 24 to 48 hours.'
                    : 'Once your fee payment is confirmed, your application enters active screening — typically completed within 24 to 48 hours.',
                reviewBeginsTitle: 'Track Status Anytime',
                reviewBeginsDesc: 'Track your application status, selected payment preferences, and uploaded documents anytime using your Application ID in the Resident Portal.',
                importantNote: 'Next Step:',
                paymentUrgentText: freeApp
                    ? 'No application fee is due for this submission. Open your Resident Portal anytime to track review progress.'
                    : `No payment is charged online yet. Our team will contact you shortly to arrange your $${fee} application fee using your selected payment preference(s).`,
                yourPreferences: 'Contact & Payment Preferences',
                contactMethod: 'Contact Method:',
                bestTimes: 'Preferred Hours:',
                selectedPayPrefs: 'Selected Payment Preferences',
                primaryPayShort: '1st Choice (Primary)',
                altPayShort: '2nd Choice (Alternative)',
                thirdPayShort: '3rd Choice (Backup)',
                preferenceNote: 'These preferences will be used for post-submission fee coordination and updates.',
                questions: 'Need help?',
                textUsNow: 'Text Us Now',
                contactSupport: 'Contact Support',
                helpText: 'Reach out anytime.',
                spamWarning: '📧 A confirmation has been sent to the email address provided. If not received within a few minutes, check your <strong>spam or junk folder</strong>.',
                trackStatus: 'Open Resident Portal',
                browseListings: 'Browse Available Listings',
                newApplication: 'Submit New Application',
                reapplicationPolicyTitle: 'Reapplication Protection',
                reapplicationPolicyText: 'If your application is not approved after payment (or withdrawn before review begins), you receive <strong>2 reusable application credits</strong> valid for 30 days (max 2 active). Approved applications complete screening for this home. See our Credit Policy for full terms. <a href="/application-credit-policy.html" target="_blank" rel="noopener" style="color:var(--primary);">Credit Policy</a>',
                step1YouSubmit: '1. Enter Your Details',
                step1Desc: 'Complete your household, residency, and employment details.',
                step2PaymentArranged: '2. Select Preferences',
                step2Desc: 'Choose your contact preferences and any additional household members.',
                step3ReviewBegins: '3. Review & Submit',
                step3Desc: 'Confirm your information and submit to see your immediate next step.',
                propertyHeader: 'Property Confirmation & Primary Applicant',
                propertyInfo: 'Property Information',
                propertyAddressLabel: 'Property Address Applying For',
                propertyAddressPlaceholder: 'Street address, city, state, zip',
                errAddress: 'Property address is required.',
                moveInLabel: 'Requested Move-in Date',
                errRequired: 'Required',
                leaseTermLabel: 'Desired Lease Term',
                selectTerm: 'Select term...',
                months6: '6 Months',
                months12: '12 Months',
                months18: '18 Months',
                months24: '24 Months',
                monthToMonth: 'Month-to-month',
                primaryApplicantInfo: 'Primary Applicant Information',
                firstNameLabel: 'First Name',
                middleNameLabel: 'Middle Name (Optional)',
                lastNameLabel: 'Last Name',
                emailLabel: 'Email Address',
                emailPlaceholder: 'email@example.com',
                emailHint: 'Used for application confirmations, credit lookup, and portal updates.',
                errEmail: 'Invalid format',
                phoneLabel: 'Phone Number',
                phonePlaceholder: '(555) 000-0000',
                phoneHint: '',
                secondaryPhoneLabel: 'Secondary Phone (Optional)',
                secondaryPhoneHint: '',
                errPhone: 'Invalid format',
                dobLabel: 'Date of Birth (18+)',
                householdStepHeader: 'Household Members & Financial Supporters',
                householdStepIntro: 'List any additional adult (18+) who will live at the property or act as a guarantor or co-signer. If you are applying alone, continue below.',
                identityDisclosuresHeader: 'Identity, Disclosures & Contacts',
                identityVerificationHeading: 'Identity Verification',
                ssnModeLabel: 'Select Verification Method',
                ssnModeLast4Title: 'Last 4 Digits of SSN (Recommended)',
                ssnModeLast4Desc: 'Enter only the last 4 digits of your Social Security Number (XXXX) for identity verification.',
                ssnModeAltTitle: 'Alternative Verification (No SSN)',
                ssnModeAltDesc: 'Use ITIN, Passport, Driver\'s License, or Visa documentation instead of an SSN.',
                ssnLabel: 'Social Security Number (Last 4 Digits)',
                ssnHint: 'Last 4 digits only (XXXX) — never stored in browser or server drafts',
                ssnPlaceholder: '1234',
                govIdTypeLabel: 'Government ID Type (Optional)',
                govIdNumberLabel: 'Government ID Number (Optional)',
                coApplicantCheckbox: 'Include additional adult applicant(s), guarantor(s), or co-signer(s)',
                coApplicantSectionHint: 'For each person, either send them a private link by text after submitting or enter their details and sign for them here.',
                addAnotherApplicant: 'Add Another Co-Applicant / Guarantor / Co-Signer',
                coApplicantInfo: 'Additional Household Member / Supporter',
                coRoleLabel: 'Role Classification',
                roleCoApplicant: 'Co-Applicant (Occupying Adult)',
                roleGuarantor: 'Guarantor (Non-Occupying Financial Support)',
                roleCoSigner: 'Co-Signer (Financial Support)',
                coMethodLabel: 'How should we collect their information?',
                methodATitle: "I'll enter their info & sign for them",
                methodADesc: 'Faster if you already have their SSN (last 4), ID, income, and permission right now.',
                methodBTitle: 'Send them a private link',
                methodBDesc: 'After you submit, tap once to text them the link. They fill in their own details & sign.',
                coFirstNameLabel: 'First Name',
                coLastNameLabel: 'Last Name',
                coEmailLabel: 'Email Address',
                coPhoneLabel: 'Phone Number',
                coDobLabel: 'Date of Birth (18+)',
                coSsnLabel: 'SSN (Last 4 Digits)',
                employmentIncome: 'Employment & Income',
                coEmployerLabel: 'Employer / Business',
                coJobTitleLabel: 'Position / Job Title',
                coMonthlyIncomeLabel: 'Gross Monthly Income ($)',
                coMonthlyIncomePlaceholder: 'e.g., 4000',
                coEmploymentDurationLabel: 'Duration of Employment',
                coEmploymentDurationPlaceholder: 'e.g., 2 years',
                coConsentLabelMethodA: 'I certify that I have this person’s explicit permission and legal authority to submit their personal, SSN, and financial details, and I directly authorize Choice Properties and its consumer reporting agencies to conduct credit, background, eviction, and income screening checks on their behalf (no private link or action from them is required).',
                coConsentLabelMethodB: 'I confirm this person has agreed to be added to this rental application. After submitting, I will text them their private link so they can finish their details and sign their own screening consent.',
                coConsentLabel: 'I certify that I have this person’s explicit permission and legal authority to submit their personal, SSN, and financial details, and I directly authorize Choice Properties and its consumer reporting agencies to conduct credit, background, eviction, and income screening checks on their behalf (no private link or action from them is required).',
                contactPrefsHeader: 'Contact Preferences',
                prefContactMethod: 'Preferred Contact Method',
                contactMethodText: 'SMS / Text',
                contactMethodEmail: 'Email',
                contactMethodHint: 'Select one or both.',
                availabilityLabel: 'Preferred Contact Hours',
                weekdays: 'Weekdays',
                timeMorning: 'Morning (8:00 AM – 11:00 AM)',
                timeMidday: 'Midday (11:00 AM – 2:00 PM)',
                timeAfternoon: 'Afternoon (2:00 PM – 5:00 PM)',
                eveningsWeekends: 'Evenings & Weekends',
                timeEarlyEvening: 'Early Evening (5:00 PM – 8:00 PM)',
                timeLateEvening: 'Late Evening (8:00 PM – 10:00 PM)',
                timeWeekend: 'Weekend',
                flexible: 'Flexible',
                timeAnytime: 'No preference',
                additionalNotesLabel: 'Additional Notes (Optional)',
                additionalNotesPlaceholder: 'e.g., Available after 7:00 PM, unavailable Wednesdays',
                preferencesNote: '',
                nextStep: 'Continue',
                prevStep: 'Back',
                editSection: 'Edit',
                residencyHeader: 'Residency History & Occupancy',
                currentResidence: 'Current Residence',
                currentAddressLabel: 'Current Address',
                currentAddressPlaceholder: 'Street, Unit #, City, State, Zip',
                residencyStartLabel: 'Duration at Current Address',
                residencyStartPlaceholder: 'e.g., 2 years 3 months',
                rentAmountLabel: 'Current Monthly Rent / Mortgage',
                rentAmountPlaceholder: '$',
                reasonLeavingLabel: 'Reason for Vacating',
                landlordNameLabel: 'Current Landlord / Property Manager',
                landlordPhoneLabel: 'Landlord / Property Manager Phone',
                occupantsHeader: 'Occupants',
                totalOccupantsLabel: 'Total Number of Occupants (including children)',
                occupantNamesLabel: 'Names and Ages of Additional Occupants',
                occupantNamesPlaceholder: 'Name, age, relationship (e.g., Jane Doe, 7, daughter)',
                yes: 'Yes',
                no: 'No',
                vehicleInfo: 'Vehicle Information',
                hasVehicleLabel: 'Vehicle',
                vehicleMakeLabel: 'Make',
                vehicleModelLabel: 'Model',
                vehicleYearLabel: 'Year',
                vehicleYearPlaceholder: 'e.g., 2020',
                vehiclePlateLabel: 'License Plate (Optional)',
                employmentHeader: 'Employment & Income Information',
                currentEmployment: 'Employment Details',
                employmentStatusLabel: 'Employment Status',
                selectStatus: 'Select status...',
                fullTime: 'Full-Time',
                partTime: 'Part-Time',
                selfEmployed: 'Self-Employed',
                student: 'Student',
                retired: 'Retired',
                unemployed: 'Unemployed',
                employerLabel: 'Employer',
                jobTitleLabel: 'Position / Title',
                employmentDurationLabel: 'Duration of Employment',
                employmentDurationPlaceholder: 'e.g., 3 years',
                supervisorNameLabel: 'Direct Supervisor',
                supervisorPhoneLabel: 'Supervisor Contact Number',
                incomeVerification: 'Income Verification',
                monthlyIncomeLabel: 'Gross Monthly Income',
                monthlyIncomePlaceholder: 'e.g., 3500',
                incomeHint: 'Pre-tax gross income',
                otherIncomeLabel: 'Supplemental Monthly Income (Optional)',
                otherIncomePlaceholder: '$',
                otherIncomeHint: 'Supplemental sources (e.g., disability, support payments)',
                financialHeader: 'References & Emergency Contact',
                personalReferences: 'Personal References',
                referencesHint: 'Provide two references who are not family members.',
                ref1NameLabel: 'Reference 1 — Full Name',
                ref1PhoneLabel: 'Reference 1 — Phone',
                ref2NameLabel: 'Reference 2 — Full Name (Optional)',
                ref2PhoneLabel: 'Reference 2 — Phone (Optional)',
                emergencyInfo: 'Emergency Contact',
                emergencyNameLabel: 'Emergency Contact Name',
                emergencyPhoneLabel: 'Emergency Contact Phone',
                emergencyRelationshipLabel: 'Relationship to Applicant',
                emergencyRelationshipPlaceholder: 'e.g., Spouse, Parent, Sibling',
                additionalInfo: 'Disclosure Questions',
                evictedLabel: 'Prior Eviction History',
                paymentHeader: 'Contact & Availability',
                housingStatusLabel: 'Current Housing Status',
                selectHousingStatus: 'Select status...',
                housingRent: 'Rent',
                housingOwn: 'Own (No Mortgage)',
                housingMortgage: 'Own (With Mortgage)',
                housingFamily: 'Living with Family / Friends',
                housingFirstTime: 'First-Time Renter (No Prior Rental History)',
                housingOther: 'Other',
                firstTimeBannerTitle: 'First-Time Renter Notice',
                firstTimeBannerDesc: 'Prior landlord references are not required for first-time applicants. Please provide your current residential address above to proceed.',
                employerAddressLabel: 'Employer / Business Address (Optional)',
                employerAddressPlaceholder: 'Street, City, State, Zip',
                employmentStartDateLabel: 'Start Date (Optional)',
                bankruptcyLabel: 'Any bankruptcy filings in the past 7 years?',
                criminalLabel: 'Any felony or relevant criminal history?',
                bankruptcyExplainLabel: 'Bankruptcy Explanation & Discharge Status',
                criminalExplainLabel: 'Criminal History Explanation & Date',
                preferencesNote: '',
                paymentPrefsHeader: 'Application Fee Payment Preferences',
                paymentPrefsIntro: 'Select your preferred payment method below (you may also add an optional backup).',
                paymentPrefsImportant: 'Standard fee: $50 per adult applicant. After your application is submitted, our leasing team will follow up with payment instructions.',
                paymentWhySummary: 'Why we support multiple payment options',
                paymentWhy1Title: 'Built Around Your Preferences',
                paymentWhy1Desc: 'Applicants manage their finances across different apps and banks. Supporting multiple options lets you choose what already works for you.',
                paymentWhy2Title: 'Fewer Payment Interruptions',
                paymentWhy2Desc: 'Adding an optional backup gives our team another convenient way to coordinate with you if needed.',
                paymentWhy3Title: 'Instant Next Step on Submit',
                paymentWhy3Desc: 'After your application is submitted, our leasing team will follow up with payment instructions via your preferred contact method.',
                paymentPrimaryBadge: 'Required — 1st Choice',
                paymentPrimaryTitle: 'Primary Payment Method',
                paymentPrimarySub: 'Choose the payment app or method you prefer to use first.',
                primaryPayLabel: 'Preferred Primary Payment Method',
                selectPayOption: 'Select a payment method...',
                selectPayOptionOptional: 'None / Optional...',
                paymentAltBadge: 'Optional — 2nd Choice',
                paymentAltTitle: 'Alternative / Backup Payment Method',
                paymentAltSub: 'Recommended in case your first choice has a transfer limit, card decline, or temporary gateway delay.',
                altPayLabel: 'Secondary Payment Method (Optional)',
                paymentThirdBadge: 'Optional — 3rd Choice',
                paymentThirdTitle: 'Third Choice Payment Method',
                paymentThirdSub: 'Provide one more backup option if needed.',
                thirdPayLabel: 'Third Choice Payment Method (Optional)',
                paymentDupWarn: 'You selected the same payment method more than once. Consider picking a different backup method in case one option is unavailable.',
                paymentReminderTitle: 'Complete Payment Right After Submitting',
                paymentReminderDesc: 'After your application is submitted, our leasing team will follow up with payment instructions via your preferred contact method.',
                reviewHeader: 'Documents, Review & Submit',
                feeTitle: 'Application Fee: $50.00',
                feeDesc: 'Required before screening begins. Our leasing team will follow up with payment instructions after your application is submitted.',
                reapplicationPolicyTextShort: 'If not approved after payment (or withdrawn before review begins), you receive 2 reusable application credits valid for 30 days (max 2 active). Approved applications complete screening for this home. See our Credit Policy for full terms.',
                creditApplied: 'Application Credit Available',
                creditAppliedText: 'You have active reusable application credit — your application fee can be waived.',
                applyCreditLabel: 'Apply 1 application credit to waive the fee for this submission',
                rentalAppPolicy: 'Rental Application Policy',
                creditPolicyLink: 'Credit Policy',
                holdingDepositPolicyLink: 'Holding Deposit Policy',
                summaryPropertyApplicant: 'Property & Primary Applicant',
                summaryCoApplicant: 'Household Members & Supporters',
                summaryResidency: 'Residency History',
                summaryOccupancy: 'Occupants & Vehicles',
                summaryEmployment: 'Employment & Income',
                summaryFinancial: 'Identity, Disclosures, References & Emergency',
                summaryPayment: 'Contact & Payment Preferences',
                uploadTitle: 'Supporting Documents',
                uploadOptional: '(Optional Now — Upload Here or Later in Portal)',
                uploadDesc: 'Attach photos or PDFs below to speed up screening, or submit now and upload anytime in the Resident Portal without losing your place. <strong>Accepted:</strong> PDF, JPG, PNG, WebP · Up to 10 MB per file (camera photos are automatically compressed). Stored privately via HTTPS in Choice Properties Storage — see our <a href="/privacy.html" target="_blank" rel="noopener" style="color:var(--primary);">Privacy Policy</a>.',
                trustLine: 'Application data is encrypted in transit via HTTPS; only the last 4 digits of SSN are collected (never full 9-digit SSNs).',
                feeAcknowledge: 'I acknowledge the application fee policy and consent to my personal information being reviewed by Choice Properties staff and the property owner solely for rental application screening. The application fee is <strong>non-refundable once payment has been completed</strong>, except as provided in the <a href="/application-credit-policy.html" target="_blank" rel="noopener" style="color:var(--primary);">Application Credit Policy</a>.',
                agreeTermsPrivacy: 'I have read and agree to the <a href="/terms.html" target="_blank" rel="noopener" style="color:var(--primary);">Terms of Service</a> (including the <strong>binding arbitration clause</strong> and <strong>class action waiver</strong> in Sections 18–19), the <a href="/privacy.html" target="_blank" rel="noopener" style="color:var(--primary);">Privacy Policy</a>, and the <a href="/policies.html" target="_blank" rel="noopener" style="color:var(--primary);">Complete Policy &amp; Legal Framework</a>. I confirm I am at least 18 years of age and have legal capacity to enter into this agreement.',
                smsConsent: 'I expressly consent to receive transactional SMS messages from the <strong>Choice Properties Alerts</strong> program at the mobile number provided, regarding application status, payment confirmations, lease execution, and move-in scheduling. Message frequency varies by application stage. <strong>Message and data rates may apply.</strong> Reply HELP for help or STOP to opt out at any time. View our <a href="/privacy.html" target="_blank" rel="noopener" style="color:var(--primary);">Privacy Policy</a>. SMS consent is not a condition of application — leave unchecked to receive communications by email only.',
                footerCopyright: '&copy; 2026 Choice Properties. All rights reserved.',
                startOver: 'Start Over',
                startOverTitle: 'Discard Application?',
                startOverDesc: 'All entered information will be permanently cleared. You will be returned to Step 1.',
                keepInfo: 'Continue Application',
                yesStartOver: 'Discard & Restart',
                minLeaseHintPre: 'Minimum lease term:',
                minLeaseHintPost: 'months. Please select a qualifying term.'
            },
            es: {
                langText: 'English',
                logoText: 'Choice Properties',
                tagline: 'Soluciones Profesionales de Administración de Propiedades',
                confidentialStamp: 'CONFIDENCIAL & SEGURO',
                trustIndicator: 'Su información está encriptada y protegida',
                timeEstimate: 'Guardado automático',
                step1Label: 'Propiedad y Solicitante',
                step2Label: 'Residencia y Ocupación',
                step3Label: 'Empleo e Ingresos',
                step4Label: 'Hogar y Co-Solicitantes',
                step5Label: 'Identidad, Divulgaciones y Contactos',
                step6Label: 'Documentos, Revisión y Envío',
                stepPrefix: 'Paso',
                stepOf: 'de',
                processing: 'Procesando',
                validating: 'Validando',
                submitting: 'Enviando',
                complete: 'Completo',
                retry: 'Reintentar',
                retryIn: 'en',
                retryAttempt: 'intento',
                retryingSoft: 'Aún guardando su solicitud — espere un momento…',
                serverError: 'Hubo un problema al guardar su solicitud. Por favor, inténtelo de nuevo.',
                networkExhausted: 'No pudimos confirmar la conexión. Espere un momento e inténtelo de nuevo.',
                submittingTitle: 'Enviando su Solicitud',
                submissionMessage: 'Por favor no cierre esta ventana. Puede tomar unos momentos...',
                successTitle: 'Solicitud Enviada',
                successText: 'Su solicitud de arrendamiento se ha guardado de forma segura.',
                appId: 'Referencia de Solicitud',
                clickToCopy: 'Copiar Referencia',
                immediateNextSteps: 'Próximos Pasos',
                paymentRequiredTitle: freeApp ? 'Sin Tarifa Pendiente' : 'Complete Su Siguiente Paso',
                paymentRequiredDesc: freeApp
                    ? 'Su tarifa de solicitud ha sido exonerada. Su solicitud entra directamente a revisión.'
                    : 'Su solicitud se ha guardado. Nuestro coordinador de arrendamiento le enviará su confirmación y las instrucciones de pago con recibo oficial numerado.',
                completePaymentTitle: freeApp ? 'Solicitud Enviada' : 'Pago y Revisión de Solicitud',
                completePaymentDesc: freeApp
                    ? 'No se requiere pago. La revisión suele completarse en 24 a 48 horas.'
                    : 'Una vez confirmado su pago, su solicitud entra en evaluación activa — normalmente completada en 24 a 48 horas.',
                reviewBeginsTitle: 'Consulte su Estado en Línea',
                reviewBeginsDesc: 'Consulte el estado de su solicitud, preferencias de pago y documentos en cualquier momento usando su Referencia en el Portal del Residente.',
                importantNote: 'Siguiente Paso:',
                paymentUrgentText: freeApp
                    ? 'No hay saldo pendiente para esta solicitud. Puede abrir su Portal del Residente en cualquier momento.'
                    : `No se realiza ningún cobro en línea ahora. En breve nuestro equipo le contactará para coordinar la tarifa de $${fee} con su método de pago elegido.`,
                yourPreferences: 'Preferencias de Contacto y Pago',
                contactMethod: 'Método de Contacto:',
                bestTimes: 'Horario Preferido:',
                selectedPayPrefs: 'Métodos de Pago Seleccionados',
                primaryPayShort: '1.ª Opción (Principal)',
                altPayShort: '2.ª Opción (Alternativo)',
                thirdPayShort: '3.ª Opción (Respaldo)',
                preferenceNote: 'Estas preferencias se usarán para coordinar el pago y actualizaciones de su solicitud.',
                questions: '¿Necesita ayuda?',
                textUsNow: 'Envíenos un Texto',
                contactSupport: 'Contactar a Soporte',
                helpText: 'Contáctenos cuando lo necesite.',
                spamWarning: '📧 Se ha enviado una confirmación al correo electrónico proporcionado. Si no lo recibe en unos minutos, revise su carpeta de <strong>spam o correo no deseado</strong>.',
                trackStatus: 'Abrir Portal del Residente',
                browseListings: 'Explorar Propiedades Disponibles',
                newApplication: 'Enviar Nueva Solicitud',
                reapplicationPolicyTitle: 'Protección de Reaplicación',
                reapplicationPolicyText: 'Si su solicitud no es aprobada tras el pago (o se retira antes de iniciar la revisión), recibe <strong>2 créditos reutilizables de solicitud</strong> vigentes durante 30 días (máx. 2 activos). Las solicitudes aprobadas concluyen la evaluación de esta vivienda. <a href="/application-credit-policy.html" target="_blank" rel="noopener" style="color:var(--primary);">Política de Crédito</a> · <a href="/holding-deposit-policy.html" target="_blank" rel="noopener" style="color:var(--primary);">Política de Depósito de Reserva</a>',
                step1YouSubmit: '1. Ingrese Sus Datos',
                step1Desc: 'Complete sus datos del hogar, residencia y empleo.',
                step2PaymentArranged: '2. Elija Preferencias',
                step2Desc: 'Seleccione sus preferencias de contacto y miembros adicionales del hogar.',
                step3ReviewBegins: '3. Revise y Envíe',
                step3Desc: 'Confirme su información y envíe para ver su siguiente paso inmediato.',
                propertyHeader: 'Confirmación de Propiedad y Solicitante Principal',
                propertyInfo: 'Información de la Propiedad',
                propertyAddressLabel: 'Dirección de la Propiedad',
                propertyAddressPlaceholder: 'Calle, ciudad, estado, código postal',
                errAddress: 'La dirección de la propiedad es obligatoria.',
                moveInLabel: 'Fecha de Mudanza Solicitada',
                errRequired: 'Obligatorio',
                leaseTermLabel: 'Plazo de Arrendamiento Deseado',
                selectTerm: 'Seleccionar plazo...',
                months6: '6 Meses',
                months12: '12 Meses',
                months18: '18 Meses',
                months24: '24 Meses',
                monthToMonth: 'Mes a mes',
                primaryApplicantInfo: 'Solicitante Principal',
                firstNameLabel: 'Nombre',
                middleNameLabel: 'Segundo Nombre (Opcional)',
                lastNameLabel: 'Apellido',
                emailLabel: 'Correo Electrónico',
                emailPlaceholder: 'email@ejemplo.com',
                emailHint: 'Usado para confirmaciones, consulta de créditos y actualizaciones del portal.',
                errEmail: 'Formato inválido',
                phoneLabel: 'Número de Teléfono',
                phonePlaceholder: '(555) 000-0000',
                phoneHint: '',
                secondaryPhoneLabel: 'Teléfono Secundario (Opcional)',
                secondaryPhoneHint: '',
                errPhone: 'Formato inválido',
                dobLabel: 'Fecha de Nacimiento (18+)',
                householdStepHeader: 'Miembros del Hogar y Respaldos Financieros',
                householdStepIntro: 'Incluya a cualquier adulto adicional (18+) que vivirá en la propiedad o actuará como garante o co-firmante. Si aplica solo, continúe abajo.',
                identityDisclosuresHeader: 'Identidad, Divulgaciones y Contactos',
                identityVerificationHeading: 'Verificación de Identidad',
                ssnModeLabel: 'Seleccione Método de Verificación',
                ssnModeLast4Title: 'Últimos 4 Dígitos del SSN (Recomendado)',
                ssnModeLast4Desc: 'Ingrese solo los últimos 4 dígitos de su Número de Seguro Social (XXXX) para verificar su identidad.',
                ssnModeAltTitle: 'Verificación Alternativa (Sin SSN)',
                ssnModeAltDesc: 'Use ITIN, Pasaporte, Licencia o Visa en lugar de SSN.',
                ssnLabel: 'Número de Seguro Social (Últimos 4 Dígitos)',
                ssnHint: 'Últimos 4 dígitos únicamente (XXXX) — nunca se guardan en borradores del navegador o servidor',
                ssnPlaceholder: '1234',
                govIdTypeLabel: 'Tipo de Identificación Oficial (Opcional)',
                govIdNumberLabel: 'Número de Identificación Oficial (Opcional)',
                coApplicantCheckbox: 'Incluir co-solicitante(s), garante(s) o co-firmante(s) adultos adicionales',
                coApplicantSectionHint: 'Para cada persona, envíele un enlace privado por texto después de enviar o ingrese sus datos y firme por ellos aquí.',
                addAnotherApplicant: 'Agregar Otro Co-Solicitante / Garante / Co-Firmante',
                coApplicantInfo: 'Miembro Adicional / Respaldo Financiero',
                coRoleLabel: 'Clasificación de Rol',
                roleCoApplicant: 'Co-Solicitante (Adulto Ocupante)',
                roleGuarantor: 'Garante (Apoyo Financiero No Ocupante)',
                roleCoSigner: 'Co-Firmante (Apoyo Financiero)',
                coMethodLabel: '¿Cómo recopilamos su información?',
                methodATitle: 'Ingresaré sus datos y firmaré por ellos',
                methodADesc: 'Más rápido si ya tienes su SSN (últimos 4), ID, ingresos y permiso ahora mismo.',
                methodBTitle: 'Enviarles un enlace privado',
                methodBDesc: 'Después de enviar, toca una vez para enviarles el enlace por texto. Ellos completan y firman.',
                coFirstNameLabel: 'Nombre',
                coLastNameLabel: 'Apellido',
                coEmailLabel: 'Correo Electrónico',
                coPhoneLabel: 'Teléfono',
                coDobLabel: 'Fecha de Nacimiento (18+)',
                coSsnLabel: 'SSN (Últimos 4 Dígitos)',
                employmentIncome: 'Empleo e Ingresos',
                coEmployerLabel: 'Empleador / Negocio',
                coJobTitleLabel: 'Puesto / Cargo',
                coMonthlyIncomeLabel: 'Ingreso Mensual Bruto ($)',
                coMonthlyIncomePlaceholder: 'ej., 4000',
                coEmploymentDurationLabel: 'Tiempo en el empleo',
                coEmploymentDurationPlaceholder: 'ej., 2 años',
                coConsentLabelMethodA: 'Certifico que cuento con el permiso expreso y la autoridad legal de esta persona para enviar sus datos personales, SSN e ingresos, y autorizo directamente a Choice Properties y a sus agencias de informes al consumidor a realizar verificaciones de crédito, antecedentes, desalojos e ingresos en su nombre (sin requerir enlace privado ni acción de su parte).',
                coConsentLabelMethodB: 'Confirmo que esta persona aceptó ser incluida en esta solicitud. Después de enviar, le enviaré su enlace privado por texto para que complete sus datos y firme su consentimiento.',
                coConsentLabel: 'Certifico que cuento con el permiso expreso y la autoridad legal de esta persona para enviar sus datos personales, SSN e ingresos, y autorizo directamente a Choice Properties y a sus agencias de informes al consumidor a realizar verificaciones de crédito, antecedentes, desalojos e ingresos en su nombre (sin requerir enlace privado ni acción de su parte).',
                contactPrefsHeader: 'Preferencias de Contacto',
                prefContactMethod: 'Método de Contacto Preferido',
                contactMethodText: 'SMS / Texto',
                contactMethodEmail: 'Correo Electrónico',
                contactMethodHint: 'Seleccione uno o ambos.',
                availabilityLabel: 'Horario de Contacto Preferido',
                weekdays: 'Días de semana',
                timeMorning: 'Mañana (8am-11am)',
                timeMidday: 'Mediodía (11am-2pm)',
                timeAfternoon: 'Tarde (2pm-5pm)',
                eveningsWeekends: 'Tardes y Fines de Semana',
                timeEarlyEvening: 'Temprano en la tarde (5pm-8pm)',
                timeLateEvening: 'Tarde noche (8pm-10pm)',
                timeWeekend: 'Fin de semana',
                flexible: 'Flexible',
                timeAnytime: 'Sin preferencia',
                additionalNotesLabel: 'Notas Adicionales (Opcional)',
                additionalNotesPlaceholder: 'ej., Disponible después de las 7:00 PM, no disponible los miércoles',
                preferencesNote: '',
                nextStep: 'Continuar',
                prevStep: 'Atrás',
                editSection: 'Editar',
                residencyHeader: 'Historial de Residencia y Ocupación',
                currentResidence: 'Residencia Actual',
                currentAddressLabel: 'Dirección Actual',
                currentAddressPlaceholder: 'Calle, Número, Ciudad, Estado, Código Postal',
                residencyStartLabel: 'Duración en la Dirección Actual',
                residencyStartPlaceholder: 'ej., 2 años 3 meses',
                rentAmountLabel: 'Renta / Hipoteca Mensual Actual',
                rentAmountPlaceholder: '$',
                reasonLeavingLabel: 'Motivo de Desocupación',
                landlordNameLabel: 'Propietario / Administrador Actual',
                landlordPhoneLabel: 'Teléfono del Propietario / Administrador',
                occupantsHeader: 'Ocupantes',
                totalOccupantsLabel: 'Número Total de Ocupantes (incluyendo niños)',
                occupantNamesLabel: 'Nombres y Edades de Ocupantes Adicionales',
                occupantNamesPlaceholder: 'Nombre, edad, relación (ej., Juan Pérez, 7, hijo)',
                yes: 'Sí',
                no: 'No',
                vehicleInfo: 'Información del Vehículo',
                hasVehicleLabel: 'Vehículo',
                vehicleMakeLabel: 'Marca',
                vehicleModelLabel: 'Modelo',
                vehicleYearLabel: 'Año',
                vehicleYearPlaceholder: 'ej., 2020',
                vehiclePlateLabel: 'Placa (Opcional)',
                employmentHeader: 'Información de Empleo e Ingresos',
                currentEmployment: 'Detalles de Empleo',
                employmentStatusLabel: 'Estado de Empleo',
                selectStatus: 'Seleccionar estado...',
                fullTime: 'Tiempo completo',
                partTime: 'Medio tiempo',
                selfEmployed: 'Trabajador independiente',
                student: 'Estudiante',
                retired: 'Jubilado',
                unemployed: 'Desempleado',
                employerLabel: 'Empleador',
                jobTitleLabel: 'Puesto',
                employmentDurationLabel: 'Duración del Empleo',
                employmentDurationPlaceholder: 'ej., 3 años',
                supervisorNameLabel: 'Supervisor Directo',
                supervisorPhoneLabel: 'Número de Contacto del Supervisor',
                incomeVerification: 'Verificación de Ingresos',
                monthlyIncomeLabel: 'Ingreso Mensual Bruto',
                monthlyIncomePlaceholder: '$',
                incomeHint: 'Ingreso bruto antes de impuestos',
                otherIncomeLabel: 'Ingresos Suplementarios Mensuales (Opcional)',
                otherIncomePlaceholder: '$',
                otherIncomeHint: 'Fuentes suplementarias (ej., discapacidad, pensión)',
                financialHeader: 'Referencias y Contacto de Emergencia',
                personalReferences: 'Referencias Personales',
                referencesHint: 'Proporcione dos referencias que no sean familiares.',
                ref1NameLabel: 'Nombre de Referencia 1',
                ref1PhoneLabel: 'Teléfono de Referencia 1',
                ref2NameLabel: 'Nombre de Referencia 2 (Opcional)',
                ref2PhoneLabel: 'Teléfono de Referencia 2 (Opcional)',
                emergencyInfo: 'Contacto de Emergencia',
                emergencyNameLabel: 'Nombre de Contacto de Emergencia',
                emergencyPhoneLabel: 'Teléfono de Contacto de Emergencia',
                emergencyRelationshipLabel: 'Relación con el Solicitante',
                emergencyRelationshipPlaceholder: 'ej., Cónyuge, Padre, Hermano/a',
                additionalInfo: 'Preguntas de Divulgación',
                evictedLabel: 'Historial de Desalojo',
                paymentHeader: 'Contacto y Disponibilidad',
                housingStatusLabel: 'Situación de Vivienda Actual',
                selectHousingStatus: 'Seleccionar estado...',
                housingRent: 'Renta',
                housingOwn: 'Propietario (Sin Hipoteca)',
                housingMortgage: 'Propietario (Con Hipoteca)',
                housingFamily: 'Vive con Familia / Amigos',
                housingFirstTime: 'Primer Inquilino (Sin Historial de Renta Previo)',
                housingOther: 'Otro',
                firstTimeBannerTitle: 'Aviso para Primeros Inquilinos',
                firstTimeBannerDesc: 'No se requieren referencias de arrendadores anteriores para solicitantes primerizos. Por favor, ingrese su dirección residencial actual arriba para continuar.',
                employerAddressLabel: 'Dirección del Empleador / Negocio (Opcional)',
                employerAddressPlaceholder: 'Calle, Ciudad, Estado, Código Postal',
                employmentStartDateLabel: 'Fecha de Inicio (Opcional)',
                bankruptcyLabel: '¿Declaraciones de bancarrota en los últimos 7 años?',
                criminalLabel: '¿Antecedentes penales o delitos graves relevantes?',
                bankruptcyExplainLabel: 'Explicación de Bancarrota y Estado de Resolución',
                criminalExplainLabel: 'Explicación de Antecedentes y Fecha',
                preferencesNote: '',
                paymentPrefsHeader: 'Preferencias de Pago de Tarifa',
                paymentPrefsIntro: 'Seleccione su método de pago preferido abajo (también puede agregar una opción de respaldo).',
                paymentPrefsImportant: 'Tarifa estándar: $50 por solicitante adulto. Después de enviar su solicitud, nuestro equipo de arrendamiento le enviará las instrucciones de pago.',
                paymentWhySummary: 'Por qué ofrecemos múltiples opciones de pago',
                paymentWhy1Title: 'Adaptado a Sus Preferencias',
                paymentWhy1Desc: 'Cada persona maneja sus finanzas de forma distinta. Varias opciones le permiten usar el método más conveniente para usted.',
                paymentWhy2Title: 'Menos Interrupciones de Pago',
                paymentWhy2Desc: 'Agregar una opción de respaldo le ofrece a nuestro equipo otra alternativa conveniente para coordinar con usted si es necesario.',
                paymentWhy3Title: 'Siguiente Paso Inmediato',
                paymentWhy3Desc: 'Después de enviar su solicitud, nuestro equipo de arrendamiento le enviará las instrucciones de pago por su método de contacto preferido.',
                paymentPrimaryBadge: 'Requerido — 1.ª Opción',
                paymentPrimaryTitle: 'Método de Pago Principal',
                paymentPrimarySub: 'Elija la aplicación o método de pago que prefiere usar primero.',
                primaryPayLabel: 'Método de Pago Principal Preferido',
                selectPayOption: 'Seleccionar método de pago...',
                selectPayOptionOptional: 'Ninguno / Opcional...',
                paymentAltBadge: 'Opcional — 2.ª Opción',
                paymentAltTitle: 'Método de Pago Alternativo',
                paymentAltSub: 'Recomendado en caso de que su primera opción tenga un límite, rechazo de tarjeta o demora temporal.',
                altPayLabel: 'Método de Pago Secundario (Opcional)',
                paymentThirdBadge: 'Opcional — 3.ª Opción',
                paymentThirdTitle: 'Tercera Opción de Pago',
                paymentThirdSub: 'Agregue otra opción de respaldo si lo desea.',
                thirdPayLabel: 'Tercer Método de Pago (Opcional)',
                paymentDupWarn: 'Seleccionó el mismo método de pago más de una vez. Considere elegir un método de respaldo distinto.',
                paymentReminderTitle: 'Complete el Pago Justo Después de Enviar',
                paymentReminderDesc: 'Después de enviar su solicitud, nuestro equipo de arrendamiento le enviará las instrucciones de pago por su método de contacto preferido.',
                reviewHeader: 'Documentos, Revisión y Envío',
                feeTitle: 'Tarifa de Solicitud: $50.00',
                feeDesc: 'Requerida antes de iniciar la verificación. Nuestro equipo de arrendamiento le enviará las instrucciones de pago después de enviar su solicitud.',
                reapplicationPolicyTextShort: 'Si no es aprobado tras el pago (o se retira antes de iniciar la revisión), recibe 2 créditos reutilizables de solicitud vigentes durante 30 días (máx. 2 activos). Las solicitudes aprobadas concluyen la evaluación de esta vivienda.',
                creditApplied: 'Crédito de Solicitud Disponible',
                creditAppliedText: 'Tiene créditos reutilizables de solicitud activos — puede exentar la tarifa de esta solicitud.',
                applyCreditLabel: 'Aplicar 1 crédito de solicitud para exentar la tarifa de este envío',
                rentalAppPolicy: 'Política de Solicitud',
                creditPolicyLink: 'Política de Crédito',
                holdingDepositPolicyLink: 'Depósito de Reserva',
                summaryPropertyApplicant: 'Propiedad y Solicitante Principal',
                summaryCoApplicant: 'Miembros del Hogar y Respaldos',
                summaryResidency: 'Historial de Residencia',
                summaryOccupancy: 'Ocupantes, Mascotas y Vehículos',
                summaryEmployment: 'Empleo e Ingresos',
                summaryFinancial: 'Identidad, Divulgaciones, Referencias y Emergencia',
                summaryPayment: 'Preferencias de Contacto y Pago',
                uploadTitle: 'Documentos de Apoyo',
                uploadOptional: '(Opcional Ahora — Súbalos Aquí o Luego en el Portal)',
                uploadDesc: 'Adjunte fotos o PDFs para agilizar la revisión, o envíe ahora y súbalos luego en el Portal del Residente. <strong>Aceptados:</strong> PDF, JPG, PNG, WebP · Hasta 10 MB por archivo. Almacenado de forma privada vía HTTPS en Choice Properties Storage — vea nuestra <a href="/privacy.html" target="_blank" rel="noopener" style="color:var(--primary);">Política de Privacidad</a>.',
                trustLine: 'Los datos de la solicitud se encriptan en tránsito vía HTTPS; solo solicitamos los últimos 4 dígitos del SSN (nunca el SSN completo de 9 dígitos).',
                feeAcknowledge: 'Reconozco la política de tarifas de solicitud y autorizo que mi información personal sea revisada por Choice Properties y el propietario únicamente para la verificación. La tarifa de solicitud es <strong>no reembolsable una vez completado el pago</strong>, excepto según la <a href="/application-credit-policy.html" target="_blank" rel="noopener" style="color:var(--primary);">Política de Crédito de Solicitud</a>.',
                agreeTermsPrivacy: 'He leído y acepto los <a href="/terms.html" target="_blank" rel="noopener" style="color:var(--primary);">Términos del Servicio</a> (incluyendo la <strong>cláusula de arbitraje vinculante</strong> y la <strong>renuncia a demanda colectiva</strong> en las Secciones 18–19), la <a href="/privacy.html" target="_blank" rel="noopener" style="color:var(--primary);">Política de Privacidad</a> y el <a href="/policies.html" target="_blank" rel="noopener" style="color:var(--primary);">Marco Completo de Políticas y Legal</a>. Confirmo que tengo al menos 18 años de edad y la capacidad legal para celebrar este acuerdo.',
                smsConsent: 'Doy mi consentimiento expreso para recibir mensajes SMS transaccionales del programa <strong>Choice Properties Alerts</strong> al número móvil proporcionado, relacionados con el estado de la solicitud, confirmaciones de pago, ejecución del contrato y programación de mudanza. La frecuencia de los mensajes varía según la etapa. <strong>Pueden aplicar tarifas de mensajes y datos.</strong> Responda HELP para ayuda o STOP para cancelar en cualquier momento. Consulte nuestra <a href="/privacy.html" target="_blank" rel="noopener" style="color:var(--primary);">Política de Privacidad</a>. El consentimiento de SMS no es condición de la solicitud — deje sin marcar para recibir comunicaciones únicamente por correo electrónico.',
                footerCopyright: '&copy; 2026 Choice Properties. Todos los derechos reservados.',
                startOver: 'Empezar de Nuevo',
                startOverTitle: '¿Descartar Solicitud?',
                startOverDesc: 'Toda la información ingresada se eliminará permanentemente. Será redirigido al Paso 1.',
                keepInfo: 'Continuar Solicitud',
                yesStartOver: 'Descartar y Reiniciar',
                minLeaseHintPre: 'Plazo mínimo de arrendamiento:',
                minLeaseHintPost: 'meses. Por favor seleccione un plazo que cumpla con el requisito.'
            }
        };

        this.translations = translations;
        const _savedLang = (() => {
            try {
                const _s = localStorage.getItem(this.config.LOCAL_STORAGE_KEY);
                return (_s ? (JSON.parse(_s)._language || 'en') : 'en');
            } catch (_e) { return 'en'; }
        })();
        this.state.language = _savedLang;
        const btn = document.getElementById('langToggle');
        const text = document.getElementById('langText');

        const applyLanguageToDom = (lang) => {
            const t = translations[lang] || translations.en;
            if (text) text.textContent = t.langText;
            const HTML_KEYS = new Set(['spamWarning', 'uploadDesc', 'uploadHint', 'feeAcknowledge', 'agreeTermsPrivacy', 'smsConsent', 'footerCopyright', 'reapplicationPolicyText']);
            document.querySelectorAll('[data-i18n]').forEach(el => {
                const key = el.getAttribute('data-i18n');
                if (t[key] !== undefined) {
                    if (el.tagName === 'INPUT' || el.tagName === 'TEXTAREA') {
                        if (el.placeholder !== undefined) el.placeholder = t[key];
                    } else if (el.tagName === 'OPTION') {
                        el.textContent = t[key];
                    } else if (HTML_KEYS.has(key)) {
                        this._setSafeMarkup(el, t[key]);
                    } else {
                        el.textContent = t[key];
                    }
                }
            });
            document.documentElement.setAttribute('lang', lang);
            document.title = t.pageTitle;

            document.querySelectorAll('.btn-next').forEach(b => {
                const span = b.querySelector('[data-i18n="nextStep"]') || b.querySelector('span');
                if (span) span.textContent = t.nextStep;
            });
            document.querySelectorAll('.btn-prev').forEach(b => {
                const span = b.querySelector('[data-i18n="prevStep"]') || b.querySelector('span');
                if (span) span.textContent = t.prevStep;
            });

            this.updateProgressBar();
            this._renderWhatYouNeedCard();
            this._updateStepIntros();
            this._refreshAllCoApplicantCardsLanguage();
            if (typeof this._refreshStep4StaticLanguage === 'function') this._refreshStep4StaticLanguage();
            if (typeof this._updatePropertyContextChip === 'function') this._updatePropertyContextChip(this.getCurrentSection());
            if (typeof this._renderCreditNoticeText === 'function') this._renderCreditNoticeText();
            if (typeof this._syncPrimarySsnModeUi === 'function') this._syncPrimarySsnModeUi();
            if (typeof this._syncPaymentMethodUi === 'function') this._syncPaymentMethodUi(false);
            this._updateTotalFeeDisplay();
            this._updateOccupantsCountSync();
            if (typeof this._rerenderUploadedFiles === 'function') this._rerenderUploadedFiles();

            if (this.getCurrentSection() === 6) {
                this.generateApplicationSummary();
                this._renderPreSubmitChecklist();
            }

            try {
                const hEl = document.getElementById('housingStatus');
                if (hEl && this._syncHousingStatusUi) this._syncHousingStatusUi(hEl.value);
                if (this._syncTotalOccupantsUi) this._syncTotalOccupantsUi();
                const empEl = document.getElementById('employmentStatus');
                if (empEl && this._toggleEmployerSection) {
                    this._toggleEmployerSection(empEl.value);
                }
            } catch (_e) { /* Non-fatal */ }
        };

        this._applyLanguage = applyLanguageToDom;

        if (btn && text) {
            btn.addEventListener('click', () => {
                this.state.language = this.state.language === 'en' ? 'es' : 'en';
                applyLanguageToDom(this.state.language);
                if (typeof this._onMemberLangChange === 'function') {
                    this._onMemberLangChange(this.state.language);
                }
                if (!window.__CP_MEMBER_MODE) this.saveProgress();
            });
        }

        if (_savedLang === 'es' && !window.__CP_MEMBER_MODE) {
            applyLanguageToDom('es');
        } else {
            this._updateTotalFeeDisplay();
            this._updateOccupantsCountSync();
        }
    }

    // ---------- NEW: Distinguish error types ----------
    isTransientError(error) {
        if (error.isTransient) return true;
        const msg = error.message || error.toString();
        return msg.includes('network') || 
               msg.includes('timeout') || 
               msg.includes('Failed to fetch') ||
               msg.includes('ECONNREFUSED') ||
               msg.includes('Internet') ||
               msg.includes('offline') ||
               msg.includes('conexión') ||
               msg.includes('conexion');
    }

    // ---------- MODIFIED: showSubmissionError with auto-retry ----------
    showSubmissionError(error, isTransient = false) {
        const msgEl = document.getElementById('submissionMessage');
        const progressDiv = document.getElementById('submissionProgress');
        const statusArea = document.getElementById('statusArea');
        const spinner = document.getElementById('submissionSpinner');
        if (!msgEl || !progressDiv || !statusArea) return;

        const t = this.getTranslations();
        let errorMessage = error.message || error.toString();

        if (this.retryTimeout) {
            clearTimeout(this.retryTimeout);
            this.retryTimeout = null;
        }

        // Auto-retry logic
        if (isTransient && this.retryCount < this.maxRetries) {
            const delay = Math.pow(2, this.retryCount) * 1000; // 2,4,8 seconds
            this.retryCount++;
            msgEl.textContent = t.retryingSoft || 'Still saving your application — please wait a moment…';
            statusArea.classList.remove('error');
            if (spinner) {
                spinner.className = 'fas fa-spinner fa-pulse';
                spinner.style.color = '';
            }

            this.retryTimeout = setTimeout(() => {
                this.retryTimeout = null;
                statusArea.classList.remove('error');
                if (spinner) {
                    spinner.className = 'fas fa-spinner fa-pulse';
                    spinner.style.color = '';
                }
                this.updateSubmissionProgress(1, t.processing);
                this.handleFormSubmit(new Event('submit'), true);
            }, delay);
            return;
        }

        // Permanent error or max retries reached
        // If we exhausted auto-retries on a transient (network) error AND the
        // background verify is still running, show a neutral "checking" state
        // instead of the scary error screen. The verify will call
        // handleSubmissionSuccess() if it finds the record, or will call
        // _showFinalNetworkError() after all attempts are exhausted.
        if (isTransient && this.retryCount >= this.maxRetries && this._verifyStarted) {
            msgEl.textContent = t.verifyingSubmission || 'Checking your submission status\u2026 Please wait.';
            statusArea.classList.remove('error');
            if (spinner) {
                spinner.className = 'fas fa-spinner fa-pulse';
                spinner.style.color = '#3498db';
            }
            return; // Don't show retry button yet — verify is still running
        }

        const finalMessage = (isTransient && this.retryCount >= this.maxRetries)
            ? (t.networkExhausted || t.serverError)
            : errorMessage;
        msgEl.textContent = finalMessage;
        statusArea.classList.add('error');
        if (spinner) {
            spinner.className = 'fas fa-exclamation-circle';
            spinner.style.color = '#e74c3c';
        }

        const currentStep = this.getCurrentSubmissionStep();
        if (currentStep) {
            const stepItem = document.getElementById(`stepItem${currentStep}`);
            if (stepItem) stepItem.classList.add('error');
        }

        let retryBtn = document.getElementById('submissionRetryBtn');
        if (!retryBtn) {
            retryBtn = document.createElement('button');
            retryBtn.id = 'submissionRetryBtn';
            retryBtn.className = 'btn-retry';
            this._setIconText(retryBtn, 'fas fa-redo-alt', t.retry || 'Try Again');
            progressDiv.appendChild(retryBtn);
        }
        retryBtn.style.display = 'inline-flex';

        const newBtn = retryBtn.cloneNode(true);
        retryBtn.parentNode.replaceChild(newBtn, retryBtn);
        newBtn.addEventListener('click', () => {
            newBtn.style.display = 'none';
            const closeBtnEl = document.getElementById('submissionCloseBtn');
            if (closeBtnEl) closeBtnEl.style.display = 'none';
            statusArea.classList.remove('error');
            if (spinner) {
                spinner.className = 'fas fa-spinner fa-pulse';
                spinner.style.color = '';
            }
            if (currentStep) {
                const stepItem = document.getElementById(`stepItem${currentStep}`);
                if (stepItem) stepItem.classList.remove('error');
            }
            this.retryCount = 0;
            this._verifyStarted = false;
            this._successHandled = false;
            this.updateSubmissionProgress(1, t.processing);
            this.handleFormSubmit(new Event('submit'));
        });

        this._ensureSubmissionCloseBtn(progressDiv, t);
    }

    // ---------- _ensureSubmissionCloseBtn ----------
    // Adds (or shows) a Close button next to the Retry button so the user is
    // never stuck inside the submission overlay when an error appears.
    _ensureSubmissionCloseBtn(progressDiv, t) {
        if (!progressDiv) return;
        let closeBtn = document.getElementById('submissionCloseBtn');
        if (!closeBtn) {
            closeBtn = document.createElement('button');
            closeBtn.id = 'submissionCloseBtn';
            closeBtn.className = 'btn-close-error';
            closeBtn.type = 'button';
            closeBtn.setAttribute('aria-label', (t && t.close) || 'Close');
            progressDiv.appendChild(closeBtn);
        }
        this._setIconText(closeBtn, 'fas fa-times', (t && t.close) || 'Close');
        closeBtn.style.display = 'inline-flex';

        const fresh = closeBtn.cloneNode(true);
        closeBtn.parentNode.replaceChild(fresh, closeBtn);
        fresh.addEventListener('click', () => {
            if (this.retryTimeout) {
                clearTimeout(this.retryTimeout);
                this.retryTimeout = null;
            }
            const statusArea = document.getElementById('statusArea');
            const spinner = document.getElementById('submissionSpinner');
            const retryBtn = document.getElementById('submissionRetryBtn');
            if (statusArea) statusArea.classList.remove('error');
            if (spinner) { spinner.className = 'fas fa-spinner fa-pulse'; spinner.style.color = ''; }
            if (retryBtn) retryBtn.style.display = 'none';
            for (let i = 1; i <= 4; i++) {
                const stepItem = document.getElementById(`stepItem${i}`);
                if (stepItem) stepItem.classList.remove('error');
            }
            fresh.style.display = 'none';
            this.hideSubmissionProgress();
            this.isSubmitting = false;
        });
    }

    getCurrentSubmissionStep() {
        for (let i = 1; i <= 4; i++) {
            const seg = document.getElementById(`progressSegment${i}`);
            if (seg && seg.classList.contains('active')) return i;
        }
        return null;
    }

    // ---------- updateSubmissionProgress ----------
    updateSubmissionProgress(step, customMessage) {
        const t = this.getTranslations();
        const messages = {
            1: t.processing,
            2: t.validating,
            3: t.submitting,
            4: t.complete
        };
        const msg = messages[step] || customMessage || '';
        const msgEl = document.getElementById('submissionMessage');
        if (msgEl) msgEl.textContent = msg;

        for (let i = 1; i <= 4; i++) {
            const seg = document.getElementById(`progressSegment${i}`);
            const stepItem = document.getElementById(`stepItem${i}`);
            if (seg) {
                seg.classList.remove('completed', 'active');
                if (i < step) seg.classList.add('completed');
                else if (i === step) seg.classList.add('active');
            }
            if (stepItem) {
                stepItem.classList.remove('completed', 'active', 'error');
                if (i < step) stepItem.classList.add('completed');
                else if (i === step) stepItem.classList.add('active');
            }
        }

        const spinner = document.getElementById('submissionSpinner');
        if (step === 4 && spinner) {
            spinner.className = 'fas fa-check-circle';
            spinner.style.color = '#27ae60';
        } else if (spinner) {
            spinner.className = 'fas fa-spinner fa-pulse';
            spinner.style.color = '';
        }
    }


    // Generates a 64-character hex nonce used as a bot-friction CSRF token.
    // The backend validates format only (32-128 alphanumeric chars); this satisfies that requirement.
    generateCsrfNonce() {
        try {
            const arr = new Uint8Array(32);
            window.crypto.getRandomValues(arr);
            return Array.from(arr, b => ('0' + b.toString(16)).slice(-2)).join('');
        } catch (_) {
            // Fallback for browsers without crypto API (extremely rare)
            let n = '';
            const chars = 'abcdefghijklmnopqrstuvwxyz0123456789';
            for (let i = 0; i < 40; i++) n += chars.charAt(Math.floor(Math.random() * chars.length));
            return n;
        }
    }
    isSupabaseBackend() {
        return true;
    }

    // ---------- MODIFIED: handleFormSubmit with retry reset ----------
    async handleFormSubmit(e, isRetry = false) {
        e.preventDefault();
        if (window.__CP_MEMBER_MODE && typeof this._memberSubmitHandler === 'function') {
            await this._memberSubmitHandler(e);
            return;
        }
        const t = this.getTranslations();

        // ── Duplicate submission guard ──────────────────────────────
        // Block if already mid-submission
        if (this.state.isSubmitting) return;
          if (!this.BACKEND_URL) {
              this.showSubmissionError(new Error('The application system is temporarily unavailable. Please try again shortly or reach out via Contact Us.'), false);
              return;
          }
          if (!(window.CP_CONFIG && window.CP_CONFIG.SUPABASE_ANON_KEY)) {
              this.showSubmissionError(new Error('The application system is missing a required security key. Please reach out via Contact Us so we can help you submit.'), false);
              return;
          }
        // Block if this session already produced a successful appId
        if (sessionStorage.getItem('lastSuccessAppId')) {
            const existingId = sessionStorage.getItem('lastSuccessAppId');
            this.showSuccessState(existingId);
            const form = document.getElementById('rentalApplication');
            if (form) form.style.display = 'none';
            return;
        }
        // ────────────────────────────────────────────────────────────

        if (!isRetry) {
            this.retryCount = 0;
            this._verifyStarted = false;
            this._successHandled = false;
        }
        if (this.retryTimeout) {
            clearTimeout(this.retryTimeout);
            this.retryTimeout = null;
        }

        if (!navigator.onLine) {
            const t = this.getTranslations();
            this.showSubmissionError(new Error(t.offlineError), false);
            const submitBtn = document.getElementById('mainSubmitBtn');
            if (submitBtn) {
                submitBtn.classList.remove('loading');
                submitBtn.disabled = false;
            }
            this.setState({ isSubmitting: false });
            return;
        }

        const certify = document.getElementById('certifyCorrect');
        const authorize = document.getElementById('authorizeVerify');
        const feeAck = document.getElementById('feeAcknowledge');
        const agreeTP = document.getElementById('agreeTermsPrivacy');
        const smsConsent = document.getElementById('smsConsent');
        // Capture consent metadata before any validation gates
        try {
            const tsEl = document.getElementById('hiddenConsentTimestamp');
            if (tsEl) tsEl.value = new Date().toISOString();
            const smsEl = document.getElementById('hiddenSmsConsent');
            if (smsEl) smsEl.value = (smsConsent && smsConsent.checked) ? 'yes' : 'no';
            const termsEl = document.getElementById('hiddenTermsConsent');
            if (termsEl) termsEl.value = (agreeTP && agreeTP.checked) ? 'yes' : 'no';
        } catch (_) { /* non-blocking */ }
        const allDeclarations = [certify, authorize, feeAck, agreeTP].filter(Boolean);
        if (allDeclarations.some(cb => !cb.checked)) {
            // Show inline error instead of alert — scroll to first unchecked declaration
              const _firstUnchecked = allDeclarations.find(cb => !cb.checked);
              const _declErr = document.getElementById('declarationError');
              const _declMsg = t.pleaseAgreeDeclarations || 'Please check all required declarations before submitting.';
              if (_declErr) { _declErr.textContent = _declMsg; _declErr.style.display = 'block'; }
              if (_firstUnchecked) {
                  const _scrollTarget = _firstUnchecked.closest('.custom-checkbox') || _firstUnchecked;
                  _scrollTarget.scrollIntoView({ behavior: 'smooth', block: 'center' });
                  _firstUnchecked.classList.add('shake');
                  setTimeout(() => _firstUnchecked.classList.remove('shake'), 600);
              }
            const submitBtn = document.getElementById('mainSubmitBtn');
            if (submitBtn) {
                submitBtn.classList.remove('loading');
                submitBtn.disabled = false;
            }
            this.setState({ isSubmitting: false });
            return;
        }
        // Clear any prior declaration error when all boxes are checked
          const _declErrEl = document.getElementById('declarationError');
          if (_declErrEl) _declErrEl.style.display = 'none';

        if (!isRetry) {
            for (let i = 1; i <= 5; i++) {
                if (!this.validateStep(i)) {
                    this.showSection(i);
                    this.updateProgressBar();
                    return;
                }
            }
        }

        const submitBtn = document.getElementById('mainSubmitBtn');
        if (submitBtn) {
            submitBtn.classList.add('loading');
            submitBtn.disabled = true;
        }

        this.setState({ isSubmitting: true });
        this.showSubmissionProgress();

        try {
            this.updateSubmissionProgress(1, t.processing);

            this._syncCoApplicantsJson();
            const form = document.getElementById('rentalApplication');
            const formData = new FormData(form);
            const shareToken = this.state.propertyContext?.shareToken || '';
            if (/^[A-Za-z0-9_-]{43}$/.test(shareToken)) {
                formData.set('_share_token', shareToken);
            }

            // Explicit credit flag ('true' only when checkbox visible & checked)
            const creditCb = document.getElementById('applyCreditCheckbox');
            if (creditCb && creditCb.checked && this.state.availableCredit?.has_credit) {
                formData.set('apply_credit', 'true');
            } else {
                formData.delete('apply_credit');
            }

            // Normalize household payment coordination fields before submit
            const submittedCoList = this._collectCoApplicants ? this._collectCoApplicants() : [];
            const rawHhMode = submittedCoList.length > 0
                ? String(document.getElementById('householdPaymentMode')?.value || 'centralized')
                : 'centralized';
            const normalizedHhMode = (rawHhMode === 'split' || rawHhMode === 'member_covered') ? rawHhMode : 'centralized';
            formData.set('Household Payment Mode', normalizedHhMode);
            if (normalizedHhMode !== 'member_covered') {
                formData.delete('Fee Payer Role');
                formData.delete('Fee Payer Name');
                formData.delete('Fee Payer Email');
            }

            try {
                const submissionUuid = (window.crypto && typeof crypto.randomUUID === 'function')
                    ? crypto.randomUUID()
                    : ('xxxxxxxx-xxxx-4xxx-yxxx-xxxxxxxxxxxx'.replace(/[xy]/g, c => {
                        const r = Math.random()*16|0, v = c==='x'?r:(r&0x3|0x8); return v.toString(16);
                      }));
                formData.set('submission_uuid', submissionUuid);
            } catch (_) { /* non-fatal */ }

            // Documents are uploaded directly via signed URLs immediately after application creation
            // so attachments never block or exceed payload size limits.
            this.updateSubmissionProgress(2, t.validating);

            // M4: Attach CSRF token to submission
            formData.append('_cp_csrf', this._csrfToken || sessionStorage.getItem('_cp_csrf') || '');
            let trackedSid = '';
            if (window.CPTracker) {
                trackedSid = window.CPTracker.getSessionId();
                window.CPTracker.setCounts({
                    co_applicant_count: Array.isArray(this.state.coApplicants) ? this.state.coApplicants.length : 0,
                    has_documents_count: Array.isArray(this._uploadedFiles) ? this._uploadedFiles.length : 0,
                });
                window.CPTracker.track('submit_attempted', { step: 6, immediate: true });
            }
            if (!trackedSid) {
                try { trackedSid = sessionStorage.getItem('cp_hh_sync_sid') || ''; } catch (_) {}
            }
            if (trackedSid) {
                formData.set('tracking_session_id', trackedSid);
            }

            let response;
            const _fetchController = new AbortController();
            const _fetchTimer = setTimeout(() => _fetchController.abort(), 120000);
            const _anonKey = (window.CP_CONFIG && window.CP_CONFIG.SUPABASE_ANON_KEY) || '';
            try {
                response = await fetch(this.BACKEND_URL, {
                    method: 'POST',
                    body: formData,
                    signal: _fetchController.signal,
                    headers: {
                        'Accept': 'application/json',
                        ..._anonKey ? { 'apikey': _anonKey, 'Authorization': 'Bearer ' + _anonKey } : {}
                    }
                });
            } catch (networkErr) {
                const netErr = new Error(t.networkError);
                netErr.isTransient = true;
                throw netErr;
            } finally {
                clearTimeout(_fetchTimer);
            }

            let result;
            try {
                const rawText = await response.text();
                result = JSON.parse(rawText);
            } catch (parseErr) {
                throw new Error(response.ok ? t.serverError : 'The application system returned an unexpected response. Please reach out via Contact Us if this continues.');
            }
            if (!response.ok) {
                const serverMessage = result && result.error ? result.error : '';
                if (response.status === 401 || response.status === 403) {
                    throw new Error('The application system is not accepting submissions because of a configuration issue. Please reach out via Contact Us so we can help you submit.');
                }
                if (response.status === 422 && serverMessage) {
                    throw new Error(serverMessage);
                }
                throw new Error(serverMessage || t.serverError);
            }

            if (result.success) {
                this.updateSubmissionProgress(3, t.submitting);
                let docUploadSummary = null;
                if (this._uploadedFiles && this._uploadedFiles.length > 0 && result.portal_upload_token) {
                    docUploadSummary = await this._uploadQueuedDocumentsAfterSubmit(result.appId, result.portal_upload_token);
                }
                this.updateSubmissionProgress(4, t.complete);
                await this.delay(400);
                if (window.CPTracker) window.CPTracker.markSubmitted(result.appId);
                this.handleSubmissionSuccess(result.appId, result.portal_login_url, {
                    primaryApplicantId: result.primary_applicant_id || null,
                    portalUploadToken: result.portal_upload_token || null,
                    pendingInvites: Array.isArray(result.pending_invites) ? result.pending_invites : [],
                    docUploadSummary,
                });
            } else {
                const errMsg = result.error || '';
                if (errMsg.includes('already have an active application')) {
                    const refMatch = errMsg.match(/Ref:\s*([A-Z0-9\-]+)/i);
                    const extractedId = result.existingAppId || result.appId || (refMatch && refMatch[1]) || '';
                    this.updateSubmissionProgress(3, t.submitting);
                    await this.delay(300);
                    this.updateSubmissionProgress(4, t.complete);
                    await this.delay(300);
                    this.handleSubmissionSuccess(extractedId, result.portal_login_url, {
                        primaryApplicantId: result.primary_applicant_id || null,
                    });
                    return;
                }
                throw new Error(errMsg || 'Submission failed');
            }

        } catch (error) {
            console.error('Submission error:', error);
            const submitBtn = document.getElementById('mainSubmitBtn');
            if (submitBtn) {
                submitBtn.classList.remove('loading');
                submitBtn.disabled = false;
            }
            this.setState({ isSubmitting: false });

            const isTransient = this.isTransientError(error);
            if (window.CPTracker) {
                window.CPTracker.track('submit_failed', {
                    step: 6,
                    field: 'submit',
                    reason: (error && error.message) ? error.message : 'Submission failed',
                    meta: { transient: Boolean(isTransient) },
                    immediate: true,
                });
            }
            this.showSubmissionError(error, isTransient);

            // After the FIRST network/transient error, check in the background
            // whether the Edge Function already saved the application.
            // _verifyStarted ensures we only launch one background check per attempt.
            if (isTransient && this.retryCount >= 1 && this.BACKEND_URL && !this._verifyStarted) {
                this._verifyStarted = true;
                this._autoVerifySubmission();
            }
        }
    }

    // ---------- _autoVerifySubmission ----------
    // Called in the background after the first network/transient error.
    // Polls the receive-application Edge Function every 3 s for up to 60 s
    // to confirm whether the submission was already saved.
    async _autoVerifySubmission() {
        try {
            const emailEl = document.getElementById('email');
            const email = emailEl ? emailEl.value.trim() : '';
            if (!email || !email.includes('@') || !this.BACKEND_URL) {
                this._verifyStarted = false;
                this._showFinalNetworkError();
                return;
            }

            const isSupabase = this.isSupabaseBackend();
            const INITIAL_DELAY = isSupabase ? 3000 : 20000;
            const MAX_ATTEMPTS = isSupabase ? 20 : 14;
            const POLL_INTERVAL = isSupabase ? 3000 : 5000;
            await this.delay(INITIAL_DELAY);

            const verify = new URL(this.BACKEND_URL);
            verify.searchParams.set('path', 'checkRecentSubmission');
            verify.searchParams.set('email', email);
            const verifyUrl = verify.toString();

            for (let attempt = 0; attempt < MAX_ATTEMPTS; attempt++) {
                if (attempt > 0) await this.delay(POLL_INTERVAL);

                // If the POST response already showed success, stop polling
                if (this._successHandled) { this._verifyStarted = false; return; }

                // Abort individual requests after 12 s so a hung request
                // doesn't eat the whole poll slot
                const ctrl = new AbortController();
                const timer = setTimeout(() => ctrl.abort(), 12000);
                const _vAnonKey = (window.CP_CONFIG && window.CP_CONFIG.SUPABASE_ANON_KEY) || '';
                try {
                    const resp = await fetch(verifyUrl, {
                        signal: ctrl.signal,
                        headers: _vAnonKey ? { 'apikey': _vAnonKey, 'Authorization': 'Bearer ' + _vAnonKey } : {}
                    });
                    clearTimeout(timer);
                    if (!resp.ok) continue;
                    let data;
                    try { data = JSON.parse(await resp.text()); } catch (_) { continue; }
                    if (data && data.found && data.appId) {
                        console.log('[CP] Auto-verify: confirmed — App ID:', data.appId);
                        if (this.retryTimeout) { clearTimeout(this.retryTimeout); this.retryTimeout = null; }
                        this._verifyStarted = false;
                        this.handleSubmissionSuccess(data.appId, data.portal_login_url);
                        return;
                    }
                } catch (_netErr) {
                    clearTimeout(timer);
                    // Network error on this attempt — keep trying
                }
            }

            // All attempts exhausted without finding the submission
            this._verifyStarted = false;
            this._showFinalNetworkError();
        } catch (e) {
            this._verifyStarted = false;
            this._showFinalNetworkError();
        }
    }

    // ---------- _showFinalNetworkError ----------
    // Called by _autoVerifySubmission after all verify attempts are exhausted.
    // At this point the user has been waiting a while — show the friendly
    // "may have been received" message with the manual Retry button.
    _showFinalNetworkError() {
        const t = this.getTranslations();
        const msgEl = document.getElementById('submissionMessage');
        const statusArea = document.getElementById('statusArea');
        const spinner = document.getElementById('submissionSpinner');
        const progressDiv = document.getElementById('submissionProgress');
        if (!msgEl || !progressDiv) return;

        msgEl.textContent = t.networkExhausted || t.serverError;
        if (statusArea) statusArea.classList.add('error');
        if (spinner) { spinner.className = 'fas fa-exclamation-circle'; spinner.style.color = '#e74c3c'; }

        let retryBtn = document.getElementById('submissionRetryBtn');
        if (!retryBtn) {
            retryBtn = document.createElement('button');
            retryBtn.id = 'submissionRetryBtn';
            retryBtn.className = 'btn-retry';
            progressDiv.appendChild(retryBtn);
        }
        this._setIconText(retryBtn, 'fas fa-redo-alt', t.retry);
        retryBtn.style.display = 'inline-flex';

        const newBtn = retryBtn.cloneNode(true);
        retryBtn.parentNode.replaceChild(newBtn, retryBtn);
        newBtn.addEventListener('click', () => {
            newBtn.style.display = 'none';
            const closeBtnEl = document.getElementById('submissionCloseBtn');
            if (closeBtnEl) closeBtnEl.style.display = 'none';
            if (statusArea) statusArea.classList.remove('error');
            if (spinner) { spinner.className = 'fas fa-spinner fa-pulse'; spinner.style.color = ''; }
            this.retryCount = 0;
            this._verifyStarted = false;
            this._successHandled = false;
            const translations = this.getTranslations();
            this.updateSubmissionProgress(1, translations.processing);
            this.handleFormSubmit(new Event('submit'));
        });

        this._ensureSubmissionCloseBtn(progressDiv, t);
    }

    // ---------- MODIFIED: show/hide progress with backdrop ----------
    showSubmissionProgress() {
        const progress = document.getElementById('submissionProgress');
        const backdrop = document.getElementById('modalBackdrop');
        const form = document.getElementById('rentalApplication');
        if (progress) progress.style.display = 'block';
        if (backdrop) backdrop.style.display = 'block';
        if (form) form.style.display = 'none';
    }

    hideSubmissionProgress() {
        const progress = document.getElementById('submissionProgress');
        const backdrop = document.getElementById('modalBackdrop');
        const form = document.getElementById('rentalApplication');
        if (progress) progress.style.display = 'none';
        if (backdrop) backdrop.style.display = 'none';
        if (form) form.style.display = 'block';
    }

    // ---------- handleSubmissionSuccess ----------
    handleSubmissionSuccess(appId, portalLoginUrl, extra = null) {
        // Guard against being called twice (POST response + verify both succeed)
        if (this._successHandled) return;
        this._successHandled = true;
        this.hideSubmissionProgress();
        const form = document.getElementById('rentalApplication');
        if (form) form.style.display = 'none';
        const backdrop = document.getElementById('modalBackdrop');
        if (backdrop) backdrop.style.display = 'none';

        try {
            if (portalLoginUrl && /^https?:\/\//i.test(portalLoginUrl)) {
                sessionStorage.setItem('lastSuccessPortalUrl', portalLoginUrl);
            } else {
                sessionStorage.removeItem('lastSuccessPortalUrl');
            }
            if (extra && typeof extra === 'object') {
                sessionStorage.setItem('lastSuccessExtra_' + appId, JSON.stringify(extra));
            }
        } catch (_) { /* storage disabled — fall back to legacy login URL */ }

        this.showSuccessState(appId, portalLoginUrl, extra);
        this.clearSavedProgress();
        sessionStorage.setItem('lastSuccessAppId', appId);
    }

    delay(ms) {
        return new Promise(resolve => setTimeout(resolve, ms));
    }

    // ---------- showSuccessState ----------
    showSuccessState(appId, portalLoginUrl, extra = null) {
        const lang = this.state.language || 'en';
        const getSelectedCheckboxValues = (name) => {
            const checkboxes = document.querySelectorAll(`input[name="${name}"]:checked`);
            return Array.from(checkboxes).map(cb => cb.value);
        };
        const readSelectLabel = (selId) => document.getElementById(selId)?.value?.trim() || '';

        const contactMethods = getSelectedCheckboxValues('Preferred Contact Method');
        const primaryPayPref = readSelectLabel('primaryPaymentMethod');
        const altPayPref = readSelectLabel('alternativePaymentMethod');
        const thirdPayPref = readSelectLabel('thirdChoicePaymentMethod');
        const paymentPrefs = [primaryPayPref, altPayPref, thirdPayPref].filter(Boolean);

        const email = document.getElementById('email')?.value?.trim() || '';
        const propertyAddressInput = document.getElementById('propertyAddress')?.value?.trim() || '';

        let savedPortalUrl = '';
        try { savedPortalUrl = sessionStorage.getItem('lastSuccessPortalUrl') || ''; } catch (_) {}
        const candidateUrl = (portalLoginUrl && !/tenant\/login\.html|\/auth\/v1\/verify/i.test(portalLoginUrl))
            ? portalLoginUrl
            : (savedPortalUrl && !/tenant\/login\.html|\/auth\/v1\/verify/i.test(savedPortalUrl) ? savedPortalUrl : '');
        const trackUrl = candidateUrl
            || ('/tenant/portal.html?app_id=' + encodeURIComponent(appId) + (email ? '&email=' + encodeURIComponent(email) : ''));

        const feeSummary = this._calculateHouseholdFee ? this._calculateHouseholdFee() : { totalFee: 50 };
        const coListSuccess = this._collectCoApplicants ? this._collectCoApplicants() : [];
        const invitedMembers = coListSuccess.filter(c => this._normalizeSubmissionMethod(c.submission_method) === 'invited');

        const ctx = this.state.propertyContext;
        const resolvedPropertyAddress = propertyAddressInput
            || (ctx && (ctx.name || [ctx.city, ctx.state].filter(Boolean).join(', ')))
            || '';

        const docSummary = extra && extra.docUploadSummary ? {
            uploadedCount: Number(extra.docUploadSummary.uploadedCount) || 0,
            total: Number(extra.docUploadSummary.total) || 0
        } : null;

        const shareToken = (ctx && ctx.shareToken)
            || (function(){ try { return (sessionStorage.getItem('cp_active_share_token') || sessionStorage.getItem('cp_last_share_token') || ''); } catch(_){ return ''; } })();
        const fallbackSourceUrl = (ctx && ctx.id)
            ? ('/property.html?id=' + encodeURIComponent(ctx.id) + (shareToken ? '#share=' + encodeURIComponent(shareToken) : ''))
            : '';
        let resolvedSourceUrl = this.state.sourceUrl || fallbackSourceUrl;
        if (resolvedSourceUrl && shareToken && !resolvedSourceUrl.includes('#share=') && resolvedSourceUrl.includes('property')) {
            resolvedSourceUrl += '#share=' + encodeURIComponent(shareToken);
        }

        const primaryFirst = document.getElementById('firstName')?.value?.trim() || '';
        const primaryLast = document.getElementById('lastName')?.value?.trim() || '';
        const primaryName = [primaryFirst, primaryLast].filter(Boolean).join(' ').trim();
        const paymentMode = document.getElementById('householdPaymentMode')?.value?.trim() || 'centralized';
        const feePayerName = document.getElementById('feePayerName')?.value?.trim() || '';
        const feePayerRole = document.getElementById('feePayerRole')?.value?.trim() || '';
        const householdMembers = coListSuccess.map(c => ({
            name: [c.first_name, c.last_name].filter(Boolean).join(' ').trim() || c.email || 'Member',
            role: c.role || 'Co-Applicant',
            submission_method: this._normalizeSubmissionMethod(c.submission_method),
        }));

        const creditApplied = Boolean(feeSummary.creditApplied);
        const availRem = this.state.availableCredit ? Number(this.state.availableCredit.remaining_credits) : NaN;
        const remainingCreditsAfter = (creditApplied && Number.isFinite(availRem)) ? Math.max(0, availRem - 1) : null;
        const summary = {
            appId,
            primaryName,
            householdCount: 1 + coListSuccess.length,
            householdMembers,
            paymentMode,
            feePayerName,
            feePayerRole,
            trackUrl,
            propertyId: (ctx && ctx.id) || '',
            propertyAddress: resolvedPropertyAddress,
            sourceUrl: resolvedSourceUrl,
            shareToken,
            totalFeeDue: Number(feeSummary.totalFee) || 0,
            primaryAmountDue: Number(feeSummary.initialAmountDue ?? feeSummary.totalFee) || 0,
            perPersonFee: Number(feeSummary.perPersonFee) || 50,
            creditApplied,
            remainingCreditsAfter,
            paymentPrefs,
            contactMethods,
            email,
            lang,
            docSummary,
            invitedCount: invitedMembers.length,
            pendingInvites: Array.isArray(extra && extra.pendingInvites) ? extra.pendingInvites : []
        };

        try {
            sessionStorage.setItem('lastSuccessAppId', appId);
            sessionStorage.setItem('pendingPortalAppId', appId);
            sessionStorage.setItem('lastSuccessSummary', JSON.stringify(summary));
            localStorage.removeItem('cpLastSubmittedApplication');
        } catch (_) {}

        if (this._redirectInterval) {
            clearInterval(this._redirectInterval);
            this._redirectInterval = null;
        }

        const startOverBtn = document.getElementById('startOverBtn');
        if (startOverBtn) startOverBtn.classList.remove('visible');

        const qs = new URLSearchParams();
        qs.set('app_id', appId);
        if (email) qs.set('email', email);
        qs.set('fee', String(Number(feeSummary.totalFee) || 0));
        if (creditApplied) {
            qs.set('credit', '1');
            if (remainingCreditsAfter !== null) qs.set('rem', String(remainingCreditsAfter));
        }
        if (lang === 'es') qs.set('lang', 'es');
        const hashPart = shareToken ? '#share=' + encodeURIComponent(shareToken) : '';
        window.location.replace('/apply/success.html?' + qs.toString() + hashPart);
    }

    getTranslations() {
        if (!this.translations) return {};
        return this.translations[this.state.language] || this.translations['en'];
    }

    clearSavedProgress() {
        try { localStorage.removeItem(this.config.LOCAL_STORAGE_KEY); } catch (e) {}
        if (this._autoSaveTimer) {
            clearInterval(this._autoSaveTimer);
            this._autoSaveTimer = null;
        }
    }

    // ================================================================
    // MULTI-APPLICANT REPEATER & APPLICATION CREDIT METHODS
    // ================================================================
    setupCoApplicantsRepeater() {
        const quickBtns = document.querySelectorAll('[data-quick-role]');
        quickBtns.forEach((btn) => {
            if (btn.dataset.boundQuickAdd) return;
            btn.dataset.boundQuickAdd = '1';
            btn.addEventListener('click', () => {
                const role = btn.dataset.quickRole || 'Co-Applicant';
                const hasCo = document.getElementById('hasCoApplicant');
                const coSec = document.getElementById('coApplicantSection');
                if (hasCo && !hasCo.checked) hasCo.checked = true;
                if (coSec) coSec.style.display = 'block';
                if (typeof this._syncSoloAddCards === 'function') this._syncSoloAddCards(true);
                const newCard = this._addCoApplicantCard({ role });
                this._syncCoApplicantsJson();
                this._updateTotalFeeDisplay();
                this._updateOccupantsCountSync();
                this.updateFieldsRemainingHint(4);
                this.saveProgress();
                if (newCard) this._focusAndScrollCoCard(newCard);
                if (window.CPTracker) {
                    const cnt = document.querySelectorAll('.co-applicant-card').length;
                    window.CPTracker.setCounts({ co_applicant_count: cnt });
                    window.CPTracker.track('co_applicant_added', { step: this.getCurrentSection(), meta: { total: cnt, role } });
                }
            });
        });
        this._refreshStep4StaticLanguage();
    }

    _focusAndScrollCoCard(card) {
        if (!card) return;
        card.classList.remove('is-collapsed');
        const colBtn = card.querySelector('.co-collapse-btn');
        if (colBtn) colBtn.setAttribute('aria-expanded', 'true');
        requestAnimationFrame(() => {
            card.scrollIntoView({ behavior: 'smooth', block: 'nearest' });
            const focusTarget = card.querySelector('.co-first-name') || card.querySelector('.co-role-select');
            if (focusTarget) {
                try { focusTarget.focus({ preventScroll: true }); } catch (_) { focusTarget.focus(); }
            }
        });
    }

    _refreshStep4StaticLanguage() {
        const es = (this.state.language || 'en') === 'es';
        const setTxt = (id, txt) => { const el = document.getElementById(id); if (el) el.textContent = txt; };
        setTxt('soloApplyTitle', es ? 'Solicitando Solo' : 'Applying Alone');
        setTxt('soloApplyDesc', es ? 'Solo yo en el contrato. Avanza al siguiente paso.' : 'Just me on this lease. Skip to the next step.');
        setTxt('addMembersTitle', es ? 'Agregar Co-Solicitante / Respaldo' : 'Adding Co-Applicant / Supporter');
        setTxt('addMembersDesc', es ? 'Incluye adultos que vivirán allí, garantes o co-firmantes.' : 'Include adult roommates, spouses, guarantors, or co-signers.');
        setTxt('coQuickAddLabel', es ? 'Agregar otro:' : 'Add another:');
        setTxt('quickAddCoAppLabel', es ? '+ Co-Solicitante' : '+ Co-Applicant');
        setTxt('quickAddGuarantorLabel', es ? '+ Garante' : '+ Guarantor');
        setTxt('quickAddCoSignerLabel', es ? '+ Co-Firmante' : '+ Co-Signer');
        const syncTitleSpan = document.querySelector('#preSubmitSyncTitle span');
        if (syncTitleSpan) syncTitleSpan.textContent = es ? 'Opcional: Invitar Antes de Enviar (En Vivo)' : 'Optional: Invite Before Submitting (Live Sync)';
        setTxt('preSubmitSyncBtn', es ? 'Obtener Enlace / QR Ahora' : 'Get Private Link / QR Now');
        setTxt('preSubmitRefreshBtn', es ? 'Actualizar Estado' : 'Refresh Status');
        setTxt('preSubmitSyncDesc', es
            ? 'Comparte por Texto, WhatsApp, código QR o entrega este dispositivo ahora — o simplemente envía y comparte después.'
            : 'Share via Text, WhatsApp, QR code, or hand off this device now — or just submit and share right after.');
        if (typeof this._syncPreSubmitBoxVisibility === 'function') this._syncPreSubmitBoxVisibility();
    }

    _updateCoCardSummary(card) {
        if (!card) return;
        const summaryEl = card.querySelector('.co-card-summary-line');
        if (!summaryEl) return;
        const lang = this.state.language || 'en';
        const first = card.querySelector('.co-first-name')?.value?.trim() || '';
        const last = card.querySelector('.co-last-name')?.value?.trim() || '';
        const fullName = [first, last].filter(Boolean).join(' ') || (lang === 'es' ? 'Sin nombre aún' : 'Unnamed');
        const roleVal = card.querySelector('.co-role-select')?.value || 'Co-Applicant';
        const roleLabel = this._getShortRoleLabel(this._normalizeApplicantType(roleVal, false), lang);
        const method = this._normalizeSubmissionMethod(card.querySelector('.co-method-radio:checked')?.value);
        const methodShort = method === 'invited'
            ? (lang === 'es' ? 'Enlace privado' : 'Private link')
            : (lang === 'es' ? 'Ingreso principal' : 'Primary entry');

        // Count missing required fields inside this card regardless of collapsed state
        let missing = 0;
        if (!first) missing++;
        if (!last) missing++;
        if (!card.querySelector('.co-email-input')?.value?.trim()) missing++;
        if (!card.querySelector('.co-phone-input')?.value?.trim()) missing++;
        if (method !== 'invited') {
            if (!card.querySelector('.co-dob-input')?.value?.trim()) missing++;
            const ssnMode = card.querySelector('.co-ssn-mode-select')?.value || 'last4';
            if (ssnMode === 'alternative_id') {
                if (!card.querySelector('.co-gov-id-type')?.value?.trim()) missing++;
                if (!card.querySelector('.co-gov-id-number')?.value?.trim()) missing++;
            } else {
                const ssnDigits = String(card.querySelector('.co-ssn-input')?.value || '').replace(/\D/g, '');
                if (ssnDigits.length !== 4) missing++;
            }
        }
        if (!card.querySelector('.co-consent-input')?.checked) missing++;

        const statusText = missing === 0
            ? (lang === 'es' ? 'Listo ✓' : 'Ready ✓')
            : (lang === 'es' ? `Falta${missing === 1 ? '' : 'n'} ${missing}` : `${missing} left`);
        summaryEl.replaceChildren();
        const info = document.createElement('span');
        info.textContent = `${fullName} · ${roleLabel} · ${methodShort} · `;
        const status = document.createElement('span');
        status.className = 'co-summary-status' + (missing === 0 ? ' is-ready' : '');
        status.textContent = statusText;
        summaryEl.appendChild(info);
        summaryEl.appendChild(status);
    }

    _checkCoDuplicateEmail(emailEl) {
        if (!emailEl) return;
        const val = emailEl.value.trim().toLowerCase();
        if (!val) return;
        const primaryEmail = (document.getElementById('email')?.value || '').trim().toLowerCase();
        const allOthers = Array.from(document.querySelectorAll('.co-email-input'))
            .filter(el => el !== emailEl)
            .map(el => el.value.trim().toLowerCase())
            .filter(Boolean);
        const isDup = (primaryEmail && val === primaryEmail) || allOthers.includes(val);
        if (isDup) {
            const msg = this.state.language === 'es'
                ? 'Este correo ya está en uso. Cada solicitante necesita un correo único.'
                : 'This email is already in use. Each applicant needs a unique email.';
            this.showError(emailEl, msg);
            emailEl.classList.add('is-invalid');
            emailEl.classList.remove('is-valid');
        }
    }

    _showCoUndoToast(snapshot) {
        const existing = document.getElementById('coUndoToast');
        if (existing) existing.remove();
        clearTimeout(this._coUndoTimer);
        const es = (this.state.language || 'en') === 'es';
        const name = [snapshot.first_name, snapshot.last_name].filter(Boolean).join(' ')
            || (es ? 'Miembro del hogar' : 'Household member');
        const toast = document.createElement('div');
        toast.id = 'coUndoToast';
        toast.className = 'co-undo-toast';
        toast.setAttribute('role', 'status');
        toast.setAttribute('aria-live', 'polite');

        const msg = document.createElement('span');
        msg.textContent = es ? `Se eliminó "${name}".` : `Removed "${name}".`;

        const btn = document.createElement('button');
        btn.type = 'button';
        btn.className = 'co-undo-toast-btn';
        const ico = document.createElement('i');
        ico.className = 'fas fa-undo';
        ico.setAttribute('aria-hidden', 'true');
        btn.appendChild(ico);
        btn.appendChild(document.createTextNode(es ? ' Deshacer' : ' Undo'));

        btn.addEventListener('click', () => {
            clearTimeout(this._coUndoTimer);
            toast.remove();
            const hasCo = document.getElementById('hasCoApplicant');
            const coSec = document.getElementById('coApplicantSection');
            if (hasCo) hasCo.checked = true;
            if (coSec) coSec.style.display = 'block';
            if (typeof this._syncSoloAddCards === 'function') this._syncSoloAddCards(true);
            const restored = this._addCoApplicantCard(snapshot);
            this._syncCoApplicantsJson();
            this._updateTotalFeeDisplay();
            this._updateOccupantsCountSync();
            this.updateFieldsRemainingHint(4);
            this.saveProgress();
            if (restored) this._focusAndScrollCoCard(restored);
        });

        toast.appendChild(msg);
        toast.appendChild(btn);
        document.body.appendChild(toast);
        this._coUndoTimer = setTimeout(() => {
            if (toast.parentNode) toast.remove();
        }, 6000);
    }

    _getRoleHelperText(applicantType, lang) {
        const l = lang || this.state.language || 'en';
        if (l === 'es') {
            if (applicantType === 'guarantor') {
                return 'Garante (No Ocupante): Respalda financieramente el arrendamiento sin vivir en la propiedad. Se recopilan datos financieros y de vivienda actual, omitiendo historial de desalojo o preguntas de ocupante.';
            }
            if (applicantType === 'co_signer') {
                return 'Co-Firmante (Apoyo Financiero): Respalda financieramente la solicitud con clasificación separada de los ocupantes adultos. Se evalúa solvencia financiera e historial sin inflar el conteo de ocupantes.';
            }
            return 'Co-Solicitante (Adulto Ocupante): Residirá en la vivienda y su ingreso cuenta en el ingreso del hogar.';
        }
        if (applicantType === 'guarantor') {
            return 'Guarantor (Non-Occupying Financial Support): Guarantees rent obligations without living at the unit. Does not count toward household occupancy or household income; collects housing status & financial ability (no tenant-occupancy questions).';
        }
        if (applicantType === 'co_signer') {
            return 'Co-Signer (Financial Support): Provides separate financial backing for the application without inflating household occupant count or occupant income. Classified distinctly from occupying co-applicants and guarantors.';
        }
        return 'Co-Applicant (Occupying Adult): Adult (18+) who will reside at the property. Counts toward household occupancy & combined household income.';
    }

    _syncCardFieldVisibility(card) {
        if (!card) return;
        const lang = this.state.language || 'en';
        const roleVal = card.querySelector('.co-role-select')?.value || 'Co-Applicant';
        const applicantType = this._normalizeApplicantType(roleVal, false);
        const methodRadio = card.querySelector('.co-method-radio:checked');
        const method = this._normalizeSubmissionMethod(methodRadio ? methodRadio.value : 'primary_completed');

        // Update method card active styling
        card.querySelectorAll('.method-option-card').forEach(lbl => {
            const inp = lbl.querySelector('.co-method-radio');
            lbl.classList.toggle('active', Boolean(inp && inp.checked));
        });

        // Update card badges & role helper
        const roleBadge = card.querySelector('.co-card-badge');
        if (roleBadge) {
            roleBadge.textContent = this._getShortRoleLabel(applicantType, lang);
            roleBadge.classList.remove('co-card-badge--guarantor', 'co-card-badge--cosigner');
            if (applicantType === 'guarantor') roleBadge.classList.add('co-card-badge--guarantor');
            if (applicantType === 'co_signer') roleBadge.classList.add('co-card-badge--cosigner');
        }
        const methodBadge = card.querySelector('.co-badge-method');
        if (methodBadge) {
            methodBadge.classList.toggle('co-badge-method--invited', method === 'invited');
            methodBadge.textContent = method === 'invited'
                ? (lang === 'es' ? 'Enlace por Texto' : 'Private Link (Text)')
                : (lang === 'es' ? 'Tú ingresas y firmas' : 'You enter & sign');
        }
        const t = this.getTranslations();
        const emailLbl = card.querySelector('.co-lbl-email');
        if (emailLbl) {
            emailLbl.textContent = method === 'invited'
                ? (lang === 'es' ? 'Correo Electrónico (para el expediente)' : 'Email Address (for application record)')
                : (t.coEmailLabel || 'Email Address');
        }
        const consentTextEl = card.querySelector('.co-consent-text');
        if (consentTextEl) {
            consentTextEl.textContent = method === 'invited'
                ? (t.coConsentLabelMethodB || 'I confirm this person has agreed to be added to this rental application. After submitting, I will text them their private link so they can finish their details and sign their own screening consent.')
                : (t.coConsentLabelMethodA || 'I certify that I have this person’s explicit permission and legal authority to submit their personal, SSN, and financial details, and I directly authorize Choice Properties and its consumer reporting agencies to conduct credit, background, eviction, and income screening checks on their behalf (no private link or action from them is required).');
        }
        const helperEl = card.querySelector('.co-role-helper');
        if (helperEl) helperEl.textContent = this._getRoleHelperText(applicantType, lang);

        const sameAddrLabelSpan = card.querySelector('.co-same-address-text');
        if (sameAddrLabelSpan) {
            const pHousing = document.getElementById('housingStatus')?.value || 'Rent';
            const sameRent = !pHousing || pHousing === 'Rent';
            sameAddrLabelSpan.textContent = lang === 'es'
                ? (sameRent
                    ? 'Misma dirección actual y arrendador que el Solicitante Principal (Paso 2)'
                    : 'Misma dirección y situación de vivienda actual que el Solicitante Principal (Paso 2)')
                : (sameRent
                    ? 'Same current address & landlord as Primary Applicant (filled in Step 2)'
                    : 'Same current address & housing arrangement as Primary Applicant (filled in Step 2)');
        }

        const methodAOnly = card.querySelector('.co-method-a-only');
        const methodBNotice = card.querySelector('.co-method-b-notice');
        const dobInput = card.querySelector('.co-dob-input');
        const ssnModeSelect = card.querySelector('.co-ssn-mode-select');
        const ssnGroup = card.querySelector('.co-ssn-group');
        const ssnInput = card.querySelector('.co-ssn-input');
        const ssnLabel = card.querySelector('.co-lbl-ssn');
        const govIdType = card.querySelector('.co-gov-id-type');
        const govIdNum = card.querySelector('.co-gov-id-number');
        const occResWrap = card.querySelector('.co-occupant-residency-wrap');
        const suppHousingWrap = card.querySelector('.co-supporter-housing-wrap');
        const disclosuresWrap = card.querySelector('.co-occupant-disclosures-wrap');
        const sameAddrCb = card.querySelector('.co-same-address');
        const occResFields = card.querySelector('.co-residency-fields');

        if (method === 'invited') {
            if (methodAOnly) methodAOnly.style.display = 'none';
            if (methodBNotice) methodBNotice.style.display = 'flex';
            if (dobInput) { dobInput.removeAttribute('required'); this.clearError(dobInput); }
            if (ssnInput) { ssnInput.removeAttribute('required'); this.clearError(ssnInput); }
            if (govIdType) { govIdType.removeAttribute('required'); this.clearError(govIdType); }
            if (govIdNum) { govIdNum.removeAttribute('required'); this.clearError(govIdNum); }
        } else {
            if (methodAOnly) methodAOnly.style.display = '';
            if (methodBNotice) methodBNotice.style.display = 'none';
            if (dobInput) dobInput.setAttribute('required', 'required');

            const ssnMode = ssnModeSelect ? ssnModeSelect.value : 'last4';
            if (ssnMode === 'alternative_id') {
                if (ssnGroup) ssnGroup.style.display = 'none';
                if (ssnInput) {
                    ssnInput.removeAttribute('required');
                    ssnInput.value = '';
                    this.clearError(ssnInput);
                }
                if (govIdType) govIdType.setAttribute('required', 'required');
                if (govIdNum) govIdNum.setAttribute('required', 'required');
            } else {
                if (ssnGroup) ssnGroup.style.display = '';
                if (ssnInput) {
                    ssnInput.setAttribute('required', 'required');
                    ssnInput.maxLength = 4;
                    ssnInput.placeholder = '1234';
                    const digits = String(ssnInput.value || '').replace(/\D/g, '');
                    if (digits.length > 4) ssnInput.value = digits.slice(-4);
                    if (ssnLabel) ssnLabel.textContent = (this.getTranslations().coSsnLabel || (lang === 'es' ? 'SSN (Últimos 4 Dígitos)' : 'SSN (Last 4 Digits)'));
                }
                if (govIdType) { govIdType.removeAttribute('required'); this.clearError(govIdType); }
                if (govIdNum) { govIdNum.removeAttribute('required'); this.clearError(govIdNum); }
            }

            const isOccupant = applicantType === 'co_applicant';
            if (occResWrap) occResWrap.style.display = isOccupant ? '' : 'none';
            if (suppHousingWrap) suppHousingWrap.style.display = isOccupant ? 'none' : '';
            if (disclosuresWrap) disclosuresWrap.style.display = isOccupant ? '' : 'none';
            if (occResFields && sameAddrCb) {
                occResFields.style.display = sameAddrCb.checked ? 'none' : '';
            }
            this._syncCoHousingUi(card);
            this._syncCoEmploymentUi(card);
        }
        if (typeof this._updateCoCardSummary === 'function') this._updateCoCardSummary(card);
    }

    _syncCoHousingUi(card) {
        if (!card) return;
        const lang = this.state.language || 'en';
        const roleVal = card.querySelector('.co-role-select')?.value || 'Co-Applicant';
        const isOccupant = this._normalizeApplicantType(roleVal, false) === 'co_applicant';

        if (isOccupant) {
            const sameAddr = !!card.querySelector('.co-same-address')?.checked;
            const status = sameAddr ? '' : String(card.querySelector('.co-occ-housing-status')?.value || 'Rent').trim();
            const llRow = card.querySelector('.co-occ-landlord-row');
            const llNameLbl = card.querySelector('.co-occ-lbl-landlord-name');
            const llPhoneLbl = card.querySelector('.co-occ-lbl-landlord-phone');
            const llNameInput = card.querySelector('.co-landlord-name');
            const llPhoneInput = card.querySelector('.co-landlord-phone');

            if (sameAddr || status === 'Own' || status === 'First-Time Renter') {
                if (llRow) llRow.style.display = 'none';
                if (!sameAddr && (status === 'Own' || status === 'First-Time Renter')) {
                    if (llNameInput) llNameInput.value = '';
                    if (llPhoneInput) llPhoneInput.value = '';
                }
            } else if (status === 'Mortgage') {
                if (llRow) llRow.style.display = '';
                if (llNameLbl) llNameLbl.textContent = lang === 'es' ? 'Banco / Administrador de Hipoteca (Opcional)' : 'Mortgage Lender / Servicer (Optional)';
                if (llPhoneLbl) llPhoneLbl.textContent = lang === 'es' ? 'Teléfono del Banco / Entidad (Opcional)' : 'Lender / Servicer Phone (Optional)';
                if (llNameInput) llNameInput.placeholder = lang === 'es' ? 'Opcional' : 'Optional';
            } else if (status === 'Living with Family' || status === 'Family') {
                if (llRow) llRow.style.display = '';
                if (llNameLbl) llNameLbl.textContent = lang === 'es' ? 'Nombre del Anfitrión / Familiar (Opcional)' : 'Host / Family Member Name (Optional)';
                if (llPhoneLbl) llPhoneLbl.textContent = lang === 'es' ? 'Teléfono del Anfitrión (Opcional)' : 'Host / Family Phone (Optional)';
                if (llNameInput) llNameInput.placeholder = lang === 'es' ? 'Persona con quien reside (opcional)' : 'Person they live with (optional)';
            } else if (status === 'Other') {
                if (llRow) llRow.style.display = '';
                if (llNameLbl) llNameLbl.textContent = lang === 'es' ? 'Contacto de Propiedad (Opcional)' : 'Property Contact (Optional)';
                if (llPhoneLbl) llPhoneLbl.textContent = lang === 'es' ? 'Teléfono de Contacto (Opcional)' : 'Contact Phone (Optional)';
                if (llNameInput) llNameInput.placeholder = '';
            } else {
                if (llRow) llRow.style.display = '';
                if (llNameLbl) llNameLbl.textContent = lang === 'es' ? 'Arrendador / Administrador Actual' : 'Current Landlord / Manager';
                if (llPhoneLbl) llPhoneLbl.textContent = lang === 'es' ? 'Teléfono del Arrendador' : 'Landlord Phone';
                if (llNameInput) llNameInput.placeholder = '';
            }
        } else {
            const supStatus = String(card.querySelector('.co-housing-status')?.value || '').trim();
            const notesInput = card.querySelector('.co-financial-notes');
            const notesLbl = card.querySelector('.co-lbl-financial-notes');
            if (notesLbl) {
                notesLbl.textContent = lang === 'es' ? 'Notas de Respaldo Financiero (Opcional)' : 'Financial Support Notes (Optional)';
            }
            if (notesInput) {
                if (supStatus === 'Own') {
                    notesInput.placeholder = lang === 'es'
                        ? 'ej., Propiedad pagada, ahorros líquidos, alcance del respaldo'
                        : 'e.g., Paid-off home equity, liquid reserves, rental backing scope';
                } else if (supStatus === 'Mortgage') {
                    notesInput.placeholder = lang === 'es'
                        ? 'ej., Pago hipotecario actual, reservas líquidas, relación'
                        : 'e.g., Current mortgage payment, liquid reserves, relationship';
                } else if (supStatus === 'Rent') {
                    notesInput.placeholder = lang === 'es'
                        ? 'ej., Renta mensual actual, ahorros disponibles, relación'
                        : 'e.g., Current monthly rent, savings available, relationship';
                } else if (supStatus === 'Living with Family' || supStatus === 'Family' || supStatus === 'First-Time Renter' || supStatus === 'Other') {
                    notesInput.placeholder = lang === 'es'
                        ? 'ej., Arreglo de vivienda, reservas líquidas, respaldo mensual'
                        : 'e.g., Living arrangement, liquid reserves, monthly support scope';
                } else {
                    notesInput.placeholder = lang === 'es'
                        ? 'ej., Ahorros, cobertura de renta mensual, relación'
                        : 'e.g., Liquid reserves, rental backing scope, relationship';
                }
            }
        }
    }

    _syncCoEmploymentUi(card) {
        if (!card) return;
        const lang = this.state.language || 'en';
        const status = String(card.querySelector('.co-employment-status')?.value || 'Full-time').trim();

        const empCol = card.querySelector('.co-employer-col');
        const jobCol = card.querySelector('.co-job-title-col');
        const durCol = card.querySelector('.co-emp-dur-col');
        const empRow2 = card.querySelector('.co-emp-row-2');

        const empInput = card.querySelector('.co-employer');
        const jobInput = card.querySelector('.co-job-title');
        const durInput = card.querySelector('.co-employment-duration');
        const incInput = card.querySelector('.co-monthly-income');

        const empLbl = card.querySelector('.co-lbl-employer');
        const jobLbl = card.querySelector('.co-lbl-job-title');
        const durLbl = card.querySelector('.co-lbl-emp-dur');
        const incLbl = card.querySelector('.co-lbl-monthly-income');
        const otherLbl = card.querySelector('.co-lbl-other-income');

        if (otherLbl) {
            otherLbl.textContent = lang === 'es' ? 'Ingreso Suplementario Mensual ($)' : 'Supplemental Monthly Income ($)';
        }

        if (status === 'Unemployed') {
            if (empCol) empCol.style.display = 'none';
            if (jobCol) jobCol.style.display = 'none';
            if (durCol) durCol.style.display = 'none';
            if (empRow2) empRow2.style.display = 'none';
            if (empInput) empInput.value = '';
            if (jobInput) jobInput.value = '';
            if (durInput) durInput.value = '';
            if (incLbl) {
                incLbl.textContent = lang === 'es'
                    ? 'Asistencia / Desempleo / Ahorros ($0 si ninguno)'
                    : 'Monthly Assistance / Savings Draw ($0 if none)';
            }
            if (incInput) incInput.placeholder = '0';
        } else if (status === 'Retired') {
            if (empCol) empCol.style.display = '';
            if (jobCol) jobCol.style.display = '';
            if (durCol) durCol.style.display = '';
            if (empRow2) empRow2.style.display = '';
            if (empLbl) empLbl.textContent = lang === 'es' ? 'Fuente de Jubilación / Pensión (Opcional)' : 'Retirement / Pension Source (Optional)';
            if (jobLbl) jobLbl.textContent = lang === 'es' ? 'Cargo Anterior (Opcional)' : 'Former Role / Title (Optional)';
            if (durLbl) durLbl.textContent = lang === 'es' ? 'Años Retirado (Opcional)' : 'Years Retired (Optional)';
            if (incLbl) incLbl.textContent = lang === 'es' ? 'Ingreso Mensual de Pensión / Beneficios ($)' : 'Monthly Pension / Benefit Income ($)';
            if (incInput) incInput.placeholder = lang === 'es' ? 'ej., 2800' : 'e.g., 2800';
        } else if (status === 'Student') {
            if (empCol) empCol.style.display = '';
            if (jobCol) jobCol.style.display = '';
            if (durCol) durCol.style.display = '';
            if (empRow2) empRow2.style.display = '';
            if (empLbl) empLbl.textContent = lang === 'es' ? 'Escuela / Institución (Opcional)' : 'School / Institution (Optional)';
            if (jobLbl) jobLbl.textContent = lang === 'es' ? 'Programa / Estudio (Opcional)' : 'Program / Study Field (Optional)';
            if (durLbl) durLbl.textContent = lang === 'es' ? 'Años en Institución (Opcional)' : 'Years at Institution (Optional)';
            if (incLbl) incLbl.textContent = lang === 'es' ? 'Ingreso / Ayuda / Apoyo Mensual ($0 si ninguno)' : 'Monthly Income / Aid / Support ($0 if none)';
            if (incInput) incInput.placeholder = lang === 'es' ? 'ej., 1200 o 0' : 'e.g., 1200 or 0';
        } else if (status === 'Self-employed') {
            if (empCol) empCol.style.display = '';
            if (jobCol) jobCol.style.display = '';
            if (durCol) durCol.style.display = '';
            if (empRow2) empRow2.style.display = '';
            if (empLbl) empLbl.textContent = lang === 'es' ? 'Nombre del Negocio' : 'Business / Trade Name';
            if (jobLbl) jobLbl.textContent = lang === 'es' ? 'Rol / Ocupación' : 'Role / Occupation';
            if (durLbl) durLbl.textContent = lang === 'es' ? 'Tiempo en el Negocio' : 'Time in Business';
            if (incLbl) incLbl.textContent = lang === 'es' ? 'Ingreso Bruto Mensual del Negocio ($)' : 'Gross Monthly Business Income ($)';
            if (incInput) incInput.placeholder = lang === 'es' ? 'ej., 4500' : 'e.g., 4500';
        } else {
            if (empCol) empCol.style.display = '';
            if (jobCol) jobCol.style.display = '';
            if (durCol) durCol.style.display = '';
            if (empRow2) empRow2.style.display = '';
            if (empLbl) empLbl.textContent = lang === 'es' ? 'Empleador / Negocio' : 'Employer / Business';
            if (jobLbl) jobLbl.textContent = lang === 'es' ? 'Puesto / Cargo' : 'Position / Job Title';
            if (durLbl) durLbl.textContent = lang === 'es' ? 'Tiempo en el empleo' : 'Duration of Employment';
            if (incLbl) incLbl.textContent = lang === 'es' ? 'Ingreso Mensual Bruto ($)' : 'Gross Monthly Income ($)';
            if (incInput) incInput.placeholder = lang === 'es' ? 'ej., 4000' : 'e.g., 4000';
        }
    }

    _refreshCoApplicantCardLanguage(card) {
        if (!card) return;
        const lang = this.state.language || 'en';
        const t = this.getTranslations();
        const roleSelect = card.querySelector('.co-role-select');
        if (roleSelect && roleSelect.options.length >= 3) {
            roleSelect.options[0].textContent = t.roleCoApplicant || 'Co-Applicant (Occupying Adult)';
            roleSelect.options[1].textContent = t.roleGuarantor || 'Guarantor (Non-Occupying Financial Support)';
            roleSelect.options[2].textContent = t.roleCoSigner || 'Co-Signer (Financial Support)';
        }
        const setTxt = (sel, txt) => { const el = card.querySelector(sel); if (el && txt) el.textContent = txt; };
        setTxt('.co-lbl-role', t.coRoleLabel);
        setTxt('.co-lbl-method', t.coMethodLabel);
        setTxt('.co-method-a-title', t.methodATitle);
        setTxt('.co-method-a-desc', t.methodADesc);
        setTxt('.co-method-b-title', t.methodBTitle);
        setTxt('.co-method-b-desc', t.methodBDesc);
        setTxt('.co-lbl-first', t.coFirstNameLabel);
        setTxt('.co-lbl-last', t.coLastNameLabel);
        setTxt('.co-lbl-email', t.coEmailLabel);
        setTxt('.co-lbl-phone', t.coPhoneLabel);
        setTxt('.co-lbl-dob', t.coDobLabel);
        setTxt('.co-lbl-ssn', t.coSsnLabel);
        setTxt('.co-residency-heading', lang === 'es' ? 'Historial Residencial y Arrendador' : 'Residential & Landlord History');
        setTxt('.co-supporter-heading', lang === 'es' ? 'Residencia y Capacidad Financiera del Respaldo' : 'Supporter Residential & Financial Standing');
        setTxt('.co-emp-heading', lang === 'es' ? 'Empleo e Ingresos' : 'Employment & Income');
        setTxt('.co-disclosures-heading', lang === 'es' ? 'Divulgaciones de Ocupante' : 'Occupant Disclosures');
        setTxt('.co-lbl-occ-address', lang === 'es' ? 'Dirección Actual' : 'Current Address');
        setTxt('.co-lbl-occ-duration', lang === 'es' ? 'Tiempo en Dirección Actual' : 'Time at Current Address');
        setTxt('.co-lbl-occ-housing-status', lang === 'es' ? 'Situación de Vivienda' : 'Housing Status');
        setTxt('.co-lbl-supporter-address', lang === 'es' ? 'Dirección Residencial Actual' : 'Current Residential Address');
        setTxt('.co-lbl-housing-status', lang === 'es' ? 'Situación de Vivienda' : 'Housing Status');
        setTxt('.co-lbl-emp-status', lang === 'es' ? 'Estado de Empleo' : 'Employment Status');
        const syncHousingOpt = (sel) => {
            if (!sel || sel.options.length < 5) return;
            const opts = Array.from(sel.options);
            opts.forEach(o => {
                if (o.value === '') o.textContent = lang === 'es' ? 'Seleccionar...' : 'Select housing status...';
                else if (o.value === 'Rent') o.textContent = t.housingRent || 'Rent';
                else if (o.value === 'Own') o.textContent = t.housingOwn || 'Own (No Mortgage)';
                else if (o.value === 'Mortgage') o.textContent = t.housingMortgage || 'Own (With Mortgage)';
                else if (o.value === 'Living with Family' || o.value === 'Family') o.textContent = t.housingFamily || 'Living with Family / Friends';
                else if (o.value === 'First-Time Renter') o.textContent = t.housingFirstTime || 'First-Time Renter (No Prior Rental History)';
                else if (o.value === 'Other') o.textContent = t.housingOther || 'Other';
            });
        };
        syncHousingOpt(card.querySelector('.co-occ-housing-status'));
        syncHousingOpt(card.querySelector('.co-housing-status'));

        const method = this._normalizeSubmissionMethod(card.querySelector('.co-method-radio:checked')?.value);
        setTxt('.co-consent-text', method === 'invited' ? (t.coConsentLabelMethodB || t.coConsentLabel) : (t.coConsentLabelMethodA || t.coConsentLabel));
        const ssnModeSel = card.querySelector('.co-ssn-mode-select');
        if (ssnModeSel && ssnModeSel.options.length >= 2) {
            ssnModeSel.options[0].textContent = lang === 'es' ? 'Últimos 4 dígitos del SSN (Estándar)' : 'Last 4 Digits of SSN (Standard)';
            ssnModeSel.options[1].textContent = lang === 'es' ? 'Sin SSN — Usar ID oficial / Pasaporte / ITIN' : 'No SSN — Use Gov ID / Passport / ITIN';
        }
        const methodBText = card.querySelector('.co-method-b-text');
        if (methodBText) {
            methodBText.textContent = lang === 'es'
                ? 'Envía esta solicitud primero y luego toca un botón para enviarle el enlace privado por texto desde tu teléfono. Ellos completan sus datos sensibles, suben su ID y firman en privado.'
                : 'Submit your application first, then tap once to text them their private link from your phone. They enter their own private details, upload ID, and sign on their phone.';
        }
        const recPill = card.querySelector('.method-recommended-pill');
        if (recPill) recPill.remove();
        const cmpNote = card.querySelector('.co-method-compare-text');
        if (cmpNote) cmpNote.textContent = lang === 'es'
            ? 'El enlace privado protege su privacidad y te ahorra tiempo: solo necesitas su nombre, teléfono y correo para el expediente.'
            : 'Private link protects their privacy & saves you time — you only need their name, phone, and email for the record.';
        const colSpan = card.querySelector('.co-collapse-label');
        if (colSpan) colSpan.textContent = card.classList.contains('is-collapsed')
            ? (lang === 'es' ? 'Expandir' : 'Expand')
            : (lang === 'es' ? 'Ocultar' : 'Hide');
        const remBtn = card.querySelector('.btn-remove-co');
        if (remBtn) {
            remBtn.replaceChildren();
            const rIcon = document.createElement('i');
            rIcon.className = 'fas fa-trash-alt';
            remBtn.appendChild(rIcon);
            remBtn.appendChild(document.createTextNode(lang === 'es' ? ' Eliminar' : ' Remove'));
        }
        this._syncCardFieldVisibility(card);
    }

    _refreshAllCoApplicantCardsLanguage() {
        const container = document.getElementById('coApplicantsContainer');
        if (!container) return;
        this._renumberCoApplicantCards();
        Array.from(container.children).forEach(card => this._refreshCoApplicantCardLanguage(card));
    }

    _addCoApplicantCard(initial = {}) {
        const container = document.getElementById('coApplicantsContainer');
        if (!container) return null;
        const lang = this.state.language || 'en';
        const t = this.getTranslations();
        const idx = container.children.length;
        const num = idx + 1;

        const applicantType = this._normalizeApplicantType(initial.applicant_type || initial.role, false);
        const roleVal = applicantType === 'guarantor' ? 'Guarantor' : (applicantType === 'co_signer' ? 'Co-Signer' : 'Co-Applicant');
        const methodVal = this._normalizeSubmissionMethod(initial.submission_method);
        const sameAddrChecked = initial.same_address === true;
        const uid = `${Date.now()}_${idx}_${Math.floor(Math.random() * 1000)}`;
        const methodName = `co_method_${uid}`;
        const evName = `co_evicted_${uid}`;

        const card = document.createElement('div');
        card.className = 'co-applicant-card';
        card.dataset.coIdx = String(idx);

        this._setTrustedHtml(card, this._html`
            <div class="co-card-top">
                <div class="co-card-title">
                    <i class="fas fa-user-check"></i>
                    <span class="co-card-heading">${lang === 'es' ? `Miembro Adicional #${num}` : `Household Member #${num}`}</span>
                    <div class="co-badges-row">
                        <span class="co-card-badge">${this._getShortRoleLabel(applicantType, lang)}</span>
                        <span class="co-badge-method"></span>
                    </div>
                </div>
                <div class="co-card-actions">
                    <button type="button" class="co-collapse-btn" aria-expanded="true">
                        <i class="fas fa-chevron-down" aria-hidden="true"></i>
                        <span class="co-collapse-label">${lang === 'es' ? 'Ocultar' : 'Hide'}</span>
                    </button>
                    <button type="button" class="btn-remove-co"><i class="fas fa-trash-alt"></i> ${lang === 'es' ? 'Eliminar' : 'Remove'}</button>
                </div>
                <div class="co-card-summary-line"></div>
            </div>

            <div class="co-card-body">
            <div class="form-group">
                <label class="required co-lbl-role">${t.coRoleLabel || 'Role Classification'}</label>
                <select class="co-role-select" required>
                    <option value="Co-Applicant" ${roleVal === 'Co-Applicant' ? 'selected' : ''}>${t.roleCoApplicant || 'Co-Applicant (Occupying Adult)'}</option>
                    <option value="Guarantor" ${roleVal === 'Guarantor' ? 'selected' : ''}>${t.roleGuarantor || 'Guarantor (Non-Occupying Financial Support)'}</option>
                    <option value="Co-Signer" ${roleVal === 'Co-Signer' ? 'selected' : ''}>${t.roleCoSigner || 'Co-Signer (Financial Support)'}</option>
                </select>
                <div class="role-helper-banner co-role-helper"></div>
            </div>

            <div class="form-group">
                <label class="required co-lbl-method">${t.coMethodLabel || 'How should we collect their information?'}</label>
                <div class="method-selector-grid">
                    <label class="method-option-card ${methodVal === 'primary_completed' ? 'active' : ''}">
                        <input type="radio" class="co-method-radio" name="${methodName}" value="primary_completed" ${methodVal === 'primary_completed' ? 'checked' : ''}>
                        <div class="method-option-body">
                            <div class="method-option-title co-method-a-title">${t.methodATitle || "I'll enter their info & sign for them"}</div>
                            <div class="method-option-desc co-method-a-desc">${t.methodADesc || 'Faster if you already have their SSN (last 4), ID, income, and permission right now.'}</div>
                        </div>
                    </label>
                    <label class="method-option-card ${methodVal === 'invited' ? 'active' : ''}">
                        <input type="radio" class="co-method-radio" name="${methodName}" value="invited" ${methodVal === 'invited' ? 'checked' : ''}>
                        <div class="method-option-body">
                            <div class="method-option-title"><span class="co-method-b-title">${t.methodBTitle || 'Send them a private link'}</span></div>
                            <div class="method-option-desc co-method-b-desc">${t.methodBDesc || 'After you submit, tap once to text them the link. They fill in their own details & sign.'}</div>
                        </div>
                    </label>
                </div>
                <p class="co-method-compare-note"><i class="fas fa-check-circle" aria-hidden="true"></i><span class="co-method-compare-text">${lang === 'es' ? 'El enlace privado protege su privacidad y te ahorra tiempo: solo necesitas su nombre, teléfono y correo para el expediente.' : 'Private link protects their privacy & saves you time — you only need their name, phone, and email for the record.'}</span></p>
            </div>

            <div class="form-row">
                <div class="form-col"><div class="form-group">
                    <label class="required co-lbl-first">${t.coFirstNameLabel || 'First Name'}</label>
                    <input type="text" class="co-first-name" autocomplete="given-name" required value="${initial.first_name || ''}">
                    <div class="error-message"></div>
                </div></div>
                <div class="form-col"><div class="form-group">
                    <label class="required co-lbl-last">${t.coLastNameLabel || 'Last Name'}</label>
                    <input type="text" class="co-last-name" autocomplete="family-name" required value="${initial.last_name || ''}">
                    <div class="error-message"></div>
                </div></div>
            </div>

            <div class="form-row">
                <div class="form-col"><div class="form-group">
                    <label class="required co-lbl-email">${t.coEmailLabel || 'Email Address'}</label>
                    <input type="email" class="co-email-input" inputmode="email" autocomplete="email" required placeholder="unique@example.com" value="${initial.email || ''}">
                    <div class="error-message"></div>
                </div></div>
                <div class="form-col"><div class="form-group">
                    <label class="required co-lbl-phone">${t.coPhoneLabel || 'Phone Number'}</label>
                    <input type="tel" class="co-phone-input" required inputmode="tel" autocomplete="tel" placeholder="(555) 000-0000" value="${initial.phone || ''}">
                    <div class="error-message"></div>
                </div></div>
            </div>

            <div class="method-b-notice co-method-b-notice" style="display:none;">
                <i class="fas fa-comment-dots"></i>
                <div class="co-method-b-text">${lang === 'es'
                    ? 'Envía esta solicitud primero y luego toca un botón para enviarle el enlace privado por texto desde tu teléfono. Ellos completan sus datos sensibles, suben su ID y firman en privado.'
                    : 'Submit your application first, then tap once to text them their private link from your phone. They enter their own private details, upload ID, and sign on their phone.'}</div>
            </div>

            <div class="co-method-a-only">
                <div class="form-row">
                    <div class="form-col"><div class="form-group">
                        <label class="required co-lbl-dob">${t.coDobLabel || 'Date of Birth (18+)'}</label>
                        <input type="date" class="co-dob-input" required value="${initial.dob || ''}">
                        <div class="error-message"></div>
                    </div></div>
                    <div class="form-col"><div class="form-group">
                        <label class="co-lbl-ssn-mode">${lang === 'es' ? 'Verificación de Identidad / SSN' : 'SSN / Verification Option'}</label>
                        <select class="co-ssn-mode-select">
                            <option value="last4" ${initial.ssn_mode !== 'alternative_id' ? 'selected' : ''}>${lang === 'es' ? 'Últimos 4 dígitos del SSN (Estándar)' : 'Last 4 Digits of SSN (Standard)'}</option>
                            <option value="alternative_id" ${initial.ssn_mode === 'alternative_id' ? 'selected' : ''}>${lang === 'es' ? 'Sin SSN — Usar ID oficial / Pasaporte / ITIN' : 'No SSN — Use Gov ID / Passport / ITIN'}</option>
                        </select>
                    </div></div>
                </div>

                <div class="form-group co-ssn-group">
                    <label class="required co-lbl-ssn">${t.coSsnLabel || 'SSN (Last 4 Digits)'}</label>
                    <div class="ssn-container">
                        <input type="password" class="co-ssn-input" required maxlength="4" inputmode="numeric" placeholder="1234" autocomplete="off" value="${initial.ssn ? String(initial.ssn).replace(/\D/g, '').slice(-4) : ''}">
                    </div>
                    <div class="error-message"></div>
                </div>

                <div class="form-row">
                    <div class="form-col"><div class="form-group">
                        <label>${lang === 'es' ? 'Tipo de Identificación Oficial (Opcional)' : 'Government ID Type (Optional / Alt ID)'}</label>
                        <select class="co-gov-id-type">
                            <option value="">${lang === 'es' ? 'Seleccionar tipo...' : 'Select ID type...'}</option>
                            <option value="Driver's License" ${initial.government_id_type === "Driver's License" ? 'selected' : ''}>Driver's License</option>
                            <option value="State ID" ${initial.government_id_type === 'State ID' ? 'selected' : ''}>State ID</option>
                            <option value="U.S. Passport" ${initial.government_id_type === 'U.S. Passport' ? 'selected' : ''}>U.S. Passport</option>
                            <option value="Foreign Passport / Visa" ${initial.government_id_type === 'Foreign Passport / Visa' ? 'selected' : ''}>Foreign Passport / Visa</option>
                            <option value="ITIN Letter" ${initial.government_id_type === 'ITIN Letter' ? 'selected' : ''}>ITIN Letter</option>
                            <option value="Military ID" ${initial.government_id_type === 'Military ID' ? 'selected' : ''}>Military ID</option>
                        </select>
                        <div class="error-message"></div>
                    </div></div>
                    <div class="form-col"><div class="form-group">
                        <label>${lang === 'es' ? 'Número de Identificación (Opcional)' : 'Government ID Number (Optional / Alt ID)'}</label>
                        <input type="text" class="co-gov-id-number" placeholder="${lang === 'es' ? 'No se guarda en borradores' : 'Not stored in drafts'}" autocomplete="off" value="">
                        <div class="error-message"></div>
                    </div></div>
                </div>

                <div class="co-occupant-residency-wrap">
                    <div class="co-sub-heading co-residency-heading">${lang === 'es' ? 'Historial Residencial y Arrendador' : 'Residential & Landlord History'}</div>
                    <div class="form-group" style="margin-bottom:10px;">
                        <label style="display:flex;align-items:center;gap:8px;font-weight:500;cursor:pointer;">
                            <input type="checkbox" class="co-same-address" ${sameAddrChecked ? 'checked' : ''}>
                            <span class="co-same-address-text">${lang === 'es' ? 'Misma dirección actual y arrendador que el Solicitante Principal (Paso 2)' : 'Same current address & landlord as Primary Applicant (filled in Step 2)'}</span>
                        </label>
                    </div>
                    <div class="co-residency-fields" style="${sameAddrChecked ? 'display:none;' : ''}">
                        <div class="form-group">
                            <label class="co-lbl-occ-housing-status">${lang === 'es' ? 'Situación de Vivienda' : 'Housing Status'}</label>
                            <select class="co-occ-housing-status">
                                <option value="Rent" ${(!initial.housing_status || initial.housing_status === 'Rent') ? 'selected' : ''}>${t.housingRent || 'Rent'}</option>
                                <option value="Own" ${initial.housing_status === 'Own' ? 'selected' : ''}>${t.housingOwn || 'Own (No Mortgage)'}</option>
                                <option value="Mortgage" ${initial.housing_status === 'Mortgage' ? 'selected' : ''}>${t.housingMortgage || 'Own (With Mortgage)'}</option>
                                <option value="Living with Family" ${(initial.housing_status === 'Living with Family' || initial.housing_status === 'Family') ? 'selected' : ''}>${t.housingFamily || 'Living with Family / Friends'}</option>
                                <option value="First-Time Renter" ${initial.housing_status === 'First-Time Renter' ? 'selected' : ''}>${t.housingFirstTime || 'First-Time Renter (No Prior Rental History)'}</option>
                                <option value="Other" ${initial.housing_status === 'Other' ? 'selected' : ''}>${t.housingOther || 'Other'}</option>
                            </select>
                        </div>
                        <div class="form-row">
                            <div class="form-col"><div class="form-group">
                                <label class="co-lbl-occ-address">${lang === 'es' ? 'Dirección Actual' : 'Current Address'}</label>
                                <input type="text" class="co-current-address" autocomplete="street-address" placeholder="Street, City, State, Zip" value="${initial.current_address || ''}">
                            </div></div>
                            <div class="form-col"><div class="form-group">
                                <label class="co-lbl-occ-duration">${lang === 'es' ? 'Tiempo en Dirección Actual' : 'Time at Current Address'}</label>
                                <input type="text" class="co-residency-duration" placeholder="e.g., 2 years" value="${initial.residency_duration || ''}">
                            </div></div>
                        </div>
                        <div class="form-row co-occ-landlord-row">
                            <div class="form-col co-occ-landlord-name-col"><div class="form-group">
                                <label class="co-occ-lbl-landlord-name">${lang === 'es' ? 'Arrendador / Administrador Actual' : 'Current Landlord / Manager'}</label>
                                <input type="text" class="co-landlord-name" value="${initial.current_landlord_name || ''}">
                            </div></div>
                            <div class="form-col co-occ-landlord-phone-col"><div class="form-group">
                                <label class="co-occ-lbl-landlord-phone">${lang === 'es' ? 'Teléfono del Arrendador' : 'Landlord Phone'}</label>
                                <input type="tel" class="co-landlord-phone" autocomplete="tel" inputmode="tel" placeholder="(555) 000-0000" value="${initial.landlord_phone || ''}">
                                <div class="error-message"></div>
                            </div></div>
                        </div>
                    </div>
                </div>

                <div class="co-supporter-housing-wrap" style="display:none;">
                    <div class="co-sub-heading co-supporter-heading">${lang === 'es' ? 'Residencia y Capacidad Financiera del Respaldo' : 'Supporter Residential & Financial Standing'}</div>
                    <div class="form-row">
                        <div class="form-col"><div class="form-group">
                            <label class="co-lbl-supporter-address">${lang === 'es' ? 'Dirección Residencial Actual' : 'Current Residential Address'}</label>
                            <input type="text" class="co-supporter-address" autocomplete="street-address" placeholder="Street, City, State, Zip" value="${initial.current_address || ''}">
                        </div></div>
                        <div class="form-col"><div class="form-group">
                            <label class="co-lbl-housing-status">${lang === 'es' ? 'Situación de Vivienda' : 'Housing Status'}</label>
                            <select class="co-housing-status">
                                <option value="">${lang === 'es' ? 'Seleccionar...' : 'Select housing status...'}</option>
                                <option value="Own" ${initial.housing_status === 'Own' ? 'selected' : ''}>${t.housingOwn || (lang === 'es' ? 'Propietario (Sin Hipoteca)' : 'Own (No Mortgage)')}</option>
                                <option value="Mortgage" ${initial.housing_status === 'Mortgage' ? 'selected' : ''}>${t.housingMortgage || (lang === 'es' ? 'Propietario (Con Hipoteca)' : 'Own (With Mortgage)')}</option>
                                <option value="Rent" ${initial.housing_status === 'Rent' ? 'selected' : ''}>${t.housingRent || (lang === 'es' ? 'Renta' : 'Rent')}</option>
                                <option value="Living with Family" ${(initial.housing_status === 'Living with Family' || initial.housing_status === 'Family') ? 'selected' : ''}>${t.housingFamily || (lang === 'es' ? 'Vive con Familia / Amigos' : 'Living with Family / Friends')}</option>
                                <option value="First-Time Renter" ${initial.housing_status === 'First-Time Renter' ? 'selected' : ''}>${t.housingFirstTime || (lang === 'es' ? 'Primer Inquilino (Sin Historial de Renta Previo)' : 'First-Time Renter (No Prior Rental History)')}</option>
                                <option value="Other" ${initial.housing_status === 'Other' ? 'selected' : ''}>${t.housingOther || (lang === 'es' ? 'Otro' : 'Other')}</option>
                            </select>
                        </div></div>
                    </div>
                    <div class="form-group">
                        <label class="co-lbl-financial-notes">${lang === 'es' ? 'Notas de Respaldo Financiero (Opcional)' : 'Financial Support Notes (Optional)'}</label>
                        <input type="text" class="co-financial-notes" placeholder="${lang === 'es' ? 'ej., Ahorros, cobertura de renta mensual, relación' : 'e.g., Liquid reserves, rental backing scope, relationship'}" value="${initial.financial_support_notes || ''}">
                    </div>
                </div>

                <div class="co-sub-heading co-emp-heading">${lang === 'es' ? 'Empleo e Ingresos' : 'Employment & Income'}</div>
                <div class="form-row">
                    <div class="form-col co-emp-status-col"><div class="form-group">
                        <label class="co-lbl-emp-status">${lang === 'es' ? 'Estado de Empleo' : 'Employment Status'}</label>
                        <select class="co-employment-status">
                            <option value="Full-time" ${initial.employment_status === 'Full-time' || !initial.employment_status ? 'selected' : ''}>Full-time</option>
                            <option value="Part-time" ${initial.employment_status === 'Part-time' ? 'selected' : ''}>Part-time</option>
                            <option value="Self-employed" ${initial.employment_status === 'Self-employed' ? 'selected' : ''}>Self-employed</option>
                            <option value="Student" ${initial.employment_status === 'Student' ? 'selected' : ''}>Student</option>
                            <option value="Retired" ${initial.employment_status === 'Retired' ? 'selected' : ''}>Retired</option>
                            <option value="Unemployed" ${initial.employment_status === 'Unemployed' ? 'selected' : ''}>Unemployed</option>
                        </select>
                    </div></div>
                    <div class="form-col co-employer-col"><div class="form-group">
                        <label class="co-lbl-employer">${t.coEmployerLabel || 'Employer / Business'}</label>
                        <input type="text" class="co-employer" value="${initial.employer || ''}">
                    </div></div>
                </div>
                <div class="form-row co-emp-row-2">
                    <div class="form-col co-job-title-col"><div class="form-group">
                        <label class="co-lbl-job-title">${t.coJobTitleLabel || 'Position / Job Title'}</label>
                        <input type="text" class="co-job-title" value="${initial.job_title || ''}">
                    </div></div>
                    <div class="form-col co-emp-dur-col"><div class="form-group">
                        <label class="co-lbl-emp-dur">${t.coEmploymentDurationLabel || 'Duration of Employment'}</label>
                        <input type="text" class="co-employment-duration" placeholder="e.g., 3 years" value="${initial.employment_duration || ''}">
                    </div></div>
                </div>
                <div class="form-row co-income-row">
                    <div class="form-col co-income-col"><div class="form-group">
                        <label class="co-lbl-monthly-income">${t.coMonthlyIncomeLabel || 'Gross Monthly Income ($)'}</label>
                        <input type="text" class="co-monthly-income" inputmode="decimal" placeholder="e.g., 4000" value="${initial.monthly_income || ''}">
                    </div></div>
                    <div class="form-col co-other-income-col"><div class="form-group">
                        <label class="co-lbl-other-income">${lang === 'es' ? 'Ingreso Suplementario Mensual ($)' : 'Supplemental Monthly Income ($)'}</label>
                        <input type="text" class="co-other-income" inputmode="decimal" placeholder="${lang === 'es' ? 'Opcional' : 'Optional'}" value="${initial.other_income || ''}">
                    </div></div>
                </div>

                <div class="co-occupant-disclosures-wrap">
                    <div class="co-sub-heading co-disclosures-heading">${lang === 'es' ? 'Divulgaciones de Ocupante' : 'Occupant Disclosures'}</div>
                    <div class="form-row">
                        <div class="form-col"><div class="form-group">
                            <label>${lang === 'es' ? '¿Desalojo previo?' : 'Ever Evicted?'}</label>
                            <div class="checkbox-group">
                                <div class="checkbox-item"><input type="radio" class="co-evicted" name="${evName}" value="Yes" ${initial.ever_evicted ? 'checked' : ''}><label>${lang === 'es' ? 'Sí' : 'Yes'}</label></div>
                                <div class="checkbox-item"><input type="radio" class="co-evicted" name="${evName}" value="No" ${!initial.ever_evicted ? 'checked' : ''}><label>No</label></div>
                            </div>
                        </div></div>
                    </div>
                </div>

                <div class="form-row">
                    <div class="form-col"><div class="form-group">
                        <label>${lang === 'es' ? 'Referencia (Opcional)' : 'Reference Name (Optional)'}</label>
                        <input type="text" class="co-ref1-name" value="${initial.reference_1_name || ''}">
                    </div></div>
                    <div class="form-col"><div class="form-group">
                        <label>${lang === 'es' ? 'Teléfono de Referencia (Opcional)' : 'Reference Phone (Optional)'}</label>
                        <input type="tel" class="co-ref1-phone" autocomplete="tel" inputmode="tel" placeholder="(555) 000-0000" value="${initial.reference_1_phone || ''}">
                        <div class="error-message"></div>
                    </div></div>
                </div>
            </div>

            <div class="form-group" style="margin-top:10px;">
                <div class="custom-checkbox">
                    <input type="checkbox" class="co-consent-input" required ${initial.screening_consent ? 'checked' : ''}>
                    <label class="co-consent-text">${methodVal === 'invited' ? (t.coConsentLabelMethodB || 'I confirm this person has agreed to be added to this rental application. After submitting, I will text them their private link so they can finish their details and sign their own screening consent.') : (t.coConsentLabelMethodA || t.coConsentLabel || 'I certify that I have this person’s explicit permission and legal authority to submit their personal, SSN, and financial details, and I directly authorize Choice Properties and its consumer reporting agencies to conduct credit, background, eviction, and income screening checks on their behalf (no private link or action from them is required).')}</label>
                </div>
                <div class="error-message"></div>
            </div>
            </div>
        `);

        // Attach eye toggle & formatting + SSN mode switch
        const ssnInput = card.querySelector('.co-ssn-input');
        const ssnModeSelect = card.querySelector('.co-ssn-mode-select');
        this._attachSsnToggle(ssnInput);
        if (ssnModeSelect) {
            ssnModeSelect.addEventListener('change', () => {
                this._syncCardFieldVisibility(card);
                this._syncCoApplicantsJson();
                this.updateFieldsRemainingHint(4);
                this.saveProgress();
            });
        }
        if (ssnInput) {
            ssnInput.addEventListener('input', (e) => {
                const mode = ssnModeSelect ? ssnModeSelect.value : 'last4';
                e.target.value = String(e.target.value || '').replace(/\D/g, '').slice(0, 4);
                if (this._validateSsnByMode(e.target.value, mode).ok) {
                    this.clearError(ssnInput);
                    ssnInput.classList.add('is-valid');
                    ssnInput.classList.remove('is-invalid');
                }
            });
            ssnInput.addEventListener('blur', () => {
                const method = this._normalizeSubmissionMethod(card.querySelector('.co-method-radio:checked')?.value);
                const mode = ssnModeSelect ? ssnModeSelect.value : 'last4';
                if (method === 'primary_completed' && mode !== 'alternative_id') this.validateField(ssnInput);
            });
        }

        card.querySelectorAll('input[type="tel"]').forEach(telEl => {
            if (this._formatPhoneEl) this._formatPhoneEl(telEl);
        });

        const roleSelect = card.querySelector('.co-role-select');
        if (roleSelect) {
            roleSelect.addEventListener('change', () => {
                this._syncCardFieldVisibility(card);
                this._syncCoApplicantsJson();
                this._updateTotalFeeDisplay();
                this._updateOccupantsCountSync();
                this.updateFieldsRemainingHint(4);
                this.saveProgress();
            });
        }

        card.querySelectorAll('.co-method-radio').forEach(r => {
            r.addEventListener('change', () => {
                this._syncCardFieldVisibility(card);
                this._syncCoApplicantsJson();
                this._updateTotalFeeDisplay();
                this.updateFieldsRemainingHint(4);
                this.saveProgress();
            });
        });

        const sameAddrCb = card.querySelector('.co-same-address');
        if (sameAddrCb) {
            sameAddrCb.addEventListener('change', () => {
                this._syncCardFieldVisibility(card);
                this._syncCoApplicantsJson();
            });
        }

        const occHousingSel = card.querySelector('.co-occ-housing-status');
        if (occHousingSel) {
            occHousingSel.addEventListener('change', () => {
                this._syncCoHousingUi(card);
                this._syncCoApplicantsJson();
            });
        }

        const supHousingSel = card.querySelector('.co-housing-status');
        if (supHousingSel) {
            supHousingSel.addEventListener('change', () => {
                this._syncCoHousingUi(card);
                this._syncCoApplicantsJson();
            });
        }

        const empStatusSel = card.querySelector('.co-employment-status');
        if (empStatusSel) {
            empStatusSel.addEventListener('change', () => {
                this._syncCoEmploymentUi(card);
                this._syncCoApplicantsJson();
            });
        }

        let cardInputTimer = null;
        card.querySelectorAll('input, select').forEach(inp => {
            inp.addEventListener('input', () => {
                clearTimeout(cardInputTimer);
                cardInputTimer = setTimeout(() => {
                    this._syncCoApplicantsJson();
                    this._updateTotalFeeDisplay();
                    this._updateCoCardSummary(card);
                }, 250);
            });
            inp.addEventListener('change', () => {
                clearTimeout(cardInputTimer);
                this._syncCoApplicantsJson();
                this._updateTotalFeeDisplay();
                this._updateCoCardSummary(card);
                this.updateFieldsRemainingHint(4);
            });
            inp.addEventListener('blur', () => {
                if ((inp.hasAttribute('required') || (inp.type === 'tel' && inp.value.trim())) && inp.offsetParent) this.validateField(inp);
                if (inp.classList.contains('co-email-input')) this._checkCoDuplicateEmail(inp);
                this._updateCoCardSummary(card);
            });
        });

        const collapseBtn = card.querySelector('.co-collapse-btn');
        if (collapseBtn) {
            collapseBtn.addEventListener('click', () => {
                const collapsed = card.classList.toggle('is-collapsed');
                collapseBtn.setAttribute('aria-expanded', String(!collapsed));
                const lbl = collapseBtn.querySelector('.co-collapse-label');
                if (lbl) lbl.textContent = collapsed
                    ? ((this.state.language || 'en') === 'es' ? 'Expandir' : 'Expand')
                    : ((this.state.language || 'en') === 'es' ? 'Ocultar' : 'Hide');
                this._updateCoCardSummary(card);
            });
        }

        const removeBtn = card.querySelector('.btn-remove-co');
        if (removeBtn) {
            removeBtn.addEventListener('click', () => {
                const cardIdx = Array.from(container.children).indexOf(card);
                const collected = this._collectCoApplicants();
                const rawSnap = collected[cardIdx] || {};
                const hasData = Boolean(
                    rawSnap.first_name || rawSnap.last_name || rawSnap.email || rawSnap.phone
                    || rawSnap.employer || rawSnap.current_address || rawSnap.monthly_income
                );
                // Never cache sensitive ID numbers in undo snapshot memory
                const safeSnap = { ...rawSnap, ssn: '', government_id_number: '' };
                card.remove();
                this._renumberCoApplicantCards();
                if (container.children.length === 0) {
                    const cb = document.getElementById('hasCoApplicant');
                    const coSec = document.getElementById('coApplicantSection');
                    if (cb) cb.checked = false;
                    if (coSec) coSec.style.display = 'none';
                    if (typeof this._syncSoloAddCards === 'function') this._syncSoloAddCards(false);
                }
                this._syncCoApplicantsJson();
                this._updateTotalFeeDisplay();
                this._updateOccupantsCountSync();
                this.updateFieldsRemainingHint(4);
                this.saveProgress();
                if (hasData) this._showCoUndoToast(safeSnap);
            });
        }

        container.appendChild(card);
        this._syncCardFieldVisibility(card);
        this._renumberCoApplicantCards();
        this._syncCoApplicantsJson();
        this._updateTotalFeeDisplay();
        this._updateOccupantsCountSync();
        return card;
    }

    _renumberCoApplicantCards() {
        const container = document.getElementById('coApplicantsContainer');
        if (!container) return;
        const lang = this.state.language || 'en';
        Array.from(container.children).forEach((card, i) => {
            card.dataset.coIdx = String(i);
            const heading = card.querySelector('.co-card-heading');
            if (heading) heading.textContent = lang === 'es' ? `Miembro Adicional #${i + 1}` : `Household Member #${i + 1}`;
        });
    }

    _hydrateCoApplicantsFromArray(arr) {
        const container = document.getElementById('coApplicantsContainer');
        if (!container || !Array.isArray(arr)) return;
        container.replaceChildren();
        arr.forEach(item => this._addCoApplicantCard(item));
        this._syncCoApplicantsJson();
        this._updateOccupantsCountSync();
    }

    _collectCoApplicants() {
        const hasCo = document.getElementById('hasCoApplicant');
        const container = document.getElementById('coApplicantsContainer');
        if (!hasCo || !hasCo.checked || !container) return [];
        const pHousingStatus = document.getElementById('housingStatus')?.value?.trim() || '';
        const pAddr = document.getElementById('currentAddress')?.value?.trim() || '';
        const pDur = document.getElementById('residencyStart')?.value?.trim() || '';
        const pLlName = document.getElementById('landlordName')?.value?.trim() || '';
        const pLlPhone = document.getElementById('landlordPhone')?.value?.trim() || '';

        return Array.from(container.querySelectorAll('.co-applicant-card')).map(card => {
            const roleVal = card.querySelector('.co-role-select')?.value || 'Co-Applicant';
            const applicantType = this._normalizeApplicantType(roleVal, false);
            const isOccupant = this._isOccupyingRole(applicantType);
            const methodRadio = card.querySelector('.co-method-radio:checked');
            const submissionMethod = this._normalizeSubmissionMethod(methodRadio ? methodRadio.value : 'primary_completed');
            const isInvited = submissionMethod === 'invited';

            const sameAddr = isOccupant && !isInvited && !!card.querySelector('.co-same-address')?.checked;
            const evRadio = card.querySelector('.co-evicted:checked');

            const currentAddress = isInvited
                ? ''
                : (isOccupant
                    ? (sameAddr ? pAddr : (card.querySelector('.co-current-address')?.value?.trim() || ''))
                    : (card.querySelector('.co-supporter-address')?.value?.trim() || ''));

            const coSsnMode = isInvited ? '' : (card.querySelector('.co-ssn-mode-select')?.value || 'last4');
            const housingStatusVal = isInvited
                ? ''
                : (isOccupant
                    ? (sameAddr ? pHousingStatus : (card.querySelector('.co-occ-housing-status')?.value || ''))
                    : (card.querySelector('.co-housing-status')?.value || ''));

            return {
                role: roleVal,
                applicant_type: applicantType,
                submission_method: submissionMethod,
                info_completed: !isInvited,
                is_occupant: isOccupant,
                first_name: card.querySelector('.co-first-name')?.value?.trim() || '',
                last_name: card.querySelector('.co-last-name')?.value?.trim() || '',
                email: card.querySelector('.co-email-input')?.value?.trim() || '',
                phone: card.querySelector('.co-phone-input')?.value?.trim() || '',
                dob: isInvited ? '' : (card.querySelector('.co-dob-input')?.value || ''),
                ssn_mode: coSsnMode,
                ssn: (isInvited || coSsnMode === 'alternative_id') ? '' : (card.querySelector('.co-ssn-input')?.value?.trim() || ''),
                government_id_type: isInvited ? '' : (card.querySelector('.co-gov-id-type')?.value || ''),
                government_id_number: isInvited ? '' : (card.querySelector('.co-gov-id-number')?.value?.trim() || ''),
                same_address: sameAddr,
                current_address: currentAddress,
                residency_duration: (!isInvited && isOccupant) ? (sameAddr ? pDur : (card.querySelector('.co-residency-duration')?.value?.trim() || '')) : '',
                current_landlord_name: (!isInvited && isOccupant) ? (sameAddr ? pLlName : (card.querySelector('.co-landlord-name')?.value?.trim() || '')) : '',
                landlord_phone: (!isInvited && isOccupant) ? (sameAddr ? pLlPhone : (card.querySelector('.co-landlord-phone')?.value?.trim() || '')) : '',
                housing_status: housingStatusVal,
                financial_support_notes: (!isInvited && !isOccupant) ? (card.querySelector('.co-financial-notes')?.value?.trim() || '') : '',
                employment_status: isInvited ? '' : (card.querySelector('.co-employment-status')?.value || 'Full-time'),
                employer: isInvited ? '' : (card.querySelector('.co-employer')?.value?.trim() || ''),
                job_title: isInvited ? '' : (card.querySelector('.co-job-title')?.value?.trim() || ''),
                employment_duration: isInvited ? '' : (card.querySelector('.co-employment-duration')?.value?.trim() || ''),
                monthly_income: isInvited ? '' : (card.querySelector('.co-monthly-income')?.value?.trim() || ''),
                other_income: isInvited ? '' : (card.querySelector('.co-other-income')?.value?.trim() || ''),
                ever_evicted: (!isInvited && isOccupant) ? (evRadio?.value === 'Yes') : false,
                reference_1_name: isInvited ? '' : (card.querySelector('.co-ref1-name')?.value?.trim() || ''),
                reference_1_phone: isInvited ? '' : (card.querySelector('.co-ref1-phone')?.value?.trim() || ''),
                screening_consent: !!card.querySelector('.co-consent-input')?.checked,
            };
        });
    }

    _syncCoApplicantsJson() {
        const hidden = document.getElementById('coApplicantsJson');
        if (!hidden) return;
        const list = this._collectCoApplicants();
        hidden.value = JSON.stringify(list);
        if (typeof this._syncPaymentMethodUi === 'function') {
            this._syncPaymentMethodUi(false);
        }
        if (typeof this._syncPreSubmitBoxVisibility === 'function') {
            this._syncPreSubmitBoxVisibility(list);
        }
    }

    _syncPreSubmitBoxVisibility() {
        // Single-path UX: always send links right after submit (Text Link primary button).
        // Keep #preSubmitSyncBox in DOM hidden for backwards-compatibility with E2E assertions.
        const box = document.getElementById('preSubmitSyncBox');
        if (!box) return;
        box.style.display = 'none';
        box.hidden = true;
    }

    _bindPreSubmitSync() {
        const syncBtn = document.getElementById('preSubmitSyncBtn');
        const refreshBtn = document.getElementById('preSubmitRefreshBtn');
        const statusEl = document.getElementById('preSubmitSyncStatus');
        const mountEl = document.getElementById('preSubmitSyncMount');
        if (!syncBtn || syncBtn.dataset.bound) return;
        syncBtn.dataset.bound = '1';

        const showStatus = (msg, isErr) => {
            if (!statusEl) return;
            statusEl.textContent = msg;
            statusEl.style.color = isErr ? '#b91c1c' : '#15803d';
            statusEl.style.display = 'block';
        };

        const getSyncCfg = () => {
            const supaUrl = (window.CP_CONFIG && window.CP_CONFIG.SUPABASE_URL) || (typeof CONFIG !== 'undefined' && CONFIG.SUPABASE_URL) || '';
            const anon = (window.CP_CONFIG && window.CP_CONFIG.SUPABASE_ANON_KEY) || (typeof CONFIG !== 'undefined' && CONFIG.SUPABASE_ANON_KEY) || '';
            return { endpoint: supaUrl ? supaUrl.replace(/\/$/, '') + '/functions/v1/household-sync' : '', anon };
        };

        const getSessionId = () => {
            if (window.CPTracker && typeof window.CPTracker.getSessionId === 'function') return window.CPTracker.getSessionId();
            let id = '';
            try {
                id = sessionStorage.getItem('cp_hh_sync_sid') || '';
                if (!id) {
                    id = 'hh_' + Math.random().toString(36).slice(2) + Date.now().toString(36);
                    sessionStorage.setItem('cp_hh_sync_sid', id);
                }
            } catch (_) { id = 'hh_' + Date.now(); }
            return id;
        };

        const callSync = async (payload) => {
            const cfg = getSyncCfg();
            if (!cfg.endpoint) throw new Error('Sync service unavailable.');
            const resp = await fetch(cfg.endpoint, {
                method: 'POST',
                headers: { 'Content-Type': 'application/json', ...(cfg.anon ? { apikey: cfg.anon } : {}) },
                body: JSON.stringify(payload),
            });
            const data = await resp.json().catch(() => ({}));
            if (!resp.ok || !data.success) throw new Error(data.error || 'Could not sync household session.');
            return data;
        };

        const lastInviteUrls = new Map();
        const resolveFeePayerUid = (membersWithUids) => {
            const hhMode = document.getElementById('householdPaymentMode')?.value || 'centralized';
            const payerRole = document.getElementById('feePayerRole')?.value || 'primary';
            const payerEmail = (document.getElementById('feePayerEmail')?.value || '').trim().toLowerCase();
            if (hhMode !== 'member_covered' || payerRole === 'primary') return 'primary';
            const matched = membersWithUids.find(m => payerEmail && String(m.email || '').trim().toLowerCase() === payerEmail)
                || membersWithUids.find(m => this._normalizeApplicantType(m.applicant_type || m.role, false) === payerRole);
            return matched ? matched.member_uid : 'primary';
        };

        const buildHubMembers = (invitedList, statusRows) => {
            const statusByUid = new Map((statusRows || []).map(m => [m.member_uid, m]));
            return invitedList.map(m => {
                const st = statusByUid.get(m.member_uid) || {};
                const done = st.status === 'completed';
                const opens = Number(st.open_count || 0);
                return {
                    member_uid: m.member_uid,
                    first_name: m.first_name || 'Member',
                    name: [m.first_name, m.last_name].filter(Boolean).join(' ') || m.email || 'Household Member',
                    email: m.email || '',
                    phone: m.phone || '',
                    role_label: m.role || 'Co-Applicant',
                    screening_consent: done,
                    open_count: opens,
                    link_state: done ? 'completed' : (opens > 0 ? 'opened' : 'not_opened'),
                    invite_url: done ? '' : (lastInviteUrls.get(m.member_uid) || ''),
                };
            });
        };

        syncBtn.addEventListener('click', async () => {
            const coList = this._collectCoApplicants ? this._collectCoApplicants() : [];
            const membersWithUids = coList.map((c, idx) => ({ ...c, member_uid: c.member_uid || ('member-' + (idx + 1)) }));
            const invited = membersWithUids.filter(c => this._normalizeSubmissionMethod(c.submission_method) === 'invited');
            if (!invited.length) {
                showStatus('Choose "Send private self-complete link" on at least one member first.', true);
                return;
            }
            const sid = getSessionId();
            const propAddr = document.getElementById('propertyAddress')?.value?.trim() || (this.state.propertyContext?.name || '');
            syncBtn.disabled = true;
            showStatus('Preparing private link(s)...', false);
            try {
                const synced = await callSync({
                    action: 'sync_session',
                    draft_session_id: sid,
                    property_id: this.state.propertyContext?.id || '',
                    property_address: propAddr,
                    preferred_language: this.state.language || 'en',
                    primary_first_name: document.getElementById('firstName')?.value?.trim() || '',
                    primary_last_name: document.getElementById('lastName')?.value?.trim() || '',
                    primary_email: document.getElementById('email')?.value?.trim() || '',
                    primary_phone: document.getElementById('phone')?.value?.trim() || '',
                    household_payment_mode: document.getElementById('householdPaymentMode')?.value || 'centralized',
                    fee_payer_uid: resolveFeePayerUid(membersWithUids),
                    members: membersWithUids,
                });
                const statusByUid = new Map((synced.members || []).map(m => [m.member_uid, m]));
                for (const m of invited) {
                    const st = statusByUid.get(m.member_uid) || {};
                    if (st.status !== 'completed') {
                        const inv = await callSync({ action: 'invite_member', draft_session_id: sid, member_uid: m.member_uid, rotate: false });
                        if (inv.invite_url) lastInviteUrls.set(m.member_uid, inv.invite_url);
                    }
                }
                const hubMembers = buildHubMembers(invited, synced.members || []);
                if (window.CPHouseholdShare && mountEl) {
                    window.CPHouseholdShare.renderHub(mountEl, { members: hubMembers, propertyAddress: propAddr, lang: this.state.language || 'en' });
                }
                if (refreshBtn) refreshBtn.style.display = 'inline-block';
                showStatus((this.state.language === 'es'
                    ? 'Enlace(s) privado(s) listo(s). Compártelo abajo — o continúa y envía cuando estés listo.'
                    : 'Private link(s) ready! Share below — or continue and submit whenever you are ready.'), false);
            } catch (err) {
                showStatus(err.message || (this.state.language === 'es' ? 'No se pudo generar el enlace.' : 'Could not generate invite link.'), true);
            } finally {
                syncBtn.disabled = false;
            }
        });

        if (refreshBtn) {
            refreshBtn.addEventListener('click', async () => {
                const sid = getSessionId();
                const coList = this._collectCoApplicants ? this._collectCoApplicants() : [];
                const invited = coList.map((c, idx) => ({ ...c, member_uid: c.member_uid || ('member-' + (idx + 1)) }))
                    .filter(c => this._normalizeSubmissionMethod(c.submission_method) === 'invited');
                const propAddr = document.getElementById('propertyAddress')?.value?.trim() || (this.state.propertyContext?.name || '');
                refreshBtn.disabled = true;
                try {
                    const st = await callSync({ action: 'get_session_status', draft_session_id: sid });
                    const membersList = st.members || [];
                    const doneCount = membersList.filter(m => m.status === 'completed').length;
                    const openedCount = membersList.filter(m => Number(m.open_count || 0) > 0 && m.status !== 'completed').length;
                    if (window.CPHouseholdShare && mountEl && invited.length) {
                        window.CPHouseholdShare.renderHub(mountEl, {
                            members: buildHubMembers(invited, membersList),
                            propertyAddress: propAddr,
                            lang: this.state.language || 'en',
                        });
                    }
                    const sumEl = document.getElementById('preSubmitSyncSummary');
                    if (sumEl && invited.length) {
                        const es = (this.state.language || 'en') === 'es';
                        sumEl.textContent = es
                            ? `${doneCount}/${invited.length} completado(s) · ${openedCount} abierto(s).`
                            : `${doneCount}/${invited.length} completed · ${openedCount} opened.`;
                        sumEl.style.display = 'block';
                    }
                    showStatus(this.state.language === 'es'
                        ? `Estado actualizado: ${doneCount} completado(s) · ${openedCount} abierto(s).`
                        : `Status updated: ${doneCount} completed · ${openedCount} opened.`, false);
                } catch (err) {
                    showStatus(err.message || (this.state.language === 'es' ? 'No se pudo actualizar el estado.' : 'Could not refresh status.'), true);
                } finally {
                    refreshBtn.disabled = false;
                }
            });
        }
    }

    _updateOccupantsCountSync() {
        const totalOccEl = document.getElementById('totalOccupants');
        const hintEl = document.getElementById('occupantsHelperHint');
        const lang = this.state.language || 'en';
        const coList = this._collectCoApplicants ? this._collectCoApplicants() : [];
        let occupyingAdults = 1;
        let supporterCount = 0;
        coList.forEach(ca => {
            const type = this._normalizeApplicantType(ca.applicant_type || ca.role, false);
            if (this._isOccupyingRole(type)) occupyingAdults += 1;
            else supporterCount += 1;
        });

        if (totalOccEl) {
            if (!totalOccEl.dataset.occListenerAttached) {
                totalOccEl.dataset.occListenerAttached = '1';
                totalOccEl.addEventListener('input', () => {
                    const minOcc = parseInt(totalOccEl.min || '1', 10);
                    const typed = parseInt(totalOccEl.value || '0', 10);
                    totalOccEl.dataset.userEdited = (!isNaN(typed) && typed > minOcc) ? '1' : '';
                });
            }
            const prevAuto = parseInt(totalOccEl.dataset.lastAutoOcc || '1', 10);
            totalOccEl.min = String(occupyingAdults);
            const curVal = parseInt(totalOccEl.value || '1', 10);
            if (isNaN(curVal) || curVal < occupyingAdults || totalOccEl.dataset.userEdited !== '1' || curVal === prevAuto) {
                totalOccEl.value = String(occupyingAdults);
                totalOccEl.dataset.userEdited = '';
            }
            totalOccEl.dataset.lastAutoOcc = String(occupyingAdults);
        }
        if (hintEl) {
            if (supporterCount > 0) {
                hintEl.textContent = lang === 'es'
                    ? `Adultos ocupantes incluidos: ${occupyingAdults}. No cuente a los ${supporterCount} garante(s)/co-firmante(s) no ocupantes en este total.`
                    : `Adult occupants included: ${occupyingAdults}. Do not include your ${supporterCount} non-occupying guarantor/co-signer supporter(s) in Total Occupants.`;
            } else {
                hintEl.textContent = lang === 'es'
                    ? `Incluye ${occupyingAdults} adulto(s) ocupante(s) más dependientes/menores.`
                    : `Includes ${occupyingAdults} adult occupant(s) plus any minors/dependents.`;
            }
        }
    }

    setupCreditLookup() {
        const emailEl = document.getElementById('email');
        const creditCb = document.getElementById('applyCreditCheckbox');
        if (emailEl) {
            emailEl.addEventListener('blur', () => {
                this._checkEmailTypo();
                this._checkApplicationCredit();
            });
            emailEl.addEventListener('input', this.debounce(() => {
                this._checkEmailTypo();
                this._checkApplicationCredit();
            }, 600));
        }
        if (creditCb) {
            creditCb.addEventListener('change', () => {
                this._updateTotalFeeDisplay();
                if (this.getCurrentSection() === 6) this.generateApplicationSummary();
            });
        }
    }

    _checkEmailTypo() {
        const emailEl = document.getElementById('email');
        const hintEl = document.getElementById('emailTypoHint');
        if (!emailEl || !hintEl) return;
        const val = (emailEl.value || '').trim();
        const atIdx = val.indexOf('@');
        if (atIdx < 1) { hintEl.style.display = 'none'; return; }
        const local = val.slice(0, atIdx);
        const domain = val.slice(atIdx + 1).toLowerCase();
        const TYPO_MAP = {
            'gmial.com': 'gmail.com', 'gmal.com': 'gmail.com', 'gmaill.com': 'gmail.com',
            'gamil.com': 'gmail.com', 'gnail.com': 'gmail.com', 'gmail.con': 'gmail.com',
            'gmail.co': 'gmail.com', 'gmai.com': 'gmail.com', 'gmail.cm': 'gmail.com',
            'yaho.com': 'yahoo.com', 'yhoo.com': 'yahoo.com', 'yahoo.con': 'yahoo.com',
            'yahoo.cm': 'yahoo.com', 'yahho.com': 'yahoo.com',
            'hotmal.com': 'hotmail.com', 'hotmai.com': 'hotmail.com', 'hotamil.com': 'hotmail.com',
            'hotmail.con': 'hotmail.com', 'hotmial.com': 'hotmail.com',
            'outlok.com': 'outlook.com', 'outllok.com': 'outlook.com', 'outlook.con': 'outlook.com',
            'iclod.com': 'icloud.com', 'icoud.com': 'icloud.com', 'icloud.con': 'icloud.com',
            'aol.con': 'aol.com', 'live.con': 'live.com', 'comcast.ne': 'comcast.net',
        };
        const fix = TYPO_MAP[domain];
        if (!fix) { hintEl.style.display = 'none'; return; }
        const suggested = local + '@' + fix;
        const es = this.state.language === 'es';
        hintEl.innerHTML = '';
        const txt = document.createElement('span');
        txt.textContent = es ? `¿Quiso decir ${suggested}?` : `Did you mean ${suggested}?`;
        const btn = document.createElement('button');
        btn.type = 'button';
        btn.textContent = es ? `Usar ${fix}` : `Fix to ${fix}`;
        btn.style.cssText = 'background:#0f2b46;color:#fff;border:none;border-radius:4px;padding:4px 9px;font-size:11.5px;font-weight:600;cursor:pointer;flex-shrink:0;';
        btn.addEventListener('click', () => {
            emailEl.value = suggested;
            hintEl.style.display = 'none';
            this._checkApplicationCredit();
            if (typeof this.saveProgress === 'function') this.saveProgress();
        });
        hintEl.appendChild(txt);
        hintEl.appendChild(btn);
        hintEl.style.display = 'flex';
    }

    async _checkApplicationCredit() {
        if (window.__CP_MEMBER_MODE) return;
        const emailEl = document.getElementById('email');
        const noticeEl = document.getElementById('creditNotice');
        const textEl = document.getElementById('creditNoticeText');
        const cbEl = document.getElementById('applyCreditCheckbox');
        const email = (emailEl?.value || '').trim().toLowerCase();

        if (!email || !email.includes('@') || !window.CP_CONFIG?.SUPABASE_URL || !window.CP_CONFIG?.SUPABASE_ANON_KEY) {
            this.state.availableCredit = null;
            if (noticeEl) noticeEl.style.display = 'none';
            if (cbEl) cbEl.checked = false;
            this._updateTotalFeeDisplay();
            return;
        }

        try {
            const url = window.CP_CONFIG.SUPABASE_URL.replace(/\/$/, '') + '/rest/v1/rpc/check_available_application_credit';
            const res = await fetch(url, {
                method: 'POST',
                headers: {
                    'Content-Type': 'application/json',
                    'apikey': window.CP_CONFIG.SUPABASE_ANON_KEY,
                    'Authorization': 'Bearer ' + window.CP_CONFIG.SUPABASE_ANON_KEY,
                },
                body: JSON.stringify({ p_email: email }),
            });
            if (!res.ok) return;
            const data = await res.json();
            if (data && data.has_credit && Number(data.remaining_credits) > 0) {
                this.state.availableCredit = data;
                if (noticeEl) noticeEl.style.display = 'flex';
                this._renderCreditNoticeText();
                if (cbEl && !cbEl.dataset.userTouched) {
                    cbEl.checked = true;
                    cbEl.addEventListener('click', () => { cbEl.dataset.userTouched = '1'; }, { once: true });
                }
            } else {
                this.state.availableCredit = null;
                if (noticeEl) noticeEl.style.display = 'none';
                if (cbEl) cbEl.checked = false;
            }
        } catch (err) {
            console.warn('[CP] Credit check non-fatal:', err);
        }
        this._updateTotalFeeDisplay();
    }

    _renderCreditNoticeText() {
        const textEl = document.getElementById('creditNoticeText');
        const data = this.state.availableCredit;
        if (!textEl || !data || !data.has_credit || !(Number(data.remaining_credits) > 0)) return;
        const lang = this.state.language || 'en';
        const rem = Number(data.remaining_credits);
        const tot = Number(data.total_credits) || 2;
        const expStr = data.expires_at
            ? new Date(data.expires_at).toLocaleDateString(lang === 'es' ? 'es-US' : 'en-US')
            : '';
        if (lang === 'es') {
            const orig = data.original_app_id || 'una solicitud anterior';
            textEl.textContent = `Tiene ${rem} de ${tot} crédito(s) reutilizable(s) de solicitud disponible(s) (de ${orig}${expStr ? `, vence el ${expStr}` : ''}).`;
        } else {
            const orig = data.original_app_id || 'prior application';
            textEl.textContent = `You have ${rem} of ${tot} reusable application credit(s) remaining (from ${orig}${expStr ? `, expires ${expStr}` : ''}).`;
        }
    }

    _updateTotalFeeDisplay() {
        const lang = this.state.language || 'en';
        const feeSummary = this._calculateHouseholdFee();
        const total = feeSummary.totalFee;
        const creditApplied = feeSummary.creditApplied;

        const feeTitle = document.querySelector('[data-i18n="feeTitle"]');
        const feeAmount = document.querySelector('.fee-amount');
        const feeDesc = document.getElementById('feeBreakdownDesc');
        const breakdownEl = document.getElementById('feeBreakdownContainer');
        const jurEl = document.getElementById('jurisdictionFeeNotice');
        const step1Preview = document.getElementById('step1FeePreview');

        if (feeTitle) {
            if (lang === 'es') {
                feeTitle.textContent = creditApplied
                    ? 'Tarifa de Solicitud: $0.00 (Crédito Aplicado)'
                    : (feeSummary.additionalCount > 0 ? `Tarifa de Evaluación del Hogar: $${total.toFixed(2)}` : `Tarifa de Solicitud: $${total.toFixed(2)}`);
            } else {
                feeTitle.textContent = creditApplied
                    ? 'Application Fee: $0.00 (Credit Applied)'
                    : (feeSummary.additionalCount > 0 ? `Household Application Fee: $${total.toFixed(2)}` : `Application Fee: $${total.toFixed(2)}`);
            }
        }
        if (feeAmount) {
            feeAmount.textContent = `$${total.toFixed(0)}`;
            feeAmount.style.display = '';
        }
        if (feeDesc) {
            if (creditApplied) {
                feeDesc.textContent = lang === 'es'
                    ? 'Su crédito de reaplicación está seleccionado — no se cobrará tarifa por esta solicitud.'
                    : 'Your reapplication credit is selected — no application fee will be charged for this submission.';
            } else if (feeSummary.additionalCount > 0) {
                feeDesc.textContent = lang === 'es'
                    ? 'Desglose del hogar antes de iniciar la verificación. Nuestro equipo de arrendamiento le enviará las instrucciones de pago después de enviar.'
                    : 'Household total before screening begins. Our leasing team will follow up with payment instructions after you submit.';
            } else {
                feeDesc.textContent = lang === 'es'
                    ? 'Requerida antes de iniciar la verificación. Nuestro equipo de arrendamiento le enviará las instrucciones de pago después de enviar su solicitud.'
                    : 'Required before screening begins. Our leasing team will follow up with payment instructions after your application is submitted.';
            }
        }

        if (breakdownEl) {
            const rowsHtml = feeSummary.feeBreakdown.map(item => {
                const freeBadge = item.included_free
                    ? `<span class="fee-badge-free">${lang === 'es' ? 'INCLUIDO / GRATIS' : 'INCLUDED / FREE'}</span>`
                    : '';
                return this._html`<div class="fee-breakdown-row">
                    <div class="fee-breakdown-row-left">
                        <strong>${item.name}</strong>
                        <span>(${item.role_label})</span>
                        ${this._safeHtml(freeBadge)}
                    </div>
                    <strong>$${item.fee.toFixed(0)}</strong>
                </div>`;
            }).join('');
            this._setTrustedHtml(breakdownEl, rowsHtml);
        }

        if (jurEl) {
            if (feeSummary.jurisdictionFeeNote) {
                jurEl.style.display = 'block';
                jurEl.textContent = feeSummary.jurisdictionFeeNote;
            } else {
                jurEl.style.display = 'none';
                jurEl.textContent = '';
            }
        }

        if (step1Preview) {
            const lines = feeSummary.feeBreakdown.map(item => {
                const freePill = item.included_free
                    ? ` <span class="fee-badge-free">${lang === 'es' ? 'INCLUIDO / GRATIS' : 'INCLUDED / FREE'}</span>`
                    : '';
                return this._html`<div class="fee-breakdown-row" style="background:#f8fafc;">
                    <div class="fee-breakdown-row-left">
                        <span>${item.name} — ${item.role_label}</span>${this._safeHtml(freePill)}
                    </div>
                    <strong>$${item.fee.toFixed(0)}</strong>
                </div>`;
            }).join('');
            const jurLine = feeSummary.jurisdictionFeeNote
                ? this._html`<div class="jurisdiction-fee-notice" style="margin-top:8px;">${feeSummary.jurisdictionFeeNote}</div>`
                : '';
            const policyHint = creditApplied
                ? (lang === 'es' ? 'Crédito de reaplicación seleccionado en el Paso 6 ($0 a pagar ahora). Desmárquelo en el Paso 6 si prefiere pagar la tarifa estándar de $50/adulto.' : 'Reapplication credit auto-selected on Step 6 ($0 due now). Uncheck it on Step 6 if you prefer to pay the standard $50/adult fee.')
                : (lang === 'es' ? 'Tarifa del hogar: $50 por cada solicitante adulto, co-solicitante, garante o co-firmante.' : 'Household policy: $50 per adult applicant, co-applicant, guarantor, or co-signer.');
            const pillText = creditApplied ? (lang === 'es' ? 'Total: $0 (Crédito)' : 'Total: $0 (Credit Applied)') : `Total: ${total.toFixed(0)}`;
            this._setTrustedHtml(step1Preview, this._html`
                <div class="step1-fee-preview-head">
                    <span><i class="fas fa-receipt" style="color:var(--secondary);margin-right:6px;"></i>${lang === 'es' ? 'Desglose de Tarifa de Evaluación' : 'Screening Fee Breakdown'}</span>
                    <span class="step1-fee-total-pill">${pillText}</span>
                </div>
                <div style="font-size:12px;color:#475569;margin-bottom:8px;">${policyHint}</div>
                <div style="display:flex;flex-direction:column;gap:4px;">${this._safeHtml(lines)}</div>
                ${this._safeHtml(jurLine)}
            `);
        }

        if (typeof this._renderHouseholdPaymentPreview === 'function') {
            this._renderHouseholdPaymentPreview(feeSummary);
        }
    }

    generateApplicationSummary() {
        const summaryContainer = document.getElementById('applicationSummary');
        const finBox = document.getElementById('householdFinancialStrengthBox');
        if (!summaryContainer) return;

        if (window.__CP_MEMBER_MODE && typeof this._memberSummaryOverride === 'function') {
            if (finBox) finBox.style.display = 'none';
            this._memberSummaryOverride(summaryContainer);
            return;
        }

        if (!window.__CP_MEMBER_MODE) {
            this._syncCoApplicantsJson();
            this._updateTotalFeeDisplay();
        }
        const lang = this.state.language || 'en';
        const data = this.getAllFormData();
        Object.keys(data).forEach(key => {
            if (Array.isArray(data[key])) {
                data[key] = data[key].join(', ');
            }
        });

        const t = this.getTranslations();
        const ssnMode = this._getPrimarySsnMode();
        const ssnRaw = (document.getElementById('ssn')?.value || '').replace(/\D/g, '');
        let maskedPrimarySsn;
        if (ssnMode === 'alternative_id') {
            maskedPrimarySsn = lang === 'es' ? 'Identificación oficial alternativa' : 'Alternative Gov ID (No SSN)';
        } else if (ssnRaw.length >= 4) {
            maskedPrimarySsn = `•••-••-${ssnRaw.slice(-4)}`;
        } else if (window.__CP_MEMBER_MODE && this._hasSsnOnFile) {
            maskedPrimarySsn = this._ssnLast4 ? `•••-••-${this._ssnLast4}` : (lang === 'es' ? 'En archivo (protegido)' : 'On file (encrypted)');
        } else {
            maskedPrimarySsn = (lang === 'es' ? 'No proporcionado' : 'Not provided');
        }

        const fin = this._calculateHouseholdFinancials();
        if (finBox && window.__CP_MEMBER_MODE) {
            finBox.style.display = 'none';
        } else if (finBox) {
            finBox.style.display = 'block';
            const rentText = lang === 'es' ? 'Ingreso combinado de ocupantes' : 'Occupants only (guarantors excluded)';
            const supportRatioText = lang === 'es' ? 'Ocupantes + garantes/co-firmantes' : 'Household + guarantor/co-signer';

            finBox.innerHTML = '';
            this._setTrustedHtml(finBox, this._html`
                <h4><i class="fas fa-balance-scale" style="color:var(--secondary);"></i> ${lang === 'es' ? 'Solidez Financiera y Ocupación del Hogar' : 'Household Financial Strength & Occupancy'}</h4>
                <div class="financial-metrics-grid">
                    <div class="financial-metric-tile">
                        <div class="financial-metric-label">${lang === 'es' ? 'Solicitante Principal' : 'Primary Applicant Income'}</div>
                        <div class="financial-metric-val">$${fin.primaryMonthlyIncome.toLocaleString('en-US')}/mo</div>
                        <div class="financial-metric-sub">${lang === 'es' ? 'Adulto ocupante #1' : 'Occupying adult #1'}</div>
                    </div>
                    <div class="financial-metric-tile">
                        <div class="financial-metric-label">${lang === 'es' ? 'Co-Solicitantes Ocupantes' : 'Occupying Co-Applicant Income'}</div>
                        <div class="financial-metric-val">$${fin.coApplicantMonthlyIncome.toLocaleString('en-US')}/mo</div>
                        <div class="financial-metric-sub">${fin.coApplicantCount} ${lang === 'es' ? 'co-solicitante(s) ocupante(s)' : 'occupying co-applicant(s)'}</div>
                    </div>
                    <div class="financial-metric-tile financial-metric-tile--highlight">
                        <div class="financial-metric-label">${lang === 'es' ? 'Ingreso del Hogar (Solo Ocupantes)' : 'Household Income (Occupants Only)'}</div>
                        <div class="financial-metric-val">$${fin.householdMonthlyIncome.toLocaleString('en-US')}/mo</div>
                        <div class="financial-metric-sub">${fin.occupyingAdultCount} ${lang === 'es' ? 'adultos ocupantes' : 'occupying adults'} · ${rentText}</div>
                    </div>
                    <div class="financial-metric-tile financial-metric-tile--support">
                        <div class="financial-metric-label">${lang === 'es' ? 'Apoyo de Garante(s) (Separado)' : 'Guarantor Support (Non-Occupying)'}</div>
                        <div class="financial-metric-val">$${fin.guarantorMonthlyIncome.toLocaleString('en-US')}/mo</div>
                        <div class="financial-metric-sub">${fin.guarantorCount} ${lang === 'es' ? 'garante(s) — no infla ocupantes' : 'guarantor(s) — excluded from occupancy'}</div>
                    </div>
                    <div class="financial-metric-tile financial-metric-tile--support">
                        <div class="financial-metric-label">${lang === 'es' ? 'Apoyo de Co-Firmante(s) (Separado)' : 'Co-Signer Support (Separate)'}</div>
                        <div class="financial-metric-val">$${fin.coSignerMonthlyIncome.toLocaleString('en-US')}/mo</div>
                        <div class="financial-metric-sub">${fin.coSignerCount} ${lang === 'es' ? 'co-firmante(s)' : 'co-signer(s)'}</div>
                    </div>
                    <div class="financial-metric-tile">
                        <div class="financial-metric-label">${lang === 'es' ? 'Respaldo Financiero Total' : 'Total Financial Support Available'}</div>
                        <div class="financial-metric-val">$${fin.totalFinancialSupport.toLocaleString('en-US')}/mo</div>
                        <div class="financial-metric-sub">${supportRatioText}</div>
                    </div>
                </div>
            `);
        }

        const groups = [
            { id: 1, name: t.summaryPropertyApplicant, fields: [
                'Property Address', 'Requested Move-in Date', 'Desired Lease Term',
                'First Name', 'Middle Name', 'Last Name', 'Email',
                'Phone', 'Secondary Phone', 'DOB'
            ]},
            { id: 2, name: t.summaryResidency, fields: [
                'Housing Status', 'Current Address', 'Residency Duration', 'Current Rent Amount',
                'Reason for leaving', 'Current Landlord Name', 'Landlord Phone', 'Landlord Phone Ext',
                'Previous Housing Status', 'Previous Address', 'Previous Residency Duration', 'Previous Landlord Name', 'Previous Landlord Phone'
            ]},
            { id: 2, name: t.summaryOccupancy, fields: [
                'Total Occupants', 'Additional Occupants',
                'Has Vehicle', 'Vehicle Make', 'Vehicle Model', 'Vehicle Year', 'Vehicle License Plate'
            ]},
            { id: 3, name: t.summaryEmployment, fields: [
                'Employment Status', 'Employer', 'Employer Address', 'Job Title',
                'Employment Start Date', 'Employment Duration',
                'Supervisor Name', 'Supervisor Phone', 'Monthly Income', 'Other Income'
            ]},
            { id: 5, name: t.summaryFinancial, fields: [
                'SSN Mode', 'SSN', 'Government ID Type',
                'Ever Evicted', 'Has Bankruptcy', 'Bankruptcy Explanation',
                'Has Criminal History', 'Criminal History Explanation',
                'Reference 1 Name', 'Reference 1 Phone', 'Reference 1 Relationship',
                'Reference 2 Name', 'Reference 2 Phone', 'Reference 2 Relationship',
                'Emergency Contact Name', 'Emergency Contact Phone', 'Emergency Contact Relationship'
            ]},
            { id: 5, name: t.summaryPayment, fields: [
                'Preferred Contact Method', 'Preferred Time', 'Preferred Time Specific',
                'Primary Payment Method',
                'Alternative Payment Method',
                'Third Choice Payment Method',
                'Household Payment Mode',
                'Fee Payer Role',
                'Fee Payer Name',
                'Fee Payer Email'
            ]}
        ];

        const curHousing = String(data['Housing Status'] || '').trim();
        const prevHousing = String(data['Previous Housing Status'] || '').trim();
        const empStatusVal = String(data['Employment Status'] || '').trim();

        const dynamicLabelMap = {};
        if (curHousing === 'Mortgage') {
            dynamicLabelMap['Current Rent Amount'] = lang === 'es' ? 'Pago Mensual de Hipoteca' : 'Current Monthly Mortgage Payment';
            dynamicLabelMap['Current Landlord Name'] = lang === 'es' ? 'Banco / Administrador de Hipoteca' : 'Mortgage Lender / Servicer';
            dynamicLabelMap['Landlord Phone'] = lang === 'es' ? 'Teléfono del Banco / Entidad' : 'Lender / Servicer Phone';
        } else if (curHousing === 'First-Time Renter') {
            dynamicLabelMap['Current Rent Amount'] = lang === 'es' ? 'Aporte Mensual de Vivienda' : 'Monthly Housing Contribution';
            dynamicLabelMap['Reason for leaving'] = lang === 'es' ? 'Motivo de Mudanza' : 'Reason for Moving';
        } else if (curHousing === 'Living with Family') {
            dynamicLabelMap['Current Rent Amount'] = lang === 'es' ? 'Aporte Mensual de Vivienda' : 'Monthly Housing Contribution';
            dynamicLabelMap['Current Landlord Name'] = lang === 'es' ? 'Anfitrión / Familiar' : 'Host / Family Member';
            dynamicLabelMap['Landlord Phone'] = lang === 'es' ? 'Teléfono del Anfitrión' : 'Host Phone';
            dynamicLabelMap['Reason for leaving'] = lang === 'es' ? 'Motivo de Mudanza' : 'Reason for Moving';
        } else if (curHousing === 'Other') {
            dynamicLabelMap['Current Rent Amount'] = lang === 'es' ? 'Costo Mensual de Vivienda' : 'Monthly Housing Cost';
            dynamicLabelMap['Current Landlord Name'] = lang === 'es' ? 'Contacto de Propiedad' : 'Property Contact';
            dynamicLabelMap['Landlord Phone'] = lang === 'es' ? 'Teléfono de Contacto' : 'Contact Phone';
        }
        if (curHousing === 'Own' || curHousing === 'Mortgage') {
            dynamicLabelMap['Reason for leaving'] = lang === 'es' ? 'Motivo de Mudanza' : 'Reason for Moving';
        }
        if (prevHousing === 'Living with Family') {
            dynamicLabelMap['Previous Landlord Name'] = lang === 'es' ? 'Anfitrión / Familiar Anterior' : 'Previous Host / Family Member';
            dynamicLabelMap['Previous Landlord Phone'] = lang === 'es' ? 'Teléfono del Anfitrión Anterior' : 'Previous Host Phone';
        } else if (prevHousing === 'Other') {
            dynamicLabelMap['Previous Landlord Name'] = lang === 'es' ? 'Contacto Anterior' : 'Previous Property Contact';
            dynamicLabelMap['Previous Landlord Phone'] = lang === 'es' ? 'Teléfono Anterior' : 'Previous Contact Phone';
        }
        if (empStatusVal === 'Self-employed') {
            dynamicLabelMap['Employer'] = lang === 'es' ? 'Nombre del Negocio' : 'Business / Trade Name';
            dynamicLabelMap['Employer Address'] = lang === 'es' ? 'Dirección del Negocio' : 'Business Address';
            dynamicLabelMap['Job Title'] = lang === 'es' ? 'Rol / Ocupación' : 'Role / Occupation';
            dynamicLabelMap['Employment Start Date'] = lang === 'es' ? 'Inicio del Negocio' : 'Business Start Date';
            dynamicLabelMap['Employment Duration'] = lang === 'es' ? 'Tiempo en el Negocio' : 'Time in Business';
            dynamicLabelMap['Monthly Income'] = lang === 'es' ? 'Ingreso Bruto del Negocio' : 'Gross Monthly Business Income';
        } else if (empStatusVal === 'Retired') {
            dynamicLabelMap['Employer'] = lang === 'es' ? 'Fuente de Jubilación / Pensión' : 'Retirement / Pension Source';
            dynamicLabelMap['Employer Address'] = lang === 'es' ? 'Dirección de Ex Empleador / Agencia' : 'Former Employer / Agency Address';
            dynamicLabelMap['Job Title'] = lang === 'es' ? 'Cargo Anterior' : 'Former Job Title';
            dynamicLabelMap['Employment Start Date'] = lang === 'es' ? 'Fecha de Retiro' : 'Retirement Start Date';
            dynamicLabelMap['Employment Duration'] = lang === 'es' ? 'Años Retirado' : 'Years Retired';
            dynamicLabelMap['Monthly Income'] = lang === 'es' ? 'Ingreso Mensual de Jubilación' : 'Monthly Retirement / Benefit Income';
        } else if (empStatusVal === 'Student') {
            dynamicLabelMap['Employer'] = lang === 'es' ? 'Escuela / Institución' : 'School / Institution Name';
            dynamicLabelMap['Employer Address'] = lang === 'es' ? 'Dirección de la Institución' : 'Institution Address';
            dynamicLabelMap['Job Title'] = lang === 'es' ? 'Programa / Campo de Estudio' : 'Program / Field of Study';
            dynamicLabelMap['Employment Start Date'] = lang === 'es' ? 'Fecha de Inicio' : 'Enrollment Start Date';
            dynamicLabelMap['Employment Duration'] = lang === 'es' ? 'Años en la Institución' : 'Years at Institution';
            dynamicLabelMap['Monthly Income'] = lang === 'es' ? 'Ingreso / Ayuda / Apoyo Mensual' : 'Monthly Income / Aid / Support';
        } else if (empStatusVal === 'Unemployed') {
            dynamicLabelMap['Monthly Income'] = lang === 'es' ? 'Asistencia / Desempleo / Ahorros' : 'Monthly Assistance / Savings Draw';
        }

        const ssnModeDisplayMap = {
            last4: lang === 'es' ? 'Últimos 4 dígitos del SSN' : 'Last 4 Digits of SSN',
            alternative_id: lang === 'es' ? 'Identificación oficial alternativa' : 'Alternative Gov ID (No SSN)',
            full: lang === 'es' ? 'Últimos 4 dígitos del SSN' : 'Last 4 Digits of SSN',
        };

        let summaryHtml = '';
        groups.forEach(group => {
            let groupFieldsHtml = '';
            group.fields.forEach(field => {
                let value = data[field];
                if (field === 'SSN') value = maskedPrimarySsn;
                if (field === 'SSN Mode' && value) value = ssnModeDisplayMap[value] || value;
                if (value !== undefined && value !== null && String(value).trim() !== '') {
                    const displayLabel = dynamicLabelMap[field] || field;
                    groupFieldsHtml += this._html`
                        <div class="summary-item">
                            <div class="summary-label">${displayLabel}</div>
                            <div class="summary-value">${value}</div>
                        </div>`;
                }
            });

            if (groupFieldsHtml) {
                summaryHtml += this._html`
                    <div class="summary-group" data-section-id="${group.id}" role="button" tabindex="0" aria-label="Edit ${group.name}" title="Tap to edit this section">
                        <div class="summary-header">
                            <span>${group.name}</span>
                            <span class="summary-edit-btn" aria-hidden="true">
                                <i class="fas fa-pencil-alt"></i> ${t.editSection}
                            </span>
                        </div>
                        <div class="summary-content">
                            ${this._safeHtml(groupFieldsHtml)}
                        </div>
                    </div>`;
            }
        });

        // Dynamic Household Members / Supporters summary group
        const coList = window.__CP_MEMBER_MODE ? [] : this._collectCoApplicants();
        if (coList.length > 0) {
            const feeCalc = this._calculateHouseholdFee(coList);
            const feeMap = new Map((feeCalc.feeBreakdown || []).map(f => [f.applicant_index, f]));
            let coHtml = '';
            coList.forEach((ca, idx) => {
                const type = this._normalizeApplicantType(ca.applicant_type || ca.role, false);
                const method = this._normalizeSubmissionMethod(ca.submission_method);
                const feeItem = feeMap.get(idx + 1);
                const feeLabel = feeItem
                    ? (feeItem.included_free ? (lang === 'es' ? '$0 (Gratis)' : '$0 (Free)') : `$${feeItem.fee.toFixed(0)}`)
                    : '$50';
                const methodLabel = method === 'invited'
                    ? (lang === 'es' ? 'Enlace privado (pendiente de completar)' : 'Private self-complete link (pending)')
                    : (lang === 'es' ? 'Completado y autorizado por el solicitante principal (sin enlace privado)' : 'Completed & authorized by primary applicant (no private link required)');
                const caDigits = String(ca.ssn || '').replace(/\D/g, '');
                let caMasked;
                if (method === 'invited') {
                    caMasked = lang === 'es' ? 'Completado vía enlace privado' : 'Completed via private link';
                } else if (ca.ssn_mode === 'alternative_id') {
                    caMasked = ca.government_id_type ? `Alt ID (${ca.government_id_type})` : 'Alternative Gov ID';
                } else {
                    caMasked = caDigits.length >= 4 ? `•••-••-${caDigits.slice(-4)}` : 'Pending';
                }
                const caHasIncome = ca.monthly_income !== '' && ca.monthly_income !== null && ca.monthly_income !== undefined;
                const detailLine = method === 'invited'
                    ? (lang === 'es' ? 'Ingresos y verificación se enviarán por enlace privado' : 'Financial details & documents will be submitted via private link')
                    : [
                        ca.employer || ca.employment_status || '—',
                        caHasIncome ? `$${ca.monthly_income}/mo` : '',
                        ca.housing_status ? `Housing: ${ca.housing_status}` : ''
                      ].filter(Boolean).join(' · ');

                coHtml += this._html`
                    <div class="summary-item">
                        <div class="summary-label">#${idx + 2} · ${this._getRoleDisplayLabel(type, lang)}</div>
                        <div class="summary-value">${[ca.first_name, ca.last_name].filter(Boolean).join(' ')} — ${ca.email} · <strong>${feeLabel}</strong></div>
                    </div>
                    <div class="summary-item">
                        <div class="summary-label">${lang === 'es' ? 'Método' : 'Submission'}</div>
                        <div class="summary-value">${methodLabel}</div>
                    </div>
                    <div class="summary-item">
                        <div class="summary-label">${method === 'invited' ? 'DOB / SSN' : 'DOB / SSN / Fin.'}</div>
                        <div class="summary-value">${method === 'invited' ? caMasked : `${ca.dob || '—'} · ${caMasked} · ${detailLine}`}</div>
                    </div>`;
            });
            summaryHtml += this._html`
                <div class="summary-group" data-section-id="4" role="button" tabindex="0" aria-label="Edit Additional Applicants" title="Tap to edit">
                    <div class="summary-header">
                        <span>${t.summaryCoApplicant || 'Additional Household Members'} (${coList.length})</span>
                        <span class="summary-edit-btn" aria-hidden="true">
                            <i class="fas fa-pencil-alt"></i> ${t.editSection}
                        </span>
                    </div>
                    <div class="summary-content">
                        ${this._safeHtml(coHtml)}
                    </div>
                </div>`;
        }

        this._setTrustedHtml(summaryContainer, summaryHtml);
        summaryContainer.querySelectorAll('.summary-group[data-section-id]').forEach(groupEl => {
            const sectionId = parseInt(groupEl.dataset.sectionId, 10);
            if (!sectionId) return;
            groupEl.addEventListener('click', () => this.goToSection(sectionId));
            groupEl.addEventListener('keydown', (event) => {
                if (event.key === 'Enter' || event.key === ' ') {
                    event.preventDefault();
                    this.goToSection(sectionId);
                }
            });
        });
        this._renderPreSubmitChecklist();
    }

    _renderPreSubmitChecklist() {
        const box = document.getElementById('preSubmitChecklist');
        if (!box) return;
        const lang = this.state.language || 'en';
        let items;
        if (typeof this._memberChecklistItems === 'function') {
            items = this._memberChecklistItems(lang);
        } else {
            const hasName = Boolean((document.getElementById('firstName')?.value || '').trim() && (document.getElementById('lastName')?.value || '').trim());
            const hasAddr = Boolean((document.getElementById('currentAddress')?.value || '').trim());
            const incomeRaw = String(document.getElementById('monthlyIncome')?.value || '').trim();
            const docCount = (this._uploadedFiles?.length || 0) + (this._memberServerDocs?.length || 0);
            const feeTxt = document.querySelector('.fee-info h4')?.textContent || (lang === 'es' ? 'Tarifa: $50 / adulto' : 'Fee: $50 / adult');
            items = [
                {
                    kind: hasName ? 'ok' : 'warn',
                    title: lang === 'es' ? 'Datos Personales' : 'Personal Info',
                    sub: hasName ? (lang === 'es' ? 'Completado' : 'Completed') : (lang === 'es' ? 'Revisar Paso 1' : 'Check Step 1'),
                },
                {
                    kind: hasAddr ? 'ok' : 'warn',
                    title: lang === 'es' ? 'Residencia Actual' : 'Current Address',
                    sub: hasAddr ? (lang === 'es' ? 'Completado' : 'Completed') : (lang === 'es' ? 'Revisar Paso 2' : 'Check Step 2'),
                },
                {
                    kind: incomeRaw ? 'ok' : 'info',
                    title: lang === 'es' ? 'Ingresos' : 'Income Details',
                    sub: incomeRaw ? `$${Number(incomeRaw.replace(/[^0-9.]/g, '') || 0).toLocaleString('en-US')}/mo` : (lang === 'es' ? 'Revisar si aplica' : 'Verify if applicable'),
                },
                {
                    kind: docCount > 0 ? 'ok' : 'info',
                    title: lang === 'es' ? 'Documentos' : 'Documents',
                    sub: docCount > 0
                        ? (lang === 'es' ? `${docCount} archivo(s) listo(s)` : `${docCount} file(s) attached`)
                        : (lang === 'es' ? 'Opcional — acelera revisión' : 'Optional — upload now or later'),
                },
                {
                    kind: 'info',
                    title: lang === 'es' ? 'Tarifa de Solicitud' : 'Application Fee',
                    sub: feeTxt.replace(/^Application Fee:\s*/i, '').replace(/^Tarifa de Solicitud:\s*/i, '') || '$50 / adult',
                },
            ];
        }
        const heading = document.createElement('h4');
        heading.appendChild(this._icon('fas fa-clipboard-check'));
        heading.appendChild(document.createTextNode(lang === 'es' ? 'Antes de Enviar' : 'Before You Submit'));
        const grid = document.createElement('div');
        grid.className = 'pre-submit-checklist-grid';
        items.forEach((it) => {
            const tile = document.createElement('div');
            tile.className = `psc-item is-${it.kind || 'info'}`;
            const iconCls = it.kind === 'ok'
                ? 'fas fa-check-circle'
                : (it.kind === 'warn' ? 'fas fa-exclamation-triangle' : 'fas fa-info-circle');
            tile.appendChild(this._icon(iconCls));
            const txt = document.createElement('div');
            const strong = document.createElement('strong');
            strong.textContent = it.title;
            const sub = document.createElement('span');
            sub.textContent = it.sub;
            txt.append(strong, sub);
            tile.appendChild(txt);
            grid.appendChild(tile);
        });
        box.replaceChildren(heading, grid);
        box.style.display = 'block';
    }

    // ================================================================
    // DEV / TEST — Fill helpers
    // ================================================================
    _generateValidTestSsn(seedOffset = 0) {
        const n = 1001 + (Math.floor(Math.random() * 7999) + seedOffset) % 7999;
        return String(n).padStart(4, '0');
    }

    _devFillAll() {
        const pick = arr => arr[Math.floor(Math.random() * arr.length)];
        const rand = (min, max) => Math.floor(Math.random() * (max - min + 1)) + min;

        const firstNames = ['James', 'Alicia', 'Marcus', 'Priya', 'Derek', 'Fatima', 'Carlos', 'Mei', 'Jordan', 'Aisha'];
        const lastNames  = ['Williams', 'Nguyen', 'Thompson', 'Patel', 'Robinson', 'Johnson', 'Garcia', 'Lee', 'Davis', 'Wilson'];
        const streets    = ['Oak Street', 'Maple Avenue', 'Vine Court', 'Hillcrest Drive', 'Lakeview Blvd', 'Elm Way', 'Summit Road'];
        const cities     = ['Detroit, MI', 'Ann Arbor, MI', 'Sterling Heights, MI', 'Warren, MI', 'Dearborn, MI'];
        const employers  = ['Stellantis', 'Ford Motor Company', 'Trinity Health', 'DTE Energy', 'Ally Financial', 'Wayne County Govt', 'Amazon Fulfillment'];
        const titles     = ['Project Manager', 'Software Engineer', 'Registered Nurse', 'Operations Analyst', 'Account Executive', 'Financial Advisor'];
        const supNames   = ['Sandra Kim', 'Robert Owens', 'Lisa Tran', 'Kevin Morris', 'Angela Brown'];
        const landlords  = ['Jim Harrington', 'Patricia Moss', 'David Chen', 'Sunrise Property Mgmt', 'Metro Rentals LLC'];
        const makes      = ['Toyota', 'Honda', 'Ford', 'Chevrolet', 'Nissan'];
        const models     = ['Camry', 'Accord', 'F-150', 'Malibu', 'Altima'];

        const fn = pick(firstNames);
        const ln = pick(lastNames);
        const fn2 = pick(firstNames.filter(n => n !== fn));
        const ln2 = pick(lastNames.filter(n => n !== ln));
        const city = pick(cities);
        const employer = pick(employers);
        const income = rand(3200, 8500);
        const rent = rand(1100, 2200);
        const apt = rand(1, 4);
        const unit = rand(100, 999);
        const plate = String.fromCharCode(65 + rand(0,25)) + String.fromCharCode(65 + rand(0,25)) + rand(10, 99) + String.fromCharCode(65 + rand(0,25)) + String.fromCharCode(65 + rand(0,25));
        const yrs = rand(2, 5);
        const mos = rand(0, 11);
        const empYrs = rand(1, 6);
        const dob = `${rand(1975, 1999)}-${String(rand(1,12)).padStart(2,'0')}-${String(rand(1,28)).padStart(2,'0')}`;
        const ssn = this._generateValidTestSsn(rand(1, 150));

        const moveIn = new Date();
        moveIn.setDate(moveIn.getDate() + rand(20, 60));
        const pad = n => String(n).padStart(2, '0');
        const moveInStr = `${moveIn.getFullYear()}-${pad(moveIn.getMonth()+1)}-${pad(moveIn.getDate())}`;

        const d   = (id, v) => { const el = document.getElementById(id); if (el) el.value = v; };
        const chk = (id, c) => { const el = document.getElementById(id); if (el) el.checked = c; };
        const sel = (id, v) => { const el = document.getElementById(id); if (el) { el.value = v; el.dispatchEvent(new Event('change')); } };
        const fire = id => { const el = document.getElementById(id); if (el) { el.dispatchEvent(new Event('input')); el.dispatchEvent(new Event('change')); } };

        // ── Step 1 (Section A) ──
        if (!document.getElementById('propertyAddress').value) {
            d('propertyAddress', `${rand(100, 9999)} ${pick(streets)}, ${city} ${rand(48000, 48399)}`);
        }
        d('requestedMoveIn', moveInStr);
        sel('desiredLeaseTerm', pick(['12 months', '12 months', '6 months', '24 months']));
        d('firstName', fn);
        d('lastName', ln);
        d('email', `${fn.toLowerCase()}.${ln.toLowerCase()}${rand(10,99)}@testmail.example`);
        d('dob', dob);
        d('phone', `(${rand(313,989)}) ${rand(200,999)}-${rand(1000,9999)}`);

        // ── Step 2 (Section B) ──
        sel('housingStatus', 'Rent');
        d('currentAddress', `${rand(100,9999)} ${pick(streets)}, Apt ${apt}${unit}, ${city} ${rand(48000,48399)}`);
        d('residencyStart', `${yrs} year${yrs !== 1 ? 's' : ''} ${mos > 0 ? mos + ' month' + (mos !== 1 ? 's' : '') : ''}`.trim());
        fire('residencyStart');
        d('rentAmount', String(rent));
        d('landlordName', pick(landlords));
        d('landlordPhone', `(${rand(248,586)}) ${rand(200,999)}-${rand(1000,9999)}`);
        const rl = document.getElementById('reasonLeaving');
        if (rl) rl.value = pick([
            'Relocating for a new job opportunity.',
            'Looking for a larger space for my family.',
            'Seeking a quieter neighborhood.',
            'Landlord is selling the property.',
        ]);
        d('totalOccupants', String(rand(1, 3)));
        const vToggle = document.querySelector('input[name="Has Vehicle"][value="Yes"]');
        if (vToggle) { vToggle.checked = true; vToggle.dispatchEvent(new Event('change')); }
        setTimeout(() => {
            d('vehicleMake', pick(makes));
            d('vehicleModel', pick(models));
            d('vehicleYear', String(rand(2015, 2024)));
            d('vehiclePlate', plate);
        }, 80);

        // ── Step 3 (Section C) ──
        sel('employmentStatus', 'Full-time');
        d('employer', employer);
        d('employerAddress', `${rand(100, 9999)} Commerce Dr, ${city} ${rand(48000, 48399)}`);
        d('jobTitle', pick(titles));
        d('employmentStartDate', `${new Date().getFullYear() - empYrs}-03-01`);
        d('employmentDuration', `${empYrs} year${empYrs !== 1 ? 's' : ''}`);
        d('supervisorName', pick(supNames));
        d('supervisorPhone', `(${rand(248,586)}) ${rand(200,999)}-${rand(1000,9999)}`);
        d('monthlyIncome', String(income));
        fire('monthlyIncome');

        // ── Step 5 (Section E: Identity, Disclosures, References & Contact Prefs) ──
        chk('ssnModeLast4', true);
        fire('ssnModeLast4');
        d('ssn', ssn);
        sel('governmentIdType', "Driver's License");
        d('governmentIdNumber', `DL-${rand(100000, 999999)}`);
        chk('evictedNo', true);
        chk('bankruptcyNo', true);
        fire('bankruptcyNo');
        chk('criminalNo', true);
        fire('criminalNo');
        d('ref1Name', pick(firstNames) + ' ' + pick(lastNames));
        d('ref1Phone', `(${rand(313,586)}) ${rand(200,999)}-${rand(1000,9999)}`);
        d('ref1Relationship', pick(['Former Landlord', 'Employer', 'Coworker', 'Friend']));
        d('ref2Name', pick(firstNames) + ' ' + pick(lastNames));
        d('ref2Phone', `(${rand(313,586)}) ${rand(200,999)}-${rand(1000,9999)}`);
        d('ref2Relationship', pick(['Coworker', 'Family Friend', 'Neighbor', 'Employer']));
        d('emergencyName', fn2 + ' ' + ln2);
        d('emergencyPhone', `(${rand(313,734)}) ${rand(200,999)}-${rand(1000,9999)}`);
        d('emergencyRelationship', pick(['Sibling', 'Parent', 'Spouse', 'Friend']));
        chk('contactMethodEmail', true);
        chk('timeMorning', true);
        chk('timeAfternoon', true);
        sel('primaryPaymentMethod', 'Cash App');
        sel('alternativePaymentMethod', 'Venmo');

        setTimeout(() => {
            this.goToSection(6);
            setTimeout(() => {
                chk('certifyCorrect', true);
                chk('authorizeVerify', true);
                chk('feeAcknowledge', true);
                chk('agreeTermsPrivacy', true);
                chk('smsConsent', true);
                this._updateTotalFeeDisplay();
                this.generateApplicationSummary();

                const toast = document.createElement('div');
                toast.textContent = '\u26A1 All steps filled with random test data';
                toast.style.cssText = 'position:fixed;top:16px;left:50%;transform:translateX(-50%);background:#8e44ad;color:#fff;padding:10px 22px;border-radius:50px;font-size:14px;font-weight:700;z-index:99999;box-shadow:0 4px 14px rgba(0,0,0,0.3);pointer-events:none;';
                document.body.appendChild(toast);
                setTimeout(() => toast.remove(), 3000);
            }, 120);
        }, 200);
    }

    _devFillTestData() {
        this._devFillStep(this.getCurrentSection());
    }

    _devFillStep(step) {
        const d   = (id, v) => { const el = document.getElementById(id); if (el) el.value = v; };
        const chk = (id, c) => { const el = document.getElementById(id); if (el) el.checked = c; };
        const sel = (id, v) => { const el = document.getElementById(id); if (el) { el.value = v; el.dispatchEvent(new Event('change')); } };
        const fire = id => { const el = document.getElementById(id); if (el) el.dispatchEvent(new Event('input')); };

        switch (step) {
            case 1: {
                const moveIn = new Date();
                moveIn.setDate(moveIn.getDate() + 33);
                const pad = n => String(n).padStart(2, '0');
                const moveInStr = `${moveIn.getFullYear()}-${pad(moveIn.getMonth()+1)}-${pad(moveIn.getDate())}`;
                if (!document.getElementById('propertyAddress').value) {
                    d('propertyAddress', '742 Vineyard Court, Napa, CA 94558');
                }
                d('requestedMoveIn', moveInStr);
                sel('desiredLeaseTerm', '12 months');
                d('firstName', 'Maria');
                d('lastName', 'Rodriguez');
                d('email', 'maria.test@example.com');
                d('dob', '1990-06-15');
                d('phone', '(707) 555-1234');
                break;
            }
            case 2: {
                sel('housingStatus', 'Rent');
                d('currentAddress', '456 Oak Street, Apt 3B, Napa, CA 94559');
                d('residencyStart', '2 years 4 months');
                fire('residencyStart');
                d('rentAmount', '1800');
                d('landlordName', 'John Peterson');
                d('landlordPhone', '(707) 555-9876');
                const rl = document.getElementById('reasonLeaving');
                if (rl) rl.value = 'Looking for a larger space closer to work. Great experience with current landlord.';
                d('totalOccupants', '2');
                const vToggle = document.querySelector('input[name="Has Vehicle"][value="Yes"]');
                if (vToggle) { vToggle.checked = true; vToggle.dispatchEvent(new Event('change')); }
                d('vehicleMake', 'Toyota');
                d('vehicleModel', 'Camry');
                d('vehicleYear', '2021');
                d('vehiclePlate', '7ABC123');
                break;
            }
            case 3: {
                sel('employmentStatus', 'Full-time');
                d('employer', 'Napa Valley Winery LLC');
                d('employerAddress', '900 Soscol Ave, Napa, CA 94559');
                d('jobTitle', 'Marketing Manager');
                d('employmentStartDate', '2022-04-01');
                d('employmentDuration', '4 years');
                d('supervisorName', 'David Chen');
                d('supervisorPhone', '(707) 555-5432');
                d('monthlyIncome', '5500');
                fire('monthlyIncome');
                break;
            }
            case 4: {
                this._syncCoApplicantsJson();
                this._updateTotalFeeDisplay();
                break;
            }
            case 5: {
                chk('ssnModeLast4', true);
                fire('ssnModeLast4');
                d('ssn', this._generateValidTestSsn(42));
                sel('governmentIdType', "Driver's License");
                d('governmentIdNumber', 'DL-882914');
                chk('evictedNo', true);
                chk('bankruptcyNo', true);
                chk('criminalNo', true);
                d('ref1Name', 'Sarah Johnson');
                d('ref1Phone', '(707) 555-2222');
                d('ref1Relationship', 'Former Landlord');
                d('ref2Name', 'Michael Torres');
                d('ref2Phone', '(707) 555-3333');
                d('ref2Relationship', 'Employer');
                d('emergencyName', 'Carlos Rodriguez');
                d('emergencyPhone', '(707) 555-4444');
                d('emergencyRelationship', 'Brother');
                chk('contactMethodEmail', true);
                chk('timeMorning', true);
                chk('timeAfternoon', true);
                sel('primaryPaymentMethod', 'Cash App');
                sel('alternativePaymentMethod', 'Venmo');
                break;
            }
            case 6: {
                chk('certifyCorrect', true);
                chk('authorizeVerify', true);
                chk('feeAcknowledge', true);
                chk('agreeTermsPrivacy', true);
                chk('smsConsent', true);
                this._updateTotalFeeDisplay();
                this.generateApplicationSummary();
                break;
            }
        }

        const toast = document.createElement('div');
        toast.textContent = `\uD83E\uDDEA Step ${step} filled`;
        toast.style.cssText = 'position:fixed;top:16px;left:50%;transform:translateX(-50%);background:#2ecc71;color:#fff;padding:10px 20px;border-radius:50px;font-size:14px;font-weight:700;z-index:99999;box-shadow:0 4px 14px rgba(0,0,0,0.25);pointer-events:none;';
        document.body.appendChild(toast);
        setTimeout(() => toast.remove(), 2200);
    }

    goToSection(sectionNumber) {
        const seq = this._getStepSequence();
        if (seq.indexOf(sectionNumber) === -1) return;
        const current = this.getCurrentSection();
        this.hideSection(current);
        this._slideDir = sectionNumber >= current ? 'forward' : 'back';
        this.showSection(sectionNumber);
        this.updateProgressBar();
        if (sectionNumber === 4) {
            this._updateTotalFeeDisplay();
        }
        if (sectionNumber === 6) {
            if (!window.__CP_MEMBER_MODE) this._syncCoApplicantsJson();
            if (typeof this._rerenderUploadedFiles === 'function') this._rerenderUploadedFiles();
            if (!window.__CP_MEMBER_MODE) {
                this._updateTotalFeeDisplay();
                this._checkApplicationCredit();
            }
            this.generateApplicationSummary();
        }
    }

}

// ---------- Global copy function (single authoritative definition) ----------
// Used by success-card copy buttons.
// The duplicate definition that existed in index.html has been removed.
window.copyAppId = function() {
    const el = document.getElementById('successAppId');
    if (!el) return;
    const appId = el.innerText.trim();
    if (!appId) return;
    const showCopied = () => {
        const btn = document.querySelector('.copy-btn');
        if (btn) {
            const original = Array.from(btn.childNodes).map(node => node.cloneNode(true));
            const tCopy = (window.app && window.app.getTranslations) ? window.app.getTranslations() : {};
            const icon = document.createElement('i');
            icon.className = 'fas fa-check';
            btn.replaceChildren(icon, document.createTextNode(' ' + (tCopy.copied || 'Copied!')));
            setTimeout(() => { btn.replaceChildren(...original.map(node => node.cloneNode(true))); }, 2000);
        }
    };
    const fallbackCopy = () => {
        const ta = document.createElement('textarea');
        ta.value = appId;
        ta.setAttribute('readonly', '');
        ta.style.cssText = 'position:fixed;opacity:0;left:-9999px;';
        document.body.appendChild(ta);
        ta.select();
        try { document.execCommand('copy'); } catch (_) {}
        document.body.removeChild(ta);
        showCopied();
    };
    if (navigator.clipboard && navigator.clipboard.writeText) {
        navigator.clipboard.writeText(appId).then(showCopied).catch(fallbackCopy);
    } else {
        fallbackCopy();
    }
};

// ============================================================
// Initialize app
// ============================================================

document.addEventListener('DOMContentLoaded', () => {
    window.app = new RentalApplication();
    const s1 = document.getElementById('section1');
    if (s1) s1.classList.add('active');
    if (window.CPTracker) {
        const pc = window.app.state && window.app.state.propertyContext;
        if (pc) {
            window.CPTracker.setPropertyContext({
                id: pc.id || null,
                address: pc.address || pc.title || null,
                city: pc.city || null,
                state: pc.state || null,
            });
        }
        window.CPTracker.setLocale((window.app.state && window.app.state.language) || 'en');
        window.CPTracker.track('form_loaded', { step: 1, immediate: true });
    }

    // ── Dev / utility button listeners (replaces inline onclick — CSP safe) ──
    const startOverBtn   = document.getElementById('startOverBtn');
    const clearOverlay   = document.getElementById('clearFormOverlay');
    const clearCancel    = document.getElementById('clearFormCancel');
    const clearConfirm   = document.getElementById('clearFormConfirm');

    if (startOverBtn) startOverBtn.addEventListener('click', () => window.app._openClearSheet());
    if (clearOverlay) clearOverlay.addEventListener('click', () => window.app._closeClearSheet());
    if (clearCancel)  clearCancel.addEventListener('click',  () => window.app._closeClearSheet());
    if (clearConfirm) clearConfirm.addEventListener('click', () => window.app._clearForm());
});
