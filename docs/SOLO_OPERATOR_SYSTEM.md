# Solo-Operator Client Curation & Inquiry Co-Pilot System

> **Non-Public Documentation Notice:** This file lives inside `docs/`, which is excluded from Cloudflare Pages builds via `.cfpagesignore`. Never copy internal workflow notes, pricing rules, or scripts onto public client-facing pages.

---

## 1. System Philosophy (Human-in-the-Loop Co-Pilot)

This platform is built so a single operator can deliver fast, attentive, personalized service from first text inquiry through curated delivery, favorites, and application — **without handing over final approval to automation** and **without needing any external Gemini/OpenAI API key**.

Everything works across 4 tightly connected layers:
1. **Zero-Key CSR Co-Pilot** (`functions/_lib/assistant-core.js`, `functions/api/assistant/[[route]].js`)
2. **Pre-Scrape Strategy, Availability Gate & Two-Range Pricing Engine** (`supabase/functions/client-curation/index.ts`)
3. **Clean Tour-After-Application & Favorites Client Experience** (`listings.html`, `property.html`, `apply/start.html`)
4. **Solo-Operator Queues Console** (`admin/inquiry-assistant.html` + `js/admin/inquiry-assistant.js`)

---

## 2. Channel Strategy (Google Voice Primary + Optional Channels)

- **Primary channel:** Google Voice (`google_voice`).
- **Secondary/optional channels:** WhatsApp (`whatsapp`), iMessage (`imessage`), manual SMS paste (`sms`).

### Safe External Google Voice Sync (Optional)
If your Google Voice notifications arrive in a separate external Gmail account:
1. Open **`docs/GAS-GOOGLE-VOICE-INBOUND.gs`** and deploy it on that external Google account inside Google Apps Script.
2. Why it is safe for your Google account:
   - Strictly **read-only** against Gmail notifications (`from:txt.voice.google.com` / `voice-noreply@google.com`), tagging synced threads with `GV-Logged`.
   - **Never** sends emails or texts from Google, **never** creates OAuth grants back from Cloudflare/Supabase to your Google account, and **never** auto-replies to clients.
   - Uses `external_message_id` deduplication on `POST /api/assistant/inbound` so re-runs never duplicate messages.
3. Prefer manual copy-paste instead? Skip Apps Script and simply paste incoming texts directly in **`admin/inquiry-assistant.html`** — both paths feed the exact same `Pending Replies` queue.

---

## 3. Zero-Key Customer Service Engine (No External LLM API Key Needed)

When you paste a client's inquiry (or it arrives from `/api/assistant/inbound`), `generateReply()` inside `functions/_lib/assistant-core.js`:
- Extracts preferences automatically: city, beds, baths, max budget, move-in date/window (`immediate`, `15_30_days`, `45_60_days`, `60_plus_days`), pets, credit worries, and prior eviction worries.
- Identifies conversation stage:
  - **Stage 1 (`csr_first_contact` / `qualifying_preferences`):** Acknowledges their exact situation warmly like a real leasing coordinator, answers policy questions cleanly, clarifies move-in date/specs/budget *before* dumping random links.
  - **Eviction-friendly / Second-chance empathy:** Reassures without false guarantees; sets realistic framing before curation filters out conflicting homes.
  - **Tour requests (`tour_after_application_explainer`):** Gently explains the 3-step sequence (**1. Submit Application → 2. Quick Review → 3. Tour Scheduled**) so applicants feel guided and never anxious.
  - **Future move-in (`45_60_days` / `60_plus_days`):** Explains our 2-track approach (warm sample preview now + live availability refresh 21–28 days prior).
- Generates **3 distinct copy-ready reply options** (`Warm & Conversational`, `Concise & Direct`, `Structured Step-by-Step`) so replies sound human and varied across different clients.

---

## 4. Strict Client-Facing Copy Standards (Mandatory)

Both automated scrubbing (`scrubClientCopy`) and frontend UI enforce these 3 hard rules on every client-facing surface (`property.html`, `listings.html`, `apply/start.html`, and generated client messages):

