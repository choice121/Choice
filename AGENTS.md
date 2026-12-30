# Choice Properties — AI Agent Rules & Directives

> ### 🚀 DIRECTIVE 1 — STRICT AUTHENTIC PHYSICAL ADDRESS PROTOCOL (ZERO RELOCATION / ZERO ALIASING)
> **STATUS: PERMANENT PLATFORM POLICY (OWNER DIRECTIVE)**
> 
> 1. **Authentic Real-World Physical Addresses Only**:
>    - Address changing, synthetic relocation, same-block aliasing (+8 offset), cross-city shifting, and multi-city address modification are **PERMANENTLY AND COMPLETELY REMOVED** across the entire project, backend, frontend, admin pipeline UI, and publishing scripts.
>    - Every property published or stored must strictly and solely use its true, authentic physical street address, real city, state, postal ZIP code, and rooftop coordinates as physically located in the real world.
> 2. **Zero Synthetic Address Fabrication**:
>    - Generating synthetic, shifted, or relocated street addresses is strictly prohibited.
>    - All listings retain their genuine, authentic source address and physical location facts without modification.
> 3. **Preserve Authentic Real-World Geocoding**:
>    - Geocoding and coordinates must reflect the actual, physical location of the property parcel and rooftop. Real estate portals and Choice Properties must align with reality.

> ### 🚀 DIRECTIVE 2 — STRICT ORIGINAL IMAGE ORDER & DIRECT SOURCE CDN INGESTION
> 1. **Zero Photo Count Gate (Complete Removal of Photo Count Restrictions Across Entire Project)**:
>    - The photo count gate is **PERMANENTLY AND COMPLETELY REMOVED** across the entire project.
>    - Do NOT consider photo counts when sourcing or scraping: whether 5, 4, or any number of authentic photos are available on the source property, proceed with it and publish immediately.
>    - Never skip, reject, or abort a property due to having fewer than 6 or 8 photos. As long as authentic source photos exist, ingest and publish.
> 2. **Automated Photo Reordering Disabled**:
>    - Automated image reordering (such as shifting exterior photos deeper or promoting interior photos) is **COMPLETELY DISABLED**.
>    - All images must be ordered exactly as they came from the original source feed/listing.
>    - The first image from the source must remain the primary hero cover photo (`display_order: 1` / `is_hero: true`).
> 3. **Direct Source CDN Ingestion (No ImageKit Upload Latency)**:
>    - Ingest high-resolution source CDN photo URLs (Zillow CDN, Opendoor CDN, Realtor CDN) directly into `original_image_urls` and `property_photos`. Do not upload to ImageKit.

> ### ⏸️ DIRECTIVE 4 — VIRTUAL TOUR & VIDEO WALKTHROUGH LINKS [TEMPORARILY DISABLED ON PUBLISH]
> **STATUS: TEMPORARILY DISABLED DURING PUBLISHING (DO NOT DELETE UNDERLYING CODE)**
> - **Drop on Publish**: While `DISABLE_TOUR_AND_VIDEO_LINKS_ON_PUBLISH = true` (see `scripts/engine/enrichment.mjs`, `scripts/publish-universal-batch.mjs`, and `js/admin/pipeline.js`), **all property publishing workflows MUST drop `virtual_tour_url` and `videos`** (store `null` on newly published `public.properties` rows).
> - **Do NOT Remove Code or Schema**: Never delete virtual tour or video extraction in scrapers/extension extractors, `pipeline.pipeline_properties` columns, sanitization filters (`isBrandedThirdPartyTour`), or frontend tour/video UI (`js/property.js`, `js/card-builder.js`, `js/listings.js`). Keep all of it intact and disabled only at publish time so the owner can re-enable it later by flipping the flag to `false`.

> ### 🔒 DIRECTIVE 5 — STRICT MAIN-ONLY BRANCH POLICY (ZERO NEW BRANCHES)
> **STATUS: PERMANENT REPOSITORY POLICY (ENFORCED BY GITHUB RULESET + CI)**
> - **All changes go directly to `main` only.**
> - AI agents and contributors must **never** create, push, or propose new Git branches (e.g., `feature/*`, `fix/*`, `agent/*`, `phase-*`, `master`).
> - Enforced technically via GitHub Repository Ruleset (`main-only-lock`) blocking creation of all refs except `refs/heads/main`, blocking deletion/force-push on `main`, and `.github/workflows/main-only-guard.yml`.

---

## 1. Non-Negotiable Platform Invariants & Content Cleanup
Every property across the database, pipeline, and public site must adhere to these absolute rules:

