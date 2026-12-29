-- Expanded Institutional Documents, Business Proofs, Situational Letters & Custom Executive Memos
-- 20261223000002_expanded_institutional_documents_and_custom_letters.sql

-- 1. Extend public.issued_documents with standalone property/recipient context & expanded doc_kind CHECK
ALTER TABLE public.issued_documents
  ADD COLUMN IF NOT EXISTS property_id TEXT REFERENCES public.properties(id) ON DELETE SET NULL,
  ADD COLUMN IF NOT EXISTS recipient_name TEXT,
  ADD COLUMN IF NOT EXISTS recipient_email TEXT,
  ADD COLUMN IF NOT EXISTS property_address TEXT,
  ADD COLUMN IF NOT EXISTS voided_at TIMESTAMPTZ,
  ADD COLUMN IF NOT EXISTS voided_by TEXT,
  ADD COLUMN IF NOT EXISTS void_reason TEXT;

CREATE INDEX IF NOT EXISTS idx_issued_documents_property_issued
  ON public.issued_documents (property_id, issued_at DESC);

CREATE INDEX IF NOT EXISTS idx_issued_documents_status_issued
  ON public.issued_documents (status, issued_at DESC);

ALTER TABLE public.issued_documents
  DROP CONSTRAINT IF EXISTS issued_documents_doc_kind_check;

ALTER TABLE public.issued_documents
  ADD CONSTRAINT issued_documents_doc_kind_check
  CHECK (doc_kind = ANY (ARRAY[
    -- Core & lifecycle PDFs
    'payment_receipt'::text,
    'holding_agreement'::text,
    'approval_letter'::text,
    'conditional_approval'::text,
    'move_in_statement'::text,
    'welcome_packet'::text,
    'executed_lease'::text,
    'inspection_movein'::text,
    'inspection_midterm'::text,
    'inspection_moveout'::text,
    'deposit_accounting'::text,
    'adverse_action_notice'::text,
    'application_credit_cert'::text,
    'renewal_offer'::text,
    'late_rent_notice'::text,
    'pay_or_quit'::text,
    'notice_of_entry'::text,
    'lease_amendment_summary'::text,
    'landlord_authorization'::text,
    'landlord_statement'::text,
    -- Section 1: Third-party tenant proofs & reference letters
    'residency_verification'::text,
    'rental_verification_vor'::text,
    'zero_balance_clearance'::text,
    -- Section 2: Situational admin-issued agreements & notices
    'payment_arrangement'::text,
    'holding_refund_release'::text,
    'key_surrender_receipt'::text,
    'early_termination_release'::text,
    'lease_violation_notice'::text,
    'violation_cleared_memo'::text,
    'vacate_acknowledgment'::text,
    -- Section 3: Anti-scam, landlord & company legitimacy credentials
    'property_representation'::text,
    'payment_authorization_memo'::text,
    'landlord_annual_summary'::text,
    'maintenance_work_order'::text,
    -- Section 4: Custom situational official letter / memo
    'custom_official_letter'::text
  ]));

-- 2. Refresh RLS policies so internal landlord-only annual summaries stay restricted from tenant SELECT
DROP POLICY IF EXISTS "issued_documents_tenant_select" ON public.issued_documents;
CREATE POLICY "issued_documents_tenant_select"
  ON public.issued_documents
  FOR SELECT
  TO authenticated
  USING (
    doc_kind NOT IN ('landlord_authorization', 'landlord_statement', 'landlord_annual_summary')
    AND app_id IS NOT NULL
    AND EXISTS (
      SELECT 1
      FROM public.applications a
      WHERE a.app_id = issued_documents.app_id
        AND (
          a.applicant_user_id = auth.uid()
          OR (
            NULLIF(lower(btrim(COALESCE(public.current_confirmed_email(), auth.email(), ''))), '') IS NOT NULL
            AND (
              lower(COALESCE(a.email, '')) = lower(btrim(COALESCE(public.current_confirmed_email(), auth.email(), '')))
              OR lower(COALESCE(a.co_applicant_email, '')) = lower(btrim(COALESCE(public.current_confirmed_email(), auth.email(), '')))
              OR EXISTS (
                SELECT 1 FROM public.application_applicants aa
                WHERE aa.application_id = a.id
                  AND lower(COALESCE(aa.email, '')) = lower(btrim(COALESCE(public.current_confirmed_email(), auth.email(), '')))
              )
              OR EXISTS (
                SELECT 1 FROM public.co_applicants ca
                WHERE ca.app_id = a.app_id
                  AND lower(COALESCE(ca.email, '')) = lower(btrim(COALESCE(public.current_confirmed_email(), auth.email(), '')))
              )
            )
          )
        )
    )
  );

DROP POLICY IF EXISTS "issued_documents_landlord_select" ON public.issued_documents;
CREATE POLICY "issued_documents_landlord_select"
  ON public.issued_documents
  FOR SELECT
  TO authenticated
  USING (
    (
      landlord_id IS NOT NULL
      AND EXISTS (
        SELECT 1 FROM public.landlords l
        WHERE l.id = issued_documents.landlord_id
          AND l.user_id = auth.uid()
      )
    )
    OR (
      property_id IS NOT NULL
      AND EXISTS (
        SELECT 1 FROM public.properties p
        JOIN public.landlords l ON l.id = p.landlord_id
        WHERE p.id = issued_documents.property_id
          AND l.user_id = auth.uid()
      )
    )
    OR (
      app_id IS NOT NULL
      AND EXISTS (
        SELECT 1
        FROM public.applications a
        JOIN public.properties p ON p.id = a.property_id
        JOIN public.landlords l ON l.id = p.landlord_id
        WHERE a.app_id = issued_documents.app_id
          AND l.user_id = auth.uid()
      )
    )
  );

-- 3. Update public.tenant_portal_state(text) to exclude landlord_annual_summary alongside other landlord-only docs
CREATE OR REPLACE FUNCTION public.tenant_portal_state(p_app_id text)
 RETURNS jsonb
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO 'public', 'auth'
AS $function$
DECLARE
  v_uid              uuid := auth.uid();
  v_email            text := NULLIF(lower(btrim(COALESCE(public.current_confirmed_email(), auth.email(), ''))), '');
  v_app              public.applications%ROWTYPE;
  v_property         jsonb;
  v_cover_photo      jsonb;
  v_documents        jsonb;
  v_issued_documents jsonb;
  v_amendments       jsonb;
  v_receipts         jsonb;
  v_transactions     jsonb;
  v_reservation      jsonb;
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
           'created_at', la.created_at,
           'effective_at', la.effective_at,
           'reason', la.reason,
           'status', la.status,
           'tenant_signed_at', la.tenant_signed_at,
           'landlord_signed_at', la.landlord_signed_at
         ) ORDER BY la.created_at DESC), '[]'::jsonb)
    INTO v_amendments
  FROM public.lease_amendments la
  WHERE la.application_id = v_app.id;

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
