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

  var _seenQueryHashes = Object.create(null);

  function detectPortalName() {
    try {
      var h = String(location.hostname || '').toLowerCase();
      if (h.indexOf('zillow.') !== -1) return 'zillow';
      if (h.indexOf('redfin.') !== -1) return 'redfin';
      if (h.indexOf('realtor.') !== -1) return 'realtor';
      if (h.indexOf('apartments.') !== -1) return 'apartments';
      if (h.indexOf('opendoor.') !== -1) return 'opendoor';
      if (h.indexOf('rentprogress.') !== -1) return 'progress_residential';
      if (h.indexOf('invitationhomes.') !== -1) return 'invitation_homes';
    } catch (_) {}
    return 'zillow';
  }

  function broadcastQueryHash(portal, opName, hash, endpointUrl) {
    if (!opName || !hash || !/^[a-zA-Z0-9_-]{8,160}$/.test(String(hash))) return;
    var key = portal + '|' + opName + '|' + hash;
    if (_seenQueryHashes[key]) return;
    _seenQueryHashes[key] = true;
    try {
      window.postMessage({
        type: 'CP_PORTAL_QUERY_HASH',
        portal: portal,
        operation_name: String(opName).slice(0, 120),
        query_hash: String(hash).slice(0, 160),
        endpoint_url: String(endpointUrl || '').split('?')[0].slice(0, 300)
      }, '*');
    } catch (_) {}
  }

  function captureQueryHashFromRequest(url, bodyStr) {
    try {
      var u = String(url || '');
      if (u.indexOf('/graphql') === -1 && u.indexOf('/async-create') === -1) return;
      var portal = detectPortalName();
      if (u.indexOf('?') !== -1) {
        var qs = new URLSearchParams(u.split('?')[1]);
        var qOp = qs.get('operationName');
        var qExt = qs.get('extensions');
        if (qOp && qExt) {
          var extObj = JSON.parse(qExt);
          var sha = (extObj && extObj.persistedQuery && extObj.persistedQuery.sha256Hash) || null;
          if (sha) broadcastQueryHash(portal, qOp, sha, u);
        }
      }
      if (bodyStr && bodyStr.charAt(0) === '{') {
        var bodyObj = JSON.parse(bodyStr);
        var bOp = bodyObj && bodyObj.operationName;
        var bHash = (bodyObj && bodyObj.extensions && bodyObj.extensions.persistedQuery && bodyObj.extensions.persistedQuery.sha256Hash) ||
          (bodyObj && bodyObj.queryId) || null;
        if (bOp && bHash) broadcastQueryHash(portal, bOp, bHash, u);
      }
    } catch (_) {}
  }

  // Passive read-only HDP detail JSON capture (never modifies requests or auth)
  function isPotentialDetailResponse(url, bodyStr) {
    var u = String(url || '').toLowerCase();
    var b = String(bodyStr || '');
    if (u.indexOf('/graphql') !== -1 || u.indexOf('zillow.com/async') !== -1 || u.indexOf('forrent') !== -1) {
      return /ForRentDoubleScroll|ForSaleDoubleScroll|FullRenderQuery|Hdp|property|floorPlan|building/i.test(u + ' ' + b);
    }
    return /redfin\.com\/stingray\/api\/home\/details|realtor\.com\/api\/v1\/hdp|apartments\.com\/services\/property|opendoor\.com\/api\//i.test(u);
  }

  function cacheDetailPropertyFromJson(json) {
    try {
      if (!json || typeof json !== 'object') return;
      var prop = (json.data && json.data.property) ||
        (json.data && json.data.viewer && json.data.viewer.property) ||
        (json.property && json.property.zpid ? json.property : null) ||
        (json.props && json.props.pageProps && json.props.pageProps.initialState && json.props.pageProps.initialState.property) ||
        null;
      if (!prop || !prop.zpid) return;
      var z = String(prop.zpid);
      if (!prop.description && !prop.resoFacts && !prop.buildingAttributes && !prop.atAGlanceFacts && !prop.floorPlans && !prop.specialOffers) return;
      window.__CP_ZILLOW_DETAIL_CACHE__ = window.__CP_ZILLOW_DETAIL_CACHE__ || {};
      window.__CP_ZILLOW_DETAIL_CACHE__[z] = { property: prop, capturedAt: Date.now() };
      var keys = Object.keys(window.__CP_ZILLOW_DETAIL_CACHE__);
      if (keys.length > 60) {
        delete window.__CP_ZILLOW_DETAIL_CACHE__[keys[0]];
      }
      window.postMessage({
        type: 'CP_ZILLOW_DETAIL_JSON',
        zpid: z,
        property: prop,
        capturedAt: Date.now()
      }, '*');
    } catch (_) {}
  }

  // Wrap fetch observer for passive detail + GraphQL hash capture (chains on top of unheart wrapper)
  var wrappedFetch = window.fetch;
  if (typeof wrappedFetch === 'function') {
    window.fetch = function (input, init) {
      var url = '';
      var bodyStr = '';
      try {
        url = typeof input === 'string' ? input : (input && input.url) || '';
        bodyStr = init && init.body != null ? normalizeBodyToString(init.body) : '';
        captureQueryHashFromRequest(url, bodyStr);
      } catch (_) {}
      var p = wrappedFetch.apply(this, arguments);
      try {
        if (isPotentialDetailResponse(url, bodyStr)) {
          p.then(function (res) {
            if (!res || !res.ok || typeof res.clone !== 'function') return;
            var ct = '';
            try { ct = String(res.headers.get('content-type') || ''); } catch (_) {}
            if (ct.indexOf('json') === -1) return;
            res.clone().json().then(cacheDetailPropertyFromJson).catch(function () {});
          }).catch(function () {});
        }
      } catch (_) {}
      return p;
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
        } else if (isPotentialDetailResponse(url, bodyStr)) {
          xhr.addEventListener('load', function () {
            if (xhr.status >= 200 && xhr.status < 300 && typeof xhr.responseText === 'string' && xhr.responseText.charAt(0) === '{') {
              try { cacheDetailPropertyFromJson(JSON.parse(xhr.responseText)); } catch (_) {}
            }
          });
        }
      } catch (_) {}
      return origSend.apply(this, arguments);
    };
  }
})();
