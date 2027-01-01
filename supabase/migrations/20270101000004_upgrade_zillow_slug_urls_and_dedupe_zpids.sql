-- ============================================================================
-- Migration: 20270101000004_upgrade_zillow_slug_urls_and_dedupe_zpids.sql
-- 1. Helper public.build_zillow_slug_url() to construct full address-slug
--    Zillow detail URLs (required by maxcopell/zillow-detail-scraper).
-- 2. Upgrade all 1,213 legacy bare /homedetails/<zpid>_zpid/ URLs to full
--    address-slug URLs and update trg_sync_canonical_zillow_ref().
-- 3. Safely deduplicate all 69 duplicate source_zpid groups:
--    - Keep the strongest row per source_zpid (always keeping any row with
--      applications, then share links, location intelligence, poster profile,
--      photos, newest verification/timestamp).
--    - Repoint any property_share_properties entries from archived duplicates
--      to the kept canonical row (without overwriting existing overrides).
--    - Archive (never delete) extra duplicate rows with a metadata note.
-- 4. Add unique partial index on non-archived source_zpid to prevent future
--    duplicate Zillow listings.
-- ============================================================================

-- 1. Helper to build slugified Zillow URL when address/city/state/zip exist
CREATE OR REPLACE FUNCTION public.build_zillow_slug_url(
  p_address text,
  p_city text,
  p_state text,
  p_zip text,
  p_zpid text
)
RETURNS text
LANGUAGE plpgsql
IMMUTABLE
AS $$
DECLARE
  v_zpid text := btrim(coalesce(p_zpid, ''));
  v_raw text;
  v_slug text;
BEGIN
  IF v_zpid !~ '^\d+$' THEN
    RETURN NULL;
  END IF;
  IF coalesce(btrim(p_address), '') <> ''
     AND coalesce(btrim(p_city), '') <> ''
     AND coalesce(btrim(p_state), '') <> ''
     AND coalesce(btrim(p_zip), '') <> '' THEN
    v_raw := btrim(p_address) || ' ' || btrim(p_city) || ' ' || btrim(p_state) || ' ' || btrim(p_zip);
    v_slug := regexp_replace(v_raw, '[#,.]', '', 'g');
    v_slug := regexp_replace(v_slug, '[^a-zA-Z0-9]+', '-', 'g');
    v_slug := btrim(v_slug, '-');
    IF v_slug <> '' THEN
      RETURN 'https://www.zillow.com/homedetails/' || v_slug || '/' || v_zpid || '_zpid/';
    END IF;
  END IF;
  RETURN 'https://www.zillow.com/homedetails/' || v_zpid || '_zpid/';
END;
$$;

-- 2. Upgrade trigger to prefer slug URLs whenever source_url is missing OR bare
CREATE OR REPLACE FUNCTION public.sync_canonical_zillow_ref()
RETURNS trigger
LANGUAGE plpgsql
AS $$
DECLARE
  v_url text;
  v_zpid text;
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

  RETURN NEW;
END;
$$;

-- Upgrade all existing bare Zillow URLs to full address-slug URLs
UPDATE public.properties
SET source_url = public.build_zillow_slug_url(address, city, state, zip, source_zpid)
WHERE status <> 'archived'
  AND source_zpid IS NOT NULL
  AND btrim(source_zpid) ~ '^\d+$'
  AND source_url ~* '^https://www\.zillow\.com/homedetails/\d+_zpid/?$';

-- 3. Safely deduplicate duplicate non-archived source_zpid rows
CREATE TEMP TABLE _zpid_dedup_map ON COMMIT DROP AS
WITH dup_zpids AS (
  SELECT source_zpid
  FROM public.properties
  WHERE source_zpid IS NOT NULL AND btrim(source_zpid) <> ''
    AND status <> 'archived'
  GROUP BY source_zpid
  HAVING count(*) > 1
),
ranked AS (
  SELECT
    p.id,
    p.source_zpid,
    row_number() OVER (
      PARTITION BY p.source_zpid
      ORDER BY
        EXISTS (SELECT 1 FROM public.applications a WHERE a.property_id = p.id) DESC,
        EXISTS (SELECT 1 FROM public.property_tours t WHERE t.property_id = p.id) DESC,
        EXISTS (SELECT 1 FROM public.property_reservations r WHERE r.property_id = p.id) DESC,
        EXISTS (SELECT 1 FROM public.property_share_properties psp WHERE psp.property_id = p.id) DESC,
        EXISTS (SELECT 1 FROM public.property_location_intelligence pli WHERE pli.property_id = p.id) DESC,
        (coalesce(p.source_raw_payload->'_poster_profile'->>'poster_category', '') <> '') DESC,
        (SELECT count(*) FROM public.property_photos pp WHERE pp.property_id = p.id) DESC,
        (p.status = 'active') DESC,
        p.last_verified_at DESC NULLS LAST,
        p.updated_at DESC NULLS LAST,
        p.created_at DESC NULLS LAST,
        p.id ASC
    ) AS rn
  FROM public.properties p
  JOIN dup_zpids d ON d.source_zpid = p.source_zpid
  WHERE p.status <> 'archived'
),
keepers AS (
  SELECT source_zpid, id AS keep_id
  FROM ranked
  WHERE rn = 1
)
SELECT r.source_zpid, r.id AS dup_id, k.keep_id
FROM ranked r
JOIN keepers k ON k.source_zpid = r.source_zpid
WHERE r.rn > 1;

-- Safety guard: never archive a row referenced by an application
DO $$
BEGIN
  IF EXISTS (
    SELECT 1 FROM _zpid_dedup_map m
    JOIN public.applications a ON a.property_id = m.dup_id
  ) THEN
    RAISE EXCEPTION 'Aborting deduplication: a duplicate row has an application attached';
  END IF;
END $$;

-- Repoint share-list items to canonical kept property_id (avoid PK conflicts)
INSERT INTO public.property_share_properties (share_id, property_id, display_order, client_overrides)
SELECT psp.share_id, m.keep_id, psp.display_order, psp.client_overrides
FROM public.property_share_properties psp
JOIN _zpid_dedup_map m ON m.dup_id = psp.property_id
ON CONFLICT (share_id, property_id) DO NOTHING;

DELETE FROM public.property_share_properties psp
USING _zpid_dedup_map m
WHERE psp.property_id = m.dup_id;

-- Archive (never delete) extra duplicate rows with clear metadata trace
UPDATE public.properties p
SET
  status = 'archived',
  original_data = coalesce(p.original_data, '{}'::jsonb) || jsonb_build_object(
    'dedup_archived_at', now()::text,
    'dedup_canonical_id', m.keep_id,
    'dedup_reason', 'duplicate_source_zpid'
  ),
  updated_at = now()
FROM _zpid_dedup_map m
WHERE p.id = m.dup_id;

-- 4. Prevent future non-archived duplicate source_zpid rows
DROP INDEX IF EXISTS public.idx_properties_source_zpid;
CREATE UNIQUE INDEX IF NOT EXISTS idx_properties_unique_active_source_zpid
  ON public.properties (source_zpid)
  WHERE source_zpid IS NOT NULL AND btrim(source_zpid) <> '' AND status <> 'archived';

-- Record migration
INSERT INTO public._migration_history (filename)
VALUES ('20270101000004_upgrade_zillow_slug_urls_and_dedupe_zpids.sql')
ON CONFLICT (filename) DO NOTHING;
