# Chrome Extension Changelog & Version History

All modifications, extractor enhancements, and UI upgrades to the Choice Properties Chrome Extension are recorded here.

---

## [v42.3.0] - 2026-12-29
### Verified Clear Favorites, Strict Unsave Capture, Background Alarm Timer & Scoped Server Auto-Queue
- **No Auto-Save on Heart/Favorite**: Explicitly excluded per owner preference; primary save workflow remains property-card **`+ Save`** and Favorites **`Save All`**.
- **Verified Clear Favorites & Unhearting (`src/extractors/shared-card-engine.js`, `zillow-net-tap.js`, `background.js`)**:
  - Tightened `looksLikeUnsaveRequest()` to reject `GET`/`HEAD`/read-only GraphQL queries, list-picker calls, and explicit add/save-on mutations, requiring real remove/unsave/delete cues.
  - Added strict `isConfirmedUnsaveResponse()` / `isConfirmedUnsaveJson()` validation rejecting HTTP 200 payloads with `success: false`, `removed: false`, `isFavorite: true`, or GraphQL `errors`.
  - Replaced blind DOM click success in `unheartZpidViaDom()` with before/after heart button state verification (`aria-pressed`, `aria-label`/`title`, SVG fill, or card detach) plus modal/list-picker/sign-in bailout.
  - Stopped optimistic removal in `bootstrapUnheartTemplate()` unless DOM state actually flipped.
  - Fixed `syncFavoritesClearedBanner()` so `"All Zillow Favorites imported & cleared"` only displays when `verifyFavoritesRemainingCount()` confirms `0` remaining on Zillow's server.
  - Added separate HUD counters (`saved`, `failed save`, `cleared`, `pending clear`), dedicated `#cp-hud-failed-unheart-panel` with **`Retry Clear`**, and persisted failed background unhearts in `cp_failed_unhearts` (retry cap raised `4` → `6`, never silently dropped) with `GET_FAILED_UNHEARTS` / `RETRY_FAILED_UNHEARTS`.
- **Zero-Config Background Alarm (`manifest.json`, `background.js` — Chrome & Orion)**:
  - Added `"alarms"` permission and repeating 3-minute desktop `chrome.alarms` timer (`cp_companion_tick`) draining offline save queue, background jobs, pending unhearts, and the Companion Queue automatically (no local home worker required).
- **Scoped Server-Side Auto-Queue (`supabase/functions/receive-pipeline-import/index.ts`)**:
  - Added non-blocking `maybeAutoQueueCompanionJob()` after single and batch imports **only** for Zillow rows flagged `missing_detail_stage` (`hydrate_missing_detail`) or `is_dual_listed` (`verify_dual_listed`), deduplicated via `uq_browser_companion_active_job`. Never alters rents, never overwrites `operator_verified`, never auto-publishes; maintenance enrichment and batch pricing stay strictly opt-in.

---

## [v42.2.0] - 2026-12-27
### Authenticated Network Tap Query-Hash Auto-Learning & Browser Companion Queue Worker
- **Passive GraphQL Query-Hash Capture (`zillow-net-tap.js`, `src/extractors/shared-card-engine.js`)**:
  - Passively captures current persisted GraphQL `queryId` / `sha256Hash` values (never cookies or auth headers) and syncs them to `pipeline.portal_query_hashes` via `UPSERT_QUERY_HASH`.
  - Broadened passive detail JSON capture to include `floorPlans`, `specialOffers`, and cross-portal endpoints (Redfin, Realtor, Apartments, Opendoor).
- **Browser Companion Queue Worker (`background.js`, `popup.html|js`, Chrome & Orion)**:
  - Added `companionWorker` popup toggle (default `ON` desktop / `OFF` mobile) plus `RUN_COMPANION_POLL` / `GET_COMPANION_STATUS` handlers consuming `pipeline.browser_companion_jobs` at gentle human pacing to hydrate `missing_detail_stage`, verify dual-listed rents, and recheck active listings using the real residential browser session.
- **Admin UI, Local Worker & Lease Hygiene**:
  - Added **⚡ Companion** queue modal in `/admin/pipeline.html`, optional `scripts/local-browser-worker.mjs` persistent-profile Playwright worker, internal-key stripping + safe unit/parking/approved-credit mapping in `lease-context.ts`, and `docs/AUTHENTICATED_SCRAPING_AND_DATA_DISTRIBUTION.md`.

---

## [v42.1.0] - 2026-12-27
### Fragmented Zillow Floor-Plan & Unit-Option Merging (Ported from v44)
- **Fragmented Floor-Plan Merging (`src/extractors/shared-extractors.js`)**:
  - Ported Zillow floor-plan/unit-option fragment parsing and merging helpers (`parseZillowUnitOption`, `isValidZillowUnitLabel`, `zillowUnitOptionKey`, `zillowUnitOptionCompleteness`, `mergeZillowFloorPlanOptions`, `addZillowUnitOption`, `mergeZillowFloorPlanFragments`, `mergeZillowUnitOptions`, `parseZillowUnitText`, `extractZillowUnitOptions`, `hasUsefulZillowCommunityData`).
  - Wired `extractZillowUnitOptions(prop, doc, nd)` non-destructively into `extractZillowNextData` `floor_plans` normalization, merging named price-only fragments with matching size-only fragments for the same bed/bath counts while preserving existing `url` values and `{ name, url, bedrooms, bathrooms, sqft, price }` fields.
  - Kept 100% of `v42` maintenance, HOA frequency guard, `is_dual_listed`, `missing_detail_stage`, and canonical 13-key utility matrix logic intact.
- **Verification**: Synced and packaged Chromium & Orion archives (`v42.1.0`); extractor test suite `42 passed, 0 failed`; extension package validator passed.

---

## [v41.0.0] - 2026-12-26
### Canonical 13-Key Utility Matrix, Raw Prefix Cleanup & Minimal Invariant Scrubbing Across All Import Sources
- **Canonical `utility_details.utility_matrix` (`src/extractors/shared-extractors.js`, `scripts/build-extractors.js`, `supabase/functions/_shared/zillow-extract.ts`, `supabase/functions/_shared/zillow-url-import.ts`)**:
  - Added pure `buildCanonicalUtilityMatrix` helper emitting the canonical 13-key shape (`electric`, `gas`, `water`, `sewer`, `trash`, `recycling`, `internet`, `cable`, `hoa`, `lawn_care`, `snow_removal`, `pest_control`, `pool_maintenance`) matching `apify-normalizer.ts` and `pipeline-record.ts`.
  - Runs centrally inside `basePayload()` so all 8 browser-extension portals (Zillow, Realtor.com, Apartments.com, Redfin, Opendoor, Progress Residential, CJ Real Estate/AppFolio, Invitation Homes) emit standardized matrices on capture.
- **Raw Feature Prefix Cleanup & Minimal Description Scrubbing**:
  - Strips leading `Heating Features:` / `Cooling Features:` / `HVAC:` prefixes on `heating_type` and `cooling_type` at extraction time.
  - Applies strictly minimal scrubbing to `description` only (removing external portal URLs, normalizing `$0` / free application fee claims to `$50 application fee`, stripping expired `10/30/2026` promo sentences) while keeping `original_description` verbatim and leaving authentic prose untouched.
  - Keeps `virtual_tour_url` and `videos` extraction intact (dropped only at publish time while `DISABLE_TOUR_AND_VIDEO_LINKS_ON_PUBLISH = true`).
