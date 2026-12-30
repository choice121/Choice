-- ============================================================================
-- Migration: 20261229000006_household_invite_hub_tracking.sql
-- Purpose:
--   Add invite open-tracking timestamps/counters and encrypted active-link
--   storage so primary applicants and admins can share the same active link
--   via Copy / SMS / WhatsApp / QR code, rotate links on demand, and see
--   Not Opened -> Opened -> Completed status without automated reminder crons.
-- ============================================================================

ALTER TABLE public.co_applicant_consent_tokens
  ADD COLUMN IF NOT EXISTS opened_at      TIMESTAMPTZ,
  ADD COLUMN IF NOT EXISTS last_opened_at TIMESTAMPTZ,
  ADD COLUMN IF NOT EXISTS open_count     INTEGER NOT NULL DEFAULT 0,
  ADD COLUMN IF NOT EXISTS invite_token_enc TEXT;

ALTER TABLE public.household_sync_members
  ADD COLUMN IF NOT EXISTS opened_at      TIMESTAMPTZ,
  ADD COLUMN IF NOT EXISTS last_opened_at TIMESTAMPTZ,
  ADD COLUMN IF NOT EXISTS open_count     INTEGER NOT NULL DEFAULT 0;

ALTER TABLE public.application_applicants
  ADD COLUMN IF NOT EXISTS invite_opened_at      TIMESTAMPTZ,
  ADD COLUMN IF NOT EXISTS invite_last_opened_at TIMESTAMPTZ,
  ADD COLUMN IF NOT EXISTS invite_open_count     INTEGER NOT NULL DEFAULT 0;
