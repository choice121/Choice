-- ============================================================================
-- Migration: 20261229000004_second_chance_notices.sql
-- Purpose:
--   1. Add structured conditional_approval_note and 24-hour refundable
--      holding_deposit_window_hours to the opt-in second_chance_eviction
--      preset in public.client_terms_profiles (never on default presets).
--   2. Strip those two keys from all other presets to guarantee zero leakage.
-- ============================================================================

UPDATE public.client_terms_profiles
SET screening_policy = screening_policy
  || jsonb_build_object(
       'background_check_note', 'Welcoming individualized review focused on current income stability and forward rental readiness — applied uniformly to all applicants.',
       'conditional_approval_note', 'Conditional approval may be required depending on individualized review (income proof, rent ledger, co-signer, or adjusted refundable deposit terms confirmed in writing before signing).',
       'holding_deposit_window_hours', 24,
       'supplemental_options', jsonb_build_array(
         'Individualized second-chance review — past rental history is evaluated alongside current income stability',
         'Current/prior landlord reference, rent ledger, or 3 months bank statements accepted',
         'Co-signers, guarantors, and split refundable deposit options available'
       )
     ),
    default_benefit_template = 'Individualized second-chance review with split refundable deposit and alternative income proof accepted.',
    updated_at = now()
WHERE slug = 'second_chance_eviction';

UPDATE public.client_terms_profiles
SET screening_policy = (screening_policy - 'conditional_approval_note') - 'holding_deposit_window_hours'
WHERE slug <> 'second_chance_eviction'
  AND (
    screening_policy ? 'conditional_approval_note'
    OR screening_policy ? 'holding_deposit_window_hours'
  );
