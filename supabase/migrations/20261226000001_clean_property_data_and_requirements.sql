-- Choice Properties — Non-Destructive Property Data Cleanup & Requirements/Fee Defaults
-- Date: 2026-12-26
--
-- IMPORTANT POLICY NOTES:
--   1. ZERO duplicate deletion: operators intentionally reuse/clone properties
--      across multiple clients (including adjusting prices/requirements on
--      existing private_placement listings). Do NOT delete or merge duplicate
--      address rows.
--   2. Preserves `original_description` verbatim for provenance/auditing.
--   3. Safe to re-run (idempotent ALTER/UPDATE guards).

BEGIN;

-- 1. Per-property fee, proration, and document-requirement columns
ALTER TABLE public.properties
  ADD COLUMN IF NOT EXISTS cleaning_fee numeric(10,2),
  ADD COLUMN IF NOT EXISTS cleaning_fee_refundable boolean,
  ADD COLUMN IF NOT EXISTS key_deposit numeric(10,2),
  ADD COLUMN IF NOT EXISTS default_rent_due_day integer DEFAULT 1,
  ADD COLUMN IF NOT EXISTS default_proration_method text DEFAULT 'daily',
  ADD COLUMN IF NOT EXISTS default_late_fee_flat numeric(10,2),
  ADD COLUMN IF NOT EXISTS default_late_fee_daily numeric(10,2),
  ADD COLUMN IF NOT EXISTS required_documents text[];

DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint
    WHERE conname = 'properties_default_rent_due_day_range'
  ) THEN
    ALTER TABLE public.properties
      ADD CONSTRAINT properties_default_rent_due_day_range
      CHECK (default_rent_due_day IS NULL OR (default_rent_due_day BETWEEN 1 AND 28));
  END IF;

  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint
    WHERE conname = 'properties_default_proration_method_check'
  ) THEN
    ALTER TABLE public.properties
      ADD CONSTRAINT properties_default_proration_method_check
      CHECK (default_proration_method IS NULL OR default_proration_method IN ('daily', '30day', 'none'));
  END IF;
END $$;

-- 2. Normalize dirty property_type values (never deletes rows)
UPDATE public.properties
SET property_type = 'CONDO'
WHERE upper(trim(property_type)) IN ('CONDOS', 'CONDOMINIUM', 'CONDOMINIUMS');

UPDATE public.properties
SET property_type = 'SINGLE_FAMILY'
WHERE lower(trim(property_type)) IN ('house', 'single family', 'single-family', 'detached');

UPDATE public.properties
SET property_type = 'DUPLEX'
WHERE id = 'prop_489728dc397a'
  AND upper(coalesce(property_type, '')) = 'SINGLE_FAMILY'
  AND lower(coalesce(title, '') || ' ' || coalesce(description, '')) LIKE '%duplex%';

-- 3. Clean raw scraped heating_type prefix strings (e.g. "Heating Features: gas, ...")
UPDATE public.properties
SET heating_type = initcap(trim(split_part(split_part(heating_type, 'Heating Features:', 2), ',', 1)))
WHERE heating_type ILIKE 'Heating Features:%';

UPDATE public.properties
SET cooling_type = initcap(trim(split_part(split_part(cooling_type, 'Cooling Features:', 2), ',', 1)))
WHERE cooling_type ILIKE 'Cooling Features:%';

-- 4. Platform invariant defaults (never alters custom non-null values)
UPDATE public.properties
SET application_fee = 50
WHERE application_fee IS NULL OR application_fee = 0;

-- 5. Sanitize description leaks WITHOUT touching original_description
--    a) Replace free / $0 application fee statements with standard $50 note
UPDATE public.properties
SET description = regexp_replace(
  description,
  '(?i)(\$0(\.00)?\s+application\s+fee|free\s+application\s+fee|application\s+fee\s+(is\s+)?waived|no\s+application\s+fee)',
  '$50 application fee',
  'g'
)
WHERE description ~* '(\$0(\.00)?\s+application\s+fee|free\s+application\s+fee|application\s+fee\s+(is\s+)?waived|no\s+application\s+fee)';

--    b) Strip RentSpree / common third-party portal links from live descriptions
UPDATE public.properties
SET description = regexp_replace(
  description,
  '(?i)https?://(www\.)?(rentspree|zillow|apartments|turbotenant|realtor|trulia|hotpads|avail)\.[a-z0-9./?=&_%-]+',
  '',
  'g'
)
WHERE description ~* 'https?://(www\.)?(rentspree|zillow|apartments|turbotenant|realtor|trulia|hotpads|avail)\.';