- **Application Fee ($50 Per Applicant — Never Waived · Structured UI Only)**: Every property strictly uses the standard `$50` application fee per applicant (`application_fee: 50`, **NEVER waived** on any property — `'waived'` is disallowed and normalized back to `'structured_only'`). **NEVER mention the application fee inside listing descriptions**. Display it cleanly only in the structured Pricing / Move-In box (separate from Move-In Total), Requirements card, and Apply note (`structured_only` | `hidden` | `coordinator_disclosed`).
- **No Pet Information Display**: Pet information, pet policies, and pet deposits are completely removed from property details pages, overview cards, and descriptions (`pets_allowed: null`, `pet_types_allowed: null`, `pet_deposit: null`). Never display pet policies on property pages.
- **Flexible Security Deposits & Move-In Incentives**: Respect structured `deposit_policy` (`one_month_rent`, `fixed_amount` such as `$500` or `$1,000`, `half_month_rent`, `zero_deposit` / `$0`, `installment_split`, `deposit_alternative`) and `move_in_special_config` (only assign `waived_admin_fee` when `admin_fee > 0` on that property). Never overwrite an explicit `$0` or custom deposit back to `monthly_rent` (including during dual-listed live-rent verification). Keep listings believable by pairing at most **1 primary financial benefit + 1 flexibility benefit** (enforced as a hard blocker in `checkTermsConflicts`).
- **Structured Lease Terms & Screening Policies**: Use `lease_terms`, `minimum_lease_months`, `lease_term_options`, and `screening_policy` internally via `POLICY_REGISTRY` / `assignBatchRotation` (`default` | `eviction_friendly` | `low_upfront` | `simpler_upkeep`), `client_terms_profiles` (flexible presets only — no `standard_qualified`), batch `task_config.client_cue`, and per-share `client_overrides`. **Never render** second-chance notices, eviction badges, promo banners, `benefit_summary`, `move_in_special` chips/rows, `conditional_approval_note`, `holding_deposit_window_hours`, `background_check_note`, or `supplemental_options` on property cards or property detail UI boxes — keep any approved flexibility or move-in benefit stated **short, straight, and professionally inside the listing description only**. **Eviction / second-chance / broken-lease policies are STRICTLY OPT-IN ONLY** — omit them on all default batches and never mention them unless the operator explicitly requests `eviction_friendly` for that specific batch. Do NOT mention housing vouchers anywhere in UI, presets, or docs.
- **Utilities in Descriptions Only (No Separate Utilities UI)**: Do **not** render a separate Utilities & Services section, paid-by table, or utility rows (`Electric Service`, `Gas Service`, `Water Supply`, `Sewer / Septic`) on property detail pages. When verified utility responsibility or included-utility details are available in the source listing, write them directly inside the property description (never invent unconfirmed utilities).
- **No Available Date / Move-In Display or Tables**: Available dates, availability tables ("Available From"), move-in dates, and move-in status are completely removed from all property pages, overview cards, sidebar tables, and descriptions (`strip_availability_from_description`). Never display available dates or move-in timelines.
- **No Smoking Policy**: Smoking policies and smoking tabs are removed from property details pages. Never display smoking policies on property pages.
- **Third-Party Sanitization**: Strip all broker contacts, agent phone numbers, MLS cross-links, portal URLs, external showing links, and tour/showing language. Replace management references with Choice Properties.

---

## 2. Property Precision & Architectural Classification Standards

### A. Bathroom Extraction & Decimal Precision (Zero Truncation)
- Fractional bathroom counts (`1.5`, `2.5`, `3.5`) must never be rounded down or truncated to integers.
- Scrapers and enrichment engines must deep-parse both structured fields and narrative text. If the source mentions a half-bath, powder room, or 2.5 baths, the database must strictly store `bathrooms: 2.5` and `half_bathrooms: 1`.

### B. Architectural Property Classification
Physical structural reality takes precedence over MLS portal defaults:
- **DUPLEX**: Any half-duplex, duplex unit, 1/2 duplex, or attached two-unit property.
- **TOWNHOUSE**: Any attached multi-story townhome or rowhouse.
- **SINGLE_FAMILY**: Standalone, detached single-family houses with independent parcel footprints.
- **APARTMENT**: Multi-family apartment complex units.

### C. Standardized Short Property Titles
- Titles in `properties.title` and `pipeline_properties.title` must strictly follow the clean address standard:
  `{Street Address}, {City}, {State} {Zip}` (e.g., `608 Maple Ave, Yukon, OK 73099`).
- Avoid marketing fluff or redundant spec prefixes in titles (specs are rendered in dedicated badges).

---

