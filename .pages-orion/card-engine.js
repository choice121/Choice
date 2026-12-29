// ============================================================
// Choice Properties — Search-Card Quick-Save & Hydration Engine
// GENERATED FILE — DO NOT EDIT DIRECTLY.
// Edit src/extractors/shared-card-engine.js and run:
//   node scripts/build-extractors.js
// ============================================================
// ============================================================
// Choice Properties — Canonical Search-Card & Favorites Quick-Save
// High-Speed Adaptive Zero-Tab Hydration + Micro-Batch Engine
// ============================================================
// Compiled to chrome-extension/card-engine.js and
// .pages-orion/card-engine.js via scripts/build-extractors.js.
// ============================================================
(function (global) {
  'use strict';

  var DEFAULT_SETTINGS = {
    offlineQueue: true,
    autoSkipForSale: true,
    autoSkipDuplicates: true,
    autoSkipProhibited: true,
    autoUnheartAfterSave: true,
    mobileLiteMode: false,
    bgTabFallback: false
  };

  var HUD_POS_KEY = 'cp_search_hud_pos_v1';
  var UNHEART_TEMPLATE_KEY = 'cp_zillow_unheart_tpl_v1';
  var MAX_BATCH_CHUNK_ITEMS = 10;
  var MAX_BATCH_CHUNK_BYTES = 1400 * 1024;

  function createEngine() {
    var ctx = null;
    var active = false;

    function isMobileTouchEnv() {
      if (ctx && typeof ctx.IS_MOBILE === 'boolean' && ctx.IS_MOBILE) return true;
      try {
        var ua = (typeof navigator !== 'undefined' && navigator.userAgent) || '';
        if (/iPhone|iPad|iPod|Android/i.test(ua)) return true;
        if (/Macintosh/i.test(ua) && (navigator.maxTouchPoints || 0) > 1) return true;
      } catch (_) {}
      return false;
    }

    function defaultSettingsForEnv() {
      return Object.assign({}, DEFAULT_SETTINGS, {
        mobileLiteMode: isMobileTouchEnv()
      });
    }

    var settings = defaultSettingsForEnv();
    var prohibitedProfiles = [];
    var prohibitedFetchedAt = 0;
    var batchCheckCache = {}; // key: `${scopeKey}:${zpid}` -> result
    var cardRecords = new Map(); // zpid -> record
    var selectedZpids = new Set();
    var failedRecords = new Map(); // zpid -> { zpid, title, reason }
    var hdpCache = {}; // zpid -> extracted HDP payload
    var queue = [];
    var pendingBatch = []; // { zpid, rec, payload, warnings }
    var batchFlushTimer = null;
    var batchFlushPromise = Promise.resolve();
    var activeWorkers = 0;
    var queueStopped = false;
    var last429Until = 0;
    var adaptiveConcurrency = 4;
    var cleanSuccessStreak = 0;
    var stats = { totalQueued: 0, completed: 0, saved: 0, skipped: 0, failed: 0, cleared: 0, failedUnheart: 0, dualListed: 0, missingDetail: 0 };
    var hudEl = null;
    var hudMinimized = true;
    var hudActiveMode = 'saver';
    var hudDragCleanup = null;
    var hudEscListener = null;
    var scanTimer = null;
    var mutationObserver = null;
    var intersectionObserver = null;
    var favUrlPollTimer = null;
    var lastObservedHref = '';
    var discoveredQueryIds = { hdp: null, scannedAt: 0 };
    var localSessionState = {};
    var bgTabLock = Promise.resolve();

    // Watermark Sniper HUD state (lazy-mounted on first open)
    var SNIPER_FLAGS_KEY = 'cp_sniper_flags_v1';
    var SNIPER_ZOOM_MODES = ['fit', 'tl', 'tr', 'bl', 'br'];
    var SNIPER_ZOOM_LABELS = { fit: 'Fit', tl: 'TL 2×', tr: 'TR 2×', bl: 'BL 2×', br: 'BR 2×' };
    var sniperMounted = false;
    var sniperZpid = '';
    var sniperIndex = 0;
    var sniperZoomIdx = 0;
    var sniperGuidesOn = true;
    var sniperFeedbackTimer = null;

    // Favorites discovery & unheart state
    var isFavoritesMode = false;
    var reportedFavoritesTotal = null;
    var verifiedFavoritesRemaining = null;
    var favoritesTotalPages = 1;
    var favoritesDiscovering = false;
    var favoritesDiscoveryPromise = null;
    var favoritesDiscoveredForUrl = '';
    var zillowNetTapInjected = false;
    var zillowNetTapListenerAttached = false;
    var capturedUnheartTemplate = null;
    var unheartTemplateWaiters = [];
    var pendingUnheartSet = new Set();
    var failedUnheartRecords = new Map(); // zpid -> { zpid, title, reason }
    var unheartedRecently = new Map(); // zpid -> expiresAt
    var isClearingFavorites = false;
    var clearProgressDone = 0;
    var clearProgressTotal = 0;
    var clearConfirmArmedUntil = 0;
    var clearConfirmResetTimer = null;
    var hudToastTimer = null;
    var activeBgJobMap = new Map(); // zpid -> bgJobDescriptor
    var bgLifecycleAttached = false;
    var lastBgHeartbeatAt = 0;

    function sleep(ms) {
      return new Promise(function (resolve) { setTimeout(resolve, ms); });
    }

    function jitterMs(minMs, maxMs) {
      return Math.floor(minMs + Math.random() * (maxMs - minMs));
    }

    function getBaseConcurrency() {
      return (ctx && ctx.IS_MOBILE) ? 2 : 4;
    }

    function getScopeKey() {
      var def = ctx && ctx.getDefaultFolder ? ctx.getDefaultFolder() : null;
      if (def && (def.is_disposable_batch || def.batch_id)) {
        return 'batch:' + String(def.batch_id || def.name || '');
      }
      if (def && def.id) return 'folder:' + String(def.id);
      return 'inbox';
    }

    function escapeHtml(v) {
      if (ctx && ctx.escapeHtml) return ctx.escapeHtml(v);
      return String(v == null ? '' : v).replace(/[&<>"']/g, function (c) {
        return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c];
      });
    }

    async function sendBg(msg, timeoutMs) {
      if (!ctx || !ctx.sendRuntimeMessage) return null;
      return ctx.sendRuntimeMessage(msg, timeoutMs || 15000);
    }

    function isLiteMode() {
      return Boolean(settings.mobileLiteMode);
    }

    function applyLiteModeClasses() {
      var lite = isLiteMode();
      try {
        if (typeof document !== 'undefined' && document.documentElement) {
          document.documentElement.classList.toggle('cp-ext-lite-mode', lite);
        }
        if (hudEl) {
          hudEl.classList.toggle('cp-lite-mode', lite);
        }
      } catch (_) {}
    }

    async function loadSettings() {
      var base = defaultSettingsForEnv();
      try {
        var res = await sendBg({ type: 'GET_CARD_SETTINGS' }, 3000);
        if (res && res.ok && res.settings) {
          settings = Object.assign(base, res.settings);
          if (typeof res.settings.mobileLiteMode !== 'boolean') {
            settings.mobileLiteMode = isMobileTouchEnv();
          }
          if (typeof res.settings.autoUnheartAfterSave !== 'boolean') {
            settings.autoUnheartAfterSave = true;
          }
          applyLiteModeClasses();
          return;
        }
      } catch (_) {}
      try {
        var raw = localStorage.getItem('cp_card_settings_v1');
        if (raw) {
          var parsed = JSON.parse(raw);
          settings = Object.assign(base, parsed);
          if (typeof parsed.mobileLiteMode !== 'boolean') {
            settings.mobileLiteMode = isMobileTouchEnv();
          }
          if (typeof parsed.autoUnheartAfterSave !== 'boolean') {
            settings.autoUnheartAfterSave = true;
          }
        }
      } catch (_) {}
      applyLiteModeClasses();
    }

    async function saveSettings(partial) {
      settings = Object.assign({}, settings, partial || {});
      applyLiteModeClasses();
      try {
        localStorage.setItem('cp_card_settings_v1', JSON.stringify(settings));
      } catch (_) {}
      try {
        await sendBg({ type: 'SET_CARD_SETTINGS', settings: settings }, 3000);
      } catch (_) {}
      updateHudSummary();
    }

    async function ensureProhibitedProfiles(force) {
      var now = Date.now();
      if (!force && prohibitedProfiles.length > 0 && (now - prohibitedFetchedAt) < 10 * 60 * 1000) {
        return prohibitedProfiles;
      }
      try {
        var bgRes = await sendBg({ type: 'LIST_PROHIBITED_PROFILES', force: Boolean(force) }, 6000);
        if (bgRes && bgRes.ok && Array.isArray(bgRes.profiles)) {
          prohibitedProfiles = bgRes.profiles;
          prohibitedFetchedAt = now;
          return prohibitedProfiles;
        }
      } catch (_) {}

      try {
        if (ctx && ctx.EDGE_URL && ctx.SECRET) {
          var url = ctx.EDGE_URL + '?secret=' + encodeURIComponent(ctx.SECRET) + '&action=list_prohibited_profiles';
          var res = await fetch(url, { headers: { 'x-import-secret': ctx.SECRET } });
          var data = await res.json().catch(function () { return null; });
          if (res.ok && data && data.ok && Array.isArray(data.profiles)) {
            prohibitedProfiles = data.profiles;
            prohibitedFetchedAt = now;
          }
        }
      } catch (_) {}
      return prohibitedProfiles;
    }

    async function runBatchPreCheck(zpids) {
      if (!zpids || !zpids.length) return;
      var scopeKey = getScopeKey();
      var missing = zpids.filter(function (id) {
        return !batchCheckCache[scopeKey + ':' + id];
      });
      if (!missing.length) return;

      var def = ctx && ctx.getDefaultFolder ? ctx.getDefaultFolder() : null;
      var reqBatchId = def && def.batch_id ? String(def.batch_id) : undefined;
      var reqFolderId = def && def.id ? String(def.id) : undefined;
      var reqFolderName = def && def.name != null ? String(def.name) : undefined;

      for (var i = 0; i < missing.length; i += 80) {
        var slice = missing.slice(i, i + 80);
        var addresses = {};
        slice.forEach(function (id) {
          var r = cardRecords.get(id);
          if (r && r.card && r.card.address && r.card.city) {
            addresses[id] = {
              address: r.card.address,
              city: r.card.city,
              state: r.card.state || null
            };
          }
        });
        var resp = null;
        try {
          resp = await sendBg({
            type: 'CHECK_LISTINGS_BATCH',
            source: 'zillow',
            source_listing_ids: slice,
            addresses: addresses,
            batch_id: reqBatchId,
            folder_id: reqFolderId,
            folder_name: reqFolderName
          }, 8000);
        } catch (_) {}

        if (!resp || !resp.ok) {
          try {
            var directRes = await fetch(ctx.EDGE_URL + '?secret=' + encodeURIComponent(ctx.SECRET), {
              method: 'POST',
              headers: { 'Content-Type': 'application/json', 'x-import-secret': ctx.SECRET },
              body: JSON.stringify({
                action: 'check_listings_batch',
                source: 'zillow',
                source_listing_ids: slice,
                addresses: addresses,
                batch_id: reqBatchId,
                folder_id: reqFolderId,
                folder_name: reqFolderName
              })
            });
            if (directRes.ok) resp = await directRes.json().catch(function () { return null; });
          } catch (_) {}
        }

        if (resp && resp.ok && resp.results && typeof resp.results === 'object') {
          Object.keys(resp.results).forEach(function (id) {
            batchCheckCache[scopeKey + ':' + id] = resp.results[id];
          });
        }
      }
    }

    // Attempt to discover Zillow HDP GraphQL queryId from client-side performance entries
    function discoverZillowHdpQueryId() {
      if (discoveredQueryIds.hdp && (Date.now() - discoveredQueryIds.scannedAt) < 5 * 60 * 1000) {
        return discoveredQueryIds.hdp;
      }
      discoveredQueryIds.scannedAt = Date.now();
      try {
        if (typeof performance !== 'undefined' && performance.getEntriesByType) {
          var entries = performance.getEntriesByType('resource') || [];
          for (var i = entries.length - 1; i >= 0; i--) {
            var name = String(entries[i].name || '');
            if (name.includes('/graphql') && /queryId=([a-f0-9]{16,64})/i.test(name)) {
              discoveredQueryIds.hdp = name.match(/queryId=([a-f0-9]{16,64})/i)[1];
              return discoveredQueryIds.hdp;
            }
          }
        }
      } catch (_) {}
      return discoveredQueryIds.hdp;
    }

    function countPayloadPhotos(obj) {
      if (!obj) return 0;
      try {
        var arr = typeof obj.original_image_urls === 'string'
          ? JSON.parse(obj.original_image_urls || '[]')
          : obj.original_image_urls;
        return Array.isArray(arr) ? arr.length : 0;
      } catch (_) { return 0; }
    }

    function isLosslessHdpPayload(merged, tier, hdpPayload) {
      if (!merged || !merged.address) return false;
      if (hdpPayload && (
        tier === 'tier1_ssr_html' ||
        tier === 'tier2_graphql' ||
        tier === 'tier3_bg_tab' ||
        tier === 'tier1_partial_html' ||
        tier === 'hdp_cache'
      )) {
        return true;
      }
      // Tier-0 search/favorites cache fallback only accepted if already rich
      var descLen = merged.description ? String(merged.description).trim().length : 0;
      var photos = countPayloadPhotos(merged);
      return descLen >= 20 && photos >= 2;
    }

    function registerRateLimitBackoff(ms) {
      var cooldown = Math.min(15000, ms || 6500);
      last429Until = Math.max(last429Until, Date.now() + cooldown);
      adaptiveConcurrency = Math.max(1, Math.floor(adaptiveConcurrency / 2));
      cleanSuccessStreak = 0;
      updateHudSummary();
    }

    function recordHealthySuccess() {
      cleanSuccessStreak += 1;
      var cap = getBaseConcurrency();
      if (cleanSuccessStreak >= 4 && adaptiveConcurrency < cap) {
        adaptiveConcurrency += 1;
        cleanSuccessStreak = 0;
      }
    }

    function runWithBgTabLock(taskFn) {
      var run = bgTabLock.then(taskFn, taskFn);
      bgTabLock = run.catch(function () {});
      return run;
    }

    async function fetchZillowHdpFromNetwork(card, options) {
      var opts = options || {};
      if (hdpCache[card.zpid]) {
        return { payload: hdpCache[card.zpid], tier: 'hdp_cache', blocked: false };
      }

      var waitNow = last429Until - Date.now();
      if (waitNow > 0) {
        await sleep(Math.min(waitNow, 12000));
      }

      var targetUrl = card.detailUrl || ('https://www.zillow.com/homedetails/' + card.zpid + '_zpid/');
      var wasBlocked = false;

      // Tier 1: Same-origin authenticated HTML fetch + __NEXT_DATA__ parse (up to 2 attempts)
      for (var attempt = 0; attempt < 2; attempt++) {
        try {
          var res = await fetch(targetUrl, {
            method: 'GET',
            credentials: 'include',
            headers: {
              'Accept': 'text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8'
            }
          });

          if (res.status === 429 || res.status === 403) {
            wasBlocked = true;
            registerRateLimitBackoff(attempt === 0 ? 5000 : 9000);
            if (attempt === 0) {
              await sleep(jitterMs(450, 900));
              continue;
            }
          } else if (res.ok) {
            var html = await res.text();
            var parsed = global.CP_Extractors.extractZillowFromHtml(html, targetUrl);
            if (parsed && parsed._blocked) {
              wasBlocked = true;
            } else if (parsed && parsed.address) {
              var photos = countPayloadPhotos(parsed);
              hdpCache[card.zpid] = parsed;
              if (parsed.description || photos >= 2) {
                recordHealthySuccess();
                return { payload: parsed, tier: 'tier1_ssr_html', blocked: false };
              }
              break; // Partial HDP cached; try Tier 2 for richer description/photos
            }
          }
        } catch (_) {
          if (attempt === 0) await sleep(jitterMs(250, 550));
        }
      }

      // Tier 2: Dynamic Zillow HDP GraphQL endpoint
      try {
        var qid = discoverZillowHdpQueryId();
        if (qid) {
          var gqlUrl = 'https://www.zillow.com/graphql/?zpid=' + encodeURIComponent(card.zpid) +
            '&operationName=ForRentDoubleScrollFullRenderQuery';
          var gqlRes = await fetch(gqlUrl, {
            method: 'POST',
            credentials: 'include',
            headers: {
              'Content-Type': 'application/json',
              'Accept': 'application/json'
            },
            body: JSON.stringify({
              operationName: 'ForRentDoubleScrollFullRenderQuery',
              variables: {
                zpid: Number(card.zpid) || card.zpid,
                contactFormRenderParameter: {
                  zpid: Number(card.zpid) || card.zpid,
                  platform: 'desktop',
                  isDoubleScroll: true
                }
              },
              queryId: qid
            })
          });
          if (gqlRes.status === 429 || gqlRes.status === 403) {
            wasBlocked = true;
            registerRateLimitBackoff(6500);
          } else if (gqlRes.ok) {
            var gqlJson = await gqlRes.json().catch(function () { return null; });
            var propObj = gqlJson && gqlJson.data && (gqlJson.data.property || gqlJson.data.viewer);
            if (propObj && global.CP_Extractors.normalizeZillowGraphqlProperty) {
              var norm = global.CP_Extractors.normalizeZillowGraphqlProperty(propObj, targetUrl);
              if (norm && norm.address) {
                hdpCache[card.zpid] = norm;
                recordHealthySuccess();
                return { payload: norm, tier: 'tier2_graphql', blocked: false };
              }
            }
          }
        }
      } catch (_) {}

      // Tier 3: Serialized silent background tab rescue when blocked or missing HDP richness
      var shouldTryBgTab = Boolean(
        settings.bgTabFallback ||
        (!hdpCache[card.zpid] && (wasBlocked || opts.allowBgRescue))
      );
      if (shouldTryBgTab && ctx && ctx.sendRuntimeMessage) {
        try {
          var bgHydrate = await runWithBgTabLock(function () {
            return sendBg({ type: 'HYDRATE_URL_IN_BG_TAB', url: targetUrl }, 16000);
          });
          if (bgHydrate && bgHydrate.ok && bgHydrate.extracted && bgHydrate.extracted.address) {
            hdpCache[card.zpid] = bgHydrate.extracted;
            return { payload: bgHydrate.extracted, tier: 'tier3_bg_tab', blocked: false };
          }
        } catch (_) {}
      }

      if (hdpCache[card.zpid]) {
        return { payload: hdpCache[card.zpid], tier: 'tier1_partial_html', blocked: false };
      }
      return { payload: null, tier: 'tier0_search_cache', blocked: wasBlocked };
    }

    function buildSubmitPayload(extracted, tier) {
      var def = ctx && ctx.getDefaultFolder ? ctx.getDefaultFolder() : null;
      var selectedFolderId = def && def.id ? String(def.id) : null;
      var selectedFolderName = def && def.name != null && String(def.name) !== '' ? String(def.name) : null;
      var selectedBatchId = def && def.batch_id ? String(def.batch_id) : null;

      var photoUrls = [];
      try {
        var rawImgs = typeof extracted.original_image_urls === 'string'
          ? JSON.parse(extracted.original_image_urls || '[]')
          : extracted.original_image_urls;
        if (Array.isArray(rawImgs)) {
          var seenU = new Set();
          rawImgs.forEach(function (item) {
            var u = typeof item === 'string' ? item : (item && item.url);
            if (u && /^https?:\/\//i.test(u) && !seenU.has(u)) {
              seenU.add(u);
              photoUrls.push(u);
            }
          });
        }
      } catch (_) {}

      var cap = ctx && ctx.IS_MOBILE ? 25 : 50;
      photoUrls = photoUrls.slice(0, cap);

      var metaByUrl = {};
      if (Array.isArray(extracted.photo_metadata)) {
        extracted.photo_metadata.forEach(function (pm) {
          if (pm && pm.url) metaByUrl[pm.url] = pm;
        });
      }
      var richPhotos = photoUrls.map(function (u) {
        var pm = metaByUrl[u];
        if (!pm) return { url: u };
        var entry = { url: u };
        if (pm.caption) entry.caption = pm.caption;
        if (pm.room_label) entry.room_label = pm.room_label;
        if (pm.source_url) entry.source_url = pm.source_url;
        if (pm.media_type) entry.media_type = pm.media_type;
        return entry;
      });

      var rentVal = extracted.monthly_rent != null ? extracted.monthly_rent : extracted.rent;
      var bathsVal = extracted.bathrooms != null ? extracted.bathrooms : extracted.baths;
      var totalBathsVal = extracted.total_bathrooms != null ? extracted.total_bathrooms : bathsVal;
      var nonce = Date.now().toString(36) + '-' + Math.random().toString(36).slice(2, 10);

      var payload = {
        source: 'zillow',
        source_listing_id: extracted.source_listing_id,
        source_url: extracted.source_url,
        title: extracted.title,
        address: extracted.address,
        unit_number: extracted.unit_number || null,
        city: extracted.city,
        state: extracted.state,
        zip: extracted.zip,
        lat: extracted.lat,
        lng: extracted.lng,
        monthly_rent: rentVal,
        bedrooms: extracted.bedrooms != null ? extracted.bedrooms : extracted.beds,
        bathrooms: bathsVal,
        half_bathrooms: extracted.half_bathrooms,
        total_bathrooms: totalBathsVal,
        square_footage: extracted.square_footage != null ? extracted.square_footage : extracted.sqft,
        lot_size_sqft: extracted.lot_size_sqft || null,
        year_built: extracted.year_built || null,
        floors: extracted.floors || null,
        garage_spaces: extracted.garage_spaces || null,
        total_units: extracted.total_units || null,
        property_type: extracted.property_type || 'APARTMENT',
        property_subtype: extracted.property_subtype || null,
        description: extracted.description || null,
        original_description: extracted.original_description || extracted.description || null,
        showing_instructions: extracted.showing_instructions || null,
        available_date: extracted.available_date || null,
        minimum_lease_months: extracted.minimum_lease_months != null ? extracted.minimum_lease_months : null,
        lease_terms: typeof extracted.lease_terms === 'string' ? extracted.lease_terms : (extracted.lease_terms ? JSON.stringify(extracted.lease_terms) : null),
        pets_allowed: extracted.pets_allowed != null ? extracted.pets_allowed : null,
        pet_types_allowed: typeof extracted.pet_types_allowed === 'string' ? extracted.pet_types_allowed : (extracted.pet_types_allowed ? JSON.stringify(extracted.pet_types_allowed) : null),
        pet_weight_limit: extracted.pet_weight_limit != null ? extracted.pet_weight_limit : null,
        pet_details: extracted.pet_details || null,
        smoking_allowed: extracted.smoking_allowed != null ? extracted.smoking_allowed : null,
        application_fee: 50,
        security_deposit: extracted.security_deposit != null ? extracted.security_deposit : rentVal,
        pet_deposit: extracted.pet_deposit != null ? extracted.pet_deposit : null,
        admin_fee: extracted.admin_fee != null ? extracted.admin_fee : null,
        last_months_rent: extracted.last_months_rent || null,
        move_in_special: extracted.move_in_special || null,
        parking_fee: extracted.parking_fee || null,
        hoa_fee: extracted.hoa_fee || null,
        hoa_fee_frequency: extracted.hoa_fee_frequency || null,
        tax_annual_amount: extracted.tax_annual_amount != null ? extracted.tax_annual_amount : null,
        amenities: typeof extracted.amenities === 'string' ? extracted.amenities : JSON.stringify(extracted.amenities || []),
        appliances: typeof extracted.appliances === 'string' ? extracted.appliances : JSON.stringify(extracted.appliances || []),
        flooring: typeof extracted.flooring === 'string' ? extracted.flooring : (extracted.flooring ? JSON.stringify(extracted.flooring) : null),
        utilities_included: typeof extracted.utilities_included === 'string' ? extracted.utilities_included : JSON.stringify(extracted.utilities_included || []),
        parking: extracted.parking || null,
        ev_charging: extracted.ev_charging || null,
        heating_type: extracted.heating_type || null,
        cooling_type: extracted.cooling_type || null,
        laundry_type: extracted.laundry_type || null,
        has_basement: extracted.has_basement ?? null,
        has_central_air: extracted.has_central_air ?? null,
        neighborhood: extracted.neighborhood || null,
        county: extracted.county || null,
        location_context: extracted.location_context || null,
        virtual_tour_url: extracted.virtual_tour_url || null,
        agent_name: extracted.agent_name || null,
        broker_name: extracted.broker_name || null,
        listed_at: extracted.listed_at || null,
        source_last_updated_at: extracted.source_last_updated_at || null,
        source_status: extracted.source_status || null,
        folder_id: selectedFolderId,
        folder_name: selectedFolderName,
        batch_id: selectedBatchId,
        original_image_urls: JSON.stringify(richPhotos),
        structural_details: extracted.structural_details || null,
        utility_details: extracted.utility_details || null,
        financial_details: extracted.financial_details || null,
        location_details: extracted.location_details || null,
        floor_plans: extracted.floor_plans || null,
        videos: extracted.videos || null,
        is_dual_listed: Boolean(extracted.is_dual_listed),
        rental_eligibility_status: extracted.rental_eligibility_status || null,
        missing_detail_stage: Boolean(extracted.missing_detail_stage),
        cleaning_fee: extracted.cleaning_fee != null ? extracted.cleaning_fee : null,
        cleaning_fee_refundable: typeof extracted.cleaning_fee_refundable === 'boolean' ? extracted.cleaning_fee_refundable : null,
        key_deposit: extracted.key_deposit != null ? extracted.key_deposit : null,
        minimum_income_multiplier: extracted.minimum_income_multiplier != null ? extracted.minimum_income_multiplier : null,
        minimum_credit_score: extracted.minimum_credit_score != null ? extracted.minimum_credit_score : null,
        required_documents: Array.isArray(extracted.required_documents) ? extracted.required_documents : null,
        maintenance_profile: extracted.maintenance_profile || null,
        maintenance_facts_raw: extracted.maintenance_facts_raw || null,
        source_raw_payload: extracted.source_raw_payload || null,
        enforce_prohibited_block: Boolean(settings.autoSkipProhibited),
        field_provenance: {
          source: 'zillow',
          extractor_version: 'v' + (ctx ? ctx.VERSION : '42.0.0'),
          captured_at: new Date().toISOString(),
          save_nonce: nonce,
          hydration_tier: tier,
          zero_tab_card_save: true,
          normalized_defaults: ['application_fee']
        },
        _import: 'browser-extension-v' + (ctx ? ctx.VERSION : '42.0.0')
      };

      // Smart trimmer: preserve resoFacts, buildingAttributes, atAGlanceFacts, specialOffers instead of wiping the whole payload
      if (payload.source_raw_payload && JSON.stringify(payload).length > 1900000) {
        var trimmed = Object.assign({}, payload.source_raw_payload);
        delete trimmed.nearbyProperties;
        delete trimmed.nearbyHomes;
        if (Array.isArray(trimmed.priceHistory)) trimmed.priceHistory = trimmed.priceHistory.slice(0, 5);
        if (Array.isArray(trimmed.taxHistory)) trimmed.taxHistory = trimmed.taxHistory.slice(0, 5);
        payload.source_raw_payload = trimmed;
        if (JSON.stringify(payload).length > 1900000) {
          delete trimmed.priceHistory;
          delete trimmed.taxHistory;
          delete trimmed.schools;
          delete trimmed.floorPlans;
          payload.source_raw_payload = trimmed;
        }
        if (JSON.stringify(payload).length > 1900000) {
          payload.source_raw_payload = {
            source: 'zillow',
            zpid: trimmed.zpid || null,
            homeStatus: trimmed.homeStatus || null,
            resoFacts: trimmed.resoFacts || null,
            buildingAttributes: trimmed.buildingAttributes || null,
            atAGlanceFacts: trimmed.atAGlanceFacts || null,
            specialOffers: trimmed.specialOffers || null,
            _trimmed: true
          };
        }
      }
      return payload;
    }

    function markRecordFailure(rec, reason) {
      if (!rec) return;
      var msg = reason ? String(reason) : 'Save failed';
      failedRecords.set(rec.zpid, {
        zpid: rec.zpid,
        title: (rec.card && (rec.card.address || rec.card.title)) || ('Listing #' + rec.zpid),
        reason: msg
      });
      stats.failed = failedRecords.size;
      updateCardPill(rec, 'error', 'Retry', msg.slice(0, 60));
    }

    function clearRecordFailure(zpid) {
      if (failedRecords.delete(zpid)) {
        stats.failed = failedRecords.size;
      }
    }

    function makeBgJobId(zpid) {
      return 'card|zillow|' + getScopeKey() + '|' + String(zpid);
    }

    function markBgJobsStatus(zpids, status) {
      if (!ctx || !ctx.sendRuntimeMessage || !zpids || !zpids.length) return;
      var jobIds = [];
      zpids.forEach(function (id) {
        var z = String(id);
        var j = activeBgJobMap.get(z);
        var jid = (j && j.jobId) || makeBgJobId(z);
        jobIds.push(jid);
        if (status === 'completed' || status === 'dropped') {
          activeBgJobMap.delete(z);
        }
      });
      if (!jobIds.length) return;
      sendBg({ type: 'MARK_BG_IMPORT_JOBS', jobIds: jobIds, status: status }, 1200).catch(function () {});
    }

    function applySubmissionResult(entry, resp) {
      var rec = entry.rec;
      var zpid = entry.zpid;
      var scopeKey = getScopeKey();

      if (resp && resp.prohibited) {
        clearRecordFailure(zpid);
        markBgJobsStatus([zpid], 'completed');
        if (hdpCache[zpid] && hdpCache[zpid].source_raw_payload) hdpCache[zpid].source_raw_payload = null;
        updateCardPill(rec, 'prohibited', 'Blocked ⛔', resp.message || 'Prohibited profile');
        return 'skipped';
      }
      if (resp && resp.queued) {
        clearRecordFailure(zpid);
        markBgJobsStatus([zpid], 'completed');
        if (hdpCache[zpid] && hdpCache[zpid].source_raw_payload) hdpCache[zpid].source_raw_payload = null;
        localSessionState[scopeKey + ':' + zpid] = { kind: 'queued', label: 'Queued' };
        updateCardPill(rec, 'queued', 'Queued ✓');
        return 'saved';
      }
      if (resp && (resp.ok || resp.duplicate)) {
        clearRecordFailure(zpid);
        markBgJobsStatus([zpid], 'completed');
        if (hdpCache[zpid] && hdpCache[zpid].source_raw_payload) hdpCache[zpid].source_raw_payload = null;
        var label = '✓ Saved';
        if (resp.folder && resp.folder.batch_id) {
          label = '✓ #' + resp.folder.batch_id + (resp.folder.serial ? ' (#' + resp.folder.serial + ')' : '');
        } else if (resp.folder && resp.folder.name) {
          label = '✓ ' + String(resp.folder.name).slice(0, 12);
        } else if (resp.duplicate) {
          label = resp.batch_id ? ('✓ In #' + resp.batch_id) : '✓ In Pipeline';
        }
        localSessionState[scopeKey + ':' + zpid] = {
          kind: resp.duplicate ? 'in_pipeline' : 'saved',
          label: label
        };
        batchCheckCache[scopeKey + ':' + zpid] = {
          exists_in_scope: true,
          pipeline_id: resp.id || null,
          status: resp.status || 'scraped',
          batch_id: resp.batch_id || (resp.folder && resp.folder.batch_id) || null,
          folder: resp.folder || null,
          published: Boolean(resp.active_on_site),
          active_on_site: Boolean(resp.active_on_site),
          other_batches: []
        };
        selectedZpids.delete(zpid);
        // Only queue auto-unheart after a confirmed server save (never on queued/failed items)
        if (isFavoritesMode && settings.autoUnheartAfterSave !== false && (resp.ok || resp.duplicate)) {
          pendingUnheartSet.add(String(zpid));
        }
        updateCardPill(
          rec,
          resp.duplicate ? 'in_pipeline' : 'saved',
          label,
          entry.warnings && entry.warnings.length ? ('Saved with notice: ' + entry.warnings.join(', ')) : ''
        );
        return 'saved';
      }

      markBgJobsStatus([zpid], 'dropped');
      var errText = (resp && resp.error) ? String(resp.error) : 'Save failed';
      markRecordFailure(rec, errText);
      return 'failed';
    }

    async function submitChunkToServer(chunk) {
      if (!chunk || !chunk.length) return { ok: false, results: [] };
      var def = ctx && ctx.getDefaultFolder ? ctx.getDefaultFolder() : null;
      var batchId = def && def.batch_id ? String(def.batch_id) : null;
      var folderId = def && def.id ? String(def.id) : null;
      var folderName = def && def.name != null && String(def.name) !== '' ? String(def.name) : null;
      var listings = chunk.map(function (c) { return c.payload; });

      var batchResp = await sendBg({
        type: 'SUBMIT_BATCH_IMPORT',
        listings: listings,
        batch_id: batchId,
        folder_id: folderId,
        folder_name: folderName,
        enforce_prohibited_block: Boolean(settings.autoSkipProhibited)
      }, 28000);

      if ((!batchResp || batchResp.bridgeFailure) && ctx && ctx.EDGE_URL && ctx.SECRET) {
        var directBodyStr = JSON.stringify({
          action: 'import_batch',
          listings: listings,
          batch_id: batchId,
          folder_id: folderId,
          folder_name: folderName,
          enforce_prohibited_block: Boolean(settings.autoSkipProhibited)
        });
        for (var tryIdx = 0; tryIdx < 2; tryIdx++) {
          try {
            var directRes = await fetch(ctx.EDGE_URL + '?secret=' + encodeURIComponent(ctx.SECRET), {
              method: 'POST',
              headers: { 'Content-Type': 'application/json', 'x-import-secret': ctx.SECRET },
              body: directBodyStr,
              keepalive: directBodyStr.length < 61440
            });
            var directBody = await directRes.json().catch(function () { return null; });
            if (directRes.ok && directBody && directBody.ok) {
              batchResp = directBody;
              if (directBody.saved > 0) {
                sendBg({ type: 'SAVED', count: directBody.saved }, 2500).catch(function () {});
              }
              break;
            }
            if (directRes.status >= 500 || directRes.status === 429) {
              await sleep(jitterMs(450 * (tryIdx + 1), 950 * (tryIdx + 1)));
              continue;
            }
            break;
          } catch (_) {
            if (tryIdx === 0) await sleep(jitterMs(450, 950));
          }
        }
      }

      return batchResp;
    }

    function drainPendingAutoUnheart() {
      if (
        pendingUnheartSet.size > 0 &&
        pendingBatch.length === 0 &&
        queue.length === 0 &&
        activeWorkers === 0 &&
        !isClearingFavorites &&
        settings.autoUnheartAfterSave !== false &&
        isFavoritesMode
      ) {
        var toUnheart = Array.from(pendingUnheartSet);
        pendingUnheartSet.clear();
        if (ctx && ctx.sendRuntimeMessage) {
          sendBg({ type: 'QUEUE_UNHEART_ZPIDS', zpids: toUnheart, flushNow: false }, 1200).catch(function () {});
        }
        clearFavoritesZpids(toUnheart, { isAuto: true }).catch(function () {});
      }
    }

    async function flushPendingBatch() {
      if (!pendingBatch.length) return;
      var batchToProcess = pendingBatch.splice(0, pendingBatch.length);
      var chunks = [];
      var currentChunk = [];
      var currentBytes = 256;

      for (var i = 0; i < batchToProcess.length; i++) {
        var entry = batchToProcess[i];
        var itemSize = JSON.stringify(entry.payload).length;
        if (currentChunk.length > 0 && (
          currentChunk.length >= MAX_BATCH_CHUNK_ITEMS ||
          (currentBytes + itemSize) > MAX_BATCH_CHUNK_BYTES
        )) {
          chunks.push(currentChunk);
          currentChunk = [];
          currentBytes = 256;
        }
        currentChunk.push(entry);
        currentBytes += itemSize + 4;
      }
      if (currentChunk.length > 0) chunks.push(currentChunk);

      for (var cIdx = 0; cIdx < chunks.length; cIdx++) {
        var chunk = chunks[cIdx];
        var batchResp = await submitChunkToServer(chunk);

        if (batchResp && batchResp.ok && Array.isArray(batchResp.results)) {
          for (var j = 0; j < chunk.length; j++) {
            var e = chunk[j];
            var matched = batchResp.results[j];
            if (!matched || (matched.source_listing_id && matched.source_listing_id !== String(e.zpid))) {
              matched = batchResp.results.find(function (r) {
                return r && String(r.source_listing_id) === String(e.zpid);
              });
            }
            var outcome = applySubmissionResult(e, matched || { ok: false, error: 'Missing item result' });
            stats.completed += 1;
            if (outcome === 'saved') stats.saved += 1;
            else if (outcome === 'skipped') stats.skipped += 1;
          }
          updateHudSummary();
          continue;
        }

        // Chunk batch request failed (e.g. partial payload issue / timeout):
        // Fall back per-item cleanly via ctx.submitPayload (and offline queue if enabled)
        for (var k = 0; k < chunk.length; k++) {
          var singleEntry = chunk[k];
          var singleResp = null;
          try {
            singleResp = ctx && ctx.submitPayload
              ? await ctx.submitPayload(singleEntry.payload)
              : { ok: false, error: (batchResp && batchResp.error) || 'Submit unavailable' };
          } catch (err) {
            singleResp = { ok: false, error: err && err.message ? err.message : 'Network error' };
          }
          if (singleResp && singleResp.ok) {
            sendBg({ type: 'SAVED', count: 1 }, 2000).catch(function () {});
          }
          var singleOutcome = applySubmissionResult(singleEntry, singleResp);
          stats.completed += 1;
          if (singleOutcome === 'saved') stats.saved += 1;
          else if (singleOutcome === 'skipped') stats.skipped += 1;
        }
        updateHudSummary();
      }

      drainPendingAutoUnheart();
    }

    function scheduleBatchFlush(immediate) {
      if (batchFlushTimer) {
        clearTimeout(batchFlushTimer);
        batchFlushTimer = null;
      }
      if (immediate) {
        batchFlushPromise = batchFlushPromise.then(flushPendingBatch, flushPendingBatch);
        return batchFlushPromise;
      }
      batchFlushTimer = setTimeout(function () {
        batchFlushTimer = null;
        batchFlushPromise = batchFlushPromise.then(flushPendingBatch, flushPendingBatch);
      }, 420);
      return batchFlushPromise;
    }

    function enqueueSubmission(entry, flushNow) {
      pendingBatch.push(entry);
      if (ctx && ctx.sendRuntimeMessage && entry && entry.zpid) {
        var existingJob = activeBgJobMap.get(String(entry.zpid)) || {};
        var updatedJob = Object.assign({}, existingJob, {
          jobId: existingJob.jobId || makeBgJobId(entry.zpid),
          mode: 'card',
          zpid: String(entry.zpid),
          autoUnheart: Boolean(isFavoritesMode && settings.autoUnheartAfterSave !== false),
          payload: entry.payload
        });
        activeBgJobMap.set(String(entry.zpid), updatedJob);
        sendBg({ type: 'ENQUEUE_BG_IMPORT_JOBS', jobs: [updatedJob] }, 1000).catch(function () {});
      }
      var shouldFlushImmediate = Boolean(
        flushNow ||
        pendingBatch.length >= MAX_BATCH_CHUNK_ITEMS ||
        (queue.length === 0 && activeWorkers <= 1)
      );
      return scheduleBatchFlush(shouldFlushImmediate);
    }

    async function processCardSave(zpid) {
      var rec = cardRecords.get(zpid);
      if (!rec) {
        markBgJobsStatus([zpid], 'dropped');
        return { status: 'skipped', deferred: false };
      }

      var preState = computeCardVisualState(rec);
      if (preState.kind === 'for_sale' && settings.autoSkipForSale && !rec.forceExplicit) {
        markBgJobsStatus([zpid], 'dropped');
        updateCardPill(rec, 'for_sale', 'For Sale — Skip');
        return { status: 'skipped', deferred: false };
      }
      if (preState.kind === 'prohibited' && settings.autoSkipProhibited) {
        markBgJobsStatus([zpid], 'dropped');
        updateCardPill(rec, 'prohibited', 'Blocked ⛔');
        return { status: 'skipped', deferred: false };
      }
      if ((preState.kind === 'in_pipeline' || preState.kind === 'saved' || preState.kind === 'published') && settings.autoSkipDuplicates && !rec.forceExplicit) {
        markBgJobsStatus([zpid], 'dropped');
        return { status: 'skipped', deferred: false };
      }

      clearRecordFailure(zpid);
      updateCardPill(rec, 'hydrating', 'Hydrating…');

      var searchCache = global.CP_Extractors.extractZillowSearchCache(document, location.href);
      var searchEntry = (searchCache && searchCache.byZpid && searchCache.byZpid[zpid]) || null;
      var favData = (global.CP_Extractors.extractZillowFavoritesData
        ? global.CP_Extractors.extractZillowFavoritesData(document, location.href, document)
        : null);
      if (!searchEntry && favData && favData.byZpid && favData.byZpid[zpid]) {
        searchEntry = favData.byZpid[zpid];
      }

      var hdpResult = await fetchZillowHdpFromNetwork(rec.card, {
        allowBgRescue: Boolean(rec.forceExplicit || isFavoritesMode)
      });
      var merged = global.CP_Extractors.hydrateZillowCardPayload(
        hdpResult.payload,
        searchEntry,
        rec.card,
        rec.card.detailUrl
      );

      // Re-run full eligibility check after HDP hydration
      await ensureProhibitedProfiles(false);
      var elig = global.CP_Extractors.evaluateZillowEligibility(merged, prohibitedProfiles);

      if (elig.isDualListed) {
        merged.is_dual_listed = true;
        merged.rental_eligibility_status = 'dual_listed_verify_rent';
        stats.dualListed += 1;
      }
      if (elig.isNonRental && settings.autoSkipForSale && !rec.forceExplicit) {
        markBgJobsStatus([zpid], 'dropped');
        updateCardPill(rec, 'for_sale', 'For Sale — Skip', elig.blockedReason);
        return { status: 'skipped', deferred: false };
      }
      if (elig.prohibitedMatch && elig.prohibitedMatch.matched && settings.autoSkipProhibited) {
        markBgJobsStatus([zpid], 'dropped');
        updateCardPill(rec, 'prohibited', 'Blocked ⛔', elig.blockedReason);
        return { status: 'skipped', deferred: false };
      }

      if (!isLosslessHdpPayload(merged, hdpResult.tier, hdpResult.payload)) {
        // Only hard-fail if address is missing; otherwise flag missing_detail_stage so AI/operator refills instead of silently dropping
        if (!merged.address) {
          markBgJobsStatus([zpid], 'dropped');
          markRecordFailure(rec, 'Could not extract property address');
          return { status: 'failed', deferred: false };
        }
        merged.missing_detail_stage = true;
        stats.missingDetail += 1;
      }

      updateCardPill(rec, 'saving', elig.isDualListed ? 'Saving (Dual)…' : 'Saving…');

      var payload = buildSubmitPayload(merged, hdpResult.tier);
      var flushNow = queue.length === 0 && activeWorkers <= 1;
      enqueueSubmission({
        zpid: zpid,
        rec: rec,
        payload: payload,
        warnings: elig.warnings || []
      }, flushNow);

      return { status: 'queued_batch', deferred: true };
    }

    function enqueueSave(zpids, forceExplicit) {
      queueStopped = false;
      var added = 0;
      var bgJobsToRegister = [];
      var def = ctx && ctx.getDefaultFolder ? ctx.getDefaultFolder() : null;
      var fId = def && def.id ? String(def.id) : null;
      var fName = def && def.name != null && String(def.name) !== '' ? String(def.name) : null;
      var fBatch = def && def.batch_id ? String(def.batch_id) : null;

      zpids.forEach(function (zpid) {
        var rec = cardRecords.get(zpid);
        if (!rec) return;
        rec.forceExplicit = Boolean(forceExplicit);
        clearRecordFailure(zpid);
        if (queue.indexOf(zpid) === -1) {
          queue.push(zpid);
          stats.totalQueued += 1;
          added += 1;
          updateCardPill(rec, 'queued', 'Queued…');

          if (ctx && ctx.sendRuntimeMessage) {
            var zStr = String(zpid);
            var snap = rec.card ? {
              zpid: zStr,
              detailUrl: rec.card.detailUrl || null,
              address: rec.card.address || null,
              city: rec.card.city || null,
              state: rec.card.state || null,
              zip: rec.card.zip || null,
              monthly_rent: rec.card.monthly_rent != null ? rec.card.monthly_rent : null,
              bedrooms: rec.card.bedrooms != null ? rec.card.bedrooms : null,
              bathrooms: rec.card.bathrooms != null ? rec.card.bathrooms : null,
              square_footage: rec.card.square_footage != null ? rec.card.square_footage : null,
              statusType: rec.card.statusType || null,
              broker_name: rec.card.broker_name || null,
              agent_name: rec.card.agent_name || null,
              carousel_photos: Array.isArray(rec.card.carousel_photos) ? rec.card.carousel_photos.slice(0, 12) : []
            } : null;
            var jobDesc = {
              jobId: makeBgJobId(zStr),
              mode: 'card',
              zpid: zStr,
              detailUrl: (rec.card && rec.card.detailUrl) || ('https://www.zillow.com/homedetails/' + zStr + '_zpid/'),
              folder_id: fId,
              folder_name: fName,
              batch_id: fBatch,
              enforce_prohibited_block: Boolean(settings.autoSkipProhibited),
              autoSkipForSale: Boolean(settings.autoSkipForSale),
              forceExplicit: Boolean(forceExplicit),
              autoUnheart: Boolean(isFavoritesMode && settings.autoUnheartAfterSave !== false),
              snapshot: snap,
              state: 'foreground_active'
            };
            activeBgJobMap.set(zStr, jobDesc);
            bgJobsToRegister.push(jobDesc);
          }
        }
      });
      if (bgJobsToRegister.length > 0 && ctx && ctx.sendRuntimeMessage) {
        sendBg({ type: 'ENQUEUE_BG_IMPORT_JOBS', jobs: bgJobsToRegister }, 1400).catch(function () {});
      }
      if (added > 0) {
        updateHudSummary();
        pumpQueue();
      }
    }

    function sendBgHeartbeatIfNeeded() {
      if (!ctx || !ctx.sendRuntimeMessage || activeBgJobMap.size === 0) return;
      var now = Date.now();
      if (now - lastBgHeartbeatAt < 18000) return;
      lastBgHeartbeatAt = now;
      var jobIds = [];
      activeBgJobMap.forEach(function (j) {
        if (j && j.jobId) jobIds.push(j.jobId);
      });
      if (jobIds.length > 0) {
        sendBg({ type: 'MARK_BG_IMPORT_JOBS', jobIds: jobIds, status: 'heartbeat' }, 1000).catch(function () {});
      }
    }

    async function pumpQueue() {
      while (active && !queueStopped && activeWorkers < adaptiveConcurrency && queue.length > 0) {
        var nextZpid = queue.shift();
        activeWorkers += 1;
        updateHudSummary();
        sendBgHeartbeatIfNeeded();
        (async function (zpid) {
          try {
            var res = await processCardSave(zpid);
            if (!res.deferred) {
              stats.completed += 1;
              if (res.status === 'skipped') stats.skipped += 1;
            }
          } catch (err) {
            stats.completed += 1;
            markBgJobsStatus([zpid], 'dropped');
            var rec = cardRecords.get(zpid);
            markRecordFailure(rec, err && err.message ? err.message : 'Unexpected save error');
          } finally {
            activeWorkers -= 1;
            if (!queueStopped && queue.length > 0) {
              updateHudSummary();
              await sleep(jitterMs(40, 110));
              pumpQueue();
            } else {
              if (pendingBatch.length > 0) {
                scheduleBatchFlush(true);
              }
              if (queue.length === 0 && activeWorkers === 0) {
                batchFlushPromise.then(drainPendingAutoUnheart, drainPendingAutoUnheart);
              }
              updateHudSummary();
            }
          }
        })(nextZpid);
      }
    }

    function buildPaginatedFavoritesUrl(baseHref, pageNum) {
      try {
        var u = new URL(baseHref);
        if (u.searchParams.has('page')) {
          u.searchParams.set('page', String(pageNum));
        } else {
          u.searchParams.set('p', String(pageNum));
        }
        return u.toString();
      } catch (_) {
        var sep = baseHref.indexOf('?') !== -1 ? '&' : '?';
        return baseHref + sep + 'p=' + pageNum;
      }
    }

    function registerFavoritesItems(items) {
      if (!Array.isArray(items) || !items.length) return [];
      var newlyAdded = [];
      items.forEach(function (item) {
        if (!item || !item.zpid) return;
        var zpid = String(item.zpid);
        if (cardRecords.has(zpid)) return;
        var detailUrl = item.detailUrl || ('https://www.zillow.com/homedetails/' + zpid + '_zpid/');
        cardRecords.set(zpid, {
          zpid: zpid,
          offscreen: true,
          forceExplicit: false,
          card: {
            zpid: zpid,
            detailUrl: detailUrl,
            address: item.address || null,
            city: item.city || null,
            state: item.state || null,
            zip: item.zip || null,
            monthly_rent: item.monthly_rent != null ? item.monthly_rent : item.rent,
            bedrooms: item.bedrooms != null ? item.bedrooms : item.beds,
            bathrooms: item.bathrooms != null ? item.bathrooms : item.baths,
            square_footage: item.square_footage != null ? item.square_footage : item.sqft,
            statusType: item.statusType || null,
            broker_name: item.broker_name || null,
            agent_name: item.agent_name || null,
            carousel_photos: item.carousel_photos || [],
            cardEl: null
          }
        });
        newlyAdded.push(zpid);
      });
      return newlyAdded;
    }

    async function discoverAllFavorites() {
      if (!isFavoritesMode || !active) return;
      if (favoritesDiscoveredForUrl === location.href && favoritesDiscoveryPromise) {
        return favoritesDiscoveryPromise;
      }
      if (favoritesDiscoveryPromise) return favoritesDiscoveryPromise;

      favoritesDiscovering = true;
      var currentHref = location.href;
      favoritesDiscoveredForUrl = currentHref;
      updateHudSummary();

      favoritesDiscoveryPromise = (async function () {
        try {
          var maxPages = favoritesTotalPages > 1 ? Math.min(favoritesTotalPages, 20) : 4;
          var discoveredZpids = [];
          for (var p = 2; p <= maxPages; p += 2) {
            if (!active || location.href !== currentHref) break;
            var batchPages = [p];
            if (p + 1 <= maxPages) batchPages.push(p + 1);

            var addedThisRound = 0;
            await Promise.all(batchPages.map(async function (pageNum) {
              try {
                var pageUrl = buildPaginatedFavoritesUrl(currentHref, pageNum);
                var res = await fetch(pageUrl, {
                  method: 'GET',
                  credentials: 'include',
                  headers: { 'Accept': 'text/html,application/xhtml+xml,*/*' }
                });
                if (!res.ok) return;
                var html = await res.text();
                if (!html || html.length < 500) return;
                var pageFav = global.CP_Extractors.extractZillowFavoritesData
                  ? global.CP_Extractors.extractZillowFavoritesData(html, pageUrl, null)
                  : null;
                var items = (pageFav && pageFav.list && pageFav.list.length)
                  ? pageFav.list
                  : ((global.CP_Extractors.extractZillowSearchCache(html, pageUrl) || {}).list || []);
                if (pageFav && pageFav.totalCount && (!reportedFavoritesTotal || pageFav.totalCount > reportedFavoritesTotal)) {
                  reportedFavoritesTotal = pageFav.totalCount;
                }
                var added = registerFavoritesItems(items);
                if (added.length > 0) {
                  addedThisRound += added.length;
                  added.forEach(function (id) { discoveredZpids.push(id); });
                }
              } catch (_) {}
            }));

            // Stop probing if explicit totalPages wasn't known and page returned no new items
            if (favoritesTotalPages <= 1 && addedThisRound === 0) break;
            if (reportedFavoritesTotal && cardRecords.size >= reportedFavoritesTotal) break;
          }

          if (discoveredZpids.length > 0 && active) {
            await runBatchPreCheck(discoveredZpids);
          }
        } finally {
          favoritesDiscovering = false;
          updateHudSummary();
        }
      })();

      return favoritesDiscoveryPromise;
    }

    function computeCardVisualState(rec) {
      var zpid = rec.zpid;
      var scopeKey = getScopeKey();
      var sess = localSessionState[scopeKey + ':' + zpid];
      if (sess) return sess;

      var batchEntry = batchCheckCache[scopeKey + ':' + zpid];
      if (batchEntry) {
        if (batchEntry.exists_in_scope) {
          var bLabel = batchEntry.batch_id
            ? ('✓ In #' + batchEntry.batch_id)
            : (batchEntry.folder && batchEntry.folder.name ? ('✓ ' + String(batchEntry.folder.name).slice(0, 12)) : '✓ In Pipeline');
          return { kind: 'in_pipeline', label: bLabel, title: 'Already in current batch/folder' };
        }
        if (batchEntry.active_on_site || batchEntry.published) {
          var rentNote = batchEntry.public_monthly_rent ? (' ($' + Number(batchEntry.public_monthly_rent).toLocaleString() + '/mo)') : '';
          return { kind: 'published', label: '✓ Live on Site', title: 'Currently active on public Choice Properties site' + rentNote };
        }
      }

      var elig = global.CP_Extractors.evaluateZillowEligibility(rec.card, prohibitedProfiles);
      if (elig.isDualListed) {
        return { kind: 'ready', label: '+ Dual-Listed', title: 'Dual-listed (For Sale + Rental signal) — saves for live For-Rent verification at publish' };
      }
      if (elig.isNonRental) {
        return { kind: 'for_sale', label: 'For Sale — Skip', title: elig.blockedReason };
      }
      if (elig.prohibitedMatch && elig.prohibitedMatch.matched) {
        return { kind: 'prohibited', label: 'Blocked ⛔', title: elig.blockedReason };
      }

      var otherTag = (batchEntry && Array.isArray(batchEntry.other_batches) && batchEntry.other_batches.length > 0)
        ? (' • In #' + batchEntry.other_batches[0])
        : '';
      var lowPhoto = rec.card.carousel_photos && rec.card.carousel_photos.length > 0 && rec.card.carousel_photos.length < 4
        ? (' (' + rec.card.carousel_photos.length + '📸)')
        : '';
      return {
        kind: 'ready',
        label: '+ Save' + lowPhoto,
        subLabel: otherTag ? ('#' + batchEntry.other_batches[0]) : '',
        title: 'Save full listing to Choice Properties without opening tab' + (otherTag ? ' (also in batch ' + batchEntry.other_batches.join(', ') + ')' : '')
      };
    }

    function updateCardPill(rec, kind, label, title) {
      if (!rec || !rec.btnEl) return;
      rec.btnEl.className = 'cp-card-pill cp-card-pill-' + kind;
      rec.btnEl.textContent = label;
      if (title) rec.btnEl.title = title;
      rec.btnEl.disabled = (kind === 'hydrating' || kind === 'saving' || kind === 'queued');
      if (rec.cbEl) {
        rec.cbEl.checked = selectedZpids.has(rec.zpid);
        var hideCb = (kind === 'for_sale' && settings.autoSkipForSale) ||
                     (kind === 'prohibited' && settings.autoSkipProhibited) ||
                     (kind === 'saved' || kind === 'in_pipeline' || kind === 'published');
        rec.cbEl.style.display = hideCb ? 'none' : '';
      }
    }

    function injectPillIntoCard(rec) {
      if (!rec || !rec.card) return;
      var cardEl = rec.card.cardEl;
      if (!cardEl || !cardEl.isConnected) return;
      var computed = computeCardVisualState(rec);

      var existingWrap = cardEl.querySelector('.cp-card-pill-wrap[data-cp-zpid="' + rec.zpid + '"]');
      if (existingWrap) {
        rec.wrapEl = existingWrap;
        rec.btnEl = existingWrap.querySelector('.cp-card-pill');
        rec.cbEl = existingWrap.querySelector('.cp-card-select-cb');
        if (queue.indexOf(rec.zpid) === -1 && (!rec.btnEl || !/Hydrating|Saving|Queued/.test(rec.btnEl.textContent))) {
          updateCardPill(rec, computed.kind, computed.label, computed.title);
        }
        return;
      }

      if (!cardEl.getAttribute('data-cp-pos-checked')) {
        cardEl.setAttribute('data-cp-pos-checked', '1');
        try {
          var pos = getComputedStyle(cardEl).position;
          if (pos === 'static') cardEl.classList.add('cp-card-rel');
        } catch (_) {}
      }

      var wrap = document.createElement('div');
      wrap.className = 'cp-card-pill-wrap';
      wrap.setAttribute('data-cp-zpid', rec.zpid);
      wrap.addEventListener('click', function (e) {
        e.stopPropagation();
      });

      var cb = document.createElement('input');
      cb.type = 'checkbox';
      cb.className = 'cp-card-select-cb';
      cb.title = 'Select card for batch save';
      cb.checked = selectedZpids.has(rec.zpid);
      cb.addEventListener('click', function (e) {
        e.stopPropagation();
      });
      cb.addEventListener('change', function () {
        if (cb.checked) selectedZpids.add(rec.zpid);
        else selectedZpids.delete(rec.zpid);
        updateHudSummary();
      });

      var btn = document.createElement('button');
      btn.type = 'button';
      btn.className = 'cp-card-pill cp-card-pill-' + computed.kind;
      btn.textContent = computed.label;
      if (computed.title) btn.title = computed.title;
      btn.addEventListener('click', function (e) {
        e.preventDefault();
        e.stopPropagation();
        enqueueSave([rec.zpid], true);
      });

      wrap.appendChild(cb);
      wrap.appendChild(btn);

      if (computed.subLabel) {
        var badge = document.createElement('span');
        badge.className = 'cp-card-sub-badge';
        badge.textContent = computed.subLabel;
        wrap.appendChild(badge);
      }

      cardEl.appendChild(wrap);
      rec.wrapEl = wrap;
      rec.btnEl = btn;
      rec.cbEl = cb;
      updateCardPill(rec, computed.kind, computed.label, computed.title);
    }

    function showHudToast(msg, isErr, durationMs) {
      if (!hudEl) return;
      var toast = hudEl.querySelector('#cp-hud-toast');
      if (!toast) return;
      if (hudToastTimer) {
        clearTimeout(hudToastTimer);
        hudToastTimer = null;
      }
      toast.textContent = msg;
      toast.classList.add('cp-open');
      toast.classList.toggle('cp-error', Boolean(isErr));
      hudToastTimer = setTimeout(function () {
        if (toast) toast.classList.remove('cp-open');
      }, durationMs || 4800);
    }

    function loadUnheartTemplate() {
      if (capturedUnheartTemplate && capturedUnheartTemplate.url && capturedUnheartTemplate.zpid) {
        return capturedUnheartTemplate;
      }
      try {
        var raw = sessionStorage.getItem(UNHEART_TEMPLATE_KEY);
        if (raw) {
          var parsed = JSON.parse(raw);
          if (parsed && parsed.url && parsed.zpid) {
            capturedUnheartTemplate = parsed;
            return parsed;
          }
        }
      } catch (_) {}
      return null;
    }

    async function hydrateStoredUnheartTemplateFromBg() {
      if (!ctx || !ctx.sendRuntimeMessage) return;
      try {
        var res = await sendBg({ type: 'GET_UNHEART_TEMPLATE' }, 2500);
        if (res && res.ok) {
          if (res.template && res.template.url && res.template.zpid && !capturedUnheartTemplate) {
            saveUnheartTemplate(res.template, true);
          }
          if (Array.isArray(res.pendingUnhearts) && res.pendingUnhearts.length > 0 && res.template) {
            sendBg({ type: 'FLUSH_BG_UNHEARTS' }, 2000).catch(function () {});
          }
        }
      } catch (_) {}
    }

    function saveUnheartTemplate(tpl, skipBgSync) {
      if (!tpl || !tpl.url || !tpl.zpid) return;
      capturedUnheartTemplate = tpl;
      try {
        sessionStorage.setItem(UNHEART_TEMPLATE_KEY, JSON.stringify(tpl));
      } catch (_) {}
      if (!skipBgSync && ctx && ctx.sendRuntimeMessage) {
        sendBg({ type: 'SET_UNHEART_TEMPLATE', template: tpl }, 1500).catch(function () {});
      }
      if (unheartTemplateWaiters.length > 0) {
        var waiters = unheartTemplateWaiters.splice(0, unheartTemplateWaiters.length);
        waiters.forEach(function (fn) {
          try { fn(tpl); } catch (_) {}
        });
      }
    }

    function onWindowNetTapMessage(event) {
      if (!event || !event.data) return;
      if (event.source && typeof window !== 'undefined' && event.source !== window) return;
      if (event.data.type === 'CP_ZILLOW_UNHEART_TEMPLATE' && event.data.template) {
        saveUnheartTemplate(event.data.template, false);
        return;
      }
      if (event.data.type === 'CP_PORTAL_QUERY_HASH' && event.data.operation_name && event.data.query_hash) {
        try {
          if (typeof chrome !== 'undefined' && chrome.runtime && chrome.runtime.sendMessage) {
            chrome.runtime.sendMessage({
              type: 'UPSERT_QUERY_HASH',
              portal: event.data.portal || 'zillow',
              operation_name: event.data.operation_name,
              query_hash: event.data.query_hash,
              endpoint_url: event.data.endpoint_url || null
            }, function () { void chrome.runtime.lastError; });
          }
        } catch (_) {}
        return;
      }
      if (event.data.type === 'CP_ZILLOW_DETAIL_JSON' && event.data.zpid && event.data.property) {
        try {
          var z = String(event.data.zpid);
          if (!hdpCache[z] && global.CP_Extractors && global.CP_Extractors.normalizeZillowGraphqlProperty) {
            var norm = global.CP_Extractors.normalizeZillowGraphqlProperty(
              event.data.property,
              'https://www.zillow.com/homedetails/' + z + '_zpid/'
            );
            if (norm && norm.address) {
              hdpCache[z] = norm;
            }
          }
        } catch (_) {}
      }
    }

    function onWindowNetTapCustomEvent(event) {
      if (event && event.detail && event.detail.url && event.detail.zpid) {
        saveUnheartTemplate(event.detail, false);
      }
    }

    function ensureZillowNetTap() {
      if (typeof window === 'undefined' || typeof document === 'undefined') return;
      if (!zillowNetTapListenerAttached) {
        zillowNetTapListenerAttached = true;
        window.addEventListener('message', onWindowNetTapMessage);
        window.addEventListener('cp_zillow_unheart_tpl', onWindowNetTapCustomEvent);
        hydrateStoredUnheartTemplateFromBg();
      }
      if (zillowNetTapInjected || document.getElementById('cp-zillow-net-tap-script')) {
        zillowNetTapInjected = true;
        return;
      }
      var tapUrl = '';
      try {
        if (ctx && ctx.getExtensionUrl) tapUrl = ctx.getExtensionUrl('zillow-net-tap.js');
        else if (typeof chrome !== 'undefined' && chrome.runtime && chrome.runtime.getURL) tapUrl = chrome.runtime.getURL('zillow-net-tap.js');
        else if (typeof browser !== 'undefined' && browser.runtime && browser.runtime.getURL) tapUrl = browser.runtime.getURL('zillow-net-tap.js');
      } catch (_) {}
      if (!tapUrl) return;
      try {
        var s = document.createElement('script');
        s.id = 'cp-zillow-net-tap-script';
        s.src = tapUrl;
        s.async = false;
        (document.documentElement || document.head || document.body).appendChild(s);
        zillowNetTapInjected = true;
      } catch (_) {}
    }

    function substituteZpidInTemplate(tpl, targetZpid) {
      if (!tpl || !tpl.body || !tpl.zpid) return null;
      var oldZ = String(tpl.zpid);
      var newZ = String(targetZpid);
      var nextUrl = String(tpl.url || '');
      if (oldZ && nextUrl.indexOf(oldZ) !== -1) {
        nextUrl = nextUrl.split(oldZ).join(newZ);
      }

      var nextBody = String(tpl.body);
      var oldNum = Number(oldZ);
      var newNum = Number(newZ);

      function replaceJsonNode(node) {
        if (Array.isArray(node)) return node.map(replaceJsonNode);
        if (node && typeof node === 'object') {
          var out = {};
          Object.keys(node).forEach(function (k) {
            var v = node[k];
            if ((k === 'zpid' || k === 'propertyId' || k === 'homeId') && (String(v) === oldZ || v === oldNum)) {
              out[k] = typeof v === 'number' && !isNaN(newNum) ? newNum : newZ;
            } else if (Array.isArray(v) && (k === 'zpids' || k === 'propertyIds' || k === 'homeIds')) {
              out[k] = v.map(function (item) {
                if (String(item) === oldZ || item === oldNum) {
                  return typeof item === 'number' && !isNaN(newNum) ? newNum : newZ;
                }
                return item;
              });
            } else {
              out[k] = replaceJsonNode(v);
            }
          });
          return out;
        }
        if (typeof node === 'string' && node.indexOf(oldZ) !== -1) {
          return node.split(oldZ).join(newZ);
        }
        return node;
      }

      try {
        var parsed = JSON.parse(nextBody);
        nextBody = JSON.stringify(replaceJsonNode(parsed));
      } catch (_) {
        nextBody = nextBody.split(oldZ).join(newZ);
      }

      var nextHeaders = Object.assign({}, tpl.headers || {});
      if (nextBody.trim().charAt(0) === '{' && !nextHeaders['Content-Type'] && !nextHeaders['content-type']) {
        nextHeaders['Content-Type'] = 'application/json';
      }
      return {
        url: nextUrl,
        method: tpl.method || 'POST',
        headers: nextHeaders,
        body: nextBody
      };
    }

    function findZillowCardRootByZpid(zpid) {
      if (typeof document === 'undefined') return null;
      var rec = cardRecords.get(String(zpid));
      var root = (rec && rec.card && rec.card.cardEl && rec.card.cardEl.isConnected) ? rec.card.cardEl : null;
      if (!root) {
        var link = document.querySelector('a[href*="' + String(zpid) + '_zpid"]');
        if (link && link.closest) {
          root = link.closest('article, li, [data-testid="property-card"], [data-test="property-card"], [data-testid*="saved-home"], [class*="SavedHomeCard"], [class*="MobileListCard"]') || link.parentElement;
        }
      }
      return root;
    }

    function findZillowCardHeartButton(zpid) {
      if (typeof document === 'undefined') return null;
      var root = findZillowCardRootByZpid(zpid);
      if (!root || !root.querySelectorAll) return null;
      var buttons = Array.from(root.querySelectorAll('button, [role="button"]'));
      var fallback = null;
      for (var i = 0; i < buttons.length; i++) {
        var b = buttons[i];
        if (!b || (b.closest && b.closest('.cp-card-pill-wrap'))) continue;
        var label = (b.getAttribute('aria-label') || '') + ' ' +
          (b.getAttribute('title') || '') + ' ' +
          (b.getAttribute('data-testid') || '') + ' ' +
          (b.getAttribute('data-test') || '') + ' ' +
          (b.className || '');
        if (/prev|next|carousel|photo|gallery|slide|share|hide|skip|menu|more/i.test(label)) continue;
        if (b.getAttribute('aria-pressed') === 'true' ||
          /remove|unsave|unfavorite|saved|heart|favorite/i.test(label) ||
          /property-card-save/i.test(label)) {
          return b;
        }
        if (!fallback && b.querySelector && b.querySelector('svg') && /save/i.test(label)) {
          fallback = b;
        }
      }
      return fallback;
    }

    function isConfirmedUnsaveResponse(bodyJson) {
      if (bodyJson == null) return true;
      if (typeof bodyJson !== 'object') return false;
      if (bodyJson.ok === false || bodyJson.success === false || bodyJson.removed === false || bodyJson.deleted === false || bodyJson.unhearted === false) {
        return false;
      }
      if (bodyJson.isFavorite === true || bodyJson.isSaved === true || bodyJson.saved === true) {
        return false;
      }
      var hasErrors = Array.isArray(bodyJson.errors) && bodyJson.errors.length > 0;
      if (bodyJson.data && typeof bodyJson.data === 'object') {
        var keys = Object.keys(bodyJson.data);
        for (var i = 0; i < keys.length; i++) {
          var val = bodyJson.data[keys[i]];
          if (val === false) return false;
          if (val && typeof val === 'object') {
            if (val.success === false || val.ok === false || val.removed === false || val.deleted === false) return false;
            if (val.isFavorite === true || val.isSaved === true || val.saved === true) return false;
          }
        }
        if (hasErrors && keys.length === 0) return false;
        if (hasErrors) {
          var hasPositive = keys.some(function (k) {
            var val = bodyJson.data[k];
            if (val === true) return true;
            if (val && typeof val === 'object') {
              return val.success === true || val.removed === true || val.deleted === true || val.isFavorite === false || val.isSaved === false;
            }
            return false;
          });
          if (!hasPositive) return false;
        }
        return true;
      }
      if (hasErrors) return false;
      return true;
    }

    function snapshotHeartButtonState(btn) {
      if (!btn) return null;
      var svg = btn.querySelector ? btn.querySelector('svg') : null;
      var svgPath = svg && svg.querySelector ? svg.querySelector('path') : null;
      return {
        ariaPressed: btn.getAttribute ? (btn.getAttribute('aria-pressed') || '') : '',
        ariaLabel: btn.getAttribute ? (btn.getAttribute('aria-label') || '') : '',
        title: btn.getAttribute ? (btn.getAttribute('title') || '') : '',
        fill: svgPath && svgPath.getAttribute ? (svgPath.getAttribute('fill') || '') : (svg && svg.getAttribute ? (svg.getAttribute('fill') || '') : ''),
        className: typeof btn.className === 'string' ? btn.className : ''
      };
    }

    function countVisibleBlockingDialogs() {
      if (typeof document === 'undefined' || !document.querySelectorAll) return 0;
      var nodes = document.querySelectorAll('[role="dialog"], [aria-modal="true"], [data-testid*="list-picker"], [data-testid*="save-to-list"]');
      var count = 0;
      for (var i = 0; i < nodes.length; i++) {
        var el = nodes[i];
        if (!el || (el.closest && (el.closest('#cp-search-hud') || el.closest('#cp-widget-container')))) continue;
        var rect = el.getBoundingClientRect ? el.getBoundingClientRect() : null;
        if (!rect || (rect.width > 0 && rect.height > 0)) count++;
      }
      return count;
    }

    function isModalBlockingUnsave(baselineCount) {
      if (typeof document === 'undefined') return false;
      var currentCount = countVisibleBlockingDialogs();
      if (currentCount <= baselineCount) return false;
      var dialogs = document.querySelectorAll('[role="dialog"], [aria-modal="true"], [data-testid*="list-picker"], [data-testid*="save-to-list"]');
      for (var i = 0; i < dialogs.length; i++) {
        var d = dialogs[i];
        if (!d || (d.closest && (d.closest('#cp-search-hud') || d.closest('#cp-widget-container')))) continue;
        var txt = (d.textContent || '').toLowerCase();
        if (/save to list|add to list|choose a list|sign in|log in|verify you are|captcha|human/i.test(txt)) {
          return true;
        }
      }
      return currentCount > baselineCount;
    }

    async function unheartZpidViaApi(zpid, tpl) {
      var req = substituteZpidInTemplate(tpl, zpid);
      if (!req || !req.url) return { ok: false, error: 'No unheart template' };
      for (var attempt = 0; attempt < 2; attempt++) {
        var waitNow = last429Until - Date.now();
        if (waitNow > 0) await sleep(Math.min(waitNow, 9000));
        try {
          var res = await fetch(req.url, {
            method: req.method || 'POST',
            credentials: 'include',
            headers: req.headers,
            body: req.body
          });
          if (res.status === 429 || res.status === 403) {
            registerRateLimitBackoff(6500);
            if (attempt === 0) continue;
            return { ok: false, status: res.status, error: 'HTTP ' + res.status };
          }
          if (!res.ok) return { ok: false, status: res.status, error: 'HTTP ' + res.status };
          var bodyJson = await res.json().catch(function () { return null; });
          if (!isConfirmedUnsaveResponse(bodyJson)) {
            var errMsg = (bodyJson && Array.isArray(bodyJson.errors) && bodyJson.errors[0] && bodyJson.errors[0].message)
              ? bodyJson.errors[0].message
              : 'Zillow did not confirm unsave';
            return { ok: false, error: errMsg };
          }
          return { ok: true };
        } catch (err) {
          if (attempt === 1) return { ok: false, error: err && err.message ? err.message : 'Network error' };
          await sleep(200);
        }
      }
      return { ok: false, error: 'Request failed' };
    }

    async function unheartZpidViaDom(zpid) {
      var btn = findZillowCardHeartButton(zpid);
      if (!btn) return { ok: false, reason: 'Heart button not found on card' };
      var before = snapshotHeartButtonState(btn);
      var beforeDialogs = countVisibleBlockingDialogs();
      try {
        btn.click();
        await sleep(420);
        // Bail cleanly if clicking opened a Save-to-List / login / CAPTCHA modal
        if (isModalBlockingUnsave(beforeDialogs)) {
          return { ok: false, reason: 'Modal opened (list picker or sign-in)' };
        }
        var root = findZillowCardRootByZpid(zpid);
        if (!root || !root.isConnected || !btn.isConnected) {
          return { ok: true, reason: 'Card removed from DOM' };
        }
        var afterBtn = findZillowCardHeartButton(zpid) || btn;
        var after = snapshotHeartButtonState(afterBtn);
        if (!after) return { ok: true, reason: 'Heart removed from DOM' };
        var pressedFlipped = before && before.ariaPressed === 'true' && after.ariaPressed === 'false';
        var beforeLabel = ((before && before.ariaLabel) || '') + ' ' + ((before && before.title) || '');
        var afterLabel = (after.ariaLabel || '') + ' ' + (after.title || '');
        var labelFlipped = /remove|unsave|unfavorite|saved/i.test(beforeLabel) &&
          !/remove|unsave|unfavorite|\bsaved\b/i.test(afterLabel) &&
          /save|favorite|heart/i.test(afterLabel);
        var beforeFill = String((before && before.fill) || '').trim().toLowerCase();
        var afterFill = String(after.fill || '').trim().toLowerCase();
        var fillCleared = Boolean(beforeFill && beforeFill !== 'none' && beforeFill !== 'transparent' &&
          (!afterFill || afterFill === 'none' || afterFill === 'transparent'));
        if (pressedFlipped || labelFlipped || fillCleared) {
          return { ok: true, reason: 'Verified DOM heart state flipped' };
        }
        return { ok: false, reason: 'Heart button state did not change' };
      } catch (err) {
        return { ok: false, reason: (err && err.message) ? err.message : 'DOM click failed' };
      }
    }

    function waitForUnheartTemplate(timeoutMs) {
      var existing = loadUnheartTemplate();
      if (existing) return Promise.resolve(existing);
      return new Promise(function (resolve) {
        var timer = setTimeout(function () {
          var idx = unheartTemplateWaiters.indexOf(onGot);
          if (idx >= 0) unheartTemplateWaiters.splice(idx, 1);
          resolve(loadUnheartTemplate());
        }, timeoutMs || 1400);
        function onGot(tpl) {
          clearTimeout(timer);
          resolve(tpl);
        }
        unheartTemplateWaiters.push(onGot);
      });
    }

    async function bootstrapUnheartTemplate(targetZpids) {
      ensureZillowNetTap();
      var existing = loadUnheartTemplate();
      if (existing) return { template: existing, bootstrappedZpid: null, bootstrappedVerified: false };

      var candidateZpid = null;
      for (var i = 0; i < targetZpids.length; i++) {
        if (findZillowCardHeartButton(targetZpids[i])) {
          candidateZpid = String(targetZpids[i]);
          break;
        }
      }
      if (!candidateZpid) return { template: null, bootstrappedZpid: null, bootstrappedVerified: false };

      var waitPromise = waitForUnheartTemplate(1600);
      var domRes = await unheartZpidViaDom(candidateZpid);
      var tpl = await waitPromise;
      var verified = Boolean(domRes && domRes.ok);
      return {
        template: tpl,
        bootstrappedZpid: verified ? candidateZpid : null,
        bootstrappedVerified: verified,
        bootstrappedReason: (domRes && domRes.reason) || null
      };
    }

    function updateVisibleFavoritesCountInDom(remainingCount) {
      if (!isFavoritesMode || typeof document === 'undefined') return;
      try {
        var headerNodes = document.querySelectorAll('h1, h2, [data-testid*="saved-homes-count"], [data-testid*="favorites-count"], [class*="SavedHomes"] h1, [class*="SavedHomes"] span');
        for (var i = 0; i < headerNodes.length; i++) {
          var el = headerNodes[i];
          if (!el || (el.closest && (el.closest('#cp-search-hud') || el.closest('#cp-widget-container')))) continue;
          var txt = (el.textContent || '').trim();
          if (/^\d+\s+(?:saved\s+)?(?:home|homes|propert|listing)/i.test(txt)) {
            el.textContent = txt.replace(/^\d+/, String(Math.max(0, remainingCount)));
          } else if (/\(\d+\)$/.test(txt) && /saved|favorite/i.test(txt)) {
            el.textContent = txt.replace(/\(\d+\)$/, '(' + Math.max(0, remainingCount) + ')');
          }
        }
      } catch (_) {}
    }

    function syncFavoritesClearedBanner() {
      if (!isFavoritesMode || typeof document === 'undefined') return;
      var existingBanner = document.getElementById('cp-fav-cleared-banner');
      var shouldShowServerCleared = verifiedFavoritesRemaining === 0 && cardRecords.size === 0 && failedUnheartRecords.size === 0;
      var shouldShowPendingVerify = cardRecords.size === 0 && !shouldShowServerCleared;

      if (!shouldShowServerCleared && !shouldShowPendingVerify) {
        if (existingBanner) {
          try { existingBanner.remove(); } catch (_) {}
        }
        return;
      }

      var banner = existingBanner;
      if (!banner) {
        var anchor = document.querySelector('#search-page-list-container ul, [data-testid*="saved-home"], main ul, main');
        if (!anchor || !anchor.parentNode) return;
        banner = document.createElement('div');
        banner.id = 'cp-fav-cleared-banner';
        banner.className = 'cp-fav-cleared-banner';
        try {
          if (anchor.tagName === 'MAIN') {
            anchor.insertBefore(banner, anchor.firstChild);
          } else {
            anchor.parentNode.insertBefore(banner, anchor);
          }
        } catch (_) { return; }
      }

      if (shouldShowServerCleared) {
        banner.innerHTML =
          '<div class="cp-fav-cleared-icon">✓</div>' +
          '<div class="cp-fav-cleared-text">' +
            '<strong>All Zillow Favorites imported &amp; cleared</strong>' +
            '<span>Verified 0 remaining on Zillow — ready for new favorites.</span>' +
          '</div>';
      } else if (typeof verifiedFavoritesRemaining === 'number' && verifiedFavoritesRemaining > 0) {
        banner.innerHTML =
          '<div class="cp-fav-cleared-icon">!</div>' +
          '<div class="cp-fav-cleared-text">' +
            '<strong>' + verifiedFavoritesRemaining + ' favorite(s) still on Zillow</strong>' +
            '<span>Local view updated, but Zillow has not confirmed 0 remaining yet. Refresh or use Retry Clear.</span>' +
          '</div>';
      } else {
        banner.innerHTML =
          '<div class="cp-fav-cleared-icon">…</div>' +
          '<div class="cp-fav-cleared-text">' +
            '<strong>Local favorites cleared — awaiting Zillow verification</strong>' +
            '<span>Refresh Zillow Favorites to confirm the server count reached 0.</span>' +
          '</div>';
      }
    }

    function removeCardRecordAfterUnheart(zpid) {
      var id = String(zpid);
      unheartedRecently.set(id, Date.now() + 90000);
      failedUnheartRecords.delete(id);
      stats.failedUnheart = failedUnheartRecords.size;
      var rec = cardRecords.get(id);
      var domCard = (rec && rec.card && rec.card.cardEl && rec.card.cardEl.isConnected)
        ? rec.card.cardEl
        : findZillowCardRootByZpid(id);
      if (domCard && domCard.classList) {
        domCard.classList.add('cp-fav-card-cleared');
        domCard.setAttribute('aria-hidden', 'true');
        if (domCard.parentElement && domCard.parentElement.tagName === 'LI' && domCard.parentElement.classList) {
          domCard.parentElement.classList.add('cp-fav-card-cleared');
          domCard.parentElement.setAttribute('aria-hidden', 'true');
        }
      }
      if (rec) {
        if (rec.wrapEl && rec.wrapEl.remove) {
          try { rec.wrapEl.remove(); } catch (_) {}
        }
        cardRecords.delete(id);
      }
      selectedZpids.delete(id);
      pendingUnheartSet.delete(id);
      if (reportedFavoritesTotal != null && reportedFavoritesTotal > 0) {
        reportedFavoritesTotal = Math.max(0, reportedFavoritesTotal - 1);
      }
      updateVisibleFavoritesCountInDom(reportedFavoritesTotal != null ? reportedFavoritesTotal : cardRecords.size);
      syncFavoritesClearedBanner();
      if (ctx && ctx.sendRuntimeMessage) {
        sendBg({ type: 'CLEAR_UNHEART_ZPIDS', zpids: [id] }, 1000).catch(function () {});
      }
    }

    async function verifyFavoritesRemainingCount() {
      if (!isFavoritesMode || typeof location === 'undefined') return null;
      try {
        var page1Url = buildPaginatedFavoritesUrl(location.href, 1);
        var res = await fetch(page1Url, {
          method: 'GET',
          credentials: 'include',
          headers: { 'Accept': 'text/html,application/xhtml+xml,*/*' }
        });
        if (!res.ok) return null;
        var html = await res.text();
        var favData = (global.CP_Extractors && global.CP_Extractors.extractZillowFavoritesData)
          ? global.CP_Extractors.extractZillowFavoritesData(html, page1Url, null)
          : null;
        if (!favData) return null;
        var remaining = typeof favData.totalCount === 'number'
          ? favData.totalCount
          : (Array.isArray(favData.list) ? favData.list.length : null);
        if (typeof remaining === 'number') {
          verifiedFavoritesRemaining = remaining;
          reportedFavoritesTotal = remaining;
          updateVisibleFavoritesCountInDom(remaining);
        }
        return remaining;
      } catch (_) {
        return null;
      }
    }

    function recordUnheartFailure(zpid, reason) {
      var id = String(zpid);
      var rec = cardRecords.get(id);
      var title = (rec && rec.card && (rec.card.address || rec.card.title)) || ('ZPID ' + id);
      failedUnheartRecords.set(id, { zpid: id, title: String(title), reason: String(reason || 'Could not confirm unsave on Zillow') });
      stats.failedUnheart = failedUnheartRecords.size;
    }

    async function clearFavoritesZpids(zpids, opts) {
      if (isClearingFavorites) return { removed: 0, failed: 0, verifiedRemaining: null };
      var unique = Array.from(new Set((zpids || []).map(function (z) { return String(z || '').trim(); }).filter(Boolean)));
      if (!unique.length) return { removed: 0, failed: 0, verifiedRemaining: null };

      var options = opts || {};
      isClearingFavorites = true;
      clearConfirmArmedUntil = 0;
      clearProgressDone = 0;
      clearProgressTotal = unique.length;
      updateHudSummary();

      var removed = 0;
      var failed = 0;
      var failedIds = [];

      try {
        var boot = await bootstrapUnheartTemplate(unique);
        var tpl = boot.template;
        var skippedBoot = boot.bootstrappedVerified ? boot.bootstrappedZpid : null;
        if (skippedBoot) {
          removeCardRecordAfterUnheart(skippedBoot);
          removed += 1;
          stats.cleared += 1;
          clearProgressDone += 1;
          updateHudSummary();
        }

        for (var i = 0; i < unique.length; i++) {
          var id = unique[i];
          if (id === skippedBoot) continue;
          var ok = false;
          var failReason = 'Could not confirm unsave on Zillow';
          if (tpl) {
            var apiRes = await unheartZpidViaApi(id, tpl);
            ok = Boolean(apiRes && apiRes.ok);
            if (!ok && apiRes && apiRes.error) failReason = apiRes.error;
          }
          if (!ok) {
            var domRes = await unheartZpidViaDom(id);
            ok = Boolean(domRes && domRes.ok);
            if (!ok && domRes && domRes.reason) failReason = domRes.reason;
          }
          if (ok) {
            removeCardRecordAfterUnheart(id);
            removed += 1;
            stats.cleared += 1;
          } else {
            failed += 1;
            failedIds.push(id);
            recordUnheartFailure(id, failReason);
          }
          clearProgressDone += 1;
          updateHudSummary();
          if (i < unique.length - 1) {
            await sleep(jitterMs(140, 240));
          }
        }

        if (failedIds.length > 0 && ctx && ctx.sendRuntimeMessage) {
          sendBg({ type: 'QUEUE_UNHEART_ZPIDS', zpids: failedIds, flushNow: Boolean(tpl) }, 1200).catch(function () {});
        }

        var verified = await verifyFavoritesRemainingCount();
        syncFavoritesClearedBanner();
        if (options.isAuto) {
          if (removed > 0) {
            var remAuto = verified === 0
              ? ' — verified 0 left on Zillow!'
              : (failed > 0 ? (' (' + failed + ' pending clear)') : (typeof verified === 'number' ? (' (' + verified + ' left)') : '.'));
            showHudToast('Saved & unhearted ' + removed + ' from Zillow Favorites' + remAuto, failed > 0);
          } else if (failed > 0) {
            showHudToast('Saved cleanly, but ' + failed + ' unheart(s) could not be confirmed — use Retry Clear.', true, 6000);
          }
        } else {
          if (removed > 0 && failed === 0 && verified === 0) {
            showHudToast('Cleared ' + removed + ' from Zillow Favorites — verified 0 left on Zillow!', false);
          } else if (removed > 0 && failed === 0) {
            var remText = typeof verified === 'number'
              ? (' (' + verified + ' still reported by Zillow)')
              : ' (refresh to verify 0 remaining).';
            showHudToast('Cleared ' + removed + ' from Zillow Favorites' + remText, typeof verified === 'number' && verified > 0);
          } else if (removed > 0) {
            showHudToast('Cleared ' + removed + ' favorite(s); ' + failed + ' unverified — use Retry Clear.', true, 6500);
          } else {
            showHudToast('Unheart not confirmed by Zillow — tap one heart icon on Zillow manually once (or dismiss list picker), then tap Retry Clear.', true, 7000);
          }
        }
        return { removed: removed, failed: failed, verifiedRemaining: verified };
      } finally {
        isClearingFavorites = false;
        clearProgressDone = 0;
        clearProgressTotal = 0;
        updateHudSummary();
      }
    }

    function countUnsavedAll() {
      var list = [];
      cardRecords.forEach(function (rec) {
        if (!rec.offscreen && (!rec.card.cardEl || !rec.card.cardEl.isConnected)) return;
        var st = computeCardVisualState(rec);
        if (st.kind === 'for_sale' && settings.autoSkipForSale) return;
        if (st.kind === 'prohibited' && settings.autoSkipProhibited) return;
        if ((st.kind === 'in_pipeline' || st.kind === 'saved' || st.kind === 'published') && settings.autoSkipDuplicates) return;
        if (st.kind === 'queued') return;
        list.push(rec.zpid);
      });
      return list;
    }

    function ensureViewportObserver() {
      if (typeof IntersectionObserver !== 'function') return null;
      if (intersectionObserver) return intersectionObserver;
      intersectionObserver = new IntersectionObserver(function (entries) {
        if (!active) return;
        entries.forEach(function (entry) {
          if (!entry.isIntersecting) return;
          var cardEl = entry.target;
          var matchZpid = cardEl && cardEl.getAttribute && cardEl.getAttribute('data-cp-card-zpid');
          if (!matchZpid) return;
          var rec = cardRecords.get(matchZpid);
          if (rec && !rec.offscreen) {
            injectPillIntoCard(rec);
          }
        });
      }, { rootMargin: '260px 0px' });
      return intersectionObserver;
    }

    function isCardNearViewport(cardEl) {
      if (!cardEl || !cardEl.getBoundingClientRect) return true;
      try {
        var r = cardEl.getBoundingClientRect();
        var vh = (typeof window !== 'undefined' && window.innerHeight) || 900;
        return r.bottom >= -260 && r.top <= vh + 260;
      } catch (_) {
        return true;
      }
    }

    async function scanAndSyncCards() {
      if (!active || !global.CP_Extractors || !global.CP_Extractors.extractZillowCardRefs) return;

      var now = Date.now();
      unheartedRecently.forEach(function (exp, k) {
        if (exp <= now) unheartedRecently.delete(k);
      });

      isFavoritesMode = Boolean(
        global.CP_Extractors.isZillowFavoritesPage &&
        global.CP_Extractors.isZillowFavoritesPage(location.href, document)
      );

      if (isFavoritesMode) {
        ensureZillowNetTap();
      }

      var searchCache = global.CP_Extractors.extractZillowSearchCache(document, location.href);
      var favData = (isFavoritesMode && global.CP_Extractors.extractZillowFavoritesData)
        ? global.CP_Extractors.extractZillowFavoritesData(document, location.href, document)
        : null;

      if (favData) {
        if (favData.totalCount && (!reportedFavoritesTotal || favData.totalCount > reportedFavoritesTotal)) {
          reportedFavoritesTotal = favData.totalCount;
        }
        if (favData.totalPages && favData.totalPages > favoritesTotalPages) {
          favoritesTotalPages = favData.totalPages;
        }
      }

      var cards = global.CP_Extractors.extractZillowCardRefs(document, location.href, searchCache);
      var zpids = [];
      var activeSet = new Set();

      cards.forEach(function (c) {
        if (!c || !c.zpid) return;
        if (unheartedRecently.has(String(c.zpid))) return;
        activeSet.add(c.zpid);
        zpids.push(c.zpid);
        var existing = cardRecords.get(c.zpid);
        if (existing) {
          existing.card = c;
          existing.offscreen = false;
        } else {
          cardRecords.set(c.zpid, { zpid: c.zpid, card: c, offscreen: false, forceExplicit: false });
        }
      });

      if (favData && Array.isArray(favData.list)) {
        var filteredFavList = favData.list.filter(function (item) {
          return item && item.zpid && !unheartedRecently.has(String(item.zpid));
        });
        var addedFromFav = registerFavoritesItems(filteredFavList);
        addedFromFav.forEach(function (id) {
          activeSet.add(id);
          zpids.push(id);
        });
      }

      // Prune stale disconnected cards (keep offscreen favorites!)
      cardRecords.forEach(function (rec, zpid) {
        if (rec.offscreen) {
          zpids.push(zpid);
          return;
        }
        if (!activeSet.has(zpid) && (!rec.card.cardEl || !rec.card.cardEl.isConnected)) {
          cardRecords.delete(zpid);
          selectedZpids.delete(zpid);
        }
      });

      var io = isLiteMode() ? ensureViewportObserver() : null;
      cardRecords.forEach(function (rec) {
        if (rec.offscreen || !rec.card || !rec.card.cardEl) return;
        if (io) {
          try {
            rec.card.cardEl.setAttribute('data-cp-card-zpid', rec.zpid);
            io.observe(rec.card.cardEl);
          } catch (_) {}
          if (isCardNearViewport(rec.card.cardEl)) {
            injectPillIntoCard(rec);
          }
        } else {
          injectPillIntoCard(rec);
        }
      });
      updateHudSummary();

      if (zpids.length > 0) {
        var uniqueZpids = Array.from(new Set(zpids));
        await Promise.all([
          ensureProhibitedProfiles(false),
          runBatchPreCheck(uniqueZpids)
        ]);
        if (!active) return;
        cardRecords.forEach(function (rec) {
          if (rec.offscreen || !rec.card || !rec.card.cardEl) return;
          if (!io || isCardNearViewport(rec.card.cardEl) || rec.wrapEl) {
            injectPillIntoCard(rec);
          }
        });
        updateHudSummary();
      }

      if (isFavoritesMode && (favoritesTotalPages > 1 || (reportedFavoritesTotal && reportedFavoritesTotal > cardRecords.size))) {
        discoverAllFavorites();
      }
    }

    function scheduleScan(delay) {
      if (!active) return;
      if (scanTimer) clearTimeout(scanTimer);
      var defaultDelay = isLiteMode() ? 650 : 300;
      scanTimer = setTimeout(function () {
        scanTimer = null;
        scanAndSyncCards();
      }, delay == null ? defaultDelay : delay);
    }

    function buildHudFolderLabel() {
      var def = ctx && ctx.getDefaultFolder ? ctx.getDefaultFolder() : null;
      if (!def || (!def.id && !def.name && !def.batch_id)) return 'Main Inbox (Default)';
      var isBatch = Boolean(def.is_disposable_batch || def.batch_id);
      return isBatch ? ('Batch #' + String(def.batch_id || def.name)) : String(def.name);
    }

    function renderHudFolderList() {
      if (!hudEl || !ctx) return;
      var listEl = hudEl.querySelector('#cp-hud-folder-list');
      if (!listEl) return;
      var def = ctx.getDefaultFolder ? ctx.getDefaultFolder() : null;
      var folders = ctx.getCachedFolders ? ctx.getCachedFolders() : [];
      var defId = def && def.id ? String(def.id) : '';
      var defBatch = def && def.batch_id ? String(def.batch_id) : '';

      var html = '<div class="cp-folder-option ' + (!defId && !defBatch ? 'cp-selected' : '') + '" data-folder-id="" data-folder-name="" data-batch-id="">' +
        '<span class="cp-folder-opt-icon">📥</span>' +
        '<div class="cp-folder-opt-text"><span class="cp-folder-opt-name">Main Inbox</span><span class="cp-folder-opt-sub">Unassigned imports</span></div>' +
        '<span class="cp-folder-opt-check">' + (!defId && !defBatch ? '✓' : '') + '</span>' +
      '</div>';

      folders.forEach(function (f) {
        if (!f || f.cleanup_state === 'deleted') return;
        var isB = Boolean(f.is_disposable_batch || f.batch_id);
        var isSel = (defId && String(f.id) === defId) || (defBatch && f.batch_id && String(f.batch_id) === defBatch);
        var displayName = isB ? ('Batch #' + (f.batch_id || f.name)) : String(f.name || 'Folder');
        html += '<div class="cp-folder-option ' + (isSel ? 'cp-selected' : '') + '" ' +
          'data-folder-id="' + escapeHtml(f.id || '') + '" ' +
          'data-folder-name="' + escapeHtml(f.name || '') + '" ' +
          'data-batch-id="' + escapeHtml(f.batch_id || '') + '" ' +
          'data-batch-uuid="' + escapeHtml(f.batch_uuid || '') + '" ' +
          'data-is-batch="' + (isB ? '1' : '0') + '">' +
          '<span class="cp-folder-opt-icon">' + (isB ? '📦' : escapeHtml(f.icon || '📁')) + '</span>' +
          '<div class="cp-folder-opt-text">' +
            '<span class="cp-folder-opt-name">' + escapeHtml(displayName) + '</span>' +
            (f.property_count != null ? '<span class="cp-folder-opt-sub">' + escapeHtml(String(f.property_count)) + ' listings</span>' : '') +
          '</div>' +
          '<span class="cp-folder-opt-check">' + (isSel ? '✓' : '') + '</span>' +
        '</div>';
      });
      listEl.innerHTML = html;

      listEl.querySelectorAll('.cp-folder-option').forEach(function (row) {
        row.addEventListener('click', function () {
          var fid = row.getAttribute('data-folder-id');
          var fname = row.getAttribute('data-folder-name');
          var fbatch = row.getAttribute('data-batch-id');
          var fbuuid = row.getAttribute('data-batch-uuid');
          var isB = row.getAttribute('data-is-batch') === '1';
          if (!fid && !fname && !fbatch) {
            ctx.setDefaultFolder(null);
          } else {
            ctx.setDefaultFolder({
              id: fid || null,
              name: fname || fbatch || '',
              batch_id: fbatch || null,
              batch_uuid: fbuuid || null,
              is_disposable_batch: isB,
              icon: isB ? '📦' : '📁'
            });
          }
          var pop = hudEl.querySelector('#cp-hud-folder-popover');
          if (pop) pop.classList.remove('cp-open');
          updateHudFolderPill();
          scheduleScan(30);
        });
      });
    }

    function updateHudFolderPill() {
      if (!hudEl) return;
      var def = ctx && ctx.getDefaultFolder ? ctx.getDefaultFolder() : null;
      var isB = Boolean(def && (def.is_disposable_batch || def.batch_id));
      var iconEl = hudEl.querySelector('#cp-hud-folder-icon');
      var nameEl = hudEl.querySelector('#cp-hud-folder-name');
      var triggerEl = hudEl.querySelector('#cp-hud-folder-pill');
      if (iconEl) iconEl.textContent = isB ? '📦' : '📁';
      if (nameEl) nameEl.textContent = buildHudFolderLabel();
      if (triggerEl) triggerEl.classList.toggle('cp-folder-active', Boolean(def && (def.id || def.name || def.batch_id)));
    }

    function renderFailedPanel() {
      if (!hudEl) return;
      var panel = hudEl.querySelector('#cp-hud-failed-panel');
      var summaryEl = hudEl.querySelector('#cp-hud-failed-summary');
      var listEl = hudEl.querySelector('#cp-hud-failed-list');
      var retryBtn = hudEl.querySelector('#cp-hud-retry-failed');
      if (!panel) return;

      if (failedRecords.size === 0) {
        panel.style.display = 'none';
      } else {
        panel.style.display = 'flex';
        if (summaryEl) {
          summaryEl.textContent = failedRecords.size + ' listing' + (failedRecords.size === 1 ? '' : 's') + ' failed (zero silent drops):';
        }
        if (retryBtn) {
          retryBtn.textContent = 'Retry Failed (' + failedRecords.size + ')';
        }
        if (listEl) {
          var entries = Array.from(failedRecords.values());
          var rowsHtml = entries.slice(0, 3).map(function (item) {
            return '<div class="cp-hud-failed-item">' +
              '<strong>' + escapeHtml(String(item.title).slice(0, 28)) + ':</strong> ' +
              escapeHtml(String(item.reason).slice(0, 64)) +
            '</div>';
          }).join('');
          if (entries.length > 3) {
            rowsHtml += '<div class="cp-hud-failed-more">+ ' + (entries.length - 3) + ' more — click Retry Failed</div>';
          }
          listEl.innerHTML = rowsHtml;
        }
      }

      var uPanel = hudEl.querySelector('#cp-hud-failed-unheart-panel');
      var uSummary = hudEl.querySelector('#cp-hud-failed-unheart-summary');
      var uList = hudEl.querySelector('#cp-hud-failed-unheart-list');
      var uRetry = hudEl.querySelector('#cp-hud-retry-unheart');
      if (uPanel) {
        if (failedUnheartRecords.size === 0) {
          uPanel.style.display = 'none';
        } else {
          uPanel.style.display = 'flex';
          if (uSummary) {
            uSummary.textContent = failedUnheartRecords.size + ' favorite' + (failedUnheartRecords.size === 1 ? '' : 's') + ' not yet cleared on Zillow:';
          }
          if (uRetry) {
            uRetry.textContent = 'Retry Clear (' + failedUnheartRecords.size + ')';
            uRetry.disabled = isClearingFavorites;
          }
          if (uList) {
            var uEntries = Array.from(failedUnheartRecords.values());
            var uHtml = uEntries.slice(0, 3).map(function (item) {
              return '<div class="cp-hud-failed-item">' +
                '<strong>' + escapeHtml(String(item.title).slice(0, 28)) + ':</strong> ' +
                escapeHtml(String(item.reason).slice(0, 64)) +
              '</div>';
            }).join('');
            if (uEntries.length > 3) {
              uHtml += '<div class="cp-hud-failed-more">+ ' + (uEntries.length - 3) + ' more — click Retry Clear</div>';
            }
            uList.innerHTML = uHtml;
          }
        }
      }
    }

    function updateHudFavoritesControls(detectedTotal, activeCount) {
      if (!hudEl) return;
      var unheartWrap = hudEl.querySelector('#cp-hud-unheart-wrap');
      var unheartCb = hudEl.querySelector('#cp-hud-auto-unheart');
      var clearRow = hudEl.querySelector('#cp-hud-fav-clear-row');
      var clearAllBtn = hudEl.querySelector('#cp-hud-clear-favs');
      var clearSelBtn = hudEl.querySelector('#cp-hud-clear-selected');

      if (unheartWrap) unheartWrap.style.display = isFavoritesMode ? 'inline-flex' : 'none';
      if (unheartCb) unheartCb.checked = settings.autoUnheartAfterSave !== false;
      if (clearRow) clearRow.style.display = isFavoritesMode ? 'flex' : 'none';

      var busy = activeCount > 0 || isClearingFavorites;
      if (clearAllBtn) {
        var totalForClear = detectedTotal;
        var armed = clearConfirmArmedUntil > Date.now();
        clearAllBtn.disabled = busy || totalForClear === 0;
        clearAllBtn.classList.toggle('cp-btn-confirm-armed', armed && !busy);
        if (isClearingFavorites) {
          clearAllBtn.textContent = 'Clearing Favorites…';
        } else if (armed && totalForClear > 0) {
          clearAllBtn.textContent = 'Tap Again to Clear All (' + totalForClear + ')';
        } else {
          clearAllBtn.textContent = 'Clear Zillow Favorites (' + totalForClear + ')';
        }
      }
      if (clearSelBtn) {
        if (isFavoritesMode && selectedZpids.size > 0) {
          clearSelBtn.style.display = 'inline-flex';
          clearSelBtn.disabled = busy;
          clearSelBtn.textContent = 'Unheart Selected (' + selectedZpids.size + ')';
        } else {
          clearSelBtn.style.display = 'none';
        }
      }
    }

    function updateHudSummary() {
      if (!hudEl) return;
      var unsaved = countUnsavedAll();
      var detectedTotal = cardRecords.size;
      var displayTotal = (isFavoritesMode && reportedFavoritesTotal && reportedFavoritesTotal > detectedTotal)
        ? reportedFavoritesTotal
        : detectedTotal;
      var activeCount = activeWorkers + queue.length + pendingBatch.length;

      var countEl = hudEl.querySelector('#cp-hud-stats');
      var titleEl = hudEl.querySelector('#cp-hud-title-text');
      var saveAllBtn = hudEl.querySelector('#cp-hud-save-visible');
      var saveSelBtn = hudEl.querySelector('#cp-hud-save-selected');
      var stopBtn = hudEl.querySelector('#cp-hud-stop');
      var progWrap = hudEl.querySelector('#cp-hud-progress');
      var progFill = hudEl.querySelector('#cp-hud-progress-fill');
      var progText = hudEl.querySelector('#cp-hud-progress-text');
      var miniLabel = hudEl.querySelector('#cp-hud-mini-label');
      var miniSaveBtn = hudEl.querySelector('#cp-hud-mini-save');

      if (titleEl) {
        titleEl.textContent = isFavoritesMode ? 'Favorites' : 'Search';
      }

      if (countEl) {
        var extraStats =
          (stats.dualListed > 0 ? ' • ' + stats.dualListed + ' dual' : '') +
          (stats.missingDetail > 0 ? ' • ' + stats.missingDetail + ' needs detail' : '') +
          (stats.failed > 0 ? ' • ' + stats.failed + ' failed save' : '') +
          (stats.cleared > 0 ? ' • ' + stats.cleared + ' cleared' : '') +
          ((pendingUnheartSet.size + failedUnheartRecords.size) > 0 ? ' • ' + (pendingUnheartSet.size + failedUnheartRecords.size) + ' pending clear' : '');
        if (isFavoritesMode) {
          var statusNote = favoritesDiscovering ? ' (scanning pages…)' : '';
          countEl.textContent = '★ Favorites: ' + displayTotal + ' total • ' + unsaved.length + ' unsaved' +
            (stats.saved > 0 ? ' • ' + stats.saved + ' saved' : '') + extraStats + statusNote;
        } else {
          countEl.textContent = detectedTotal + ' cards • ' + unsaved.length + ' unsaved' +
            (stats.saved > 0 ? ' • ' + stats.saved + ' saved' : '') + extraStats;
        }
      }
      if (miniLabel) {
        miniLabel.textContent = isClearingFavorites
          ? ('Clearing ' + clearProgressDone + '/' + clearProgressTotal + '…')
          : activeCount > 0
            ? ('Saving ' + activeCount + '…')
            : ((isFavoritesMode ? 'Favorites (' : 'Search (') + unsaved.length + ')');
      }
      if (miniSaveBtn) {
        if (activeCount > 0) {
          miniSaveBtn.textContent = 'Stop';
          miniSaveBtn.disabled = false;
          miniSaveBtn.classList.add('cp-mini-stop');
        } else {
          miniSaveBtn.classList.remove('cp-mini-stop');
          miniSaveBtn.textContent = unsaved.length > 0 ? ('Save All (' + unsaved.length + ')') : 'Saved';
          miniSaveBtn.disabled = unsaved.length === 0 || isClearingFavorites;
        }
      }
      if (saveAllBtn) {
        saveAllBtn.textContent = isFavoritesMode
          ? ('Save All Unsaved (' + unsaved.length + ')')
          : ('Save Unsaved (' + unsaved.length + ')');
        saveAllBtn.disabled = unsaved.length === 0 || isClearingFavorites;
      }
      if (saveSelBtn) {
        if (selectedZpids.size > 0) {
          saveSelBtn.style.display = 'inline-flex';
          saveSelBtn.textContent = 'Save Selected (' + selectedZpids.size + ')';
          saveSelBtn.disabled = isClearingFavorites;
        } else {
          saveSelBtn.style.display = 'none';
        }
      }
      if (stopBtn) {
        stopBtn.style.display = activeCount > 0 ? 'inline-flex' : 'none';
      }
      if (progWrap && progFill && progText) {
        if (isClearingFavorites && clearProgressTotal > 0) {
          progWrap.style.display = 'flex';
          var clearPct = Math.min(100, Math.round((clearProgressDone / clearProgressTotal) * 100));
          progFill.style.width = clearPct + '%';
          progText.textContent = 'Unhearting Zillow Favorites ' + clearProgressDone + '/' + clearProgressTotal +
            (last429Until > Date.now() ? ' (adaptive backoff…)' : '');
        } else if (activeCount > 0 || (stats.totalQueued > 0 && stats.completed < stats.totalQueued)) {
          progWrap.style.display = 'flex';
          var pct = stats.totalQueued > 0 ? Math.min(100, Math.round((stats.completed / stats.totalQueued) * 100)) : 0;
          progFill.style.width = pct + '%';
          progText.textContent = 'Hydrating & batching ' + stats.completed + '/' + stats.totalQueued +
            (last429Until > Date.now() ? ' (adaptive backoff…)' : '');
        } else {
          progWrap.style.display = 'none';
        }
      }
      updateHudFavoritesControls(detectedTotal, activeCount);
      renderFailedPanel();
      if ((failedRecords.size > 0 || failedUnheartRecords.size > 0) && activeCount === 0 && !isClearingFavorites && hudMinimized) {
        setHudExpandedMode('saver', true);
      }
      if (hudActiveMode === 'sniper' && sniperMounted) {
        syncHudSniperSelect();
      }
    }

    function readAllSniperFlags() {
      try {
        var raw = sessionStorage.getItem(SNIPER_FLAGS_KEY);
        return raw ? (JSON.parse(raw) || {}) : {};
      } catch (_) { return {}; }
    }

    function getCardFlagKey(zpid) {
      return 'zillow|' + String(zpid || 'current');
    }

    function getCardFlagMap(zpid) {
      var all = readAllSniperFlags();
      return all[getCardFlagKey(zpid)] || {};
    }

    function getTotalCardFlagsCount() {
      var all = readAllSniperFlags();
      var total = 0;
      cardRecords.forEach(function (_, zpid) {
        var m = all[getCardFlagKey(zpid)];
        if (m) total += Object.keys(m).length;
      });
      return total;
    }

    function toggleCardPhotoFlag(zpid, url) {
      if (!zpid || !url) return false;
      var all = readAllSniperFlags();
      var key = getCardFlagKey(zpid);
      var current = all[key] || {};
      var nowFlagged;
      if (current[url]) {
        delete current[url];
        nowFlagged = false;
      } else {
        current[url] = { flaggedAt: Date.now() };
        nowFlagged = true;
      }
      if (Object.keys(current).length === 0) delete all[key];
      else all[key] = current;
      try { sessionStorage.setItem(SNIPER_FLAGS_KEY, JSON.stringify(all)); } catch (_) {}
      return nowFlagged;
    }

    function collectCardSniperPhotos(zpid) {
      if (!zpid) return [];
      var urls = [];
      var seen = new Set();
      function pushUrl(u) {
        if (!u || typeof u !== 'string') return;
        var clean = u.trim();
        if (!/^https?:\/\//i.test(clean)) return;
        if (/\/(?:static|zillow_web|favicon|badge|icon|logo|avatar)/i.test(clean)) return;
        if (seen.has(clean)) return;
        seen.add(clean);
        urls.push(clean);
      }

      var cachedHdp = hdpCache[zpid];
      if (cachedHdp && cachedHdp.original_image_urls) {
        try {
          var arr = typeof cachedHdp.original_image_urls === 'string'
            ? JSON.parse(cachedHdp.original_image_urls || '[]')
            : cachedHdp.original_image_urls;
          if (Array.isArray(arr)) {
            arr.forEach(function (entry) {
              pushUrl(typeof entry === 'string' ? entry : (entry && entry.url));
            });
          }
        } catch (_) {}
      }

      var rec = cardRecords.get(zpid);
      if (rec && rec.card) {
        if (Array.isArray(rec.card.carousel_photos)) {
          rec.card.carousel_photos.forEach(function (entry) {
            pushUrl(typeof entry === 'string' ? entry : (entry && entry.url));
          });
        }
        if (rec.card.cardEl && rec.card.cardEl.querySelectorAll) {
          rec.card.cardEl.querySelectorAll('img').forEach(function (img) {
            if (img.closest && img.closest('.cp-card-pill-wrap')) return;
            var w = img.naturalWidth || img.width || 0;
            var h = img.naturalHeight || img.height || 0;
            if ((w > 0 && w < 80) || (h > 0 && h < 60)) return;
            pushUrl(img.currentSrc || img.getAttribute('src') || img.getAttribute('data-src'));
          });
        }
      }
      return urls;
    }

    function buildHudSniperWorkspaceUrl(zpid) {
      var base = 'https://choice-properties-site.pages.dev/admin/watermark-sniper.html';
      var def = ctx && ctx.getDefaultFolder ? ctx.getDefaultFolder() : null;
      if (def && def.batch_id) {
        return base + '?batch=' + encodeURIComponent(String(def.batch_id));
      }
      var batchEntry = zpid ? batchCheckCache[getScopeKey() + ':' + zpid] : null;
      if (batchEntry && batchEntry.pipeline_id) {
        return base + '?property_id=' + encodeURIComponent(String(batchEntry.pipeline_id));
      }
      return base + '?scope=public';
    }

    function showHudSniperFeedback(msg, isErr) {
      if (!hudEl) return;
      var fb = hudEl.querySelector('#cp-hud-sniper-feedback');
      if (!fb) return;
      if (sniperFeedbackTimer) { clearTimeout(sniperFeedbackTimer); sniperFeedbackTimer = null; }
      fb.textContent = msg;
      fb.classList.add('cp-open');
      fb.classList.toggle('cp-error', Boolean(isErr));
      sniperFeedbackTimer = setTimeout(function () {
        if (fb) fb.classList.remove('cp-open');
      }, 3200);
    }

    function applyHudSniperZoom() {
      if (!hudEl) return;
      var img = hudEl.querySelector('#cp-hud-sniper-img');
      var zoomBtn = hudEl.querySelector('#cp-hud-sniper-zoom-btn');
      var metaPill = hudEl.querySelector('#cp-hud-sniper-meta-pill');
      var mode = SNIPER_ZOOM_MODES[sniperZoomIdx] || 'fit';
      if (img) {
        img.className = 'cp-sniper-img' + (mode === 'fit' ? '' : (' cp-zoom-' + mode));
      }
      if (zoomBtn) {
        zoomBtn.textContent = SNIPER_ZOOM_LABELS[mode] || 'Fit';
        zoomBtn.classList.toggle('cp-active', mode !== 'fit');
      }
      if (metaPill) {
        var dimText = img && img.naturalWidth ? (img.naturalWidth + '×' + img.naturalHeight + ' • ') : '';
        metaPill.textContent = dimText + (SNIPER_ZOOM_LABELS[mode] || 'Fit');
      }
    }

    function updateHudSniperFlagsUi(photos) {
      if (!hudEl) return;
      var list = photos || collectCardSniperPhotos(sniperZpid);
      var flagsMap = sniperZpid ? getCardFlagMap(sniperZpid) : {};
      var cardFlagCount = Object.keys(flagsMap).length;
      var totalFlags = getTotalCardFlagsCount();
      var currentUrl = list[sniperIndex] || '';
      var isFlagged = Boolean(currentUrl && flagsMap[currentUrl]);

      var badge = hudEl.querySelector('#cp-hud-sniper-badge');
      var miniSniper = hudEl.querySelector('#cp-hud-mini-sniper');
      var stage = hudEl.querySelector('#cp-hud-sniper-stage');
      var flagBtn = hudEl.querySelector('#cp-hud-sniper-flag-btn');
      var copyBtn = hudEl.querySelector('#cp-hud-sniper-copy-btn');
      var openBtn = hudEl.querySelector('#cp-hud-sniper-open-btn');

      if (badge) {
        badge.textContent = String(totalFlags);
        badge.style.display = totalFlags > 0 ? 'inline-block' : 'none';
      }
      if (miniSniper) {
        miniSniper.classList.toggle('cp-has-flags', totalFlags > 0);
      }
      if (stage) {
        stage.classList.toggle('cp-is-flagged', isFlagged);
      }
      if (flagBtn) {
        flagBtn.disabled = !currentUrl;
        flagBtn.classList.toggle('cp-flagged', isFlagged);
        flagBtn.textContent = isFlagged ? 'Flagged ✓' : 'Flag Watermark';
      }
      if (copyBtn) {
        copyBtn.textContent = cardFlagCount > 0 ? ('Copy Flagged (' + cardFlagCount + ')') : 'Copy Photo URL';
        copyBtn.disabled = list.length === 0;
      }
      if (openBtn) {
        openBtn.href = buildHudSniperWorkspaceUrl(sniperZpid);
      }
    }

    function renderHudSniperStage() {
      if (!hudEl) return;
      var photos = collectCardSniperPhotos(sniperZpid);
      var total = photos.length;
      if (sniperIndex >= total) sniperIndex = Math.max(0, total - 1);

      var counter = hudEl.querySelector('#cp-hud-sniper-counter');
      var prevBtn = hudEl.querySelector('#cp-hud-sniper-prev');
      var nextBtn = hudEl.querySelector('#cp-hud-sniper-next');
      var img = hudEl.querySelector('#cp-hud-sniper-img');
      var msg = hudEl.querySelector('#cp-hud-sniper-stage-msg');

      if (counter) counter.textContent = total > 0 ? ((sniperIndex + 1) + ' / ' + total) : '0 / 0';
      if (prevBtn) prevBtn.disabled = total <= 1;
      if (nextBtn) nextBtn.disabled = total <= 1;

      if (!sniperZpid || total === 0) {
        if (img) {
          img.removeAttribute('src');
          img.style.display = 'none';
        }
        if (msg) {
          var noCard = !sniperZpid;
          msg.innerHTML = noCard
            ? '<span>No listing cards detected on this page yet.</span>'
            : ('<span>No listing photos loaded for this card yet.</span>' +
               '<button type="button" class="cp-sniper-tool-btn" id="cp-hud-sniper-rescan">Rescan Photos</button>');
          msg.classList.add('cp-open');
          var rescan = msg.querySelector('#cp-hud-sniper-rescan');
          if (rescan) {
            rescan.addEventListener('click', function (ev) {
              ev.stopPropagation();
              var rec = cardRecords.get(sniperZpid);
              if (rec && collectCardSniperPhotos(sniperZpid).length === 0) {
                rescan.disabled = true;
                rescan.textContent = 'Loading…';
                fetchZillowHdpFromNetwork(rec.card, { allowBgRescue: false }).then(function () {
                  renderHudSniperStage();
                  if (collectCardSniperPhotos(sniperZpid).length === 0) {
                    showHudSniperFeedback('Still no photos found for this card.', true);
                  }
                }).catch(function () {
                  renderHudSniperStage();
                });
              } else {
                renderHudSniperStage();
              }
            });
          }
        }
        applyHudSniperZoom();
        updateHudSniperFlagsUi(photos);
        return;
      }

      if (msg) msg.classList.remove('cp-open');
      if (img) {
        img.style.display = 'block';
        var targetUrl = photos[sniperIndex];
        if (img.getAttribute('src') !== targetUrl) {
          img.src = targetUrl;
        }
      }
      applyHudSniperZoom();
      updateHudSniperFlagsUi(photos);
    }

    function syncHudSniperSelect() {
      if (!hudEl || !sniperMounted) return;
      var select = hudEl.querySelector('#cp-hud-sniper-listing');
      if (!select) return;
      var optionsHtml = '';
      var ids = [];
      cardRecords.forEach(function (rec, zpid) {
        if (!rec.offscreen && (!rec.card.cardEl || !rec.card.cardEl.isConnected)) return;
        ids.push(zpid);
        var label = (rec.card && (rec.card.address || rec.card.title)) || ('Listing #' + zpid);
        var rent = rec.card && rec.card.monthly_rent ? (' • $' + Number(rec.card.monthly_rent).toLocaleString()) : '';
        optionsHtml += '<option value="' + escapeHtml(zpid) + '">' + escapeHtml(String(label).slice(0, 42) + rent) + '</option>';
      });
      if (!ids.length) {
        sniperZpid = '';
        select.innerHTML = '<option value="">No cards detected</option>';
        select.disabled = true;
      } else {
        select.disabled = false;
        select.innerHTML = optionsHtml;
        if (!sniperZpid || ids.indexOf(sniperZpid) === -1) {
          sniperZpid = ids[0];
          sniperIndex = 0;
          sniperZoomIdx = 0;
        }
        select.value = sniperZpid;
      }
      if (hudActiveMode === 'sniper') {
        renderHudSniperStage();
      } else {
        updateHudSniperFlagsUi();
      }
    }

    function ensureHudSniperMounted() {
      if (!hudEl || sniperMounted) return;
      var sniperPane = hudEl.querySelector('#cp-hud-sniper-pane');
      if (!sniperPane) return;
      sniperPane.innerHTML =
        '<div class="cp-sniper-select-row">' +
          '<select id="cp-hud-sniper-listing" class="cp-sniper-select" aria-label="Select property to inspect"></select>' +
        '</div>' +
        '<div class="cp-sniper-stage cp-guides-on" id="cp-hud-sniper-stage">' +
          '<img class="cp-sniper-img" id="cp-hud-sniper-img" alt="Watermark inspection preview" referrerpolicy="no-referrer" />' +
          '<div class="cp-sniper-guides" aria-hidden="true">' +
            '<div class="cp-sniper-guide-corner cp-guide-tl"></div>' +
            '<div class="cp-sniper-guide-corner cp-guide-tr"></div>' +
            '<div class="cp-sniper-guide-corner cp-guide-bl"></div>' +
            '<div class="cp-sniper-guide-corner cp-guide-br"></div>' +
          '</div>' +
          '<span class="cp-sniper-meta-pill" id="cp-hud-sniper-meta-pill">Fit</span>' +
          '<span class="cp-sniper-flagged-pill">Flagged</span>' +
          '<div class="cp-sniper-stage-msg" id="cp-hud-sniper-stage-msg"></div>' +
        '</div>' +
        '<div class="cp-sniper-nav-row">' +
          '<div class="cp-sniper-nav-group">' +
            '<button type="button" class="cp-sniper-tool-btn" id="cp-hud-sniper-prev" aria-label="Previous photo">‹</button>' +
            '<span class="cp-sniper-counter" id="cp-hud-sniper-counter">0 / 0</span>' +
            '<button type="button" class="cp-sniper-tool-btn" id="cp-hud-sniper-next" aria-label="Next photo">›</button>' +
          '</div>' +
          '<div class="cp-sniper-nav-group">' +
            '<button type="button" class="cp-sniper-tool-btn cp-active" id="cp-hud-sniper-guides-btn" aria-pressed="true">Guides</button>' +
            '<button type="button" class="cp-sniper-tool-btn" id="cp-hud-sniper-zoom-btn" title="Cycle corner zoom">Fit</button>' +
          '</div>' +
        '</div>' +
        '<div class="cp-sniper-actions">' +
          '<button type="button" class="cp-sniper-flag-btn" id="cp-hud-sniper-flag-btn">Flag Watermark</button>' +
          '<button type="button" class="cp-btn-secondary" id="cp-hud-sniper-copy-btn">Copy Flagged (0)</button>' +
          '<a class="cp-btn-primary-sm" id="cp-hud-sniper-open-btn" target="_blank" rel="noopener noreferrer" href="' + escapeHtml(buildHudSniperWorkspaceUrl(sniperZpid)) + '">Choice Sniper ↗</a>' +
        '</div>' +
        '<div class="cp-sniper-feedback" id="cp-hud-sniper-feedback"></div>';

      sniperMounted = true;

      var hSniperSelect = sniperPane.querySelector('#cp-hud-sniper-listing');
      var hSniperImg = sniperPane.querySelector('#cp-hud-sniper-img');
      var hSniperStage = sniperPane.querySelector('#cp-hud-sniper-stage');
      var hSniperStageMsg = sniperPane.querySelector('#cp-hud-sniper-stage-msg');
      var hSniperGuidesBtn = sniperPane.querySelector('#cp-hud-sniper-guides-btn');
      if (hSniperSelect) {
        hSniperSelect.addEventListener('change', function () {
          sniperZpid = hSniperSelect.value || '';
          sniperIndex = 0;
          sniperZoomIdx = 0;
          renderHudSniperStage();
        });
      }
      if (hSniperImg) {
        hSniperImg.addEventListener('load', function () {
          if (hSniperStageMsg) hSniperStageMsg.classList.remove('cp-open');
          applyHudSniperZoom();
        });
        hSniperImg.addEventListener('error', function () {
          var photos = collectCardSniperPhotos(sniperZpid);
          if (!hSniperStageMsg) return;
          hSniperStageMsg.innerHTML = '<span>Preview image failed to load.</span>' +
            '<div style="display:flex;gap:6px"><button type="button" class="cp-sniper-tool-btn" id="cp-hud-sniper-retry">Retry</button>' +
            (photos.length > 1 ? '<button type="button" class="cp-sniper-tool-btn" id="cp-hud-sniper-skip">Next Photo</button>' : '') +
            '</div>';
          hSniperStageMsg.classList.add('cp-open');
          var rBtn = hSniperStageMsg.querySelector('#cp-hud-sniper-retry');
          var sBtn = hSniperStageMsg.querySelector('#cp-hud-sniper-skip');
          if (rBtn) {
            rBtn.addEventListener('click', function (ev) {
              ev.stopPropagation();
              var u = photos[sniperIndex];
              if (!u) return;
              hSniperStageMsg.classList.remove('cp-open');
              hSniperImg.src = u + (u.indexOf('?') >= 0 ? '&' : '?') + '_cp_retry=' + Date.now();
            });
          }
          if (sBtn) {
            sBtn.addEventListener('click', function (ev) {
              ev.stopPropagation();
              sniperIndex = (sniperIndex + 1) % photos.length;
              renderHudSniperStage();
            });
          }
        });
        hSniperImg.addEventListener('click', function () {
          sniperZoomIdx = (sniperZoomIdx + 1) % SNIPER_ZOOM_MODES.length;
          applyHudSniperZoom();
        });
      }
      sniperPane.querySelector('#cp-hud-sniper-prev').addEventListener('click', function () {
        var photos = collectCardSniperPhotos(sniperZpid);
        if (photos.length <= 1) return;
        sniperIndex = (sniperIndex - 1 + photos.length) % photos.length;
        sniperZoomIdx = 0;
        renderHudSniperStage();
      });
      sniperPane.querySelector('#cp-hud-sniper-next').addEventListener('click', function () {
        var photos = collectCardSniperPhotos(sniperZpid);
        if (photos.length <= 1) return;
        sniperIndex = (sniperIndex + 1) % photos.length;
        sniperZoomIdx = 0;
        renderHudSniperStage();
      });
      if (hSniperGuidesBtn) {
        hSniperGuidesBtn.addEventListener('click', function () {
          sniperGuidesOn = !sniperGuidesOn;
          if (hSniperStage) hSniperStage.classList.toggle('cp-guides-on', sniperGuidesOn);
          hSniperGuidesBtn.classList.toggle('cp-active', sniperGuidesOn);
          hSniperGuidesBtn.setAttribute('aria-pressed', sniperGuidesOn ? 'true' : 'false');
        });
      }
      sniperPane.querySelector('#cp-hud-sniper-zoom-btn').addEventListener('click', function () {
        sniperZoomIdx = (sniperZoomIdx + 1) % SNIPER_ZOOM_MODES.length;
        applyHudSniperZoom();
      });
      sniperPane.querySelector('#cp-hud-sniper-flag-btn').addEventListener('click', function () {
        var photos = collectCardSniperPhotos(sniperZpid);
        var url = photos[sniperIndex];
        if (!url || !sniperZpid) return;
        var nowFlagged = toggleCardPhotoFlag(sniperZpid, url);
        updateHudSniperFlagsUi(photos);
        showHudSniperFeedback(nowFlagged ? 'Photo flagged for watermark cleanup.' : 'Flag removed.', false);
      });
      sniperPane.querySelector('#cp-hud-sniper-copy-btn').addEventListener('click', async function () {
        var photos = collectCardSniperPhotos(sniperZpid);
        var flagsMap = sniperZpid ? getCardFlagMap(sniperZpid) : {};
        var flaggedList = Object.keys(flagsMap);
        var textToCopy = flaggedList.length > 0 ? flaggedList.join('\n') : (photos[sniperIndex] || '');
        if (!textToCopy) {
          showHudSniperFeedback('No photo URL available to copy.', true);
          return;
        }
        try {
          if (navigator.clipboard && navigator.clipboard.writeText) {
            await navigator.clipboard.writeText(textToCopy);
            showHudSniperFeedback(flaggedList.length > 0 ? ('Copied ' + flaggedList.length + ' flagged URL(s).') : 'Copied photo URL.', false);
          } else {
            showHudSniperFeedback('Clipboard access unavailable on this page.', true);
          }
        } catch (_) {
          showHudSniperFeedback('Could not copy to clipboard.', true);
        }
      });
    }

    function setHudExpandedMode(mode, expand) {
      if (!hudEl) return;
      hudActiveMode = mode === 'sniper' ? 'sniper' : 'saver';
      if (expand) {
        hudMinimized = false;
        hudEl.style.display = '';
        hudEl.classList.remove('cp-hud-minimized');
      }
      var isSniper = hudActiveMode === 'sniper';
      if (isSniper) {
        ensureHudSniperMounted();
      }
      var tabSaver = hudEl.querySelector('#cp-hud-tab-saver');
      var tabSniper = hudEl.querySelector('#cp-hud-tab-sniper');
      var saverPane = hudEl.querySelector('#cp-hud-saver-pane');
      var sniperPane = hudEl.querySelector('#cp-hud-sniper-pane');
      if (tabSaver) {
        tabSaver.classList.toggle('cp-tab-active', !isSniper);
        tabSaver.setAttribute('aria-selected', isSniper ? 'false' : 'true');
      }
      if (tabSniper) {
        tabSniper.classList.toggle('cp-tab-active', isSniper);
        tabSniper.setAttribute('aria-selected', isSniper ? 'true' : 'false');
      }
      if (saverPane) saverPane.classList.toggle('cp-pane-active', !isSniper);
      if (sniperPane) sniperPane.classList.toggle('cp-pane-active', isSniper);
      if (isSniper) {
        syncHudSniperSelect();
      }
      requestAnimationFrame(function () { clampHudToViewport(hudEl); });
    }

    function clampHudToViewport(el) {
      if (!el || !el.isConnected) return;
      if (!el._userPositioned) return;
      var rect = el.getBoundingClientRect();
      var vw = (window.visualViewport && window.visualViewport.width) || window.innerWidth || document.documentElement.clientWidth || 1024;
      var vh = (window.visualViewport && window.visualViewport.height) || window.innerHeight || document.documentElement.clientHeight || 768;
      var maxLeft = Math.max(8, vw - rect.width - 8);
      var maxTop = Math.max(8, vh - rect.height - 8);
      var clampedLeft = Math.min(Math.max(8, rect.left), maxLeft);
      var clampedTop = Math.min(Math.max(8, rect.top), maxTop);
      el.style.left = clampedLeft + 'px';
      el.style.top = clampedTop + 'px';
      el.style.right = 'auto';
      el.style.bottom = 'auto';
    }

    function restoreHudPosition(el) {
      if (!el) return;
      try {
        var raw = localStorage.getItem(HUD_POS_KEY);
        if (!raw) return;
        var pos = JSON.parse(raw);
        if (pos && typeof pos.left === 'number' && typeof pos.top === 'number') {
          el._userPositioned = true;
          el.style.right = 'auto';
          el.style.bottom = 'auto';
          el.style.left = pos.left + 'px';
          el.style.top = pos.top + 'px';
          requestAnimationFrame(function () { clampHudToViewport(el); });
        }
      } catch (_) {}
    }

    function persistHudPosition(el) {
      if (!el || !el._userPositioned) return;
      try {
        var rect = el.getBoundingClientRect();
        localStorage.setItem(HUD_POS_KEY, JSON.stringify({ left: Math.round(rect.left), top: Math.round(rect.top) }));
      } catch (_) {}
    }

    function attachHudDraggable(el) {
      if (!el) return function () {};
      var header = el.querySelector('#cp-hud-header');
      var miniTrigger = el.querySelector('#cp-hud-mini-trigger');
      var dragging = false;
      var movedBeyondThreshold = false;
      var startX = 0, startY = 0;
      var initLeft = 0, initTop = 0;
      var suppressClickUntil = 0;

      function beginDrag(clientX, clientY, target) {
        if (target && target.closest('.cp-header-btn, .cp-hud-mini-save, .cp-mini-icon-btn, .cp-mode-tab, input, select, textarea, a')) return false;
        dragging = true;
        movedBeyondThreshold = false;
        startX = clientX;
        startY = clientY;
        var rect = el.getBoundingClientRect();
        initLeft = rect.left;
        initTop = rect.top;
        return true;
      }

      function moveDrag(clientX, clientY) {
        if (!dragging) return false;
        var dx = clientX - startX;
        var dy = clientY - startY;
        if (!movedBeyondThreshold) {
          if (Math.hypot(dx, dy) < 6) return false;
          movedBeyondThreshold = true;
          el.classList.add('cp-dragging');
          el.style.transition = 'none';
          el.style.right = 'auto';
          el.style.bottom = 'auto';
          el.style.left = initLeft + 'px';
          el.style.top = initTop + 'px';
          el._userPositioned = true;
        }
        var rect = el.getBoundingClientRect();
        var vw = (window.visualViewport && window.visualViewport.width) || window.innerWidth || document.documentElement.clientWidth || 1024;
        var vh = (window.visualViewport && window.visualViewport.height) || window.innerHeight || document.documentElement.clientHeight || 768;
        var maxLeft = Math.max(8, vw - rect.width - 8);
        var maxTop = Math.max(8, vh - rect.height - 8);
        el.style.left = Math.min(Math.max(8, initLeft + dx), maxLeft) + 'px';
        el.style.top = Math.min(Math.max(8, initTop + dy), maxTop) + 'px';
        return true;
      }

      function endDrag() {
        if (!dragging) return;
        dragging = false;
        el.classList.remove('cp-dragging');
        el.style.transition = '';
        if (movedBeyondThreshold) {
          suppressClickUntil = Date.now() + 260;
          persistHudPosition(el);
        }
        movedBeyondThreshold = false;
      }

      function onMouseDown(e) {
        if (e.button !== 0) return;
        beginDrag(e.clientX, e.clientY, e.target);
      }

      function onTouchStart(e) {
        if (e.touches && e.touches.length === 1) {
          beginDrag(e.touches[0].clientX, e.touches[0].clientY, e.target);
        }
      }

      function onMouseMove(e) {
        if (dragging && moveDrag(e.clientX, e.clientY)) {
          e.preventDefault();
        }
      }

      function onTouchMove(e) {
        if (dragging && e.touches && e.touches.length === 1) {
          if (moveDrag(e.touches[0].clientX, e.touches[0].clientY)) {
            e.preventDefault();
          }
        }
      }

      function onResize() {
        clampHudToViewport(el);
      }

      if (header) {
        header.addEventListener('mousedown', onMouseDown);
        header.addEventListener('touchstart', onTouchStart, { passive: true });
      }
      if (miniTrigger) {
        miniTrigger.addEventListener('mousedown', onMouseDown);
        miniTrigger.addEventListener('touchstart', onTouchStart, { passive: true });
        miniTrigger.addEventListener('click', function (e) {
          if (Date.now() < suppressClickUntil) {
            e.preventDefault();
            e.stopImmediatePropagation();
          }
        }, true);
      }

      window.addEventListener('mousemove', onWinMouseMoveSafe);
      window.addEventListener('touchmove', onWinTouchMoveSafe, { passive: false });
      window.addEventListener('mouseup', endDrag);
      window.addEventListener('touchend', endDrag);
      window.addEventListener('resize', onResize);
      if (window.visualViewport) {
        window.visualViewport.addEventListener('resize', onResize);
        window.visualViewport.addEventListener('scroll', onResize);
      }

      function onWinMouseMoveSafe(e) { onMouseMove(e); }
      function onWinTouchMoveSafe(e) { onTouchMove(e); }

      return function cleanup() {
        window.removeEventListener('mousemove', onWinMouseMoveSafe);
        window.removeEventListener('touchmove', onWinTouchMoveSafe);
        window.removeEventListener('mouseup', endDrag);
        window.removeEventListener('touchend', endDrag);
        window.removeEventListener('resize', onResize);
        if (window.visualViewport) {
          window.visualViewport.removeEventListener('resize', onResize);
          window.visualViewport.removeEventListener('scroll', onResize);
        }
      };
    }

    function mountHud() {
      if (hudEl) return;
      hudMinimized = true;
      hudActiveMode = 'saver';
      var el = document.createElement('div');
      el.id = 'cp-search-hud';
      el.className = 'cp-hud-minimized';
      el.innerHTML =
        '<div class="cp-hud-mini" id="cp-hud-mini-trigger" title="Choice Properties assistant">' +
          '<button type="button" class="cp-hud-mini-expand" id="cp-hud-mini-expand" aria-label="Expand Choice batch tools">' +
            '<div class="cp-logo-icon">' +
              '<svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="#fff" stroke-width="2.5"><rect x="3" y="3" width="7" height="7"></rect><rect x="14" y="3" width="7" height="7"></rect><rect x="3" y="14" width="7" height="7"></rect><rect x="14" y="14" width="7" height="7"></rect></svg>' +
            '</div>' +
            '<span id="cp-hud-mini-label">Search (0)</span>' +
          '</button>' +
          '<div class="cp-mini-actions">' +
            '<button type="button" class="cp-hud-mini-save" id="cp-hud-mini-save" aria-label="Save unsaved cards">Save All (0)</button>' +
            '<button type="button" class="cp-mini-icon-btn" id="cp-hud-mini-sniper" title="Open Watermark Sniper" aria-label="Open Watermark Sniper">' +
              '<svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round"><circle cx="12" cy="12" r="7"/><line x1="12" y1="2" x2="12" y2="6"/><line x1="12" y1="18" x2="12" y2="22"/><line x1="2" y1="12" x2="6" y2="12"/><line x1="18" y1="12" x2="22" y2="12"/></svg>' +
            '</button>' +
          '</div>' +
        '</div>' +
        '<div class="cp-hud-body">' +
          '<div class="cp-hud-header" id="cp-hud-header" title="Drag to move anywhere on screen">' +
            '<div class="cp-hud-title-row">' +
              '<span class="cp-drag-grip" title="Drag to move">' +
                '<svg width="10" height="14" viewBox="0 0 10 14" fill="currentColor">' +
                  '<circle cx="2" cy="2" r="1.5"/><circle cx="8" cy="2" r="1.5"/>' +
                  '<circle cx="2" cy="7" r="1.5"/><circle cx="8" cy="7" r="1.5"/>' +
                  '<circle cx="2" cy="12" r="1.5"/><circle cx="8" cy="12" r="1.5"/>' +
                '</svg>' +
              '</span>' +
              '<div class="cp-logo-icon">' +
                '<svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="#fff" stroke-width="2.5"><path d="M3 9l9-7 9 7v11a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2z"></path></svg>' +
              '</div>' +
              '<span id="cp-hud-title-text">Search</span>' +
            '</div>' +
            '<div class="cp-mode-switch" role="tablist" aria-label="Choice tools">' +
              '<button type="button" class="cp-mode-tab cp-tab-active" id="cp-hud-tab-saver" role="tab" aria-selected="true">Saver</button>' +
              '<button type="button" class="cp-mode-tab" id="cp-hud-tab-sniper" role="tab" aria-selected="false">Sniper <span class="cp-tab-count" id="cp-hud-sniper-badge" style="display:none">0</span></button>' +
            '</div>' +
            '<div class="cp-header-badges">' +
              '<button type="button" class="cp-header-btn" id="cp-hud-btn-min" title="Minimize" aria-label="Minimize">_</button>' +
              '<button type="button" class="cp-header-btn" id="cp-hud-btn-close" title="Hide Search Saver" aria-label="Close">×</button>' +
            '</div>' +
          '</div>' +
          '<div class="cp-hud-content">' +
            '<div class="cp-pane cp-pane-active" id="cp-hud-saver-pane">' +
              '<div class="cp-hud-stats" id="cp-hud-stats">Scanning Zillow cards…</div>' +
              '<div class="cp-folder-bar">' +
                '<button type="button" class="cp-folder-pill-trigger" id="cp-hud-folder-pill">' +
                  '<div class="cp-folder-pill-left">' +
                    '<span class="cp-folder-pill-icon" id="cp-hud-folder-icon">📁</span>' +
                    '<div class="cp-folder-pill-text">' +
                      '<span class="cp-folder-pill-label">Target:</span>' +
                      '<span class="cp-folder-pill-name" id="cp-hud-folder-name">Main Inbox</span>' +
                    '</div>' +
                  '</div>' +
                  '<span class="cp-folder-pill-action">Switch ▾</span>' +
                '</button>' +
                '<div class="cp-folder-popover" id="cp-hud-folder-popover">' +
                  '<div class="cp-folder-popover-header">' +
                    '<span class="cp-folder-popover-title">Target Pipeline Batch / Folder</span>' +
                    '<button type="button" class="cp-folder-popover-close" id="cp-hud-popover-close">×</button>' +
                  '</div>' +
                  '<div class="cp-folder-list" id="cp-hud-folder-list"></div>' +
                  '<div class="cp-folder-divider"></div>' +
                  '<button type="button" class="cp-folder-create-toggle" id="cp-hud-create-toggle">+ Create Batch / Folder</button>' +
                  '<div class="cp-folder-create-form" id="cp-hud-create-form">' +
                    '<input type="text" id="cp-hud-new-folder-name" class="cp-folder-input" placeholder="4-digit Batch (e.g. 4821) or Folder" autocomplete="off" />' +
                    '<div id="cp-hud-folder-err" style="display:none;font-size:11px;color:#fca5a5"></div>' +
                    '<div class="cp-folder-form-actions">' +
                      '<button type="button" class="cp-folder-btn-cancel" id="cp-hud-folder-cancel">Cancel</button>' +
                      '<button type="button" class="cp-folder-btn-submit" id="cp-hud-folder-submit">Create</button>' +
                    '</div>' +
                  '</div>' +
                '</div>' +
              '</div>' +
              '<div class="cp-hud-toggles">' +
                '<label class="cp-hud-chk"><input type="checkbox" id="cp-hud-skip-sale" ' + (settings.autoSkipForSale ? 'checked' : '') + '><span>Skip For-Sale</span></label>' +
                '<label class="cp-hud-chk"><input type="checkbox" id="cp-hud-skip-dupes" ' + (settings.autoSkipDuplicates ? 'checked' : '') + '><span>Skip In-Batch</span></label>' +
                '<label class="cp-hud-chk"><input type="checkbox" id="cp-hud-skip-proh" ' + (settings.autoSkipProhibited ? 'checked' : '') + '><span>Skip Blocked</span></label>' +
                '<label class="cp-hud-chk" id="cp-hud-unheart-wrap" style="display:none"><input type="checkbox" id="cp-hud-auto-unheart" ' + (settings.autoUnheartAfterSave !== false ? 'checked' : '') + '><span>Auto-Unheart</span></label>' +
              '</div>' +
              '<div class="cp-hud-progress" id="cp-hud-progress" style="display:none">' +
                '<span class="cp-hud-progress-text" id="cp-hud-progress-text">Hydrating…</span>' +
                '<div class="cp-progress-bar-track"><div class="cp-progress-bar-fill" id="cp-hud-progress-fill"></div></div>' +
              '</div>' +
              '<div class="cp-hud-failed-panel" id="cp-hud-failed-panel" style="display:none">' +
                '<div class="cp-hud-failed-header">' +
                  '<span id="cp-hud-failed-summary">Some listings failed</span>' +
                  '<button type="button" class="cp-hud-btn-dismiss" id="cp-hud-clear-failed">Dismiss</button>' +
                '</div>' +
                '<div class="cp-hud-failed-list" id="cp-hud-failed-list"></div>' +
                '<button type="button" class="cp-hud-btn-retry" id="cp-hud-retry-failed">Retry Failed (0)</button>' +
              '</div>' +
              '<div class="cp-hud-failed-panel" id="cp-hud-failed-unheart-panel" style="display:none">' +
                '<div class="cp-hud-failed-header">' +
                  '<span id="cp-hud-failed-unheart-summary">Some favorites were not cleared</span>' +
                  '<button type="button" class="cp-hud-btn-dismiss" id="cp-hud-clear-failed-unheart">Dismiss</button>' +
                '</div>' +
                '<div class="cp-hud-failed-list" id="cp-hud-failed-unheart-list"></div>' +
                '<button type="button" class="cp-hud-btn-retry" id="cp-hud-retry-unheart">Retry Clear (0)</button>' +
              '</div>' +
              '<div class="cp-hud-actions">' +
                '<button type="button" class="cp-hud-btn-primary" id="cp-hud-save-visible">Save Unsaved (0)</button>' +
                '<button type="button" class="cp-hud-btn-secondary" id="cp-hud-save-selected" style="display:none">Save Selected (0)</button>' +
                '<button type="button" class="cp-hud-btn-stop" id="cp-hud-stop" style="display:none">Stop</button>' +
              '</div>' +
              '<div class="cp-hud-fav-clear-row" id="cp-hud-fav-clear-row" style="display:none">' +
                '<button type="button" class="cp-hud-btn-danger-outline" id="cp-hud-clear-favs">Clear Zillow Favorites (0)</button>' +
                '<button type="button" class="cp-hud-btn-danger-outline" id="cp-hud-clear-selected" style="display:none">Unheart Selected (0)</button>' +
              '</div>' +
              '<div class="cp-hud-toast" id="cp-hud-toast"></div>' +
            '</div>' +
            '<div class="cp-pane" id="cp-hud-sniper-pane"></div>' +
          '</div>' +
        '</div>';

      document.body.appendChild(el);
      hudEl = el;
      sniperMounted = false;
      applyLiteModeClasses();
      restoreHudPosition(el);
      hudDragCleanup = attachHudDraggable(el);
      updateHudFolderPill();
      renderHudFolderList();

      // Wire events
      el.querySelector('#cp-hud-btn-min').addEventListener('click', function () {
        var openPop = el.querySelector('#cp-hud-folder-popover.cp-open');
        if (openPop) openPop.classList.remove('cp-open');
        hudMinimized = true;
        el.classList.add('cp-hud-minimized');
        requestAnimationFrame(function () { clampHudToViewport(el); });
      });
      el.querySelector('#cp-hud-mini-expand').addEventListener('click', function () {
        setHudExpandedMode('saver', true);
      });
      el.querySelector('#cp-hud-mini-sniper').addEventListener('click', function (e) {
        e.stopPropagation();
        setHudExpandedMode('sniper', true);
      });
      el.querySelector('#cp-hud-mini-save').addEventListener('click', async function (e) {
        e.stopPropagation();
        var activeCount = activeWorkers + queue.length + pendingBatch.length;
        if (activeCount > 0) {
          queueStopped = true;
          queue = [];
          updateHudSummary();
          return;
        }
        if (isFavoritesMode && favoritesDiscoveryPromise) {
          try { await favoritesDiscoveryPromise; } catch (_) {}
        }
        var list = countUnsavedAll();
        if (list.length > 0) enqueueSave(list, false);
      });
      el.querySelector('#cp-hud-tab-saver').addEventListener('click', function () {
        setHudExpandedMode('saver', false);
      });
      el.querySelector('#cp-hud-tab-sniper').addEventListener('click', function () {
        setHudExpandedMode('sniper', false);
      });
      el.querySelector('#cp-hud-btn-close').addEventListener('click', function () {
        el.style.display = 'none';
      });
      el.querySelector('#cp-hud-save-visible').addEventListener('click', async function () {
        if (isFavoritesMode && favoritesDiscoveryPromise) {
          try { await favoritesDiscoveryPromise; } catch (_) {}
        }
        var list = countUnsavedAll();
        if (list.length > 0) enqueueSave(list, false);
      });
      el.querySelector('#cp-hud-save-selected').addEventListener('click', function () {
        var list = Array.from(selectedZpids);
        if (list.length > 0) enqueueSave(list, true);
      });
      el.querySelector('#cp-hud-clear-favs').addEventListener('click', async function () {
        if (isClearingFavorites || !isFavoritesMode) return;
        if (favoritesDiscoveryPromise) {
          try { await favoritesDiscoveryPromise; } catch (_) {}
        }
        var ids = Array.from(cardRecords.keys());
        if (!ids.length) return;
        if (Date.now() > clearConfirmArmedUntil) {
          clearConfirmArmedUntil = Date.now() + 5000;
          if (clearConfirmResetTimer) clearTimeout(clearConfirmResetTimer);
          clearConfirmResetTimer = setTimeout(function () {
            clearConfirmResetTimer = null;
            clearConfirmArmedUntil = 0;
            updateHudSummary();
          }, 5100);
          updateHudSummary();
          return;
        }
        if (clearConfirmResetTimer) { clearTimeout(clearConfirmResetTimer); clearConfirmResetTimer = null; }
        clearConfirmArmedUntil = 0;
        await clearFavoritesZpids(ids, { isAuto: false });
      });
      el.querySelector('#cp-hud-clear-selected').addEventListener('click', async function () {
        if (isClearingFavorites || !isFavoritesMode) return;
        var ids = Array.from(selectedZpids);
        if (ids.length > 0) {
          await clearFavoritesZpids(ids, { isAuto: false });
        }
      });
      el.querySelector('#cp-hud-retry-failed').addEventListener('click', function () {
        var retryIds = Array.from(failedRecords.keys());
        if (retryIds.length > 0) enqueueSave(retryIds, true);
      });
      el.querySelector('#cp-hud-clear-failed').addEventListener('click', function () {
        failedRecords.clear();
        stats.failed = 0;
        updateHudSummary();
      });
      el.querySelector('#cp-hud-retry-unheart').addEventListener('click', async function () {
        if (isClearingFavorites) return;
        var retryIds = Array.from(failedUnheartRecords.keys());
        if (retryIds.length > 0) {
          await clearFavoritesZpids(retryIds, { isAuto: false });
        }
      });
      el.querySelector('#cp-hud-clear-failed-unheart').addEventListener('click', function () {
        failedUnheartRecords.clear();
        stats.failedUnheart = 0;
        updateHudSummary();
      });
      el.querySelector('#cp-hud-stop').addEventListener('click', function () {
        queueStopped = true;
        queue = [];
        updateHudSummary();
      });

      el.querySelector('#cp-hud-skip-sale').addEventListener('change', function (e) {
        saveSettings({ autoSkipForSale: e.target.checked }).then(function () { scheduleScan(20); });
      });
      el.querySelector('#cp-hud-skip-dupes').addEventListener('change', function (e) {
        saveSettings({ autoSkipDuplicates: e.target.checked }).then(function () { scheduleScan(20); });
      });
      el.querySelector('#cp-hud-skip-proh').addEventListener('change', function (e) {
        saveSettings({ autoSkipProhibited: e.target.checked }).then(function () { scheduleScan(20); });
      });
      el.querySelector('#cp-hud-auto-unheart').addEventListener('change', function (e) {
        saveSettings({ autoUnheartAfterSave: e.target.checked });
      });

      // Folder popover controls
      var pop = el.querySelector('#cp-hud-folder-popover');
      el.querySelector('#cp-hud-folder-pill').addEventListener('click', function () {
        pop.classList.toggle('cp-open');
        if (pop.classList.contains('cp-open') && ctx && ctx.apiListFolders) {
          ctx.apiListFolders().then(function (list) {
            if (Array.isArray(list)) {
              ctx.setCachedFolders(list);
              renderHudFolderList();
            }
          });
        }
      });
      el.querySelector('#cp-hud-popover-close').addEventListener('click', function () {
        pop.classList.remove('cp-open');
      });
      var createForm = el.querySelector('#cp-hud-create-form');
      el.querySelector('#cp-hud-create-toggle').addEventListener('click', function () {
        var nextOpen = !createForm.classList.contains('cp-open') && createForm.style.display !== 'flex';
        createForm.classList.toggle('cp-open', nextOpen);
        createForm.style.display = nextOpen ? 'flex' : 'none';
      });
      el.querySelector('#cp-hud-folder-cancel').addEventListener('click', function () {
        createForm.classList.remove('cp-open');
        createForm.style.display = 'none';
      });
      el.querySelector('#cp-hud-folder-submit').addEventListener('click', async function () {
        var inp = el.querySelector('#cp-hud-new-folder-name');
        var errBox = el.querySelector('#cp-hud-folder-err');
        var nameVal = (inp.value || '').trim();
        if (!nameVal) {
          errBox.textContent = 'Enter a folder name or 4-digit batch ID';
          errBox.style.display = 'block';
          return;
        }
        errBox.style.display = 'none';
        try {
          var created = await ctx.apiCreateFolder(nameVal, '');
          if (created && created.id) {
            ctx.setDefaultFolder(created);
            var existing = ctx.getCachedFolders() || [];
            ctx.setCachedFolders([created].concat(existing.filter(function (x) { return x && x.id !== created.id; })));
            renderHudFolderList();
            updateHudFolderPill();
            createForm.classList.remove('cp-open');
            createForm.style.display = 'none';
            pop.classList.remove('cp-open');
            inp.value = '';
            scheduleScan(20);
          }
        } catch (err) {
          errBox.textContent = err && err.message ? err.message : 'Failed to create folder';
          errBox.style.display = 'block';
        }
      });

      if (!hudEscListener) {
        hudEscListener = function (e) {
          if (e.key !== 'Escape' || !hudEl || !hudEl.isConnected) return;
          var openPop = hudEl.querySelector('#cp-hud-folder-popover.cp-open');
          if (openPop) {
            openPop.classList.remove('cp-open');
            return;
          }
          if (!hudMinimized) {
            hudMinimized = true;
            hudEl.classList.add('cp-hud-minimized');
            requestAnimationFrame(function () { clampHudToViewport(hudEl); });
          }
        };
        window.addEventListener('keydown', hudEscListener);
      }

      if (ctx && ctx.apiListFolders) {
        ctx.apiListFolders().then(function (list) {
          if (Array.isArray(list)) {
            ctx.setCachedFolders(list);
            renderHudFolderList();
            updateHudFolderPill();
          }
        });
      }
    }

    function unmountHud() {
      if (hudEscListener) {
        try { window.removeEventListener('keydown', hudEscListener); } catch (_) {}
        hudEscListener = null;
      }
      if (hudDragCleanup) {
        try { hudDragCleanup(); } catch (_) {}
        hudDragCleanup = null;
      }
      if (hudToastTimer) {
        clearTimeout(hudToastTimer);
        hudToastTimer = null;
      }
      if (clearConfirmResetTimer) {
        clearTimeout(clearConfirmResetTimer);
        clearConfirmResetTimer = null;
      }
      sniperMounted = false;
      if (hudEl) {
        hudEl.remove();
        hudEl = null;
      }
    }

    function getObserverTarget() {
      if (!isLiteMode() || typeof document === 'undefined') return document.body;
      return document.querySelector('#grid-search-results, #search-page-list-container, [data-testid="search-page-list-container"], main') || document.body;
    }

    var SKIP_MUT_TAGS = { IMG: 1, PICTURE: 1, SOURCE: 1, SVG: 1, PATH: 1, SCRIPT: 1, STYLE: 1, LINK: 1, NOSCRIPT: 1 };

    function attachDomMutationObserver() {
      if (mutationObserver) {
        try { mutationObserver.disconnect(); } catch (_) {}
        mutationObserver = null;
      }
      if (typeof document === 'undefined' || !document.body) return;
      var target = getObserverTarget();
      if (!target) return;
      mutationObserver = new MutationObserver(function (records) {
        if (!active || document.hidden) return;
        var relevant = false;
        for (var i = 0; i < records.length; i++) {
          var r = records[i];
          var tgt = r.target;
          if (tgt && tgt.nodeType === 1 && tgt.closest && (
            tgt.closest('#cp-search-hud') ||
            tgt.closest('.cp-card-pill-wrap') ||
            tgt.closest('#cp-fav-cleared-banner')
          )) {
            continue;
          }
          var nodes = r.addedNodes;
          if (nodes && nodes.length) {
            for (var j = 0; j < nodes.length; j++) {
              var n = nodes[j];
              if (!n || n.nodeType !== 1 || SKIP_MUT_TAGS[n.tagName]) continue;
              if (n.id === 'cp-search-hud' || n.id === 'cp-fav-cleared-banner') continue;
              if (n.classList && n.classList.contains('cp-card-pill-wrap')) continue;
              if (n.closest && (n.closest('#cp-search-hud') || n.closest('.cp-card-pill-wrap'))) continue;
              relevant = true;
              break;
            }
          }
          if (relevant) break;
        }
        if (relevant) scheduleScan(isLiteMode() ? 850 : 320);
      });
      mutationObserver.observe(target, { childList: true, subtree: true });
    }

    function handoffPendingWorkToBg() {
      if (!ctx || !ctx.sendRuntimeMessage) return;
      var jobIds = [];
      activeBgJobMap.forEach(function (j) {
        if (j && j.jobId) jobIds.push(j.jobId);
      });
      var unheartList = Array.from(pendingUnheartSet);
      if (!jobIds.length && !unheartList.length) return;
      sendBg({
        type: 'HANDOFF_BG_IMPORT_JOBS',
        jobIds: jobIds,
        unheartZpids: unheartList
      }, 1500).catch(function () {});
    }

    function onVisibilityHandoffCheck() {
      if (typeof document !== 'undefined' && document.hidden) {
        handoffPendingWorkToBg();
      } else if (active && !document.hidden && isFavoritesMode) {
        // Re-check any unhearts completed while tab/browser was backgrounded
        hydrateStoredUnheartTemplateFromBg();
      }
    }

    function attachBgLifecycleHandoff() {
      if (bgLifecycleAttached || typeof window === 'undefined') return;
      bgLifecycleAttached = true;
      window.addEventListener('pagehide', handoffPendingWorkToBg);
      window.addEventListener('beforeunload', handoffPendingWorkToBg);
      if (typeof document !== 'undefined') {
        document.addEventListener('visibilitychange', onVisibilityHandoffCheck);
      }
    }

    function detachBgLifecycleHandoff() {
      if (!bgLifecycleAttached || typeof window === 'undefined') return;
      bgLifecycleAttached = false;
      window.removeEventListener('pagehide', handoffPendingWorkToBg);
      window.removeEventListener('beforeunload', handoffPendingWorkToBg);
      if (typeof document !== 'undefined') {
        document.removeEventListener('visibilitychange', onVisibilityHandoffCheck);
      }
    }

    async function start(userCtx) {
      ctx = userCtx;
      adaptiveConcurrency = getBaseConcurrency();
      if (active) {
        applyLiteModeClasses();
        updateHudFolderPill();
        renderHudFolderList();
        scheduleScan(120);
        return;
      }
      active = true;
      lastObservedHref = typeof location !== 'undefined' ? location.href : '';
      await loadSettings();
      mountHud();
      attachDomMutationObserver();
      attachBgLifecycleHandoff();

      if (!favUrlPollTimer && typeof setInterval === 'function' && typeof location !== 'undefined') {
        favUrlPollTimer = setInterval(function () {
          if (!active) return;
          if (location.href !== lastObservedHref) {
            lastObservedHref = location.href;
            favoritesDiscoveredForUrl = '';
            favoritesDiscoveryPromise = null;
            unheartedRecently.clear();
            attachDomMutationObserver();
            scheduleScan(140);
          }
        }, isLiteMode() ? 1500 : 900);
      }

      scheduleScan(100);
    }

    function stop() {
      handoffPendingWorkToBg();
      active = false;
      queueStopped = true;
      queue = [];
      pendingBatch = [];
      pendingUnheartSet.clear();
      failedUnheartRecords.clear();
      verifiedFavoritesRemaining = null;
      unheartedRecently.clear();
      activeBgJobMap.clear();
      detachBgLifecycleHandoff();
      if (batchFlushTimer) { clearTimeout(batchFlushTimer); batchFlushTimer = null; }
      if (scanTimer) { clearTimeout(scanTimer); scanTimer = null; }
      if (favUrlPollTimer) { clearInterval(favUrlPollTimer); favUrlPollTimer = null; }
      if (mutationObserver) {
        mutationObserver.disconnect();
        mutationObserver = null;
      }
      if (intersectionObserver) {
        try { intersectionObserver.disconnect(); } catch (_) {}
        intersectionObserver = null;
      }
      if (typeof document !== 'undefined') {
        document.querySelectorAll('.cp-card-pill-wrap, #cp-fav-cleared-banner').forEach(function (w) { w.remove(); });
        if (document.documentElement && !document.getElementById('cp-widget-container')) {
          document.documentElement.classList.remove('cp-ext-lite-mode');
        }
      }
      cardRecords.clear();
      selectedZpids.clear();
      failedRecords.clear();
      favoritesDiscovering = false;
      favoritesDiscoveryPromise = null;
      favoritesDiscoveredForUrl = '';
      reportedFavoritesTotal = null;
      favoritesTotalPages = 1;
      isClearingFavorites = false;
      clearConfirmArmedUntil = 0;
      unmountHud();
    }

    return {
      start: start,
      stop: stop,
      openTool: function (tool) {
        if (!active || !hudEl) return false;
        setHudExpandedMode(tool === 'sniper' ? 'sniper' : 'saver', true);
        return true;
      },
      refreshCards: function () { scheduleScan(50); },
      syncSettings: function (nextSettings) {
        settings = Object.assign(defaultSettingsForEnv(), nextSettings || {});
        applyLiteModeClasses();
        if (hudEl) {
          var s1 = hudEl.querySelector('#cp-hud-skip-sale');
          var s2 = hudEl.querySelector('#cp-hud-skip-dupes');
          var s3 = hudEl.querySelector('#cp-hud-skip-proh');
          var s4 = hudEl.querySelector('#cp-hud-auto-unheart');
          if (s1) s1.checked = settings.autoSkipForSale;
          if (s2) s2.checked = settings.autoSkipDuplicates;
          if (s3) s3.checked = settings.autoSkipProhibited;
          if (s4) s4.checked = settings.autoUnheartAfterSave !== false;
        }
        if (active) attachDomMutationObserver();
        scheduleScan(20);
      },
      syncScope: function () {
        updateHudFolderPill();
        renderHudFolderList();
        if (hudEl && sniperMounted) {
          var openBtn = hudEl.querySelector('#cp-hud-sniper-open-btn');
          if (openBtn) openBtn.href = buildHudSniperWorkspaceUrl(sniperZpid);
        }
        scheduleScan(20);
      },
      _testHooks: {
        buildSubmitPayload: buildSubmitPayload,
        computeCardVisualState: computeCardVisualState,
        isLosslessHdpPayload: isLosslessHdpPayload,
        countUnsavedAll: countUnsavedAll,
        registerFavoritesItems: registerFavoritesItems,
        applySubmissionResult: applySubmissionResult,
        getPendingUnheartZpids: function () { return Array.from(pendingUnheartSet); },
        clearPendingUnheartZpids: function () { pendingUnheartSet.clear(); },
        isConfirmedUnsaveResponse: isConfirmedUnsaveResponse,
        getFailedUnheartRecords: function () { return Array.from(failedUnheartRecords.values()); },
        getUnheartStats: function () {
          return {
            cleared: stats.cleared,
            failedUnheart: failedUnheartRecords.size,
            pendingClear: pendingUnheartSet.size,
            verifiedRemaining: verifiedFavoritesRemaining
          };
        },
        substituteZpidInTemplate: substituteZpidInTemplate,
        isSniperMounted: function () { return sniperMounted; },
        isLiteMode: isLiteMode,
        getFailedRecords: function () { return Array.from(failedRecords.values()); },
        clearFailedRecords: function () { failedRecords.clear(); stats.failed = 0; },
        setFavoritesState: function (opts) {
          if (!opts) return;
          if ('isFavoritesMode' in opts) isFavoritesMode = Boolean(opts.isFavoritesMode);
          if ('reportedTotal' in opts) reportedFavoritesTotal = opts.reportedTotal;
          if ('verifiedRemaining' in opts) verifiedFavoritesRemaining = opts.verifiedRemaining;
        },
        setProhibitedProfiles: function (list) { prohibitedProfiles = list || []; prohibitedFetchedAt = Date.now(); },
        setBatchCheckCache: function (map) { batchCheckCache = map || {}; },
        setContext: function (c) { ctx = c; },
        getSettings: function () { return Object.assign({}, settings); }
      }
    };
  }

  var engine = createEngine();
  global.CP_CardEngine = engine;
  if (typeof module !== 'undefined' && module.exports) module.exports = { createEngine: createEngine };
})(typeof globalThis !== 'undefined' ? globalThis : this);
