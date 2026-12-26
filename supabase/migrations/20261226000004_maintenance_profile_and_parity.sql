-- ============================================================================
-- Migration: 20261226000004_maintenance_profile_and_parity.sql
-- Purpose:
--   1. Add maintenance_profile, maintenance_facts_raw, missing_detail_stage
--      (NO backfill / NO modification of existing properties!)
--   2. Add geo-cell & provider tracking columns on property_location_intelligence
--      for non-blocking publish-time Google Maps Places ratings/hours + Geoapify backup
--   3. Grant anon SELECT on the 8 missing client-safe columns + new maintenance columns
--      so public and private property views share one single contract
--   4. Update publish RPCs (pipeline_publish_for_batch, pipeline_publish,
--      pipeline_publish_with_status) so zero fields drop on publish
-- ============================================================================

-- 1. Pipeline staging columns (new rows & AI refills only; zero backfill)
ALTER TABLE pipeline.pipeline_properties
  ADD COLUMN IF NOT EXISTS maintenance_profile jsonb,
  ADD COLUMN IF NOT EXISTS maintenance_facts_raw jsonb,
  ADD COLUMN IF NOT EXISTS missing_detail_stage boolean NOT NULL DEFAULT false;

-- 2. Published properties columns (zero backfill / zero UPDATE on existing rows)
ALTER TABLE public.properties
  ADD COLUMN IF NOT EXISTS maintenance_profile jsonb,
  ADD COLUMN IF NOT EXISTS maintenance_facts_raw jsonb,
  ADD COLUMN IF NOT EXISTS public_context jsonb;

CREATE INDEX IF NOT EXISTS idx_pipeline_missing_detail_stage
  ON pipeline.pipeline_properties (missing_detail_stage)
  WHERE missing_detail_stage = true;

-- 3. Geo-cell caching metadata for publish-time Google Maps ratings/hours + Geoapify fallback
ALTER TABLE public.property_location_intelligence
  ADD COLUMN IF NOT EXISTS geo_cell text,
  ADD COLUMN IF NOT EXISTS place_provider text,
  ADD COLUMN IF NOT EXISTS status text;

CREATE INDEX IF NOT EXISTS idx_prop_loc_intel_geo_cell
  ON public.property_location_intelligence (geo_cell, expires_at DESC)
  WHERE geo_cell IS NOT NULL;

-- 4. Grant anon SELECT on missing safe columns for true Public/Private parity
GRANT SELECT (
  cleaning_fee,
  cleaning_fee_refundable,
  key_deposit,
  required_documents,
  default_rent_due_day,
  default_proration_method,
  default_late_fee_flat,
  default_late_fee_daily,
  maintenance_profile,
  maintenance_facts_raw,
  public_context
) ON public.properties TO anon, authenticated;

