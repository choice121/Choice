-- ============================================================================
-- Migration: 20261227000001_dynamic_terms_utilities_and_manual_descriptions.sql
-- Purpose:
--   1. Create reusable `public.client_terms_profiles` table + seed 5 presets
--   2. Add non-destructive dynamic terms columns on `pipeline.pipeline_properties`,
--      `public.properties`, and `public.publishing_batches`
--   3. Grant anon/authenticated SELECT on client-safe new columns (NEVER
--      `source_commercial_facts`, which stays internal)
--   4. Update `public.sanitize_listing_description()` to REMOVE the forced
--      "$50 application fee" auto-footer and stop stripping legitimate manual
--      AI-written descriptions (still scrubs contacts, portals, MLS, scams)
--   5. Update publish RPCs so custom security deposits ($0, $500, $1,000, etc.)
--      and structured lease terms / new JSONB fields are preserved on publish
-- ============================================================================

BEGIN;

-- 1. Reusable Client Terms Profiles
CREATE TABLE IF NOT EXISTS public.client_terms_profiles (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  slug text NOT NULL UNIQUE,
  name text NOT NULL,
  description text,
  is_system boolean NOT NULL DEFAULT false,
  deposit_policy jsonb NOT NULL DEFAULT '{"mode":"one_month_rent"}'::jsonb,
  move_in_special_config jsonb,
  screening_policy jsonb NOT NULL DEFAULT '{}'::jsonb,
  lease_term_options text[],
  minimum_lease_months integer,
  application_fee_display text NOT NULL DEFAULT 'structured_only',
  utility_perk_defaults jsonb NOT NULL DEFAULT '{}'::jsonb,
  default_benefit_template text,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT chk_client_terms_app_fee_display
    CHECK (application_fee_display IN ('structured_only', 'hidden', 'coordinator_disclosed', 'waived'))
);

INSERT INTO public.client_terms_profiles (
  slug, name, description, is_system,
  deposit_policy, move_in_special_config, screening_policy,
  lease_term_options, minimum_lease_months, application_fee_display,
  utility_perk_defaults, default_benefit_template
)
VALUES
(
  'standard_qualified',
  'Standard Qualified',
  'Standard 1x rent refundable deposit, balanced credit & income guidelines, 12-month lease options.',
  true,
  '{"mode":"one_month_rent","refundable":true}'::jsonb,
  NULL,
  '{"tier":"standard_qualified","credit_policy":"standard_score","minimum_credit_score":620,"eviction_policy":"none_recent_5yr","broken_lease_policy":"not_accepted","income_policy":"standard_2_5x","minimum_income_multiplier":2.5,"co_signers_accepted":true,"guarantors_accepted":true,"housing_vouchers_accepted":true,"alternative_id_accepted":true,"self_employed_income_accepted":true,"background_check_note":"Standard uniform review; individualized assessment applies."}'::jsonb,
  ARRAY['12 months', '15 months', '18 months'],
  12,
  'structured_only',
  '{}'::jsonb,
  '30-day reusable application protection included with every review.'
),
(
  'flexible_credit',
  'Flexible Credit',
  'Lower upfront deposit ($500–$1,000), no strict credit score cutoff, co-signers and alternative income proof welcome.',
  true,
  '{"mode":"fixed_amount","amount":500,"refundable":true}'::jsonb,
  NULL,
  '{"tier":"flexible_credit","credit_policy":"no_minimum_score","minimum_credit_score":null,"eviction_policy":"older_than_2yr","broken_lease_policy":"paid_or_payment_plan","income_policy":"standard_2_5x","minimum_income_multiplier":2.5,"co_signers_accepted":true,"guarantors_accepted":true,"housing_vouchers_accepted":true,"alternative_id_accepted":true,"self_employed_income_accepted":true,"supplemental_options":["Pay stubs, offer letter, or 3 months bank statements accepted","Co-signers and guarantors welcome"],"background_check_note":"Holistic credit review — income stability and rental history prioritized."}'::jsonb,
  ARRAY['12 months', 'Flexible renewal options'],
  12,
  'structured_only',
  '{}'::jsonb,
  'No minimum credit score required — income and rental history prioritized.'
),
(
  'second_chance_eviction',
  'Second-Chance / Eviction-Friendly Review',
  'Case-by-case review for past evictions and credit challenges, 2x income option, alternative verification paths.',
  true,
  '{"mode":"fixed_amount","amount":1000,"refundable":true,"installments":2}'::jsonb,
  NULL,
  '{"tier":"second_chance_eviction","credit_policy":"no_minimum_score","minimum_credit_score":null,"eviction_policy":"case_by_case","broken_lease_policy":"case_by_case","income_policy":"reduced_2x","minimum_income_multiplier":2.0,"co_signers_accepted":true,"guarantors_accepted":true,"housing_vouchers_accepted":true,"alternative_id_accepted":true,"self_employed_income_accepted":true,"supplemental_options":["Past evictions and broken leases reviewed individually with current income proof","Current/prior landlord reference or rent ledger welcome","Co-signer or split-deposit options available"],"background_check_note":"Individualized, case-by-case assessment applied uniformly to all applicants."}'::jsonb,
  ARRAY['6 months', '12 months', 'Flexible — confirmed in lease'],
  6,
  'structured_only',
  '{}'::jsonb,
  'Holistic second-chance review — past credit or eviction history considered individually.'
),
(
  'low_move_in',
  'Low Move-In ($0 Deposit + $500 Off)',
  'Built to minimize upfront cash at move-in with $0 security deposit and $500 off the first full month.',
  true,
  '{"mode":"zero_deposit","amount":0,"refundable":true,"note":"No upfront security deposit required on this placement."}'::jsonb,
  '{"type":"first_month_discount_flat","amount":500,"label":"$500 off first month''s rent"}'::jsonb,
  '{"tier":"low_move_in","credit_policy":"flexible_score","minimum_credit_score":null,"eviction_policy":"case_by_case","broken_lease_policy":"case_by_case","income_policy":"standard_2_5x","minimum_income_multiplier":2.5,"co_signers_accepted":true,"guarantors_accepted":true,"housing_vouchers_accepted":true,"alternative_id_accepted":true,"self_employed_income_accepted":true,"background_check_note":"Uniform holistic review with focus on verified income stability."}'::jsonb,
  ARRAY['12 months', '18 months'],
  12,
  'structured_only',
  '{}'::jsonb,
  '$0 security deposit and $500 off first month''s rent to simplify move-in.'
),
(
  'all_inclusive_simple',
  'Simplified Utility & Upkeep',
  'Ideal when owner covers trash and routine lawn care (only applied where compatible with source listing facts).',
  true,
  '{"mode":"fixed_amount","amount":500,"refundable":true}'::jsonb,
  NULL,
  '{"tier":"standard_qualified","credit_policy":"flexible_score","minimum_credit_score":null,"eviction_policy":"older_than_2yr","broken_lease_policy":"paid_or_payment_plan","income_policy":"standard_2_5x","minimum_income_multiplier":2.5,"co_signers_accepted":true,"guarantors_accepted":true,"housing_vouchers_accepted":true,"alternative_id_accepted":true,"self_employed_income_accepted":true,"background_check_note":"Standard uniform review with flexible documentation options."}'::jsonb,
  ARRAY['12 months', 'Month-to-month renewal option'],
  12,
  'structured_only',
  '{"trash":{"responsibility":"landlord","billing_method":"included_in_rent","verification_tier":"batch_override","notes":"Covered in monthly rent"},"lawn_care":{"responsibility":"landlord","billing_method":"included_in_rent","verification_tier":"batch_override","notes":"Routine mowing covered"}}'::jsonb,
  'Reduced $500 refundable deposit with simplified included upkeep where available.'
)
ON CONFLICT (slug) DO NOTHING;

