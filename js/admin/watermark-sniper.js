(function(){
  'use strict';

  function readyDeps(){
    return window.CP && CP.sb && (window.AdminShell || window.CPShell || CP.Auth);
  }

  function waitReady(ms){
    return new Promise((res) => {
      const start = Date.now();
      (function tick(){
        if(readyDeps()) return res();
        if(Date.now() - start > ms){
          console.warn('[watermark-sniper] Dependencies timed out; continuing.');
          return res();
        }
        setTimeout(tick, 40);
      })();
    });
  }

  let S = null;
  let cachedIsAdmin = false;

  function isMobileViewport(){
    return window.innerWidth <= 900;
  }

  // Register Service Worker so repeat & flaky-signal loads stay fast
  if('serviceWorker' in navigator && !window.__CP_SW_REGISTERED__){
    window.__CP_SW_REGISTERED__ = true;
    const regSw = () => navigator.serviceWorker.register('/sw.js', { scope: '/' }).catch(() => {});
    if(document.readyState === 'complete') regSw();
    else window.addEventListener('load', regSw, { once: true });
  }

  // ─── Core State ───────────────────────────────────────────────────────────
  let sniperMode = 'public'; // 'public' | 'private'
  let isBatchMode = false;   // true only for explicit batch / magic link / single-property deep-link
  let catalogStatus = 'active'; // 'active' | 'private_placement'
  let viewMode = 'photos';   // 'photos' (All Photos) | 'houses' (By Listing)

  let currentPage = 1;
  let pageSize = 24;
  let totalProperties = 0;
  let totalPages = 1;

  // Continuous Stream state (Zero Pagination on Desktop & Mobile)
  let streamOffset = 0;
  let streamHasMore = false;
  let isAppendingChunk = false;
  let streamLastError = false;
  let streamSentinelObserver = null;
  let catalogLoadSeq = 0;
  let batchLoadSeq = 0;
  let batchRenderSeq = 0;
  let isAppendingBatchChunk = false;
  const seenCatalogPropIds = new Set();
  const seenCatalogPhotoIds = new Set();

  let batchPage = 1;
  let batchTotalPages = 1;
  let batchPageSize = 36;
  let batchStreamCount = 36;
  let batchOrderedItems = [];

  let filterState = '';
  let filterCity = '';
  let filterType = '';
  let filterDate = 'all';
  let filterCompliance = 'all';
  let searchQuery = '';
  let filtersOpen = false;

  let filterOptions = null;
  let currentCatalog = [];     // Loaded properties in continuous stream
  let currentImages = [];      // Photos belonging to currentCatalog properties
  const queuedProperties = new Map();

  let similarityPrioritized = true;
  let scannedViolations = [];

  // Batch / Share / Recovery state
  let batchId = null;
  let shareToken = null;
  let shareId = null;
  let deepLinkPropertyId = null;
  let batchScope = null;
  let batchData = null;
  let batchProperties = [];
  let batchPhotos = [];
  let batchRecoverable = [];
  let privateCollectionsCache = null;
  let selectedBatchPropId = '';

  let isEdgeContain = true;
  let currentGridDensity = 'medium';
  let activeSidebarTab = 'trash';
  let trashCountdownTimer = null;
  let gridImageObserver = null;
  let gridRecycleObserver = null;
  let gridChunkObserver = null;
  let zoomFilmstripObserver = null;
  let activeMobileCardNodes = 0;
  let queuePaused = false;
  let sniperCardOrderSeq = 0;
  let sniperLookAheadTimer = null;
  let sniperBadgeRafPending = false;
  let sniperPrefetchNextChunkTimer = null;
  let activeHoverCard = null;
  let scrollTickPending = false;
  let lastLayoutIsMobile = isMobileViewport();

  let toggleSidebarRef = null;
  let toggleMobileControlsRef = null;
  const inFlightPhotoDeletes = new Set();
  const inFlightPropDeletes = new Set();

  // Deep Edge Zoom Lightbox State
  let zoomOpen = false;
  let zoomActivePhoto = null;
  let zoomActiveProperty = null;
  let zoomScale = 1;
  let zoomPanX = 0;
  let zoomPanY = 0;
  let zoomEdgeBoost = false;
  let zoomDetailsOpen = false;
  let zoomLoadSeq = 0;

  function clearActiveHoverCard(exceptCard = null){
    if(activeHoverCard && activeHoverCard !== exceptCard){
      activeHoverCard.classList.remove('is-hover-revealed');
      activeHoverCard = null;
    }
  }

  // ─── Weak-Signal Network Detection, Retry & SWR Cache ─────────────────────
  function getNetworkTier(){
    if(window.CP?.Net?.getTier) return CP.Net.getTier();
    if(typeof navigator !== 'undefined' && navigator.onLine === false) return 'offline';
    try {
      const c = navigator.connection || navigator.mozConnection || navigator.webkitConnection;
      if(!c) return 'fast';
      if(c.saveData) return 'slow';
      const eff = String(c.effectiveType || '').toLowerCase();
      if(eff === 'slow-2g' || eff === '2g') return 'slow';
      if(eff === '3g') return 'medium';
      if(typeof c.downlink === 'number' && c.downlink > 0){
        if(c.downlink < 0.75) return 'slow';
        if(c.downlink < 2.2) return 'medium';
      }
      if(typeof c.rtt === 'number' && c.rtt > 650) return 'slow';
      if(typeof c.rtt === 'number' && c.rtt > 300) return 'medium';
    } catch(_){}
    return 'fast';
  }

  function isSlowNetwork(){
    const t = getNetworkTier();
    return t === 'slow' || t === 'offline';
  }

  function getCatalogChunkSize(){
    const t = getNetworkTier();
    if(isMobileViewport()){
      if(t === 'slow' || t === 'offline') return 4;
      if(t === 'medium') return 5;
      return 6;
    }
    if(t === 'slow' || t === 'offline') return 8;
    if(t === 'medium') return 12;
    return 16;
  }

  function getBatchChunkSize(){
    const t = getNetworkTier();
    if(isMobileViewport()){
      if(t === 'slow' || t === 'offline') return 14;
      if(t === 'medium') return 18;
      return 24;
    }
    if(t === 'slow' || t === 'offline') return 16;
    if(t === 'medium') return 24;
    return 36;
  }

  function getLookAheadCount(){
    const t = getNetworkTier();
    if(isMobileViewport()){
      if(t === 'offline') return 0;
      if(t === 'slow') return 8;
      if(t === 'medium') return 14;
      return 20;
    }
    if(t === 'offline') return 0;
    if(t === 'slow') return 12;
    if(t === 'medium') return 24;
    return 36;
  }

  function getImageStallTimeoutMs(){
    const t = getNetworkTier();
    if(isMobileViewport()){
      if(t === 'slow') return 14000;
      if(t === 'medium') return 15000;
      return 12000;
    }
    return t === 'slow' ? 20000 : 16000;
  }

  function isRetryableErr(err){
    if(window.CP?.Net?.isRetryableError) return CP.Net.isRetryableError(err);
    if(!err) return false;
    const status = Number(err.status || err.statusCode || 0);
    if(status === 408 || status === 429 || (status >= 500 && status <= 599)) return true;
    const msg = String(err.message || err.details || err || '').toLowerCase();
    return msg.includes('failed to fetch') || msg.includes('network') || msg.includes('timed out') || msg.includes('timeout') || msg.includes('load failed') || msg.includes('connection');
  }

  async function waitIfOffline(maxWaitMs = 4500){
    if(window.CP?.Net?.waitIfOffline) return CP.Net.waitIfOffline(maxWaitMs);
    if(typeof navigator === 'undefined' || navigator.onLine !== false) return;
    await new Promise((resolve) => {
      const t = setTimeout(() => {
        window.removeEventListener('online', onUp);
        resolve();
      }, maxWaitMs);
      function onUp(){
        clearTimeout(t);
        resolve();
      }
      window.addEventListener('online', onUp, { once: true });
    });
  }

  async function rpcWithRetry(fn, opts = {}){
    if(window.CP?.Net?.retry) return CP.Net.retry(fn, { timeoutMs: 32000, attempts: 3, ...opts });
    const attempts = Math.max(1, opts.attempts || 3);
    const timeoutMs = opts.timeoutMs || 32000;
    let lastErr = null;
    for(let i = 0; i < attempts; i++){
      if(i > 0) await waitIfOffline(4500);
      try {
        const res = await Promise.race([
          Promise.resolve().then(() => fn(i)),
          new Promise((_, rej) => setTimeout(() => rej(new Error('Request timed out on slow connection')), timeoutMs))
        ]);
        const resStatus = Number(res?.status || res?.error?.status || 0);
        const isRetryStatus = resStatus === 408 || resStatus === 429 || (resStatus >= 500 && resStatus <= 599);
        if(res && typeof res === 'object' && 'error' in res && res.error && (isRetryStatus || isRetryableErr(res.error)) && i < attempts - 1){
          lastErr = res.error;
        } else {
          return res;
        }
      } catch(err){
        lastErr = err;
        if(i >= attempts - 1 || !isRetryableErr(err)) throw err;
      }
      const delay = Math.min(5000, 450 * Math.pow(2, i)) + Math.round(Math.random() * 250);
      await new Promise(r => setTimeout(r, delay));
    }
    throw lastErr || new Error('Network request failed');
  }

  const sniperSWR = {
    prefix: 'sniper_swr_v1:',
    get(key, maxAgeMs = 12 * 3600 * 1000){
      try {
        const raw = localStorage.getItem(sniperSWR.prefix + key);
        if(!raw) return null;
        const parsed = JSON.parse(raw);
        if(!parsed || typeof parsed.ts !== 'number') return null;
        if(maxAgeMs > 0 && (Date.now() - parsed.ts) > maxAgeMs) return null;
        return parsed.data;
      } catch(_){ return null; }
    },
    set(key, data, maxEntries = 10){
      try {
        const fullKey = sniperSWR.prefix + key;
        const keys = [];
        for(let i = 0; i < localStorage.length; i++){
          const k = localStorage.key(i);
          if(k && k.startsWith(sniperSWR.prefix)) keys.push(k);
        }
        if(keys.length >= maxEntries && !keys.includes(fullKey)){
          const dated = keys.map(k => {
            try { return { k, ts: Number(JSON.parse(localStorage.getItem(k) || '{}').ts || 0) }; }
            catch(_){ return { k, ts: 0 }; }
          }).sort((a, b) => a.ts - b.ts);
          while(dated.length >= maxEntries){
            const old = dated.shift();
            if(old) localStorage.removeItem(old.k);
          }
        }
        const writeNow = () => {
          try {
            localStorage.setItem(fullKey, JSON.stringify({ ts: Date.now(), data }));
          } catch(_){}
        };
        if(typeof requestIdleCallback === 'function'){
          requestIdleCallback(writeNow, { timeout: 1500 });
        } else {
          setTimeout(writeNow, 120);
        }
      } catch(_){
        try {
          for(let i = localStorage.length - 1; i >= 0; i--){
            const k = localStorage.key(i);
            if(k && k.startsWith(sniperSWR.prefix)){ localStorage.removeItem(k); break; }
          }
        } catch(__){}
      }
    }
  };

  function appendRetryParam(rawUrl, attempt){
    if(!rawUrl || /^data:|^blob:/i.test(rawUrl)) return rawUrl;
    try {
      const u = new URL(rawUrl, location.origin);
      u.searchParams.set('_cpr', String(attempt));
      return u.toString();
    } catch(_){
      const sep = rawUrl.indexOf('?') === -1 ? '?' : '&';
      return rawUrl.replace(/([?&])_cpr=\d+&?/g, '$1').replace(/[?&]$/, '') + sep + '_cpr=' + attempt;
    }
  }

  // ─── Image URL Helpers ────────────────────────────────────────────────────
  function getThumbUrl(rawUrl, size = 'medium'){
    if(!rawUrl || typeof rawUrl !== 'string') return '';
    if(rawUrl.includes('ik.imagekit.io')){
      const clean = rawUrl.replace(/\?tr=[^&]+/, '').split('?')[0];
      if(isMobileViewport()){
        const slow = isSlowNetwork();
        if(size === 'compact') return clean + (slow ? '?tr=w-280,h-210,c-maintain_ratio,q-64,f-webp' : '?tr=w-320,h-240,c-maintain_ratio,q-72,f-webp');
        if(size === 'large') return clean + (slow ? '?tr=w-560,h-420,c-maintain_ratio,q-72,f-webp' : '?tr=w-720,h-540,c-maintain_ratio,q-78,f-webp');
        return clean + (slow ? '?tr=w-380,h-285,c-maintain_ratio,q-68,f-webp' : '?tr=w-440,h-330,c-maintain_ratio,q-75,f-webp');
      }
      if(size === 'compact') return clean + '?tr=w-400,h-300,c-maintain_ratio,q-75,f-webp';
      if(size === 'large') return clean + '?tr=w-960,h-720,c-maintain_ratio,q-86,f-webp';
      return clean + '?tr=w-640,h-480,c-maintain_ratio,q-82,f-webp';
    }
    if(isMobileViewport() && rawUrl.includes('photos.zillowstatic.com')){
      const slow = isSlowNetwork();
      // Preserve exact uncropped aspect ratio so corner/edge watermarks stay 100% visible
      if(/-uncropped_scaled_within_\d+_\d+\.\w+(?:[?#].*)?$/i.test(rawUrl)){
        const suffix = (size === 'large' && !slow) ? '-p_f.webp' : '-p_h.webp';
        return rawUrl.replace(/-uncropped_scaled_within_\d+_\d+\.\w+([?#].*)?$/i, suffix);
      }
      const zWidth = size === 'compact' ? '384' : (size === 'large' ? (slow ? '576' : '768') : (slow ? '384' : '576'));
      const resized = rawUrl.replace(/-cc_ft_(960|1152|1344|1536)(\.\w+(?:[?#].*)?)$/i, `-cc_ft_${zWidth}$2`);
      if(resized !== rawUrl) return resized;
    }
    if(window.CONFIG && typeof CONFIG.img === 'function'){
      return CONFIG.img(rawUrl, size === 'compact' ? 'thumb' : 'medium');
    }
    return rawUrl;
  }

  function getLqipUrl(rawUrl){
    if(!rawUrl || typeof rawUrl !== 'string') return '';
    if(isMobileViewport()) return '';
    if(rawUrl.includes('ik.imagekit.io')){
      const clean = rawUrl.replace(/\?tr=[^&]+/, '').split('?')[0];
      return clean + '?tr=w-24,bl-6,q-30,f-webp';
    }
    return '';
  }

  function getSmallThumb(rawUrl){
    if(!rawUrl || typeof rawUrl !== 'string') return '';
    if(rawUrl.includes('ik.imagekit.io')){
      const clean = rawUrl.replace(/\?tr=[^&]+/, '').split('?')[0];
      return clean + '?tr=w-120,h-90,c-maintain_ratio,q-65,f-webp';
    }
    if(rawUrl.includes('photos.zillowstatic.com')){
      if(/-uncropped_scaled_within_\d+_\d+\.\w+(?:[?#].*)?$/i.test(rawUrl)){
        return rawUrl.replace(/-uncropped_scaled_within_\d+_\d+\.\w+([?#].*)?$/i, '-p_h.webp');
      }
      return rawUrl.replace(/-cc_ft_(576|768|960|1152|1344|1536)(\.\w+(?:[?#].*)?)$/i, '-cc_ft_384$2');
    }
    return rawUrl;
  }

  function getFullResUrl(rawUrl){
    if(!rawUrl || typeof rawUrl !== 'string') return '';
    if(rawUrl.includes('ik.imagekit.io')){
      return rawUrl.replace(/\?tr=[^&]+/, '').split('?')[0];
    }
    return rawUrl;
  }

  function extractUrlSignature(url){
    if(!url || typeof url !== 'string') return '';
    try {
      const u = new URL(url, 'https://choice-properties.internal');
      const parts = u.pathname.split('/').filter(Boolean);
      return parts.slice(0, -1).join('/') || parts[0] || '';
    } catch(_){
      return '';
    }
  }

  function escSafe(str){
    if(S && typeof S.esc === 'function') return S.esc(str);
    return String(str || '')
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;')
      .replace(/'/g, '&#39;');
  }

  // Non-blocking in-workspace toast with optional instant Undo button
  function toastSafe(msg, type = 'info', duration = 2600, action = null){
    const stack = document.getElementById('sniper-toast-stack');
    if(!stack){
      if(S && typeof S.toast === 'function') S.toast(msg, type, duration);
      return;
    }
    while(stack.children.length >= 3){
      stack.firstElementChild.remove();
    }
    const toast = document.createElement('div');
    toast.className = `sniper-toast ${type}`;

    const textSpan = document.createElement('span');
    textSpan.textContent = msg;
    toast.appendChild(textSpan);

    if(action && typeof action.onClick === 'function'){
      const btn = document.createElement('button');
      btn.type = 'button';
      btn.className = 'sniper-toast-undo';
      btn.textContent = action.label || 'Undo';
      btn.addEventListener('click', () => {
        toast.remove();
        action.onClick();
      });
      toast.appendChild(btn);
    }

    stack.appendChild(toast);
    setTimeout(() => {
      if(toast.parentNode) toast.remove();
    }, duration);
  }

  function setLoading(visible, text = 'Loading photos…'){
    const el = document.getElementById('sniper-loading');
    const txt = document.getElementById('sniper-loading-txt');
    if(!el) return;
    if(visible){
      if(txt) txt.textContent = text;
      el.style.display = 'flex';
    } else {
      el.style.display = 'none';
    }
  }

  function setPagingState(isPaging){
    const bar = document.getElementById('sniper-grid-loading-bar');
    if(bar) bar.style.display = isPaging ? 'block' : 'none';
  }

  // ─── Top-to-Bottom Ordered Prefetch Image Queue (Mobile & Weak-Network Safe) ─
  const failedSniperImages = new Set();

  function getCardOrder(card){
    const raw = card?.dataset?.sniperOrder;
    const n = raw != null ? Number(raw) : NaN;
    return Number.isFinite(n) ? n : Number.MAX_SAFE_INTEGER;
  }

  function getCardPriorityBand(card, vpRect){
    if(!vpRect || !card || !document.body.contains(card)) return 2;
    const r = card.getBoundingClientRect();
    if(r.height <= 0 && r.width <= 0) return 2;
    // Band 0: currently visible on screen (open strictly top-to-bottom first)
    if(r.bottom > vpRect.top && r.top < vpRect.bottom) return 0;
    // Band 1: immediate look-ahead right below viewport (ready before scrolling!)
    if(r.top >= vpRect.bottom && r.top <= vpRect.bottom + 1100) return 1;
    // Band 2: deeper look-ahead below viewport
    if(r.top > vpRect.bottom + 1100) return 2;
    // Band 3: scrolled slightly above viewport (backfill after visible + ahead)
    return 3;
  }

  function scheduleBadgeRefresh(){
    if(sniperBadgeRafPending) return;
    sniperBadgeRafPending = true;
    requestAnimationFrame(() => {
      sniperBadgeRafPending = false;
      updateMobileStreamBadge();
    });
  }

  function scheduleLookAheadPrefetch(delayMs = 40){
    if(queuePaused || (typeof navigator !== 'undefined' && navigator.onLine === false)) return;
    if(sniperLookAheadTimer) clearTimeout(sniperLookAheadTimer);
    sniperLookAheadTimer = setTimeout(() => {
      sniperLookAheadTimer = null;
      runLookAheadPrefetch();
    }, delayMs);
  }

  function runLookAheadPrefetch(){
    if(queuePaused || (typeof navigator !== 'undefined' && navigator.onLine === false)) return;
    const grid = document.getElementById('sniper-grid');
    if(!grid) return;
    const vp = document.getElementById('sniper-grid-viewport');
    const vpRect = vp ? vp.getBoundingClientRect() : null;
    const lookAheadLimit = getLookAheadCount();
    if(lookAheadLimit <= 0) return;

    const allCards = Array.from(grid.querySelectorAll('.sniper-card'));
    if(!allCards.length) return;

    // Sort strictly top-to-bottom inside visible / ahead / backfill bands
    const visibleUnloaded = [];
    const aheadUnloaded = [];
    let pendingAheadCount = 0;

    for(let i = 0; i < allCards.length; i++){
      const card = allCards[i];
      const img = card.querySelector('img.sniper-card-img[data-src]');
      if(!img) continue;
      const isLoaded = img.dataset.hydrated === '1' && img.classList.contains('is-loaded');
      const isQueued = img.dataset.sniperQueued === '1';
      if(isLoaded || failedSniperImages.has(img)) continue;

      const band = getCardPriorityBand(card, vpRect);
      if(band === 0){
        if(!isQueued) visibleUnloaded.push({ img, card, band: 0, order: getCardOrder(card) });
      } else if(band === 1 || band === 2){
        if(isQueued){
          pendingAheadCount++;
        } else {
          aheadUnloaded.push({ img, card, band, order: getCardOrder(card) });
        }
      }
    }

    visibleUnloaded.sort((a, b) => a.order - b.order);
    aheadUnloaded.sort((a, b) => (a.band - b.band) || (a.order - b.order));

    // Enqueue all visible cards first (top to bottom)
    for(let i = 0; i < visibleUnloaded.length; i++){
      const item = visibleUnloaded[i];
      SniperImageQueue.enqueue(item.img, true, item.card, { band: 0, order: item.order, skipPump: true });
    }

    // Automatically warm up to lookAheadLimit photos ahead of the scroll position
    const remainingBudget = Math.max(0, lookAheadLimit - pendingAheadCount);
    const toWarm = aheadUnloaded.slice(0, remainingBudget);
    for(let i = 0; i < toWarm.length; i++){
      const item = toWarm[i];
      SniperImageQueue.enqueue(item.img, false, item.card, { band: item.band, order: item.order, skipPump: true });
    }

    SniperImageQueue.reprioritize();
    SniperImageQueue.pump();

    // Gently prefetch the next data chunk ahead ONLY when current loaded photos are nearly ready
    // (Bounded so mobile memory stays lean and doesn't pull the entire catalog at once)
    const remainingTotalUnloaded = visibleUnloaded.length + aheadUnloaded.length;
    if(remainingTotalUnloaded <= (isMobileViewport() ? 4 : 8)){
      maybePrefetchNextStreamChunk();
    }
  }

  function maybePrefetchNextStreamChunk(){
    if(queuePaused || (typeof navigator !== 'undefined' && navigator.onLine === false)) return;
    if(sniperPrefetchNextChunkTimer) return;
    const capNodes = isMobileViewport() ? (isSlowNetwork() ? 32 : 56) : 120;
    const grid = document.getElementById('sniper-grid');
    if(grid && grid.querySelectorAll('.sniper-card').length >= capNodes) return;

    sniperPrefetchNextChunkTimer = setTimeout(() => {
      sniperPrefetchNextChunkTimer = null;
      if(queuePaused) return;
      if(isBatchMode){
        if(!isAppendingBatchChunk && batchStreamCount < batchOrderedItems.length){
          appendNextBatchChunk();
        }
      } else if(streamHasMore && !isAppendingChunk && !streamLastError){
        appendNextCatalogChunk();
      }
    }, isSlowNetwork() ? 450 : 180);
  }

  const SniperImageQueue = {
    pending: [],
    active: 0,
    maxConcurrent(){
      const t = getNetworkTier();
      if(isMobileViewport()){
        if(t === 'offline') return 1;
        if(t === 'slow') return 2;
        if(t === 'medium') return 3;
        return 4;
      }
      if(t === 'slow' || t === 'offline') return 3;
      if(t === 'medium') return 6;
      return 10;
    },
    clearPending(){
      SniperImageQueue.pending.forEach(t => {
        if(t.img) delete t.img.dataset.sniperQueued;
      });
      SniperImageQueue.pending.length = 0;
    },
    reprioritize(){
      if(SniperImageQueue.pending.length <= 1) return;
      const vp = document.getElementById('sniper-grid-viewport');
      const vpRect = vp ? vp.getBoundingClientRect() : null;
      for(let i = 0; i < SniperImageQueue.pending.length; i++){
        const t = SniperImageQueue.pending[i];
        t.band = getCardPriorityBand(t.card, vpRect);
        t.order = getCardOrder(t.card);
      }
      SniperImageQueue.pending.sort((a, b) => (a.band - b.band) || (a.order - b.order));
    },
    enqueue(img, priority = true, cardEl = null, meta = null){
      if(!img || !document.body.contains(img)) return;
      if(img.dataset.hydrated === '1' && img.classList.contains('is-loaded')) return;
      const baseSrc = img.dataset.src;
      if(!baseSrc) return;
      if(img.dataset.sniperQueued === '1') return;
      img.dataset.sniperQueued = '1';

      const card = cardEl || img.closest('.sniper-card');
      const order = meta && Number.isFinite(meta.order) ? meta.order : getCardOrder(card);
      const band = meta && Number.isFinite(meta.band) ? meta.band : (priority ? 0 : 1);
      const task = { img, card, baseSrc, order, band, attempts: Number(img.dataset.sniperAttempts || 0) };
      SniperImageQueue.pending.push(task);
      if(!meta?.skipPump){
        SniperImageQueue.reprioritize();
        SniperImageQueue.pump();
      }
    },
    pump(){
      if(queuePaused) return;
      const cap = SniperImageQueue.maxConcurrent();
      const vp = (isMobileViewport() && SniperImageQueue.pending.length > cap) ? document.getElementById('sniper-grid-viewport') : null;
      const vpRect = vp ? vp.getBoundingClientRect() : null;

      while(SniperImageQueue.active < cap && SniperImageQueue.pending.length > 0){
        const task = SniperImageQueue.pending.shift();
        if(!task || !task.img || !document.body.contains(task.img)){
          continue;
        }
        if(task.img.dataset.hydrated === '1' && task.img.classList.contains('is-loaded')){
          delete task.img.dataset.sniperQueued;
          continue;
        }
        // Only prune queued images if the user jumped WAY past them (>3600px away on mobile)
        if(vpRect && task.card && document.body.contains(task.card)){
          const cRect = task.card.getBoundingClientRect();
          if(cRect.height > 0 && (cRect.bottom < vpRect.top - 3600 || cRect.top > vpRect.bottom + 3600)){
            delete task.img.dataset.sniperQueued;
            task.img.dataset.hydrated = '0';
            delete task.card.dataset.imgObserved;
            if(gridImageObserver){
              task.card.dataset.imgObserved = '1';
              gridImageObserver.observe(task.card);
            }
            continue;
          }
        }
        SniperImageQueue.active++;
        SniperImageQueue.runTask(task);
      }

      // Whenever slots remain free, keep automatically filling ahead top-to-bottom
      if(SniperImageQueue.active < cap && SniperImageQueue.pending.length === 0){
        scheduleLookAheadPrefetch(60);
      }
    },
    runTask(task){
      const { img } = task;
      const baseSrc = img.dataset.src || task.baseSrc;
      const mediaWrap = img.closest('.sniper-card-media-wrap');
      const fallback = img.nextElementSibling;
      let settled = false;
      let stallTimer = null;

      const clearStall = () => {
        if(stallTimer){
          clearTimeout(stallTimer);
          stallTimer = null;
        }
      };

      const finish = () => {
        if(settled) return;
        settled = true;
        clearStall();
        SniperImageQueue.active = Math.max(0, SniperImageQueue.active - 1);
        delete img.dataset.sniperQueued;
        scheduleBadgeRefresh();
        SniperImageQueue.pump();
      };

      const reveal = () => {
        if(!document.body.contains(img) || img.dataset.hydrated !== '1') return;
        img.style.display = 'block';
        img.classList.add('is-loaded');
        if(mediaWrap) mediaWrap.classList.remove('is-loading');
        if(fallback) fallback.style.display = 'none';
        failedSniperImages.delete(img);
        delete img.dataset.sniperAttempts;
      };

      const onLoad = () => {
        if(settled) return;
        clearStall();
        img.removeEventListener('error', onError);
        img.dataset.hydrated = '1';
        if(typeof img.decode === 'function'){
          const decodeCap = isMobileViewport() ? 350 : 500;
          Promise.race([
            img.decode().catch(() => {}),
            new Promise((r) => setTimeout(r, decodeCap))
          ]).then(() => {
            reveal();
            finish();
          });
        } else {
          reveal();
          finish();
        }
      };

      const onError = () => {
        if(settled) return;
        clearStall();
        img.removeEventListener('load', onLoad);
        // If downsized CDN variant failed, swap cleanly back to original URL immediately
        const fbSrc = img.dataset.fallbackSrc;
        if(fbSrc && fbSrc !== baseSrc && document.body.contains(img)){
          img.dataset.src = fbSrc;
          delete img.dataset.fallbackSrc;
          img.dataset.sniperAttempts = '0';
          finish();
          SniperImageQueue.enqueue(img, task.band === 0, task.card, { band: task.band, order: task.order });
          return;
        }
        const attempts = Number(img.dataset.sniperAttempts || 0);
        if(attempts < 3 && document.body.contains(img)){
          const nextAttempt = attempts + 1;
          img.dataset.sniperAttempts = String(nextAttempt);
          failedSniperImages.add(img);
          finish();
          const delay = Math.min(4500, 700 * Math.pow(2, attempts)) + Math.round(Math.random() * 250);
          setTimeout(() => {
            if(!document.body.contains(img)) return;
            if(navigator.onLine === false) return; // 'online' handler recovers automatically
            failedSniperImages.delete(img);
            SniperImageQueue.enqueue(img, task.band === 0, task.card, { band: Math.min(task.band, 1), order: task.order });
          }, delay);
          return;
        }

        // All automatic retries exhausted — show clean Retry action without breaking layout
        failedSniperImages.add(img);
        if(mediaWrap) mediaWrap.classList.remove('is-loading');
        img.style.display = 'none';
        if(fallback) fallback.style.display = 'flex';
        finish();
      };

      // Guard against hung TCP sockets on weak mobile data blocking one of the 2-3 active slots
      stallTimer = setTimeout(() => {
        if(settled) return;
        if(img.complete && img.naturalWidth > 0){
          onLoad();
          return;
        }
        img.removeEventListener('load', onLoad);
        img.removeEventListener('error', onError);
        try { img.removeAttribute('src'); } catch(_){}
        img.dataset.hydrated = '0';
        onError();
      }, getImageStallTimeoutMs());

      // Prioritize visible images over deeper look-ahead prefetching
      try {
        img.fetchPriority = task.band === 0 ? 'high' : (task.band === 1 ? 'auto' : 'low');
      } catch(_){}

      img.addEventListener('load', onLoad, { once: true });
      img.addEventListener('error', onError, { once: true });
      img.dataset.hydrated = '1';
      img.style.display = 'block';
      if(fallback) fallback.style.display = 'none';

      const attemptNum = Number(img.dataset.sniperAttempts || 0);
      img.src = attemptNum > 0 ? appendRetryParam(baseSrc, attemptNum) : baseSrc;
      if(img.complete && img.naturalWidth > 0){
        onLoad();
      }
    }
  };

  function resetGridImageObserver(includeChunk = false){
    if(gridImageObserver){
      gridImageObserver.disconnect();
      gridImageObserver = null;
    }
    if(gridRecycleObserver){
      gridRecycleObserver.disconnect();
      gridRecycleObserver = null;
    }
    if(includeChunk && gridChunkObserver){
      gridChunkObserver.disconnect();
      gridChunkObserver = null;
    }
  }

  function releaseGridImages(){
    resetGridImageObserver(true);
    if(sniperLookAheadTimer){ clearTimeout(sniperLookAheadTimer); sniperLookAheadTimer = null; }
    if(sniperPrefetchNextChunkTimer){ clearTimeout(sniperPrefetchNextChunkTimer); sniperPrefetchNextChunkTimer = null; }
    clearActiveHoverCard();
    SniperImageQueue.clearPending();
    failedSniperImages.clear();
    activeMobileCardNodes = 0;
    sniperCardOrderSeq = 0;
    const grid = document.getElementById('sniper-grid');
    if(!grid) return;
    grid.querySelectorAll('img.sniper-card-img').forEach(img => {
      img.classList.remove('is-loaded');
      img.removeAttribute('src');
      img.dataset.hydrated = '0';
    });
  }

  function hydrateLazyImage(img, priority = true, card = null){
    SniperImageQueue.enqueue(img, priority, card);
  }

  function ensureRecycleObserver(grid, viewport){
    if(gridRecycleObserver || !isMobileViewport() || !('IntersectionObserver' in window)) return;
    gridRecycleObserver = new IntersectionObserver((entries) => {
      if(!isMobileViewport() || !grid || activeMobileCardNodes <= 96) return;
      entries.forEach(entry => {
        if(entry.isIntersecting) return;
        const card = entry.target;
        const img = card.querySelector('img.sniper-card-img[data-src]');
        if(!img || img.dataset.hydrated !== '1' || img.dataset.sniperQueued === '1' || failedSniperImages.has(img)) return;

        gridRecycleObserver.unobserve(card);
        img.classList.remove('is-loaded');
        img.removeAttribute('src');
        img.dataset.hydrated = '0';
        const wrap = card.querySelector('.sniper-card-media-wrap');
        if(wrap) wrap.classList.add('is-loading');

        if(gridImageObserver){
          card.dataset.imgObserved = '1';
          gridImageObserver.observe(card);
        } else {
          delete card.dataset.imgObserved;
        }
      });
    }, {
      root: viewport || null,
      rootMargin: '4200px 0px',
      threshold: 0
    });
  }

  function collapseMobileChunk(chunk){
    if(!chunk || chunk.dataset.full !== '1' || chunk.dataset.collapsed === '1') return;
    if(activeMobileCardNodes <= 120) return;
    if(!Array.isArray(chunk.__specs) || chunk.__specs.length === 0) return;
    if(chunk.querySelector('.sniper-card.is-deleting')) return;

    const h = chunk.offsetHeight;
    if(h > 0) chunk.style.minHeight = h + 'px';

    const childCards = chunk.querySelectorAll('.sniper-card');
    if(activeHoverCard && chunk.contains(activeHoverCard)) clearActiveHoverCard();
    childCards.forEach(c => {
      if(gridImageObserver) gridImageObserver.unobserve(c);
      if(gridRecycleObserver) gridRecycleObserver.unobserve(c);
      const img = c.querySelector('img.sniper-card-img');
      if(img){
        img.classList.remove('is-loaded');
        img.removeAttribute('src');
        img.dataset.hydrated = '0';
        delete img.dataset.sniperQueued;
        failedSniperImages.delete(img);
      }
    });
    activeMobileCardNodes = Math.max(0, activeMobileCardNodes - childCards.length);
    chunk.dataset.collapsed = '1';
    chunk.innerHTML = '';
  }

  function sweepOffscreenChunks(grid){
    if(!isMobileViewport() || !grid || activeMobileCardNodes <= 120) return;
    const chunks = grid.querySelectorAll('.sniper-chunk[data-full="1"][data-out-of-view="1"]:not([data-collapsed="1"])');
    for(let i = 0; i < chunks.length; i++){
      if(activeMobileCardNodes <= 120) break;
      collapseMobileChunk(chunks[i]);
    }
  }

  function ensureChunkObserver(grid, viewport){
    if(gridChunkObserver || !isMobileViewport() || !('IntersectionObserver' in window)) return;
    gridChunkObserver = new IntersectionObserver((entries) => {
      if(!isMobileViewport() || !grid) return;
      entries.forEach(entry => {
        const chunk = entry.target;
        if(!entry.isIntersecting){
          chunk.dataset.outOfView = '1';
          collapseMobileChunk(chunk);
        } else {
          delete chunk.dataset.outOfView;
          if(chunk.dataset.collapsed === '1' && Array.isArray(chunk.__specs)){
            delete chunk.dataset.collapsed;
            const restoredCards = [];
            const frag = document.createDocumentFragment();
            chunk.__specs.forEach(spec => {
              const card = buildPhotoCard(spec);
              restoredCards.push(card);
              frag.appendChild(card);
            });
            chunk.appendChild(frag);
            chunk.style.minHeight = '';
            activeMobileCardNodes += restoredCards.length;
            bindLazyGridImages(grid, { append: true, cards: restoredCards });
          }
        }
      });
      sweepOffscreenChunks(grid);
    }, {
      root: viewport || null,
      rootMargin: '4600px 0px',
      threshold: 0
    });
  }

  function bindLazyGridImages(container, opts = {}){
    if(!opts.append){
      resetGridImageObserver(false);
    }
    if(!container) return;
    const cards = Array.isArray(opts.cards)
      ? opts.cards.filter(c => c && !c.dataset.imgObserved && c.querySelector('img[data-src]'))
      : Array.from(container.querySelectorAll('.sniper-card:not([data-img-observed="1"])')).filter(c => c.querySelector('img[data-src]'));
    if(!cards.length) return;

    const viewport = document.getElementById('sniper-grid-viewport');
    if(!('IntersectionObserver' in window)){
      cards.forEach(card => {
        card.dataset.imgObserved = '1';
        const img = card.querySelector('img[data-src]');
        if(img) hydrateLazyImage(img, false, card);
      });
      return;
    }

    ensureRecycleObserver(container, viewport);

    if(!gridImageObserver){
      const marginPx = isSlowNetwork()
        ? (isMobileViewport() ? '900px 0px' : '850px 0px')
        : (isMobileViewport() ? '1400px 0px' : '1200px 0px');
      gridImageObserver = new IntersectionObserver((entries) => {
        const vpRect = viewport ? viewport.getBoundingClientRect() : null;
        let enqueuedAny = false;
        entries.forEach(entry => {
          if(entry.isIntersecting){
            const card = entry.target;
            gridImageObserver.unobserve(card);
            const img = card.querySelector('img.sniper-card-img[data-src]');
            if(img){
              const band = getCardPriorityBand(card, vpRect);
              SniperImageQueue.enqueue(img, band === 0, card, { band, order: getCardOrder(card), skipPump: true });
              enqueuedAny = true;
              if(gridRecycleObserver && isMobileViewport()){
                gridRecycleObserver.observe(card);
              }
            }
          }
        });
        if(enqueuedAny){
          SniperImageQueue.reprioritize();
          SniperImageQueue.pump();
        }
      }, {
        root: viewport || null,
        rootMargin: marginPx,
        threshold: 0.01
      });
    }

    cards.forEach(card => {
      card.dataset.imgObserved = '1';
      gridImageObserver.observe(card);
    });

    // Immediately kick off top-to-bottom loading & ahead-of-scroll prefetching without waiting for scroll
    scheduleLookAheadPrefetch(20);
  }

  // ─── Filter Options & Metrics ─────────────────────────────────────────────
  async function loadFilterOptions(){
    try {
      const { data, error } = await rpcWithRetry(() => CP.sb().rpc('get_watermark_sniper_filter_options', {
        p_status: catalogStatus
      }));
      if(error) throw error;
      if(!data) return;

      filterOptions = data;
      const totalEl = document.getElementById('stat-total-catalog');
      if(totalEl){
        totalEl.textContent = `${Number(data.total_properties || 0).toLocaleString()} listings`;
      }

      const stateSelect = document.getElementById('sniper-state-select');
      if(stateSelect && Array.isArray(data.states)){
        const cur = stateSelect.value || '';
        stateSelect.innerHTML = `<option value="">All States (${data.states.length})</option>`;
        data.states.forEach(st => {
          if(!st) return;
          const opt = document.createElement('option');
          opt.value = st;
          opt.textContent = st;
          if(st === cur) opt.selected = true;
          stateSelect.appendChild(opt);
        });
      }

      populateCitiesDropdown();

      const typeSelect = document.getElementById('sniper-type-select');
      if(typeSelect && Array.isArray(data.property_types)){
        const cur = typeSelect.value || '';
        typeSelect.innerHTML = '<option value="">All Property Types</option>';
        data.property_types.forEach(pt => {
          if(!pt) return;
          const opt = document.createElement('option');
          opt.value = pt;
          opt.textContent = pt;
          if(pt === cur) opt.selected = true;
          typeSelect.appendChild(opt);
        });
      }

      const compSelect = document.getElementById('sniper-compliance-select');
      if(compSelect){
        const optZero = compSelect.querySelector('option[value="zero_photos"]');
        if(optZero) optZero.textContent = `0 Photos (${Number(data.zero_photos_count || 0).toLocaleString()})`;
        const optUnder6 = compSelect.querySelector('option[value="under_6_photos"]');
        if(optUnder6) optUnder6.textContent = `< 6 Photos (${Number(data.under_6_photos_count || 0).toLocaleString()})`;
        const optFlagged = compSelect.querySelector('option[value="flagged_only"]');
        if(optFlagged) optFlagged.textContent = `Flagged (${Number(data.flagged_photos_count || 0).toLocaleString()})`;
      }
    } catch(err){
      console.warn('[watermark-sniper] Filter options load failed:', err);
    }
  }

  function populateCitiesDropdown(){
    const citySelect = document.getElementById('sniper-city-select');
    if(!citySelect || !filterOptions) return;
    const cur = citySelect.value || '';
    let cities = [];
    if(filterState && filterOptions.cities_by_state && filterOptions.cities_by_state[filterState]){
      cities = filterOptions.cities_by_state[filterState];
    } else if(Array.isArray(filterOptions.all_cities)){
      cities = filterOptions.all_cities;
    }
    citySelect.innerHTML = `<option value="">All Cities (${cities.length})</option>`;
    cities.forEach(c => {
      if(!c) return;
      const opt = document.createElement('option');
      opt.value = c;
      opt.textContent = c;
      if(c === cur) opt.selected = true;
      citySelect.appendChild(opt);
    });
  }

  // ─── Catalog Mode Loader (Desktop Continuous Stream + Mobile Paged) ───────
  function buildCatalogSWRKey(){
    return `cat:${catalogStatus}:s=${filterState}:c=${filterCity}:t=${filterType}:co=${filterCompliance}:d=${filterDate}:q=${searchQuery ? searchQuery.trim() : ''}`;
  }

  function hydrateCatalogPhotos(rows, phRows){
    const propMap = new Map(rows.map(r => [r.id, r]));
    const allPhotos = [];
    if(Array.isArray(phRows)){
      const grouped = new Map();
      phRows.forEach(ph => {
        if(!grouped.has(ph.property_id)) grouped.set(ph.property_id, []);
        const prop = propMap.get(ph.property_id) || {};
        grouped.get(ph.property_id).push({
          ...ph,
          address: prop.address || '',
          city: prop.city || '',
          state: prop.state || '',
          zip: prop.zip || '',
          monthly_rent: prop.monthly_rent || null,
          status: prop.status || catalogStatus,
          property: prop,
          urlSignature: extractUrlSignature(ph.url)
        });
      });
      rows.forEach(r => {
        const list = grouped.get(r.id) || [];
        r.photos = list;
        if(list.length > 0 && !r.photo_url){
          r.photo_url = list[0].url;
          r.photo_id = list[0].id;
          r.photo_file_id = list[0].file_id;
        }
        allPhotos.push(...list);
      });
    } else {
      rows.forEach(r => {
        const u = r.photo_url || r.cover_url;
        if(u){
          const ph = {
            id: r.photo_id || r.id,
            property_id: r.id,
            url: u,
            file_id: r.photo_file_id || null,
            display_order: 1,
            is_hero: true,
            watermark_status: r.has_flagged_photo ? 'flagged' : 'clean',
            address: r.address || '',
            city: r.city || '',
            state: r.state || '',
            zip: r.zip || '',
            monthly_rent: r.monthly_rent || null,
            status: r.status || catalogStatus,
            property: r,
            urlSignature: extractUrlSignature(u)
          };
          r.photos = [ph];
          allPhotos.push(ph);
        } else {
          r.photos = [];
        }
      });
    }
    return allPhotos;
  }

  function updateMobileStreamBadge(){
    const lbl = document.getElementById('sniper-mq-page-lbl');
    if(!lbl) return;
    const grid = document.getElementById('sniper-grid');
    let domTotal = 0;
    let domLoaded = 0;
    if(grid){
      const imgs = grid.querySelectorAll('img.sniper-card-img[data-src]');
      domTotal = imgs.length;
      for(let i = 0; i < imgs.length; i++){
        if(imgs[i].dataset.hydrated === '1' && imgs[i].classList.contains('is-loaded')) domLoaded++;
      }
    }
    const offline = typeof navigator !== 'undefined' && navigator.onLine === false;
    if(isBatchMode){
      const total = batchOrderedItems.length;
      if(total === 0){
        lbl.textContent = '0 items';
      } else if(offline){
        lbl.textContent = `Offline · ${domLoaded}/${domTotal} ready`;
      } else if(domTotal > 0 && domLoaded < domTotal){
        lbl.textContent = `${domLoaded}/${domTotal} ready`;
      } else if(batchStreamCount < total){
        lbl.textContent = `${batchStreamCount.toLocaleString()}/${total.toLocaleString()} · Ahead`;
      } else {
        lbl.textContent = `${total.toLocaleString()} ready`;
      }
      return;
    }
    if(currentCatalog.length === 0){
      lbl.textContent = totalProperties > 0 ? 'Loading…' : '0 photos';
    } else if(offline){
      lbl.textContent = `Offline · ${domLoaded}/${domTotal} ready`;
    } else if(domTotal > 0 && domLoaded < domTotal){
      lbl.textContent = `${domLoaded}/${domTotal} ready · ${currentCatalog.length}/${totalProperties}`;
    } else if(streamHasMore){
      lbl.textContent = `${domLoaded} ready · ${currentCatalog.length}/${totalProperties}`;
    } else {
      lbl.textContent = `${domLoaded} ready · All`;
    }
  }

  function syncStreamFooter(){
    updateMobileStreamBadge();
    const footer = document.getElementById('sniper-stream-footer');
    const status = document.getElementById('sniper-stream-status');
    const btn = document.getElementById('sniper-stream-load-btn');
    if(!footer || !status || !btn) return;

    if(isBatchMode){
      const total = batchOrderedItems.length;
      if(total === 0){
        footer.style.display = 'none';
        return;
      }
      footer.style.display = 'flex';
      if(batchStreamCount < total){
        status.textContent = `Showing ${batchStreamCount.toLocaleString()} of ${total.toLocaleString()} · Scroll for more`;
        btn.textContent = 'Load More';
        btn.style.display = 'inline-flex';
      } else {
        status.textContent = `All ${total.toLocaleString()} items loaded`;
        btn.style.display = 'none';
      }
      return;
    }

    if(currentCatalog.length === 0){
      footer.style.display = 'none';
      return;
    }

    footer.style.display = 'flex';
    if(streamLastError){
      status.textContent = 'Weak connection paused stream · ';
      btn.textContent = 'Retry';
      btn.style.display = 'inline-flex';
    } else if(isAppendingChunk){
      status.textContent = 'Loading more photos…';
      btn.style.display = 'none';
    } else if(streamHasMore){
      status.textContent = `Loaded ${currentImages.length.toLocaleString()} photos · ${currentCatalog.length.toLocaleString()} of ${totalProperties.toLocaleString()} listings`;
      btn.textContent = 'Load More';
      btn.style.display = 'inline-flex';
    } else {
      status.textContent = `All ${currentCatalog.length.toLocaleString()} listings (${currentImages.length.toLocaleString()} photos) loaded`;
      btn.style.display = 'none';
    }
  }

  async function fetchCatalogSlice(limit, offset){
    const rpcParams = {
      p_limit: limit,
      p_offset: offset,
      p_state: filterState || null,
      p_city: filterCity || null,
      p_property_type: filterType || null,
      p_photo_status: filterCompliance !== 'all' ? filterCompliance : null,
      p_date_filter: filterDate !== 'all' ? filterDate : null,
      p_date_from: null,
      p_date_to: null,
      p_search: searchQuery ? searchQuery.trim() : null,
      p_status: catalogStatus
    };
    const { data, error } = await rpcWithRetry(() => CP.sb().rpc('get_watermark_sniper_catalog', rpcParams));
    if(error) throw error;
    const rows = Array.isArray(data) ? data : [];
    const propIds = rows.map(r => r.id).filter(Boolean);
    let phRows = null;
    if(propIds.length > 0){
      const phRes = await rpcWithRetry(() => CP.sb()
        .from('property_photos')
        .select('id, property_id, url, file_id, display_order, is_hero, watermark_status')
        .in('property_id', propIds)
        .order('display_order', { ascending: true })
        .order('created_at', { ascending: true })
        .limit(2500));
      if(!phRes.error && Array.isArray(phRes.data)) phRows = phRes.data;
    }
    const allPhotos = hydrateCatalogPhotos(rows, phRows);
    return { rows, allPhotos };
  }

  async function appendNextCatalogChunk(){
    if(isBatchMode || !streamHasMore || isAppendingChunk) return;
    isAppendingChunk = true;
    streamLastError = false;
    const seqAtStart = catalogLoadSeq;
    syncStreamFooter();
    setPagingState(true);

    const chunkLimit = getCatalogChunkSize();
    try {
      const { rows } = await fetchCatalogSlice(chunkLimit, streamOffset);
      if(seqAtStart !== catalogLoadSeq || isBatchMode) return;

      streamOffset += rows.length;
      if(rows.length > 0 && rows[0].total_count != null){
        totalProperties = Number(rows[0].total_count || totalProperties);
      }

      const freshRows = [];
      const freshPhotos = [];
      rows.forEach(r => {
        if(!r || !r.id || seenCatalogPropIds.has(r.id)) return;
        seenCatalogPropIds.add(r.id);
        const keptPhotos = [];
        (Array.isArray(r.photos) ? r.photos : []).forEach(ph => {
          if(ph && ph.id && !seenCatalogPhotoIds.has(ph.id)){
            seenCatalogPhotoIds.add(ph.id);
            keptPhotos.push(ph);
            freshPhotos.push(ph);
          }
        });
        r.photos = keptPhotos;
        freshRows.push(r);
      });

      streamHasMore = rows.length >= chunkLimit && streamOffset < totalProperties;

      if(freshRows.length > 0){
        currentCatalog.push(...freshRows);
        currentImages.push(...freshPhotos);
        await renderCatalogGrid({
          append: true,
          props: freshRows,
          isCancelled: () => seqAtStart !== catalogLoadSeq || isBatchMode
        });
        if(seqAtStart !== catalogLoadSeq || isBatchMode) return;
      }

      updateLiveMetrics();
      updateStagePageButtonState();
      recalculateSimilarities();
      syncMobileHeaderState();

      // If Deep Edge Zoom is open, refresh counter & Next button availability
      if(zoomOpen && zoomActivePhoto){
        const stream = getActivePhotoStream();
        const curIdx = stream.findIndex(p => p.id === zoomActivePhoto.id);
        const counterEl = document.getElementById('zoom-counter');
        if(counterEl && curIdx >= 0){
          counterEl.textContent = `${curIdx + 1} / ${stream.length}${streamHasMore ? '+' : ''}`;
        }
        const atEnd = curIdx === -1 || curIdx >= stream.length - 1;
        ['zoom-btn-next', 'zoom-mob-next'].forEach(id => {
          const b = document.getElementById(id);
          if(b) b.disabled = atEnd;
        });
      }
    } catch(err){
      if(seqAtStart !== catalogLoadSeq) return;
      streamLastError = true;
      console.warn('[watermark-sniper] Stream append error:', err);
      toastSafe('Weak connection paused loading — tap Retry below grid', 'warning', 3200);
    } finally {
      if(seqAtStart === catalogLoadSeq){
        isAppendingChunk = false;
        setPagingState(false);
        syncStreamFooter();
      }
    }
  }

  function ensureStreamFillViewport(){
    if(isBatchMode || !streamHasMore || isAppendingChunk) return;
    const vp = document.getElementById('sniper-grid-viewport');
    const sentinel = document.getElementById('sniper-stream-sentinel');
    if(!vp || !sentinel) return;
    const vpRect = vp.getBoundingClientRect();
    const sRect = sentinel.getBoundingClientRect();
    const threshold = isMobileViewport() ? 950 : 1100;
    if(sRect.top - vpRect.bottom < threshold){
      appendNextCatalogChunk();
    }
  }

  async function loadPage(pageIndex, opts = {}){
    const seq = ++catalogLoadSeq;
    currentPage = 1;
    isAppendingChunk = false;
    streamLastError = false;

    if(!opts.preserveScroll){
      const vp = document.getElementById('sniper-grid-viewport');
      if(vp) vp.scrollTo({ top: 0, behavior: 'auto' });
    }

    const effectiveLimit = getCatalogChunkSize();
    const swrKey = buildCatalogSWRKey();
    let renderedCache = false;

    // Instant Paint from SWR Cache so weak/slow connections open immediately
    if(swrKey && !opts.forceRefresh && currentCatalog.length === 0){
      const cached = sniperSWR.get(swrKey, 12 * 3600 * 1000);
      if(cached && Array.isArray(cached.rows) && cached.rows.length > 0){
        renderedCache = true;
        seenCatalogPropIds.clear();
        seenCatalogPhotoIds.clear();
        cached.rows.forEach(r => { if(r?.id) seenCatalogPropIds.add(r.id); });
        const cachedPhotos = hydrateCatalogPhotos(cached.rows, null);
        cachedPhotos.forEach(ph => { if(ph?.id) seenCatalogPhotoIds.add(ph.id); });
        currentCatalog = cached.rows;
        currentImages = cachedPhotos;
        totalProperties = Number(cached.totalProperties || cached.rows.length);
        totalPages = Math.max(1, Math.ceil(totalProperties / pageSize));
        streamOffset = cached.rows.length;
        streamHasMore = streamOffset < totalProperties;
        updateLiveMetrics();
        renderCatalogGrid({ isCancelled: () => seq !== catalogLoadSeq || isBatchMode });
        updateCatalogPaginationControls();
        updateStagePageButtonState();
        syncStreamFooter();
      }
    }

    const showInitial = !opts.silent && !renderedCache && currentCatalog.length === 0;
    if(showInitial){
      setLoading(true, `Loading ${catalogStatus === 'private_placement' ? 'private placement' : 'public'} photos…`);
    } else if(!opts.silent){
      setPagingState(true);
    }

    try {
      const { rows, allPhotos } = await fetchCatalogSlice(effectiveLimit, 0);
      if(seq !== catalogLoadSeq || isBatchMode) return;

      seenCatalogPropIds.clear();
      seenCatalogPhotoIds.clear();
      rows.forEach(r => { if(r?.id) seenCatalogPropIds.add(r.id); });
      allPhotos.forEach(ph => { if(ph?.id) seenCatalogPhotoIds.add(ph.id); });

      currentCatalog = rows;
      currentImages = allPhotos;
      totalProperties = rows.length > 0 ? Number(rows[0].total_count || 0) : 0;
      totalPages = Math.max(1, Math.ceil(totalProperties / pageSize));
      streamOffset = rows.length;
      streamHasMore = rows.length >= effectiveLimit && streamOffset < totalProperties;

      if(swrKey){
        // Save compact snapshot (strip cyclic photo.property backref for JSON safety)
        const slimRows = rows.map(r => ({
          ...r,
          photos: Array.isArray(r.photos) ? r.photos.map(ph => {
            const { property: _drop, ...rest } = ph;
            return rest;
          }) : []
        }));
        sniperSWR.set(swrKey, { rows: slimRows, totalProperties });
      }

      updateLiveMetrics();
      updateCatalogPaginationControls();
      updateStagePageButtonState();
      recalculateSimilarities();
      syncMobileHeaderState();
      syncStreamFooter();
      await renderCatalogGrid({ isCancelled: () => seq !== catalogLoadSeq || isBatchMode });
      if(seq !== catalogLoadSeq || isBatchMode) return;
      setTimeout(ensureStreamFillViewport, 120);

    } catch(err){
      if(seq !== catalogLoadSeq) return;
      console.error('[watermark-sniper] Catalog load error:', err);
      if(renderedCache){
        streamLastError = true;
        syncStreamFooter();
        toastSafe('Weak connection — showing cached photos', 'warning', 3500);
      } else {
        toastSafe('Failed to load listings: ' + (err.message || 'Network error'), 'error', 4000);
        renderGridEmpty('Unable to load listings. Check your connection and retry.');
      }
    } finally {
      if(seq === catalogLoadSeq){
        setLoading(false);
        setPagingState(false);
      }
    }
  }

  // ─── Metrics & Headers ────────────────────────────────────────────────────
  function updateLiveMetrics(){
    const totalEl = document.getElementById('stat-total-catalog');
    const photosEl = document.getElementById('stat-photos-catalog');
    const sepEl = document.getElementById('stat-photos-sep');

    if(isBatchMode){
      if(totalEl) totalEl.textContent = `${batchProperties.length.toLocaleString()} listings`;
      if(photosEl) photosEl.textContent = `${batchPhotos.length.toLocaleString()} photos`;
      if(sepEl) sepEl.style.display = '';
    } else {
      const photoCount = currentImages.length;
      if(totalEl) totalEl.textContent = `${totalProperties.toLocaleString()} listings`;
      if(photosEl){
        photosEl.textContent = `${photoCount.toLocaleString()} photos loaded`;
      }
      if(sepEl) sepEl.style.display = '';
    }
    updateMobileStreamBadge();
  }

  function findPhotoById(photoId, propId){
    if(!photoId) return null;
    if(isBatchMode){
      return batchPhotos.find(p => p.id === photoId) || null;
    }
    if(propId){
      const prop = currentCatalog.find(p => p.id === propId);
      const match = prop?.photos?.find(p => p.id === photoId);
      if(match) return match;
    }
    return currentImages.find(p => p.id === photoId) || null;
  }

  // ─── Pure Image-Only Card Builder (Zero Per-Card Event Closures) ──────────
  function buildPhotoCard({ photo, prop, isZeroPhoto = false, listingPhotoCount = 1 }){
    const propId = prop?.id || photo?.property_id;
    const isStaged = queuedProperties.has(propId);
    const hasPhoto = Boolean(photo && photo.url && !isZeroPhoto);

    const card = document.createElement('div');
    card.className = 'sniper-card' + (isStaged ? ' staged' : '') + (isZeroPhoto ? ' zero-photos' : '');
    if(photo?.id && !String(photo.id).startsWith('zero-')){
      card.id = `sniper-photo-card-${photo.id}`;
      card.dataset.photoId = photo.id;
    }
    card.dataset.propId = propId;
    card.dataset.hasPhoto = hasPhoto ? '1' : '0';
    card.dataset.photoCount = String(listingPhotoCount || 0);
    card.dataset.sniperOrder = String(sniperCardOrderSeq++);

    // 1. Clean Image Frame (ZERO address, ZERO price, ZERO overlaid text or buttons)
    let mediaHtml = '';
    if(!hasPhoto){
      mediaHtml = `
        <div class="sniper-card-media-wrap">
          <div class="sniper-zero-photos-body">
            <svg class="sniper-zero-icon" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8">
              <path d="M23 19a2 2 0 0 1-2 2H3a2 2 0 0 1-2-2V8a2 2 0 0 1 2-2h4l2-3h6l2 3h4a2 2 0 0 1 2 2z"/>
              <line x1="1" y1="1" x2="23" y2="23"/>
            </svg>
            <div class="sniper-zero-title">0 Photos</div>
          </div>
        </div>
      `;
    } else {
      const thumbSize = currentGridDensity === 'large' ? 'large' : (currentGridDensity === 'compact' ? 'compact' : 'medium');
      const thumbUrl = getThumbUrl(photo.url, thumbSize);
      const lqipUrl = getLqipUrl(photo.url);
      const lqipBg = lqipUrl ? ` style="background-image:url('${escSafe(lqipUrl)}')"` : '';
      const fallbackAttr = thumbUrl !== photo.url ? ` data-fallback-src="${escSafe(photo.url)}"` : '';
      mediaHtml = `
        <div class="sniper-card-media-wrap is-loading" title="Tap to deep-zoom &amp; inspect edges">
          <div class="sniper-card-media"${lqipBg}>
            <img class="sniper-card-img" data-src="${escSafe(thumbUrl)}"${fallbackAttr} data-cp-manual-retry="1" alt="" referrerpolicy="no-referrer" decoding="async">
            <div class="sniper-error-fallback" style="display:none">
              <svg class="sniper-error-icon" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8"><rect x="3" y="3" width="18" height="18" rx="2"/><circle cx="8.5" cy="8.5" r="1.5"/><path d="M21 15l-5-5L5 21"/></svg>
              <div class="sniper-error-txt">Photo Unavailable</div>
              <button type="button" class="sniper-error-retry-btn">Retry</button>
            </div>
          </div>
        </div>
      `;
    }

    // 2. Zero-Space Floating Hover Dock (Hidden unless hovered / focused / long-pressed)
    const showPhotosPill = viewMode === 'houses' && listingPhotoCount > 0;

    card.innerHTML = mediaHtml + `
      <button type="button" class="sniper-card-stage-btn" title="Stage listing for bulk delete" aria-label="Stage listing">
        <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="3" width="13" height="13"><polyline points="20 6 9 17 4 12"/></svg>
      </button>
      ${showPhotosPill ? `<button type="button" class="sniper-act-btn listing-photos" title="View all ${listingPhotoCount} photos">${listingPhotoCount}p</button>` : ''}
      ${hasPhoto ? `<button type="button" class="sniper-act-btn photo-del" title="Delete only this photo immediately">DP</button>` : ''}
      <button type="button" class="sniper-act-btn listing-del" title="Delete entire listing immediately">DL</button>
    `;

    return card;
  }

  // ─── Smooth Micro-Batch DOM Appender + Mobile Chunk Virtualization ────────
  const CHUNK_BUCKET_SIZE = 24; // Divisible by 1, 2, and 3 grid columns for zero row gaps

  function appendMobileChunkSpecs(grid, specs, isAppend){
    const viewport = document.getElementById('sniper-grid-viewport');
    ensureChunkObserver(grid, viewport);

    let chunk = (!isAppend) ? null : grid.lastElementChild;
    if(!chunk || !chunk.classList?.contains('sniper-chunk') || chunk.dataset.collapsed === '1' || (chunk.__specs && chunk.__specs.length >= CHUNK_BUCKET_SIZE)){
      chunk = null;
    }

    const insertedCards = [];
    let frag = document.createDocumentFragment();
    let targetChunk = chunk;

    const flushChunk = () => {
      if(!targetChunk) return;
      if(frag.childNodes.length > 0){
        const isNew = !targetChunk.parentNode;
        targetChunk.appendChild(frag);
        frag = document.createDocumentFragment();
        if(isNew){
          grid.appendChild(targetChunk);
          if(gridChunkObserver) gridChunkObserver.observe(targetChunk);
        }
      }
      if(targetChunk.__specs.length >= CHUNK_BUCKET_SIZE){
        targetChunk.dataset.full = '1';
      }
    };

    specs.forEach(spec => {
      if(!targetChunk || targetChunk.__specs.length >= CHUNK_BUCKET_SIZE){
        flushChunk();
        targetChunk = document.createElement('div');
        targetChunk.className = 'sniper-chunk';
        targetChunk.__specs = [];
      }
      const card = buildPhotoCard(spec);
      targetChunk.__specs.push(spec);
      frag.appendChild(card);
      insertedCards.push(card);
    });

    flushChunk();
    activeMobileCardNodes += insertedCards.length;
    bindLazyGridImages(grid, { append: isAppend, cards: insertedCards });
    sweepOffscreenChunks(grid);
  }

  function renderSpecsSmoothly(grid, specs, opts = {}){
    const isAppend = Boolean(opts.append);
    const isCancelled = typeof opts.isCancelled === 'function' ? opts.isCancelled : () => false;

    if(!grid || !specs || specs.length === 0){
      return Promise.resolve();
    }

    if(!isMobileViewport()){
      const frag = document.createDocumentFragment();
      const cards = [];
      specs.forEach(spec => {
        const card = buildPhotoCard(spec);
        cards.push(card);
        frag.appendChild(card);
      });
      grid.appendChild(frag);
      bindLazyGridImages(grid, { append: isAppend, cards });
      return Promise.resolve();
    }

    if(specs.length <= 20){
      appendMobileChunkSpecs(grid, specs, isAppend);
      return Promise.resolve();
    }

    const firstBatch = 16;
    const frameBatch = 12;
    let idx = 0;

    return new Promise((resolve) => {
      function commitSlice(count, appendFlag){
        if(isCancelled()) return false;
        const slice = specs.slice(idx, idx + count);
        idx += slice.length;
        if(slice.length > 0){
          appendMobileChunkSpecs(grid, slice, appendFlag);
        }
        return idx < specs.length;
      }

      const hasMore = commitSlice(firstBatch, isAppend);
      if(!hasMore){
        resolve();
        return;
      }

      function step(){
        if(isCancelled()){
          resolve();
          return;
        }
        if(commitSlice(frameBatch, true)){
          requestAnimationFrame(step);
        } else {
          resolve();
        }
      }
      requestAnimationFrame(step);
    });
  }

  // ─── Render Catalog Grid (Supports Initial Render & Continuous Append) ─────
  function renderCatalogGrid(opts = {}){
    const grid = document.getElementById('sniper-grid');
    if(!grid) return Promise.resolve();
    const isAppend = Boolean(opts.append);
    const sourceProps = isAppend ? (opts.props || []) : currentCatalog;

    if(!isAppend){
      releaseGridImages();
      grid.innerHTML = '';
      if(sourceProps.length === 0){
        renderGridEmpty('No listings match your current filters.');
        syncStreamFooter();
        return Promise.resolve();
      }
    } else if(sourceProps.length === 0){
      return Promise.resolve();
    }

    const specs = [];

    if(viewMode === 'houses'){
      sourceProps.forEach(prop => {
        const photos = Array.isArray(prop.photos) ? prop.photos : [];
        const cover = photos[0] || (prop.photo_url ? {
          id: prop.photo_id || prop.id,
          property_id: prop.id,
          url: prop.photo_url || prop.cover_url,
          file_id: prop.photo_file_id || null,
          display_order: 1,
          is_hero: true,
          property: prop
        } : null);
        const cnt = photos.length || Number(prop.photo_count || 0);
        specs.push({
          photo: cover,
          prop,
          isZeroPhoto: !cover || cnt === 0,
          listingPhotoCount: cnt
        });
      });
    } else {
      sourceProps.forEach(prop => {
        const photos = Array.isArray(prop.photos) ? prop.photos : [];
        if(photos.length === 0){
          specs.push({
            photo: null,
            prop,
            isZeroPhoto: true,
            listingPhotoCount: 0
          });
        } else {
          photos.forEach(photo => {
            specs.push({
              photo,
              prop,
              isZeroPhoto: false,
              listingPhotoCount: photos.length
            });
          });
        }
      });
    }

    return renderSpecsSmoothly(grid, specs, {
      append: isAppend,
      isCancelled: opts.isCancelled
    });
  }

  function renderGridEmpty(msg){
    const grid = document.getElementById('sniper-grid');
    if(!grid) return;
    grid.innerHTML = `
      <div style="grid-column:1/-1;display:flex;flex-direction:column;align-items:center;justify-content:center;padding:64px 20px;text-align:center;color:var(--sniper-text-muted);">
        <svg style="width:44px;height:44px;opacity:0.3;margin-bottom:14px;" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.5"><circle cx="11" cy="11" r="8"/><line x1="21" y1="21" x2="16.65" y2="16.65"/></svg>
        <div style="font-size:1rem;font-weight:700;color:var(--sniper-text);margin-bottom:6px;">No Photos to Display</div>
        <div style="font-size:0.84rem;max-width:380px;margin-bottom:16px;">${escSafe(msg)}</div>
        <div style="display:flex;gap:8px;flex-wrap:wrap;justify-content:center">
          <button id="sniper-empty-retry-btn" style="padding:8px 16px;background:var(--sniper-primary);border:none;border-radius:8px;color:#fff;font-size:0.8rem;font-weight:700;cursor:pointer;">Retry</button>
          <button id="sniper-empty-reset-btn" style="padding:8px 16px;background:var(--sniper-surface-2);border:1px solid var(--sniper-border);border-radius:8px;color:var(--sniper-text);font-size:0.8rem;font-weight:700;cursor:pointer;">Reset Filters</button>
        </div>
      </div>
    `;
    document.getElementById('sniper-empty-retry-btn')?.addEventListener('click', () => {
      if(isBatchMode) loadBatchMode({ pBatchId: batchId, pShareToken: shareToken, pShareId: shareId, pPropertyId: deepLinkPropertyId, pScope: batchScope, forceRefresh: true });
      else loadPage(1, { forceRefresh: true });
    });
    document.getElementById('sniper-empty-reset-btn')?.addEventListener('click', resetAllFilters);
  }

  // ─── Batch Mode Loader & Renderer (Desktop Continuous Stream + Mobile Paged)
  async function loadBatchMode(opts = {}){
    const seq = ++batchLoadSeq;
    isBatchMode = true;
    batchId = opts.pBatchId || null;
    shareToken = opts.pShareToken || null;
    shareId = opts.pShareId || null;
    deepLinkPropertyId = opts.pPropertyId || null;
    batchScope = opts.pScope || null;
    sniperMode = (batchScope === 'public') ? 'public' : 'private';
    selectedBatchPropId = '';
    batchPage = 1;
    batchStreamCount = getBatchChunkSize();
    if(deepLinkPropertyId) viewMode = 'photos';

    syncModeStripUI();
    toggleCatalogFilterControls(false);

    const canCache = !shareToken;
    const batchCacheKey = canCache ? `batch:${batchId || ''}:${shareId || ''}:${deepLinkPropertyId || ''}:${batchScope || ''}` : '';
    let renderedCache = false;
    if(canCache && !opts.forceRefresh){
      const cached = sniperSWR.get(batchCacheKey, 12 * 3600 * 1000);
      if(cached && cached.ok){
        renderedCache = true;
        batchData = cached;
        batchProperties = Array.isArray(cached.properties) ? cached.properties : [];
        batchPhotos = Array.isArray(cached.photos) ? cached.photos : [];
        batchRecoverable = Array.isArray(cached.recoverable) ? cached.recoverable : [];
        updateLiveMetrics();
        renderBatchGrid();
      }
    }

    if(!renderedCache) setLoading(true, 'Loading batch photos…');
    else setPagingState(true);

    try {
      const { data, error } = await rpcWithRetry(() => CP.sb().rpc('get_batch_photos_for_sniper', {
        p_batch_id: batchId,
        p_share_token: shareToken,
        p_share_id: shareId,
        p_property_id: deepLinkPropertyId,
        p_scope: batchScope
      }));
      if(seq !== batchLoadSeq || !isBatchMode) return;
      if(error) throw error;
      if(!data || !data.ok) throw new Error(data?.error || 'Could not load batch');

      batchData = data;
      batchProperties = Array.isArray(data.properties) ? data.properties : [];
      batchPhotos = Array.isArray(data.photos) ? data.photos : [];
      batchRecoverable = Array.isArray(data.recoverable) ? data.recoverable : [];
      if(data.batch_id && !batchId) batchId = data.batch_id;
      if(data.share_id && !shareId) shareId = data.share_id;
      if(canCache) sniperSWR.set(batchCacheKey, data);

      const batchPropSelect = document.getElementById('sniper-batch-prop-select');
      if(batchPropSelect){
        batchPropSelect.innerHTML = `<option value="">All Listings in Batch (${batchProperties.length})</option>`;
        batchProperties.forEach(p => {
          const opt = document.createElement('option');
          opt.value = p.id;
          opt.textContent = `${p.address || p.id} (${p.photo_count || 0}p)`;
          batchPropSelect.appendChild(opt);
        });
      }

      syncPrivatePickerSelection();
      updateLiveMetrics();
      renderBatchGrid();
      renderTrashList();
      startTrashTimer();

      if(opts.autoOpenTab === 'trash'){
        switchSidebarTab('trash');
        if(toggleSidebarRef) toggleSidebarRef(true);
      }

      if(deepLinkPropertyId && batchPhotos.length > 0){
        const target = batchPhotos.find(p => p.property_id === deepLinkPropertyId) || batchPhotos[0];
        const prop = batchProperties.find(p => p.id === target.property_id);
        openZoomLightbox(target, prop);
      }
    } catch(err){
      if(seq !== batchLoadSeq) return;
      console.error('[watermark-sniper] Batch load error:', err);
      if(renderedCache){
        toastSafe('Weak connection — showing saved batch photos', 'warning', 3500);
      } else {
        toastSafe('Failed to load batch: ' + (err.message || 'Unknown error'), 'error', 4500);
        renderGridEmpty('Unable to load batch photos. Check connection and retry.');
      }
    } finally {
      if(seq === batchLoadSeq){
        setLoading(false);
        setPagingState(false);
      }
    }
  }

  function getFilteredBatchPhotos(){
    const q = searchQuery ? searchQuery.toLowerCase().trim() : '';
    let photos = batchPhotos;
    if(selectedBatchPropId){
      photos = photos.filter(p => p.property_id === selectedBatchPropId);
    }
    if(q){
      photos = photos.filter(p => `${p.address || ''} ${p.city || ''} ${p.state || ''} ${p.zip || ''} ${p.property_id || ''}`.toLowerCase().includes(q));
    }
    return photos;
  }

  function buildBatchSpecFromItem(item, propMap, coverMap){
    if(item.type === 'house'){
      const cover = coverMap.get(item.prop.id) || null;
      const cnt = Number(item.prop.photo_count || 0);
      return { photo: cover, prop: item.prop, isZeroPhoto: !cover || cnt === 0, listingPhotoCount: cnt };
    }
    if(item.type === 'zero'){
      return { photo: null, prop: item.prop, isZeroPhoto: true, listingPhotoCount: 0 };
    }
    const prop = propMap.get(item.photo.property_id) || { id: item.photo.property_id, ...item.photo };
    return {
      photo: item.photo,
      prop,
      isZeroPhoto: false,
      listingPhotoCount: Number(prop.photo_count || 1)
    };
  }

  async function appendNextBatchChunk(){
    if(!isBatchMode || isAppendingBatchChunk) return;
    if(batchStreamCount >= batchOrderedItems.length) return;
    const grid = document.getElementById('sniper-grid');
    if(!grid) return;

    isAppendingBatchChunk = true;
    const rSeq = batchRenderSeq;
    const propMap = new Map(batchProperties.map(p => [p.id, p]));
    const coverMap = new Map();
    batchPhotos.forEach(ph => {
      if(!coverMap.has(ph.property_id)) coverMap.set(ph.property_id, ph);
    });

    const nextEnd = Math.min(batchOrderedItems.length, batchStreamCount + getBatchChunkSize());
    const slice = batchOrderedItems.slice(batchStreamCount, nextEnd);
    batchStreamCount = nextEnd;

    const specs = slice.map(item => buildBatchSpecFromItem(item, propMap, coverMap));
    syncStreamFooter();
    try {
      await renderSpecsSmoothly(grid, specs, {
        append: true,
        isCancelled: () => rSeq !== batchRenderSeq || !isBatchMode
      });
    } finally {
      if(rSeq === batchRenderSeq){
        isAppendingBatchChunk = false;
        syncStreamFooter();
      }
    }
  }

  function renderBatchGrid(){
    const grid = document.getElementById('sniper-grid');
    if(!grid) return;
    const rSeq = ++batchRenderSeq;
    isAppendingBatchChunk = false;
    releaseGridImages();
    grid.innerHTML = '';

    const q = searchQuery ? searchQuery.toLowerCase().trim() : '';
    const propMap = new Map(batchProperties.map(p => [p.id, p]));
    const coverMap = new Map();
    batchPhotos.forEach(ph => {
      if(!coverMap.has(ph.property_id)) coverMap.set(ph.property_id, ph);
    });

    let itemLabel = 'photos';
    if(viewMode === 'houses' && !selectedBatchPropId){
      itemLabel = 'listings';
      let houses = batchProperties;
      if(q){
        houses = houses.filter(p => `${p.address || ''} ${p.city || ''} ${p.state || ''} ${p.zip || ''} ${p.id || ''}`.toLowerCase().includes(q));
      }
      batchOrderedItems = houses.map(prop => ({ type: 'house', prop }));
    } else {
      const filteredPhotos = getFilteredBatchPhotos();
      let zeroProps = batchProperties.filter(p => Number(p.photo_count || 0) === 0);
      if(selectedBatchPropId) zeroProps = zeroProps.filter(p => p.id === selectedBatchPropId);
      if(q) zeroProps = zeroProps.filter(p => `${p.address || ''} ${p.city || ''} ${p.state || ''} ${p.zip || ''} ${p.id || ''}`.toLowerCase().includes(q));

      batchOrderedItems = [
        ...zeroProps.map(prop => ({ type: 'zero', prop })),
        ...filteredPhotos.map(photo => ({ type: 'photo', photo }))
      ];
    }

    if(batchOrderedItems.length === 0){
      updateBatchPaginationControls(0, itemLabel);
      renderGridEmpty(itemLabel === 'listings' ? 'No listings match your filter.' : 'No photos match your current filter.');
      syncMobileHeaderState();
      syncStreamFooter();
      return;
    }

    const initChunk = getBatchChunkSize();
    batchStreamCount = Math.min(batchOrderedItems.length, Math.max(batchStreamCount || initChunk, initChunk));
    const pageItems = batchOrderedItems.slice(0, batchStreamCount);

    const specs = pageItems.map(item => buildBatchSpecFromItem(item, propMap, coverMap));
    syncMobileHeaderState();
    syncStreamFooter();
    renderSpecsSmoothly(grid, specs, {
      append: false,
      isCancelled: () => rSeq !== batchRenderSeq || !isBatchMode
    });
  }

  function isolateBatchProperty(propId){
    selectedBatchPropId = propId || '';
    viewMode = 'photos';
    batchPage = 1;
    batchStreamCount = getBatchChunkSize();
    const sel = document.getElementById('sniper-batch-prop-select');
    if(sel) sel.value = selectedBatchPropId;
    syncModeStripUI();
    renderBatchGrid();
    const vp = document.getElementById('sniper-grid-viewport');
    if(vp) vp.scrollTo({ top: 0, behavior: 'auto' });
  }

  // ─── Instant Smoky Deletion (Zero Modals, Zero Spinners) ──────────────────
  function getActivePhotoStream(){
    if(isBatchMode){
      return getFilteredBatchPhotos();
    }
    if(viewMode === 'houses'){
      return currentCatalog
        .map(p => (Array.isArray(p.photos) && p.photos[0]) ? p.photos[0] : null)
        .filter(Boolean);
    }
    return currentImages;
  }

  function getSiblingPhotosForProperty(propertyId){
    if(!propertyId) return [];
    if(isBatchMode){
      return batchPhotos.filter(p => p.property_id === propertyId);
    }
    const prop = currentCatalog.find(p => p.id === propertyId);
    if(prop && Array.isArray(prop.photos)) return prop.photos;
    return currentImages.filter(p => p.property_id === propertyId);
  }

  function deleteSinglePhotoInstant(photo, originCardEl = null){
    if(!photo || !photo.id) return;
    if(!cachedIsAdmin){
      toastSafe('Admin sign-in required.', 'error');
      return;
    }

    const photoId = photo.id;
    if(inFlightPhotoDeletes.has(photoId) || inFlightPropDeletes.has(photo.property_id)) return;
    inFlightPhotoDeletes.add(photoId);
    const propId = photo.property_id;

    // 1. Capture Lightbox navigation context BEFORE mutating arrays
    const streamBefore = getActivePhotoStream();
    const streamIdx = streamBefore.findIndex(p => p.id === photoId);

    // 2. Snapshot for rollback on rare RPC failure
    const prevBatchPhotos = batchPhotos.slice();
    const prevBatchProps = batchProperties.map(p => ({ ...p }));
    const prevCatalog = currentCatalog.map(p => ({ ...p, photos: p.photos ? p.photos.slice() : [] }));
    const prevImages = currentImages.slice();

    // 3. Optimistic smoky card exit
    const cardEl = originCardEl || document.getElementById(`sniper-photo-card-${photoId}`);
    if(cardEl){
      cardEl.classList.add('is-deleting');
    }

    // 4. Optimistic state mutation
    privateCollectionsCache = null;
    if(isBatchMode){
      batchPhotos = batchPhotos.filter(p => p.id !== photoId);
      const bp = batchProperties.find(p => p.id === propId);
      if(bp && bp.photo_count > 0) bp.photo_count--;
      if(photo.is_hero){
        const nextHero = batchPhotos.find(p => p.property_id === propId);
        if(nextHero) nextHero.is_hero = true;
      }
    } else {
      currentImages = currentImages.filter(p => p.id !== photoId);
      const cp = currentCatalog.find(p => p.id === propId);
      if(cp){
        if(Array.isArray(cp.photos)) cp.photos = cp.photos.filter(p => p.id !== photoId);
        if(cp.photo_count > 0) cp.photo_count--;
        const nextFirst = cp.photos?.[0] || null;
        cp.photo_id = nextFirst?.id || null;
        cp.photo_url = nextFirst?.url || null;
        cp.cover_url = nextFirst?.url || null;
        if(photo.is_hero && nextFirst) nextFirst.is_hero = true;
      }
    }

    updateLiveMetrics();
    syncMobileHeaderState();
    syncStreamFooter();

    // 5. Smoothly remove or swap card after 155ms transition
    setTimeout(() => {
      const grid = document.getElementById('sniper-grid');
      if(grid){
        grid.querySelectorAll('.sniper-chunk').forEach(ch => {
          if(!Array.isArray(ch.__specs)) return;
          ch.__specs = ch.__specs.filter(sp => sp.photo?.id !== photoId);
          if(ch.__specs.length < CHUNK_BUCKET_SIZE) ch.dataset.full = '0';
          if(ch.dataset.collapsed === '1' && ch.__specs.length === 0) ch.remove();
        });
      }
      if(viewMode === 'houses'){
        // In By-Listing view, swap to next cover photo immediately if one exists
        if(isBatchMode) renderBatchGrid();
        else renderCatalogGrid();
      } else if(cardEl && cardEl.parentNode){
        const parentChunk = cardEl.closest('.sniper-chunk');
        if(parentChunk) activeMobileCardNodes = Math.max(0, activeMobileCardNodes - 1);
        cardEl.remove();
        if(parentChunk && parentChunk.children.length === 0 && parentChunk.dataset.collapsed !== '1'){
          parentChunk.remove();
        }
        if(grid && grid.querySelectorAll('.sniper-card, .sniper-chunk').length === 0){
          if(isBatchMode) renderBatchGrid();
          else if(streamHasMore) appendNextCatalogChunk();
          else { renderGridEmpty('No photos match your current filters.'); syncStreamFooter(); }
        } else {
          setTimeout(ensureStreamFillViewport, 60);
        }
      }
    }, 155);

    // 6. Advance Deep Zoom Lightbox seamlessly if open on this photo
    if(zoomOpen && zoomActivePhoto && zoomActivePhoto.id === photoId){
      const nextStream = getActivePhotoStream();
      if(nextStream.length > 0){
        const targetIdx = streamIdx >= 0 ? Math.min(streamIdx, nextStream.length - 1) : 0;
        const targetProp = findPropertyById(nextStream[targetIdx].property_id);
        openZoomLightbox(nextStream[targetIdx], targetProp, { preserveBoost: true });
      } else {
        closeZoomLightbox();
      }
    } else if(zoomOpen && zoomActiveProperty && zoomActiveProperty.id === propId){
      renderZoomFilmstrip();
    }

    // 7. Silent background Supabase RPC + fire-and-forget ImageKit cleanup
    waitIfOffline(5000).then(() => rpcWithRetry(() => CP.sb().rpc('delete_single_property_photo', {
      p_photo_id: photoId
    }), { attempts: 1, timeoutMs: 30000 })).then(async ({ data, error }) => {
      if(error || !data || !data.ok){
        throw new Error(error?.message || data?.error || 'Could not delete photo');
      }
      if(photo.file_id && window.CONFIG && CONFIG.SUPABASE_URL){
        let token = CONFIG.SUPABASE_ANON_KEY || '';
        try {
          const sess = await CP.Auth.getSession().catch(() => null);
          if(sess?.access_token) token = sess.access_token;
        } catch(_){}
        fetch(`${CONFIG.SUPABASE_URL}/functions/v1/imagekit-delete`, {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            'apikey': CONFIG.SUPABASE_ANON_KEY || token,
            'Authorization': `Bearer ${token}`
          },
          body: JSON.stringify({ fileIds: [photo.file_id] })
        }).catch(() => {});
      }
      toastSafe('Photo removed', 'success', 1800);
    }).catch(err => {
      console.error('[watermark-sniper] Instant photo delete failed, rolling back:', err);
      batchPhotos = prevBatchPhotos;
      batchProperties = prevBatchProps;
      currentCatalog = prevCatalog;
      currentImages = prevImages;
      if(isBatchMode) renderBatchGrid();
      else renderCatalogGrid();
      updateLiveMetrics();
      syncMobileHeaderState();
      syncStreamFooter();
      toastSafe('Delete failed: ' + (err.message || 'Unknown error'), 'error', 4500);
    }).finally(() => {
      inFlightPhotoDeletes.delete(photoId);
    });
  }

  function deleteEntireListingInstant(property, originCardEl = null){
    const propId = property?.id || property?.property_id;
    if(!propId) return;
    if(!cachedIsAdmin){
      toastSafe('Admin sign-in required.', 'error');
      return;
    }
    if(inFlightPropDeletes.has(propId)) return;
    inFlightPropDeletes.add(propId);

    // 1. Capture Lightbox stream context BEFORE removing listing
    const streamBefore = getActivePhotoStream();
    const curZoomIdx = (zoomOpen && zoomActivePhoto) ? streamBefore.findIndex(p => p.id === zoomActivePhoto.id) : -1;

    // 2. Snapshot for rollback on RPC failure
    const prevBatchPhotos = batchPhotos.slice();
    const prevBatchProps = batchProperties.map(p => ({ ...p }));
    const prevCatalog = currentCatalog.map(p => ({ ...p, photos: p.photos ? p.photos.slice() : [] }));
    const prevImages = currentImages.slice();
    const prevTotalProps = totalProperties;
    const prevStreamOffset = streamOffset;
    const removedWasQueued = queuedProperties.get(propId) || null;

    // 3. Optimistic smoky fade-out across ALL cards of this listing
    const affectedCards = Array.from(document.querySelectorAll(`.sniper-card[data-prop-id="${CSS.escape(propId)}"]`));
    if(originCardEl && !affectedCards.includes(originCardEl)) affectedCards.push(originCardEl);
    affectedCards.forEach(c => c.classList.add('is-deleting'));

    // 4. Optimistic state mutation
    privateCollectionsCache = null;
    queuedProperties.delete(propId);
    renderQueue();

    let removedPhotoCount = 0;
    if(isBatchMode){
      removedPhotoCount = batchPhotos.filter(p => p.property_id === propId).length;
      batchProperties = batchProperties.filter(p => p.id !== propId);
      batchPhotos = batchPhotos.filter(p => p.property_id !== propId);
      const propSel = document.getElementById('sniper-batch-prop-select');
      const opt = propSel?.querySelector(`option[value="${CSS.escape(propId)}"]`);
      if(opt) opt.remove();
      if(selectedBatchPropId === propId) selectedBatchPropId = '';
    } else {
      const hadProp = currentCatalog.some(p => p.id === propId);
      removedPhotoCount = currentImages.filter(p => p.property_id === propId).length;
      currentCatalog = currentCatalog.filter(p => p.id !== propId);
      currentImages = currentImages.filter(p => p.property_id !== propId);
      totalProperties = Math.max(0, totalProperties - 1);
      if(hadProp){
        streamOffset = Math.max(0, streamOffset - 1);
      }
    }

    updateLiveMetrics();
    updateStagePageButtonState();
    syncMobileHeaderState();
    syncStreamFooter();

    // 5. Clean DOM after 155ms smoky exit (no tab switch, no modal, no loading overlay)
    setTimeout(() => {
      const grid = document.getElementById('sniper-grid');
      if(grid){
        grid.querySelectorAll('.sniper-chunk').forEach(ch => {
          if(!Array.isArray(ch.__specs)) return;
          ch.__specs = ch.__specs.filter(sp => (sp.prop?.id || sp.photo?.property_id) !== propId);
          if(ch.__specs.length < CHUNK_BUCKET_SIZE) ch.dataset.full = '0';
          if(ch.dataset.collapsed === '1' && ch.__specs.length === 0) ch.remove();
        });
      }
      affectedCards.forEach(c => {
        if(c.parentNode){
          const parentChunk = c.closest('.sniper-chunk');
          if(parentChunk) activeMobileCardNodes = Math.max(0, activeMobileCardNodes - 1);
          c.remove();
          if(parentChunk && parentChunk.children.length === 0 && parentChunk.dataset.collapsed !== '1'){
            parentChunk.remove();
          }
        }
      });
      if(grid && grid.querySelectorAll('.sniper-card, .sniper-chunk').length === 0){
        if(isBatchMode) renderBatchGrid();
        else if(streamHasMore) appendNextCatalogChunk();
        else { renderGridEmpty('No listings match your current filters.'); syncStreamFooter(); }
      } else {
        setTimeout(ensureStreamFillViewport, 60);
      }
    }, 155);

    // 6. Advance Lightbox seamlessly if it was showing a photo from this listing
    if(zoomOpen && zoomActivePhoto && zoomActivePhoto.property_id === propId){
      const nextStream = getActivePhotoStream();
      if(nextStream.length > 0){
        const nextIdx = curZoomIdx >= 0 ? Math.min(curZoomIdx, nextStream.length - 1) : 0;
        const nextProp = findPropertyById(nextStream[nextIdx].property_id);
        openZoomLightbox(nextStream[nextIdx], nextProp, { preserveBoost: true });
      } else {
        closeZoomLightbox();
      }
    }

    // 7. Silent background archive & delete RPC (24h restorable + Undo toast)
    waitIfOffline(5000).then(() => rpcWithRetry(() => CP.sb().rpc('archive_and_delete_property', {
      p_property_id: propId,
      p_reason: 'Watermark sniper instant moderation'
    }), { attempts: 1, timeoutMs: 30000 })).then(({ data, error }) => {
      if(error || !data || !data.ok){
        throw new Error(error?.message || data?.error || 'Could not delete listing');
      }

      const recoveryId = data.recovery_id;
      fetchRecoverableTrash().catch(() => {});

      const labelCount = removedPhotoCount > 0 ? ` & ${removedPhotoCount} photos` : '';
      toastSafe(`Listing${labelCount} removed`, 'warning', 5000, recoveryId ? {
        label: 'Undo',
        onClick: () => executeRestoreProperty(recoveryId, property?.address || 'listing')
      } : null);
    }).catch(err => {
      console.error('[watermark-sniper] Instant listing delete failed, rolling back:', err);
      batchPhotos = prevBatchPhotos;
      batchProperties = prevBatchProps;
      currentCatalog = prevCatalog;
      currentImages = prevImages;
      totalProperties = prevTotalProps;
      streamOffset = prevStreamOffset;
      if(removedWasQueued) queuedProperties.set(propId, removedWasQueued);
      renderQueue();
      if(isBatchMode) renderBatchGrid();
      else renderCatalogGrid();
      updateLiveMetrics();
      updateStagePageButtonState();
      syncMobileHeaderState();
      syncStreamFooter();
      toastSafe('Listing delete failed: ' + (err.message || 'Unknown error'), 'error', 5000);
    }).finally(() => {
      inFlightPropDeletes.delete(propId);
    });
  }

  function findPropertyById(propId){
    if(!propId) return null;
    if(isBatchMode){
      return batchProperties.find(p => p.id === propId) || null;
    }
    return currentCatalog.find(p => p.id === propId) || null;
  }

  // ─── Deep Edge Zoom & Forensics Lightbox Engine ───────────────────────────
  function applyZoomTransform(){
    const canvas = document.getElementById('zoom-canvas');
    const stage = document.getElementById('zoom-stage');
    const readout = document.getElementById('zoom-level-readout');
    const slider = document.getElementById('zoom-range-slider');
    if(!canvas) return;

    canvas.style.transform = `translate3d(${zoomPanX.toFixed(1)}px, ${zoomPanY.toFixed(1)}px, 0) scale(${zoomScale.toFixed(3)})`;
    if(stage) stage.classList.toggle('is-zoomed', zoomScale > 1.02);
    if(readout) readout.textContent = `${zoomScale.toFixed(1)}×`;
    if(slider) slider.value = String(zoomScale);
  }

  function setPresetButtonActive(preset){
    document.querySelectorAll('[data-zoom-preset]').forEach(btn => {
      btn.classList.toggle('active', btn.dataset.zoomPreset === preset);
    });
  }

  function clampPan(){
    const stage = document.getElementById('zoom-stage');
    const img = document.getElementById('zoom-img');
    if(!stage || !img) return;
    if(zoomScale <= 1.01){
      zoomPanX = 0;
      zoomPanY = 0;
      return;
    }
    const maxX = Math.max(0, (img.offsetWidth * zoomScale - stage.clientWidth * 0.45) / 2);
    const maxY = Math.max(0, (img.offsetHeight * zoomScale - stage.clientHeight * 0.45) / 2);
    zoomPanX = Math.max(-maxX, Math.min(maxX, zoomPanX));
    zoomPanY = Math.max(-maxY, Math.min(maxY, zoomPanY));
  }

  function jumpToZoomPreset(preset){
    const stage = document.getElementById('zoom-stage');
    const img = document.getElementById('zoom-img');
    setPresetButtonActive(preset);

    if(preset === 'fit'){
      zoomScale = 1;
      zoomPanX = 0;
      zoomPanY = 0;
      applyZoomTransform();
      return;
    }

    const targetScale = preset === 'center' ? 3.2 : 3.8;
    zoomScale = targetScale;

    if(!stage || !img || !img.offsetWidth || !img.offsetHeight){
      zoomPanX = 0;
      zoomPanY = 0;
      applyZoomTransform();
      return;
    }

    const imgW = img.offsetWidth;
    const imgH = img.offsetHeight;
    const stageW = stage.clientWidth;
    const stageH = stage.clientHeight;
    const pad = 28; // leave crisp darkroom edge margin visible around exact corner

    // Shift scaled image so exact corner sits cleanly inside the visible viewport
    const offsetX = Math.max(0, (imgW * targetScale - stageW) / 2 + pad);
    const offsetY = Math.max(0, (imgH * targetScale - stageH) / 2 + pad);

    if(preset === 'tl'){
      zoomPanX = offsetX;
      zoomPanY = offsetY;
    } else if(preset === 'tr'){
      zoomPanX = -offsetX;
      zoomPanY = offsetY;
    } else if(preset === 'bl'){
      zoomPanX = offsetX;
      zoomPanY = -offsetY;
    } else if(preset === 'br'){
      zoomPanX = -offsetX;
      zoomPanY = -offsetY;
    } else {
      zoomPanX = 0;
      zoomPanY = 0;
    }

    clampPan();
    applyZoomTransform();
  }

  function setZoomScaleAround(newScale, clientX = null, clientY = null){
    const stage = document.getElementById('zoom-stage');
    const clamped = Math.max(1, Math.min(8, newScale));
    if(clamped <= 1.02){
      zoomScale = 1;
      zoomPanX = 0;
      zoomPanY = 0;
      setPresetButtonActive('fit');
      applyZoomTransform();
      return;
    }

    if(stage && clientX !== null && clientY !== null){
      const rect = stage.getBoundingClientRect();
      const dx = clientX - (rect.left + rect.width / 2);
      const dy = clientY - (rect.top + rect.height / 2);
      const ratio = clamped / zoomScale;
      zoomPanX = dx - (dx - zoomPanX) * ratio;
      zoomPanY = dy - (dy - zoomPanY) * ratio;
    }

    zoomScale = clamped;
    setPresetButtonActive('');
    clampPan();
    applyZoomTransform();
  }

  function toggleEdgeBoost(force){
    zoomEdgeBoost = force !== undefined ? force : !zoomEdgeBoost;
    const stage = document.getElementById('zoom-stage');
    const btnDesk = document.getElementById('zoom-btn-edge-boost');
    const btnMob = document.getElementById('zoom-mobile-edge-boost');
    if(stage) stage.classList.toggle('edge-boost', zoomEdgeBoost);
    if(btnDesk) btnDesk.classList.toggle('active', zoomEdgeBoost);
    if(btnMob) btnMob.classList.toggle('active', zoomEdgeBoost);
  }

  function toggleZoomDetailsPopover(force){
    const pop = document.getElementById('zoom-details-popover');
    const btn = document.getElementById('zoom-btn-details');
    if(!pop) return;
    zoomDetailsOpen = force !== undefined ? force : (pop.style.display === 'none');
    pop.style.display = zoomDetailsOpen ? 'flex' : 'none';
    if(btn) btn.classList.toggle('active', zoomDetailsOpen);
  }

  function renderZoomFilmstrip(){
    const strip = document.getElementById('zoom-filmstrip');
    if(!strip || !zoomActivePhoto) return;
    if(zoomFilmstripObserver){
      zoomFilmstripObserver.disconnect();
      zoomFilmstripObserver = null;
    }
    const siblings = getSiblingPhotosForProperty(zoomActivePhoto.property_id);
    strip.innerHTML = '';
    if(siblings.length <= 1){
      strip.style.display = 'none';
      return;
    }
    strip.style.display = 'flex';
    const activeIdx = Math.max(0, siblings.findIndex(ph => ph.id === zoomActivePhoto.id));
    const useLazyStrip = isMobileViewport() && siblings.length > 10 && ('IntersectionObserver' in window);
    const lazyImgs = [];
    const frag = document.createDocumentFragment();
    siblings.forEach((ph, idx) => {
      const btn = document.createElement('button');
      btn.type = 'button';
      btn.className = 'sniper-zoom-thumb' + (ph.id === zoomActivePhoto.id ? ' active' : '');
      const thumbUrl = getSmallThumb(ph.url);
      const stripRadius = isSlowNetwork() ? 2 : 3;
      const eager = !useLazyStrip || Math.abs(idx - activeIdx) <= stripRadius;
      const img = document.createElement('img');
      img.alt = '';
      img.referrerPolicy = 'no-referrer';
      img.decoding = 'async';
      img.loading = 'lazy';
      if(eager){
        img.src = thumbUrl;
      } else {
        img.dataset.src = thumbUrl;
        lazyImgs.push(img);
      }
      btn.appendChild(img);
      btn.addEventListener('click', () => {
        openZoomLightbox(ph, zoomActiveProperty, { preserveBoost: true });
      });
      frag.appendChild(btn);
    });
    strip.appendChild(frag);
    if(lazyImgs.length > 0){
      zoomFilmstripObserver = new IntersectionObserver((entries) => {
        entries.forEach(entry => {
          if(entry.isIntersecting){
            const img = entry.target;
            zoomFilmstripObserver.unobserve(img);
            if(img.dataset.src){
              img.src = img.dataset.src;
              delete img.dataset.src;
            }
          }
        });
      }, { root: strip, rootMargin: isSlowNetwork() ? '160px' : '260px', threshold: 0.01 });
      lazyImgs.forEach(img => zoomFilmstripObserver.observe(img));
    }
    const activeThumb = strip.querySelector('.sniper-zoom-thumb.active');
    if(activeThumb){
      requestAnimationFrame(() => {
        try { activeThumb.scrollIntoView({ behavior: 'auto', inline: 'center', block: 'nearest' }); } catch(_){}
      });
    }
  }

  function prefetchNextZoomPhoto(nextPreviewUrl, nextFullUrl){
    if(queuePaused || (typeof navigator !== 'undefined' && navigator.onLine === false)) return;
    if(nextPreviewUrl){
      const preThumb = new Image();
      preThumb.referrerPolicy = 'no-referrer';
      preThumb.decoding = 'async';
      try { preThumb.fetchPriority = 'low'; } catch(_){}
      preThumb.src = nextPreviewUrl;
    }
    if(nextFullUrl && !isSlowNetwork()){
      const preFull = new Image();
      preFull.referrerPolicy = 'no-referrer';
      preFull.decoding = 'async';
      try { preFull.fetchPriority = 'low'; } catch(_){}
      preFull.src = nextFullUrl;
    }
  }

  function loadFullResForZoom(seq, fullUrl, previewUrl, nextPreviewUrl, nextFullUrl, dimsEl, img){
    let attempt = 0;
    const maxAttempts = 3;

    function tryNext(){
      if(!zoomOpen || seq !== zoomLoadSeq) return;
      const hi = new Image();
      hi.referrerPolicy = 'no-referrer';
      hi.decoding = 'async';
      const targetSrc = attempt > 0 ? appendRetryParam(fullUrl, attempt) : fullUrl;

      hi.onload = async () => {
        if(!zoomOpen || seq !== zoomLoadSeq) return;
        try { if(typeof hi.decode === 'function') await hi.decode(); } catch(_){}
        if(!zoomOpen || seq !== zoomLoadSeq) return;
        img.src = hi.src;
        if(dimsEl && hi.naturalWidth > 0){
          dimsEl.textContent = `${hi.naturalWidth} × ${hi.naturalHeight} · Full-Res`;
        }
        prefetchNextZoomPhoto(nextPreviewUrl, nextFullUrl);
      };

      hi.onerror = () => {
        if(!zoomOpen || seq !== zoomLoadSeq) return;
        attempt++;
        if(attempt <= maxAttempts){
          const delay = Math.min(4000, 600 * Math.pow(2, attempt - 1)) + Math.round(Math.random() * 200);
          if(dimsEl){
            dimsEl.textContent = previewUrl ? `Preview · Retrying full-res (${attempt}/${maxAttempts})…` : `Retrying (${attempt}/${maxAttempts})…`;
          }
          setTimeout(tryNext, delay);
        } else if(dimsEl){
          dimsEl.textContent = (img.complete && img.naturalWidth > 0)
            ? `${img.naturalWidth} × ${img.naturalHeight} · Preview`
            : 'Full-res unavailable on weak connection';
        }
      };

      hi.src = targetSrc;
    }

    tryNext();
  }

  function openZoomLightbox(photo, prop = null, opts = {}){
    if(!photo || !photo.url) return;
    const modal = document.getElementById('sniper-zoom-modal');
    const img = document.getElementById('zoom-img');
    const counterEl = document.getElementById('zoom-counter');
    const dimsEl = document.getElementById('zoom-dims');
    if(!modal || !img) return;

    const seq = ++zoomLoadSeq;
    zoomOpen = true;
    zoomActivePhoto = photo;
    zoomActiveProperty = prop || findPropertyById(photo.property_id) || {
      id: photo.property_id,
      address: photo.address,
      city: photo.city,
      state: photo.state,
      zip: photo.zip,
      monthly_rent: photo.monthly_rent,
      status: photo.status
    };

    if(!opts.preserveBoost){
      toggleEdgeBoost(false);
    }
    toggleZoomDetailsPopover(false);

    // Reset zoom to fit cleanly when switching photos
    zoomScale = 1;
    zoomPanX = 0;
    zoomPanY = 0;
    setPresetButtonActive('fit');
    applyZoomTransform();

    // Stream counter & Prev/Next buttons
    const stream = getActivePhotoStream();
    const curIdx = stream.findIndex(p => p.id === photo.id);
    const hasMoreStream = !isBatchMode && streamHasMore;
    if(counterEl){
      counterEl.textContent = curIdx >= 0 ? `${curIdx + 1} / ${stream.length}${hasMoreStream ? '+' : ''}` : 'Photo';
    }
    const atStart = curIdx <= 0;
    const atEnd = curIdx === -1 || (curIdx >= stream.length - 1 && !hasMoreStream);
    ['zoom-btn-prev', 'zoom-mob-prev'].forEach(id => {
      const b = document.getElementById(id);
      if(b) b.disabled = atStart;
    });
    ['zoom-btn-next', 'zoom-mob-next'].forEach(id => {
      const b = document.getElementById(id);
      if(b) b.disabled = atEnd;
    });

    // Optional Parent Listing Details (collapsed by default)
    const addrEl = document.getElementById('zoom-details-addr');
    const metaEl = document.getElementById('zoom-details-meta');
    const liveEl = document.getElementById('zoom-link-live');
    const editEl = document.getElementById('zoom-link-edit');
    const isoBtn = document.getElementById('zoom-btn-isolate-house');
    if(addrEl) addrEl.textContent = zoomActiveProperty.address || zoomActiveProperty.id || 'Listing';
    if(metaEl){
      const rent = zoomActiveProperty.monthly_rent ? ` · $${Number(zoomActiveProperty.monthly_rent).toLocaleString()}/mo` : '';
      metaEl.textContent = `${zoomActiveProperty.city || ''}${zoomActiveProperty.state ? ', ' + zoomActiveProperty.state : ''}${rent}`;
    }
    const isPriv = Boolean(shareToken || sniperMode === 'private' || zoomActiveProperty.status === 'private_placement');
    if(liveEl) liveEl.href = `/property.html?id=${encodeURIComponent(zoomActiveProperty.id)}${!shareToken && isPriv ? '&from_status=private_placement' : ''}${shareToken ? '#share=' + encodeURIComponent(shareToken) : ''}`;
    if(editEl) editEl.href = `/admin/property-detail.html?id=${encodeURIComponent(zoomActiveProperty.id)}${isPriv ? '&from_status=private_placement' : ''}${shareToken ? '#share=' + encodeURIComponent(shareToken) : ''}`;
    if(isoBtn) isoBtn.style.display = isBatchMode ? 'inline-flex' : 'none';

    // Progressive Display: Paint cached grid thumbnail at 0ms, then upgrade seamlessly to Full-Res
    const thumbSize = currentGridDensity === 'large' ? 'large' : (currentGridDensity === 'compact' ? 'compact' : 'medium');
    const previewUrl = getThumbUrl(photo.url, thumbSize);
    const fullUrl = getFullResUrl(photo.url);
    const nextPhoto = (curIdx >= 0 && curIdx + 1 < stream.length) ? stream[curIdx + 1] : null;
    const nextPreviewUrl = nextPhoto?.url ? getThumbUrl(nextPhoto.url, thumbSize) : '';
    const nextFullUrl = nextPhoto?.url ? getFullResUrl(nextPhoto.url) : '';

    img.onload = () => {
      if(seq !== zoomLoadSeq) return;
      if(dimsEl && img.naturalWidth > 0 && previewUrl === fullUrl){
        dimsEl.textContent = `${img.naturalWidth} × ${img.naturalHeight} · Full-Res`;
        prefetchNextZoomPhoto(nextPreviewUrl, nextFullUrl);
      }
    };
    img.src = previewUrl || fullUrl;

    if(previewUrl && previewUrl !== fullUrl){
      if(dimsEl) dimsEl.textContent = isSlowNetwork() ? 'Enhancing full-res (slow signal)…' : 'Loading full-res…';
      loadFullResForZoom(seq, fullUrl, previewUrl, nextPreviewUrl, nextFullUrl, dimsEl, img);
    } else {
      if(dimsEl) dimsEl.textContent = (img.complete && img.naturalWidth > 0) ? `${img.naturalWidth} × ${img.naturalHeight} · Full-Res` : 'Loading full-res…';
      prefetchNextZoomPhoto(nextPreviewUrl, nextFullUrl);
    }

    renderZoomFilmstrip();
    modal.style.display = 'flex';
  }

  function closeZoomLightbox(){
    const modal = document.getElementById('sniper-zoom-modal');
    const img = document.getElementById('zoom-img');
    zoomLoadSeq++;
    zoomOpen = false;
    zoomActivePhoto = null;
    zoomActiveProperty = null;
    toggleZoomDetailsPopover(false);
    if(modal) modal.style.display = 'none';
    if(img) img.removeAttribute('src');
  }

  async function stepZoomLightbox(delta){
    if(!zoomOpen || !zoomActivePhoto) return;
    let stream = getActivePhotoStream();
    const curIdx = stream.findIndex(p => p.id === zoomActivePhoto.id);
    if(curIdx === -1) return;
    const nextIdx = curIdx + delta;

    // Auto-prefetch next stream chunk as lightbox approaches the end
    if(delta > 0){
      if(isBatchMode && nextIdx >= stream.length - 4 && batchStreamCount < batchOrderedItems.length){
        await appendNextBatchChunk();
        if(!zoomOpen) return;
        stream = getActivePhotoStream();
      } else if(!isBatchMode && nextIdx >= stream.length - 4 && streamHasMore && !isAppendingChunk){
        const p = appendNextCatalogChunk();
        if(nextIdx >= stream.length){
          await p;
          if(!zoomOpen) return;
          stream = getActivePhotoStream();
        }
      }
    }

    if(nextIdx < 0 || nextIdx >= stream.length) return;
    const nextPhoto = stream[nextIdx];
    openZoomLightbox(nextPhoto, findPropertyById(nextPhoto.property_id), { preserveBoost: true });
  }

  function initZoomStageInteractions(){
    const stage = document.getElementById('zoom-stage');
    if(!stage) return;

    let dragging = false;
    let dragStartX = 0;
    let dragStartY = 0;
    let panStartX = 0;
    let panStartY = 0;
    let movedDuringDrag = false;
    let lastTapTime = 0;
    let pinchStartDist = 0;
    let pinchStartScale = 1;
    let touchSwipeStartX = 0;
    let touchSwipeStartY = 0;

    // Desktop Mouse Wheel Cursor-Anchored Zoom
    stage.addEventListener('wheel', (e) => {
      if(!zoomOpen) return;
      e.preventDefault();
      const factor = e.deltaY < 0 ? 1.24 : 0.8;
      setZoomScaleAround(zoomScale * factor, e.clientX, e.clientY);
    }, { passive: false });

    // Mouse Pan & Double-Click
    stage.addEventListener('mousedown', (e) => {
      if(e.target.closest('.sniper-zoom-nav')) return;
      if(zoomScale <= 1.02) return;
      dragging = true;
      movedDuringDrag = false;
      dragStartX = e.clientX;
      dragStartY = e.clientY;
      panStartX = zoomPanX;
      panStartY = zoomPanY;
      stage.classList.add('is-dragging');
    });

    window.addEventListener('mousemove', (e) => {
      if(!dragging) return;
      const dx = e.clientX - dragStartX;
      const dy = e.clientY - dragStartY;
      if(Math.abs(dx) > 3 || Math.abs(dy) > 3) movedDuringDrag = true;
      zoomPanX = panStartX + dx;
      zoomPanY = panStartY + dy;
      clampPan();
      applyZoomTransform();
    });

    window.addEventListener('mouseup', () => {
      if(!dragging) return;
      dragging = false;
      stage.classList.remove('is-dragging');
    });

    stage.addEventListener('click', (e) => {
      if(e.target.closest('.sniper-zoom-nav')) return;
      if(movedDuringDrag) return;
      const now = Date.now();
      if(now - lastTapTime < 300){
        lastTapTime = 0;
        if(zoomScale > 1.2){
          jumpToZoomPreset('fit');
        } else {
          setZoomScaleAround(3.8, e.clientX, e.clientY);
        }
      } else {
        lastTapTime = now;
      }
    });

    // Touch Pinch-to-Zoom + 1-Finger Pan + Swipe-to-Step at 1x
    stage.addEventListener('touchstart', (e) => {
      if(e.target.closest('.sniper-zoom-nav')) return;
      if(e.touches.length === 2){
        const dx = e.touches[0].clientX - e.touches[1].clientX;
        const dy = e.touches[0].clientY - e.touches[1].clientY;
        pinchStartDist = Math.hypot(dx, dy);
        pinchStartScale = zoomScale;
        dragging = false;
      } else if(e.touches.length === 1){
        touchSwipeStartX = e.touches[0].clientX;
        touchSwipeStartY = e.touches[0].clientY;
        if(zoomScale > 1.02){
          dragging = true;
          dragStartX = e.touches[0].clientX;
          dragStartY = e.touches[0].clientY;
          panStartX = zoomPanX;
          panStartY = zoomPanY;
          stage.classList.add('is-dragging');
        }
      }
    }, { passive: true });

    stage.addEventListener('touchmove', (e) => {
      if(!zoomOpen) return;
      if(e.touches.length === 2 && pinchStartDist > 0){
        e.preventDefault();
        const dx = e.touches[0].clientX - e.touches[1].clientX;
        const dy = e.touches[0].clientY - e.touches[1].clientY;
        const dist = Math.hypot(dx, dy);
        const cx = (e.touches[0].clientX + e.touches[1].clientX) / 2;
        const cy = (e.touches[0].clientY + e.touches[1].clientY) / 2;
        setZoomScaleAround(pinchStartScale * (dist / pinchStartDist), cx, cy);
      } else if(e.touches.length === 1 && dragging){
        e.preventDefault();
        zoomPanX = panStartX + (e.touches[0].clientX - dragStartX);
        zoomPanY = panStartY + (e.touches[0].clientY - dragStartY);
        clampPan();
        applyZoomTransform();
      }
    }, { passive: false });

    stage.addEventListener('touchend', (e) => {
      if(dragging){
        dragging = false;
        stage.classList.remove('is-dragging');
      }
      if(e.touches.length < 2) pinchStartDist = 0;

      // Double-tap or 1x horizontal swipe navigation
      if(e.changedTouches.length === 1 && zoomScale <= 1.05){
        const dx = e.changedTouches[0].clientX - touchSwipeStartX;
        const dy = e.changedTouches[0].clientY - touchSwipeStartY;
        if(Math.abs(dx) > 60 && Math.abs(dx) > Math.abs(dy) * 1.4){
          stepZoomLightbox(dx < 0 ? 1 : -1);
        }
      }
    }, { passive: true });
  }

  // ─── Scope Switching & Private Placement Collections ─────────────────────
  async function loadPrivateCollections(forceRefresh = false){
    const select = document.getElementById('sniper-private-source-select');
    if(privateCollectionsCache && !forceRefresh) return privateCollectionsCache;
    try {
      const { data, error } = await rpcWithRetry(() => CP.sb().rpc('get_private_placement_batches_for_sniper'));
      if(error) throw error;
      if(!data || !data.ok) throw new Error(data?.error || 'Could not load private placements');
      privateCollectionsCache = data;

      const totalRec = Number(data.total_recoverable || 0);
      if(!isBatchMode){
        updateTrashBadges(totalRec);
      }

      if(select){
        const curVal = select.value;
        select.innerHTML = '';

        const allOpt = document.createElement('option');
        allOpt.value = 'scope:private_placement';
        allOpt.textContent = `All Private Placements (${Number(data.total_private_properties || 0).toLocaleString()})`;
        select.appendChild(allOpt);

        const batches = Array.isArray(data.batches) ? data.batches : [];
        if(batches.length){
          const grpB = document.createElement('optgroup');
          grpB.label = `Publishing Batches (${batches.length})`;
          batches.forEach(b => {
            const opt = document.createElement('option');
            opt.value = `batch:${b.batch_id}`;
            opt.textContent = `${b.batch_id} · ${b.target_market || 'Batch'} (${b.property_count} props · ${b.photo_count}p)`;
            grpB.appendChild(opt);
          });
          select.appendChild(grpB);
        }

        const shares = Array.isArray(data.shares) ? data.shares : [];
        if(shares.length){
          const grpS = document.createElement('optgroup');
          grpS.label = `Client Magic Links (${shares.length})`;
          shares.forEach(s => {
            const opt = document.createElement('option');
            opt.value = `share_id:${s.share_id}`;
            const label = s.share_alias || s.target_market || s.sample_market || 'Magic Link';
            opt.textContent = `${label} (${s.property_count} props · ${s.photo_count}p)`;
            grpS.appendChild(opt);
          });
          select.appendChild(grpS);
        }

        if(curVal && Array.from(select.options).some(o => o.value === curVal)){
          select.value = curVal;
        }
      }
      return data;
    } catch(err){
      console.warn('[watermark-sniper] Could not load private collections:', err);
      return null;
    }
  }

  function syncPrivatePickerSelection(){
    const select = document.getElementById('sniper-private-source-select');
    if(!select) return;
    if(shareId && Array.from(select.options).some(o => o.value === `share_id:${shareId}`)){
      select.value = `share_id:${shareId}`;
    } else if(batchId && Array.from(select.options).some(o => o.value === `batch:${batchId}`)){
      select.value = `batch:${batchId}`;
    } else if(!isBatchMode && catalogStatus === 'private_placement'){
      select.value = 'scope:private_placement';
    }
  }

  function toggleCatalogFilterControls(showCatalogFilters){
    document.querySelectorAll('.sniper-catalog-only-filter').forEach(el => {
      el.style.display = showCatalogFilters ? '' : 'none';
    });
    const batchWrap = document.getElementById('sniper-batch-prop-wrap');
    if(batchWrap) batchWrap.style.display = showCatalogFilters ? 'none' : '';
    const stageBtn = document.getElementById('sniper-btn-stage-page');
    if(stageBtn) stageBtn.style.display = showCatalogFilters ? '' : 'none';
  }

  function syncModeStripUI(){
    const tabPub = document.getElementById('mode-tab-public');
    const tabPriv = document.getElementById('mode-tab-private');
    const picker = document.getElementById('sniper-private-picker');
    const viewPhotos = document.getElementById('sniper-view-photos-btn');
    const viewHouses = document.getElementById('sniper-view-houses-btn');
    const mqPhotos = document.getElementById('sniper-mq-photos');
    const mqHouses = document.getElementById('sniper-mq-houses');

    if(tabPub) tabPub.classList.toggle('active', sniperMode === 'public');
    if(tabPriv) tabPriv.classList.toggle('active', sniperMode === 'private');
    if(picker) picker.style.display = sniperMode === 'private' ? 'block' : 'none';

    if(viewPhotos) viewPhotos.classList.toggle('active', viewMode === 'photos');
    if(viewHouses) viewHouses.classList.toggle('active', viewMode === 'houses');
    if(mqPhotos) mqPhotos.classList.toggle('active', viewMode === 'photos');
    if(mqHouses) mqHouses.classList.toggle('active', viewMode === 'houses');

    syncMobileHeaderState();
  }

  async function switchSniperMode(mode){
    selectedBatchPropId = '';
    if(mode === 'public'){
      sniperMode = 'public';
      isBatchMode = false;
      batchId = null;
      shareToken = null;
      shareId = null;
      deepLinkPropertyId = null;
      batchScope = null;
      catalogStatus = 'active';
      syncModeStripUI();
      toggleCatalogFilterControls(true);
      if(window.history?.replaceState){
        window.history.replaceState(null, '', '/admin/watermark-sniper.html?scope=public');
      }
      await loadFilterOptions();
      await loadPage(1);
      fetchRecoverableTrash().catch(() => {});
      return;
    }

    sniperMode = 'private';
    isBatchMode = false;
    batchId = null;
    shareToken = null;
    shareId = null;
    deepLinkPropertyId = null;
    catalogStatus = 'private_placement';
    syncModeStripUI();
    await loadPrivateCollections();
    syncPrivatePickerSelection();
    toggleCatalogFilterControls(true);
    if(window.history?.replaceState){
      window.history.replaceState(null, '', '/admin/watermark-sniper.html?scope=private_placement');
    }
    await loadFilterOptions();
    await loadPage(1);
    fetchRecoverableTrash().catch(() => {});
  }

  function setViewMode(nextMode){
    viewMode = nextMode === 'houses' ? 'houses' : 'photos';
    syncModeStripUI();
    if(isBatchMode){
      batchPage = 1;
      batchStreamCount = getBatchChunkSize();
      renderBatchGrid();
    } else {
      renderCatalogGrid({ isCancelled: () => isBatchMode }).then(() => {
        syncStreamFooter();
        setTimeout(ensureStreamFillViewport, 80);
      });
    }
  }

  // ─── Pagination Controls ──────────────────────────────────────────────────
  function updateCatalogPaginationControls(){
    const summaryEl = document.getElementById('sniper-page-summary-bottom');
    if(summaryEl){
      summaryEl.textContent = `Page ${currentPage} of ${totalPages} (${totalProperties.toLocaleString()} listings)`;
    }
    const jumpInput = document.getElementById('sniper-jump-input');
    if(jumpInput){
      jumpInput.max = totalPages;
      jumpInput.value = currentPage;
    }
    syncPaginationButtons(currentPage, totalPages);
    updateMobileStreamBadge();
  }

  function updateBatchPaginationControls(totalItems, itemLabel = 'photos'){
    const summaryEl = document.getElementById('sniper-page-summary-bottom');
    if(summaryEl){
      summaryEl.textContent = `Page ${batchPage} of ${batchTotalPages} (${totalItems.toLocaleString()} ${itemLabel})`;
    }
    const jumpInput = document.getElementById('sniper-jump-input');
    if(jumpInput){
      jumpInput.max = batchTotalPages;
      jumpInput.value = batchPage;
    }
    syncPaginationButtons(batchPage, batchTotalPages);
    updateMobileStreamBadge();
  }

  function syncMobilePager(){
    updateMobileStreamBadge();
  }

  function syncPaginationButtons(page, total){
    const f = document.getElementById('sniper-page-first-bottom');
    const p = document.getElementById('sniper-page-prev-bottom');
    const n = document.getElementById('sniper-page-next-bottom');
    const l = document.getElementById('sniper-page-last-bottom');
    if(f) f.disabled = page <= 1;
    if(p) p.disabled = page <= 1;
    if(n) n.disabled = page >= total;
    if(l) l.disabled = page >= total;

    const container = document.getElementById('sniper-page-numbers-bottom');
    if(!container) return;
    container.innerHTML = '';
    if(total <= 1) return;

    const maxVis = isMobileViewport() ? 3 : 7;
    const pages = [];
    if(total <= maxVis){
      for(let i = 1; i <= total; i++) pages.push(i);
    } else {
      pages.push(1);
      if(page > 3) pages.push('...');
      for(let i = Math.max(2, page - 1); i <= Math.min(total - 1, page + 1); i++){
        if(!pages.includes(i)) pages.push(i);
      }
      if(page < total - 2) pages.push('...');
      if(!pages.includes(total)) pages.push(total);
    }

    pages.forEach(num => {
      if(num === '...'){
        const span = document.createElement('span');
        span.textContent = '…';
        span.style.padding = '0 4px';
        container.appendChild(span);
      } else {
        const btn = document.createElement('button');
        btn.type = 'button';
        btn.className = 'sniper-page-btn' + (num === page ? ' active' : '');
        btn.textContent = num;
        btn.addEventListener('click', () => {
          if(isBatchMode) goToBatchPage(num);
          else loadPage(num);
        });
        container.appendChild(btn);
      }
    });
  }

  function goToBatchPage(targetPage){
    batchPage = Math.max(1, Math.min(batchTotalPages || 1, Number(targetPage) || 1));
    const vp = document.getElementById('sniper-grid-viewport');
    if(vp) vp.scrollTo({ top: 0, behavior: 'auto' });
    renderBatchGrid();
  }

  // ─── 24-Hour Recoverable Trash ────────────────────────────────────────────
  function updateTrashBadges(count){
    ['stat-trash-count', 'sidebar-trash-count'].forEach(id => {
      const el = document.getElementById(id);
      if(el) el.textContent = count;
    });
    const mobBadge = document.getElementById('sniper-mobile-trash-badge');
    if(mobBadge){
      mobBadge.textContent = count;
      mobBadge.style.display = count > 0 ? 'flex' : 'none';
    }
  }

  async function fetchRecoverableTrash(){
    try {
      const { data, error } = await rpcWithRetry(() => CP.sb().rpc('get_recoverable_properties', {
        p_batch_id: isBatchMode ? batchId : null,
        p_share_id: isBatchMode ? shareId : null
      }));
      if(error) throw error;
      if(data && data.ok && Array.isArray(data.items)){
        batchRecoverable = data.items;
        renderTrashList();
      }
    } catch(err){
      console.warn('[watermark-sniper] Could not load 24h trash:', err);
    }
  }

  function renderTrashList(){
    const listEl = document.getElementById('sniper-trash-list');
    const emptyEl = document.getElementById('sniper-empty-trash');
    const count = batchRecoverable.length;
    updateTrashBadges(count);
    if(!listEl) return;

    Array.from(listEl.querySelectorAll('.sniper-trash-card')).forEach(el => el.remove());
    if(count === 0){
      if(emptyEl) emptyEl.style.display = 'flex';
      return;
    }
    if(emptyEl) emptyEl.style.display = 'none';

    const nowMs = Date.now();
    batchRecoverable.forEach(item => {
      const card = document.createElement('div');
      card.className = 'sniper-trash-card';
      const expMs = new Date(item.recovery_expires_at).getTime();
      const secRemaining = Math.max(0, Math.round((expMs - nowMs) / 1000));
      card.innerHTML = `
        <div class="sniper-trash-card-top">
          <div style="min-width:0">
            <div class="sniper-trash-addr">${escSafe(item.address || item.property_id)}</div>
            <div class="sniper-trash-meta">${escSafe(item.city || '')}${item.state ? ', ' + escSafe(item.state) : ''} · ${item.photo_count || 0} photos</div>
          </div>
          <span class="sniper-trash-countdown" data-expires-at="${item.recovery_expires_at}">${formatCountdown(secRemaining)}</span>
        </div>
        <div style="display:flex;justify-content:flex-end">
          <button type="button" class="sniper-btn-restore">Restore Listing</button>
        </div>
      `;
      card.querySelector('.sniper-btn-restore').addEventListener('click', () => {
        executeRestoreProperty(item.recovery_id, item.address || 'listing');
      });
      listEl.appendChild(card);
    });
  }

  function formatCountdown(totalSec){
    if(totalSec <= 0) return 'Expired';
    const hrs = Math.floor(totalSec / 3600);
    const mins = Math.floor((totalSec % 3600) / 60);
    const secs = totalSec % 60;
    return hrs > 0 ? `${hrs}h ${mins}m left` : `${mins}m ${secs}s left`;
  }

  function startTrashTimer(){
    clearInterval(trashCountdownTimer);
    trashCountdownTimer = null;
    const sidebar = document.getElementById('sniper-sidebar');
    if(document.hidden || batchRecoverable.length === 0 || activeSidebarTab !== 'trash' || !sidebar || sidebar.classList.contains('collapsed')){
      return;
    }
    trashCountdownTimer = setInterval(() => {
      const nowMs = Date.now();
      document.querySelectorAll('.sniper-trash-countdown').forEach(el => {
        const expIso = el.dataset.expiresAt;
        if(!expIso) return;
        const sec = Math.max(0, Math.round((new Date(expIso).getTime() - nowMs) / 1000));
        el.textContent = formatCountdown(sec);
      });
    }, 1000);
  }

  async function executeRestoreProperty(recoveryId, address){
    try {
      const { data, error } = await rpcWithRetry(() => CP.sb().rpc('restore_archived_property', { p_recovery_id: recoveryId }), { attempts: 2 });
      if(error) throw error;
      if(!data || !data.ok) throw new Error(data?.error || 'Restore failed');
      privateCollectionsCache = null;
      toastSafe(`Restored ${address}`, 'success', 3000);
      if(isBatchMode){
        await loadBatchMode({ pBatchId: batchId, pShareToken: shareToken, pShareId: shareId, pPropertyId: deepLinkPropertyId, pScope: batchScope });
      } else {
        await fetchRecoverableTrash();
        await loadFilterOptions();
        await loadPage(currentPage, { preserveScroll: true });
      }
    } catch(err){
      toastSafe('Restore failed: ' + (err.message || 'Unknown error'), 'error', 4500);
    }
  }

  // ─── Staging Queue & Bulk Deletion ────────────────────────────────────────
  function toggleStage(property, reason = null){
    const pid = property.id;
    if(queuedProperties.has(pid)){
      queuedProperties.delete(pid);
    } else {
      queuedProperties.set(pid, {
        id: pid,
        address: property.address || 'Listing',
        city: property.city || '',
        state: property.state || '',
        coverUrl: property.cover_url || property.photo_url || property.photos?.[0]?.url || '',
        photoCount: Number(property.photo_count || property.photos?.length || 0),
        reason: reason || (property.photo_count === 0 ? '0 Photos' : 'Staged')
      });
    }
    document.querySelectorAll(`.sniper-card[data-prop-id="${CSS.escape(pid)}"]`).forEach(c => {
      c.classList.toggle('staged', queuedProperties.has(pid));
    });
    renderQueue();
    recalculateSimilarities();
    updateStagePageButtonState();
  }

  function toggleStagePage(){
    if(currentCatalog.length === 0) return;
    const allStaged = currentCatalog.every(p => queuedProperties.has(p.id));
    currentCatalog.forEach(p => {
      if(allStaged && queuedProperties.has(p.id)) toggleStage(p);
      else if(!allStaged && !queuedProperties.has(p.id)) toggleStage(p);
    });
  }

  function updateStagePageButtonState(){
    const btn = document.getElementById('sniper-btn-stage-page');
    const txt = document.getElementById('sniper-stage-page-txt');
    if(!btn || !txt) return;
    if(currentCatalog.length === 0){
      btn.disabled = true;
      txt.textContent = 'Stage Loaded';
      btn.classList.remove('all-staged');
      return;
    }
    btn.disabled = false;
    const allStaged = currentCatalog.every(p => queuedProperties.has(p.id));
    btn.classList.toggle('all-staged', allStaged);
    if(allStaged){
      txt.textContent = 'Unstage Loaded';
    } else {
      txt.textContent = `Stage Loaded (${currentCatalog.length})`;
    }
  }

  function renderQueue(){
    const list = document.getElementById('sniper-queue-list');
    const empty = document.getElementById('sniper-empty-queue');
    const count = queuedProperties.size;

    const statBtn = document.getElementById('sniper-staged-stat');
    const statCnt = document.getElementById('stat-staged-count');
    const sideCnt = document.getElementById('sidebar-queue-count');
    const delCnt = document.getElementById('sniper-del-count');
    const delBtn = document.getElementById('sniper-btn-delete');
    const clrBtn = document.getElementById('sniper-btn-clear');

    if(statBtn) statBtn.style.display = count > 0 ? 'inline-flex' : 'none';
    if(statCnt) statCnt.textContent = count;
    if(sideCnt) sideCnt.textContent = count;
    if(delCnt) delCnt.textContent = count > 0 ? `(${count})` : '';
    if(delBtn) delBtn.disabled = count === 0;
    if(clrBtn) clrBtn.disabled = count === 0;

    const mobBar = document.getElementById('sniper-mobile-staging-bar');
    const mobNum = document.getElementById('sniper-mobile-staged-num');
    if(mobNum) mobNum.textContent = count;
    if(mobBar){
      const sidebar = document.getElementById('sniper-sidebar');
      mobBar.style.display = (isMobileViewport() && count > 0 && (!sidebar || sidebar.classList.contains('collapsed'))) ? 'flex' : 'none';
    }

    if(!list) return;
    Array.from(list.querySelectorAll('.sniper-queue-item')).forEach(el => el.remove());
    if(count === 0){
      if(empty) empty.style.display = 'flex';
      return;
    }
    if(empty) empty.style.display = 'none';

    queuedProperties.forEach(item => {
      const row = document.createElement('div');
      row.className = 'sniper-queue-item';
      row.innerHTML = `
        <div class="sniper-queue-thumb-wrap">
          ${item.coverUrl ? `<img class="sniper-queue-thumb" src="${escSafe(getSmallThumb(item.coverUrl))}" alt="" referrerpolicy="no-referrer">` : ''}
        </div>
        <div class="sniper-queue-meta">
          <div class="sniper-queue-addr">${escSafe(item.address)}</div>
          <div class="sniper-queue-city">${escSafe(item.city)}${item.state ? ', ' + escSafe(item.state) : ''} · ${escSafe(item.reason)}</div>
        </div>
        <button class="sniper-queue-remove-btn" type="button" aria-label="Remove">✕</button>
      `;
      row.querySelector('.sniper-queue-remove-btn').addEventListener('click', () => toggleStage(item));
      list.appendChild(row);
    });
  }

  function clearQueue(){
    queuedProperties.clear();
    document.querySelectorAll('.sniper-card.staged').forEach(el => el.classList.remove('staged'));
    renderQueue();
    recalculateSimilarities();
    updateStagePageButtonState();
  }

  function recalculateSimilarities(){
    const banner = document.getElementById('sniper-priority-banner');
    const prioEl = document.getElementById('sniper-prio-count');
    const matchEl = document.getElementById('sniper-match-count');
    if(!banner) return;

    if(queuedProperties.size === 0 || !similarityPrioritized){
      banner.style.display = 'none';
      return;
    }

    const sigs = new Set();
    queuedProperties.forEach(s => {
      if(s.coverUrl) sigs.add(extractUrlSignature(s.coverUrl));
    });

    const matchedIds = new Set();
    currentImages.forEach(img => {
      if(!queuedProperties.has(img.property_id) && img.urlSignature && sigs.has(img.urlSignature)){
        matchedIds.add(img.property_id);
      }
    });

    if(matchedIds.size > 0){
      banner.style.display = 'flex';
      if(prioEl) prioEl.textContent = `${matchedIds.size} matching listing${matchedIds.size === 1 ? '' : 's'}`;
      if(matchEl) matchEl.textContent = matchedIds.size;
    } else {
      banner.style.display = 'none';
    }
  }

  function stageAllSimilarOnPage(){
    const sigs = new Set();
    queuedProperties.forEach(s => { if(s.coverUrl) sigs.add(extractUrlSignature(s.coverUrl)); });
    let added = 0;
    currentImages.forEach(img => {
      if(!queuedProperties.has(img.property_id) && img.urlSignature && sigs.has(img.urlSignature)){
        const prop = findPropertyById(img.property_id);
        if(prop){
          toggleStage(prop, 'Similar Source');
          added++;
        }
      }
    });
    if(added > 0) toastSafe(`Staged ${added} similar listing${added === 1 ? '' : 's'}`, 'info');
  }

  // ─── System Scan ──────────────────────────────────────────────────────────
  async function runSystemScan(){
    const btn = document.getElementById('sniper-btn-scan');
    if(btn) btn.disabled = true;
    try {
      const { data, error } = await rpcWithRetry(() => CP.sb().rpc('scan_watermark_sniper_system', {
        p_status: catalogStatus
      }), { timeoutMs: 36000 });
      if(error) throw error;
      scannedViolations = Array.isArray(data) ? data : [];
      const badge = document.getElementById('sniper-scan-badge');
      const banner = document.getElementById('sniper-scan-banner');
      const title = document.getElementById('sniper-scan-title');
      const msg = document.getElementById('sniper-scan-msg');
      if(badge){
        badge.textContent = scannedViolations.length;
        badge.style.display = scannedViolations.length > 0 ? 'inline-block' : 'none';
      }
      if(banner && title && msg){
        banner.style.display = 'flex';
        title.textContent = 'Scan Complete:';
        msg.textContent = `Found ${scannedViolations.length} properties with flagged images or missing photos.`;
      }
    } catch(err){
      toastSafe('Scan failed: ' + (err.message || 'Unknown error'), 'error');
    } finally {
      if(btn) btn.disabled = false;
    }
  }

  function stageAllScannedViolations(){
    let added = 0;
    scannedViolations.forEach(v => {
      if(!queuedProperties.has(v.property_id)){
        queuedProperties.set(v.property_id, {
          id: v.property_id,
          address: v.address || v.property_id,
          city: v.city || '',
          state: v.state || '',
          coverUrl: v.flagged_photo_url || '',
          photoCount: Number(v.photo_count || 0),
          reason: v.flag_reason || 'Scan Flag'
        });
        added++;
      }
    });
    document.querySelectorAll('.sniper-card').forEach(c => {
      if(queuedProperties.has(c.dataset.propId)) c.classList.add('staged');
    });
    renderQueue();
    switchSidebarTab('queue');
    if(toggleSidebarRef) toggleSidebarRef(true);
    toastSafe(`Staged ${added} scanned listings`, 'info');
  }

  // ─── Bulk Delete Modal (Staging Queue Only) ───────────────────────────────
  function openDeleteConfirmationModal(){
    const count = queuedProperties.size;
    if(count === 0) return;
    const modal = document.getElementById('sniper-delete-modal');
    const cntEl = document.getElementById('modal-del-count');
    const prevEl = document.getElementById('modal-prop-preview');
    if(!modal) return;
    if(cntEl) cntEl.textContent = count;
    if(prevEl){
      prevEl.innerHTML = '';
      Array.from(queuedProperties.values()).slice(0, 8).forEach(it => {
        const div = document.createElement('div');
        div.textContent = `• ${it.address} (${it.city}, ${it.state})`;
        prevEl.appendChild(div);
      });
    }
    modal.style.display = 'flex';
  }

  function closeDeleteConfirmationModal(){
    const modal = document.getElementById('sniper-delete-modal');
    if(modal) modal.style.display = 'none';
  }

  async function performCascadingDeletion(){
    closeDeleteConfirmationModal();
    const ids = Array.from(queuedProperties.keys());
    if(!ids.length) return;
    setLoading(true, `Deleting ${ids.length} staged listings…`);
    let succeeded = 0;
    try {
      for(const id of ids){
        const { data, error } = await rpcWithRetry(() => CP.sb().rpc('archive_and_delete_property', {
          p_property_id: id,
          p_reason: 'Watermark sniper bulk staging deletion'
        }), { attempts: 2, timeoutMs: 28000 });
        if(!error && data?.ok){
          succeeded++;
          queuedProperties.delete(id);
        }
      }
      renderQueue();
      toastSafe(`Deleted ${succeeded} staged listing${succeeded === 1 ? '' : 's'} (24h restorable)`, 'success', 4000);
      await fetchRecoverableTrash();
      if(isBatchMode){
        await loadBatchMode({ pBatchId: batchId, pShareToken: shareToken, pShareId: shareId, pScope: batchScope });
      } else {
        await loadFilterOptions();
        await loadPage(currentPage);
      }
    } catch(err){
      toastSafe('Bulk deletion failed: ' + (err.message || 'Unknown error'), 'error');
    } finally {
      setLoading(false);
    }
  }

  // ─── Mobile Header & Controls Relocation ──────────────────────────────────
  function syncMobileHeaderState(){
    const scopeTxt = document.getElementById('sniper-mobile-scope-txt');
    const gridBtn = document.getElementById('sniper-mobile-grid-btn');
    const dot = document.getElementById('sniper-mobile-controls-dot');
    const filterDot = document.getElementById('sniper-filter-active-dot');

    if(scopeTxt){
      if(isBatchMode){
        const label = batchId || batchData?.batch_info?.share_alias || 'Batch';
        scopeTxt.textContent = `${label} · ${batchPhotos.length}p`;
      } else {
        const prefix = sniperMode === 'private' ? 'Private' : 'Public';
        scopeTxt.textContent = `${prefix} · ${totalProperties.toLocaleString()}`;
      }
    }

    const hasActiveFilter = Boolean(
      selectedBatchPropId || searchQuery || filterState || filterCity ||
      filterType || filterCompliance !== 'all' || filterDate !== 'all'
    );
    if(dot) dot.style.display = hasActiveFilter ? 'block' : 'none';
    if(filterDot) filterDot.style.display = hasActiveFilter ? 'inline-block' : 'none';

    if(gridBtn){
      const is1Col = currentGridDensity === 'large';
      gridBtn.classList.toggle('active', !is1Col);
      gridBtn.title = is1Col ? 'Switch to 2-column grid' : 'Switch to 1-column large photos';
    }
  }

  function syncMobileControlsPlacement(force = false){
    const isMob = isMobileViewport();
    const layoutChanged = !force && isMob !== lastLayoutIsMobile;
    if(!force && !layoutChanged) return;
    lastLayoutIsMobile = isMob;

    const topbarLeft = document.querySelector('.sniper-topbar-left');
    const mobileScopePill = document.getElementById('sniper-mobile-scope-pill');
    const modeStrip = document.getElementById('sniper-mode-strip');
    const galleryCol = document.getElementById('sniper-gallery-column');
    const mobileQuickBar = document.getElementById('sniper-mobile-quick-bar');
    const toolbarPanel = document.getElementById('sniper-toolbar-panel');
    const mobileBody = document.getElementById('sniper-mobile-controls-body');

    if(isMob){
      if(mobileBody && modeStrip && modeStrip.parentElement !== mobileBody) mobileBody.appendChild(modeStrip);
      if(mobileBody && toolbarPanel && toolbarPanel.parentElement !== mobileBody) mobileBody.appendChild(toolbarPanel);
    } else {
      if(topbarLeft && mobileScopePill && modeStrip && modeStrip.parentElement !== topbarLeft){
        topbarLeft.insertBefore(modeStrip, mobileScopePill);
      }
      if(galleryCol && mobileQuickBar && toolbarPanel && toolbarPanel.parentElement !== galleryCol){
        galleryCol.insertBefore(toolbarPanel, mobileQuickBar);
      }
      if(toggleMobileControlsRef) toggleMobileControlsRef(false);
    }
    syncMobileHeaderState();
    updateLiveMetrics();
    updateStagePageButtonState();
    syncStreamFooter();

    if(layoutChanged){
      if(isBatchMode){
        renderBatchGrid();
      } else if(currentCatalog.length === 0){
        loadPage(1);
      } else {
        streamHasMore = streamOffset < totalProperties;
        syncStreamFooter();
        setTimeout(ensureStreamFillViewport, 100);
      }
    }
  }

  function switchSidebarTab(tabName){
    activeSidebarTab = tabName === 'queue' ? 'queue' : 'trash';
    document.querySelectorAll('.sniper-sidebar-tab').forEach(btn => {
      const cur = btn.dataset.tab === activeSidebarTab;
      btn.classList.toggle('active', cur);
      btn.setAttribute('aria-selected', cur ? 'true' : 'false');
    });
    const paneTrash = document.getElementById('pane-trash');
    const paneQueue = document.getElementById('pane-queue');
    if(paneTrash) paneTrash.style.display = activeSidebarTab === 'trash' ? 'flex' : 'none';
    if(paneQueue) paneQueue.style.display = activeSidebarTab === 'queue' ? 'flex' : 'none';
    startTrashTimer();
  }

  function toggleEdgeContainMode(force){
    const grid = document.getElementById('sniper-grid');
    const btn = document.getElementById('sniper-btn-edge-mode');
    const txt = document.getElementById('sniper-edge-mode-txt');
    if(!grid) return;
    isEdgeContain = force !== undefined ? force : !grid.classList.contains('edge-contain');
    grid.classList.toggle('edge-contain', isEdgeContain);
    if(btn) btn.classList.toggle('active', isEdgeContain);
    if(txt) txt.textContent = isEdgeContain ? 'Uncropped Edges' : 'Fill Grid';
  }

  function setGridDensity(density){
    const grid = document.getElementById('sniper-grid');
    if(!grid) return;
    currentGridDensity = density || 'medium';
    grid.classList.remove('density-compact', 'density-medium', 'density-large');
    grid.classList.add(`density-${currentGridDensity}`);
    document.querySelectorAll('.sniper-density-btn').forEach(b => {
      b.classList.toggle('active', b.dataset.density === currentGridDensity);
    });
    try { localStorage.setItem('sniper_grid_density', currentGridDensity); } catch(_){}
    if(isMobileViewport()){
      const cols = currentGridDensity === 'large' ? 1 : (currentGridDensity === 'compact' ? 3 : 2);
      const cardH = currentGridDensity === 'large' ? 280 : (currentGridDensity === 'compact' ? 105 : 150);
      grid.querySelectorAll('.sniper-chunk[data-collapsed="1"]').forEach(chunk => {
        const cnt = Array.isArray(chunk.__specs) ? chunk.__specs.length : CHUNK_BUCKET_SIZE;
        chunk.style.minHeight = `${Math.max(cardH, Math.ceil(cnt / cols) * (cardH + 8))}px`;
      });
    }
    syncMobileHeaderState();
  }

  function resetAllFilters(){
    filterState = '';
    filterCity = '';
    filterType = '';
    filterDate = 'all';
    filterCompliance = 'all';
    searchQuery = '';
    selectedBatchPropId = '';

    const setVal = (id, v) => { const el = document.getElementById(id); if(el) el.value = v; };
    setVal('sniper-state-select', '');
    populateCitiesDropdown();
    setVal('sniper-city-select', '');
    setVal('sniper-type-select', '');
    setVal('sniper-date-select', 'all');
    setVal('sniper-compliance-select', 'all');
    setVal('sniper-search-input', '');
    setVal('sniper-batch-prop-select', '');
    const clr = document.getElementById('sniper-search-clear');
    if(clr) clr.style.display = 'none';

    syncMobileHeaderState();
    if(isBatchMode){
      batchPage = 1;
      renderBatchGrid();
    } else {
      loadPage(1);
    }
  }

  function toggleBrowserFullscreen(){
    if(!document.fullscreenElement){
      document.documentElement.requestFullscreen?.().catch(() => {});
    } else {
      document.exitFullscreen?.().catch(() => {});
    }
  }

  function toggleZenMode(force){
    const root = document.getElementById('sniper-workspace-root');
    const btn = document.getElementById('sniper-btn-focus');
    if(!root) return;
    const next = force !== undefined ? force : !root.classList.contains('is-zen');
    root.classList.toggle('is-zen', next);
    if(btn) btn.classList.toggle('active', next);
  }

  // ─── Event Wiring ─────────────────────────────────────────────────────────
  function initUI(){
    // 1. Collapsible Filters Bar
    const toggleFiltersBtn = document.getElementById('sniper-btn-toggle-filters');
    const toolbarPanel = document.getElementById('sniper-toolbar-panel');
    if(toggleFiltersBtn && toolbarPanel){
      toggleFiltersBtn.addEventListener('click', () => {
        filtersOpen = !filtersOpen;
        toolbarPanel.classList.toggle('is-collapsed', !filtersOpen);
        toggleFiltersBtn.classList.toggle('active', filtersOpen);
        if(filtersOpen){
          setTimeout(() => document.getElementById('sniper-search-input')?.focus(), 40);
        }
      });
    }

    // 2. Search & Filters
    const searchInput = document.getElementById('sniper-search-input');
    const searchClear = document.getElementById('sniper-search-clear');
    let searchTimer = null;
    if(searchInput){
      searchInput.addEventListener('input', (e) => {
        const val = e.target.value;
        if(searchClear) searchClear.style.display = val ? 'inline-block' : 'none';
        clearTimeout(searchTimer);
        searchTimer = setTimeout(() => {
          searchQuery = val;
          syncMobileHeaderState();
          if(isBatchMode){ batchPage = 1; renderBatchGrid(); }
          else loadPage(1);
        }, 200);
      });
    }
    if(searchClear){
      searchClear.addEventListener('click', () => {
        if(searchInput) searchInput.value = '';
        searchClear.style.display = 'none';
        searchQuery = '';
        syncMobileHeaderState();
        if(isBatchMode){ batchPage = 1; renderBatchGrid(); }
        else loadPage(1);
      });
    }

    document.getElementById('sniper-state-select')?.addEventListener('change', (e) => {
      filterState = e.target.value;
      filterCity = '';
      populateCitiesDropdown();
      syncMobileHeaderState();
      loadPage(1);
    });
    document.getElementById('sniper-city-select')?.addEventListener('change', (e) => {
      filterCity = e.target.value;
      syncMobileHeaderState();
      loadPage(1);
    });
    document.getElementById('sniper-type-select')?.addEventListener('change', (e) => {
      filterType = e.target.value;
      syncMobileHeaderState();
      loadPage(1);
    });
    document.getElementById('sniper-date-select')?.addEventListener('change', (e) => {
      filterDate = e.target.value;
      syncMobileHeaderState();
      loadPage(1);
    });
    document.getElementById('sniper-compliance-select')?.addEventListener('change', (e) => {
      filterCompliance = e.target.value;
      syncMobileHeaderState();
      loadPage(1);
    });
    document.getElementById('sniper-btn-reset-filters')?.addEventListener('click', resetAllFilters);
    document.getElementById('sniper-btn-edge-mode')?.addEventListener('click', () => toggleEdgeContainMode());
    document.getElementById('sniper-btn-stage-page')?.addEventListener('click', toggleStagePage);

    const pageSizeSelect = document.getElementById('sniper-page-size-select');
    if(pageSizeSelect){
      pageSizeSelect.value = String(pageSize);
      pageSizeSelect.addEventListener('change', () => {
        const val = parseInt(pageSizeSelect.value, 10) || 24;
        pageSize = val;
        batchPageSize = val;
        if(isBatchMode){ batchPage = 1; renderBatchGrid(); }
        else loadPage(1);
      });
    }

    // 3. Scope & View Switchers
    document.getElementById('mode-tab-public')?.addEventListener('click', () => switchSniperMode('public'));
    document.getElementById('mode-tab-private')?.addEventListener('click', () => switchSniperMode('private'));
    document.getElementById('sniper-private-source-select')?.addEventListener('change', (e) => {
      const val = e.target.value || '';
      if(isMobileViewport() && toggleMobileControlsRef) toggleMobileControlsRef(false);
      if(val.startsWith('batch:')) loadBatchMode({ pBatchId: val.slice(6) });
      else if(val.startsWith('share_id:')) loadBatchMode({ pShareId: val.slice(9) });
      else switchSniperMode('private');
    });

    document.querySelectorAll('[data-batch-view]').forEach(btn => {
      btn.addEventListener('click', () => setViewMode(btn.dataset.batchView || 'photos'));
    });

    document.getElementById('sniper-batch-prop-select')?.addEventListener('change', (e) => {
      selectedBatchPropId = e.target.value;
      viewMode = 'photos';
      batchPage = 1;
      syncModeStripUI();
      renderBatchGrid();
    });

    // 4. Pagination
    const navGo = (fn) => {
      if(isBatchMode) goToBatchPage(fn(batchPage, batchTotalPages));
      else loadPage(fn(currentPage, totalPages));
    };
    document.getElementById('sniper-page-first-bottom')?.addEventListener('click', () => navGo(() => 1));
    document.getElementById('sniper-page-prev-bottom')?.addEventListener('click', () => navGo(p => p - 1));
    document.getElementById('sniper-page-next-bottom')?.addEventListener('click', () => navGo(p => p + 1));
    document.getElementById('sniper-page-last-bottom')?.addEventListener('click', () => navGo((_, t) => t));
    document.getElementById('sniper-mq-prev')?.addEventListener('click', () => navGo(p => p - 1));
    document.getElementById('sniper-mq-next')?.addEventListener('click', () => navGo(p => p + 1));

    const handleJump = () => {
      const inp = document.getElementById('sniper-jump-input');
      const maxP = isBatchMode ? batchTotalPages : totalPages;
      const p = parseInt(inp?.value, 10);
      if(!isNaN(p) && p >= 1 && p <= maxP){
        if(isBatchMode) goToBatchPage(p);
        else loadPage(p);
      }
    };
    document.getElementById('sniper-jump-btn')?.addEventListener('click', handleJump);
    document.getElementById('sniper-jump-input')?.addEventListener('keydown', (e) => {
      if(e.key === 'Enter') handleJump();
    });

    // 5. Scroll To Top, Delegated Grid Actions, Continuous Infinite Stream & Dismiss Touch Hover Dock
    const gridEl = document.getElementById('sniper-grid');
    const gridViewport = document.getElementById('sniper-grid-viewport');
    const scrollTopBtn = document.getElementById('sniper-scroll-top-btn');
    const streamLoadBtn = document.getElementById('sniper-stream-load-btn');
    const streamSentinel = document.getElementById('sniper-stream-sentinel');

    if(gridEl){
      let longPressTimer = null;
      let longPressTriggered = false;
      let longPressCard = null;

      const cancelLongPress = () => {
        clearTimeout(longPressTimer);
        longPressTimer = null;
      };

      gridEl.addEventListener('touchstart', (e) => {
        if(e.touches.length !== 1) return;
        const mediaWrap = e.target.closest('.sniper-card-media-wrap');
        const card = mediaWrap?.closest('.sniper-card');
        if(!mediaWrap || !card || card.dataset.hasPhoto !== '1') return;
        longPressTriggered = false;
        longPressCard = card;
        cancelLongPress();
        longPressTimer = setTimeout(() => {
          longPressTriggered = true;
          clearActiveHoverCard(card);
          const willReveal = !card.classList.contains('is-hover-revealed');
          card.classList.toggle('is-hover-revealed', willReveal);
          activeHoverCard = willReveal ? card : null;
          try { if(navigator.vibrate) navigator.vibrate(12); } catch(_){}
        }, 380);
      }, { passive: true });

      gridEl.addEventListener('touchmove', cancelLongPress, { passive: true });
      gridEl.addEventListener('touchcancel', cancelLongPress, { passive: true });
      gridEl.addEventListener('touchend', cancelLongPress, { passive: true });

      gridEl.addEventListener('click', (e) => {
        const card = e.target.closest('.sniper-card');
        if(!card) return;
        const propId = card.dataset.propId;
        const photoId = card.dataset.photoId;
        const prop = findPropertyById(propId);

        const retryBtn = e.target.closest('.sniper-error-retry-btn');
        if(retryBtn){
          e.stopPropagation();
          const img = card.querySelector('img.sniper-card-img');
          const mediaWrap = card.querySelector('.sniper-card-media-wrap');
          const fallback = card.querySelector('.sniper-error-fallback');
          if(img){
            img.dataset.sniperAttempts = '0';
            delete img.dataset.sniperQueued;
            if(fallback) fallback.style.display = 'none';
            if(mediaWrap) mediaWrap.classList.add('is-loading');
            SniperImageQueue.enqueue(img, true, card);
          }
          return;
        }

        const stageBtn = e.target.closest('.sniper-card-stage-btn');
        if(stageBtn){
          e.stopPropagation();
          if(prop) toggleStage(prop);
          return;
        }

        const photosPillBtn = e.target.closest('.sniper-act-btn.listing-photos');
        if(photosPillBtn){
          e.stopPropagation();
          if(isBatchMode){
            isolateBatchProperty(propId);
          } else {
            const photo = findPhotoById(photoId, propId);
            if(photo) openZoomLightbox(photo, prop);
          }
          return;
        }

        const delPhotoBtn = e.target.closest('.sniper-act-btn.photo-del');
        if(delPhotoBtn){
          e.stopPropagation();
          const photo = findPhotoById(photoId, propId);
          if(photo) deleteSinglePhotoInstant(photo, card);
          return;
        }

        const delListingBtn = e.target.closest('.sniper-act-btn.listing-del');
        if(delListingBtn){
          e.stopPropagation();
          deleteEntireListingInstant(prop || { id: propId, photo_count: Number(card.dataset.photoCount || 1) }, card);
          return;
        }



        const mediaWrap = e.target.closest('.sniper-card-media-wrap');
        if(mediaWrap){
          e.stopPropagation();
          if(card.dataset.hasPhoto !== '1') return;
          if(longPressTriggered && longPressCard === card){
            longPressTriggered = false;
            longPressCard = null;
            return;
          }
          longPressTriggered = false;
          longPressCard = null;
          if(card.classList.contains('is-hover-revealed')){
            card.classList.remove('is-hover-revealed');
            if(activeHoverCard === card) activeHoverCard = null;
            return;
          }
          const photo = findPhotoById(photoId, propId);
          if(photo) openZoomLightbox(photo, prop);
        }
      });
    }

    document.addEventListener('visibilitychange', () => {
      queuePaused = Boolean(document.hidden);
      if(!queuePaused){
        SniperImageQueue.reprioritize();
        SniperImageQueue.pump();
        scheduleLookAheadPrefetch(60);
      }
      startTrashTimer();
    });

    if(streamLoadBtn){
      streamLoadBtn.addEventListener('click', () => {
        streamLastError = false;
        if(isBatchMode) appendNextBatchChunk();
        else appendNextCatalogChunk();
      });
    }

    if(gridViewport){
      gridViewport.addEventListener('scroll', () => {
        clearActiveHoverCard();
        if(scrollTickPending) return;
        scrollTickPending = true;
        requestAnimationFrame(() => {
          scrollTickPending = false;
          if(scrollTopBtn) scrollTopBtn.style.display = gridViewport.scrollTop > 360 ? 'inline-flex' : 'none';
          SniperImageQueue.reprioritize();
          scheduleLookAheadPrefetch(80);
          const threshold = isMobileViewport() ? 1200 : 1400;
          if((gridViewport.scrollHeight - gridViewport.scrollTop - gridViewport.clientHeight) < threshold){
            if(isBatchMode) appendNextBatchChunk();
            else if(streamHasMore && !isAppendingChunk && !streamLastError) appendNextCatalogChunk();
          }
        });
      }, { passive: true });
      gridViewport.addEventListener('click', () => {
        clearActiveHoverCard();
      });
      if(scrollTopBtn){
        scrollTopBtn.addEventListener('click', () => {
          gridViewport.scrollTo({ top: 0, behavior: isMobileViewport() ? 'auto' : 'smooth' });
        });
      }
    }

    if(streamSentinel && 'IntersectionObserver' in window){
      if(streamSentinelObserver) streamSentinelObserver.disconnect();
      streamSentinelObserver = new IntersectionObserver((entries) => {
        if(entries.some(e => e.isIntersecting)){
          if(isBatchMode) appendNextBatchChunk();
          else if(streamHasMore && !isAppendingChunk && !streamLastError) appendNextCatalogChunk();
        }
      }, {
        root: gridViewport || null,
        rootMargin: isMobileViewport() ? '1300px 0px' : '1500px 0px',
        threshold: 0.01
      });
      streamSentinelObserver.observe(streamSentinel);
    }

    // 6. Scan, Trash, Staging & Modals
    document.getElementById('sniper-btn-scan')?.addEventListener('click', runSystemScan);
    document.getElementById('sniper-mobile-scan-btn')?.addEventListener('click', runSystemScan);
    document.getElementById('sniper-btn-stage-scan-flagged')?.addEventListener('click', stageAllScannedViolations);
    document.getElementById('sniper-btn-dismiss-scan')?.addEventListener('click', () => {
      const b = document.getElementById('sniper-scan-banner');
      if(b) b.style.display = 'none';
    });
    document.getElementById('sniper-btn-stage-matches')?.addEventListener('click', stageAllSimilarOnPage);
    document.getElementById('sniper-btn-reset-prio')?.addEventListener('click', () => {
      similarityPrioritized = false;
      const b = document.getElementById('sniper-priority-banner');
      if(b) b.style.display = 'none';
    });

    document.getElementById('sniper-btn-delete')?.addEventListener('click', openDeleteConfirmationModal);
    document.getElementById('sniper-btn-clear')?.addEventListener('click', clearQueue);
    document.getElementById('sniper-btn-modal-confirm')?.addEventListener('click', performCascadingDeletion);
    document.getElementById('sniper-btn-modal-cancel')?.addEventListener('click', closeDeleteConfirmationModal);
    document.getElementById('sniper-modal-close-btn')?.addEventListener('click', closeDeleteConfirmationModal);

    // 7. Grid Density (Default to Medium on Desktop, Large 1-Col Showcase on Mobile)
    document.querySelectorAll('.sniper-density-btn').forEach(btn => {
      btn.addEventListener('click', () => setGridDensity(btn.dataset.density || 'medium'));
    });
    const savedDensity = localStorage.getItem('sniper_grid_density');
    setGridDensity(savedDensity || (isMobileViewport() ? 'large' : 'medium'));
    toggleEdgeContainMode(true);

    // 8. Drawer (24h Trash / Staging)
    function toggleSidebar(forceOpen){
      const sidebar = document.getElementById('sniper-sidebar');
      const backdrop = document.getElementById('sniper-mobile-backdrop');
      if(!sidebar) return;
      const shouldOpen = forceOpen !== undefined ? forceOpen : sidebar.classList.contains('collapsed');
      sidebar.classList.toggle('collapsed', !shouldOpen);
      if(backdrop) backdrop.classList.toggle('visible', shouldOpen && isMobileViewport());
      if(shouldOpen && isMobileViewport() && toggleMobileControlsRef) toggleMobileControlsRef(false);
      startTrashTimer();
      renderQueue();
    }
    toggleSidebarRef = toggleSidebar;

    document.getElementById('sniper-trash-stat')?.addEventListener('click', () => {
      switchSidebarTab('trash');
      toggleSidebar();
    });
    document.getElementById('sniper-staged-stat')?.addEventListener('click', () => {
      switchSidebarTab('queue');
      toggleSidebar(true);
    });
    document.getElementById('tab-btn-trash')?.addEventListener('click', () => switchSidebarTab('trash'));
    document.getElementById('tab-btn-queue')?.addEventListener('click', () => switchSidebarTab('queue'));
    document.getElementById('sniper-sidebar-close-btn')?.addEventListener('click', () => toggleSidebar(false));
    document.getElementById('sniper-mobile-backdrop')?.addEventListener('click', () => toggleSidebar(false));
    document.getElementById('sniper-sidebar-handle')?.addEventListener('click', () => toggleSidebar(false));

    // 9. Mobile Controls Sheet
    function toggleMobileControlsSheet(forceOpen){
      const sheet = document.getElementById('sniper-mobile-controls-sheet');
      const backdrop = document.getElementById('sniper-mobile-controls-backdrop');
      if(!sheet) return;
      const open = forceOpen !== undefined ? forceOpen : !sheet.classList.contains('open');
      sheet.classList.toggle('open', open);
      sheet.setAttribute('aria-hidden', open ? 'false' : 'true');
      if(backdrop) backdrop.classList.toggle('visible', open);
      if(open) toggleSidebar(false);
    }
    toggleMobileControlsRef = toggleMobileControlsSheet;

    syncMobileControlsPlacement(true);
    window.addEventListener('resize', () => syncMobileControlsPlacement(false), { passive: true });
    document.getElementById('sniper-mobile-scope-pill')?.addEventListener('click', () => toggleMobileControlsSheet());
    document.getElementById('sniper-mobile-controls-btn')?.addEventListener('click', () => toggleMobileControlsSheet());
    ['sniper-mobile-controls-backdrop', 'sniper-mobile-controls-close', 'sniper-mobile-controls-done', 'sniper-mobile-controls-handle'].forEach(id => {
      document.getElementById(id)?.addEventListener('click', () => toggleMobileControlsSheet(false));
    });
    document.getElementById('sniper-mobile-grid-btn')?.addEventListener('click', () => {
      setGridDensity(currentGridDensity === 'large' ? 'medium' : 'large');
    });
    document.getElementById('sniper-mobile-trash-btn')?.addEventListener('click', () => {
      switchSidebarTab(queuedProperties.size > 0 && batchRecoverable.length === 0 ? 'queue' : 'trash');
      toggleSidebar(true);
    });
    document.getElementById('sniper-mobile-staging-review')?.addEventListener('click', () => {
      switchSidebarTab('queue');
      toggleSidebar(true);
    });
    document.getElementById('sniper-mobile-staging-delete')?.addEventListener('click', openDeleteConfirmationModal);

    // 10. Zen Mode, Browser Fullscreen & Shortcuts
    document.getElementById('sniper-btn-focus')?.addEventListener('click', () => toggleZenMode());
    document.getElementById('sniper-exit-zen-btn')?.addEventListener('click', () => toggleZenMode(false));
    document.getElementById('sniper-btn-fullscreen')?.addEventListener('click', toggleBrowserFullscreen);
    document.addEventListener('fullscreenchange', () => {
      document.getElementById('sniper-btn-fullscreen')?.classList.toggle('active', Boolean(document.fullscreenElement));
    });

    const shortcutsModal = document.getElementById('sniper-shortcuts-modal');
    document.getElementById('sniper-btn-shortcuts')?.addEventListener('click', () => {
      if(shortcutsModal) shortcutsModal.style.display = 'flex';
    });
    document.getElementById('sniper-shortcuts-close-btn')?.addEventListener('click', () => {
      if(shortcutsModal) shortcutsModal.style.display = 'none';
    });

    // 11. Deep Edge Zoom Lightbox Controls
    initZoomStageInteractions();
    document.getElementById('zoom-btn-close')?.addEventListener('click', closeZoomLightbox);
    document.getElementById('zoom-btn-prev')?.addEventListener('click', () => stepZoomLightbox(-1));
    document.getElementById('zoom-btn-next')?.addEventListener('click', () => stepZoomLightbox(1));
    document.getElementById('zoom-mob-prev')?.addEventListener('click', () => stepZoomLightbox(-1));
    document.getElementById('zoom-mob-next')?.addEventListener('click', () => stepZoomLightbox(1));

    document.querySelectorAll('[data-zoom-preset]').forEach(btn => {
      btn.addEventListener('click', () => jumpToZoomPreset(btn.dataset.zoomPreset || 'fit'));
    });

    document.getElementById('zoom-btn-in')?.addEventListener('click', () => setZoomScaleAround(zoomScale * 1.4));
    document.getElementById('zoom-btn-out')?.addEventListener('click', () => setZoomScaleAround(zoomScale / 1.4));
    document.getElementById('zoom-range-slider')?.addEventListener('input', (e) => {
      setZoomScaleAround(parseFloat(e.target.value) || 1);
    });
    document.getElementById('zoom-btn-edge-boost')?.addEventListener('click', () => toggleEdgeBoost());
    document.getElementById('zoom-mobile-edge-boost')?.addEventListener('click', () => toggleEdgeBoost());
    document.getElementById('zoom-btn-details')?.addEventListener('click', () => toggleZoomDetailsPopover());
    document.getElementById('zoom-btn-isolate-house')?.addEventListener('click', () => {
      if(zoomActiveProperty){
        const pid = zoomActiveProperty.id;
        closeZoomLightbox();
        isolateBatchProperty(pid);
      }
    });

    const zoomDelPhoto = () => {
      if(zoomActivePhoto) deleteSinglePhotoInstant(zoomActivePhoto);
    };
    const zoomDelListing = () => {
      if(zoomActiveProperty || zoomActivePhoto){
        deleteEntireListingInstant(zoomActiveProperty || { id: zoomActivePhoto.property_id });
      }
    };
    document.getElementById('zoom-btn-delete-photo')?.addEventListener('click', zoomDelPhoto);
    document.getElementById('zoom-mob-delete-photo')?.addEventListener('click', zoomDelPhoto);
    document.getElementById('zoom-btn-delete-listing')?.addEventListener('click', zoomDelListing);
    document.getElementById('zoom-mob-delete-listing')?.addEventListener('click', zoomDelListing);

    // 12. Keyboard Shortcuts
    window.addEventListener('keydown', (e) => {
      if(['INPUT', 'SELECT', 'TEXTAREA'].includes(e.target.tagName)){
        if(e.key === 'Escape') e.target.blur();
        return;
      }

      if(zoomOpen){
        if(e.key === 'Escape'){ closeZoomLightbox(); return; }
        if(e.key === 'ArrowLeft'){ e.preventDefault(); stepZoomLightbox(-1); return; }
        if(e.key === 'ArrowRight'){ e.preventDefault(); stepZoomLightbox(1); return; }
        if(e.key === '0'){ jumpToZoomPreset('fit'); return; }
        if(e.key === 'q' || e.key === 'Q'){ jumpToZoomPreset('tl'); return; }
        if(e.key === 'e' || e.key === 'E'){ jumpToZoomPreset('tr'); return; }
        if(e.key === 'a' || e.key === 'A'){ jumpToZoomPreset('bl'); return; }
        if(e.key === 'd' || e.key === 'D'){ jumpToZoomPreset('br'); return; }
        if(e.key === 'c' || e.key === 'C'){ jumpToZoomPreset('center'); return; }
        if(e.key === 'b' || e.key === 'B'){ toggleEdgeBoost(); return; }
        if(e.key === '+' || e.key === '='){ setZoomScaleAround(zoomScale * 1.35); return; }
        if(e.key === '-' || e.key === '_'){ setZoomScaleAround(zoomScale / 1.35); return; }
        if(e.key === 'Delete'){
          e.preventDefault();
          if(e.shiftKey) zoomDelListing();
          else zoomDelPhoto();
          return;
        }
        return;
      }

      if(e.key === '1'){
        setGridDensity('compact');
      } else if(e.key === '2'){
        setGridDensity('medium');
      } else if(e.key === '3'){
        setGridDensity('large');
      } else if(e.key === 'f' || e.key === 'F'){
        e.preventDefault();
        toggleBrowserFullscreen();
      } else if(e.key === 'z' || e.key === 'Z'){
        e.preventDefault();
        toggleZenMode();
      } else if(e.key === 's' || e.key === 'S'){
        e.preventDefault();
        toggleSidebar();
      } else if(e.key === '/'){
        e.preventDefault();
        filtersOpen = true;
        document.getElementById('sniper-toolbar-panel')?.classList.remove('is-collapsed');
        document.getElementById('sniper-btn-toggle-filters')?.classList.add('active');
        document.getElementById('sniper-search-input')?.focus();
      } else if(e.key === '?'){
        if(shortcutsModal) shortcutsModal.style.display = 'flex';
      } else if(e.key === 'Escape'){
        closeDeleteConfirmationModal();
        if(shortcutsModal) shortcutsModal.style.display = 'none';
        toggleMobileControlsSheet(false);
        toggleSidebar(false);
      }
    });
  }

  // ─── URL Scope Router & Boot ──────────────────────────────────────────────
  function parseSniperRoute(){
    const urlParams = new URLSearchParams(window.location.search);
    const hashStr = window.location.hash.replace(/^#/, '');
    const hashParams = new URLSearchParams(hashStr);
    return {
      urlParams,
      paramShare: urlParams.get('share') || hashParams.get('share') || (hashStr.startsWith('share=') ? hashStr.slice(6) : null),
      paramShareId: urlParams.get('share_id') || hashParams.get('share_id') || null,
      paramBatch: urlParams.get('batch') || hashParams.get('batch') || (hashStr.startsWith('batch=') ? hashStr.slice(6) : null),
      paramPropertyId: urlParams.get('property_id') || hashParams.get('property_id') || null,
      paramScope: urlParams.get('scope') || hashParams.get('scope') || null,
      paramTab: urlParams.get('tab') || hashParams.get('tab') || null
    };
  }

  async function boot(){
    await waitReady(12000);
    S = window.AdminShell || window.CPShell;

    try {
      if(window.CP && CP.Auth && typeof CP.Auth.isAdmin === 'function'){
        cachedIsAdmin = await CP.Auth.isAdmin().catch(() => false);
      }
    } catch(_){}

    initUI();

    if(!cachedIsAdmin){
      const returnTo = encodeURIComponent(window.location.pathname + window.location.search + window.location.hash);
      const grid = document.getElementById('sniper-grid');
      if(grid){
        grid.innerHTML = `
          <div style="grid-column:1/-1;display:flex;flex-direction:column;align-items:center;justify-content:center;padding:64px 20px;text-align:center;color:var(--sniper-text-muted);">
            <h2 style="font-size:1.1rem;color:var(--sniper-text);margin:0 0 8px;">Admin Sign-In Required</h2>
            <p style="font-size:0.84rem;max-width:380px;margin:0 0 18px;">Sign in as an administrator to use Watermark Sniper.</p>
            <a href="/admin/login.html?returnTo=${returnTo}" style="padding:10px 18px;background:var(--sniper-primary);color:#fff;border-radius:8px;font-size:0.84rem;font-weight:700;text-decoration:none;">Sign In to Admin Console →</a>
          </div>
        `;
      }
      const statTotal = document.getElementById('stat-total-catalog');
      if(statTotal) statTotal.textContent = 'Sign-In Required';
      return;
    }

    // Attempt full browser fullscreen automatically when permitted by client
    try {
      if(!document.fullscreenElement && document.documentElement.requestFullscreen){
        document.documentElement.requestFullscreen().catch(() => {});
      }
    } catch(_){}

    window.addEventListener('offline', () => {
      scheduleBadgeRefresh();
    });

        window.addEventListener('online', () => {
      // 1. Recover any images that dropped during poor connectivity
      const imgs = Array.from(failedSniperImages);
      failedSniperImages.clear();
      imgs.forEach(img => {
        if(!img || !document.body.contains(img) || img.classList.contains('is-loaded')) return;
        img.dataset.sniperAttempts = '0';
        delete img.dataset.sniperQueued;
        const wrap = img.closest('.sniper-card-media-wrap');
        if(wrap) wrap.classList.add('is-loading');
        if(img.nextElementSibling) img.nextElementSibling.style.display = 'none';
        SniperImageQueue.enqueue(img, true, img.closest('.sniper-card'), { skipPump: true });
      });
      SniperImageQueue.reprioritize();
      SniperImageQueue.pump();
      scheduleLookAheadPrefetch(50);
      scheduleBadgeRefresh();

      // 2. Resume paused continuous stream or empty initial catalog/batch
      if(isBatchMode){
        if(batchProperties.length === 0){
          loadBatchMode({ pBatchId: batchId, pShareToken: shareToken, pShareId: shareId, pPropertyId: deepLinkPropertyId, pScope: batchScope, forceRefresh: true });
        }
      } else {
        if(currentCatalog.length === 0){
          loadPage(currentPage, { forceRefresh: true });
        } else if(streamLastError && streamHasMore){
          streamLastError = false;
          appendNextCatalogChunk();
        }
      }
    });

    try {
      const conn = navigator.connection || navigator.mozConnection || navigator.webkitConnection;
      if(conn && typeof conn.addEventListener === 'function'){
        conn.addEventListener('change', () => {
          scheduleLookAheadPrefetch(80);
          SniperImageQueue.pump();
          scheduleBadgeRefresh();
        });
      }
    } catch(_){}

    window.addEventListener('hashchange', () => {
      const r = parseSniperRoute();
      if(r.paramShare || r.paramBatch || r.paramShareId){
        loadBatchMode({
          pBatchId: r.paramBatch,
          pShareToken: r.paramShare,
          pShareId: r.paramShareId,
          pPropertyId: r.paramPropertyId,
          pScope: r.paramScope,
          autoOpenTab: r.paramTab
        });
      }
    });

    const route = parseSniperRoute();
    const { urlParams, paramShare, paramShareId, paramBatch, paramPropertyId, paramScope, paramTab } = route;

    loadPrivateCollections().catch(() => {});

    if(paramShare || paramShareId || paramBatch || paramPropertyId){
      await loadBatchMode({
        pBatchId: paramBatch,
        pShareToken: paramShare,
        pShareId: paramShareId,
        pPropertyId: paramPropertyId,
        pScope: paramScope,
        autoOpenTab: paramTab
      });
      return;
    }

    if(paramScope === 'private_placement'){
      sniperMode = 'private';
      catalogStatus = 'private_placement';
    } else {
      sniperMode = 'public';
      catalogStatus = 'active';
    }

    syncModeStripUI();
    toggleCatalogFilterControls(true);
    await loadFilterOptions();

    if(urlParams.has('state')){
      filterState = urlParams.get('state');
      const el = document.getElementById('sniper-state-select');
      if(el) el.value = filterState;
      populateCitiesDropdown();
    }
    if(urlParams.has('city')){
      filterCity = urlParams.get('city');
      const el = document.getElementById('sniper-city-select');
      if(el) el.value = filterCity;
    }
    if(urlParams.has('type')){
      filterType = urlParams.get('type');
      const el = document.getElementById('sniper-type-select');
      if(el) el.value = filterType;
    }
    if(urlParams.has('compliance')){
      filterCompliance = urlParams.get('compliance');
      const el = document.getElementById('sniper-compliance-select');
      if(el) el.value = filterCompliance;
    }
    if(urlParams.has('search')){
      searchQuery = urlParams.get('search');
      const el = document.getElementById('sniper-search-input');
      if(el) el.value = searchQuery;
    }

    await loadPage(1);
    fetchRecoverableTrash().catch(() => {});

    if(paramTab){
      switchSidebarTab(paramTab);
      if(toggleSidebarRef) toggleSidebarRef(true);
    }
  }

  if(document.readyState !== 'loading'){
    boot();
  } else {
    document.addEventListener('DOMContentLoaded', boot);
  }
})();
