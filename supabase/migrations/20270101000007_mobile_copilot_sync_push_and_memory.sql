-- ============================================================================
-- Choice Properties — Mobile Pocket Copilot:
--   1. Admin-scoped RLS & Supabase Realtime for live WhatsApp-speed sync
--   2. iPhone Web Push Subscriptions (VAPID, $0 cost)
--   3. Persistent AI Coaching Rules & Feedback Memory
--   4. Unified Prioritized Client Stage Snapshot RPC
-- ============================================================================

-- 1. Ensure RLS + admin policies on customer memory tables
ALTER TABLE public.customer_profiles ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.customer_conversations ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.customer_internal_notes ENABLE ROW LEVEL SECURITY;

DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_policies WHERE schemaname='public' AND tablename='customer_profiles' AND policyname='Admins manage customer_profiles'
  ) THEN
    CREATE POLICY "Admins manage customer_profiles" ON public.customer_profiles
      FOR ALL TO authenticated
      USING (EXISTS (SELECT 1 FROM public.admin_roles ar WHERE ar.user_id = auth.uid()))
      WITH CHECK (EXISTS (SELECT 1 FROM public.admin_roles ar WHERE ar.user_id = auth.uid()));
  END IF;

  IF NOT EXISTS (
    SELECT 1 FROM pg_policies WHERE schemaname='public' AND tablename='customer_conversations' AND policyname='Admins manage customer_conversations'
  ) THEN
    CREATE POLICY "Admins manage customer_conversations" ON public.customer_conversations
      FOR ALL TO authenticated
      USING (EXISTS (SELECT 1 FROM public.admin_roles ar WHERE ar.user_id = auth.uid()))
      WITH CHECK (EXISTS (SELECT 1 FROM public.admin_roles ar WHERE ar.user_id = auth.uid()));
  END IF;

  IF NOT EXISTS (
    SELECT 1 FROM pg_policies WHERE schemaname='public' AND tablename='customer_internal_notes' AND policyname='Admins manage customer_internal_notes'
  ) THEN
    CREATE POLICY "Admins manage customer_internal_notes" ON public.customer_internal_notes
      FOR ALL TO authenticated
      USING (EXISTS (SELECT 1 FROM public.admin_roles ar WHERE ar.user_id = auth.uid()))
      WITH CHECK (EXISTS (SELECT 1 FROM public.admin_roles ar WHERE ar.user_id = auth.uid()));
  END IF;
END $$;

-- 2. Web Push Subscriptions table (iOS Safari 16.4+ Home Screen Push, $0 cost)
CREATE TABLE IF NOT EXISTS public.copilot_push_subscriptions (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id UUID REFERENCES auth.users(id) ON DELETE CASCADE,
  endpoint TEXT UNIQUE NOT NULL,
  p256dh TEXT NOT NULL,
  auth TEXT NOT NULL,
  device_label TEXT DEFAULT 'iPhone Copilot',
  enabled BOOLEAN NOT NULL DEFAULT true,
  last_pushed_at TIMESTAMPTZ,
  last_error TEXT,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

ALTER TABLE public.copilot_push_subscriptions ENABLE ROW LEVEL SECURITY;

DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_policies WHERE schemaname='public' AND tablename='copilot_push_subscriptions' AND policyname='Admins manage copilot_push_subscriptions'
  ) THEN
    CREATE POLICY "Admins manage copilot_push_subscriptions" ON public.copilot_push_subscriptions
      FOR ALL TO authenticated
      USING (EXISTS (SELECT 1 FROM public.admin_roles ar WHERE ar.user_id = auth.uid()))
      WITH CHECK (EXISTS (SELECT 1 FROM public.admin_roles ar WHERE ar.user_id = auth.uid()));
  END IF;
END $$;

GRANT ALL ON public.copilot_push_subscriptions TO service_role;
GRANT SELECT, INSERT, UPDATE, DELETE ON public.copilot_push_subscriptions TO authenticated;

-- 3. Persistent AI Coaching Rules & Improvement Memory
CREATE TABLE IF NOT EXISTS public.assistant_rule_feedback (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  rule_text TEXT NOT NULL,
  category TEXT NOT NULL DEFAULT 'general',
  example_before TEXT,
  example_after TEXT,
  active BOOLEAN NOT NULL DEFAULT true,
  created_by TEXT DEFAULT 'operator',
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

ALTER TABLE public.assistant_rule_feedback ENABLE ROW LEVEL SECURITY;

DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_policies WHERE schemaname='public' AND tablename='assistant_rule_feedback' AND policyname='Admins manage assistant_rule_feedback'
  ) THEN
    CREATE POLICY "Admins manage assistant_rule_feedback" ON public.assistant_rule_feedback
      FOR ALL TO authenticated
      USING (EXISTS (SELECT 1 FROM public.admin_roles ar WHERE ar.user_id = auth.uid()))
      WITH CHECK (EXISTS (SELECT 1 FROM public.admin_roles ar WHERE ar.user_id = auth.uid()));
  END IF;
