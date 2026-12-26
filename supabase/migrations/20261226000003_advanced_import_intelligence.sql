-- Choice Properties — Migration: Advanced Property Import Intelligence Layers
-- Date: 2026-12-26
--
-- Adds non-destructive intelligence columns on `pipeline.pipeline_properties`:
--   1. Narrative fee/utility/requirement extraction metadata (stored inside `field_provenance.narrative_facts`)
--   2. Cross-source fusion candidates view (`public.v_pipeline_cross_source_candidates`)
--   3. Public context (`public_context`: pre-1978 EPA lead flag, FEMA flood zone)
--   4. Photo annotations (`photo_annotations`: room tags, dupes, quality/watermark hints — strictly preserves order)
--   5. Completeness score, missing critical fields & anomaly flags (`completeness_score`, `missing_critical_fields`, `anomaly_flags`)
--   6. Re-scrape drift tracking (`source_snapshot_hash`, `change_diff`)
--   7. Portal schema-health / field fill-rate view (`public.v_portal_extraction_health`)
--
-- Zero duplicate deletion. Strictly idempotent & non-destructive.

ALTER TABLE pipeline.pipeline_properties
  ADD COLUMN IF NOT EXISTS completeness_score integer,
  ADD COLUMN IF NOT EXISTS missing_critical_fields text[] NOT NULL DEFAULT ARRAY[]::text[],
  ADD COLUMN IF NOT EXISTS anomaly_flags jsonb NOT NULL DEFAULT '[]'::jsonb,
  ADD COLUMN IF NOT EXISTS public_context jsonb NOT NULL DEFAULT '{}'::jsonb,
  ADD COLUMN IF NOT EXISTS photo_annotations jsonb NOT NULL DEFAULT '[]'::jsonb,
  ADD COLUMN IF NOT EXISTS source_snapshot_hash text,
  ADD COLUMN IF NOT EXISTS change_diff jsonb NOT NULL DEFAULT '{}'::jsonb,
  ADD COLUMN IF NOT EXISTS cleaning_fee numeric(10,2),
  ADD COLUMN IF NOT EXISTS cleaning_fee_refundable boolean,
  ADD COLUMN IF NOT EXISTS key_deposit numeric(10,2),
  ADD COLUMN IF NOT EXISTS minimum_income_multiplier numeric(5,2),
  ADD COLUMN IF NOT EXISTS minimum_credit_score integer,
  ADD COLUMN IF NOT EXISTS required_documents text[];

DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint
    WHERE conname = 'chk_pipeline_completeness_score_range'
      AND conrelid = 'pipeline.pipeline_properties'::regclass
  ) THEN
    ALTER TABLE pipeline.pipeline_properties
      ADD CONSTRAINT chk_pipeline_completeness_score_range
      CHECK (completeness_score IS NULL OR (completeness_score BETWEEN 0 AND 100));
  END IF;
END $$;

CREATE INDEX IF NOT EXISTS idx_pipeline_props_completeness
  ON pipeline.pipeline_properties (completeness_score);

CREATE INDEX IF NOT EXISTS idx_pipeline_props_snapshot_hash
  ON pipeline.pipeline_properties (source, source_listing_id, source_snapshot_hash);

-- Cross-source fusion candidates: surfaces listings that exist across 2+ portals
-- at the same normalized physical address so gaps can be merged without deleting rows.
CREATE OR REPLACE VIEW public.v_pipeline_cross_source_candidates AS
WITH keyed AS (
  SELECT
    id,
    source,
    source_listing_id,
    title,
    address,
    city,
    state,
    zip,
    monthly_rent,
    bedrooms,
    bathrooms,
    square_footage,
    completeness_score,
    imported_at,
    lower(trim(regexp_replace(coalesce(address, ''), '[^a-zA-Z0-9]+', ' ', 'g'))) || '|' ||
      lower(trim(coalesce(city, ''))) || '|' ||
      upper(trim(coalesce(state, ''))) AS match_key
  FROM pipeline.pipeline_properties
  WHERE coalesce(trim(address), '') <> ''
    AND coalesce(trim(city), '') <> ''
)
SELECT
  match_key,
  count(*) AS listing_count,
  count(DISTINCT source) AS distinct_sources,
  array_agg(DISTINCT source ORDER BY source) AS sources,
  jsonb_agg(
    jsonb_build_object(
      'id', id,
      'source', source,
      'source_listing_id', source_listing_id,
      'monthly_rent', monthly_rent,
      'bedrooms', bedrooms,
      'bathrooms', bathrooms,
      'square_footage', square_footage,
      'completeness_score', completeness_score,
      'imported_at', imported_at
    )
    ORDER BY completeness_score DESC NULLS LAST, imported_at DESC
  ) AS candidates
FROM keyed
GROUP BY match_key
HAVING count(*) > 1;

-- Portal extraction schema-health monitor: tracks rolling field fill-rates per portal
-- so silent upstream JSON/DOM changes alarm immediately.
CREATE OR REPLACE VIEW public.v_portal_extraction_health AS
SELECT
  coalesce(source, 'unknown') AS source,
  count(*) AS total_listings,
  round(avg(coalesce(completeness_score, data_quality_score, 0))::numeric, 1) AS avg_completeness_score,
  round(100.0 * count(*) FILTER (WHERE monthly_rent IS NOT NULL AND monthly_rent > 0) / greatest(count(*), 1), 1) AS rent_fill_pct,
  round(100.0 * count(*) FILTER (WHERE bathrooms IS NOT NULL) / greatest(count(*), 1), 1) AS bath_fill_pct,
  round(100.0 * count(*) FILTER (WHERE square_footage IS NOT NULL AND square_footage > 0) / greatest(count(*), 1), 1) AS sqft_fill_pct,
  round(100.0 * count(*) FILTER (WHERE year_built IS NOT NULL) / greatest(count(*), 1), 1) AS year_built_fill_pct,
  round(100.0 * count(*) FILTER (WHERE nullif(trim(coalesce(heating_type, '')), '') IS NOT NULL) / greatest(count(*), 1), 1) AS heating_fill_pct,
  round(100.0 * count(*) FILTER (WHERE nullif(trim(coalesce(cooling_type, '')), '') IS NOT NULL) / greatest(count(*), 1), 1) AS cooling_fill_pct,
  round(100.0 * count(*) FILTER (WHERE nullif(trim(coalesce(laundry_type, '')), '') IS NOT NULL) / greatest(count(*), 1), 1) AS laundry_fill_pct,
  round(100.0 * count(*) FILTER (WHERE nullif(trim(coalesce(parking, '')), '') IS NOT NULL) / greatest(count(*), 1), 1) AS parking_fill_pct,
  round(100.0 * count(*) FILTER (WHERE utility_details ? 'utility_matrix' AND jsonb_typeof(utility_details->'utility_matrix') = 'object') / greatest(count(*), 1), 1) AS utility_matrix_fill_pct,
  round(100.0 * count(*) FILTER (WHERE admin_fee IS NOT NULL OR cleaning_fee IS NOT NULL OR parking_fee IS NOT NULL OR key_deposit IS NOT NULL) / greatest(count(*), 1), 1) AS fee_details_fill_pct,
  round(100.0 * count(*) FILTER (WHERE jsonb_array_length(coalesce(anomaly_flags, '[]'::jsonb)) > 0) / greatest(count(*), 1), 1) AS anomaly_rate_pct,
  max(imported_at) AS last_imported_at
FROM pipeline.pipeline_properties
GROUP BY coalesce(source, 'unknown')
ORDER BY total_listings DESC;
