-- ============================================================================
-- Migration: 20270101000005_owner_tier_scoring_enrichment_schema.sql
-- Phases 1-4 Schema Foundation:
--   - Canonical owner/landlord tier & confidence columns on public.properties
--   - Enrichment completeness score, price-drift tracking, bad geocode flag
--   - Client-fit scoring metadata on public.client_curation_queue
--   - Indexes for strict (city, state) matching, owner ranking, enrichment queue
--   - Exact uncapped RPC: public.curation_owner_and_enrichment_scorecard()
--   - Zero-cost initial backfill of owner tiers, structured commercial facts,
--     year_built/lot_size_sqft from saved JSON, bad_geocode_flag, enrichment_score
-- ============================================================================

-- 1. Columns on public.properties
ALTER TABLE public.properties
  ADD COLUMN IF NOT EXISTS poster_category text,
  ADD COLUMN IF NOT EXISTS owner_confidence_score integer,
  ADD COLUMN IF NOT EXISTS is_owner_landlord boolean DEFAULT false,
  ADD COLUMN IF NOT EXISTS poster_company_name text,
  ADD COLUMN IF NOT EXISTS enrichment_score integer,
  ADD COLUMN IF NOT EXISTS enrichment_updated_at timestamptz,
  ADD COLUMN IF NOT EXISTS previous_rent integer,
  ADD COLUMN IF NOT EXISTS price_changed_at timestamptz,
  ADD COLUMN IF NOT EXISTS bad_geocode_flag boolean DEFAULT false;

-- 2. Columns on public.client_curation_queue
ALTER TABLE public.client_curation_queue
  ADD COLUMN IF NOT EXISTS candidate_scores jsonb DEFAULT '[]'::jsonb,
  ADD COLUMN IF NOT EXISTS owner_priority_mode text DEFAULT 'owner_first';

-- 3. Performance indexes
CREATE INDEX IF NOT EXISTS idx_properties_city_state_active
  ON public.properties (lower(city), upper(state))
  WHERE status IN ('active', 'private_placement');

CREATE INDEX IF NOT EXISTS idx_properties_poster_category
  ON public.properties (poster_category, owner_confidence_score DESC)
  WHERE status <> 'archived';

CREATE INDEX IF NOT EXISTS idx_properties_enrichment_score
  ON public.properties (enrichment_score DESC)
  WHERE status <> 'archived';

-- 4. Upgrade trigger for canonical Zillow ref + price drift + bad geocode + poster profile
CREATE OR REPLACE FUNCTION public.sync_canonical_zillow_ref()
RETURNS trigger
LANGUAGE plpgsql
AS $$
DECLARE
  v_url text;
  v_zpid text;
  v_cat text;
