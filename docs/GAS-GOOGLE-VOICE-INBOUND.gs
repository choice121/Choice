/**
 * Choice GV v7 — Two-Way Fast Google Voice Gmail Sync (Read-Only)
 * ---------------------------------------------------------------------------
 * SAFE FOR YOUR GOOGLE ACCOUNT:
 *   1. Strictly READ-ONLY on Gmail (reads notification emails + adds local label).
 *   2. NEVER sends emails or texts, NEVER scrapes or automates Google Voice.
 *   3. Syncs ONLY recent conversations (last 2 days) so old backlog never floods in.
 *   4. Detects BOTH incoming texts AND your own Gmail Sent replies inside the
 *      same thread (direction: 'outbound') so Choice GV automatically marks them Replied!
 *   5. Fires messages IN PARALLEL via UrlFetchApp.fetchAll() for burst-proof speed.
 *
 * NOTE: Google Voice does NOT email copies of texts you type inside the GV app.
 * Replying by tapping Copy in Choice GV (or 1-tap ✓) keeps those synced instantly.
 *
 * SETUP ON script.google.com:
 *   1. Paste this file into Code.gs and Save.
 *   2. Keep existing Script Properties (INBOUND_URL + INBOUND_SECRET).
 *   3. Existing 1-minute trigger on syncUnreadGoogleVoiceTexts runs automatically.
 */

var PROCESSED_LABEL_NAME = 'GV-Logged';
var MAX_THREADS_PER_TICK = 20;
var MAX_MESSAGES_PER_TICK = 20;

function getOrCreateLabel_(name) {
  return GmailApp.getUserLabelByName(name) || GmailApp.createLabel(name);
}

function cleanGoogleVoiceBody_(rawText) {
  var text = String(rawText || '')
    .replace(/\r\n/g, '\n')
    .replace(/<?https?:\/\/voice\.google\.com\/?\s*>?\s*/gi, '');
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

function isFromMe_(fromHeader, myEmails) {
  var lower = String(fromHeader || '').toLowerCase();
  for (var i = 0; i < myEmails.length; i++) {
    if (myEmails[i] && lower.indexOf(myEmails[i]) !== -1) return true;
  }
  return false;
}

function syncUnreadGoogleVoiceTexts() {
  var lock = LockService.getScriptLock();
  if (!lock.tryLock(4000)) return;
  try {
    var props = PropertiesService.getScriptProperties();
    var endpoint = props.getProperty('INBOUND_URL');
    var secret = props.getProperty('INBOUND_SECRET');
    if (!endpoint || !secret) {
      throw new Error('Missing INBOUND_URL or INBOUND_SECRET in Script Properties.');
    }

    var myEmails = [];
    try {
      var primary = Session.getActiveUser().getEmail();
      if (primary) myEmails.push(primary.toLowerCase());
      var aliases = GmailApp.getAliases() || [];
      for (var a = 0; a < aliases.length; a++) myEmails.push(String(aliases[a]).toLowerCase());
    } catch (_) {}

    // Only recent 2 days so old messages never clutter the queue
    var query = '(from:txt.voice.google.com OR from:voice-noreply@google.com) newer_than:2d -label:' + PROCESSED_LABEL_NAME;
    var threads = GmailApp.search(query, 0, MAX_THREADS_PER_TICK);
    if (!threads.length) return;

    var requests = [];
    var reqThreadIdx = [];
    var threadMsgTotals = [];
    var threadMsgQueued = [];

    for (var t = 0; t < threads.length; t++) {
      if (requests.length >= MAX_MESSAGES_PER_TICK) break;
      var msgs = threads[t].getMessages();
      threadMsgTotals[t] = msgs.length;
      threadMsgQueued[t] = 0;
      var subj = threads[t].getFirstMessageSubject() || '';
      var baseInfo = parseSenderInfo_(subj, '');

      for (var m = 0; m < msgs.length; m++) {
        if (requests.length >= MAX_MESSAGES_PER_TICK) break;
        var msg = msgs[m];
        var fromHdr = String(msg.getFrom() || '');
        var fromLower = fromHdr.toLowerCase();
        var isInbound = fromLower.indexOf('txt.voice.google.com') !== -1 || fromLower.indexOf('voice-noreply@google.com') !== -1;
        var isOutbound = !isInbound && isFromMe_(fromHdr, myEmails);
        if (!isInbound && !isOutbound) { threadMsgTotals[t]--; continue; }

        var body = cleanGoogleVoiceBody_(msg.getPlainBody());
        if (!body) { threadMsgTotals[t]--; continue; }
        var info = isInbound ? parseSenderInfo_(msg.getSubject() || subj, fromHdr) : baseInfo;

        requests.push({
          url: endpoint,
          method: 'post',
          contentType: 'application/json',
          headers: { 'x-inbound-secret': secret },
          payload: JSON.stringify({
            external_message_id: 'gv_gmail_' + msg.getId(),
            direction: isOutbound ? 'outbound' : 'inbound',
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
    var responses = UrlFetchApp.fetchAll(requests);
    var threadOkCount = [];
    for (var r = 0; r < responses.length; r++) {
      var ti = reqThreadIdx[r];
      threadOkCount[ti] = (threadOkCount[ti] || 0);
      var code = responses[r].getResponseCode();
      if (code >= 200 && code < 300) threadOkCount[ti]++;
    }

    var label = getOrCreateLabel_(PROCESSED_LABEL_NAME);
    for (var k = 0; k < threads.length; k++) {
      if (threadMsgQueued[k] > 0 && threadOkCount[k] === threadMsgQueued[k] && threadMsgQueued[k] === threadMsgTotals[k]) {
        threads[k].addLabel(label);
      }
    }
  } finally {
    lock.releaseLock();
  }
}
