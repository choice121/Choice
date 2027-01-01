-- ============================================================================
-- Choice Properties — Mobile Copilot Unified Inbox Sync
-- Pulls ALL real unread inquiries, portal messages & active applications into
-- customer_profiles / customer_conversations (read-only on public.applications,
-- leaving every unpaid application 100% untouched!) + triggers live sync.
-- ============================================================================

-- 1. Helper: normalize phone to E.164 (US)
CREATE OR REPLACE FUNCTION public._copilot_norm_phone(p_raw TEXT)
RETURNS TEXT
LANGUAGE plpgsql
IMMUTABLE
AS $$
DECLARE
  v_digits TEXT := regexp_replace(COALESCE(p_raw, ''), '\D', '', 'g');
BEGIN
  IF length(v_digits) = 10 THEN RETURN '+1' || v_digits; END IF;
  IF length(v_digits) = 11 AND left(v_digits, 1) = '1' THEN RETURN '+' || v_digits; END IF;
  RETURN NULL;
END;
$$;

-- 2. Safe idempotent backfill & ongoing sync RPC
CREATE OR REPLACE FUNCTION public.copilot_sync_external_records()
RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_catalog
AS $$
DECLARE
  v_inq_rec RECORD;
  v_app_rec RECORD;
  v_cid UUID;
  v_email TEXT;
  v_phone_e164 TEXT;
  v_phone_last4 TEXT;
  v_inquiries_synced INT := 0;
  v_apps_synced INT := 0;
