// Choice Properties — Passive Zillow Unheart Request Tap (Main World)
// Installed only when on Zillow Favorites / during explicit Unheart actions.
// Zero DOM access; passively captures the live Zillow unsave fetch or XHR
// template (desktop & mobile web) so automatic & bulk Clear Favorites
// succeeds immediately even when Zillow rotates GraphQL queryIds or uses
// Request objects / XHR on iOS Safari/Orion.
(function () {
  'use strict';
  if (window.__CP_ZILLOW_NET_TAP__) return;
  window.__CP_ZILLOW_NET_TAP__ = true;

  var UNHEART_STORAGE_KEY = 'cp_zillow_unheart_tpl_v1';

  function looksLikeUnsaveRequest(url, bodyStr, method) {
    if (!url) return false;
    var u = String(url).toLowerCase();
    var m = String(method || 'POST').toUpperCase();
    var b = String(bodyStr || '');
    if (u.indexOf('zillow.com') !== -1 &&
      u.indexOf('/graphql') === -1 &&
      u.indexOf('favorite') === -1 &&
      u.indexOf('saved') === -1 &&
      u.indexOf('unsave') === -1) {
      return false;
    }
    if (u.indexOf('/graphql') === -1 &&
      u.indexOf('favorite') === -1 &&
      u.indexOf('saved') === -1 &&
      u.indexOf('unsave') === -1) {
      return false;
    }
    var hasZpid = /\bzpid\b|"zpid"|propertyId|homeId/i.test(b) || /\bzpid=/i.test(u);
    if (!hasZpid) return false;
    if (m === 'DELETE' && /favorite|saved/i.test(u)) return true;
    var isMut = /remove|unsave|unfavorite|deletefavorite|delete_favorite|savedhome|favorite/i.test(u + ' ' + b);
    var isExplicitAddOnly = /"operationName"\s*:\s*"(?:Add|Create|Save)SavedHome/i.test(b) ||
      /"isFavorite"\s*:\s*true\b/i.test(b) ||
      /"saved"\s*:\s*true\b/i.test(b) ||
      /"shouldSave"\s*:\s*true\b/i.test(b);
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

  function publishCapturedTemplate(tpl) {
    if (!tpl || !tpl.url || !tpl.zpid) return;
    try {
      sessionStorage.setItem(UNHEART_STORAGE_KEY, JSON.stringify(tpl));
    } catch (_) {}
    try {
      window.postMessage({
        type: 'CP_ZILLOW_UNHEART_TEMPLATE',
        template: tpl
      }, '*');
    } catch (_) {}
    try {
      window.dispatchEvent(new CustomEvent('cp_zillow_unheart_tpl', { detail: tpl }));
    } catch (_) {}
  }

  function normalizeBodyToString(body) {
    if (body == null) return '';
    if (typeof body === 'string') return body;
    try {
      if (typeof URLSearchParams !== 'undefined' && body instanceof URLSearchParams) {
        return body.toString();
      }
    } catch (_) {}
    return '';
  }

  var rawFetch = window.fetch;
  if (typeof rawFetch === 'function') {
    window.fetch = function (input, init) {
      var url = '';
      var method = 'GET';
      var headers = {};
      var bodyStr = '';
      var clonedReq = null;

      try {
        url = typeof input === 'string' ? input : (input && input.url) || '';
        method = ((init && init.method) || (input && input.method) || 'GET').toUpperCase();
        headers = serializeHeaders((init && init.headers) || (input && input.headers));
        if (init && init.body != null) {
          bodyStr = normalizeBodyToString(init.body);
        } else if (input && typeof input !== 'string' && typeof input.clone === 'function' && method !== 'GET' && method !== 'HEAD') {
          try { clonedReq = input.clone(); } catch (_) {}
        }
      } catch (_) {}

      var promise = rawFetch.apply(this, arguments);

      if (method !== 'GET' && method !== 'HEAD') {
        var checkAndPublish = function (resolvedBody) {
          var finalBody = resolvedBody || bodyStr || '';
          if (!looksLikeUnsaveRequest(url, finalBody, method)) return;
          var capturedZpid = extractCapturedZpid(url, finalBody);
          if (!capturedZpid) return;
          publishCapturedTemplate({
            url: url,
            method: method,
            headers: headers,
            body: finalBody,
            zpid: capturedZpid,
            capturedAt: Date.now()
          });
        };

        promise.then(function (res) {
          if (!res || !res.ok) return;
          if (bodyStr) {
            checkAndPublish(bodyStr);
          } else if (clonedReq && typeof clonedReq.text === 'function') {
            clonedReq.text().then(function (txt) {
              checkAndPublish(txt || '');
            }).catch(function () {});
          } else if (method === 'DELETE') {
            checkAndPublish('');
          }
        }).catch(function () {});
      }

      return promise;
    };
  }

  // XMLHttpRequest interception (older mobile/Orion bundles or fallback clients)
  if (typeof XMLHttpRequest !== 'undefined' && XMLHttpRequest.prototype) {
    var origOpen = XMLHttpRequest.prototype.open;
    var origSetHeader = XMLHttpRequest.prototype.setRequestHeader;
    var origSend = XMLHttpRequest.prototype.send;

    XMLHttpRequest.prototype.open = function (method, url) {
      try {
        this.__cpMethod = String(method || 'GET').toUpperCase();
        this.__cpUrl = String(url || '');
        this.__cpHeaders = {};
      } catch (_) {}
      return origOpen.apply(this, arguments);
    };

    XMLHttpRequest.prototype.setRequestHeader = function (k, v) {
      try {
        if (this.__cpHeaders && k) {
          var lk = String(k).toLowerCase();
          if (lk !== 'cookie' && lk !== 'content-length') {
            this.__cpHeaders[k] = v;
          }
        }
      } catch (_) {}
      return origSetHeader.apply(this, arguments);
    };

    XMLHttpRequest.prototype.send = function (body) {
      try {
        var xhr = this;
        var method = xhr.__cpMethod || 'GET';
        var url = xhr.__cpUrl || '';
        var headers = xhr.__cpHeaders || {};
        var bodyStr = normalizeBodyToString(body);
        if (method !== 'GET' && method !== 'HEAD' && looksLikeUnsaveRequest(url, bodyStr, method)) {
          xhr.addEventListener('load', function () {
            if (xhr.status >= 200 && xhr.status < 300) {
              var capturedZpid = extractCapturedZpid(url, bodyStr);
              if (capturedZpid) {
                publishCapturedTemplate({
                  url: url,
                  method: method,
                  headers: headers,
                  body: bodyStr,
                  zpid: capturedZpid,
                  capturedAt: Date.now()
                });
              }
            }
          });
        }
      } catch (_) {}
      return origSend.apply(this, arguments);
    };
  }
})();
