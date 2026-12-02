-- ============================================================================
-- Automated Client Message Generation, Per-Job Late Flag & 48h Anti-Repetition
-- ============================================================================
-- 1. Extends public.publishing_batches with:
--      - client_message (TEXT)
--      - client_message_generated_at (TIMESTAMPTZ)
--      - client_message_metadata (JSONB)
--      - is_late_job (BOOLEAN)
-- 2. Creates public.client_message_history with strict admin/service RLS and
--    automatic 48-hour retention cleanup (stores masked link-free fingerprints
--    only — zero client PII, zero secret share tokens).
-- 3. Adds least-privilege RPCs:
--      - public.client_message_get_recent_history(p_hours)
--      - public.client_message_save_and_record(...)
-- 4. Updates public.registry_get_batch to project client_message fields cleanly.
-- ============================================================================

-- ── 1. Extend public.publishing_batches ──────────────────────────────────────
ALTER TABLE public.publishing_batches
  ADD COLUMN IF NOT EXISTS client_message              TEXT,
  ADD COLUMN IF NOT EXISTS client_message_generated_at TIMESTAMPTZ,
  ADD COLUMN IF NOT EXISTS client_message_metadata     JSONB NOT NULL DEFAULT '{}'::jsonb,
  ADD COLUMN IF NOT EXISTS is_late_job                 BOOLEAN NOT NULL DEFAULT false;

-- ── 2. Rolling 48h Anti-Repetition History Table (Zero PII / Masked Link) ────
CREATE TABLE IF NOT EXISTS public.client_message_history (
  id                     UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  batch_id               TEXT NOT NULL REFERENCES public.publishing_batches(id) ON DELETE CASCADE,
  created_at             TIMESTAMPTZ NOT NULL DEFAULT now(),
  expires_at             TIMESTAMPTZ NOT NULL DEFAULT (now() + interval '48 hours'),
  message_hash           TEXT NOT NULL,
  is_late                BOOLEAN NOT NULL DEFAULT false,
  structure_id           TEXT NOT NULL,
  section_order          JSONB NOT NULL DEFAULT '[]'::jsonb,
  opening_sig            TEXT NOT NULL,
  closing_sig            TEXT NOT NULL,
  variant_ids            JSONB NOT NULL DEFAULT '{}'::jsonb,
  normalized_masked_text TEXT NOT NULL,
  word_trigrams          JSONB NOT NULL DEFAULT '[]'::jsonb,
  similarity_score       NUMERIC NOT NULL DEFAULT 0,
  recompose_attempts     INTEGER NOT NULL DEFAULT 1
);

CREATE INDEX IF NOT EXISTS idx_client_message_history_created_at
  ON public.client_message_history (created_at DESC);

CREATE INDEX IF NOT EXISTS idx_client_message_history_expires_at
  ON public.client_message_history (expires_at);

CREATE INDEX IF NOT EXISTS idx_client_message_history_batch_id
  ON public.client_message_history (batch_id);

-- ── 3. Strict Row-Level Security & Grants ────────────────────────────────────
ALTER TABLE public.client_message_history ENABLE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS client_message_history_service_all ON public.client_message_history;
CREATE POLICY client_message_history_service_all
  ON public.client_message_history FOR ALL
  TO service_role USING (true) WITH CHECK (true);

DROP POLICY IF EXISTS client_message_history_admin_select ON public.client_message_history;
CREATE POLICY client_message_history_admin_select
  ON public.client_message_history FOR SELECT
  TO authenticated USING (public.is_admin());

REVOKE ALL ON TABLE public.client_message_history FROM PUBLIC, anon;
GRANT SELECT, INSERT, UPDATE, DELETE ON TABLE public.client_message_history TO service_role;
GRANT SELECT                         ON TABLE public.client_message_history TO authenticated;

-- ── 4. RPC: Fetch & Auto-Prune Rolling 48h Message History ───────────────────
CREATE OR REPLACE FUNCTION public.client_message_get_recent_history(
  p_hours INTEGER DEFAULT 48
)
RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO 'public', 'pipeline'
AS $$
DECLARE
  v_hours INTEGER := LEAST(GREATEST(COALESCE(p_hours, 48), 1), 168);
  v_rows  JSONB := '[]'::jsonb;
