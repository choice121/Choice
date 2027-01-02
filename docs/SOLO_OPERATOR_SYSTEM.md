# Choice Properties — Solo-Operator System Documentation
*(Updated 2027-01-01 to reflect live production infrastructure, security hardening, manual-payment trust standards, 24-hour holding deposit refunds, and canonical Zillow curation.)*

---

## 1. Live Production Environment (Domain Unchanged)
- **Public Portal & Admin Domain:** `https://choice-properties-site.pages.dev` (Cloudflare Pages, deployed from `choice121/choice` `main`)
- **Backend Database & Edge Functions:** Supabase project `Choice` (`tlfmwetmhthpyrytrcfo`)
- **Deployment Pipeline:**
  - Pushing to `main` automatically builds & deploys Cloudflare Pages (`choice-properties-site`).
  - Pushing changes under `supabase/**` triggers `.github/workflows/supabase-deploy.yml`, which runs `deno cache --no-check` parse validation before deploying Edge Functions and migrations.

---

## 2. Manual Payment & 24-Hour Holding Deposit Refund Standard
Choice Properties handles **Cash App, Zelle, Venmo, PayPal, Apple Pay, Chime, and Card/Bank transfers** manually while maintaining institutional clarity and trust:
1. **Reference / Memo Code:** Every payment uses the applicant's **Application ID** as the memo so transactions match cleanly without confusion.
2. **Per-Transaction Manual Coordination (No Fixed Public Account):** Choice Properties does **not** maintain a fixed public payment account or static handle list. For **both application fees and optional holding deposits**, current payment details are confirmed directly with the applicant for each transaction through the official contact details published on `https://choice-properties-site.pages.dev` (if unsure, applicants can always double-check inside their Resident Portal).
3. **Official PDF Receipt + QR Verification:** Once payment is verified in Admin, the system issues a numbered PDF receipt with a QR verification link and records confirmation on the Resident Portal.
4. **24-Hour Holding Deposit Refund Guarantee:**
   - Optional holding deposits are **100% credited toward move-in costs** upon full lease execution.
   - Prior to lease signing (or if a home does not match its listing at walkthrough / is withdrawn before execution), **100% of the holding deposit is refundable at any time prior to lease signing** (refunded within 24 hours of request) with an official refund receipt.
   - `public.expire_property_reservations()` automatically flags expired verified holds as `refund_pending_24h` on `customer_profiles`.
5. **Reapplication Credit Policy:** Paid applications that are **Not Approved** (or withdrawn before review begins) receive **2 reusable credits valid for 30 days** (max 2 active). Approved applications complete screening for that property and do not retain credits.

---

## 3. CSR Co-Pilot & Customer Lifecycle Sync
- **Admin Workspace:** `/admin/inquiry-assistant.html` (`js/admin/inquiry-assistant.js`).
  - **All** calls to `/api/assistant/*` now use authenticated `apiFetch()` with the admin Supabase JWT.
  - Queue tabs: `Pending Replies`, `Pending Curations`, `Future Move-Ins`, `Client Favorites`, and `Follow-Ups`.
- **Assistant Backend:** `functions/api/assistant/[[route]].js` + `functions/_lib/assistant-core.js`.
  - **Zero hardcoded secrets:** `SUPABASE_SERVICE_ROLE_KEY` is read strictly from Cloudflare Pages environment variables.
  - **Reply Engine:** Uses deterministic templates grounded in live policy rules, incorporates live `operatorNotes`, and optionally polishes replies with **Gemini 3.5 Flash Lite** when `GEMINI_API_KEY` is configured (gracefully falling back to `csr-template-engine` on timeout/error).
  - **Exact Identity Matching:** `customer-sync.ts` and `ingestExternalInquiry()` match strictly via `linked_app_id`, `share_id`, exact `email_lower`, or normalized E.164 `phone_e164` — never substring `LIKE` or colliding `phone_last4`.
  - **Active Properties Endpoint:** `GET /api/assistant/active-properties` now returns both `active` and `private_placement` non-off-market inventory (pass `?visibility=active` to restrict to public only).
