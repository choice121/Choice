# Choice Properties — Pipeline, Enrichment & Publishing Architecture & Changelog

This document outlines the architectural improvements, automated verification gates, and operational workflows deployed across the Choice Properties platform and Chrome/Orion extensions (`v42.0.0`).

---

## 1. Extension Ingestion & Deep Detail Extraction (`v42.0.0`)
- **Zero Photo Count Gates**: All photo count restrictions are permanently removed. Any listing with authentic photos is ingested immediately.
- **Direct CDN Ingestion**: High-resolution CDN photo URLs (Zillow, Opendoor, Realtor) are ingested directly into `original_image_urls` and `property_photos` without ImageKit latency.
- **Original Description Preservation**: Authentic listing descriptions are preserved word-for-word, stripped of external broker phone numbers, portal URLs, and deposit clauses, and concluded with the standard $50 application fee note.

---

## 2. Pipeline & Ingestion Intelligence (`receive-pipeline-import`)
- **HOA Fee Frequency Sanitization**: Automatically rejects dollar-amount corruption (e.g. `"$1,773"`) from Apify payloads and normalizes valid frequency strings (`monthly`, `quarterly`, `annually`).
- **Exterior vs. Interior Feature Normalization**: Automatically routes misclassified interior features from exterior tags (e.g. `Double Sink Vanity`, `Island Kitchen`, `Fresh Paint`) into interior classification.
- **Search-Stage vs. Detail-Stage Tracking**: Flags search-stage imports (`missing_detail_stage: true`) requiring full detail fetching or operator enrichment before publishing.

---

## 3. Enrichment & Verification Gate (`get_enrichment_brief` / `apply_verified_enrichment`)
- **Lossless Sentence Bank (`maintenance_facts_raw`)**: Extracts every maintenance-relevant sentence from descriptions and at-a-glance facts into a structured sentence bank.
- **Evidence-Backed Operator Verification**: Requires a minimum 4-character `evidence_quote` from the source description when applying `operator_verified` or `ai_inferred` statuses to maintenance slots.
- **Non-Negotiable Invariants**: Enforces `$50` application fee, `1x` monthly rent security deposit in the structured database (with strict zero deposit mentions in listing descriptions), and zero display of pet policies or lease durations.

---

## 4. Opt-in Batch Pricing Enforcement (`pricing-engine.ts`)
- **Anchored Proportional Ranges**: Batch-scoped pricing adjustments operate strictly when requested via `pricing_config` (`proportional_range`), anchored on `original_monthly_rent` within bounded targets (`[target_min, target_max]`). Unrequested batches bypass pricing adjustment.

---

## 5. Dual-Listed & Location Intelligence (`property-location`)
- **Dual-Listed Verification**: Listings carrying both `FOR_SALE` and rental signals are flagged `is_dual_listed: true` / `rental_eligibility_status: 'dual_listed_verify_rent'` and verified live at publish time.
- **4-Category Google Maps Places**: Non-blocking publishing enrichment retrieves verified ratings and hours for **Grocery/Shopping, Hospitals/Healthcare, Schools, and Public Transit** via Apify Google Maps, cached by ~0.5-mile `geo_cell`.

---

## 6. Client Privacy Shield & Publishing Verification (`batch-verifier.ts`)
- **Anti-Leak Scrubbing**: Recursively scrubs internal provenance (`source`), database IDs, and third-party PM names (`Invitation Homes`, etc.) from `maintenance_profile` and `maintenance_facts_raw` before client projections.
- **Automated Verification Suite**: Ensures zero internal field leaks, valid share token hashes (`#share={token}`), active share status, and sitemap/SSR exclusion for private placement listings.
---

## 7. Unified Enrichment Sync, Quota Guard & Situation-Aware CTAs

- **Shared Sync Module (`supabase/functions/_shared/property-enrichment-sync.ts`):**
  - **Feature & Spec Hydration (`hydrateAndVerifyPropertiesBatch`):** Re-extracts missing architectural/utility attributes (appliances, flooring, HVAC, laundry, garage, neighborhood, county) from raw Zillow/Apify payloads and computes `owner_tier` + `enrichment_score`.
  - **Mandatory Location Verification:** Checks `property_location_intelligence` (`property_id` and ~0.5-mi `geo_cell` cache) and executes live **US Census TIGERweb** school district lookups + **Geoapify** nearby place highlights when `location_details.insights` or `school_district` are missing.
- **Dedicated Gemini Enrichment Pool (`_shared/gemini-enrichment-pool.ts`):**
  - Resolves `GEMINI_ENRICHMENT_API_KEYS` -> `GEMINI_ENRICHMENT_API_KEY` -> `GEMINI_API_KEY` fallback (`Shared Test` mode until a separate Google Cloud project key is added).
  - Logs daily usage and failure states to `pipeline.ai_key_usage_state` via `public.record_ai_key_usage()`, triggers deduplicated admin email alerts at 80% capacity or on quota/billing errors, and reports live status via `enrich-description` (`action: 'gemini_health'`) and `client-curation` (`action: 'quality_scorecard'`).
- **Dynamic Situation-Aware Descriptions & Conversion CTA:**
  - Enriches public listings and per-share `client_overrides.published_description` across `WRITER_VOICE_PERSONAS` (10) x `DESCRIPTION_ARCHETYPES` (6) with client cues (`eviction_friendly`, `low_upfront`, `simpler_upkeep`, `credit_building`, `pet_friendly`).
  - Strictly enforces zero voucher/subsidy wording and zero scary screening/deposit/fee clauses, validates every draft through `validateManualDescription()` + `lintChoiceDescription()`, runs an automatic repair pass on violations, and terminates every description with a varied **"Submit Application Now"** CTA paired with `#aboutApplyBtn` directly underneath on `property.html`.
