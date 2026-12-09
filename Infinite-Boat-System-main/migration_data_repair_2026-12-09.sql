-- Data repairs applied to the live database on 2026-12-09.
--
-- These statements backfill/correct existing rows that were created before the
-- corresponding bugs were fixed in the application code:
--   1. Orders created without a "userId" (invisible to the customer under RLS).
--   2. Order whose "previousStatus" was overwritten with a cancellation status.
--
-- The live data was already repaired via the service-role client. This file
-- documents the same operations in SQL and is safe to re-run (each statement
-- only touches rows that still need fixing).
--
-- Run once in the Supabase SQL Editor.

-- ===== 1) Backfill boat_orders.userId from the matching profile email =====
-- Only rows that currently have no userId are touched. Email matching is
-- case-insensitive and trimmed to tolerate stored formatting differences.
UPDATE public.boat_orders o
SET "userId" = p.id,
    "updatedAt" = NOW()
FROM public.profiles p
WHERE o."userId" IS NULL
  AND LOWER(TRIM(o."customerEmail")) = LOWER(TRIM(p.email));

-- ===== 2) Repair corrupted previousStatus =====
-- The old customer cancellation flow saved the *request* status as the
-- previous status, so rejecting a cancellation restored the wrong value.
-- The only status a cancellation can be requested from is "Approved", so any
-- order whose stored previousStatus is itself a cancellation status is reset.
UPDATE public.boat_orders
SET "previousStatus" = 'Approved',
    "updatedAt" = NOW()
WHERE "previousStatus" IN ('Cancellation Requested', 'Cancelled');

-- ===== 3) Duplicate inventory rows =====
-- Resolved one-off in the live database by keeping the most recently updated
-- row for each duplicate name, summing the stock of the duplicates into it,
-- then deleting the extra rows. It is intentionally not scripted here as a
-- generic statement because "sum stock" must not run twice (it would inflate
-- stock). The affected items were:
--   Stainless Steel Rails (18 + 18 -> 36)
--   Boat Seats            (78 + 56 -> 134)
--   Fiberglass Sheet      ( 4 +  8 -> 12)
--   Fiberglass Resin      (11 +  1 -> 12)
--   Engine Parts          (12 +  8 -> 20)
--   Marine Paint          (95 + 13 -> 108)
-- A pre-merge backup was written to backups/inventory_pre_repair_*.json.
