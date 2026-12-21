-- Choice Properties — Real-Time Stage-by-Stage Application Tracking & Funnel Analytics
-- Migration: 20261221000002_application_tracking_and_funnel.sql
--
-- Privacy & Security:
--   • Strictly NEVER stores SSN, Government ID numbers, DOB, bank/card details, passwords, or raw uploaded files.
--   • Direct anon reads/writes are completely revoked; client telemetry enters exclusively via
--     the rate-limited, PII-stripping Edge Function `track-application-event`.
--   • Admin read/update/delete access is restricted strictly to `public.is_admin()`.
--   • Added to `supabase_realtime` so /admin/funnel.html updates instantaneously as applicants progress.

-- ── 1. Live Application Sessions ─────────────────────────────────────────────
CREATE TABLE IF NOT EXISTS public.application_sessions (
  session_id               TEXT PRIMARY KEY
    CHECK (session_id ~ '^[A-Za-z0-9_-]{12,128}$'),
  draft_token              TEXT,
  property_id              TEXT,
  property_address         TEXT,
  property_city            TEXT,
  property_state           TEXT,
  is_private_placement     BOOLEAN NOT NULL DEFAULT false,
  share_source             TEXT NOT NULL DEFAULT 'direct'
    CHECK (share_source IN ('public', 'private_share', 'direct', 'resume')),
  locale                   TEXT NOT NULL DEFAULT 'en'
    CHECK (locale IN ('en', 'es')),
  device_type              TEXT NOT NULL DEFAULT 'desktop'
    CHECK (device_type IN ('mobile', 'tablet', 'desktop')),
  browser                  TEXT,
  os                       TEXT,
  viewport                 TEXT,
  referrer_domain          TEXT,
  utm_source               TEXT,
  utm_medium               TEXT,
  utm_campaign             TEXT,

  -- Lifecycle & stage tracking (0 = guide, 1..6 = form steps, 7 = submitted)
  status                   TEXT NOT NULL DEFAULT 'viewing_guide'
    CHECK (status IN ('viewing_guide', 'in_progress', 'submitting', 'submitted', 'abandoned', 'errored')),
  current_step             SMALLINT NOT NULL DEFAULT 0 CHECK (current_step >= 0 AND current_step <= 7),
  furthest_step            SMALLINT NOT NULL DEFAULT 0 CHECK (furthest_step >= 0 AND furthest_step <= 7),
  percent_complete         SMALLINT NOT NULL DEFAULT 0 CHECK (percent_complete >= 0 AND percent_complete <= 100),
  visited_steps            INTEGER[] NOT NULL DEFAULT ARRAY[]::INTEGER[],
  completed_steps          INTEGER[] NOT NULL DEFAULT ARRAY[]::INTEGER[],
  step_timings             JSONB NOT NULL DEFAULT '{}'::jsonb,
  fields_touched           JSONB NOT NULL DEFAULT '[]'::jsonb,
  fields_filled_count      INTEGER NOT NULL DEFAULT 0,
  required_remaining_count INTEGER NOT NULL DEFAULT 0,

  -- Engagement & friction counters
  validation_error_count   INTEGER NOT NULL DEFAULT 0,
  submit_attempt_count     INTEGER NOT NULL DEFAULT 0,
  upload_attempt_count     INTEGER NOT NULL DEFAULT 0,
  upload_fail_count        INTEGER NOT NULL DEFAULT 0,
  has_documents_count      INTEGER NOT NULL DEFAULT 0,
  co_applicant_count       INTEGER NOT NULL DEFAULT 0,
  back_nav_count           INTEGER NOT NULL DEFAULT 0,
  resume_count             INTEGER NOT NULL DEFAULT 0,
  start_over_count         INTEGER NOT NULL DEFAULT 0,
  save_modal_open_count    INTEGER NOT NULL DEFAULT 0,
  draft_saved_count        INTEGER NOT NULL DEFAULT 0,
  tab_hidden_count         INTEGER NOT NULL DEFAULT 0,
  total_active_ms          BIGINT NOT NULL DEFAULT 0,
  selected_payment_method  TEXT,

  -- Safe voluntary contact snapshot (NO SSN, NO Gov ID, NO DOB, NO income)
  applicant_name           TEXT,
  applicant_email          TEXT,
  applicant_phone          TEXT,

  -- Latest error / activity context
  last_error_field         TEXT,
  last_error_reason        TEXT,
  last_event_type          TEXT,
  last_event_at            TIMESTAMPTZ NOT NULL DEFAULT now(),

  -- Conversion & recovery linkage
  converted_app_id         TEXT,
  submitted_at             TIMESTAMPTZ,
  recovery_email_sent_at   TIMESTAMPTZ,
  recovery_email_count     INTEGER NOT NULL DEFAULT 0,

  started_at               TIMESTAMPTZ NOT NULL DEFAULT now(),
  last_seen_at             TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at               TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS idx_app_sessions_last_seen
  ON public.application_sessions (last_seen_at DESC);
CREATE INDEX IF NOT EXISTS idx_app_sessions_status_seen
  ON public.application_sessions (status, last_seen_at DESC);
CREATE INDEX IF NOT EXISTS idx_app_sessions_property
  ON public.application_sessions (property_id, started_at DESC)
  WHERE property_id IS NOT NULL;
CREATE INDEX IF NOT EXISTS idx_app_sessions_email
  ON public.application_sessions (lower(applicant_email))
  WHERE applicant_email IS NOT NULL;
CREATE INDEX IF NOT EXISTS idx_app_sessions_started
  ON public.application_sessions (started_at DESC);
CREATE INDEX IF NOT EXISTS idx_app_sessions_converted
  ON public.application_sessions (converted_app_id)
  WHERE converted_app_id IS NOT NULL;

-- updated_at trigger
CREATE OR REPLACE FUNCTION public.set_application_sessions_updated_at()
RETURNS trigger
LANGUAGE plpgsql
SET search_path TO 'public'
AS $function$
BEGIN
  NEW.updated_at := now();
  RETURN NEW;
END;
$function$;

DROP TRIGGER IF EXISTS trg_application_sessions_updated_at ON public.application_sessions;
CREATE TRIGGER trg_application_sessions_updated_at
  BEFORE UPDATE ON public.application_sessions
  FOR EACH ROW
  EXECUTE FUNCTION public.set_application_sessions_updated_at();

-- ── 2. Immutable Granular Event Stream ───────────────────────────────────────
CREATE TABLE IF NOT EXISTS public.application_events (
  id           UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  session_id   TEXT NOT NULL REFERENCES public.application_sessions(session_id) ON DELETE CASCADE,
  event_type   TEXT NOT NULL
    CHECK (event_type IN (
      'guide_viewed',
      'guide_cta_clicked',
      'guide_lang_toggled',
      'form_loaded',
      'draft_resumed',
      'step_viewed',
      'step_completed',
      'step_back',
      'field_focused',
      'field_interacted',
      'validation_failed',
      'co_applicant_added',
      'co_applicant_removed',
      'doc_selected',
      'doc_removed',
      'doc_upload_started',
      'doc_upload_succeeded',
      'doc_upload_failed',
      'save_modal_opened',
      'draft_saved',
      'draft_save_failed',
      'start_over_opened',
      'start_over_confirmed',
      'lang_switched',
      'payment_method_selected',
      'credit_toggled',
      'submit_attempted',
      'submit_failed',
      'submitted',
      'tab_hidden',
      'tab_visible',
      'session_exit',
      'heartbeat',
      'admin_resume_email_sent'
    )),
  step_number  SMALLINT NOT NULL DEFAULT 0 CHECK (step_number >= 0 AND step_number <= 7),
  field_name   TEXT,
  reason       TEXT,
  duration_ms  INTEGER CHECK (duration_ms IS NULL OR (duration_ms >= 0 AND duration_ms <= 86400000)),
  meta         JSONB NOT NULL DEFAULT '{}'::jsonb,
  created_at   TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS idx_app_events_session_created
  ON public.application_events (session_id, created_at ASC);
CREATE INDEX IF NOT EXISTS idx_app_events_type_created
  ON public.application_events (event_type, created_at DESC);
CREATE INDEX IF NOT EXISTS idx_app_events_created
  ON public.application_events (created_at DESC);
CREATE INDEX IF NOT EXISTS idx_app_events_validation_field
  ON public.application_events (field_name, created_at DESC)
  WHERE event_type = 'validation_failed' AND field_name IS NOT NULL;

-- ── 3. Link existing draft_applications cleanly ──────────────────────────────
ALTER TABLE public.draft_applications
  ADD COLUMN IF NOT EXISTS session_id TEXT,
  ADD COLUMN IF NOT EXISTS current_step SMALLINT,
  ADD COLUMN IF NOT EXISTS furthest_step SMALLINT,
  ADD COLUMN IF NOT EXISTS converted_app_id TEXT;

CREATE INDEX IF NOT EXISTS idx_draft_applications_session_id
  ON public.draft_applications (session_id)
  WHERE session_id IS NOT NULL;

-- ── 4. Strict RLS: Admin & service_role ONLY ─────────────────────────────────
ALTER TABLE public.application_sessions ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON TABLE public.application_sessions FROM anon, authenticated, PUBLIC;
GRANT SELECT, INSERT, UPDATE, DELETE ON TABLE public.application_sessions TO service_role;
GRANT SELECT, UPDATE, DELETE ON TABLE public.application_sessions TO authenticated;

DROP POLICY IF EXISTS "Admins manage application sessions" ON public.application_sessions;
CREATE POLICY "Admins manage application sessions"
  ON public.application_sessions
  FOR ALL
  TO authenticated
  USING (public.is_admin())
  WITH CHECK (public.is_admin());

ALTER TABLE public.application_events ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON TABLE public.application_events FROM anon, authenticated, PUBLIC;
GRANT SELECT, INSERT, UPDATE, DELETE ON TABLE public.application_events TO service_role;
GRANT SELECT, DELETE ON TABLE public.application_events TO authenticated;

DROP POLICY IF EXISTS "Admins read application events" ON public.application_events;
CREATE POLICY "Admins read application events"
  ON public.application_events
  FOR SELECT
  TO authenticated
  USING (public.is_admin());

DROP POLICY IF EXISTS "Admins delete application events" ON public.application_events;
CREATE POLICY "Admins delete application events"
  ON public.application_events
  FOR DELETE
  TO authenticated
  USING (public.is_admin());

-- ── 5. Enable Supabase Realtime for live Admin updates ───────────────────────
DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_publication_tables
    WHERE pubname = 'supabase_realtime' AND schemaname = 'public' AND tablename = 'application_sessions'
  ) THEN
    ALTER PUBLICATION supabase_realtime ADD TABLE public.application_sessions;
  END IF;
  IF NOT EXISTS (
    SELECT 1 FROM pg_publication_tables
    WHERE pubname = 'supabase_realtime' AND schemaname = 'public' AND tablename = 'application_events'
  ) THEN
    ALTER PUBLICATION supabase_realtime ADD TABLE public.application_events;
  END IF;
END $$;

-- ── 6. Mark stale idle sessions as abandoned ─────────────────────────────────
CREATE OR REPLACE FUNCTION public.mark_stale_application_sessions(p_idle_minutes INTEGER DEFAULT 30)
RETURNS INTEGER
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO 'public'
AS $function$
DECLARE
  v_count INTEGER;
  v_mins  INTEGER := GREATEST(5, LEAST(COALESCE(p_idle_minutes, 30), 10080));
BEGIN
  IF auth.role() <> 'service_role' AND NOT public.is_admin() THEN
    RAISE EXCEPTION 'Unauthorized';
  END IF;

  UPDATE public.application_sessions
     SET status = 'abandoned',
         updated_at = now()
   WHERE status IN ('viewing_guide', 'in_progress', 'submitting')
     AND last_seen_at < now() - make_interval(mins => v_mins);

  GET DIAGNOSTICS v_count = ROW_COUNT;
  RETURN COALESCE(v_count, 0);
END;
$function$;

REVOKE ALL ON FUNCTION public.mark_stale_application_sessions(INTEGER) FROM anon, PUBLIC;
GRANT EXECUTE ON FUNCTION public.mark_stale_application_sessions(INTEGER) TO authenticated, service_role;

-- ── 7. Server-side Funnel Analytics RPC (Admin-only) ─────────────────────────
CREATE OR REPLACE FUNCTION public.get_application_funnel_stats(
  p_days        INTEGER DEFAULT 30,
  p_property_id TEXT DEFAULT NULL,
  p_device      TEXT DEFAULT NULL,
  p_locale      TEXT DEFAULT NULL,
  p_source      TEXT DEFAULT NULL
)
RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO 'public'
AS $function$
DECLARE
  v_since TIMESTAMPTZ := CASE
    WHEN p_days IS NULL OR p_days <= 0 THEN '2000-01-01'::timestamptz
    ELSE now() - make_interval(days => LEAST(p_days, 3650))
  END;
  v_result JSONB;
BEGIN
  IF auth.role() <> 'service_role' AND NOT public.is_admin() THEN
    RAISE EXCEPTION 'Unauthorized';
  END IF;

  WITH filtered AS (
    SELECT *
    FROM public.application_sessions s
    WHERE s.started_at >= v_since
      AND (NULLIF(p_property_id, '') IS NULL OR s.property_id = p_property_id)
      AND (NULLIF(p_device, '') IS NULL OR s.device_type = p_device)
      AND (NULLIF(p_locale, '') IS NULL OR s.locale = p_locale)
      AND (NULLIF(p_source, '') IS NULL OR s.share_source = p_source)
  ),
  kpis AS (
    SELECT
      count(*)::int AS total_sessions,
      count(*) FILTER (WHERE last_seen_at >= now() - interval '2 minutes' AND status IN ('viewing_guide', 'in_progress', 'submitting'))::int AS live_now,
      count(*) FILTER (WHERE status = 'submitted')::int AS submitted,
      count(*) FILTER (WHERE status = 'abandoned' OR (status IN ('viewing_guide', 'in_progress', 'submitting') AND last_seen_at < now() - interval '30 minutes'))::int AS abandoned,
      count(*) FILTER (WHERE status = 'in_progress' AND last_seen_at >= now() - interval '30 minutes')::int AS active_in_progress,
      count(*) FILTER (WHERE applicant_email IS NOT NULL AND applicant_email <> '')::int AS identified_sessions,
      count(*) FILTER (WHERE draft_saved_count > 0)::int AS drafts_saved,
      count(*) FILTER (WHERE recovery_email_sent_at IS NOT NULL)::int AS recovery_sent,
      count(*) FILTER (WHERE recovery_email_sent_at IS NOT NULL AND status = 'submitted')::int AS recovered_converted,
      COALESCE(round(avg(total_active_ms) FILTER (WHERE status = 'submitted' AND total_active_ms > 0))::bigint, 0) AS avg_submit_ms,
      COALESCE(round(percentile_cont(0.5) WITHIN GROUP (ORDER BY total_active_ms) FILTER (WHERE status = 'submitted' AND total_active_ms > 0))::bigint, 0) AS median_submit_ms,
      COALESCE(round(avg(validation_error_count), 2), 0) AS avg_validation_errors,
      COALESCE(sum(validation_error_count)::int, 0) AS total_validation_errors,
      COALESCE(sum(upload_fail_count)::int, 0) AS total_upload_failures
    FROM filtered
  ),
  stages AS (
    SELECT jsonb_agg(
      jsonb_build_object(
        'stage', st.stage_num,
        'label', st.label,
        'reached', st.reached,
        'completed', st.completed,
        'avg_ms', st.avg_ms
      ) ORDER BY st.stage_num
    ) AS data
    FROM (
      SELECT
        gs AS stage_num,
        CASE gs
          WHEN 0 THEN 'Guide (/apply/start)'
          WHEN 1 THEN 'Step 1: Property & Applicant'
          WHEN 2 THEN 'Step 2: Residency & Occupancy'
          WHEN 3 THEN 'Step 3: Employment & Income'
          WHEN 4 THEN 'Step 4: Household & Co-Applicants'
          WHEN 5 THEN 'Step 5: Identity & Disclosures'
          WHEN 6 THEN 'Step 6: Documents & Review'
          WHEN 7 THEN 'Submitted'
        END AS label,
        (SELECT count(*)::int FROM filtered f WHERE f.furthest_step >= gs OR (gs = 7 AND f.status = 'submitted')) AS reached,
        (SELECT count(*)::int FROM filtered f WHERE (gs = 7 AND f.status = 'submitted') OR (gs < 7 AND (gs = ANY(f.completed_steps) OR f.furthest_step > gs))) AS completed,
        (SELECT COALESCE(round(avg(NULLIF((f.step_timings ->> gs::text)::numeric, 0)))::bigint, 0) FROM filtered f) AS avg_ms
      FROM generate_series(0, 7) AS gs
    ) st
  ),
  top_errors AS (
    SELECT COALESCE(jsonb_agg(row_to_json(t)), '[]'::jsonb) AS data
    FROM (
      SELECT
        COALESCE(e.field_name, '(general)') AS field_name,
        COALESCE(NULLIF(e.reason, ''), e.event_type) AS reason,
        e.step_number,
        count(*)::int AS error_count,
        count(DISTINCT e.session_id)::int AS affected_sessions
      FROM public.application_events e
      JOIN filtered f ON f.session_id = e.session_id
      WHERE e.event_type IN ('validation_failed', 'submit_failed', 'doc_upload_failed')
      GROUP BY 1, 2, 3
      ORDER BY error_count DESC
      LIMIT 20
    ) t
  ),
  top_fields AS (
    SELECT COALESCE(jsonb_agg(row_to_json(t)), '[]'::jsonb) AS data
    FROM (
      SELECT
        e.field_name,
        e.step_number,
        count(*) FILTER (WHERE e.event_type IN ('field_focused', 'field_interacted'))::int AS interactions,
        count(*) FILTER (WHERE e.event_type = 'validation_failed')::int AS errors,
        count(DISTINCT e.session_id)::int AS sessions
      FROM public.application_events e
      JOIN filtered f ON f.session_id = e.session_id
      WHERE e.field_name IS NOT NULL AND e.field_name <> ''
        AND e.event_type IN ('field_focused', 'field_interacted', 'validation_failed')
      GROUP BY 1, 2
      ORDER BY (count(*) FILTER (WHERE e.event_type = 'validation_failed')) DESC, interactions DESC
      LIMIT 25
    ) t
  ),
  by_device AS (
    SELECT COALESCE(jsonb_agg(row_to_json(t)), '[]'::jsonb) AS data
    FROM (
      SELECT device_type AS key,
             count(*)::int AS sessions,
             count(*) FILTER (WHERE status = 'submitted')::int AS submitted,
             COALESCE(round(avg(furthest_step), 1), 0) AS avg_furthest_step
      FROM filtered GROUP BY 1 ORDER BY sessions DESC
    ) t
  ),
  by_locale AS (
    SELECT COALESCE(jsonb_agg(row_to_json(t)), '[]'::jsonb) AS data
    FROM (
      SELECT locale AS key,
             count(*)::int AS sessions,
             count(*) FILTER (WHERE status = 'submitted')::int AS submitted,
             COALESCE(round(avg(furthest_step), 1), 0) AS avg_furthest_step
      FROM filtered GROUP BY 1 ORDER BY sessions DESC
    ) t
  ),
  by_source AS (
    SELECT COALESCE(jsonb_agg(row_to_json(t)), '[]'::jsonb) AS data
    FROM (
      SELECT share_source AS key,
             count(*)::int AS sessions,
             count(*) FILTER (WHERE status = 'submitted')::int AS submitted,
             COALESCE(round(avg(furthest_step), 1), 0) AS avg_furthest_step
      FROM filtered GROUP BY 1 ORDER BY sessions DESC
    ) t
  ),
  by_property AS (
    SELECT COALESCE(jsonb_agg(row_to_json(t)), '[]'::jsonb) AS data
    FROM (
      SELECT
        COALESCE(NULLIF(property_id, ''), '(unselected)') AS property_id,
        COALESCE(NULLIF(property_address, ''), 'No property selected') AS property_address,
        count(*)::int AS sessions,
        count(*) FILTER (WHERE status = 'submitted')::int AS submitted,
        count(*) FILTER (WHERE status = 'abandoned' OR (status IN ('viewing_guide', 'in_progress') AND last_seen_at < now() - interval '30 minutes'))::int AS abandoned,
        COALESCE(round(avg(furthest_step), 1), 0) AS avg_furthest_step
      FROM filtered
      GROUP BY 1, 2
      ORDER BY sessions DESC
      LIMIT 15
    ) t
  ),
  by_browser AS (
    SELECT COALESCE(jsonb_agg(row_to_json(t)), '[]'::jsonb) AS data
    FROM (
      SELECT COALESCE(NULLIF(browser, ''), 'Unknown') AS key,
             count(*)::int AS sessions,
             count(*) FILTER (WHERE status = 'submitted')::int AS submitted
      FROM filtered GROUP BY 1 ORDER BY sessions DESC LIMIT 10
    ) t
  ),
  drop_stages AS (
    SELECT COALESCE(jsonb_agg(row_to_json(t)), '[]'::jsonb) AS data
    FROM (
      SELECT furthest_step AS stage, count(*)::int AS sessions
      FROM filtered
      WHERE status <> 'submitted'
      GROUP BY 1
      ORDER BY 1
    ) t
  )
  SELECT jsonb_build_object(
    'kpis', (SELECT row_to_json(kpis) FROM kpis),
    'stages', (SELECT data FROM stages),
    'drop_stages', (SELECT data FROM drop_stages),
    'top_errors', (SELECT data FROM top_errors),
    'top_fields', (SELECT data FROM top_fields),
    'by_device', (SELECT data FROM by_device),
    'by_locale', (SELECT data FROM by_locale),
    'by_source', (SELECT data FROM by_source),
    'by_property', (SELECT data FROM by_property),
    'by_browser', (SELECT data FROM by_browser)
  ) INTO v_result;

  RETURN v_result;
END;
$function$;

REVOKE ALL ON FUNCTION public.get_application_funnel_stats(INTEGER, TEXT, TEXT, TEXT, TEXT) FROM anon, PUBLIC;
GRANT EXECUTE ON FUNCTION public.get_application_funnel_stats(INTEGER, TEXT, TEXT, TEXT, TEXT) TO authenticated, service_role;