1. **NEVER use "private tour"** (say **"tour"** or **"walkthrough"**).
2. **NEVER use "private placement"** on any client screen, breadcrumb, share page, or client message. Internal database `status = 'private_placement'` stays strictly backend/admin-only.
3. **NEVER include payment-timing claims** (e.g., never say *"No payment due while applying"*).
4. **Tour-After-Application Transition:** Keep framing calm and step-based: `1. Submit Application → 2. Quick Review → 3. Tour Scheduled`.

---

## 5. Pre-Scrape Match, Availability Gate & Two-Range Pricing (`client-curation`)

Located at `supabase/functions/client-curation/index.ts` (requires Admin JWT or `service_role` key):

### Actions Supported
- **`preview_strategy`**: Run *before* any Zillow/Apify scrape. Inspects existing inventory in target city (plus optional adjacent cities), separates:
  - Target-tier matches (`publish_min–publish_max`)
  - Higher-tier scrape-range matches (`scrape_min–scrape_max`)
  - Stale listings needing a live Zillow availability check (>48h since `last_verified_at`)
  - Post-scrape eviction conflicts excluded
  - Exact Apify top-up gap + sample Original → Adjusted rents
- **`verify_availability`**: Probes source Zillow URLs (respecting 48h TTL cache). Marks confirmed `off_market` / `FOR_SALE` / 404/Gone listings as `source_status = 'off_market'` and stamps `FOR_RENT` listings with fresh `last_verified_at`. Never destroys records or breaks existing share links.
- **`match_and_fill`**:
  1. Pulls matching catalog homes inside `scrape_min_rent..scrape_max_rent`.
  2. **Post-Scrape Eviction Filter (Never searched on Zillow):** When `client_cue === 'eviction_friendly'`, inspects `original_description` and `source_raw_payload` and **excludes** properties explicitly prohibiting evictions or broken leases (`"no evictions"`, `"no prior evictions"`, `"no broken leases"`). Homes that allow evictions or omit mention remain eligible.
  3. Checks live Zillow availability for stale candidates (retiring off-market rows cleanly).
  4. Optional **Apify Top-Up (`auto_top_up: true`)**: Invokes `orchestrate-batch` only for missing slots.
  5. Applies proportional two-range rent mapping (`scrape_min..scrape_max → publish_min..publish_max`) and `assignBatchRotation` (`deposit_policy`, `screening_policy`, optional move-in special).
  6. Creates a `property-share` magic link and inserts it into `client_curation_queue` as `pending_approval` with an editable `draft_client_message`. **Nothing is sent until you click "Approve & Copy Message".**
- **`list_queues`**: Populates `Pending Replies`, `Pending Curations`, `Future Move-Ins`, `Client Favorites`, and `Catalog Health` in `admin/inquiry-assistant.html`.
- **`approve_curation` / `dismiss_curation`**: Marks curated batch `approved_sent` (or `dismissed`), advances customer stage to `list_sent`, and logs the approved message.
- **`warm_market_audit`**: Audits catalog readiness across top active markets (`Oklahoma City`, `Tulsa`, `Dallas`, `Charlotte`, `Columbus`, `San Antonio`).

---

## 6. Client Favorites Sync (`listings.html#share=...`)

When a client clicks the heart button on cards in their shared link (`#share=<token>`):
- `js/listings.js` saves locally AND calls `CP.Properties.saveShareFavorites()` → `property-share` (`action: 'save_favorites'`).
- Syncs `property_shares.client_favorites` and updates `customer_profiles.interested_property_ids` when linked via `client_curation_queue`.
- Surfaces those clients inside the **Client Favorites** tab in `admin/inquiry-assistant.html` for immediate follow-up.

---

## 7. Security Boundaries

- **`/api/assistant/*`** (`functions/api/assistant/[[route]].js`): Locked behind `verifyAssistantAccess()` — accepts verified Admin Supabase JWT (`admin_roles`), `SUPABASE_SERVICE_ROLE_KEY`, or `GAS_RELAY_SECRET` / `SHORTCUT_IMPORT_SECRET` (on `POST /api/assistant/inbound`). Unauthenticated `GET /api/assistant/customers` returns `401 Unauthorized`.
- **`client-curation`**: Strictly Admin JWT or `service_role`; `client_curation_queue` has Admin-only RLS.
- **`docs/`**: Excluded from public web deploys via `.cfpagesignore`.
