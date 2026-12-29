-- Choice Properties — Reservation Workflow Hardening, Tour Attendee Gov ID Verification,
-- Financial Credit Accounting, and Admin Communication Logs (2026-12-02)

-- 1. Configurable property reservation terms (no hardcoded fallback amounts)
ALTER TABLE public.properties
  ADD COLUMN IF NOT EXISTS default_reservation_amount NUMERIC(10,2)
    CHECK (default_reservation_amount IS NULL OR default_reservation_amount > 0),
  ADD COLUMN IF NOT EXISTS reservation_terms_notes TEXT;

-- 2. Lease ledger parity columns for reservation deposit & 100% move-in credit
ALTER TABLE public.leases
  ADD COLUMN IF NOT EXISTS holding_fee_amount NUMERIC(10,2),
  ADD COLUMN IF NOT EXISTS holding_fee_credit_amount NUMERIC(10,2) DEFAULT 0;

-- 3. Rich documented terms & cancellation/refund audit metadata on property_reservations
ALTER TABLE public.property_reservations
  ADD COLUMN IF NOT EXISTS payment_instructions TEXT,
  ADD COLUMN IF NOT EXISTS refund_policy TEXT,
  ADD COLUMN IF NOT EXISTS cancellation_terms TEXT,
  ADD COLUMN IF NOT EXISTS expiration_policy TEXT,
  ADD COLUMN IF NOT EXISTS cancelled_at TIMESTAMPTZ,
  ADD COLUMN IF NOT EXISTS cancelled_by UUID REFERENCES auth.users(id) ON DELETE SET NULL,
  ADD COLUMN IF NOT EXISTS cancellation_reason TEXT,
  ADD COLUMN IF NOT EXISTS refund_status TEXT NOT NULL DEFAULT 'none',
  ADD COLUMN IF NOT EXISTS verified_by_email TEXT,
  ADD COLUMN IF NOT EXISTS payment_proof_url TEXT;

DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint
    WHERE conname = 'property_reservations_refund_status_check'
      AND conrelid = 'public.property_reservations'::regclass
  ) THEN
    ALTER TABLE public.property_reservations
      ADD CONSTRAINT property_reservations_refund_status_check
      CHECK (refund_status IN ('none', 'pending', 'refunded', 'forfeited', 'credited'));
  END IF;
END $$;

-- 4. Narrow the single-open-property unique index so ONLY verified/active holds
-- (not unverified 'offered' proposals) lock a property exclusively.
DROP INDEX IF EXISTS public.property_reservations_one_open_property;
CREATE UNIQUE INDEX property_reservations_one_open_property
  ON public.property_reservations USING btree (property_id)
  WHERE (status = ANY (ARRAY['payment_verified'::text, 'viewing_scheduled'::text, 'viewed'::text, 'lease_pending'::text]));

