// ============================================================
// Choice Properties — Live Content Script v40.0.0
// Universal High-Quality Browser Extension UI for eight supported portals
//
// Key Features:
// 1. Sleek Floating Action Card (Glassmorphism, collision-aware)
// 2. Pre-flight Live Inspection (Shows parsed rent, beds, baths, photo count before saving)
// 3. One-Click Fast Save + Integrated Photo Upload Progress Bar
// 4. Post-Save Quick Actions (Open Pipeline, Copy Link)
// 5. Zillow Search / Feed Card Quick-Save Buttons
// 6. Instant Live-Update Architecture (Zero reinstall needed)
// ============================================================
(function () {
  'use strict';

  var EXTENSION_API = (typeof chrome !== 'undefined' && chrome.runtime) ? chrome :
    ((typeof browser !== 'undefined' && browser.runtime) ? browser : null);

  // Prevent multiple executions
  if (window.__CP_LIVE_CONTENT_LOADED__) return;
  window.__CP_LIVE_CONTENT_LOADED__ = true;

  // ── Configuration ──────────────────────────────────────────
  var EDGE_URL = (window.CP_CONFIG && window.CP_CONFIG.EDGE_URL) || 'https://tlfmwetmhthpyrytrcfo.supabase.co/functions/v1/receive-pipeline-import';
  var SECRET   = (window.CP_CONFIG && window.CP_CONFIG.IMPORT_SECRET) || 'cp_import_7Kx3m9P2w5';
  var VERSION  = '40.0.0-live';

  var IS_MOBILE = /iPhone|iPad|iPod|Android/i.test(navigator.userAgent) || (/Macintosh/i.test(navigator.userAgent) && (navigator.maxTouchPoints || 0) > 1);
  var MAX_PAYLOAD_BYTES = 2 * 1024 * 1024;
  var LISTING_REFRESH_DELAY = IS_MOBILE ? 850 : 220;

  var lastUrl = location.href;
  var activeWidget = null;
  var isExpanded = false;
  var isMinimized = true;
  var activeMode = 'saver';
  var mobileLiteMode = IS_MOBILE;
  var currentExtractedData = null;
  var renderedListingSignature = '';
  var listingGeneration = 0;
  var cachedFolders = [];
  var activeDefaultFolder = null;
  var isSaving = false;
  var positionUpdateScheduled = false;
  var listingRefreshTimer = null;
  var hydrationRefreshTimers = [];
  var errorResetTimer = null;
  var savedListingsState = {};
  var sniperFlagsState = {};
  var SAVED_STATE_STORAGE_KEY = 'cp_saved_listings_v1';
  var SNIPER_FLAGS_STORAGE_KEY = 'cp_sniper_flags_v1';
  var WIDGET_POS_KEY = 'cp_widget_pos_v1';
  var SNIPER_WORKSPACE_URL = 'https://choice-properties-site.pages.dev/admin/watermark-sniper.html';
  var widgetDragCleanup = null;
  var detailSniperMounted = false;
  var ensureDetailSniperMounted = null;
  var updateSniperFlagIndicatorsFn = null;
  var refreshWidgetSniper = null;
  var switchWidgetMode = null;

  function applyDetailLiteMode() {
    var lite = Boolean(mobileLiteMode);
    if (document.documentElement) {
      var shouldDocLite = lite && (Boolean(activeWidget) || isDetailPage(location.href) || isSearchPage(location.href));
      document.documentElement.classList.toggle('cp-ext-lite-mode', shouldDocLite);
    }
    if (activeWidget) {
      activeWidget.classList.toggle('cp-lite-mode', lite);
    }
  }

  function loadSavedListingsCache() {
    try {
      var raw = sessionStorage.getItem(SAVED_STATE_STORAGE_KEY);
      if (raw) {
        var parsed = JSON.parse(raw);
        if (parsed && typeof parsed === 'object') {
          savedListingsState = parsed;
        }
      }
    } catch (_) {}
    try {
      var flagsRaw = sessionStorage.getItem(SNIPER_FLAGS_STORAGE_KEY);
      if (flagsRaw) {
        var parsedFlags = JSON.parse(flagsRaw);
        if (parsedFlags && typeof parsedFlags === 'object') {
          sniperFlagsState = parsedFlags;
        }
      }
    } catch (_) {}
  }
  loadSavedListingsCache();

  function canonicalListingPath(url) {
    try {
      var u = new URL(url, location.href);
      return u.origin + u.pathname.replace(/\/+$/, '');
    } catch (_) {
      return String(url || '').split('#')[0].split('?')[0].replace(/\/+$/, '');
    }
  }

  function getActiveScopeKey() {
    var def = getDefaultFolderSync();
    if (def && (def.is_disposable_batch || def.batch_id)) {
      return 'batch:' + String(def.batch_id || def.name || '');
    }
    return 'inbox';
  }

  function getListingKey(data) {
    var scope = getActiveScopeKey();
    if (!data) return canonicalListingPath(location.href) + '@' + scope;
    var src = data.source || 'listing';
    if (data.source_listing_id) return src + '|' + String(data.source_listing_id) + '@' + scope;
    return src + '|' + canonicalListingPath(data.source_url || data.url || location.href) + '@' + scope;
  }

  function getSniperListingKey(data) {
    if (!data) return canonicalListingPath(location.href);
    var src = data.source || 'listing';
    if (data.source_listing_id) return src + '|' + String(data.source_listing_id);
    return src + '|' + canonicalListingPath(data.source_url || data.url || location.href);
  }

  function getFlaggedPhotoMap(data) {
    var key = getSniperListingKey(data);
    var list = Array.isArray(sniperFlagsState[key]) ? sniperFlagsState[key] : [];
    var map = {};
    list.forEach(function (u) {
      if (typeof u === 'string' && u) map[u] = true;
    });
    return map;
  }

  function toggleFlaggedPhoto(data, url) {
    if (!url) return false;
    var key = getSniperListingKey(data);
    var list = Array.isArray(sniperFlagsState[key]) ? sniperFlagsState[key].slice() : [];
    var idx = list.indexOf(url);
    var flaggedNow;
    if (idx >= 0) {
      list.splice(idx, 1);
      flaggedNow = false;
    } else {
      list.push(url);
      flaggedNow = true;
    }
    if (list.length > 0) {
      sniperFlagsState[key] = list;
    } else {
      delete sniperFlagsState[key];
    }
    try {
      sessionStorage.setItem(SNIPER_FLAGS_STORAGE_KEY, JSON.stringify(sniperFlagsState));
    } catch (_) {}
    return flaggedNow;
  }

  function isSameListing(a, b) {
    if (!a || !b) return false;
    if (a.source === b.source && a.source_listing_id && b.source_listing_id) {
      return String(a.source_listing_id) === String(b.source_listing_id);
    }
    return canonicalListingPath(a.source_url || a.url || '') === canonicalListingPath(b.source_url || b.url || '');
  }

  function getSavedState(data) {
    if (!data) return null;
    var key = getListingKey(data);
    return savedListingsState[key] || null;
  }

  function setSavedState(data, state) {
    if (!data || !state) return;
    var key = getListingKey(data);
    savedListingsState[key] = Object.assign({ updatedAt: Date.now() }, state);
    try {
      var keys = Object.keys(savedListingsState);
      if (keys.length > 100) {
        keys.sort(function (a, b) {
          return (savedListingsState[a].updatedAt || 0) - (savedListingsState[b].updatedAt || 0);
        });
        keys.slice(0, keys.length - 100).forEach(function (k) { delete savedListingsState[k]; });
      }
      sessionStorage.setItem(SAVED_STATE_STORAGE_KEY, JSON.stringify(savedListingsState));
    } catch (_) {}
  }

  function buildSniperWorkspaceUrl(extracted) {
    var saved = getSavedState(extracted);
    if (saved && saved.pipelineId) {
      return SNIPER_WORKSPACE_URL + '?property_id=' + encodeURIComponent(String(saved.pipelineId));
    }
    var def = getDefaultFolderSync();
    if (def && def.batch_id) {
      return SNIPER_WORKSPACE_URL + '?batch=' + encodeURIComponent(String(def.batch_id));
    }
    return SNIPER_WORKSPACE_URL + '?scope=public';
  }

  function generateSaveNonce() {
    return Date.now().toString(36) + '-' + Math.random().toString(36).slice(2, 10);
  }

  function buildSaveBtnDefaultHtml() {
    return '<svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.5"><path d="M21 15v4a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2v-4"></path><polyline points="7 10 12 15 17 10"></polyline><line x1="12" y1="15" x2="12" y2="3"></line></svg><span>Save to Pipeline</span>';
  }

  function applySavedStateToWidget(container, extracted, forceReapply) {
    var root = container || activeWidget;
    if (!root || !extracted) return;
    var state = getSavedState(extracted);
    var saveBtn = root.querySelector('#cp-btn-save');
    var miniSaveBtn = root.querySelector('#cp-mini-save-btn');
    var successBox = root.querySelector('#cp-success-box');
    var successText = root.querySelector('#cp-success-text');
    var successBanner = root.querySelector('.cp-success-banner');
    var miniTrigger = root.querySelector('#cp-expand-trigger');
    var sniperOpenBtn = root.querySelector('#cp-sniper-open-btn');

    if (sniperOpenBtn) {
      sniperOpenBtn.href = buildSniperWorkspaceUrl(extracted);
    }

    if (!state) {
      if (forceReapply) {
        if (saveBtn) {
          saveBtn.style.display = 'flex';
          saveBtn.disabled = false;
          saveBtn.innerHTML = buildSaveBtnDefaultHtml();
          saveBtn.style.background = '';
        }
        if (miniSaveBtn) {
          miniSaveBtn.disabled = false;
          miniSaveBtn.textContent = 'Save';
          miniSaveBtn.classList.remove('cp-mini-saved', 'cp-mini-duplicate', 'cp-mini-queued');
        }
        if (successBox) successBox.style.display = 'none';
        if (miniTrigger) miniTrigger.classList.remove('cp-mini-trigger-saved');
      }
      return;
    }

    var currentDef = getDefaultFolderSync();
    var currentFolderId = currentDef && currentDef.id ? String(currentDef.id) : '';
    var currentFolderName = currentDef && currentDef.name != null ? String(currentDef.name) : '';
    var currentIsBatch = Boolean(currentDef && (currentDef.is_disposable_batch || currentDef.batch_id));
    var stateFolderId = state.folderId ? String(state.folderId) : '';
    var stateFolderName = state.folderName != null ? String(state.folderName) : '';
    var stateIsBatch = Boolean(state && (state.isDisposableBatch || state.batchId));
    var folderChanged = Boolean(
      !currentIsBatch &&
      !stateIsBatch &&
      (currentFolderId || currentFolderName) &&
      (currentFolderId !== stateFolderId || currentFolderName !== stateFolderName)
    );

    if (saveBtn) {
      if (folderChanged && (state.status === 'saved' || state.status === 'duplicate')) {
        saveBtn.style.display = 'flex';
        saveBtn.disabled = false;
        saveBtn.style.background = '#0284c7';
        saveBtn.innerHTML = '<span>Move to ' + escapeHtml(currentFolderName.slice(0, 18)) + '</span>';
      } else {
        saveBtn.style.display = 'none';
      }
    }

    if (miniSaveBtn) {
      miniSaveBtn.disabled = false;
      miniSaveBtn.classList.remove('cp-mini-saved', 'cp-mini-duplicate', 'cp-mini-queued');
      if (folderChanged && (state.status === 'saved' || state.status === 'duplicate')) {
        miniSaveBtn.textContent = 'Move';
      } else if (state.status === 'queued') {
        miniSaveBtn.textContent = 'Queued ✓';
        miniSaveBtn.classList.add('cp-mini-queued');
      } else if (state.status === 'duplicate') {
        miniSaveBtn.textContent = 'In Pipeline ✓';
        miniSaveBtn.classList.add('cp-mini-duplicate');
      } else {
        miniSaveBtn.textContent = 'Saved ✓';
        miniSaveBtn.classList.add('cp-mini-saved');
      }
    }

    if (successBox) {
      successBox.style.display = 'flex';
    }
    if (successBanner) {
      successBanner.classList.toggle('cp-banner-duplicate', state.status === 'duplicate');
    }
    if (successText) {
      successText.textContent = state.text || (state.status === 'queued'
        ? 'Queued for pipeline sync'
        : state.status === 'duplicate'
          ? 'Already in Pipeline'
          : 'Saved to Choice Pipeline!');
    }
    if (miniTrigger) {
      miniTrigger.classList.add('cp-mini-trigger-saved');
    }
  }

  // ── Fast In-Memory, Extension Storage & LocalStorage Folder Cache ───────────────
  function getCachedFolders() {
    if (cachedFolders && cachedFolders.length > 0) return cachedFolders;
    try {
      var localData = localStorage.getItem('cp_pipeline_folders_cache');
      if (localData) {
        var parsed = JSON.parse(localData);
        if (Array.isArray(parsed) && parsed.length > 0) {
          cachedFolders = parsed;
          return cachedFolders;
        }
      }
    } catch (e) {}
    return [];
  }

  function setCachedFolders(folders) {
    if (!Array.isArray(folders)) return;
    cachedFolders = folders;
    try {
      localStorage.setItem('cp_pipeline_folders_cache', JSON.stringify(folders));
    } catch (e) {}
    try {
      if (EXTENSION_API && EXTENSION_API.storage && EXTENSION_API.storage.local) {
        EXTENSION_API.storage.local.set({ cp_folders_cache: folders });
      }
    } catch (e) {}
  }

  function getDefaultFolderSync() {
    if (activeDefaultFolder) return activeDefaultFolder;
    try {
      var raw = localStorage.getItem('cp_default_folder');
      if (raw) {
        var parsed = JSON.parse(raw);
        if (parsed && (parsed.id || parsed.name != null)) {
          activeDefaultFolder = parsed;
          return activeDefaultFolder;
        }
      }
    } catch (e) {}
    return null;
  }

  function setDefaultFolder(folder) {
    var hasBatch = Boolean(folder && (folder.is_disposable_batch || folder.batch_id));
    activeDefaultFolder = folder && (folder.id || folder.name != null)
      ? {
          id: folder.id || null,
          name: String(folder.name != null ? folder.name : ''),
          description: folder.description || '',
          batch_id: folder.batch_id || null,
          batch_uuid: folder.batch_uuid || null,
          is_disposable_batch: hasBatch,
          icon: folder.icon || (hasBatch ? '📦' : '📁')
        }
      : null;
    try {
      if (activeDefaultFolder) {
        localStorage.setItem('cp_default_folder', JSON.stringify(activeDefaultFolder));
      } else {
        localStorage.removeItem('cp_default_folder');
      }
    } catch (e) {}
    try {
      if (EXTENSION_API && EXTENSION_API.runtime && EXTENSION_API.runtime.sendMessage) {
        EXTENSION_API.runtime.sendMessage({ type: 'SET_DEFAULT_FOLDER', folder: activeDefaultFolder });
      }
    } catch (e) {}
  }

  async function apiListFolders() {
    if (EXTENSION_API && EXTENSION_API.runtime && EXTENSION_API.runtime.sendMessage) {
      var bgRes = await new Promise(function (resolve) {
        try {
          EXTENSION_API.runtime.sendMessage({ type: 'LIST_FOLDERS' }, function (resp) {
            resolve(EXTENSION_API.runtime.lastError ? null : resp);
          });
        } catch (e) { resolve(null); }
      });
      if (bgRes && bgRes.ok && Array.isArray(bgRes.folders)) {
        return bgRes.folders;
      }
    }
    var url = EDGE_URL + '?secret=' + encodeURIComponent(SECRET) + '&action=list_folders';
    var res = await fetch(url);
    if (res.ok) {
      var data = await res.json();
      if (data && Array.isArray(data.folders)) return data.folders;
    }
    return null;
  }

  async function apiCreateFolder(name, description) {
    var rawName = name != null ? String(name) : '';
    var rawDesc = description != null ? String(description) : '';
    if (EXTENSION_API && EXTENSION_API.runtime && EXTENSION_API.runtime.sendMessage) {
      var bgRes = await new Promise(function (resolve) {
        try {
          EXTENSION_API.runtime.sendMessage({
            type: 'CREATE_FOLDER',
            name: rawName,
            description: rawDesc
          }, function (resp) {
            resolve(EXTENSION_API.runtime.lastError ? null : resp);
          });
        } catch (e) { resolve(null); }
      });
      if (bgRes && bgRes.ok && bgRes.id) {
        return bgRes.folder || {
          id: bgRes.id,
          name: bgRes.name != null ? String(bgRes.name) : rawName,
          description: rawDesc,
          batch_id: bgRes.batch_id || null,
          batch_uuid: bgRes.batch_uuid || null,
          is_disposable_batch: Boolean(bgRes.is_disposable_batch || bgRes.batch_id),
          icon: bgRes.icon || '📁',
          color: bgRes.color || '#6366f1'
        };
      }
      if (bgRes && bgRes.ok === false && bgRes.code === 'batch_id_already_used') {
        var conflictErr = new Error(bgRes.error || 'That 4-digit Batch ID has already been used.');
        conflictErr.noFallback = true;
        conflictErr.code = bgRes.code;
        throw conflictErr;
      }
    }
    var res = await fetch(EDGE_URL + '?secret=' + encodeURIComponent(SECRET), {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'x-import-secret': SECRET },
      body: JSON.stringify({
        action: 'create_folder',
        name: rawName,
        description: rawDesc
      })
    });
    var data = await res.json();
    if (res.ok && data && data.ok && data.id) {
      return {
        id: data.id,
        name: data.name != null ? String(data.name) : rawName,
        description: rawDesc,
        batch_id: data.batch_id || null,
        batch_uuid: data.batch_uuid || null,
        is_disposable_batch: Boolean(data.is_disposable_batch || data.batch_id),
        icon: data.icon || '📁',
        color: data.color || '#6366f1'
      };
    }
    var err = new Error((data && (data.message || data.error)) || 'Failed to create folder');
    if (res.status === 409 || (data && data.error === 'batch_id_already_used')) {
      err.noFallback = true;
      err.code = data && data.error;
    }
    throw err;
  }

  // ── Inject Custom Styles ────────────────────────────────────
  function injectStyles() {
    if (document.getElementById('cp-live-styles')) return;
    try {
      if (document.documentElement && getComputedStyle(document.documentElement).getPropertyValue('--cp-ext-css').trim() === '1') {
        return;
      }
    } catch (_) {}
    var style = document.createElement('style');
    style.id = 'cp-live-styles';
    style.textContent = `
/* ============================================================
   Import to Choice Properties — Unified Orion & Mobile UI Styles
   Property Saver + Watermark Sniper • Minimal Idle Dock & Sheet
   ============================================================ */

#cp-widget-container {
  position: fixed;
  bottom: max(16px, env(safe-area-inset-bottom));
  right: max(16px, env(safe-area-inset-right));
  z-index: 2147483647;
  width: 352px;
  max-width: calc(100vw - 24px);
  max-height: min(580px, calc(100dvh - 32px));
  display: flex;
  flex-direction: column;
  background: rgba(15, 23, 42, 0.94);
  backdrop-filter: blur(18px);
  -webkit-backdrop-filter: blur(18px);
  border: 1px solid rgba(255, 255, 255, 0.13);
  border-radius: 16px;
  box-shadow: 0 18px 44px -8px rgba(0, 0, 0, 0.65), 0 0 0 1px rgba(148, 163, 184, 0.08);
  font-family: -apple-system, BlinkMacSystemFont, "SF Pro Text", "Segoe UI", Roboto, Helvetica, Arial, sans-serif;
  color: #f8fafc;
  overflow: hidden;
  transition: transform 0.2s cubic-bezier(0.16, 1, 0.3, 1), opacity 0.18s ease, box-shadow 0.2s ease;
  box-sizing: border-box;
  touch-action: none;
}

#cp-widget-container.cp-dragging {
  opacity: 0.98;
  box-shadow: 0 24px 54px -4px rgba(0, 0, 0, 0.78), 0 0 0 1.5px rgba(56, 189, 248, 0.55);
  transition: none !important;
  cursor: grabbing !important;
}

#cp-widget-container * {
  box-sizing: border-box;
  margin: 0;
  padding: 0;
}

/* ── Idle Minimized Floating Dock (Desktop & Mobile) ── */
#cp-widget-container.cp-minimized {
  width: auto;
  max-width: min(460px, calc(100vw - 20px));
  max-height: none;
  border-radius: 9999px;
  background: rgba(15, 23, 42, 0.92);
  border-color: rgba(255, 255, 255, 0.14);
  box-shadow: 0 10px 28px rgba(0, 0, 0, 0.48), 0 0 0 1px rgba(255, 255, 255, 0.05) inset;
}

#cp-widget-container.cp-minimized .cp-full-body {
  display: none !important;
}

.cp-mini-trigger {
  display: none;
  align-items: center;
  gap: 7px;
  padding: 5px 6px 5px 10px;
  cursor: grab;
  touch-action: none;
  user-select: none;
  -webkit-user-select: none;
  font-size: 12.5px;
  font-weight: 600;
  color: #f1f5f9;
  min-height: 42px;
}

#cp-widget-container.cp-dragging .cp-mini-trigger {
  cursor: grabbing;
}

#cp-widget-container.cp-minimized .cp-mini-trigger {
  display: flex !important;
}

.cp-mini-summary-btn {
  display: inline-flex;
  align-items: center;
  gap: 7px;
  background: transparent;
  border: none;
  color: inherit;
  font: inherit;
  cursor: pointer;
  padding: 4px 2px;
  min-width: 0;
  text-align: left;
  touch-action: manipulation;
}

#cp-mini-summary {
  max-width: min(46vw, 225px);
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
  font-variant-numeric: tabular-nums;
  letter-spacing: -0.01em;
}

.cp-mini-actions {
  display: inline-flex;
  align-items: center;
  gap: 5px;
  flex-shrink: 0;
}

#cp-mini-save-btn {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  min-height: 32px;
  padding: 5px 12px;
  border: 1px solid rgba(56, 189, 248, 0.35);
  border-radius: 9999px;
  background: #0284c7;
  color: #ffffff;
  font-family: inherit;
  font-size: 12px;
  font-weight: 700;
  white-space: nowrap;
  cursor: pointer;
  transition: background 0.15s ease, border-color 0.15s ease, opacity 0.15s ease;
  touch-action: manipulation;
}

#cp-mini-save-btn:hover:not(:disabled) {
  background: #0369a1;
}

#cp-mini-save-btn:disabled {
  opacity: 0.72;
  cursor: default;
}

#cp-mini-save-btn.cp-mini-saved {
  background: #059669;
  border-color: rgba(110, 231, 183, 0.45);
}

#cp-mini-save-btn.cp-mini-duplicate {
  background: #b45309;
  border-color: rgba(253, 230, 138, 0.4);
}

#cp-mini-save-btn.cp-mini-queued {
  background: #4f46e5;
  border-color: rgba(165, 180, 252, 0.4);
}

.cp-mini-icon-btn {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  width: 32px;
  height: 32px;
  border-radius: 9999px;
  border: 1px solid rgba(255, 255, 255, 0.14);
  background: rgba(30, 41, 59, 0.85);
  color: #cbd5e1;
  cursor: pointer;
  flex-shrink: 0;
  transition: background 0.15s ease, color 0.15s ease, border-color 0.15s ease;
  touch-action: manipulation;
}

.cp-mini-icon-btn:hover {
  background: rgba(51, 65, 85, 0.95);
  color: #f8fafc;
  border-color: rgba(245, 158, 11, 0.45);
}

.cp-mini-icon-btn.cp-has-flags {
  color: #fbbf24;
  border-color: rgba(245, 158, 11, 0.45);
  background: rgba(245, 158, 11, 0.14);
}

.cp-mini-trigger-saved {
  border-color: rgba(52, 211, 153, 0.45);
}

/* ── Unified Expanded Header & Tool Switcher ── */
.cp-full-body {
  display: flex;
  flex-direction: column;
  min-height: 0;
  max-height: inherit;
}

.cp-header {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
  padding: 9px 12px;
  background: rgba(30, 41, 59, 0.82);
  border-bottom: 1px solid rgba(255, 255, 255, 0.08);
  cursor: grab;
  touch-action: none;
  user-select: none;
  -webkit-user-select: none;
  flex-shrink: 0;
}

.cp-header:active,
#cp-widget-container.cp-dragging .cp-header {
  cursor: grabbing;
}

.cp-drag-grip {
  display: inline-flex;
  align-items: center;
  color: #64748b;
  opacity: 0.75;
  cursor: grab;
  flex-shrink: 0;
}

.cp-header:hover .cp-drag-grip {
  color: #94a3b8;
  opacity: 1;
}

.cp-brand {
  display: flex;
  align-items: center;
  gap: 7px;
  min-width: 0;
}

.cp-logo-icon {
  width: 22px;
  height: 22px;
  background: #0284c7;
  border-radius: 6px;
  display: flex;
  align-items: center;
  justify-content: center;
  flex-shrink: 0;
}

.cp-brand-title {
  font-size: 12.5px;
  font-weight: 700;
  color: #f1f5f9;
  letter-spacing: -0.01em;
  white-space: nowrap;
}

.cp-mode-switch {
  display: inline-flex;
  align-items: center;
  padding: 2px;
  border-radius: 8px;
  background: rgba(15, 23, 42, 0.75);
  border: 1px solid rgba(255, 255, 255, 0.1);
  gap: 2px;
  flex-shrink: 0;
}

.cp-mode-tab {
  appearance: none;
  border: none;
  background: transparent;
  color: #94a3b8;
  font-family: inherit;
  font-size: 11px;
  font-weight: 600;
  padding: 4px 8px;
  border-radius: 6px;
  cursor: pointer;
  display: inline-flex;
  align-items: center;
  gap: 4px;
  transition: background 0.15s ease, color 0.15s ease;
  white-space: nowrap;
  touch-action: manipulation;
}

.cp-mode-tab:hover {
  color: #e2e8f0;
}

.cp-mode-tab.cp-tab-active {
  background: rgba(255, 255, 255, 0.12);
  color: #ffffff;
}

.cp-tab-count {
  font-size: 10px;
  font-weight: 700;
  font-variant-numeric: tabular-nums;
  padding: 0 4px;
  border-radius: 4px;
  background: rgba(245, 158, 11, 0.22);
  color: #fbbf24;
}

.cp-header-badges {
  display: flex;
  align-items: center;
  gap: 4px;
  flex-shrink: 0;
}

.cp-header-btn {
  background: transparent;
  border: none;
  color: #94a3b8;
  cursor: pointer;
  width: 28px;
  height: 28px;
  border-radius: 6px;
  display: flex;
  align-items: center;
  justify-content: center;
  font-size: 14px;
  line-height: 1;
  transition: color 0.15s, background 0.15s;
  touch-action: manipulation;
}

.cp-header-btn:hover {
  color: #f8fafc;
  background: rgba(255, 255, 255, 0.1);
}

/* ── Scrollable Body & Panes ── */
.cp-body {
  padding: 12px 14px 14px;
  display: flex;
  flex-direction: column;
  gap: 11px;
  overflow-y: auto;
  overscroll-behavior: contain;
  -webkit-overflow-scrolling: touch;
  min-height: 0;
}

.cp-pane {
  display: none;
  flex-direction: column;
  gap: 11px;
}

.cp-pane.cp-pane-active {
  display: flex;
}

.cp-property-snapshot {
  display: flex;
  flex-direction: column;
  gap: 6px;
}

.cp-address-line {
  font-size: 13px;
  font-weight: 600;
  color: #f8fafc;
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
}

.cp-chips-row {
  display: flex;
  flex-wrap: wrap;
  gap: 5px;
  align-items: center;
}

.cp-chip {
  font-size: 11px;
  font-weight: 600;
  font-variant-numeric: tabular-nums;
  padding: 3px 7px;
  border-radius: 6px;
  background: rgba(255, 255, 255, 0.08);
  color: #cbd5e1;
}

.cp-chip-price {
  background: rgba(2, 132, 199, 0.22);
  color: #bae6fd;
  border: 1px solid rgba(56, 189, 248, 0.28);
}

.cp-chip-photos {
  background: rgba(16, 185, 129, 0.16);
  color: #6ee7b7;
}

.cp-chip-warn {
  background: rgba(239, 68, 68, 0.16);
  color: #fca5a5;
  border: 1px solid rgba(239, 68, 68, 0.28);
}

.cp-chip-type {
  background: rgba(245, 158, 11, 0.14);
  color: #fcd34d;
  text-transform: capitalize;
}

/* Mini Photo Preview Strip */
.cp-photo-preview-strip {
  display: flex;
  align-items: center;
  gap: 5px;
  margin-top: 2px;
  overflow-x: auto;
  padding-bottom: 2px;
}

.cp-photo-thumb {
  width: 44px;
  height: 32px;
  border-radius: 5px;
  object-fit: cover;
  border: 1px solid rgba(255, 255, 255, 0.14);
  background: #1e293b;
  flex-shrink: 0;
  cursor: pointer;
}

.cp-photo-more {
  font-size: 10px;
  font-weight: 700;
  font-variant-numeric: tabular-nums;
  color: #94a3b8;
  padding: 4px 6px;
  background: rgba(255, 255, 255, 0.06);
  border-radius: 5px;
  border: 1px solid rgba(255, 255, 255, 0.1);
  flex-shrink: 0;
  white-space: nowrap;
}

.cp-accordion-toggle {
  font-size: 11px;
  color: #7dd3fc;
  background: none;
  border: none;
  cursor: pointer;
  display: inline-flex;
  align-items: center;
  gap: 4px;
  font-weight: 600;
  padding: 2px 0;
  text-align: left;
  touch-action: manipulation;
}

.cp-accordion-toggle:hover {
  color: #bae6fd;
}

.cp-inspector-tray {
  display: none;
  background: rgba(15, 23, 42, 0.65);
  border: 1px solid rgba(255, 255, 255, 0.08);
  border-radius: 8px;
  padding: 9px 10px;
  font-size: 11px;
  color: #94a3b8;
  line-height: 1.55;
}

.cp-inspector-tray.cp-open {
  display: block;
}

.cp-inspector-grid {
  display: grid;
  grid-template-columns: 1fr 1fr;
  gap: 5px 8px;
}

.cp-inspector-item strong {
  color: #e2e8f0;
}

/* Folder Pill & Auto-Collapsing Folder Popover */
.cp-folder-bar {
  position: relative;
  display: flex;
  flex-direction: column;
  gap: 6px;
}

.cp-folder-pill-trigger {
  display: flex;
  align-items: center;
  justify-content: space-between;
  width: 100%;
  min-height: 36px;
  padding: 7px 10px;
  background: rgba(30, 41, 59, 0.72);
  border: 1px solid rgba(255, 255, 255, 0.11);
  border-radius: 10px;
  color: #e2e8f0;
  font-family: inherit;
  font-size: 12px;
  font-weight: 600;
  cursor: pointer;
  transition: background 0.15s ease, border-color 0.15s ease;
  user-select: none;
  text-align: left;
  touch-action: manipulation;
}

.cp-folder-pill-trigger:hover {
  background: rgba(30, 41, 59, 0.95);
  border-color: rgba(56, 189, 248, 0.4);
}

.cp-folder-pill-trigger.cp-folder-active {
  background: rgba(2, 132, 199, 0.16);
  border-color: rgba(56, 189, 248, 0.38);
}

.cp-folder-pill-left {
  display: flex;
  align-items: center;
  gap: 7px;
  min-width: 0;
  flex: 1;
}

.cp-folder-pill-icon {
  font-size: 13px;
  flex-shrink: 0;
}

.cp-folder-pill-text {
  display: flex;
  align-items: center;
  gap: 5px;
  min-width: 0;
  overflow: hidden;
}

.cp-folder-pill-label {
  font-size: 10px;
  font-weight: 700;
  text-transform: uppercase;
  letter-spacing: 0.04em;
  color: #94a3b8;
  flex-shrink: 0;
}

.cp-folder-pill-name {
  font-size: 12px;
  font-weight: 700;
  color: #f8fafc;
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
}

.cp-folder-active .cp-folder-pill-name {
  color: #bae6fd;
}

.cp-folder-pill-action {
  display: inline-flex;
  align-items: center;
  gap: 4px;
  font-size: 11px;
  font-weight: 600;
  color: #7dd3fc;
  padding: 2px 7px;
  border-radius: 6px;
  background: rgba(2, 132, 199, 0.16);
  flex-shrink: 0;
  margin-left: 8px;
}

.cp-folder-popover {
  display: none;
  flex-direction: column;
  gap: 9px;
  background: rgba(15, 23, 42, 0.98);
  border: 1px solid rgba(56, 189, 248, 0.32);
  border-radius: 12px;
  padding: 11px;
  box-shadow: 0 12px 28px rgba(0, 0, 0, 0.55);
}

.cp-folder-popover.cp-open {
  display: flex;
}

.cp-folder-popover-header {
  display: flex;
  align-items: center;
  justify-content: space-between;
}

.cp-folder-popover-title {
  font-size: 11px;
  font-weight: 700;
  text-transform: uppercase;
  letter-spacing: 0.05em;
  color: #7dd3fc;
}

.cp-folder-popover-close {
  background: transparent;
  border: none;
  color: #94a3b8;
  font-size: 15px;
  cursor: pointer;
  padding: 2px 6px;
  border-radius: 4px;
  line-height: 1;
}

.cp-folder-popover-close:hover {
  color: #f8fafc;
  background: rgba(255, 255, 255, 0.1);
}

.cp-folder-list {
  display: flex;
  flex-direction: column;
  gap: 4px;
  max-height: 135px;
  overflow-y: auto;
  padding-right: 2px;
}

.cp-folder-item {
  display: flex;
  align-items: center;
  justify-content: space-between;
  width: 100%;
  padding: 7px 9px;
  border-radius: 8px;
  border: 1px solid transparent;
  background: rgba(30, 41, 59, 0.55);
  color: #e2e8f0;
  font-family: inherit;
  font-size: 12px;
  font-weight: 500;
  cursor: pointer;
  text-align: left;
  transition: background 0.12s ease, border-color 0.12s ease;
}

.cp-folder-item:hover {
  background: rgba(51, 65, 85, 0.78);
  border-color: rgba(255, 255, 255, 0.12);
}

.cp-folder-item.cp-selected {
  background: rgba(2, 132, 199, 0.22);
  border-color: rgba(56, 189, 248, 0.45);
  color: #ffffff;
  font-weight: 700;
}

.cp-folder-item-main {
  display: flex;
  flex-direction: column;
  gap: 1px;
  min-width: 0;
  flex: 1;
}

.cp-folder-item-name {
  font-size: 12px;
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
}

.cp-folder-item-desc {
  font-size: 10px;
  color: #94a3b8;
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
  font-weight: 400;
}

.cp-folder-item-check {
  color: #34d399;
  font-size: 12px;
  font-weight: 800;
  margin-left: 6px;
  flex-shrink: 0;
}

.cp-folder-divider {
  height: 1px;
  background: rgba(255, 255, 255, 0.08);
  margin: 2px 0;
}

.cp-folder-create-toggle {
  display: flex;
  align-items: center;
  justify-content: center;
  gap: 6px;
  width: 100%;
  padding: 7px 10px;
  border-radius: 8px;
  border: 1px dashed rgba(56, 189, 248, 0.45);
  background: rgba(2, 132, 199, 0.1);
  color: #7dd3fc;
  font-family: inherit;
  font-size: 11.5px;
  font-weight: 700;
  cursor: pointer;
}

.cp-folder-create-toggle:hover {
  background: rgba(2, 132, 199, 0.2);
  border-color: #38bdf8;
  color: #e0f2fe;
}

.cp-folder-create-form {
  display: none;
  flex-direction: column;
  gap: 7px;
  padding-top: 2px;
}

.cp-folder-create-form.cp-open {
  display: flex;
}

.cp-folder-input {
  width: 100%;
  padding: 8px 10px;
  border-radius: 7px;
  border: 1px solid rgba(255, 255, 255, 0.16);
  background: rgba(15, 23, 42, 0.9);
  color: #f8fafc;
  font-size: 13px;
  font-family: inherit;
  outline: none;
}

.cp-folder-input::placeholder {
  color: #64748b;
}

.cp-folder-input:focus {
  border-color: #38bdf8;
  box-shadow: 0 0 0 2px rgba(56, 189, 248, 0.22);
}

.cp-folder-form-actions {
  display: flex;
  gap: 6px;
}

.cp-folder-btn-cancel {
  flex: 1;
  min-height: 34px;
  padding: 7px 10px;
  border-radius: 7px;
  border: 1px solid rgba(255, 255, 255, 0.12);
  background: rgba(255, 255, 255, 0.06);
  color: #cbd5e1;
  font-family: inherit;
  font-size: 11.5px;
  font-weight: 600;
  cursor: pointer;
}

.cp-folder-btn-cancel:hover {
  background: rgba(255, 255, 255, 0.12);
}

.cp-folder-btn-submit {
  flex: 1.5;
  min-height: 34px;
  padding: 7px 12px;
  border-radius: 7px;
  border: none;
  background: #0284c7;
  color: #ffffff;
  font-family: inherit;
  font-size: 11.5px;
  font-weight: 700;
  cursor: pointer;
}

.cp-folder-btn-submit:hover:not(:disabled) {
  background: #0369a1;
}

.cp-folder-btn-submit:disabled {
  opacity: 0.65;
  cursor: not-allowed;
}

/* ── Primary Save Action Button ── */
.cp-save-action-btn {
  display: flex;
  align-items: center;
  justify-content: center;
  gap: 9px;
  width: 100%;
  min-height: 44px;
  padding: 11px 16px;
  background: #059669;
  color: #ffffff;
  border: 1px solid rgba(110, 231, 183, 0.28);
  border-radius: 12px;
  font-family: inherit;
  font-size: 13.5px;
  font-weight: 700;
  letter-spacing: -0.01em;
  cursor: pointer;
  box-shadow: 0 4px 14px rgba(5, 150, 105, 0.3);
  transition: background 0.15s ease, transform 0.12s ease;
  user-select: none;
  touch-action: manipulation;
}

.cp-save-action-btn svg {
  width: 18px;
  height: 18px;
  flex-shrink: 0;
}

.cp-save-action-btn:hover:not(:disabled) {
  background: #047857;
}

.cp-save-action-btn:active:not(:disabled) {
  transform: scale(0.985);
}

.cp-save-action-btn:disabled {
  opacity: 0.78;
  cursor: not-allowed;
}

.cp-hotkey-hint {
  font-size: 10.5px;
  font-weight: 700;
  padding: 2px 7px;
  background: rgba(0, 0, 0, 0.24);
  border: 1px solid rgba(255, 255, 255, 0.18);
  border-radius: 6px;
  margin-left: auto;
  letter-spacing: 0.04em;
  color: #e2e8f0;
}

/* Progress Box */
.cp-progress-box {
  display: none;
  flex-direction: column;
  gap: 6px;
  background: rgba(15, 23, 42, 0.65);
  border: 1px solid rgba(255, 255, 255, 0.08);
  border-radius: 8px;
  padding: 9px 10px;
}

.cp-progress-header {
  display: flex;
  justify-content: space-between;
  font-size: 11px;
  color: #94a3b8;
  font-weight: 600;
}

.cp-progress-bar-track {
  width: 100%;
  height: 6px;
  background: rgba(255, 255, 255, 0.1);
  border-radius: 999px;
  overflow: hidden;
}

.cp-progress-bar-fill {
  height: 100%;
  width: 0%;
  background: #10b981;
  border-radius: 999px;
  transition: width 0.25s ease;
}

/* Success State */
.cp-success-box {
  display: none;
  flex-direction: column;
  gap: 9px;
  padding: 2px 0;
}

.cp-success-banner {
  display: flex;
  align-items: center;
  gap: 8px;
  color: #34d399;
  font-size: 12.5px;
  font-weight: 700;
}

.cp-success-banner.cp-banner-duplicate {
  color: #fbbf24;
}

.cp-success-actions {
  display: flex;
  gap: 8px;
}

.cp-btn-secondary {
  flex: 1;
  min-height: 36px;
  display: inline-flex;
  align-items: center;
  justify-content: center;
  padding: 7px 10px;
  border-radius: 9px;
  font-family: inherit;
  font-size: 12px;
  font-weight: 600;
  cursor: pointer;
  text-align: center;
  text-decoration: none;
  border: 1px solid rgba(255, 255, 255, 0.14);
  background: rgba(255, 255, 255, 0.08);
  color: #f8fafc;
  transition: background 0.15s;
}

.cp-btn-secondary:hover {
  background: rgba(255, 255, 255, 0.16);
}

.cp-btn-primary-sm {
  flex: 1.2;
  min-height: 36px;
  display: inline-flex;
  align-items: center;
  justify-content: center;
  padding: 7px 10px;
  border-radius: 9px;
  font-family: inherit;
  font-size: 12px;
  font-weight: 700;
  cursor: pointer;
  text-align: center;
  text-decoration: none;
  border: none;
  background: #059669;
  color: #ffffff;
  transition: background 0.15s;
}

.cp-btn-primary-sm:hover {
  background: #047857;
}

/* ── Watermark Sniper Compact Inspector UI ── */
.cp-sniper-select-row {
  display: flex;
  align-items: center;
  gap: 6px;
}

.cp-sniper-select {
  width: 100%;
  min-height: 34px;
  padding: 6px 9px;
  border-radius: 8px;
  border: 1px solid rgba(255, 255, 255, 0.14);
  background: rgba(30, 41, 59, 0.85);
  color: #f1f5f9;
  font-family: inherit;
  font-size: 12px;
  font-weight: 600;
  outline: none;
}

.cp-sniper-select:focus {
  border-color: #38bdf8;
}

.cp-sniper-stage {
  position: relative;
  width: 100%;
  height: 184px;
  background: #080c14;
  border: 1px solid rgba(255, 255, 255, 0.12);
  border-radius: 10px;
  overflow: hidden;
  display: flex;
  align-items: center;
  justify-content: center;
}

.cp-sniper-img {
  width: 100%;
  height: 100%;
  object-fit: contain;
  display: block;
  transform-origin: center center;
  transition: transform 0.16s cubic-bezier(0.16, 1, 0.3, 1);
  user-select: none;
  -webkit-user-select: none;
}

.cp-sniper-img.cp-zoom-tl { transform: scale(2); transform-origin: 0% 0%; }
.cp-sniper-img.cp-zoom-tr { transform: scale(2); transform-origin: 100% 0%; }
.cp-sniper-img.cp-zoom-bl { transform: scale(2); transform-origin: 0% 100%; }
.cp-sniper-img.cp-zoom-br { transform: scale(2); transform-origin: 100% 100%; }

.cp-sniper-guides {
  position: absolute;
  inset: 6px;
  pointer-events: none;
  display: none;
}

.cp-sniper-stage.cp-guides-on .cp-sniper-guides {
  display: block;
}

.cp-sniper-guide-corner {
  position: absolute;
  width: 16px;
  height: 16px;
  border-color: rgba(251, 191, 36, 0.85);
  border-style: solid;
  border-width: 0;
}

.cp-guide-tl { top: 0; left: 0; border-top-width: 2px; border-left-width: 2px; }
.cp-guide-tr { top: 0; right: 0; border-top-width: 2px; border-right-width: 2px; }
.cp-guide-bl { bottom: 0; left: 0; border-bottom-width: 2px; border-left-width: 2px; }
.cp-guide-br { bottom: 0; right: 0; border-bottom-width: 2px; border-right-width: 2px; }

.cp-sniper-meta-pill {
  position: absolute;
  left: 7px;
  bottom: 7px;
  padding: 2px 7px;
  border-radius: 6px;
  background: rgba(8, 12, 20, 0.84);
  border: 1px solid rgba(255, 255, 255, 0.14);
  color: #cbd5e1;
  font-size: 10.5px;
  font-weight: 600;
  font-variant-numeric: tabular-nums;
  max-width: calc(100% - 70px);
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
  pointer-events: none;
}

.cp-sniper-flagged-pill {
  position: absolute;
  top: 7px;
  right: 7px;
  padding: 2px 7px;
  border-radius: 6px;
  background: rgba(217, 119, 6, 0.92);
  color: #ffffff;
  font-size: 10px;
  font-weight: 700;
  display: none;
  pointer-events: none;
}

.cp-sniper-stage.cp-is-flagged .cp-sniper-flagged-pill {
  display: inline-block;
}

.cp-sniper-stage-msg {
  position: absolute;
  inset: 0;
  display: none;
  flex-direction: column;
  align-items: center;
  justify-content: center;
  gap: 8px;
  padding: 14px;
  text-align: center;
  background: rgba(8, 12, 20, 0.92);
  color: #cbd5e1;
  font-size: 12px;
}

.cp-sniper-stage-msg.cp-open {
  display: flex;
}

.cp-sniper-nav-row {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 6px;
}

.cp-sniper-nav-group {
  display: inline-flex;
  align-items: center;
  gap: 4px;
}

.cp-sniper-tool-btn {
  appearance: none;
  min-height: 32px;
  padding: 5px 9px;
  border-radius: 8px;
  border: 1px solid rgba(255, 255, 255, 0.14);
  background: rgba(30, 41, 59, 0.78);
  color: #e2e8f0;
  font-family: inherit;
  font-size: 11.5px;
  font-weight: 600;
  font-variant-numeric: tabular-nums;
  cursor: pointer;
  display: inline-flex;
  align-items: center;
  justify-content: center;
  gap: 4px;
  transition: background 0.14s ease, border-color 0.14s ease, color 0.14s ease;
  touch-action: manipulation;
}

.cp-sniper-tool-btn:hover:not(:disabled) {
  background: rgba(51, 65, 85, 0.92);
}

.cp-sniper-tool-btn:disabled {
  opacity: 0.45;
  cursor: default;
}

.cp-sniper-tool-btn.cp-active {
  background: rgba(2, 132, 199, 0.25);
  border-color: rgba(56, 189, 248, 0.55);
  color: #bae6fd;
}

.cp-sniper-counter {
  font-size: 11.5px;
  font-weight: 700;
  font-variant-numeric: tabular-nums;
  color: #cbd5e1;
  min-width: 44px;
  text-align: center;
}

.cp-sniper-actions {
  display: grid;
  grid-template-columns: 1fr 1fr;
  gap: 7px;
}

.cp-sniper-flag-btn {
  grid-column: 1 / -1;
  min-height: 38px;
  padding: 8px 12px;
  border-radius: 10px;
  border: 1px solid rgba(245, 158, 11, 0.4);
  background: rgba(245, 158, 11, 0.14);
  color: #fcd34d;
  font-family: inherit;
  font-size: 12.5px;
  font-weight: 700;
  cursor: pointer;
  display: inline-flex;
  align-items: center;
  justify-content: center;
  gap: 6px;
  transition: background 0.15s ease, color 0.15s ease;
  touch-action: manipulation;
}

.cp-sniper-flag-btn:hover:not(:disabled) {
  background: rgba(245, 158, 11, 0.24);
}

.cp-sniper-flag-btn.cp-flagged {
  background: #d97706;
  border-color: #f59e0b;
  color: #ffffff;
}

.cp-sniper-flag-btn:disabled {
  opacity: 0.45;
  cursor: default;
}

.cp-sniper-feedback {
  display: none;
  font-size: 11px;
  font-weight: 600;
  padding: 6px 9px;
  border-radius: 7px;
  background: rgba(16, 185, 129, 0.14);
  border: 1px solid rgba(52, 211, 153, 0.3);
  color: #6ee7b7;
}

.cp-sniper-feedback.cp-open {
  display: block;
}

.cp-sniper-feedback.cp-error {
  background: rgba(239, 68, 68, 0.15);
  border-color: rgba(248, 113, 113, 0.35);
  color: #fca5a5;
}

/* Spinner */
.cp-spinner {
  width: 14px;
  height: 14px;
  border: 2px solid rgba(255, 255, 255, 0.3);
  border-top-color: #ffffff;
  border-radius: 50%;
  animation: cp-spin 0.7s linear infinite;
  display: inline-block;
}

@keyframes cp-spin {
  to { transform: rotate(360deg); }
}

/* ── Zillow Search-Card Quick-Save Pills & Unified Floating HUD ── */
.cp-card-pill-wrap {
  position: absolute;
  top: 10px;
  left: 10px;
  z-index: 2147483000;
  display: inline-flex;
  align-items: center;
  gap: 5px;
  padding: 3px;
  border-radius: 9999px;
  background: rgba(15, 23, 42, 0.9);
  backdrop-filter: blur(8px);
  -webkit-backdrop-filter: blur(8px);
  border: 1px solid rgba(255, 255, 255, 0.18);
  box-shadow: 0 4px 14px rgba(0, 0, 0, 0.45);
  font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, sans-serif;
  pointer-events: auto;
}

.cp-card-select-cb {
  width: 16px;
  height: 16px;
  margin-left: 5px;
  accent-color: #0284c7;
  cursor: pointer;
  flex-shrink: 0;
}

.cp-card-pill {
  appearance: none;
  border: none;
  border-radius: 9999px;
  padding: 6px 11px;
  min-height: 28px;
  font-family: inherit;
  font-size: 11.5px;
  font-weight: 700;
  font-variant-numeric: tabular-nums;
  line-height: 1.1;
  cursor: pointer;
  color: #ffffff;
  background: #0284c7;
  transition: transform 0.12s ease, opacity 0.15s ease, background 0.15s ease;
  white-space: nowrap;
  touch-action: manipulation;
}

.cp-card-pill:hover:not(:disabled) {
  background: #0369a1;
}

.cp-card-pill:disabled {
  opacity: 0.85;
  cursor: default;
}

.cp-card-pill-ready {
  background: #0284c7;
}

.cp-card-pill-hydrating,
.cp-card-pill-saving,
.cp-card-pill-queued {
  background: #334155;
  color: #e2e8f0;
}

.cp-card-pill-saved {
  background: #059669;
}

.cp-card-pill-in_pipeline,
.cp-card-pill-published {
  background: rgba(16, 185, 129, 0.25);
  color: #6ee7b7;
  border: 1px solid rgba(52, 211, 153, 0.45);
}

.cp-card-pill-for_sale {
  background: rgba(217, 119, 6, 0.9);
  color: #fef3c7;
}

.cp-card-pill-prohibited {
  background: rgba(220, 38, 38, 0.9);
  color: #fee2e2;
}

.cp-card-pill-error {
  background: #dc2626;
  color: #ffffff;
}

.cp-card-sub-badge {
  font-size: 10px;
  font-weight: 700;
  font-variant-numeric: tabular-nums;
  color: #cbd5e1;
  padding: 2px 6px 2px 2px;
  white-space: nowrap;
}

#cp-search-hud {
  position: fixed;
  bottom: max(16px, env(safe-area-inset-bottom));
  right: max(16px, env(safe-area-inset-right));
  z-index: 2147483646;
  width: 352px;
  max-width: calc(100vw - 24px);
  max-height: min(580px, calc(100dvh - 32px));
  display: flex;
  flex-direction: column;
  background: rgba(15, 23, 42, 0.95);
  backdrop-filter: blur(18px);
  -webkit-backdrop-filter: blur(18px);
  border: 1px solid rgba(255, 255, 255, 0.14);
  border-radius: 16px;
  box-shadow: 0 18px 44px -8px rgba(0, 0, 0, 0.65), 0 0 0 1px rgba(148, 163, 184, 0.08);
  font-family: -apple-system, BlinkMacSystemFont, "SF Pro Text", "Segoe UI", Roboto, sans-serif;
  color: #f8fafc;
  overflow: hidden;
  box-sizing: border-box;
}

#cp-search-hud.cp-dragging {
  opacity: 0.98;
  box-shadow: 0 24px 54px -4px rgba(0, 0, 0, 0.78), 0 0 0 1.5px rgba(56, 189, 248, 0.55);
  transition: none !important;
  cursor: grabbing !important;
}

#cp-search-hud * {
  box-sizing: border-box;
}

.cp-hud-mini {
  display: none;
  align-items: center;
  gap: 7px;
  padding: 5px 6px 5px 10px;
  cursor: grab;
  touch-action: none;
  user-select: none;
  -webkit-user-select: none;
  font-size: 12.5px;
  font-weight: 700;
  font-variant-numeric: tabular-nums;
  color: #f8fafc;
  border-radius: 9999px;
  min-height: 42px;
}

#cp-search-hud.cp-hud-minimized {
  width: auto;
  max-width: min(460px, calc(100vw - 20px));
  max-height: none;
  border-radius: 9999px;
}

#cp-search-hud.cp-hud-minimized .cp-hud-body {
  display: none;
}

#cp-search-hud.cp-hud-minimized .cp-hud-mini {
  display: flex;
}

.cp-hud-mini-expand {
  display: inline-flex;
  align-items: center;
  gap: 7px;
  background: transparent;
  border: none;
  color: inherit;
  font: inherit;
  cursor: pointer;
  padding: 4px 2px;
  white-space: nowrap;
  touch-action: manipulation;
}

.cp-hud-mini-save {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  min-height: 32px;
  padding: 5px 12px;
  border: 1px solid rgba(56, 189, 248, 0.35);
  border-radius: 9999px;
  background: #0284c7;
  color: #ffffff;
  font-family: inherit;
  font-size: 12px;
  font-weight: 700;
  font-variant-numeric: tabular-nums;
  white-space: nowrap;
  cursor: pointer;
  touch-action: manipulation;
}

.cp-hud-mini-save:disabled {
  opacity: 0.55;
  cursor: default;
}

.cp-hud-mini-save.cp-mini-stop {
  background: #dc2626;
  border-color: rgba(248, 113, 113, 0.45);
}

.cp-hud-body {
  display: flex;
  flex-direction: column;
  min-height: 0;
  max-height: inherit;
}

.cp-hud-header {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
  padding: 9px 12px;
  background: rgba(30, 41, 59, 0.82);
  border-bottom: 1px solid rgba(255, 255, 255, 0.08);
  cursor: grab;
  touch-action: none;
  user-select: none;
  -webkit-user-select: none;
  flex-shrink: 0;
}

#cp-search-hud.cp-dragging .cp-hud-header,
#cp-search-hud.cp-dragging .cp-hud-mini {
  cursor: grabbing;
}

.cp-hud-title-row {
  display: flex;
  align-items: center;
  gap: 6px;
  font-size: 12.5px;
  font-weight: 700;
  color: #f8fafc;
  min-width: 0;
}

.cp-hud-content {
  padding: 12px 14px 14px;
  display: flex;
  flex-direction: column;
  gap: 9px;
  overflow-y: auto;
  overscroll-behavior: contain;
  -webkit-overflow-scrolling: touch;
  min-height: 0;
}

.cp-hud-stats {
  font-size: 12px;
  font-weight: 600;
  font-variant-numeric: tabular-nums;
  color: #cbd5e1;
}

.cp-hud-toggles {
  display: flex;
  flex-wrap: wrap;
  gap: 8px 12px;
  font-size: 11px;
  color: #cbd5e1;
}

.cp-hud-chk {
  display: inline-flex;
  align-items: center;
  gap: 5px;
  cursor: pointer;
  user-select: none;
}

.cp-hud-chk input {
  accent-color: #0284c7;
  cursor: pointer;
}

.cp-hud-progress {
  display: flex;
  flex-direction: column;
  gap: 5px;
  padding: 8px 10px;
  background: rgba(30, 41, 59, 0.65);
  border-radius: 9px;
  border: 1px solid rgba(255, 255, 255, 0.08);
}

.cp-hud-progress-text {
  font-size: 11px;
  font-weight: 600;
  font-variant-numeric: tabular-nums;
  color: #e2e8f0;
}

.cp-hud-actions {
  display: flex;
  gap: 7px;
  flex-wrap: wrap;
}

.cp-hud-btn-primary {
  flex: 1.4;
  min-height: 40px;
  padding: 8px 12px;
  border: none;
  border-radius: 10px;
  background: #059669;
  color: #ffffff;
  font-family: inherit;
  font-size: 12.5px;
  font-weight: 700;
  font-variant-numeric: tabular-nums;
  cursor: pointer;
}

.cp-hud-btn-primary:hover:not(:disabled) {
  background: #047857;
}

.cp-hud-btn-primary:disabled {
  opacity: 0.5;
  cursor: not-allowed;
}

.cp-hud-btn-secondary {
  flex: 1;
  min-height: 40px;
  padding: 8px 10px;
  border: 1px solid rgba(56, 189, 248, 0.45);
  border-radius: 10px;
  background: rgba(2, 132, 199, 0.2);
  color: #bae6fd;
  font-family: inherit;
  font-size: 12px;
  font-weight: 700;
  cursor: pointer;
  align-items: center;
  justify-content: center;
}

.cp-hud-btn-stop {
  min-height: 40px;
  padding: 8px 12px;
  border: none;
  border-radius: 10px;
  background: #dc2626;
  color: #ffffff;
  font-family: inherit;
  font-size: 12px;
  font-weight: 700;
  cursor: pointer;
  align-items: center;
  justify-content: center;
}

.cp-hud-failed-panel {
  display: flex;
  flex-direction: column;
  gap: 6px;
  padding: 8px 10px;
  background: rgba(127, 29, 29, 0.48);
  border: 1px solid rgba(248, 113, 113, 0.35);
  border-radius: 9px;
}

.cp-hud-failed-header {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
  font-size: 11px;
  font-weight: 700;
  color: #fecaca;
}

.cp-hud-btn-dismiss {
  background: transparent;
  border: 1px solid rgba(254, 202, 202, 0.25);
  border-radius: 5px;
  color: #fecaca;
  font-size: 10px;
  font-weight: 600;
  padding: 2px 6px;
  cursor: pointer;
}

.cp-hud-failed-list {
  display: flex;
  flex-direction: column;
  gap: 3px;
  max-height: 82px;
  overflow-y: auto;
}

.cp-hud-failed-item,
.cp-hud-failed-more {
  font-size: 10.5px;
  line-height: 1.35;
  color: #fee2e2;
  word-break: break-word;
}

.cp-hud-btn-retry {
  min-height: 36px;
  padding: 6px 10px;
  border: 1px solid rgba(252, 165, 165, 0.45);
  border-radius: 8px;
  background: rgba(220, 38, 38, 0.85);
  color: #ffffff;
  font-size: 11.5px;
  font-weight: 700;
  cursor: pointer;
}

.cp-hud-btn-retry:hover:not(:disabled) {
  background: #b91c1c;
}

.cp-hud-btn-retry:disabled {
  opacity: 0.6;
  cursor: not-allowed;
}

.cp-folder-option {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
  padding: 7px 9px;
  border-radius: 8px;
  background: rgba(30, 41, 59, 0.55);
  border: 1px solid transparent;
  cursor: pointer;
  font-size: 12px;
  color: #e2e8f0;
}

.cp-folder-option:hover {
  background: rgba(51, 65, 85, 0.78);
  border-color: rgba(255, 255, 255, 0.12);
}

.cp-folder-option.cp-selected {
  background: rgba(2, 132, 199, 0.22);
  border-color: rgba(56, 189, 248, 0.45);
  color: #ffffff;
  font-weight: 700;
}

.cp-folder-opt-icon {
  flex-shrink: 0;
  font-size: 13px;
}

.cp-folder-opt-text {
  display: flex;
  flex-direction: column;
  min-width: 0;
  flex: 1;
}

.cp-folder-opt-name {
  font-size: 12px;
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
}

.cp-folder-opt-sub {
  font-size: 10px;
  color: #94a3b8;
  font-weight: 400;
}

.cp-folder-opt-check {
  color: #34d399;
  font-size: 12px;
  font-weight: 800;
  margin-left: 6px;
  flex-shrink: 0;
}

/* ── Mobile & iPhone Orion Thumb-First Ergonomics (<= 480px) ── */
@media (max-width: 480px) {
  #cp-widget-container,
  #cp-search-hud {
    width: calc(100vw - 16px);
    max-width: calc(100vw - 16px);
    right: 8px;
    max-height: 76dvh;
    border-radius: 18px;
    backdrop-filter: none;
    -webkit-backdrop-filter: none;
    box-shadow: 0 10px 28px rgba(0, 0, 0, 0.55);
  }

  #cp-widget-container.cp-minimized,
  #cp-search-hud.cp-hud-minimized {
    width: auto;
    max-width: calc(100vw - 16px);
    max-height: none;
    border-radius: 9999px;
  }

  .cp-mini-trigger,
  .cp-hud-mini {
    min-height: 48px;
    padding: 4px 6px 4px 12px;
    gap: 6px;
  }

  #cp-mini-summary {
    max-width: min(44vw, 195px);
  }

  #cp-mini-save-btn,
  .cp-hud-mini-save,
  .cp-mini-icon-btn {
    min-height: 44px;
  }

  .cp-mini-icon-btn {
    width: 44px;
    height: 44px;
  }

  .cp-header,
  .cp-hud-header {
    padding: 8px 10px;
  }

  .cp-header-btn {
    width: 44px;
    height: 44px;
    font-size: 16px;
  }

  .cp-mode-tab {
    min-height: 36px;
    padding: 6px 10px;
    font-size: 11.5px;
  }

  .cp-body,
  .cp-hud-content {
    padding: 12px;
  }

  .cp-accordion-toggle,
  .cp-folder-pill-trigger,
  .cp-save-action-btn,
  .cp-sniper-tool-btn,
  .cp-sniper-flag-btn,
  .cp-btn-secondary,
  .cp-btn-primary-sm,
  .cp-hud-btn-primary,
  .cp-hud-btn-secondary,
  .cp-hud-btn-stop,
  .cp-hud-btn-danger-outline {
    min-height: 44px;
  }

  .cp-inspector-grid {
    grid-template-columns: 1fr;
  }

  .cp-sniper-stage {
    height: 196px;
  }

  .cp-card-pill {
    min-height: 36px;
    padding: 8px 12px;
  }

  .cp-card-select-cb {
    width: 20px;
    height: 20px;
  }
}

.cp-hud-fav-clear-row {
  display: flex;
  align-items: center;
  gap: 6px;
  flex-wrap: wrap;
}

.cp-hud-btn-danger-outline {
  flex: 1;
  min-height: 36px;
  padding: 6px 10px;
  border: 1px solid rgba(248, 113, 113, 0.45);
  border-radius: 9px;
  background: rgba(127, 29, 29, 0.25);
  color: #fecaca;
  font-family: inherit;
  font-size: 11.5px;
  font-weight: 700;
  font-variant-numeric: tabular-nums;
  cursor: pointer;
}

.cp-hud-btn-danger-outline:hover:not(:disabled) {
  background: rgba(185, 28, 28, 0.45);
  border-color: rgba(248, 113, 113, 0.75);
}

.cp-hud-btn-danger-outline:disabled {
  opacity: 0.5;
  cursor: not-allowed;
}

.cp-hud-btn-danger-outline.cp-btn-confirm-armed {
  background: #dc2626;
  border-color: #f87171;
  color: #ffffff;
}

.cp-hud-toast {
  display: none;
  padding: 6px 10px;
  border-radius: 8px;
  background: rgba(6, 95, 70, 0.55);
  border: 1px solid rgba(52, 211, 153, 0.45);
  color: #d1fae5;
  font-size: 11px;
  font-weight: 600;
  line-height: 1.35;
}

.cp-hud-toast.cp-open {
  display: block;
}

.cp-hud-toast.cp-error {
  background: rgba(127, 29, 29, 0.6);
  border-color: rgba(248, 113, 113, 0.45);
  color: #fee2e2;
}

html.cp-ext-lite-mode #cp-widget-container,
html.cp-ext-lite-mode #cp-search-hud,
html.cp-ext-lite-mode .cp-card-pill-wrap,
html.cp-ext-lite-mode .cp-folder-popover,
#cp-widget-container.cp-lite-mode,
#cp-search-hud.cp-lite-mode {
  backdrop-filter: none !important;
  -webkit-backdrop-filter: none !important;
  box-shadow: 0 8px 22px rgba(0, 0, 0, 0.48) !important;
}

html.cp-ext-lite-mode #cp-widget-container,
html.cp-ext-lite-mode #cp-widget-container *,
html.cp-ext-lite-mode #cp-search-hud,
html.cp-ext-lite-mode #cp-search-hud *,
html.cp-ext-lite-mode .cp-card-pill-wrap,
html.cp-ext-lite-mode .cp-card-pill-wrap *,
#cp-widget-container.cp-lite-mode,
#cp-widget-container.cp-lite-mode *,
#cp-search-hud.cp-lite-mode,
#cp-search-hud.cp-lite-mode * {
  transition: none !important;
}
    `;
    document.head.appendChild(style);
  }

  // ── Smart Layout Collision Avoidance & Viewport Clamping ────
  function clampWidgetToViewport(el) {
    if (!el || !el._userPositioned) return;
    var rect = el.getBoundingClientRect();
    var vw = (window.visualViewport && window.visualViewport.width) || window.innerWidth || document.documentElement.clientWidth || 1024;
    var vh = (window.visualViewport && window.visualViewport.height) || window.innerHeight || document.documentElement.clientHeight || 768;
    var maxLeft = Math.max(8, vw - rect.width - 8);
    var maxTop = Math.max(8, vh - rect.height - 8);
    el.style.right = 'auto';
    el.style.bottom = 'auto';
    el.style.left = Math.min(Math.max(8, rect.left), maxLeft) + 'px';
    el.style.top = Math.min(Math.max(8, rect.top), maxTop) + 'px';
  }

  function restoreWidgetPosition(el) {
    if (!el) return;
    try {
      var raw = localStorage.getItem(WIDGET_POS_KEY);
      if (!raw) return;
      var pos = JSON.parse(raw);
      if (pos && typeof pos.left === 'number' && typeof pos.top === 'number') {
        el._userPositioned = true;
        el.style.right = 'auto';
        el.style.bottom = 'auto';
        el.style.left = pos.left + 'px';
        el.style.top = pos.top + 'px';
        requestAnimationFrame(function () { clampWidgetToViewport(el); });
      }
    } catch (_) {}
  }

  function persistWidgetPosition(el) {
    if (!el || !el._userPositioned) return;
    try {
      var rect = el.getBoundingClientRect();
      localStorage.setItem(WIDGET_POS_KEY, JSON.stringify({ left: Math.round(rect.left), top: Math.round(rect.top) }));
    } catch (_) {}
  }

  function updateWidgetPosition() {
    if (!activeWidget) return;
    if (activeWidget._userPositioned) {
      clampWidgetToViewport(activeWidget);
      return;
    }
    var bottomOffset = 16;

    // Check Zillow's sticky bottom bars or action panels
    var stickySelectors = [
      '[data-testid="bottom-bar"]',
      '.hdp-bottom-bar',
      'div[class*="BottomBar"]',
      'div[class*="sticky-bottom"]',
      '#search-detail-root [data-testid="bottom-bar"]',
      '.floating-bottom-bar',
      'div[class*="StickyBanner"]'
    ];

    for (var i = 0; i < stickySelectors.length; i++) {
      var el = document.querySelector(stickySelectors[i]);
      if (el) {
        var rect = el.getBoundingClientRect();
        if (rect.height > 20 && rect.top < window.innerHeight && rect.bottom > 0) {
          var barHeight = window.innerHeight - rect.top;
          if (barHeight > 10 && barHeight < 250) {
            bottomOffset = Math.max(bottomOffset, barHeight + 12);
          }
        }
      }
    }

    activeWidget.style.bottom = 'max(' + bottomOffset + 'px, env(safe-area-inset-bottom))';
  }

  var widgetViewportListenersActive = false;
  function setWidgetViewportListenersActive(on) {
    if (on === widgetViewportListenersActive) return;
    widgetViewportListenersActive = on;
    var op = on ? 'addEventListener' : 'removeEventListener';
    window[op]('resize', scheduleWidgetPositionUpdate);
    window[op]('scroll', scheduleWidgetPositionUpdate, on ? { passive: true } : false);
    if (window.visualViewport) {
      window.visualViewport[op]('resize', scheduleWidgetPositionUpdate);
      window.visualViewport[op]('scroll', scheduleWidgetPositionUpdate);
    }
  }

  function scheduleWidgetPositionUpdate() {
    if (!activeWidget || positionUpdateScheduled) return;
    positionUpdateScheduled = true;
    requestAnimationFrame(function () {
      positionUpdateScheduled = false;
      updateWidgetPosition();
    });
  }

  // ── URL & Page Support Detection ────────────────────────────
  function isDetailPage(url) {
    return /zillow\.com\/(homedetails|homes|b|community|apartments)\/.*_zpid/i.test(url) ||
           /zillow\.com\/.*_zpid/i.test(url) ||
           /zillow\.com\/(homedetails|b|community)\//i.test(url) ||
           /realtor\.com\/realestateandhomes-detail/i.test(url) ||
           /apartments\.com\/[^/]+\/[^/]+/i.test(url) ||
           /redfin\.com\/[^/]+\/[^/]+\/[^/]+\/[^/]+/i.test(url) ||
           /opendoor\.com\/(homes|properties|listings|[^/]+\/[^/]+)/i.test(url) ||
           /rentprogress\.com\/(houses-for-rent|homes|properties|rental-homes|property-details|[^/]+\/[^/]+)/i.test(url) ||
           /(cjproperties\.org|cjrealestate\.com|appfolio\.com)\/[^/]+/i.test(url) ||
           /invitationhomes\.com\/(?:property|homes-for-rent|houses-for-rent)\/[^/?#]+/i.test(url);
  }

  function isSearchPage(url) {
    if (window.CP_Extractors && typeof window.CP_Extractors.isZillowSearchUrl === 'function') {
      return window.CP_Extractors.isZillowSearchUrl(url, document);
    }
    return /zillow\.com\/(homes|for_rent|rentals|houses|apartments|myzillow\/savedhomes|search)/i.test(url);
  }

  function extractCurrentListing() {
    if (!window.CP_Extractors || typeof window.CP_Extractors.extract !== 'function') return null;
    try {
      return window.CP_Extractors.extract(location.href, document);
    } catch (err) {
      console.warn('[CP] Listing extraction notice:', err);
      return null;
    }
  }

  function extractionSignature(data) {
    if (!data) return '';
    var photos = extractPhotoUrls(data.original_image_urls);
    if (!photos.length && Array.isArray(data.photo_urls)) photos = data.photo_urls;
    return [
      data.source,
      data.source_listing_id,
      data.source_url,
      data.address,
      data.city,
      data.state,
      data.zip,
      data.monthly_rent != null ? data.monthly_rent : data.rent,
      data.bedrooms != null ? data.bedrooms : data.beds,
      data.bathrooms != null ? data.bathrooms : data.baths,
      data.square_footage != null ? data.square_footage : data.sqft,
      photos.length,
      data.description ? String(data.description).length : 0
    ].join('|');
  }

  function getExtractedPhotos(data) {
    var photos = data ? extractPhotoUrls(data.original_image_urls) : [];
    if (!photos.length && data && Array.isArray(data.photo_urls)) photos = data.photo_urls;
    photos = dedupePhotoUrls(photos);
    if (photos.length > 0) return photos;
    return collectFallbackDomPhotos();
  }

  function collectFallbackDomPhotos() {
    var urls = [];
    try {
      var imgs = document.querySelectorAll('img');
      for (var i = 0; i < imgs.length && urls.length < 30; i++) {
        var img = imgs[i];
        if (!img || (img.closest && img.closest('#cp-widget-container, #cp-search-hud, .cp-card-pill-wrap'))) continue;
        var src = img.currentSrc || img.getAttribute('src') || '';
        if (!src || !/^https?:\/\//i.test(src)) continue;
        if (/(?:logo|icon|avatar|badge|sprite|1x1|pixel|favicon)/i.test(src)) continue;
        var w = img.naturalWidth || img.width || 0;
        var h = img.naturalHeight || img.height || 0;
        if (w < 180 || (h > 0 && h < 110)) continue;
        urls.push(src);
      }
    } catch (_) {}
    return dedupePhotoUrls(urls);
  }

  function updateWidgetSnapshot(data) {
    if (!activeWidget || !data) return;
    var address = data.address || 'Detected Listing';
    if (data.city && data.state) address += ', ' + data.city + ', ' + data.state;
    var rent = data.monthly_rent != null ? data.monthly_rent : data.rent;
    var rentText = rent != null ? '$' + Number(rent).toLocaleString() + '/mo' : 'Rent pending';
    var beds = data.bedrooms != null ? data.bedrooms : data.beds;
    var baths = data.bathrooms != null ? data.bathrooms : data.baths;
    var specs = [beds != null ? beds + ' bd' : '', baths != null ? baths + ' ba' : ''].filter(Boolean).join(' • ');
    var sqft = data.square_footage != null ? data.square_footage : data.sqft;
    if (sqft) specs += (specs ? ' • ' : '') + Number(sqft).toLocaleString() + ' sqft';
    var photos = extractPhotoUrls(data.original_image_urls);
    if (!photos.length && Array.isArray(data.photo_urls)) photos = data.photo_urls;
    photos = dedupePhotoUrls(photos);
    var photoCount = photos.length;
    var photoBadgeClass = photoCount >= 4 ? 'cp-chip-photos' : 'cp-chip-warn';
    var photoBadgeText = photoCount > 0 ? ('📸 ' + photoCount + ' photos') : '📸 No photos';
    var propType = data.property_type ? data.property_type.replace(/_/g, ' ') : 'Property';
    var compactSummary = activeWidget.querySelector('#cp-mini-summary');
    var addressLine = activeWidget.querySelector('#cp-address-line');
    var rentChip = activeWidget.querySelector('#cp-rent-chip');
    var specsChip = activeWidget.querySelector('#cp-specs-chip');
    var photosChip = activeWidget.querySelector('#cp-photos-chip');
    var typeChip = activeWidget.querySelector('#cp-type-chip');
    var photoStrip = activeWidget.querySelector('#cp-photo-strip');
    if (compactSummary) compactSummary.textContent = address + ' • ' + rentText;
    if (addressLine) {
      addressLine.textContent = address;
      addressLine.title = address;
    }
    if (rentChip) rentChip.textContent = rentText;
    if (specsChip) specsChip.textContent = specs || 'Listing details';
    if (photosChip) {
      photosChip.className = 'cp-chip ' + photoBadgeClass;
      photosChip.textContent = photoBadgeText;
    }
    if (typeChip) typeChip.textContent = propType;
    if (photoStrip && photos.length > 0) {
      photoStrip.style.display = 'flex';
      if (mobileLiteMode && isMinimized) {
        photoStrip._pendingPhotos = photos;
        photoStrip.innerHTML = '';
      } else {
        photoStrip._pendingPhotos = null;
        photoStrip.innerHTML = photos.slice(0, 5).map(function (u, idx) {
          return '<img src="' + escapeHtml(u) + '" class="cp-photo-thumb" data-photo-idx="' + idx + '" alt="thumb" loading="lazy" decoding="async" />';
        }).join('') + (photos.length > 5 ? '<span class="cp-photo-more">' + photos.length + ' total</span>' : '');
      }
    }
    if (detailSniperMounted && activeMode === 'sniper' && typeof refreshWidgetSniper === 'function') {
      refreshWidgetSniper(data, false);
    } else if (typeof updateSniperFlagIndicatorsFn === 'function') {
      updateSniperFlagIndicatorsFn();
    }
  }

  function scheduleListingRefresh(delay) {
    var refreshGeneration = listingGeneration;
    if (listingRefreshTimer) {
      if (listingRefreshTimer.generation === refreshGeneration) return;
      clearTimeout(listingRefreshTimer.id);
      listingRefreshTimer = null;
    }
    var timerId = setTimeout(function () {
      listingRefreshTimer = null;
      if (refreshGeneration !== listingGeneration) return;
      if (!isDetailPage(location.href)) {
        if (isSearchPage(location.href)) {
          startSearchCardEngine();
        }
        return;
      }
      if (window.CP_CardEngine) window.CP_CardEngine.stop();
      var next = extractCurrentListing();
      if (!next) return;
      var nextSignature = extractionSignature(next);
      if (!activeWidget) {
        injectWidget(next);
      } else if (nextSignature !== renderedListingSignature) {
        var isSameListing = currentExtractedData
          && currentExtractedData.source === next.source
          && currentExtractedData.source_listing_id
          && currentExtractedData.source_listing_id === next.source_listing_id;
        if (isSameListing) {
          currentExtractedData = next;
          renderedListingSignature = nextSignature;
          updateWidgetSnapshot(next);
        } else {
          injectWidget(next);
        }
      }
    }, delay == null ? LISTING_REFRESH_DELAY : delay);
    listingRefreshTimer = { id: timerId, generation: refreshGeneration };
  }

  function scheduleHydrationRefreshes() {
    hydrationRefreshTimers.forEach(function (timer) { clearTimeout(timer); });
    hydrationRefreshTimers = [0, 500, 1500, 3200].map(function (delay) {
      return setTimeout(function () {
        scheduleListingRefresh(0);
      }, delay);
    });
  }

  // ── Extract Photo URLs Helper ───────────────────────────────
  function extractPhotoUrls(raw) {
    var urls = [];
    if (!raw) return urls;
    try {
      var parsed = typeof raw === 'string' ? JSON.parse(raw) : raw;
      if (Array.isArray(parsed)) {
        parsed.forEach(function (item) {
          if (!item) return;
          if (typeof item === 'string') urls.push(item);
          else if (typeof item === 'object' && typeof item.url === 'string') urls.push(item.url);
        });
      }
    } catch (e) {}
    return urls;
  }

  function dedupePhotoUrls(urls) {
    var seen = new Set();
    var unique = [];
    if (!Array.isArray(urls)) return unique;
    urls.forEach(function (raw) {
      if (!raw) return;
      var url = typeof raw === 'string' ? raw.trim() : (raw.url || '');
      if (!url || !/^https?:\/\//i.test(url) || seen.has(url)) return;
      seen.add(url);
      unique.push(url);
    });
    return unique;
  }

  function escapeHtml(value) {
    return String(value == null ? '' : value).replace(/[&<>"']/g, function (char) {
      return {
        '&': '&amp;',
        '<': '&lt;',
        '>': '&gt;',
        '"': '&quot;',
        "'": '&#39;'
      }[char];
    });
  }

  // ── Build & Inject Main Widget ──────────────────────────────
  function removeWidget() {
    setWidgetViewportListenersActive(false);
    detailSniperMounted = false;
    ensureDetailSniperMounted = null;
    updateSniperFlagIndicatorsFn = null;
    refreshWidgetSniper = null;
    switchWidgetMode = null;
    if (widgetDragCleanup) {
      try { widgetDragCleanup(); } catch (_) {}
      widgetDragCleanup = null;
    }
    if (activeWidget) {
      activeWidget.remove();
      activeWidget = null;
    }
    if (document.documentElement && !isSearchPage(location.href) && !isDetailPage(location.href)) {
      document.documentElement.classList.remove('cp-ext-lite-mode');
    }
    renderedListingSignature = '';
  }

  function injectWidget(extractedOverride, options) {
    removeWidget();
    if (!isDetailPage(location.href)) return;

    injectStyles();

    var opts = options || {};
    activeMode = opts.initialMode === 'sniper' ? 'sniper' : 'saver';
    isMinimized = opts.expanded === true ? false : true;

    // Run pre-flight extraction
    var extracted = extractedOverride || extractCurrentListing();
    currentExtractedData = extracted;
    renderedListingSignature = extractionSignature(extracted);

    var container = document.createElement('div');
    container.id = 'cp-widget-container';
    if (IS_MOBILE) container.classList.add('cp-mobile-save-compact');
    if (mobileLiteMode) container.classList.add('cp-lite-mode');
    if (isMinimized) container.classList.add('cp-minimized');

    // Format display attributes
    var rentStr = 'Rent pending';
    if (extracted && (extracted.monthly_rent || extracted.rent)) {
      var rentNum = extracted.monthly_rent || extracted.rent;
      rentStr = '$' + Number(rentNum).toLocaleString() + '/mo';
    }

    var bedsBaths = 'Listing details';
    if (extracted && (extracted.bedrooms != null || extracted.bathrooms != null)) {
      var beds = extracted.bedrooms != null ? extracted.bedrooms + ' bd' : '';
      var baths = extracted.bathrooms != null ? extracted.bathrooms + ' ba' : '';
      bedsBaths = [beds, baths].filter(Boolean).join(' • ');
      if (extracted.square_footage) {
        bedsBaths += ' • ' + Number(extracted.square_footage).toLocaleString() + ' sqft';
      }
    }

    var photoUrls = [];
    if (extracted) {
      photoUrls = extractPhotoUrls(extracted.original_image_urls);
      if (!photoUrls.length && Array.isArray(extracted.photo_urls)) {
        photoUrls = extracted.photo_urls;
      }
    }
    photoUrls = dedupePhotoUrls(photoUrls);
    var photoCount = photoUrls.length;
    var photoBadgeClass = photoCount >= 4 ? 'cp-chip-photos' : 'cp-chip-warn';
    var photoBadgeText = photoCount > 0 ? ('📸 ' + photoCount + ' photos') : '📸 No photos';
    var propType = (extracted && extracted.property_type) ? extracted.property_type.replace(/_/g, ' ') : 'Property';

    var addressStr = (extracted && extracted.address) ? extracted.address : 'Detected Listing';
    if (extracted && extracted.city && extracted.state) {
      addressStr += ', ' + extracted.city + ', ' + extracted.state;
    }

    var defaultFolder = getDefaultFolderSync();
    var isBatchDefault = Boolean(defaultFolder && (defaultFolder.is_disposable_batch || defaultFolder.batch_id));
    var currentFolderLabel = defaultFolder && defaultFolder.name != null && String(defaultFolder.name) !== ''
      ? (isBatchDefault ? ('Batch #' + String(defaultFolder.batch_id || defaultFolder.name)) : String(defaultFolder.name))
      : 'Main Inbox (Default)';
    var currentFolderIcon = isBatchDefault ? '📦' : '📁';
    var isCustomFolderActive = Boolean(defaultFolder && (defaultFolder.id || (defaultFolder.name != null && String(defaultFolder.name) !== '')));

    container.innerHTML = `
      <!-- Idle Minimized Dock -->
      <div class="cp-mini-trigger" id="cp-expand-trigger" title="Choice Properties assistant">
        <button type="button" class="cp-mini-summary-btn" id="cp-mini-expand-btn" aria-label="Expand Choice assistant">
          <div class="cp-logo-icon">
            <svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="#fff" stroke-width="2.5"><path d="M3 9l9-7 9 7v11a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2z"></path></svg>
          </div>
          <span id="cp-mini-summary">${escapeHtml(addressStr)} • ${escapeHtml(rentStr)}</span>
        </button>
        <div class="cp-mini-actions">
          <button type="button" id="cp-mini-save-btn" aria-label="Save this property to the pipeline">Save</button>
          <button type="button" class="cp-mini-icon-btn" id="cp-mini-sniper-btn" title="Open Watermark Sniper" aria-label="Open Watermark Sniper">
            <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round"><circle cx="12" cy="12" r="7"/><line x1="12" y1="2" x2="12" y2="6"/><line x1="12" y1="18" x2="12" y2="22"/><line x1="2" y1="12" x2="6" y2="12"/><line x1="18" y1="12" x2="22" y2="12"/></svg>
          </button>
        </div>
      </div>

      <!-- Full Body -->
      <div class="cp-full-body">
        <div class="cp-header" id="cp-header-bar" title="Drag to move widget">
          <div class="cp-brand">
            <span class="cp-drag-grip" title="Drag to move">
              <svg width="10" height="14" viewBox="0 0 10 14" fill="currentColor">
                <circle cx="2" cy="2" r="1.5"/><circle cx="8" cy="2" r="1.5"/>
                <circle cx="2" cy="7" r="1.5"/><circle cx="8" cy="7" r="1.5"/>
                <circle cx="2" cy="12" r="1.5"/><circle cx="8" cy="12" r="1.5"/>
              </svg>
            </span>
            <div class="cp-logo-icon">
              <svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="#fff" stroke-width="2.5"><path d="M3 9l9-7 9 7v11a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2z"></path></svg>
            </div>
            <span class="cp-brand-title">Choice</span>
          </div>
          <div class="cp-mode-switch" role="tablist" aria-label="Choice tools">
            <button type="button" class="cp-mode-tab cp-tab-active" id="cp-tab-saver" role="tab" aria-selected="true">Saver</button>
            <button type="button" class="cp-mode-tab" id="cp-tab-sniper" role="tab" aria-selected="false">Sniper <span class="cp-tab-count" id="cp-sniper-tab-badge" style="display:none">0</span></button>
          </div>
          <div class="cp-header-badges">
            <button type="button" class="cp-header-btn" id="cp-btn-minimize" title="Minimize widget" aria-label="Minimize widget">_</button>
            <button type="button" class="cp-header-btn" id="cp-btn-close" title="Close widget" aria-label="Close widget">×</button>
          </div>
        </div>

        <div class="cp-body">
          <!-- Property Saver Pane -->
          <div class="cp-pane cp-pane-active" id="cp-saver-pane">
            <div class="cp-property-snapshot">
              <div class="cp-address-line" id="cp-address-line" title="${escapeHtml(addressStr)}">${escapeHtml(addressStr)}</div>
              <div class="cp-chips-row">
                <span class="cp-chip cp-chip-price" id="cp-rent-chip">${escapeHtml(rentStr)}</span>
                <span class="cp-chip" id="cp-specs-chip">${escapeHtml(bedsBaths)}</span>
                <span class="cp-chip ${photoBadgeClass}" id="cp-photos-chip">${escapeHtml(photoBadgeText)}</span>
                <span class="cp-chip cp-chip-type" id="cp-type-chip">${escapeHtml(propType)}</span>
              </div>

              <!-- Mini Photo Pre-Flight Strip (lazy-populated in Mobile Lite Mode when expanded) -->
              <div class="cp-photo-preview-strip" id="cp-photo-strip" ${photoUrls.length > 0 ? '' : 'style="display:none"'}>
                ${(mobileLiteMode && isMinimized) ? '' : (
                  photoUrls.slice(0, 5).map(function (u, idx) {
                    return '<img src="' + escapeHtml(u) + '" class="cp-photo-thumb" data-photo-idx="' + idx + '" alt="thumb" loading="lazy" decoding="async" />';
                  }).join('') +
                  (photoUrls.length > 5 ? '<span class="cp-photo-more">' + photoUrls.length + ' total</span>' : '')
                )}
              </div>

              <button type="button" class="cp-accordion-toggle" id="cp-toggle-tray">
                <span>View details breakdown</span> <span id="cp-chevron">▾</span>
              </button>
              <div class="cp-inspector-tray" id="cp-inspector-tray">
                <div class="cp-inspector-grid">
                  <div class="cp-inspector-item">Deposit Default: <strong>1x Rent</strong></div>
                  <div class="cp-inspector-item">App Fee Default: <strong>$50</strong></div>
                  <div class="cp-inspector-item">Source Capture: <strong>Full Fidelity ✓</strong></div>
                  <div class="cp-inspector-item">Publish Policy: <strong>Sanitized ✓</strong></div>
                </div>
              </div>
            </div>

            <!-- Compact Folder Pill & Auto-Collapsing Popover -->
            <div class="cp-folder-bar">
              <button type="button" class="cp-folder-pill-trigger ${isCustomFolderActive ? 'cp-folder-active' : ''}" id="cp-folder-pill-btn" title="Click to switch folder or create a new folder">
                <div class="cp-folder-pill-left">
                  <span class="cp-folder-pill-icon" id="cp-folder-pill-icon">${currentFolderIcon}</span>
                  <div class="cp-folder-pill-text">
                    <span class="cp-folder-pill-label">Folder:</span>
                    <span class="cp-folder-pill-name" id="cp-folder-pill-name">${escapeHtml(currentFolderLabel)}</span>
                  </div>
                </div>
                <span class="cp-folder-pill-action" id="cp-folder-pill-action">Change / + New ▾</span>
              </button>

              <div class="cp-folder-popover" id="cp-folder-popover">
                <div class="cp-folder-popover-header">
                  <span class="cp-folder-popover-title">Target Pipeline Folder</span>
                  <button type="button" class="cp-folder-popover-close" id="cp-folder-popover-close" title="Close">×</button>
                </div>

                <div class="cp-folder-list" id="cp-folder-list"></div>

                <div class="cp-folder-divider"></div>

                <button type="button" class="cp-folder-create-toggle" id="cp-folder-create-toggle">
                  <span>+ Create New Folder</span>
                </button>

                <div class="cp-folder-create-form" id="cp-folder-create-form">
                  <input type="text" id="cp-new-folder-name" class="cp-folder-input" placeholder="Folder name (e.g. 1, 102, Columbus)" autocomplete="off" />
                  <input type="text" id="cp-new-folder-desc" class="cp-folder-input" placeholder="Description (optional)" autocomplete="off" />
                  <div id="cp-folder-create-err" style="display:none;font-size:11px;color:#fca5a5;background:rgba(239,68,68,0.16);border:1px solid rgba(239,68,68,0.3);border-radius:6px;padding:6px 8px;line-height:1.35"></div>
                  <div class="cp-folder-form-actions">
                    <button type="button" class="cp-folder-btn-cancel" id="cp-folder-btn-cancel">Cancel</button>
                    <button type="button" class="cp-folder-btn-submit" id="cp-folder-btn-create">Create &amp; Set Default</button>
                  </div>
                </div>
              </div>
            </div>

            <!-- Main Action Button -->
            <button type="button" class="cp-save-action-btn" id="cp-btn-save" title="Save to Choice Pipeline (Cmd/Ctrl+Shift+S)">
              <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.5"><path d="M21 15v4a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2v-4"></path><polyline points="7 10 12 15 17 10"></polyline><line x1="12" y1="15" x2="12" y2="3"></line></svg>
              <span>Save to Pipeline</span>
            </button>

            <!-- Success State -->
            <div class="cp-success-box" id="cp-success-box">
              <div class="cp-success-banner">
                <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="#34d399" stroke-width="3"><polyline points="20 6 9 17 4 12"></polyline></svg>
                <span id="cp-success-text">Saved to Choice Pipeline!</span>
              </div>
              <div class="cp-success-actions">
                <a class="cp-btn-secondary" id="cp-copy-link-btn" href="javascript:void(0)">Copy Link</a>
                <a class="cp-btn-primary-sm" id="cp-open-pipeline-btn" target="_blank" href="https://choice-properties-site.pages.dev/admin/pipeline.html">Open Pipeline ↗</a>
              </div>
            </div>
          </div>

          <!-- Watermark Sniper Pane (lazy-mounted on first Sniper open) -->
          <div class="cp-pane" id="cp-sniper-pane"></div>
        </div>
      </div>
    `;

    document.body.appendChild(container);
    activeWidget = container;
    var initStripEl = container.querySelector('#cp-photo-strip');
    if (initStripEl && mobileLiteMode && isMinimized && photoUrls.length > 0) {
      initStripEl._pendingPhotos = photoUrls;
    }
    applyDetailLiteMode();
    setWidgetViewportListenersActive(true);
    restoreWidgetPosition(container);

    // ── Draggable Window Controller (Header + Minimized Pill) ──
    var headerBar = container.querySelector('#cp-header-bar') || container.querySelector('.cp-header');
    var expandTrigger = container.querySelector('#cp-expand-trigger');
    var isDragging = false;
    var movedBeyondThreshold = false;
    var dragStartX = 0, dragStartY = 0;
    var initLeft = 0, initTop = 0;
    var suppressExpandClickUntil = 0;

    function handleDragStart(clientX, clientY, target) {
      if (target && target.closest('.cp-header-btn, #cp-mini-save-btn, #cp-mini-sniper-btn, .cp-mode-tab, input, select, textarea, a')) return false;
      isDragging = true;
      movedBeyondThreshold = false;
      dragStartX = clientX;
      dragStartY = clientY;
      var rect = container.getBoundingClientRect();
      initLeft = rect.left;
      initTop = rect.top;
      return true;
    }

    function handleDragMove(clientX, clientY) {
      if (!isDragging) return false;
      var dx = clientX - dragStartX;
      var dy = clientY - dragStartY;
      if (!movedBeyondThreshold) {
        if (Math.hypot(dx, dy) < 6) return false;
        movedBeyondThreshold = true;
        container.classList.add('cp-dragging');
        container.style.transition = 'none';
        container.style.bottom = 'auto';
        container.style.right = 'auto';
        container.style.left = initLeft + 'px';
        container.style.top = initTop + 'px';
        container._userPositioned = true;
      }
      var rect = container.getBoundingClientRect();
      var vw = (window.visualViewport && window.visualViewport.width) || window.innerWidth || document.documentElement.clientWidth || 1024;
      var vh = (window.visualViewport && window.visualViewport.height) || window.innerHeight || document.documentElement.clientHeight || 768;
      var maxLeft = Math.max(8, vw - rect.width - 8);
      var maxTop = Math.max(8, vh - rect.height - 8);
      container.style.left = Math.min(Math.max(8, initLeft + dx), maxLeft) + 'px';
      container.style.top = Math.min(Math.max(8, initTop + dy), maxTop) + 'px';
      return true;
    }

    function handleDragEnd() {
      if (!isDragging) return;
      isDragging = false;
      container.classList.remove('cp-dragging');
      container.style.transition = '';
      if (movedBeyondThreshold) {
        suppressExpandClickUntil = Date.now() + 260;
        persistWidgetPosition(container);
      }
      movedBeyondThreshold = false;
    }

    function onDragMouseDown(e) {
      if (e.button !== 0) return;
      if (handleDragStart(e.clientX, e.clientY, e.target) && e.target && !e.target.closest('button')) {
        e.preventDefault();
      }
    }

    function onDragTouchStart(e) {
      if (e.touches && e.touches.length === 1) {
        handleDragStart(e.touches[0].clientX, e.touches[0].clientY, e.target);
      }
    }

    function onWinMouseMove(e) {
      if (isDragging && handleDragMove(e.clientX, e.clientY)) {
        e.preventDefault();
      }
    }

    function onWinTouchMove(e) {
      if (isDragging && e.touches && e.touches.length === 1) {
        if (handleDragMove(e.touches[0].clientX, e.touches[0].clientY)) {
          e.preventDefault();
        }
      }
    }

    function onWinResize() {
      clampWidgetToViewport(container);
    }

    if (headerBar) {
      headerBar.addEventListener('mousedown', onDragMouseDown);
      headerBar.addEventListener('touchstart', onDragTouchStart, { passive: true });
    }
    if (expandTrigger) {
      expandTrigger.addEventListener('mousedown', onDragMouseDown);
      expandTrigger.addEventListener('touchstart', onDragTouchStart, { passive: true });
      expandTrigger.addEventListener('click', function (e) {
        if (Date.now() < suppressExpandClickUntil) {
          e.preventDefault();
          e.stopImmediatePropagation();
        }
      }, true);
    }

    window.addEventListener('mousemove', onWinMouseMove);
    window.addEventListener('touchmove', onWinTouchMove, { passive: false });
    window.addEventListener('mouseup', handleDragEnd);
    window.addEventListener('touchend', handleDragEnd);
    window.addEventListener('resize', onWinResize);
    if (window.visualViewport) {
      window.visualViewport.addEventListener('resize', onWinResize);
    }
    widgetDragCleanup = function () {
      window.removeEventListener('mousemove', onWinMouseMove);
      window.removeEventListener('touchmove', onWinTouchMove);
      window.removeEventListener('mouseup', handleDragEnd);
      window.removeEventListener('touchend', handleDragEnd);
      window.removeEventListener('resize', onWinResize);
      if (window.visualViewport) {
        window.visualViewport.removeEventListener('resize', onWinResize);
      }
    };

    // Attach Event Listeners
    var minimizeBtn = container.querySelector('#cp-btn-minimize');
    var closeBtn = container.querySelector('#cp-btn-close');
    var miniExpandBtn = container.querySelector('#cp-mini-expand-btn');
    var miniSaveBtn = container.querySelector('#cp-mini-save-btn');
    var miniSniperBtn = container.querySelector('#cp-mini-sniper-btn');
    var tabSaver = container.querySelector('#cp-tab-saver');
    var tabSniper = container.querySelector('#cp-tab-sniper');
    var saverPane = container.querySelector('#cp-saver-pane');
    var sniperPane = container.querySelector('#cp-sniper-pane');
    var sniperTabBadge = container.querySelector('#cp-sniper-tab-badge');
    var toggleTrayBtn = container.querySelector('#cp-toggle-tray');
    var inspectorTray = container.querySelector('#cp-inspector-tray');
    var chevron = container.querySelector('#cp-chevron');
    var saveBtn = container.querySelector('#cp-btn-save');
    var copyLinkBtn = container.querySelector('#cp-copy-link-btn');
    var photoStripEl = container.querySelector('#cp-photo-strip');

    // Lazy Sniper State & DOM References (mounted only when user opens Sniper)
    var sniperStage = null;
    var sniperImg = null;
    var sniperMetaPill = null;
    var sniperStageMsg = null;
    var sniperPrevBtn = null;
    var sniperNextBtn = null;
    var sniperCounter = null;
    var sniperGuidesBtn = null;
    var sniperZoomBtn = null;
    var sniperFlagBtn = null;
    var sniperCopyBtn = null;
    var sniperOpenBtn = null;
    var sniperFeedback = null;

    var SNIPER_ZOOM_MODES = ['fit', 'tl', 'tr', 'bl', 'br'];
    var SNIPER_ZOOM_LABELS = { fit: 'Fit', tl: 'TL 2×', tr: 'TR 2×', bl: 'BL 2×', br: 'BR 2×' };
    var sniperPhotos = [];
    var sniperIndex = 0;
    var sniperZoomIdx = 0;
    var sniperGuidesOn = true;
    var sniperFeedbackTimer = null;

    function showSniperFeedback(msg, isErr) {
      if (!sniperFeedback) return;
      if (sniperFeedbackTimer) { clearTimeout(sniperFeedbackTimer); sniperFeedbackTimer = null; }
      sniperFeedback.textContent = msg;
      sniperFeedback.classList.add('cp-open');
      sniperFeedback.classList.toggle('cp-error', Boolean(isErr));
      sniperFeedbackTimer = setTimeout(function () {
        if (sniperFeedback) sniperFeedback.classList.remove('cp-open');
      }, 3200);
    }

    function updateSniperFlagIndicators() {
      var flagsMap = getFlaggedPhotoMap(currentExtractedData);
      var flaggedCount = Object.keys(flagsMap).length;
      if (sniperTabBadge) {
        sniperTabBadge.textContent = String(flaggedCount);
        sniperTabBadge.style.display = flaggedCount > 0 ? 'inline-block' : 'none';
      }
      if (miniSniperBtn) {
        miniSniperBtn.classList.toggle('cp-has-flags', flaggedCount > 0);
      }
      if (!detailSniperMounted) return;
      if (sniperCopyBtn) {
        sniperCopyBtn.textContent = flaggedCount > 0
          ? ('Copy Flagged (' + flaggedCount + ')')
          : 'Copy Photo URL';
        sniperCopyBtn.disabled = sniperPhotos.length === 0;
      }
      var currentUrl = sniperPhotos[sniperIndex] || '';
      var isFlagged = Boolean(currentUrl && flagsMap[currentUrl]);
      if (sniperStage) sniperStage.classList.toggle('cp-is-flagged', isFlagged);
      if (sniperFlagBtn) {
        sniperFlagBtn.disabled = !currentUrl;
        sniperFlagBtn.classList.toggle('cp-flagged', isFlagged);
        sniperFlagBtn.textContent = isFlagged ? 'Flagged ✓' : 'Flag Watermark';
      }
    }
    updateSniperFlagIndicatorsFn = updateSniperFlagIndicators;

    function applySniperZoom() {
      if (!detailSniperMounted) return;
      var mode = SNIPER_ZOOM_MODES[sniperZoomIdx] || 'fit';
      if (sniperImg) {
        sniperImg.className = 'cp-sniper-img' + (mode === 'fit' ? '' : (' cp-zoom-' + mode));
      }
      if (sniperZoomBtn) {
        sniperZoomBtn.textContent = SNIPER_ZOOM_LABELS[mode] || 'Fit';
        sniperZoomBtn.classList.toggle('cp-active', mode !== 'fit');
      }
      if (sniperMetaPill) {
        var dimText = sniperImg && sniperImg.naturalWidth ? (sniperImg.naturalWidth + '×' + sniperImg.naturalHeight + ' • ') : '';
        sniperMetaPill.textContent = dimText + (SNIPER_ZOOM_LABELS[mode] || 'Fit');
      }
    }

    function renderSniperStage() {
      if (!detailSniperMounted) {
        updateSniperFlagIndicators();
        return;
      }
      var total = sniperPhotos.length;
      if (sniperIndex >= total) sniperIndex = Math.max(0, total - 1);
      if (sniperCounter) {
        sniperCounter.textContent = total > 0 ? ((sniperIndex + 1) + ' / ' + total) : '0 / 0';
      }
      if (sniperPrevBtn) sniperPrevBtn.disabled = total <= 1;
      if (sniperNextBtn) sniperNextBtn.disabled = total <= 1;
      if (sniperOpenBtn) sniperOpenBtn.href = buildSniperWorkspaceUrl(currentExtractedData);

      if (total === 0) {
        if (sniperImg) {
          sniperImg.removeAttribute('src');
          sniperImg.style.display = 'none';
        }
        if (sniperStageMsg) {
          sniperStageMsg.innerHTML = '<span>No listing photos found on this page yet.</span><button type="button" class="cp-sniper-tool-btn" id="cp-sniper-rescan-btn">Rescan Photos</button>';
          sniperStageMsg.classList.add('cp-open');
          var rescanBtn = sniperStageMsg.querySelector('#cp-sniper-rescan-btn');
          if (rescanBtn) {
            rescanBtn.addEventListener('click', function (ev) {
              ev.stopPropagation();
              sniperPhotos = getExtractedPhotos(currentExtractedData || extractCurrentListing());
              renderSniperStage();
              if (sniperPhotos.length === 0) showSniperFeedback('Still waiting for gallery photos.', true);
            });
          }
        }
        applySniperZoom();
        updateSniperFlagIndicators();
        return;
      }

      if (sniperStageMsg) sniperStageMsg.classList.remove('cp-open');
      if (sniperImg) {
        sniperImg.style.display = 'block';
        var targetUrl = sniperPhotos[sniperIndex];
        if (sniperImg.getAttribute('src') !== targetUrl) {
          sniperImg.src = targetUrl;
        }
      }
      applySniperZoom();
      updateSniperFlagIndicators();
    }

    ensureDetailSniperMounted = function () {
      if (detailSniperMounted || !sniperPane) return;
      detailSniperMounted = true;
      var href = buildSniperWorkspaceUrl(currentExtractedData);
      sniperPane.innerHTML =
        '<div class="cp-sniper-stage ' + (sniperGuidesOn ? 'cp-guides-on' : '') + '" id="cp-sniper-stage">' +
          '<img class="cp-sniper-img" id="cp-sniper-img" alt="Watermark inspection preview" referrerpolicy="no-referrer" />' +
          '<div class="cp-sniper-guides" aria-hidden="true">' +
            '<div class="cp-sniper-guide-corner cp-guide-tl"></div>' +
            '<div class="cp-sniper-guide-corner cp-guide-tr"></div>' +
            '<div class="cp-sniper-guide-corner cp-guide-bl"></div>' +
            '<div class="cp-sniper-guide-corner cp-guide-br"></div>' +
          '</div>' +
          '<span class="cp-sniper-meta-pill" id="cp-sniper-meta-pill">Fit</span>' +
          '<span class="cp-sniper-flagged-pill">Flagged</span>' +
          '<div class="cp-sniper-stage-msg" id="cp-sniper-stage-msg"></div>' +
        '</div>' +
        '<div class="cp-sniper-nav-row">' +
          '<div class="cp-sniper-nav-group">' +
            '<button type="button" class="cp-sniper-tool-btn" id="cp-sniper-prev" aria-label="Previous photo">‹</button>' +
            '<span class="cp-sniper-counter" id="cp-sniper-counter">0 / 0</span>' +
            '<button type="button" class="cp-sniper-tool-btn" id="cp-sniper-next" aria-label="Next photo">›</button>' +
          '</div>' +
          '<div class="cp-sniper-nav-group">' +
            '<button type="button" class="cp-sniper-tool-btn ' + (sniperGuidesOn ? 'cp-active' : '') + '" id="cp-sniper-guides-btn" aria-pressed="' + (sniperGuidesOn ? 'true' : 'false') + '">Guides</button>' +
            '<button type="button" class="cp-sniper-tool-btn" id="cp-sniper-zoom-btn" title="Cycle corner zoom">Fit</button>' +
          '</div>' +
        '</div>' +
        '<div class="cp-sniper-actions">' +
          '<button type="button" class="cp-sniper-flag-btn" id="cp-sniper-flag-btn">Flag Watermark</button>' +
          '<button type="button" class="cp-btn-secondary" id="cp-sniper-copy-btn">Copy Flagged (0)</button>' +
          '<a class="cp-btn-primary-sm" id="cp-sniper-open-btn" target="_blank" rel="noopener noreferrer" href="' + escapeHtml(href) + '">Choice Sniper ↗</a>' +
        '</div>' +
        '<div class="cp-sniper-feedback" id="cp-sniper-feedback"></div>';

      sniperStage = sniperPane.querySelector('#cp-sniper-stage');
      sniperImg = sniperPane.querySelector('#cp-sniper-img');
      sniperMetaPill = sniperPane.querySelector('#cp-sniper-meta-pill');
      sniperStageMsg = sniperPane.querySelector('#cp-sniper-stage-msg');
      sniperPrevBtn = sniperPane.querySelector('#cp-sniper-prev');
      sniperNextBtn = sniperPane.querySelector('#cp-sniper-next');
      sniperCounter = sniperPane.querySelector('#cp-sniper-counter');
      sniperGuidesBtn = sniperPane.querySelector('#cp-sniper-guides-btn');
      sniperZoomBtn = sniperPane.querySelector('#cp-sniper-zoom-btn');
      sniperFlagBtn = sniperPane.querySelector('#cp-sniper-flag-btn');
      sniperCopyBtn = sniperPane.querySelector('#cp-sniper-copy-btn');
      sniperOpenBtn = sniperPane.querySelector('#cp-sniper-open-btn');
      sniperFeedback = sniperPane.querySelector('#cp-sniper-feedback');

      if (sniperImg) {
        sniperImg.addEventListener('load', function () {
          if (sniperStageMsg) sniperStageMsg.classList.remove('cp-open');
          applySniperZoom();
        });
        sniperImg.addEventListener('error', function () {
          if (sniperStageMsg) {
            sniperStageMsg.innerHTML = '<span>Preview image failed to load.</span>' +
              '<div style="display:flex;gap:6px"><button type="button" class="cp-sniper-tool-btn" id="cp-sniper-retry-btn">Retry</button>' +
              (sniperPhotos.length > 1 ? '<button type="button" class="cp-sniper-tool-btn" id="cp-sniper-skip-btn">Next Photo</button>' : '') +
              '</div>';
            sniperStageMsg.classList.add('cp-open');
            var retryBtn = sniperStageMsg.querySelector('#cp-sniper-retry-btn');
            var skipBtn = sniperStageMsg.querySelector('#cp-sniper-skip-btn');
            if (retryBtn) {
              retryBtn.addEventListener('click', function (ev) {
                ev.stopPropagation();
                var url = sniperPhotos[sniperIndex];
                if (!url) return;
                sniperStageMsg.classList.remove('cp-open');
                sniperImg.src = url + (url.indexOf('?') >= 0 ? '&' : '?') + '_cp_retry=' + Date.now();
              });
            }
            if (skipBtn) {
              skipBtn.addEventListener('click', function (ev) {
                ev.stopPropagation();
                sniperIndex = (sniperIndex + 1) % sniperPhotos.length;
                renderSniperStage();
              });
            }
          }
        });
        sniperImg.addEventListener('click', function () {
          sniperZoomIdx = (sniperZoomIdx + 1) % SNIPER_ZOOM_MODES.length;
          applySniperZoom();
        });
      }

      if (sniperPrevBtn) {
        sniperPrevBtn.addEventListener('click', function () {
          if (sniperPhotos.length <= 1) return;
          sniperIndex = (sniperIndex - 1 + sniperPhotos.length) % sniperPhotos.length;
          sniperZoomIdx = 0;
          renderSniperStage();
        });
      }
      if (sniperNextBtn) {
        sniperNextBtn.addEventListener('click', function () {
          if (sniperPhotos.length <= 1) return;
          sniperIndex = (sniperIndex + 1) % sniperPhotos.length;
          sniperZoomIdx = 0;
          renderSniperStage();
        });
      }
      if (sniperGuidesBtn) {
        sniperGuidesBtn.addEventListener('click', function () {
          sniperGuidesOn = !sniperGuidesOn;
          if (sniperStage) sniperStage.classList.toggle('cp-guides-on', sniperGuidesOn);
          sniperGuidesBtn.classList.toggle('cp-active', sniperGuidesOn);
          sniperGuidesBtn.setAttribute('aria-pressed', sniperGuidesOn ? 'true' : 'false');
        });
      }
      if (sniperZoomBtn) {
        sniperZoomBtn.addEventListener('click', function () {
          sniperZoomIdx = (sniperZoomIdx + 1) % SNIPER_ZOOM_MODES.length;
          applySniperZoom();
        });
      }
      if (sniperFlagBtn) {
        sniperFlagBtn.addEventListener('click', function () {
          var url = sniperPhotos[sniperIndex];
          if (!url) return;
          var nowFlagged = toggleFlaggedPhoto(currentExtractedData, url);
          updateSniperFlagIndicators();
          showSniperFeedback(nowFlagged ? 'Photo flagged for watermark cleanup.' : 'Flag removed.', false);
        });
      }
      if (sniperCopyBtn) {
        sniperCopyBtn.addEventListener('click', async function () {
          var flagsMap = getFlaggedPhotoMap(currentExtractedData);
          var flaggedList = Object.keys(flagsMap);
          var textToCopy = flaggedList.length > 0 ? flaggedList.join('\n') : (sniperPhotos[sniperIndex] || '');
          if (!textToCopy) {
            showSniperFeedback('No photo URL available to copy.', true);
            return;
          }
          try {
            if (navigator.clipboard && navigator.clipboard.writeText) {
              await navigator.clipboard.writeText(textToCopy);
              showSniperFeedback(flaggedList.length > 0 ? ('Copied ' + flaggedList.length + ' flagged URL(s).') : 'Copied photo URL.', false);
            } else {
              showSniperFeedback('Clipboard access unavailable on this page.', true);
            }
          } catch (_) {
            showSniperFeedback('Could not copy to clipboard.', true);
          }
        });
      }
    };

    refreshWidgetSniper = function (nextData, resetIdx) {
      sniperPhotos = getExtractedPhotos(nextData || currentExtractedData);
      if (resetIdx) sniperIndex = 0;
      if (detailSniperMounted) renderSniperStage();
      else updateSniperFlagIndicators();
    };

    switchWidgetMode = function (mode, shouldExpand) {
      activeMode = mode === 'sniper' ? 'sniper' : 'saver';
      if (shouldExpand) {
        container.classList.remove('cp-minimized');
        isMinimized = false;
      }
      var isSniper = activeMode === 'sniper';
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
      if (!isSniper && !isMinimized && photoStripEl && photoStripEl._pendingPhotos && photoStripEl._pendingPhotos.length) {
        var lazyPhotos = photoStripEl._pendingPhotos;
        photoStripEl._pendingPhotos = null;
        photoStripEl.innerHTML = lazyPhotos.slice(0, 5).map(function (u, idx) {
          return '<img src="' + escapeHtml(u) + '" class="cp-photo-thumb" data-photo-idx="' + idx + '" alt="thumb" loading="lazy" decoding="async" />';
        }).join('') + (lazyPhotos.length > 5 ? '<span class="cp-photo-more">' + lazyPhotos.length + ' total</span>' : '');
      }
      if (isSniper) {
        ensureDetailSniperMounted();
        refreshWidgetSniper(currentExtractedData, false);
      }
      requestAnimationFrame(function () { clampWidgetToViewport(container); });
    };

    if (photoStripEl) {
      photoStripEl.addEventListener('click', function (e) {
        var thumb = e.target && e.target.closest && e.target.closest('.cp-photo-thumb');
        if (!thumb) return;
        var idx = parseInt(thumb.getAttribute('data-photo-idx'), 10);
        if (!isNaN(idx)) sniperIndex = idx;
        sniperZoomIdx = 0;
        switchWidgetMode('sniper', true);
      });
    }
    if (tabSaver) tabSaver.addEventListener('click', function () { switchWidgetMode('saver', false); });
    if (tabSniper) tabSniper.addEventListener('click', function () { switchWidgetMode('sniper', false); });

    // Folder UI Elements
    var folderPillBtn = container.querySelector('#cp-folder-pill-btn');
    var folderPillName = container.querySelector('#cp-folder-pill-name');
    var folderPillAction = container.querySelector('#cp-folder-pill-action');
    var folderPopover = container.querySelector('#cp-folder-popover');
    var folderPopoverClose = container.querySelector('#cp-folder-popover-close');
    var folderListEl = container.querySelector('#cp-folder-list');
    var folderCreateToggle = container.querySelector('#cp-folder-create-toggle');
    var folderCreateForm = container.querySelector('#cp-folder-create-form');
    var newFolderNameInput = container.querySelector('#cp-new-folder-name');
    var newFolderDescInput = container.querySelector('#cp-new-folder-desc');
    var folderBtnCancel = container.querySelector('#cp-folder-btn-cancel');
    var folderBtnCreate = container.querySelector('#cp-folder-btn-create');

    var folderPillIcon = container.querySelector('#cp-folder-pill-icon');
    var folderCreateErr = container.querySelector('#cp-folder-create-err');

    function closeFolderPopover() {
      if (!folderPopover) return;
      folderPopover.classList.remove('cp-open');
      if (folderCreateForm) folderCreateForm.classList.remove('cp-open');
      if (folderCreateToggle) folderCreateToggle.style.display = 'flex';
      if (folderCreateErr) { folderCreateErr.style.display = 'none'; folderCreateErr.textContent = ''; }
      if (folderPillAction) folderPillAction.textContent = 'Change / + New ▾';
    }

    function updateFolderPillDisplay() {
      var def = getDefaultFolderSync();
      if (def && (def.id || (def.name != null && String(def.name) !== ''))) {
        var isBatch = Boolean(def.is_disposable_batch || def.batch_id);
        if (folderPillName) {
          folderPillName.textContent = isBatch
            ? ('Batch #' + String(def.batch_id || def.name))
            : String(def.name);
        }
        if (folderPillIcon) folderPillIcon.textContent = isBatch ? '📦' : '📁';
        if (folderPillBtn) folderPillBtn.classList.add('cp-folder-active');
      } else {
        if (folderPillName) folderPillName.textContent = 'Main Inbox (Default)';
        if (folderPillIcon) folderPillIcon.textContent = '📁';
        if (folderPillBtn) folderPillBtn.classList.remove('cp-folder-active');
      }
      if (sniperOpenBtn) sniperOpenBtn.href = buildSniperWorkspaceUrl(currentExtractedData);
    }

    function renderFolderList() {
      if (!folderListEl) return;
      var folders = getCachedFolders();
      var def = getDefaultFolderSync();
      var selectedId = def && def.id ? String(def.id) : '';
      var selectedName = def && def.name != null ? String(def.name) : '';

      var html = '';
      var isInboxSelected = !selectedId && !selectedName;
      html += '<button type="button" class="cp-folder-item ' + (isInboxSelected ? 'cp-selected' : '') + '" data-folder-id="" data-folder-name="" data-batch-id="" data-batch-uuid="" data-is-disposable="false">' +
        '<div class="cp-folder-item-main">' +
          '<div class="cp-folder-item-name">📥 Main Inbox (Default)</div>' +
          '<div class="cp-folder-item-desc">Unassigned pipeline staging</div>' +
        '</div>' +
        (isInboxSelected ? '<span class="cp-folder-item-check">✓</span>' : '') +
      '</button>';

      folders.forEach(function (f) {
        if (!f) return;
        var fId = f.id ? String(f.id) : '';
        var fName = f.name != null ? String(f.name) : '';
        var fDesc = f.description != null ? String(f.description) : '';
        var fBatchId = f.batch_id ? String(f.batch_id) : '';
        var fBatchUuid = f.batch_uuid ? String(f.batch_uuid) : '';
        var fIsBatch = Boolean(f.is_disposable_batch || fBatchId);
        var isSel = (selectedId && fId === selectedId) || (!selectedId && selectedName && fName === selectedName);
        var itemIcon = f.icon || (fIsBatch ? '📦' : '📁');
        var itemTitle = fIsBatch ? ('Batch #' + (fBatchId || fName)) : fName;
        var batchTag = fIsBatch ? ' <span style="font-size:10px;opacity:0.8;color:#7dd3fc">(Batch)</span>' : '';
        html += '<button type="button" class="cp-folder-item ' + (isSel ? 'cp-selected' : '') + '" data-folder-id="' + escapeHtml(fId) + '" data-folder-name="' + escapeHtml(fName) + '" data-folder-desc="' + escapeHtml(fDesc) + '" data-batch-id="' + escapeHtml(fBatchId) + '" data-batch-uuid="' + escapeHtml(fBatchUuid) + '" data-is-disposable="' + (fIsBatch ? 'true' : 'false') + '">' +
          '<div class="cp-folder-item-main">' +
            '<div class="cp-folder-item-name">' + escapeHtml(itemIcon) + ' ' + escapeHtml(itemTitle) + batchTag + '</div>' +
            (fDesc ? '<div class="cp-folder-item-desc">' + escapeHtml(fDesc) + '</div>' : '') +
          '</div>' +
          (isSel ? '<span class="cp-folder-item-check">✓</span>' : '') +
        '</button>';
      });

      folderListEl.innerHTML = html;

      var items = folderListEl.querySelectorAll('.cp-folder-item');
      items.forEach(function (btn) {
        btn.addEventListener('click', function (e) {
          e.stopPropagation();
          var fId = btn.getAttribute('data-folder-id') || '';
          var fName = btn.getAttribute('data-folder-name') || '';
          var fDesc = btn.getAttribute('data-folder-desc') || '';
          var fBatchId = btn.getAttribute('data-batch-id') || '';
          var fBatchUuid = btn.getAttribute('data-batch-uuid') || '';
          var fIsBatch = btn.getAttribute('data-is-disposable') === 'true';
          if (!fId && !fName) {
            setDefaultFolder(null);
          } else {
            setDefaultFolder({
              id: fId || null,
              name: fName,
              description: fDesc,
              batch_id: fBatchId || null,
              batch_uuid: fBatchUuid || null,
              is_disposable_batch: fIsBatch,
              icon: fIsBatch ? '📦' : '📁'
            });
          }
          updateFolderPillDisplay();
          renderFolderList();
          closeFolderPopover();
          if (currentExtractedData) {
            applySavedStateToWidget(container, currentExtractedData, true);
            if (!getSavedState(currentExtractedData) && currentExtractedData.source_listing_id) {
              checkExistingInPipeline(currentExtractedData, listingGeneration);
            }
          }
        });
      });
    }

    renderFolderList();

    if (folderPillBtn) {
      folderPillBtn.addEventListener('click', function (e) {
        e.stopPropagation();
        var isOpen = folderPopover && folderPopover.classList.contains('cp-open');
        if (isOpen) {
          closeFolderPopover();
        } else if (folderPopover) {
          renderFolderList();
          folderPopover.classList.add('cp-open');
          if (folderPillAction) folderPillAction.textContent = 'Close ▴';
        }
      });
    }

    if (folderPopoverClose) {
      folderPopoverClose.addEventListener('click', function (e) {
        e.stopPropagation();
        closeFolderPopover();
      });
    }

    if (folderCreateToggle) {
      folderCreateToggle.addEventListener('click', function (e) {
        e.stopPropagation();
        folderCreateToggle.style.display = 'none';
        if (folderCreateErr) { folderCreateErr.style.display = 'none'; folderCreateErr.textContent = ''; }
        if (folderCreateForm) {
          folderCreateForm.classList.add('cp-open');
          if (newFolderNameInput) newFolderNameInput.focus();
        }
      });
    }

    if (folderBtnCancel) {
      folderBtnCancel.addEventListener('click', function (e) {
        e.stopPropagation();
        if (folderCreateForm) folderCreateForm.classList.remove('cp-open');
        if (folderCreateErr) { folderCreateErr.style.display = 'none'; folderCreateErr.textContent = ''; }
        if (folderCreateToggle) folderCreateToggle.style.display = 'flex';
      });
    }

    [newFolderNameInput, newFolderDescInput].forEach(function (inp) {
      if (!inp) return;
      inp.addEventListener('keydown', function (e) {
        e.stopPropagation();
        if (e.key === 'Enter') {
          e.preventDefault();
          if (folderBtnCreate) folderBtnCreate.click();
        } else if (e.key === 'Escape') {
          e.preventDefault();
          closeFolderPopover();
        }
      });
    });

    if (folderBtnCreate) {
      folderBtnCreate.addEventListener('click', async function (e) {
        e.stopPropagation();
        if (folderCreateErr) { folderCreateErr.style.display = 'none'; folderCreateErr.textContent = ''; }
        var rawName = newFolderNameInput ? String(newFolderNameInput.value) : '';
        var rawDesc = newFolderDescInput ? String(newFolderDescInput.value) : '';
        if (!rawName.length) {
          rawName = '1';
        }
        folderBtnCreate.disabled = true;
        folderBtnCreate.textContent = 'Creating…';
        try {
          var created = await apiCreateFolder(rawName, rawDesc);
          var folderObj = {
            id: created && created.id ? created.id : null,
            name: created && created.name != null ? String(created.name) : rawName,
            description: rawDesc,
            batch_id: created && created.batch_id ? created.batch_id : null,
            batch_uuid: created && created.batch_uuid ? created.batch_uuid : null,
            is_disposable_batch: Boolean(created && (created.is_disposable_batch || created.batch_id)),
            icon: (created && created.icon) || '📁'
          };
          var existingList = getCachedFolders().filter(function (f) {
            return f && f.id !== folderObj.id && String(f.name) !== String(folderObj.name);
          });
          existingList.unshift(folderObj);
          setCachedFolders(existingList);
          setDefaultFolder(folderObj);
          updateFolderPillDisplay();
          renderFolderList();
          if (newFolderNameInput) newFolderNameInput.value = '';
          if (newFolderDescInput) newFolderDescInput.value = '';
          closeFolderPopover();
          if (currentExtractedData) {
            applySavedStateToWidget(container, currentExtractedData, true);
            if (!getSavedState(currentExtractedData) && currentExtractedData.source_listing_id) {
              checkExistingInPipeline(currentExtractedData, listingGeneration);
            }
          }
        } catch (err) {
          if (err && err.noFallback) {
            if (folderCreateErr) {
              folderCreateErr.textContent = err.message || 'Cannot use that folder/batch ID.';
              folderCreateErr.style.display = 'block';
            }
          } else {
            var fallbackObj = { id: null, name: rawName, description: rawDesc, batch_id: null, batch_uuid: null, is_disposable_batch: false, icon: '📁' };
            var list = getCachedFolders();
            list.unshift(fallbackObj);
            setCachedFolders(list);
            setDefaultFolder(fallbackObj);
            updateFolderPillDisplay();
            renderFolderList();
            closeFolderPopover();
            if (currentExtractedData) applySavedStateToWidget(container, currentExtractedData, true);
          }
        } finally {
          folderBtnCreate.disabled = false;
          folderBtnCreate.textContent = 'Create & Set Default';
        }
      });
    }

    minimizeBtn.addEventListener('click', function (e) {
      e.stopPropagation();
      closeFolderPopover();
      container.classList.add('cp-minimized');
      isMinimized = true;
      requestAnimationFrame(function () { clampWidgetToViewport(container); });
    });

    closeBtn.addEventListener('click', function (e) {
      e.stopPropagation();
      removeWidget();
    });

    if (miniExpandBtn) {
      miniExpandBtn.addEventListener('click', function () {
        switchWidgetMode('saver', true);
      });
    }

    if (miniSniperBtn) {
      miniSniperBtn.addEventListener('click', function (e) {
        e.stopPropagation();
        switchWidgetMode('sniper', true);
      });
    }

    toggleTrayBtn.addEventListener('click', function () {
      isExpanded = !isExpanded;
      if (isExpanded) {
        inspectorTray.classList.add('cp-open');
        chevron.textContent = '▴';
      } else {
        inspectorTray.classList.remove('cp-open');
        chevron.textContent = '▾';
      }
    });

    saveBtn.addEventListener('click', handleSave);
    if (miniSaveBtn) {
      miniSaveBtn.addEventListener('click', function (event) {
        event.stopPropagation();
        var existingState = currentExtractedData ? getSavedState(currentExtractedData) : null;
        var currentDef = getDefaultFolderSync();
        var currentFolderId = currentDef && currentDef.id ? String(currentDef.id) : '';
        var currentFolderName = currentDef && currentDef.name != null ? String(currentDef.name) : '';
        var currentIsBatch = Boolean(currentDef && (currentDef.is_disposable_batch || currentDef.batch_id));
        var stateIsBatch = Boolean(existingState && (existingState.isDisposableBatch || existingState.batchId));
        var folderChanged = Boolean(
          existingState &&
          !currentIsBatch &&
          !stateIsBatch &&
          (currentFolderId || currentFolderName) &&
          (currentFolderId !== (existingState.folderId || '') || currentFolderName !== (existingState.folderName || ''))
        );
        if (existingState && !folderChanged) {
          switchWidgetMode('saver', true);
          return;
        }
        handleSave();
      });
    }

    copyLinkBtn.addEventListener('click', function () {
      if (navigator.clipboard) {
        navigator.clipboard.writeText(location.href);
        copyLinkBtn.textContent = 'Copied! ✓';
        setTimeout(function () { copyLinkBtn.textContent = 'Copy Link'; }, 2500);
      }
    });

    switchWidgetMode(activeMode, opts.expanded === true);
    updateSniperFlagIndicators();
    updateWidgetPosition();

    // Sync Default Folder & Revalidate Folders in background
    (async function fetchFolders() {
      try {
        if (EXTENSION_API && EXTENSION_API.runtime && EXTENSION_API.runtime.sendMessage) {
          EXTENSION_API.runtime.sendMessage({ type: 'GET_DEFAULT_FOLDER' }, function (resp) {
            if (!EXTENSION_API.runtime.lastError && resp && resp.ok) {
              if (resp.defaultFolder && !activeDefaultFolder) {
                activeDefaultFolder = resp.defaultFolder;
                try { localStorage.setItem('cp_default_folder', JSON.stringify(activeDefaultFolder)); } catch (_) {}
                updateFolderPillDisplay();
                renderFolderList();
              }
              if (Array.isArray(resp.folders) && resp.folders.length > 0 && cachedFolders.length === 0) {
                setCachedFolders(resp.folders);
                renderFolderList();
              }
            }
          });
        }
        var foldersList = await apiListFolders();
        if (Array.isArray(foldersList) && foldersList.length > 0) {
          setCachedFolders(foldersList);
          var def = getDefaultFolderSync();
          if (def && (def.id || def.name != null)) {
            var matched = foldersList.find(function (f) {
              return f && ((def.id && String(f.id) === String(def.id)) || (def.name != null && String(f.name) === String(def.name)));
            });
            if (matched && matched.id) {
              setDefaultFolder({
                id: matched.id,
                name: matched.name,
                description: matched.description || def.description,
                batch_id: matched.batch_id || null,
                batch_uuid: matched.batch_uuid || null,
                is_disposable_batch: Boolean(matched.is_disposable_batch || matched.batch_id),
                icon: matched.icon || (matched.is_disposable_batch ? '📦' : '📁')
              });
            }
          }
          updateFolderPillDisplay();
          renderFolderList();
        }
      } catch (e) {}
    })();

    // Restore saved/duplicate state immediately, or quietly check pipeline
    if (extracted) {
      applySavedStateToWidget(container, extracted);
      if (!getSavedState(extracted) && extracted.source_listing_id) {
        checkExistingInPipeline(extracted, listingGeneration);
      }
    }
  }

  async function checkExistingInPipeline(extracted, expectedGen) {
    if (!extracted || !extracted.source_listing_id) return;
    try {
      var defFolder = getDefaultFolderSync();
      var reqBatchId = defFolder && defFolder.batch_id ? String(defFolder.batch_id) : '';
      var reqFolderId = defFolder && defFolder.id ? String(defFolder.id) : '';
      var reqFolderName = defFolder && defFolder.name != null ? String(defFolder.name) : '';

      var res = null;
      if (EXTENSION_API && EXTENSION_API.runtime && EXTENSION_API.runtime.sendMessage) {
        res = await new Promise(function (resolve) {
          var t = setTimeout(function () { resolve(null); }, 4500);
          try {
            EXTENSION_API.runtime.sendMessage({
              type: 'CHECK_LISTING',
              source: extracted.source || 'zillow',
              source_listing_id: extracted.source_listing_id,
              address: extracted.address || undefined,
              city: extracted.city || undefined,
              state: extracted.state || undefined,
              batch_id: reqBatchId || undefined,
              folder_id: reqFolderId || undefined,
              folder_name: reqFolderName || undefined
            }, function (resp) {
              clearTimeout(t);
              resolve(EXTENSION_API.runtime.lastError ? null : resp);
            });
          } catch (_) {
            clearTimeout(t);
            resolve(null);
          }
        });
      }
      if (!res) {
        var checkUrl = EDGE_URL
          + '?secret=' + encodeURIComponent(SECRET)
          + '&action=check_listing'
          + '&source=' + encodeURIComponent(extracted.source || 'zillow')
          + '&source_listing_id=' + encodeURIComponent(extracted.source_listing_id)
          + (extracted.address ? '&address=' + encodeURIComponent(extracted.address) : '')
          + (extracted.city ? '&city=' + encodeURIComponent(extracted.city) : '')
          + (extracted.state ? '&state=' + encodeURIComponent(extracted.state) : '')
          + (reqBatchId ? '&batch_id=' + encodeURIComponent(reqBatchId) : '')
          + (reqFolderId ? '&folder_id=' + encodeURIComponent(reqFolderId) : '')
          + (reqFolderName ? '&folder_name=' + encodeURIComponent(reqFolderName) : '');
        var fRes = await fetch(checkUrl, {
          method: 'GET',
          headers: { 'x-import-secret': SECRET },
          signal: AbortSignal.timeout ? AbortSignal.timeout(4500) : undefined
        });
        if (fRes.ok) res = await fRes.json().catch(function () { return null; });
      }
      if (!res || !res.ok || (!res.exists && !res.active_on_site)) return;
      if (expectedGen !== listingGeneration || isSaving || getSavedState(extracted)) return;
      var folderName = res.folder && res.folder.name ? String(res.folder.name) : '';
      var folderId = res.folder && res.folder.folder_id ? String(res.folder.folder_id) : '';
      var resBatchId = res.batch_id || (res.folder && res.folder.batch_id) || '';
      var isBatchFolder = Boolean(resBatchId || (res.folder && res.folder.is_disposable_batch));
      var serial = res.folder && res.folder.serial ? ' (#' + res.folder.serial + ')' : '';
      var statusLabel;
      if (!res.exists && res.active_on_site) {
        statusLabel = 'Already Live on Site (Active)';
      } else if (res.active_on_site) {
        statusLabel = isBatchFolder
          ? ('In Batch #' + (resBatchId || folderName) + serial + ' • Live on Site')
          : folderName
            ? ('In Folder: ' + folderName + serial + ' • Live on Site')
            : 'Already Live on Site (Active)';
      } else if (res.status === 'archived') {
        statusLabel = 'Already in Pipeline (Archived)';
      } else if (isBatchFolder) {
        statusLabel = 'In Batch #' + (resBatchId || folderName) + serial;
      } else if (folderName) {
        statusLabel = 'In Folder: ' + folderName + serial;
      } else {
        statusLabel = 'Already in Choice Pipeline';
      }
      setSavedState(extracted, {
        status: 'duplicate',
        text: statusLabel,
        pipelineId: res.property_id || res.id || '',
        folderId: folderId,
        folderName: folderName,
        batchId: resBatchId ? String(resBatchId) : '',
        isDisposableBatch: isBatchFolder,
        duplicateStatus: res.status || (res.active_on_site ? 'active' : 'scraped')
      });
      if (activeWidget) applySavedStateToWidget(activeWidget, extracted);
    } catch (_) {}
  }

  // ── Save Execution Flow ─────────────────────────────────────
  async function handleSave() {
    if (isSaving) return;
    if (errorResetTimer) {
      clearTimeout(errorResetTimer);
      errorResetTimer = null;
    }
    var saveBtn = document.querySelector('#cp-btn-save');
    var successBox = document.querySelector('#cp-success-box');
    var successText = document.querySelector('#cp-success-text');

    if (!saveBtn) return;
    isSaving = true;
    var miniSaveBtn = activeWidget && activeWidget.querySelector('#cp-mini-save-btn');
    if (miniSaveBtn) {
      miniSaveBtn.disabled = true;
      miniSaveBtn.classList.remove('cp-mini-saved', 'cp-mini-duplicate', 'cp-mini-queued');
      miniSaveBtn.textContent = 'Saving…';
    }

    var openPopover = document.querySelector('#cp-folder-popover.cp-open');
    if (openPopover) {
      openPopover.classList.remove('cp-open');
    }

    saveBtn.disabled = true;
    saveBtn.innerHTML = '<span class="cp-spinner"></span> <span>Saving to pipeline…</span>';
    saveBtn.style.background = '#0284c7';

    try {
      var saveUrl = location.href;
      var extracted = extractCurrentListing();
      for (var extractAttempt = 0;
        (!extracted || !extracted.source_listing_id || !extracted.address) && extractAttempt < 5;
        extractAttempt++) {
        await new Promise(function (resolve) { setTimeout(resolve, 350); });
        if (location.href !== saveUrl) {
          setError('Listing changed; open the new listing and save again');
          isSaving = false;
          return;
        }
        extracted = extractCurrentListing();
      }
      if (!extracted || !extracted.source_listing_id || !extracted.address) {
        setError('Listing details are still loading; try again');
        isSaving = false;
        return;
      }

      // The page may hydrate facts after the widget appears. Accept fresher
      // data for the same listing, but never submit data after SPA navigation.
      if (currentExtractedData && extractionSignature(currentExtractedData) !== extractionSignature(extracted)) {
        if (!isSameListing(currentExtractedData, extracted)) {
          currentExtractedData = extracted;
          injectWidget(extracted);
          setError('Listing changed; refreshed');
          isSaving = false;
          return;
        }
        currentExtractedData = extracted;
        renderedListingSignature = extractionSignature(extracted);
        updateWidgetSnapshot(extracted);
      }

      var photoUrls = extractPhotoUrls(extracted.original_image_urls);
      if (!photoUrls.length && Array.isArray(extracted.photo_urls)) {
        photoUrls = extracted.photo_urls;
      }
      photoUrls = dedupePhotoUrls(photoUrls);

      var defaultFolder = getDefaultFolderSync();
      var selectedFolderId = defaultFolder && defaultFolder.id ? String(defaultFolder.id) : null;
      var selectedFolderName = defaultFolder && defaultFolder.name != null && String(defaultFolder.name) !== ''
        ? String(defaultFolder.name)
        : null;
      var selectedBatchId = defaultFolder && defaultFolder.batch_id ? String(defaultFolder.batch_id) : null;

      if (selectedFolderId || selectedFolderName) {
        setDefaultFolder({
          id: selectedFolderId,
          name: selectedFolderName || '',
          description: (defaultFolder && defaultFolder.description) || '',
          batch_id: selectedBatchId,
          batch_uuid: (defaultFolder && defaultFolder.batch_uuid) || null,
          is_disposable_batch: Boolean(defaultFolder && (defaultFolder.is_disposable_batch || selectedBatchId)),
          icon: (defaultFolder && defaultFolder.icon) || (selectedBatchId ? '📦' : '📁')
        });
      }

      var rentVal = extracted.monthly_rent != null ? extracted.monthly_rent : extracted.rent;
      var bathsVal = extracted.bathrooms != null ? extracted.bathrooms : extracted.baths;
      var totalBathsVal = extracted.total_bathrooms != null ? extracted.total_bathrooms : bathsVal;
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

      var payload = {
        source: extracted.source || 'zillow',
        source_listing_id: extracted.source_listing_id,
        source_url: extracted.source_url || extracted.url || location.href,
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
        lot_size_sqft: extracted.lot_size_sqft != null ? extracted.lot_size_sqft : extracted.lot_sqft,
        year_built: extracted.year_built,
        floors: extracted.floors,
        garage_spaces: extracted.garage_spaces,
        total_units: extracted.total_units,
        property_type: extracted.property_type || 'APARTMENT',
        property_subtype: extracted.property_subtype || null,
        description: extracted.description,
        original_description: extracted.original_description || extracted.description,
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
        last_months_rent: extracted.last_months_rent,
        move_in_special: extracted.move_in_special,
        parking_fee: extracted.parking_fee,
        hoa_fee: extracted.hoa_fee,
        hoa_fee_frequency: extracted.hoa_fee_frequency || null,
        tax_annual_amount: extracted.tax_annual_amount != null ? extracted.tax_annual_amount : null,
        amenities: typeof extracted.amenities === 'string' ? extracted.amenities : JSON.stringify(extracted.amenities || []),
        appliances: typeof extracted.appliances === 'string' ? extracted.appliances : JSON.stringify(extracted.appliances || []),
        flooring: typeof extracted.flooring === 'string' ? extracted.flooring : (extracted.flooring ? JSON.stringify(extracted.flooring) : null),
        utilities_included: typeof extracted.utilities_included === 'string' ? extracted.utilities_included : JSON.stringify(extracted.utilities_included || []),
        parking: extracted.parking,
        ev_charging: extracted.ev_charging || null,
        heating_type: extracted.heating_type,
        cooling_type: extracted.cooling_type,
        laundry_type: extracted.laundry_type,
        has_basement: extracted.has_basement,
        has_central_air: extracted.has_central_air,
        neighborhood: extracted.neighborhood,
        county: extracted.county,
        location_context: extracted.location_context,
        virtual_tour_url: extracted.virtual_tour_url,
        agent_name: extracted.agent_name,
        broker_name: extracted.broker_name,
        listed_at: extracted.listed_at,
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
        source_raw_payload: extracted.source_raw_payload || null,
        field_provenance: {
          source: extracted.source || 'zillow',
          extractor_version: 'v' + VERSION,
          captured_at: new Date().toISOString(),
          save_nonce: generateSaveNonce(),
          normalized_defaults: ['application_fee']
        },
        _import: 'browser-extension-v' + VERSION,
      };

      if (JSON.stringify(payload).length > MAX_PAYLOAD_BYTES && payload.source_raw_payload) {
        payload.source_raw_payload = null;
      }
      if (JSON.stringify(payload).length > MAX_PAYLOAD_BYTES) {
        isSaving = false;
        setError('Listing payload is too large');
        return;
      }

      // ── Step 1: Register durable BG rescue job, then save ─────────
      var detailJobId = 'detail|' + (payload.source || 'zillow') + '|' + (payload.source_listing_id || payload.field_provenance.save_nonce);
      sendRuntimeMessageAsync({
        type: 'ENQUEUE_BG_IMPORT_JOBS',
        jobs: [{
          jobId: detailJobId,
          mode: 'detail',
          zpid: payload.source === 'zillow' ? String(payload.source_listing_id || '') : '',
          source_listing_id: payload.source_listing_id,
          detailUrl: payload.source_url,
          autoUnheart: false,
          payload: payload
        }]
      }, 900).catch(function () {});

      var resp = await submitPayload(payload);

      if (resp && (resp.ok || resp.duplicate || resp.queued || resp.prohibited)) {
        sendRuntimeMessageAsync({
          type: 'MARK_BG_IMPORT_JOBS',
          jobIds: [detailJobId],
          status: 'completed'
        }, 800).catch(function () {});
      }

      if (resp && resp.queued) {
        setSavedState(extracted, {
          status: 'queued',
          text: 'Queued for pipeline sync',
          folderId: selectedFolderId || '',
          folderName: selectedFolderName || '',
          batchId: selectedBatchId || '',
          isDisposableBatch: Boolean(selectedBatchId)
        });
        applySavedStateToWidget(activeWidget, extracted);
        isSaving = false;
      } else if (resp && resp.ok) {
        try {
          if (EXTENSION_API && EXTENSION_API.runtime && EXTENSION_API.runtime.sendMessage) {
            EXTENSION_API.runtime.sendMessage({ type: 'SAVED' });
          }
        } catch (_) {}

        var savedFolderName = selectedFolderName || '';
        var savedFolderId = selectedFolderId || '';
        var savedBatchId = resp.batch_id || (resp.folder && resp.folder.batch_id) || selectedBatchId || '';
        var savedIsBatch = Boolean(savedBatchId || (resp.folder && resp.folder.is_disposable_batch));
        var savedLabel = 'Saved to Choice Pipeline!';
        if (resp.folder && resp.folder.name != null) {
          savedFolderName = String(resp.folder.name);
          if (resp.folder.folder_id) {
            savedFolderId = String(resp.folder.folder_id);
            setDefaultFolder({
              id: resp.folder.folder_id,
              name: savedFolderName,
              description: (defaultFolder && defaultFolder.description) || '',
              batch_id: savedBatchId || null,
              batch_uuid: resp.batch_uuid || (defaultFolder && defaultFolder.batch_uuid) || null,
              is_disposable_batch: savedIsBatch,
              icon: savedIsBatch ? '📦' : '📁'
            });
          }
          var displayFolder = savedIsBatch ? ('Batch #' + (savedBatchId || savedFolderName)) : savedFolderName;
          savedLabel = 'Saved to ' + displayFolder + (resp.folder.serial ? ' (#' + resp.folder.serial + ')' : '');
        } else if (savedBatchId) {
          savedLabel = 'Saved to Batch #' + savedBatchId;
        }
        if (resp.photos_queued) {
          savedLabel += ' • Photos processing';
        }

        setSavedState(extracted, {
          status: 'saved',
          text: savedLabel,
          pipelineId: resp.id || resp.property_id || '',
          folderId: savedFolderId,
          folderName: savedFolderName,
          batchId: savedBatchId ? String(savedBatchId) : '',
          isDisposableBatch: savedIsBatch
        });
        applySavedStateToWidget(activeWidget, extracted);
        isSaving = false;
      } else if (resp && resp.duplicate) {
        isSaving = false;
        var dupFolderName = '';
        var dupFolderId = '';
        var dupBatchId = resp.batch_id || (resp.folder && resp.folder.batch_id) || '';
        var dupIsBatch = Boolean(dupBatchId || (resp.folder && resp.folder.is_disposable_batch));
        var dupLabel = resp.message || 'Already in Pipeline';

        if (resp.folder && (resp.folder.folder || resp.folder.name)) {
          dupFolderName = String(resp.folder.folder || resp.folder.name);
          dupFolderId = resp.folder.folder_id ? String(resp.folder.folder_id) : '';
          if (resp.folder_updated && dupFolderId) {
            setDefaultFolder({
              id: dupFolderId,
              name: dupFolderName,
              description: (defaultFolder && defaultFolder.description) || '',
              batch_id: dupBatchId || null,
              batch_uuid: resp.batch_uuid || null,
              is_disposable_batch: dupIsBatch,
              icon: dupIsBatch ? '📦' : '📁'
            });
          }
          var dupDisplay = dupIsBatch ? ('Batch #' + (dupBatchId || dupFolderName)) : dupFolderName;
          if (resp.folder_updated) {
            dupLabel = 'Moved to ' + dupDisplay + (resp.folder.serial ? ' (#' + resp.folder.serial + ')' : '');
          } else {
            dupLabel = (resp.message || 'Already in Pipeline') + ' • ' + dupDisplay;
          }
        }

        setSavedState(extracted, {
          status: 'duplicate',
          text: dupLabel,
          pipelineId: resp.id || resp.property_id || '',
          folderId: dupFolderId,
          folderName: dupFolderName,
          batchId: dupBatchId ? String(dupBatchId) : '',
          isDisposableBatch: dupIsBatch,
          duplicateStatus: resp.status || 'scraped'
        });
        applySavedStateToWidget(activeWidget, extracted);
      } else {
        isSaving = false;
        setError(resp && resp.error ? resp.error.slice(0, 45) : 'Save failed');
      }
    } catch (e) {
      console.error('[CP] handleSave error:', e);
      isSaving = false;
      setError('Network connection error');
    }
  }

  async function submitPayload(payload) {
    var canMessageBackground = EXTENSION_API && EXTENSION_API.runtime && EXTENSION_API.runtime.sendMessage;
    var bridgeError = null;

    if (canMessageBackground) {
      for (var attempt = 0; attempt < 2; attempt++) {
        try {
          var response = await new Promise(function (resolve, reject) {
            var responseTimer = setTimeout(function () {
              resolve({ ok: false, error: 'Background save timed out', bridgeFailure: true });
            }, 18000);
            try {
              EXTENSION_API.runtime.sendMessage({
                type: 'UPLOAD_PAYLOAD',
                payload: payload,
                settings: { offlineQueue: true }
              }, function (backgroundResponse) {
                clearTimeout(responseTimer);
                var runtimeError = EXTENSION_API.runtime.lastError;
                resolve(runtimeError
                  ? { ok: false, error: runtimeError.message, bridgeFailure: true }
                  : backgroundResponse);
              });
            } catch (error) {
              clearTimeout(responseTimer);
              reject(error);
            }
          });
          if (response && (response.ok || response.duplicate || response.queued || response.prohibited)) return response;
          if (!response || response.bridgeFailure) {
            bridgeError = response && response.error
              ? response.error
              : 'Background save returned no response';
            break;
          }
          if (response && response.error && !response.bridgeFailure
            && !/network|fetch|connection|receiving end|message port/i.test(response.error)) {
            return response;
          }
          bridgeError = response.error || 'Background save failed';
          if (attempt < 1) await new Promise(function (resolve) { setTimeout(resolve, 700); });
        } catch (err) {
          bridgeError = err && err.message ? err.message : 'Background save failed';
          break;
        }
      }
    }

    try {
      var bodyStr = JSON.stringify(payload);
      var saveRes = await fetch(EDGE_URL + '?secret=' + encodeURIComponent(SECRET), {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'x-import-secret': SECRET },
        body: bodyStr,
        keepalive: bodyStr.length < 61440
      });
      var body = await saveRes.json().catch(function () { return null; });
      if (!saveRes.ok) {
        return {
          ok: false,
          error: body && body.error ? body.error : 'Server rejected import (HTTP ' + saveRes.status + ')'
        };
      }
      if (!body || typeof body !== 'object') {
        return { ok: false, error: 'Import service returned an invalid response' };
      }
      return body;
    } catch (err) {
      var directError = err && err.message ? err.message : 'Network connection error';
      return {
        ok: false,
        error: bridgeError ? bridgeError + '; direct retry failed: ' + directError : directError
      };
    }
  }

  function setError(msg) {
    var saveBtn = document.querySelector('#cp-btn-save');
    if (!saveBtn) return;
    if (errorResetTimer) {
      clearTimeout(errorResetTimer);
      errorResetTimer = null;
    }
    var miniSaveBtn = document.querySelector('#cp-mini-save-btn');
    if (activeWidget && activeWidget.classList.contains('cp-minimized') && typeof switchWidgetMode === 'function') {
      switchWidgetMode('saver', true);
    }
    saveBtn.innerHTML = '<span>Failed: ' + escapeHtml(msg) + '</span>';
    saveBtn.style.background = '#dc2626';
    saveBtn.disabled = false;
    if (miniSaveBtn) {
      miniSaveBtn.disabled = false;
      miniSaveBtn.classList.remove('cp-mini-saved', 'cp-mini-duplicate', 'cp-mini-queued');
      miniSaveBtn.textContent = 'Retry';
      miniSaveBtn.title = msg;
    }
    errorResetTimer = setTimeout(function () {
      errorResetTimer = null;
      var btn = document.querySelector('#cp-btn-save');
      var miniBtn = document.querySelector('#cp-mini-save-btn');
      if (getSavedState(currentExtractedData)) {
        if (activeWidget) applySavedStateToWidget(activeWidget, currentExtractedData);
        return;
      }
      if (btn) {
        btn.innerHTML = buildSaveBtnDefaultHtml();
        btn.style.background = '';
      }
      if (miniBtn && miniBtn.textContent === 'Retry') {
        miniBtn.textContent = 'Save';
        miniBtn.title = '';
      }
    }, 4000);
  }

  function sendRuntimeMessageAsync(msg, timeoutMs) {
    return new Promise(function (resolve) {
      if (!EXTENSION_API || !EXTENSION_API.runtime || !EXTENSION_API.runtime.sendMessage) {
        resolve(null);
        return;
      }
      var done = false;
      var timer = setTimeout(function () {
        if (!done) { done = true; resolve(null); }
      }, timeoutMs || 8000);
      try {
        EXTENSION_API.runtime.sendMessage(msg, function (resp) {
          if (done) return;
          done = true;
          clearTimeout(timer);
          resolve(EXTENSION_API.runtime.lastError ? null : resp);
        });
      } catch (_) {
        if (!done) { done = true; clearTimeout(timer); resolve(null); }
      }
    });
  }

  function startSearchCardEngine() {
    if (!window.CP_CardEngine || !isSearchPage(location.href) || isDetailPage(location.href)) return;
    injectStyles();
    removeWidget();
    window.CP_CardEngine.start({
      EDGE_URL: EDGE_URL,
      SECRET: SECRET,
      VERSION: VERSION,
      IS_MOBILE: IS_MOBILE,
      getDefaultFolder: getDefaultFolderSync,
      setDefaultFolder: setDefaultFolder,
      getCachedFolders: getCachedFolders,
      setCachedFolders: setCachedFolders,
      apiListFolders: apiListFolders,
      apiCreateFolder: apiCreateFolder,
      submitPayload: submitPayload,
      sendRuntimeMessage: sendRuntimeMessageAsync,
      getExtensionUrl: function (p) {
        try {
          return (EXTENSION_API && EXTENSION_API.runtime && EXTENSION_API.runtime.getURL)
            ? EXTENSION_API.runtime.getURL(p)
            : '';
        } catch (_) {
          return '';
        }
      },
      escapeHtml: escapeHtml
    });
  }

  function syncPageMode() {
    if (isDetailPage(location.href)) {
      if (window.CP_CardEngine) window.CP_CardEngine.stop();
      injectWidget();
    } else if (isSearchPage(location.href)) {
      removeWidget();
      startSearchCardEngine();
    } else {
      if (window.CP_CardEngine) window.CP_CardEngine.stop();
      removeWidget();
    }
  }

  function setupRuntimeListeners() {
    try {
      if (EXTENSION_API && EXTENSION_API.runtime && EXTENSION_API.runtime.onMessage) {
        EXTENSION_API.runtime.onMessage.addListener(function (msg, _sender, sendResponse) {
          if (!msg || !msg.type) return;
          if (msg.type === 'EXTRACT_PAGE_LISTING') {
            var extracted = extractCurrentListing();
            sendResponse({ ok: Boolean(extracted && extracted.address), extracted: extracted || null });
            return true;
          }
          if (msg.type === 'OPEN_WIDGET_TOOL') {
            var reqTool = msg.tool === 'sniper' ? 'sniper' : 'saver';
            if (isDetailPage(location.href)) {
              if (!activeWidget) {
                injectWidget(undefined, { initialMode: reqTool, expanded: true });
              } else if (typeof switchWidgetMode === 'function') {
                switchWidgetMode(reqTool, true);
              }
              sendResponse({ ok: Boolean(activeWidget), mode: reqTool, surface: 'detail' });
              return true;
            }
            if (window.CP_CardEngine && typeof window.CP_CardEngine.openTool === 'function' && isSearchPage(location.href)) {
              var opened = window.CP_CardEngine.openTool(reqTool);
              sendResponse({ ok: Boolean(opened), mode: reqTool, surface: 'search' });
              return true;
            }
            sendResponse({ ok: false, unsupported: true });
            return true;
          }
          if (msg.type === 'CP_SETTINGS_UPDATED') {
            if (msg.settings && 'mobileLiteMode' in msg.settings) {
              mobileLiteMode = Boolean(msg.settings.mobileLiteMode);
              applyDetailLiteMode();
            }
            if (window.CP_CardEngine) {
              window.CP_CardEngine.syncSettings(msg.settings);
            }
          }
        });
      }
    } catch (_) {}
  }

  // ── Navigation, Hotkeys & Lifecycle Watcher ─────────────────
  function setupKeyboardShortcuts() {
    window.addEventListener('keydown', function (e) {
      if ((e.metaKey || e.ctrlKey) && e.shiftKey && (e.key === 's' || e.key === 'S')) {
        e.preventDefault();
        if (activeWidget && !isSaving) {
          if (typeof switchWidgetMode === 'function') {
            switchWidgetMode('saver', true);
          }
          handleSave();
        }
        return;
      }
      if (e.key === 'Escape' && activeWidget && !isMinimized) {
        var openPopover = activeWidget.querySelector('#cp-folder-popover.cp-open');
        if (openPopover) {
          openPopover.classList.remove('cp-open');
          return;
        }
        activeWidget.classList.add('cp-minimized');
        isMinimized = true;
      }
    });
  }

  function hookHistoryMethods() {
    var rawPushState = history.pushState;
    var rawReplaceState = history.replaceState;

    history.pushState = function () {
      var result = rawPushState.apply(this, arguments);
      onPageChange();
      return result;
    };

    history.replaceState = function () {
      var result = rawReplaceState.apply(this, arguments);
      onPageChange();
      return result;
    };
  }

  function onPageChange() {
    if (location.href !== lastUrl) {
      var prevPath = canonicalListingPath(lastUrl);
      var nextPath = canonicalListingPath(location.href);
      lastUrl = location.href;
      if (activeWidget && isDetailPage(location.href)) {
        if (prevPath === nextPath) {
          scheduleListingRefresh(120);
          scheduleWidgetPositionUpdate();
          return;
        }
        var nextCandidate = extractCurrentListing();
        if (nextCandidate && isSameListing(currentExtractedData, nextCandidate)) {
          scheduleListingRefresh(120);
          scheduleWidgetPositionUpdate();
          return;
        }
      }
      listingGeneration += 1;
      currentExtractedData = null;
      removeWidget();
      if (isSearchPage(location.href) && !isDetailPage(location.href)) {
        startSearchCardEngine();
      } else if (window.CP_CardEngine) {
        window.CP_CardEngine.stop();
      }
      scheduleHydrationRefreshes();
    } else {
      scheduleListingRefresh();
      scheduleWidgetPositionUpdate();
    }
  }

  function checkUrlChange() {
    if (location.href !== lastUrl) onPageChange();
  }

  function setupWatchers() {
    hookHistoryMethods();
    window.addEventListener('popstate', onPageChange);
    window.addEventListener('pageshow', checkUrlChange);
    document.addEventListener('visibilitychange', function () {
      if (!document.hidden) checkUrlChange();
    });
    setInterval(checkUrlChange, (IS_MOBILE || mobileLiteMode) ? 1800 : 850);

    var SKIP_MUT_TAGS = { IMG: 1, PICTURE: 1, SOURCE: 1, SVG: 1, PATH: 1, SCRIPT: 1, STYLE: 1, LINK: 1, NOSCRIPT: 1 };
    function isNonExtensionDomChange(nodeList) {
      if (!nodeList || !nodeList.length) return false;
      for (var j = 0; j < nodeList.length; j++) {
        var node = nodeList[j];
        if (!node || node.nodeType !== 1) continue;
        if (SKIP_MUT_TAGS[node.tagName]) continue;
        var nid = node.id;
        if (nid === 'cp-widget-container' || nid === 'cp-search-hud') continue;
        if (node.classList && node.classList.contains('cp-card-pill-wrap')) continue;
        if (node.closest && (node.closest('#cp-widget-container') || node.closest('#cp-search-hud') || node.closest('.cp-card-pill-wrap'))) continue;
        if (node.querySelector && node.querySelector('#cp-widget-container')) continue;
        return true;
      }
      return false;
    }

    var observer = new MutationObserver(function (records) {
      if (document.hidden || !isDetailPage(location.href)) return;
      var pageChanged = false;
      for (var i = 0; i < records.length; i++) {
        var record = records[i];
        var tgt = record.target;
        if (tgt && tgt.nodeType === 1 && tgt.closest && (
          tgt.closest('#cp-widget-container') ||
          tgt.closest('#cp-search-hud') ||
          tgt.closest('.cp-card-pill-wrap')
        )) {
          continue;
        }
        if (isNonExtensionDomChange(record.addedNodes) || isNonExtensionDomChange(record.removedNodes)) {
          pageChanged = true;
          break;
        }
      }
      if (!pageChanged) return;
      scheduleListingRefresh();
    });

    if (document.body) {
      observer.observe(document.body, { childList: true, subtree: true });
    }
  }

  // ── Startup ─────────────────────────────────────────────────
  setupRuntimeListeners();
  syncPageMode();
  sendRuntimeMessageAsync({ type: 'GET_CARD_SETTINGS' }, 1500).then(function (resp) {
    if (resp && resp.ok && resp.settings && 'mobileLiteMode' in resp.settings) {
      mobileLiteMode = Boolean(resp.settings.mobileLiteMode);
      applyDetailLiteMode();
    }
  });
  setupWatchers();
  setupKeyboardShortcuts();
  scheduleHydrationRefreshes();
  console.log('[Choice Properties] Live extension UI v' + VERSION + ' active');
})();
