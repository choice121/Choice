# Choice Properties — Private Tour Scheduling System

## 1. Purpose & Core Principles

The **Choice Properties Tour Scheduling System** is an **admin-initiated, stage-tailored, bilingual (`en` / `es`)** property tour workflow that works at **any stage of the leasing journey — including prospects who have never applied**.

### Non-Negotiable Design Rules
1. **No Public Self-Scheduling**: There is intentionally NO public "Schedule a Tour" button or form on `index.html`, `listings.html`, or `property.html`. Every tour is initiated by an authenticated admin.
2. **No Forced Prerequisites**: Admins can schedule a tour OR send a private invite link for **any person at any stage** (unapplied prospect, unpaid fee, under review, approved without holding deposit, holding deposit verified, or lease/move-in).
3. **VIP Experience for Verified Holds**: Applicants in `approved_holding_verified` receive the richest experience: exclusive-hold badge, verified receipt ref, 100% move-in credit summary, household members pre-listed, progress timeline (`Payment Verified → Tour Scheduled → Walkthrough Done → Lease Ready`), check-in pass code, arrival instructions, and calendar downloads.
4. **Full Bilingual Support (`en` / `es`)**: All 8 email templates, the private guest page (`/tour.html`), `.ics` calendar invites, Google Calendar links, Tenant Portal tour card, and admin SMS templates work in both English and Spanish.
5. **Security & Privacy First**:
   - Raw invite tokens are **never** stored in PostgreSQL — only SHA-256 hex digests (`invite_token_hash`) are stored.
   - Public token access runs strictly through the `tour-respond` Edge Function with explicit field allowlisting (`toSafeGuestTour`).
   - `admin_notes`, `invite_token_hash`, internal user IDs, SSNs, income, credit details, and other applicants' data are never returned on private links, emails, or the Tenant Portal.
   - Resending an invite **rotates** the token hash and invalidates the previous link.
6. **Platform Policy Compliance**:
   - When referencing application fees (e.g., `prospect`, `applied_fee_pending`), templates strictly state **$50** (never free or waived).
   - Valid Government-issued photo ID is required for all adult attendees at check-in.

---

## 2. Architecture Overview

```text
Admin (/admin/tours.html or /admin/applications.html)
  └─▶ manage-tours (Edge Function, verify_jwt=true, admin_roles check)
        ├─▶ property_tours & property_tour_events (PostgreSQL, strict RLS)
        ├─▶ property_tour_verifications (Gov ID check-ins, reservation_id nullable)
        ├─▶ admin_communication_logs (SMS audit logs, app_id nullable)
        ├─▶ property_reservations (optional viewing status sync when linked)
        └─▶ GAS Email Relay (_shared/send-email.ts, raw_html mode)
              └─▶ Guest receives bilingual stage-tailored email + private link + .ics link

Guest (/tour.html?token=<raw_token>)
  └─▶ tour-respond (Edge Function, verify_jwt=false, SHA-256 token hash verified)
        ├─▶ POST { action: 'get' | 'submit' } — safe allowlisted projection & single-use slot submission
        └─▶ GET  ?token=...&action=ics       — RFC 5545 calendar download

Tenant Portal (/tenant/portal.html)
  └─▶ get-tenant-portal-app — returns safe `tours` array (no hashes/admin notes)
        └─▶ Renders Private Tour & Check-In Card + client-side .ics + Google Calendar link
```

---

## 3. Database Schema

Defined in `supabase/migrations/20261220000001_universal_property_tours.sql`:

| Object | Purpose | Access |
|---|---|---|
| `public.property_tours` | Standalone tour records (`app_id`, `property_id`, `reservation_id` all nullable) | RLS: `service_role` & `authenticated` admins only (`anon` revoked) |
| `public.property_tour_events` | Immutable audit trail (`invite_created`, `invite_opened`, `guest_submitted_request`, `tour_confirmed`, `tour_rescheduled`, `reminder_sent`, `attendee_id_checked`, `tour_completed`, `tour_cancelled`, `invite_expired`) | RLS: `service_role` & `authenticated` admins only (`anon` revoked) |
| `public.property_tour_verifications` | Extended with nullable `tour_id`, `reservation_id`, `app_id`, `property_id` so prospects without reservations can log Gov ID check-ins | RLS: existing admin-only policies |
| `public.admin_communication_logs` | Extended with nullable `app_id` and `tour_id` so prospect tour SMS actions can be logged | RLS: existing admin-only policies |
| `public.expire_property_tour_invites()` | RPC that marks overdue `invite_sent` rows past `invite_expires_at` as `expired` and logs `invite_expired` | `EXECUTE` restricted to `service_role` |

