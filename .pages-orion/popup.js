// ============================================================
// Choice Properties Assistant — Chrome Popup Script
// ============================================================

(async function () {
  try {
    let tab = null;
    try {
      if (chrome.tabs && chrome.tabs.query) {
        const tabs = await chrome.tabs.query({ active: true, currentWindow: true });
        tab = tabs && tabs[0];
      }
    } catch (_) {}

    const url = (tab && tab.url) || '';
    const isSupportedListing = Boolean(url && (
      /zillow\.com\/(?:homedetails\/|.*_zpid|b\/|community\/)/i.test(url) ||
      /realtor\.com\/realestateandhomes-detail\//i.test(url) ||
      /apartments\.com\/[^/]+\/[^/]+/i.test(url) ||
      /redfin\.com\/[^/]+\/[^/]+\/[^/]+\/[^/]+\/[^/]+/i.test(url) ||
      /opendoor\.com\/(?:homes|properties|listings)\//i.test(url) ||
      /opendoor\.com\/[^/]+\/[^/]+/i.test(url) ||
      /rentprogress\.com\/(?:houses-for-rent|homes|properties|rental-homes|property-details)\//i.test(url) ||
      /invitationhomes\.com\/(?:property|homes-for-rent|houses-for-rent)\//i.test(url) ||
      /(?:cjproperties\.org|cjrealestate\.com|appfolio\.com)\/[^/]+/i.test(url)
    ));
    const isFavoritesPage = !isSupportedListing && Boolean(url &&
      /zillow\.com\/(?:myzillow\/(?:favorites|saved-?homes|lists|saved)|favorites|saved-?homes)(?:[/?#]|$)/i.test(url) &&
      !/_zpid|\/homedetails\//i.test(url));
    const isSearchGrid = isFavoritesPage || (!isSupportedListing && Boolean(url &&
      /zillow\.com\/(?:homes|for_rent|rentals|houses|apartments|myzillow\/savedhomes|search)/i.test(url) &&
      !/_zpid|\/homedetails\//i.test(url)));
    const isSupportedPage = isSupportedListing || isSearchGrid;

    const countEl     = document.getElementById('session-count');
    const pillEl      = document.getElementById('page-pill');
    const rowEl       = document.getElementById('status-row');
    const contextNote = document.getElementById('context-note');
    const openSaver   = document.getElementById('btn-open-saver');
    const openSniper  = document.getElementById('btn-open-sniper');
    const queueRow    = document.getElementById('queue-row');
    const queueCount  = document.getElementById('queue-count');
    const queueError  = document.getElementById('queue-error');
    const flushBtn    = document.getElementById('flush-btn');
    const versionPill = document.getElementById('ext-version-pill');
    const exportBtn   = document.getElementById('export-queue-btn');

    let installedVersion = '';
    if (chrome.runtime && chrome.runtime.getManifest) {
      try {
        const manifest = chrome.runtime.getManifest();
        if (manifest && manifest.version) {
          installedVersion = manifest.version;
          if (versionPill) versionPill.textContent = 'v' + manifest.version;
        }
      } catch (_) {}
    }

    function isSemverGreater(newer, current) {
      if (!newer || !current) return false;
      const nParts = String(newer).split('.').map(x => parseInt(x, 10) || 0);
      const cParts = String(current).split('.').map(x => parseInt(x, 10) || 0);
      for (let i = 0; i < Math.max(nParts.length, cParts.length); i++) {
        const n = nParts[i] || 0;
        const c = cParts[i] || 0;
        if (n > c) return true;
        if (n < c) return false;
      }
      return false;
    }

    (async function checkCloudUpdates() {
      try {
        const metaRes = await fetch('https://choice-properties-site.pages.dev/extension-meta.json?_t=' + Date.now(), { cache: 'no-store' });
        if (metaRes.ok) {
          const meta = await metaRes.json();
          if (meta && meta.version && versionPill) {
            if (isSemverGreater(meta.version, installedVersion)) {
              versionPill.title = 'New version v' + meta.version + ' available on site';
              versionPill.style.borderColor = '#f59e0b';
              versionPill.style.color = '#fbbf24';
            } else {
              versionPill.title = 'Choice Properties Extension v' + (installedVersion || meta.version) + ' • Up to date';
            }
          }
        }
      } catch (_) {}
    })();

    let count = 0;
    try {
      if (chrome.action && chrome.action.getBadgeText) {
        const badgeText = await chrome.action.getBadgeText({});
        count = parseInt(badgeText, 10) || 0;
      }
    } catch (_) {}
    if (countEl) countEl.textContent = count > 0 ? String(count) : '0';

    try {
      if (chrome.storage && chrome.storage.local) {
        const data = await chrome.storage.local.get({ cp_queue: [], cp_bg_jobs: [], cp_pending_unhearts: [] });
        const queue = Array.isArray(data.cp_queue) ? data.cp_queue : [];
        let bgJobsCount = Array.isArray(data.cp_bg_jobs) ? data.cp_bg_jobs.length : 0;
        let pendingUnheartsCount = Array.isArray(data.cp_pending_unhearts) ? data.cp_pending_unhearts.length : 0;
        try {
          const bgStatus = await chrome.runtime.sendMessage({ type: 'GET_BG_STATUS' });
          if (bgStatus && bgStatus.ok) {
            bgJobsCount = bgStatus.bgJobsCount || 0;
            pendingUnheartsCount = bgStatus.pendingUnheartsCount || 0;
          }
        } catch (_) {}
        const totalPending = queue.length + bgJobsCount + pendingUnheartsCount;
        const sublabel = document.getElementById('queue-sublabel');
        if (totalPending > 0 && queueRow) {
          queueRow.style.display = 'flex';
          if (queueCount) queueCount.textContent = String(totalPending);
          if (flushBtn) flushBtn.disabled = false;
          if (exportBtn) exportBtn.style.display = queue.length > 0 ? '' : 'none';
          if (sublabel) {
            const parts = [];
            if (bgJobsCount > 0) parts.push(`${bgJobsCount} background save${bgJobsCount === 1 ? '' : 's'}`);
            if (queue.length > 0) parts.push(`${queue.length} offline`);
            if (pendingUnheartsCount > 0) parts.push(`${pendingUnheartsCount} unheart${pendingUnheartsCount === 1 ? '' : 's'}`);
            sublabel.textContent = parts.join(' • ');
            sublabel.style.display = parts.length ? 'block' : 'none';
          }
          const lastError = queue.map(item => item && item._last_error).filter(Boolean).pop();
          if (queueError && lastError) {
            queueError.textContent = String(lastError).slice(0, 140);
            queueError.style.display = 'block';
          }
        } else if (queueRow) {
          queueRow.style.display = 'none';
        }

        flushBtn?.addEventListener('click', async () => {
          flushBtn.disabled = true;
          flushBtn.textContent = 'Syncing…';
          try {
            await chrome.runtime.sendMessage({ type: 'FLUSH_QUEUE' });
          } catch (_) {}
          setTimeout(() => window.close(), 800);
        });

        exportBtn?.addEventListener('click', async () => {
          try {
            const latest = await chrome.storage.local.get({ cp_queue: [] });
            const blob = new Blob([JSON.stringify(latest.cp_queue || [], null, 2)], { type: 'application/json' });
            const objUrl = URL.createObjectURL(blob);
            const link = document.createElement('a');
            link.href = objUrl;
            link.download = 'choice-properties-import-queue.json';
            link.click();
            setTimeout(() => URL.revokeObjectURL(objUrl), 1000);
          } catch (_) {}
        });
      }
    } catch (_) {}

    async function launchWidgetTool(tool) {
      if (isSupportedPage && tab && tab.id && chrome.tabs && chrome.tabs.sendMessage) {
        try {
          const resp = await chrome.tabs.sendMessage(tab.id, { type: 'OPEN_WIDGET_TOOL', tool });
          if (resp && resp.ok) {
            window.close();
            return;
          }
        } catch (_) {}
      }
      if (tool === 'sniper' && chrome.tabs && chrome.tabs.create) {
        chrome.tabs.create({ url: 'https://choice-properties-site.pages.dev/admin/watermark-sniper.html?scope=public' });
        window.close();
      } else if (contextNote) {
        contextNote.textContent = 'Refresh the listing page once to connect the dock.';
      }
    }

    if (isSupportedListing) {
      if (pillEl) { pillEl.textContent = 'Listing ready'; pillEl.className = 'pill'; }
      if (rowEl) rowEl.className = 'status-card on-listing';
      if (contextNote) contextNote.textContent = 'Expand Property Saver or inspect photos in Watermark Sniper.';
      if (openSaver) openSaver.style.display = 'inline-flex';
      if (openSniper) {
        openSniper.classList.remove('full-span');
        openSniper.textContent = 'Watermark Sniper';
      }
    } else if (isSearchGrid) {
      if (pillEl) { pillEl.textContent = isFavoritesPage ? 'Favorites ready' : 'Search ready'; pillEl.className = 'pill'; }
      if (rowEl) rowEl.className = 'status-card on-listing';
      if (contextNote) contextNote.textContent = 'Save cards directly or inspect card photos in Watermark Sniper.';
      if (openSaver) openSaver.style.display = 'inline-flex';
      if (openSniper) {
        openSniper.classList.remove('full-span');
        openSniper.textContent = 'Watermark Sniper';
      }
    } else {
      if (pillEl) { pillEl.textContent = 'Unsupported page'; pillEl.className = 'pill inactive'; }
      if (openSaver) openSaver.style.display = 'none';
      if (openSniper) {
        openSniper.classList.add('full-span');
        openSniper.textContent = 'Watermark Sniper ↗';
      }
    }

    openSaver?.addEventListener('click', () => launchWidgetTool('saver'));
    openSniper?.addEventListener('click', () => launchWidgetTool('sniper'));

    try {
      const IS_MOBILE_UI = /iPhone|iPad|iPod|Android/i.test(navigator.userAgent) ||
        (/Macintosh/i.test(navigator.userAgent) && (navigator.maxTouchPoints || 0) > 1);
      const DEFAULT_SETTINGS = {
        offlineQueue: true,
        autoSkipForSale: true,
        autoSkipDuplicates: true,
        autoSkipProhibited: true,
        autoUnheartAfterSave: true,
        mobileLiteMode: IS_MOBILE_UI,
        bgTabFallback: false,
        companionWorker: !IS_MOBILE_UI
      };
      let s = Object.assign({}, DEFAULT_SETTINGS);
      if (chrome.storage && chrome.storage.local) {
        const settings = await chrome.storage.local.get({ cp_settings: DEFAULT_SETTINGS });
        s = Object.assign({}, DEFAULT_SETTINGS, settings.cp_settings || {});
      }

      const oqToggle = document.getElementById('toggle-queue');
      const saleToggle = document.getElementById('toggle-skip-for-sale');
      const dupesToggle = document.getElementById('toggle-skip-dupes');
      const prohToggle = document.getElementById('toggle-skip-prohibited');
      const unheartToggle = document.getElementById('toggle-auto-unheart');
      const liteToggle = document.getElementById('toggle-lite-mode');
      const bgTabToggle = document.getElementById('toggle-bg-tab');
      const companionToggle = document.getElementById('toggle-companion-worker');

      if (oqToggle) oqToggle.checked = s.offlineQueue !== false;
      if (saleToggle) saleToggle.checked = s.autoSkipForSale !== false;
      if (dupesToggle) dupesToggle.checked = s.autoSkipDuplicates !== false;
      if (prohToggle) prohToggle.checked = s.autoSkipProhibited !== false;
      if (unheartToggle) unheartToggle.checked = s.autoUnheartAfterSave !== false;
      if (liteToggle) liteToggle.checked = typeof s.mobileLiteMode === 'boolean' ? s.mobileLiteMode : IS_MOBILE_UI;
      if (bgTabToggle) bgTabToggle.checked = Boolean(s.bgTabFallback);
      if (companionToggle) companionToggle.checked = typeof s.companionWorker === 'boolean' ? s.companionWorker : !IS_MOBILE_UI;

      const save = async () => {
        const nextSettings = {
          offlineQueue: oqToggle ? oqToggle.checked : true,
          autoSkipForSale: saleToggle ? saleToggle.checked : true,
          autoSkipDuplicates: dupesToggle ? dupesToggle.checked : true,
          autoSkipProhibited: prohToggle ? prohToggle.checked : true,
          autoUnheartAfterSave: unheartToggle ? unheartToggle.checked : true,
          mobileLiteMode: liteToggle ? liteToggle.checked : IS_MOBILE_UI,
          bgTabFallback: bgTabToggle ? bgTabToggle.checked : false,
          companionWorker: companionToggle ? companionToggle.checked : !IS_MOBILE_UI
        };
        try {
          if (chrome.runtime && chrome.runtime.sendMessage) {
            await chrome.runtime.sendMessage({ type: 'SET_CARD_SETTINGS', settings: nextSettings });
          } else if (chrome.storage && chrome.storage.local) {
            await chrome.storage.local.set({ cp_settings: nextSettings });
          }
        } catch (_) {
          try {
            if (chrome.storage && chrome.storage.local) {
              await chrome.storage.local.set({ cp_settings: nextSettings });
            }
          } catch (_) {}
        }
      };
      [oqToggle, saleToggle, dupesToggle, prohToggle, unheartToggle, liteToggle, bgTabToggle, companionToggle].forEach((el) => {
        if (el) el.addEventListener('change', save);
      });
    } catch (_) {}
  } catch (e) {
    console.warn('[CP Popup]', e);
  }
})();