BEGIN
  IF NOT (
    auth.role() = 'service_role'
    OR public.is_admin()
    OR (auth.role() IS NULL AND session_user IN ('postgres', 'supabase_admin'))
  ) THEN
    RETURN jsonb_build_object('ok', false, 'error', 'admin_or_service_required');
  END IF;

  DELETE FROM public.client_message_history
  WHERE created_at < now() - interval '48 hours'
     OR expires_at <= now();

  SELECT COALESCE(jsonb_agg(row_to_json(t) ORDER BY t.created_at DESC), '[]'::jsonb)
  INTO v_rows
  FROM (
    SELECT
      id,
      batch_id,
      created_at,
      expires_at,
      message_hash,
      is_late,
      structure_id,
      section_order,
      opening_sig,
      closing_sig,
      variant_ids,
      normalized_masked_text,
      word_trigrams,
      similarity_score,
      recompose_attempts
    FROM public.client_message_history
    WHERE created_at >= now() - make_interval(hours => v_hours)
      AND expires_at > now()
    ORDER BY created_at DESC
    LIMIT 100
  ) t;

  RETURN jsonb_build_object(
    'ok', true,
    'window_hours', v_hours,
    'count', jsonb_array_length(v_rows),
    'history', v_rows
  );
END;
$$;

-- ── 5. RPC: Atomic Save Client Message + Record Masked 48h History ───────────
CREATE OR REPLACE FUNCTION public.client_message_save_and_record(
  p_batch_id               TEXT,
  p_client_message         TEXT,
  p_is_late_job            BOOLEAN DEFAULT false,
  p_message_hash           TEXT DEFAULT '',
  p_structure_id           TEXT DEFAULT '',
  p_section_order          JSONB DEFAULT '[]'::jsonb,
  p_opening_sig            TEXT DEFAULT '',
  p_closing_sig            TEXT DEFAULT '',
  p_variant_ids            JSONB DEFAULT '{}'::jsonb,
  p_normalized_masked_text TEXT DEFAULT '',
  p_word_trigrams          JSONB DEFAULT '[]'::jsonb,
  p_similarity_score       NUMERIC DEFAULT 0,
  p_recompose_attempts     INTEGER DEFAULT 1,
  p_metadata               JSONB DEFAULT '{}'::jsonb
)
RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO 'public', 'pipeline'
AS $$
DECLARE
  v_now        TIMESTAMPTZ := now();
  v_batch_id   TEXT := NULLIF(regexp_replace(trim(COALESCE(p_batch_id, '')), '^#', ''), '');
  v_batch      public.publishing_batches%ROWTYPE;
  v_history_id UUID;
