-- Resolve PGRST203 overload ambiguity on public.pipeline_publish.
-- The 3-arg function public.pipeline_publish(p_id, p_landlord_id, p_status) is the canonical
-- single-listing publisher (supports lease_terms, structural_details, location_details,
-- amenities, active, and private_placement). Rename the 4-arg multi-unit inventory wrapper
-- so PostgREST resolves pipeline_publish(...) unambiguously without losing its logic.
DO $$
BEGIN
  IF EXISTS (
    SELECT 1
    FROM pg_proc p
    JOIN pg_namespace n ON n.oid = p.pronamespace
    WHERE n.nspname = 'public'
      AND p.proname = 'pipeline_publish'
      AND pg_get_function_identity_arguments(p.oid) = 'p_id text, p_landlord_id uuid, p_status text, p_inventory_reviewed boolean'
  ) THEN
    ALTER FUNCTION public.pipeline_publish(text, uuid, text, boolean)
      RENAME TO pipeline_publish_with_inventory_review;
  END IF;
END $$;

NOTIFY pgrst, 'reload schema';
