# Choice Properties — Universal Chrome Extension (v42.3.0)

A browser extension that allows Choice Properties agents to save rental listings directly from **8 major rental portals** into the Choice Properties staging pipeline with 1 click.

---

## Supported Portals (8 Total)

| Platform | URL Patterns Supported | Extraction Method |
| :--- | :--- | :--- |
| **Zillow** | `zillow.com/homedetails/*`, `zillow.com/b/*`, search grids (`zillow.com/*/rentals/`, `zillow.com/homes/*`), & Favorites (`zillow.com/myzillow/favorites`, `/saved-homes`, `/lists`) | `__NEXT_DATA__` + `gdpClientCache` + Silent 4-Tier HDP Card Hydration + Adaptive Micro-Batching + JSON-LD |
| **Realtor.com** | `realtor.com/realestateandhomes-detail/*` | `__NEXT_DATA__` (`pageProps.initialState`) |
| **Apartments.com** | `apartments.com/*` | Microdata / JSON-LD + Dynamic DOM Table |
| **Redfin** | `redfin.com/*` | `__NEXT_DATA__` + `reactServerState` |
| **Opendoor** | `opendoor.com/properties/*`, `opendoor.com/homes/*` | React Query Dehydrated State + Script Scanner + Slug Parser + DOM |
| **Progress Residential** | `rentprogress.com/houses-for-rent/*`, `rentprogress.com/homes/*` | Hydrated State (`pageProps.property`) + Script Scanner + Fastly CDN |
| **CJ Real Estate** | `cjproperties.org/*`, `cjrealestate.com/*`, `appfolio.com/*` | AppFolio Schema + high-res s3 galleries |
| **Invitation Homes** | `invitationhomes.com/property/*`, `invitationhomes.com/homes-for-rent/*` | JSON-LD + server-rendered Svelte DOM |

---

## Features

- **Verified Clear Favorites, Background Alarm & Scoped Auto-Queue (v42.3.0)**: Keeps saving strictly intentional via property-card **`+ Save`** and Favorites **`Save All`** (no Auto-Save on Heart/Favorite). Strictly verifies Zillow unheart API responses and real DOM state changes before hiding cards or claiming `0 left on Zillow`, adds a dedicated **`Retry Clear`** panel with `cp_failed_unhearts` persistence (zero silent drops), adds a repeating 3-minute desktop `chrome.alarms` worker (`"alarms"` permission) draining queued saves, pending unhearts, and Companion jobs automatically with zero config, and auto-queues **only** `missing_detail_stage` / `is_dual_listed` Zillow imports server-side (never altering rents, never overwriting `operator_verified`, never auto-publishing).
- **Passive GraphQL Query-Hash Learning & Browser Companion Worker (v42.2.0)**: Passively captures live persisted GraphQL query hashes across Zillow (plus cross-portal detail JSON on Redfin, Realtor, Apartments, and Opendoor) without touching cookies, and adds an optional popup-controlled **Companion queue worker** consuming `pipeline.browser_companion_jobs` queued from `/admin/pipeline.html`. See [`docs/AUTHENTICATED_SCRAPING_AND_DATA_DISTRIBUTION.md`](../docs/AUTHENTICATED_SCRAPING_AND_DATA_DISTRIBUTION.md).
- **Fragmented Zillow Floor-Plan Merging (v42.1.0)**: Non-destructively merges fragmented Zillow floor-plan and unit-option cards (combining named price-only fragments with matching size-only fragments for the same bed/bath counts) while preserving structured floor-plan image/PDF URLs and all `v42` maintenance, HOA, dual-listed, and canonical utility-matrix fields.
- **Canonical Utility Matrix, Raw Prefix Cleanup & Minimal Invariant Scrubbing (v41.0.0)**: Emits the canonical 13-key `utility_details.utility_matrix` across all 8 portal extractors (`src/extractors/shared-extractors.js`) and server-side Zillow importers (`zillow-extract.ts`, `zillow-url-import.ts`). Strips raw `Heating Features:` / `Cooling Features:` prefixes at extraction time, applies minimal privacy/invariant description scrubbing (`$0`/free application fee normalization, external portal URL removal, expired `10/30/2026` promo removal) while preserving `original_description` verbatim and keeping virtual tour/video extraction intact. Also fixed an undeclared `city` variable in the generated `zillow-extract.ts` module.
- **Mobile-First Performance, Background-Resilient Saves & Auto-Unheart Favorites Clearing (v40.0.0)**: Eliminates iPhone/Orion scrolling lag via Lite Mode CSS containment (`backdrop-filter: none`, `transition: none`), lazy thumbnail stripping, memoized Zillow cache parsing, zero-allocation `MutationObserver` filtering, and cached card positioning. Persists active detail and batch save jobs in `chrome.storage.local` (`cp_bg_jobs`, `cp_pending_unhearts`) inside the service worker so saves and Zillow unhearting survive closing the tab or backgrounding/closing Orion/Chrome. Automatically unhearts saved listings on Zillow Favorites and clears them immediately from the live page DOM (updating Favorites counters and showing a cleared banner) without refreshing.
- **Multi-Batch Private Placement Reuse & Active-Only Site Guard (v37.0.0)**: One property can now be saved and enriched independently across unlimited regular folders and 4-digit private placement batches without triggering false "Already Published" / "Already on site" blocks; only `status = 'active'` public listings display `✓ Live on Site`.
- **Zero-Tab Zillow Search-Card & Favorites Bulk Save (v36.0.0)**: Save directly from Zillow search grids **and** Zillow Favorites / Saved Homes (`/myzillow/favorites`, `/saved-homes`, `/myzillow/lists`, `/favorites`). Detects true Favorites count including off-screen paginated homes (`?p=2..`), injects `+ Save` pills even on cards omitting `data-testid="property-card"`, hydrates full HDP details at adaptive concurrency (`4` desktop / `2` mobile with dynamic backoff), enforces strict lossless HDP quality before saving, flushes micro-batched `import_batch` uploads (`10` items per call) with automatic per-item fallback, and tracks any failed item in an explicit HUD Retry panel so zero properties fail silently.
- **Universal Drag Anywhere on Screen**: Both the listing page widget (expanded header & minimized pill) and the search/Favorites HUD (expanded header & minimized pill) smoothly drag anywhere on desktop (mouse) and mobile (touch) with `localStorage` position persistence and automatic viewport clamping.
- **Instant 0ms SPA Mount**: Detects client-side navigations and transitions immediately without lag.
- **Smart Pre-Flight HUD**:
  - Shows the detected photo count (green badge for 4+ photos, red warning indicator under 4); properties with 4 or more photos resolve cleanly via Tier-1 extraction and save without photo-count blocking.
  - Exact detected photo total shown for the current listing (no ambiguous `+N` remainder).
  - Mini photo thumbnail ribbon for instant visual preview.
  - Detected architectural structure tag (`DUPLEX`, `SINGLE_FAMILY`, etc.) for review.
  - Complete policy overview (Deposit 1x Rent, $50 App Fee).
