# Choice Properties — Approved Standard Pipeline & Publishing Prompt

Use this prompt whenever you add properties to the pipeline and instruct an AI to execute the complete enrichment, publishing, and client-messaging workflow.

```markdown
Subject: Manual Property Enrichment & Publishing (Choice Properties Standard — Private Placement Client Link)

TARGET MARKET:
- Target: [Specify City, State — e.g., "San Antonio, TX"]

CRITICAL INGESTION CHECK:
- Look for staged properties in `pipeline.pipeline_properties` matching the target market.
- If 0 listings are found in the table, check Supabase Storage bucket `pipeline-raw-payloads` for recent `raw_zillow_*.json` payloads imported today.
- Deduplicate any duplicate import attempts by `source_listing_id` or `address`.

Your task is to perform a deep, manual verification and publishing workflow for every unique property.

Step 1: Deep Manual Verification & Structured Field Population
- Inspect each property's source payload or Zillow URL.
- Manually verify and populate ALL structured database columns if missing:
  • `year_built` & `lot_size_sqft` (extract from property facts).
  • `laundry_type`: Set strictly to 'In Unit' or 'Hookups' (never leave null).
  • `garage_spaces`: Exact integer (1, 2) and `parking` description (e.g., "Attached 2-Car Garage").
  • `appliances` & `amenities`: Full JSON arrays itemizing every appliance and amenity.
  • Bathroom Decimal Precision: Exact decimals (1.5, 2.5). Never round down half-baths.
  • Architectural Classification: Verify and pick the correct property type directly from Zillow/source facts (SINGLE_FAMILY, TOWNHOUSE, DUPLEX, APARTMENT); if the pipeline has a mismatch, correct it before publishing.

Step 2: Individual AI Description Rewriting & Platform Invariants
- Fully rewrite each property description individually using the original source description as your narrative foundation.
- Standardize the rewritten description to Choice Properties standards:
  • Application Fee: Strictly state "Application Fee: $50".
  • Pets: Omit pet policy text per platform invariant (`pets_allowed: null`).
  • PROHIBITED: Remove all mentions of security deposits, application fees, **renters insurance** (or tenant/liability insurance), lease terms/durations, available/move-in dates, housing vouchers, and casual application CTAs (`"apply straight"`, `"proceed straight to the online application"`, `"whenever you can"`, `"whenever they can"`, `"whenever you are ready"`, `"reach out anytime"`) from description text. If including an application CTA, use professional leasing phrasing (e.g., `"For leasing inquiries or to submit a rental application online, please contact Choice Properties."`).
- Save each rewritten description via the `enrich-description` action=`save_manual_enrichment`.

Step 3: Image Synchronization
- Populate `public.property_photos` with direct high-resolution source CDN URLs. Do NOT use ImageKit.
- Strict Original Order: Keep original source order intact (`is_hero: true` and `display_order: 1` for the first photo).

Step 4: Trigger API Orchestrator & Public Shield
- Set `security_deposit` in DB to exactly 1x monthly rent.
- Set `status: 'private_placement'` in `public.properties` for privacy shielding.
- Trigger the built-in API orchestrator (`orchestrate-batch` / `publish-batch`) to process, publish, mint the secure token, and run live verification. Include `publishing_instruction` if the job is late (e.g., include `"late"` to trigger the late apology template).

Final Response:
Provide the automatically generated **Automated Client Message** (Normal or Late tone, following the user-approved reference templates) which embeds the verified master collection link:
https://choice-properties-site.pages.dev/listings.html#share={token}

Follow with a concise summary of verified specs, appliances, and enriched amenities.
```
