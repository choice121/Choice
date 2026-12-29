-- ============================================================================
-- Migration: 20261229000003_policy_registry_non_waivable_fee_and_eviction_opt_in.sql
-- Purpose:
--   1. Enforce non-waivable $50 application fee per applicant across all
--      properties and pipeline records (normalize 'waived' -> 'structured_only').
--   2. Strip default eviction_policy / broken_lease_policy keys from
--      non-eviction client_terms_profiles presets (opt-in only for
--      slug = 'second_chance_eviction').
--   3. Normalize existing client_terms_profiles application_fee_display values.
-- ============================================================================

-- 1. Strip eviction/broken-lease defaults from non-eviction presets
UPDATE public.client_terms_profiles
SET screening_policy = (screening_policy - 'eviction_policy') - 'broken_lease_policy'
WHERE slug <> 'second_chance_eviction'
  AND (
    screening_policy ? 'eviction_policy'
    OR screening_policy ? 'broken_lease_policy'
  );

-- 2. Never allow 'waived' application fee display in presets
UPDATE public.client_terms_profiles
SET application_fee_display = 'structured_only'
WHERE application_fee_display = 'waived'
   OR application_fee_display IS NULL;

-- 3. Enforce $50 non-waivable application fee on public.properties
UPDATE public.properties
SET application_fee = 50
WHERE application_fee IS NULL
   OR application_fee <> 50;

UPDATE public.properties
SET application_fee_display = 'structured_only'
WHERE application_fee_display = 'waived';

-- 4. Enforce $50 non-waivable application fee on pipeline.pipeline_properties
UPDATE pipeline.pipeline_properties
SET application_fee = 50
WHERE application_fee IS NULL
   OR application_fee <> 50;

UPDATE pipeline.pipeline_properties
SET application_fee_display = 'structured_only'
WHERE application_fee_display = 'waived';
