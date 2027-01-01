-- ============================================================================
-- Migration: 20270101000016_gemini_key_pool_and_auto_scrape.sql
-- Purpose:
--   1. Create pipeline.gemini_api_keys (AES-256-GCM encrypted multi-key vault)
--      plus auto-recover & atomic usage/cooldown RPCs matching Apify key pool.
--   2. Extend public.copilot_reminder_state with global auto-scrape settings
--      (auto_scrape_enabled kill switch, target_count, cooldown_hours, daily cap).
--   3. Extend public.client_curation_queue for async background continuation
--      (market_bucket, continue_payload, attempt_count, next_attempt_at, last_error).
--   4. Schedule conditional pg_cron auto-curation-worker (runs every 2 min ONLY
--      when enabled AND due queue rows exist — zero idle HTTP chatter).
-- ============================================================================

BEGIN;

CREATE SCHEMA IF NOT EXISTS pipeline;

-- 1. Encrypted Multi-Key Gemini Vault
CREATE TABLE IF NOT EXISTS pipeline.gemini_api_keys (
  id              UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  label           TEXT NOT NULL,
  key_fingerprint TEXT NOT NULL UNIQUE,
  encrypted_token TEXT,
  token_suffix    TEXT NOT NULL,
  source          TEXT NOT NULL DEFAULT 'admin_pool',
  priority        INTEGER NOT NULL DEFAULT 100,
  enabled         BOOLEAN NOT NULL DEFAULT true,
  status          TEXT NOT NULL DEFAULT 'active',
  usage_date      DATE NOT NULL DEFAULT (now() AT TIME ZONE 'utc')::date,
  daily_requests  INTEGER NOT NULL DEFAULT 0,
  daily_successes INTEGER NOT NULL DEFAULT 0,
  daily_failures  INTEGER NOT NULL DEFAULT 0,
  daily_soft_cap  INTEGER NOT NULL DEFAULT 900,
  cooldown_until  TIMESTAMPTZ,
  last_http_status INTEGER,
  last_error      TEXT,
  last_model      TEXT,
  last_used_at    TIMESTAMPTZ,
  last_checked_at TIMESTAMPTZ,
  created_at      TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at      TIMESTAMPTZ NOT NULL DEFAULT now()
);

ALTER TABLE pipeline.gemini_api_keys
  DROP CONSTRAINT IF EXISTS chk_gemini_api_keys_source;
ALTER TABLE pipeline.gemini_api_keys
  ADD CONSTRAINT chk_gemini_api_keys_source
  CHECK (source IN ('admin_pool', 'edge_secret'));

ALTER TABLE pipeline.gemini_api_keys
  DROP CONSTRAINT IF EXISTS chk_gemini_api_keys_status;
ALTER TABLE pipeline.gemini_api_keys
  ADD CONSTRAINT chk_gemini_api_keys_status
  CHECK (status IN ('active', 'warning_80pct', 'rate_limited', 'exhausted', 'billing_blocked', 'invalid', 'disabled'));

CREATE INDEX IF NOT EXISTS idx_gemini_api_keys_selection
  ON pipeline.gemini_api_keys (enabled, status, daily_requests, priority, created_at);

ALTER TABLE pipeline.gemini_api_keys ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON TABLE pipeline.gemini_api_keys FROM PUBLIC, anon, authenticated;
GRANT ALL ON TABLE pipeline.gemini_api_keys TO service_role;

CREATE OR REPLACE FUNCTION public.pipeline_gemini_auto_recover_keys()
RETURNS INTEGER
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pipeline
AS $$
DECLARE
  v_today DATE := (now() AT TIME ZONE 'utc')::date;
  v_recovered INTEGER := 0;
BEGIN
  UPDATE pipeline.gemini_api_keys
  SET
    usage_date = CASE WHEN usage_date < v_today THEN v_today ELSE usage_date END,
    daily_requests = CASE WHEN usage_date < v_today THEN 0 ELSE daily_requests END,
    daily_successes = CASE WHEN usage_date < v_today THEN 0 ELSE daily_successes END,
    daily_failures = CASE WHEN usage_date < v_today THEN 0 ELSE daily_failures END,
    status = CASE
      WHEN enabled = false THEN 'disabled'
      WHEN status IN ('rate_limited', 'exhausted', 'warning_80pct') AND (usage_date < v_today OR (cooldown_until IS NOT NULL AND cooldown_until <= now())) THEN 'active'
      ELSE status
    END,
    cooldown_until = CASE
      WHEN status IN ('rate_limited', 'exhausted') AND (usage_date < v_today OR (cooldown_until IS NOT NULL AND cooldown_until <= now())) THEN NULL
      ELSE cooldown_until
    END,
    last_error = CASE
      WHEN status IN ('rate_limited', 'exhausted') AND (usage_date < v_today OR (cooldown_until IS NOT NULL AND cooldown_until <= now())) THEN NULL
      ELSE last_error
    END,
    updated_at = now()
  WHERE enabled = true
    AND (
      usage_date < v_today
      OR (status = 'rate_limited' AND cooldown_until IS NOT NULL AND cooldown_until <= now())
      OR (status = 'exhausted' AND cooldown_until IS NOT NULL AND cooldown_until <= now())
    );

  GET DIAGNOSTICS v_recovered = ROW_COUNT;
  RETURN v_recovered;