---

## 4. The 6 Stage-Tailored Experiences

Stage detection is **advisory only** (`detectTourStage(app, reservation)` in `supabase/functions/_shared/tour-email.ts`). Admins can always override the stage manually.

| Stage Key | Auto-Detection Condition | Experience |
|---|---|---|
| `prospect` | No application linked | Private preview invite, $50 application fee note post-tour |
| `applied_fee_pending` | App exists, fee unpaid | Walkthrough invite with reminder that $50 fee is pending & touring doesn't hold unit |
| `under_review` | Fee paid / under review / waitlisted / info required | Active review walkthrough invite, clarifies touring does not yet reserve |
| `approved_holding_pending` | Approved, no verified holding deposit | Congratulatory approved tour invite, reminds property stays open until hold verified |
| `approved_holding_verified` | Holding payment verified | **VIP flagship experience**: exclusive hold badge, receipt ref, 100% move-in credit summary, household attendee checkboxes, progress timeline |
| `lease_move_in` | Lease sent / signed / executed or move-in scheduled | Move-in walkthrough & orientation pass |

---

## 5. Booking Modes

### Option A — Schedule Directly (`action: 'create_direct'`)
1. Admin sets exact date/time, timezone, duration, stage, language (`en`/`es`), coordinator contact, and arrival instructions.
2. Tour is created immediately with `status = 'confirmed'`.
3. Opaque token is generated (SHA-256 hashed in DB) so the confirmation email contains a working `.ics` download link and view-pass link.
4. Confirmation email is dispatched immediately (optional toggle).
5. If linked to an active `property_reservations` row, `viewing_scheduled_at` / `viewing_status` are synced.

### Option B — Send Private Invite Link (`action: 'create_invite'`)
1. Admin offers 1–4+ approved time slots, picks link expiry (`24h`, `48h` default, `72h`, `7d`), language (`en`/`es`), and submission behavior:
   - `admin_confirm` (**default**): Guest request sets status to `pending_confirmation`; admin approves via **Confirm Time**.
   - `auto_confirm`: Guest selection immediately sets status to `confirmed` and sends confirmation pass + `.ics`.
2. Admin receives the one-time private URL (`/tour.html?token=...`) and stage-specific bilingual SMS copy.
3. Guest opens link (no login required), picks a slot, checks/adds adult attendees, acknowledges the photo ID requirement, adds optional note, and submits.
4. Guest receives confirmation/pending email; admin receives alert email with direct link to `/admin/tours.html`.

---

## 6. Edge Functions & Actions

### `manage-tours` (`verify_jwt = true`, admin-only)
Registered in `supabase/config.toml`. Actions via `POST` JSON `{ action, ... }`:
- `list` — filter by `stage`, `status`, `app_id`, `search`; returns `tours` (hash stripped) and `stats`
- `get_for_app` — loads tours, `detected_stage`, prefilled `household`, `vip_summary`, ID verifications, and SMS logs for an application
- `get` — single tour detail + `events`, `verifications`, `sms_logs`
- `create_direct` — direct confirmed booking + confirmation email + `.ics`
- `create_invite` — expiring private invite link + invite email
- `confirm` — approve a `pending_confirmation` tour (rotates token, sends confirmation pass + `.ics`)
- `reschedule` — move to new time (stores `previous_scheduled_at`, rotates token, sends rescheduled email)
- `resend_invite` — rotates token hash, extends expiry, re-emails invite
- `send_reminder` — sends reminder email with fresh `.ics` link
- `cancel` — marks cancelled with reason, notifies guest, updates linked reservation
- `complete` — marks completed with notes, sends stage-specific thank-you email, updates linked reservation
- `verify_attendee` — inserts Government ID check-in record into `property_tour_verifications`
- `log_sms` — records copied / opened SMS action into `admin_communication_logs`
- `download_ics` — returns RFC 5545 `.ics` text for admin download