END $$;

GRANT ALL ON public.assistant_rule_feedback TO service_role;
GRANT SELECT, INSERT, UPDATE, DELETE ON public.assistant_rule_feedback TO authenticated;

-- 4. Enable Realtime streaming for Mobile Copilot live sync without refreshes
DO $$
DECLARE
  tbl TEXT;
  tables TEXT[] := ARRAY[
    'customer_profiles',
    'customer_conversations',
    'customer_internal_notes',
    'client_curation_queue',
    'applications',
    'assistant_rule_feedback'
  ];
BEGIN
  FOREACH tbl IN ARRAY tables LOOP
    BEGIN
      EXECUTE format('ALTER PUBLICATION supabase_realtime ADD TABLE public.%I', tbl);
    EXCEPTION
      WHEN duplicate_object THEN NULL;
      WHEN undefined_object THEN NULL;
    END;
  END LOOP;
END $$;

-- 5. Unified Server-Side Prioritized Client Snapshot RPC
CREATE OR REPLACE FUNCTION public.copilot_priority_snapshot(p_limit INT DEFAULT 120)
RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_catalog
AS $$
DECLARE
  v_limit INT := LEAST(GREATEST(COALESCE(p_limit, 120), 10), 250);
  v_result JSONB;
BEGIN
  IF auth.role() <> 'service_role'
     AND NOT EXISTS (SELECT 1 FROM public.admin_roles ar WHERE ar.user_id = auth.uid()) THEN
    RAISE EXCEPTION 'admin_required';
  END IF;

  WITH latest_msg AS (
    SELECT DISTINCT ON (customer_id)
      customer_id,
      id AS message_id,
      sender,
      channel,
      message_text,
      status AS message_status,
      created_at AS message_at
    FROM public.customer_conversations
    ORDER BY customer_id, created_at DESC
  ),
  msg_counts AS (
    SELECT
      customer_id,
      COUNT(*)::int AS total_messages,
      COUNT(*) FILTER (WHERE sender = 'customer')::int AS customer_msg_count
    FROM public.customer_conversations
    GROUP BY customer_id
  ),
  latest_note AS (
    SELECT DISTINCT ON (customer_id)
      customer_id,
      note_text,
      created_at AS note_at
    FROM public.customer_internal_notes
    ORDER BY customer_id, created_at DESC
  ),
  note_counts AS (
    SELECT customer_id, COUNT(*)::int AS note_count
    FROM public.customer_internal_notes
    GROUP BY customer_id
  ),
  latest_curation AS (
    SELECT DISTINCT ON (customer_id)
      customer_id,
      id AS curation_id,
      status AS curation_status,
      target_city AS curation_city,
      target_state AS curation_state,
      target_count,
      verified_available_count,
      share_id,
      share_token,
      share_url,
      draft_client_message,
      candidate_property_ids,
      updated_at AS curation_updated_at
    FROM public.client_curation_queue
    WHERE customer_id IS NOT NULL
    ORDER BY customer_id, created_at DESC
  ),
  enriched AS (
    SELECT
      cp.id,
      cp.full_name,
      cp.alias,
      cp.phone_last4,
      cp.phone_e164,
      cp.email_lower,
      cp.contact_info,
      cp.target_city,
      cp.target_beds,
      cp.target_baths,
      cp.max_budget,
      cp.property_type,
      cp.move_in_date,
      cp.target_move_in_date,
      cp.has_pets,
      cp.pet_details,
      cp.client_cue,
      cp.credit_concerns,
      cp.eviction_history,
      cp.income_notes,
      cp.additional_notes,
      cp.curation_stage,
      cp.source_channel,
      cp.linked_app_id,
      cp.linked_property_id,
      cp.application_status,
      cp.payment_status,
      cp.holding_status,
      cp.tour_status,
      cp.next_action,
      cp.last_activity_at,
      cp.updated_at,
      cp.created_at,
      lm.sender AS last_sender,
      lm.channel AS last_channel,
      lm.message_text AS last_message_text,
      lm.message_at AS last_message_at,
      COALESCE(mc.total_messages, 0) AS total_messages,
      ln.note_text AS latest_note_text,
      COALESCE(nc.note_count, 0) AS note_count,
      lc.curation_id,
      lc.curation_status,
      lc.share_id,
      lc.share_token,
      lc.share_url,
      lc.draft_client_message,
      lc.verified_available_count,
      lc.curation_updated_at,
      app.app_id AS matched_app_id,
      app.status AS app_status,
      app.payment_status AS app_payment_status,
      app.lease_status AS app_lease_status,
      app.holding_fee_requested AS app_holding_requested,
      app.holding_fee_paid AS app_holding_paid,
      app.property_address AS app_property_address,
      (lm.sender = 'customer') AS needs_reply,
      CASE
        WHEN lm.sender = 'customer' THEN 'needs_reply'
        WHEN lc.curation_status = 'pending_approval' THEN 'curation_ready'
        WHEN app.app_id IS NOT NULL AND COALESCE(app.payment_status, 'unpaid') = 'paid' AND COALESCE(app.status, 'pending') = 'pending' THEN 'paid_review'
        WHEN app.app_id IS NOT NULL AND app.status = 'approved' AND COALESCE(app.lease_status, '') IN ('', 'pending', 'sent') THEN 'lease_pending'
        WHEN app.app_id IS NOT NULL AND COALESCE(app.payment_status, 'unpaid') != 'paid' THEN 'app_unpaid'
        WHEN lc.curation_status = 'scraping' THEN 'scraping'
        WHEN lm.message_at IS NOT NULL AND lm.sender IN ('assistant', 'staff') AND lm.message_at < NOW() - INTERVAL '24 hours' AND COALESCE(app.status, '') NOT IN ('approved', 'denied', 'withdrawn') THEN 'follow_up'
        ELSE 'active'
      END AS workflow_stage,
      (
        CASE WHEN lm.sender = 'customer' THEN 55 ELSE 0 END +
        CASE WHEN lc.curation_status = 'pending_approval' THEN 35 ELSE 0 END +
        CASE WHEN app.app_id IS NOT NULL AND COALESCE(app.payment_status, 'unpaid') = 'paid' AND COALESCE(app.status, 'pending') = 'pending' THEN 42 ELSE 0 END +
        CASE WHEN app.app_id IS NOT NULL AND app.status = 'approved' AND COALESCE(app.lease_status, '') IN ('', 'pending', 'sent') THEN 38 ELSE 0 END +
        CASE WHEN app.app_id IS NOT NULL AND COALESCE(app.payment_status, 'unpaid') != 'paid' THEN 24 ELSE 0 END +
        CASE WHEN lc.curation_status = 'scraping' THEN 18 ELSE 0 END +
        CASE WHEN COALESCE(cp.last_activity_at, cp.updated_at, cp.created_at) > NOW() - INTERVAL '24 hours' THEN 15
             WHEN COALESCE(cp.last_activity_at, cp.updated_at, cp.created_at) > NOW() - INTERVAL '72 hours' THEN 8
             ELSE 0 END
      )::int AS priority_score
    FROM public.customer_profiles cp
    LEFT JOIN latest_msg lm ON lm.customer_id = cp.id
    LEFT JOIN msg_counts mc ON mc.customer_id = cp.id
    LEFT JOIN latest_note ln ON ln.customer_id = cp.id
    LEFT JOIN note_counts nc ON nc.customer_id = cp.id
    LEFT JOIN latest_curation lc ON lc.customer_id = cp.id
    LEFT JOIN LATERAL (
      SELECT a.app_id, a.status, a.payment_status, a.lease_status, a.holding_fee_requested, a.holding_fee_paid, a.property_address
      FROM public.applications a
      WHERE (cp.linked_app_id IS NOT NULL AND a.app_id = cp.linked_app_id)
         OR (cp.email_lower IS NOT NULL AND LOWER(a.email) = cp.email_lower)
      ORDER BY a.created_at DESC
      LIMIT 1
    ) app ON true
  )
  SELECT COALESCE(jsonb_agg(row_to_json(e)), '[]'::jsonb)
  INTO v_result
  FROM (
    SELECT *
    FROM enriched
    ORDER BY priority_score DESC, COALESCE(last_message_at, last_activity_at, updated_at, created_at) DESC
    LIMIT v_limit
  ) e;

  RETURN v_result;
END;
$$;

GRANT EXECUTE ON FUNCTION public.copilot_priority_snapshot(INT) TO authenticated, service_role;
