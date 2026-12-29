// =============================================================================
// Choice Properties — Email Relay + Google Sheets Deliverability Tester
// =============================================================================
// Single copy-paste-ready Google Apps Script (GAS-only, zero external APIs).
//
// PART A — Live HMAC-SHA256 Email Relay (doPost / Web App):
//   Compatible with Choice Properties Supabase Edge Functions.
//   Supports raw_html, safe per-recipient Gmail threading, clean multipart
//   plain-text generation, and non-PII __health checks.
//
// PART B — Google Sheet Deliverability Test Console (Choice Mail Test menu):
//   When bound to a Google Sheet (Extensions -> Apps Script), reload the Sheet
//   to get a "Choice Mail Test" menu that lets you test:
//     - plain_text      : zero HTML, zero links (tests raw sender reputation)
//     - plain_with_link : pure plain text + 1 pages.dev link (isolates link flag)
//     - minimal_html    : light human-style HTML + 1 link
//     - full_html       : full Choice Properties styled confirmation template
//   Every test logs timestamp, mode, recipient, quota left, and status in the
//   "Delivery Logs" tab so you can compare Primary vs Promotions vs Spam.
//
// One-time setup:
//   1. Create a Google Sheet -> Extensions -> Apps Script.
//   2. Paste this ENTIRE file, replacing everything in Code.gs, and Save.
//   3. (For live site relay) Project Settings -> Script Properties:
//        RELAY_SECRET  = <same value as Supabase GAS_RELAY_SECRET>
//        COMPANY_NAME  = Choice Properties
//        COMPANY_EMAIL = (optional) reply address on same domain as sender
//   4. Reload the Google Sheet -> use "Choice Mail Test" menu to run tests.
//   5. When ready for live site: Deploy -> New deployment -> Web app
//        Execute as: Me
//        Who has access: Anyone
//      Copy the /exec URL into Supabase Secret GAS_EMAIL_URL.
// =============================================================================

var RELAY_VERSION = '2026.12.28-sheet-tester';
var SIG_WINDOW_SECONDS = 5 * 60;
var TEST_SHEET_NAME = 'Email Tests';
var LOG_SHEET_NAME = 'Delivery Logs';
var SITE_URL = 'https://choice-properties-site.pages.dev';

// ── Configuration ────────────────────────────────────────────────────────────

function getConfig() {
  var props = PropertiesService.getScriptProperties();
  return {
    secret:       props.getProperty('RELAY_SECRET')  || '',
    companyName:  props.getProperty('COMPANY_NAME')  || 'Choice Properties',
    companyEmail: props.getProperty('COMPANY_EMAIL') || ''
  };
}

function getSecretTrimmed(cfg) {
  return String((cfg && cfg.secret) || '').trim();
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
  var secret = getSecretTrimmed(cfg);
  if (!secret) return { ok: false, error: 'Relay not configured (missing Script Property RELAY_SECRET)' };
  var nowSec = Math.floor(Date.now() / 1000);

  var qts  = e && e.parameter ? e.parameter.ts  : null;
  var qsig = e && e.parameter ? e.parameter.sig : null;
  if (qts && qsig) {
    var tsU = Number(qts);
    if (!isFinite(tsU) || tsU <= 0) return { ok: false, error: 'Invalid timestamp' };
    if (Math.abs(nowSec - tsU) > SIG_WINDOW_SECONDS) {
      return { ok: false, error: 'Timestamp outside ±5 min window' };
    }
    var expectedUrlSig = hmacSha256Hex(secret, tsU + '.' + (rawBody || ''));
    if (constantTimeEquals(String(qsig).toLowerCase(), expectedUrlSig)) {
      return { ok: true, mode: 'signed-url' };
    }
    return { ok: false, error: 'Bad signature (check GAS_RELAY_SECRET matches Script Property RELAY_SECRET)' };
  }

  if (!body || body.ts == null || !body.sig) {
    return { ok: false, error: 'Unauthorized: signed mode required (ts + sig)' };
  }
  var ts = Number(body.ts);
  if (!isFinite(ts) || ts <= 0) return { ok: false, error: 'Invalid timestamp' };
  if (Math.abs(nowSec - ts) > SIG_WINDOW_SECONDS) {
    return { ok: false, error: 'Timestamp outside ±5 min window' };
  }
  var bodyNoSig = {};
  for (var k in body) { if (body.hasOwnProperty(k) && k !== 'sig') bodyNoSig[k] = body[k]; }
  var sigLower  = String(body.sig).toLowerCase();
  var expectedA = hmacSha256Hex(secret, ts + '.' + jsonAscii(bodyNoSig));
  if (constantTimeEquals(sigLower, expectedA)) return { ok: true, mode: 'signed' };
  var expectedU = hmacSha256Hex(secret, ts + '.' + JSON.stringify(bodyNoSig));
  if (constantTimeEquals(sigLower, expectedU)) return { ok: true, mode: 'signed-legacy' };
  return { ok: false, error: 'Bad signature (check GAS_RELAY_SECRET matches Script Property RELAY_SECRET)' };
}