### `tour-respond` (`verify_jwt = false`, token-gated)
- `POST { action: 'get', token }` — validates SHA-256 hash, checks expiry, logs `invite_opened` once, returns allowlisted tour object + VIP summary
- `POST { action: 'submit', token, selected_slot_id, attendees, id_policy_acknowledged, guest_notes, language }` — atomic single-use transition guarded by `.eq('status', 'invite_sent')`
- `GET ?token=...&action=ics` — downloads RFC 5545 `.ics` file with `Cache-Control: no-store`

---

## 7. Email Templates (`supabase/functions/_shared/tour-email.ts`)

All 8 templates support both `en` and `es` and reuse the GAS relay (`_shared/send-email.ts` `raw_html` mode — zero changes required to `GAS-EMAIL-RELAY.gs`):

1. `tourInviteEmail` — Private invite link with proposed slots & expiry
2. `tourRequestReceivedEmail` — Guest receipt when awaiting admin approval
3. `tourAdminAlertEmail` — Internal alert to `getAdminEmails()` on guest submission
4. `tourConfirmedEmail` — Official tour pass with `.ics` + Google Calendar links (VIP layout for `approved_holding_verified`)
5. `tourReminderEmail` — Upcoming reminder with photo ID requirement & calendar links
6. `tourRescheduledEmail` — Previous vs new time + updated calendar links
7. `tourCancelledEmail` — Cancellation notice with optional reason
8. `tourCompletedEmail` — Thank-you & stage-specific next step

Additionally, `holdingFeeReceivedHtml` in `supabase/functions/_shared/email.ts` now lists **Private Property Tour** as Step 1 of "What Happens Next".

---

## 8. Files Added / Modified

- **Migration**: `supabase/migrations/20261220000001_universal_property_tours.sql`
- **Config**: `supabase/config.toml` (`manage-tours`, `tour-respond`)
- **Shared Modules**:
  - `supabase/functions/_shared/tour-email.ts`
  - `supabase/functions/_shared/tour-security.ts`
  - `supabase/functions/_shared/email.ts` (updated `holdingFeeReceivedHtml`)
- **Edge Functions**:
  - `supabase/functions/manage-tours/index.ts`
  - `supabase/functions/tour-respond/index.ts`
  - `supabase/functions/get-tenant-portal-app/index.ts` (returns safe `tours` array)
- **Private Guest Page**:
  - `tour.html` (also added to `scripts/copy-static-to-dist.js`)
  - `js/tenant/tour.js`
- **Admin UI**:
  - `admin/tours.html`
  - `js/admin/tours.js`
  - `js/cp-chrome.js` (added `Tours` nav link in desktop & mobile drawer)
  - `js/admin/applications.js` (fixed `res?.transaction_ref`, added always-unlocked stage-aware Tour Panel & bilingual SMS)
- **API Client**: `js/cp-api.js` (`CP.Tours`)
- **Tenant Portal**: `js/tenant/portal.js` (bilingual Private Tour & Check-In Card + client-side `.ics` & Google Calendar)
- **Automated Verification**: `scripts/test-tour-system.mjs`

---

## 9. Deployment & Testing Safely

1. Apply migration `20261220000001_universal_property_tours.sql` to Supabase (`tlfmwetmhthpyrytrcfo`).
2. Push to `main` on `choice121/Choice` — `.github/workflows/supabase-deploy.yml` automatically deploys `manage-tours`, `tour-respond`, and `get-tenant-portal-app`, and Cloudflare Pages deploys the static site.
3. Run offline unit verification anytime:
   ```bash
   node scripts/test-tour-system.mjs
   ```
4. **Never test against real submitted production applications.** For any live smoke test, create a synthetic `prospect` tour with `app_id: null` and a clearly labeled test name (e.g., `Synthetic Test Guest`), verify the invite link & `.ics` download, and delete the synthetic row immediately afterward.
