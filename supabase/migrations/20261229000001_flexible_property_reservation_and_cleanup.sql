-- Choice Properties — Flexible Per-Property Admin Reservation Validity & Anomaly View Cleanup
-- Date: 2026-12-29
--
-- 1. Adds admin-only per-property default reservation validity columns:
--      - default_holding_period_hours
--      - default_viewing_period_hours
--    These columns are strictly for internal admin reservation defaults and are
--    never queried or exposed on public listing/property pages.
-- 2. Updates v_lease_financial_anomalies so intentional $0 security deposits
--    are not flagged as financial anomalies.

BEGIN;

ALTER TABLE public.properties
  ADD COLUMN IF NOT EXISTS default_holding_period_hours integer,
  ADD COLUMN IF NOT EXISTS default_viewing_period_hours integer;

DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint
    WHERE conname = 'properties_default_holding_period_hours_pos'
  ) THEN
    ALTER TABLE public.properties
      ADD CONSTRAINT properties_default_holding_period_hours_pos
      CHECK (default_holding_period_hours IS NULL OR default_holding_period_hours > 0);
  END IF;

  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint
    WHERE conname = 'properties_default_viewing_period_hours_pos'
  ) THEN
    ALTER TABLE public.properties
      ADD CONSTRAINT properties_default_viewing_period_hours_pos
      CHECK (default_viewing_period_hours IS NULL OR default_viewing_period_hours > 0);
  END IF;
END $$;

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
    WHEN l.security_deposit IS NOT NULL AND l.security_deposit > 0 AND l.monthly_rent > 0 AND l.security_deposit <> l.monthly_rent
      THEN 'security_deposit_differs_from_1x_rent'
    ELSE 'ok'
  END AS anomaly_flag
FROM public.leases l
WHERE (l.admin_fee IS NOT NULL AND l.monthly_rent > 0 AND l.admin_fee > l.monthly_rent)
   OR l.move_in_costs IS NULL
   OR (l.first_month_rent IS NULL AND l.prorated_first_month IS NULL)
   OR (l.security_deposit IS NOT NULL AND l.security_deposit > 0 AND l.monthly_rent > 0 AND l.security_deposit <> l.monthly_rent);

COMMIT;