- **Bug Fix (`scripts/build-extractors.js` → `supabase/functions/_shared/zillow-extract.ts`)**:
  - Fixed missing `const city = addr.city || prop.city || null;` declaration inside `extractFromNextData`.
- **Verification**: Synced and packaged Chromium & Orion archives (`v41.0.0`); extractor test suite `41 passed, 0 failed`; extension validator passed.

---

## [v40.0.0] - 2026-12-13
### Mobile Orion Performance Overhaul, Resilient Background Pipeline Saves, Zillow Favorites Instant Clear & Admin Pipeline Live Empty State
- **Mobile-Specific Performance & Orion iPhone Optimizations (`/.pages-orion/`, `/chrome-extension/content.css`, `/src/extractors/shared-extractors.js`, `src/extractors/shared-card-engine.js`, `live-content.js`, `content.js`)**:
  - Added Lite Mode CSS containment (`.cp-lite-mode` disables heavy GPU `backdrop-filter` blur, strips animations/transitions, adds `contain: layout style`, and moves `.cp-card-rel` styling into CSS classes instead of per-card inline DOM mutations).
  - Guarded `.pages-orion/live-content.js` against double-injecting ~22KB of inline `<style>` tags when `content.css` (`--cp-ext-css: 1`) is already loaded, and deferred `#cp-photo-strip` thumbnail DOM creation until the widget is expanded on mobile.
  - Scoped `scroll`/`resize`/`visualViewport` clamping listeners strictly to when the widget is mounted and expanded, added `cp-pos-checked` DOM caching to skip repeated `getComputedStyle(card)` layout thrashing on scroll, memoized Zillow `__NEXT_DATA__` / `#hdpApolloPreloadData` JSON parsing (`_zillowCacheMemo`), and eliminated `Array.from()` allocation storms inside `MutationObserver` callbacks with early `document.hidden` / tag-name skips.
- **Tab-Close & App-Background Resilient Background Execution (`background.js`, `shared-card-engine.js`, `content.js`, `live-content.js`, `popup.html|js`)**:
  - Added durable `chrome.storage.local` job registry (`cp_bg_jobs`, `cp_pending_unhearts`, `cp_zillow_unheart_tpl_v1`) protected by a serialized storage lock (`withStorageLock`), `fetch(..., { keepalive: true })` for small single saves, and `pagehide` / `beforeunload` / `visibilitychange` handoff triggers.
  - Even if the user closes the tab or backgrounds/closes Orion or Chrome mid-save, the Service Worker rescues unfinished jobs via direct background HDP HTML fetch + `shared-extractors.js` extraction + lossless submission (with automatic offline `cp_queue` retry on startup/tab/online wakeups) and surfaces combined sync counts in the extension popup (`GET_BG_STATUS`).
- **Zillow Favorites Auto-Unheart & Instant Empty List UI (`zillow-net-tap.js`, `background.js`, `shared-card-engine.js`, `content.css`)**:
  - Upgraded `zillow-net-tap.js` to capture `fetch(string)`, `fetch(Request)`, `URLSearchParams`, and `XMLHttpRequest` unsave request templates and persist them in `background.js` so background-rescued jobs can also unheart listings.
  - Broadened mobile/desktop Zillow heart button selectors (`findZillowCardHeartButton`), automatically triggers unhearting immediately on `ok`/`duplicate` import, hides/removes cleared Favorites cards immediately in React DOM (`.cp-fav-card-cleared`), decrements visible Favorites count badges (`updateVisibleFavoritesCountInDom`), and displays an instant cleared confirmation banner without reloading the page.
- **Instant Admin Pipeline Empty State & Cross-Tab Sync (`/admin/pipeline.html`, `/js/admin/pipeline.js`, `/js/admin/control-center.js`)**:
  - Fixed initial active chip mismatch (`scraped`), wired direct card `.pl-del-btn` click handlers, fixed `navigatePipelineCards` `[data-pl-id]` selector, cleared `_cClear()` cache and `#load-more-wrap` / `_hasMore` across single/bulk delete, archive, publish, and folder delete, and added `BroadcastChannel('cp_pipeline_sync')`, `storage` ping, and Supabase Realtime listeners so Pipeline views reflect deletions/clears immediately with zero manual browser refresh.

---

## [v39.0.0] - 2026-12-02
### 1-Tap Clear Zillow Favorites, Auto-Unheart After Save & Orion Mobile Lite Mode (Chrome & Orion)
- **Built-In "Clear Zillow Favorites" & Auto-Unheart After Save (`chrome-extension/zillow-net-tap.js`, `.pages-orion/zillow-net-tap.js`, `src/extractors/shared-card-engine.js`)**: Defeats Zillow's broken mobile Favorites delete menu (`"You don't have any off-market or recently sold saved homes."`). On Zillow Favorites pages, saved/already-in-pipeline listings (`resp.ok || resp.duplicate`) are queued and automatically unhearted by default (strictly never on `resp.queued` offline entries, `prohibited`, or errors), while 2-tap `Clear Zillow Favorites (N)`, `Unheart Selected (N)`, and an `Auto-Unheart` toggle (`default ON`) allow instant bulk cleanup using Zillow's authenticated GraphQL/REST request contract with DOM heart-button fallback and live Page 1 verification.
- **Orion Mobile Lite Mode (`chrome-extension/content.js`, `.pages-orion/live-content.js`, `src/extractors/shared-card-engine.js`, `content.css`, `background.js`, `popup.html|js`)**: Auto-enabled on mobile/touch devices (including iPadOS/Orion "Request Desktop Website" via `Macintosh` + `maxTouchPoints > 1`) and toggleable in the popup (`Mobile Lite Mode`). Lazy-mounts the Watermark Sniper pane only when opened, disables heavy `backdrop-filter` blur & CSS transitions globally via `.cp-ext-lite-mode` / `.cp-lite-mode`, disables detail-widget `MutationObserver` work while browsing Zillow search/Favorites grids, and switches mobile card detection to scoped `IntersectionObserver` (`260px` `rootMargin`) plus throttled `850ms` mutation debouncing and `1500ms` URL polling.

---

## [v38.0.0] - 2026-12-01
### Unified Minimal Floating Dock & Independent Watermark Sniper Widget (Chrome & Orion)
- **Minimal Idle Floating Dock (`chrome-extension/content.js`, `.pages-orion/live-content.js`, `src/extractors/shared-card-engine.js`, `content.css`)**: Both the detail-page assistant (`#cp-widget-container`) and the Zillow search/Favorites HUD (`#cp-search-hud`) now start minimized as a compact floating pill dock on desktop Chrome and mobile Orion, omitting glowing status dots and header version clutter while keeping instant 1-tap `Save` / `Save All` and direct Watermark Sniper (`#cp-mini-sniper-btn` / `#cp-hud-mini-sniper`) access right at idle.
- **Independent Watermark Sniper Inspector (Detail + Search/Favorites Cards)**: Added a built-in Watermark Sniper workflow inside the shared panel (`Sniper` mode tab + direct crosshair launch) featuring crisp corner-watermark guides, `Fit` and `2×` corner zooms (`TL 2×`, `TR 2×`, `BL 2×`, `BR 2×`), photo navigation, per-listing watermark flagging (`sessionStorage`), flagged URL clipboard copy, broken-image `Retry` / `Next Photo` and 0-photo `Rescan` error recovery, plus deep-linking into `admin/watermark-sniper.html` (`?batch=XXXX`, `?property_id=<id>`, or `?scope=public`).
- **Context-Aware & Responsive Ergonomics**: Preserves all Zillow/8-portal extraction rules, batch/folder selection, duplicate/`active_on_site` guards, `$50` app fee & `1x` deposit defaults, and lossless pipeline syncing; adds `Escape` collapse, `visualViewport` clamping, scrollable mobile sheets (`76dvh` max-height), and `>= 44px` touch targets on iPhone Orion.
- **Streamlined Popups (`chrome-extension/popup.html|js`, `.pages-orion/popup.html|js`)**: Replaced static multi-step text walls with context-aware `Property Saver` and `Watermark Sniper` quick launchers and compact `Saver Defaults` toggles.

