# Publish-Time Enrichment & Natural Description Standard (`2026-12-31.v2`)

This standard aligns `AGENTS.md`, `supabase/functions/_shared/terms-policy.ts`, `supabase/functions/receive-pipeline-import/index.ts`, and `property.html` / `js/property.js`.

## 1. Raw-Only Pipeline Staging (Import Time)

When listings enter the pipeline from the Chrome/Orion extension, Apify worker, or URL importer:

- Store **authentic raw fields only**: `original_description`, `description` (verbatim copy of `original_description`), `source_raw_payload`, `original_monthly_rent`, `original_image_urls`, and `source_url` (`zpid`).
- Set `enrichment_status = 'raw_staged'` and `description_mode = null`.
- **DO NOT** call Geoapify reverse geocoding, Geoapify Places, FEMA flood zone lookups, or AI description rewrites during import.
- All enrichment, verification, pricing adjustments, and rewriting happen **exclusively at publish time** after explicit operator instructions.

## 2. Publish-Time Verification & Location Backfill Workflow

1. **Brief & Missing-Field Audit**: Call `receive-pipeline-import` with `action: "get_enrichment_brief"` (`batch_id`, `client_cue`). Inspect `missing_verification_fields` and `verified_fact_count` on every property.
2. **Manual Zillow Verification (When Fields Are Missing)**: For any property missing `year_built`, `lot_size_sqft`, `neighborhood`, `school_district`, `schools`, `appliances`, `flooring`, `heating_type`, `cooling_type`, `laundry_type`, `parking`, `utilities_included`, or full `original_description`:
   - Check the source listing directly via `source_url` / address (or queue companion refetch jobs via `action: "queue_missing_detail_jobs"` when Zillow blocks automated requests).
   - Backfill **only** verified source facts with provenance and exact evidence quotes via `action: "apply_verified_enrichment"`.
   - Never guess or invent utilities, appliances, fees, or landmarks.
3. **Opt-In Location Enrichment (`enrich_location_context`)**: Call `receive-pipeline-import` with `action: "enrich_location_context"` (`batch_id` or `pipeline_id`) **during publishing only**. This resolves real neighborhood & county names (never bare 5-digit ZIP codes) and caches nearby groceries, parks, dining, schools, transit, and healthcare POIs into `location_details.nearby_places` and `public_context`.

## 3. Natural, Boundary-Free Description Standard

Descriptions focus on the **lived experience of the home and neighborhood** — never rules, disclaimers, or fear triggers.

### Dynamic Fact-Density Word Bands
| Band | Verified Fact Count | Word Range |
| --- | --- | --- |
| `sparse` | ≤ 6 facts | 85–125 words |
| `balanced` | 7–10 facts | 125–165 words |
| `rich` | ≥ 11 facts | 165–220 words |

Never pad sparse listings with filler disclaimers just to reach a longer word count.

### Hard-Blocked Inside Descriptions (`validateManualDescription`)
- **Fees & Deposits**: `$50`, `application fee`, waived fee wording, security deposit amounts or terms (display cleanly in the structured cost table only).
- **Rules / Boundaries / Fear Wording**: `tenant is responsible`, `tenants must`, `residents must`, `strictly enforced`, `strictly prohibited`, `minimum 12-month lease`, `twelve-month minimum lease`, `flexible renewal options`, `Setting & Architecture:`, `conditional approval`, `guaranteed approval`, renters insurance, pets, smoking, housing vouchers.
- **Robotic Meta Disclaimers**: `unconfirmed`, `not pre-listed`, `leaves ... unconfirmed`, `confirm during showing/tour/walkthrough`, `verify during showing/tour/walkthrough`.
- **Technical Jargon**: `FEMA`, `flood zone`, `Zone X`.
- **AI Clichés**: `paired with`, `complemented by`, `anchored by`, `outfitted with`, `seamless flow`, `nestled`, `boasts`, `oasis`, `keeps everyday errands straightforward`, `tapestry`, `symphony`.
- **Template Repetition**: Exact duplicate 3-word openers across listings in the same batch are blocked; rotate all 10 `WRITER_VOICE_PERSONAS` and 6 `DESCRIPTION_ARCHETYPES`.
- **Eviction / Second-Chance Opt-In Rule**: Strictly omitted unless `client_cue === "eviction_friendly"`. When opted in, mention only on the ~50–60% flagged `second_chance_mention_in_description: true` using a flat, neutral, condition-free line with zero extra qualifiers.

## 4. Property Details Page UI Alignment (`property.html` / `js/property.js`)
- Display the `$50` application fee **once** inside the structured cost table (removed duplicate fee text inside `#applyStrip` and redundant `#renterReqsSection` fee chip on `structured_only` listings).
- Show school names without inline `"(not independently verified)"` clutter; keep a quiet district-confirmation note below the list.
- Never render a bare 5-digit ZIP code as a neighborhood name.
- Immediately show pre-enriched `location_details.nearby_places` when available on load, keeping live `property-location` lookup as a fallback.

## 5. Shipped Automation & Auth Parity (`2026-12-31.v2`)
- **One-Call Pre-Publish Orchestrator (`action: "prepare_batch_for_publish"`)**: Audits `missing_verification_fields`, flags `eviction_source_conflict`, optionally runs publish-time Geoapify location enrichment (real neighborhood + county + nearby POIs), computes dynamic fact-density rotation, and returns a unique **Batch Style Sheet** assigning every property a distinct `(opening_hook, paragraph_format, writer_voice, anchor_place)` tuple.
- **Missing Details Filter in Admin Pipeline**: `admin/pipeline.html` includes a `Missing Details` chip highlighting search-only imports and records missing `year_built`, `lot_size_sqft`, real `neighborhood`, or full `original_description`.
- **Utilities Overview Card**: `js/property.js` renders a calm, confirmed-only **Utilities Overview** card (`Included` vs. `Resident-Managed` vs. `Shared`) when verified entries exist — never inventing unconfirmed utilities.
- **Unified AI Service-Role Auth Parity (Zero Security Compromise)**: All 9 property/pipeline/publishing/share Edge Functions (`receive-pipeline-import`, `publish-batch`, `property-share`, `private-placement-registry`, `verify-batch-publication`, `orchestrate-batch`, `enrich-description`, `pipeline-recovery`, `generate-client-message`) accept verified `service_role` Bearer tokens (both new secret format and legacy JWT verified via `/auth/v1/admin/users`), eliminating the interactive admin login blocker for AI agents while keeping public/anonymous access completely locked out.

## 6. Previous Notes (Archived)
- **Batch Dashboard Missing-Field Filter**: Highlight raw-staged rows missing `year_built`, `lot_size_sqft`, `schools`, or full description right inside `admin/pipeline.html`, with a one-click button to trigger companion Zillow detail refetch.
- **Publish-Time Orchestrator Step**: Wire `publish-batch` or `orchestrate-batch` to automatically invoke `enrich_location_context` right before `validate_manual_description` so nearby places and real neighborhoods are always populated without extra manual calls.
- **Structured Utility Matrix UI (Reconciling Docs)**: Once `utilities_included` / `utility_details.utility_matrix` reaches high verified coverage, expose a calm icon row (*Included vs. Resident-Managed*) so renters see utility clarity at a glance without repeating utility chores inside prose.
- **Historical Cleanup Pass**: Run a targeted rewrite/cleanup script on the ~2,200 older live listings that still mention `application fee` / `$50` or AI clichés (created under pre-`2026-12-29.v2` rules) as those batches are reused for new clients.
