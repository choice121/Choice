// Builds GAS-STANDALONE-COMPLETE.gs — a 100% independent, zero-Supabase,
// production-grade Google Apps Script containing ALL Choice Properties EN+ES
// email templates directly from supabase/functions/_shared/email.ts, plus:
//   - Complete Google Sheets UI console (Send & Test, Template Directory, Delivery Logs)
//   - Full HMAC-SHA256 Web App endpoint (named templates + raw_html + __health + __list_templates)
//   - 3 render modes (full_html, minimal_html, plain_text) for side-by-side spam testing
//
// Usage: node scripts/build-standalone-gas.mjs

import fs from 'node:fs';
import { stripTypeScriptTypes } from 'node:module';

const EMAIL_TS_PATH = 'supabase/functions/_shared/email.ts';
const OUT_PATH = 'GAS-STANDALONE-COMPLETE.gs';

const rawTs = fs.readFileSync(EMAIL_TS_PATH, 'utf8');

// Remove imports/exports before stripping types so the file becomes pure top-level GAS V8 functions.
const preppedTs = rawTs
  .replace(/^import\s+[\s\S]*?from\s+['"][^'"]+['"];\s*$/gm, '')
  .replace(/^export\s+(?=(?:function|const|let|var)\b)/gm, '');

const strippedJs = stripTypeScriptTypes(preppedTs, { mode: 'transform' })
  // Clean up any leftover `export type` / `export interface` stripped remnants or blank lines
  .replace(/\n{3,}/g, '\n\n')
  .trim();

const HEADER = `// =============================================================================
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
    siteUrl:      (props.getProperty('SITE_URL')     || 'https://choice-properties-site.pages.dev').replace(/\\/+$/, '')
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
    .replace(/[\\r\\n\\t]+/g, ' ')
    .replace(/\\s{2,}/g, ' ')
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
  return JSON.stringify(obj).replace(/[\\u0080-\\uffff]/g, function(c) {
    var hex = c.charCodeAt(0).toString(16);
    return '\\\\u' + ('0000' + hex).slice(-4);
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
  text = text.replace(/<head[\\s\\S]*?<\\/head>/gi, '');
  text = text.replace(/<title[\\s\\S]*?<\\/title>/gi, '');
  text = text.replace(/<style[\\s\\S]*?<\\/style>/gi, '');
  text = text.replace(/<script[\\s\\S]*?<\\/script>/gi, '');
  text = text.replace(/<li[^>]*>/gi, '\\n- ');
  text = text.replace(/<br\\s*[\\/]?>/gi, '\\n');
  text = text.replace(/<\\/(p|h[1-6]|div|tr)>/gi, '\\n\\n');
  text = text.replace(/<\\/li>/gi, '\\n');
  text = text.replace(/<\\/(td|th)>/gi, '  ');
  var seenUrls = {};
  text = text.replace(/<a\\s+(?:[^>]*?\\s+)?href=["']([^"']*)["'][^>]*>(.*?)<\\/a>/gi, function(_m, url, label) {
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
  text = text.replace(/[ \\t]+\\n/g, '\\n');
  return text.replace(/\\n{3,}/g, '\\n\\n').trim();
}

function wrapMinimalHtml_(plainText) {
  var safe = escapeHtml(plainText || '').replace(/\\n/g, '<br>');
  // Turn plain https URLs back into clean single links
  safe = safe.replace(/(https?:\\/\\/[^\\s<]+)/g, function(url) {
    return '<a href="' + url + '" style="color:#0f2b46">' + url + '</a>';
  });
  return '<div style="font-family:Arial,sans-serif;font-size:14px;color:#18212b;line-height:1.6;max-width:580px">' + safe + '</div>';
}

// ── Safe Per-Recipient Thread Lookup & Mail Sender ───────────────────────────

function findInboundMessageInThread(recipientEmail, threadKey, activeEmail) {
  if (!recipientEmail || !threadKey || recipientEmail.indexOf(',') >= 0) return null;
  var safeAddr = recipientEmail.replace(/[^a-zA-Z0-9@._+-]/g, '');
  var safeKey = threadKey.replace(/["'\\\\]/g, '').trim();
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

`;

const FOOTER = `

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
  SpreadsheetApp.getUi().alert('Choice Mail — Sender Health', lines.join('\\n'), SpreadsheetApp.getUi().ButtonSet.OK);
}
`;

const finalSource = HEADER + strippedJs + FOOTER;
fs.writeFileSync(OUT_PATH, finalSource, 'utf8');
console.log(`Generated ${OUT_PATH}: ${finalSource.length} bytes, ${finalSource.split('\n').length} lines`);