BEGIN
  IF NEW.source_url IS NULL OR btrim(NEW.source_url) = '' THEN
    v_url := coalesce(
      CASE WHEN coalesce(NEW.source_raw_payload->>'propertyUrl', '') ~* '^https?://' THEN btrim(NEW.source_raw_payload->>'propertyUrl') END,
      CASE WHEN coalesce(NEW.original_data->>'detailUrl', '') ~* '^https?://' THEN btrim(NEW.original_data->>'detailUrl') END,
      CASE WHEN coalesce(NEW.original_data->>'source_url', '') ~* '^https?://' THEN btrim(NEW.original_data->>'source_url') END,
      CASE WHEN coalesce(NEW.original_data->>'listingUrl', '') ~* '^https?://' THEN btrim(NEW.original_data->>'listingUrl') END,
      CASE WHEN coalesce(NEW.source_raw_payload->>'url', '') ~* '^https?://' THEN btrim(NEW.source_raw_payload->>'url') END,
      CASE
        WHEN coalesce(NEW.source_raw_payload->>'hdpUrl', '') LIKE '/%' THEN 'https://www.zillow.com' || btrim(NEW.source_raw_payload->>'hdpUrl')
        WHEN coalesce(NEW.source_raw_payload->>'hdpUrl', '') ~* '^https?://' THEN btrim(NEW.source_raw_payload->>'hdpUrl')
      END
    );
    IF v_url IS NOT NULL THEN
      NEW.source_url := v_url;
    END IF;
  END IF;

  IF NEW.source_zpid IS NULL OR btrim(NEW.source_zpid) = '' THEN
    v_zpid := coalesce(
      CASE WHEN coalesce(NEW.source_raw_payload->>'zpid', '') ~ '^\d+$' THEN btrim(NEW.source_raw_payload->>'zpid') END,
      CASE WHEN coalesce(NEW.original_data->>'zpid', '') ~ '^\d+$' THEN btrim(NEW.original_data->>'zpid') END,
      CASE WHEN coalesce(NEW.source_url, '') ~* '/(\d+)_zpid' THEN (regexp_match(NEW.source_url, '/(\d+)_zpid', 'i'))[1] END
    );
    IF v_zpid IS NOT NULL THEN
      NEW.source_zpid := v_zpid;
    END IF;
  END IF;

  IF NEW.source_zpid IS NOT NULL
     AND btrim(NEW.source_zpid) ~ '^\d+$'
     AND (
       NEW.source_url IS NULL
       OR btrim(NEW.source_url) = ''
       OR NEW.source_url ~* '^https://www\.zillow\.com/homedetails/\d+_zpid/?$'
     ) THEN
    NEW.source_url := public.build_zillow_slug_url(NEW.address, NEW.city, NEW.state, NEW.zip, NEW.source_zpid);
  END IF;

  IF (NEW.source_provider IS NULL OR NEW.source_provider IN ('', 'manual'))
     AND (
       coalesce(NEW.source_url, '') ~* 'zillow\.com'
       OR (NEW.source_zpid IS NOT NULL AND btrim(NEW.source_zpid) ~ '^\d+$')
     ) THEN
    NEW.source_provider := 'zillow';
  END IF;

  IF (NEW.source_raw_payload->>'hasBadGeocode') = 'true' THEN
    NEW.bad_geocode_flag := true;
  END IF;

  IF (NEW.poster_category IS NULL OR NEW.poster_category = '')
     AND coalesce(NEW.source_raw_payload->'_poster_profile'->>'poster_category', '') <> '' THEN
    v_cat := NEW.source_raw_payload->'_poster_profile'->>'poster_category';
    IF v_cat = 'explicit_owner_landlord' THEN
      NEW.poster_category := 'explicit_owner_landlord';
      NEW.is_owner_landlord := true;
      NEW.owner_confidence_score := greatest(coalesce(NEW.owner_confidence_score, 0), 90);
    ELSIF v_cat IN ('explicit_management_company', 'management_company') THEN
      NEW.poster_category := 'management_company';
      NEW.is_owner_landlord := false;
      NEW.owner_confidence_score := coalesce(NEW.owner_confidence_score, 10);
    ELSIF v_cat IN ('explicit_agent_or_broker', 'agent_or_broker') THEN
      NEW.poster_category := 'agent_or_broker';
      NEW.is_owner_landlord := false;
      NEW.owner_confidence_score := coalesce(NEW.owner_confidence_score, 15);
    END IF;
    NEW.poster_company_name := coalesce(
      NEW.poster_company_name,
      nullif(btrim(NEW.source_raw_payload->'_poster_profile'->>'broker_name'), ''),
      nullif(btrim(NEW.source_raw_payload->'listingProvider'->>'postingGroupName'), '')
    );
  END IF;

  IF TG_OP = 'UPDATE'
     AND OLD.monthly_rent IS NOT NULL
     AND NEW.monthly_rent IS NOT NULL
     AND OLD.monthly_rent <> NEW.monthly_rent THEN
    NEW.previous_rent := OLD.monthly_rent;
    NEW.price_changed_at := now();
  END IF;

  RETURN NEW;
END;
$$;

DROP TRIGGER IF EXISTS trg_sync_canonical_zillow_ref ON public.properties;
CREATE TRIGGER trg_sync_canonical_zillow_ref
  BEFORE INSERT OR UPDATE OF original_data, source_raw_payload, source_url, source_zpid, source_provider, monthly_rent
  ON public.properties
  FOR EACH ROW
  EXECUTE FUNCTION public.sync_canonical_zillow_ref();

