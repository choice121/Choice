// Choice Properties — Passive Zillow Unheart Request Tap (Main World)
// Installed only when on Zillow Favorites / during explicit Unheart actions.
// Zero DOM access; passively forwards the live Zillow unsave fetch template
// so bulk Clear Favorites works even when Zillow rotates GraphQL queryIds.
(function () {
  'use strict';
  if (window.__CP_ZILLOW_NET_TAP__) return;
  window.__CP_ZILLOW_NET_TAP__ = true;

  var rawFetch = window.fetch;
  if (typeof rawFetch !== 'function') return;

  function looksLikeUnsaveRequest(url, bodyStr) {
    if (!url || !bodyStr) return false;
    var u = String(url).toLowerCase();
    var b = String(bodyStr);
    if (u.indexOf('zillow.com') !== -1 && u.indexOf('/graphql') === -1 && u.indexOf('favorite') === -1 && u.indexOf('saved') === -1) {
      return false;
    }
    if (u.indexOf('/graphql') === -1 && u.indexOf('favorite') === -1 && u.indexOf('saved') === -1) {
      return false;
    }
    var hasZpid = /\bzpid\b|"zpid"|propertyId/i.test(b) || /\bzpid=/i.test(u);
    if (!hasZpid) return false;
    var isMut = /remove|unsave|unfavorite|deletefavorite|delete_favorite|savedhome|favorite/i.test(u + ' ' + b);
    var isExplicitAddOnly = /"operationName"\s*:\s*"(?:Add|Create)SavedHome/i.test(b) || /"isFavorite"\s*:\s*true\b/i.test(b) || /"saved"\s*:\s*true\b/i.test(b);
    return isMut && !isExplicitAddOnly;
  }

  function extractCapturedZpid(url, bodyStr) {
    var m = String(bodyStr || '').match(/"(?:zpid|propertyId|homeId)"\s*:\s*"?(\d{4,})"?/i);
    if (m) return m[1];
    m = String(bodyStr || '').match(/\bzpid=(\d{4,})/i) || String(url || '').match(/\bzpid=(\d{4,})/i);
    return m ? m[1] : null;
  }

  function serializeHeaders(headers) {
    var out = {};
    try {
      if (!headers) return out;
      if (typeof headers.forEach === 'function') {
        headers.forEach(function (v, k) {
          var lk = String(k).toLowerCase();
          if (lk !== 'cookie' && lk !== 'content-length') out[k] = v;
        });
      } else if (typeof headers === 'object') {
        Object.keys(headers).forEach(function (k) {
          var lk = String(k).toLowerCase();
          if (lk !== 'cookie' && lk !== 'content-length') out[k] = headers[k];
        });
      }
    } catch (_) {}
    return out;
  }

  window.fetch = function (input, init) {
    var url = '';
    var method = 'GET';
    var headers = {};
    var bodyStr = null;

    try {
      url = typeof input === 'string' ? input : (input && input.url) || '';
      method = ((init && init.method) || (input && input.method) || 'GET').toUpperCase();
      headers = serializeHeaders((init && init.headers) || (input && input.headers));
      if (init && typeof init.body === 'string') bodyStr = init.body;
    } catch (_) {}

    var promise = rawFetch.apply(this, arguments);

    if (method !== 'GET' && bodyStr && looksLikeUnsaveRequest(url, bodyStr)) {
      var capturedZpid = extractCapturedZpid(url, bodyStr);
      promise.then(function (res) {
        if (res && res.ok) {
          try {
            window.postMessage({
              type: 'CP_ZILLOW_UNHEART_TEMPLATE',
              template: {
                url: url,
                method: method,
                headers: headers,
                body: bodyStr,
                zpid: capturedZpid,
                capturedAt: Date.now()
              }
            }, '*');
          } catch (_) {}
        }
      }).catch(function () {});
    }

    return promise;
  };
})();
