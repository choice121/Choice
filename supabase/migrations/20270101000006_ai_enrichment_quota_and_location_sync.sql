-- ============================================================================
-- Migration: 20270101000006_ai_enrichment_quota_and_location_sync.sql
-- Purpose:
--   1. Add pipeline.ai_key_usage_state to track Gemini enrichment quota,
--      rate-limits, billing/free-trial blocks, and 24h deduplicated alerts.
--   2. Add public.record_ai_key_usage(...) RPC (service_role only) so
--      Edge Functions atomically log usage and know exactly when to notify
--      admins at >= 80% daily quota or on 429/403 quota/billing failures.
--   3. Upgrade public.curation_owner_and_enrichment_scorecard() to include
--      location_details->'insights' coverage and ai_key_health telemetry.
-- ============================================================================

BEGIN;

CREATE SCHEMA IF NOT EXISTS pipeline;

CREATE TABLE IF NOT EXISTS pipeline.ai_key_usage_state (
  key_fingerprint TEXT PRIMARY KEY,
  key_label TEXT NOT NULL,
  is_dedicated_enrichment BOOLEAN NOT NULL DEFAULT false,
  usage_date DATE NOT NULL DEFAULT (now() AT TIME ZONE 'utc')::date,
  daily_requests INTEGER NOT NULL DEFAULT 0,
  daily_successes INTEGER NOT NULL DEFAULT 0,
  daily_failures INTEGER NOT NULL DEFAULT 0,
  daily_soft_cap INTEGER NOT NULL DEFAULT 900,
  status TEXT NOT NULL DEFAULT 'healthy'
    CHECK (status IN ('healthy', 'warning_80pct', 'rate_limited', 'exhausted', 'billing_blocked', 'invalid')),
  last_http_status INTEGER,
  last_error TEXT,
  last_model TEXT,
  last_used_at TIMESTAMPTZ,
  cooldown_until TIMESTAMPTZ,
  last_alert_sent_at TIMESTAMPTZ,
  last_alert_reason TEXT,
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

ALTER TABLE pipeline.ai_key_usage_state ENABLE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS ai_key_usage_admin_select ON pipeline.ai_key_usage_state;
CREATE POLICY ai_key_usage_admin_select
  ON pipeline.ai_key_usage_state
  FOR SELECT
  TO authenticated
  USING (
    EXISTS (
      SELECT 1 FROM public.admin_roles ar
      WHERE ar.user_id = auth.uid()
    )
  );

REVOKE ALL ON TABLE pipeline.ai_key_usage_state FROM PUBLIC, anon;
GRANT SELECT ON TABLE pipeline.ai_key_usage_state TO authenticated;
GRANT ALL ON TABLE pipeline.ai_key_usage_state TO service_role;

CREATE OR REPLACE FUNCTION public.record_ai_key_usage(
  p_key_fingerprint TEXT,
  p_key_label TEXT,
  p_is_dedicated_enrichment BOOLEAN DEFAULT false,
  p_success BOOLEAN DEFAULT true,
  p_http_status INTEGER DEFAULT 200,
  p_error TEXT DEFAULT NULL,
  p_next_status TEXT DEFAULT NULL,
  p_cooldown_seconds INTEGER DEFAULT 0,
  p_daily_soft_cap INTEGER DEFAULT 900,
  p_model TEXT DEFAULT NULL
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pipeline
AS $$
DECLARE
  v_today DATE := (now() AT TIME ZONE 'utc')::date;
  v_cap INTEGER := GREATEST(COALESCE(p_daily_soft_cap, 900), 10);
  v_existing pipeline.ai_key_usage_state%ROWTYPE;
  v_reqs INTEGER;
  v_succ INTEGER;
  v_fail INTEGER;
  v_status TEXT;
  v_cooldown TIMESTAMPTZ;
  v_should_alert BOOLEAN := false;
  v_alert_reason TEXT := NULL;
  v_prev_alert TIMESTAMPTZ := NULL;
  v_prev_reason TEXT := NULL;
BEGIN
  IF coalesce(btrim(p_key_fingerprint), '') = '' THEN
    RETURN jsonb_build_object('ok', false, 'error', 'key_fingerprint_required');
  END IF;

  SELECT *
  INTO v_existing
  FROM pipeline.ai_key_usage_state
  WHERE key_fingerprint = p_key_fingerprint
  FOR UPDATE;

  IF NOT FOUND THEN
    v_reqs := 1;
    v_succ := CASE WHEN p_success THEN 1 ELSE 0 END;
    v_fail := CASE WHEN p_success THEN 0 ELSE 1 END;
    v_prev_alert := NULL;
    v_prev_reason := NULL;
  ELSIF v_existing.usage_date <> v_today THEN
    -- New UTC day resets daily counters cleanly; keep billing_blocked/invalid until replaced unless this call succeeded
    v_reqs := 1;
    v_succ := CASE WHEN p_success THEN 1 ELSE 0 END;
    v_fail := CASE WHEN p_success THEN 0 ELSE 1 END;
    v_prev_alert := v_existing.last_alert_sent_at;
    v_prev_reason := v_existing.last_alert_reason;
  ELSE
    v_reqs := v_existing.daily_requests + 1;
    v_succ := v_existing.daily_successes + (CASE WHEN p_success THEN 1 ELSE 0 END);
    v_fail := v_existing.daily_failures + (CASE WHEN p_success THEN 0 ELSE 1 END);
    v_prev_alert := v_existing.last_alert_sent_at;
    v_prev_reason := v_existing.last_alert_reason;
  END IF;

  IF p_next_status IN ('healthy', 'warning_80pct', 'rate_limited', 'exhausted', 'billing_blocked', 'invalid') THEN
    v_status := p_next_status;
  ELSIF NOT p_success THEN
    v_status := 'rate_limited';
  ELSIF v_reqs >= ROUND(v_cap * 0.80) THEN
    v_status := 'warning_80pct';
  ELSE
    v_status := 'healthy';
  END IF;

  IF COALESCE(p_cooldown_seconds, 0) > 0 THEN
    v_cooldown := now() + make_interval(secs => p_cooldown_seconds);
  ELSIF p_success AND v_status IN ('healthy', 'warning_80pct') THEN
    v_cooldown := NULL;
  ELSE
    v_cooldown := CASE WHEN v_existing.usage_date = v_today THEN v_existing.cooldown_until ELSE NULL END;
  END IF;

  -- Alert at >=80% daily cap OR on first exhausted/billing_blocked/invalid/rate_limited error,
  -- deduplicated within a 24-hour window per key & alert tier so inbox is never flooded.
  IF v_status IN ('exhausted', 'billing_blocked', 'invalid') THEN
    v_alert_reason := v_status;
  ELSIF v_status = 'rate_limited' AND v_fail >= 2 THEN
    v_alert_reason := 'rate_limited';
  ELSIF v_status = 'warning_80pct' THEN
    v_alert_reason := 'warning_80pct';
  END IF;

  IF v_alert_reason IS NOT NULL THEN
    IF v_prev_alert IS NULL
       OR v_prev_alert < now() - interval '24 hours'
       OR (v_prev_reason IS DISTINCT FROM v_alert_reason AND v_alert_reason IN ('exhausted', 'billing_blocked', 'invalid')) THEN
      v_should_alert := true;
    END IF;
  END IF;

  INSERT INTO pipeline.ai_key_usage_state (
    key_fingerprint,
    key_label,
    is_dedicated_enrichment,
    usage_date,
    daily_requests,
    daily_successes,
    daily_failures,
    daily_soft_cap,
    status,
    last_http_status,
    last_error,
    last_model,
    last_used_at,
    cooldown_until,
    last_alert_sent_at,
    last_alert_reason,
    updated_at
  ) VALUES (
    p_key_fingerprint,
    COALESCE(NULLIF(btrim(p_key_label), ''), 'gemini_key'),
    COALESCE(p_is_dedicated_enrichment, false),
    v_today,
    v_reqs,
    v_succ,
    v_fail,
    v_cap,
    v_status,
    p_http_status,
    LEFT(p_error, 500),
    LEFT(p_model, 100),
    now(),
    v_cooldown,
    CASE WHEN v_should_alert THEN now() ELSE v_prev_alert END,
    CASE WHEN v_should_alert THEN v_alert_reason ELSE v_prev_reason END,
    now()
  )
  ON CONFLICT (key_fingerprint) DO UPDATE SET
    key_label = EXCLUDED.key_label,
    is_dedicated_enrichment = EXCLUDED.is_dedicated_enrichment,
    usage_date = EXCLUDED.usage_date,
    daily_requests = EXCLUDED.daily_requests,
    daily_successes = EXCLUDED.daily_successes,
    daily_failures = EXCLUDED.daily_failures,
    daily_soft_cap = EXCLUDED.daily_soft_cap,
    status = EXCLUDED.status,
    last_http_status = EXCLUDED.last_http_status,
    last_error = EXCLUDED.last_error,
    last_model = EXCLUDED.last_model,
    last_used_at = EXCLUDED.last_used_at,
    cooldown_until = EXCLUDED.cooldown_until,
    last_alert_sent_at = EXCLUDED.last_alert_sent_at,
    last_alert_reason = EXCLUDED.last_alert_reason,
    updated_at = now();

  RETURN jsonb_build_object(
    'ok', true,
    'key_fingerprint', p_key_fingerprint,
    'key_label', COALESCE(NULLIF(btrim(p_key_label), ''), 'gemini_key'),
    'is_dedicated_enrichment', COALESCE(p_is_dedicated_enrichment, false),
    'usage_date', v_today,
    'daily_requests', v_reqs,
    'daily_successes', v_succ,
    'daily_failures', v_fail,
    'daily_soft_cap', v_cap,
    'usage_pct', LEAST(100, ROUND((v_reqs::numeric / v_cap::numeric) * 100, 1)),
    'status', v_status,
    'should_alert', v_should_alert,
    'alert_reason', v_alert_reason
  );
END;
$$;

REVOKE ALL ON FUNCTION public.record_ai_key_usage(TEXT, TEXT, BOOLEAN, BOOLEAN, INTEGER, TEXT, TEXT, INTEGER, INTEGER, TEXT) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.record_ai_key_usage(TEXT, TEXT, BOOLEAN, BOOLEAN, INTEGER, TEXT, TEXT, INTEGER, INTEGER, TEXT) TO service_role;

CREATE OR REPLACE FUNCTION public.curation_owner_and_enrichment_scorecard()
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pipeline
AS $$
DECLARE
  v_result jsonb;
  v_ai_health jsonb;
BEGIN
  SELECT coalesce(jsonb_agg(jsonb_build_object(
    'key_label', s.key_label,
    'is_dedicated_enrichment', s.is_dedicated_enrichment,
    'usage_date', s.usage_date,
    'daily_requests', CASE WHEN s.usage_date = (now() AT TIME ZONE 'utc')::date THEN s.daily_requests ELSE 0 END,
    'daily_successes', CASE WHEN s.usage_date = (now() AT TIME ZONE 'utc')::date THEN s.daily_successes ELSE 0 END,
    'daily_failures', CASE WHEN s.usage_date = (now() AT TIME ZONE 'utc')::date THEN s.daily_failures ELSE 0 END,
    'daily_soft_cap', s.daily_soft_cap,
    'status', CASE
      WHEN s.usage_date <> (now() AT TIME ZONE 'utc')::date AND s.status IN ('exhausted', 'rate_limited', 'warning_80pct') THEN 'healthy'
      ELSE s.status
    END,
    'last_http_status', s.last_http_status,
    'last_error', s.last_error,
    'last_model', s.last_model,
    'last_used_at', s.last_used_at,
    'cooldown_until', s.cooldown_until,
    'last_alert_sent_at', s.last_alert_sent_at
  ) ORDER BY s.is_dedicated_enrichment DESC, s.updated_at DESC), '[]'::jsonb)
  INTO v_ai_health
  FROM pipeline.ai_key_usage_state s;

  WITH base AS (
    SELECT p.*,
      EXISTS (SELECT 1 FROM public.property_location_intelligence pli WHERE pli.property_id = p.id) AS has_loc,
      (p.location_details IS NOT NULL AND jsonb_typeof(p.location_details) = 'object' AND p.location_details ? 'insights') AS has_loc_insights
    FROM public.properties p
    WHERE p.status <> 'archived'
  ),
  summary AS (
    SELECT
      count(*)::int AS total_catalog,
      count(*) FILTER (WHERE status = 'active')::int AS active_public,
      count(*) FILTER (WHERE status = 'private_placement')::int AS private_placement,
      count(*) FILTER (WHERE poster_category = 'explicit_owner_landlord')::int AS explicit_owner_count,
      count(*) FILTER (WHERE poster_category = 'likely_private_landlord')::int AS likely_private_count,
      count(*) FILTER (WHERE poster_category = 'unverified' OR poster_category IS NULL)::int AS unverified_poster_count,
      count(*) FILTER (WHERE poster_category = 'management_company')::int AS management_company_count,
      count(*) FILTER (WHERE poster_category = 'agent_or_broker')::int AS agent_broker_count,
      count(*) FILTER (WHERE is_owner_landlord = true)::int AS total_owner_priority_count,
      round(avg(coalesce(enrichment_score, 0))::numeric, 1) AS avg_enrichment_score,
      count(*) FILTER (WHERE coalesce(enrichment_score, 0) >= 75)::int AS high_enrichment_count,
      count(*) FILTER (WHERE source_commercial_facts IS NOT NULL AND jsonb_typeof(source_commercial_facts) = 'object' AND source_commercial_facts <> '{}'::jsonb)::int AS has_commercial_facts_count,
      count(*) FILTER (WHERE has_loc OR has_loc_insights)::int AS has_location_intel_count,
      count(*) FILTER (WHERE has_loc_insights)::int AS with_location_insights_count,
      count(*) FILTER (WHERE year_built IS NOT NULL)::int AS has_year_built_count,
      count(*) FILTER (WHERE lot_size_sqft IS NOT NULL)::int AS has_lot_size_count,
      count(*) FILTER (WHERE coalesce(btrim(neighborhood), '') <> '')::int AS has_neighborhood_count,
      count(*) FILTER (WHERE bad_geocode_flag = true)::int AS bad_geocode_count,
      count(*) FILTER (WHERE price_changed_at IS NOT NULL)::int AS price_changed_count,
      count(*) FILTER (WHERE source_url ~* '^https://www\.zillow\.com/homedetails/[^/]+/\d+_zpid/?$')::int AS full_slug_url_count,
      count(*) FILTER (WHERE last_verified_at >= now() - interval '48 hours' AND coalesce(source_status, '') <> 'off_market')::int AS fresh_verified_48h,
      count(*) FILTER (WHERE source_status = 'off_market' OR availability_state = 'off_market')::int AS retired_off_market,
      count(*) FILTER (
        WHERE source_url ~* '^https://www\.zillow\.com/homedetails/[^/]+/\d+_zpid/?$'
          AND coalesce(source_status, '') <> 'off_market'
          AND (last_verified_at IS NULL OR last_verified_at < now() - interval '48 hours')
      )::int AS stale_slug_refreshable
    FROM base
  ),
  warm AS (
    SELECT
      m.city,
      m.state,
      count(b.id)::int AS total,
      count(b.id) FILTER (WHERE b.is_owner_landlord = true)::int AS owner_cnt,
      round(coalesce(avg(b.enrichment_score), 0)::numeric, 1) AS avg_enrich,
      count(b.id) FILTER (WHERE b.source_url ~* '^https://www\.zillow\.com/homedetails/[^/]+/\d+_zpid/?$')::int AS slug_urls,
      count(b.id) FILTER (WHERE b.last_verified_at >= now() - interval '48 hours' AND coalesce(b.source_status, '') <> 'off_market')::int AS fresh_48h
    FROM (VALUES
      ('Oklahoma City', 'OK'),
      ('Tulsa', 'OK'),
      ('Dallas', 'TX'),
      ('Charlotte', 'NC'),
      ('Columbus', 'OH'),
      ('San Antonio', 'TX')
    ) AS m(city, state)
    LEFT JOIN base b ON lower(b.city) = lower(m.city) AND upper(b.state) = m.state
    GROUP BY m.city, m.state
    ORDER BY count(b.id) DESC
  )
  SELECT jsonb_build_object(
    'summary', to_jsonb(s),
    'owner_priority_pct', CASE WHEN s.total_catalog > 0 THEN round((s.total_owner_priority_count::numeric / s.total_catalog::numeric) * 100, 1) ELSE 0 END,
    'commercial_facts_pct', CASE WHEN s.total_catalog > 0 THEN round((s.has_commercial_facts_count::numeric / s.total_catalog::numeric) * 100, 1) ELSE 0 END,
    'location_intel_pct', CASE WHEN s.total_catalog > 0 THEN round((s.has_location_intel_count::numeric / s.total_catalog::numeric) * 100, 1) ELSE 0 END,
    'location_insights_pct', CASE WHEN s.total_catalog > 0 THEN round((s.with_location_insights_count::numeric / s.total_catalog::numeric) * 100, 1) ELSE 0 END,
    'ai_key_health', v_ai_health,
    'warm_markets', coalesce((SELECT jsonb_agg(to_jsonb(w)) FROM warm w), '[]'::jsonb)
  ) INTO v_result
  FROM summary s;

  RETURN v_result;
END;
$$;

REVOKE ALL ON FUNCTION public.curation_owner_and_enrichment_scorecard() FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.curation_owner_and_enrichment_scorecard() TO service_role;

INSERT INTO public._migration_history (filename)
VALUES ('20270101000006_ai_enrichment_quota_and_location_sync.sql')
ON CONFLICT (filename) DO NOTHING;

COMMIT;