// ── Web App Entry Points (PART A — Live Relay) ───────────────────────────────

function doPost(e) {
  var cfg = getConfig();
  var respond = function(data) {
    return ContentService.createTextOutput(JSON.stringify(data)).setMimeType(ContentService.MimeType.JSON);
  };
  try {
    var raw = (e && e.postData && e.postData.contents) || '';
    var body = null;
    try { body = raw ? JSON.parse(raw) : null; } catch (_jp) { body = null; }
    var auth = authorizeRequest(raw, body, e, cfg);
    if (!auth.ok) return respond({ success: false, error: auth.error });
    if (!body) return respond({ success: false, error: 'Body must be valid JSON' });

    if (body.template === '__health') {
      var activeAddr = getSenderAddress_();
      var senderDomain = activeAddr.indexOf('@') >= 0 ? activeAddr.split('@').pop().toLowerCase() : '';
      return respond({
        success: true,
        ok: true,
        version: RELAY_VERSION,
        mode: 'send-only',
        authMode: auth.mode,
        hasSecret: Boolean(cfg.secret),
        hasCompanyEmail: Boolean(cfg.companyEmail),
        senderDomain: senderDomain
      });
    }

    var template = body.template || 'raw_html';
    var to = body.to;
    var cc = body.cc || null;
    var data = body.data || {};
    var subject = data.subject || body.subject || cfg.companyName;
    var htmlBody = data.html || body.html || '';
    var plainOverride = typeof data._plainText === 'string' ? data._plainText : '';
    var threadKey = String(data._threadKey || body.threadKey || '').trim();
    var preferThread = Boolean(data._preferThread || body.preferThread);

    if (!to) return respond({ success: false, error: 'Missing to field' });
    if (template !== 'raw_html' && !htmlBody) {
      return respond({ success: false, error: 'Relay is send-only (raw_html). Unknown template: ' + template });
    }
    if (!htmlBody && !plainOverride) {
      return respond({ success: false, error: 'Missing email html content' });
    }

    var threaded = sendEmailMessage(to, cc, subject, htmlBody, cfg, threadKey, preferThread, plainOverride);
    return respond({ success: true, template: 'raw_html', to: to, threaded: Boolean(threaded) });
  } catch (err) {
    console.error('GAS relay error:', err);
    return respond({ success: false, error: err.toString() });
  }
}

function doGet() {
  return ContentService.createTextOutput('Not found').setMimeType(ContentService.MimeType.TEXT);
}

// ── HTML to Plain Text Converter for Multipart/Alternative ───────────────────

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

// ── Safe Per-Recipient Thread Lookup ─────────────────────────────────────────

