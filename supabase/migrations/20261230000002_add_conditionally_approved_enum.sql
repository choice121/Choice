-- Ensure public.application_status enum includes 'conditionally_approved'
-- (20261221000001 added conditional_approval_note but omitted the enum value).
ALTER TYPE public.application_status ADD VALUE IF NOT EXISTS 'conditionally_approved';