BEGIN
  IF auth.role() <> 'service_role'
     AND NOT EXISTS (SELECT 1 FROM public.admin_roles ar WHERE ar.user_id = auth.uid()) THEN
    RAISE EXCEPTION 'admin_required';
  END IF;

  -- A) Sync unread/recent real website inquiries into customer_profiles + customer_conversations
  FOR v_inq_rec IN
    SELECT i.*
    FROM public.inquiries i
    WHERE i.customer_id IS NULL
      AND COALESCE(lower(i.tenant_name), '') NOT LIKE 'warmup%'
      AND COALESCE(lower(i.tenant_name), '') NOT LIKE 'e2e test%'
      AND COALESCE(lower(i.tenant_email), '') <> 'ainteady31@gmail.com'
    ORDER BY i.created_at ASC
    LIMIT 100
  LOOP
    v_email := NULLIF(lower(trim(COALESCE(v_inq_rec.tenant_email, ''))), '');
    v_phone_e164 := public._copilot_norm_phone(v_inq_rec.tenant_phone);
    v_phone_last4 := CASE WHEN v_phone_e164 IS NOT NULL THEN right(v_phone_e164, 4) ELSE NULL END;
    v_cid := NULL;

    SELECT id INTO v_cid
    FROM public.customer_profiles
    WHERE (v_email IS NOT NULL AND email_lower = v_email)
       OR (v_phone_e164 IS NOT NULL AND phone_e164 = v_phone_e164)
    ORDER BY updated_at DESC
    LIMIT 1;

    IF v_cid IS NULL THEN
      INSERT INTO public.customer_profiles (
        full_name, alias, contact_info, email_lower, phone_e164, phone_last4,
        linked_property_id, source_channel, curation_stage, next_action,
        last_activity_at, created_at, updated_at
      )
      VALUES (
        NULLIF(trim(COALESCE(v_inq_rec.tenant_name, '')), ''),
        COALESCE(NULLIF(trim(COALESCE(v_inq_rec.tenant_name, '')), ''), 'Website Inquiry'),
        COALESCE(NULLIF(trim(COALESCE(v_inq_rec.tenant_phone, '')), ''), v_email),
        v_email,
        v_phone_e164,
        v_phone_last4,
        v_inq_rec.property_id,
        COALESCE(v_inq_rec.source_channel, 'website'),
        'new_lead',
        'Reply to inquiry',
        v_inq_rec.created_at,
        v_inq_rec.created_at,
        NOW()
      )
      RETURNING id INTO v_cid;
    END IF;

    UPDATE public.inquiries SET customer_id = v_cid WHERE id = v_inq_rec.id;

    IF NOT EXISTS (
      SELECT 1 FROM public.customer_conversations cc
      WHERE cc.customer_id = v_cid
        AND cc.metadata->>'inquiry_id' = v_inq_rec.id::text
    ) THEN
      INSERT INTO public.customer_conversations (
        customer_id, channel, sender, message_text, status, metadata, created_at
      )
      VALUES (
        v_cid,
        COALESCE(v_inq_rec.source_channel, 'website'),
        'customer',
        COALESCE(NULLIF(trim(COALESCE(v_inq_rec.message, '')), ''), 'Interested in property'),
        'received',
        jsonb_build_object(
          'inquiry_id', v_inq_rec.id::text,
          'property_id', v_inq_rec.property_id,
          'source', 'website_inquiry'
        ),
        v_inq_rec.created_at
      );
      v_inquiries_synced := v_inquiries_synced + 1;
    END IF;

    UPDATE public.customer_profiles
    SET last_activity_at = GREATEST(COALESCE(last_activity_at, v_inq_rec.created_at), v_inq_rec.created_at),
        updated_at = NOW()
    WHERE id = v_cid;
  END LOOP;

  -- B) Sync active/priority applications into customer_profiles (strictly read-only on public.applications!)
  FOR v_app_rec IN
    SELECT a.app_id, a.first_name, a.last_name, a.email, a.phone, a.property_id, a.property_address,
           a.status::text AS app_status, a.payment_status::text AS app_payment_status,
           a.created_at, a.updated_at
    FROM public.applications a
    WHERE a.status::text IN ('pending', 'approved')
      AND a.app_id IS NOT NULL
      AND COALESCE(lower(a.first_name), '') NOT IN ('e2e test', 'qa', 'admintest', 'choice')
      AND COALESCE(lower(a.email), '') NOT LIKE '%@example.com'
      AND COALESCE(lower(a.email), '') NOT LIKE 'ainteasy31+%'
      AND NOT EXISTS (
        SELECT 1 FROM public.customer_profiles cp
        WHERE cp.linked_app_id = a.app_id
      )
    ORDER BY
      CASE WHEN a.status::text = 'pending' AND a.payment_status::text = 'paid' THEN 0
           WHEN a.status::text = 'approved' THEN 1
           ELSE 2 END,
      a.created_at DESC
    LIMIT 60
  LOOP
    v_email := NULLIF(lower(trim(COALESCE(v_app_rec.email, ''))), '');
    v_phone_e164 := public._copilot_norm_phone(v_app_rec.phone);
    v_phone_last4 := CASE WHEN v_phone_e164 IS NOT NULL THEN right(v_phone_e164, 4) ELSE NULL END;
    v_cid := NULL;

    SELECT id INTO v_cid
    FROM public.customer_profiles
    WHERE (v_email IS NOT NULL AND email_lower = v_email)
       OR (v_phone_e164 IS NOT NULL AND phone_e164 = v_phone_e164)
    ORDER BY updated_at DESC
    LIMIT 1;

    IF v_cid IS NULL THEN
      INSERT INTO public.customer_profiles (
        full_name, alias, contact_info, email_lower, phone_e164, phone_last4,
        linked_app_id, linked_property_id, application_status, payment_status,
        source_channel, curation_stage, next_action, last_activity_at, created_at, updated_at
      )
      VALUES (
        NULLIF(trim(COALESCE(v_app_rec.first_name, '') || ' ' || COALESCE(v_app_rec.last_name, '')), ''),
        COALESCE(NULLIF(trim(COALESCE(v_app_rec.first_name, '')), ''), 'Applicant'),
        COALESCE(NULLIF(trim(COALESCE(v_app_rec.phone, '')), ''), v_email),
        v_email,
        v_phone_e164,
        v_phone_last4,
        v_app_rec.app_id,
        v_app_rec.property_id,
        v_app_rec.app_status,
        v_app_rec.app_payment_status,
        'application',
        CASE WHEN v_app_rec.app_payment_status = 'paid' THEN 'paid_review' ELSE 'applied' END,
        CASE WHEN v_app_rec.app_status = 'pending' AND v_app_rec.app_payment_status = 'paid' THEN 'Review paid application'
             WHEN v_app_rec.app_status = 'approved' THEN 'Coordinate lease / next steps'
             ELSE 'Follow up on pending application' END,
        COALESCE(v_app_rec.updated_at, v_app_rec.created_at),
        v_app_rec.created_at,
        NOW()
      )
      RETURNING id INTO v_cid;
      v_apps_synced := v_apps_synced + 1;
    ELSE
      UPDATE public.customer_profiles
      SET linked_app_id = COALESCE(linked_app_id, v_app_rec.app_id),
          linked_property_id = COALESCE(linked_property_id, v_app_rec.property_id),
          application_status = v_app_rec.app_status,
          payment_status = v_app_rec.app_payment_status,
          updated_at = NOW()
      WHERE id = v_cid;
    END IF;
  END LOOP;

  RETURN jsonb_build_object(
    'ok', true,
    'inquiries_synced', v_inquiries_synced,
    'apps_synced', v_apps_synced
  );
