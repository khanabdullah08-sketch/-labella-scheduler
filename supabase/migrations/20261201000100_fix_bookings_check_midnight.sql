-- =====================================================================
-- Fix: "new row for relation "bookings" violates check constraint "bookings_check""
--
-- Root cause: migration 0003 declared an UNNAMED table-level check on bookings:
--     check (end_min > start_min and end_min <= 1440)
-- Postgres auto-names it "bookings_check" (the next unnamed one is "bookings_check1").
-- Migration 20261127000100 meant to relax the end-of-day limit to 1470 (12:30 AM) but dropped
-- "bookings_end_min_check" / "bookings_end_min", which never existed, so "bookings_check" (<= 1440)
-- is STILL enforced. Any booking that now ends after midnight (Change Duration, Change Therapy/Time,
-- or a branch whose hours run past 00:00) is rejected, including upgrades of already-paid bookings.
-- (Same family of bug as branches_check, fixed in 20261128000100.)
--
-- Safe to run on both databases: "if exists" everywhere; re-runnable.
-- Check the live definition first with:
--   select conname, pg_get_constraintdef(oid) from pg_constraint
--    where conrelid = 'public.bookings'::regclass and contype = 'c' order by conname;
-- =====================================================================
alter table public.bookings drop constraint if exists bookings_check;
alter table public.bookings drop constraint if exists bookings_end_after_start;
alter table public.bookings
  add constraint bookings_end_after_start
  check (end_min > start_min and end_min <= 1470);
-- bookings_check1 (kind <> 'hold' or token/expires_at present) and bookings_end_min_check (end_min <= 1470)
-- are intentionally left untouched.

-- =====================================================================
-- Fix: roster showed "0 of 40 registered" instead of rolling over yesterday's therapists.
-- Root cause: therapist_days.arrival_min was declared NOT NULL (0002), but the daily rollover inserts
-- therapists with arrival_min = NULL ("Not Arrived / Off Duty" until reception enters a time). The insert was
-- rejected and the error was ignored. NULL is already safe for the other checks
-- (arrival_min between 0 and 1440; therapist_days_shift_order is null-tolerant).
-- Idempotent: if you already ran the first half of this file, re-run just this statement.
-- =====================================================================
alter table public.therapist_days alter column arrival_min drop not null;