- **Google Voice Inbound Relay (Optional):** `docs/GAS-GOOGLE-VOICE-INBOUND.gs` posts to `POST /api/assistant/inbound` using header `x-inbound-secret`.
  - **Required Cloudflare Pages env var:** Add `GAS_RELAY_SECRET` (matching the Supabase secret / Apps Script `INBOUND_SECRET`).
  - Stop markers were tightened so normal messages containing "Google Voice" are never truncated.

---

## 4. Zillow Curation & Catalog Health (`client-curation`)
- **Migration `20270101000001`** added canonical columns on `public.properties`: `source_provider`, `source_zpid`, `source_url`, `availability_state`, `availability_checked_at`, `availability_check_method`.
  - Backfilled **1,872** existing Zillow refs (with 100% `source_url`/`source_zpid` parity) out of **4,826** non-archived homes (`286` active, `4,540` `private_placement`) via migrations `20270101000001` and `20270101000002`.
- **Exact Catalog Counts (No 1,000-Row Cap):** `list_queues` and `warm_market_audit` call SQL RPCs `public.curation_catalog_health()` and `public.curation_warm_market_audit()`.
- **Apify Structured-JSON Availability Verification:** `client-curation` (`verify_availability` and `match_and_fill`) now defaults to Apify `maxcopell/zillow-detail-scraper` using the unified failover key pool (`availability_check_method = 'apify_detail_json'`), bypassing Zillow direct-fetch `403` bot challenges. Inconclusive results mark `needs_review` and never falsely retire active homes.
- **Async Scrape Queue Sync:** `match_and_fill` saves `batch_id` from `orchestrate-batch`, and `sync_scraping_queue` (plus the **Sync Scraped Homes** button in Admin → Inquiry Assistant) transitions finished `scraping` entries to `pending_approval` with a fresh share link and policy overrides.
- **Automated Daily Jobs (`pg_cron`):** `check-unsigned-leases-daily` (`0 14 * * *`) and `check-renewals-daily` (`0 15 * * *`) run daily via Supabase Vault secrets.
- **Collision-Proof Share Aliases:** `client-curation` appends a 4-character unique suffix to `share_alias`.
- **Client Favorites Note Sync:** `property-share` (`action: 'save_favorites'`) persists `client_note` on `public.property_shares`.

---

## 5. Security Boundaries
- **No hardcoded keys** in repository source.
- **RLS enabled** on `public.client_terms_profiles` (admin-only management) and `public.client_curation_queue`.
- **Constant-time comparison** (`constantTimeEqual`) used for `service_role` and inbound relay secrets in `assistant-core.js`.
- **CORS headers** on `/api/assistant/*` include `x-inbound-secret` and `x-import-secret`.
- **`docs/`** is excluded from public web deploys via `.cfpagesignore`.
- **Action Required by Owner:** Rotate previously exposed GitHub/Supabase/Cloudflare tokens and Supabase `service_role` key after deploying this commit. Also add `GAS_RELAY_SECRET` in Cloudflare Pages environment settings if using the optional Google Voice Apps Script relay.

---

## 6. Legacy Edge Functions & Landlord Records Audit Note
- The 7 Supabase-only functions (`imagekit-upload`, `imagekit-delete`, `imagekit-watermark`, `proxy-image`, `record-esign-consent`, `send-magic-link`, `store-credentials`) are **actively referenced in production frontend/backend code** and were intentionally **kept live** (do not delete them).
- `public.landlords` still contains **6 rows with `user_id IS NOT NULL`**; existing landlord RLS policies on `public.properties` were intentionally preserved to avoid breaking historical ownership references.

---

