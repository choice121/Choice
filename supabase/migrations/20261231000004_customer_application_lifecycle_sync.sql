-- Migration: Customer Profile <-> Application / Email / Tour / Reservation Lifecycle Sync
ALTER TABLE public.customer_profiles
  ADD COLUMN IF NOT EXISTS linked_app_id text,
  ADD COLUMN IF NOT EXISTS linked_property_id text,
  ADD COLUMN IF NOT EXISTS holding_status text DEFAULT 'none',
  ADD COLUMN IF NOT EXISTS holding_amount numeric(10,2),
  ADD COLUMN IF NOT EXISTS credit_balance integer DEFAULT 0,
  ADD COLUMN IF NOT EXISTS tour_status text,
  ADD COLUMN IF NOT EXISTS tour_code text,
  ADD COLUMN IF NOT EXISTS tour_scheduled_at timestamptz,
  ADD COLUMN IF NOT EXISTS last_email_type text,
  ADD COLUMN IF NOT EXISTS last_email_at timestamptz;

CREATE INDEX IF NOT EXISTS idx_customer_profiles_linked_app_id
  ON public.customer_profiles (linked_app_id)
  WHERE linked_app_id IS NOT NULL;

CREATE INDEX IF NOT EXISTS idx_customer_profiles_contact_info_lower
  ON public.customer_profiles (lower(contact_info))
  WHERE contact_info IS NOT NULL;
