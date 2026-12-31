# Choice Properties — GitHub Copilot Instructions

  ## Project Type

  Static website deployed by Cloudflare Pages from GitHub. Supabase is the only backend.

  - Frontend: vanilla HTML, CSS, JavaScript
  - Build: `npm run build`
  - Build internals: `node generate-config.js && node scripts/copy-static-to-dist.js`
  - Preview server: `serve.js` (local/AI Studio preview only, never production hosting)
  - Deploy: Cloudflare Pages on push to `main` (`.github/workflows/cloudflare-only.yml`) + Supabase deploy on `supabase/**` changes (`.github/workflows/supabase-deploy.yml`)
  - Backend: Supabase cloud PostgreSQL, Auth, Storage, and Edge Functions (`tlfmwetmhthpyrytrcfo`)

  ## Do Not Suggest

  - Migrating or rewriting the app to React, Next.js, Express, Fastify, or Node backend hosting
  - Replit hosting, Replit Database, Replit PostgreSQL, Neon, local Postgres, SQLite, or `DATABASE_URL`
  - `npm install <package>` for runtime/server/database packages
  - ORM setup or migration tooling (Drizzle, Prisma, Knex, Sequelize, TypeORM, `pg`, or `postgres`)
  - Moving Supabase Edge Functions into this repository as Node routes
  - Creating or committing `config.js`, `apply/config.js`, `dist/`, or private secret values
  - Creating any Git branch other than `main` (enforced by `.github/workflows/main-only-guard.yml`)

  ## Do Suggest

  - Static HTML/CSS/browser JavaScript edits
  - Existing Supabase client patterns in `js/cp-api.js`
  - Deno TypeScript edits inside `supabase/functions/`
  - Credential configuration in GitHub Actions Secrets, Supabase Edge Function Secrets, and Cloudflare Pages Env Vars (see `CREDENTIALS.md`)
  - Post-push verification of GitHub Actions, Cloudflare Pages deploy status, and `GET /api/assistant/version`

  ## Deployment & AI Studio Rule

  The only valid production path is GitHub push to `main` → Cloudflare Pages (frontend) + `supabase-deploy.yml` (backend). When imported in Google AI Studio or any cloud IDE, follow `AGENTS.md` Directive 0: do **not** migrate or alter project architecture, connect/push directly via GitHub `main`, keep secrets strictly in platform dashboards, and confirm every deploy succeeds.

  ---

  ## ECOSYSTEM CONTEXT — The Property Pipeline (MANDATORY READING)

  This website is part of a two-project ecosystem. The second project is the **Property Pipeline**, a private internal tool that feeds listings into this website.

  **Pipeline repo**: [choice121/property-pipeline](https://github.com/choice121/property-pipeline)

  ### What the pipeline does
  1. Scrapes listings from Zillow, Realtor.com, Redfin, and supported portals via Supabase Edge Functions / Apify
  2. Stages them in the `pipeline` private Postgres schema (this database)
  3. Enriches and validates them via `receive-pipeline-import`, `property-validator`, and `enrich-description`
  4. Publishes approved listings into `public.properties` and `public.property_photos`

  ### The shared Supabase database

  Both projects use the **same** Supabase project (`tlfmwetmhthpyrytrcfo`). Table ownership is split by schema:

  **`public` schema — owned by this project (Choice website)**
  - `properties`, `property_photos`, `landlords`, `applications`, `leases`, `inquiries`, `messages`, `saved_properties`, `sign_events`, `lease_pdf_versions`, etc.

  **`pipeline` schema — owned by the Property Pipeline project**
  - `pipeline.pipeline_properties`
  - `pipeline.pipeline_enrichment_log`
  - `pipeline.pipeline_scrape_runs`
  - `pipeline.pipeline_chat_conversations`

  ### Cross-project rules for AI working on this (Choice) repo

  - ✅ You may freely add/alter tables in the `public` schema
  - ✅ You may add migrations in `supabase/migrations/`
  - ❌ **Do NOT** alter, drop, or move any table in the `pipeline` schema
  - ❌ **Do NOT** revoke `service_role` access from the `pipeline` schema
  - ❌ **Do NOT** change column names or types in `public.properties` or `public.property_photos` without checking downstream publisher compatibility
  - ⚠️ If you add a new migration, check that it does not affect publisher write patterns to `public.properties`

  ### Why the pipeline schema is private

  Migration `20260426000002_pipeline_private_schema.sql` moved the pipeline tables from `public` to the `pipeline` schema for security (internal staging data should never be exposed to `anon` or `authenticated` roles). The pipeline backend connects with `service_role` and accesses the schema via `client.schema("pipeline")`. Do not change this security model.

  ---

  ## PERMANENT RULES (ALIGNED WITH `AGENTS.md`)

  Always treat `AGENTS.md` as the authoritative source of truth. Key invariants:
  - **AI Studio / Import Policy (Directive 0)**: Never migrate/rewrite; sync everything to GitHub `main`; never commit secrets; confirm deployments after pushing.
  - **Authentic Physical Addresses (Directive 1)**: Real-world physical addresses and rooftop geocoding only — zero relocation or aliasing.
  - **Zero Photo Count Gate & Original Source Order (Directive 2)**: Never skip/reject properties for photo counts, keep exact source photo order (`display_order: 1` lead photo), and ingest direct source CDN URLs (no ImageKit upload latency).
  - **Virtual Tours & Video Links (Directive 4)**: Temporarily drop `virtual_tour_url` and `videos` (`null`) at publish time while `DISABLE_TOUR_AND_VIDEO_LINKS_ON_PUBLISH = true`; do **not** delete extraction, schema, or UI code.
  - **Main-Only Branch Policy (Directive 5)**: Commit directly to `main` only; zero new branches.
  - **Application Fee ($50, Never Waived)**: Structured UI only — never mention inside listing descriptions.
  - **Raw-Only Staging & Publish-Time Enrichment**: Keep pipeline imports strictly raw (`enrichment_status: "raw_staged"`, zero Geoapify/FEMA/rewrites on import). Backfill missing Zillow facts and run `enrich_location_context` strictly at publish time (see `docs/PUBLISH_TIME_ENRICHMENT_STANDARD.md`).
- **Flexible Deposits, Lease Terms & Boundary-Free Copy**: Follow `POLICY_REGISTRY` (`2026-12-31.v2`) in `supabase/functions/_shared/terms-policy.ts`; never overwrite custom/`$0` deposits; keep eviction/second-chance opt-in only; scale description length to verified fact density (`85–125` / `125–165` / `165–220` words); zero AI clichés, robotic meta disclaimers (`unconfirmed`, `confirm during walkthrough`), FEMA jargon, scolding rules / lease-minimum legalese, duplicate 3-word openers, housing vouchers, **renters insurance**, or casual application CTAs inside listing descriptions.
  - **Clean Property UI**: No pet policy display, no smoking policy display, no available/move-in date display or tables, and show confirmed utilities cleanly inside the compact **Utilities Overview** card (`Included` vs. `Resident-Managed` — never invent unconfirmed utilities).
- **AI Service-Role Auth Parity**: All 9 property/pipeline/publishing/share Edge Functions (including `receive-pipeline-import`) accept verified `service_role` Bearer tokens (both new `sb_secret_...` and legacy JWT verified via `/auth/v1/admin/users`), `x-import-secret` (where applicable), and browser admin JWTs — never public/anonymous writes.
