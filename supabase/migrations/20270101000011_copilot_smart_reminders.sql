-- Migration: 20270101000011_copilot_smart_reminders.sql
-- Purpose: Smart, calm, deduplicated Action Reminder settings & state for Choice GV
--   - Replaces noisy per-message buzzes with grouped reminders (drafts ready, unreplied nudges, curated batches)
--   - Schedules a free 15-minute server-side check via pg_cron + pg_net using Vault (zero load on phone)

CREATE TABLE IF NOT EXISTS public.copilot_reminder_state (
  id TEXT PRIMARY KEY DEFAULT 'default',
  enabled BOOLEAN NOT NULL DEFAULT true,
  nudge_after_minutes INT NOT NULL DEFAULT 30 CHECK (nudge_after_minutes BETWEEN 5 AND 1440),
  cooldown_minutes INT NOT NULL DEFAULT 15 CHECK (cooldown_minutes BETWEEN 5 AND 240),
  quiet_hours_enabled BOOLEAN NOT NULL DEFAULT true,
  quiet_start_hour INT NOT NULL DEFAULT 22 CHECK (quiet_start_hour BETWEEN 0 AND 23),
  quiet_end_hour INT NOT NULL DEFAULT 8 CHECK (quiet_end_hour BETWEEN 0 AND 23),
  timezone TEXT NOT NULL DEFAULT 'America/Chicago',
  notify_drafts BOOLEAN NOT NULL DEFAULT true,
  notify_unreplied BOOLEAN NOT NULL DEFAULT true,
  notify_batches BOOLEAN NOT NULL DEFAULT true,
  last_sent_at TIMESTAMPTZ,
  last_signature TEXT,
  last_summary TEXT,
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

INSERT INTO public.copilot_reminder_state (id)
VALUES ('default')
ON CONFLICT (id) DO NOTHING;

ALTER TABLE public.copilot_reminder_state ENABLE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS copilot_reminder_admin_all ON public.copilot_reminder_state;
CREATE POLICY copilot_reminder_admin_all
  ON public.copilot_reminder_state
  FOR ALL
  USING (
    auth.role() = 'service_role'
    OR EXISTS (SELECT 1 FROM public.admin_roles ar WHERE ar.user_id = auth.uid())
  )
  WITH CHECK (
    auth.role() = 'service_role'
    OR EXISTS (SELECT 1 FROM public.admin_roles ar WHERE ar.user_id = auth.uid())
  );

GRANT SELECT, INSERT, UPDATE ON public.copilot_reminder_state TO authenticated, service_role;

-- Schedule automatic 15-minute server-side reminder check (idempotent)
DO $$
DECLARE
  v_existing BIGINT;
BEGIN
  SELECT jobid INTO v_existing FROM cron.job WHERE jobname = 'copilot-smart-reminders';
  IF v_existing IS NOT NULL THEN
    PERFORM cron.unschedule(v_existing);
  END IF;

  PERFORM cron.schedule(
    'copilot-smart-reminders',
    '*/15 * * * *',
    $cmd$
      SELECT net.http_post(
        url := 'https://choice-properties-site.pages.dev/api/assistant/reminders/check',
        headers := jsonb_build_object(
          'Content-Type', 'application/json',
          'Authorization', 'Bearer ' || (SELECT decrypted_secret FROM vault.decrypted_secrets WHERE name = 'SUPABASE_SERVICE_ROLE_KEY')
        ),
        body := '{"reason":"cron"}'::jsonb,
        timeout_milliseconds := 10000
      );
    $cmd$
  );
END $$;
