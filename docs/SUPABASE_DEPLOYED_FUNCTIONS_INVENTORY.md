# Choice Properties — Supabase Deployed Edge Functions Inventory

> **Supabase Project:** `tlfmwetmhthpyrytrcfo` (`us-east-1`)  
> **Total Deployed Edge Functions:** `66` (`58` git-tracked in `supabase/functions/` + `8` actively referenced live-only)  
> **Updated:** `2026-12-29` (Added `household-sync` & `manage-household-invite`; deleted retired `confirm-card-payment` from live Supabase)

---

## 1. Deployment & `verify_jwt` Policy

1. `.github/workflows/supabase-deploy.yml` parses (`deno cache --no-check`) and deploys every directory inside `supabase/functions/*/` on pushes to `main`.
2. `supabase/config.toml` explicitly specifies `verify_jwt = true | false` for all git-tracked Edge Functions.
3. Live-only functions actively called by the frontend/admin/tenant portals remain deployed until migrated into git or retired.
4. `confirm-card-payment` has been removed from both git (`supabase/functions/`) and live Supabase (enforced by `scripts/test-manual-payment-workflow.mjs`).

---

## 2. Git-Tracked Edge Functions (`58`)

| Function Slug | Live Version | `verify_jwt` | Status |
|---|---:|:---:|---|
| `apify-scrape-worker` | v105 | `false` | ACTIVE |
| `calculate-pricing` | v83 | `false` | ACTIVE |
| `check-renewals` | v163 | `false` | ACTIVE |
| `check-unsigned-leases` | v112 | `false` | ACTIVE |
| `cleanup-expired-drafts` | v126 | `false` | ACTIVE |
| `confirm-co-applicant-screening` | v105 | `false` | ACTIVE |
| `countersign` | v241 | `true` | ACTIVE |
| `create-amendment` | v174 | `true` | ACTIVE |
| `download-lease` | v146 | `true` | ACTIVE |
| `download-payment-receipt` | v108 | `false` | ACTIVE |
| `enrich-description` | v90 | `false` | ACTIVE |
| `generate-client-message` | v51 | `false` | ACTIVE |
| `generate-deposit-letter` | v150 | `false` | ACTIVE |
| `generate-document` | v20 | `false` | ACTIVE |
| `generate-lease` | v243 | `true` | ACTIVE |
| `generate-renewal` | v134 | `true` | ACTIVE |
| `generate-rent-increase-letter` | v157 | `true` | ACTIVE |
| `generate-termination-notice` | v157 | `true` | ACTIVE |
| `get-amendment` | v141 | `false` | ACTIVE |
| `get-lease` | v192 | `false` | ACTIVE |
| `get-tenant-portal-app` | v133 | `false` | ACTIVE |
| `household-sync` | v4 | `false` | ACTIVE |
| `import-from-url` | v202 | `false` | ACTIVE |
| `issue-payment-receipt` | v111 | `false` | ACTIVE |
| `job-manager` | v87 | `false` | ACTIVE |
| `manage-household-invite` | v2 | `false` | ACTIVE |
| `manage-reservation` | v60 | `true` | ACTIVE |
| `manage-tours` | v39 | `true` | ACTIVE |
| `nudge-expiring-drafts` | v140 | `false` | ACTIVE |
| `orchestrate-batch` | v94 | `false` | ACTIVE |
| `pipeline-recovery` | v97 | `false` | ACTIVE |
| `private-placement-registry` | v85 | `false` | ACTIVE |
| `property-location` | v117 | `false` | ACTIVE |
| `property-share` | v139 | `false` | ACTIVE |
| `property-validator` | v92 | `false` | ACTIVE |
| `publish-batch` | v98 | `false` | ACTIVE |
| `purge-expired-pipeline-recovery` | v95 | `false` | ACTIVE |
| `receive-application` | v268 | `false` | ACTIVE |
| `receive-pipeline-import` | v236 | `false` | ACTIVE |
| `record-inspection` | v138 | `false` | ACTIVE |
| `request-upload-url` | v169 | `false` | ACTIVE |
| `resend-signing-link` | v198 | `true` | ACTIVE |
| `reveal-applicant-ssn` | v92 | `true` | ACTIVE |
| `revoke-signing-token` | v130 | `true` | ACTIVE |
| `rules-engine` | v83 | `false` | ACTIVE |
| `save-draft` | v186 | `false` | ACTIVE |
| `send-co-applicant-consent` | v121 | `false` | ACTIVE |
| `send-email` | v237 | `true` | ACTIVE |
| `send-inquiry` | v189 | `false` | ACTIVE |
| `send-message` | v204 | `false` | ACTIVE |
| `sign-amendment` | v177 | `false` | ACTIVE |
| `sign-lease` | v246 | `false` | ACTIVE |
| `sign-lease-co-applicant` | v223 | `false` | ACTIVE |
| `submit-deposit-dispute` | v151 | `true` | ACTIVE |
| `tour-respond` | v39 | `false` | ACTIVE |
| `track-application-event` | v17 | `false` | ACTIVE |
| `verify-batch-publication` | v94 | `false` | ACTIVE |
| `verify-lease` | v145 | `false` | ACTIVE |

---

## 3. Live-Only Actively Referenced Edge Functions (`8`)

> Keep these 8 deployed — all are actively called by the frontend/admin/tenant/setup flows.

| Function Slug | Live Version | `verify_jwt` | Status |
|---|---:|:---:|---|
| `imagekit-delete` | v154 | `false` | ACTIVE |
| `imagekit-upload` | v151 | `false` | ACTIVE |
| `imagekit-watermark` | v104 | `true` | ACTIVE |
| `import-pipeline-photos` | v135 | `false` | ACTIVE |
| `proxy-image` | v105 | `false` | ACTIVE |
| `record-esign-consent` | v137 | `false` | ACTIVE |
| `send-magic-link` | v152 | `false` | ACTIVE |
| `store-credentials` | v88 | `false` | ACTIVE |