function findInboundMessageInThread(recipientEmail, threadKey, activeEmail) {
  if (!recipientEmail || !threadKey) return null;
  if (recipientEmail.indexOf(',') >= 0) return null;
  var safeAddr = recipientEmail.replace(/[^a-zA-Z0-9@._+-]/g, '');
  var safeKey = threadKey.replace(/["'\\]/g, '').trim();
  if (!safeAddr || safeKey.length < 4) return null;

  try {
    var q = 'to:' + safeAddr + ' "' + safeKey + '"';
    var threads = GmailApp.search(q, 0, 5);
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

// ── Core Sender (GmailApp native Google DKIM + MailApp fallback) ─────────────

function sendEmailMessage(to, cc, subject, htmlBody, cfg, threadKey, preferThread, plainOverride) {
  var recipients = Array.isArray(to) ? to.join(',') : String(to);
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
    GmailApp.sendEmail(recipients, subject, plainText, opts);
  } catch (err) {
    console.warn('GmailApp send failed, falling back to MailApp:', err);
    var mailOpts = {
      to: recipients,
      subject: subject,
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
// PART B — Google Sheets Deliverability Test Console
// =============================================================================

function onOpen() {
  try {
    var ui = SpreadsheetApp.getUi();
    ui.createMenu('Choice Mail Test')
      .addItem('1. Setup Test Sheet', 'setupTestSheets')
      .addItem('2. Send Checked Test Rows', 'sendCheckedTestRows')
      .addItem('3. Send All 4 Formats to 1 Email', 'sendAllFormatsPrompt')
      .addSeparator()
      .addItem('4. Check Sender Health & Quota', 'showSenderHealthDialog')
      .addToUi();
  } catch (_e) {
    // Running standalone (not attached to a Sheet) — safely ignore menu creation.
  }
}

function getOrCreateSheet_(ss, name) {
  return ss.getSheetByName(name) || ss.insertSheet(name);
}

function setupTestSheets() {
  var ss = SpreadsheetApp.getActiveSpreadsheet();
  if (!ss) throw new Error('Open this script from a Google Sheet (Extensions -> Apps Script).');

  var tests = getOrCreateSheet_(ss, TEST_SHEET_NAME);
  if (tests.getLastRow() === 0) {
    tests.getRange(1, 1, 1, 5).setValues([
      ['Send?', 'Recipient Email', 'Format Mode', 'Label / Inbox Provider', 'Notes']
    ]).setFontWeight('bold').setBackground('#0f2b46').setFontColor('#ffffff');

    tests.getRange(2, 1, 5, 5).setValues([
      [false, 'replace-with-your-gmail@gmail.com',   'plain_text',      'Gmail (baseline)',     'Zero HTML, zero links'],
      [false, 'replace-with-your-gmail@gmail.com',   'plain_with_link', 'Gmail (1 link)',       'Tests if pages.dev link triggers spam'],
      [false, 'replace-with-your-gmail@gmail.com',   'minimal_html',    'Gmail (minimal HTML)', 'Light personal-style HTML + 1 link'],
      [false, 'replace-with-your-gmail@gmail.com',   'full_html',       'Gmail (full template)', 'Matches live Choice Properties template'],
      [false, 'replace-with-mail-tester-address',    'full_html',       'mail-tester.com',      'Paste temp address from mail-tester.com']
    ]);

    tests.getRange(2, 1, 20, 1).insertCheckboxes();
    var modeRule = SpreadsheetApp.newDataValidation()
      .requireValueInList(['plain_text', 'plain_with_link', 'minimal_html', 'full_html'], true)
      .setAllowInvalid(false)
      .build();
    tests.getRange(2, 3, 20, 1).setDataValidation(modeRule);
    tests.autoResizeColumns(1, 5);
    tests.setFrozenRows(1);
  }

  var logs = getOrCreateSheet_(ss, LOG_SHEET_NAME);
  if (logs.getLastRow() === 0) {
    logs.getRange(1, 1, 1, 9).setValues([
      ['Timestamp', 'Mode', 'Recipient', 'Ref ID', 'Subject', 'Send Status', 'Daily Quota Left', 'Where It Landed (Fill In)', 'Notes / Error']
    ]).setFontWeight('bold').setBackground('#0f2b46').setFontColor('#ffffff');

    var landedRule = SpreadsheetApp.newDataValidation()
      .requireValueInList(['Primary Inbox', 'Promotions / Updates', 'Spam / Junk', 'Not Received'], true)
      .setAllowInvalid(true)
      .build();
    logs.getRange(2, 8, 200, 1).setDataValidation(landedRule);
    logs.autoResizeColumns(1, 9);
    logs.setFrozenRows(1);
  }

  SpreadsheetApp.getActiveSpreadsheet().toast(
    'Tabs "' + TEST_SHEET_NAME + '" and "' + LOG_SHEET_NAME + '" are ready. Replace sample emails, check boxes, and run Step 2.',
    'Choice Mail Test',
    6
  );
}

function buildTestEmail_(mode, refId) {
  var prop = '608 Maple Ave, Yukon, OK 73099';
  var portalUrl = SITE_URL + '/tenant/portal.html?app_id=' + encodeURIComponent(refId);
  var policyUrl = SITE_URL + '/policies.html';

  if (mode === 'plain_text') {
    return {
      subject: 'Your rental application for 608 Maple Ave (' + refId + ')',
      html: '',
      plain: [
        'Hi Sarah,',
        '',
        'Thanks for sending your rental application for ' + prop + '.',
        'We have logged your file under reference ' + refId + '.',
        '',
        'Requested move-in: February 1, 2027',
        'Listed rent: $1,595.00/mo',
        'Application fee: $50.00 per adult',
        '',
        'If you have any questions or a preferred time to reach you, just reply to this email.',
        '',
        'Best,',
        'Choice Properties Leasing Desk'
      ].join('\n')
    };
  }

  if (mode === 'plain_with_link') {
    return {
      subject: 'Your rental application for 608 Maple Ave (' + refId + ')',
      html: '',
      plain: [
        'Hi Sarah,',
        '',
        'Thanks for sending your rental application for ' + prop + '.',
        'We have logged your file under reference ' + refId + '.',
        '',
        'You can check your status anytime here:',
        portalUrl,
        '',
        'If you have any questions or a preferred time to reach you, just reply to this email.',
        '',
        'Best,',
        'Choice Properties Leasing Desk'
      ].join('\n')
    };
  }

  if (mode === 'minimal_html') {
    return {
      subject: 'Your rental application for 608 Maple Ave (' + refId + ')',
      plain: '',
      html: '<div style="font-family:Arial,sans-serif;font-size:14px;color:#18212b;line-height:1.6;max-width:560px">'
        + '<p>Hi Sarah,</p>'
        + '<p>We have received your rental application for <strong>' + prop + '</strong> (Ref ' + refId + ').</p>'
        + '<p>Requested move-in: February 1, 2027<br>Listed rent: $1,595.00/mo<br>Application fee: $50.00 per adult</p>'
        + '<p>You can view your live application status here: <a href="' + portalUrl + '" style="color:#0f2b46">Open Applicant Portal</a>.</p>'
        + '<p>If you have questions or a preferred time to reach you, simply reply to this email.</p>'
        + '<p>Best,<br><strong>Choice Properties</strong></p>'
        + '</div>'
    };
  }

  // Default: full_html (matches current slimmed Choice Properties confirmation email)
  var css = 'body{margin:0;padding:0;background:#fff;font-family:Arial,Helvetica,sans-serif;color:#18212b}'
    + '.email-wrapper{max-width:600px;margin:0 auto;padding:20px 16px}'
    + '.letterhead{width:100%;border-collapse:collapse;border-bottom:2px solid #b8924a;margin-bottom:16px}'
    + '.brand-wordmark{font-size:15px;font-weight:700;color:#0f2b46}'
    + '.status-line{padding:8px 12px;font-size:12.5px;font-weight:600;border-left:3px solid #b45309;color:#92400e;background:#fffbeb;margin:0 0 16px}'
    + '.info-table{width:100%;border-collapse:collapse;margin:12px 0}'
    + '.info-table td{padding:6px 0;font-size:13.5px;border-bottom:1px solid #f0f4f8}'
    + '.callout{border-left:3px solid #0f2b46;padding:10px 13px;margin:12px 0;background:#f8fafc;font-size:13px}'
    + '.cta-btn{display:inline-block;background:#0f2b46;color:#fff!important;text-decoration:none;padding:10px 20px;border-radius:4px;font-size:13.5px;font-weight:600}'
    + '.email-footer{margin-top:18px;padding-top:10px;border-top:1px solid #e2e8f0;font-size:11px;color:#6b7d90}';

  return {
    subject: 'Your rental application for 608 Maple Ave (' + refId + ')',
    plain: '',
    html: '<!DOCTYPE html><html lang="en"><head><meta charset="UTF-8"><meta name="viewport" content="width=device-width,initial-scale=1"><style>' + css + '</style></head><body>'
      + '<div class="email-wrapper">'
      + '<table class="letterhead" role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0"><tr>'
      + '<td align="left" style="padding-bottom:8px;"><span class="brand-wordmark">Choice Properties</span></td>'
      + '<td align="right" style="padding-bottom:8px;font-size:11.5px;color:#5e7184;">Leasing Operations</td>'
      + '</tr></table>'
      + '<div style="font-size:19px;font-weight:700;color:#0f2b46;margin:0 0 4px;">Application Received</div>'
      + '<div style="font-size:12px;color:#5e7184;font-family:monospace;margin:0 0 12px;">Ref: ' + refId + '</div>'
      + '<div class="status-line">Status: Received — Awaiting Fee Confirmation</div>'
      + '<p style="font-size:14.5px;font-weight:600;color:#0f2b46;">Dear Sarah,</p>'
      + '<p style="font-size:14px;line-height:1.6;">Choice Properties has received your rental application for <strong>' + prop + '</strong>. Your file has been logged under the reference number shown above.</p>'
      + '<table class="info-table">'
      + '<tr><td style="width:40%;font-weight:600;color:#4f6072;">Property</td><td><strong>' + prop + '</strong></td></tr>'
      + '<tr><td style="font-weight:600;color:#4f6072;">Requested Move-In</td><td>February 1, 2027</td></tr>'
      + '<tr><td style="font-weight:600;color:#4f6072;">Listed Monthly Rent</td><td>$1,595.00/mo</td></tr>'
      + '<tr><td style="font-weight:600;color:#4f6072;">Application Fee</td><td><strong>$50.00</strong></td></tr>'
      + '</table>'
      + '<div class="callout">If you have questions or a preferred time to reach you, simply reply to this email.</div>'
      + '<p style="margin:18px 0 12px;"><a class="cta-btn" href="' + portalUrl + '">Track My Application</a></p>'
      + '<div class="email-footer"><strong>Choice Properties</strong> &middot; <a href="' + policyUrl + '" style="color:#0f2b46;">Application &amp; Leasing Policies</a><br>'
      + 'Regarding your active application, reservation, or lease. Questions? Simply reply to this email.</div>'
      + '</div></body></html>'
  };
}

function appendDeliveryLog_(ss, row) {
  var logs = getOrCreateSheet_(ss, LOG_SHEET_NAME);
  if (logs.getLastRow() === 0) setupTestSheets();
  logs.appendRow(row);
}

function sendSingleDeliverabilityTest_(ss, recipient, mode, extraNote) {
  var cfg = getConfig();
  var cleanTo = String(recipient || '').trim();
  if (!cleanTo || cleanTo.indexOf('@') < 1 || /replace-with-/i.test(cleanTo)) {
    throw new Error('Invalid recipient: ' + cleanTo);
  }
  var refId = 'TEST-' + mode.toUpperCase().replace(/_/g, '') + '-' + Math.floor(1000 + Math.random() * 9000);
  var msg = buildTestEmail_(mode, refId);
  var status = 'sent';
  var note = extraNote || '';
  try {
    sendEmailMessage(cleanTo, null, msg.subject, msg.html, cfg, '', false, msg.plain);
  } catch (err) {
    status = 'failed';
    note = (note ? note + ' | ' : '') + err.toString();
  }
  var quotaLeft = '';
  try { quotaLeft = MailApp.getRemainingDailyQuota(); } catch (_e) {}
  appendDeliveryLog_(ss, [
    new Date(),
    mode,
    cleanTo,
    refId,
    msg.subject,
    status,
    quotaLeft,
    '',
    note
  ]);
  return { status: status, refId: refId, quotaLeft: quotaLeft, note: note };
}

function sendCheckedTestRows() {
  var ss = SpreadsheetApp.getActiveSpreadsheet();
  var sheet = ss.getSheetByName(TEST_SHEET_NAME);
  if (!sheet) {
    setupTestSheets();
    SpreadsheetApp.getUi().alert('Created "' + TEST_SHEET_NAME + '". Enter your real test email(s), check the boxes, and run Step 2 again.');
    return;
  }
  var lastRow = sheet.getLastRow();
  if (lastRow < 2) return;

  var rows = sheet.getRange(2, 1, lastRow - 1, 5).getValues();
  var sent = 0;
  var failed = 0;
  for (var i = 0; i < rows.length; i++) {
    var shouldSend = rows[i][0] === true;
    var recipient = String(rows[i][1] || '').trim();
    var mode = String(rows[i][2] || 'plain_text').trim();
    var label = String(rows[i][3] || '').trim();
    if (!shouldSend) continue;

    try {
      var res = sendSingleDeliverabilityTest_(ss, recipient, mode, label);
      if (res.status === 'sent') sent++;
      else failed++;
      sheet.getRange(i + 2, 1).setValue(false);
    } catch (e) {
      failed++;
      appendDeliveryLog_(ss, [new Date(), mode, recipient, '', '', 'skipped', '', '', e.toString()]);
    }
    Utilities.sleep(1500);
  }
  SpreadsheetApp.getUi().alert('Finished: ' + sent + ' sent, ' + failed + ' failed/skipped.\nCheck the "' + LOG_SHEET_NAME + '" tab and record where each email landed (Primary / Promotions / Spam).');
}

function sendAllFormatsPrompt() {
  var ss = SpreadsheetApp.getActiveSpreadsheet();
  var ui = SpreadsheetApp.getUi();
  var resp = ui.prompt(
    'Send All 4 Test Formats',
    'Enter ONE test email address (e.g. a Gmail, Outlook, Yahoo, or mail-tester.com address):',
    ui.ButtonSet.OK_CANCEL
  );
  if (resp.getSelectedButton() !== ui.Button.OK) return;
  var to = resp.getResponseText().trim();
  if (!to || to.indexOf('@') < 1) {
    ui.alert('Please enter a valid email address.');
    return;
  }
  var modes = ['plain_text', 'plain_with_link', 'minimal_html', 'full_html'];
  var okCount = 0;
  for (var i = 0; i < modes.length; i++) {
    var res = sendSingleDeliverabilityTest_(ss, to, modes[i], 'all-4-compare');
    if (res.status === 'sent') okCount++;
    if (i < modes.length - 1) Utilities.sleep(2000);
  }
  ui.alert('Sent ' + okCount + ' of 4 test emails to ' + to + '.\nWait ~30 seconds, check Primary / Promotions / Spam, and record results in "' + LOG_SHEET_NAME + '".');
}

function showSenderHealthDialog() {
  var cfg = getConfig();
  var sender = getSenderAddress_();
  var quota = 'unknown';
  try { quota = String(MailApp.getRemainingDailyQuota()); } catch (_e) {}
  var warnings = getSenderHealthWarnings_(sender);
  var lines = [
    'Version: ' + RELAY_VERSION,
    'Active Sender: ' + (sender || '(unknown — run once to authorize)'),
    'Remaining Daily Quota: ' + quota,
    'RELAY_SECRET configured: ' + (cfg.secret ? 'YES' : 'NO (needed only for live website relay)'),
    'COMPANY_EMAIL configured: ' + (cfg.companyEmail ? 'YES' : 'NO (optional)')
  ];
  if (warnings.length) {
    lines.push('');
    lines.push('Deliverability Checks:');
    for (var i = 0; i < warnings.length; i++) {
      lines.push('- ' + warnings[i]);
    }
  }
  SpreadsheetApp.getUi().alert('GAS Sender Health', lines.join('\n'), SpreadsheetApp.getUi().ButtonSet.OK);
}