## 3. Manual AI-Written Unique Description Protocol & Non-Contradiction Guard
- **Preserve `original_description` Untouched**: Always keep the authentic scraped source text stored in `original_description` as the permanent source-of-truth snapshot.
- **Write Unique Manual Prose (No Auto-Rewriter / No Templates)**: For `description_mode: 'manual_rewrite'`, the publishing AI writes a fresh, natural, property-specific description grounded in the real listing facts and neighborhood details — never an inbuilt template or repetitive batch copy.
- **Zero Application Fee in Descriptions**: Never put `$50` / `$59` / `"Application Fee: ..."` inside listing descriptions.
- **Leak & Contradiction Scrubbing**:
  - Strip external broker/agent phone numbers, personal emails, portal URLs (Zillow, Apartments.com, TurboTenant, etc.), MLS tags, `"private placement"` labels, and payment-scam keywords.
  - Validate with `receive-pipeline-import` `action: "validate_manual_description"` and `action: "check_terms_conflicts"` before publishing so descriptions never contradict deposit policy (`$0` vs 1-month), W/D hookups vs included machines, HOA 12-month minimums, or screening policy.

---

## 4. Post-Publishing Mandatory AI Response Formats

### Standard Public Listings Response Format:
After publishing properties to the live site, the AI assistant MUST output the published property link(s) in this exact sequential format:

1. 608 Maple Ave, Yukon, OK 73099 ($1,595/mo | 3 Bed / 2.5 Bath) — https://choice-properties-site.pages.dev/property.html?id=f0470af2-573a-4b58-89d1-a1775ced83f1
2. 7400 Melrose Ln, Oklahoma City, OK 73127 ($1,750/mo | 4 Bed / 2.5 Bath) — https://choice-properties-site.pages.dev/property.html?id=a443c7da-59c9-4d0c-919b-f5f56d502ede

**Template:**
`{n}. {Address}, {City}, {State} {Zip} (${Rent}/mo | {Beds} Bed / {Baths} Bath) — https://choice-properties-site.pages.dev/property.html?id={property_id}`

### Client Multi-Property Magic Link Workflow (Section 3B):
When the user asks to create a **Client Multi-Property Magic Link** or publish listings so they **"do not appear on the public page"**:
1. **Private Placement Shield**: Store properties with `status: 'private_placement'` in `public.properties`. Because public browse queries strictly `status = 'active'`, private placement listings are completely hidden from public search, browse, and indexing.
2. **Generate Token & Share**: Create a 32-byte URL-safe base64 token, store its SHA-256 hash in `public.property_shares` (90-day expiry), and insert rows into `public.property_share_properties`.
3. **Single Master Magic Link Response (Strict Concise Output)**: Output **ONLY** the single master `#share={token}` link followed by counts per property type (omit zero counts; no long recap or individual URLs):
   ```text
   https://choice-properties-site.pages.dev/listings.html#share={token}
   Houses: {n} | Townhomes: {n} | Duplexes: {n} | Apartments: {n}
   ```
4. **No Private Placement Badges**: Listings must look 100% standard to clients. Do NOT display "Private Placement" badges, banners, or labels anywhere on cards or detail pages.

---

## 5. Private Placement Architecture & Privacy Protocols
- **Anti-Google Lens Shield**: The gallery main image is covered by `.mosaic-touch-shield` with `-webkit-touch-callout: none !important;` to prevent mobile users from triggering "Search with Google Lens" or "Save Image". Subtle micro-filters disrupt automated image-hash match bots. Right-click context menus are disabled on galleries.
- **Soft Spec Rounding**: Square footage may be rounded to the nearest 25 or 50 sqft (e.g. `1,438` → `~1,450 sqft`) to eliminate exact mathematical fingerprint searches.
- **Unlisted Status Isolation**: Listings with `status: 'private_placement'` are only accessible via validated share tokens (`#share={token}`) or direct authorized admin sessions.

---

## 6. Mandatory Browser Extension Versioning & Sync Protocol
Any future AI agent modifying the Chrome Extension (`chrome-extension/`, `.pages-orion/`, `src/extractors/`, `supabase/functions/receive-pipeline-import/`) MUST adhere to:
1. **Never Make Silent Edits**: Whenever ANY file or extractor in the extension is modified, bump the semantic version (e.g., `v18.0.0` ➔ `v19.0.0`).
2. **Execute Automated Sync & Package Script**: You MUST run:
   ```bash
   node scripts/sync-and-bump-extension.mjs
   ```
   This compiles all extractor variants, updates `manifest.json`, `extension-meta.json`, `public/extension-updates.xml`, repackages `public/choice-properties-extension.zip`, and runs the automated extractor test suite (`20/20 test cases`).
