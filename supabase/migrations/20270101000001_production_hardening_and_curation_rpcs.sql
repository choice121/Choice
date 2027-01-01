-- Migration: 20270101000001_production_hardening_and_curation_rpcs.sql
-- Safe, additive, idempotent hardening for Choice Properties.

-- 1. Enable RLS on public.client_terms_profiles (was disabled)
ALTER TABLE public.client_terms_profiles ENABLE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS "Admins manage client_terms_profiles" ON public.client_terms_profiles;
CREATE POLICY "Admins manage client_terms_profiles"
  ON public.client_terms_profiles
  FOR ALL
  TO authenticated
  USING (EXISTS (SELECT 1 FROM public.admin_roles ar WHERE ar.user_id = auth.uid()))
  WITH CHECK (EXISTS (SELECT 1 FROM public.admin_roles ar WHERE ar.user_id = auth.uid()));

-- 2. Persist optional client note on shared property favorites
ALTER TABLE public.property_shares
  ADD COLUMN IF NOT EXISTS client_note text;

-- 3. Exact identity keys on customer_profiles (stop phone_last4 collisions)
ALTER TABLE public.customer_profiles
  ADD COLUMN IF NOT EXISTS phone_e164 text,
  ADD COLUMN IF NOT EXISTS email_lower text;

CREATE INDEX IF NOT EXISTS idx_customer_profiles_phone_e164
  ON public.customer_profiles (phone_e164)
  WHERE phone_e164 IS NOT NULL;

CREATE INDEX IF NOT EXISTS idx_customer_profiles_email_lower_exact
  ON public.customer_profiles (email_lower)
  WHERE email_lower IS NOT NULL;

UPDATE public.customer_profiles
SET email_lower = lower(trim(contact_info))
WHERE email_lower IS NULL
  AND contact_info IS NOT NULL
  AND contact_info ~* '^[A-Z0-9._%+-]+@[A-Z0-9.-]+\.[A-Z]{2,}$';

UPDATE public.customer_profiles
SET phone_e164 = CASE
  WHEN length(regexp_replace(contact_info, '[^0-9]', '', 'g')) = 10
    THEN '+1' || regexp_replace(contact_info, '[^0-9]', '', 'g')
  WHEN length(regexp_replace(contact_info, '[^0-9]', '', 'g')) = 11
   AND left(regexp_replace(contact_info, '[^0-9]', '', 'g'), 1) = '1'
    THEN '+' || regexp_replace(contact_info, '[^0-9]', '', 'g')
  ELSE NULL
END
WHERE phone_e164 IS NULL
  AND contact_info IS NOT NULL
  AND contact_info !~ '@';

-- 4. Canonical Zillow source & availability tracking columns on public.properties
ALTER TABLE public.properties
  ADD COLUMN IF NOT EXISTS source_provider text,
  ADD COLUMN IF NOT EXISTS source_zpid text,
  ADD COLUMN IF NOT EXISTS source_url text,
  ADD COLUMN IF NOT EXISTS availability_state text NOT NULL DEFAULT 'unverified',
  ADD COLUMN IF NOT EXISTS availability_checked_at timestamptz,
  ADD COLUMN IF NOT EXISTS availability_check_method text;

CREATE INDEX IF NOT EXISTS idx_properties_source_zpid
  ON public.properties (source_zpid)
  WHERE source_zpid IS NOT NULL;

CREATE INDEX IF NOT EXISTS idx_properties_city_availability
  ON public.properties (lower(city), availability_state)
  WHERE status IN ('active', 'private_placement');

UPDATE public.properties
SET
  source_zpid = COALESCE(
    source_zpid,
    NULLIF(regexp_replace(COALESCE(source_raw_payload->>'zpid', original_data->>'zpid', ''), '[^0-9]', '', 'g'), '')
  ),
  source_url = COALESCE(
    source_url,
    NULLIF(COALESCE(
      source_raw_payload->>'url',
      source_raw_payload->>'detailUrl',
      original_data->>'url',
      original_data->>'detailUrl',
      original_data->>'zillow_url',
      ''
    ), '')
  ),
  source_provider = COALESCE(
    source_provider,
    CASE
      WHEN COALESCE(source_raw_payload->>'zpid', original_data->>'zpid', '') <> ''
        OR COALESCE(source_raw_payload->>'url', original_data->>'url', '') ILIKE '%zillow%'
        OR COALESCE(source_raw_payload->>'detailUrl', original_data->>'detailUrl', '') ILIKE '%zillow%'
        THEN 'zillow'
      ELSE 'manual'
    END
  ),
  availability_state = CASE
    WHEN source_status = 'off_market' THEN 'off_market'
    WHEN last_verified_at IS NOT NULL AND last_verified_at >= now() - interval '48 hours' THEN 'verified_available'
    ELSE COALESCE(availability_state, 'unverified')
  END,
  availability_checked_at = COALESCE(availability_checked_at, last_verified_at)
WHERE status != 'archived'
  AND (source_provider IS NULL OR source_zpid IS NULL OR source_url IS NULL);

