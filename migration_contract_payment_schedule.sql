-- ============================================================
-- Contract module additions:
-- 1) adminSignature - admin/company representative signature
-- 2) contractStatus   - 'Pending' -> 'Approved' once the signed
--                        contract has been reviewed and approved
-- 3) paymentSchedule  - installment payment schedule (JSONB)
--    phases: phase, percentage, amount, dueDate, status,
--    unlockedAt, paidAt, reminderSentAt, dueNoticeSentAt
-- ============================================================

ALTER TABLE public.boat_orders
  ADD COLUMN IF NOT EXISTS "adminSignature" TEXT DEFAULT '';

ALTER TABLE public.boat_orders
  ADD COLUMN IF NOT EXISTS "contractStatus" TEXT DEFAULT 'Pending';

ALTER TABLE public.boat_orders
  ADD COLUMN IF NOT EXISTS "paymentSchedule" JSONB DEFAULT '{}';

ALTER TABLE public.boat_orders
  ADD COLUMN IF NOT EXISTS "paymentScheduleLog" JSONB DEFAULT '[]';

-- Notify PostgREST/Supabase to pick up the new column immediately.
NOTIFY pgrst, 'reload schema';
