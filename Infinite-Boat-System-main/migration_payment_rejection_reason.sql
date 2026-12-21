-- Add rejection reason to dashboard_payments (used by admin payment reject).
-- Run this in Supabase SQL Editor.
ALTER TABLE public.dashboard_payments
  ADD COLUMN IF NOT EXISTS "rejectionReason" TEXT DEFAULT '';