## 7. Owner Priority, Client-Fit Scoring & 3-Stage Enrichment (Phases 1–4)
- **Strict `city + state` Matching:** `client-curation` enforces `city + state` (inferring default states for core markets like Dallas -> `TX`) so same-name cities in other states never mix.
- **Canonical Full-Slug Zillow URLs & Zero Duplicates:** Migration `20270101000004` upgraded all `1,213` legacy bare URLs to full address-slug URLs (`1,783` slug URLs total), archived `84` duplicate `source_zpid` rows, and added a unique partial index.
- **4-Tier Owner/Landlord Priority (`_shared/listing-intelligence.ts`):** Classifies listings as `explicit_owner_landlord`, `likely_private_landlord`, `unverified`, `agent_or_broker`, or `management_company`. Hard client criteria always filter **first**; owner/landlord tier only ranks inside passing matches.
- **Stage-1 Skip Multi-Unit Apartments:** When non-apartment types (`SINGLE_FAMILY`, `TOWNHOUSE`, `DUPLEX`) are requested, `extractStage1DetailUrls()` skips `/apartments/.../` building pages and orders owner-posted cards first.
- **Client-Fit Scoring (`0–100`):** Stored as `candidate_scores` on `client_curation_queue` and displayed as badges in Admin → Inquiry Assistant (Owner Priority `25`, Verification Freshness `20`, Enrichment `15`, Budget Fit `15`, Location `15`, Flexibility Cues `10`).
- **3-Stage Enrichment:**
  1. Zero-cost structured fact extractor (`enrich-description` `enrich_batch_structured`) runs automatically after publish in `orchestrate-batch` and on demand in Admin.
  2. Off-market & price-drift tracking handles `home_status: "other"` sale-level prices (`>= $50k` or `>= 10x` prior rent) and tracks `previous_rent` / `price_changed_at`.
  3. Fact-grounded description rewriting (`enrich-description` `enrich_with_gemini`) uses **Gemini 3.5 Flash Lite** via Supabase `GEMINI_API_KEY` secret (with deterministic fallback).
- **Admin Quality Scorecard & Delta Refresh:** `quality_scorecard`, `warm_market_delta_refresh` (cost-capped Apify refresh, max 20/call), and `find_address_duplicates` are live in `client-curation` and wired into Admin → Inquiry Assistant.
---

## 8. Unified Enrichment, Quota Monitoring, Situation Cues & Submit CTAs

- **Shared Enrichment & Verification Engine (`_shared/property-enrichment-sync.ts`):**
  - `enrich-description`, `orchestrate-batch`, and `client-curation` share the exact same policy, feature-extraction, location-intelligence, and validation pipeline.
  - `orchestrate-batch` now defaults `taskConfig.extraction_depth = 'with_insights'`, and `client-curation` always requests `with_insights` on top-ups and verifies both structured features and **US Census TIGERweb school districts + Geoapify nearby highlights & reverse geocode** (`location_details.insights`) before sealing a curated share.
- **Zero-Voucher & Zero-Scary-Rules Policy:**
  - `_shared/terms-policy.ts`, `_shared/description-enrichment.ts`, and `_shared/batch-publishing.ts` strictly block **all voucher / Section 8 / subsidy wording** (`voucher_or_subsidy`, `OVERRIDE_VOUCHER_RE`) and scary screening hurdles (credit score minimums, income multipliers, background check warnings, `applicants must`, renters insurance, security deposits, application fee prose, lease durations).
- **Dynamic Client-Situation Enrichment (Per-Share Isolation):**
  - Supports situation cues (`default`, `eviction_friendly`, `low_upfront`, `simpler_upkeep`, `credit_building`, `pet_friendly`) stored per-share inside `property_share_properties.client_overrides.published_description` without mutating shared `public.properties.description`.
  - Rotates across 10 `WRITER_VOICE_PERSONAS`, 6 `DESCRIPTION_ARCHETYPES`, 10 opening hooks, and 6 varied compliant **"Submit Application Now"** ending CTAs, plus an interactive `#aboutApplyBtn` (**Submit Application Now →**) button directly below the description on `property.html`.
- **Silent Quota Exhaustion Guard (`pipeline.ai_key_usage_state` + `_shared/gemini-enrichment-pool.ts`):**
  - Every Gemini enrichment call logs UTC-day usage and failure modes (`warning_80pct`, `rate_limited`, `exhausted`, `billing_blocked`, `invalid`) via `public.record_ai_key_usage()`.
  - At `>= 80%` of daily cap or on quota/billing failure, the pool sends a **24-hour deduplicated email alert** to `ADMIN_EMAILS`/`ADMIN_EMAIL` via `GAS_EMAIL_URL` and updates the Admin Quality Scorecard `Gemini:` health pill while falling back seamlessly to deterministic fact-grounded prose.
  - Currently runs on `GEMINI_API_KEY` (`Shared Test`); drop in `GEMINI_ENRICHMENT_API_KEY` from a separate Google Cloud project anytime without code changes.