-- 5. Zero-cost deterministic backfill
WITH photo_counts AS (
  SELECT property_id, count(*)::int AS cnt
  FROM public.property_photos
  GROUP BY property_id
),
loc_counts AS (
  SELECT property_id, true AS has_loc
  FROM public.property_location_intelligence
),
classified AS (
  SELECT
    p.id,
    coalesce(
      nullif(btrim(p.source_raw_payload->'_poster_profile'->>'broker_name'), ''),
      nullif(btrim(p.source_raw_payload->'listingProvider'->>'postingGroupName'), ''),
      nullif(btrim(p.source_raw_payload->'broker'->>'name'), '')
    ) AS company_name,
    concat_ws(' ',
      p.source_raw_payload->'_poster_profile'->>'broker_name',
      p.source_raw_payload->'listingProvider'->>'postingGroupName',
      p.source_raw_payload->'broker'->>'name',
      p.original_data->>'brokerName',
      p.original_data->>'agentName'
    ) AS broker_blob,
    concat_ws(' ', p.original_description, p.description) AS desc_blob,
    p.source_raw_payload->'_poster_profile'->>'poster_category' AS raw_cat,
    (p.source_raw_payload->'_poster_profile'->>'explicit_owner_landlord') = 'true' AS raw_owner_bool,
    (p.source_raw_payload->>'hasBadGeocode') = 'true' AS is_bad_geo,
    CASE
      WHEN p.year_built IS NULL AND coalesce(p.source_raw_payload->'resoFacts'->>'yearBuilt', '') ~ '^\d{4}$'
      THEN (p.source_raw_payload->'resoFacts'->>'yearBuilt')::int
      ELSE p.year_built
    END AS next_year_built,
    CASE
      WHEN p.lot_size_sqft IS NULL AND coalesce(p.source_raw_payload->>'lotArea', '') ~ '^\d+(\.\d+)?$'
      THEN round((p.source_raw_payload->>'lotArea')::numeric)::int
      ELSE p.lot_size_sqft
    END AS next_lot_size,
    p.property_type,
    coalesce(pc.cnt, 0) AS photo_cnt,
    coalesce(lc.has_loc, false) AS has_loc,
    p.square_footage,
    p.neighborhood,
    p.county,
    p.lat,
    p.lng,
    p.source_url,
    p.source_commercial_facts
  FROM public.properties p
  LEFT JOIN photo_counts pc ON pc.property_id = p.id
  LEFT JOIN loc_counts lc ON lc.property_id = p.id
  WHERE p.status <> 'archived'
),
scored AS (
  SELECT
    c.*,
    CASE
      WHEN c.raw_cat = 'explicit_owner_landlord' OR c.raw_owner_bool
        OR c.desc_blob ~* '\b(for rent by owner|listed by owner|private landlord|private owner|owned and managed by owner)\b'
        THEN 'explicit_owner_landlord'
      WHEN c.raw_cat IN ('explicit_management_company', 'management_company')
        OR c.broker_blob ~* '\b(property management|management company|properties llc|realty|real estate|invitation homes|progress residential|american homes 4 rent|tricon|firstkey|main street renewal|pathlight|sylvanhomes|mynd|amh|rpm |greystar|camden|cortland|lincoln property|apex property)\b'
        THEN 'management_company'
      WHEN c.raw_cat IN ('explicit_agent_or_broker', 'agent_or_broker')
        OR c.broker_blob ~* '\b(broker|brokerage|realtor|kw |keller williams|re/max|remax|coldwell banker|century 21|exp realty|compass|berkshire hathaway)\b'
        THEN 'agent_or_broker'
      WHEN c.property_type::text IN ('SINGLE_FAMILY', 'DUPLEX', 'TOWNHOUSE')
        AND btrim(coalesce(c.broker_blob, '')) = ''
        AND c.desc_blob !~* '\b(leasing office|resident portal|corporate managed|professionally managed by|equal housing opportunity.*management|apply at https?://|management group|property management)\b'
        AND c.desc_blob ~* '\b(flexible|quiet neighborhood|text me|call owner|no application fee|move[- ]in ready|private yard|newly renovated)\b'
        THEN 'likely_private_landlord'
      ELSE 'unverified'
    END AS next_cat,
    jsonb_strip_nulls(jsonb_build_object(
      'mentions_pets_allowed', CASE WHEN c.desc_blob ~* '\b(pets? (?:are )?(?:allowed|welcome|accepted|ok|okay|friendly)|dogs? (?:allowed|welcome|ok)|cats? (?:allowed|welcome|ok))\b' AND c.desc_blob !~* '\bno pets\b' THEN true WHEN c.desc_blob ~* '\b(no pets|pets not allowed|no dogs|no animals)\b' THEN false ELSE NULL END,
      'mentions_no_evictions', CASE WHEN c.desc_blob ~* '\b(no (?:prior |previous )?evictions?|no broken leases?|eviction action)\b' THEN true ELSE NULL END,
      'mentions_vouchers', CASE WHEN c.desc_blob ~* '\b(section 8|housing voucher|voucher(?:s)? (?:accepted|welcome)|hcv accepted)\b' THEN true ELSE NULL END,
      'mentions_laundry', CASE WHEN c.desc_blob ~* '\b(washer/?dryer|w/?d (?:hookup|included|in unit)|in[- ]unit laundry|laundry hookup)\b' THEN true ELSE NULL END,
      'mentions_parking', CASE WHEN c.desc_blob ~* '\b(garage|driveway|carport|covered parking|off[- ]street parking|assigned parking)\b' THEN true ELSE NULL END,
      'mentions_utilities_included', CASE WHEN c.desc_blob ~* '\b(water included|trash included|utilities included|all bills paid|lawn care included)\b' THEN true ELSE NULL END,
      'mentions_move_in_special', CASE WHEN c.desc_blob ~* '\b(move[- ]in special|free rent|first month free|half off|waived admin|deposit special)\b' THEN true ELSE NULL END,
      'extracted_by', 'sql_stage1_v1'
    )) AS extracted_facts
  FROM classified c
)
UPDATE public.properties p
SET
  poster_category = s.next_cat,
  is_owner_landlord = (s.next_cat IN ('explicit_owner_landlord', 'likely_private_landlord')),
  owner_confidence_score = CASE s.next_cat
    WHEN 'explicit_owner_landlord' THEN 90
    WHEN 'likely_private_landlord' THEN 62
    WHEN 'unverified' THEN 40
    WHEN 'agent_or_broker' THEN 15
    WHEN 'management_company' THEN 10
    ELSE 35
  END,
  poster_company_name = coalesce(nullif(btrim(p.poster_company_name), ''), s.company_name),
  bad_geocode_flag = coalesce(p.bad_geocode_flag, false) OR coalesce(s.is_bad_geo, false),
  year_built = s.next_year_built,
  lot_size_sqft = s.next_lot_size,
  source_commercial_facts = CASE
    WHEN s.extracted_facts IS NOT NULL AND s.extracted_facts <> '{"extracted_by": "sql_stage1_v1"}'::jsonb
    THEN coalesce(p.source_commercial_facts, '{}'::jsonb) || s.extracted_facts
    ELSE coalesce(p.source_commercial_facts, s.extracted_facts)
  END,
  enrichment_score = least(100,
    (CASE WHEN s.photo_cnt >= 8 THEN 20 WHEN s.photo_cnt >= 3 THEN 12 WHEN s.photo_cnt >= 1 THEN 6 ELSE 0 END)
    + (CASE WHEN s.square_footage IS NOT NULL AND s.square_footage > 0 THEN 10 ELSE 0 END)
    + (CASE WHEN s.next_year_built IS NOT NULL THEN 10 ELSE 0 END)
    + (CASE WHEN s.next_lot_size IS NOT NULL THEN 8 ELSE 0 END)
    + (CASE WHEN coalesce(btrim(s.neighborhood), '') <> '' THEN 8 ELSE 0 END)
    + (CASE WHEN coalesce(btrim(s.county), '') <> '' THEN 6 ELSE 0 END)
    + (CASE WHEN s.lat IS NOT NULL AND s.lng IS NOT NULL AND NOT coalesce(s.is_bad_geo, false) THEN 10 ELSE 0 END)
    + (CASE WHEN s.has_loc THEN 10 ELSE 0 END)
    + (CASE WHEN coalesce(btrim(s.source_url), '') ~* '^https://www\.zillow\.com/homedetails/[^/]+/\d+_zpid' THEN 8 ELSE 0 END)
    + (CASE WHEN length(btrim(coalesce(s.desc_blob, ''))) >= 120 THEN 10 WHEN length(btrim(coalesce(s.desc_blob, ''))) >= 40 THEN 5 ELSE 0 END)
  ),
  enrichment_updated_at = now()