---

## [v37.0.0] - 2026-11-22
### Multi-Batch Private Placement Reuse, Active-Only Site Guard & Geo/Spec Enrichment Fixes
- **Unlimited Private Placement Reuse Across Batches & Folders (`20261122000001_allow_multi_folder_and_private_placement_reuse.sql`, `receive-pipeline-import`, `shared-card-engine.js`, `content.js`, `.pages-orion/live-content.js`)**: Updated `idx_pipeline_batch_source_listing` to scope per `COALESCE(batch_id, folder_id::text, '__manual_inbox__')` and updated `check_listing`, `check_listings_batch`, `import`, and `import_batch` so the same property can be staged independently in multiple regular folders and 4-digit batches with separate enrichments.
- **Active-Only Public Site Guard (`receive-pipeline-import`, `card-engine.js`, Chrome & Orion)**: Restricted `published` / `active_on_site` ("Live on Site") detection strictly to `public.properties` rows with `status = 'active'` (matching linked ID, `field_provenance->>'source_listing_id'`, or normalized `(address, city, state)`). Properties published only as `private_placement` NEVER trigger "Already Published" / "Already on site" badges or auto-skip blocks.
- **Neighborhood Reverse-Geocoding & Spec Fallbacks (`receive-pipeline-import`, `shared-extractors.js`, `build-extractors.js`)**: Fixed Geoapify reverse-geocoding to trigger whenever `county` OR `neighborhood` is missing (`if ((!county || !neighborhood) && lat != null && lng != null)`) and added fallbacks for `neighborhood`, `year_built`, and `lot_size_sqft`.

---

## [v36.0.0] - 2026-11-22
### Zillow Favorites Full-Count Bulk Sync, Adaptive High-Speed Batching, Zero Silent Failures & Universal Draggable UI
- **Zillow Favorites / Saved Homes Support + True Count Discovery (`src/extractors/shared-extractors.js`, `src/extractors/shared-card-engine.js`)**: Added `isZillowFavoritesPage()`, `parseZillowFavoritesCount()`, `extractZillowFavoritesData()`, and link-anchored card detection (`findBoundedCardContainer`, `buildCardRefFromElement`) so Zillow Favorites routes (`/myzillow/favorites`, `/myzillow/saved-homes`, `/myzillow/lists`, `/favorites`, `/saved-homes`) render `+ Save` pills even when `data-testid="property-card"` is omitted, display the true Favorites total (`reportedFavoritesTotal`), discover paginated off-screen Favorites (`?p=2..`), batch pre-check all ZPIDs, and support 1-click bulk `Save Unsaved (N)`.
- **High-Speed Adaptive HDP Hydration & Micro-Batched Edge Ingestion (`receive-pipeline-import`, `shared-card-engine.js`, `background.js`)**: Replaced sequential 1-by-1 bulk submits with adaptive concurrency (`4` desktop / `2` mobile, `40–110ms` jitter, automatic cooldown backoff on `429`/`403`), serialized Tier-3 background tab rescue (`runWithBgTabLock`), strict lossless HDP quality enforcement (`isLosslessHdpPayload`), and `POST action === 'import_batch'` (`10` items / `< 1.4MB` per request in Chrome & Orion workers with automatic per-item fallback).
- **Zero Silent Failures HUD Panel**: Any failed or partial listing records are explicitly tracked in `failedRecords`, displayed in `#cp-hud-failed-panel` with error reasons, and retried individually or in bulk via `Retry Failed (N)`.
- **Universal Smooth Drag Anywhere on Screen (`content.js`, `.pages-orion/live-content.js`, `shared-card-engine.js`, `content.css`)**: Expanded headers (`#cp-header-bar`, `#cp-hud-header`) AND minimized floating pills (`#cp-expand-trigger`, `#cp-hud-mini-trigger`) can now be dragged smoothly anywhere on desktop (mouse) and mobile (touch), with a `6px` click-vs-drag threshold, `8px` viewport edge clamping on drag/resize/expand, `localStorage` position persistence (`cp_widget_pos_v1`, `cp_search_hud_pos_v1`), and proper global listener cleanup on unmount.

---

## [v35.0.1] - 2026-11-22
### RESO Fractional Bathroom Reconstruction (`bathroomsFull` + `bathroomsHalf`)
- **Resolved Zillow RESO Room-Count Rounding (`3` -> `2.5`)**: Added `resolveResoBaths()` in `src/extractors/shared-extractors.js` (compiled to Chrome, Orion, and Edge functions) plus ingestion-layer enforcement in `supabase/functions/_shared/pipeline-record.ts` so listings reporting `resoFacts.bathroomsFull` + `resoFacts.bathroomsHalf` (e.g., `2` full + `1` half where Zillow puts room count `3` in `resoFacts.bathrooms` / search cards) accurately save as `bathrooms: 2.5`, `half_bathrooms: 1`, `total_bathrooms: 2.5`.
- **Preserved Half-Baths Across Card Hydration**: Updated `hydrateZillowCardPayload()` so RESO full/half bath counts take precedence over search-card integer counts.

---

## [v35.0.0] - 2026-11-22
### Zero-Tab Zillow Search-Card Quick-Save, Silent HDP Hydration & Batch Pre-Flight Upgrade
- **Zero-Tab Per-Card Quick-Save (`+ Save`) & Batch Selection**: Added `src/extractors/shared-card-engine.js` (compiled identically to `chrome-extension/card-engine.js` and `.pages-orion/card-engine.js`) injecting instant Quick-Save pills + batch-selection checkboxes directly onto every Zillow search/rentals/saved-homes grid card across Desktop Chrome and iOS/macOS Orion.
- **4-Tier Silent Full-Detail Hydration**: Clicking `+ Save` or `Save Unsaved` hydrates full HDP property records without opening tabs — merging Tier-0 search cache (`extractZillowSearchCache`), Tier-1 authenticated SSR HDP HTML fetch (`extractZillowFromHtml`), Tier-2 dynamic Zillow GraphQL HDP query (`normalizeZillowGraphqlProperty`), and optional Tier-3 silent background tab fallback (`HYDRATE_URL_IN_BG_TAB`), preserving `description`, `resoFacts`, `attributionInfo`, fractional bathrooms, architectural classification, coordinates, and ordered CDN photo metadata.
- **Batch Pre-Flight Edge Actions (`receive-pipeline-import`)**: Added `check_listings_batch` (batch-scoped duplicate & published status lookup for up to 100 IDs at once) and `list_prohibited_profiles` + `enforce_prohibited_block` enforcement in `supabase/functions/receive-pipeline-import/index.ts`, eliminating manual saving of For-Sale listings or prohibited property-management profiles.
- **Floating Search Saver HUD & Popup Upgrade**: Added draggable/minimizable `#cp-search-hud` on search grids with inline Target Batch/Folder selector (`📦 Batch #XXXX` + create form), `Skip For-Sale`, `Skip In-Batch`, `Skip Blocked`, throttled concurrent queue (`2` desktop / `1` mobile with jitter + `429`/`403` backoff), and updated extension popups (`popup.html`/`popup.js`) with search-grid awareness and synced settings.

