-- Migration 17: Automated 3-Layer Watermark Guard, Bad-Slide Tracking & Self-Learning Brand Blocklist
BEGIN;

CREATE SCHEMA IF NOT EXISTS pipeline;

CREATE TABLE IF NOT EXISTS pipeline.watermark_brand_blocklist (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  brand_name_norm TEXT NOT NULL UNIQUE,
  display_name TEXT NOT NULL,
  detection_count INTEGER NOT NULL DEFAULT 1,
  blocked BOOLEAN NOT NULL DEFAULT true,
  source TEXT NOT NULL DEFAULT 'seed',
  notes TEXT,
  last_seen_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS idx_watermark_brand_blocklist_blocked
  ON pipeline.watermark_brand_blocklist (blocked, brand_name_norm);

ALTER TABLE pipeline.watermark_brand_blocklist ENABLE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS watermark_brand_blocklist_admin_all ON pipeline.watermark_brand_blocklist;
CREATE POLICY watermark_brand_blocklist_admin_all
  ON pipeline.watermark_brand_blocklist
  FOR ALL
  TO authenticated, service_role
  USING (auth.role() = 'service_role' OR public.is_admin())
  WITH CHECK (auth.role() = 'service_role' OR public.is_admin());

INSERT INTO pipeline.watermark_brand_blocklist (brand_name_norm, display_name, detection_count, blocked, source, notes)
VALUES
  ('progress residential', 'Progress Residential', 10, true, 'seed', 'Consistent full-gallery corner watermark'),
  ('invitation homes', 'Invitation Homes', 10, true, 'seed', 'Consistent corner watermark / corporate rental branding'),
  ('firstkey homes', 'FirstKey Homes', 10, true, 'seed', 'Consistent logo watermark on listing photos'),
  ('first key homes', 'FirstKey Homes', 10, true, 'seed', 'Alternate spacing for FirstKey Homes'),
  ('main street renewal', 'Main Street Renewal', 10, true, 'seed', 'Consistent corporate overlay on listing photos'),
  ('american homes 4 rent', 'American Homes 4 Rent', 10, true, 'seed', 'Consistent AMH watermark overlay'),
  ('tricon residential', 'Tricon Residential', 10, true, 'seed', 'Corporate branded listing imagery'),
  ('hudson homes', 'Hudson Homes', 10, true, 'seed', 'Corporate watermarked rental photography'),
  ('homeriver group', 'HomeRiver Group', 10, true, 'seed', 'Consistent brokerage/PM watermark overlay'),
  ('mynd management', 'Mynd Management', 10, true, 'seed', 'Corporate branded property management photos'),
  ('darwin homes', 'Darwin Homes', 10, true, 'seed', 'Corporate branded watermark overlay'),
  ('streetlane homes', 'Streetlane Homes', 10, true, 'seed', 'Corporate branded listing imagery'),
  ('haven realty', 'Haven Realty Capital', 10, true, 'seed', 'Corporate branded listing imagery'),
  ('vinebrook homes', 'VineBrook Homes', 10, true, 'seed', 'Corporate watermarked rental imagery'),
  ('sylvan homes', 'Sylvan Homes', 10, true, 'seed', 'Corporate watermarked rental imagery'),
  ('goal properties', 'Goal Properties', 10, true, 'seed', 'Corporate watermarked rental imagery')
ON CONFLICT (brand_name_norm) DO NOTHING;

ALTER TABLE pipeline.pipeline_properties
  ADD COLUMN IF NOT EXISTS watermark_status TEXT NOT NULL DEFAULT 'unchecked',
  ADD COLUMN IF NOT EXISTS watermark_brand TEXT,
  ADD COLUMN IF NOT EXISTS watermark_checked_at TIMESTAMPTZ,
  ADD COLUMN IF NOT EXISTS watermark_removed_urls JSONB NOT NULL DEFAULT '[]'::jsonb;

CREATE INDEX IF NOT EXISTS idx_pipeline_properties_watermark_status
  ON pipeline.pipeline_properties (batch_id, watermark_status);

ALTER TABLE public.properties
  ADD COLUMN IF NOT EXISTS watermark_status TEXT NOT NULL DEFAULT 'unchecked',
  ADD COLUMN IF NOT EXISTS watermark_brand TEXT,
  ADD COLUMN IF NOT EXISTS watermark_checked_at TIMESTAMPTZ,
  ADD COLUMN IF NOT EXISTS watermark_removed_urls JSONB NOT NULL DEFAULT '[]'::jsonb;

CREATE INDEX IF NOT EXISTS idx_public_properties_watermark_status
  ON public.properties (watermark_status)
  WHERE status IN ('active', 'private_placement');

ALTER TABLE public.copilot_reminder_state
  ADD COLUMN IF NOT EXISTS watermark_guard_enabled BOOLEAN NOT NULL DEFAULT true,
  ADD COLUMN IF NOT EXISTS watermark_strict_mode TEXT NOT NULL DEFAULT 'strip_or_reject';

INSERT INTO public._migration_history (filename)
VALUES ('20270101000017_watermark_guard_and_blocklist.sql')
ON CONFLICT (filename) DO NOTHING;

COMMIT;