FROM scored s
WHERE p.id = s.id;

-- 6. Exact uncapped Scorecard RPC (service_role only)
CREATE OR REPLACE FUNCTION public.curation_owner_and_enrichment_scorecard()
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_result jsonb;
BEGIN
  WITH base AS (
    SELECT p.*,
      EXISTS (SELECT 1 FROM public.property_location_intelligence pli WHERE pli.property_id = p.id) AS has_loc
    FROM public.properties p
    WHERE p.status <> 'archived'
  ),
  summary AS (
    SELECT
      count(*)::int AS total_catalog,
      count(*) FILTER (WHERE status = 'active')::int AS active_public,
      count(*) FILTER (WHERE status = 'private_placement')::int AS private_placement,
      count(*) FILTER (WHERE poster_category = 'explicit_owner_landlord')::int AS explicit_owner_count,
      count(*) FILTER (WHERE poster_category = 'likely_private_landlord')::int AS likely_private_count,
      count(*) FILTER (WHERE poster_category = 'unverified' OR poster_category IS NULL)::int AS unverified_poster_count,
      count(*) FILTER (WHERE poster_category = 'management_company')::int AS management_company_count,
      count(*) FILTER (WHERE poster_category = 'agent_or_broker')::int AS agent_broker_count,
      count(*) FILTER (WHERE is_owner_landlord = true)::int AS total_owner_priority_count,
      round(avg(coalesce(enrichment_score, 0))::numeric, 1) AS avg_enrichment_score,
      count(*) FILTER (WHERE coalesce(enrichment_score, 0) >= 75)::int AS high_enrichment_count,
      count(*) FILTER (WHERE source_commercial_facts IS NOT NULL AND jsonb_typeof(source_commercial_facts) = 'object' AND source_commercial_facts <> '{}'::jsonb)::int AS has_commercial_facts_count,
      count(*) FILTER (WHERE has_loc)::int AS has_location_intel_count,
      count(*) FILTER (WHERE year_built IS NOT NULL)::int AS has_year_built_count,
      count(*) FILTER (WHERE lot_size_sqft IS NOT NULL)::int AS has_lot_size_count,
      count(*) FILTER (WHERE coalesce(btrim(neighborhood), '') <> '')::int AS has_neighborhood_count,
      count(*) FILTER (WHERE bad_geocode_flag = true)::int AS bad_geocode_count,
      count(*) FILTER (WHERE price_changed_at IS NOT NULL)::int AS price_changed_count,
      count(*) FILTER (WHERE source_url ~* '^https://www\.zillow\.com/homedetails/[^/]+/\d+_zpid/?$')::int AS full_slug_url_count,
      count(*) FILTER (WHERE last_verified_at >= now() - interval '48 hours' AND coalesce(source_status, '') <> 'off_market')::int AS fresh_verified_48h,
      count(*) FILTER (WHERE source_status = 'off_market' OR availability_state = 'off_market')::int AS retired_off_market,
      count(*) FILTER (
        WHERE source_url ~* '^https://www\.zillow\.com/homedetails/[^/]+/\d+_zpid/?$'
          AND coalesce(source_status, '') <> 'off_market'
          AND (last_verified_at IS NULL OR last_verified_at < now() - interval '48 hours')
      )::int AS stale_slug_refreshable
    FROM base
  ),
  warm AS (
    SELECT
      m.city,
      m.state,
      count(b.id)::int AS total,
      count(b.id) FILTER (WHERE b.is_owner_landlord = true)::int AS owner_cnt,
      round(coalesce(avg(b.enrichment_score), 0)::numeric, 1) AS avg_enrich,
      count(b.id) FILTER (WHERE b.source_url ~* '^https://www\.zillow\.com/homedetails/[^/]+/\d+_zpid/?$')::int AS slug_urls,
      count(b.id) FILTER (WHERE b.last_verified_at >= now() - interval '48 hours' AND coalesce(b.source_status, '') <> 'off_market')::int AS fresh_48h
    FROM (VALUES
      ('Oklahoma City', 'OK'),
      ('Tulsa', 'OK'),
      ('Dallas', 'TX'),
      ('Charlotte', 'NC'),
      ('Columbus', 'OH'),
      ('San Antonio', 'TX')
    ) AS m(city, state)
    LEFT JOIN base b ON lower(b.city) = lower(m.city) AND upper(b.state) = m.state
    GROUP BY m.city, m.state
    ORDER BY count(b.id) DESC
  )
  SELECT jsonb_build_object(
    'summary', to_jsonb(s),
    'owner_priority_pct', CASE WHEN s.total_catalog > 0 THEN round((s.total_owner_priority_count::numeric / s.total_catalog::numeric) * 100, 1) ELSE 0 END,
    'commercial_facts_pct', CASE WHEN s.total_catalog > 0 THEN round((s.has_commercial_facts_count::numeric / s.total_catalog::numeric) * 100, 1) ELSE 0 END,
    'location_intel_pct', CASE WHEN s.total_catalog > 0 THEN round((s.has_location_intel_count::numeric / s.total_catalog::numeric) * 100, 1) ELSE 0 END,
    'warm_markets', coalesce((SELECT jsonb_agg(to_jsonb(w)) FROM warm w), '[]'::jsonb)
  ) INTO v_result
  FROM summary s;

  RETURN v_result;
END;
$$;

REVOKE ALL ON FUNCTION public.curation_owner_and_enrichment_scorecard() FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.curation_owner_and_enrichment_scorecard() TO service_role;

INSERT INTO public._migration_history (filename)
VALUES ('20270101000005_owner_tier_scoring_enrichment_schema.sql')
ON CONFLICT (filename) DO NOTHING;