3. **Documentation**: Record every version bump in `chrome-extension/README.md` and `docs/EXTENSION_CHANGELOG.md`.

---

## 🚀 DIRECTIVE 3 — LIVE SERVER HEARTBEAT & VERSION INDICATOR PROTOCOL
Any future AI agent making changes to backend API routes (`serve.js`, `lib/assistant-router.js`, `lib/inquiry-assistant-engine.mjs`) MUST adhere to:
1. **Never Assume Deployment State**: Always maintain and respect the live heartbeat endpoint (`GET /api/assistant/version`) and the visual version indicator banners in the admin/setup consoles (`/admin/mobile-setup.html`, `/admin/inquiry-assistant.html`).
2. **Version Bumping & Verification**: When modifying backend logic or AI prompts, update the version string in `lib/assistant-router.js` (e.g. `v2.5.0` ➔ `v2.6.0`), run `compile_applet`, run test suites (`node scripts/test-inquiry-assistant.mjs && node scripts/test-mobile-assistant.mjs`), and verify the heartbeat indicator.

---

## 7. Quality Audit & Automated Workflow
Every property follows this complete lifecycle:
**Scrape → Census Verify → Deduplicate → Basic Privacy Clean → Process Images → Synchronize Data → Validate → Publish**

- **Source of Truth**: Keep `original_description` and `source_commercial_facts` intact; apply the **4-Level Utility Truth Rule** (`confirmed`, `standard_default`, `batch_override`, `confirm_in_lease`) and **never invent** `gas`, `heating_fuel`, `septic_service`, `well_water`, `valet_trash`, `stormwater_drainage`, `rbp_tech_package`, `hoa`, or `pool_maintenance`.
- **Final Pre-Publishing Audit**: Verify clean `$50` fee positioning (structured UI only, absent from description), aligned `deposit_policy` / `move_in_special_config` / `screening_policy` / `lease_term_options`, no available dates, zero description/source contradictions, strict original photo order, decimal bath accuracy, verified Census GPS coordinates, and **`virtual_tour_url: null` / `videos: null`** while `DISABLE_TOUR_AND_VIDEO_LINKS_ON_PUBLISH` is enabled.

---

## 8. Intentional Multi-Client Property Reuse & Non-Strict Duplicate Policy
**STATUS: PERMANENT PLATFORM WORKFLOW (OWNER DIRECTIVE)**

1. **Duplicate Addresses Across Client Placements Are Intentional**:
   - Operators routinely pick any existing property (including already-published `private_placement` or `active` rows) and reuse/adjust its rent, security deposit, fees, requirements, utilities, or terms for a different client.
   - **DO NOT run strict duplicate deletion, deduplication purges, or unique-address constraints** against `public.properties` (especially `status = 'private_placement'`).
2. **Always Join by `property_id`, Never Fuzzy Address Matching**:
   - All downstream workflows (applications, leases, addenda, cost statements, emails, share links) MUST resolve the linked property strictly by `property_id` first. Address matching is only permitted as a legacy fallback when `property_id` is `NULL`.
3. **Recommended Evolution (Planned)**:
   - Prefer moving client-specific overrides (rent, deposit, fees, requirements, utility matrix, notes) into per-share overrides on `public.property_share_properties` referencing a single canonical `properties` row, rather than cloning entire rows when only pricing/terms change.

---

## 9. AI-Agnostic Manual Refill, Evidence Verification & Batch Pricing Protocol
**STATUS: MANDATORY FOR ANY AI PUBLISHING OR ENRICHING PIPELINE BATCHES**

1. **Non-Rigid Maintenance Enrichment & Verification Gate (Never Guess)**:
   - Before publishing any newly imported batch (`publish-batch`), call `receive-pipeline-import` with `action: "get_enrichment_brief"` (`batch_id` or `pipeline_id`).
   - Inspect `original_description`, `maintenance_facts_raw`, `source_raw_summary`, `missing_maintenance_slots`, and `missing_detail_stage` (if `missing_detail_stage: true`, only search-stage data was captured — fetch/verify full listing details first).
   - Call `receive-pipeline-import` with `action: "apply_verified_enrichment"` to supply verified values into `verified_fields`.
   - **Evidence Requirement**: Every `ai_inferred` or `operator_verified` value supplied by AI/automation MUST cite an exact `evidence_quote` (min 4 chars) from `original_description` or `source_raw_summary`. If the source genuinely omits a maintenance slot (e.g., HVAC filter party, lawn care, pest control, water supply), set `status: "unknown_confirm_in_lease"` (or `"confirmed_absent"` when explicitly absent) — NEVER invent facts, and NEVER hard-block publishing because the source lacked text.
   - Do NOT overwrite slots already locked as `operator_verified` unless explicitly authorized by an admin (`force_overwrite_operator: true`).
   - Run `action: "check_terms_conflicts"`, `action: "validate_manual_description"`, and `action: "publish_readiness_check"` before calling `publish-batch`. Respect `deposit_policy`, `move_in_special_config`, `screening_policy`, `application_fee_display` (fee outside descriptions), `utility_matrix` truth tiers, and preserved `original_description`.