---

## [v34.1.0] - 2026-11-21
### 4-Digit Batch Folder Awareness & Intra-Batch Dedup Scoping
- **Disposable Batch Folder Pill & Metadata Preservation (Chromium & Orion)**: Updated `chrome-extension/content.js`, `.pages-orion/live-content.js`, `chrome-extension/background.js`, and `.pages-orion/background.js` so `LIST_FOLDERS` and `CREATE_FOLDER` preserve `batch_id`, `batch_uuid`, `is_disposable_batch`, `icon`, and `color`. Batch workspaces display clearly as `📦 Batch #XXXX` in the Folder Pill and popover while regular named folders continue to work identically.
- **Scoped Pre-Flight Checks & Session State (`@batch:XXXX` / `@inbox`)**: Scoped `savedListingsState` keys and `CHECK_LISTING` queries by active batch (`batch_id`, `folder_id`, `folder_name`), allowing a listing already saved in Batch `#4821` (or Main Inbox) to be freshly saved into a distinct batch without false cross-batch duplicate blocks or cross-batch move prompts.
- **4-Digit ID Conflict Surfacing**: Updated `apiCreateFolder` and `CREATE_FOLDER` bridge responses so server `409 batch_id_already_used` conflicts are surfaced inline in the extension popover without silently falling back to an offline cache entry.
- **Synchronized Packages & Regression Checks**: Rebuilt Chrome + Orion ZIP archives (`choice-properties-extension.zip`, `choice-properties-orion-extension.zip`), `extension-meta.json`, `extension-updates.xml`, and manifests as `v34.1.0` (`34/34` Chrome + `17/17` Orion extractor tests passing).

---

## [v34.0.1] - 2026-11-21
### Worker Photo Cap Alignment (`MAX_PHOTOS`) & Parity Sync
- **Aligned Desktop & Mobile `MAX_PHOTOS` Caps Across Chrome & Orion Workers**: Updated `chrome-extension/background.js` and `.pages-orion/background.js` from `IS_MOBILE ? 20 : 40` to `IS_MOBILE ? 25 : 50` so background queue/upload caps match `chrome-extension/content.js` and canonical Zillow Tier-1 gallery extraction (`50` desktop / `25` mobile) with zero truncation discrepancies.
- **Synchronized Packages & Regression Checks**: Rebuilt Chrome + Orion ZIP archives (`choice-properties-extension.zip`, `choice-properties-orion-extension.zip`), `extension-meta.json`, and `extension-updates.xml` as `v34.0.1`, preserving all 1-click capture, folder selection, and `save_nonce` retry behaviors.

---

## [v34.0.0] - 2026-11-14
### Reliable Save Confirmation, Idempotent Retries & Instant Pipeline Visibility
- **Eliminated Double-POST "Already in Pipeline" False Duplicates**: Fixed the 8s bridge timeout race where a slow Geoapify reverse-geocode could cause the extension to fire a duplicate fallback `POST` right after the first request succeeded. Added a 2.5s timeout on Geoapify calls in `receive-pipeline-import`, raised the extension bridge wait to 18s (22s worker fetch timeout), and introduced a per-tap `save_nonce` matched against `field_provenance.save_nonce` so retried/fallback requests for the same save tap return `{ ok: true, deduped_retry: true }` cleanly instead of flagging `duplicate: true`.
- **Preserved Saved & Duplicate Confirmation States Across Hydration & SPA URL Updates**: Replaced destructive DOM teardown on same-listing hydration and `history.replaceState` query/hash changes with in-place snapshots (`isSameListing`), added `sessionStorage`-backed `savedListingsState` (`cp_saved_listings_v1`), removed the 4s button revert timer, and added non-blocking `CHECK_LISTING` pre-flight lookup on page mount so listings already in the pipeline show `In Pipeline ✓` (with status & folder info and a direct `Open Pipeline ↗` link) immediately and persistently across both Chromium and Orion builds.
- **Immediate Top-of-Pipeline Ordering & Admin Tab-Return Auto-Refresh**: Updated `public.pipeline_list` (`20261114000001_pipeline_list_sort_by_imported_at.sql`) to sort by `COALESCE(imported_at, scraped_at::timestamptz) DESC` rather than old portal `listed_at` dates, ensuring newly saved listings appear at the very top of page 1. Added throttled `visibilitychange` / `focus` auto-refresh in `js/admin/pipeline.js` so switching back to the Admin Pipeline tab automatically clears stale 30s cache and shows newly saved listings right away.

---

## [v33.0.0] - 2026-11-14
### 4+ Photo Threshold Support Across Chromium, Orion & Pipeline Ingestion
- **Tier-1 Zillow Extraction at 4+ Photos**: Lowered `resPhotos.length >= 6` to `resPhotos.length >= 4` in `src/extractors/shared-extractors.js` (`extractZillow`) so Zillow listings with 4 or 5 photos resolve directly via Tier-1 NextData without falling through to noisy DOM image scraping or unstable hydration signature refreshes.
- **HUD Photo Status Parity (Chromium & Orion)**: Updated `chrome-extension/content.js` and `.pages-orion/live-content.js` + `.pages-orion/content.css` so listings with 4 or more photos display the verified green `.cp-chip-photos` badge (`>= 4`) and deduplicated photo counts, while fewer than 4 photos display `.cp-chip-warn` without blocking saves.
- **Pipeline Quality Scoring Alignment**: Updated `supabase/functions/_shared/pipeline-record.ts` so properties imported with 4 or more photos receive the full 6/6 photo quality score.
- **Regression Tests & Dual Packages**: Added 4-photo Tier-1 extraction regression tests in both `chrome-extension/test-extractors.js` and `.pages-orion/test-extractors.js`, rebuilt all synchronized extractor bundles, and repackaged `choice-properties-extension.zip` + `choice-properties-orion-extension.zip` (`v33.0.0`).

---

## [v32.0.0] - 2026-11-13
### Complete Lossless Zillow Extraction & Platform-Wide Preservation
- **Complete `resoFacts` & Zillow GraphQL Extraction**: Captures architectural subtypes, lot size, stories/floors, EV charging, appliances, flooring, interior/exterior/foundation/roof/fireplace/pool details, HOA fee + frequency, annual tax disclosures, utility service hookups, `listed_at`, unit numbers, counties, neighborhoods, and listing-reported school data alongside complete `original_data`, `source_raw_payload`, and `field_provenance`.
- **Rich Source Media Metadata**: Preserves photo captions, room labels, media types, `source_url`, `floor_plans`, and `videos` in original sequence with zero photo count gates and direct CDN URLs.
- **Pipeline & Database Parity**: Added `20261113000001_lossless_property_provenance.sql` migration, updated `receive-pipeline-import`, `import-from-url`, `property-share`, and `pipeline_publish` RPCs so zero extracted facts are silently dropped between extension capture, staging, admin/landlord editors, and live properties.
- **Search, Filter & Display Upgrades**: Upgraded public property detail pages, listings search/filter parity (including `#share=` curated collections and `private_placement` admin status support), and enforced `AGENTS.md` §1 public display compliance.
- **Platform Compatibility**: Zillow, Realtor.com, Apartments.com, Redfin, Opendoor, Progress Residential, CJ Real Estate, and Invitation Homes; Chromium extension and Orion-compatible iPhone browser build.

