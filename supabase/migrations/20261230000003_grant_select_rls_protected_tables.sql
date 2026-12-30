-- Restore SELECT privileges to `authenticated` on RLS-protected tables that already
-- enforce is_admin() / user_belongs_to_app_ref(app_id) policies.
-- Fixes 403 permission-denied errors on payment_receipts in Admin Application Details
-- and related admin/tenant read panels.
GRANT SELECT ON public.payment_receipts TO authenticated;
GRANT SELECT ON public.application_payment_transactions TO authenticated;
GRANT SELECT ON public.property_reservations TO authenticated;
GRANT SELECT ON public.property_authorizations TO authenticated;
GRANT SELECT ON public.property_recovery_archive TO authenticated;
GRANT SELECT ON public.publishing_batches TO authenticated;
GRANT SELECT ON public.publishing_batch_properties TO authenticated;
