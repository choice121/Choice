-- ============================================================================
-- Migration: 20261229000002_remove_vouchers_and_flexible_presets.sql
-- Purpose:
--   1. Remove rigid `standard_qualified` preset from `public.client_terms_profiles`
--      so all placement presets use flexible qualifications.
--   2. Strip `housing_vouchers_accepted` from `client_terms_profiles.screening_policy`.
--   3. Switch remaining presets' income_policy to flexible (except second_chance_eviction
--      which keeps reduced_2x) and remove minimum_income_multiplier cutoffs.
-- ============================================================================

BEGIN;

DELETE FROM public.client_terms_profiles
WHERE slug = 'standard_qualified';

UPDATE public.client_terms_profiles
SET screening_policy = screening_policy - 'housing_vouchers_accepted'
WHERE screening_policy ? 'housing_vouchers_accepted';

UPDATE public.client_terms_profiles
SET screening_policy = screening_policy
  || jsonb_build_object(
    'income_policy', 'flexible',
    'minimum_income_multiplier', NULL
  )
WHERE slug IN ('flexible_credit', 'low_move_in', 'all_inclusive_simple');

UPDATE public.client_terms_profiles
SET screening_policy = screening_policy
  || jsonb_build_object('tier', 'flexible_credit'),
    updated_at = now()
WHERE slug = 'all_inclusive_simple'
  AND screening_policy->>'tier' = 'standard_qualified';

COMMIT;
