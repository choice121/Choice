# Choice Properties — Complete Platform & Migration Guide

This document provides a complete overview of the Choice Properties platform architecture, database schemas, extension integration points, and migration instructions so you can import and run this repository in any new environment without friction.

---

## 1. Repository Structure & Key Components

- **`supabase/functions/`**: Deno Edge Functions powering the backend pipeline and client APIs:
  - `receive-pipeline-import/`: Scraper and extension webhook intake, search/detail stage tracking, HOA frequency sanitization, and maintenance profile extraction.
  - `publish-batch/`: Batch-scoped isolated publishing, dual-listed Zillow verification, opt-in pricing enforcement, and inline publication verification.
  - `property-share/`: Encrypted 32-byte share token resolution (`#share={token}`) with zero-leak client projections.
  - `property-location/`: Apify Google Maps Places (4 categories: grocery, healthcare, schools, transit) + Geoapify baseline intelligence.
  - `get-lease`, `sign-lease`: Lease document rendering, partial inclusion (`lease_partials`), and PDF generation with automatic maintenance schedule fallback.
- **`chrome-extension/` & `src/extractors/`**: Chrome and Orion browser extensions (`v42.0.0`) for Zillow and Realtor detail extraction.
- **`scripts/`**: Automation scripts including test suites (`scripts/test-upgrade-phases.mjs`) and extension packaging/syncing (`scripts/sync-and-bump-extension.mjs`).
- **`docs/`**: Technical guides and architectural documentation (`docs/PIPELINE_ENRICHMENT_ARCHITECTURE.md`).

---

## 2. Environment Setup & Configuration

### Required Secrets & Environment Variables (Supabase Edge Functions)
Ensure these secrets are configured in your Supabase project:
- `SUPABASE_URL`
- `SUPABASE_SERVICE_ROLE_KEY`
- `GEOAPIFY_API_KEY` (optional baseline fallback)
- `IMPORT_SECRET` / `SHORTCUT_IMPORT_SECRET` (shared secret for extension imports)

### Chrome Extension Config
The extension syncs via `chrome-extension/config.js`:
```javascript
window.CHOICE_EXTENSION_CONFIG = {
  API_BASE_URL: 'https://tlfmwetmhthpyrytrcfo.supabase.co/functions/v1',
  IMPORT_SECRET: 'your_import_secret_here'
};
```

---

## 3. Migration & Import Instructions
1. Clone the repository into your new environment.
2. Ensure Supabase CLI or project link is established (`supabase link --project-ref tlfmwetmhthpyrytrcfo`).
3. Deploy Supabase migrations and Edge Functions:
   ```bash
   supabase db push
   supabase functions deploy
   ```
4. Build and verify applet compilation:
   ```bash
   npm run build
   node --experimental-strip-types scripts/test-upgrade-phases.mjs
   ```
5. Publish changes to GitHub to sync Cloudflare Pages distribution endpoints (`/extension-meta.json`, `/choice-properties-extension.zip`).