-- 5. Patch pipeline_publish_for_batch
CREATE OR REPLACE FUNCTION public.pipeline_publish_for_batch(p_batch_id text, p_pipeline_id text, p_visibility text DEFAULT NULL::text, p_landlord_id uuid DEFAULT NULL::uuid)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'pipeline'
AS $function$
DECLARE
  v_batch_id       TEXT := regexp_replace(trim(COALESCE(p_batch_id, '')), '^#', '');
  v_batch          public.publishing_batches%ROWTYPE;
  p                pipeline.pipeline_properties%ROWTYPE;
  v_visibility     TEXT;
  v_pub_status     property_status;
  v_prop_id        TEXT;
  v_reused         BOOLEAN := false;
  v_effective_title TEXT;
  v_effective_desc  TEXT;
  v_orig_desc       TEXT;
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
    RETURN jsonb_build_object(
      'ok', false,
      'error', 'pricing_not_ready: ' || p.pricing_status
    );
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

  SELECT COUNT(*)
  INTO v_usable_count
  FROM jsonb_array_elements(v_photos) AS elem
  WHERE (
    (jsonb_typeof(elem) = 'string' AND length(trim(elem #>> '{}')) > 5)
    OR (jsonb_typeof(elem) = 'object' AND length(trim(COALESCE(elem->>'url', ''))) > 5)
  );

  IF v_usable_count < 1 THEN
    RETURN jsonb_build_object('ok', false, 'error', 'no_usable_photos (found ' || v_usable_count || ')');
  END IF;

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
    SELECT pr.id INTO v_prop_id
    FROM public.properties pr
    WHERE pr.id = p.choice_property_id
    LIMIT 1;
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

    SELECT COUNT(*)::int INTO v_existing_photos
    FROM public.property_photos
    WHERE property_id = v_prop_id;

    UPDATE public.properties
    SET title               = v_effective_title,
        description         = v_effective_desc,
        original_description = v_orig_desc,
        monthly_rent        = p.monthly_rent,
        security_deposit    = p.monthly_rent,
        batch_id            = v_batch.id,
        updated_at          = now(),
        virtual_tour_url    = NULL,
        videos              = NULL,
        pets_allowed        = NULL,
        pet_details         = NULL,
        pet_weight_limit    = NULL,
        pet_deposit         = NULL,
        lease_terms         = NULL,
        minimum_lease_months = NULL,
        available_date      = NULL,
        smoking_allowed     = NULL,
        application_fee     = 50,
        showing_instructions = CASE WHEN v_visibility = 'private_placement' THEN NULL ELSE showing_instructions END,
        county              = COALESCE(NULLIF(btrim(county), ''), p.county),
        neighborhood        = COALESCE(NULLIF(btrim(neighborhood), ''), p.neighborhood),
        location_context    = COALESCE(NULLIF(btrim(location_context), ''), p.location_context),
        property_subtype    = COALESCE(NULLIF(btrim(property_subtype), ''), p.property_subtype),
        half_bathrooms      = COALESCE(half_bathrooms, p.half_bathrooms),
        total_bathrooms     = COALESCE(total_bathrooms, p.total_bathrooms, p.bathrooms),
        hoa_fee             = COALESCE(hoa_fee, p.hoa_fee),
        hoa_fee_frequency   = COALESCE(NULLIF(btrim(hoa_fee_frequency), ''), p.hoa_fee_frequency),
        ev_charging         = COALESCE(NULLIF(btrim(ev_charging), ''), p.ev_charging),
        amenities           = CASE WHEN amenities IS NULL OR array_length(amenities, 1) IS NULL THEN v_amenities ELSE amenities END,
        appliances          = CASE WHEN appliances IS NULL OR array_length(appliances, 1) IS NULL THEN v_appliances ELSE appliances END,
        utilities_included  = CASE WHEN utilities_included IS NULL OR array_length(utilities_included, 1) IS NULL THEN v_utilities ELSE utilities_included END,
        flooring            = CASE WHEN flooring IS NULL OR array_length(flooring, 1) IS NULL THEN v_flooring ELSE flooring END,
        structural_details  = CASE WHEN structural_details IS NULL OR structural_details = '{}'::jsonb THEN p.structural_details ELSE structural_details END,
        utility_details     = CASE WHEN utility_details IS NULL OR utility_details = '{}'::jsonb THEN p.utility_details ELSE utility_details END,
        financial_details   = CASE WHEN financial_details IS NULL OR financial_details = '{}'::jsonb THEN p.financial_details ELSE financial_details END,
        location_details    = CASE WHEN location_details IS NULL OR location_details = '{}'::jsonb THEN p.location_details ELSE location_details END,
        floor_plans         = CASE WHEN floor_plans IS NULL OR floor_plans = '[]'::jsonb THEN p.floor_plans ELSE floor_plans END,
        cleaning_fee              = COALESCE(cleaning_fee, p.cleaning_fee),
        cleaning_fee_refundable   = COALESCE(cleaning_fee_refundable, p.cleaning_fee_refundable),
        key_deposit               = COALESCE(key_deposit, p.key_deposit),
        minimum_income_multiplier = COALESCE(minimum_income_multiplier, p.minimum_income_multiplier),
        minimum_credit_score      = COALESCE(minimum_credit_score, p.minimum_credit_score),
        required_documents        = CASE WHEN required_documents IS NULL OR array_length(required_documents, 1) IS NULL THEN p.required_documents ELSE required_documents END,
        maintenance_profile       = CASE WHEN maintenance_profile IS NULL OR maintenance_profile = '{}'::jsonb THEN p.maintenance_profile ELSE maintenance_profile END,
        maintenance_facts_raw     = CASE WHEN maintenance_facts_raw IS NULL OR maintenance_facts_raw = '[]'::jsonb THEN p.maintenance_facts_raw ELSE maintenance_facts_raw END,
        public_context            = CASE WHEN public_context IS NULL OR public_context = '{}'::jsonb THEN p.public_context ELSE public_context END
    WHERE id = v_prop_id;

    IF v_existing_photos = 0 THEN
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
    BEGIN
      v_listed := p.listed_at;
    EXCEPTION WHEN OTHERS THEN
      v_listed := NULL;
    END;

    v_imported_at := COALESCE(p.imported_at, p.scraped_at, now());
    v_prop_id := 'prop_' || substr(md5(random()::text || clock_timestamp()::text || p.id), 1, 12);

    v_provenance := COALESCE(p.field_provenance, '{}'::jsonb) || jsonb_strip_nulls(jsonb_build_object(
      'source', p.source,
      'source_listing_id', p.source_listing_id,
      'source_url', p.source_url,
      'batch_id', v_batch.id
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
      floor_plans, videos
    ) VALUES (
      v_prop_id,
      COALESCE(p_landlord_id, CASE WHEN NULLIF(trim(COALESCE(p.poster_landlord_id, '')), '') ~* '^[0-9a-f-]{36}$' THEN p.poster_landlord_id::uuid ELSE NULL END),
      v_pub_status,
      v_batch.id,
      v_effective_title,
      v_effective_desc,
      v_orig_desc,
      CASE WHEN v_visibility = 'private_placement' THEN NULL ELSE p.showing_instructions END,
      p.address, p.city, p.state, p.zip, p.county, p.neighborhood,
      p.lat, p.lng,
      p.property_type, p.property_subtype, p.year_built, p.floors,
      p.unit_number, p.total_units,
      p.bedrooms, p.bathrooms, p.half_bathrooms, COALESCE(p.total_bathrooms, p.bathrooms), p.square_footage,
      p.lot_size_sqft, p.garage_spaces,
      p.monthly_rent,
      p.monthly_rent,
      p.last_months_rent,
      50,
      NULL, p.admin_fee, p.move_in_special,
      p.hoa_fee, p.hoa_fee_frequency, p.tax_annual_amount, p.tax_value,
      NULL, NULL, NULL,
      NULL, NULL, NULL,
      NULL,
      p.parking, p.parking_fee, p.ev_charging,
      v_amenities, v_appliances, v_utilities, v_flooring,
      p.heating_type, p.cooling_type, p.laundry_type,
      p.location_context,
      NULL,
      p.has_basement, p.has_central_air,
      v_listed, p.source_last_updated_at, v_imported_at, COALESCE(p.source_status, 'available'), p.last_verified_at,
      pipeline.safe_parse_jsonb(p.original_data::text),
      p.source_raw_payload,
      v_provenance,
      p.structural_details, p.utility_details, p.financial_details, p.location_details,
      p.cleaning_fee, p.cleaning_fee_refundable, p.key_deposit,
      p.minimum_income_multiplier, p.minimum_credit_score, p.required_documents,
      p.maintenance_profile, p.maintenance_facts_raw, p.public_context,
      p.floor_plans,
      NULL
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
  WHERE bp.batch_id = v_batch.id
    AND bp.pipeline_id = p.id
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
    'photo_count', v_photo_count
  );
END;
$function$;

-- 6. Patch pipeline_publish (3-arg)
CREATE OR REPLACE FUNCTION public.pipeline_publish(p_id text, p_landlord_id uuid DEFAULT NULL::uuid, p_status text DEFAULT 'active'::text)
 RETURNS json
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'pipeline'
AS $function$
DECLARE
  p               pipeline.pipeline_properties%ROWTYPE;
  new_id          text;
  v_listed        date;
  v_imported_at   timestamptz;
  v_photos        jsonb;
  v_elem          jsonb;
  v_url           text;
  v_file_id       text;
  v_caption       text;
  v_room_label    text;
  v_source_url    text;
  v_media_type    text;
  v_width         int;
  v_height        int;
  v_order         int := 1;
  v_pub_status    property_status;
  v_photo_count   int := 0;
  v_amenities     text[] := NULL;
  v_appliances    text[] := NULL;
  v_utilities     text[] := NULL;
  v_flooring      text[] := NULL;
  v_effective_title text;
  v_effective_desc  text;
  v_orig_desc       text;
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

  -- Photo gate: at least one valid source photo URL required.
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
    floor_plans, videos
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
    p.monthly_rent,
    p.last_months_rent,
    50,
    NULL, p.admin_fee, p.move_in_special,
    p.hoa_fee, p.hoa_fee_frequency, p.tax_annual_amount, p.tax_value,
    NULL, NULL, NULL,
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
    NULL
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
        gen_random_uuid(),
        new_id,
        v_url,
        v_file_id,
        v_width,
        v_height,
        v_order,
        (v_order = 1),
        'clean',
        v_media_type,
        v_caption,
        v_room_label,
        v_source_url,
        CURRENT_TIMESTAMP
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

-- 7. Patch pipeline_publish_with_status
CREATE OR REPLACE FUNCTION public.pipeline_publish_with_status(p_id text, p_landlord_id uuid DEFAULT NULL::uuid, p_status text DEFAULT 'active'::text)
 RETURNS json
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'pipeline'
AS $function$
DECLARE
  p             pipeline.pipeline_properties%ROWTYPE;
  new_id        text;
  v_listed      date;
  v_imported_at timestamptz;
  v_photos      jsonb;
  v_elem        jsonb;
  v_url         text;
  v_file_id     text;
  v_caption     text;
  v_room_label  text;
  v_source_url  text;
  v_media_type  text;
  v_width       int;
  v_height      int;
  v_order       int := 1;
  v_pub_status  property_status;
  v_photo_count int := 0;
  v_amenities   text[] := NULL;
  v_appliances  text[] := NULL;
  v_utilities   text[] := NULL;
  v_flooring    text[] := NULL;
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

  -- Photo gate: at least one valid source photo URL required.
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

  BEGIN
    v_listed := p.listed_at;
  EXCEPTION WHEN OTHERS THEN
    v_listed := NULL;
  END;

  -- Convert JSON array amenities, appliances, utilities, flooring to PostgreSQL text[]
  IF p.amenities IS NOT NULL AND p.amenities <> '' AND p.amenities <> '[]' THEN
    BEGIN
      SELECT array_agg(elem::text)
      INTO v_amenities
      FROM jsonb_array_elements_text(p.amenities::jsonb) AS elem
      WHERE elem IS NOT NULL AND elem <> '';
    EXCEPTION WHEN OTHERS THEN
      v_amenities := NULL;
    END;
  END IF;

  IF p.appliances IS NOT NULL AND p.appliances <> '' AND p.appliances <> '[]' THEN
    BEGIN
      SELECT array_agg(elem::text)
      INTO v_appliances
      FROM jsonb_array_elements_text(p.appliances::jsonb) AS elem
      WHERE elem IS NOT NULL AND elem <> '';
    EXCEPTION WHEN OTHERS THEN
      v_appliances := NULL;
    END;
  END IF;

  IF p.utilities_included IS NOT NULL AND p.utilities_included <> '' AND p.utilities_included <> '[]' THEN
    BEGIN
      SELECT array_agg(elem::text)
      INTO v_utilities
      FROM jsonb_array_elements_text(p.utilities_included::jsonb) AS elem
      WHERE elem IS NOT NULL AND elem <> '';
    EXCEPTION WHEN OTHERS THEN
      v_utilities := NULL;
    END;
  END IF;

  IF p.flooring IS NOT NULL AND p.flooring <> '' AND p.flooring <> '[]' THEN
    BEGIN
      SELECT array_agg(elem::text)
      INTO v_flooring
      FROM jsonb_array_elements_text(p.flooring::jsonb) AS elem
      WHERE elem IS NOT NULL AND elem <> '';
    EXCEPTION WHEN OTHERS THEN
      v_flooring := NULL;
    END;
  END IF;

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
    floor_plans, videos
  ) VALUES (
    new_id,
    COALESCE(p_landlord_id, p.poster_landlord_id::uuid),
    v_pub_status,
    p.title, public.sanitize_listing_description(COALESCE(NULLIF(btrim(p.approved_description), ''), NULLIF(btrim(p.description), ''), p.title)), COALESCE(p.original_description, p.description), p.showing_instructions,
    p.address, p.city, p.state, p.zip, p.county, p.neighborhood,
    p.lat, p.lng,
    p.property_type, p.property_subtype, p.year_built, p.floors,
    p.unit_number, p.total_units,
    p.bedrooms, p.bathrooms, p.half_bathrooms, COALESCE(p.total_bathrooms, p.bathrooms), p.square_footage,
    p.lot_size_sqft, p.garage_spaces,
    p.monthly_rent,
    COALESCE(p.security_deposit, p.monthly_rent),
    p.last_months_rent,
    50,
    p.pet_deposit, p.admin_fee, p.move_in_special,
    p.hoa_fee, p.hoa_fee_frequency, p.tax_annual_amount, p.tax_value,
    NULL,
    NULL,
    NULL,
    NULL,
    NULL, NULL,
    NULL,
    p.parking, p.parking_fee, p.ev_charging,
    v_amenities,
    v_appliances,
    v_utilities,
    v_flooring,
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
    p.structural_details,
    p.utility_details,
    p.financial_details,
    p.location_details,
    p.cleaning_fee, p.cleaning_fee_refundable, p.key_deposit,
    p.minimum_income_multiplier, p.minimum_credit_score, p.required_documents,
    p.maintenance_profile, p.maintenance_facts_raw, p.public_context,
    p.floor_plans,
    p.videos
  );

  v_order := 1;
  FOR v_elem IN SELECT * FROM jsonb_array_elements(v_photos)
  LOOP
    v_url := NULL;
    v_file_id := NULL;
    v_caption := NULL;
    v_room_label := NULL;
    v_source_url := NULL;
    v_media_type := 'photo';
    v_width := NULL;
    v_height := NULL;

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
        gen_random_uuid(),
        new_id,
        v_url,
        v_file_id,
        v_width,
        v_height,
        v_order,
        (v_order = 1),
        'clean',
        v_media_type,
        v_caption,
        v_room_label,
        v_source_url,
        CURRENT_TIMESTAMP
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
