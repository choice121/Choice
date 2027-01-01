/**
 * Choice Properties — Optional Read-Only Google Voice Inbound Logger
 * ---------------------------------------------------------------------------
 * SAFE FOR AN EXTERNAL GOOGLE VOICE GMAIL ACCOUNT:
 *   1. Strictly READ-ONLY on Gmail (uses GmailApp.search + adds a local label).
 *   2. NEVER calls GmailApp.sendEmail() or MailApp.sendEmail() — ZERO outbound mail.
 *   3. NEVER opens OAuth back into your Google account from Cloudflare/Supabase.
 *   4. Completely optional: you can also paste Google Voice texts manually in
 *      admin/inquiry-assistant.html whenever preferred.
 *
 * SETUP ON YOUR EXTERNAL GOOGLE ACCOUNT (script.google.com):
 *   1. Create a new Apps Script project on the Google account that receives
 *      Google Voice email notifications ("New text message from ...").
 *   2. Paste this file into Code.gs.
 *   3. Open Project Settings -> Script Properties and add:
 *        INBOUND_URL    = https://choice-properties-site.pages.dev/api/assistant/inbound
 *        INBOUND_SECRET = <your GAS_RELAY_SECRET / INBOUND secret configured in Cloudflare env>
 *   4. Run syncUnreadGoogleVoiceTexts() manually once to grant read/label scope.
 *   5. Optionally add a Time-Driven Trigger (Every 5 or 10 minutes) for
 *      syncUnreadGoogleVoiceTexts — or run on demand whenever checking leads.
 */

var PROCESSED_LABEL_NAME = 'GV-Logged';

function getOrCreateLabel_(name) {
  return GmailApp.getUserLabelByName(name) || GmailApp.createLabel(name);
}

function cleanGoogleVoiceBody_(rawText) {
  var text = String(rawText || '').replace(/\r\n/g, '\n');
  // Strip Google Voice email footer / boilerplate cleanly
  var stopMarkers = [
    'YOUR ACCOUNT',
    'To respond to this text message',
    'To reply to this SMS',
    'help.google.com/voice',
    'Google LLC'
  ];
  for (var i = 0; i < stopMarkers.length; i++) {
    var idx = text.indexOf(stopMarkers[i]);
    if (idx > 0) {
      text = text.slice(0, idx);
    }
  }
  return text
    .split('\n')
    .map(function (l) { return l.trim(); })
    .filter(function (l) { return l && !/^on .* wrote:$/i.test(l) && !/^>/.test(l); })
    .join(' ')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, 1500);
}

function parseSenderInfo_(subject, fromHeader) {
  var subj = String(subject || '');
  var phoneMatch = subj.match(/(?:\+?1[\s.-]?)?\(?(\d{3})\)?[\s.-]?(\d{3})[\s.-]?(\d{4})/);
  var phone = phoneMatch ? ('(' + phoneMatch[1] + ') ' + phoneMatch[2] + '-' + phoneMatch[3]) : '';
  var last4 = phoneMatch ? phoneMatch[3] : '';
  var nameMatch = subj.match(/from\s+([^(\n]+?)(?:\s*\(|$)/i);
  var senderName = nameMatch ? nameMatch[1].trim() : '';
  if (!senderName && !phone) {
    senderName = String(fromHeader || '').replace(/<[^>]+>/g, '').trim();
  }
  return {
    phone: phone,
    phone_last4: last4,
    from_name: senderName || (last4 ? 'GV #' + last4 : 'Google Voice Lead')
  };
}

function syncUnreadGoogleVoiceTexts() {
  var props = PropertiesService.getScriptProperties();
  var endpoint = props.getProperty('INBOUND_URL');
  var secret = props.getProperty('INBOUND_SECRET');
  if (!endpoint || !secret) {
    throw new Error('Missing INBOUND_URL or INBOUND_SECRET in Script Properties.');
  }

  var label = getOrCreateLabel_(PROCESSED_LABEL_NAME);
  var query = '(from:txt.voice.google.com OR from:voice-noreply@google.com) -label:' + PROCESSED_LABEL_NAME;
  var threads = GmailApp.search(query, 0, 12);

  for (var t = 0; t < threads.length; t++) {
    var thread = threads[t];
    var msgs = thread.getMessages();
    var threadSucceeded = true;

    for (var m = 0; m < msgs.length; m++) {
      var msg = msgs[m];
      var subject = msg.getSubject() || '';
      var body = cleanGoogleVoiceBody_(msg.getPlainBody());
      if (!body) continue;

      var info = parseSenderInfo_(subject, msg.getFrom());
      var payload = {
        external_message_id: 'gv_gmail_' + msg.getId(),
        channel: 'google_voice',
        from_name: info.from_name,
        phone: info.phone || undefined,
        phone_last4: info.phone_last4 || undefined,
        body_text: body,
        received_at: msg.getDate().toISOString()
      };

      var res = UrlFetchApp.fetch(endpoint, {
        method: 'post',
        contentType: 'application/json',
        headers: {
          'x-inbound-secret': secret
        },
        payload: JSON.stringify(payload),
        muteHttpExceptions: true
      });

      var code = res.getResponseCode();
      if (code < 200 || code >= 300) {
        threadSucceeded = false;
        Logger.log('Inbound error HTTP ' + code + ': ' + res.getContentText());
        break;
      }
    }

    if (threadSucceeded) {
      thread.addLabel(label);
    }
  }
}