- **Dual Ingestion & REST Fallback**: Dual-layer saving via Supabase Edge Function with seamless direct REST API fallback to eliminate any "unsupported source" or network interruptions.
- **Compact Folder Pill & Auto-Collapsing Popover**: Minimal 1-line folder pill above the Save button opens an on-demand popover to switch regular folders or `📦 Batch #XXXX` disposable batch folders, or create a new folder directly on Zillow, auto-collapsing immediately once configured.
- **Sticky Default Folder Persistence & Scoped Dedup**: Any folder or 4-digit batch selected automatically becomes the persistent default target for subsequent 1-click "Save to Pipeline" imports until changed, with intra-batch duplicate checking scoped cleanly per active batch or inbox.
- **Global Keyboard Shortcut**: Press `Cmd+Shift+S` (or `Ctrl+Shift+S`) to save immediately from anywhere on the page.
- **Resilient Auto-Retry Background Worker**: Automatically retries with exponential backoff on transient network drops to guarantee zero dropped listings.
- **Rule Compliance Enforced**:
  - **Rule 6A Zero Truncation**: Fractional baths (`1.5`, `2.5`, `3.5`) are never rounded down.
  - **Rule 6B Architectural Classification**: Side-by-side attached units and 1/2 duplexes are auto-classified as `DUPLEX`.
  - **Strict Stripping**: Never outputs lease duration or smoking policies.
- **Direct Edge Ingestion**: Sends data securely to the `receive-pipeline-import` Supabase Edge Function with auto deduplication.
- **SPA Listing Safety**: Re-reads the active listing before saving so replacing a property in the same tab cannot submit the previous property's data.
- **Source-Fact Accuracy**: Zillow estimates are not substituted for asking rent, and unavailable, lease-term, and smoking-policy fields are omitted from imports. Unknown feature facts stay unknown; generic cooling/window units do not imply central air, while explicit "No basement" wording is captured as false.
- **Location Intelligence Integration**: Property pages can load cached, server-side Geoapify nearby places and approximate neighborhood context. Details are documented in [`docs/LOCATION_ENRICHMENT.md`](../docs/LOCATION_ENRICHMENT.md); no school ratings, attendance boundaries, or walk/travel times are inferred.

---

## Installation

### Method A: Install ZIP in Developer Mode
1. Download `choice-properties-extension.zip` from [Choice Properties Site](https://choice-properties-site.pages.dev/choice-properties-extension.zip).
2. Unzip to a local folder.
3. Open Chrome and navigate to `chrome://extensions`.
4. Enable **Developer mode** (top-right toggle).
5. Click **Load unpacked** and select the unzipped `chrome-extension` folder.

---

## Development & Build Workflow

Whenever making modifications to the extension:
1. Edit the source extractor definitions in `src/extractors/shared-extractors.js` or `chrome-extension/content.js`.
2. Run the automated sync and bump tool:
   ```bash
   node scripts/sync-and-bump-extension.mjs
   ```
3. Verify test suite:
   - Compiles all 3 variants (`chrome-extension`, `.pages-orion`, `supabase/functions`).
   - Executes 20 automated test cases.
   - Bumps version and updates `extension-meta.json` and `public/choice-properties-extension.zip`.
4. Record all changes in `docs/EXTENSION_CHANGELOG.md`.