---

## [v28.0.6] - 2026-10-16 09:10 UTC
### One-Tap Mobile Pipeline Save
- **Compact Property Bar**: On phones, the importer starts as a small address/rent bar with a one-tap Save button, avoiding the full floating panel over Zillow's listing content.
- **Clear Save Feedback**: The compact button shows saving, saved, queued, duplicate, and retry states. Errors expand the panel so the user can see the failure and retry.
- **Touch-Friendly Layout**: Preserves a 42px minimum save target and truncates long addresses rather than widening the bar across the screen.
- **Less Image Work**: Removed unused client-side image download, base64 conversion, and ImageKit re-upload code; the import path continues to send original source CDN URLs in original order.
- **Platform Compatibility**: Zillow, Realtor.com, Apartments.com, Redfin, Opendoor, Progress Residential, CJ Real Estate, and Invitation Homes; Chromium extension and Orion-compatible iPhone browser build.

---

## [v28.0.5] - 2026-10-16 09:01 UTC
### Orion Mobile Navigation and Performance
- **Automatic SPA Listing Detection**: Added lightweight URL-change checks for browsers where page-world History API hooks are isolated, so navigating to a property no longer depends on manually refreshing.
- **Hydration-Aware Saving**: Waits briefly for required listing identity and address facts to load; saves refreshed facts for the same property while still blocking stale data after navigation.
- **Lower Mobile Workload**: Throttles DOM-triggered extraction, ignores mutations inside the extension widget and image-only DOM changes, removes repeated layout scans from page mutation callbacks, and batches scroll-position updates per animation frame.
- **Reduced Mobile Rendering Cost**: Disables backdrop blur and uses a lighter shadow on narrow screens.
- **Platform Compatibility**: Zillow, Realtor.com, Apartments.com, Redfin, Opendoor, Progress Residential, CJ Real Estate, and Invitation Homes; Chromium extension and Orion-compatible iPhone browser build.

---

## [v28.0.4] - 2026-10-16 07:05 UTC
### Orion Mobile Save Bridge Recovery
- **Background Message Fallback**: If the Orion background service worker returns no response, reports a messaging failure, or times out, the listing save retries directly against the authenticated import endpoint instead of ending with the generic "Save failed" message.
- **Actionable Save Errors**: Server errors are preserved for the UI, and a failed direct retry reports both the background and direct-request errors.
- **Safe Retry Behavior**: The import endpoint's existing source-listing duplicate check prevents a second pipeline record if the background request completed but its response was lost.
- **Platform Compatibility**: Zillow, Realtor.com, Apartments.com, Redfin, Opendoor, Progress Residential, CJ Real Estate, and Invitation Homes; Chromium extension and Orion-compatible iPhone browser build.

---

## [v28.0.3] - 2026-10-15 23:49 UTC
### Cached, Source-Qualified Property Location Intelligence
- **Nearby Places & Neighborhood Context**: Added a Supabase Edge Function that can retrieve nearby schools, parks, shopping, healthcare, and public transit from Geoapify and reverse-geocode an approximate neighborhood.
- **Property Detail Map**: Adds interactive nearby-place markers and distance summaries; distances are explicitly labeled as straight-line estimates, not walking or driving routes.
- **Privacy & Cost Controls**: Provider calls run server-side, use stored property coordinates, and cache successful snapshots for 14 days (partial responses for six hours). Private-placement requests require a valid share token.
- **Accuracy Boundaries**: Does not claim school ratings, school-assignment boundaries, or Walk Score. Provider attribution, retrieval date, partial results, and stale results are shown.
- **Pipeline Cleanup**: Removed an unused embedded Geoapify fallback value from the import Edge Function; provider access uses configured environment secrets.
- **Synchronized Artifacts & Tests**: Rebuilt both extension packages and shared extractor variants as v28.0.3; location normalization assertions pass.
- **Platform Compatibility**: Zillow, Realtor.com, Apartments.com, Redfin, Opendoor, Progress Residential, CJ Real Estate, and Invitation Homes; Chromium extension and Orion-compatible iPhone browser build.

---

## [v28.0.2] - 2026-10-15 23:33 UTC
### Zillow Feature Fact Precision
- **Explicit Negatives vs Unknowns**: Zillow basement wording such as "No basement" is recognized as an explicit false; absent feature evidence remains unknown (`null`).
- **Central Air Accuracy**: Generic cooling indicators and window units are no longer treated as proof of central air. Central air is set only from explicit central-cooling evidence.
- **Regression Coverage**: Added matching Chromium and Orion cases for explicit basement and non-central cooling facts.
- **Synchronized Artifacts & Tests**: Rebuilt extractor variants and both v28.0.2 extension packages; Chromium extractor tests and package validation pass.
- **Platform Compatibility**: Zillow, Realtor.com, Apartments.com, Redfin, Opendoor, Progress Residential, CJ Real Estate, and Invitation Homes; Chromium extension and Orion-compatible iPhone browser build.

---

## [v28.0.1] - 2026-10-15 23:25 UTC
### Zillow Fact Accuracy and Location Display Corrections
- **Asking Rent Integrity**: Zillow `rentZestimate` is no longer used as the asking rent when a listing price is absent.
- **Policy-Safe Imports**: Availability dates, lease terms, and smoking-policy fields are omitted from new pipeline records and public publish payloads; these fields no longer affect data-quality scores.
- **Unknown Feature Preservation**: Missing basement and central-air facts remain unknown rather than being stored as false.
- **Location Display Accuracy**: Removed fabricated city-based school names/ratings from the public details UI. Listing-reported school names are explicitly qualified, and no ratings, assignment, or proximity claims are invented. Removed unsupported "Verified Location" labeling and hide empty location scores.
- **Synchronized Artifacts & Tests**: Rebuilt both Chromium and Orion v28.0.1 packages and extractor bundles; extractor regression tests pass for both builds.
- **Platform Compatibility**: Zillow, Realtor.com, Apartments.com, Redfin, Opendoor, Progress Residential, CJ Real Estate, and Invitation Homes; Chromium extension and Orion-compatible iPhone browser build.

---

## [v28.0.0] - 2026-10-08
### Database Check Constraint Resolution on Direct Pipeline Ingestion
- **Fixed `photo_upload_status` Check Constraint**: Corrected `receive-pipeline-import` edge function to assign `photo_upload_status = 'complete'` (instead of `'ready'`), fully conforming to `pipeline_properties_photo_upload_status_check` (`'none'`, `'uploading'`, `'complete'`, `'failed'`). Eliminates "new row for relation pipeline_properties violates check constraint" failures on save.
- **Synchronized Artifacts & Test Suite**: Recompiled all distribution archives (`choice-properties-extension.zip`, `choice-properties-orion-extension.zip`), manifests, and metadata with 100% test coverage passing (29/29 tests).

---