END;
$$;

REVOKE ALL ON FUNCTION public.pipeline_gemini_auto_recover_keys() FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.pipeline_gemini_auto_recover_keys() TO service_role;

CREATE OR REPLACE FUNCTION public.pipeline_gemini_key_mark_state(
  p_key_fingerprint TEXT,
  p_success BOOLEAN DEFAULT true,
  p_http_status INTEGER DEFAULT 200,
  p_error TEXT DEFAULT NULL,
  p_next_status TEXT DEFAULT NULL,
  p_cooldown_seconds INTEGER DEFAULT 0,
  p_model TEXT DEFAULT NULL
)
RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pipeline
AS $$
DECLARE
  v_today DATE := (now() AT TIME ZONE 'utc')::date;
  v_row pipeline.gemini_api_keys%ROWTYPE;
  v_reqs INTEGER;
  v_succ INTEGER;
  v_fail INTEGER;
  v_cap INTEGER;
  v_status TEXT;
  v_cooldown TIMESTAMPTZ;
BEGIN
  IF coalesce(btrim(p_key_fingerprint), '') = '' THEN
    RETURN jsonb_build_object('ok', false, 'error', 'key_fingerprint_required');
  END IF;

  SELECT * INTO v_row
  FROM pipeline.gemini_api_keys
  WHERE key_fingerprint = p_key_fingerprint;

  IF NOT FOUND THEN
    RETURN jsonb_build_object('ok', false, 'error', 'key_not_found');
  END IF;

  v_cap := GREATEST(coalesce(v_row.daily_soft_cap, 900), 10);
  IF v_row.usage_date = v_today THEN
    v_reqs := coalesce(v_row.daily_requests, 0) + 1;
    v_succ := coalesce(v_row.daily_successes, 0) + CASE WHEN p_success THEN 1 ELSE 0 END;
    v_fail := coalesce(v_row.daily_failures, 0) + CASE WHEN p_success THEN 0 ELSE 1 END;
  ELSE
    v_reqs := 1;
    v_succ := CASE WHEN p_success THEN 1 ELSE 0 END;
    v_fail := CASE WHEN p_success THEN 0 ELSE 1 END;
  END IF;

  IF coalesce(v_row.enabled, true) = false THEN
    v_status := 'disabled';
  ELSIF coalesce(btrim(p_next_status), '') IN ('active', 'warning_80pct', 'rate_limited', 'exhausted', 'billing_blocked', 'invalid', 'disabled') THEN
    v_status := btrim(p_next_status);
  ELSIF p_success THEN
    v_status := CASE WHEN v_reqs >= ceil(v_cap * 0.8) THEN 'warning_80pct' ELSE 'active' END;
  ELSE
    v_status := 'rate_limited';
  END IF;

  v_cooldown := CASE
    WHEN coalesce(p_cooldown_seconds, 0) > 0 THEN now() + make_interval(secs => p_cooldown_seconds)
    WHEN p_success THEN NULL
    ELSE v_row.cooldown_until
  END;

  UPDATE pipeline.gemini_api_keys
  SET
    usage_date = v_today,
    daily_requests = v_reqs,
    daily_successes = v_succ,
    daily_failures = v_fail,
    status = v_status,
    cooldown_until = v_cooldown,
    last_http_status = p_http_status,
    last_error = CASE WHEN p_success THEN NULL ELSE left(coalesce(p_error, ''), 400) END,
    last_model = coalesce(nullif(btrim(p_model), ''), last_model),
    last_used_at = now(),
    updated_at = now()
  WHERE key_fingerprint = p_key_fingerprint;

  RETURN jsonb_build_object(
    'ok', true,
    'status', v_status,
    'daily_requests', v_reqs,
    'daily_soft_cap', v_cap
  );
END;
$$;

