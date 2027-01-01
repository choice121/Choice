-- Choice GV v9: Private anonymized Google Voice Takeout analysis storage (keeps live Queue spotless!)
CREATE TABLE IF NOT EXISTS public.copilot_takeout_reports (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  label TEXT NOT NULL DEFAULT 'Google Voice Takeout',
  stats JSONB NOT NULL DEFAULT '{}'::jsonb,
  sample_pairs JSONB NOT NULL DEFAULT '[]'::jsonb,
  sample_threads JSONB NOT NULL DEFAULT '[]'::jsonb,
  ai_analysis JSONB,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

ALTER TABLE public.copilot_takeout_reports ENABLE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS "takeout_reports_service_all" ON public.copilot_takeout_reports;
CREATE POLICY "takeout_reports_service_all"
  ON public.copilot_takeout_reports
  FOR ALL
  TO service_role
  USING (true)
  WITH CHECK (true);

DROP POLICY IF EXISTS "takeout_reports_auth_read_write" ON public.copilot_takeout_reports;
CREATE POLICY "takeout_reports_auth_read_write"
  ON public.copilot_takeout_reports
  FOR ALL
  TO authenticated
  USING (true)
  WITH CHECK (true);

GRANT SELECT, INSERT, UPDATE, DELETE ON public.copilot_takeout_reports TO authenticated, service_role;