-- 2. Pipeline staging columns (non-destructive)
ALTER TABLE pipeline.pipeline_properties
  ADD COLUMN IF NOT EXISTS deposit_policy jsonb,
  ADD COLUMN IF NOT EXISTS move_in_special_config jsonb,
  ADD COLUMN IF NOT EXISTS screening_policy jsonb,
  ADD COLUMN IF NOT EXISTS lease_term_options text[],
  ADD COLUMN IF NOT EXISTS application_fee_display text NOT NULL DEFAULT 'structured_only',
  ADD COLUMN IF NOT EXISTS benefit_summary text,
  ADD COLUMN IF NOT EXISTS description_mode text NOT NULL DEFAULT 'manual_rewrite',
  ADD COLUMN IF NOT EXISTS source_commercial_facts jsonb;

-- 3. Published properties columns (non-destructive, zero backfill on existing rows)
ALTER TABLE public.properties
  ADD COLUMN IF NOT EXISTS deposit_policy jsonb,
  ADD COLUMN IF NOT EXISTS move_in_special_config jsonb,
  ADD COLUMN IF NOT EXISTS screening_policy jsonb,
  ADD COLUMN IF NOT EXISTS lease_term_options text[],
  ADD COLUMN IF NOT EXISTS application_fee_display text NOT NULL DEFAULT 'structured_only',
  ADD COLUMN IF NOT EXISTS benefit_summary text,
  ADD COLUMN IF NOT EXISTS description_mode text NOT NULL DEFAULT 'manual_rewrite',
  ADD COLUMN IF NOT EXISTS source_commercial_facts jsonb;

-- 4. Batch-level policy config
ALTER TABLE public.publishing_batches
  ADD COLUMN IF NOT EXISTS terms_policy jsonb;

-- 5. Safe constraints (idempotent)
DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'chk_properties_app_fee_display') THEN
    ALTER TABLE public.properties
      ADD CONSTRAINT chk_properties_app_fee_display
      CHECK (application_fee_display IN ('structured_only', 'hidden', 'coordinator_disclosed', 'waived'));
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'chk_properties_description_mode') THEN
    ALTER TABLE public.properties
      ADD CONSTRAINT chk_properties_description_mode
      CHECK (description_mode IN ('manual_rewrite', 'sanitize_only'));
  END IF;
END $$;

-- 6. Client-safe column SELECT grants (source_commercial_facts stays strictly internal)
GRANT SELECT (
  deposit_policy,
  move_in_special_config,
  screening_policy,
  lease_terms,
  minimum_lease_months,
  lease_term_options,
  application_fee_display,
  benefit_summary,
  description_mode
) ON public.properties TO anon, authenticated;