--    c) Strip expired October 2026 promo sentence mentions from descriptions
UPDATE public.properties
SET description = regexp_replace(
  description,
  '(?i)[^.!?\n]*must\s+apply\s+by\s+10/30/2026[^.!?\n]*[.!?]?',
  '',
  'g'
)
WHERE description ~* 'must\s+apply\s+by\s+10/30/2026';

-- 6. Collapse duplicate whitespace introduced by sanitization (preserve paragraphs)
UPDATE public.properties
SET description = trim(regexp_replace(description, '[ \t]{2,}', ' ', 'g'))
WHERE description ~ '[ \t]{2,}';

-- 7. Seed default utility_details.utility_matrix entries ONLY where utilities_included has
--    items and no utility_matrix has been saved yet (matches apify-normalizer.ts &
--    pipeline-record.ts canonical key; never overwrites admin-curated matrices)
UPDATE public.properties
SET utility_details = coalesce(utility_details, '{}'::jsonb) || jsonb_build_object(
  'utility_matrix',
  (
    SELECT jsonb_object_agg(
      k,
      jsonb_build_object('responsibility', 'landlord', 'notes', 'Included in rent.')
    )
    FROM (
      SELECT DISTINCT
        CASE
          WHEN lower(u) LIKE '%electric%' THEN 'electric'
          WHEN lower(u) LIKE '%gas%' THEN 'gas'
          WHEN lower(u) LIKE '%water%' THEN 'water'
          WHEN lower(u) LIKE '%sewer%' THEN 'sewer'
          WHEN lower(u) LIKE '%trash%' OR lower(u) LIKE '%garbage%' THEN 'trash'
          WHEN lower(u) LIKE '%recycl%' THEN 'recycling'
          WHEN lower(u) LIKE '%internet%' OR lower(u) LIKE '%wifi%' OR lower(u) LIKE '%wi-fi%' THEN 'internet'
          WHEN lower(u) LIKE '%cable%' OR lower(u) LIKE '%tv%' THEN 'cable'
          WHEN lower(u) LIKE '%hoa%' THEN 'hoa'
          WHEN lower(u) LIKE '%lawn%' OR lower(u) LIKE '%yard%' THEN 'lawn_care'
          WHEN lower(u) LIKE '%snow%' THEN 'snow_removal'
          WHEN lower(u) LIKE '%pest%' THEN 'pest_control'
          WHEN lower(u) LIKE '%pool%' THEN 'pool_maintenance'
          ELSE NULL
        END AS k
      FROM unnest(coalesce(public.properties.utilities_included, ARRAY[]::text[])) AS u
    ) mapped
    WHERE k IS NOT NULL
  )
)
WHERE coalesce(array_length(utilities_included, 1), 0) > 0
  AND (
    utility_details IS NULL
    OR (
      (NOT (utility_details ? 'utility_matrix') OR utility_details->'utility_matrix' = '{}'::jsonb)
      AND (NOT (utility_details ? 'matrix') OR utility_details->'matrix' = '{}'::jsonb)
    )
  );

-- 8. Flag diagnostic view (read-only) for leases where admin_fee exceeds monthly_rent
--    (e.g., catching accidental entries like $3,000 admin fee on $750/mo rent).
CREATE OR REPLACE VIEW public.v_lease_financial_anomalies AS
SELECT
  l.id,
  l.app_id,
  l.lease_status,
  l.monthly_rent,
  l.security_deposit,
  l.admin_fee,
  l.move_in_costs,
  l.first_month_rent,
  CASE
    WHEN l.admin_fee IS NOT NULL AND l.monthly_rent > 0 AND l.admin_fee > l.monthly_rent
      THEN 'admin_fee_exceeds_monthly_rent'
    WHEN l.move_in_costs IS NULL
      THEN 'missing_move_in_costs'
    WHEN l.first_month_rent IS NULL AND l.prorated_first_month IS NULL
      THEN 'missing_first_month_rent'
    WHEN l.security_deposit IS NOT NULL AND l.monthly_rent > 0 AND l.security_deposit <> l.monthly_rent
      THEN 'security_deposit_differs_from_1x_rent'
    ELSE 'ok'
  END AS anomaly_flag
FROM public.leases l
WHERE (l.admin_fee IS NOT NULL AND l.monthly_rent > 0 AND l.admin_fee > l.monthly_rent)
   OR l.move_in_costs IS NULL
   OR (l.first_month_rent IS NULL AND l.prorated_first_month IS NULL)
   OR (l.security_deposit IS NOT NULL AND l.monthly_rent > 0 AND l.security_deposit <> l.monthly_rent);

COMMIT;
