-- Choice GV v7: Accurate real Google Voice timestamp tracking + outbound reply state + 1-tap old archive
CREATE OR REPLACE FUNCTION public.copilot_archive_old_messages(p_hours INT DEFAULT 24)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_hours INT := GREATEST(COALESCE(p_hours, 24), 1);
  v_archived INT := 0;
BEGIN
  UPDATE public.customer_conversations
  SET status = 'dismissed'
  WHERE sender = 'customer'
    AND status = 'received'
    AND (
      CASE
        WHEN NULLIF(metadata->>'received_at', '') ~ '^\d{4}-\d{2}-\d{2}T'
          THEN (metadata->>'received_at')::timestamptz
        ELSE created_at
      END
    ) < (NOW() - make_interval(hours => v_hours));

  GET DIAGNOSTICS v_archived = ROW_COUNT;

  RETURN jsonb_build_object(
    'ok', true,
    'hours', v_hours,
    'archived_messages', v_archived
  );
END;
$$;

GRANT EXECUTE ON FUNCTION public.copilot_archive_old_messages(INT) TO authenticated, service_role;

CREATE OR REPLACE FUNCTION public.copilot_priority_snapshot(
  p_limit INT DEFAULT 80,
  p_source TEXT DEFAULT 'google_voice'
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_source TEXT := LOWER(COALESCE(NULLIF(TRIM(p_source), ''), 'google_voice'));
  v_limit INT := LEAST(GREATEST(COALESCE(p_limit, 80), 10), 200);
  v_result jsonb := '[]'::jsonb;
BEGIN
  WITH normalized_msgs AS (
    SELECT
      cc.*,
      CASE
        WHEN NULLIF(cc.metadata->>'received_at', '') ~ '^\d{4}-\d{2}-\d{2}T'
          THEN (cc.metadata->>'received_at')::timestamptz
        ELSE cc.created_at
      END AS real_at
    FROM public.customer_conversations cc
  ),
  latest_customer_msg AS (
    SELECT DISTINCT ON (customer_id)
      customer_id,
      id AS message_id,
      channel,
      message_text,
      metadata AS message_meta,
      status AS message_status,
      real_at AS message_at
    FROM normalized_msgs
    WHERE sender = 'customer'
    ORDER BY customer_id, real_at DESC, created_at DESC
  ),
  latest_lang AS (
    SELECT DISTINCT ON (customer_id)
      customer_id,
      metadata->>'detected_language' AS lang_code,
      metadata->>'language_label' AS lang_label
    FROM normalized_msgs
    WHERE sender = 'customer'
      AND NULLIF(metadata->>'detected_language', '') IS NOT NULL
      AND LOWER(metadata->>'detected_language') <> 'en'
    ORDER BY customer_id, real_at DESC, created_at DESC
  ),
  latest_draft AS (
    SELECT DISTINCT ON (customer_id)
      customer_id,
      id AS draft_id,
      message_text AS draft_text,
      metadata AS draft_meta,
      created_at AS draft_at
    FROM public.customer_conversations
    WHERE sender = 'assistant' AND status = 'draft'
    ORDER BY customer_id, created_at DESC
  ),
  latest_sent AS (
    SELECT DISTINCT ON (customer_id)
      customer_id,
      real_at AS sent_at,
      status AS sent_status
    FROM normalized_msgs
    WHERE sender IN ('assistant', 'staff') AND status IN ('sent', 'copied')
    ORDER BY customer_id, real_at DESC, created_at DESC
  ),
  msg_counts AS (
    SELECT
      customer_id,
      COUNT(*)::int AS total_messages,
      COUNT(*) FILTER (WHERE sender = 'customer')::int AS customer_msg_count,
      COUNT(*) FILTER (WHERE sender = 'operator_ai' OR status = 'ai_reply')::int AS ai_chat_count
    FROM public.customer_conversations
    GROUP BY customer_id
  ),
  latest_curation AS (
    SELECT DISTINCT ON (customer_id)
      customer_id,
      id AS curation_id,
      status AS curation_status,
      target_city AS curation_city,
      share_url,
      verified_available_count,
      updated_at AS curation_updated_at
    FROM public.client_curation_queue
    WHERE customer_id IS NOT NULL
    ORDER BY customer_id, created_at DESC
  ),
  filtered AS (
    SELECT cp.*
    FROM public.customer_profiles cp
    WHERE
      CASE
        WHEN v_source = 'all' THEN true
        WHEN v_source = 'google_voice' THEN
          (
            LOWER(COALESCE(cp.source_channel, '')) = 'google_voice'
            OR EXISTS (
              SELECT 1
              FROM public.customer_conversations cc
              WHERE cc.customer_id = cp.id
                AND LOWER(COALESCE(cc.channel, '')) IN ('google_voice', 'gv', 'sms')
            )
          )
          AND (
            cp.full_name IS NOT NULL
            OR cp.phone_e164 IS NOT NULL
            OR cp.phone_last4 IS NOT NULL
            OR EXISTS (
              SELECT 1
              FROM public.customer_conversations cc2
              WHERE cc2.customer_id = cp.id
                AND cc2.sender = 'customer'
                AND LENGTH(TRIM(COALESCE(cc2.message_text, ''))) > 0
            )
          )
        ELSE LOWER(COALESCE(cp.source_channel, '')) = v_source
      END
  ),
  enriched AS (
    SELECT
      cp.id,
      cp.full_name,
      cp.alias,
      cp.phone_last4,
      cp.phone_e164,
      cp.contact_info,
      cp.target_city,
      cp.target_beds,
      cp.target_baths,
      cp.max_budget,
      cp.property_type,
      COALESCE(cp.target_move_in_date::text, cp.move_in_date::text) AS move_in_date,
      cp.has_pets,
      cp.pet_details,
      cp.client_cue,
      cp.additional_notes,
      cp.source_channel,
      cp.last_activity_at,
      cp.updated_at,
      cp.created_at,
      cm.message_id AS last_message_id,
      cm.channel AS last_channel,
      cm.message_text AS last_message_text,
      cm.message_meta->>'english_translation' AS last_message_english,
      cm.message_status AS last_message_status,
      cm.message_at AS last_message_at,
      ll.lang_code AS preferred_language,
      ll.lang_label AS preferred_language_label,
      ld.draft_id AS latest_draft_id,
      ld.draft_text AS latest_draft_text,
      ld.draft_meta->>'english_text' AS latest_draft_english,
      ld.draft_meta->>'target_language' AS latest_draft_language,
      ld.draft_at AS latest_draft_at,
      ls.sent_at AS last_sent_at,
      ls.sent_status AS last_sent_status,
      CASE
        WHEN ls.sent_at IS NOT NULL AND (cm.message_at IS NULL OR ls.sent_at >= cm.message_at)
          THEN 'staff'
        ELSE 'customer'
      END AS last_direction,
      ROUND(GREATEST(0, EXTRACT(EPOCH FROM (NOW() - COALESCE(GREATEST(cm.message_at, ls.sent_at), cm.message_at, ls.sent_at, cp.created_at)))) / 3600.0, 1) AS age_hours,
      (COALESCE(cm.message_at, cp.created_at) < NOW() - INTERVAL '24 hours') AS is_stale,
      COALESCE(mc.total_messages, 0) AS total_messages,
      COALESCE(mc.customer_msg_count, 0) AS customer_msg_count,
      COALESCE(mc.ai_chat_count, 0) AS ai_chat_count,
      lc.curation_id,
      lc.curation_status,
      lc.share_url,
      lc.verified_available_count,
      CASE
        WHEN NULLIF(TRIM(cp.full_name), '') IS NOT NULL AND cp.phone_last4 IS NOT NULL AND POSITION(cp.phone_last4 IN cp.full_name) = 0
          THEN TRIM(cp.full_name) || ' (*' || cp.phone_last4 || ')'
        WHEN NULLIF(TRIM(cp.full_name), '') IS NOT NULL
          THEN TRIM(cp.full_name)
        WHEN NULLIF(TRIM(cp.alias), '') IS NOT NULL AND TRIM(cp.alias) <> 'New Renter' AND cp.phone_last4 IS NOT NULL AND POSITION(cp.phone_last4 IN cp.alias) = 0
          THEN TRIM(cp.alias) || ' (*' || cp.phone_last4 || ')'
        WHEN NULLIF(TRIM(cp.alias), '') IS NOT NULL AND TRIM(cp.alias) <> 'New Renter'
          THEN TRIM(cp.alias)
        WHEN cp.phone_last4 IS NOT NULL
          THEN 'Caller (*' || cp.phone_last4 || ')'
        WHEN NULLIF(TRIM(cp.target_city), '') IS NOT NULL
          THEN TRIM(cp.target_city) || CASE WHEN cp.target_beds IS NOT NULL THEN ' ' || cp.target_beds::text || 'bd' ELSE '' END || ' Inquiry'
        ELSE 'Google Voice Caller'
      END AS display_label,
      (
        cm.message_id IS NOT NULL
        AND cm.message_status <> 'dismissed'
        AND (ls.sent_at IS NULL OR cm.message_at > ls.sent_at)
      ) AS needs_reply,
      CASE
        WHEN cm.message_id IS NOT NULL
             AND cm.message_status <> 'dismissed'
             AND (ls.sent_at IS NULL OR cm.message_at > ls.sent_at)
             AND ld.draft_id IS NOT NULL
             AND (ld.draft_at >= cm.message_at - INTERVAL '2 minutes')
          THEN 'draft_ready'
        WHEN cm.message_id IS NOT NULL
             AND cm.message_status <> 'dismissed'
             AND (ls.sent_at IS NULL OR cm.message_at > ls.sent_at)
          THEN 'needs_reply'
        ELSE 'done'
      END AS triage_status,
      CASE
        WHEN cm.message_id IS NOT NULL
             AND cm.message_status <> 'dismissed'
             AND (ls.sent_at IS NULL OR cm.message_at > ls.sent_at)
          THEN 'needs_reply'
        WHEN lc.curation_status = 'pending_approval' THEN 'curation_ready'
        ELSE 'active'
      END AS workflow_stage,
      NULLIF(TRIM(CONCAT_WS(' · ',
        CASE WHEN cp.target_beds IS NOT NULL THEN cp.target_beds::text || ' bd' END,
        CASE WHEN cp.max_budget IS NOT NULL THEN '$' || TO_CHAR(cp.max_budget, 'FM999,999') || ' max' END,
        NULLIF(TRIM(cp.target_city), ''),
        CASE WHEN COALESCE(cp.target_move_in_date::text, cp.move_in_date::text) IS NOT NULL
             THEN 'Move-in ' || COALESCE(cp.target_move_in_date::text, cp.move_in_date::text) END
      )), '') AS summary_line,
      (
        CASE WHEN cm.message_id IS NOT NULL
                  AND cm.message_status <> 'dismissed'
                  AND (ls.sent_at IS NULL OR cm.message_at > ls.sent_at)
             THEN 60 ELSE 0 END +
        CASE WHEN ld.draft_id IS NOT NULL
                  AND cm.message_id IS NOT NULL
                  AND cm.message_status <> 'dismissed'
             THEN 15 ELSE 0 END +
        CASE WHEN COALESCE(cm.message_at, cp.created_at) > NOW() - INTERVAL '24 hours' THEN 15
             WHEN COALESCE(cm.message_at, cp.created_at) > NOW() - INTERVAL '48 hours' THEN 8
             ELSE 0 END
      )::int AS priority_score
    FROM filtered cp
    LEFT JOIN latest_customer_msg cm ON cm.customer_id = cp.id
    LEFT JOIN latest_lang ll ON ll.customer_id = cp.id
    LEFT JOIN latest_draft ld ON ld.customer_id = cp.id
    LEFT JOIN latest_sent ls ON ls.customer_id = cp.id
    LEFT JOIN msg_counts mc ON mc.customer_id = cp.id
    LEFT JOIN latest_curation lc ON lc.customer_id = cp.id
  )
  SELECT COALESCE(jsonb_agg(row_to_json(e)), '[]'::jsonb)
  INTO v_result
  FROM (
    SELECT *
    FROM enriched
    ORDER BY
      CASE triage_status WHEN 'done' THEN 1 ELSE 0 END,
      COALESCE(GREATEST(last_message_at, last_sent_at), last_message_at, last_sent_at, created_at) DESC
    LIMIT v_limit
  ) e;

  RETURN v_result;
END;
$$;

GRANT EXECUTE ON FUNCTION public.copilot_priority_snapshot(INT, TEXT) TO authenticated, service_role;