2. **Publish-Time Verified Nearby Places (Strict 4-Category Scope)**:
   - `publish-batch` automatically triggers non-blocking `property-location` enrichment (`mode: "publish_enrich"`) on BOTH public (`active`) and private (`private_placement`) publishes, cached by ~0.5-mile `geo_cell`.
   - Google Maps Places (`apify_google_maps`) is strictly limited to verified ratings and opening hours for **Grocery/Shopping (`shopping`), Hospitals/Healthcare (`healthcare`), Schools (`school`), and Public Transit (`transit`)**, with Geoapify as baseline/fallback (`maxReviews: 0`, zero leasing-office verification or review scraping).

3. **Dual-Listed Properties (`FOR_SALE` + Rental Signal)**:
   - Never silently drop a property just because its source card carried a `FOR_SALE` signal alongside a rental cue. Save it flagged `is_dual_listed: true` / `rental_eligibility_status: "dual_listed_verify_rent"`.
   - At publish time, `publish-batch` checks live Zillow `FOR_RENT` pricing (direct HTML check + Apify detail fallback) and resolves verified `monthly_rent` + `original_monthly_rent` before publishing.

4. **Batch-Scoped Structured Pricing Adjustment (Opt-In Only)**:
   - Do NOT alter scraped rents on normal batches (`pricing_task_required` unset/false).
   - ONLY when the operator explicitly asks an AI to adjust pricing into a target range for a particular batch, register `task_config.pricing_task_required: true` with explicit `pricing_rules` (`target_min`, `target_max`, anchored on `original_monthly_rent` via `pricing-engine.ts`), NEVER via arbitrary or generic overrides. Passing `enforce_pricing` without explicit `pricing_rules` returns `400 pricing_clarification_required`.

5. **Policy Registry (`2026-12-29.v2`), Rotation Engine & Zero Silent Override Rule**:
   - All batch enrichment and publishing workflows MUST follow `POLICY_REGISTRY` (`supabase/functions/_shared/terms-policy.ts`, versioned) and never silently override:
     - Non-waivable `$50` application fee per applicant (`application_fee = 50`, `'waived'` disallowed, strictly structured UI only).
     - Eviction / second-chance / broken-lease opt-in-only gate (strictly omitted unless `task_config.client_cue === 'eviction_friendly'`).
     - **Second-Chance (`eviction_friendly`) Rules**: Never clutter property cards or detail UI panels with `conditional_approval_note`, `holding_deposit_window_hours`, `background_check_note`, `supplemental_options`, `benefit_summary`, or promo banners (`projectClientSafeProperty` and frontend templates keep cards and detail UI clean). On opted-in `eviction_friendly` batches ONLY, state second-chance / eviction-friendly eligibility and any approved move-in benefit **shortly, clearly, and professionally inside the description only** using rotated wording per property (never `"conditional approval"` or `"guaranteed approval"`). If `original_description` explicitly says `"no evictions"` / `"no broken leases"`, `checkTermsConflicts` **blocks** (`eviction_source_conflict_review_required`) — NEVER disguise or rephrase around a real source rejection rule; confirm an authorized exception or swap the property out.
     - Richer 4-part description bands (`135–165`, `170–210`, `215–255` words) covering home/layout, verified appliances/parking/laundry, honest utilities/upkeep, and verified nearby anchors (`shopping`, `healthcare`, `school`, `transit`). Prefer authorized `utility_credit` when metered utilities are tenant-paid on Zillow rather than contradicting billing setup.
     - Deterministic rotation (`assignBatchRotation`) using `client_cue` (`default` | `eviction_friendly` | `low_upfront` | `simpler_upkeep`), max 1 financial + 1 flexibility benefit, `waived_admin_fee` only when `admin_fee > 0`, HOA 12-month minimum respect, and immutable `policy_snapshot` logged on `publish-batch`.
     - Validated `laundry_type` (`In Unit` | `Hookups` | `On-Site Laundry` | `null` only — never forced/guessed).
