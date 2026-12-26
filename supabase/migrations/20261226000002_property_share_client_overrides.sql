-- Choice Properties — Migration: Per-Client Share Overrides (Part B)
-- Adds `client_overrides` JSONB column on `public.property_share_properties`
-- so a single canonical `public.properties` row can be shared with multiple
-- clients with independent rent, deposit, fee, requirement, utility matrix,
-- move-in special, and note overrides without duplicating property rows.
--
-- Idempotent & non-destructive: does NOT delete or modify existing rows.

ALTER TABLE public.property_share_properties
  ADD COLUMN IF NOT EXISTS client_overrides jsonb NOT NULL DEFAULT '{}'::jsonb;

DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1
    FROM pg_constraint
    WHERE conname = 'chk_property_share_properties_client_overrides_obj'
      AND conrelid = 'public.property_share_properties'::regclass
  ) THEN
    ALTER TABLE public.property_share_properties
      ADD CONSTRAINT chk_property_share_properties_client_overrides_obj
      CHECK (jsonb_typeof(client_overrides) = 'object');
  END IF;
END $$;

COMMENT ON COLUMN public.property_share_properties.client_overrides IS
  'Optional per-client JSONB overrides merged onto the canonical property by property-share and stamped onto applications submitted with that share token. Allowed keys: monthly_rent, security_deposit, admin_fee, cleaning_fee, cleaning_fee_refundable, key_deposit, last_months_rent, parking_fee, minimum_income_multiplier, minimum_credit_score, required_documents, default_rent_due_day, default_proration_method, default_late_fee_flat, default_late_fee_daily, utility_matrix, move_in_special, client_note, published_description. application_fee is always $50.';
