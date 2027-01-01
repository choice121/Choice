-- Migration: 20270101000012_copilot_chat_workspace_v5.sql
-- Purpose:
--   1. Backfill smart caller names/last4 on existing Google Voice rows that only say "New Renter".
--   2. Upgrade copilot_priority_snapshot() to support persistent in-thread AI chat messages
--      (operator_ai / ai_reply), copied reply logs (status = 'copied'), and smart display_label
--      so notifications and queue cards always identify the actual customer cleanly.

-- 1. Safe non-destructive backfill for unnamed Google Voice profiles from their own message text
WITH intro_matches AS (
  SELECT DISTINCT ON (cp.id)
    cp.id,
    NULLIF(TRIM((regexp_match(cc.message_text, '(?i)\b(?:my name is|this is|i''?m)\s+([A-Z][a-z]{1,20}(?:\s+[A-Z][a-z]{1,20})?)\b'))[1]), '') AS detected_name,
    NULLIF((regexp_match(cc.message_text, '(?i)(?:ends?\s+in|last\s*4\s*(?:is|:)?)\s*(\d{4})\b'))[1], '') AS detected_last4
  FROM public.customer_profiles cp
  JOIN public.customer_conversations cc ON cc.customer_id = cp.id AND cc.sender = 'customer'
  WHERE LOWER(COALESCE(cp.source_channel, '')) = 'google_voice'
    AND (cp.full_name IS NULL OR cp.phone_last4 IS NULL)
  ORDER BY cp.id, cc.created_at DESC
)
UPDATE public.customer_profiles cp
SET
  full_name = COALESCE(cp.full_name, im.detected_name),
  phone_last4 = COALESCE(cp.phone_last4, im.detected_last4),
  alias = CASE
    WHEN COALESCE(cp.alias, '') IN ('', 'New Renter') AND im.detected_name IS NOT NULL
      THEN im.detected_name
    ELSE cp.alias
  END,
  updated_at = NOW()
FROM intro_matches im
WHERE cp.id = im.id
  AND (
    (cp.full_name IS NULL AND im.detected_name IS NOT NULL)
    OR (cp.phone_last4 IS NULL AND im.detected_last4 IS NOT NULL)
  );

-- 2. Upgrade copilot_priority_snapshot with smart display_label & copied tracking
CREATE OR REPLACE FUNCTION public.copilot_priority_snapshot(
  p_limit INT DEFAULT 80,
  p_source TEXT DEFAULT 'google_voice'
)
RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_catalog
AS $$
DECLARE
  v_limit INT := LEAST(GREATEST(COALESCE(p_limit, 80), 10), 200);
  v_source TEXT := LOWER(COALESCE(NULLIF(TRIM(p_source), ''), 'google_voice'));
  v_result JSONB;
BEGIN
  IF auth.role() <> 'service_role'
     AND NOT EXISTS (SELECT 1 FROM public.admin_roles ar WHERE ar.user_id = auth.uid()) THEN
    RAISE EXCEPTION 'admin_required';
  END IF;

  WITH latest_customer_msg AS (
    SELECT DISTINCT ON (customer_id)
      customer_id,
      id AS message_id,
      channel,
      message_text,
      COALESCE(status, 'received') AS message_status,
      created_at AS message_at
    FROM public.customer_conversations
    WHERE sender = 'customer'
    ORDER BY customer_id, created_at DESC
  ),
  latest_draft AS (
    SELECT DISTINCT ON (customer_id)
      customer_id,
      id AS draft_id,
      message_text AS draft_text,
      created_at AS draft_at
    FROM public.customer_conversations
    WHERE sender = 'assistant' AND status = 'draft'
    ORDER BY customer_id, created_at DESC
  ),
  latest_sent AS (
    SELECT DISTINCT ON (customer_id)
      customer_id,
      created_at AS sent_at,
      status AS sent_status
    FROM public.customer_conversations
    WHERE sender IN ('assistant', 'staff') AND status IN ('sent', 'copied')
    ORDER BY customer_id, created_at DESC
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
      cm.message_status AS last_message_status,
      cm.message_at AS last_message_at,
      ld.draft_id AS latest_draft_id,
      ld.draft_text AS latest_draft_text,
      ld.draft_at AS latest_draft_at,
      ls.sent_at AS last_sent_at,
      ls.sent_status AS last_sent_status,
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
             AND (ld.draft_at >= cm.message_at - INTERVAL '1 minute')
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
        CASE WHEN COALESCE(cm.message_at, cp.last_activity_at, cp.updated_at, cp.created_at) > NOW() - INTERVAL '24 hours' THEN 15
             WHEN COALESCE(cm.message_at, cp.last_activity_at, cp.updated_at, cp.created_at) > NOW() - INTERVAL '72 hours' THEN 8
             ELSE 0 END
      )::int AS priority_score
    FROM filtered cp
    LEFT JOIN latest_customer_msg cm ON cm.customer_id = cp.id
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
      CASE triage_status WHEN 'needs_reply' THEN 0 WHEN 'draft_ready' THEN 1 ELSE 2 END,
      priority_score DESC,
      COALESCE(last_message_at, last_activity_at, updated_at, created_at) DESC
    LIMIT v_limit
  ) e;

  RETURN v_result;
END;
$$;

GRANT EXECUTE ON FUNCTION public.copilot_priority_snapshot(INT, TEXT) TO authenticated, service_role;