BEGIN
  IF NOT (
    auth.role() = 'service_role'
    OR public.is_admin()
    OR (auth.role() IS NULL AND session_user IN ('postgres', 'supabase_admin'))
  ) THEN
    RETURN jsonb_build_object('ok', false, 'error', 'admin_or_service_required');
  END IF;

  IF v_batch_id IS NULL THEN
    RETURN jsonb_build_object('ok', false, 'error', 'batch_id_required');
  END IF;

  IF NULLIF(trim(COALESCE(p_client_message, '')), '') IS NULL THEN
    RETURN jsonb_build_object('ok', false, 'error', 'client_message_required');
  END IF;

  PERFORM pg_advisory_xact_lock(hashtext('choice_client_message_history'));

  SELECT * INTO v_batch
  FROM public.publishing_batches
  WHERE id = v_batch_id OR UPPER(id) = UPPER(v_batch_id)
  LIMIT 1;

  IF NOT FOUND THEN
    RETURN jsonb_build_object('ok', false, 'error', 'batch_not_found', 'batch_id', v_batch_id);
  END IF;

  -- Enforce strict verification precondition inside DB as well
  IF COALESCE(v_batch.published_count, 0) <= 0
     OR v_batch.link_verified_at IS NULL
     OR COALESCE(v_batch.share_verified, false) = false
     OR NULLIF(trim(COALESCE(v_batch.magic_link_url, '')), '') IS NULL THEN
    RETURN jsonb_build_object(
      'ok', false,
      'error', 'batch_link_not_verified',
      'batch_id', v_batch.id,
      'share_verified', v_batch.share_verified,
      'link_verified_at', v_batch.link_verified_at
    );
  END IF;

  -- Prune expired entries beyond 48 hours
  DELETE FROM public.client_message_history
  WHERE created_at < v_now - interval '48 hours'
     OR expires_at <= v_now;

  UPDATE public.publishing_batches
  SET client_message              = p_client_message,
      client_message_generated_at = v_now,
      client_message_metadata     = COALESCE(p_metadata, '{}'::jsonb),
      is_late_job                 = COALESCE(p_is_late_job, false)
  WHERE id = v_batch.id;

  INSERT INTO public.client_message_history (
    batch_id,
    created_at,
    expires_at,
    message_hash,
    is_late,
    structure_id,
    section_order,
    opening_sig,
    closing_sig,
    variant_ids,
    normalized_masked_text,
    word_trigrams,
    similarity_score,
    recompose_attempts
  ) VALUES (
    v_batch.id,
    v_now,
    v_now + interval '48 hours',
    COALESCE(p_message_hash, ''),
    COALESCE(p_is_late_job, false),
    COALESCE(p_structure_id, ''),
    COALESCE(p_section_order, '[]'::jsonb),
    COALESCE(p_opening_sig, ''),
    COALESCE(p_closing_sig, ''),
    COALESCE(p_variant_ids, '{}'::jsonb),
    COALESCE(p_normalized_masked_text, ''),
    COALESCE(p_word_trigrams, '[]'::jsonb),
    COALESCE(p_similarity_score, 0),
    GREATEST(1, COALESCE(p_recompose_attempts, 1))
  )
  RETURNING id INTO v_history_id;

  RETURN jsonb_build_object(
    'ok', true,
    'batch_id', v_batch.id,
    'history_id', v_history_id,
    'generated_at', v_now,
    'is_late_job', COALESCE(p_is_late_job, false)
  );
END;
$$;

-- ── 6. Update registry_get_batch to Include Verified Client Message Fields ───
CREATE OR REPLACE FUNCTION public.registry_get_batch(p_batch_id text)
RETURNS jsonb
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path TO 'public', 'pipeline'
AS $function$
DECLARE
  v_raw_input  TEXT := regexp_replace(trim(COALESCE(p_batch_id, '')), '^#', '');
  v_reg        public.private_placement_registry%ROWTYPE;
  v_ver_rep    JSONB := '{}'::jsonb;
  v_client_msg TEXT := NULL;
  v_client_at  TIMESTAMPTZ := NULL;
  v_client_meta JSONB := '{}'::jsonb;
  v_is_late    BOOLEAN := false;
  v_props      JSONB := '[]'::jsonb;
  v_prop_ids   JSONB := '[]'::jsonb;
