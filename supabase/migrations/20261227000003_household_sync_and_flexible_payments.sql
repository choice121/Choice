-- Choice Properties: Bidirectional Household Application Sync & Flexible Payment Coordination
-- 20261227000003_household_sync_and_flexible_payments.sql

-- 1. Live multi-applicant pre-submission session coordinator
CREATE TABLE IF NOT EXISTS public.household_sync_sessions (
  id                       uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  draft_session_id         text NOT NULL UNIQUE,
  property_id              text,
  property_address         text,
  share_token              text,
  preferred_language       text NOT NULL DEFAULT 'en',
  primary_first_name       text,
  primary_last_name        text,
  primary_email            text,
  primary_phone            text,
  primary_status           text NOT NULL DEFAULT 'editing'
                           CHECK (primary_status IN ('editing', 'ready_locked', 'submitting', 'submitted')),
  primary_payload          jsonb,
  primary_locked_at        timestamptz,
  household_payment_mode   text NOT NULL DEFAULT 'centralized'
                           CHECK (household_payment_mode IN ('centralized', 'split', 'member_covered')),
  fee_payer_uid            text NOT NULL DEFAULT 'primary',
  submitted_app_id         text,
  submitted_application_id uuid,
  submitted_portal_url     text,
  submitted_at             timestamptz,
  expires_at               timestamptz NOT NULL DEFAULT (now() + interval '14 days'),
  created_at               timestamptz NOT NULL DEFAULT now(),
  updated_at               timestamptz NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS idx_household_sync_sessions_draft_id
  ON public.household_sync_sessions (draft_session_id);
CREATE INDEX IF NOT EXISTS idx_household_sync_sessions_expires_at
  ON public.household_sync_sessions (expires_at);

ALTER TABLE public.household_sync_sessions ENABLE ROW LEVEL SECURITY;

-- 2. Household member invite & self-completion staging records
CREATE TABLE IF NOT EXISTS public.household_sync_members (
  id                   uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  session_id           uuid NOT NULL REFERENCES public.household_sync_sessions(id) ON DELETE CASCADE,
  member_uid           text NOT NULL,
  member_index         smallint NOT NULL DEFAULT 1,
  role                 text NOT NULL DEFAULT 'Co-Applicant',
  applicant_type       text NOT NULL DEFAULT 'co_applicant'
                       CHECK (applicant_type IN ('co_applicant', 'guarantor', 'co_signer')),
  submission_method    text NOT NULL DEFAULT 'primary_completed'
                       CHECK (submission_method IN ('primary_completed', 'invited')),
  first_name           text,
  last_name            text,
  email                text,
  phone                text,
  status               text NOT NULL DEFAULT 'invited'
                       CHECK (status IN ('draft', 'invited', 'completed', 'revoked')),
  invite_token_hash    text UNIQUE,
  invite_token_enc     text,
  member_payload       jsonb,
  ssn_mode             text,
  ssn_last4            text,
  payment_preferences  jsonb,
  screening_consent    boolean NOT NULL DEFAULT false,
  consent_version      text,
  consent_ip           text,
  consent_user_agent   text,
  completed_at         timestamptz,
  created_at           timestamptz NOT NULL DEFAULT now(),
  updated_at           timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT uq_household_sync_member_uid UNIQUE (session_id, member_uid)
);

CREATE INDEX IF NOT EXISTS idx_household_sync_members_session
  ON public.household_sync_members (session_id, member_index);
CREATE INDEX IF NOT EXISTS idx_household_sync_members_token_hash
  ON public.household_sync_members (invite_token_hash)
  WHERE invite_token_hash IS NOT NULL;

ALTER TABLE public.household_sync_members ENABLE ROW LEVEL SECURITY;

-- 3. Pre-submission staged documents for Primary (locked) and Invited Members
CREATE TABLE IF NOT EXISTS public.household_sync_documents (
  id                 uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  session_id         uuid NOT NULL REFERENCES public.household_sync_sessions(id) ON DELETE CASCADE,
  member_uid         text NOT NULL,
  bucket             text NOT NULL DEFAULT 'application-docs',
  storage_path       text NOT NULL,
  original_file_name text NOT NULL,
  mime_type          text NOT NULL,
  file_size_bytes    integer,
  doc_type           text NOT NULL DEFAULT 'applicant_upload',
  doc_side           text,
  status             text NOT NULL DEFAULT 'pending_upload'
                     CHECK (status IN ('pending_upload', 'uploaded')),
  uploaded_by_email  text,
  created_at         timestamptz NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS idx_household_sync_docs_session_member
  ON public.household_sync_documents (session_id, member_uid, status);

ALTER TABLE public.household_sync_documents ENABLE ROW LEVEL SECURITY;

-- 4. Track designated payer & per-applicant backup payment preferences cleanly
ALTER TABLE public.applications
  ADD COLUMN IF NOT EXISTS fee_payer_role  text,
  ADD COLUMN IF NOT EXISTS fee_payer_name  text,
  ADD COLUMN IF NOT EXISTS fee_payer_email text;

ALTER TABLE public.application_applicants
  ADD COLUMN IF NOT EXISTS alternative_payment_method   text,
  ADD COLUMN IF NOT EXISTS third_choice_payment_method  text,
  ADD COLUMN IF NOT EXISTS member_uid                   text;

-- Ensure household_payment_mode accepts 'centralized', 'split', and 'member_covered'
DO $$
DECLARE
  c record;
BEGIN
  FOR c IN
    SELECT conname
    FROM pg_constraint
    WHERE conrelid = 'public.applications'::regclass
      AND contype = 'c'
      AND pg_get_constraintdef(oid) ILIKE '%household_payment_mode%'
  LOOP
    EXECUTE format('ALTER TABLE public.applications DROP CONSTRAINT %I', c.conname);
  END LOOP;
  ALTER TABLE public.applications
    ADD CONSTRAINT applications_household_payment_mode_check
    CHECK (household_payment_mode IS NULL OR household_payment_mode IN ('centralized', 'split', 'member_covered'));
EXCEPTION WHEN others THEN
  RAISE NOTICE 'household_payment_mode constraint check skipped: %', SQLERRM;
END $$;