-- 7. Update sanitize_listing_description():
--    - Removes the forced "Application Fee: $50..." auto-footer
--    - Strips ONLY genuine leaks (contacts, portal URLs, MLS codes, scams,
--      "private placement", and any stale "$50/$59 application fee" footer)
--    - Preserves manually written deposit, screening, utility, promo, and lease prose
CREATE OR REPLACE FUNCTION public.sanitize_listing_description(p_description text)
 RETURNS text
 LANGUAGE plpgsql
 IMMUTABLE
 SET search_path TO 'public'
AS $function$
DECLARE
  cleaned text := p_description;
  pattern text;
BEGIN
  IF cleaned IS NULL OR btrim(cleaned) = '' THEN
    RETURN cleaned;
  END IF;

  -- Remove legacy Choice auto-footer if present so descriptions stay clean
  cleaned := regexp_replace(
    cleaned,
    'Application[[:space:]]+Fee:[[:space:]]*\$[0-9]+\.[[:space:]]+Submit[[:space:]]+your[[:space:]]+rental[[:space:]]+application[[:space:]]+today[[:space:]]+at[[:space:]]+Choice[[:space:]]+Properties\.?',
    '',
    'gi'
  );

  -- Scrub third-party leaks, MLS/broker tags, portals, scams, and internal labels only
  FOREACH pattern IN ARRAY ARRAY[
    '(^|[.!?\n])[^.!?\n]*(https?://|\mapplication[[:space:]]+at[[:space:]]+[a-z0-9.-]{3,}|\mapply[[:space:]]+(through|via|on|at)[[:space:]]+(zillow|realtor|turbotenant|apartments\.com|rentcafe|rentspree|appfolio|redfin|trulia)\M)[^.!?\n]*[.!?]?',
    '(^|[.!?\n])[^.!?\n]*(\mMLS[[:space:]]*#?[[:space:]]*[0-9]+\M|\mlisted by\M|\mcourtesy of\M|\mez[[:space:]]+going[[:space:]]+lndlrd\M|\mprivate[[:space:]]+placement\M)[^.!?\n]*[.!?]?',
    '(^|[.!?\n])[^.!?\n]*(\mfor sale\M|\mmortgage\M|\mdown payment\M|\mclosing costs?\M|\mmake an offer\M)[^.!?\n]*[.!?]?',
    '(^|[.!?\n])[^.!?\n]*(scam|fraud|cash app|zelle|paypal|venmo|apple pay|wire transfer|western union|money order)[^.!?\n]*[.!?]?',
    '(^|[.!?\n])[^.!?\n]*(\m[0-9]{3}[-.\s][0-9]{3}[-.\s][0-9]{4}\M|\([0-9]{3}\)[-.\s]?[0-9]{3}[-.\s][0-9]{4}|[[:alnum:]._%+-]+@[[:alnum:].-]+\.[A-Za-z]{2,})[^.!?\n]*[.!?]?'
  ] LOOP
    cleaned := regexp_replace(cleaned, pattern, '\1', 'gi');
  END LOOP;

  -- Collapse extra horizontal spaces while preserving paragraph breaks
  cleaned := regexp_replace(cleaned, '[ \t]{2,}', ' ', 'g');
  cleaned := regexp_replace(cleaned, '\n{3,}', E'\n\n', 'g');
  cleaned := regexp_replace(cleaned, '\.{2,}', '.', 'g');
  cleaned := btrim(cleaned);

  RETURN cleaned;
END;
$function$;

-- 8. Update pipeline_publish_for_batch:
--    Preserve custom security_deposit ($0, $500, $1,000, etc.), lease_terms,
--    minimum_lease_months, and all new structured dynamic terms columns.
CREATE OR REPLACE FUNCTION public.pipeline_publish_for_batch(p_batch_id text, p_pipeline_id text, p_visibility text DEFAULT NULL::text, p_landlord_id uuid DEFAULT NULL::uuid)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'pipeline'
AS $function$
DECLARE
  v_batch          public.publishing_batches%ROWTYPE;
  v_batch_id       TEXT := regexp_replace(trim(COALESCE(p_batch_id, '')), '^#', '');
  p                pipeline.pipeline_properties%ROWTYPE;
  v_visibility     TEXT;
  v_pub_status     property_status;
  v_prop_id        TEXT;
  v_reused         BOOLEAN := false;
  v_effective_title TEXT;
  v_effective_desc  TEXT;
  v_orig_desc       TEXT;
  v_eff_deposit     NUMERIC;
  v_eff_app_fee     NUMERIC;
  v_photos         JSONB;
  v_elem           JSONB;
  v_url            TEXT;
  v_file_id        TEXT;
  v_caption        TEXT;
  v_room_label     TEXT;
  v_source_url     TEXT;
  v_media_type     TEXT;
  v_width          INT;
  v_height         INT;
  v_order          INT := 1;
  v_photo_count    INT := 0;
  v_usable_count   INT := 0;
  v_existing_photos INT := 0;
  v_listed         DATE;
  v_imported_at    TIMESTAMPTZ;
  v_amenities      TEXT[] := NULL;
  v_appliances     TEXT[] := NULL;
  v_utilities      TEXT[] := NULL;
  v_flooring       TEXT[] := NULL;
  v_provenance     JSONB;
  v_snap_id        UUID;
