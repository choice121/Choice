-- Migration 18: Disable background auto-scrape cron & default watermark guard OFF
-- Keeps all existing tables, data, Choice GV UI, and compliance rules intact.
BEGIN;

ALTER TABLE public.copilot_reminder_state
  ALTER COLUMN auto_scrape_enabled SET DEFAULT false,
  ALTER COLUMN watermark_guard_enabled SET DEFAULT false;

UPDATE public.copilot_reminder_state
SET
  auto_scrape_enabled = false,
  watermark_guard_enabled = false;

DO $$
DECLARE
  v_existing BIGINT;
BEGIN
  IF EXISTS (
    SELECT 1 FROM pg_extension WHERE extname = 'pg_cron'
  ) THEN
    SELECT jobid INTO v_existing FROM cron.job WHERE jobname = 'auto-curation-worker';
    IF v_existing IS NOT NULL THEN
      PERFORM cron.unschedule(v_existing);
    END IF;
  END IF;
END $$;

INSERT INTO public._migration_history (filename)
VALUES ('20270101000018_disable_auto_scrape_and_watermark_guard.sql')
ON CONFLICT (filename) DO NOTHING;

COMMIT;
