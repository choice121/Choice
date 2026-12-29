-- Fix pg_cron jobs #1 (cleanup-expired-drafts) and #2 (nudge-expiring-drafts) to call net.http_post
-- instead of invalid extensions.net.http_post, and clean legacy policy/deposit violations on
-- private_placement / active properties.

DO $$
DECLARE
  v_has_vault boolean;
BEGIN
  SELECT EXISTS (
    SELECT 1 FROM vault.decrypted_secrets WHERE name = 'SUPABASE_URL'
  ) AND EXISTS (
    SELECT 1 FROM vault.decrypted_secrets WHERE name = 'SUPABASE_SERVICE_ROLE_KEY'
  ) INTO v_has_vault;

  IF v_has_vault AND EXISTS (SELECT 1 FROM cron.job WHERE jobid = 1) THEN
    PERFORM cron.alter_job(
      1,
      command := $cron1$
        SELECT net.http_post(
          url      := (SELECT decrypted_secret FROM vault.decrypted_secrets WHERE name = 'SUPABASE_URL') || '/functions/v1/cleanup-expired-drafts',
          headers  := jsonb_build_object(
                        'Content-Type',  'application/json',
                        'Authorization', 'Bearer ' || (SELECT decrypted_secret FROM vault.decrypted_secrets WHERE name = 'SUPABASE_SERVICE_ROLE_KEY')
                      ),
          body     := '{}'::jsonb,
          timeout_milliseconds := 30000
        )
      $cron1$
    );
  END IF;

  IF v_has_vault AND EXISTS (SELECT 1 FROM cron.job WHERE jobid = 2) THEN
    PERFORM cron.alter_job(
      2,
      command := $cron2$
        SELECT net.http_post(
          url      := (SELECT decrypted_secret FROM vault.decrypted_secrets WHERE name = 'SUPABASE_URL') || '/functions/v1/nudge-expiring-drafts',
          headers  := jsonb_build_object(
                        'Content-Type',  'application/json',
                        'Authorization', 'Bearer ' || (SELECT decrypted_secret FROM vault.decrypted_secrets WHERE name = 'SUPABASE_SERVICE_ROLE_KEY')
                      ),
          body     := '{}'::jsonb,
          timeout_milliseconds := 30000
        )
      $cron2$
    );
  END IF;
END $$;

UPDATE public.properties
SET
  pets_allowed = NULL,
  pet_types_allowed = NULL,
  pet_deposit = NULL,
  available_date = NULL,
  lease_terms = NULL,
  minimum_lease_months = NULL,
  smoking_allowed = NULL,
  security_deposit = COALESCE(monthly_rent, security_deposit),
  application_fee = 50
WHERE status IN ('active', 'private_placement')
  AND (
    pets_allowed IS NOT NULL
    OR pet_types_allowed IS NOT NULL
    OR pet_deposit IS NOT NULL
    OR available_date IS NOT NULL
    OR lease_terms IS NOT NULL
    OR minimum_lease_months IS NOT NULL
    OR smoking_allowed IS NOT NULL
    OR (monthly_rent IS NOT NULL AND (security_deposit IS NULL OR security_deposit <> monthly_rent))
    OR application_fee IS NULL
    OR application_fee <> 50
  );