BEGIN
  IF NOT (
    auth.role() = 'service_role'
    OR public.is_admin()
    OR (auth.role() IS NULL AND session_user IN ('postgres', 'supabase_admin'))
  ) THEN
    RETURN jsonb_build_object('ok', false, 'error', 'admin_or_service_required');
  END IF;

  IF v_raw_input = '' THEN
    RETURN jsonb_build_object('ok', false, 'found', false, 'error', 'batch_id_required');
  END IF;

  SELECT r.*
  INTO v_reg
  FROM public.private_placement_registry r
  WHERE r.batch_id = v_raw_input
     OR UPPER(r.batch_id) = UPPER(v_raw_input)
  LIMIT 1;

  IF NOT FOUND THEN
    RETURN jsonb_build_object(
      'ok', true,
      'found', false,
      'batch_id', v_raw_input
    );
  END IF;

  SELECT
    COALESCE(pb.verification_report, '{}'::jsonb),
    pb.client_message,
    pb.client_message_generated_at,
    COALESCE(pb.client_message_metadata, '{}'::jsonb),
    COALESCE(pb.is_late_job, false)
  INTO v_ver_rep, v_client_msg, v_client_at, v_client_meta, v_is_late
  FROM public.publishing_batches pb
  WHERE pb.id = v_reg.batch_id;

  WITH batch_snaps AS (
    SELECT
      bp.id::text AS snapshot_id,
      bp.property_id,
      bp.pipeline_id,
      bp.source_listing_id,
      COALESCE(NULLIF(trim(bp.source), ''), NULLIF(trim(COALESCE(p.field_provenance->>'source', '')), '')) AS source,
      COALESCE(bp.address, p.address) AS address,
      COALESCE(NULLIF(trim(bp.city), ''), p.city) AS city,
      COALESCE(NULLIF(trim(bp.state), ''), p.state) AS state,
      COALESCE(NULLIF(trim(bp.zip), ''), p.zip) AS zip,
      COALESCE(bp.property_type, p.property_type) AS property_type,
      COALESCE(bp.bedrooms, p.bedrooms) AS bedrooms,
      COALESCE(bp.bathrooms, p.bathrooms) AS bathrooms,
      COALESCE(bp.square_footage, p.square_footage) AS square_footage,
      COALESCE(bp.published_rent, bp.monthly_rent, p.monthly_rent::numeric) AS monthly_rent,
      bp.published_rent,
      COALESCE(bp.published_description, p.description) AS published_description,
      bp.pricing_method,
      bp.validation_status,
      bp.verification_status,
      bp.verified_at,
      bp.visibility,
      bp.photo_count,
      bp.published_status,
      bp.error_message,
      bp.recovery_status,
      p.status::text AS live_property_status,
      CASE
        WHEN bp.property_id IS NOT NULL THEN 'https://choice-properties-site.pages.dev/property.html?id=' || bp.property_id
        ELSE NULL
      END AS property_url,
      bp.created_at
    FROM public.publishing_batch_properties bp
    LEFT JOIN public.properties p ON p.id = bp.property_id
    WHERE bp.batch_id = v_reg.batch_id
  ),
  share_only_props AS (
    SELECT
      NULL::text AS snapshot_id,
      p.id AS property_id,
      NULL::text AS pipeline_id,
      NULL::text AS source_listing_id,
      NULLIF(trim(COALESCE(p.field_provenance->>'source', '')), '') AS source,
      p.address,
      p.city,
      p.state,
      p.zip,
      p.property_type,
      p.bedrooms::numeric AS bedrooms,
      p.bathrooms::numeric AS bathrooms,
      p.square_footage,
      p.monthly_rent::numeric AS monthly_rent,
      p.monthly_rent::numeric AS published_rent,
      p.description AS published_description,
      NULL::text AS pricing_method,
      NULL::text AS validation_status,
      CASE WHEN v_reg.share_verified THEN 'verified'::text ELSE 'pending'::text END AS verification_status,
      v_reg.link_verified_at AS verified_at,
      p.status::text AS visibility,
      (SELECT COUNT(*)::int FROM public.property_photos ph WHERE ph.property_id = p.id) AS photo_count,
      'published'::text AS published_status,
      NULL::text AS error_message,
      'active'::text AS recovery_status,
      p.status::text AS live_property_status,
      'https://choice-properties-site.pages.dev/property.html?id=' || p.id AS property_url,
      p.created_at
    FROM public.property_share_properties psp
    JOIN public.properties p ON p.id = psp.property_id
    WHERE v_reg.share_id IS NOT NULL
      AND psp.share_id = v_reg.share_id
      AND NOT EXISTS (
        SELECT 1 FROM batch_snaps bs WHERE bs.property_id = p.id
      )
  ),
  combined AS (
    SELECT * FROM batch_snaps
    UNION ALL
    SELECT * FROM share_only_props
  )
  SELECT
    COALESCE(jsonb_agg(row_to_json(c) ORDER BY c.created_at ASC NULLS LAST, c.property_id ASC), '[]'::jsonb),
    COALESCE((
      SELECT jsonb_agg(pid ORDER BY pid)
      FROM (
        SELECT DISTINCT property_id AS pid
        FROM combined
        WHERE property_id IS NOT NULL
      ) ids
    ), '[]'::jsonb)
  INTO v_props, v_prop_ids
  FROM combined c;

  RETURN (
    jsonb_build_object(
      'ok', true,
      'found', true,
      'batch_id', v_reg.batch_id,
      'batch_uuid', v_reg.batch_uuid,
      'batch_format', v_reg.batch_format,
      'target_market', v_reg.target_market,
      'workflow_type', v_reg.workflow_type,
      'visibility', v_reg.visibility,
      'batch_status', v_reg.batch_status,
      'status', v_reg.batch_status,
      'total_processed', v_reg.total_processed,
      'published_count', v_reg.published_count,
      'failed_count', v_reg.failed_count,
      'skipped_count', v_reg.skipped_count
    )
    || jsonb_build_object(
      'magic_link_url', v_reg.magic_link_url,
      'share_id', v_reg.share_id,
      'share_token_hash', v_reg.share_token_hash,
      'share_created_at', v_reg.share_created_at,
      'expires_at', v_reg.effective_expires_at,
      'revoked_at', v_reg.live_share_revoked_at,
      'effective_share_status', v_reg.effective_share_status,
      'share_status', v_reg.effective_share_status,
      'days_remaining', v_reg.days_remaining,
      'days_expired', v_reg.days_expired,
      'seconds_remaining', v_reg.seconds_remaining,
      'view_count', v_reg.live_share_view_count,
      'last_viewed_at', v_reg.live_share_last_viewed_at,
      'share_alias', v_reg.share_alias,
      'share_verified', v_reg.share_verified,
      'share_property_count', v_reg.share_property_count,
      'link_verified_at', v_reg.link_verified_at,
      'verification_report', v_ver_rep,
      'client_message', v_client_msg,
      'client_message_generated_at', v_client_at,
      'client_message_metadata', v_client_meta,
      'is_late_job', v_is_late,
      'replaced_from_share_id', v_reg.replaced_from_share_id,
      'replacement_reason', v_reg.replacement_reason,
      'replaced_by_share_id', v_reg.replaced_by_share_id,
      'revocation_reason', v_reg.revocation_reason
    )
    || jsonb_build_object(
      'pricing_summary', v_reg.pricing_summary,
      'location_summary', v_reg.location_summary,
      'category_summary', v_reg.category_summary,
      'disposable_folder_id', v_reg.disposable_folder_id,
      'folder_exists', v_reg.folder_exists,
      'folder_cleanup_state', v_reg.folder_cleanup_state,
      'folder_deleted_at', v_reg.folder_deleted_at,
      'cleanup_completed', v_reg.cleanup_completed,
      'recovery_status', v_reg.recovery_status,
      'pipeline_deleted_at', v_reg.pipeline_deleted_at,
      'recovery_expires_at', v_reg.recovery_expires_at,
      'permanently_deleted_at', v_reg.permanently_deleted_at,
      'started_at', v_reg.started_at,
      'completed_at', v_reg.completed_at,
      'property_ids', v_prop_ids,
      'properties', v_props
    )
  );
END;
$function$;

REVOKE ALL ON FUNCTION public.client_message_get_recent_history(INTEGER) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.client_message_get_recent_history(INTEGER) TO authenticated, service_role;

REVOKE ALL ON FUNCTION public.client_message_save_and_record(TEXT, TEXT, BOOLEAN, TEXT, TEXT, JSONB, TEXT, TEXT, JSONB, TEXT, JSONB, NUMERIC, INTEGER, JSONB) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.client_message_save_and_record(TEXT, TEXT, BOOLEAN, TEXT, TEXT, JSONB, TEXT, TEXT, JSONB, TEXT, JSONB, NUMERIC, INTEGER, JSONB) TO authenticated, service_role;

REVOKE ALL ON FUNCTION public.registry_get_batch(TEXT) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.registry_get_batch(TEXT) TO authenticated, service_role;

NOTIFY pgrst, 'reload schema';
