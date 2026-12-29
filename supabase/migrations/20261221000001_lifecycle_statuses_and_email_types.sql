-- =============================================================================
-- Choice Properties — Additive Lifecycle Tracking Columns (v3.0)
-- Purely additive: zero deletions, zero changes to existing payment methods,
-- zero changes to existing constraints or data.
-- =============================================================================

ALTER TABLE public.applications
  ADD COLUMN IF NOT EXISTS conditional_approval_note TEXT,
  ADD COLUMN IF NOT EXISTS holding_period_days INTEGER,
  ADD COLUMN IF NOT EXISTS reserved_at TIMESTAMPTZ,
  ADD COLUMN IF NOT EXISTS welcome_sent_at TIMESTAMPTZ,
  ADD COLUMN IF NOT EXISTS post_move_in_followup_sent_at TIMESTAMPTZ,
  ADD COLUMN IF NOT EXISTS condition_reminder_sent_at TIMESTAMPTZ,
  ADD COLUMN IF NOT EXISTS first_rent_reminder_sent_at TIMESTAMPTZ,
  ADD COLUMN IF NOT EXISTS withdrawal_stage TEXT;

COMMENT ON COLUMN public.applications.holding_period_days IS 'Written exclusive hold window (7-14 days typical) set per offer.';
COMMENT ON COLUMN public.applications.reserved_at IS 'Timestamp when holding deposit was verified and property marked reserved.';
COMMENT ON COLUMN public.applications.conditional_approval_note IS 'Objective requirement(s) for conditional approval offers.';
COMMENT ON COLUMN public.applications.withdrawal_stage IS 'Stage at withdrawal: unpaid, paid_pre_review, paid_in_review, or holding_stage.';
