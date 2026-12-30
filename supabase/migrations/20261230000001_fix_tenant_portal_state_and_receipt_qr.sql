-- Fix 1: Repair public.tenant_portal_state(text) which crashed with 42703
-- because it referenced nonexistent lease_amendments columns
-- (la.effective_at, la.reason, la.tenant_signed_at, la.landlord_signed_at, la.application_id).
CREATE OR REPLACE FUNCTION public.tenant_portal_state(p_app_id text)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
DECLARE
  v_uid               UUID := auth.uid();
  v_email             TEXT := NULLIF(lower(btrim(COALESCE(current_confirmed_email(), auth.email(), ''))), '');
  v_app               public.applications%ROWTYPE;
  v_property          JSONB := NULL;
  v_cover_photo       JSONB := NULL;
  v_documents         JSONB := '[]'::jsonb;
  v_issued_documents  JSONB := '[]'::jsonb;
  v_amendments        JSONB := '[]'::jsonb;
  v_receipts          JSONB := '[]'::jsonb;
  v_transactions      JSONB := '[]'::jsonb;
  v_reservation       JSONB := NULL;
BEGIN
  IF v_uid IS NULL AND v_email IS NULL THEN
    RETURN jsonb_build_object('success', false, 'error', 'Not authenticated');
  END IF;

  SELECT a.* INTO v_app
  FROM public.applications a
  WHERE (a.id::text = p_app_id OR a.app_id = p_app_id)
    AND (
      (v_uid IS NOT NULL AND a.applicant_user_id = v_uid)
      OR (
        v_email IS NOT NULL
        AND (
          lower(COALESCE(a.email, '')) = v_email
          OR lower(COALESCE(a.co_applicant_email, '')) = v_email
          OR EXISTS (
            SELECT 1 FROM public.application_applicants aa
            WHERE aa.application_id = a.id
              AND lower(COALESCE(aa.email, '')) = v_email
          )
          OR EXISTS (
            SELECT 1 FROM public.co_applicants ca
            WHERE ca.app_id = a.app_id
              AND lower(COALESCE(ca.email, '')) = v_email
          )
        )
      )
    )
  LIMIT 1;

  IF NOT FOUND THEN
    RETURN jsonb_build_object('success', false, 'error', 'Application not found');
  END IF;

  IF v_app.property_id IS NOT NULL THEN
    SELECT jsonb_build_object(
      'id', p.id,
      'address', p.address,
      'city', p.city,
      'state', p.state,
      'zip', p.zip,
      'bedrooms', p.bedrooms,
      'bathrooms', p.bathrooms,
      'property_type', p.property_type,
      'default_reservation_amount', p.default_reservation_amount,
      'reservation_terms_notes', p.reservation_terms_notes
    )
    INTO v_property
    FROM public.properties p
    WHERE p.id = v_app.property_id
    LIMIT 1;

    SELECT jsonb_build_object('url', pp.url)
    INTO v_cover_photo
    FROM public.property_photos pp
    WHERE pp.property_id = v_app.property_id
    ORDER BY pp.display_order ASC NULLS LAST
    LIMIT 1;
  END IF;

  SELECT COALESCE(jsonb_agg(jsonb_build_object(
           'id', d.id,
           'app_id', d.app_id,
           'applicant_id', d.applicant_id,
           'bucket', d.bucket,
           'storage_path', d.storage_path,
           'original_file_name', d.original_file_name,
           'doc_type', d.doc_type,
           'review_status', d.review_status,
           'review_notes', d.review_notes,
           'uploaded_by_email', d.uploaded_by_email,
           'created_at', d.created_at
         ) ORDER BY d.created_at DESC), '[]'::jsonb)
    INTO v_documents
  FROM public.application_documents d
  WHERE d.app_id = v_app.app_id;

  SELECT COALESCE(jsonb_agg(jsonb_build_object(
           'id', doc.id,
           'app_id', doc.app_id,
           'lease_id', doc.lease_id,
           'doc_kind', doc.doc_kind,
           'notice_subtype', doc.notice_subtype,
           'doc_number', doc.doc_number,
           'title', doc.title,
           'locale', doc.locale,
           'storage_bucket', doc.storage_bucket,
           'storage_path', doc.storage_path,
           'sha256', doc.sha256,
           'size_bytes', doc.size_bytes,
           'qr_verify_token', doc.qr_verify_token,
           'status', doc.status,
           'summary', doc.summary,
           'issued_at', doc.issued_at
         ) ORDER BY doc.issued_at DESC), '[]'::jsonb)
    INTO v_issued_documents
  FROM public.issued_documents doc
  WHERE doc.app_id = v_app.app_id
    AND doc.status = 'issued'
    AND doc.doc_kind NOT IN ('landlord_authorization', 'landlord_statement', 'landlord_annual_summary');

  SELECT COALESCE(jsonb_agg(jsonb_build_object(
           'id', la.id,
           'app_id', la.app_id,
           'kind', la.kind,
           'title', la.title,
           'reason', COALESCE(la.title, la.kind),
           'created_at', la.created_at,
           'sent_at', la.sent_at,
           'signed_at', la.signed_at,
           'tenant_signed_at', la.signed_at,
           'status', la.status
         ) ORDER BY la.created_at DESC), '[]'::jsonb)
    INTO v_amendments
  FROM public.lease_amendments la
  WHERE la.app_id = v_app.app_id;

  SELECT COALESCE(jsonb_agg(jsonb_build_object(
           'id', pr.id,
           'app_id', pr.app_id,
           'applicant_id', pr.applicant_id,
           'receipt_type', pr.receipt_type,
           'receipt_number', pr.receipt_number,
           'amount', pr.amount,
           'currency', pr.currency,
           'payment_method', pr.payment_method,
           'transaction_ref', pr.transaction_ref,
           'paid_at', pr.paid_at,
           'issued_at', pr.issued_at,
           'status', pr.status,
           'fee_breakdown', pr.fee_breakdown,
           'notes', pr.notes,
           'qr_verify_token', pr.qr_verify_token,
           'metadata', pr.metadata
         ) ORDER BY COALESCE(pr.issued_at, pr.paid_at) DESC), '[]'::jsonb)
    INTO v_receipts
  FROM public.payment_receipts pr
  WHERE pr.app_id = v_app.app_id
    AND pr.status IN ('issued', 'active');

  SELECT COALESCE(jsonb_agg(jsonb_build_object(
           'id', tx.id,
           'applicant_id', tx.applicant_id,
           'payer_name', tx.payer_name,
           'transaction_ref', tx.transaction_ref,
           'provider', tx.provider,
           'state', tx.state,
           'amount', tx.amount,
           'currency', tx.currency,
           'card_brand', tx.card_brand,
           'card_last4', tx.card_last4,
           'failure_code', tx.failure_code,
           'failure_reason', tx.failure_reason,
           'attempt_number', tx.attempt_number,
           'created_at', tx.created_at
         ) ORDER BY tx.created_at DESC), '[]'::jsonb)
    INTO v_transactions
  FROM public.application_payment_transactions tx
  WHERE tx.app_id = v_app.app_id;

  SELECT jsonb_build_object(
    'id', r.id,
    'status', r.status,
    'amount', r.amount,
    'credit_amount', r.credit_amount,
    'payment_due_at', r.payment_due_at,
    'holding_period_hours', r.holding_period_hours,
    'viewing_period_hours', r.viewing_period_hours,
    'hold_expires_at', r.hold_expires_at,
    'viewing_deadline_at', r.viewing_deadline_at,
    'viewing_status', r.viewing_status,
    'viewing_scheduled_at', r.viewing_scheduled_at,
    'payment_verified_at', r.payment_verified_at,
    'payment_instructions', r.payment_instructions,
    'refund_policy', r.refund_policy,
    'cancellation_terms', r.cancellation_terms,
    'expiration_policy', r.expiration_policy,
    'refund_status', r.refund_status,
    'updated_at', r.updated_at
  ) INTO v_reservation
  FROM public.property_reservations r
  WHERE r.app_id = v_app.app_id
  ORDER BY r.created_at DESC
  LIMIT 1;

  RETURN jsonb_build_object(
    'success', true,
    'app', (to_jsonb(v_app) - 'ssn' - 'co_applicant_ssn' - 'lease_ip_address'),
    'property', v_property,
    'cover_photo', v_cover_photo,
    'documents', v_documents,
    'issued_documents', v_issued_documents,
    'application_id', v_app.id,
    'status', v_app.status,
    'property_id', v_app.property_id,
    'lease_executed_at', COALESCE(v_app.management_cosigned_at, v_app.lease_signed_date),
    'household_payment_mode', COALESCE(v_app.household_payment_mode, 'centralized'),
    'application_payment_state', v_app.application_payment_state,
    'additional_info_note', v_app.additional_info_note,
    'payment_amount_collected', v_app.payment_amount_collected,
    'amendments', v_amendments,
    'receipts', v_receipts,
    'transactions', v_transactions,
    'reservation', v_reservation
  );
END;
$function$;

-- Fix 2: Grant SELECT to authenticated on tenant-scoped tables that already
-- enforce row-level security (eliminates 403s on portal fallback reads).
GRANT SELECT ON public.application_credits TO authenticated;
GRANT SELECT ON public.issued_documents TO authenticated;
GRANT SELECT ON public.application_applicants TO authenticated;

-- Fix 3: Backfill missing qr_verify_token on existing payment_receipts so
-- every historical receipt displays its verifiable QR/seal link.
UPDATE public.payment_receipts
   SET qr_verify_token = rtrim(replace(replace(encode(gen_random_bytes(16), 'base64'), '+', '-'), '/', '_'), '=')
 WHERE qr_verify_token IS NULL;
