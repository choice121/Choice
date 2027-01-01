# Choice Properties — Approved Standard Pipeline & Publishing Prompt

Use this prompt whenever you add properties to the pipeline and instruct an AI to execute the manual enrichment and private-placement publishing workflow.

```markdown
Subject: Manual Property Enrichment & Publishing (Choice Properties — Private Placement)

SCOPE & INGESTION:
- Target Market: [City, State]
- Target Folder / Batch ID (if specified): [Folder name or 4-digit batch_id]
- Inspect staged records in `pipeline.pipeline_properties` matching the target market/folder. If 0 match, check Supabase Storage bucket `pipeline-raw-payloads` (scan with `prefix: ""`). If 0 match or an unrelated city is mixed in, **PAUSE and confirm** before publishing.
- Deduplicate by `source_listing_id` or normalized `address` (unit-aware). Screen against `prohibited_source_profiles`.

Step 1 — Verify & Populate Structured Fields (No Guessing):
- Populate from verified source payload only: `year_built`, `lot_size_sqft`, `garage_spaces` (int), `parking`, `appliances` (array), `amenities` (array), `flooring`, `heating_type`, `cooling_type`.
- `laundry_type`: Strictly `'In Unit'`, `'Hookups'`, `'On-Site Laundry'`, or `null` if unverified.
- Exact fractional bathrooms (`1.5`, `2.5` — never round down).
- `property_type`: Do **not** infer or classify by heuristics—verify it **manually from the original Zillow listing** during publishing (check source listing payload/page directly).
- Keep authentic source `monthly_rent` (no caps/reductions unless explicitly requested). Set DB columns `application_fee = 50` and `security_deposit = 1x monthly_rent`.

Step 2 — Source-Grounded Description Elevation & Compliance:
- Start from the authentic human-written `original_description` and elevate shorthand/ALL CAPS/fragments into clean, professional, realistic real estate prose—weave in missing verified facts (appliances, parking, laundry, flooring, sqft, HVAC/utilities as stated in source). Never invent unverified features.
- Keep every description's opening sentence/hook unique across the batch; avoid AI clichés (*nestled, boasts, oasis, tapestry, seamless flow*).
- **Strictly strip/exclude:** agent/broker names, phones, emails, MLS IDs, showing links, external portal URLs, rent dollar amounts, security deposits, lease terms/durations, smoking rules, pet policies/fees/deposits, move-in/availability dates, renters insurance, vouchers/Section 8/HCV/subsidies, and intimidating screening rules (credit scores, income multipliers, background warnings, *"applicants must"*).
- **Required Closing Line:** Always conclude the description with: `Application Fee: $50. Submit your rental application today at Choice Properties.`

Step 3 — Photos:
- Insert direct high-resolution source CDN URLs into `public.property_photos` (no ImageKit), preserving exact source order (`display_order` starting at `0`, `is_hero: true` for the first image).
- **Do NOT run any watermark checks.**

Step 4 — Publish (`private_placement`) & Single Master Magic Link:
- Publish target-market properties with `status = 'private_placement'` (hidden from public browse/indexing).
- Create a 90-day multi-property share via `property-share` containing **only** the target-market properties and verify `action: 'resolve'`.
- Archive/clean the completed folder safely via disposable-folder cleanup (`cleanup_disposable_folder`, 24h recovery) once verified.

Final Response (Strict Short Format):
Return **only**:
1. The single master link: `https://choice-properties-site.pages.dev/listings.html#share={token}` *(no individual property URLs)*
2. Total properties published
3. Count per property category (e.g., `SINGLE_FAMILY: X`, `TOWNHOUSE: Y`, `DUPLEX: Z`)
4. Folder name / `batch_id`
```
