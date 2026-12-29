# Authenticated Browser Scraping & End-to-End Data Distribution Architecture

> **Version:** Extension `v42.3.0` • Migration `20261227000004_browser_companion_queue.sql`  
> **Scope:** Zillow, Redfin, Realtor.com, Apartments.com, Opendoor, Progress Residential, CJ Real Estate/AppFolio, Invitation Homes

---

## 1. Why Browser-Session Execution Beats Exporting Cookies to Cloud Servers

Portals such as Zillow, Redfin, and Apartments.com bind anti-bot and session cookies (`_px3`, `_pxvid`, etc.) to the browser's residential IP, TLS fingerprint, and short-lived JS telemetry. Exporting cookies into cloud servers or datacenter functions causes immediate `403`s, CAPTCHAs, and expired sessions.

Choice Properties solves this by running authenticated captures **inside the real browser session** (Chrome/Orion extension or optional local persistent-profile Playwright worker) while keeping enrichment, validation, publishing, and legal document generation strictly server-side in Supabase.

---

## 2. The Three Authenticated Scraping Layers

### Layer 1 — Passive Authenticated Network Tap & Query-Hash Auto-Learning
- **Files:** `chrome-extension/zillow-net-tap.js`, `.pages-orion/zillow-net-tap.js`, `src/extractors/shared-card-engine.js`, `chrome-extension/background.js`, `.pages-orion/background.js`
- **What it captures passively (zero extra bot requests):**
  - Full authenticated JSON/GraphQL detail payloads (`ForRentDoubleScroll`, `ForSaleDoubleScroll`, `FullRenderQuery`, `Hdp`, `floorPlans`, `buildingAttributes`, `specialOffers`, `feesAndDues`) cached directly into `hdpCache` for instant zero-tab saves.
  - Cross-portal JSON endpoints (Redfin stingray HDP, Realtor v1 HDP, Apartments.com property service, Opendoor API).
  - Current persisted GraphQL `queryId` / `sha256Hash` values posted to `pipeline.portal_query_hashes` via `receive-pipeline-import` (`action: "upsert_portal_query_hash"`).
  - Verified Zillow unsave request templates (`looksLikeUnsaveRequest` + `isConfirmedUnsaveJson`) — rejecting read-only queries, list-picker ops, and add/save-on mutations.
- **Hard boundary:** Never captures, transmits, or stores cookies or `Authorization` headers. **No Auto-Save on Heart/Favorite** — saving stays strictly intentional via property-card **`+ Save`** and Favorites **`Save All`**.

### Layer 2 — Admin-to-Browser Companion Queue & Scoped Server Auto-Queue
- **Schema:** `pipeline.browser_companion_jobs` (RLS enabled, `service_role` only; unique active index `uq_browser_companion_active_job` on `(job_type, target_url)` while `queued`/`claimed`).
- **Automatic Import Queueing (Strictly Scoped):** Inside `receive-pipeline-import/index.ts`, `maybeAutoQueueCompanionJob()` runs non-blockingly after single and batch imports **only** for Zillow rows flagged `missing_detail_stage` (`hydrate_missing_detail`) or `is_dual_listed` (`verify_dual_listed`). It never alters rents, never overwrites `operator_verified` slots, and never auto-publishes; maintenance enrichment (`apply_verified_enrichment`) and batch pricing (`pricing_rules`) remain strictly manual/opt-in.
- **Edge Function actions (`receive-pipeline-import`):**
  - `queue_missing_detail_jobs` (`mode`: `missing_detail` | `dual_listed` | `both` | `freshness_active`)
  - `enqueue_companion_jobs`, `list_companion_jobs`, `claim_companion_job` (auto-releases stale claims >10 min), `complete_companion_job`, `fail_companion_job` (retries up to `max_attempts`)
  - `upsert_portal_query_hash`, `get_portal_query_hashes`
- **Admin UI:** `/admin/pipeline.html` → **⚡ Companion** button opens the live queue modal to queue missing-detail hydrations, dual-listed rent verifications, or active-listing freshness rechecks and inspect job status/results.
- **Extension worker (`"alarms"` permission):** Toggle **Companion queue worker** in the extension popup (default `ON` on desktop Chrome, `OFF` on mobile Orion). A repeating 3-minute desktop `chrome.alarms` timer (`cp_companion_tick`) automatically drains the offline save queue, background jobs, pending unhearts, and Companion Queue jobs (one job at a time, 60s throttle) using the real residential browser session — zero configuration or local home worker required.

### Layer 3 — Optional 24/7 Local Persistent-Profile Playwright Worker
- **File:** `scripts/local-browser-worker.mjs`
- Runs on a home machine or Mac Mini using a **dedicated local Chrome profile** (cookies never leave disk).
- Usage:
  ```bash
  CP_IMPORT_URL=https://tlfmwetmhthpyrytrcfo.supabase.co/functions/v1/receive-pipeline-import \
  CP_IMPORT_SECRET=<secret> \
  CP_PROFILE_DIR=$HOME/.choice-browser-profile \
  node scripts/local-browser-worker.mjs [--once] [--headless] [--poll-ms=20000]
  ```