## [v27.0.0] - 2026-10-07
### Direct Source CDN Image Ingestion Engine & Instant Pipeline Save Path
- **Direct Source CDN Ingestion (Zero ImageKit Lag)**: Updated `receive-pipeline-import` edge function and extension pipeline integration to eliminate remote ImageKit upload cycles. All high-resolution source CDN photo URLs (uncompressed 1536px photos from Zillow, Realtor, Redfin, etc.) are ingested directly into `pipeline_properties.original_image_urls` with instant `'completed'` status.
- **Sub-Second Save Latency**: Removing remote background image re-uploading reduces edge function processing overhead from minutes to sub-second saves with zero timeout risk or conversion artifacts.
- **Direct Live Publishing Integration**: Photo assets publish directly to `public.property_photos` preserving source CDN URLs, original photo sequence, and hero designation.
- **Synchronized Artifacts & Test Suite**: Recompiled all distribution archives (`choice-properties-extension.zip`, `choice-properties-orion-extension.zip`), manifests, and metadata with 100% test coverage passing (29/29 tests).

---

## [v26.0.0] - 2026-10-07
### Compact Folder Pill, Auto-Collapsing Folder Popover & Sticky Default Folder Engine
- **Minimal Compact Folder Pill**: Replaced the bulky static `<select>` dropdown above the Save button with a sleek 1-line Folder Pill (`📁 Folder: <Name> • Change / + New ▾`) so the Save to Pipeline button is never obstructed or cramped on Zillow and supported portals.
- **In-Widget Folder Creation (Zero Input Validation)**: Users can now create a new folder directly on Zillow with any folder name (including single digits like `1`, numbers like `102`, or text) and optional description without leaving the page.
- **Auto-Collapsing Popover**: The folder management popover opens on demand and automatically collapses the instant a folder is created, selected, or when Save to Pipeline is clicked, keeping the HUD minimal and clean.
- **Sticky Default Folder Persistence**: Creating a folder, selecting a folder, or saving a property to a folder automatically locks that folder as the persistent default across `chrome.storage.local` and `localStorage`. Every subsequent click on "Save to Pipeline" routes directly into that active folder until changed.
- **Synchronized Artifacts & Test Suite**: Recompiled all distribution archives (`choice-properties-extension.zip`, `choice-properties-orion-extension.zip`), manifests, and metadata with 100% test coverage passing.

---

## [v24.0.0] - 2026-10-07
### Enhanced Accessible Save to Pipeline Button & 360° Draggable Widget Interface
- **Prominent Accessible Save Button**: Completely overhauled the "Save to Pipeline" action button design. Upgraded with an ergonomic pill shape, large 48px+ click/tap target, high-contrast emerald-indigo gradient (`linear-gradient(135deg, #10b981 0%, #059669 30%, #4f46e5 100%)`), larger 20px action icon, bold 14.5px typography, glowing hover aura, and clear shortcut pill (`⌘⇧S`). Eliminates difficult mouse targeting and provides effortless one-click saves.
- **360° Draggable Widget Window**: Added full dragging support to the floating extension HUD. Users can click-and-drag or touch-and-drag the top header bar anywhere across the screen (left, right, up, down) with smooth boundary clamping so it never obscures critical listing details. Position is remembered during the session and prevents collision jumps.
- **Drag Grip Indicator & Cursors**: Added a 6-dot drag grip affordance to the header brand bar, dynamic `cursor: grab` and `cursor: grabbing` states, and smooth drag physics.
- **Synchronized Artifacts & Test Suite**: Recompiled all distribution archives (`choice-properties-extension.zip`, `choice-properties-orion-extension.zip`), manifests, and metadata with 100% test coverage passing (29/29 tests).

---

## [v22.0.0] - 2026-10-07
### Deep Feature Traversal, Narrative Fallback Extraction, Architectural Precision & Prohibited Badge Blacklist
- **Deep Zillow resoFacts Traversal**: Added recursive inspection of `resoFacts.features`, `resoFacts.featureCategories`, and `resoFacts.atAGlanceFacts` to capture appliances, parking, garage spaces, flooring, laundry, and HVAC regardless of which nesting level Zillow places them in.
- **In-Extractor Narrative Fallback (Zero Feature Blindness)**: Added regex-based heuristic extractor for narrative descriptions. If portal tables omit appliances, parking, dedicated laundry rooms, garage capacity, or flooring, the extractor automatically mines them from the raw listing text and populates structured database columns.
- **Architectural Classification & Contact Signature Isolation**: Sanitizes broker/property manager contact signatures (e.g. "Call X at Y Apartments") prior to classification so single-family houses and craftsman homes are never erroneously classified as apartments. Strictly identifies `DUPLEX`, `TOWNHOUSE`, `SINGLE_FAMILY`, and `APARTMENT` per Rule 6B.
- **Smoking Badge Blacklist**: Strictly excludes `"Non Smoking"`, `"Smoking Allowed"`, and lease duration tags from entering structured `amenities`, ensuring complete compliance with Choice Properties UI directives.
- **Synchronized Artifacts & Test Suite**: Recompiled all distribution archives (`choice-properties-extension.zip`, `choice-properties-orion-extension.zip`), manifests, and metadata with 100% test coverage passing (29/29 tests).

---

## [v21.0.0] - 2026-10-07
### Search Card Overlay Cleanup, Authoritative Manifest Versioning & Cache Invalidation
- **Search Card Overlay Removal**: Completely removed the on-card button overlays (`+ Choice` / `Saved to Tab` / `Open your save...`) from search result property cards across Zillow and supported feeds to eliminate visual clutter and ensure non-intrusive browsing.
- **Authoritative Version Pill**: Refactored `popup.js` to strictly prioritize the local installed `manifest.version` as the authoritative version display. Prevented cloud metadata responses from downgrading or falsely overwriting the installed version number.
- **Edge Cache Invalidation (`_headers`)**: Added strict `no-cache, no-store, must-revalidate, max-age=0` directives for `choice-properties-extension.zip`, `choice-properties-orion-extension.zip`, `extension-meta.json`, and `extension-updates.xml` on Cloudflare Pages to prevent browsers from downloading stale cached extensions.
- **Zillow & Detail Page Behavior**: Verified the floating "Save to Pipeline" widget on Zillow listing detail pages, ensuring fast folder selection, high-resolution photo extraction, pre-flight inspection breakdown, and instant pipeline synchronization.
- **Synchronized Artifacts & Test Suite**: Recompiled all distribution archives (`choice-properties-extension.zip`, `choice-properties-orion-extension.zip`), manifests, and metadata with 100% test coverage passing (29/29 tests).

---

## [v20.0.0] - 2026-10-07
### Universal Portal Fidelity, Verbatim Source Titles, 3D Panoramas & Architectural Parity
- **Verbatim Source Titles**: Property titles strictly preserve authentic source listing titles and headlines without synthetic reconstruction or artificial template tags, aligning with Zillow listing standards.
- **Universal 3D Virtual Tour & Panorama Extraction**: Extracted 3D tours, Matterport models, Zillow 3D Home/IMX walkthroughs, InsideMaps, and video tours into `virtual_tour_url` across all 8 supported rental portals.
- **Architectural Property Type Parity**: Standardized property classification (`SINGLE_FAMILY`, `DUPLEX`, `TOWNHOUSE`, `CONDO`, `APARTMENT`) matching source structural reality.
- **Dual Package & Schema Parity**: Chromium and Orion extensions synchronized with updated pipeline edge ingestion and public display interfaces.

