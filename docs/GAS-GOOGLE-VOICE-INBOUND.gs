/**
 * Choice GV — Fast Burst-Proof Google Voice Inbound Relay (Read-Only)
 * ---------------------------------------------------------------------------
 * SAFE FOR YOUR GOOGLE ACCOUNT:
 *   1. Strictly READ-ONLY on Gmail (reads notification emails + adds local label).
 *   2. NEVER sends emails or texts, NEVER scrapes or automates Google Voice.
 *   3. LockService prevents overlapping ticks during bursts.
 *   4. Fires up to 20 unread messages IN PARALLEL via UrlFetchApp.fetchAll() so
 *      every single message saves in <1s AND gets its own background Gemini draft
 *      + push alert without hitting Cloudflare subrequest limits.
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
var MAX_THREADS_PER_TICK = 20;
var MAX_MESSAGES_PER_TICK = 20;

function getOrCreateLabel_(name) {
  return GmailApp.getUserLabelByName(name) || GmailApp.createLabel(name);
}

function cleanGoogleVoiceBody_(rawText) {
  var text = String(rawText || '').replace(/\r\n/g, '\n').replace(/<?https?:\/\/voice\.google\.com\/?\s*>?\s*/gi, '');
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
  if (!lock.tryLock(4000)) return; // Skip cleanly if previous tick is still finishing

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

    var requests = [];
    var reqThreadIdx = [];
    var threadMsgTotals = [];
    var threadMsgQueued = [];

    for (var t = 0; t < threads.length; t++) {
      if (requests.length >= MAX_MESSAGES_PER_TICK) break;
      var msgs = threads[t].getMessages();
      threadMsgTotals[t] = msgs.length;
      threadMsgQueued[t] = 0;
      for (var m = 0; m < msgs.length; m++) {
        if (requests.length >= MAX_MESSAGES_PER_TICK) break;
        var msg = msgs[m];
        var body = cleanGoogleVoiceBody_(msg.getPlainBody());
        if (!body) { threadMsgTotals[t]--; continue; }
        var info = parseSenderInfo_(msg.getSubject() || '', msg.getFrom());
        requests.push({
          url: endpoint,
          method: 'post',
          contentType: 'application/json',
          headers: { 'x-inbound-secret': secret },
          payload: JSON.stringify({
            external_message_id: 'gv_gmail_' + msg.getId(),
            channel: 'google_voice',
            from_name: info.from_name,
            phone: info.phone || undefined,
            phone_last4: info.phone_last4 || undefined,
            body_text: body,
            received_at: msg.getDate().toISOString()
          }),
          muteHttpExceptions: true
        });
        reqThreadIdx.push(t);
        threadMsgQueued[t]++;
      }
    }

    if (!requests.length) return;

    // Fire ALL requests in parallel (each gets its own Cloudflare worker execution + async Gemini draft!)
    var responses = UrlFetchApp.fetchAll(requests);
    var threadOkCount = [];
    for (var r = 0; r < responses.length; r++) {
      var ti = reqThreadIdx[r];
      var code = responses[r].getResponseCode();
      if (code >= 200 && code < 300) {
        threadOkCount[ti] = (threadOkCount[ti] || 0) + 1;
      } else {
        Logger.log('Inbound HTTP ' + code + ': ' + responses[r].getContentText());
      }
    }

    var toLabel = [];
    for (var k = 0; k < threads.length; k++) {
      if (threadMsgTotals[k] > 0 && threadMsgQueued[k] === threadMsgTotals[k] && threadOkCount[k] === threadMsgTotals[k]) {
        toLabel.push(threads[k]);
      }
    }
    if (toLabel.length > 0) {
      getOrCreateLabel_(PROCESSED_LABEL_NAME).addToThreads(toLabel);
    }
  } finally {
    lock.releaseLock();
  }
}
