-- ============================================================================
-- Migration: 20270101000002_cron_jobs_and_zillow_ref_backfill.sql
-- 1. Backfill canonical properties.source_url / source_zpid / source_provider
--    from deeper JSON keys (original_data.source_url, listingUrl, detailUrl,
--    source_raw_payload.url / hdpUrl) and construct canonical Zillow URLs
--    for rows that already have source_zpid but no source_url.
-- 2. Schedule idempotent pg_cron jobs for check-unsigned-leases and
--    check-renewals using vault secrets (SUPABASE_URL & SUPABASE_SERVICE_ROLE_KEY).
-- ============================================================================

-- 1a. Backfill source_url from deeper JSON payload keys
WITH candidates AS (
  SELECT
    id,
    coalesce(
      CASE WHEN coalesce(original_data->>'source_url', '') ~* '^https?://' THEN btrim(original_data->>'source_url') END,
      CASE WHEN coalesce(original_data->>'listingUrl', '') ~* '^https?://' THEN btrim(original_data->>'listingUrl') END,
      CASE WHEN coalesce(original_data->>'detailUrl', '') ~* '^https?://' THEN btrim(original_data->>'detailUrl') END,
      CASE WHEN coalesce(source_raw_payload->>'url', '') ~* '^https?://' THEN btrim(source_raw_payload->>'url') END,
      CASE
        WHEN coalesce(source_raw_payload->>'hdpUrl', '') LIKE '/%' THEN 'https://www.zillow.com' || btrim(source_raw_payload->>'hdpUrl')
        WHEN coalesce(source_raw_payload->>'hdpUrl', '') ~* '^https?://' THEN btrim(source_raw_payload->>'hdpUrl')
      END
    ) AS extracted_url
  FROM public.properties
  WHERE (source_url IS NULL OR btrim(source_url) = '')
)
UPDATE public.properties p
SET
  source_url = c.extracted_url,
  source_zpid = CASE
    WHEN (p.source_zpid IS NULL OR btrim(p.source_zpid) = '')
         AND c.extracted_url ~* '/(\d+)_zpid'
    THEN (regexp_match(c.extracted_url, '/(\d+)_zpid', 'i'))[1]
    ELSE p.source_zpid
  END,
  source_provider = CASE
    WHEN (p.source_provider IS NULL OR p.source_provider IN ('', 'manual'))
         AND c.extracted_url ~* 'zillow\.com'
    THEN 'zillow'
    ELSE p.source_provider
  END
FROM candidates c
WHERE p.id = c.id
  AND c.extracted_url IS NOT NULL;

-- 1b. Construct canonical source_url for any row with source_zpid still missing source_url
UPDATE public.properties
SET
  source_url = 'https://www.zillow.com/homedetails/' || btrim(source_zpid) || '_zpid/',
  source_provider = CASE
    WHEN source_provider IS NULL OR source_provider IN ('', 'manual') THEN 'zillow'
    ELSE source_provider
  END
WHERE source_zpid IS NOT NULL
  AND btrim(source_zpid) ~ '^\d+$'
  AND (source_url IS NULL OR btrim(source_url) = '');

-- 2. Schedule idempotent pg_cron jobs for unsigned leases & renewals
DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM cron.job WHERE jobname = 'check-unsigned-leases-daily') THEN
    PERFORM cron.schedule(
      'check-unsigned-leases-daily',
      '0 14 * * *',
      $job$
        SELECT net.http_post(
          url      := (SELECT decrypted_secret FROM vault.decrypted_secrets WHERE name = 'SUPABASE_URL') || '/functions/v1/check-unsigned-leases',
          headers  := jsonb_build_object(
                        'Content-Type',  'application/json',
                        'Authorization', 'Bearer ' || (SELECT decrypted_secret FROM vault.decrypted_secrets WHERE name = 'SUPABASE_SERVICE_ROLE_KEY')
                      ),
          body     := '{}'::jsonb,
          timeout_milliseconds := 30000
        )
      $job$
    );
  END IF;

  IF NOT EXISTS (SELECT 1 FROM cron.job WHERE jobname = 'check-renewals-daily') THEN
    PERFORM cron.schedule(
      'check-renewals-daily',
      '0 15 * * *',
      $job$
        SELECT net.http_post(
          url      := (SELECT decrypted_secret FROM vault.decrypted_secrets WHERE name = 'SUPABASE_URL') || '/functions/v1/check-renewals',
          headers  := jsonb_build_object(
                        'Content-Type',  'application/json',
                        'Authorization', 'Bearer ' || (SELECT decrypted_secret FROM vault.decrypted_secrets WHERE name = 'SUPABASE_SERVICE_ROLE_KEY')
                      ),
          body     := '{}'::jsonb,
          timeout_milliseconds := 30000
        )
      $job$
    );
  END IF;
END $$;

-- 3. Record migration idempotently
INSERT INTO public._migration_history (filename)
VALUES ('20270101000002_cron_jobs_and_zillow_ref_backfill.sql')
ON CONFLICT (filename) DO NOTHING;