## [v18.0.14] - 2026-10-07
### Zillow Full Fidelity Extraction, Zero Bathroom Truncation & Complete Attribute Forwarding
- **Full Attribute Ingestion**: Browser extension payload now captures and forwards the complete suite of property details parsed from Zillow (appliances, amenities, flooring, utilities included, heating type, cooling type, laundry type, parking/garage spaces, basement, central air, lot size, stories, and neighborhood).
- **Original Description Preservation**: Permanent immutable anchor of the raw, unmodified listing text (`original_description`) is captured and forwarded into the pipeline and public database.
- **Zero Bathroom Truncation**: Fractional bathroom values (`1.5`, `2.5`, `3.5`) are fully preserved end-to-end without rounding down to integer values, across extractors, pipeline records, database schema, and public rendering.
- **Pipeline Publish Full Fidelity**: `pipeline_publish` database function now transfers photos directly to `public.property_photos` with display ordering, and transfers `flooring`, `total_bathrooms`, and `original_description` into `public.properties`.
- **Public Display Resilience**: `js/property.js` safely normalizes amenities, appliances, flooring, and utilities into robust arrays regardless of incoming format (array, string, JSON).

## [v18.0.13] - 2026-09-29
### Invitation Homes Live Routes & Progress Residential AEM Reliability
- **Invitation Homes activation**: Added the current `/houses-for-rent/...` listing route to the canonical extractor, content-script widget detection, and popup supported-listing status so the Save to Pipeline action appears on live listings.
- **Progress Residential AEM hardening**: Recognize the current property-details container, rent values embedded in image alt text, query-string listing URLs, and the rendered AEM gallery so live listings retain their ID, rent, facts, and photos.
- **Platform compatibility**: Synchronized Chromium and Orion/Safari packages across Zillow, Realtor.com, Apartments.com, Redfin, Opendoor, Progress Residential, CJ Real Estate, and Invitation Homes.
- **Release validation**: Rebuilt both downloadable archives and added regression coverage for the current Invitation Homes route and live Progress Residential AEM markup.

## [v18.0.12] - 2026-09-29
### Exact Photo Totals & Same-Tab Listing Refresh Safety
- **Exact Photo Display**: Replaced the ambiguous thumbnail `+N` remainder with the complete detected photo total, so the current listing's image count is clear.
- **Opendoor Accuracy**: Prefer hydrated listing and rendered gallery photos over page-wide recommendation preloads, preventing unrelated assets from inflating listings to the 50-photo cap.
- **Invitation Homes Coverage**: Preserve the final property identifier on nested `/homes-for-rent/...` routes and expose Invitation Homes in the extension popup's supported-listing check.
- **Progress Residential Coverage**: Supplement hydrated property data with the rendered gallery when image hydration is delayed, and recognize current `property-details` routes.
- **Same-Tab Safety**: Re-extract before saving and invalidate pending refreshes on navigation so a stale widget cannot save the previously open property.
- **Release Validation**: Rebuilt synchronized Chromium and Orion packages with extractor regression coverage for nested Invitation Homes routes and Opendoor recommendation-photo filtering.

## [v18.0.11] - 2026-09-29
### Fast Pipeline Saves & SPA Listing Refresh Reliability
- **Fast Acknowledgement**: Pipeline imports now return immediately after the property insert while Edge Runtime background work handles ImageKit photo processing and records explicit upload failures.
- **Lower Save Latency**: Folder responses use the extension’s selected folder name and skip two nonessential count/name reads; the extension no longer starts a duplicate client-side photo upload after the server accepts a listing.
- **Batch Reliability**: Offline queued listings flush with bounded parallel workers, coalesce overlapping flush triggers, and preserve per-item retry state.
- **SPA Refreshing**: Chromium and Orion widgets debounce DOM changes, re-extract after hydration, detect listing-data changes, and hook history navigation so new SPA listings refresh without a browser reload.
- **Release Validation**: Rebuilt Chromium and Orion packages with all 25 extractor cases passing.

## [v18.0.10] - 2026-09-29
### Invitation Homes Activation & Progress Residential AEM Detail Hardening
- **Invitation Homes**: Added Chromium and Orion host/content matches plus a dedicated extractor for Invitation Homes property routes, JSON-LD, Svelte-rendered address/spec data, and Cloudinary galleries.
- **Progress Residential**: Added explicit support for current AEM property-detail pages, preserving decimal rents, fractional baths, property IDs, server-rendered specs, and `photos.rentprogress.com` galleries.
- **Shared Builds**: Regenerated Chromium and Orion extractor variants from the canonical source and added fixtures for both live page structures.
- **Release Validation**: Required Invitation Homes matches in both packages and kept archive/version parity checks enabled.

## [v18.0.9] - 2026-09-29
### AppFolio/CJ Domain Activation & Cloudflare Release Artifact Fixes
- **Portal Activation**: Added Chromium and Orion content-script matches for AppFolio and `cjrealestate.com`, and added AppFolio URL dispatch to the canonical CJ Real Estate extractor.
- **Cloudflare Release Paths**: Published extension metadata, update XML, and both Chromium/Orion ZIP packages at the Cloudflare Pages root so the URLs used by the extension and release documentation resolve correctly.
- **Release Validation**: Added coverage for required portal matches, current README versions, and generated `dist/` release artifacts.
- **Extractor Tests**: Added AppFolio detection and payload coverage.

## [v18.0.8] - 2026-09-29
### v18 Package Alignment, Queue Recovery & Release Validation
- **Canonical v18 Packaging**: Chromium and Orion/Safari sources now use one synchronized version and the release script generates both ZIP packages from the current source directories.
- **Legacy Package Cleanup**: The root and `dist/` manifest copies are synchronized to the current v18 release instead of advertising the retired v2 package.
- **Portal Status Alignment**: The popup now recognizes Opendoor, Progress Residential, and CJ Real Estate in addition to the original four portals.
- **Queue Recovery**: Offline queue items retain retry counts and the latest failure reason, and users can export the queue for recovery before retrying.
- **Payload Guardrails**: Oversized listing payloads are rejected before upload with a visible error.
- **Permission Reduction**: Removed unused `downloads` and `alarms` permissions; direct photo fallback fetches do not send browser credentials.
- **Build Validation**: Added package validation for manifest versions, required files, generated extractor parity, JavaScript syntax, ZIP contents, and the 20-case extractor suite.

---

## [v18.0.0] - 2026-09-21
### Universal Static Zip Serving, Dual Direct REST Ingestion & Opendoor/Progress Residential Hardening
- **Universal Static Zip Serving**: Configured server with direct MIME mapping and root-level fallback to serve `choice-properties-extension.zip` directly from development and preview URLs (`/choice-properties-extension.zip`), eliminating stale CDN cached v15 downloads.
- **Opendoor Multi-Pattern URL & DOM Scanner**: Upgraded Opendoor detection to support `/properties/`, `/homes/`, and address-slug formats; enriched DOM query selectors for SPA client-side rendering with automatic retry and script tag asset extraction.
- **Progress Residential Direct REST Pipeline Ingestion**: Completely bypassed Edge Function "unsupported source" limitation for `progress_residential` by adding direct Supabase REST API insertion (`/rest/v1/pipeline_properties`) with automatic duplicate detection, target folder assignment, and background photo upload.
- **Automated Root & Dist Package Synchronization**: Enhanced `scripts/sync-and-bump-extension.mjs` to continuously package and synchronize `choice-properties-extension.zip` across `public/`, `./`, and `dist/` directories.
- **Test Suite Verification**: Verified 20/20 automated extractor test cases passing across all 7 supported portals.

---

