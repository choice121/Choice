// =============================================================================
// Choice Properties — COMPLETE STANDALONE Google Apps Script (Zero Supabase)
// =============================================================================
// Generated from supabase/functions/_shared/email.ts (ALL EN + ES templates).
// Requires ZERO external servers, ZERO Supabase, ZERO Resend, ZERO API keys.
//
// INCLUDES:
//   1. ALL Choice Properties transactional email templates (Stages 1-8,
//      co-applicant, lease, notices, landlord, messaging, inquiry, ID recovery)
//   2. Google Sheets Console ("Choice Mail" menu) to pick any template, choose
//      EN or ES, pick full_html / minimal_html / plain_text, send tests, and
//      log inbox placement in "Delivery Logs"
//   3. Production Web App endpoint (doPost) with HMAC-SHA256 authentication,
//      safe per-recipient Gmail threading, named-template rendering, raw_html,
//      __health, and __list_templates
//
// QUICK SETUP:
//   1. Create a Google Sheet -> Extensions -> Apps Script.
//   2. Replace everything in Code.gs with THIS ENTIRE FILE and click Save.
//   3. Reload the Google Sheet -> click "Choice Mail" menu:
//        - "5. Check Sender Health & Quota" (authorize once)
//        - "1. Setup Sheets"
//        - "3. Compare 3 Formats (1 Template)" to test Primary vs Spam
//   4. (Optional Web App) Project Settings -> Script Properties:
//        RELAY_SECRET  = <strong random secret>
//        COMPANY_NAME  = Choice Properties
//        COMPANY_EMAIL = (optional reply address on same domain as sender)
//        SITE_URL      = https://choice-properties-site.pages.dev
//      Deploy -> New deployment -> Web app (Execute as: Me, Access: Anyone).
// =============================================================================

var RELAY_VERSION = '2026.12.28-standalone-complete';
var SIG_WINDOW_SECONDS = 5 * 60;
var SHEET_SEND = 'Send & Test';
var SHEET_DIR = 'Template Directory';
var SHEET_LOGS = 'Delivery Logs';

// ── Configuration & URL Helpers (No Supabase Needed) ─────────────────────────

function getConfig() {
  var props = PropertiesService.getScriptProperties();
  return {
    secret:       props.getProperty('RELAY_SECRET')  || '',
    companyName:  props.getProperty('COMPANY_NAME')  || 'Choice Properties',
    companyEmail: props.getProperty('COMPANY_EMAIL') || '',
    siteUrl:      (props.getProperty('SITE_URL')     || 'https://choice-properties-site.pages.dev').replace(/\/+$/, '')
  };
}

function getSiteUrl_() {
  try {
    return getConfig().siteUrl;
  } catch (_e) {
    return 'https://choice-properties-site.pages.dev';
  }
}

function getDirectTenantPortalUrl(appId, opts) {
  var base = getSiteUrl_() + '/tenant/portal.html';
  var parts = [];
  if (appId) parts.push('app_id=' + encodeURIComponent(String(appId)));
  if (opts && opts.applicantId) parts.push('applicant_id=' + encodeURIComponent(String(opts.applicantId)));
  if (opts && opts.email && !appId) parts.push('email=' + encodeURIComponent(String(opts.email)));
  return parts.length ? base + '?' + parts.join('&') : base;
}

function getSenderAddress_() {
  try {
    return String(Session.getActiveUser().getEmail() || Session.getEffectiveUser().getEmail() || '');
  } catch (_e) {
    return '';
  }
}

function getSenderHealthWarnings_(email) {
  var warnings = [];
  var lower = String(email || '').toLowerCase();
  if (!lower) {
    warnings.push('Could not detect sender address (authorize script once).');
    return warnings;
  }
  var local = lower.split('@')[0] || '';
  var domain = lower.split('@')[1] || '';
  if (domain === 'gmail.com' || domain === 'googlemail.com') {
    warnings.push('Sending from free @gmail.com (no custom SPF/DKIM/DMARC alignment with pages.dev links).');
  }
  if (/zillow|realtor|redfin|apartments|opendoor|trulia/.test(local)) {
    warnings.push('WARNING: Sender username contains a third-party brand name — spam filters heavily flag this as impersonation.');
  }
  if (/official|support|noreply|no-reply|admin/.test(local)) {
    warnings.push('WARNING: Sender username contains "official"/"support"/"noreply"/"admin" — higher spam/phishing score on free Gmail.');
  }
  return warnings;
}

function sanitizeEmailSubject_(raw) {
  var cleaned = String(raw || 'Choice Properties')
    .replace(/[\r\n\t]+/g, ' ')
    .replace(/\s{2,}/g, ' ')
    .trim();
  return cleaned ? cleaned.slice(0, 160) : 'Choice Properties';
}

// ── Security: HMAC-SHA256 verification (±5 min window) ───────────────────────

function constantTimeEquals(a, b) {
  if (typeof a !== 'string' || typeof b !== 'string') return false;
  if (a.length !== b.length) return false;
  var diff = 0;
  for (var i = 0; i < a.length; i++) {
    diff |= a.charCodeAt(i) ^ b.charCodeAt(i);
  }
  return diff === 0;
}

function hmacSha256Hex(secret, message) {
  var bytes = Utilities.computeHmacSha256Signature(message, secret);
  var hex = '';
  for (var i = 0; i < bytes.length; i++) {
    var v = bytes[i] < 0 ? bytes[i] + 256 : bytes[i];
    hex += (v < 16 ? '0' : '') + v.toString(16);
  }
  return hex;
}

function jsonAscii(obj) {
  return JSON.stringify(obj).replace(/[\u0080-\uffff]/g, function(c) {
    var hex = c.charCodeAt(0).toString(16);
    return '\\u' + ('0000' + hex).slice(-4);
  });
}

function authorizeRequest(rawBody, body, e, cfg) {
  var secret = String((cfg && cfg.secret) || '').trim();
  if (!secret) return { ok: false, error: 'Relay not configured (set Script Property RELAY_SECRET)' };
  var nowSec = Math.floor(Date.now() / 1000);

  var qts  = e && e.parameter ? e.parameter.ts  : null;
  var qsig = e && e.parameter ? e.parameter.sig : null;
  if (qts && qsig) {
    var tsU = Number(qts);
    if (!isFinite(tsU) || tsU <= 0) return { ok: false, error: 'Invalid timestamp' };
    if (Math.abs(nowSec - tsU) > SIG_WINDOW_SECONDS) return { ok: false, error: 'Timestamp outside ±5 min window' };
    var expectedUrlSig = hmacSha256Hex(secret, tsU + '.' + (rawBody || ''));
    return constantTimeEquals(String(qsig).toLowerCase(), expectedUrlSig)
      ? { ok: true, mode: 'signed-url' }
      : { ok: false, error: 'Bad signature' };
  }

  if (!body || body.ts == null || !body.sig) {
    return { ok: false, error: 'Unauthorized: signed mode required (ts + sig)' };
  }
  var ts = Number(body.ts);
  if (!isFinite(ts) || ts <= 0) return { ok: false, error: 'Invalid timestamp' };
  if (Math.abs(nowSec - ts) > SIG_WINDOW_SECONDS) return { ok: false, error: 'Timestamp outside ±5 min window' };

  var bodyNoSig = {};
  for (var k in body) { if (body.hasOwnProperty(k) && k !== 'sig') bodyNoSig[k] = body[k]; }
  var sigLower = String(body.sig).toLowerCase();
  if (constantTimeEquals(sigLower, hmacSha256Hex(secret, ts + '.' + jsonAscii(bodyNoSig)))) return { ok: true, mode: 'signed' };
  if (constantTimeEquals(sigLower, hmacSha256Hex(secret, ts + '.' + JSON.stringify(bodyNoSig)))) return { ok: true, mode: 'signed-legacy' };
  return { ok: false, error: 'Bad signature' };
}

// ── Clean HTML-to-Plain-Text Converter (Multipart/Alternative) ───────────────

