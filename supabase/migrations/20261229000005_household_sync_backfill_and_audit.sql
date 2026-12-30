-- ============================================================================
-- Migration: 20261229000005_household_sync_backfill_and_audit.sql
-- Purpose:
--   Safe, idempotent backfill of member_uid on existing application_applicants
--   rows and fee_payer_role on centralized applications rows.
--   Zero destructive changes; leaves legacy historical application statuses
--   (including CP-20260721-L69WC3484, approved before consent trigger existed)
--   untouched pending explicit owner review.
-- ============================================================================

-- 1. Backfill deterministic member_uid where missing
UPDATE public.application_applicants
SET member_uid = CASE
      WHEN is_primary IS TRUE OR applicant_index = 0 THEN 'primary'
      ELSE 'member-' || GREATEST(1, COALESCE(applicant_index, 1))::text
    END
WHERE member_uid IS NULL;

-- 2. Backfill fee_payer_role = 'primary' for existing centralized applications
UPDATE public.applications
SET fee_payer_role = 'primary'
WHERE fee_payer_role IS NULL
  AND COALESCE(household_payment_mode, 'centralized') = 'centralized';

-- 3. Backfill primary applicant preferred payment methods from parent application row
UPDATE public.application_applicants aa
SET selected_payment_method    = COALESCE(aa.selected_payment_method, a.primary_payment_method),
    alternative_payment_method = COALESCE(aa.alternative_payment_method, a.alternative_payment_method),
    third_choice_payment_method = COALESCE(aa.third_choice_payment_method, a.third_choice_payment_method)
FROM public.applications a
WHERE aa.application_id = a.id
  AND aa.is_primary IS TRUE
  AND (
    (aa.selected_payment_method IS NULL AND a.primary_payment_method IS NOT NULL)
    OR (aa.alternative_payment_method IS NULL AND a.alternative_payment_method IS NOT NULL)
    OR (aa.third_choice_payment_method IS NULL AND a.third_choice_payment_method IS NOT NULL)
  );