REVOKE ALL ON FUNCTION public.pipeline_gemini_key_mark_state(TEXT, BOOLEAN, INTEGER, TEXT, TEXT, INTEGER, TEXT) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.pipeline_gemini_key_mark_state(TEXT, BOOLEAN, INTEGER, TEXT, TEXT, INTEGER, TEXT) TO service_role;

-- 2. Global Auto-Scrape Controls on copilot_reminder_state
ALTER TABLE public.copilot_reminder_state
  ADD COLUMN IF NOT EXISTS auto_scrape_enabled BOOLEAN NOT NULL DEFAULT true,
  ADD COLUMN IF NOT EXISTS auto_scrape_target_count INTEGER NOT NULL DEFAULT 10,
  ADD COLUMN IF NOT EXISTS auto_scrape_cooldown_hours INTEGER NOT NULL DEFAULT 24,
  ADD COLUMN IF NOT EXISTS auto_scrape_daily_usd_cap NUMERIC(8, 2) NOT NULL DEFAULT 5.00;

-- 3. Async Background Queue Tracking on client_curation_queue
ALTER TABLE public.client_curation_queue
  ADD COLUMN IF NOT EXISTS market_bucket TEXT,
  ADD COLUMN IF NOT EXISTS continue_payload JSONB,
  ADD COLUMN IF NOT EXISTS attempt_count INTEGER NOT NULL DEFAULT 0,
  ADD COLUMN IF NOT EXISTS next_attempt_at TIMESTAMPTZ,
  ADD COLUMN IF NOT EXISTS last_error TEXT;

CREATE INDEX IF NOT EXISTS idx_client_curation_queue_auto_worker
  ON public.client_curation_queue (status, next_attempt_at, created_at)
  WHERE status IN ('pending_strategy', 'scraping');

CREATE INDEX IF NOT EXISTS idx_client_curation_queue_market_bucket
  ON public.client_curation_queue (market_bucket, created_at DESC)
  WHERE market_bucket IS NOT NULL;

-- 4. Conditional 2-minute pg_cron Auto-Scrape Worker (only fires HTTP when work is due)
CREATE OR REPLACE FUNCTION public.trigger_auto_curation_worker_if_due()
RETURNS BOOLEAN
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, vault, net
AS $$
DECLARE
  v_enabled BOOLEAN := false;
  v_has_due BOOLEAN := false;
  v_url TEXT;
  v_key TEXT;
BEGIN
  SELECT coalesce(auto_scrape_enabled, true)
  INTO v_enabled
  FROM public.copilot_reminder_state
  WHERE id = 'default';

  IF coalesce(v_enabled, true) = false THEN
    RETURN false;
  END IF;

  SELECT EXISTS (
    SELECT 1
    FROM public.client_curation_queue q
    WHERE q.status IN ('pending_strategy', 'scraping')
      AND (q.next_attempt_at IS NULL OR q.next_attempt_at <= now())
      AND coalesce(q.attempt_count, 0) < 12
    LIMIT 1
  ) INTO v_has_due;

  IF NOT v_has_due THEN
    RETURN false;
  END IF;

  SELECT decrypted_secret INTO v_url FROM vault.decrypted_secrets WHERE name = 'SUPABASE_URL' LIMIT 1;
  SELECT decrypted_secret INTO v_key FROM vault.decrypted_secrets WHERE name = 'SUPABASE_SERVICE_ROLE_KEY' LIMIT 1;

  IF coalesce(v_url, '') = '' OR coalesce(v_key, '') = '' THEN
    RETURN false;
  END IF;

  PERFORM net.http_post(
    url := v_url || '/functions/v1/client-curation',
    headers := jsonb_build_object(
      'Content-Type', 'application/json',
      'Authorization', 'Bearer ' || v_key
    ),
    body := '{"action":"process_auto_queue","max_jobs":3}'::jsonb,
    timeout_milliseconds := 10000
  );

  RETURN true;
END;
$$;

REVOKE ALL ON FUNCTION public.trigger_auto_curation_worker_if_due() FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.trigger_auto_curation_worker_if_due() TO service_role;

DO $$
DECLARE
  v_existing BIGINT;
BEGIN
  SELECT jobid INTO v_existing FROM cron.job WHERE jobname = 'auto-curation-worker';
  IF v_existing IS NOT NULL THEN
    PERFORM cron.unschedule(v_existing);
  END IF;
  PERFORM cron.schedule(
    'auto-curation-worker',
    '*/2 * * * *',
    $cmd$SELECT public.trigger_auto_curation_worker_if_due();$cmd$
  );
END $$;

INSERT INTO public._migration_history (filename)
VALUES ('20270101000016_gemini_key_pool_and_auto_scrape.sql')
ON CONFLICT (filename) DO NOTHING;

COMMIT;