function htmlToPlainText(html) {
  if (!html) return '';
  var text = String(html);
  text = text.replace(/<head[\s\S]*?<\/head>/gi, '');
  text = text.replace(/<title[\s\S]*?<\/title>/gi, '');
  text = text.replace(/<style[\s\S]*?<\/style>/gi, '');
  text = text.replace(/<script[\s\S]*?<\/script>/gi, '');
  text = text.replace(/<li[^>]*>/gi, '\n- ');
  text = text.replace(/<br\s*[\/]?>/gi, '\n');
  text = text.replace(/<\/(p|h[1-6]|div|tr)>/gi, '\n\n');
  text = text.replace(/<\/li>/gi, '\n');
  text = text.replace(/<\/(td|th)>/gi, '  ');
  var seenUrls = {};
  text = text.replace(/<a\s+(?:[^>]*?\s+)?href=["']([^"']*)["'][^>]*>(.*?)<\/a>/gi, function(_m, url, label) {
    var cleanLabel = label.replace(/<[^>]+>/g, '').trim();
    if (!cleanLabel || cleanLabel === url) {
      if (seenUrls[url]) return '';
      seenUrls[url] = true;
      return url;
    }
    if (seenUrls[url]) return cleanLabel;
    seenUrls[url] = true;
    return cleanLabel + ': ' + url;
  });
  text = text.replace(/<[^>]+>/g, '');
  text = text.replace(/&nbsp;/gi, ' ')
             .replace(/&amp;/gi, '&')
             .replace(/&quot;/gi, '"')
             .replace(/&#39;|&rsquo;|&lsquo;/gi, "'")
             .replace(/&ldquo;|&rdquo;/gi, '"')
             .replace(/&lt;/gi, '<')
             .replace(/&gt;/gi, '>')
             .replace(/&middot;|&bull;|&#8226;/gi, '·')
             .replace(/&mdash;/gi, '—')
             .replace(/&ndash;/gi, '-')
             .replace(/&copy;/gi, '©')
             .replace(/&#10003;/g, '✓')
             .replace(/&#x23F3;/gi, '⏳')
             .replace(/&#x2713;/gi, '✓');
  text = text.replace(/[ \t]+\n/g, '\n');
  return text.replace(/\n{3,}/g, '\n\n').trim();
}

function wrapMinimalHtml_(plainText) {
  var safe = escapeHtml(plainText || '').replace(/\n/g, '<br>');
  // Turn plain https URLs back into clean single links
  safe = safe.replace(/(https?:\/\/[^\s<]+)/g, function(url) {
    return '<a href="' + url + '" style="color:#0f2b46">' + url + '</a>';
  });
  return '<div style="font-family:Arial,sans-serif;font-size:14px;color:#18212b;line-height:1.6;max-width:580px">' + safe + '</div>';
}

// ── Safe Per-Recipient Thread Lookup & Mail Sender ───────────────────────────

function findInboundMessageInThread(recipientEmail, threadKey, activeEmail) {
  if (!recipientEmail || !threadKey || recipientEmail.indexOf(',') >= 0) return null;
  var safeAddr = recipientEmail.replace(/[^a-zA-Z0-9@._+-]/g, '');
  var safeKey = threadKey.replace(/["'\\]/g, '').trim();
  if (!safeAddr || safeKey.length < 4) return null;

  try {
    var threads = GmailApp.search('to:' + safeAddr + ' "' + safeKey + '"', 0, 5);
    var lowerTarget = safeAddr.toLowerCase();
    var lowerActive = String(activeEmail || '').toLowerCase();

    for (var i = 0; i < threads.length; i++) {
      var msgs = threads[i].getMessages();
      var clean = true;
      var inboundMatch = null;
      for (var j = 0; j < msgs.length; j++) {
        var m = msgs[j];
        var mFrom = String(m.getFrom() || '').toLowerCase();
        var mTo = String(m.getTo() || '').toLowerCase();
        var mCc = String(m.getCc() || '').toLowerCase();
        if (mCc) { clean = false; break; }
        if (mFrom.indexOf(lowerTarget) >= 0 && (!lowerActive || mFrom.indexOf(lowerActive) === -1)) {
          inboundMatch = m;
        } else if (lowerActive && mFrom.indexOf(lowerActive) >= 0) {
          if (mTo.indexOf(lowerTarget) === -1) { clean = false; break; }
        }
      }
      if (clean && inboundMatch) return inboundMatch;
    }
  } catch (e) {
    console.warn('Thread lookup skipped:', e);
  }
  return null;
}

function sendEmailMessage(to, cc, subject, htmlBody, cfg, threadKey, preferThread, plainOverride) {
  var recipients = Array.isArray(to) ? to.join(',') : String(to);
  var cleanSubject = sanitizeEmailSubject_(subject);
  var plainText = plainOverride ? String(plainOverride) : htmlToPlainText(htmlBody);
  var activeEmail = getSenderAddress_();

  var opts = {
    name: (cfg && cfg.companyName) || 'Choice Properties'
  };
  if (htmlBody) opts.htmlBody = htmlBody;
  if (cc && cc.length) opts.cc = Array.isArray(cc) ? cc.join(',') : cc;

  var activeDomain = activeEmail.indexOf('@') >= 0 ? activeEmail.split('@').pop().toLowerCase() : '';
  var replyDomain = (cfg && cfg.companyEmail && cfg.companyEmail.indexOf('@') >= 0)
    ? cfg.companyEmail.split('@').pop().toLowerCase()
    : '';
  if (activeDomain && replyDomain && activeDomain === replyDomain && cfg.companyEmail.toLowerCase() !== activeEmail.toLowerCase()) {
    opts.replyTo = cfg.companyEmail;
  }

  if (preferThread && threadKey && !opts.cc) {
    var inbound = findInboundMessageInThread(recipients.trim(), threadKey, activeEmail);
    if (inbound) {
      try {
        inbound.reply(plainText, opts);
        return true;
      } catch (replyErr) {
        console.warn('Threaded reply failed, sending standalone:', replyErr);
      }
    }
  }

  try {
    GmailApp.sendEmail(recipients, cleanSubject, plainText, opts);
  } catch (err) {
    console.warn('GmailApp send failed, falling back to MailApp:', err);
    var mailOpts = {
      to: recipients,
      subject: cleanSubject,
      body: plainText,
      name: opts.name
    };
    if (htmlBody) mailOpts.htmlBody = htmlBody;
    if (opts.cc) mailOpts.cc = opts.cc;
    if (opts.replyTo) mailOpts.replyTo = opts.replyTo;
    MailApp.sendEmail(mailOpts);
  }
  return false;
}

// =============================================================================
// ALL CHOICE PROPERTIES EMAIL TEMPLATES (Synced from _shared/email.ts)
// =============================================================================

function normalizeLocale(input) {
    return String(input || '').trim().toLowerCase().startsWith('es') ? 'es' : 'en';
}
function formatMoney(amount) {
    const n = Number(amount);
    if (!Number.isFinite(n)) return '$0.00';
    return '$' + n.toLocaleString('en-US', {
        minimumFractionDigits: 2,
        maximumFractionDigits: 2
    });
}
function formatDate(dateStr, locale = 'en') {
    const d = new Date(dateStr);
    if (isNaN(d.getTime())) return String(dateStr || '');
    return d.toLocaleDateString(locale === 'es' ? 'es-US' : 'en-US', {
        weekday: 'long',
        year: 'numeric',
        month: 'long',
        day: 'numeric'
    });
}
function safeFee(val) {
    const n = parseFloat(String(val ?? '').replace(/[^0-9.]/g, ''));
    return !isNaN(n) && n > 0 ? n.toFixed(0) : '—';
}
function escapeHtml(value) {
    return String(value ?? '').replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;').replace(/'/g, '&#39;');
}
function shortProp(address) {
    return String(address || 'your property').split(',')[0].trim();
}
function getESignText(state) {
    const map = {
        AL: 'Alabama Uniform Electronic Transactions Act',
        AK: 'Alaska Uniform Electronic Transactions Act',
        AZ: 'Arizona Uniform Electronic Transactions Act',
        CA: 'California Uniform Electronic Transactions Act',
        CO: 'Colorado Uniform Electronic Transactions Act',
        FL: 'Florida Electronic Signature Act',
        GA: 'Georgia Electronic Records and Signatures Act',
        IL: 'Illinois Electronic Commerce Security Act',
        MI: 'Michigan Electronic Signature Act (MCL § 450.832 et seq.) and the federal Electronic Signatures in Global and National Commerce Act (E-SIGN)',
        MN: 'Minnesota Uniform Electronic Transactions Act',
        NV: 'Nevada Uniform Electronic Transactions Act',
        NJ: 'New Jersey Uniform Electronic Transactions Act',
        NY: 'New York Electronic Signatures and Records Act',
        NC: 'North Carolina Uniform Electronic Transactions Act',
        OH: 'Ohio Uniform Electronic Transactions Act',
        PA: 'Pennsylvania Electronic Transactions Act',
        TX: 'Texas Uniform Electronic Transactions Act',
        WA: 'Washington Uniform Electronic Transactions Act',
        WI: 'Wisconsin Uniform Electronic Transactions Act'
    };
    const law = map[state?.toUpperCase()] || 'applicable state Electronic Transactions Act and the federal E-SIGN Act';
    return law.includes('federal') ? law : `${law} and the federal Electronic Signatures in Global and National Commerce Act (E-SIGN)`;
}
const POLICY_BASE_URL = 'https://choice-properties-site.pages.dev';
const EMAIL_BASE_CSS = `body{margin:0;padding:0;background:#fff;font-family:Arial,Helvetica,sans-serif;color:#18212b}.email-wrapper{max-width:600px;margin:0 auto;padding:20px 16px}.letterhead{width:100%;border-collapse:collapse;border-bottom:2px solid #b8924a;margin-bottom:16px}.brand-wordmark{font-size:15px;font-weight:700;color:#0f2b46}.brand-division{font-size:11.5px;color:#5e7184}.email-header{margin:0 0 14px}.header-title{font-size:19px;font-weight:700;color:#0f2b46;margin:0 0 4px}.header-ref{font-size:12px;color:#5e7184;font-family:monospace}.status-line{padding:8px 12px;font-size:12.5px;font-weight:600;border-left:3px solid #0f2b46;margin:0 0 16px;background:#f8fafc}.st-amber{border-left-color:#b45309;color:#92400e;background:#fffbeb}.st-green{border-left-color:#0d6e4e;color:#0a563c;background:#f2fbf5}.st-red{border-left-color:#991b1b;color:#991b1b;background:#fef5f5}.st-blue{border-left-color:#1a4b7a;color:#0f2b46;background:#f4f8fc}.st-slate{border-left-color:#475569;color:#334155}.greeting{font-size:14.5px;font-weight:600;color:#0f2b46;margin:0 0 10px}.intro-text{font-size:14px;color:#2c3a47;line-height:1.6;margin:0 0 16px}.section{margin:0 0 18px}.section-label{font-size:11px;font-weight:700;letter-spacing:.6px;text-transform:uppercase;color:#526579;margin:0 0 6px;padding-bottom:4px;border-bottom:1px solid #e6ecf2}.info-table,.data-table{width:100%;border-collapse:collapse}.info-table td{padding:6px 0;font-size:13.5px;vertical-align:top;border-bottom:1px solid #f0f4f8}.info-table tr:last-child td,.data-table tr:last-child td{border-bottom:none}.info-table td:first-child{width:40%;font-weight:600;color:#4f6072;padding-right:10px}.data-table{margin-top:6px;border:1px solid #e2e8f0}.data-table th{text-align:left;font-size:11px;text-transform:uppercase;color:#4f6072;background:#f8fafc;padding:6px 8px;border-bottom:1px solid #e2e8f0}.data-table td{font-size:12.5px;color:#24313f;padding:6px 8px;border-bottom:1px solid #eef2f6;vertical-align:top}.callout{border-left:3px solid #0f2b46;padding:10px 13px;margin:12px 0;background:#f8fafc}.callout.green{border-color:#0d6e4e;background:#f4fbf7}.callout.amber{border-color:#b45309;background:#fffbeb}.callout.red{border-color:#991b1b;background:#fef5f5}.callout.blue{border-color:#1a4b7a;background:#f4f8fc}.callout h4{font-size:13px;font-weight:700;color:#0f2b46;margin:0 0 4px}.callout.green h4{color:#0a563c}.callout.amber h4{color:#78350f}.callout.red h4{color:#7f1d1d}.callout p,.callout ul{font-size:13px;color:#374554;line-height:1.55;margin:4px 0 0}.callout ul{padding-left:18px}.steps-list{list-style:none;margin:0;padding:0}.steps-list li{padding:7px 0;border-bottom:1px solid #f0f4f8;font-size:13.5px;line-height:1.5}.steps-list li:last-child{border-bottom:none}.step-badge{display:inline-block;width:20px;height:20px;line-height:20px;text-align:center;background:#0f2b46;color:#fff;border-radius:50%;font-size:11px;font-weight:700;margin-right:8px}.progress-bar{width:100%;border-collapse:collapse;margin:4px 0 14px}.progress-bar td{text-align:center;font-size:10px;font-weight:700;padding:5px 3px;border-bottom:2px solid #dde5ee;color:#7a8b9d}.progress-bar td.done{border-bottom-color:#0d6e4e;color:#0d6e4e}.progress-bar td.active{border-bottom-color:#0f2b46;color:#0f2b46}.cta-wrap{margin:18px 0 12px}.cta-btn{display:inline-block;background:#0f2b46;color:#fff!important;text-decoration:none;padding:10px 20px;border-radius:4px;font-size:13.5px;font-weight:600}.contact-row{padding:9px 12px;background:#f8fafc;border-left:2px solid #b8924a;margin:16px 0 6px;font-size:12.5px;color:#3d4d5e}.email-closing{margin:14px 0 0;padding-top:10px;border-top:1px solid #e6ecf2}.sign-off{font-size:13.5px;font-weight:700;color:#0f2b46;margin:0}.sign-company{font-size:12px;color:#64748b;margin:2px 0 0}.email-footer{margin-top:18px;padding-top:10px;border-top:1px solid #e2e8f0;font-size:11px;color:#6b7d90}.policy-links a{color:#0f2b46;text-decoration:underline}.pay-pill{display:inline-block;border:1px solid #cbd5e1;border-radius:3px;padding:2px 7px;font-size:12px;margin:2px 4px 2px 0;font-weight:600}@media only screen and (max-width:600px){.email-wrapper{padding:14px 12px}.brand-division{display:none}}`;
function renderFooter(locale) {
    const es = locale === 'es';
    return `
  <div class="email-footer">
    <div><strong>Choice Properties</strong> &middot; <span class="policy-links"><a href="${POLICY_BASE_URL}/policies.html">${es ? 'Políticas de Solicitud y Reserva' : 'Application &amp; Leasing Policies'}</a></span></div>
    <div style="margin-top:4px;color:#7c8d9e;">
      ${es ? 'Mensaje sobre su solicitud o contrato en curso. Si tiene preguntas, responda directamente a este correo.' : 'Regarding your active application, reservation, or lease. Questions? Simply reply to this email.'}
    </div>
  </div>`;
}
function renderShell(opts) {
    const loc = opts.locale || 'en';
    const div = loc === 'es' ? 'Operaciones de Arrendamiento' : 'Leasing Operations';
    return `<!DOCTYPE html><html lang="${loc}"><head><meta charset="UTF-8"><meta name="viewport" content="width=device-width,initial-scale=1"><style>${EMAIL_BASE_CSS}</style></head><body><div class="email-wrapper">
  <table class="letterhead" role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0">
    <tr>
      <td align="left" style="padding-bottom:8px;"><span class="brand-wordmark">Choice Properties</span></td>
      <td align="right" class="brand-division" style="padding-bottom:8px;">${div}</td>
    </tr>
  </table>
  <div class="email-header">
    <div class="header-title">${escapeHtml(opts.title)}</div>
    ${opts.appId ? `<div class="header-ref">Ref: ${escapeHtml(opts.appId)}</div>` : ''}
  </div>
  ${opts.statusText ? `<div class="status-line ${opts.statusClass || 'st-navy'}">${escapeHtml(opts.statusText)}</div>` : ''}
  <div class="email-body">
    ${opts.body}
  </div>
  ${renderFooter(loc)}
</div>
</body></html>`;
}
function renderProgressBar(activeStep, locale) {
    const labels = locale === 'es' ? [
        'Recibida',
        'Revisión',
        'Decisión',
        'Reserva',
        'Contrato',
        'Entrega'
    ] : [
        'Received',
        'Screening',
        'Decision',
        'Reserved',
        'Lease',
        'Move-In'
    ];
    return `<table class="progress-bar"><tr>${labels.map((lbl, i)=>{
        const idx = i + 1;
        const cls = idx < activeStep ? 'done' : idx === activeStep ? 'active' : '';
        return `<td class="${cls}">${idx < activeStep ? '&#10003; ' : ''}${lbl}</td>`;
    }).join('')}</tr></table>`;
}
function renderClosing(locale, team) {
    const es = locale === 'es';
    return `
  <div class="contact-row">
    <strong>${es ? '¿Necesita asistencia?' : 'Questions or need assistance?'}</strong>&nbsp;
    ${es ? 'Responda directamente a este correo o consulte su Portal del Residente en cualquier momento.' : 'Reply directly to this email or review your live status anytime in your Resident Portal.'}
  </div>
  <div class="email-closing">
    <p class="sign-off">${escapeHtml(team || (es ? 'Equipo de Arrendamiento y Verificación' : 'Leasing Operations & Verification Desk'))}</p>
    <p class="sign-company">Choice Properties</p>
  </div>`;
}
function renderCraBlock(cra, locale) {
    if (!cra || !cra.name) return '';
    const es = locale === 'es';
    return `
  <div class="callout slate" style="border-color:#475569;background:#f8fafc;">
    <h4>${es ? 'Aviso de Acción Adversa — Informe del Consumidor (FCRA)' : 'Fair Credit Reporting Act (FCRA) — Consumer Report Notice'}</h4>
    <p>${es ? `Esta decisión se basó total o parcialmente en información de un informe del consumidor proporcionado por <strong>${escapeHtml(cra.name)}</strong>${cra.address ? `, ${escapeHtml(cra.address)}` : ''}${cra.phone ? `, Tel: ${escapeHtml(cra.phone)}` : ''}${cra.website ? ` (${escapeHtml(cra.website)})` : ''}.` : `This decision was based in whole or in part on information contained in a consumer report furnished by <strong>${escapeHtml(cra.name)}</strong>${cra.address ? `, ${escapeHtml(cra.address)}` : ''}${cra.phone ? `, Phone: ${escapeHtml(cra.phone)}` : ''}${cra.website ? ` (${escapeHtml(cra.website)})` : ''}.`}</p>
    <p>${es ? `${escapeHtml(cra.name)} no tomó la decisión de arrendamiento y no puede explicar las razones específicas. Usted tiene derecho a obtener una copia gratuita de su informe dentro de 60 días y a disputar cualquier información inexacta o incompleta directamente con la agencia.` : `${escapeHtml(cra.name)} did not make this leasing decision and cannot explain the specific reasons for it. Under the FCRA, you have the right to obtain a free copy of your report within 60 days and to dispute inaccurate or incomplete information directly with ${escapeHtml(cra.name)}.`}</p>
    ${cra.creditScore !== undefined && cra.creditScore !== '' ? `<p><strong>${es ? 'Puntaje utilizado' : 'Credit Score Used'}:</strong> ${escapeHtml(cra.creditScore)}${cra.scoreRange ? ` (${es ? 'Rango' : 'Range'}: ${escapeHtml(cra.scoreRange)})` : ''}${cra.keyFactors?.length ? `<br><strong>${es ? 'Factores clave' : 'Key Factors'}:</strong> ${cra.keyFactors.map(escapeHtml).join('; ')}` : ''}</p>` : ''}
  </div>`;
}
function renderHoldingRefundTable(locale) {
    const es = locale === 'es';
    return `
  <table class="data-table">
    <thead>
      <tr>
        <th>${es ? 'Etapa de la solicitud' : 'Transaction Stage'}</th>
        <th>${es ? 'Elegibilidad de reembolso' : 'Refund & Credit Terms'}</th>
      </tr>
    </thead>
    <tbody>
      <tr>
        <td><strong>${es ? 'Antes de firmar el contrato de arrendamiento' : 'Prior to Lease Signing / Execution'}</strong></td>
        <td>${es ? '<strong>100% Reembolso Completo</strong> por cualquier motivo — incluso si decide no continuar con la propiedad o retira su solicitud, sin penalizaciones.' : '<strong>100% Full Refund</strong> for any reason — including if you decide not to proceed or withdraw your application, with no penalty.'}</td>
      </tr>
      <tr>
        <td><strong>${es ? 'Después de firmar el contrato por todas las partes' : 'Upon Full Lease Execution'}</strong></td>
        <td>${es ? '<strong>100% Acreditado a Mudanza</strong> — se aplica íntegramente a sus costos de mudanza y se rige por el Contrato de Arrendamiento ejecutado.' : '<strong>100% Credited to Move-In Costs</strong> — applied directly to your move-in balance and governed by the executed Lease Agreement.'}</td>
      </tr>
    </tbody>
  </table>
  <p style="font-size:12px;color:#526579;margin-top:8px;line-height:1.55;">
    ${es ? 'Notifíquenos por escrito en cualquier momento antes de firmar su contrato si decide no continuar y procesaremos el reembolso del 100% de su depósito de reserva con su comprobante oficial.' : 'Notify Choice Properties in writing at any time before signing your lease if you decide not to proceed, and we will issue a prompt 100% refund along with an official refund receipt.'}
  </p>`;
}
function renderCreditPolicyBox(credit, locale) {
    const es = locale === 'es';
    const count = credit?.count ?? 2;
    const expText = credit?.expiresAt ? formatDate(credit.expiresAt, locale) : es ? '30 días desde la emision' : '30 days from issuance';
    const capped = credit?.reason === 'already_capped';
    return `
  <div class="callout blue">
    <h4>${es ? 'Beneficio de Créditos de Solicitud (Política de 2 Créditos)' : 'Application Credit Policy (2-Credit Protection)'}</h4>
    ${capped ? `<p>${es ? 'Su correo electrónico ya cuenta con el maximo permitido de <strong>2 créditos de solicitud activos</strong>. No se emitieron créditos adicionales en esta ocasion.' : 'Your email address already holds the maximum of <strong>2 active application credits</strong>. No additional credits were issued with this update.'}</p>` : `<p>${es ? `Se ${credit?.issued === false ? 'encuentran disponibles' : 'han emitido automáticamente'} <strong>${count} créditos de solicitud</strong> asociados a su correo electrónico. Cada crédito cubre por completo la tarifa de solicitud en una nueva propiedad disponible.` : `You have automatically received <strong>${count} application credit${count === 1 ? '' : 's'}</strong> tied to your email address. Each credit covers the full application fee on another eligible listing—regardless of that listing's fee amount.`}</p>`}
    <ul>
      <li>${es ? `<strong>Vigencia:</strong> 30 días (${escapeHtml(expText)}).` : `<strong>Validity:</strong> 30 days (${escapeHtml(expText)}). Expired credits cannot be extended.`}</li>
      <li>${es ? '<strong>Limite:</strong> Maximo 2 créditos activos a la vez; 1 crédito por solicitud; sin valor en efectivo y no transferible.' : '<strong>Limit:</strong> Maximum 2 active credits at any time; 1 credit per application; non-transferable and no cash value.'}</li>
      <li>${es ? '<strong>Uso automatico:</strong> Al iniciar una nueva solicitud con el mismo correo, el sistema detectara y aplicara su crédito automáticamente.' : '<strong>Automatic Use:</strong> When you start a new application with the same email, your credit balance is detected and applied automatically.'}</li>
    </ul>
  </div>`;
}
function applicationConfirmationHtml(firstName, propertyAddress, appId, fields, dashboardLink, enforcedFee, coApplicantConsentInviteSent = false) {
    const loc = normalizeLocale(fields?.['Preferred Language'] || fields?.['negotiation_language']);
    const es = loc === 'es';
    const portal = escapeHtml(dashboardLink || getDirectTenantPortalUrl(appId, {
        email: String(fields?.['Email'] || '')
    }));
    const safeName = escapeHtml(firstName || (es ? 'Solicitante' : 'Applicant'));
    const safeProp = escapeHtml(propertyAddress || (es ? 'Por confirmar' : 'To be confirmed'));
    const feeAmount = enforcedFee !== undefined && enforcedFee !== null ? Number(enforcedFee) : parseFloat(String(fields?.['Application Fee'] ?? '').replace(/[^0-9.]/g, ''));
    const creditApplied = Boolean(fields?.['_creditApplied'] || fields?.['creditApplied']);
    const rawRemainingCredits = Number(fields?.['_remainingCredits'] ?? 0);
    const feeText = creditApplied ? es ? '$0.00 (Cubierto por Crédito de Solicitud)' : '$0.00 (Covered by Application Credit)' : Number.isFinite(feeAmount) && feeAmount > 0 ? formatMoney(feeAmount) : '$50.00 / adult';
    const preferredMethods = [
        fields?.['Primary Payment Method'],
        fields?.['Alternative Payment Method'],
        fields?.['Third Choice Payment Method']
    ].map((v)=>String(v || '').trim()).filter(Boolean);
    const coList = Array.isArray(fields?.['_coApplicantsList']) ? fields['_coApplicantsList'] : [];
    const body = `
    ${renderProgressBar(1, loc)}
    <p class="greeting">${es ? `Estimado/a ${safeName},` : `Dear ${safeName},`}</p>
    <p class="intro-text">${es ? `Hemos recibido su solicitud de arrendamiento para <strong>${safeProp}</strong>. Su expediente ha sido registrado oficialmente bajo el número de referencia indicado arriba.` : `Choice Properties has officially received your rental application for <strong>${safeProp}</strong>. Your file has been logged under the reference number shown above.`}</p>

    <div class="section">
      <div class="section-label">${es ? 'RESUMEN DE LA SOLICITUD' : 'APPLICATION SUMMARY'}</div>
      <table class="info-table">
        <tr><td>${es ? 'Propiedad' : 'Property'}</td><td><strong>${safeProp}</strong></td></tr>
        <tr><td>${es ? 'Referencia' : 'Reference ID'}</td><td style="font-family:monospace;">${escapeHtml(appId)}</td></tr>
        <tr><td>${es ? 'Fecha de inicio deseada' : 'Requested Move-In'}</td><td>${escapeHtml(fields?.['Requested Move-in Date'] || (es ? 'Por confirmar' : 'To be confirmed'))}</td></tr>
        ${(()=>{
        const rentRaw = Number(String(fields?.['Monthly Rent'] ?? fields?.['Listed Rent'] ?? fields?.['_monthlyRent'] ?? '').replace(/[^0-9.]/g, ''));
        if (!Number.isFinite(rentRaw) || rentRaw <= 0) return '';
        const depRaw = Number(String(fields?.['Security Deposit'] ?? fields?.['_securityDeposit'] ?? rentRaw).replace(/[^0-9.]/g, '')) || rentRaw;
        const estTotal = rentRaw + depRaw;
        return `<tr><td>${es ? 'Renta mensual (ref.)' : 'Listed Monthly Rent'}</td><td>${formatMoney(rentRaw)}/mo</td></tr>` + `<tr><td>${es ? 'Depósito de seguridad (est.)' : 'Security Deposit (est.)'}</td><td>${formatMoney(depRaw)}</td></tr>` + `<tr><td>${es ? 'Mudanza estimada (referencia)' : 'Est. Move-In Snapshot'}</td><td>${formatMoney(estTotal)} <span style="font-size:11px;color:#64748b;">(${es ? 'confirmado en contrato' : 'exact total confirmed in lease'})</span></td></tr>`;
    })()}
        <tr><td>${es ? 'Tarifa de solicitud' : 'Application Fee'}</td><td><strong>${escapeHtml(feeText)}</strong></td></tr>
        ${preferredMethods.length ? `<tr><td>${es ? 'Método(s) preferido(s)' : 'Preferred Method(s)'}</td><td>${preferredMethods.map((m)=>`<span class="pay-pill">${escapeHtml(m)}</span>`).join('')}</td></tr>` : ''}
        ${coList.length ? `<tr><td>${es ? 'Miembros adicionales' : 'Additional Members'}</td><td>${coList.length}</td></tr>` : ''}
      </table>
    </div>

    ${creditApplied ? `
      <div class="callout green">
        <h4>${es ? 'Crédito de Solicitud Aplicado' : 'Application Credit Applied'}</h4>
        <p>${es ? `Se aplicó 1 crédito a esta solicitud y su tarifa queda cubierta.${rawRemainingCredits > 0 ? ` Le queda(n) <strong>${rawRemainingCredits}</strong> crédito(s) disponible(s).` : ''}` : `1 application credit has been applied to cover this application fee.${rawRemainingCredits > 0 ? ` You have <strong>${rawRemainingCredits}</strong> credit(s) remaining.` : ''}`}</p>
      </div>` : `
      <div class="callout amber">
        <h4>${es ? 'Siguiente Paso: Confirmación de Tarifa de Solicitud' : 'Next Step: Application Fee Arrangement'}</h4>
        <p>${es ? 'Un coordinador de arrendamiento de Choice Properties se pondrá en contacto con usted en breve mediante su método de contacto preferido para coordinar el pago de su tarifa de solicitud. La revisión de verificación y evaluación (24 a 48 horas) se activa tan pronto como se confirme el pago.' : 'A Choice Properties leasing coordinator will contact you shortly via your preferred contact method to arrange your application fee. Verification and screening review (24 to 48 hours) begins promptly once payment is confirmed.'}</p>
      </div>`}

    ${coApplicantConsentInviteSent ? `
      <div class="callout blue">
        <h4>${es ? 'Autorizacion de Miembros Adicionales Enviada' : 'Additional Household Member Invitations Sent'}</h4>
        <p>${es ? 'Hemos enviado enlaces privados seguros a los miembros adicionales de su hogar para completar sus datos y autorizacion de evaluación sin generar solicitudes duplicadas.' : 'Secure private links have been sent to your additional household member(s) to complete their details and screening authorization—without creating duplicate applications or duplicate fees.'}</p>
      </div>` : ''}

    <div class="section">
      <div class="section-label">${es ? 'QUE SUCEDE DESPUES' : 'WHAT HAPPENS NEXT'}</div>
      <ul class="steps-list">
        <li><span class="step-badge">1</span>${es ? '<strong>Verificación de expediente:</strong> Confirmación de integridad documental y tarifa de solicitud.' : '<strong>File Verification:</strong> Confirmation of application completeness and fee clearance.'}</li>
        <li><span class="step-badge">2</span>${es ? '<strong>Evaluación (24–48 horas):</strong> Verificación de identidad, ingresos (ingresos verificables para ocupantes), historial de arrendamiento y evaluación correspondiente.' : '<strong>Screening &amp; Review (24–48 hours):</strong> Identity, income (verifiable income for occupying applicants), rental history, and applicable screening evaluation.'}</li>
        <li><span class="step-badge">3</span>${es ? '<strong>Decisión por escrito:</strong> Recibirá una notificación formal por correo electrónico en cuanto se emita la decisión.' : '<strong>Written Decision:</strong> You will receive a formal email notification as soon as underwriting review is complete.'}</li>
      </ul>
    </div>

    <div class="callout">
      <p>${es ? '<strong>Aviso importante:</strong> La recepción de esta solicitud confirma que su expediente está registrado. <strong>No garantiza la aprobación ni retira la propiedad del mercado.</strong> La propiedad permanece disponible hasta que se confirme un depósito de reserva. Una vez procesada la tarifa, aplican los términos de nuestra Política de Créditos de Solicitud (2 créditos en caso de no aprobación o retiro previo al inicio de la revisión).' : '<strong>Important Notice:</strong> Receipt of this application logs your file—it does <strong>not guarantee approval or reserve the property</strong>. The listing remains open until a holding deposit is confirmed. Once processed, your fee is covered under our Application Credit Policy (2 reusable credits if not approved or withdrawn before review begins).'}</p>
      <p style="margin-top:8px;">${es ? 'Si tiene preguntas o desea indicarnos su mejor horario de contacto, responda directamente a este correo.' : 'If you have questions or a preferred time to reach you, simply reply to this email.'}</p>
    </div>

    <div class="cta-wrap">
      <a class="cta-btn" href="${portal}">${es ? 'Seguir Estado de Mi Solicitud' : 'Track My Application'}</a>
    </div>
    ${renderClosing(loc)}`;
    return renderShell({
        title: es ? 'Solicitud Recibida' : 'Application Received',
        eyebrow: es ? 'Confirmación Oficial de Expediente' : 'Official File Confirmation',
        appId,
        statusText: creditApplied ? es ? 'Estado: Recibida — Tarifa Cubierta por Crédito' : 'Status: Received — Fee Covered by Credit' : es ? 'Estado: Recibida — Pendiente de Confirmación de Tarifa' : 'Status: Received — Awaiting Fee Confirmation',
        statusClass: creditApplied ? 'st-green' : 'st-amber',
        body,
        locale: loc
    });
}
function applicationIncompleteHtml(opts) {
    const loc = normalizeLocale(opts.locale);
    const es = loc === 'es';
    const portal = escapeHtml(opts.portalUrl || getDirectTenantPortalUrl(opts.appId));
    const due = opts.dueDate ? formatDate(opts.dueDate, loc) : es ? '48 horas desde este correo' : '48 hours from this notice';
    const items = opts.missingItems && opts.missingItems.length ? opts.missingItems : opts.message ? [
        opts.message
    ] : [
        es ? 'Documentación de respaldo pendiente o autorizacion de miembro del hogar.' : 'Supporting verification documents or household member consent.'
    ];
    const subject = es ? `Elementos pendientes para su solicitud — ${shortProp(opts.propertyAddress)} (Ref ${opts.appId})` : `Items needed for your application — ${shortProp(opts.propertyAddress)} (Ref ${opts.appId})`;
    const body = `
    ${renderProgressBar(1, loc)}
    <p class="greeting">${es ? `Estimado/a ${escapeHtml(opts.firstName)},` : `Dear ${escapeHtml(opts.firstName)},`}</p>
    <p class="intro-text">${es ? `Gracias por enviar su solicitud para <strong>${escapeHtml(opts.propertyAddress)}</strong>. Antes de iniciar la revisión de evaluación (24 a 48 horas), necesitamos los siguientes elementos pendientes:` : `Thank you for submitting your application for <strong>${escapeHtml(opts.propertyAddress)}</strong>. Before we can initiate verification and screening review (24 to 48 hours), the following item(s) are required:`}</p>
    <div class="callout amber">
      <h4>${es ? 'Elementos Pendientes' : 'Missing Items Required'}</h4>
      <ul>${items.map((it)=>`<li>${escapeHtml(it)}</li>`).join('')}</ul>
      <p style="margin-top:8px;"><strong>${es ? 'Fecha limite recomendada' : 'Requested Completion By'}:</strong> ${escapeHtml(due)}</p>
    </div>
    <p class="intro-text" style="font-size:13px;">${es ? 'La propiedad permanece disponible mientras su expediente está incompleto. Por su seguridad, suba documentos únicamente a través de su portal seguro.' : 'The property remains open while your file is incomplete. For your security, please upload all documents directly through your secure portal rather than sending sensitive files by regular email.'}</p>
    <div class="cta-wrap">
      <a class="cta-btn" href="${portal}">${es ? 'Completar Mi Solicitud' : 'Complete My Application'}</a>
    </div>
    ${renderClosing(loc)}`;
    return {
        subject,
        html: renderShell({
            title: es ? 'Elementos Pendientes en Su Solicitud' : 'Additional Items Needed to Begin Review',
            eyebrow: es ? 'Control de Expediente' : 'Application Intake',
            appId: opts.appId,
            statusText: es ? 'Estado: Incompleta — Elementos Pendientes' : 'Status: Incomplete — Items Needed',
            statusClass: 'st-amber',
            body,
            locale: loc
        })
    };
}
function statusUpdateHtml(appId, firstName, status, reason, dashboardLink, propertyAddress, propertyName, propertyState, applicantFullName, opts) {
    void propertyState;
    const loc = normalizeLocale(opts?.locale);
    const es = loc === 'es';
    const portal = escapeHtml(dashboardLink || getDirectTenantPortalUrl(appId));
    const safeName = escapeHtml(applicantFullName && applicantFullName.trim() ? applicantFullName.trim() : firstName);
    const safeProp = escapeHtml(propertyName || propertyAddress);
    const safeReason = reason ? escapeHtml(reason) : '';
    if (status === 'under_review') {
        const body = `
      ${renderProgressBar(2, loc)}
      <p class="greeting">${es ? `Estimado/a ${safeName},` : `Dear ${safeName},`}</p>
      <p class="intro-text">${es ? `Su solicitud para <strong>${safeProp}</strong> se encuentra actualmente en <strong>revisión activa de verificación y evaluación</strong>.` : `Your rental application for <strong>${safeProp}</strong> is currently in <strong>active verification and underwriting review</strong>.`}</p>
      <div class="callout blue">
        <h4>${es ? 'Plazo estimado: 24 a 48 horas' : 'Expected Review Window: 24 to 48 Hours'}</h4>
        <p>${es ? 'Nuestro equipo esta completando la verificación de identidad, ingresos, historial de arrendamiento y evaluación correspondiente. No se requiere ninguna acción adicional en este momento.' : 'Our Verification &amp; Underwriting Desk is completing identity verification, income validation, rental history review, and applicable screening checks. No action is needed from you right now.'}</p>
      </div>
      ${safeReason ? `<div class="callout"><p>${safeReason}</p></div>` : ''}
      <div class="cta-wrap"><a class="cta-btn" href="${portal}">${es ? 'Ver Estado en Vivo' : 'View Live Status'}</a></div>
      ${renderClosing(loc)}`;
        return renderShell({
            title: es ? 'Su Solicitud Esta en Revisión' : 'Your Application Is Under Review',
            eyebrow: es ? 'Actualización de Evaluación' : 'Verification & Underwriting',
            appId,
            statusText: es ? 'Estado: En Revisión Activa (24–48 horas)' : 'Status: Under Active Review (24–48 hours)',
            statusClass: 'st-blue',
            body,
            locale: loc
        });
    }
    if (status === 'additional_info_required') {
        const body = `
      ${renderProgressBar(2, loc)}
      <p class="greeting">${es ? `Estimado/a ${safeName},` : `Dear ${safeName},`}</p>
      <p class="intro-text">${es ? `Para finalizar la evaluación de su solicitud para <strong>${safeProp}</strong>, necesitamos información o documentación adicional.` : `To finalize underwriting review for your application at <strong>${safeProp}</strong>, we require the following additional information or documentation.`}</p>
      <div class="callout amber">
        <h4>${es ? 'Información Solicitada' : 'Requested Information'}</h4>
        <p>${safeReason || (es ? 'Por favor ingrese a su portal seguro para revisar y subir la documentación solicitada.' : 'Please sign in to your secure portal to review and upload the requested verification item(s).')}</p>
      </div>
      <p class="intro-text" style="font-size:13px;">${es ? 'No se ha tomado una decisión final todavia. Responder con prontitud nos permite mantener su plazo de revisión de 24 a 48 horas.' : 'No final decision has been made yet. Prompt submission keeps your 24 to 48 hour review timeline on track.'}</p>
      <div class="cta-wrap"><a class="cta-btn" href="${portal}">${es ? 'Subir Documentación Segura' : 'Upload Requested Items'}</a></div>
      ${renderClosing(loc)}`;
        return renderShell({
            title: es ? 'Información Adicional Solicitada' : 'Additional Information Requested',
            eyebrow: es ? 'Verificación en Curso' : 'Underwriting Follow-Up',
            appId,
            statusText: es ? 'Estado: Información Adicional Requerida' : 'Status: Additional Information Required',
            statusClass: 'st-amber',
            body,
            locale: loc
        });
    }
    if (status === 'waitlisted') {
        const body = `
      ${renderProgressBar(3, loc)}
      <p class="greeting">${es ? `Estimado/a ${safeName},` : `Dear ${safeName},`}</p>
      <p class="intro-text">${es ? `Gracias por su interes en <strong>${safeProp}</strong>. Su solicitud ha sido colocada en <strong>lista de espera (alterno calificado)</strong> mientras se concluye el proceso con una solicitud previa.` : `Thank you for applying for <strong>${safeProp}</strong>. Your application has been placed on our <strong>priority waitlist</strong> as a qualified alternate while an earlier file proceeds.`}</p>
      ${safeReason ? `<div class="callout amber"><p>${safeReason}</p></div>` : ''}
      <div class="callout">
        <p>${es ? 'No se requiere ningun depósito de reserva mientras se encuentra en lista de espera. Si la propiedad vuelve a estar disponible, nos comunicaremos con usted de inmediato.' : 'No holding deposit is required while you are waitlisted. If the property becomes available, our leasing team will contact you promptly with next steps.'}</p>
      </div>
      <div class="cta-wrap"><a class="cta-btn" href="${portal}">${es ? 'Ver Estado de Solicitud' : 'View Application Status'}</a></div>
      ${renderClosing(loc)}`;
        return renderShell({
            title: es ? 'Actualización: Lista de Espera' : 'Application Update — Waitlisted',
            eyebrow: es ? 'Decisión de Solicitud' : 'Application Decision',
            appId,
            statusText: es ? 'Estado: En Lista de Espera' : 'Status: Waitlisted',
            statusClass: 'st-amber',
            body,
            locale: loc
        });
    }
    if (status === 'approved') {
        const body = `
      ${renderProgressBar(3, loc)}
      <p class="greeting">${es ? `Estimado/a ${safeName},` : `Dear ${safeName},`}</p>
      <p class="intro-text">${es ? `Su solicitud de arrendamiento para <strong>${safeProp}</strong> ha sido <strong>aprobada</strong>.` : `Your rental application for <strong>${safeProp}</strong> has been <strong>approved</strong>.`}</p>
      <div class="section">
        <div class="section-label">${es ? 'RESUMEN DE TERMINOS APROBADOS' : 'APPROVED TERMS SUMMARY'}</div>
        <table class="info-table">
          <tr><td>${es ? 'Propiedad' : 'Property'}</td><td><strong>${safeProp}</strong></td></tr>
          ${opts?.rent ? `<tr><td>${es ? 'Renta mensual' : 'Monthly Rent'}</td><td><strong>${formatMoney(opts.rent)}</strong></td></tr>` : ''}
          ${opts?.deposit ? `<tr><td>${es ? 'Depósito de seguridad' : 'Security Deposit'}</td><td>${formatMoney(opts.deposit)}</td></tr>` : ''}
          ${opts?.startDate ? `<tr><td>${es ? 'Fecha de inicio objetivo' : 'Target Move-In'}</td><td>${escapeHtml(opts.startDate)}</td></tr>` : ''}
          ${opts?.term ? `<tr><td>${es ? 'Duracion del contrato' : 'Lease Term'}</td><td>${escapeHtml(opts.term)}</td></tr>` : ''}
        </table>
      </div>
      ${safeReason ? `<div class="callout green"><p>${safeReason}</p></div>` : ''}
      <div class="callout amber">
        <h4>${es ? 'Distinción Importante y Siguiente Paso' : 'Key Distinction &amp; Next Step'}</h4>
        <p>${es ? 'La aprobación confirma que su solicitud califica, pero <strong>aún no retira la propiedad del mercado ni constituye un contrato de arrendamiento</strong>. En breve recibirá instrucciones por separado para su <strong>depósito de reserva</strong> (100% acreditado a sus costos de mudanza al firmar el contrato, con ventana de reserva exclusiva de 7 a 14 días).' : 'Approval confirms your eligibility—it does <strong>not yet remove the property from active availability or create an executed lease</strong>. You will receive separate written instructions regarding your <strong>holding deposit</strong> (credited 100% toward your move-in costs upon lease execution, providing an exclusive 7 to 14 day hold window).'}</p>
      </div>
      <div class="cta-wrap"><a class="cta-btn" href="${portal}">${es ? 'Ir a Mi Portal' : 'Open Applicant Portal'}</a></div>
      ${renderClosing(loc)}`;
        return renderShell({
            title: es ? 'Solicitud Aprobada' : 'Application Approved',
            eyebrow: es ? 'Decision Oficial de Evaluación' : 'Official Underwriting Decision',
            appId,
            statusText: es ? 'Estado: Aprobada — Lista para Reserva' : 'Status: Approved — Eligible for Reservation',
            statusClass: 'st-green',
            body,
            locale: loc
        });
    }
    const body = `
    ${renderProgressBar(3, loc)}
    <p class="greeting">${es ? `Estimado/a ${safeName},` : `Dear ${safeName},`}</p>
    <p class="intro-text">${es ? `Gracias por su interes en <strong>${safeProp}</strong>. Tras una evaluación cuidadosa de su expediente conforme a nuestros criterios objetivos publicados, lamentamos informarle que <strong>no podemos aprobar esta solicitud</strong> en este momento.` : `Thank you for applying for <strong>${safeProp}</strong>. After completing a careful evaluation against our published rental criteria, we regret to inform you that we are <strong>unable to approve your application</strong> for this property.`}</p>
    ${safeReason ? `<div class="callout red"><h4>${es ? 'Detalle de la Decision' : 'Decision Summary'}</h4><p>${safeReason}</p></div>` : ''}
    ${renderCraBlock(opts?.cra, loc)}
    ${renderCreditPolicyBox(opts?.creditNotice, loc)}
    <div class="cta-wrap"><a class="cta-btn" href="${POLICY_BASE_URL}/listings.html">${es ? 'Explorar Propiedades Disponibles' : 'Browse Available Properties'}</a></div>
    ${renderClosing(loc)}`;
    return renderShell({
        title: es ? 'Decisión de Solicitud: No Aprobada' : 'Application Decision — Not Approved',
        eyebrow: es ? 'Notificación Oficial' : 'Official Decision Notice',
        appId,
        statusText: es ? 'Estado: No Aprobada' : 'Status: Not Approved',
        statusClass: 'st-red',
        body,
        locale: loc
    });
}
function approvalEmailHtml(firstName, propertyAddress, message) {
    return statusUpdateHtml('', firstName, 'approved', message, getDirectTenantPortalUrl(), propertyAddress);
}
function denialEmailHtml(firstName, propertyAddress, message) {
    return statusUpdateHtml('', firstName, 'denied', message, getDirectTenantPortalUrl(), propertyAddress);
}
function waitlistedEmailHtml(firstName, propertyAddress, message) {
    return statusUpdateHtml('', firstName, 'waitlisted', message, getDirectTenantPortalUrl(), propertyAddress);
}
function processingUpdateHtml(opts) {
    const loc = normalizeLocale(opts.locale);
    const es = loc === 'es';
    const portal = escapeHtml(opts.portalUrl || getDirectTenantPortalUrl(opts.appId));
    const eta = opts.expectedBy ? formatDate(opts.expectedBy, loc) : es ? 'dentro de las proximas 24 horas' : 'within the next 24 hours';
    const body = `
    ${renderProgressBar(2, loc)}
    <p class="greeting">${es ? `Estimado/a ${escapeHtml(opts.firstName)},` : `Dear ${escapeHtml(opts.firstName)},`}</p>
    <p class="intro-text">${es ? `Le compartimos una breve actualización sobre su solicitud para <strong>${escapeHtml(opts.propertyAddress)}</strong>. Su expediente permanece en <strong>evaluación activa</strong>.` : `This is a brief update on your application for <strong>${escapeHtml(opts.propertyAddress)}</strong>. Your file remains in <strong>active verification and underwriting review</strong>.`}</p>
    ${opts.message ? `<div class="callout blue"><p>${escapeHtml(opts.message)}</p></div>` : ''}
    <p class="intro-text">${es ? `No se requiere ninguna acción de su parte. Esperamos compartir su próxima actualización o decision final <strong>${escapeHtml(eta)}</strong>.` : `No action is required from you right now. We expect to provide your next update or final decision <strong>${escapeHtml(eta)}</strong>.`}</p>
    <div class="cta-wrap"><a class="cta-btn" href="${portal}">${es ? 'Seguir Estado' : 'Check Application Status'}</a></div>
    ${renderClosing(loc)}`;
    return {
        subject: es ? `Actualización: Solicitud en Revisión — ${shortProp(opts.propertyAddress)} (Ref: ${opts.appId})` : `Status Update: Application Under Review — ${shortProp(opts.propertyAddress)} (Ref: ${opts.appId})`,
        html: renderShell({
            title: es ? 'Revisión de Solicitud en Curso' : 'Application Review in Progress',
            eyebrow: es ? 'Actualización de Estado' : 'Review Status Update',
            appId: opts.appId,
            statusText: es ? 'Estado: Verificación en Progreso' : 'Status: Active Verification in Progress',
            statusClass: 'st-blue',
            body,
            locale: loc
        })
    };
}
function conditionalApprovalHtml(opts) {
    const loc = normalizeLocale(opts.locale);
    const es = loc === 'es';
    const portal = escapeHtml(opts.portalUrl || getDirectTenantPortalUrl(opts.appId));
    const due = opts.dueDate ? formatDate(opts.dueDate, loc) : es ? '24 a 48 horas desde este aviso' : '24 to 48 hours from this notice';
    const body = `
    ${renderProgressBar(3, loc)}
    <p class="greeting">${es ? `Estimado/a ${escapeHtml(opts.firstName)},` : `Dear ${escapeHtml(opts.firstName)},`}</p>
    <p class="intro-text">${es ? `Tras evaluar su solicitud para <strong>${escapeHtml(opts.propertyAddress)}</strong>, nos complace ofrecerle una <strong>Aprobación Condicional</strong> sujeta a los siguientes requisitos:` : `Following review of your application for <strong>${escapeHtml(opts.propertyAddress)}</strong>, Choice Properties is pleased to offer <strong>Conditional Approval</strong> subject to the requirement(s) below:`}</p>
    <div class="callout amber">
      <h4>${es ? 'Condición(es) para Aprobación Final' : 'Condition(s) Required for Final Approval'}</h4>
      <p>${escapeHtml(opts.conditionText)}</p>
      <p style="margin-top:6px;"><strong>${es ? 'Fecha limite de respuesta' : 'Response Deadline'}:</strong> ${escapeHtml(due)}</p>
    </div>
    ${opts.rent || opts.deposit || opts.startDate ? `
    <div class="section">
      <div class="section-label">${es ? 'TERMINOS PROPUESTOS' : 'PROPOSED TERMS'}</div>
      <table class="info-table">
        ${opts.rent ? `<tr><td>${es ? 'Renta mensual' : 'Monthly Rent'}</td><td><strong>${formatMoney(opts.rent)}</strong></td></tr>` : ''}
        ${opts.deposit ? `<tr><td>${es ? 'Depósito de seguridad' : 'Security Deposit'}</td><td>${formatMoney(opts.deposit)}</td></tr>` : ''}
        ${opts.startDate ? `<tr><td>${es ? 'Fecha objetivo' : 'Target Move-In'}</td><td>${escapeHtml(opts.startDate)}</td></tr>` : ''}
        ${opts.term ? `<tr><td>${es ? 'Plazo' : 'Lease Term'}</td><td>${escapeHtml(opts.term)}</td></tr>` : ''}
      </table>
    </div>` : ''}
    ${renderCraBlock(opts.cra, loc)}
    <div class="callout"><p>${es ? 'La propiedad <strong>no está reservada</strong> ni se emite contrato definitivo hasta que las condiciones sean aceptadas y completadas y se confirme el depósito de reserva.' : 'Note: The property is <strong>not reserved</strong> and final lease issuance does not begin until all conditions are fulfilled and reservation steps are completed.'}</p></div>
    <div class="cta-wrap"><a class="cta-btn" href="${portal}">${es ? 'Responder en Mi Portal' : 'Respond in My Portal'}</a></div>
    ${renderClosing(loc)}`;
    return {
        subject: es ? `Aprobación condicional — ${shortProp(opts.propertyAddress)} (Ref ${opts.appId})` : `Conditional approval update — ${shortProp(opts.propertyAddress)} (Ref ${opts.appId})`,
        html: renderShell({
            title: es ? 'Aprobación Condicional' : 'Conditional Approval Offered',
            eyebrow: es ? 'Decisión de Evaluación' : 'Underwriting Decision',
            appId: opts.appId,
            statusText: es ? 'Estado: Aprobada Condicionalmente — Respuesta Requerida' : 'Status: Conditionally Approved — Response Required',
            statusClass: 'st-amber',
            body,
            locale: loc
        })
    };
}
function paymentConfirmedHtml(firstName, propertyAddress, amount, method, ref, message, phone, appId, propertyName, optsOrCount, _legacyFeePerAdult, _legacyHasCoApplicant = false, _legacyCoApplicantConsent = false) {
    void phone;
    const opts = optsOrCount && typeof optsOrCount === 'object' ? optsOrCount : {};
    const loc = normalizeLocale(opts.locale);
    const es = loc === 'es';
    const portal = escapeHtml(getDirectTenantPortalUrl(appId));
    const propLabel = escapeHtml(propertyName || propertyAddress);
    const breakdown = Array.isArray(opts.feeBreakdown) ? opts.feeBreakdown : [];
    const body = `
    ${renderProgressBar(2, loc)}
    <p class="greeting">${es ? `Estimado/a ${escapeHtml(firstName)},` : `Dear ${escapeHtml(firstName)},`}</p>
    <p class="intro-text">${es ? `Confirmamos que su pago para <strong>${propLabel}</strong> ha sido recibido y verificado. Su expediente avanza a revisión activa (plazo estimado: <strong>24 a 48 horas</strong>).` : `This confirms your payment for <strong>${propLabel}</strong> has been received and verified. Your application is now moving into active verification and underwriting review (<strong>24 to 48 hours</strong>).`}</p>
    <div class="section">
      <div class="section-label">${es ? 'RECIBO OFICIAL DE PAGO' : 'OFFICIAL PAYMENT RECEIPT'}</div>
      <table class="info-table">
        ${opts.receiptNumber ? `<tr><td>${es ? 'Recibo #' : 'Receipt #'}</td><td style="font-family:monospace;"><strong>${escapeHtml(opts.receiptNumber)}</strong></td></tr>` : ''}
        ${amount !== undefined && amount !== '' ? `<tr><td>${es ? 'Monto confirmado' : 'Amount Verified'}</td><td><strong>${formatMoney(amount)}</strong></td></tr>` : ''}
        ${method ? `<tr><td>${es ? 'Método' : 'Method'}</td><td>${escapeHtml(method)}</td></tr>` : ''}
        ${ref ? `<tr><td>${es ? 'Referencia' : 'Transaction Ref'}</td><td style="font-family:monospace;">${escapeHtml(ref)}</td></tr>` : ''}
        <tr><td>${es ? 'Propiedad' : 'Property'}</td><td>${propLabel}</td></tr>
      </table>
    </div>
    ${breakdown.length ? `
    <div class="section">
      <div class="section-label">${es ? 'DESGLOSE DE TARIFAS' : 'FEE BREAKDOWN'}</div>
      <table class="data-table">
        <thead><tr><th>${es ? 'Participante' : 'Participant'}</th><th>${es ? 'Rol' : 'Role'}</th><th>${es ? 'Tarifa' : 'Fee'}</th></tr></thead>
        <tbody>${breakdown.map((ln)=>`<tr><td>${escapeHtml(ln.name || 'Member')}</td><td>${escapeHtml(ln.role_label || ln.applicant_type || 'Applicant')}</td><td>${ln.included_free ? es ? 'Incluido' : 'Included' : formatMoney(ln.fee ?? 0)}</td></tr>`).join('')}</tbody>
      </table>
    </div>` : ''}
    ${message ? `<div class="callout green"><p>${escapeHtml(message)}</p></div>` : ''}
    ${opts.pendingConsentCount && opts.pendingConsentCount > 0 ? `
      <div class="callout amber">
        <h4>${es ? 'Autorizacion de Hogar Pendiente' : 'Pending Household Authorization'}</h4>
        <p>${es ? `Aún faltan <strong>${opts.pendingConsentCount}</strong> miembro(s) por completar su autorizacion de evaluación. Recuerdeles revisar su correo privado para no retrasar el plazo de 24–48 horas.` : `<strong>${opts.pendingConsentCount}</strong> household member(s) still need to complete screening authorization. Prompt completion ensures your 24–48 hour review proceeds without delay.`}</p>
      </div>` : ''}
    <div class="cta-wrap">
      ${opts.receiptUrl ? `<a class="cta-btn" href="${escapeHtml(opts.receiptUrl)}">${es ? 'Ver / Descargar Recibo' : 'View Official Receipt'}</a>` : `<a class="cta-btn" href="${portal}">${es ? 'Ver Estado en Mi Portal' : 'Open Applicant Portal'}</a>`}
    </div>
    ${renderClosing(loc, es ? 'Operaciones Financieras' : 'Financial Operations')}`;
    return renderShell({
        title: es ? 'Pago Confirmado' : 'Payment Confirmed',
        eyebrow: es ? 'Comprobante Oficial' : 'Official Receipt',
        appId,
        statusText: es ? 'Estado: Pago Verificado — Revisión Activada (24–48 hrs)' : 'Status: Payment Verified — Review Active (24–48 hrs)',
        statusClass: 'st-green',
        body,
        locale: loc
    });
}
function holdingFeeRequestHtml(firstName, propertyAddress, feeAmount, dueDate, message, appId, _applicantPaymentMethods, opts) {
    const loc = normalizeLocale(opts?.locale);
    const es = loc === 'es';
    const portal = escapeHtml(getDirectTenantPortalUrl(appId));
    const amountText = feeAmount !== undefined && feeAmount !== null && feeAmount !== '' && Number(feeAmount) > 0 ? formatMoney(feeAmount) : es ? 'Según lo indicado por escrito' : 'As specified in writing';
    const deadlineText = dueDate ? formatDate(dueDate, loc) : es ? '24 a 48 horas desde este correo' : '24 to 48 hours from this notice';
    const holdText = opts?.holdDays ? es ? `${opts.holdDays} días exclusivos` : `${opts.holdDays} exclusive days` : es ? '7 a 14 días exclusivos (confirmado por escrito)' : '7 to 14 exclusive days (confirmed in writing)';
    const body = `
    ${renderProgressBar(4, loc)}
    <p class="greeting">${es ? `Estimado/a ${escapeHtml(firstName)},` : `Dear ${escapeHtml(firstName)},`}</p>
    <p class="intro-text">${es ? `Su solicitud aprobada para <strong>${escapeHtml(propertyAddress)}</strong> ya es elegible para reserva. Para retirar la propiedad de la disponibilidad activa y reservarla exclusivamente para su hogar mientras se prepara su contrato, se requiere el siguiente <strong>depósito de reserva</strong>:` : `Your approved application for <strong>${escapeHtml(propertyAddress)}</strong> is now eligible for exclusive reservation. To remove the property from active availability while your lease agreement is prepared, the following <strong>holding deposit</strong> is required:`}</p>

    <div class="section">
      <div class="section-label">${es ? 'TERMINOS DE RESERVA' : 'RESERVATION TERMS'}</div>
      <table class="info-table">
        <tr><td>${es ? 'Propiedad' : 'Property'}</td><td><strong>${escapeHtml(propertyAddress)}</strong></td></tr>
        <tr><td>${es ? 'Depósito de reserva' : 'Holding Deposit'}</td><td><strong class="money-total">${escapeHtml(amountText)}</strong></td></tr>
        <tr><td>${es ? 'Plazo de pago' : 'Payment Window'}</td><td><strong>${escapeHtml(deadlineText)}</strong></td></tr>
        <tr><td>${es ? 'Período de reserva exclusiva' : 'Exclusive Hold Period'}</td><td>${escapeHtml(holdText)}</td></tr>
        <tr><td>${es ? 'Aplicación al contrato' : 'Move-In Credit'}</td><td><strong>${es ? '100% acreditado a sus costos de mudanza' : '100% credited toward move-in costs'}</strong></td></tr>
      </table>
    </div>

    <div class="callout amber">
      <h4>${es ? 'Como Completar Su Pago de Reserva' : 'Completing Your Holding Deposit'}</h4>
      <p>${es ? 'Un coordinador de arrendamiento de Choice Properties se pondrá en contacto con usted mediante su canal preferido para finalizar el pago de forma privada. La propiedad permanece abierta a otros solicitantes aprobados hasta que se confirme el depósito.' : 'A Choice Properties leasing coordinator will follow up with you privately via your preferred contact method to finalize payment. The property remains available to other approved applicants until payment is confirmed.'}</p>
    </div>

    ${message ? `<div class="callout"><p>${escapeHtml(message)}</p></div>` : ''}

    <div class="section">
      <div class="section-label">${es ? 'POLITICA DE REEMBOLSO DEL DEPOSITO DE RESERVA' : 'HOLDING DEPOSIT REFUND POLICY'}</div>
      ${renderHoldingRefundTable(loc)}
    </div>

    <div class="callout">
      <p>${es ? '<strong>Aviso:</strong> El depósito de reserva no constituye un contrato de arrendamiento ni autorizacion de ocupacion. Será acreditado en su totalidad al depósito de seguridad / costos de mudanza una vez ejecutado el contrato por todas las partes.' : '<strong>Important:</strong> A holding deposit reserves the property exclusively for lease preparation and does <strong>not</strong> constitute a lease or right of occupancy. It is credited in full (typically to your security deposit) upon lease execution—never an extra charge.'}</p>
    </div>

    <div class="cta-wrap"><a class="cta-btn" href="${portal}">${es ? 'Ver Detalles en Mi Portal' : 'Review Reservation Details'}</a></div>
    ${renderClosing(loc)}`;
    return renderShell({
        title: es ? 'Instrucciones para Depósito de Reserva' : 'Holding Deposit & Reservation Instructions',
        eyebrow: es ? 'Etapa de Reserva' : 'Property Reservation',
        appId,
        statusText: es ? 'Estado: Aprobada — Pendiente de Depósito de Reserva' : 'Status: Approved — Awaiting Holding Deposit',
        statusClass: 'st-amber',
        body,
        locale: loc
    });
}
function holdingPaymentReminderHtml(opts) {
    const loc = normalizeLocale(opts.locale);
    const es = loc === 'es';
    const portal = escapeHtml(opts.portalUrl || getDirectTenantPortalUrl(opts.appId));
    const due = opts.dueDate ? formatDate(opts.dueDate, loc) : es ? 'proximamente' : 'shortly';
    const body = `
    ${renderProgressBar(4, loc)}
    <p class="greeting">${es ? `Estimado/a ${escapeHtml(opts.firstName)},` : `Dear ${escapeHtml(opts.firstName)},`}</p>
    <p class="intro-text">${es ? `Le recordamos que su ventana para completar el depósito de reserva de <strong>${escapeHtml(opts.propertyAddress)}</strong>${opts.feeAmount ? ` (<strong>${formatMoney(opts.feeAmount)}</strong>)` : ''} finaliza el <strong>${escapeHtml(due)}</strong>.` : `This is a reminder that your reservation window to complete the holding deposit for <strong>${escapeHtml(opts.propertyAddress)}</strong>${opts.feeAmount ? ` (<strong>${formatMoney(opts.feeAmount)}</strong>)` : ''} closes on <strong>${escapeHtml(due)}</strong>.`}</p>
    <div class="callout amber">
      <p>${es ? 'Sin el depósito confirmado dentro del plazo indicado, la propiedad podrá ser liberada para otros solicitantes aprobados. Si necesita una extension o tiene alguna pregunta, comuniquese con nuestro equipo antes del vencimiento.' : 'Without a confirmed holding deposit within the stated timeframe, the property may be released to other approved applicants. If you need a brief extension or have questions, please reach out before the deadline.'}</p>
    </div>
    <div class="cta-wrap"><a class="cta-btn" href="${portal}">${es ? 'Ir a Mi Portal' : 'Open Applicant Portal'}</a></div>
    ${renderClosing(loc)}`;
    return {
        subject: es ? `Recordatorio de Reserva — Vence ${due} | ${shortProp(opts.propertyAddress)} (Ref: ${opts.appId})` : `Reminder: Reservation Window Closing | ${shortProp(opts.propertyAddress)} (Ref: ${opts.appId})`,
        html: renderShell({
            title: es ? 'Recordatorio: Depósito de Reserva' : 'Reminder: Holding Deposit Pending',
            eyebrow: es ? 'Aviso de Plazo' : 'Reservation Deadline Reminder',
            appId: opts.appId,
            statusText: es ? 'Estado: Ventana de Reserva por Vencer' : 'Status: Reservation Window Closing Soon',
            statusClass: 'st-amber',
            body,
            locale: loc
        })
    };
}
function holdingFeeReceivedHtml(firstName, propertyAddress, portalUrl, message, feeAmount, remainingBalance, appId, receiptUrl, receiptNumber, locale) {
    const loc = normalizeLocale(locale);
    const es = loc === 'es';
    const portal = escapeHtml(appId ? getDirectTenantPortalUrl(appId) : portalUrl || getDirectTenantPortalUrl());
    const body = `
    ${renderProgressBar(4, loc)}
    <p class="greeting">${es ? `Estimado/a ${escapeHtml(firstName)},` : `Dear ${escapeHtml(firstName)},`}</p>
    <p class="intro-text">${es ? `Confirmamos la recepcion y verificación de su <strong>depósito de reserva</strong> para <strong>${escapeHtml(propertyAddress)}</strong>. La propiedad ha sido reservada exclusivamente para su hogar y retirada de la disponibilidad activa.` : `Choice Properties confirms receipt and verification of your <strong>holding deposit</strong> for <strong>${escapeHtml(propertyAddress)}</strong>. Your unit is now reserved exclusively for your household and removed from active availability.`}</p>
    <div class="section">
      <div class="section-label">${es ? 'COMPROBANTE DE RESERVA' : 'OFFICIAL HOLDING DEPOSIT RECEIPT'}</div>
      <table class="info-table">
        ${receiptNumber ? `<tr><td>${es ? 'Recibo #' : 'Receipt #'}</td><td style="font-family:monospace;"><strong>${escapeHtml(receiptNumber)}</strong></td></tr>` : ''}
        <tr><td>${es ? 'Propiedad reservada' : 'Reserved Property'}</td><td><strong>${escapeHtml(propertyAddress)}</strong></td></tr>
        ${feeAmount !== undefined && Number(feeAmount) > 0 ? `<tr><td>${es ? 'Depósito acreditado' : 'Holding Deposit Verified'}</td><td><strong>${formatMoney(feeAmount)}</strong></td></tr>` : ''}
        ${remainingBalance !== undefined && Number(remainingBalance) >= 0 ? `<tr><td>${es ? 'Saldo est. de mudanza' : 'Est. Remaining Move-In Balance'}</td><td>${formatMoney(remainingBalance)}</td></tr>` : ''}
        <tr><td>${es ? 'Aplicación' : 'Application'}</td><td>${es ? '100% acreditado al contrato de arrendamiento' : '100% credited toward move-in costs upon lease execution'}</td></tr>
      </table>
    </div>
    ${message ? `<div class="callout green"><p>${escapeHtml(message)}</p></div>` : ''}
    <div class="callout blue">
      <h4>${es ? 'Recordatorio de Protección y Plazo' : 'Protection &amp; Timeline Summary'}</h4>
      <p>${es ? 'Su depósito de reserva es <strong>100% reembolsable en cualquier momento antes de firmar el contrato</strong>, incluso si decide no continuar con la propiedad. Por favor espere la confirmación de <strong>Contrato Totalmente Ejecutado</strong> antes de cancelar su vivienda actual o contratar mudanza.' : 'Under our Holding Deposit Policy, your holding deposit is <strong>100% fully refundable at any time prior to lease signing</strong>, even if you decide not to proceed. Please wait until you receive confirmation of a <strong>Fully Executed Lease</strong> before giving notice at your current home or scheduling movers.'}</p>
    </div>
    <div class="cta-wrap">
      ${receiptUrl ? `<a class="cta-btn" href="${escapeHtml(receiptUrl)}">${es ? 'Ver Recibo Oficial' : 'View Official Receipt'}</a>` : `<a class="cta-btn" href="${portal}">${es ? 'Ir a Mi Portal' : 'Open Applicant Portal'}</a>`}
    </div>
    ${renderClosing(loc, es ? 'Operaciones Financieras y Reservas' : 'Financial Operations & Reservations')}`;
    return renderShell({
        title: es ? 'Depósito de Reserva Confirmado' : 'Holding Deposit Confirmed',
        eyebrow: es ? 'Recibo Oficial de Reserva' : 'Official Reservation Receipt',
        appId,
        statusText: es ? 'Estado: Reservada — Retirada del Mercado Activo' : 'Status: Reserved — Off Active Market',
        statusClass: 'st-green',
        body,
        locale: loc
    });
}
function propertyReservedHtml(opts) {
    const loc = normalizeLocale(opts.locale);
    const es = loc === 'es';
    const portal = escapeHtml(opts.portalUrl || getDirectTenantPortalUrl(opts.appId));
    const holdText = opts.holdUntil ? formatDate(opts.holdUntil, loc) : opts.holdDays ? `${opts.holdDays} ${es ? 'días' : 'days'}` : es ? '7 a 14 días' : '7 to 14 days';
    const body = `
    ${renderProgressBar(4, loc)}
    <p class="greeting">${es ? `Estimado/a ${escapeHtml(opts.firstName)},` : `Dear ${escapeHtml(opts.firstName)},`}</p>
    <p class="intro-text">${es ? `<strong>${escapeHtml(opts.propertyAddress)}</strong> esta ahora <strong>oficialmente reservada</strong> para su hogar y ha sido retirada de la disponibilidad publica.` : `<strong>${escapeHtml(opts.propertyAddress)}</strong> is now <strong>officially reserved</strong> exclusively for your household and has been removed from public availability.`}</p>
    <div class="section">
      <div class="section-label">${es ? 'RESUMEN DE LA RESERVA' : 'OFFICIAL RESERVATION SUMMARY'}</div>
      <table class="info-table">
        <tr><td>${es ? 'Propiedad' : 'Property'}</td><td><strong>${escapeHtml(opts.propertyAddress)}</strong></td></tr>
        ${opts.holdingAmount ? `<tr><td>${es ? 'Depósito acreditado' : 'Verified Holding Deposit'}</td><td>${formatMoney(opts.holdingAmount)}</td></tr>` : ''}
        <tr><td>${es ? 'Vigencia exclusiva' : 'Exclusive Hold Window'}</td><td>${escapeHtml(holdText)}</td></tr>
        <tr><td>${es ? 'Entrega estimada del contrato' : 'Estimated Lease Delivery'}</td><td>${escapeHtml(opts.leaseEta || (es ? '1 a 2 días habiles' : '1 to 2 business days'))}</td></tr>
      </table>
    </div>
    <div class="callout amber">
      <p>${es ? '<strong>Recordatorio:</strong> Una propiedad reservada garantiza exclusividad mientras preparamos su contrato; <strong>aún no constituye un contrato ejecutado</strong>. Una vez recibido el contrato, todos los firmantes contaran con 48 a 72 horas para firmar electronicamente.' : '<strong>Important:</strong> Reserved status protects your exclusivity while your lease is prepared; it is <strong>not yet an executed lease</strong>. Once delivered, all required signers will have 48 to 72 hours to complete electronic signature.'}</p>
    </div>
    <div class="cta-wrap"><a class="cta-btn" href="${portal}">${es ? 'Ver Mi Reserva' : 'View Reservation Status'}</a></div>
    ${renderClosing(loc)}`;
    return {
        subject: es ? `Propiedad Oficialmente Reservada — ${shortProp(opts.propertyAddress)} (Ref: ${opts.appId})` : `Property Officially Reserved — ${shortProp(opts.propertyAddress)} (Ref: ${opts.appId})`,
        html: renderShell({
            title: es ? 'Propiedad Oficialmente Reservada' : 'Property Officially Reserved',
            eyebrow: es ? 'Confirmación de Exclusividad' : 'Exclusivity Confirmed',
            appId: opts.appId,
            statusText: es ? 'Estado: Reservada Oficialmente — Preparando Contrato' : 'Status: Officially Reserved — Lease Prep Next',
            statusClass: 'st-green',
            body,
            locale: loc
        })
    };
}
function leasePreparationHtml(opts) {
    const loc = normalizeLocale(opts.locale);
    const es = loc === 'es';
    const portal = escapeHtml(opts.portalUrl || getDirectTenantPortalUrl(opts.appId));
    const body = `
    ${renderProgressBar(5, loc)}
    <p class="greeting">${es ? `Estimado/a ${escapeHtml(opts.firstName)},` : `Dear ${escapeHtml(opts.firstName)},`}</p>
    <p class="intro-text">${es ? `Nuestro equipo de contratos esta preparando su Contrato de Arrendamiento y divulgaciones para <strong>${escapeHtml(opts.propertyAddress)}</strong>. Por favor responda dentro de 24 horas si algun dato requiere correccion:` : `Our Lease Coordination team is preparing your Lease Agreement and required disclosures for <strong>${escapeHtml(opts.propertyAddress)}</strong>. Please reply within 24 hours if any detail below needs correction:`}</p>
    <table class="info-table">
      ${opts.lesseeNames ? `<tr><td>${es ? 'Nombre(s) legal(es)' : 'Legal Name(s)'}</td><td>${escapeHtml(opts.lesseeNames)}</td></tr>` : ''}
      ${opts.startDate ? `<tr><td>${es ? 'Inicio del contrato' : 'Lease Start Date'}</td><td>${escapeHtml(opts.startDate)}</td></tr>` : ''}
      ${opts.term ? `<tr><td>${es ? 'Plazo' : 'Lease Term'}</td><td>${escapeHtml(opts.term)}</td></tr>` : ''}
      <tr><td>${es ? 'Entrega estimada' : 'Expected Delivery'}</td><td>${escapeHtml(opts.expectedBy || (es ? '1 a 2 días habiles' : '1 to 2 business days'))}</td></tr>
    </table>
    <div class="cta-wrap"><a class="cta-btn" href="${portal}">${es ? 'Revisar Mi Portal' : 'Open Applicant Portal'}</a></div>
    ${renderClosing(loc, es ? 'Coordinación de Contratos' : 'Lease Coordination Desk')}`;
    return {
        subject: es ? `Preparación de Contrato en Curso — ${shortProp(opts.propertyAddress)} (Ref: ${opts.appId})` : `Lease Preparation in Progress — ${shortProp(opts.propertyAddress)} (Ref: ${opts.appId})`,
        html: renderShell({
            title: es ? 'Contrato en Preparación' : 'Lease Preparation in Progress',
            eyebrow: es ? 'Coordinación de Contratos' : 'Lease Preparation',
            appId: opts.appId,
            statusText: es ? 'Estado: Preparando Documentación del Contrato' : 'Status: Preparing Lease Packet',
            statusClass: 'st-blue',
            body,
            locale: loc
        })
    };
}
function signingEmailHtml(firstName, propertyAddress, signingUrl, appId, leaseData) {
    const loc = normalizeLocale(leaseData?.locale);
    const es = loc === 'es';
    const esignLaw = getESignText(leaseData?.propertyState || '');
    const safeUrl = escapeHtml(signingUrl);
    const body = `
    ${renderProgressBar(5, loc)}
    <p class="greeting">${es ? `Estimado/a ${escapeHtml(firstName)},` : `Dear ${escapeHtml(firstName)},`}</p>
    <p class="intro-text">${es ? `Su Contrato de Arrendamiento y anexos para <strong>${escapeHtml(propertyAddress)}</strong> están listos para su revisión y firma electrónica. Revise el resumen de términos clave abajo y lea el documento completo antes de firmar.` : `Your Lease Agreement and required addenda for <strong>${escapeHtml(propertyAddress)}</strong> are ready for review and electronic signature. Please review the Key Terms Snapshot below and read the complete Lease Agreement carefully before signing.`}</p>
    <div class="section">
      <div class="section-label">${es ? 'RESUMEN DE TERMINOS CLAVE' : 'KEY TERMS SNAPSHOT'}</div>
      <table class="info-table">
        <tr><td>${es ? 'Propiedad' : 'Property'}</td><td><strong>${escapeHtml(propertyAddress)}</strong></td></tr>
        ${leaseData?.startDate ? `<tr><td>${es ? 'Inicio' : 'Lease Start'}</td><td>${escapeHtml(leaseData.startDate)}</td></tr>` : ''}
        ${leaseData?.endDate ? `<tr><td>${es ? 'Fin' : 'Lease End'}</td><td>${escapeHtml(leaseData.endDate)}</td></tr>` : ''}
        ${leaseData?.term ? `<tr><td>${es ? 'Plazo' : 'Term'}</td><td>${escapeHtml(leaseData.term)}</td></tr>` : ''}
        ${leaseData?.rent ? `<tr><td>${es ? 'Renta mensual' : 'Monthly Rent'}</td><td><strong>${formatMoney(leaseData.rent)}</strong></td></tr>` : ''}
        ${leaseData?.deposit ? `<tr><td>${es ? 'Depósito de seguridad' : 'Security Deposit'}</td><td>${formatMoney(leaseData.deposit)}</td></tr>` : ''}
        ${leaseData?.adminFee ? `<tr><td>${es ? 'Cargo administrativo' : 'Admin / Move-In Fee'}</td><td>${formatMoney(leaseData.adminFee)}</td></tr>` : ''}
        ${leaseData?.cleaningFee ? `<tr><td>${es ? 'Cargo de limpieza' : 'Cleaning Fee'}</td><td>${formatMoney(leaseData.cleaningFee)}</td></tr>` : ''}
        ${leaseData?.keyDeposit ? `<tr><td>${es ? 'Depósito de llaves' : 'Key Deposit'}</td><td>${formatMoney(leaseData.keyDeposit)}</td></tr>` : ''}
        ${leaseData?.reservationCredit ? `<tr><td>${es ? 'Crédito de reserva' : 'Holding Deposit Credit'}</td><td>&minus;${formatMoney(leaseData.reservationCredit)}</td></tr>` : ''}
        ${leaseData?.moveInCosts ? `<tr><td>${es ? 'Total estimado mudanza' : 'Estimated Move-In Total'}</td><td><strong>${formatMoney(leaseData.moveInCosts)}</strong></td></tr>` : ''}
      </table>
      ${leaseData?.prorationNote ? `<p style="font-size:12px;color:#526579;margin:8px 0 0;line-height:1.5;">${escapeHtml(leaseData.prorationNote)}</p>` : ''}
    </div>
    <div class="callout amber">
      <p>${es ? '<strong>Importante:</strong> Todos los firmantes requeridos deben completar su firma (plazo estandar: <strong>48 a 72 horas</strong>). El contrato <strong>no es definitivo ni vinculante</strong> hasta que Choice Properties realice la contrafirma final y entregue su copia ejecutada. Si tiene preguntas, responda <em>antes</em> de firmar.' : '<strong>Important:</strong> All required parties must sign (standard window: <strong>48 to 72 hours</strong>). The lease is <strong>not fully executed</strong> until Choice Properties completes final countersignature and delivers your executed PDF copy. Please contact us <em>before</em> signing if you have any questions.'}</p>
    </div>
    <div class="cta-wrap">
      <a class="cta-btn" href="${safeUrl}">${es ? 'Revisar y Firmar Contrato' : 'Review &amp; Sign Lease'}</a>
    </div>
    <p style="font-size:11px;color:#708294;line-height:1.5;margin-top:12px;">${es ? 'Firma electrónica respaldada conforme a' : 'Electronic signature governed by'} ${escapeHtml(esignLaw)}.</p>
    ${renderClosing(loc, es ? 'Coordinación de Contratos' : 'Lease Coordination Desk')}`;
    return renderShell({
        title: es ? 'Contrato Listo para Firma' : 'Lease Ready for Review & Signature',
        eyebrow: es ? 'Firma Electrónica Segura' : 'Secure E-Signature Packet',
        appId,
        statusText: es ? 'Estado: Enviado — Pendiente de Firma(s)' : 'Status: Sent — Awaiting Signature(s)',
        statusClass: 'st-blue',
        body,
        locale: loc
    });
}
function leaseSigningReminderHtml(firstName, propertyAddress, portalUrl, message, appId, signingUrl, locale) {
    const loc = normalizeLocale(locale);
    const es = loc === 'es';
    const target = escapeHtml(signingUrl || portalUrl || getDirectTenantPortalUrl(appId));
    const body = `
    ${renderProgressBar(5, loc)}
    <p class="greeting">${es ? `Estimado/a ${escapeHtml(firstName)},` : `Dear ${escapeHtml(firstName)},`}</p>
    <p class="intro-text">${es ? `Le recordamos que su firma electrónica en el Contrato de Arrendamiento para <strong>${escapeHtml(propertyAddress)}</strong> sigue pendiente.` : `This is a friendly reminder that your electronic signature on the Lease Agreement for <strong>${escapeHtml(propertyAddress)}</strong> is still pending.`}</p>
    ${message ? `<div class="callout amber"><p>${escapeHtml(message)}</p></div>` : ''}
    <p class="intro-text" style="font-size:13px;">${es ? 'Completar su firma a tiempo mantiene activa su reserva y evita retrasos en su fecha de entrega. Si necesita aclaracion sobre alguna clausula, responda antes de firmar.' : 'Signing promptly keeps your reservation active and keeps your move-in schedule on track. Please reach out before signing if any section requires clarification.'}</p>
    <div class="cta-wrap"><a class="cta-btn" href="${target}">${es ? 'Completar Firma' : 'Complete Lease Signature'}</a></div>
    ${renderClosing(loc, es ? 'Coordinación de Contratos' : 'Lease Coordination Desk')}`;
    return renderShell({
        title: es ? 'Recordatorio: Firma de Contrato Pendiente' : 'Reminder: Lease Signature Pending',
        eyebrow: es ? 'Recordatorio de Firma' : 'Signature Reminder',
        appId,
        statusText: es ? 'Estado: Acción Requerida — Firma Pendiente' : 'Status: Action Required — Signature Pending',
        statusClass: 'st-amber',
        body,
        locale: loc
    });
}
function signedConfirmHtml(firstName, propertyAddress, appId, leaseData) {
    const loc = normalizeLocale(leaseData?.locale);
    const es = loc === 'es';
    const portal = escapeHtml(getDirectTenantPortalUrl(appId));
    const body = `
    ${renderProgressBar(5, loc)}
    <p class="greeting">${es ? `Estimado/a ${escapeHtml(firstName)},` : `Dear ${escapeHtml(firstName)},`}</p>
    <p class="intro-text">${es ? `Hemos registrado su firma electrónica en el contrato para <strong>${escapeHtml(propertyAddress)}</strong>. Su documento se encuentra ahora pendiente de contrafirma final por parte de Choice Properties (y demás firmantes si aplica).` : `Your electronic signature for <strong>${escapeHtml(propertyAddress)}</strong> has been recorded. Your agreement is now awaiting any remaining signatures and final countersignature by Choice Properties.`}</p>
    <div class="callout blue">
      <p>${es ? '<strong>Recordatorio:</strong> Recibirá una confirmación oficial de <strong>Contrato Totalmente Ejecutado</strong> junto con su PDF final en cuanto todas las firmas concluyan.' : '<strong>Important:</strong> You will receive an official <strong>Lease Fully Executed Confirmation</strong> with your locked final PDF once all signatures—including Choice Properties\' countersignature—are complete.'}</p>
    </div>
    <div class="cta-wrap"><a class="cta-btn" href="${portal}">${es ? 'Ver Estado del Contrato' : 'View Lease Status'}</a></div>
    ${renderClosing(loc, es ? 'Coordinación de Contratos' : 'Lease Coordination Desk')}`;
    return renderShell({
        title: es ? 'Firma Registrada — Pendiente de Contrafirma' : 'Signature Received — Awaiting Countersignature',
        eyebrow: es ? 'Confirmación Parcial' : 'Signature Logged',
        appId,
        statusText: es ? 'Estado: Firmado por Inquilino — Pendiente de Ejecución Final' : 'Status: Tenant Signed — Awaiting Final Execution',
        statusClass: 'st-blue',
        body,
        locale: loc
    });
}
function leaseFullyExecutedHtml(firstName, propertyAddress, portalUrl, appId, leaseData) {
    const loc = normalizeLocale(leaseData?.locale);
    const es = loc === 'es';
    const portal = escapeHtml(portalUrl || getDirectTenantPortalUrl(appId));
    const body = `
    ${renderProgressBar(5, loc)}
    <p class="greeting">${es ? `Estimado/a ${escapeHtml(firstName)},` : `Dear ${escapeHtml(firstName)},`}</p>
    <p class="intro-text">${es ? `Su Contrato de Arrendamiento para <strong>${escapeHtml(propertyAddress)}</strong> esta <strong>totalmente ejecutado</strong>. Todas las firmas requeridas—incluyendo la contrafirma autorizada de Choice Properties—han sido completadas.` : `Your Lease Agreement for <strong>${escapeHtml(propertyAddress)}</strong> is now <strong>fully executed</strong>. All required signatures—including Choice Properties' authorized countersignature—are complete.`}</p>
    <div class="section">
      <div class="section-label">${es ? 'RESUMEN DEL CONTRATO EJECUTADO' : 'EXECUTED LEASE SUMMARY'}</div>
      <table class="info-table">
        <tr><td>${es ? 'Propiedad' : 'Property'}</td><td><strong>${escapeHtml(propertyAddress)}</strong></td></tr>
        ${leaseData?.startDate ? `<tr><td>${es ? 'Inicio' : 'Start Date'}</td><td>${escapeHtml(leaseData.startDate)}</td></tr>` : ''}
        ${leaseData?.endDate ? `<tr><td>${es ? 'Fin' : 'End Date'}</td><td>${escapeHtml(leaseData.endDate)}</td></tr>` : ''}
        ${leaseData?.rent ? `<tr><td>${es ? 'Renta mensual' : 'Monthly Rent'}</td><td>${formatMoney(leaseData.rent)}</td></tr>` : ''}
        ${leaseData?.deposit ? `<tr><td>${es ? 'Depósito de seguridad' : 'Security Deposit'}</td><td>${formatMoney(leaseData.deposit)}</td></tr>` : ''}
        ${leaseData?.reservationCredit ? `<tr><td>${es ? 'Crédito de reserva aplicado' : 'Holding Deposit Credit'}</td><td>&minus;${formatMoney(leaseData.reservationCredit)}</td></tr>` : ''}
        ${leaseData?.remainingBalance !== undefined ? `<tr><td>${es ? 'Saldo restante de mudanza' : 'Remaining Move-In Balance'}</td><td><strong class="money-total">${formatMoney(leaseData.remainingBalance)}</strong></td></tr>` : ''}
      </table>
    </div>
    <div class="callout amber">
      <p>${es ? '<strong>Siguiente paso antes de la entrega de llaves:</strong> La ejecución del contrato establece su arrendamiento; las llaves y el acceso se entregan una vez confirmado el saldo de mudanza y los requisitos previos (servicios y seguro, si aplica). Su copia PDF ejecutada esta disponible en su portal.' : '<strong>Next Step Before Keys:</strong> Lease execution establishes your contract; keys and entry access are released after remaining move-in funds are confirmed and pre-move-in steps (utilities and insurance, if required) are complete. Your executed PDF copy is ready in your portal.'}</p>
    </div>
    <div class="cta-wrap"><a class="cta-btn" href="${portal}">${es ? 'Descargar Contrato Ejecutado' : 'View Executed Lease PDF'}</a></div>
    ${renderClosing(loc, es ? 'Coordinación de Contratos' : 'Lease Coordination Desk')}`;
    return renderShell({
        title: es ? 'Contrato Totalmente Ejecutado' : 'Lease Fully Executed',
        eyebrow: es ? 'Confirmación Contractual' : 'Executed Agreement',
        appId,
        statusText: es ? 'Estado: Ejecutado — Todas las Firmas Completadas' : 'Status: Executed — All Signatures Complete',
        statusClass: 'st-green',
        body,
        locale: loc
    });
}
function moveInStatementHtml(opts) {
    const loc = normalizeLocale(opts.locale);
    const es = loc === 'es';
    const portal = escapeHtml(opts.portalUrl || getDirectTenantPortalUrl(opts.appId));
    const due = opts.dueDate ? formatDate(opts.dueDate, loc) : es ? 'antes de la entrega de llaves' : 'prior to key release';
    const body = `
    ${renderProgressBar(6, loc)}
    <p class="greeting">${es ? `Estimado/a ${escapeHtml(opts.firstName)},` : `Dear ${escapeHtml(opts.firstName)},`}</p>
    <p class="intro-text">${es ? `Con su contrato ejecutado para <strong>${escapeHtml(opts.propertyAddress)}</strong>, a continuación presentamos su <strong>Estado de Cuenta de Mudanza</strong>:` : `With your lease executed for <strong>${escapeHtml(opts.propertyAddress)}</strong>, below is your itemized <strong>Move-In Statement</strong>:`}</p>
    <table class="info-table">
      ${opts.securityDeposit ? `<tr><td>${es ? 'Depósito de seguridad' : 'Security Deposit'}</td><td>${formatMoney(opts.securityDeposit)}</td></tr>` : ''}
      ${opts.firstMonthRent ? `<tr><td>${es ? 'Renta primer mes' : 'First Month Rent'}</td><td>${formatMoney(opts.firstMonthRent)}</td></tr>` : ''}
      ${opts.petDeposit ? `<tr><td>${es ? 'Depósito de mascota' : 'Pet Deposit'}</td><td>${formatMoney(opts.petDeposit)}</td></tr>` : ''}
      ${opts.otherCharges ? `<tr><td>${es ? 'Otros cargos autorizados' : 'Other Lease Charges'}</td><td>${formatMoney(opts.otherCharges)}</td></tr>` : ''}
      <tr><td><strong>${es ? 'Subtotal' : 'Gross Move-In Total'}</strong></td><td><strong>${formatMoney(opts.grossTotal)}</strong></td></tr>
      <tr><td>${es ? 'Menos: Crédito de reserva' : 'Less: Verified Holding Credit'}</td><td style="color:#166534;"><strong>&minus;${formatMoney(opts.holdingCredit)}</strong></td></tr>
      <tr><td><strong>${es ? 'SALDO NETO PENDIENTE' : 'NET BALANCE DUE'}</strong></td><td><strong class="money-total">${formatMoney(opts.netBalance)}</strong></td></tr>
      <tr><td>${es ? 'Fecha limite' : 'Payment Due'}</td><td><strong>${escapeHtml(due)}</strong></td></tr>
    </table>
    <div class="callout amber">
      <p>${es ? 'Nuestro equipo se comunicara mediante su canal preferido para coordinar la liquidacion del saldo restante. Las llaves se entregan una vez confirmado el pago total.' : 'Our leasing desk will coordinate settlement of your remaining balance via your preferred contact method. Keys and access are released once full payment is confirmed.'}</p>
    </div>
    ${opts.message ? `<div class="callout"><p>${escapeHtml(opts.message)}</p></div>` : ''}
    <div class="cta-wrap"><a class="cta-btn" href="${portal}">${es ? 'Ver Estado de Cuenta' : 'View Statement in Portal'}</a></div>
    ${renderClosing(loc, es ? 'Operaciones Financieras' : 'Financial Operations')}`;
    return {
        subject: es ? `Estado de Cuenta de Mudanza — Saldo ${formatMoney(opts.netBalance)} | ${shortProp(opts.propertyAddress)}` : `Move-In Statement — Balance Due ${formatMoney(opts.netBalance)} | ${shortProp(opts.propertyAddress)}`,
        html: renderShell({
            title: es ? 'Estado de Cuenta de Mudanza' : 'Move-In Statement & Balance Due',
            eyebrow: es ? 'Liquidacion Previa a la Entrega' : 'Pre-Move-In Settlement',
            appId: opts.appId,
            statusText: es ? `Saldo Neto: ${formatMoney(opts.netBalance)}` : `Net Balance Due: ${formatMoney(opts.netBalance)}`,
            statusClass: opts.netBalance > 0 ? 'st-amber' : 'st-green',
            body,
            locale: loc
        })
    };
}
function moveInPrepHtml(firstName, propertyAddress, message, appId, leaseData) {
    const loc = normalizeLocale(leaseData?.locale);
    const es = loc === 'es';
    const portal = escapeHtml(getDirectTenantPortalUrl(appId));
    const moveInTotal = leaseData?.moveInCost || (leaseData?.rent && leaseData?.deposit ? Number(leaseData.rent) + Number(leaseData.deposit) : null);
    const creditNum = leaseData?.reservationCredit != null ? Number(leaseData.reservationCredit) : 0;
    const netBalance = leaseData?.remainingBalance != null ? leaseData.remainingBalance : moveInTotal != null && creditNum > 0 ? Math.max(0, Number(moveInTotal) - creditNum) : moveInTotal;
    const body = `
    ${renderProgressBar(6, loc)}
    <p class="greeting">${es ? `Estimado/a ${escapeHtml(firstName)},` : `Dear ${escapeHtml(firstName)},`}</p>
    <p class="intro-text">${es ? `Su mudanza a <strong>${escapeHtml(propertyAddress)}</strong>${leaseData?.startDate ? ` el <strong>${escapeHtml(leaseData.startDate)}</strong>` : ''} se acerca. Complete esta lista antes de su cita de entrega de llaves:` : `Your move-in to <strong>${escapeHtml(propertyAddress)}</strong>${leaseData?.startDate ? ` on <strong>${escapeHtml(leaseData.startDate)}</strong>` : ''} is approaching. Please complete the checklist below prior to your handover appointment:`}</p>
    <ul class="steps-list">
      <li><span class="step-badge">1</span>${es ? '<strong>Servicios publicos:</strong> Active electrico, gas, agua/basura e internet a partir de su fecha de inicio.' : '<strong>Utilities:</strong> Schedule electric, gas, water/trash, and internet activation effective on your lease start date.'}</li>
      <li><span class="step-badge">2</span>${es ? '<strong>Seguro de inquilino (si aplica):</strong> Prepare su comprobante de poliza activa conforme al contrato.' : '<strong>Renters Insurance (if required):</strong> Confirm active coverage meeting your lease requirements.'}</li>
      <li><span class="step-badge">3</span>${es ? '<strong>Identificación y logistica:</strong> Traiga identificación oficial con foto y confirme si aplica reservacion de elevador/HOA.' : '<strong>ID &amp; Building Logistics:</strong> Bring valid government photo ID; confirm any HOA or elevator booking rules if applicable.'}</li>
      ${netBalance != null ? `<li><span class="step-badge">4</span>${es ? `<strong>Saldo de mudanza:</strong> Verifique liquidacion de <strong>${formatMoney(netBalance)}</strong>${creditNum > 0 ? ` (incluye crédito de reserva de ${formatMoney(creditNum)})` : ''}.` : `<strong>Move-In Balance:</strong> Confirm settlement of <strong>${formatMoney(netBalance)}</strong>${creditNum > 0 ? ` (reflects ${formatMoney(creditNum)} holding deposit credit)` : ''}.`}</li>` : ''}
    </ul>
    ${message ? `<div class="callout blue"><p>${escapeHtml(message)}</p></div>` : ''}
    <div class="cta-wrap"><a class="cta-btn" href="${portal}">${es ? 'Ver Lista de Mudanza' : 'Open Move-In Checklist'}</a></div>
    ${renderClosing(loc, es ? 'Administración de Propiedades' : 'Property Management')}`;
    return renderShell({
        title: es ? 'Preparación para Su Mudanza' : 'Move-In Preparation Guide',
        eyebrow: es ? 'Lista Previa a la Entrega' : 'Pre-Move-In Readiness',
        appId,
        statusText: es ? 'Estado: Preparando Entrega de Propiedad' : 'Status: Preparing for Handover',
        statusClass: 'st-blue',
        body,
        locale: loc
    });
}
function moveinEmailHtml(firstName, propertyAddress, moveInDate, message, appId, locale) {
    const loc = normalizeLocale(locale);
    const es = loc === 'es';
    const portal = escapeHtml(getDirectTenantPortalUrl(appId));
    const body = `
    ${renderProgressBar(6, loc)}
    <p class="greeting">${es ? `Estimado/a ${escapeHtml(firstName)},` : `Dear ${escapeHtml(firstName)},`}</p>
    <p class="intro-text">${es ? `Su cita de mudanza y entrega de llaves para <strong>${escapeHtml(propertyAddress)}</strong> esta <strong>confirmada</strong>${moveInDate ? ` para el <strong>${escapeHtml(moveInDate)}</strong>` : ''}.` : `Your move-in and key handover for <strong>${escapeHtml(propertyAddress)}</strong> is <strong>confirmed</strong>${moveInDate ? ` for <strong>${escapeHtml(moveInDate)}</strong>` : ''}.`}</p>
    ${message ? `<div class="callout green"><p>${escapeHtml(message)}</p></div>` : ''}
    <div class="callout"><p>${es ? 'Traiga una identificación oficial con foto. Las llaves y codigos de acceso se entregan exclusivamente en la cita programada.' : 'Please bring valid government photo ID. Keys and access credentials are issued directly upon handover verification.'}</p></div>
    <div class="cta-wrap"><a class="cta-btn" href="${portal}">${es ? 'Ver Detalles de Entrega' : 'View Move-In Details'}</a></div>
    ${renderClosing(loc, es ? 'Administración de Propiedades' : 'Property Management')}`;
    return renderShell({
        title: es ? 'Fecha de Mudanza Confirmada' : 'Move-In Date Confirmed',
        eyebrow: es ? 'Entrega Programada' : 'Scheduled Handover',
        appId,
        statusText: es ? 'Estado: Mudanza Confirmada' : 'Status: Move-In Confirmed',
        statusClass: 'st-green',
        body,
        locale: loc
    });
}
function handoverConfirmationHtml(opts) {
    const loc = normalizeLocale(opts.locale);
    const es = loc === 'es';
    const portal = escapeHtml(opts.portalUrl || getDirectTenantPortalUrl(opts.appId));
    const condDue = opts.conditionDueDate ? formatDate(opts.conditionDueDate, loc) : es ? '7 días calendario desde hoy' : '7 calendar days from today';
    const body = `
    ${renderProgressBar(6, loc)}
    <p class="greeting">${es ? `Estimado/a ${escapeHtml(opts.firstName)},` : `Dear ${escapeHtml(opts.firstName)},`}</p>
    <p class="intro-text">${es ? `Confirmamos la entrega oficial de posesión de <strong>${escapeHtml(opts.propertyAddress)}</strong>${opts.possessionDate ? ` el <strong>${escapeHtml(opts.possessionDate)}</strong>` : ''}.` : `This confirms official transfer of possession for <strong>${escapeHtml(opts.propertyAddress)}</strong>${opts.possessionDate ? ` on <strong>${escapeHtml(opts.possessionDate)}</strong>` : ''}.`}</p>
    <table class="info-table">
      ${opts.keysIssued ? `<tr><td>${es ? 'Llaves / Accesos entregados' : 'Keys &amp; Access Issued'}</td><td>${escapeHtml(opts.keysIssued)}</td></tr>` : ''}
      <tr><td>${es ? 'Plazo informe de condición' : 'Condition Report Window'}</td><td><strong>${escapeHtml(condDue)}</strong></td></tr>
    </table>
    <div class="callout blue"><p>${es ? 'Revise el informe base en su portal y registre cualquier observación preexistente antes de la fecha limite para proteger su registro de depósito de seguridad.' : 'Please review the baseline inspection report in your portal and submit any pre-existing condition notes/photos by the deadline above to protect your security deposit records.'}</p></div>
    <div class="cta-wrap"><a class="cta-btn" href="${portal}">${es ? 'Abrir Informe de Condición' : 'Open Inspection Report'}</a></div>
    ${renderClosing(loc, es ? 'Administración de Propiedades' : 'Property Management')}`;
    return {
        subject: es ? `Posesión Confirmada e Informe de Entrega — ${shortProp(opts.propertyAddress)}` : `Possession Confirmed & Move-In Report — ${shortProp(opts.propertyAddress)}`,
        html: renderShell({
            title: es ? 'Entrega de Propiedad Confirmada' : 'Property Handover Confirmed',
            eyebrow: es ? 'Transferencia Oficial de Posesión' : 'Possession Confirmed',
            appId: opts.appId,
            statusText: es ? 'Estado: Mudanza Completada — Posesión Entregada' : 'Status: Move-In Complete — Possession Transferred',
            statusClass: 'st-green',
            body,
            locale: loc
        })
    };
}
function welcomeHomeHtml(opts) {
    const loc = normalizeLocale(opts.locale);
    const es = loc === 'es';
    const portal = escapeHtml(opts.portalUrl || getDirectTenantPortalUrl(opts.appId));
    const body = `
    <p class="greeting">${es ? `Bienvenido/a a su nuevo hogar, ${escapeHtml(opts.firstName)}.` : `Welcome home, ${escapeHtml(opts.firstName)}.`}</p>
    <p class="intro-text">${es ? `Nos alegra darle la bienvenida a <strong>${escapeHtml(opts.propertyAddress)}</strong>. Aquí tiene una guía rapida para sus primeras semanas:` : `We are glad to welcome you to <strong>${escapeHtml(opts.propertyAddress)}</strong>. Here is a quick-reference guide for your first weeks:`}</p>
    <ul class="steps-list">
      <li><span class="step-badge">1</span>${es ? '<strong>Portal del Residente:</strong> Consulte su contrato, recibos y estado de cuenta en cualquier momento.' : '<strong>Resident Portal:</strong> Access your lease, receipts, and account balance anytime.'}</li>
      <li><span class="step-badge">2</span>${es ? '<strong>Mantenimiento rutinario:</strong> Reporte solicitudes desde su portal con breve descripción y foto.' : '<strong>Routine Maintenance:</strong> Submit requests through your portal with a brief description and photo.'}</li>
      <li><span class="step-badge">3</span>${es ? '<strong>Emergencias 24/7:</strong> En caso de fuga activa, falta de calefacción en clima extremo, falla eléctrica o cerradura insegura, contacte de inmediato' : '<strong>Urgent Issues:</strong> For active leaks, loss of heat in extreme weather, major electrical issues, or insecure locks, contact us immediately'}${opts.emergencyPhone ? `: <strong>${escapeHtml(opts.emergencyPhone)}</strong>.` : '.'}</li>
    </ul>
    ${opts.message ? `<div class="callout green"><p>${escapeHtml(opts.message)}</p></div>` : ''}
    <div class="cta-wrap"><a class="cta-btn" href="${portal}">${es ? 'Ir al Portal del Residente' : 'Open Resident Portal'}</a></div>
    ${renderClosing(loc, es ? 'Servicios al Residente' : 'Resident Services')}`;
    return {
        subject: es ? `Bienvenido/a a Casa — Guía del Residente | ${shortProp(opts.propertyAddress)}` : `Welcome Home — Resident Guide | ${shortProp(opts.propertyAddress)}`,
        html: renderShell({
            title: es ? 'Bienvenido/a a Su Nuevo Hogar' : 'Welcome to Your New Home',
            eyebrow: es ? 'Servicios al Residente' : 'Resident Services',
            appId: opts.appId,
            statusText: es ? 'Estado: Residencia Activa' : 'Status: Active Tenancy',
            statusClass: 'st-green',
            body,
            locale: loc
        })
    };
}
function postMoveInFollowUpHtml(opts) {
    const loc = normalizeLocale(opts.locale);
    const es = loc === 'es';
    const portal = escapeHtml(opts.portalUrl || getDirectTenantPortalUrl(opts.appId));
    const body = `
    <p class="greeting">${es ? `Hola ${escapeHtml(opts.firstName)},` : `Hello ${escapeHtml(opts.firstName)},`}</p>
    <p class="intro-text">${es ? `Ahora que lleva aproximadamente 48 horas en <strong>${escapeHtml(opts.propertyAddress)}</strong>, queremos confirmar que todo funcione correctamente: cerraduras, electrodomesticos, calefacción/aire acondicionado, agua caliente y servicios.` : `Now that you have had about 48 hours to settle into <strong>${escapeHtml(opts.propertyAddress)}</strong>, we are checking in to ensure everything is working smoothly—locks, appliances, heating/cooling, hot water, and utilities.`}</p>
    <div class="callout blue"><p>${es ? `Si algo requiere atención, responda a este correo o reporte el detalle en su portal.${opts.conditionDueDate ? ` Recordatorio: la ventana del informe de condición vence el <strong>${escapeHtml(formatDate(opts.conditionDueDate, loc))}</strong>.` : ''}` : `If anything needs attention, simply reply or submit a quick note in your portal.${opts.conditionDueDate ? ` Friendly reminder: your Move-In Condition Report window remains open through <strong>${escapeHtml(formatDate(opts.conditionDueDate, loc))}</strong>.` : ''}`}</p></div>
    <div class="cta-wrap"><a class="cta-btn" href="${portal}">${es ? 'Ir al Portal del Residente' : 'Open Resident Portal'}</a></div>
    ${renderClosing(loc, es ? 'Servicios al Residente' : 'Resident Services')}`;
    return {
        subject: es ? `Seguimiento a las 48 Horas de Mudanza — ${shortProp(opts.propertyAddress)}` : `48-Hour Move-In Check-In — ${shortProp(opts.propertyAddress)}`,
        html: renderShell({
            title: es ? 'Seguimiento de Mudanza (48 Horas)' : '48-Hour Move-In Check-In',
            eyebrow: es ? 'Cuidado del Residente' : 'Resident Care',
            appId: opts.appId,
            statusClass: 'st-navy',
            body,
            locale: loc
        })
    };
}
function missedDeadlineHtml(opts) {
    const loc = normalizeLocale(opts.locale);
    const es = loc === 'es';
    const portal = escapeHtml(opts.portalUrl || getDirectTenantPortalUrl(opts.appId));
    const action = opts.deadlineLabel || (es ? 'requisito pendiente' : 'required step');
    const body = `
    <p class="greeting">${es ? `Estimado/a ${escapeHtml(opts.firstName)},` : `Dear ${escapeHtml(opts.firstName)},`}</p>
    <p class="intro-text">${es ? `El plazo para completar <strong>${escapeHtml(action)}</strong> respecto a <strong>${escapeHtml(opts.propertyAddress)}</strong>${opts.deadlineDate ? ` (${escapeHtml(opts.deadlineDate)})` : ''} ha vencido.` : `Our deadline to complete <strong>${escapeHtml(action)}</strong> for <strong>${escapeHtml(opts.propertyAddress)}</strong>${opts.deadlineDate ? ` (${escapeHtml(opts.deadlineDate)})` : ''} has passed.`}</p>
    <div class="callout amber"><p>${escapeHtml(opts.message || (es ? 'La propiedad podrá ser liberada a otros solicitantes aprobados. Si ya completo este paso o necesita asistencia inmediata, responda a este correo hoy mismo.' : 'The property may now be released to other approved applicants. If you have already completed this step or need quick assistance, please reply today.'))}</p></div>
    <div class="cta-wrap"><a class="cta-btn" href="${portal}">${es ? 'Ver Estado Actual' : 'Check Current Status'}</a></div>
    ${renderClosing(loc)}`;
    return {
        subject: es ? `Aviso de Plazo Vencido — ${shortProp(opts.propertyAddress)} (Ref: ${opts.appId})` : `Missed Deadline Notice — ${shortProp(opts.propertyAddress)} (Ref: ${opts.appId})`,
        html: renderShell({
            title: es ? 'Aviso de Plazo Vencido' : 'Missed Deadline Notice',
            eyebrow: es ? 'Actualización de Expediente' : 'File Update',
            appId: opts.appId,
            statusText: es ? 'Estado: Plazo Vencido' : 'Status: Deadline Passed',
            statusClass: 'st-amber',
            body,
            locale: loc
        })
    };
}
function clientWithdrawalHtml(opts) {
    const loc = normalizeLocale(opts.locale);
    const es = loc === 'es';
    const stage = opts.stage || 'paid_pre_review';
    const summaryMap = es ? {
        unpaid: 'Su solicitud fue cancelada sin cargo alguno. Sus créditos existentes no se ven afectados.',
        paid_pre_review: 'Como su retiro ocurrio antes del inicio de la revisión activa, aunque la tarifa de solicitud no es reembolsable, se han aplicado automáticamente sus 2 créditos de solicitud conforme a nuestra Política de Créditos.',
        paid_in_review: 'Debido a que la revisión activa ya habia iniciado, la tarifa de solicitud no es reembolsable y no se emiten créditos de solicitud de manera automatica. Si existen circunstancias excepcionales, contacte a nuestro equipo.',
        holding_stage: 'El retiro antes de firmar el contrato califica para un reembolso del 100% de su depósito de reserva conforme a nuestra Política de Depósito de Reserva.'
    } : {
        unpaid: 'Your application has been cancelled at no charge. Any existing application credits remain unaffected.',
        paid_pre_review: 'Because you withdrew after payment but before active screening began, your fee converts automatically into 2 reusable application credits under our Application Credit Policy.',
        paid_in_review: 'Because active screening review had already started, credits are not automatically issued for this withdrawal. Please reply if you have extenuating circumstances.',
        holding_stage: 'Because you withdrew prior to signing the lease, any holding deposit paid is 100% fully refundable under our Holding Deposit Policy.'
    };
    const body = `
    <p class="greeting">${es ? `Estimado/a ${escapeHtml(opts.firstName)},` : `Dear ${escapeHtml(opts.firstName)},`}</p>
    <p class="intro-text">${es ? `Confirmamos el cierre de su solicitud para <strong>${escapeHtml(opts.propertyAddress)}</strong> conforme a su solicitud de retiro.` : `This confirms receipt of your request to withdraw your application for <strong>${escapeHtml(opts.propertyAddress)}</strong>. Your file has been closed.`}</p>
    <div class="callout"><p>${escapeHtml(summaryMap[stage] || summaryMap.paid_pre_review)}</p></div>
    ${stage === 'paid_pre_review' ? renderCreditPolicyBox(opts.creditNotice, loc) : ''}
    ${stage === 'holding_stage' ? renderHoldingRefundTable(loc) : ''}
    ${opts.message ? `<div class="callout"><p>${escapeHtml(opts.message)}</p></div>` : ''}
    <div class="cta-wrap"><a class="cta-btn" href="${POLICY_BASE_URL}/listings.html">${es ? 'Explorar Otras Propiedades' : 'Browse Available Homes'}</a></div>
    ${renderClosing(loc)}`;
    return {
        subject: es ? `Confirmación de Retiro — ${shortProp(opts.propertyAddress)} (Ref: ${opts.appId})` : `Withdrawal Confirmed — ${shortProp(opts.propertyAddress)} (Ref: ${opts.appId})`,
        html: renderShell({
            title: es ? 'Retiro de Solicitud Confirmado' : 'Application Withdrawal Confirmed',
            eyebrow: es ? 'Cierre de Expediente' : 'File Closed',
            appId: opts.appId,
            statusText: es ? 'Estado: Retirada / Cerrada' : 'Status: Withdrawn / Closed',
            statusClass: 'st-slate',
            body,
            locale: loc
        })
    };
}
function transactionCancellationHtml(opts) {
    const loc = normalizeLocale(opts.locale);
    const es = loc === 'es';
    const body = `
    <p class="greeting">${es ? `Estimado/a ${escapeHtml(opts.firstName)},` : `Dear ${escapeHtml(opts.firstName)},`}</p>
    <p class="intro-text">${es ? `Lamentamos informarle que, debido a ${escapeHtml(opts.reason || 'circunstancias imprevistas con la disponibilidad de la propiedad')}, Choice Properties no puede continuar con su proceso para <strong>${escapeHtml(opts.propertyAddress)}</strong>.` : `We regret to inform you that due to ${escapeHtml(opts.reason || 'unforeseen property availability circumstances')}, Choice Properties is unable to proceed with your transaction for <strong>${escapeHtml(opts.propertyAddress)}</strong>.`}</p>
    <div class="callout green">
      <h4>${es ? 'Garantia de Protección al Inquilino — Reembolso Total' : 'Tenant Protection Guarantee — Full Refund'}</h4>
      <p>${es ? `Dado que esta cancelación no se debe a su acción, <strong>el 100% de los pagos aplicables</strong>${opts.refundAmount ? ` (<strong>${formatMoney(opts.refundAmount)}</strong>)` : ''} será reembolsado${opts.refundWindow ? ` dentro de ${escapeHtml(opts.refundWindow)}` : ''}. Además, podemos darle prioridad para una propiedad comparable disponible.` : `Because this cancellation is not due to your actions, <strong>100% of applicable payments received</strong>${opts.refundAmount ? ` (<strong>${formatMoney(opts.refundAmount)}</strong>)` : ''} will be refunded${opts.refundWindow ? ` within ${escapeHtml(opts.refundWindow)}` : ''}. We can also prioritize a rematch to a comparable available listing if desired.`}</p>
    </div>
    <div class="cta-wrap"><a class="cta-btn" href="${POLICY_BASE_URL}/listings.html">${es ? 'Ver Propiedades Comparables' : 'Explore Comparable Homes'}</a></div>
    ${renderClosing(loc, es ? 'Gerencia de Operaciones' : 'Operations Management')}`;
    return {
        subject: es ? `Aviso Importante: Cancelación y Reembolso — ${shortProp(opts.propertyAddress)}` : `Transaction Cancellation & Refund Update — ${shortProp(opts.propertyAddress)} (Ref: ${opts.appId})`,
        html: renderShell({
            title: es ? 'Cancelación de Transacción y Reembolso' : 'Transaction Cancellation & Full Refund',
            eyebrow: es ? 'Garantia de Protección al Inquilino' : 'Tenant Protection Guarantee',
            appId: opts.appId,
            statusText: es ? 'Estado: Cancelada — Reembolso Completo' : 'Status: Cancelled — Full Refund Initiated',
            statusClass: 'st-red',
            body,
            locale: loc
        })
    };
}
function duplicateApplicationHtml(opts) {
    const loc = normalizeLocale(opts.locale);
    const es = loc === 'es';
    const portal = escapeHtml(getDirectTenantPortalUrl(opts.originalAppId));
    const body = `
    <p class="greeting">${es ? `Estimado/a ${escapeHtml(opts.firstName)},` : `Dear ${escapeHtml(opts.firstName)},`}</p>
    <p class="intro-text">${es ? `Detectamos una solicitud duplicada para <strong>${escapeHtml(opts.propertyAddress)}</strong>. Para evitar cargos o tramites dobles, mantendremos activa su solicitud original (<strong>${escapeHtml(opts.originalAppId)}</strong>) y hemos cerrado el registro duplicado (<strong>${escapeHtml(opts.appId)}</strong>).` : `We detected a duplicate submission for <strong>${escapeHtml(opts.propertyAddress)}</strong>. To prevent duplicate charges or processing, your earliest submission (<strong>${escapeHtml(opts.originalAppId)}</strong>) remains active and the duplicate entry (<strong>${escapeHtml(opts.appId)}</strong>) has been closed.`}</p>
    <div class="cta-wrap"><a class="cta-btn" href="${portal}">${es ? 'Ir a Mi Solicitud Activa' : 'Open Active Application'}</a></div>
    ${renderClosing(loc)}`;
    return {
        subject: es ? `Solicitud Duplicada Consolidada — ${shortProp(opts.propertyAddress)} (Ref: ${opts.originalAppId})` : `Duplicate Application Consolidated — ${shortProp(opts.propertyAddress)} (Ref: ${opts.originalAppId})`,
        html: renderShell({
            title: es ? 'Solicitud Duplicada Consolidada' : 'Duplicate Application Consolidated',
            eyebrow: es ? 'Control de Expediente' : 'Application Intake',
            appId: opts.originalAppId,
            statusClass: 'st-slate',
            body,
            locale: loc
        })
    };
}
function firstRentReminderHtml(opts) {
    const loc = normalizeLocale(opts.locale);
    const es = loc === 'es';
    const portal = escapeHtml(opts.portalUrl || getDirectTenantPortalUrl(opts.appId));
    const body = `
    <p class="greeting">${es ? `Hola ${escapeHtml(opts.firstName)},` : `Hello ${escapeHtml(opts.firstName)},`}</p>
    <p class="intro-text">${es ? `Le recordamos que su próximo pago de renta para <strong>${escapeHtml(opts.propertyAddress)}</strong> vence el <strong>${escapeHtml(opts.dueDate)}</strong>.` : `This is a friendly reminder that your upcoming rent payment for <strong>${escapeHtml(opts.propertyAddress)}</strong> is due on <strong>${escapeHtml(opts.dueDate)}</strong>.`}</p>
    <table class="info-table">
      <tr><td>${es ? 'Monto programado' : 'Scheduled Amount'}</td><td><strong class="money-total">${formatMoney(opts.amount)}</strong></td></tr>
      <tr><td>${es ? 'Fecha de vencimiento' : 'Due Date'}</td><td>${escapeHtml(opts.dueDate)}</td></tr>
    </table>
    ${opts.prorationNote ? `<div class="callout blue"><p>${escapeHtml(opts.prorationNote)}</p></div>` : ''}
    <div class="cta-wrap"><a class="cta-btn" href="${portal}">${es ? 'Ir al Portal del Residente' : 'Open Resident Portal'}</a></div>
    ${renderClosing(loc, es ? 'Operaciones Financieras' : 'Financial Operations')}`;
    return {
        subject: es ? `Recordatorio de Renta — Vence ${opts.dueDate} | ${shortProp(opts.propertyAddress)}` : `Upcoming Rent Reminder — Due ${opts.dueDate} | ${shortProp(opts.propertyAddress)}`,
        html: renderShell({
            title: es ? 'Recordatorio de Renta' : 'Upcoming Rent Reminder',
            eyebrow: es ? 'Facturacion de Arrendamiento' : 'Resident Billing',
            appId: opts.appId,
            statusClass: 'st-navy',
            body,
            locale: loc
        })
    };
}
function conditionReportReminderHtml(opts) {
    const loc = normalizeLocale(opts.locale);
    const es = loc === 'es';
    const portal = escapeHtml(opts.portalUrl || getDirectTenantPortalUrl(opts.appId));
    const body = `
    <p class="greeting">${es ? `Hola ${escapeHtml(opts.firstName)},` : `Hello ${escapeHtml(opts.firstName)},`}</p>
    <p class="intro-text">${es ? `Recordatorio amigable: el plazo para enviar sus notas o fotos del <strong>Informe de Condición de Mudanza</strong> para <strong>${escapeHtml(opts.propertyAddress)}</strong> finaliza el <strong>${escapeHtml(opts.dueDate)}</strong>.` : `Friendly reminder: your window to submit notes or photos for your <strong>Move-In Condition Report</strong> at <strong>${escapeHtml(opts.propertyAddress)}</strong> closes on <strong>${escapeHtml(opts.dueDate)}</strong>.`}</p>
    <div class="callout blue"><p>${es ? 'Documentar cualquier detalle preexistente protege su depósito de seguridad al finalizar el contrato.' : 'Documenting any pre-existing wear helps protect your security deposit record at move-out.'}</p></div>
    <div class="cta-wrap"><a class="cta-btn" href="${portal}">${es ? 'Enviar Notas de Condición' : 'Submit Condition Notes'}</a></div>
    ${renderClosing(loc, es ? 'Administración de Propiedades' : 'Property Management')}`;
    return {
        subject: es ? `Recordatorio: Informe de Condición Vence ${opts.dueDate} — ${shortProp(opts.propertyAddress)}` : `Reminder: Move-In Condition Notes Due ${opts.dueDate} — ${shortProp(opts.propertyAddress)}`,
        html: renderShell({
            title: es ? 'Recordatorio: Informe de Condición' : 'Move-In Condition Report Reminder',
            eyebrow: es ? 'Protección del Depósito' : 'Deposit Protection',
            appId: opts.appId,
            statusClass: 'st-blue',
            body,
            locale: loc
        })
    };
}
function leaseExpiryAlertHtml(firstName, propertyAddress, leaseEndDate, appId, tenantEmail, tenantPhone) {
    return missedDeadlineHtml({
        appId,
        firstName: 'Leasing Team',
        propertyAddress,
        deadlineLabel: `Unsigned Lease (${firstName})`,
        deadlineDate: leaseEndDate,
        message: `Applicant: ${firstName} (${tenantEmail}${tenantPhone ? ' | ' + tenantPhone : ''}). The lease signature deadline has expired—review whether to extend or release the reservation.`,
        locale: 'en'
    }).html;
}
function coApplicantScreeningConsentHtml(firstName, appId, consentLink, opts) {
    const loc = normalizeLocale(opts?.locale);
    const es = loc === 'es';
    const role = escapeHtml(opts?.roleLabel || (es ? 'Miembro del Hogar' : 'Household Member'));
    const primary = escapeHtml(opts?.primaryName || (es ? 'el solicitante principal' : 'the primary applicant'));
    const prop = escapeHtml(opts?.propertyAddress || (es ? 'la propiedad solicitada' : 'the selected property'));
    const safeLink = escapeHtml(consentLink);
    const isInvited = opts?.submissionMethod === 'invited';
    const body = `
    <p class="greeting">${es ? `Estimado/a ${escapeHtml(firstName || role)},` : `Dear ${escapeHtml(firstName || role)},`}</p>
    <p class="intro-text">${es ? `${primary} le ha agregado como <strong>${role}</strong> en una solicitud para <strong>${prop}</strong>. Complete este enlace privado seguro ${isInvited ? 'para ingresar sus datos, documentos y autorizacion de evaluación' : 'para revisar y autorizar la evaluación correspondiente'} — sin generar solicitudes duplicadas.` : `${primary} has included you as a <strong>${role}</strong> on a rental application for <strong>${prop}</strong>. Please use your secure private link below ${isInvited ? 'to complete your details, documents, and screening authorization' : 'to review and authorize screening'}—without creating a duplicate application.`}</p>
    <div class="cta-wrap"><a class="cta-btn" href="${safeLink}">${es ? 'Completar y Autorizar' : 'Complete &amp; Authorize'}</a></div>
    ${renderClosing(loc)}`;
    return renderShell({
        title: es ? 'Autorizacion de Evaluación Requerida' : 'Household Member Authorization Required',
        eyebrow: es ? 'Enlace Privado de Hogar' : 'Private Household Link',
        appId,
        statusClass: 'st-blue',
        body,
        locale: loc
    });
}
function adminNotificationHtml(firstName, lastName, email, propertyAddress, appId, fields, enforcedFee) {
    const fee = enforcedFee !== undefined && enforcedFee !== null ? formatMoney(enforcedFee) : `$${safeFee(fields?.['Application Fee'])}`;
    const body = `
    <p class="intro-text">A new formal rental application has been submitted for <strong>${escapeHtml(propertyAddress)}</strong>.</p>
    <table class="info-table">
      <tr><td>Applicant</td><td><strong>${escapeHtml(firstName)} ${escapeHtml(lastName)}</strong></td></tr>
      <tr><td>Email</td><td>${escapeHtml(email)}</td></tr>
      <tr><td>Phone</td><td>${escapeHtml(fields?.['Phone'] || '—')}</td></tr>
      <tr><td>Property</td><td>${escapeHtml(propertyAddress)}</td></tr>
      <tr><td>Fee</td><td>${escapeHtml(fee)}</td></tr>
      <tr><td>Preferred Payment</td><td>${escapeHtml(fields?.['Primary Payment Method'] || '—')}</td></tr>
      <tr><td>Monthly Income</td><td>${escapeHtml(fields?.['Monthly Income'] || '—')}</td></tr>
      <tr><td>Desired Move-In</td><td>${escapeHtml(fields?.['Requested Move-in Date'] || '—')}</td></tr>
    </table>
    <div class="cta-wrap"><a class="cta-btn" href="${POLICY_BASE_URL}/admin/applications.html">Open Applications Queue</a></div>`;
    return renderShell({
        title: 'New Rental Application Received',
        eyebrow: 'Internal Operations Alert',
        appId,
        statusText: 'Action: Coordinate Fee & Begin 24–48 hr Review',
        statusClass: 'st-navy',
        body,
        locale: 'en'
    });
}
function adminReviewSummaryHtml(firstName, lastName, email, phone, propertyAddress, appId, feeReceived, appData) {
    const body = `
    <p class="intro-text">Holding deposit payment has been verified for <strong>${escapeHtml(propertyAddress)}</strong>. Proceed with lease preparation.</p>
    <table class="info-table">
      <tr><td>Applicant</td><td><strong>${escapeHtml(firstName)} ${escapeHtml(lastName)}</strong></td></tr>
      <tr><td>Contact</td><td>${escapeHtml(email)} ${phone ? `| ${escapeHtml(phone)}` : ''}</td></tr>
      <tr><td>Holding Deposit</td><td><strong>${feeReceived ? formatMoney(feeReceived) : '—'}</strong></td></tr>
      <tr><td>Target Start</td><td>${escapeHtml(appData?.['lease_start_date'] || appData?.['requested_move_in_date'] || '—')}</td></tr>
      <tr><td>Monthly Rent</td><td>${appData?.['monthly_rent'] ? formatMoney(Number(appData['monthly_rent'])) : '—'}</td></tr>
    </table>
    <div class="cta-wrap"><a class="cta-btn" href="${POLICY_BASE_URL}/admin/applications.html">Prepare Lease Packet</a></div>`;
    return renderShell({
        title: 'Reservation Verified — Ready for Lease Prep',
        eyebrow: 'Internal Operations Alert',
        appId,
        statusText: 'Unit Off-Market — Prepare Lease Within 1–2 Business Days',
        statusClass: 'st-green',
        body,
        locale: 'en'
    });
}
function coApplicantInviteHtml(coFirstName, primaryName, propertyAddress, signingUrl, appId, signerRoleLabel = 'Co-Applicant', locale) {
    const loc = normalizeLocale(locale);
    const es = loc === 'es';
    const body = `
    <p class="greeting">${es ? `Estimado/a ${escapeHtml(coFirstName)},` : `Dear ${escapeHtml(coFirstName)},`}</p>
    <p class="intro-text">${es ? `${escapeHtml(primaryName)} ha firmado el Contrato de Arrendamiento para <strong>${escapeHtml(propertyAddress)}</strong>. Ahora se requiere su firma como <strong>${escapeHtml(signerRoleLabel)}</strong> para completar la ejecución.` : `${escapeHtml(primaryName)} has signed the Lease Agreement for <strong>${escapeHtml(propertyAddress)}</strong>. Your signature as <strong>${escapeHtml(signerRoleLabel)}</strong> is now required to complete execution.`}</p>
    <div class="cta-wrap"><a class="cta-btn" href="${escapeHtml(signingUrl)}">${es ? 'Revisar y Firmar Contrato' : 'Review &amp; Sign Agreement'}</a></div>
    ${renderClosing(loc, es ? 'Coordinación de Contratos' : 'Lease Coordination Desk')}`;
    return renderShell({
        title: es ? `Firma Requerida (${signerRoleLabel})` : `${signerRoleLabel} Signature Required`,
        eyebrow: es ? 'Paquete Seguro de Firma Electrónica' : 'Secure E-Signature Packet',
        appId,
        statusClass: 'st-blue',
        body,
        locale: loc
    });
}
function coApplicantSignedHtml(coFirstName, propertyAddress, appId, signerRoleLabel = 'Co-Applicant', locale) {
    const loc = normalizeLocale(locale);
    const es = loc === 'es';
    const body = `
    <p class="greeting">${es ? `Estimado/a ${escapeHtml(coFirstName)},` : `Dear ${escapeHtml(coFirstName)},`}</p>
    <p class="intro-text">${es ? `Gracias. Su firma como <strong>${escapeHtml(signerRoleLabel)}</strong> para <strong>${escapeHtml(propertyAddress)}</strong> ha sido registrada. Recibirá el PDF totalmente ejecutado en cuanto concluyan todas las firmas requeridas, incluida la contrafirma de Choice Properties.` : `Thank you. Your signature as <strong>${escapeHtml(signerRoleLabel)}</strong> for <strong>${escapeHtml(propertyAddress)}</strong> has been recorded. You will receive the fully executed PDF once all required signatures—including Choice Properties' countersignature—are complete.`}</p>
    ${renderClosing(loc, es ? 'Coordinación de Contratos' : 'Lease Coordination Desk')}`;
    return renderShell({
        title: es ? 'Firma Registrada' : 'Signature Recorded',
        eyebrow: es ? 'Confirmación de Firma' : 'Lease Signing Confirmation',
        appId,
        statusClass: 'st-green',
        body,
        locale: loc
    });
}
function amendmentRequestHtml(firstName, propertyAddress, amendmentTitle, signingUrl, appId) {
    const body = `
    <p class="greeting">Dear ${escapeHtml(firstName)},</p>
    <p class="intro-text">A lease amendment (<strong>${escapeHtml(amendmentTitle)}</strong>) for <strong>${escapeHtml(propertyAddress)}</strong> is ready for your review and signature.</p>
    <div class="cta-wrap"><a class="cta-btn" href="${escapeHtml(signingUrl)}">Review &amp; Sign Amendment</a></div>
    ${renderClosing('en', 'Lease Coordination Desk')}`;
    return renderShell({
        title: 'Lease Amendment Ready',
        eyebrow: 'Lease Modification',
        appId,
        statusClass: 'st-blue',
        body
    });
}
function amendmentSignedHtml(firstName, propertyAddress, amendmentTitle, appId) {
    const body = `
    <p class="greeting">Dear ${escapeHtml(firstName)},</p>
    <p class="intro-text">The lease amendment <strong>${escapeHtml(amendmentTitle)}</strong> for <strong>${escapeHtml(propertyAddress)}</strong> has been signed and archived with your lease records.</p>
    ${renderClosing('en', 'Lease Coordination Desk')}`;
    return renderShell({
        title: 'Amendment Signed & Recorded',
        eyebrow: 'Confirmation',
        appId,
        statusClass: 'st-green',
        body
    });
}
function renewalNudgeHtml(firstName, propertyAddress, leaseEndDate, daysRemaining, appId) {
    const portal = escapeHtml(getDirectTenantPortalUrl(appId));
    const body = `
    <p class="greeting">Hello ${escapeHtml(firstName)},</p>
    <p class="intro-text">Your lease for <strong>${escapeHtml(propertyAddress)}</strong> is scheduled to end on <strong>${escapeHtml(leaseEndDate)}</strong> (${daysRemaining} days remaining). Please reach out or check your portal to discuss renewal options or provide required notice.</p>
    <div class="cta-wrap"><a class="cta-btn" href="${portal}">View Lease Options</a></div>
    ${renderClosing('en', 'Resident Services')}`;
    return renderShell({
        title: 'Upcoming Lease Renewal Notice',
        eyebrow: 'Lease Lifecycle',
        appId,
        statusClass: 'st-blue',
        body
    });
}
function rentIncreaseNoticeHtml(tenantName, propertyAddress, currentRent, newRent, effectiveDate, noticeDaysRequired, isLargeIncrease, downloadUrl, portalUrl, appId) {
    const body = `
    <p class="greeting">Dear ${escapeHtml(tenantName)},</p>
    <p class="intro-text">Please find your formal rent adjustment notice for <strong>${escapeHtml(propertyAddress)}</strong> (${noticeDaysRequired}-day notice${isLargeIncrease ? ' — statutory extended notice applied' : ''}).</p>
    <table class="info-table">
      <tr><td>Current Rent</td><td>${formatMoney(currentRent)}</td></tr>
      <tr><td>New Rent</td><td><strong>${formatMoney(newRent)}</strong></td></tr>
      <tr><td>Effective Date</td><td><strong>${escapeHtml(effectiveDate)}</strong></td></tr>
    </table>
    <div class="cta-wrap"><a class="cta-btn" href="${escapeHtml(downloadUrl || portalUrl)}">View Formal Notice</a></div>
    ${renderClosing('en', 'Lease Coordination Desk')}`;
    return renderShell({
        title: 'Formal Rent Adjustment Notice',
        eyebrow: 'Lease Notice',
        appId,
        statusClass: 'st-amber',
        body
    });
}
function terminationNoticeHtml(tenantName, propertyAddress, noticeType, effectiveDate, noticeDaysRequired, noticeStatute, reasonText, downloadUrl, portalUrl, appId) {
    const body = `
    <p class="greeting">Dear ${escapeHtml(tenantName)},</p>
    <p class="intro-text">Please review the formal <strong>${escapeHtml(noticeType)}</strong> notice for <strong>${escapeHtml(propertyAddress)}</strong>.</p>
    <table class="info-table">
      <tr><td>Effective Date</td><td><strong>${escapeHtml(effectiveDate)}</strong></td></tr>
      <tr><td>Notice Period</td><td>${noticeDaysRequired} days</td></tr>
      ${noticeStatute ? `<tr><td>Reference</td><td>${escapeHtml(noticeStatute)}</td></tr>` : ''}
      ${reasonText ? `<tr><td>Details</td><td>${escapeHtml(reasonText)}</td></tr>` : ''}
    </table>
    <div class="cta-wrap"><a class="cta-btn" href="${escapeHtml(downloadUrl || portalUrl)}">Download Notice PDF</a></div>
    ${renderClosing('en', 'Lease Coordination Desk')}`;
    return renderShell({
        title: 'Formal Lease Notice',
        eyebrow: 'Official Notice',
        appId,
        statusClass: 'st-red',
        body
    });
}
function depositDisputeAdminHtml(tenantName, tenantEmail, propertyAddress, appId, accountingId, disputeText, isFirstDispute, stateCode, stateReturnDeadline) {
    const body = `
    <p class="intro-text">${isFirstDispute ? 'A new' : 'An updated'} deposit accounting dispute was submitted for <strong>${escapeHtml(propertyAddress)}</strong>.</p>
    <table class="info-table">
      <tr><td>Tenant</td><td>${escapeHtml(tenantName)} (${escapeHtml(tenantEmail)})</td></tr>
      <tr><td>Accounting ID</td><td style="font-family:monospace;">${escapeHtml(accountingId)}</td></tr>
      <tr><td>State / Return Deadline</td><td>${escapeHtml(stateCode || '—')} / ${escapeHtml(stateReturnDeadline || '—')}</td></tr>
      <tr><td>Statement</td><td>${escapeHtml(disputeText)}</td></tr>
    </table>
    <div class="cta-wrap"><a class="cta-btn" href="${POLICY_BASE_URL}/admin/deposit-accounting.html">Review Deposit Accounting</a></div>`;
    return renderShell({
        title: 'Deposit Accounting Dispute',
        eyebrow: 'Internal Alert',
        appId,
        statusClass: 'st-red',
        body
    });
}
function landlordNewApplicationHtml(landlordName, applicantFirstName, applicantLastName, _applicantEmail, propertyAddress, appId, adminUrl) {
    const body = `
    <p class="greeting">Hi ${escapeHtml(landlordName || 'there')},</p>
    <p class="intro-text">A new rental application has been received for <strong>${escapeHtml(propertyAddress)}</strong>.</p>
    <table class="info-table">
      <tr><td>Applicant</td><td><strong>${escapeHtml(applicantFirstName)} ${escapeHtml(applicantLastName)}</strong></td></tr>
      <tr><td>Property</td><td>${escapeHtml(propertyAddress)}</td></tr>
      <tr><td>Reference</td><td style="font-family:monospace;">${escapeHtml(appId)}</td></tr>
    </table>
    <div class="cta-wrap"><a class="cta-btn" href="${escapeHtml(adminUrl)}">View in Portal</a></div>`;
    return renderShell({
        title: 'New Application Received',
        eyebrow: 'Landlord Notification',
        appId,
        statusClass: 'st-navy',
        body
    });
}
function landlordAppStatusHtml(landlordName, applicantName, propertyAddress, status, appId, adminUrl) {
    const label = status === 'approved' ? 'Approved' : status === 'denied' ? 'Not Approved' : 'Waitlisted';
    const cls = status === 'approved' ? 'st-green' : status === 'denied' ? 'st-red' : 'st-amber';
    const body = `
    <p class="greeting">Hi ${escapeHtml(landlordName || 'there')},</p>
    <p class="intro-text">Application status for <strong>${escapeHtml(applicantName)}</strong> at <strong>${escapeHtml(propertyAddress)}</strong> has been updated to <strong>${label}</strong>.</p>
    <div class="cta-wrap"><a class="cta-btn" href="${escapeHtml(adminUrl)}">Open Portal</a></div>`;
    return renderShell({
        title: `Application ${label}`,
        eyebrow: 'Landlord Notification',
        appId,
        statusClass: cls,
        body
    });
}
function landlordTenantSignedHtml(landlordName, tenantName, propertyAddress, appId, adminUrl) {
    const body = `
    <p class="greeting">Hi ${escapeHtml(landlordName || 'there')},</p>
    <p class="intro-text"><strong>${escapeHtml(tenantName)}</strong> has signed the Lease Agreement for <strong>${escapeHtml(propertyAddress)}</strong>. Final countersignature is pending.</p>
    <div class="cta-wrap"><a class="cta-btn" href="${escapeHtml(adminUrl)}">Review Lease</a></div>`;
    return renderShell({
        title: 'Tenant Signed Lease',
        eyebrow: 'Landlord Notification',
        appId,
        statusClass: 'st-blue',
        body
    });
}
function landlordLeaseExecutedHtml(landlordName, tenantName, propertyAddress, leaseStart, appId, adminUrl) {
    const body = `
    <p class="greeting">Hi ${escapeHtml(landlordName || 'there')},</p>
    <p class="intro-text">The Lease Agreement for <strong>${escapeHtml(tenantName)}</strong> at <strong>${escapeHtml(propertyAddress)}</strong>${leaseStart ? ` (starting <strong>${escapeHtml(leaseStart)}</strong>)` : ''} is now <strong>fully executed</strong>.</p>
    <div class="cta-wrap"><a class="cta-btn" href="${escapeHtml(adminUrl)}">View Executed Lease</a></div>`;
    return renderShell({
        title: 'Lease Fully Executed',
        eyebrow: 'Landlord Notification',
        appId,
        statusClass: 'st-green',
        body
    });
}
function newMessageTenantHtml(opts) {
    const loc = normalizeLocale(opts.language);
    const es = loc === 'es';
    const body = `
    <p class="greeting">${es ? `Hola ${escapeHtml(opts.firstName)},` : `Hello ${escapeHtml(opts.firstName)},`}</p>
    <p class="intro-text">${es ? `Tiene un nuevo mensaje de <strong>${escapeHtml(opts.senderName || 'Choice Properties')}</strong>:` : `You have a new message from <strong>${escapeHtml(opts.senderName || 'Choice Properties')}</strong>:`}</p>
    <div class="callout"><p>${escapeHtml(opts.message)}</p></div>
    <div class="cta-wrap"><a class="cta-btn" href="${escapeHtml(opts.portalUrl)}">${es ? 'Responder en Mi Portal' : 'Reply in Portal'}</a></div>`;
    return {
        subject: es ? `Nuevo Mensaje — Choice Properties (Ref: ${opts.appId})` : `New Message — Choice Properties (Ref: ${opts.appId})`,
        html: renderShell({
            title: es ? 'Nuevo Mensaje' : 'New Message Received',
            eyebrow: es ? 'Centro de Mensajes' : 'Message Center',
            appId: opts.appId,
            statusClass: 'st-blue',
            body,
            locale: loc
        })
    };
}
function newMessageLandlordHtml(opts) {
    const body = `
    <p class="greeting">Hi ${escapeHtml(opts.landlordName || 'there')},</p>
    <p class="intro-text">You received a new message from <strong>${escapeHtml(opts.tenantName)}</strong>${opts.tenantEmail ? ` (${escapeHtml(opts.tenantEmail)})` : ''} regarding <strong>${escapeHtml(opts.propertyLabel)}</strong>:</p>
    <div class="callout"><p>${escapeHtml(opts.message)}</p></div>
    <div class="cta-wrap"><a class="cta-btn" href="${escapeHtml(opts.dashboardUrl)}">View in Landlord Portal</a></div>`;
    return {
        subject: `[Choice Properties] New Message from ${opts.tenantName || 'Tenant'} — ${opts.propertyLabel || 'your property'}`,
        html: renderShell({
            title: 'New Property Message',
            eyebrow: 'Landlord Notification',
            appId: opts.appId,
            statusClass: 'st-blue',
            body
        })
    };
}
function inquiryReplyHtml(opts) {
    const loc = normalizeLocale(opts.language);
    const es = loc === 'es';
    const body = `
    <p class="greeting">${es ? `Hola ${escapeHtml(opts.name)},` : `Hello ${escapeHtml(opts.name)},`}</p>
    <p class="intro-text">${es ? `Hemos recibido su consulta respecto a <strong>${escapeHtml(opts.propertyLabel)}</strong>. Nuestro equipo respondera a la brevedad.` : `Thank you for contacting Choice Properties regarding <strong>${escapeHtml(opts.propertyLabel)}</strong>. We have logged your inquiry and will follow up promptly.`}</p>
    <div class="callout"><p>${escapeHtml(opts.message)}</p></div>
    <div class="cta-wrap"><a class="cta-btn" href="${POLICY_BASE_URL}/listings.html">${es ? 'Ver Propiedades' : 'Browse Listings'}</a></div>
    ${renderClosing(loc)}`;
    return {
        subject: es ? `Consulta Recibida — ${opts.propertyLabel} | Choice Properties` : `Inquiry Received — ${opts.propertyLabel} | Choice Properties`,
        html: renderShell({
            title: es ? 'Consulta Recibida' : 'Inquiry Received',
            eyebrow: es ? 'Confirmación de Contacto' : 'Contact Confirmation',
            statusClass: 'st-navy',
            body,
            locale: loc
        })
    };
}
function appIdRecoveryHtml(opts) {
    const loc = normalizeLocale(opts.language);
    const es = loc === 'es';
    const body = `
    <p class="intro-text">${es ? 'Aquí tiene su número de referencia de solicitud para acceder a su portal seguro:' : 'Here is your requested Choice Properties Application ID to access your secure portal:'}</p>
    <div class="callout green"><h4 style="font-family:monospace;font-size:18px;text-align:center;">${escapeHtml(opts.appId)}</h4></div>
    <div class="cta-wrap"><a class="cta-btn" href="${escapeHtml(opts.portalUrl)}">${es ? 'Abrir Mi Portal' : 'Open My Portal'}</a></div>`;
    return {
        subject: es ? `Su ID de solicitud — ${opts.appId}` : `Your application ID — ${opts.appId}`,
        html: renderShell({
            title: es ? 'Recuperación de ID de Solicitud' : 'Application ID Recovery',
            eyebrow: es ? 'Acceso al Portal' : 'Portal Access',
            appId: opts.appId,
            statusClass: 'st-navy',
            body,
            locale: loc
        })
    };
}

// =============================================================================
// STANDALONE TEMPLATE DISPATCHER & SAMPLE CATALOG (51 Templates, EN + ES)
// =============================================================================

var SAMPLE_DEFAULTS_ = {
  appId: 'CP-20261228-TEST01',
  originalAppId: 'CP-20261220-ORIG01',
  firstName: 'Sarah',
  lastName: 'Miller',
  email: 'sarah.miller@example.com',
  phone: '(405) 555-0148',
  propertyAddress: '608 Maple Ave, Yukon, OK 73099',
  propertyName: '608 Maple Ave',
  propertyLabel: '608 Maple Ave, Yukon, OK 73099',
  propertyState: 'OK',
  rent: 1595,
  deposit: 1595,
  applicationFee: 50,
  holdingAmount: 500,
  holdDays: 10,
  startDate: '2027-02-01',
  dueDate: '2027-01-05',
  term: '12 months',
  conditionText: 'Please upload your two most recent pay stubs in your portal.',
  missingItems: ['Two recent pay stubs', 'Government-issued photo ID'],
  message: 'Please let us know if you have any questions about next steps.',
  reason: 'Income verification meets our guidelines.',
  paymentMethod: 'Zelle',
  transactionRef: 'ZL-884129',
  receiptNumber: 'RCP-2026-0042',
  keysIssued: '2 front door keys, 1 mailbox key, 1 garage remote',
  emergencyPhone: '(405) 555-0199',
  landlordName: 'Jordan',
  coFirstName: 'Alex',
  signerRoleLabel: 'Co-Applicant',
  amendmentTitle: 'Parking Addendum #1',
  leaseEndDate: '2027-12-31',
  daysRemaining: 45,
  currentRent: 1595,
  newRent: 1645,
  effectiveDate: '2027-03-01',
  noticeDaysRequired: 30,
  noticeType: 'Lease Renewal Reminder',
  accountingId: 'DEP-2026-019',
  disputeText: 'Requesting itemized review of carpet cleaning line item.',
  senderName: 'Choice Properties Leasing Desk',
  stage: 'paid_pre_review',
  refundAmount: 500,
  refundWindow: '3-5 business days'
};

var TEMPLATE_META = [
  { id: 'application_confirmation',    cat: 'Intake',       desc: 'Stage 1: Application received confirmation (EN/ES)' },
  { id: 'application_incomplete',      cat: 'Intake',       desc: 'Stage 1: Missing items needed before review (EN/ES)' },
  { id: 'under_review',                cat: 'Review',       desc: 'Stage 2: Application under active 24-48 hr review (EN/ES)' },
  { id: 'processing_update',           cat: 'Review',       desc: 'Stage 2: Active verification ETA update (EN/ES)' },
  { id: 'additional_info_required',    cat: 'Review',       desc: 'Stage 2: Additional info requested (EN/ES)' },
  { id: 'approved',                    cat: 'Decision',     desc: 'Stage 3: Application approved (EN/ES)' },
  { id: 'conditional_approval',        cat: 'Decision',     desc: 'Stage 3: Conditional approval with requirement (EN/ES)' },
  { id: 'waitlisted',                  cat: 'Decision',     desc: 'Stage 3: Placed on priority waitlist (EN/ES)' },
  { id: 'denied',                      cat: 'Decision',     desc: 'Stage 3: Not approved + credit policy notice (EN/ES)' },
  { id: 'payment_confirmed',           cat: 'Payments',     desc: 'Application fee payment confirmed receipt (EN/ES)' },
  { id: 'holding_fee_request',         cat: 'Reservation',  desc: 'Stage 4: Holding deposit instructions (EN/ES)' },
  { id: 'holding_payment_reminder',    cat: 'Reservation',  desc: 'Stage 4: Holding deposit deadline reminder (EN/ES)' },
  { id: 'holding_fee_received',        cat: 'Reservation',  desc: 'Stage 4: Holding deposit confirmed + credit balance (EN/ES)' },
  { id: 'property_reserved',           cat: 'Reservation',  desc: 'Stage 4: Property officially reserved off-market (EN/ES)' },
  { id: 'lease_preparation',           cat: 'Lease',        desc: 'Stage 5: Preparing lease packet (EN/ES)' },
  { id: 'lease_signing',               cat: 'Lease',        desc: 'Stage 5: Lease ready for e-signature (EN/ES)' },
  { id: 'lease_signing_reminder',      cat: 'Lease',        desc: 'Stage 5: Unsigned lease reminder (EN/ES)' },
  { id: 'lease_signed_confirm',        cat: 'Lease',        desc: 'Stage 5: Tenant signature recorded (EN/ES)' },
  { id: 'lease_fully_executed',        cat: 'Lease',        desc: 'Stage 5: Fully executed lease confirmation (EN/ES)' },
  { id: 'move_in_statement',           cat: 'Move-In',      desc: 'Stage 6: Move-in cost & balance statement (EN/ES)' },
  { id: 'move_in_prep',                cat: 'Move-In',      desc: 'Stage 6: Move-in preparation checklist (EN/ES)' },
  { id: 'movein_confirmed',            cat: 'Move-In',      desc: 'Stage 6: Confirmed move-in date (EN/ES)' },
  { id: 'key_handover',                cat: 'Move-In',      desc: 'Stage 6: Possession & key handover confirmation (EN/ES)' },
  { id: 'welcome_home',                cat: 'Resident',     desc: 'Stage 7: Welcome home & emergency info (EN/ES)' },
  { id: 'post_move_in_followup',       cat: 'Resident',     desc: 'Stage 7: Post move-in check-in (EN/ES)' },
  { id: 'condition_report_reminder',   cat: 'Resident',     desc: 'Stage 7: Move-in condition report reminder (EN/ES)' },
  { id: 'first_rent_reminder',         cat: 'Resident',     desc: 'Stage 8: First rent payment reminder (EN/ES)' },
  { id: 'missed_deadline',             cat: 'Lifecycle',    desc: 'Missed deadline notification (EN/ES)' },
  { id: 'client_withdrawal',           cat: 'Lifecycle',    desc: 'Applicant withdrawal confirmation (EN/ES)' },
  { id: 'transaction_cancellation',    cat: 'Lifecycle',    desc: 'Transaction cancelled + refund notice (EN/ES)' },
  { id: 'duplicate_application',       cat: 'Lifecycle',    desc: 'Duplicate application merged notice (EN/ES)' },
  { id: 'co_applicant_consent',        cat: 'Household',    desc: 'Co-applicant screening consent invite (EN/ES)' },
  { id: 'co_applicant_invite',         cat: 'Household',    desc: 'Co-applicant lease signature invite (EN/ES)' },
  { id: 'co_applicant_signed',         cat: 'Household',    desc: 'Co-applicant signature recorded (EN/ES)' },
  { id: 'amendment_request',           cat: 'Lease',        desc: 'Lease amendment signature request' },
  { id: 'amendment_signed',            cat: 'Lease',        desc: 'Lease amendment signed confirmation' },
  { id: 'renewal_nudge',               cat: 'Lease',        desc: 'Upcoming lease renewal notice' },
  { id: 'rent_increase_notice',        cat: 'Notices',      desc: 'Formal rent adjustment notice' },
  { id: 'termination_notice',          cat: 'Notices',      desc: 'Formal lease notice / termination' },
  { id: 'inquiry_reply',               cat: 'Support',      desc: 'General property inquiry confirmation (EN/ES)' },
  { id: 'new_message_tenant',          cat: 'Messaging',    desc: 'New message notification to tenant (EN/ES)' },
  { id: 'new_message_landlord',        cat: 'Messaging',    desc: 'New message notification to landlord' },
  { id: 'app_id_recovery',             cat: 'Support',      desc: 'Application ID recovery email (EN/ES)' },
  { id: 'landlord_new_application',    cat: 'Landlord',     desc: 'New application alert to landlord' },
  { id: 'landlord_app_status',         cat: 'Landlord',     desc: 'Application status alert to landlord' },
  { id: 'landlord_tenant_signed',      cat: 'Landlord',     desc: 'Tenant signed lease alert to landlord' },
  { id: 'landlord_lease_executed',     cat: 'Landlord',     desc: 'Lease executed alert to landlord' },
  { id: 'admin_notification',          cat: 'Admin',        desc: 'New application alert to admin' },
  { id: 'admin_review_summary',        cat: 'Admin',        desc: 'Reservation review summary to admin' },
  { id: 'lease_expiry_alert',          cat: 'Admin',        desc: 'Unsigned lease deadline expired alert' },
  { id: 'deposit_dispute_admin',       cat: 'Admin',        desc: 'Deposit accounting dispute alert' }
];

function mergeObj_(base, overrides) {
  var out = {};
  for (var k in base) { if (base.hasOwnProperty(k)) out[k] = base[k]; }
  if (overrides) {
    for (var j in overrides) { if (overrides.hasOwnProperty(j) && overrides[j] !== undefined && overrides[j] !== null) out[j] = overrides[j]; }
  }
  return out;
}

function renderChoiceTemplate_(templateId, rawData, renderMode) {
  var d = mergeObj_(SAMPLE_DEFAULTS_, rawData || {});
  var loc = normalizeLocale(d.locale || d.language);
  var es = loc === 'es';
  var mode = renderMode || d.renderMode || 'full_html';
  var site = getSiteUrl_();
  var propShort = String(d.propertyAddress || 'your property').split(',')[0].trim();
  var portalUrl = d.portalUrl || getDirectTenantPortalUrl(d.appId, { email: d.email });
  var signingUrl = d.signingUrl || (site + '/lease-sign.html?token=preview');
  var receiptUrl = d.receiptUrl || (site + '/receipt.html?receipt_id=preview');
  var adminUrl = d.adminUrl || (site + '/admin/applications.html');
  var subject = '';
  var html = '';
  var out;

  switch (String(templateId || '').trim()) {
    case 'application_confirmation':
      subject = es
        ? 'Su solicitud para ' + propShort + ' (' + d.appId + ')'
        : 'Your rental application for ' + propShort + ' (' + d.appId + ')';
      html = applicationConfirmationHtml(d.firstName, d.propertyAddress, d.appId, {
        'Email': d.email,
        'Preferred Language': loc,
        'Requested Move-in Date': d.startDate,
        'Monthly Rent': d.rent,
        'Security Deposit': d.deposit,
        'Application Fee': d.applicationFee,
        'Primary Payment Method': d.paymentMethod
      }, portalUrl, d.applicationFee, false);
      break;

    case 'application_incomplete':
      out = applicationIncompleteHtml({ appId: d.appId, firstName: d.firstName, propertyAddress: d.propertyAddress, missingItems: d.missingItems, message: d.message, dueDate: d.dueDate, portalUrl: portalUrl, locale: loc });
      subject = out.subject; html = out.html; break;

    case 'under_review':
      subject = es ? 'Su solicitud está en revisión — ' + propShort + ' (' + d.appId + ')' : 'Your application is under review — ' + propShort + ' (' + d.appId + ')';
      html = statusUpdateHtml(d.appId, d.firstName, 'under_review', d.reason, portalUrl, d.propertyAddress, d.propertyName, d.propertyState, d.firstName + ' ' + d.lastName, { locale: loc });
      break;

    case 'processing_update':
      out = processingUpdateHtml({ appId: d.appId, firstName: d.firstName, propertyAddress: d.propertyAddress, expectedBy: d.dueDate, message: d.message, portalUrl: portalUrl, locale: loc });
      subject = out.subject; html = out.html; break;

    case 'additional_info_required':
      subject = es ? 'Información adicional para su solicitud — ' + propShort + ' (' + d.appId + ')' : 'Additional info needed for ' + propShort + ' (' + d.appId + ')';
      html = statusUpdateHtml(d.appId, d.firstName, 'additional_info_required', d.conditionText, portalUrl, d.propertyAddress, d.propertyName, d.propertyState, d.firstName + ' ' + d.lastName, { locale: loc });
      break;

    case 'approved':
      subject = es ? 'Solicitud aprobada — ' + propShort + ' (' + d.appId + ')' : 'Application approved — ' + propShort + ' (' + d.appId + ')';
      html = statusUpdateHtml(d.appId, d.firstName, 'approved', d.reason, portalUrl, d.propertyAddress, d.propertyName, d.propertyState, d.firstName + ' ' + d.lastName, { locale: loc, rent: d.rent, deposit: d.deposit, startDate: d.startDate, term: d.term });
      break;

    case 'conditional_approval':
      out = conditionalApprovalHtml({ appId: d.appId, firstName: d.firstName, propertyAddress: d.propertyAddress, conditionText: d.conditionText, dueDate: d.dueDate, rent: d.rent, deposit: d.deposit, startDate: d.startDate, term: d.term, portalUrl: portalUrl, locale: loc });
      subject = out.subject; html = out.html; break;

    case 'waitlisted':
      subject = es ? 'Actualización: lista de espera — ' + propShort + ' (' + d.appId + ')' : 'Application update — Waitlisted for ' + propShort + ' (' + d.appId + ')';
      html = statusUpdateHtml(d.appId, d.firstName, 'waitlisted', d.message, portalUrl, d.propertyAddress, d.propertyName, d.propertyState, d.firstName + ' ' + d.lastName, { locale: loc });
      break;

    case 'denied':
      subject = es ? 'Decisión de su solicitud — ' + propShort + ' (' + d.appId + ')' : 'Decision on your application — ' + propShort + ' (' + d.appId + ')';
      html = statusUpdateHtml(d.appId, d.firstName, 'denied', d.reason, portalUrl, d.propertyAddress, d.propertyName, d.propertyState, d.firstName + ' ' + d.lastName, { locale: loc, creditNotice: { issued: true, count: 2, reason: 'denial' } });
      break;

    case 'payment_confirmed':
      subject = es ? 'Pago confirmado — ' + propShort + ' (' + d.appId + ')' : 'Payment confirmed — ' + propShort + ' (' + d.appId + ')';
      html = paymentConfirmedHtml(d.firstName, d.propertyAddress, d.applicationFee, d.paymentMethod, d.transactionRef, d.message, d.phone, d.appId, d.propertyName, { receiptNumber: d.receiptNumber, receiptUrl: receiptUrl, locale: loc });
      break;

    case 'holding_fee_request':
      subject = es ? 'Instrucciones para depósito de reserva — ' + propShort + ' (' + d.appId + ')' : 'Holding deposit instructions — ' + propShort + ' (' + d.appId + ')';
      html = holdingFeeRequestHtml(d.firstName, d.propertyAddress, d.holdingAmount, d.dueDate, d.message, d.appId, undefined, { locale: loc, holdDays: d.holdDays });
      break;

    case 'holding_payment_reminder':
      out = holdingPaymentReminderHtml({ appId: d.appId, firstName: d.firstName, propertyAddress: d.propertyAddress, feeAmount: d.holdingAmount, dueDate: d.dueDate, portalUrl: portalUrl, locale: loc });
      subject = out.subject; html = out.html; break;

    case 'holding_fee_received':
      subject = es ? 'Depósito de reserva confirmado — ' + propShort + ' (' + d.appId + ')' : 'Holding deposit confirmed — ' + propShort + ' (' + d.appId + ')';
      html = holdingFeeReceivedHtml(d.firstName, d.propertyAddress, portalUrl, d.message, d.holdingAmount, d.rent + d.deposit - d.holdingAmount, d.appId, receiptUrl, d.receiptNumber, loc);
      break;

    case 'property_reserved':
      out = propertyReservedHtml({ appId: d.appId, firstName: d.firstName, propertyAddress: d.propertyAddress, holdingAmount: d.holdingAmount, holdDays: d.holdDays, holdUntil: d.dueDate, portalUrl: portalUrl, locale: loc });
      subject = out.subject; html = out.html; break;

    case 'lease_preparation':
      out = leasePreparationHtml({ appId: d.appId, firstName: d.firstName, propertyAddress: d.propertyAddress, lesseeNames: d.firstName + ' ' + d.lastName, startDate: d.startDate, term: d.term, expectedBy: d.dueDate, portalUrl: portalUrl, locale: loc });
      subject = out.subject; html = out.html; break;

    case 'lease_signing':
      subject = es ? 'Contrato listo para firma — ' + propShort + ' (' + d.appId + ')' : 'Lease ready for signature — ' + propShort + ' (' + d.appId + ')';
      html = signingEmailHtml(d.firstName, d.propertyAddress, signingUrl, d.appId, { rent: d.rent, deposit: d.deposit, startDate: d.startDate, term: d.term, moveInCost: d.rent + d.deposit, reservationCredit: d.holdingAmount, locale: loc });
      break;

    case 'lease_signing_reminder':
      subject = es ? 'Recordatorio: firma pendiente — ' + propShort + ' (' + d.appId + ')' : 'Reminder: lease signature pending — ' + propShort + ' (' + d.appId + ')';
      html = leaseSigningReminderHtml(d.firstName, d.propertyAddress, portalUrl, d.message, d.appId, signingUrl, loc);
      break;

    case 'lease_signed_confirm':
      subject = es ? 'Firma registrada — ' + propShort + ' (' + d.appId + ')' : 'Lease signature recorded — ' + propShort + ' (' + d.appId + ')';
      html = signedConfirmHtml(d.firstName, d.propertyAddress, d.appId, loc);
      break;

    case 'lease_fully_executed':
      subject = es ? 'Contrato ejecutado — ' + propShort + ' (' + d.appId + ')' : 'Fully executed lease — ' + propShort + ' (' + d.appId + ')';
      html = leaseFullyExecutedHtml(d.firstName, d.propertyAddress, d.startDate, d.rent, d.appId, portalUrl, loc);
      break;

    case 'move_in_statement':
      out = moveInStatementHtml({ appId: d.appId, firstName: d.firstName, propertyAddress: d.propertyAddress, startDate: d.startDate, dueDate: d.dueDate, securityDeposit: d.deposit, firstMonthRent: d.rent, grossTotal: d.rent + d.deposit, holdingCredit: d.holdingAmount, netBalance: d.rent + d.deposit - d.holdingAmount, message: d.message, portalUrl: portalUrl, locale: loc });
      subject = out.subject; html = out.html; break;

    case 'move_in_prep':
      subject = es ? 'Guía de preparación de mudanza — ' + propShort + ' (' + d.appId + ')' : 'Move-in preparation guide — ' + propShort + ' (' + d.appId + ')';
      html = moveInPrepHtml(d.firstName, d.propertyAddress, d.message, d.appId, { rent: d.rent, deposit: d.deposit, moveInCost: d.rent + d.deposit, reservationCredit: d.holdingAmount, remainingBalance: d.rent + d.deposit - d.holdingAmount, startDate: d.startDate, locale: loc });
      break;

    case 'movein_confirmed':
      subject = es ? 'Fecha de mudanza confirmada — ' + propShort + ' (' + d.appId + ')' : 'Move-in date confirmed — ' + propShort + ' (' + d.appId + ')';
      html = moveinEmailHtml(d.firstName, d.propertyAddress, d.startDate, d.message, d.appId, loc);
      break;

    case 'key_handover':
      out = handoverConfirmationHtml({ appId: d.appId, firstName: d.firstName, propertyAddress: d.propertyAddress, possessionDate: d.startDate, keysIssued: d.keysIssued, conditionDueDate: d.dueDate, portalUrl: portalUrl, locale: loc });
      subject = out.subject; html = out.html; break;

    case 'welcome_home':
      out = welcomeHomeHtml({ appId: d.appId, firstName: d.firstName, propertyAddress: d.propertyAddress, portalUrl: portalUrl, emergencyPhone: d.emergencyPhone, message: d.message, locale: loc });
      subject = out.subject; html = out.html; break;

    case 'post_move_in_followup':
      out = postMoveInFollowUpHtml({ appId: d.appId, firstName: d.firstName, propertyAddress: d.propertyAddress, conditionDueDate: d.dueDate, portalUrl: portalUrl, locale: loc });
      subject = out.subject; html = out.html; break;

    case 'condition_report_reminder':
      out = conditionReportReminderHtml({ appId: d.appId, firstName: d.firstName, propertyAddress: d.propertyAddress, dueDate: d.dueDate, portalUrl: portalUrl, locale: loc });
      subject = out.subject; html = out.html; break;

    case 'first_rent_reminder':
      out = firstRentReminderHtml({ appId: d.appId, firstName: d.firstName, propertyAddress: d.propertyAddress, amount: d.rent, dueDate: d.dueDate, portalUrl: portalUrl, locale: loc });
      subject = out.subject; html = out.html; break;

    case 'missed_deadline':
      out = missedDeadlineHtml({ appId: d.appId, firstName: d.firstName, propertyAddress: d.propertyAddress, deadlineLabel: 'Document submission', deadlineDate: d.dueDate, message: d.message, portalUrl: portalUrl, locale: loc });
      subject = out.subject; html = out.html; break;

    case 'client_withdrawal':
      out = clientWithdrawalHtml({ appId: d.appId, firstName: d.firstName, propertyAddress: d.propertyAddress, stage: d.stage, creditNotice: { issued: true, count: 2, reason: 'pre_review_withdrawal' }, message: d.message, locale: loc });
      subject = out.subject; html = out.html; break;

    case 'transaction_cancellation':
      out = transactionCancellationHtml({ appId: d.appId, firstName: d.firstName, propertyAddress: d.propertyAddress, reason: d.reason, refundAmount: d.refundAmount, refundWindow: d.refundWindow, locale: loc });
      subject = out.subject; html = out.html; break;

    case 'duplicate_application':
      out = duplicateApplicationHtml({ appId: d.appId, originalAppId: d.originalAppId, firstName: d.firstName, propertyAddress: d.propertyAddress, locale: loc });
      subject = out.subject; html = out.html; break;

    case 'co_applicant_consent':
      subject = es ? 'Autorización de evaluación para su solicitud (' + d.appId + ')' : 'Screening authorization for your rental application (' + d.appId + ')';
      html = coApplicantScreeningConsentHtml(d.coFirstName, d.appId, site + '/co-applicant-consent.html#token=preview', { roleLabel: d.signerRoleLabel, primaryName: d.firstName + ' ' + d.lastName, propertyAddress: d.propertyAddress, locale: loc });
      break;

    case 'co_applicant_invite':
      subject = es ? 'Firma de contrato pendiente — ' + propShort + ' (' + d.appId + ')' : 'Lease signature invitation — ' + propShort + ' (' + d.appId + ')';
      html = coApplicantInviteHtml(d.coFirstName, d.firstName + ' ' + d.lastName, d.propertyAddress, signingUrl, d.appId, d.signerRoleLabel, loc);
      break;

    case 'co_applicant_signed':
      subject = es ? 'Firma registrada — ' + propShort + ' (' + d.appId + ')' : 'Signature recorded — ' + propShort + ' (' + d.appId + ')';
      html = coApplicantSignedHtml(d.coFirstName, d.propertyAddress, d.appId, d.signerRoleLabel, loc);
      break;

    case 'amendment_request':
      subject = 'Lease amendment ready — ' + propShort + ' (' + d.appId + ')';
      html = amendmentRequestHtml(d.firstName, d.propertyAddress, d.amendmentTitle, signingUrl, d.appId);
      break;

    case 'amendment_signed':
      subject = 'Amendment signed — ' + propShort + ' (' + d.appId + ')';
      html = amendmentSignedHtml(d.firstName, d.propertyAddress, d.amendmentTitle, d.appId);
      break;

    case 'renewal_nudge':
      subject = 'Upcoming lease renewal — ' + propShort + ' (' + d.appId + ')';
      html = renewalNudgeHtml(d.firstName, d.propertyAddress, d.leaseEndDate, d.daysRemaining, d.appId);
      break;

    case 'rent_increase_notice':
      subject = 'Formal rent adjustment notice — ' + propShort + ' (' + d.appId + ')';
      html = rentIncreaseNoticeHtml(d.firstName + ' ' + d.lastName, d.propertyAddress, d.currentRent, d.newRent, d.effectiveDate, d.noticeDaysRequired, false, portalUrl, portalUrl, d.appId);
      break;

    case 'termination_notice':
      subject = 'Formal lease notice — ' + propShort + ' (' + d.appId + ')';
      html = terminationNoticeHtml(d.firstName + ' ' + d.lastName, d.propertyAddress, d.noticeType, d.effectiveDate, d.noticeDaysRequired, null, d.message, portalUrl, portalUrl, d.appId);
      break;

    case 'inquiry_reply':
      out = inquiryReplyHtml({ name: d.firstName, message: d.message, propertyLabel: d.propertyLabel, language: loc });
      subject = out.subject; html = out.html; break;

    case 'new_message_tenant':
      out = newMessageTenantHtml({ appId: d.appId, firstName: d.firstName, message: d.message, portalUrl: portalUrl, senderName: d.senderName, language: loc });
      subject = out.subject; html = out.html; break;

    case 'new_message_landlord':
      out = newMessageLandlordHtml({ landlordName: d.landlordName, tenantName: d.firstName + ' ' + d.lastName, tenantEmail: d.email, message: d.message, propertyLabel: d.propertyLabel, appId: d.appId, dashboardUrl: adminUrl });
      subject = out.subject; html = out.html; break;

    case 'app_id_recovery':
      out = appIdRecoveryHtml({ appId: d.appId, portalUrl: portalUrl, language: loc });
      subject = out.subject; html = out.html; break;

    case 'landlord_new_application':
      subject = 'New application — ' + propShort + ' (' + d.appId + ')';
      html = landlordNewApplicationHtml(d.landlordName, d.firstName, d.lastName, d.email, d.propertyAddress, d.appId, adminUrl);
      break;

    case 'landlord_app_status':
      subject = 'Application status update — ' + propShort + ' (' + d.appId + ')';
      html = landlordAppStatusHtml(d.landlordName, d.firstName + ' ' + d.lastName, d.propertyAddress, 'approved', d.appId, adminUrl);
      break;

    case 'landlord_tenant_signed':
      subject = 'Tenant signed lease — ' + propShort + ' (' + d.appId + ')';
      html = landlordTenantSignedHtml(d.landlordName, d.firstName + ' ' + d.lastName, d.propertyAddress, d.appId, adminUrl);
      break;

    case 'landlord_lease_executed':
      subject = 'Lease fully executed — ' + propShort + ' (' + d.appId + ')';
      html = landlordLeaseExecutedHtml(d.landlordName, d.firstName + ' ' + d.lastName, d.propertyAddress, d.startDate, d.appId, adminUrl);
      break;

    case 'admin_notification':
      subject = 'New Application — ' + d.appId + ' | ' + d.firstName + ' ' + d.lastName;
      html = adminNotificationHtml(d.firstName, d.lastName, d.email, d.propertyAddress, d.appId, { 'Property Address': d.propertyAddress, 'Primary Payment Method': d.paymentMethod, 'Monthly Income': 5200 }, d.applicationFee);
      break;

    case 'admin_review_summary':
      subject = 'Reservation Review Summary — ' + d.firstName + ' ' + d.lastName + ' (' + d.appId + ')';
      html = adminReviewSummaryHtml(d.firstName, d.lastName, d.email, d.phone, d.propertyAddress, d.appId, d.holdingAmount, { monthly_rent: d.rent, security_deposit: d.deposit });
      break;

    case 'lease_expiry_alert':
      subject = 'Unsigned Lease Deadline Expired — ' + d.firstName + ' ' + d.lastName + ' (' + d.appId + ')';
      html = leaseExpiryAlertHtml(d.firstName + ' ' + d.lastName, d.propertyAddress, d.dueDate, d.appId, d.email, d.phone);
      break;

    case 'deposit_dispute_admin':
      subject = 'Deposit Accounting Dispute — ' + propShort + ' (' + d.appId + ')';
      html = depositDisputeAdminHtml(d.firstName + ' ' + d.lastName, d.email, d.propertyAddress, d.appId, d.accountingId, d.disputeText, true, d.propertyState, d.dueDate);
      break;

    default:
      throw new Error('Unknown template ID: ' + templateId);
  }

  subject = sanitizeEmailSubject_(d.subjectOverride || subject);
  var plain = htmlToPlainText(html);
  if (mode === 'plain_text') {
    return { subject: subject, html: '', plain: plain, appId: d.appId };
  }
  if (mode === 'minimal_html') {
    return { subject: subject, html: wrapMinimalHtml_(plain), plain: plain, appId: d.appId };
  }
  return { subject: subject, html: html, plain: plain, appId: d.appId };
}

// ── Standalone Web App Entry Points (doPost / doGet) ─────────────────────────

function doPost(e) {
  var cfg = getConfig();
  var respond = function(obj) {
    return ContentService.createTextOutput(JSON.stringify(obj)).setMimeType(ContentService.MimeType.JSON);
  };
  try {
    var raw = (e && e.postData && e.postData.contents) || '';
    var body = null;
    try { body = raw ? JSON.parse(raw) : null; } catch (_jp) { body = null; }
    var auth = authorizeRequest(raw, body, e, cfg);
    if (!auth.ok) return respond({ success: false, error: auth.error });
    if (!body) return respond({ success: false, error: 'Body must be valid JSON' });

    if (body.template === '__health') {
      var addr = getSenderAddress_();
      return respond({
        success: true,
        ok: true,
        version: RELAY_VERSION,
        standalone: true,
        templateCount: TEMPLATE_META.length,
        hasSecret: Boolean(cfg.secret),
        hasCompanyEmail: Boolean(cfg.companyEmail),
        senderDomain: addr.indexOf('@') >= 0 ? addr.split('@').pop().toLowerCase() : '',
        remainingQuota: MailApp.getRemainingDailyQuota()
      });
    }

    if (body.template === '__list_templates') {
      return respond({ success: true, templates: TEMPLATE_META });
    }

    var to = body.to;
    var cc = body.cc || null;
    var data = body.data || {};
    var template = body.template || 'raw_html';
    var threadKey = String(data._threadKey || body.threadKey || '').trim();
    var preferThread = Boolean(data._preferThread || body.preferThread);

    if (!to) return respond({ success: false, error: 'Missing to field' });

    var subject, htmlBody, plainOverride;
    if (template === 'raw_html') {
      subject = sanitizeEmailSubject_(data.subject || body.subject || cfg.companyName);
      htmlBody = data.html || body.html || '';
      plainOverride = typeof data._plainText === 'string' ? data._plainText : '';
      if (!htmlBody && !plainOverride) return respond({ success: false, error: 'Missing email html content' });
    } else {
      var rendered = renderChoiceTemplate_(template, data, data.renderMode || body.renderMode || 'full_html');
      subject = rendered.subject;
      htmlBody = rendered.html;
      plainOverride = rendered.plain;
    }

    var threaded = sendEmailMessage(to, cc, subject, htmlBody, cfg, threadKey, preferThread, plainOverride);
    return respond({ success: true, template: template, to: to, subject: subject, threaded: Boolean(threaded) });
  } catch (err) {
    console.error('GAS standalone error:', err);
    return respond({ success: false, error: err.toString() });
  }
}

function doGet() {
  return ContentService.createTextOutput('Choice Properties Standalone Email Service — OK').setMimeType(ContentService.MimeType.TEXT);
}

// =============================================================================
// GOOGLE SHEETS UI CONSOLE ("Choice Mail" menu)
// =============================================================================

function onOpen() {
  try {
    SpreadsheetApp.getUi().createMenu('Choice Mail')
      .addItem('1. Setup Sheets', 'setupChoiceMailSheets')
      .addItem('2. Send Checked Rows', 'sendCheckedChoiceRows')
      .addItem('3. Compare 3 Formats (1 Template)', 'compareThreeFormatsPrompt')
      .addItem('4. Send Applicant Lifecycle Pack (6 Emails)', 'sendLifecyclePackPrompt')
      .addSeparator()
      .addItem('5. Check Sender Health & Quota', 'showSenderHealthDialog')
      .addToUi();
  } catch (_e) {
    // Safe when deployed standalone without a bound Google Sheet.
  }
}

function getOrCreateSheet_(ss, name) {
  return ss.getSheetByName(name) || ss.insertSheet(name);
}

function setupChoiceMailSheets() {
  var ss = SpreadsheetApp.getActiveSpreadsheet();
  if (!ss) throw new Error('Open this script from a Google Sheet (Extensions -> Apps Script).');

  // Tab 1: Template Directory
  var dir = getOrCreateSheet_(ss, SHEET_DIR);
  dir.clear();
  dir.getRange(1, 1, 1, 3).setValues([['Template ID', 'Category', 'Description']])
    .setFontWeight('bold').setBackground('#0f2b46').setFontColor('#ffffff');
  var dirRows = [];
  for (var t = 0; t < TEMPLATE_META.length; t++) {
    dirRows.push([TEMPLATE_META[t].id, TEMPLATE_META[t].cat, TEMPLATE_META[t].desc]);
  }
  dir.getRange(2, 1, dirRows.length, 3).setValues(dirRows);
  dir.autoResizeColumns(1, 3);
  dir.setFrozenRows(1);

  // Tab 2: Send & Test
  var sendSheet = getOrCreateSheet_(ss, SHEET_SEND);
  if (sendSheet.getLastRow() === 0) {
    sendSheet.getRange(1, 1, 1, 7).setValues([
      ['Send?', 'Recipient Email', 'Template ID', 'Lang', 'Format Mode', 'Optional JSON Overrides', 'Notes']
    ]).setFontWeight('bold').setBackground('#0f2b46').setFontColor('#ffffff');
    sendSheet.getRange(2, 1, 4, 7).setValues([
      [false, 'replace-with-your-email@gmail.com', 'application_confirmation', 'en', 'plain_text',   '', 'Baseline sender check'],
      [false, 'replace-with-your-email@gmail.com', 'application_confirmation', 'en', 'minimal_html', '', 'Clean human HTML check'],
      [false, 'replace-with-your-email@gmail.com', 'application_confirmation', 'en', 'full_html',    '', 'Full Choice template check'],
      [false, 'replace-with-your-email@gmail.com', 'approved',                 'en', 'full_html',    '{"firstName":"Jordan","propertyAddress":"123 Oak St, OKC, OK 73102","rent":1650}', 'Custom override sample']
    ]);
    sendSheet.getRange(2, 1, 50, 1).insertCheckboxes();
    var ids = [];
    for (var i = 0; i < TEMPLATE_META.length; i++) ids.push(TEMPLATE_META[i].id);
    sendSheet.getRange(2, 3, 50, 1).setDataValidation(
      SpreadsheetApp.newDataValidation().requireValueInList(ids, true).setAllowInvalid(false).build()
    );
    sendSheet.getRange(2, 4, 50, 1).setDataValidation(
      SpreadsheetApp.newDataValidation().requireValueInList(['en', 'es'], true).setAllowInvalid(false).build()
    );
    sendSheet.getRange(2, 5, 50, 1).setDataValidation(
      SpreadsheetApp.newDataValidation().requireValueInList(['full_html', 'minimal_html', 'plain_text'], true).setAllowInvalid(false).build()
    );
    sendSheet.autoResizeColumns(1, 7);
    sendSheet.setFrozenRows(1);
  }

  // Tab 3: Delivery Logs
  var logs = getOrCreateSheet_(ss, SHEET_LOGS);
  if (logs.getLastRow() === 0) {
    logs.getRange(1, 1, 1, 10).setValues([
      ['Timestamp', 'Template ID', 'Lang', 'Mode', 'Recipient', 'Ref ID', 'Subject', 'Status', 'Quota Left', 'Where It Landed (Fill In)']
    ]).setFontWeight('bold').setBackground('#0f2b46').setFontColor('#ffffff');
    logs.getRange(2, 10, 300, 1).setDataValidation(
      SpreadsheetApp.newDataValidation().requireValueInList(['Primary Inbox', 'Promotions / Updates', 'Spam / Junk', 'Not Received'], true).setAllowInvalid(true).build()
    );
    logs.autoResizeColumns(1, 10);
    logs.setFrozenRows(1);
  }

  ss.toast('Ready! ' + TEMPLATE_META.length + ' templates loaded. Check Sender Health, enter your test email, and run tests.', 'Choice Mail', 6);
}

function runAndLogSend_(ss, recipient, templateId, locale, formatMode, overridesObj, note) {
  var cfg = getConfig();
  var cleanTo = String(recipient || '').trim();
  if (!cleanTo || cleanTo.indexOf('@') < 1 || /replace-with-/i.test(cleanTo)) {
    throw new Error('Invalid recipient: ' + cleanTo);
  }
  var data = mergeObj_(overridesObj || {}, {
    locale: locale || 'en',
    appId: (overridesObj && overridesObj.appId) || ('TEST-' + Math.floor(100000 + Math.random() * 900000))
  });
  var rendered = renderChoiceTemplate_(templateId, data, formatMode || 'full_html');
  var status = 'sent';
  var errMsg = '';
  try {
    sendEmailMessage(cleanTo, null, rendered.subject, rendered.html, cfg, data.appId, false, rendered.plain);
  } catch (err) {
    status = 'failed';
    errMsg = err.toString();
  }
  var quotaLeft = '';
  try { quotaLeft = MailApp.getRemainingDailyQuota(); } catch (_e) {}
  var logs = getOrCreateSheet_(ss, SHEET_LOGS);
  if (logs.getLastRow() === 0) setupChoiceMailSheets();
  logs.appendRow([
    new Date(),
    templateId,
    locale || 'en',
    formatMode || 'full_html',
    cleanTo,
    rendered.appId,
    rendered.subject,
    status + (errMsg ? ' (' + errMsg + ')' : (note ? ' — ' + note : '')),
    quotaLeft,
    ''
  ]);
  return { status: status, subject: rendered.subject, error: errMsg };
}

function sendCheckedChoiceRows() {
  var ss = SpreadsheetApp.getActiveSpreadsheet();
  var sheet = ss.getSheetByName(SHEET_SEND);
  if (!sheet) { setupChoiceMailSheets(); return; }
  var lastRow = sheet.getLastRow();
  if (lastRow < 2) return;

  var rows = sheet.getRange(2, 1, lastRow - 1, 7).getValues();
  var sent = 0, failed = 0;
  for (var i = 0; i < rows.length; i++) {
    if (rows[i][0] !== true) continue;
    var recipient = String(rows[i][1] || '').trim();
    var tpl = String(rows[i][2] || 'application_confirmation').trim();
    var lang = String(rows[i][3] || 'en').trim();
    var mode = String(rows[i][4] || 'full_html').trim();
    var jsonStr = String(rows[i][5] || '').trim();
    var note = String(rows[i][6] || '').trim();
    var overrides = {};
    if (jsonStr) {
      try { overrides = JSON.parse(jsonStr); }
      catch (jp) {
        failed++;
        getOrCreateSheet_(ss, SHEET_LOGS).appendRow([new Date(), tpl, lang, mode, recipient, '', '', 'bad_json: ' + jp.toString(), '', '']);
        continue;
      }
    }
    try {
      var res = runAndLogSend_(ss, recipient, tpl, lang, mode, overrides, note);
      if (res.status === 'sent') sent++; else failed++;
      sheet.getRange(i + 2, 1).setValue(false);
    } catch (e) {
      failed++;
      getOrCreateSheet_(ss, SHEET_LOGS).appendRow([new Date(), tpl, lang, mode, recipient, '', '', 'skipped: ' + e.toString(), '', '']);
    }
    Utilities.sleep(1500);
  }
  SpreadsheetApp.getUi().alert('Done: ' + sent + ' sent, ' + failed + ' failed/skipped. Check "' + SHEET_LOGS + '".');
}

function compareThreeFormatsPrompt() {
  var ss = SpreadsheetApp.getActiveSpreadsheet();
  var ui = SpreadsheetApp.getUi();
  var emailResp = ui.prompt('Compare 3 Formats', 'Enter ONE test email address:', ui.ButtonSet.OK_CANCEL);
  if (emailResp.getSelectedButton() !== ui.Button.OK) return;
  var to = emailResp.getResponseText().trim();
  if (!to || to.indexOf('@') < 1) { ui.alert('Enter a valid email address.'); return; }

  var tplResp = ui.prompt('Template ID', 'Template to test (leave blank for application_confirmation):', ui.ButtonSet.OK_CANCEL);
  if (tplResp.getSelectedButton() !== ui.Button.OK) return;
  var tpl = tplResp.getResponseText().trim() || 'application_confirmation';

  var modes = ['plain_text', 'minimal_html', 'full_html'];
  var ok = 0;
  for (var i = 0; i < modes.length; i++) {
    var r = runAndLogSend_(ss, to, tpl, 'en', modes[i], {}, '3-format-compare');
    if (r.status === 'sent') ok++;
    if (i < modes.length - 1) Utilities.sleep(2000);
  }
  ui.alert('Sent ' + ok + ' of 3 formats for "' + tpl + '" to ' + to + '. Check Primary / Promotions / Spam and log in "' + SHEET_LOGS + '".');
}

function sendLifecyclePackPrompt() {
  var ss = SpreadsheetApp.getActiveSpreadsheet();
  var ui = SpreadsheetApp.getUi();
  var resp = ui.prompt('Applicant Lifecycle Pack', 'Enter ONE test email to receive the 6 core applicant emails (full_html):', ui.ButtonSet.OK_CANCEL);
  if (resp.getSelectedButton() !== ui.Button.OK) return;
  var to = resp.getResponseText().trim();
  if (!to || to.indexOf('@') < 1) { ui.alert('Enter a valid email address.'); return; }

  var pack = ['application_confirmation', 'under_review', 'approved', 'holding_fee_request', 'lease_signing', 'welcome_home'];
  var ok = 0;
  for (var i = 0; i < pack.length; i++) {
    var r = runAndLogSend_(ss, to, pack[i], 'en', 'full_html', {}, 'lifecycle-pack');
    if (r.status === 'sent') ok++;
    if (i < pack.length - 1) Utilities.sleep(2000);
  }
  ui.alert('Sent ' + ok + ' of ' + pack.length + ' lifecycle emails to ' + to + '. Log where each landed in "' + SHEET_LOGS + '".');
}

function showSenderHealthDialog() {
  var cfg = getConfig();
  var sender = getSenderAddress_();
  var quota = 'unknown';
  try { quota = String(MailApp.getRemainingDailyQuota()); } catch (_e) {}
  var warnings = getSenderHealthWarnings_(sender);
  var lines = [
    'Version: ' + RELAY_VERSION,
    'Templates Built-In: ' + TEMPLATE_META.length + ' (EN + ES, zero Supabase)',
    'Active Sender: ' + (sender || '(unknown — authorize once)'),
    'Remaining Daily Quota: ' + quota,
    'RELAY_SECRET set: ' + (cfg.secret ? 'YES' : 'NO (only needed for Web App calls)'),
    'COMPANY_EMAIL set: ' + (cfg.companyEmail ? 'YES' : 'NO (optional)')
  ];
  if (warnings.length) {
    lines.push('');
    lines.push('Deliverability Warnings:');
    for (var i = 0; i < warnings.length; i++) lines.push('- ' + warnings[i]);
  }
  SpreadsheetApp.getUi().alert('Choice Mail — Sender Health', lines.join('\n'), SpreadsheetApp.getUi().ButtonSet.OK);
}
