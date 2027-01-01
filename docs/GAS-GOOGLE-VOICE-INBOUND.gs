/**
 * Choice GV — Fast Burst-Proof Google Voice Inbound Relay (Read-Only)
 * ---------------------------------------------------------------------------
 * SAFE FOR YOUR GOOGLE ACCOUNT:
 *   1. Strictly READ-ONLY on Gmail (reads notification emails + adds local label).
 *   2. NEVER sends emails or texts, NEVER scrapes or automates Google Voice.
 *   3. LockService prevents overlapping ticks during bursts.
 *   4. Sends up to 25 unread messages in ONE fast batch POST (<200ms server reply).
 *   5. Exits in <1 second when idle (safe for a 1-minute trigger: ~24 min/day vs 90 min limit).
 *
 * SETUP ON script.google.com (Google account receiving Google Voice emails):
 *   1. Google Voice -> Settings -> Messages -> turn ON "Forward messages to email".
 *   2. Paste this file into Code.gs and Save.
 *   3. Project Settings -> Script Properties -> add:
 *        INBOUND_URL    = https://choice-properties-site.pages.dev/api/assistant/inbound
 *        INBOUND_SECRET = <your GV_INBOUND_SECRET value>
 *   4. Run syncUnreadGoogleVoiceTexts() once manually to grant permission.
 *   5. Triggers -> Add Trigger -> syncUnreadGoogleVoiceTexts -> Time-driven -> Minutes timer -> Every minute.
 */

var PROCESSED_LABEL_NAME = 'GV-Logged';
var MAX_THREADS_PER_TICK = 25;

function getOrCreateLabel_(name) {
  return GmailApp.getUserLabelByName(name) || GmailApp.createLabel(name);
}

function cleanGoogleVoiceBody_(rawText) {
  var text = String(rawText || '').replace(/\r\n/g, '\n');
  var stopMarkers = [
    'YOUR ACCOUNT',
    'To respond to this text message',
    'To reply to this SMS',
    'help.google.com/voice',
    'Google LLC'
  ];
  for (var i = 0; i < stopMarkers.length; i++) {
    var idx = text.indexOf(stopMarkers[i]);
    if (idx > 0) text = text.slice(0, idx);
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
  var lock = LockService.getScriptLock();
  if (!lock.tryLock(4000)) return; // Another tick is already running — skip cleanly

  try {
    var props = PropertiesService.getScriptProperties();
    var endpoint = props.getProperty('INBOUND_URL');
    var secret = props.getProperty('INBOUND_SECRET');
    if (!endpoint || !secret) {
      throw new Error('Missing INBOUND_URL or INBOUND_SECRET in Script Properties.');
    }

    var query = '(from:txt.voice.google.com OR from:voice-noreply@google.com) newer_than:7d -label:' + PROCESSED_LABEL_NAME;
    var threads = GmailApp.search(query, 0, MAX_THREADS_PER_TICK);
    if (!threads.length) return; // Fast exit (<1s) when idle

    var messages = [];
    var threadRefs = [];
    for (var t = 0; t < threads.length; t++) {
      var thread = threads[t];
      var msgs = thread.getMessages();
      var addedForThread = false;
      if (messages.length >= 30) break;
      for (var m = 0; m < msgs.length; m++) {
        if (messages.length >= 30) break;
        var msg = msgs[m];
        var body = cleanGoogleVoiceBody_(msg.getPlainBody());
        if (!body) continue;
        var info = parseSenderInfo_(msg.getSubject() || '', msg.getFrom());
        messages.push({
          external_message_id: 'gv_gmail_' + msg.getId(),
          channel: 'google_voice',
          from_name: info.from_name,
          phone: info.phone || undefined,
          phone_last4: info.phone_last4 || undefined,
          body_text: body,
          received_at: msg.getDate().toISOString()
        });
        addedForThread = true;
      }
      // Only label thread if we captured its full message list (avoid skipping overflow on same thread)
      if (addedForThread && messages.length <= 30 && m === msgs.length) threadRefs.push(thread);
    }

    if (!messages.length) return;

    // Send ALL messages in a single fast batch POST (server responds <200ms, drafts/pushes async)
    var res = UrlFetchApp.fetch(endpoint, {
      method: 'post',
      contentType: 'application/json',
      headers: { 'x-inbound-secret': secret },
      payload: JSON.stringify({ messages: messages }),
      muteHttpExceptions: true
    });

    var code = res.getResponseCode();
    if (code >= 200 && code < 300) {
      var label = getOrCreateLabel_(PROCESSED_LABEL_NAME);
      label.addToThreads(threadRefs);
    } else {
      Logger.log('Batch inbound HTTP ' + code + ': ' + res.getContentText());
    }
  } finally {
    lock.releaseLock();
  }
}
