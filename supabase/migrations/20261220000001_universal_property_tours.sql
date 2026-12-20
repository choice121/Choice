-- Choice Properties — Universal, Admin-Initiated, Stage-Tailored Property Tour Scheduling System
-- Migration: 20261220000001_universal_property_tours.sql
--
-- Design goals:
--   1. Zero forced prerequisites: works for unapplied prospects AND any application stage.
--   2. Zero public self-scheduling: strictly admin-created (direct schedule or expiring private invite link).
--   3. Token security: raw invite tokens are NEVER stored in PostgreSQL; only SHA-256 hex digests
--      (`invite_token_hash`) are persisted. Guest access goes solely through Edge Function `tour-respond`.
--   4. Full bilingual support (`en` | `es`) and complete audit trail (`property_tour_events`).
--   5. Backward-compatible with existing `property_reservations` and `property_tour_verifications`.

-- ── 1. Standalone property_tours table ────────────────────────────────────────
CREATE TABLE IF NOT EXISTS public.property_tours (
  id                       UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  tour_code                TEXT NOT NULL UNIQUE,
  app_id                   TEXT,
  property_id              TEXT,
  reservation_id           UUID REFERENCES public.property_reservations(id) ON DELETE SET NULL,
  stage                    TEXT NOT NULL DEFAULT 'prospect'
    CHECK (stage IN (
      'prospect',
      'applied_fee_pending',
      'under_review',
      'approved_holding_pending',
      'approved_holding_verified',
      'lease_move_in'
    )),
  status                   TEXT NOT NULL DEFAULT 'invite_sent'
    CHECK (status IN (
      'invite_sent',
      'pending_confirmation',
      'confirmed',
      'rescheduled',
      'completed',
      'cancelled',
      'expired'
    )),
  language                 TEXT NOT NULL DEFAULT 'en'
    CHECK (language IN ('en', 'es')),
  guest_name               TEXT NOT NULL,
  guest_email              TEXT,
  guest_phone              TEXT,
  property_address         TEXT NOT NULL,
  proposed_slots           JSONB NOT NULL DEFAULT '[]'::jsonb,
  selected_slot_id         TEXT,
  scheduled_at             TIMESTAMPTZ,
  previous_scheduled_at    TIMESTAMPTZ,
  timezone                 TEXT NOT NULL DEFAULT 'America/Chicago',
  duration_minutes         INTEGER NOT NULL DEFAULT 30
    CHECK (duration_minutes >= 10 AND duration_minutes <= 240),
  meeting_instructions     TEXT,
  coordinator_name         TEXT,
  coordinator_phone        TEXT,
  attendees                JSONB NOT NULL DEFAULT '[]'::jsonb,
  id_policy_acknowledged   BOOLEAN NOT NULL DEFAULT false,
  id_policy_acknowledged_at TIMESTAMPTZ,
  guest_notes              TEXT,
  admin_notes              TEXT,
  completion_notes         TEXT,
  confirmation_mode        TEXT NOT NULL DEFAULT 'admin_confirm'
    CHECK (confirmation_mode IN ('admin_confirm', 'auto_confirm')),
  invite_token_hash        TEXT UNIQUE,
  invite_expires_at        TIMESTAMPTZ,
  invite_opened_at         TIMESTAMPTZ,
  submitted_at             TIMESTAMPTZ,
  confirmed_at             TIMESTAMPTZ,
  confirmed_by             UUID REFERENCES auth.users(id) ON DELETE SET NULL,
  confirmed_by_email       TEXT,
  cancelled_at             TIMESTAMPTZ,
  cancelled_by             UUID REFERENCES auth.users(id) ON DELETE SET NULL,
  cancel_reason            TEXT,
  completed_at             TIMESTAMPTZ,
  completed_by             UUID REFERENCES auth.users(id) ON DELETE SET NULL,
  completed_by_email       TEXT,
  reminder_sent_at         TIMESTAMPTZ,
  created_by               UUID REFERENCES auth.users(id) ON DELETE SET NULL,
  created_by_email         TEXT,
  created_at               TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at               TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS idx_property_tours_app_id
  ON public.property_tours (app_id, created_at DESC)
  WHERE app_id IS NOT NULL;

CREATE INDEX IF NOT EXISTS idx_property_tours_reservation_id
  ON public.property_tours (reservation_id, created_at DESC)
  WHERE reservation_id IS NOT NULL;

CREATE INDEX IF NOT EXISTS idx_property_tours_status_sched
  ON public.property_tours (status, scheduled_at ASC);

CREATE INDEX IF NOT EXISTS idx_property_tours_stage
  ON public.property_tours (stage, created_at DESC);

CREATE INDEX IF NOT EXISTS idx_property_tours_expiry
  ON public.property_tours (status, invite_expires_at)
  WHERE status = 'invite_sent';

-- updated_at trigger
CREATE OR REPLACE FUNCTION public.set_property_tours_updated_at()
RETURNS trigger
LANGUAGE plpgsql
SET search_path TO 'public'
AS $function$
BEGIN
  NEW.updated_at := now();
  RETURN NEW;
END;
$function$;

DROP TRIGGER IF EXISTS trg_property_tours_updated_at ON public.property_tours;
CREATE TRIGGER trg_property_tours_updated_at
  BEFORE UPDATE ON public.property_tours
  FOR EACH ROW
  EXECUTE FUNCTION public.set_property_tours_updated_at();

-- Strict RLS: admins & service_role only. Zero direct anon access.
ALTER TABLE public.property_tours ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON TABLE public.property_tours FROM anon, authenticated, PUBLIC;
GRANT SELECT, INSERT, UPDATE, DELETE ON TABLE public.property_tours TO service_role;
GRANT SELECT, INSERT, UPDATE ON TABLE public.property_tours TO authenticated;

DROP POLICY IF EXISTS "Admins manage property tours" ON public.property_tours;
CREATE POLICY "Admins manage property tours"
  ON public.property_tours
  FOR ALL
  TO authenticated
  USING (public.is_admin())
  WITH CHECK (public.is_admin());

-- ── 2. Immutable tour audit trail ────────────────────────────────────────────
CREATE TABLE IF NOT EXISTS public.property_tour_events (
  id             UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  tour_id        UUID NOT NULL REFERENCES public.property_tours(id) ON DELETE CASCADE,
  event_type     TEXT NOT NULL,
  actor_type     TEXT NOT NULL CHECK (actor_type IN ('admin', 'guest', 'system')),
  actor_user_id  UUID REFERENCES auth.users(id) ON DELETE SET NULL,
  actor_email    TEXT,
  metadata       JSONB NOT NULL DEFAULT '{}'::jsonb,
  created_at     TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS idx_property_tour_events_tour
  ON public.property_tour_events (tour_id, created_at DESC);

ALTER TABLE public.property_tour_events ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON TABLE public.property_tour_events FROM anon, authenticated, PUBLIC;
GRANT SELECT, INSERT, UPDATE, DELETE ON TABLE public.property_tour_events TO service_role;
GRANT SELECT, INSERT ON TABLE public.property_tour_events TO authenticated;

DROP POLICY IF EXISTS "Admins manage property tour events" ON public.property_tour_events;
CREATE POLICY "Admins manage property tour events"
  ON public.property_tour_events
  FOR ALL
  TO authenticated
  USING (public.is_admin())
  WITH CHECK (public.is_admin());

-- ── 3. Extend property_tour_verifications for non-reservation / prospect tours ─
ALTER TABLE public.property_tour_verifications
  ALTER COLUMN reservation_id DROP NOT NULL,
  ALTER COLUMN app_id DROP NOT NULL,
  ALTER COLUMN property_id DROP NOT NULL;

ALTER TABLE public.property_tour_verifications
  ADD COLUMN IF NOT EXISTS tour_id UUID REFERENCES public.property_tours(id) ON DELETE SET NULL;

CREATE INDEX IF NOT EXISTS idx_property_tour_verifications_tour
  ON public.property_tour_verifications (tour_id, created_at DESC)
  WHERE tour_id IS NOT NULL;

-- ── 4. Extend admin_communication_logs to allow prospect tour SMS logs ───────
ALTER TABLE public.admin_communication_logs
  ALTER COLUMN app_id DROP NOT NULL;

ALTER TABLE public.admin_communication_logs
  ADD COLUMN IF NOT EXISTS tour_id UUID REFERENCES public.property_tours(id) ON DELETE SET NULL;

CREATE INDEX IF NOT EXISTS idx_admin_communication_logs_tour
  ON public.admin_communication_logs (tour_id, created_at DESC)
  WHERE tour_id IS NOT NULL;

-- ── 5. Helper RPC to expire overdue unsubmitted invite links ─────────────────
CREATE OR REPLACE FUNCTION public.expire_property_tour_invites()
RETURNS integer
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO 'public'
AS $function$
DECLARE
  v_count INTEGER;
BEGIN
  WITH expired AS (
    UPDATE public.property_tours
       SET status = 'expired',
           updated_at = now()
     WHERE status = 'invite_sent'
       AND invite_expires_at IS NOT NULL
       AND invite_expires_at <= now()
     RETURNING id
  ), logged AS (
    INSERT INTO public.property_tour_events (tour_id, event_type, actor_type, metadata)
    SELECT id, 'invite_expired', 'system', jsonb_build_object('reason', 'invite_expires_at_passed')
    FROM expired
  )
  SELECT count(*) INTO v_count FROM expired;

  RETURN COALESCE(v_count, 0);
END;
$function$;

REVOKE ALL ON FUNCTION public.expire_property_tour_invites() FROM anon, authenticated, PUBLIC;
GRANT EXECUTE ON FUNCTION public.expire_property_tour_invites() TO service_role;