## [v17.0.0] - 2026-09-20
### Universal Fallback Engine & Deep Opendoor/Progress Residential Ingestion
- **Opendoor Address Slug Parser**: Implemented resilient regex parser extracting street, city, state, and ZIP from Opendoor URL slugs (`/properties/street-city-OH-43229/...`) to guarantee 100% extraction even if DOM rendering is deferred or lazy.
- **Deep Script Tag Photo Scanners**: Added full-document script tag scanners across Opendoor and Progress Residential pages to capture high-res Cloudinary, S3, Fastly, and CDN gallery photos directly from hydrated states.
- **Direct Supabase REST Dual-Save Fallback**: If the Edge function is unreachable or returns a transient error/unsupported source response, the extension automatically falls back to direct Supabase REST API insertion (`/rest/v1/pipeline_properties`), assigns the target folder, and triggers photo upload with zero disruption to the user.
- **Folder List Fallback**: Extension folder dropdown query falls back directly to Supabase REST (`/rest/v1/pipeline_folders`) if Edge API is unavailable.
- **Repackaged Distribution Zip**: Compiled and repackaged `choice-properties-extension.zip` v17.0.0 with synced test suite passing (20/20 test cases).

---

## [v16.0.0] - 2026-09-20
### Opendoor Deep Extraction & Edge Quality Ingestion Fix
- **Deep React Query & DOM Scraper**: Added deep traversal for Opendoor's Next.js dehydrated query cache (`dehydratedState.queries`) alongside comprehensive DOM fallbacks for address, rent, beds, baths, sqft, and high-resolution photo galleries.
- **JSON-LD Place / Area Search Filter**: Strengthened JSON-LD parsers to reject generic `@type: "Place"` / city-level items that lacked street addresses or offers, preventing search result pages from overriding specific property data.
- **Edge Function Portal Support**: Updated `normalizeSource` in `receive-pipeline-import` and `pipeline-record.ts` to fully support `opendoor`, `progress_residential`, and `cj_real_estate` imports.
- **Synchronized Artifacts & Build**: Freshly compiled all 3 extractor bundles (`chrome-extension`, `.pages-orion`, `supabase/functions`) and repackaged distribution zip `choice-properties-extension.zip` v16.0.0 (20/20 test cases passing).

---

## [v15.0.0] - 2026-09-20
### Policy & Package Alignment Update
- **Deposit & Badge Policy Alignment**: Aligned client ingestion standards with platform rules (hidden security deposit from display, removed "Just listed" freshness badges).
- **Repackaged Distribution Zip**: Compiled and repackaged `choice-properties-extension.zip` v15.0.0 with synced test suite passing (20/20 test cases).
- **Edge & Content Scripts Synchronized**: All extractor variants (`chrome-extension`, `.pages-orion`, `supabase/functions`) compiled and verified.

---

## [v14.0.0] - 2026-09-20
### Opendoor Sale-to-Rent Conversion & For-Sale Stripping Engine
- **Opendoor For-Sale Jargon Stripper**: Integrated comprehensive regex stripping for mortgage, buyer financing, escrow, closing costs, earnest money, investor/ARV tags, open house announcements, and Opendoor broker assurances.
- **Dual-Field Context Preservation**: Captures immutable `original_description` while providing a 100% rental-cleaned `description` field for pipeline staging.
- **Canonical Rental Rules Enforcement**: Automatically applies $50 application fee, 1x rent security deposit (in DB, stripped from descriptions), pet-friendly default (`pets_allowed: true`), and omits lease terms across all Opendoor ingestion points.
- **Synced Extractor Variants**: Rebuilt and tested all extractor targets (`chrome-extension`, `.pages-orion`, `supabase/functions`) passing 20/20 test cases.

---

## [v13.0.1] - 2026-09-20
### Dual-Field Ingestion & Context Preservation
- **Original Description Ingestion**: Added explicit `original_description` capture across all 7 supported platform extractors (`Zillow`, `Realtor`, `Apartments.com`, `Redfin`, `Opendoor`, `Progress Residential`, `CJ Real Estate`) in `src/extractors/shared-extractors.js`.
- **Pipeline Edge Function Payload Alignment**: Ingests raw unedited listing text into both `original_description` and `description` upon initial extraction so downstream AI enrichment never loses original context.

---

## [v13.0.0] - 2026-09-20
### High-Performance Engine & Smart Pre-Flight HUD
- **0ms Instant SPA Mount**: Replaced polling with `History.pushState` / `History.replaceState` hooks and MutationObserver for instantaneous 0ms widget mounting when browsing listings on single-page applications (Zillow, Realtor, Redfin).
- **In-Memory & LocalStorage Folder Cache**: Target folder dropdown now loads instantly with zero network delay using background cached folders, and automatically revalidates in the background.
- **Smart Pre-Flight HUD**:
  - Live photo quality indicators (Green if $\ge 6$, Red warning if $< 6$).
  - Mini photo preview ribbon showing the first 5 high-res extracted thumbnails with full count.
  - Verified architectural classification badge (`DUPLEX`, `SINGLE_FAMILY`, etc.).
  - Real-time rent, deposit, app fee, and pet policy breakdown.
- **Global Keyboard Shortcut**: Added `Cmd+Shift+S` / `Ctrl+Shift+S` hotkey to save listings to the pipeline with a single keystroke.
- **Resilient Auto-Retry Background Worker**: Implemented automatic exponential backoff retries on network blips so listings are reliably saved without dropping.
- **Folder Serial Feedback**: Real-time confirmation feedback displays the exact destination folder name and sequential folder item number (`Saved to <Folder Name> (#N)`).

---

## [v12.0.0] - 2026-09-20
### Added
- **Pipeline Source Badges**: Added distinct high-contrast color badges and filter tabs for all 7 supported portals (`Zillow`, `Realtor`, `Opendoor`, `Progress Residential`, `CJ Real Estate`, `Apartments.com`, `Redfin`) in `admin/pipeline.html`.
- **Smart Duplicate Toast**: Re-assigning an already existing pipeline property to a new folder now displays a positive green status toast (`Updated Folder (<folder_name>)`) instead of an ambiguous warning.

---

## [v11.0.0] - 2026-09-20
### Added
- **Target Folder Selection**: Added dynamic folder selection dropdown inside the in-page widget.
- **Dynamic API Sync**: Fetches active pipeline folders from `receive-pipeline-import?action=list_folders` on widget mount.
- **Payload Binding**: Injects `folder_id` into the JSON payload for instant automated staging folder assignment.

---

## [v10.0.0] - 2026-09-20
### Added
- **Expanded Portal Coverage (7 Portals Total)**: Added dedicated extractor modules for:
  - `Opendoor` (Hydrated state & gallery extraction).
  - `Progress Residential` (Corporate single-family rental feed normalization).
  - `CJ Real Estate` (AppFolio/Propertyware syndication engine).
- **Rule 6A Zero Truncation**: Enforced strict fractional bathroom decimal retention (`1.5`, `2.5`, `3.5`) across all extractors.
- **Rule 6B Smart Architectural Classifier**: Auto-classifies attached duplexes/side-by-side units as `DUPLEX`.
- **High-Res Hydration**: Scrapes full-scale 1536px uncropped photography directly from application cache states.

---

## [v9.0.0] - Earlier Build
### Added
- Core 4-portal support (`Zillow`, `Realtor`, `Apartments.com`, `Redfin`).
- In-page injection widget with draggable coordinates and Supabase edge function proxy.
