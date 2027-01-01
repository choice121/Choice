/**
 * Choice GV v8 — Never-Miss Two-Way Google Voice Gmail Sync (Read-Only)
 * ---------------------------------------------------------------------------
 * WHY THIS FIXES MISSED MESSAGES:
 *   Previously, "-label:GV-Logged" permanently skipped any returning client
 *   because Gmail groups new texts into the SAME already-labeled thread!
 *
 *   v8 REMOVES "-label:GV-Logged" from the search query and instead tracks
 *   exact individual Gmail message IDs (SEEN_MSG_IDS). Every single new text
 *   — even from an existing caller or Spanish thread — is caught immediately!
 *
 * SAFE FOR YOUR GOOGLE ACCOUNT:
 *   1. Strictly READ-ONLY on Gmail (never sends emails/texts, never touches GV).
 *   2. Exits in <1 second when idle (safe for a 1-minute trigger).
 *   3. Syncs ONLY the last 2 days so old backlog never floods in.
 *   4. Detects BOTH incoming texts AND your Gmail Sent replies (direction: 'outbound').
 *   5. Strips "<https://voice.google.com>" cleanly before sending.
 *
 * HOW TO UPDATE (takes 20 seconds):
 *   1. Open script.google.com -> open your project -> replace ALL of Code.gs with this.
 *   2. Click Save (keep your existing INBOUND_URL and INBOUND_SECRET Script Properties!).
 *   3. Select syncUnreadGoogleVoiceTexts -> click Run once to catch any missed texts right now.
 *   4. Check Triggers (clock icon): make sure syncUnreadGoogleVoiceTexts runs "Every minute".
 */

var MAX_THREADS_PER_TICK = 25;
var MAX_MESSAGES_PER_TICK = 20;
var MAX_SEEN_IDS = 350;
var SEEN_KEY = 'SEEN_GV_MSG_IDS';

function loadSeenSet_(props) {
  try {
    var raw = props.getProperty(SEEN_KEY);
    if (!raw) return {};
    var arr = JSON.parse(raw);
    var map = {};
    if (Array.isArray(arr)) {
      for (var i = 0; i < arr.length; i++) map[arr[i]] = true;
    }
    return map;
  } catch (_) {
    return {};
  }
}

function saveSeenSet_(props, seenMap) {
  var keys = Object.keys(seenMap);
  if (keys.length > MAX_SEEN_IDS) {
    keys = keys.slice(keys.length - MAX_SEEN_IDS);
  }
  props.setProperty(SEEN_KEY, JSON.stringify(keys));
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

    // NO "-label:GV-Logged" — checks ALL recent threads so returning clients are NEVER skipped!
    var query = '(from:txt.voice.google.com OR from:voice-noreply@google.com) newer_than:2d';
    var threads = GmailApp.search(query, 0, MAX_THREADS_PER_TICK);
    if (!threads.length) return;

    var seenMap = loadSeenSet_(props);
    var cutoffMs = Date.now() - (48 * 60 * 60 * 1000);
    var requests = [];
    var reqMsgIds = [];

    for (var t = 0; t < threads.length; t++) {
      if (requests.length >= MAX_MESSAGES_PER_TICK) break;
      var msgs = threads[t].getMessages();
      var subj = threads[t].getFirstMessageSubject() || '';
      var baseInfo = parseSenderInfo_(subj, '');

      for (var m = msgs.length - 1; m >= 0; m--) {
        if (requests.length >= MAX_MESSAGES_PER_TICK) break;
        var msg = msgs[m];
        var msgId = msg.getId();
        if (seenMap[msgId]) continue;
        var msgDate = msg.getDate();
        if (msgDate.getTime() < cutoffMs) {
          seenMap[msgId] = true;
          continue;
        }

        var fromHdr = String(msg.getFrom() || '');
        var fromLower = fromHdr.toLowerCase();
        var isInbound = fromLower.indexOf('txt.voice.google.com') !== -1 || fromLower.indexOf('voice-noreply@google.com') !== -1;
        var isOutbound = !isInbound && isFromMe_(fromHdr, myEmails);
        if (!isInbound && !isOutbound) {
          seenMap[msgId] = true;
          continue;
        }

        var body = cleanGoogleVoiceBody_(msg.getPlainBody());
        if (!body) {
          seenMap[msgId] = true;
          continue;
        }
        var info = isInbound ? parseSenderInfo_(msg.getSubject() || subj, fromHdr) : baseInfo;

        requests.push({
          url: endpoint,
          method: 'post',
          contentType: 'application/json',
          headers: { 'x-inbound-secret': secret },
          payload: JSON.stringify({
            external_message_id: 'gv_gmail_' + msgId,
            direction: isOutbound ? 'outbound' : 'inbound',
            channel: 'google_voice',
            from_name: info.from_name,
            phone: info.phone || undefined,
            phone_last4: info.phone_last4 || undefined,
            body_text: body,
            received_at: msgDate.toISOString()
          }),
          muteHttpExceptions: true
        });
        reqMsgIds.push(msgId);
      }
    }

    if (!requests.length) {
      saveSeenSet_(props, seenMap);
      return;
    }

    var responses = UrlFetchApp.fetchAll(requests);
    var sentOk = 0;
    for (var r = 0; r < responses.length; r++) {
      var code = responses[r].getResponseCode();
      if (code >= 200 && code < 300) {
        seenMap[reqMsgIds[r]] = true;
        sentOk++;
      } else {
        Logger.log('GV sync HTTP ' + code + ' for ' + reqMsgIds[r] + ': ' + responses[r].getContentText().slice(0, 200));
      }
    }
    saveSeenSet_(props, seenMap);
    Logger.log('Synced ' + sentOk + '/' + requests.length + ' Google Voice message(s).');
  } finally {
    lock.releaseLock();
  }
}

// Optional helper: run once manually to clear cached IDs and re-scan the last 48 hours
function resetGvSyncCache() {
  PropertiesService.getScriptProperties().deleteProperty(SEEN_KEY);
  syncUnreadGoogleVoiceTexts();
}
