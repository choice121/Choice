// ============================================================
// Choice Properties — Email Relay (Google Apps Script)
//
// Send-only HMAC-SHA256 verified mail relay with safe
// per-recipient Gmail conversation threading.
// All email HTML templates, translations, and copy live in
// Supabase Edge Functions (`supabase/functions/_shared/email.ts`)
// and are delivered via `raw_html` mode.
//
// Setup (one-time):
//   1. Paste into script.google.com
//   2. Set Script Properties: RELAY_SECRET, COMPANY_NAME
//   3. Deploy as Web App (Execute as: Me, Access: Anyone)
//   4. Copy Web App URL -> Supabase Secret GAS_EMAIL_URL
// ============================================================

var RELAY_VERSION = '2026.12.27-deliverability';

function getConfig() {
  var props = PropertiesService.getScriptProperties();
  return {
    secret:       props.getProperty('RELAY_SECRET')  || '',
    companyName:  props.getProperty('COMPANY_NAME')  || 'Choice Properties',
    companyEmail: props.getProperty('COMPANY_EMAIL') || '',
  };
}

// ── Security: HMAC-SHA256 request verification (±5 min window) ──────────────
var SIG_WINDOW_SECONDS = 5 * 60;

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

function getSecretTrimmed(cfg) {
  return String((cfg && cfg.secret) || '').trim();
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

// ── Entry points ────────────────────────────────────────────────────────────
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
      var activeAddr = '';
      try { activeAddr = Session.getActiveUser().getEmail() || ''; } catch (_e) {}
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
    var threadKey = String(data._threadKey || body.threadKey || '').trim();
    var preferThread = Boolean(data._preferThread || body.preferThread);

    if (!to) return respond({ success: false, error: 'Missing to field' });
    if (template !== 'raw_html' && !htmlBody) {
      return respond({ success: false, error: 'Relay is send-only (raw_html). Unknown template: ' + template });
    }
    if (!htmlBody) return respond({ success: false, error: 'Missing email html content' });

    var threaded = sendEmailMessage(to, cc, subject, htmlBody, cfg, threadKey, preferThread);
    return respond({ success: true, template: 'raw_html', to: to, threaded: Boolean(threaded) });
  } catch (err) {
    console.error('GAS relay error:', err);
    return respond({ success: false, error: err.toString() });
  }
}

function doGet() {
  return ContentService.createTextOutput('Not found').setMimeType(ContentService.MimeType.TEXT);
}

// ── HTML to Plain Text Converter for Multipart/Alternative ──────────────────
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

// ── Safe Per-Recipient Thread Lookup (only replies when client participated) ─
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
      // Confirm no foreign recipient exists on the thread before reusing it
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

// ── Send helper using GmailApp (native Google DKIM & authentic delivery) ───
function sendEmailMessage(to, cc, subject, htmlBody, cfg, threadKey, preferThread) {
  var recipients = Array.isArray(to) ? to.join(',') : String(to);
  var plainText = htmlToPlainText(htmlBody);

  var activeEmail = '';
  try {
    activeEmail = Session.getActiveUser().getEmail() || '';
  } catch (e) {}

  var opts = {
    name: cfg.companyName || 'Choice Properties',
    htmlBody: htmlBody
  };

  if (cc && cc.length) {
    opts.cc = Array.isArray(cc) ? cc.join(',') : cc;
  }

  var activeDomain = activeEmail.indexOf('@') >= 0 ? activeEmail.split('@').pop().toLowerCase() : '';
  var replyDomain = (cfg.companyEmail || '').indexOf('@') >= 0
    ? cfg.companyEmail.split('@').pop().toLowerCase()
    : '';
  if (activeDomain && replyDomain && activeDomain === replyDomain && cfg.companyEmail.toLowerCase() !== activeEmail.toLowerCase()) {
    opts.replyTo = cfg.companyEmail;
  }

  // Only thread follow-up replies when the recipient has already replied on this Ref
  // so RFC In-Reply-To / References headers keep future emails in Primary Inbox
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
      htmlBody: htmlBody,
      name: opts.name
    };
    if (opts.cc) mailOpts.cc = opts.cc;
    if (opts.replyTo) mailOpts.replyTo = opts.replyTo;
    MailApp.sendEmail(mailOpts);
  }
  return false;
}