-- 5. Normalize duplicate payment method strings in applications
UPDATE public.applications
SET primary_payment_method = 'Cash App'
WHERE lower(trim(primary_payment_method)) IN ('cash_app', 'cashapp');

UPDATE public.applications
SET primary_payment_method = 'Credit / Debit Card'
WHERE trim(primary_payment_method) = 'Debit / Credit Card';

UPDATE public.applications
SET payment_method_confirmed = 'Cash App'
WHERE lower(trim(payment_method_confirmed)) IN ('cash_app', 'cashapp');

-- 6. Aggregate SQL RPCs (bypass PostgREST 1,000-row cap for exact Catalog Health & Warm Markets)
CREATE OR REPLACE FUNCTION public.curation_catalog_health()
RETURNS jsonb
LANGUAGE sql
SECURITY DEFINER
SET search_path = public
AS $fn$
  SELECT jsonb_build_object(
    'total_catalog', count(*)::int,
    'active_public', count(*) FILTER (WHERE status = 'active')::int,
    'private_placement', count(*) FILTER (WHERE status = 'private_placement')::int,
    'fresh_verified_48h', count(*) FILTER (
      WHERE source_status IS DISTINCT FROM 'off_market'
        AND COALESCE(availability_checked_at, last_verified_at) >= now() - interval '48 hours'
    )::int,
    'retired_off_market', count(*) FILTER (WHERE source_status = 'off_market' OR availability_state = 'off_market')::int,
    'with_zillow_ref', count(*) FILTER (WHERE source_zpid IS NOT NULL OR source_url ILIKE '%zillow%')::int,
    'missing_zillow_ref', count(*) FILTER (WHERE source_zpid IS NULL AND COALESCE(source_url, '') NOT ILIKE '%zillow%')::int,
    'stale_count', count(*) FILTER (
      WHERE source_status IS DISTINCT FROM 'off_market'
        AND (COALESCE(availability_checked_at, last_verified_at) IS NULL
             OR COALESCE(availability_checked_at, last_verified_at) < now() - interval '48 hours')
    )::int
  )
  FROM public.properties
  WHERE status IN ('active', 'private_placement');
$fn$;

REVOKE ALL ON FUNCTION public.curation_catalog_health() FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.curation_catalog_health() TO service_role;

CREATE OR REPLACE FUNCTION public.curation_warm_market_audit(p_markets text[] DEFAULT ARRAY['Oklahoma City','Tulsa','Dallas','Charlotte','Columbus','San Antonio'])
RETURNS jsonb
LANGUAGE sql
SECURITY DEFINER
SET search_path = public
AS $fn$
  SELECT COALESCE(jsonb_object_agg(city, stats), '{}'::jsonb)
  FROM (
    SELECT
      m AS city,
      jsonb_build_object(
        'total', count(p.id)::int,
        'active_public', count(p.id) FILTER (WHERE p.status = 'active')::int,
        'private_placement', count(p.id) FILTER (WHERE p.status = 'private_placement')::int,
        'active_candidate', count(p.id) FILTER (WHERE p.source_status IS DISTINCT FROM 'off_market')::int,
        'fresh_48h', count(p.id) FILTER (
          WHERE p.source_status IS DISTINCT FROM 'off_market'
            AND COALESCE(p.availability_checked_at, p.last_verified_at) >= now() - interval '48 hours'
        )::int,
        'off_market', count(p.id) FILTER (WHERE p.source_status = 'off_market' OR p.availability_state = 'off_market')::int,
        'with_zillow_ref', count(p.id) FILTER (WHERE p.source_zpid IS NOT NULL OR p.source_url ILIKE '%zillow%')::int,
        'missing_specs', count(p.id) FILTER (WHERE p.year_built IS NULL OR p.lot_size_sqft IS NULL OR p.neighborhood IS NULL)::int
      ) AS stats
    FROM unnest(p_markets) AS m
    LEFT JOIN public.properties p
      ON lower(p.city) = lower(m)
     AND p.status IN ('active', 'private_placement')
    GROUP BY m
  ) s;
$fn$;

REVOKE ALL ON FUNCTION public.curation_warm_market_audit(text[]) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.curation_warm_market_audit(text[]) TO service_role;

-- 7. Upgrade expire_property_reservations() to keep customer_profiles in sync (including 24h refund flag)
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
  ), customers_synced AS (
    UPDATE public.customer_profiles cp
      SET holding_status = CASE
            WHEN e.payment_verified_at IS NOT NULL THEN 'refund_pending_24h'
            ELSE 'expired'
          END,
          next_action = CASE
            WHEN e.payment_verified_at IS NOT NULL THEN 'Reservation expired — issue 100% holding deposit refund within 24 hours'
            ELSE 'Reservation offer expired — follow up with applicant'
          END,
          updated_at = now(),
          last_activity_at = now()
      FROM expired e
      WHERE cp.linked_app_id = e.app_id
      RETURNING cp.id
  )
  SELECT count(*) INTO v_expired FROM expired;

  RETURN v_expired;
END;
$function$;