-- 5. Tour attendee Government ID verification records (admin-only)
CREATE TABLE IF NOT EXISTS public.property_tour_verifications (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  reservation_id UUID NOT NULL REFERENCES public.property_reservations(id) ON DELETE CASCADE,
  app_id TEXT NOT NULL,
  property_id TEXT NOT NULL,
  attendee_name TEXT NOT NULL,
  attendee_email TEXT,
  attendee_phone TEXT,
  applicant_id UUID,
  government_id_type TEXT NOT NULL,
  id_reference_last4 TEXT,
  verification_status TEXT NOT NULL DEFAULT 'pending'
    CHECK (verification_status IN ('pending', 'verified', 'denied', 'exception_approved')),
  exception_reason TEXT,
  verified_by_user_id UUID REFERENCES auth.users(id) ON DELETE SET NULL,
  verified_by_email TEXT,
  verified_at TIMESTAMPTZ,
  notes TEXT,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS idx_property_tour_verifications_res
  ON public.property_tour_verifications (reservation_id, created_at DESC);
CREATE INDEX IF NOT EXISTS idx_property_tour_verifications_app
  ON public.property_tour_verifications (app_id, created_at DESC);

ALTER TABLE public.property_tour_verifications ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON TABLE public.property_tour_verifications FROM anon, authenticated, PUBLIC;
GRANT SELECT, INSERT, UPDATE, DELETE ON TABLE public.property_tour_verifications TO service_role;
GRANT SELECT, INSERT, UPDATE ON TABLE public.property_tour_verifications TO authenticated;

DROP POLICY IF EXISTS "Admins manage tour verifications" ON public.property_tour_verifications;
CREATE POLICY "Admins manage tour verifications"
  ON public.property_tour_verifications
  FOR ALL
  TO authenticated
  USING (public.is_admin())
  WITH CHECK (public.is_admin());

-- 6. Admin SMS & communication dispatch audit logs (admin-only)
CREATE TABLE IF NOT EXISTS public.admin_communication_logs (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  app_id TEXT NOT NULL,
  reservation_id UUID REFERENCES public.property_reservations(id) ON DELETE SET NULL,
  channel TEXT NOT NULL DEFAULT 'sms'
    CHECK (channel IN ('sms', 'email')),
  template_key TEXT NOT NULL,
  template_label TEXT,
  recipient_phone TEXT,
  message_body TEXT NOT NULL,
  rendered_terms JSONB NOT NULL DEFAULT '{}'::jsonb,
  delivery_status TEXT NOT NULL DEFAULT 'copied'
    CHECK (delivery_status IN ('sent', 'copied', 'opened_sms_app', 'failed', 'blocked', 'logged')),
  provider TEXT NOT NULL DEFAULT 'manual_admin_sms',
  error_message TEXT,
  actor_user_id UUID REFERENCES auth.users(id) ON DELETE SET NULL,
  actor_email TEXT,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS idx_admin_communication_logs_app
  ON public.admin_communication_logs (app_id, created_at DESC);

ALTER TABLE public.admin_communication_logs ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON TABLE public.admin_communication_logs FROM anon, authenticated, PUBLIC;
GRANT SELECT, INSERT, UPDATE, DELETE ON TABLE public.admin_communication_logs TO service_role;
GRANT SELECT, INSERT ON TABLE public.admin_communication_logs TO authenticated;

DROP POLICY IF EXISTS "Admins manage communication logs" ON public.admin_communication_logs;
CREATE POLICY "Admins manage communication logs"
  ON public.admin_communication_logs
  FOR ALL
  TO authenticated
  USING (public.is_admin())
  WITH CHECK (public.is_admin());

-- 7. Update expire_property_reservations so unpaid offers expire without touching properties.status,
--    while expired verified holds restore properties.status = previous_property_status.
CREATE OR REPLACE FUNCTION public.expire_property_reservations()
RETURNS integer
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO 'public'
AS $function$
DECLARE
  v_expired INTEGER;
BEGIN
  WITH expired AS (
    UPDATE public.property_reservations
      SET status = 'expired',
          refund_status = CASE
            WHEN payment_verified_at IS NOT NULL AND refund_status = 'credited' THEN 'pending'
            ELSE refund_status
          END,
          updated_at = now()
      WHERE (status = 'offered' AND payment_due_at <= now())
         OR (status IN ('payment_verified', 'viewing_scheduled', 'viewed', 'lease_pending') AND hold_expires_at <= now())
      RETURNING id, app_id, property_id, previous_property_status, payment_verified_at
  ), restored AS (
    UPDATE public.properties p
      SET status = e.previous_property_status
      FROM expired e
      WHERE p.id = e.property_id
        AND e.payment_verified_at IS NOT NULL
        AND p.status::text = 'paused'
      RETURNING p.id
  ), applications_updated AS (
    UPDATE public.applications a
      SET holding_fee_requested = false,
          holding_fee_credit_amount = CASE
            WHEN COALESCE(a.holding_fee_paid, false) = false THEN 0
            ELSE COALESCE(a.holding_fee_credit_amount, 0)
          END,
          updated_at = now()
      FROM expired e
      WHERE a.app_id = e.app_id
      RETURNING a.id
  )
  SELECT count(*) INTO v_expired FROM expired;

  RETURN v_expired;
END;
$function$;

-- 8. Replace admin_create_property_reservation_offer:
--    - Does NOT pause or hold the property while unverified ('offered')
--    - Stores documented refund/cancellation/expiration/payment instructions
--    - Allows updating an existing unverified 'offered' offer on the same application
DROP FUNCTION IF EXISTS public.admin_create_property_reservation_offer(text, numeric, timestamp with time zone, integer, integer, uuid);
CREATE OR REPLACE FUNCTION public.admin_create_property_reservation_offer(
  p_app_id text,
  p_amount numeric,
  p_payment_due_at timestamp with time zone,
  p_holding_period_hours integer,
  p_viewing_period_hours integer,
  p_actor uuid,
  p_payment_instructions text DEFAULT NULL::text,
  p_refund_policy text DEFAULT NULL::text,
  p_cancellation_terms text DEFAULT NULL::text,
  p_expiration_policy text DEFAULT NULL::text
)
RETURNS public.property_reservations
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO 'public', 'auth'
AS $function$
DECLARE
  v_app public.applications%ROWTYPE;
  v_property public.properties%ROWTYPE;
  v_reservation public.property_reservations%ROWTYPE;
  v_conflict_id UUID;
BEGIN
  IF auth.role() <> 'service_role' AND NOT public.is_admin() THEN
    RAISE EXCEPTION 'Reservation offers must be created by the authorized admin workflow';
  END IF;

  PERFORM public.expire_property_reservations();

  IF p_amount IS NULL OR p_amount <= 0 THEN
    RAISE EXCEPTION 'Reservation amount must be greater than zero';
  END IF;
  IF p_payment_due_at IS NULL OR p_payment_due_at <= now() THEN
    RAISE EXCEPTION 'Payment deadline must be in the future';
  END IF;
  IF p_holding_period_hours IS NULL OR p_holding_period_hours <= 0 THEN
    RAISE EXCEPTION 'Holding period must be greater than zero';
  END IF;
  IF p_viewing_period_hours IS NULL OR p_viewing_period_hours <= 0 OR p_viewing_period_hours > p_holding_period_hours THEN
    RAISE EXCEPTION 'Viewing period must be positive and fit within the holding period';
  END IF;

  SELECT * INTO v_app
    FROM public.applications
    WHERE app_id = p_app_id
    FOR UPDATE;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'Application not found';
  END IF;
  IF v_app.status::text <> 'approved' THEN
    RAISE EXCEPTION 'Application must be approved before a reservation offer is created';
  END IF;
  IF v_app.property_id IS NULL THEN
    RAISE EXCEPTION 'Application has no property';
  END IF;

  SELECT * INTO v_property
    FROM public.properties
    WHERE id = v_app.property_id
    FOR UPDATE;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'Property not found';
  END IF;

  SELECT id INTO v_conflict_id
    FROM public.property_reservations
    WHERE property_id = v_app.property_id
      AND app_id <> p_app_id
      AND status IN ('payment_verified', 'viewing_scheduled', 'viewed', 'lease_pending')
    LIMIT 1;
  IF v_conflict_id IS NOT NULL THEN
    RAISE EXCEPTION 'This property is already reserved by another verified payment';
  END IF;

  IF v_property.status::text NOT IN ('active', 'private_placement') THEN
    RAISE EXCEPTION 'Property is not currently available for a reservation offer';
  END IF;

  SELECT * INTO v_reservation
    FROM public.property_reservations
    WHERE app_id = p_app_id
      AND status IN ('offered', 'payment_verified', 'viewing_scheduled', 'viewed', 'lease_pending')
    FOR UPDATE;

  IF FOUND THEN
    IF v_reservation.status <> 'offered' THEN
      RETURN v_reservation;
    END IF;

    UPDATE public.property_reservations
      SET amount = p_amount,
          credit_amount = p_amount,
          payment_due_at = p_payment_due_at,
          holding_period_hours = p_holding_period_hours,
          viewing_period_hours = p_viewing_period_hours,
          payment_instructions = COALESCE(NULLIF(trim(COALESCE(p_payment_instructions, '')), ''), payment_instructions),
          refund_policy = COALESCE(NULLIF(trim(COALESCE(p_refund_policy, '')), ''), refund_policy),
          cancellation_terms = COALESCE(NULLIF(trim(COALESCE(p_cancellation_terms, '')), ''), cancellation_terms),
          expiration_policy = COALESCE(NULLIF(trim(COALESCE(p_expiration_policy, '')), ''), expiration_policy),
          updated_at = now()
      WHERE id = v_reservation.id
      RETURNING * INTO v_reservation;
  ELSE
    INSERT INTO public.property_reservations (
      app_id, property_id, amount, credit_amount, payment_due_at,
      holding_period_hours, viewing_period_hours, previous_property_status, created_by,
      payment_instructions, refund_policy, cancellation_terms, expiration_policy
    ) VALUES (
      p_app_id, v_app.property_id, p_amount, p_amount, p_payment_due_at,
      p_holding_period_hours, p_viewing_period_hours, v_property.status, p_actor,
      NULLIF(trim(COALESCE(p_payment_instructions, '')), ''),
      NULLIF(trim(COALESCE(p_refund_policy, '')), ''),
      NULLIF(trim(COALESCE(p_cancellation_terms, '')), ''),
      NULLIF(trim(COALESCE(p_expiration_policy, '')), '')
    ) RETURNING * INTO v_reservation;
  END IF;

  -- Keep properties.status UNCHANGED on unverified offer; only record the requested offer on the application.
  UPDATE public.applications
    SET holding_fee_requested = true,
        holding_fee_requested_at = COALESCE(holding_fee_requested_at, now()),
        holding_fee_amount = p_amount,
        holding_fee_due_date = p_payment_due_at::date,
        holding_fee_paid = false,
        holding_fee_paid_at = NULL,
        holding_fee_credit_amount = 0,
        updated_at = now()
    WHERE app_id = p_app_id;

  RETURN v_reservation;
EXCEPTION
  WHEN unique_violation THEN
    RAISE EXCEPTION 'This property or application already has an active reservation';
END;
$function$;

-- 9. Replace admin_verify_property_reservation_payment:
--    - Atomically locks property + reservation FOR UPDATE
--    - Verifies property is still active/private_placement and unreserved
--    - Transitions property status to 'paused' ONLY upon verified & recorded payment
--    - Cancels competing unverified offers on the same property
DROP FUNCTION IF EXISTS public.admin_verify_property_reservation_payment(text, numeric, text, text, uuid);
CREATE OR REPLACE FUNCTION public.admin_verify_property_reservation_payment(
  p_app_id text,
  p_amount numeric,
  p_payment_method text,
  p_transaction_ref text,
  p_actor uuid,
  p_actor_email text DEFAULT NULL::text,
  p_payment_proof_url text DEFAULT NULL::text
)
RETURNS public.property_reservations
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO 'public', 'auth'
AS $function$
DECLARE
  v_reservation public.property_reservations%ROWTYPE;
  v_property public.properties%ROWTYPE;
  v_method TEXT := NULLIF(trim(COALESCE(p_payment_method, '')), '');
  v_ref TEXT := NULLIF(trim(COALESCE(p_transaction_ref, '')), '');
  v_other_hold UUID;
BEGIN
  IF auth.role() <> 'service_role' AND NOT public.is_admin() THEN
    RAISE EXCEPTION 'Reservation payment must be verified by the authorized admin workflow';
  END IF;

  PERFORM public.expire_property_reservations();

  SELECT * INTO v_reservation
    FROM public.property_reservations
    WHERE app_id = p_app_id
      AND status IN ('offered', 'payment_verified')
    FOR UPDATE;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'No open reservation offer was found for this application';
  END IF;

  IF v_reservation.status = 'payment_verified' THEN
    IF p_amount = v_reservation.amount
       AND v_method = v_reservation.payment_method
       AND v_ref = v_reservation.transaction_ref THEN
      RETURN v_reservation;
    END IF;
    RAISE EXCEPTION 'Reservation payment was already verified with different details';
  END IF;

  IF now() >= v_reservation.payment_due_at THEN
    RAISE EXCEPTION 'The payment window has expired; issue a new reservation offer';
  END IF;
  IF p_amount IS NULL OR p_amount <> v_reservation.amount THEN
    RAISE EXCEPTION 'Verified payment amount (%) must match the reservation offer (%)', p_amount, v_reservation.amount;
  END IF;
  IF v_method IS NULL OR v_ref IS NULL THEN
    RAISE EXCEPTION 'Payment method and verification reference are required before reserving the property';
  END IF;

  SELECT * INTO v_property
    FROM public.properties
    WHERE id = v_reservation.property_id
    FOR UPDATE;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'Associated property not found';
  END IF;

  SELECT id INTO v_other_hold
    FROM public.property_reservations
    WHERE property_id = v_reservation.property_id
      AND id <> v_reservation.id
      AND status IN ('payment_verified', 'viewing_scheduled', 'viewed', 'lease_pending')
    LIMIT 1;

  IF v_other_hold IS NOT NULL OR v_property.status::text NOT IN ('active', 'private_placement') THEN
    RAISE EXCEPTION 'Property is no longer available — another verified reservation or listing update occurred first';
  END IF;

  UPDATE public.property_reservations
    SET status = 'payment_verified',
        payment_method = v_method,
        transaction_ref = v_ref,
        payment_verified_at = now(),
        payment_verified_by = p_actor,
        verified_by_email = NULLIF(trim(COALESCE(p_actor_email, '')), ''),
        payment_proof_url = NULLIF(trim(COALESCE(p_payment_proof_url, '')), ''),
        previous_property_status = v_property.status,
        hold_expires_at = now() + (v_reservation.holding_period_hours * interval '1 hour'),
        viewing_deadline_at = now() + (v_reservation.viewing_period_hours * interval '1 hour'),
        refund_status = 'credited',
        updated_at = now()
    WHERE id = v_reservation.id
    RETURNING * INTO v_reservation;

  -- Now pause the property so it is held exclusively and new applications are paused.
  UPDATE public.properties
    SET status = 'paused'
    WHERE id = v_property.id;

  -- Cancel competing unverified offers on the same property.
  WITH cancelled_offers AS (
    UPDATE public.property_reservations
      SET status = 'cancelled',
          cancelled_at = now(),
          cancellation_reason = 'Property reserved by another verified payment',
          updated_at = now()
      WHERE property_id = v_property.id
        AND id <> v_reservation.id
        AND status = 'offered'
      RETURNING app_id
  )
  UPDATE public.applications a
    SET holding_fee_requested = false,
        holding_fee_credit_amount = 0,
        updated_at = now()
    FROM cancelled_offers c
    WHERE a.app_id = c.app_id;

  -- Sync financial verification & 100% credit amount to application.
  UPDATE public.applications
    SET holding_fee_requested = true,
        holding_fee_amount = v_reservation.amount,
        holding_fee_paid = true,
        holding_fee_paid_at = COALESCE(holding_fee_paid_at, now()),
        holding_fee_payment_method = v_reservation.payment_method,
        holding_fee_transaction_ref = v_reservation.transaction_ref,
        holding_fee_credit_amount = v_reservation.credit_amount,
        updated_at = now()
    WHERE app_id = p_app_id;

  RETURN v_reservation;
END;
$function$;

-- 10. Admin cancellation / release of a reservation or offer
CREATE OR REPLACE FUNCTION public.admin_cancel_property_reservation(
  p_app_id text,
  p_reason text DEFAULT NULL::text,
  p_refund_status text DEFAULT 'none'::text,
  p_actor uuid DEFAULT NULL::uuid
)
RETURNS public.property_reservations
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO 'public', 'auth'
AS $function$
DECLARE
  v_reservation public.property_reservations%ROWTYPE;
  v_old_status TEXT;
BEGIN
  IF auth.role() <> 'service_role' AND NOT public.is_admin() THEN
    RAISE EXCEPTION 'Admin access required';
  END IF;

  IF p_refund_status NOT IN ('none', 'pending', 'refunded', 'forfeited', 'credited') THEN
    RAISE EXCEPTION 'Invalid refund_status: %', p_refund_status;
  END IF;

  SELECT * INTO v_reservation
    FROM public.property_reservations
    WHERE app_id = p_app_id
      AND status IN ('offered', 'payment_verified', 'viewing_scheduled', 'viewed', 'lease_pending')
    FOR UPDATE;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'No open reservation or offer was found for this application';
  END IF;

  v_old_status := v_reservation.status;

  UPDATE public.property_reservations
    SET status = 'cancelled',
        cancelled_at = now(),
        cancelled_by = p_actor,
        cancellation_reason = NULLIF(trim(COALESCE(p_reason, '')), ''),
        refund_status = p_refund_status,
        updated_at = now()
    WHERE id = v_reservation.id
    RETURNING * INTO v_reservation;

  IF v_old_status IN ('payment_verified', 'viewing_scheduled', 'viewed', 'lease_pending') THEN
    UPDATE public.properties
      SET status = v_reservation.previous_property_status
      WHERE id = v_reservation.property_id
        AND status::text = 'paused';
  END IF;

  UPDATE public.applications
    SET holding_fee_requested = false,
        holding_fee_paid = CASE
          WHEN v_old_status = 'offered' OR p_refund_status IN ('refunded', 'forfeited', 'none') THEN false
          ELSE holding_fee_paid
        END,
        holding_fee_paid_at = CASE
          WHEN v_old_status = 'offered' OR p_refund_status IN ('refunded', 'forfeited', 'none') THEN NULL
          ELSE holding_fee_paid_at
        END,
        holding_fee_credit_amount = CASE
          WHEN v_old_status = 'offered' OR p_refund_status IN ('refunded', 'forfeited', 'none') THEN 0
          ELSE holding_fee_credit_amount
        END,
        updated_at = now()
    WHERE app_id = p_app_id;

  RETURN v_reservation;
END;
$function$;

-- 11. Replace admin_complete_property_viewing to enforce attendee Government ID verification
--     (or audited exception reason) before completing a property viewing.
DROP FUNCTION IF EXISTS public.admin_complete_property_viewing(text, text, uuid);
CREATE OR REPLACE FUNCTION public.admin_complete_property_viewing(
  p_app_id text,
  p_viewing_notes text DEFAULT NULL::text,
  p_actor uuid DEFAULT NULL::uuid,
  p_exception_reason text DEFAULT NULL::text,
  p_actor_email text DEFAULT NULL::text
)
RETURNS public.property_reservations
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO 'public', 'auth'
AS $function$
DECLARE
  v_reservation public.property_reservations%ROWTYPE;
  v_verified_count INTEGER := 0;
  v_exc TEXT := NULLIF(trim(COALESCE(p_exception_reason, '')), '');
BEGIN
  IF auth.role() <> 'service_role' AND NOT public.is_admin() THEN
    RAISE EXCEPTION 'Admin access required';
  END IF;

  SELECT * INTO v_reservation
    FROM public.property_reservations
    WHERE app_id = p_app_id
      AND status = 'viewing_scheduled'
    FOR UPDATE;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'No scheduled viewing was found';
  END IF;

  SELECT count(*) INTO v_verified_count
    FROM public.property_tour_verifications
    WHERE reservation_id = v_reservation.id
      AND verification_status IN ('verified', 'exception_approved');

  IF v_verified_count = 0 THEN
    IF v_exc IS NULL OR length(v_exc) < 5 THEN
      RAISE EXCEPTION 'Attendee Government ID verification is required before completing this viewing (or provide a documented exception reason of at least 5 characters)';
    END IF;

    INSERT INTO public.property_tour_verifications (
      reservation_id, app_id, property_id, attendee_name, government_id_type,
      verification_status, exception_reason, verified_by_user_id, verified_by_email,
      verified_at, notes
    ) VALUES (
      v_reservation.id, v_reservation.app_id, v_reservation.property_id,
      'Admin Exception Override', 'exception',
      'exception_approved', v_exc, p_actor, NULLIF(trim(COALESCE(p_actor_email, '')), ''),
      now(), COALESCE(NULLIF(trim(COALESCE(p_viewing_notes, '')), ''), v_exc)
    );

    INSERT INTO public.admin_actions (
      user_id, action, target_type, target_id, metadata
    ) VALUES (
      p_actor, 'tour_id_verification_exception', 'application', v_reservation.app_id,
      jsonb_build_object(
        'app_id', v_reservation.app_id,
        'reservation_id', v_reservation.id,
        'exception_reason', v_exc,
        'actor', COALESCE(NULLIF(trim(COALESCE(p_actor_email, '')), ''), 'admin')
      )
    );
  END IF;

  UPDATE public.property_reservations
    SET status = 'viewed',
        viewing_status = 'completed',
        viewing_notes = COALESCE(NULLIF(trim(COALESCE(p_viewing_notes, '')), ''), viewing_notes),
        viewing_updated_by = p_actor,
        updated_at = now()
    WHERE id = v_reservation.id
    RETURNING * INTO v_reservation;

  RETURN v_reservation;
END;
$function$;

-- 12. Ensure co-signed lease completes reservation regardless of intermediate viewing stage
CREATE OR REPLACE FUNCTION public.complete_property_reservation_after_lease()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO 'public'
AS $function$
DECLARE
  v_property_id TEXT;
BEGIN
  UPDATE public.property_reservations
    SET status = 'completed',
        refund_status = 'credited',
        lease_completed_at = now(),
        lease_completed_by = auth.uid(),
        updated_at = now()
    WHERE app_id = NEW.app_id
      AND status IN ('payment_verified', 'viewing_scheduled', 'viewed', 'lease_pending')
    RETURNING property_id INTO v_property_id;

  IF FOUND THEN
    UPDATE public.properties
      SET status = 'rented'
      WHERE id = v_property_id
        AND status::text = 'paused';
  END IF;

  RETURN NEW;
END;
$function$;

-- 13. Update tenant_reservation_state and tenant_portal_state to expose safe documented terms
CREATE OR REPLACE FUNCTION public.tenant_reservation_state(p_app_id text)
RETURNS json
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO 'public', 'auth'
AS $function$
DECLARE
  v_uid UUID := auth.uid();
  v_email TEXT := auth.email();
  v_app public.applications%ROWTYPE;
  v_reservation JSON;
BEGIN
  IF v_uid IS NULL THEN
    RETURN json_build_object('success', false, 'error', 'Not authenticated');
  END IF;

  SELECT * INTO v_app FROM public.applications WHERE app_id = p_app_id;
  IF NOT FOUND THEN
    RETURN json_build_object('success', false, 'error', 'Application not found');
  END IF;

  IF NOT (
    COALESCE(v_app.applicant_user_id = v_uid, false)
    OR (v_email IS NOT NULL AND lower(COALESCE(v_app.email, '')) = lower(v_email))
    OR (v_email IS NOT NULL AND lower(COALESCE(v_app.co_applicant_email, '')) = lower(v_email))
    OR EXISTS (
      SELECT 1 FROM public.application_applicants aa
      WHERE aa.application_id = v_app.id AND v_email IS NOT NULL AND lower(COALESCE(aa.email, '')) = lower(v_email)
    )
    OR EXISTS (
      SELECT 1 FROM public.co_applicants c
      WHERE c.app_id = p_app_id AND v_email IS NOT NULL AND lower(c.email) = lower(v_email)
    )
  ) THEN
    RETURN json_build_object('success', false, 'error', 'Access denied');
  END IF;

  SELECT json_build_object(
    'id', r.id,
    'status', r.status,
    'amount', r.amount,
    'credit_amount', r.credit_amount,
    'payment_due_at', r.payment_due_at,
    'holding_period_hours', r.holding_period_hours,
    'viewing_period_hours', r.viewing_period_hours,
    'hold_expires_at', r.hold_expires_at,
    'viewing_deadline_at', r.viewing_deadline_at,
    'viewing_status', r.viewing_status,
    'viewing_scheduled_at', r.viewing_scheduled_at,
    'payment_verified_at', r.payment_verified_at,
    'payment_instructions', r.payment_instructions,
    'refund_policy', r.refund_policy,
    'cancellation_terms', r.cancellation_terms,
    'expiration_policy', r.expiration_policy,
    'refund_status', r.refund_status,
    'updated_at', r.updated_at
  ) INTO v_reservation
  FROM public.property_reservations r
  WHERE r.app_id = p_app_id
  ORDER BY r.created_at DESC
  LIMIT 1;

  RETURN json_build_object('success', true, 'reservation', v_reservation);
END;
$function$;

CREATE OR REPLACE FUNCTION public.tenant_portal_state(p_app_id text)
RETURNS jsonb
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path TO 'public', 'auth'
AS $function$
DECLARE
  v_uid          uuid := auth.uid();
  v_email        text := NULLIF(lower(btrim(COALESCE(public.current_confirmed_email(), auth.email(), ''))), '');
  v_app          public.applications%ROWTYPE;
  v_property     jsonb;
  v_cover_photo  jsonb;
  v_documents    jsonb;
  v_amendments   jsonb;
  v_receipts     jsonb;
  v_transactions jsonb;
  v_reservation  jsonb;
BEGIN
  IF v_uid IS NULL AND v_email IS NULL THEN
    RETURN jsonb_build_object('success', false, 'error', 'Not authenticated');
  END IF;

  SELECT a.* INTO v_app
  FROM public.applications a
  WHERE (a.id::text = p_app_id OR a.app_id = p_app_id)
    AND (
      (v_uid IS NOT NULL AND a.applicant_user_id = v_uid)
      OR (
        v_email IS NOT NULL
        AND (
          lower(COALESCE(a.email, '')) = v_email
          OR lower(COALESCE(a.co_applicant_email, '')) = v_email
          OR EXISTS (
            SELECT 1 FROM public.application_applicants aa
            WHERE aa.application_id = a.id
              AND lower(COALESCE(aa.email, '')) = v_email
          )
          OR EXISTS (
            SELECT 1 FROM public.co_applicants ca
            WHERE ca.app_id = a.app_id
              AND lower(COALESCE(ca.email, '')) = v_email
          )
        )
      )
    )
  LIMIT 1;

  IF NOT FOUND THEN
    RETURN jsonb_build_object('success', false, 'error', 'Application not found');
  END IF;

  IF v_app.property_id IS NOT NULL THEN
    SELECT jsonb_build_object(
      'id', p.id,
      'address', p.address,
      'city', p.city,
      'state', p.state,
      'zip', p.zip,
      'bedrooms', p.bedrooms,
      'bathrooms', p.bathrooms,
      'property_type', p.property_type,
      'default_reservation_amount', p.default_reservation_amount,
      'reservation_terms_notes', p.reservation_terms_notes
    )
    INTO v_property
    FROM public.properties p
    WHERE p.id = v_app.property_id
    LIMIT 1;

    SELECT jsonb_build_object('url', pp.url)
    INTO v_cover_photo
    FROM public.property_photos pp
    WHERE pp.property_id = v_app.property_id
    ORDER BY pp.display_order ASC NULLS LAST
    LIMIT 1;
  END IF;

  SELECT COALESCE(jsonb_agg(jsonb_build_object(
           'id', d.id,
           'app_id', d.app_id,
           'applicant_id', d.applicant_id,
           'bucket', d.bucket,
           'storage_path', d.storage_path,
           'original_file_name', d.original_file_name,
           'doc_type', d.doc_type,
           'review_status', d.review_status,
           'review_notes', d.review_notes,
           'uploaded_by_email', d.uploaded_by_email,
           'created_at', d.created_at
         ) ORDER BY d.created_at DESC), '[]'::jsonb)
    INTO v_documents
  FROM public.application_documents d
  WHERE d.app_id = v_app.app_id;

  SELECT COALESCE(jsonb_agg(jsonb_build_object(
           'id', la.id,
           'created_at', la.created_at,
           'effective_at', la.effective_at,
           'reason', la.reason,
           'status', la.status,
           'tenant_signed_at', la.tenant_signed_at,
           'landlord_signed_at', la.landlord_signed_at
         ) ORDER BY la.created_at DESC), '[]'::jsonb)
    INTO v_amendments
  FROM public.lease_amendments la
  WHERE la.application_id = v_app.id;

  SELECT COALESCE(jsonb_agg(jsonb_build_object(
           'id', pr.id,
           'app_id', pr.app_id,
           'applicant_id', pr.applicant_id,
           'receipt_type', pr.receipt_type,
           'receipt_number', pr.receipt_number,
           'amount', pr.amount,
           'currency', pr.currency,
           'payment_method', pr.payment_method,
           'transaction_ref', pr.transaction_ref,
           'paid_at', pr.paid_at,
           'issued_at', pr.issued_at,
           'status', pr.status,
           'fee_breakdown', pr.fee_breakdown
         ) ORDER BY COALESCE(pr.issued_at, pr.paid_at) DESC), '[]'::jsonb)
    INTO v_receipts
  FROM public.payment_receipts pr
  WHERE pr.app_id = v_app.app_id
    AND pr.status IN ('issued', 'active');

  SELECT COALESCE(jsonb_agg(jsonb_build_object(
           'id', tx.id,
           'applicant_id', tx.applicant_id,
           'payer_name', tx.payer_name,
           'transaction_ref', tx.transaction_ref,
           'provider', tx.provider,
           'state', tx.state,
           'amount', tx.amount,
           'currency', tx.currency,
           'card_brand', tx.card_brand,
           'card_last4', tx.card_last4,
           'failure_code', tx.failure_code,
           'failure_reason', tx.failure_reason,
           'attempt_number', tx.attempt_number,
           'created_at', tx.created_at
         ) ORDER BY tx.created_at DESC), '[]'::jsonb)
    INTO v_transactions
  FROM public.application_payment_transactions tx
  WHERE tx.app_id = v_app.app_id;

  SELECT jsonb_build_object(
    'id', r.id,
    'status', r.status,
    'amount', r.amount,
    'credit_amount', r.credit_amount,
    'payment_due_at', r.payment_due_at,
    'holding_period_hours', r.holding_period_hours,
    'viewing_period_hours', r.viewing_period_hours,
    'hold_expires_at', r.hold_expires_at,
    'viewing_deadline_at', r.viewing_deadline_at,
    'viewing_status', r.viewing_status,
    'viewing_scheduled_at', r.viewing_scheduled_at,
    'payment_verified_at', r.payment_verified_at,
    'payment_instructions', r.payment_instructions,
    'refund_policy', r.refund_policy,
    'cancellation_terms', r.cancellation_terms,
    'expiration_policy', r.expiration_policy,
    'refund_status', r.refund_status,
    'updated_at', r.updated_at
  ) INTO v_reservation
  FROM public.property_reservations r
  WHERE r.app_id = v_app.app_id
  ORDER BY r.created_at DESC
  LIMIT 1;

  RETURN jsonb_build_object(
    'success', true,
    'app', (to_jsonb(v_app) - 'ssn' - 'co_applicant_ssn' - 'lease_ip_address'),
    'property', v_property,
    'cover_photo', v_cover_photo,
    'documents', v_documents,
    'application_id', v_app.id,
    'status', v_app.status,
    'property_id', v_app.property_id,
    'lease_executed_at', COALESCE(v_app.management_cosigned_at, v_app.lease_signed_date),
    'household_payment_mode', COALESCE(v_app.household_payment_mode, 'centralized'),
    'application_payment_state', v_app.application_payment_state,
    'additional_info_note', v_app.additional_info_note,
    'payment_amount_collected', v_app.payment_amount_collected,
    'amendments', v_amendments,
    'receipts', v_receipts,
    'transactions', v_transactions,
    'reservation', v_reservation
  );
END;
$function$;
