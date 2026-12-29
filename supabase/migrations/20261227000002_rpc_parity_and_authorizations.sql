-- ============================================================================
-- Migration: 20261227000002_rpc_parity_and_authorizations.sql
-- Purpose:
--   1. Update single-property publish RPCs (`pipeline_publish` 3-arg and
--      `pipeline_publish_with_status`) to match `pipeline_publish_for_batch`:
--      preserve explicit $0/$500/$1,000 security_deposit, application_fee_display,
--      deposit_policy, move_in_special_config, screening_policy, lease_terms,
--      minimum_lease_months, lease_term_options, benefit_summary,
--      description_mode, and source_commercial_facts.
--   2. Create `public.property_authorizations` (admin/service_role only) to track
--      written owner/manager marketing & placement authorizations linked strictly
--      by `property_id`.
-- ============================================================================

-- 1. Property Authorizations table (internal records only)
CREATE TABLE IF NOT EXISTS public.property_authorizations (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  property_id text NOT NULL REFERENCES public.properties(id) ON DELETE CASCADE,
  owner_name text,
  agreement_type text NOT NULL DEFAULT 'non_exclusive'
    CHECK (agreement_type IN ('non_exclusive', 'exclusive', 'master_lease')),
  status text NOT NULL DEFAULT 'pending'
    CHECK (status IN ('pending', 'active', 'expired', 'revoked')),
  permitted_terms_tier text,
  concession_funded_by text
    CHECK (concession_funded_by IS NULL OR concession_funded_by IN ('owner', 'partner', 'shared')),
  effective_date date,
  expires_at date,
  storage_path text,
  notes text,
  created_by uuid,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS idx_property_authorizations_property_id
  ON public.property_authorizations(property_id);

CREATE INDEX IF NOT EXISTS idx_property_authorizations_status_expiry
  ON public.property_authorizations(status, expires_at);

ALTER TABLE public.property_authorizations ENABLE ROW LEVEL SECURITY;

DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_policies
    WHERE schemaname = 'public'
      AND tablename = 'property_authorizations'
      AND policyname = 'Admin full access on property_authorizations'
  ) THEN
    CREATE POLICY "Admin full access on property_authorizations"
      ON public.property_authorizations
      FOR ALL
      TO authenticated
      USING (public.is_admin())
      WITH CHECK (public.is_admin());
  END IF;
END $$;

-- 2. Parity update for pipeline_publish (3-arg)
CREATE OR REPLACE FUNCTION public.pipeline_publish(p_id text, p_landlord_id uuid DEFAULT NULL::uuid, p_status text DEFAULT 'active'::text)
 RETURNS json
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'pipeline'
AS $function$
DECLARE
  p                 pipeline.pipeline_properties%ROWTYPE;
  new_id            text;
  v_listed          date;
  v_imported_at     timestamptz;
  v_photos          jsonb;
  v_elem            jsonb;
  v_url             text;
  v_file_id         text;
  v_caption         text;
  v_room_label      text;
  v_source_url      text;
  v_media_type      text;
  v_width           int;
  v_height          int;
  v_order           int := 1;
  v_pub_status      property_status;
  v_photo_count     int := 0;
  v_amenities       text[] := NULL;
  v_appliances      text[] := NULL;
  v_utilities       text[] := NULL;
  v_flooring        text[] := NULL;
  v_lease_terms     text[] := NULL;
  v_effective_title text;
  v_effective_desc  text;
  v_orig_desc       text;
  v_eff_deposit     numeric;
  v_eff_app_fee     numeric;
  v_fee_display     text;
  v_provenance      jsonb;