BEGIN
  IF NOT (
    auth.role() = 'service_role'
    OR public.is_admin()
    OR (auth.role() IS NULL AND session_user IN ('postgres', 'supabase_admin'))
  ) THEN
    RETURN jsonb_build_object('ok', false, 'error', 'admin_or_service_required');
  END IF;

  IF v_batch_id = '' OR NULLIF(trim(COALESCE(p_pipeline_id, '')), '') IS NULL THEN
    RETURN jsonb_build_object('ok', false, 'error', 'batch_id_and_pipeline_id_required');
  END IF;

  SELECT * INTO v_batch
  FROM public.publishing_batches
  WHERE id = v_batch_id OR UPPER(id) = UPPER(v_batch_id)
  LIMIT 1;

  IF NOT FOUND THEN
    RETURN jsonb_build_object('ok', false, 'error', 'batch_not_found');
  END IF;

  SELECT * INTO p
  FROM pipeline.pipeline_properties
  WHERE id = p_pipeline_id
  LIMIT 1;

  IF NOT FOUND THEN
    RETURN jsonb_build_object('ok', false, 'error', 'pipeline_listing_not_found');
  END IF;

  v_visibility := COALESCE(NULLIF(trim(COALESCE(p_visibility, '')), ''), v_batch.visibility, 'private_placement');
  IF v_visibility NOT IN ('private_placement', 'active') THEN
    RETURN jsonb_build_object('ok', false, 'error', 'invalid_visibility');
  END IF;
  IF v_visibility = 'active' AND COALESCE((v_batch.task_config->>'explicit_public_override')::boolean, false) IS NOT TRUE THEN
    RETURN jsonb_build_object(
      'ok', false,
      'error', 'public_visibility_override_required',
      'message', 'Strict rule: Batch #' || v_batch.id || ' must publish as private_placement unless explicit_public_override is explicitly authorized.'
    );
  END IF;
  v_pub_status := v_visibility::property_status;

  IF p.status = 'archived' THEN
    RETURN jsonb_build_object('ok', false, 'error', 'listing_archived');
  END IF;

  IF COALESCE(p.needs_review, false) = true OR COALESCE(p.validation_status, 'pending') = 'rejected' THEN
    RETURN jsonb_build_object(
      'ok', false,
      'error', 'validation_not_passed: ' || COALESCE(NULLIF(p.review_reason, ''), p.validation_status, 'pending')
    );
  END IF;

  IF COALESCE(p.pricing_status, '') IN ('held_out_of_range', 'error') THEN
    RETURN jsonb_build_object('ok', false, 'error', 'pricing_not_ready: ' || p.pricing_status);
  END IF;

  IF NULLIF(trim(COALESCE(p.address, '')), '') IS NULL
     OR NULLIF(trim(COALESCE(p.city, '')), '') IS NULL
     OR NULLIF(trim(COALESCE(p.state, '')), '') IS NULL
     OR NULLIF(trim(COALESCE(p.zip, '')), '') IS NULL
     OR p.monthly_rent IS NULL OR p.monthly_rent <= 0
     OR p.bedrooms IS NULL
     OR p.bathrooms IS NULL THEN
    RETURN jsonb_build_object('ok', false, 'error', 'required_fields_missing');
  END IF;

  -- Preserve explicit security_deposit (including $0, $500, $1,000); default to 1x rent only if unset
  v_eff_deposit := CASE
    WHEN p.security_deposit IS NOT NULL AND p.security_deposit >= 0 THEN p.security_deposit
    WHEN p.deposit_policy->>'mode' IN ('zero_deposit', 'deposit_alternative') THEN 0
    WHEN p.deposit_policy->>'mode' = 'fixed_amount' AND NULLIF(p.deposit_policy->>'amount', '') IS NOT NULL
      THEN (p.deposit_policy->>'amount')::numeric
    WHEN p.deposit_policy->>'mode' = 'half_month_rent' THEN round(p.monthly_rent * 0.5)
    ELSE p.monthly_rent
  END;

  v_eff_app_fee := CASE
    WHEN COALESCE(p.application_fee_display, 'structured_only') = 'waived' THEN 0
    WHEN p.application_fee IS NOT NULL AND p.application_fee >= 0 THEN p.application_fee
    ELSE 50
  END;

  v_photos := NULL;
  IF p.local_image_paths IS NOT NULL AND p.local_image_paths <> '' AND p.local_image_paths <> '[]' THEN
    BEGIN v_photos := p.local_image_paths::jsonb; EXCEPTION WHEN OTHERS THEN v_photos := NULL; END;
  END IF;
  IF v_photos IS NULL OR jsonb_typeof(v_photos) <> 'array' OR jsonb_array_length(v_photos) = 0 THEN
    IF p.original_image_urls IS NOT NULL AND p.original_image_urls <> '' AND p.original_image_urls <> '[]' THEN
      BEGIN v_photos := p.original_image_urls::jsonb; EXCEPTION WHEN OTHERS THEN v_photos := NULL; END;
    END IF;
  END IF;

  IF v_photos IS NULL OR jsonb_typeof(v_photos) <> 'array' THEN
    RETURN jsonb_build_object('ok', false, 'error', 'no_usable_photos');
  END IF;

  SELECT COUNT(*) INTO v_usable_count
  FROM jsonb_array_elements(v_photos) AS elem
  WHERE (
    (jsonb_typeof(elem) = 'string' AND length(trim(elem #>> '{}')) > 5)
    OR (jsonb_typeof(elem) = 'object' AND length(trim(COALESCE(elem->>'url', ''))) > 5)
  );

  IF v_usable_count < 1 THEN
    RETURN jsonb_build_object('ok', false, 'error', 'no_usable_photos (found ' || v_usable_count || ')');
  END IF;

  IF p.amenities IS NOT NULL AND p.amenities <> '' AND p.amenities <> '[]' THEN
    BEGIN SELECT array_agg(elem::text) INTO v_amenities FROM jsonb_array_elements_text(p.amenities::jsonb) AS elem WHERE elem IS NOT NULL AND elem <> ''; EXCEPTION WHEN OTHERS THEN v_amenities := NULL; END;
  END IF;
  IF p.appliances IS NOT NULL AND p.appliances <> '' AND p.appliances <> '[]' THEN
    BEGIN SELECT array_agg(elem::text) INTO v_appliances FROM jsonb_array_elements_text(p.appliances::jsonb) AS elem WHERE elem IS NOT NULL AND elem <> ''; EXCEPTION WHEN OTHERS THEN v_appliances := NULL; END;
  END IF;
  IF p.utilities_included IS NOT NULL AND p.utilities_included <> '' AND p.utilities_included <> '[]' THEN
    BEGIN SELECT array_agg(elem::text) INTO v_utilities FROM jsonb_array_elements_text(p.utilities_included::jsonb) AS elem WHERE elem IS NOT NULL AND elem <> ''; EXCEPTION WHEN OTHERS THEN v_utilities := NULL; END;
  END IF;
  IF p.flooring IS NOT NULL AND p.flooring <> '' AND p.flooring <> '[]' THEN
    BEGIN SELECT array_agg(elem::text) INTO v_flooring FROM jsonb_array_elements_text(p.flooring::jsonb) AS elem WHERE elem IS NOT NULL AND elem <> ''; EXCEPTION WHEN OTHERS THEN v_flooring := NULL; END;
  END IF;

  v_effective_title := COALESCE(
    NULLIF(btrim(p.title), ''),
    p.address || ', ' || p.city || ', ' || p.state || ' ' || p.zip
  );
  v_effective_desc := public.sanitize_listing_description(
    COALESCE(
      NULLIF(btrim(p.approved_description), ''),
      NULLIF(btrim(p.description), ''),
      v_effective_title
    )
  );
  v_orig_desc := COALESCE(NULLIF(btrim(p.original_description), ''), NULLIF(btrim(p.description), ''), v_effective_desc);

  IF NULLIF(trim(COALESCE(p.choice_property_id, '')), '') IS NOT NULL THEN
    SELECT pr.id INTO v_prop_id FROM public.properties pr WHERE pr.id = p.choice_property_id LIMIT 1;
  END IF;

  IF v_prop_id IS NULL
     AND NULLIF(trim(COALESCE(p.source, '')), '') IS NOT NULL
     AND NULLIF(trim(COALESCE(p.source_listing_id, '')), '') IS NOT NULL THEN
    PERFORM pg_advisory_xact_lock(
      hashtext('canonical_pub:' || trim(p.source) || ':' || trim(p.source_listing_id) || ':' || v_visibility)
    );

    SELECT pr.id INTO v_prop_id
    FROM public.properties pr
    WHERE pr.field_provenance->>'source' = p.source
      AND pr.field_provenance->>'source_listing_id' = p.source_listing_id
      AND pr.status::text = v_visibility
    ORDER BY pr.created_at DESC
    LIMIT 1;

    IF v_prop_id IS NULL THEN
      SELECT bp.property_id INTO v_prop_id
      FROM public.publishing_batch_properties bp
      JOIN public.properties pr ON pr.id = bp.property_id
      WHERE bp.source = p.source
        AND bp.source_listing_id = p.source_listing_id
        AND bp.property_id IS NOT NULL
        AND pr.status::text = v_visibility
      ORDER BY bp.created_at DESC
      LIMIT 1;
    END IF;
  END IF;

  IF v_prop_id IS NOT NULL THEN
    v_reused := true;
    SELECT COUNT(*)::int INTO v_existing_photos FROM public.property_photos WHERE property_id = v_prop_id;

    UPDATE public.properties
    SET title                   = v_effective_title,
        description             = v_effective_desc,
        original_description    = v_orig_desc,
        monthly_rent            = p.monthly_rent,
        security_deposit        = v_eff_deposit,
        batch_id                = v_batch.id,
        updated_at              = now(),
        virtual_tour_url        = NULL,
        videos                  = NULL,
        pets_allowed            = NULL,
        pet_details             = NULL,
        pet_weight_limit        = NULL,
        pet_deposit             = NULL,
        available_date          = NULL,
        smoking_allowed         = NULL,
        application_fee         = v_eff_app_fee,
        application_fee_display = COALESCE(p.application_fee_display, application_fee_display, 'structured_only'),
        deposit_policy          = COALESCE(p.deposit_policy, deposit_policy),
        move_in_special         = COALESCE(p.move_in_special, move_in_special),
        move_in_special_config  = COALESCE(p.move_in_special_config, move_in_special_config),
        screening_policy        = COALESCE(p.screening_policy, screening_policy),
        lease_terms             = COALESCE(p.lease_terms, lease_terms),
        minimum_lease_months    = COALESCE(p.minimum_lease_months, minimum_lease_months),
        lease_term_options      = COALESCE(p.lease_term_options, lease_term_options),
        benefit_summary         = COALESCE(p.benefit_summary, benefit_summary),
        description_mode        = COALESCE(p.description_mode, description_mode, 'manual_rewrite'),
        source_commercial_facts = COALESCE(p.source_commercial_facts, source_commercial_facts),
        showing_instructions    = CASE WHEN v_visibility = 'private_placement' THEN NULL ELSE showing_instructions END,
        county                  = COALESCE(NULLIF(btrim(county), ''), p.county),
        neighborhood            = COALESCE(NULLIF(btrim(neighborhood), ''), p.neighborhood),
        location_context        = COALESCE(NULLIF(btrim(location_context), ''), p.location_context),
        property_subtype        = COALESCE(NULLIF(btrim(property_subtype), ''), p.property_subtype),
        half_bathrooms          = COALESCE(half_bathrooms, p.half_bathrooms),
        total_bathrooms         = COALESCE(total_bathrooms, p.total_bathrooms, p.bathrooms),
        hoa_fee                 = COALESCE(hoa_fee, p.hoa_fee),
        hoa_fee_frequency       = COALESCE(NULLIF(btrim(hoa_fee_frequency), ''), p.hoa_fee_frequency),
        ev_charging             = COALESCE(NULLIF(btrim(ev_charging), ''), p.ev_charging),
        amenities               = CASE WHEN amenities IS NULL OR array_length(amenities, 1) IS NULL THEN v_amenities ELSE amenities END,
        appliances              = CASE WHEN appliances IS NULL OR array_length(appliances, 1) IS NULL THEN v_appliances ELSE appliances END,
        utilities_included      = CASE WHEN utilities_included IS NULL OR array_length(utilities_included, 1) IS NULL THEN v_utilities ELSE utilities_included END,
        flooring                = CASE WHEN flooring IS NULL OR array_length(flooring, 1) IS NULL THEN v_flooring ELSE flooring END,
        structural_details      = CASE WHEN structural_details IS NULL OR structural_details = '{}'::jsonb THEN p.structural_details ELSE structural_details END,
        utility_details         = CASE WHEN utility_details IS NULL OR utility_details = '{}'::jsonb THEN p.utility_details ELSE utility_details END,
        financial_details       = CASE WHEN financial_details IS NULL OR financial_details = '{}'::jsonb THEN p.financial_details ELSE financial_details END,
        location_details        = CASE WHEN location_details IS NULL OR location_details = '{}'::jsonb THEN p.location_details ELSE location_details END,
        floor_plans             = CASE WHEN floor_plans IS NULL OR floor_plans = '[]'::jsonb THEN p.floor_plans ELSE floor_plans END,
        cleaning_fee            = COALESCE(cleaning_fee, p.cleaning_fee),
        cleaning_fee_refundable = COALESCE(cleaning_fee_refundable, p.cleaning_fee_refundable),
        key_deposit             = COALESCE(key_deposit, p.key_deposit),
        minimum_income_multiplier = COALESCE(minimum_income_multiplier, p.minimum_income_multiplier),
        minimum_credit_score    = COALESCE(minimum_credit_score, p.minimum_credit_score),
        required_documents      = CASE WHEN required_documents IS NULL OR array_length(required_documents, 1) IS NULL THEN p.required_documents ELSE required_documents END,
        maintenance_profile     = CASE WHEN maintenance_profile IS NULL OR maintenance_profile = '{}'::jsonb THEN p.maintenance_profile ELSE maintenance_profile END,
        maintenance_facts_raw   = CASE WHEN maintenance_facts_raw IS NULL OR maintenance_facts_raw = '[]'::jsonb THEN p.maintenance_facts_raw ELSE maintenance_facts_raw END,
        public_context          = CASE WHEN public_context IS NULL OR public_context = '{}'::jsonb THEN p.public_context ELSE public_context END
    WHERE id = v_prop_id;

    IF v_existing_photos = 0 THEN
      v_order := 1;
      FOR v_elem IN SELECT * FROM jsonb_array_elements(v_photos) LOOP
        v_url := NULL; v_file_id := NULL; v_caption := NULL; v_room_label := NULL;
        v_source_url := NULL; v_media_type := 'photo'; v_width := NULL; v_height := NULL;
        IF jsonb_typeof(v_elem) = 'string' THEN
          v_url := trim(v_elem #>> '{}'); v_source_url := v_url;
        ELSIF jsonb_typeof(v_elem) = 'object' THEN
          v_url := trim(v_elem->>'url'); v_file_id := v_elem->>'fileId';
          v_caption := NULLIF(btrim(v_elem->>'caption'), '');
          v_room_label := NULLIF(btrim(v_elem->>'room_label'), '');
          v_source_url := COALESCE(NULLIF(btrim(v_elem->>'source_url'), ''), v_url);
          v_media_type := COALESCE(NULLIF(btrim(v_elem->>'media_type'), ''), 'photo');
          IF v_elem ? 'width' AND jsonb_typeof(v_elem->'width') = 'number' THEN v_width := (v_elem->>'width')::int; END IF;
          IF v_elem ? 'height' AND jsonb_typeof(v_elem->'height') = 'number' THEN v_height := (v_elem->>'height')::int; END IF;
        END IF;
        IF v_url IS NOT NULL AND length(v_url) > 5 THEN
          INSERT INTO public.property_photos (
            id, property_id, url, file_id, width, height,
            display_order, is_hero, watermark_status,
            media_type, caption, room_label, source_url, created_at
          ) VALUES (
            gen_random_uuid(), v_prop_id, v_url, v_file_id, v_width, v_height,
            v_order, (v_order = 1), 'clean',
            v_media_type, v_caption, v_room_label, v_source_url, CURRENT_TIMESTAMP
          );
          v_order := v_order + 1;
          v_photo_count := v_photo_count + 1;
        END IF;
      END LOOP;
    ELSE
      v_photo_count := v_existing_photos;
    END IF;
  ELSE
    BEGIN v_listed := p.listed_at; EXCEPTION WHEN OTHERS THEN v_listed := NULL; END;
    v_imported_at := COALESCE(p.imported_at, p.scraped_at, now());
    v_prop_id := 'prop_' || substr(md5(random()::text || clock_timestamp()::text || p.id), 1, 12);
    v_provenance := COALESCE(p.field_provenance, '{}'::jsonb) || jsonb_strip_nulls(jsonb_build_object(
      'source', p.source, 'source_listing_id', p.source_listing_id, 'source_url', p.source_url, 'batch_id', v_batch.id
    ));

    INSERT INTO public.properties (
      id, landlord_id, status, batch_id,
      title, description, original_description, showing_instructions,
      address, city, state, zip, county, neighborhood,
      lat, lng,
      property_type, property_subtype, year_built, floors,
      unit_number, total_units,
      bedrooms, bathrooms, half_bathrooms, total_bathrooms, square_footage,
      lot_size_sqft, garage_spaces,
      monthly_rent, security_deposit, deposit_policy, last_months_rent,
      application_fee, application_fee_display, pet_deposit, admin_fee,
      move_in_special, move_in_special_config,
      hoa_fee, hoa_fee_frequency, tax_annual_amount, tax_value,
      available_date, lease_terms, minimum_lease_months, lease_term_options,
      screening_policy, benefit_summary, description_mode, source_commercial_facts,
      pets_allowed, pet_details, pet_weight_limit,
      smoking_allowed,
      parking, parking_fee, ev_charging,
      amenities, appliances, utilities_included, flooring,
      heating_type, cooling_type, laundry_type,
      location_context, virtual_tour_url,
      has_basement, has_central_air,
      listed_at, source_last_updated_at, imported_at, source_status, last_verified_at,
      original_data, source_raw_payload, field_provenance,
      structural_details, utility_details, financial_details, location_details,
      cleaning_fee, cleaning_fee_refundable, key_deposit,
      minimum_income_multiplier, minimum_credit_score, required_documents,
      maintenance_profile, maintenance_facts_raw, public_context,
      floor_plans, videos
    ) VALUES (
      v_prop_id,
      COALESCE(p_landlord_id, CASE WHEN NULLIF(trim(COALESCE(p.poster_landlord_id, '')), '') ~* '^[0-9a-f-]{36}$' THEN p.poster_landlord_id::uuid ELSE NULL END),
      v_pub_status, v_batch.id,
      v_effective_title, v_effective_desc, v_orig_desc,
      CASE WHEN v_visibility = 'private_placement' THEN NULL ELSE p.showing_instructions END,
      p.address, p.city, p.state, p.zip, p.county, p.neighborhood,
      p.lat, p.lng,
      p.property_type, p.property_subtype, p.year_built, p.floors,
      p.unit_number, p.total_units,
      p.bedrooms, p.bathrooms, p.half_bathrooms, COALESCE(p.total_bathrooms, p.bathrooms), p.square_footage,
      p.lot_size_sqft, p.garage_spaces,
      p.monthly_rent, v_eff_deposit, p.deposit_policy, p.last_months_rent,
      v_eff_app_fee, COALESCE(p.application_fee_display, 'structured_only'), NULL, p.admin_fee,
      p.move_in_special, p.move_in_special_config,
      p.hoa_fee, p.hoa_fee_frequency, p.tax_annual_amount, p.tax_value,
      NULL, p.lease_terms, p.minimum_lease_months, p.lease_term_options,
      p.screening_policy, p.benefit_summary, COALESCE(p.description_mode, 'manual_rewrite'), p.source_commercial_facts,
      NULL, NULL, NULL,
      NULL,
      p.parking, p.parking_fee, p.ev_charging,
      v_amenities, v_appliances, v_utilities, v_flooring,
      p.heating_type, p.cooling_type, p.laundry_type,
      p.location_context, NULL,
      p.has_basement, p.has_central_air,
      v_listed, p.source_last_updated_at, v_imported_at, COALESCE(p.source_status, 'available'), p.last_verified_at,
      pipeline.safe_parse_jsonb(p.original_data::text),
      p.source_raw_payload, v_provenance,
      p.structural_details, p.utility_details, p.financial_details, p.location_details,
      p.cleaning_fee, p.cleaning_fee_refundable, p.key_deposit,
      p.minimum_income_multiplier, p.minimum_credit_score, p.required_documents,
      p.maintenance_profile, p.maintenance_facts_raw, p.public_context,
      p.floor_plans, NULL
    );

    v_order := 1;
    FOR v_elem IN SELECT * FROM jsonb_array_elements(v_photos) LOOP
      v_url := NULL; v_file_id := NULL; v_caption := NULL; v_room_label := NULL;
      v_source_url := NULL; v_media_type := 'photo'; v_width := NULL; v_height := NULL;
      IF jsonb_typeof(v_elem) = 'string' THEN
        v_url := trim(v_elem #>> '{}'); v_source_url := v_url;
      ELSIF jsonb_typeof(v_elem) = 'object' THEN
        v_url := trim(v_elem->>'url'); v_file_id := v_elem->>'fileId';
        v_caption := NULLIF(btrim(v_elem->>'caption'), '');
        v_room_label := NULLIF(btrim(v_elem->>'room_label'), '');
        v_source_url := COALESCE(NULLIF(btrim(v_elem->>'source_url'), ''), v_url);
        v_media_type := COALESCE(NULLIF(btrim(v_elem->>'media_type'), ''), 'photo');
        IF v_elem ? 'width' AND jsonb_typeof(v_elem->'width') = 'number' THEN v_width := (v_elem->>'width')::int; END IF;
        IF v_elem ? 'height' AND jsonb_typeof(v_elem->'height') = 'number' THEN v_height := (v_elem->>'height')::int; END IF;
      END IF;
      IF v_url IS NOT NULL AND length(v_url) > 5 THEN
        INSERT INTO public.property_photos (
          id, property_id, url, file_id, width, height,
          display_order, is_hero, watermark_status,
          media_type, caption, room_label, source_url, created_at
        ) VALUES (
          gen_random_uuid(), v_prop_id, v_url, v_file_id, v_width, v_height,
          v_order, (v_order = 1), 'clean',
          v_media_type, v_caption, v_room_label, v_source_url, CURRENT_TIMESTAMP
        );
        v_order := v_order + 1;
        v_photo_count := v_photo_count + 1;
      END IF;
    END LOOP;

    IF v_photo_count = 0 THEN
      DELETE FROM public.properties WHERE id = v_prop_id;
      RETURN jsonb_build_object('ok', false, 'error', 'no_photos_inserted');
    END IF;
  END IF;

  SELECT bp.id INTO v_snap_id
  FROM public.publishing_batch_properties bp
  WHERE bp.batch_id = v_batch.id AND bp.pipeline_id = p.id
  LIMIT 1;

  IF v_snap_id IS NOT NULL THEN
    UPDATE public.publishing_batch_properties
    SET batch_uuid            = v_batch.batch_uuid,
        property_id           = v_prop_id,
        source_listing_id     = p.source_listing_id,
        source                = p.source,
        address               = p.address,
        city                  = p.city,
        state                 = p.state,
        zip                   = p.zip,
        property_type         = p.property_type,
        bedrooms              = p.bedrooms,
        bathrooms             = p.bathrooms,
        square_footage        = p.square_footage,
        monthly_rent          = p.monthly_rent,
        published_rent        = p.monthly_rent,
        published_description = v_effective_desc,
        pricing_method        = p.pricing_method,
        pricing_meta          = COALESCE(p.pricing_meta, '{}'::jsonb),
        validation_status     = COALESCE(p.validation_status, 'pending'),
        visibility            = v_visibility,
        photo_count           = v_photo_count,
        published_status      = 'published',
        verification_status   = 'pending',
        error_message         = NULL
    WHERE id = v_snap_id;
  ELSE
    INSERT INTO public.publishing_batch_properties (
      batch_id, batch_uuid, property_id, pipeline_id,
      source_listing_id, source, address, city, state, zip,
      property_type, bedrooms, bathrooms, square_footage,
      monthly_rent, published_rent, published_description,
      pricing_method, pricing_meta, validation_status,
      visibility, photo_count, published_status, verification_status
    ) VALUES (
      v_batch.id, v_batch.batch_uuid, v_prop_id, p.id,
      p.source_listing_id, p.source, p.address, p.city, p.state, p.zip,
      p.property_type, p.bedrooms, p.bathrooms, p.square_footage,
      p.monthly_rent, p.monthly_rent, v_effective_desc,
      p.pricing_method, COALESCE(p.pricing_meta, '{}'::jsonb), COALESCE(p.validation_status, 'pending'),
      v_visibility, v_photo_count, 'published', 'pending'
    );
  END IF;

  UPDATE pipeline.pipeline_properties
  SET status             = 'published',
      choice_property_id = v_prop_id,
      batch_id           = COALESCE(batch_id, v_batch.id),
      batch_uuid         = COALESCE(batch_uuid, v_batch.batch_uuid),
      imported_at        = COALESCE(imported_at, now()),
      published_at       = now()::text,
      updated_at         = now()
  WHERE id = p.id;

  RETURN jsonb_build_object(
    'ok', true,
    'batch_id', v_batch.id,
    'pipeline_id', p.id,
    'property_id', v_prop_id,
    'reused_canonical', v_reused,
    'visibility', v_visibility,
    'published_rent', p.monthly_rent,
    'published_deposit', v_eff_deposit,
    'photo_count', v_photo_count
  );
END;
$function$;

COMMIT;
