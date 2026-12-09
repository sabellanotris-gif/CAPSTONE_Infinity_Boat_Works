-- Auto-maintain updatedAt / updated_at columns.
--
-- The client (dashboard pages, customer pages) updates rows through PostgREST
-- and does not always send "updatedAt". Without a trigger the column keeps its
-- original value forever, which makes "last modified" misleading and breaks any
-- sorting/auditing that relies on it.
--
-- This migration adds a reusable trigger to every table that has an
-- updatedAt (camelCase) or updated_at (snake_case) column.
--
-- Run once in the Supabase SQL Editor.
-- Safe to re-run: functions are OR REPLACE and triggers are dropped first.

-- ===== camelCase: "updatedAt" =====
CREATE OR REPLACE FUNCTION public.set_updated_at_camel()
RETURNS TRIGGER
LANGUAGE plpgsql
AS $$
BEGIN
  NEW."updatedAt" := NOW();
  RETURN NEW;
END;
$$;

DROP TRIGGER IF EXISTS trg_set_updated_at ON public.boat_orders;
CREATE TRIGGER trg_set_updated_at
  BEFORE UPDATE ON public.boat_orders
  FOR EACH ROW EXECUTE FUNCTION public.set_updated_at_camel();

DROP TRIGGER IF EXISTS trg_set_updated_at ON public.dashboard_payments;
CREATE TRIGGER trg_set_updated_at
  BEFORE UPDATE ON public.dashboard_payments
  FOR EACH ROW EXECUTE FUNCTION public.set_updated_at_camel();

DROP TRIGGER IF EXISTS trg_set_updated_at ON public.inventory;
CREATE TRIGGER trg_set_updated_at
  BEFORE UPDATE ON public.inventory
  FOR EACH ROW EXECUTE FUNCTION public.set_updated_at_camel();

DROP TRIGGER IF EXISTS trg_set_updated_at ON public.project_tasks;
CREATE TRIGGER trg_set_updated_at
  BEFORE UPDATE ON public.project_tasks
  FOR EACH ROW EXECUTE FUNCTION public.set_updated_at_camel();

DROP TRIGGER IF EXISTS trg_set_updated_at ON public.project_workers;
CREATE TRIGGER trg_set_updated_at
  BEFORE UPDATE ON public.project_workers
  FOR EACH ROW EXECUTE FUNCTION public.set_updated_at_camel();

DROP TRIGGER IF EXISTS trg_set_updated_at ON public.workers;
CREATE TRIGGER trg_set_updated_at
  BEFORE UPDATE ON public.workers
  FOR EACH ROW EXECUTE FUNCTION public.set_updated_at_camel();

-- ===== snake_case: updated_at =====
CREATE OR REPLACE FUNCTION public.set_updated_at_snake()
RETURNS TRIGGER
LANGUAGE plpgsql
AS $$
BEGIN
  NEW.updated_at := NOW();
  RETURN NEW;
END;
$$;

DROP TRIGGER IF EXISTS trg_set_updated_at ON public.profiles;
CREATE TRIGGER trg_set_updated_at
  BEFORE UPDATE ON public.profiles
  FOR EACH ROW EXECUTE FUNCTION public.set_updated_at_snake();