BEGIN
  IF NOT (
    auth.role() = 'service_role'
    OR public.is_admin()
    OR (auth.role() IS NULL AND session_user IN ('postgres', 'supabase_admin'))
  ) THEN
    RETURN json_build_object('ok', false, 'error', 'admin_or_service_required');
  END IF;

  SELECT * INTO p FROM pipeline.pipeline_properties WHERE id = p_id;
  IF NOT FOUND THEN
    RETURN json_build_object('ok', false, 'error', 'Listing not found in pipeline');
  END IF;

  IF NULLIF(trim(COALESCE(p.address, '')), '') IS NULL
     OR NULLIF(trim(COALESCE(p.city, '')), '') IS NULL
     OR NULLIF(trim(COALESCE(p.state, '')), '') IS NULL
     OR NULLIF(trim(COALESCE(p.zip, '')), '') IS NULL
     OR p.monthly_rent IS NULL OR p.monthly_rent <= 0
     OR p.bedrooms IS NULL OR p.bathrooms IS NULL THEN
    RETURN json_build_object('ok', false, 'error', 'Required fields missing');
  END IF;

  v_photos := NULL;
  IF p.local_image_paths IS NOT NULL AND p.local_image_paths <> '' AND p.local_image_paths <> '[]' THEN
    BEGIN v_photos := p.local_image_paths::jsonb; EXCEPTION WHEN OTHERS THEN v_photos := NULL; END;
  END IF;
  IF v_photos IS NULL OR jsonb_typeof(v_photos) <> 'array' OR jsonb_array_length(v_photos) = 0 THEN
    IF p.original_image_urls IS NOT NULL AND p.original_image_urls <> '' AND p.original_image_urls <> '[]' THEN
      BEGIN v_photos := p.original_image_urls::jsonb; EXCEPTION WHEN OTHERS THEN v_photos := NULL; END;
    END IF;
  END IF;
  IF v_photos IS NULL OR jsonb_typeof(v_photos) <> 'array' OR jsonb_array_length(v_photos) = 0 THEN
    RETURN json_build_object('ok', false, 'error', 'No photos available; cannot publish');
  END IF;

  IF p_status = 'private_placement' THEN
    v_pub_status := 'private_placement'::property_status;
  ELSE
    v_pub_status := 'active'::property_status;
  END IF;

  BEGIN
    IF p.listed_at IS NOT NULL AND p.listed_at <> '' THEN
      v_listed := p.listed_at::date;
    ELSE
      v_listed := NULL;
    END IF;
  EXCEPTION WHEN OTHERS THEN
    v_listed := NULL;
  END;

  IF p.amenities IS NOT NULL AND p.amenities <> '' AND p.amenities <> '[]' THEN
    BEGIN
      SELECT array_agg(elem::text) INTO v_amenities
      FROM jsonb_array_elements_text(p.amenities::jsonb) AS elem
      WHERE elem IS NOT NULL AND elem <> '';
    EXCEPTION WHEN OTHERS THEN v_amenities := NULL; END;
  END IF;

  IF p.appliances IS NOT NULL AND p.appliances <> '' AND p.appliances <> '[]' THEN
    BEGIN
      SELECT array_agg(elem::text) INTO v_appliances
      FROM jsonb_array_elements_text(p.appliances::jsonb) AS elem
      WHERE elem IS NOT NULL AND elem <> '';
    EXCEPTION WHEN OTHERS THEN v_appliances := NULL; END;
  END IF;

  IF p.utilities_included IS NOT NULL AND p.utilities_included <> '' AND p.utilities_included <> '[]' THEN
    BEGIN
      SELECT array_agg(elem::text) INTO v_utilities
      FROM jsonb_array_elements_text(p.utilities_included::jsonb) AS elem
      WHERE elem IS NOT NULL AND elem <> '';
    EXCEPTION WHEN OTHERS THEN v_utilities := NULL; END;
  END IF;

  IF p.flooring IS NOT NULL AND p.flooring <> '' AND p.flooring <> '[]' THEN
    BEGIN
      SELECT array_agg(elem::text) INTO v_flooring
      FROM jsonb_array_elements_text(p.flooring::jsonb) AS elem
      WHERE elem IS NOT NULL AND elem <> '';
    EXCEPTION WHEN OTHERS THEN v_flooring := NULL; END;
  END IF;

  IF p.lease_terms IS NOT NULL AND p.lease_terms <> '' AND p.lease_terms <> '[]' THEN
    BEGIN
      SELECT array_agg(elem::text) INTO v_lease_terms
      FROM jsonb_array_elements_text(p.lease_terms::jsonb) AS elem
      WHERE elem IS NOT NULL AND elem <> '';
    EXCEPTION WHEN OTHERS THEN v_lease_terms := NULL; END;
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

  v_fee_display := COALESCE(NULLIF(btrim(p.application_fee_display), ''), 'structured_only');
  IF v_fee_display NOT IN ('structured_only', 'hidden', 'coordinator_disclosed', 'waived') THEN
    v_fee_display := 'structured_only';
  END IF;
  v_eff_app_fee := CASE WHEN v_fee_display = 'waived' THEN 0 ELSE COALESCE(p.application_fee, 50) END;

  v_eff_deposit := CASE
    WHEN p.deposit_policy IS NOT NULL AND (p.deposit_policy->>'mode') IN ('zero_deposit', 'deposit_alternative') THEN 0
    WHEN p.security_deposit IS NOT NULL AND p.security_deposit >= 0 THEN p.security_deposit
    ELSE p.monthly_rent
  END;

  v_imported_at := COALESCE(p.imported_at, p.scraped_at, now());
  new_id := 'prop_' || substr(md5(random()::text || clock_timestamp()::text || p.id), 1, 12);

  v_provenance := COALESCE(p.field_provenance, '{}'::jsonb) || jsonb_strip_nulls(jsonb_build_object(
    'source', p.source,
    'source_listing_id', p.source_listing_id,
    'source_url', p.source_url
  ));

  INSERT INTO public.properties (
    id, landlord_id, status,
    title, description, original_description, showing_instructions,
    address, city, state, zip, county, neighborhood,
    lat, lng,
    property_type, property_subtype, year_built, floors,
    unit_number, total_units,
    bedrooms, bathrooms, half_bathrooms, total_bathrooms, square_footage,
    lot_size_sqft, garage_spaces,
    monthly_rent, security_deposit, last_months_rent,
    application_fee, pet_deposit, admin_fee, move_in_special,
    hoa_fee, hoa_fee_frequency, tax_annual_amount, tax_value,
    available_date, lease_terms, minimum_lease_months,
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
    floor_plans, videos,
    deposit_policy, move_in_special_config, screening_policy,
    lease_term_options, application_fee_display, benefit_summary,
    description_mode, source_commercial_facts
  ) VALUES (
    new_id,
    COALESCE(p_landlord_id, CASE WHEN NULLIF(trim(COALESCE(p.poster_landlord_id, '')), '') ~* '^[0-9a-f-]{36}$' THEN p.poster_landlord_id::uuid ELSE NULL END),
    v_pub_status,
    v_effective_title, v_effective_desc, v_orig_desc,
    CASE WHEN p_status = 'private_placement' THEN NULL ELSE p.showing_instructions END,
    p.address, p.city, p.state, p.zip, p.county, p.neighborhood,
    p.lat, p.lng,
    p.property_type, p.property_subtype, p.year_built, p.floors,
    p.unit_number, p.total_units,
    p.bedrooms, p.bathrooms, p.half_bathrooms, COALESCE(p.total_bathrooms, p.bathrooms), p.square_footage,
    p.lot_size_sqft, p.garage_spaces,
    p.monthly_rent,
    v_eff_deposit,
    p.last_months_rent,
    v_eff_app_fee,
    NULL, p.admin_fee, p.move_in_special,
    p.hoa_fee, p.hoa_fee_frequency, p.tax_annual_amount, p.tax_value,
    NULL, v_lease_terms, p.minimum_lease_months,
    NULL, NULL, NULL,
    NULL,
    p.parking, p.parking_fee, p.ev_charging,
    v_amenities, v_appliances, v_utilities, v_flooring,
    p.heating_type, p.cooling_type, p.laundry_type,
    p.location_context, NULL,
    p.has_basement,
    p.has_central_air,
    v_listed,
    p.source_last_updated_at,
    v_imported_at,
    COALESCE(p.source_status, 'available'),
    p.last_verified_at,
    pipeline.safe_parse_jsonb(p.original_data::text),
    p.source_raw_payload,
    v_provenance,
    p.structural_details, p.utility_details, p.financial_details, p.location_details,
    p.cleaning_fee, p.cleaning_fee_refundable, p.key_deposit,
    p.minimum_income_multiplier, p.minimum_credit_score, p.required_documents,
    p.maintenance_profile, p.maintenance_facts_raw, p.public_context,
    p.floor_plans,
    NULL,
    p.deposit_policy, p.move_in_special_config, p.screening_policy,
    p.lease_term_options, v_fee_display, p.benefit_summary,
    COALESCE(NULLIF(btrim(p.description_mode), ''), 'manual_rewrite'),
    p.source_commercial_facts
  );

  v_order := 1;
  FOR v_elem IN SELECT * FROM jsonb_array_elements(v_photos)
  LOOP
    v_url := NULL; v_file_id := NULL; v_caption := NULL; v_room_label := NULL;
    v_source_url := NULL; v_media_type := 'photo'; v_width := NULL; v_height := NULL;

    IF jsonb_typeof(v_elem) = 'string' THEN
      v_url := trim(v_elem #>> '{}');
      v_source_url := v_url;
    ELSIF jsonb_typeof(v_elem) = 'object' THEN
      v_url := trim(v_elem->>'url');
      v_file_id := v_elem->>'fileId';
      v_caption := NULLIF(btrim(v_elem->>'caption'), '');
      v_room_label := NULLIF(btrim(v_elem->>'room_label'), '');
      v_source_url := COALESCE(NULLIF(btrim(v_elem->>'source_url'), ''), v_url);
      v_media_type := COALESCE(NULLIF(btrim(v_elem->>'media_type'), ''), 'photo');
      IF v_elem ? 'width' AND jsonb_typeof(v_elem->'width') = 'number' THEN
        v_width := (v_elem->>'width')::int;
      END IF;
      IF v_elem ? 'height' AND jsonb_typeof(v_elem->'height') = 'number' THEN
        v_height := (v_elem->>'height')::int;
      END IF;
    END IF;

    IF v_url IS NOT NULL AND length(v_url) > 5 THEN
      INSERT INTO public.property_photos (
        id, property_id, url, file_id, width, height,
        display_order, is_hero, watermark_status,
        media_type, caption, room_label, source_url, created_at
      ) VALUES (
        gen_random_uuid(), new_id, v_url, v_file_id, v_width, v_height,
        v_order, (v_order = 1), 'clean',
        v_media_type, v_caption, v_room_label, v_source_url, CURRENT_TIMESTAMP
      );
      v_order := v_order + 1;
      v_photo_count := v_photo_count + 1;
    END IF;
  END LOOP;

  IF v_photo_count = 0 THEN
    DELETE FROM public.properties WHERE id = new_id;
    RETURN json_build_object('ok', false, 'error', 'No valid photos inserted');
  END IF;

  UPDATE pipeline.pipeline_properties
  SET status             = 'published',
      choice_property_id = new_id,
      imported_at        = COALESCE(imported_at, now()),
      published_at       = now()::text,
      updated_at         = now()
  WHERE id = p_id;

  RETURN json_build_object('ok', true, 'choice_property_id', new_id, 'status', v_pub_status, 'photos', v_photo_count);
END;
$function$;

-- 3. Parity update for pipeline_publish_with_status
CREATE OR REPLACE FUNCTION public.pipeline_publish_with_status(p_id text, p_landlord_id uuid DEFAULT NULL::uuid, p_status text DEFAULT 'active'::text)
 RETURNS json
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'pipeline'
AS $function$
DECLARE
  p              pipeline.pipeline_properties%ROWTYPE;
  new_id         text;
  v_listed       date;
  v_imported_at  timestamptz;
  v_photos       jsonb;
  v_elem         jsonb;
  v_url          text;
  v_file_id      text;
  v_caption      text;
  v_room_label   text;
  v_source_url   text;
  v_media_type   text;
  v_width        int;
  v_height       int;
  v_order        int := 1;
  v_pub_status   property_status;
  v_photo_count  int := 0;
  v_amenities    text[] := NULL;
  v_appliances   text[] := NULL;
  v_utilities    text[] := NULL;
  v_flooring     text[] := NULL;
  v_lease_terms  text[] := NULL;
  v_eff_deposit  numeric;
  v_eff_app_fee  numeric;
  v_fee_display  text;
BEGIN
  SELECT * INTO p FROM pipeline.pipeline_properties WHERE id = p_id;
  IF NOT FOUND THEN
    RETURN json_build_object('ok', false, 'error', 'Listing not found in pipeline');
  END IF;

  IF p.title IS NULL OR p.address IS NULL OR p.city IS NULL
     OR p.state IS NULL OR p.zip IS NULL OR p.monthly_rent IS NULL
     OR p.bedrooms IS NULL OR p.bathrooms IS NULL THEN
    RETURN json_build_object('ok', false, 'error', 'Required fields missing');
  END IF;

  v_photos := NULL;
  IF p.local_image_paths IS NOT NULL AND p.local_image_paths <> '' AND p.local_image_paths <> '[]' THEN
    BEGIN v_photos := p.local_image_paths::jsonb; EXCEPTION WHEN OTHERS THEN v_photos := NULL; END;
  END IF;
  IF v_photos IS NULL OR jsonb_array_length(v_photos) = 0 THEN
    IF p.original_image_urls IS NOT NULL AND p.original_image_urls <> '' AND p.original_image_urls <> '[]' THEN
      BEGIN v_photos := p.original_image_urls::jsonb; EXCEPTION WHEN OTHERS THEN v_photos := NULL; END;
    END IF;
  END IF;
  IF v_photos IS NULL OR jsonb_typeof(v_photos) <> 'array' OR jsonb_array_length(v_photos) = 0 THEN
    RETURN json_build_object('ok', false, 'error', 'No photos available; cannot publish');
  END IF;

  IF p_status = 'private_placement' THEN
    v_pub_status := 'private_placement'::property_status;
  ELSE
    v_pub_status := 'active'::property_status;
  END IF;

  BEGIN v_listed := p.listed_at; EXCEPTION WHEN OTHERS THEN v_listed := NULL; END;

  IF p.amenities IS NOT NULL AND p.amenities <> '' AND p.amenities <> '[]' THEN
    BEGIN
      SELECT array_agg(elem::text) INTO v_amenities
      FROM jsonb_array_elements_text(p.amenities::jsonb) AS elem
      WHERE elem IS NOT NULL AND elem <> '';
    EXCEPTION WHEN OTHERS THEN v_amenities := NULL; END;
  END IF;

  IF p.appliances IS NOT NULL AND p.appliances <> '' AND p.appliances <> '[]' THEN
    BEGIN
      SELECT array_agg(elem::text) INTO v_appliances
      FROM jsonb_array_elements_text(p.appliances::jsonb) AS elem
      WHERE elem IS NOT NULL AND elem <> '';
    EXCEPTION WHEN OTHERS THEN v_appliances := NULL; END;
  END IF;

  IF p.utilities_included IS NOT NULL AND p.utilities_included <> '' AND p.utilities_included <> '[]' THEN
    BEGIN
      SELECT array_agg(elem::text) INTO v_utilities
      FROM jsonb_array_elements_text(p.utilities_included::jsonb) AS elem
      WHERE elem IS NOT NULL AND elem <> '';
    EXCEPTION WHEN OTHERS THEN v_utilities := NULL; END;
  END IF;

  IF p.flooring IS NOT NULL AND p.flooring <> '' AND p.flooring <> '[]' THEN
    BEGIN
      SELECT array_agg(elem::text) INTO v_flooring
      FROM jsonb_array_elements_text(p.flooring::jsonb) AS elem
      WHERE elem IS NOT NULL AND elem <> '';
    EXCEPTION WHEN OTHERS THEN v_flooring := NULL; END;
  END IF;

  IF p.lease_terms IS NOT NULL AND p.lease_terms <> '' AND p.lease_terms <> '[]' THEN
    BEGIN
      SELECT array_agg(elem::text) INTO v_lease_terms
      FROM jsonb_array_elements_text(p.lease_terms::jsonb) AS elem
      WHERE elem IS NOT NULL AND elem <> '';
    EXCEPTION WHEN OTHERS THEN v_lease_terms := NULL; END;
  END IF;

  v_fee_display := COALESCE(NULLIF(btrim(p.application_fee_display), ''), 'structured_only');
  IF v_fee_display NOT IN ('structured_only', 'hidden', 'coordinator_disclosed', 'waived') THEN
    v_fee_display := 'structured_only';
  END IF;
  v_eff_app_fee := CASE WHEN v_fee_display = 'waived' THEN 0 ELSE COALESCE(p.application_fee, 50) END;

  v_eff_deposit := CASE
    WHEN p.deposit_policy IS NOT NULL AND (p.deposit_policy->>'mode') IN ('zero_deposit', 'deposit_alternative') THEN 0
    WHEN p.security_deposit IS NOT NULL AND p.security_deposit >= 0 THEN p.security_deposit
    ELSE p.monthly_rent
  END;

  v_imported_at := COALESCE(p.imported_at, p.scraped_at, now());
  new_id := 'prop_' || substr(md5(random()::text || clock_timestamp()::text), 1, 12);

  INSERT INTO public.properties (
    id, landlord_id, status,
    title, description, original_description, showing_instructions,
    address, city, state, zip, county, neighborhood,
    lat, lng,
    property_type, property_subtype, year_built, floors,
    unit_number, total_units,
    bedrooms, bathrooms, half_bathrooms, total_bathrooms, square_footage,
    lot_size_sqft, garage_spaces,
    monthly_rent, security_deposit, last_months_rent,
    application_fee, pet_deposit, admin_fee, move_in_special,
    hoa_fee, hoa_fee_frequency, tax_annual_amount, tax_value,
    available_date, lease_terms, minimum_lease_months,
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
    floor_plans, videos,
    deposit_policy, move_in_special_config, screening_policy,
    lease_term_options, application_fee_display, benefit_summary,
    description_mode, source_commercial_facts
  ) VALUES (
    new_id,
    COALESCE(p_landlord_id, CASE WHEN NULLIF(trim(COALESCE(p.poster_landlord_id, '')), '') ~* '^[0-9a-f-]{36}$' THEN p.poster_landlord_id::uuid ELSE NULL END),
    v_pub_status,
    p.title,
    public.sanitize_listing_description(COALESCE(NULLIF(btrim(p.approved_description), ''), NULLIF(btrim(p.description), ''), p.title)),
    COALESCE(p.original_description, p.description),
    CASE WHEN p_status = 'private_placement' THEN NULL ELSE p.showing_instructions END,
    p.address, p.city, p.state, p.zip, p.county, p.neighborhood,
    p.lat, p.lng,
    p.property_type, p.property_subtype, p.year_built, p.floors,
    p.unit_number, p.total_units,
    p.bedrooms, p.bathrooms, p.half_bathrooms, COALESCE(p.total_bathrooms, p.bathrooms), p.square_footage,
    p.lot_size_sqft, p.garage_spaces,
    p.monthly_rent,
    v_eff_deposit,
    p.last_months_rent,
    v_eff_app_fee,
    NULL, p.admin_fee, p.move_in_special,
    p.hoa_fee, p.hoa_fee_frequency, p.tax_annual_amount, p.tax_value,
    NULL, v_lease_terms, p.minimum_lease_months,
    NULL, NULL, NULL,
    NULL,
    p.parking, p.parking_fee, p.ev_charging,
    v_amenities, v_appliances, v_utilities, v_flooring,
    p.heating_type, p.cooling_type, p.laundry_type,
    p.location_context, NULL,
    p.has_basement,
    p.has_central_air,
    v_listed,
    p.source_last_updated_at,
    v_imported_at,
    COALESCE(p.source_status, 'available'),
    p.last_verified_at,
    pipeline.safe_parse_jsonb(p.original_data::text),
    p.source_raw_payload,
    p.field_provenance,
    p.structural_details, p.utility_details, p.financial_details, p.location_details,
    p.cleaning_fee, p.cleaning_fee_refundable, p.key_deposit,
    p.minimum_income_multiplier, p.minimum_credit_score, p.required_documents,
    p.maintenance_profile, p.maintenance_facts_raw, p.public_context,
    p.floor_plans,
    NULL,
    p.deposit_policy, p.move_in_special_config, p.screening_policy,
    p.lease_term_options, v_fee_display, p.benefit_summary,
    COALESCE(NULLIF(btrim(p.description_mode), ''), 'manual_rewrite'),
    p.source_commercial_facts
  );

  v_order := 1;
  FOR v_elem IN SELECT * FROM jsonb_array_elements(v_photos)
  LOOP
    v_url := NULL; v_file_id := NULL; v_caption := NULL; v_room_label := NULL;
    v_source_url := NULL; v_media_type := 'photo'; v_width := NULL; v_height := NULL;

    IF jsonb_typeof(v_elem) = 'string' THEN
      v_url := v_elem #>> '{}';
      v_source_url := v_url;
    ELSIF jsonb_typeof(v_elem) = 'object' THEN
      v_url := v_elem->>'url';
      v_file_id := v_elem->>'fileId';
      v_caption := NULLIF(btrim(v_elem->>'caption'), '');
      v_room_label := NULLIF(btrim(v_elem->>'room_label'), '');
      v_source_url := COALESCE(NULLIF(btrim(v_elem->>'source_url'), ''), v_url);
      v_media_type := COALESCE(NULLIF(btrim(v_elem->>'media_type'), ''), 'photo');
      IF v_elem ? 'width' AND jsonb_typeof(v_elem->'width') = 'number' THEN
        v_width := (v_elem->>'width')::int;
      END IF;
      IF v_elem ? 'height' AND jsonb_typeof(v_elem->'height') = 'number' THEN
        v_height := (v_elem->>'height')::int;
      END IF;
    END IF;

    IF v_url IS NOT NULL AND length(v_url) > 5 THEN
      INSERT INTO public.property_photos (
        id, property_id, url, file_id, width, height,
        display_order, is_hero, watermark_status,
        media_type, caption, room_label, source_url, created_at
      ) VALUES (
        gen_random_uuid(), new_id, v_url, v_file_id, v_width, v_height,
        v_order, (v_order = 1), 'clean',
        v_media_type, v_caption, v_room_label, v_source_url, CURRENT_TIMESTAMP
      );
      v_order := v_order + 1;
      v_photo_count := v_photo_count + 1;
    END IF;
  END LOOP;

  IF v_photo_count = 0 THEN
    DELETE FROM public.properties WHERE id = new_id;
    RETURN json_build_object('ok', false, 'error', 'No valid photos inserted');
  END IF;

  UPDATE pipeline.pipeline_properties
  SET status             = 'published',
      choice_property_id = new_id,
      imported_at        = COALESCE(imported_at, now()),
      published_at       = now()::text,
      updated_at         = now()
  WHERE id = p_id;

  RETURN json_build_object(
    'ok', true,
    'choice_property_id', new_id,
    'status', v_pub_status,
    'photos', v_photo_count,
    'amenities_count', cardinality(v_amenities)
  );
END;
$function$;
