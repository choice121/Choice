-- Choice Properties — Solo Operator Approval Queues, Move-In Windows, Favorites & Availability Indexing
-- Safe, additive-only migration (no destructive table/row drops).

-- 1. Extend customer_profiles for move-in timeline & CSR approval queue tracking
ALTER TABLE public.customer_profiles
  ADD COLUMN IF NOT EXISTS target_move_in_date date,
  ADD COLUMN IF NOT EXISTS move_in_window text,
  ADD COLUMN IF NOT EXISTS curation_stage text DEFAULT 'new_lead',
  ADD COLUMN IF NOT EXISTS client_cue text DEFAULT 'default',
  ADD COLUMN IF NOT EXISTS source_channel text DEFAULT 'google_voice',
  ADD COLUMN IF NOT EXISTS external_thread_key text;

CREATE INDEX IF NOT EXISTS idx_customer_profiles_curation_stage
  ON public.customer_profiles (curation_stage, last_activity_at DESC);

CREATE INDEX IF NOT EXISTS idx_customer_profiles_move_in_date
  ON public.customer_profiles (target_move_in_date)
  WHERE target_move_in_date IS NOT NULL;

CREATE UNIQUE INDEX IF NOT EXISTS idx_customer_profiles_external_thread_key
  ON public.customer_profiles (external_thread_key)
  WHERE external_thread_key IS NOT NULL;

-- 2. Extend inquiries cleanly so external Google Voice / Email forwards dedup and link to customer_profiles
ALTER TABLE public.inquiries
  ADD COLUMN IF NOT EXISTS customer_id uuid REFERENCES public.customer_profiles(id) ON DELETE SET NULL,
  ADD COLUMN IF NOT EXISTS source_channel text DEFAULT 'website',
  ADD COLUMN IF NOT EXISTS external_message_id text;

CREATE UNIQUE INDEX IF NOT EXISTS idx_inquiries_external_message_id
  ON public.inquiries (external_message_id)
  WHERE external_message_id IS NOT NULL;

-- 3. Extend property_shares for client favorite selections (without applying multiple times)
ALTER TABLE public.property_shares
  ADD COLUMN IF NOT EXISTS client_favorites jsonb DEFAULT '[]'::jsonb,
  ADD COLUMN IF NOT EXISTS favorites_updated_at timestamptz;

-- 4. Approval Queue for staged client curations (pending_strategy | scraping | pending_approval | approved_sent | scheduled_future | dismissed)
CREATE TABLE IF NOT EXISTS public.client_curation_queue (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  customer_id uuid REFERENCES public.customer_profiles(id) ON DELETE SET NULL,
  status text NOT NULL DEFAULT 'pending_approval',
  target_city text,
  target_state text,
  target_beds integer,
  target_baths numeric,
  property_types text[],
  client_cue text DEFAULT 'default',
  target_move_in_date date,
  move_in_window text,
  scrape_min_rent integer,
  scrape_max_rent integer,
  publish_min_rent integer,
  publish_max_rent integer,
  pricing_method text DEFAULT 'none',
  target_count integer DEFAULT 12,
  verified_available_count integer DEFAULT 0,
  retired_off_market_count integer DEFAULT 0,
  newly_scraped_count integer DEFAULT 0,
  candidate_property_ids text[] DEFAULT '{}',
  excluded_conflicts jsonb DEFAULT '[]'::jsonb,
  share_id uuid REFERENCES public.property_shares(id) ON DELETE SET NULL,
  share_token text,
  share_url text,
  draft_client_message text,
  strategy_summary jsonb DEFAULT '{}'::jsonb,
  batch_id text,
  run_due_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  approved_at timestamptz
);

CREATE INDEX IF NOT EXISTS idx_client_curation_queue_status_created
  ON public.client_curation_queue (status, created_at DESC);

CREATE INDEX IF NOT EXISTS idx_client_curation_queue_customer
  ON public.client_curation_queue (customer_id, created_at DESC);

CREATE INDEX IF NOT EXISTS idx_client_curation_queue_share
  ON public.client_curation_queue (share_id)
  WHERE share_id IS NOT NULL;

ALTER TABLE public.client_curation_queue ENABLE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS "Admins manage client_curation_queue" ON public.client_curation_queue;
CREATE POLICY "Admins manage client_curation_queue"
  ON public.client_curation_queue
  FOR ALL
  TO authenticated
  USING (EXISTS (SELECT 1 FROM public.admin_roles ar WHERE ar.user_id = auth.uid()))
  WITH CHECK (EXISTS (SELECT 1 FROM public.admin_roles ar WHERE ar.user_id = auth.uid()));
