# Choice Properties — Architecture, Credentials & GitHub Sync Guide

This guide covers how Choice Properties runs, where every credential lives, how to connect environments (including Google AI Studio), and how every change is pushed and verified through GitHub `main`.

> **AI assistants:** Read `AGENTS.md` (especially **Directive 0**) before editing anything. Do **not** migrate frameworks, install server/DB packages, commit `config.js`, or push to any branch other than `main`.

---

## Architecture Overview

| Component | Location / Host | Role |
|---|---|---|
| **Static Frontend** | GitHub `main` → **Cloudflare Pages** | `https://choice-properties-site.pages.dev` — vanilla HTML/CSS/JS built with `npm run build` (`generate-config.js`) |
| **Backend & Database** | **Supabase Cloud** (`tlfmwetmhthpyrytrcfo`) | PostgreSQL (`public.*` and `pipeline.*`), Auth, Storage, and Deno Edge Functions (`supabase/functions/**`) |
| **Local / Preview Server** | `serve.js` (Node.js) | Preview & local dev helper only (`npm run dev` on port `3000`); never used as production hosting |
| **Browser Extensions** | `chrome-extension/` & `.pages-orion/` | Manual listing capture tools synced with `npm run bump-extension` |
| **CI/CD & Guards** | `.github/workflows/` | `main-only-guard.yml`, `cloudflare-only.yml`, `supabase-deploy.yml`, `gas-health.yml` |

---

## Google AI Studio / Imported IDE Workflow

No repository file can automatically log into GitHub or inject private cloud secrets into an isolated sandbox. When importing `choice121/Choice` into Google AI Studio or any cloud IDE:

1. **Keep the original repo intact**: Do not migrate, rewrite, add backend packages, or remove repo files. Use the existing `serve.js` preview and `npm run build`.
2. **Connect GitHub (`main` only)**: Use the workspace **GitHub** panel to connect and push all approved changes directly to `choice121/Choice` (`main` branch only).
3. **Add optional preview secrets**: Public frontend reads work out of the box via `generate-config.js` defaults (`SUPABASE_URL`, `SUPABASE_ANON_KEY`). Add `SUPABASE_SERVICE_ROLE_KEY` as a runtime environment secret only if you need server-side admin PIN login, tenant auto-login, or backup sync live in preview.
4. **Never commit generated or secret files**: `config.js`, `apply/config.js`, `dist/`, `node_modules/`, and `bun.lock` are already in `.gitignore`.

---

## Credential Inventory (Single Source of Truth)

| Where Secrets Live | Environment Keys | Purpose |
|---|---|---|
| **GitHub Actions Secrets** | `SUPABASE_ACCESS_TOKEN`, `SUPABASE_PROJECT_REF`, `APIFY_API_TOKENS`, `APIFY_API_TOKEN` | Allows `.github/workflows/supabase-deploy.yml` to deploy Edge Functions/migrations and sync Apify key secrets |
| **Supabase Edge Function Secrets** | `GAS_EMAIL_URL`, `GAS_RELAY_SECRET`, `IMPORT_SECRET`, `APIFY_API_TOKEN`, `APIFY_API_TOKENS`, `APIFY_KEY_ENCRYPTION_SECRET`, `APIFY_WEBHOOK_SECRET`, `CRON_SECRET`, `GEOAPIFY_API_KEY` | Server-side pipeline, email relay, scraping, and webhook authentication |
| **Cloudflare Pages Env Vars** | `SUPABASE_URL`, `SUPABASE_ANON_KEY`, `SITE_URL`, `APPLY_FORM_URL`, `GEOAPIFY_API_KEY`, `IMAGEKIT_URL`, `IMAGEKIT_PUBLIC_KEY`, `COMPANY_NAME`, `COMPANY_PHONE`, `COMPANY_TAGLINE` | Injected at build time by `generate-config.js` into gitignored `config.js` / `apply/config.js` |
| **AI Studio / Local Preview (optional)** | `SUPABASE_SERVICE_ROLE_KEY`, `CRON_SECRET` | Optional runtime secret for `/api/admin/*`, `/api/tenant/auto-login`, and `/api/assistant/*` server routes in preview |
| **Browser Extensions (committed)** | `chrome-extension/config.js`, `.pages-orion/config.js` | Extension public/import configuration only (updated via `node scripts/sync-and-bump-extension.mjs`) |

> Use `.env.example` as the checklist of supported variable names. **Never** put real private secret values into `.env.example`, HTML, JS, or Git commits.

---

## Deployment & Post-Push Verification Checklist

Every production change flows strictly through GitHub `main`:

1. **Pre-push checks (local / preview)**:
   - Run `npm run lint` to syntax-check core frontend JS.
   - If editing extensions, run `npm run bump-extension` (never make silent extension edits).
   - Confirm `config.js` and private secrets are not staged/committed.
2. **Push to `main` via GitHub**:
   - All commits go directly to `main` (`main-only-guard.yml` blocks non-`main` branches).
3. **Confirm deployment succeeded**:
   - **GitHub Actions**: Verify green checks on `Cloudflare-Only Enforcement`, `Main-Only Branch Guard`, and (if `supabase/**` changed) `Deploy Supabase Edge Functions & Migrations`.
   - **Cloudflare Pages**: Confirm the latest `main` deployment succeeded for `https://choice-properties-site.pages.dev`.
   - **Heartbeat check**: When API/assistant logic changes, confirm `GET /api/assistant/version` returns `200 OK` with the expected version.

---

## How to Rotate a Credential

1. Generate the new key in the relevant dashboard (Supabase, Apify, ImageKit, Geoapify, or GAS).
2. Update the key in the matching platform table above (GitHub Actions Secrets, Supabase Edge Function Secrets, Cloudflare Pages Env Vars, and any local/preview env).
3. If rotating extension config keys (`IMPORT_SECRET`, anon key, etc.), update Supabase Edge Function secrets, bump/repackage the extension with `node scripts/sync-and-bump-extension.mjs`, reload unpacked in Chrome, and push to `main`.

---

## Canonical Property URLs

- Published listing URLs use the slug format:
  `https://choice-properties-site.pages.dev/rent/<state>/<city>/<beds>br-<type>-<id>/`
  (Legacy `property.html?id=` links remain supported via redirect.)
