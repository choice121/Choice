-- Choice Properties: Browser Companion Queue & Learned GraphQL Hashes
-- 20261227000004_browser_companion_queue.sql
-- Additive, RLS-enabled schema supporting:
--   1. Admin-to-Browser Companion Queue (missing detail hydration, dual-listed
--      rental verification, freshness/price-drop checks, favorites sync).
--   2. Passive auto-learned portal GraphQL query hashes (persisted query IDs).

CREATE SCHEMA IF NOT EXISTS pipeline;

-- 1. Companion task queue consumed by the logged-in Chrome/Orion extension
--    or optional local persistent-profile Playwright worker.
CREATE TABLE IF NOT EXISTS pipeline.browser_companion_jobs (
  id                uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  job_type          text NOT NULL
                    CHECK (job_type IN (
                      'hydrate_missing_detail',
                      'verify_dual_listed',
                      'recheck_freshness',
                      'sync_favorites'
                    )),
  source            text NOT NULL DEFAULT 'zillow',
  source_listing_id text,
  target_url        text NOT NULL,
  pipeline_id       text,
  property_id       text,
  batch_id          text,
  folder_id         text,
  priority          smallint NOT NULL DEFAULT 50,
  status            text NOT NULL DEFAULT 'queued'
                    CHECK (status IN ('queued', 'claimed', 'completed', 'failed', 'skipped')),
  attempts          smallint NOT NULL DEFAULT 0,
  max_attempts      smallint NOT NULL DEFAULT 3,
  claimed_by        text,
  claimed_at        timestamptz,
  completed_at      timestamptz,
  error_message     text,
  result_summary    jsonb,
  created_by        text,
  created_at        timestamptz NOT NULL DEFAULT now(),
  updated_at        timestamptz NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS idx_browser_companion_jobs_queue
  ON pipeline.browser_companion_jobs (status, priority ASC, created_at ASC);

CREATE INDEX IF NOT EXISTS idx_browser_companion_jobs_pipeline
  ON pipeline.browser_companion_jobs (pipeline_id)
  WHERE pipeline_id IS NOT NULL;

CREATE UNIQUE INDEX IF NOT EXISTS uq_browser_companion_active_job
  ON pipeline.browser_companion_jobs (job_type, target_url)
  WHERE status IN ('queued', 'claimed');

ALTER TABLE pipeline.browser_companion_jobs ENABLE ROW LEVEL SECURITY;

-- Service-role full access; no anon/public access.
REVOKE ALL ON pipeline.browser_companion_jobs FROM anon, authenticated;
GRANT ALL ON pipeline.browser_companion_jobs TO service_role;

-- 2. Auto-learned persisted GraphQL query hashes captured passively by the
--    authenticated browser network tap (never stores cookies or auth headers).
CREATE TABLE IF NOT EXISTS pipeline.portal_query_hashes (
  id             uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  portal         text NOT NULL,
  operation_name text NOT NULL,
  query_hash     text NOT NULL,
  endpoint_url   text,
  seen_count     integer NOT NULL DEFAULT 1,
  last_seen_at   timestamptz NOT NULL DEFAULT now(),
  created_at     timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT uq_portal_query_op UNIQUE (portal, operation_name)
);

ALTER TABLE pipeline.portal_query_hashes ENABLE ROW LEVEL SECURITY;

REVOKE ALL ON pipeline.portal_query_hashes FROM anon, authenticated;
GRANT ALL ON pipeline.portal_query_hashes TO service_role;
