-- ============================================================================
-- Migration: Expand chk_pipeline_properties_rental_eligibility for dual-listed
-- verify-at-publish workflow ('dual_listed_verify_rent', 'verified_for_rent').
-- Strictly additive/constraint-relaxing — touches zero existing property rows.
-- ============================================================================

ALTER TABLE pipeline.pipeline_properties
  DROP CONSTRAINT IF EXISTS chk_pipeline_properties_rental_eligibility;

ALTER TABLE pipeline.pipeline_properties
  ADD CONSTRAINT chk_pipeline_properties_rental_eligibility
  CHECK (
    rental_eligibility_status IS NULL
    OR rental_eligibility_status IN (
      'rental_only',
      'dual_listed_rental_active',
      'dual_listed_verify_rent',
      'verified_for_rent',
      'sale_only',
      'off_market',
      'unconfirmed'
    )
  );