END;
$$;

GRANT EXECUTE ON FUNCTION public.copilot_sync_external_records() TO authenticated, service_role;

-- 3. Upgrade copilot_priority_snapshot to also include unread inquiry id & exact live counts
CREATE OR REPLACE FUNCTION public.copilot_priority_snapshot(p_limit INT DEFAULT 150)
RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_catalog
AS $$
DECLARE
  v_limit INT := LEAST(GREATEST(COALESCE(p_limit, 150), 10), 250);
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
      metadata AS message_meta,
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
      lm.message_status AS last_message_status,
      lm.message_at AS last_message_at,
      lm.message_meta->>'inquiry_id' AS last_inquiry_id,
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
      app.status::text AS app_status,
      app.payment_status::text AS app_payment_status,
      app.lease_status::text AS app_lease_status,
      app.holding_fee_requested AS app_holding_requested,
      app.holding_fee_paid AS app_holding_paid,
      app.property_address AS app_property_address,
      (lm.sender = 'customer' AND COALESCE(lm.message_status, 'received') <> 'dismissed') AS needs_reply,
      CASE
        WHEN lm.sender = 'customer' AND COALESCE(lm.message_status, 'received') <> 'dismissed' THEN 'needs_reply'
        WHEN lc.curation_status = 'pending_approval' THEN 'curation_ready'
        WHEN app.app_id IS NOT NULL AND COALESCE(app.payment_status::text, 'unpaid') = 'paid' AND COALESCE(app.status::text, 'pending') = 'pending' THEN 'paid_review'
        WHEN app.app_id IS NOT NULL AND app.status::text = 'approved' AND COALESCE(app.lease_status::text, '') IN ('', 'none', 'pending', 'sent') THEN 'lease_pending'
        WHEN app.app_id IS NOT NULL AND COALESCE(app.payment_status::text, 'unpaid') != 'paid' THEN 'app_unpaid'
        WHEN lc.curation_status = 'scraping' THEN 'scraping'
        WHEN lm.message_at IS NOT NULL AND lm.sender IN ('assistant', 'staff') AND lm.message_at < NOW() - INTERVAL '24 hours' AND COALESCE(app.status::text, '') NOT IN ('approved', 'denied', 'withdrawn') THEN 'follow_up'
        ELSE 'active'
      END AS workflow_stage,
      (
        CASE WHEN lm.sender = 'customer' AND COALESCE(lm.message_status, 'received') <> 'dismissed' THEN 55 ELSE 0 END +
        CASE WHEN lc.curation_status = 'pending_approval' THEN 35 ELSE 0 END +
        CASE WHEN app.app_id IS NOT NULL AND COALESCE(app.payment_status::text, 'unpaid') = 'paid' AND COALESCE(app.status::text, 'pending') = 'pending' THEN 45 ELSE 0 END +
        CASE WHEN app.app_id IS NOT NULL AND app.status::text = 'approved' AND COALESCE(app.lease_status::text, '') IN ('', 'none', 'pending', 'sent') THEN 38 ELSE 0 END +
        CASE WHEN app.app_id IS NOT NULL AND COALESCE(app.payment_status::text, 'unpaid') != 'paid' THEN 24 ELSE 0 END +
        CASE WHEN lc.curation_status = 'scraping' THEN 18 ELSE 0 END +
        CASE WHEN COALESCE(lm.message_at, cp.last_activity_at, cp.updated_at, cp.created_at) > NOW() - INTERVAL '24 hours' THEN 15
             WHEN COALESCE(lm.message_at, cp.last_activity_at, cp.updated_at, cp.created_at) > NOW() - INTERVAL '72 hours' THEN 8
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
