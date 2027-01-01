-- ============================================================================
-- Migration: 20270101000003_auto_canonical_zillow_ref_trigger.sql
-- 1. Trigger function to automatically populate canonical source_url,
--    source_zpid, and source_provider on public.properties whenever new rows
--    are inserted or updated via Zillow scraping pipelines.
-- 2. Backfill any existing rows (e.g. batch 8641) that have detailUrl or
--    source_raw_payload.propertyUrl populated.
-- ============================================================================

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

  IF (NEW.source_url IS NULL OR btrim(NEW.source_url) = '')
     AND NEW.source_zpid IS NOT NULL
     AND btrim(NEW.source_zpid) ~ '^\d+$' THEN
    NEW.source_url := 'https://www.zillow.com/homedetails/' || btrim(NEW.source_zpid) || '_zpid/';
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

DROP TRIGGER IF EXISTS trg_sync_canonical_zillow_ref ON public.properties;
CREATE TRIGGER trg_sync_canonical_zillow_ref
  BEFORE INSERT OR UPDATE OF original_data, source_raw_payload, source_url, source_zpid, source_provider
  ON public.properties
  FOR EACH ROW
  EXECUTE FUNCTION public.sync_canonical_zillow_ref();

-- Backfill any rows with propertyUrl / detailUrl still missing canonical columns
UPDATE public.properties
SET
  source_url = coalesce(
    CASE WHEN coalesce(source_raw_payload->>'propertyUrl', '') ~* '^https?://' THEN btrim(source_raw_payload->>'propertyUrl') END,
    CASE WHEN coalesce(original_data->>'detailUrl', '') ~* '^https?://' THEN btrim(original_data->>'detailUrl') END,
    source_url
  )
WHERE (source_url IS NULL OR btrim(source_url) = '')
  AND (
    coalesce(source_raw_payload->>'propertyUrl', '') ~* '^https?://'
    OR coalesce(original_data->>'detailUrl', '') ~* '^https?://'
  );

INSERT INTO public._migration_history (filename)
VALUES ('20270101000003_auto_canonical_zillow_ref_trigger.sql')
ON CONFLICT (filename) DO NOTHING;