- First run **without** `--headless` to sign into a dedicated browsing account; afterwards it polls `pipeline.browser_companion_jobs` at conservative human-like pacing (`2.5–8.5s` pauses), captures live GraphQL JSON + query hashes, and submits lossless updates to `receive-pipeline-import`.
- Keep Apify (`apify-scrape-worker`) strictly as a bulk cold-discovery or offline fallback.

---

## 3. Scraped Data Distribution Matrix (Never Overuse, Never Leak)

Every scraped field has **one clear purpose** across the lifecycle. Internal provenance and raw scrapes must never bleed into client views, applications, or leases.

| Field Group | Pipeline (Internal) | Public / Share Property Page | Application (`apply/`) | Screening & Approval | Lease (`lease-context.ts`) | Move-In / Tenant Portal |
|---|---|---|---|---|---|---|
| **Core identity** (`address`, `city`, `state`, `zip`, `unit_number`, `lat`/`lng`) | Authentic only (Directive 1) | Shown (exact real address) | Pre-filled read-only | Used for verification & state law | Legal premises + `unit_number` | Inspection & maintenance address |
| **Pricing** (`monthly_rent`, `security_deposit`, `application_fee`) | Validated & batch-scoped | Structured Pricing box (`$50` fee never in prose) | Frozen snapshot at start | Affordability ratio check | Legal rent, deposit, itemized move-in table | Ledger & receipt basis |
| **Approved terms** (`deposit_policy`, `move_in_special_config`, `screening_policy`, `lease_term_options`) | Configured via `terms_policy` / overrides | Rendered cleanly (max 1 primary + 1 flexibility benefit) | Displayed & acknowledged | Guides approval criteria | `approved_move_in_credit_note` (approved only) | Executed terms summary |
| **Specs & layout** (`bedrooms`, `bathrooms` decimal, `square_footage`, `floor_plans`) | Full decimal precision (`2.5`) | Badges + floor-plan picker | Selected `floor_plan_name` | Household occupancy check | `floor_plan_name` (if selected) | Unit reference |
| **Parking & EV** (`garage_spaces`, `parking`, `ev_charging`) | Structured | Shown in Features | Optional vehicle/parking note | — | `parking_summary` | Move-in parking / keys checklist |
| **Utilities & Home Systems** (`utility_matrix` 13-key, `maintenance_profile`) | Evidence-quoted or `unknown_confirm_in_lease` | Sanitized matrix & summary (no `*.source` / quotes) | Utility awareness acknowledgment | — | `utility_table_*`, `maintenance_schedule_*`, HVAC/lawn/pest/appliance/HOA/RBP/safety clauses | Maintenance schedule & inspection checklist |
| **HOA** (`hoa_fee`, sanitized `hoa_fee_frequency`, coverage) | Dollar-corrupted frequencies rejected | Displayed only when verified | — | — | `hoa_maintenance_clause` | Tenant HOA compliance |
| **Photos & order** (`original_image_urls`, `property_photos`) | Strict source order, direct CDN (Directive 2) | Gallery (anti-Lens shield on private shares) | Thumbnail only | — | Excluded | Move-in comparison baseline |
| **Virtual tours & videos** | Extracted & stored | Dropped on publish while `DISABLE_TOUR_AND_VIDEO_LINKS_ON_PUBLISH = true` | Excluded | Excluded | Excluded | Excluded |
| **Nearby places** (`property_location_intelligence`) | Cached 0.5-mi `geo_cell` (4 categories + parks) | Nearby section only | Excluded | Excluded | **Excluded** (never in lease) | Optional neighborhood card |
| **Descriptions** (`original_description`, scrubbed `description`) | Verbatim preserved; minimal scrub | Scrubbed authentic text (no `$50` fee / deposit / portal links / dates) | Excluded | Excluded | **Excluded** (never copy marketing prose into legal leases) | Excluded |
| **Strictly Internal Only** (`original_monthly_rent`, `source_url`, `source_raw_payload`, `agent_name`, `broker_name`, `attributionInfo`, `price_history`, `tax_history`, `verification_summary`, `field_provenance`, `*.source`, `portal_query_hashes`) | Stored for audit, drift, pricing anchor & dedup | **NEVER exposed** | **NEVER exposed** | Admin-only review | **Actively stripped** inside `lease-context.ts` | **NEVER exposed** |

---

## 4. Key Principles to Keep the System Clean Going Forward
1. **Use each fact only where it changes a decision:** e.g., `maintenance_profile` drives tenant upkeep clarity in the lease; `price_history`/`tax_history` stay internal for pricing sanity checks; `school_district` stays on the discovery page only.
2. **Never turn raw marketing text into legal clauses:** Only approved structured fields (`maintenance_profile`, `utility_matrix`, `deposit_policy`, `approved_move_in_credit_note`) enter `lease-context.ts`.
3. **Never expose provenance or scraping mechanics:** `detectLeakedInternalStrings()` (batch verifier) and `lease-context.ts` stripping act as dual safety nets.
4. **Keep platform invariants intact:** Authentic physical addresses, original photo order, zero photo count gate, direct CDN ingestion, and strict `main`-only Git workflow.
