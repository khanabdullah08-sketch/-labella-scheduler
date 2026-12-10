-- ======================================================================
-- ROLLBACK for supabase/migrations/20261211000100_biometric_attendance.sql
--
-- Removes fingerprint attendance completely. The scheduler keeps working exactly as before:
-- roster rows already created by scans stay (they are ordinary arrival / shift-end values) and
-- manual login / logout continue unchanged. The punch audit history is DELETED by this script:
-- export it first if it must be kept, e.g.
--   copy (select * from public.biometric_punches) to stdout with csv header;   -- or Table editor -> Export
--
-- Faster, non-destructive alternative: switch every branch off instead of rolling back:
--   update public.biometric_settings set enabled = false;
-- ======================================================================

drop trigger if exists therapist_days_biometric_manual_ins on public.therapist_days;
drop trigger if exists therapist_days_biometric_manual_upd on public.therapist_days;

drop function if exists public.biometric_checkin(text, text, text, text, timestamptz);
drop function if exists public.biometric_report_health(text, text, text, jsonb);
drop function if exists public.biometric_set_branch(text, boolean, text);
drop function if exists public.biometric_link(text, text, uuid, text);
drop function if exists public.biometric_unlink(text, text, text);
drop function if exists public.biometric_branch_status(text, int, text);
drop function if exists public.biometric_register_device(text, text, text, text);
drop function if exists public.biometric_set_device_secret(text, text);
drop function if exists public.biometric_retire_device(text);
drop function if exists private.biometric_note_manual();
drop function if exists private.biometric_device(text, text);
drop function if exists private.biometric_branch(text, text);

drop table if exists public.biometric_device_health;
drop table if exists public.biometric_audit;
drop table if exists public.biometric_day_state;
drop table if exists public.biometric_punches;
drop table if exists public.biometric_links;
drop table if exists public.biometric_devices;
drop table if exists public.biometric_settings;

-- Realtime for therapist_days is left in place on purpose: removing it would stop live roster updates
-- that other features may rely on. To remove it as well:
--   alter publication supabase_realtime drop table public.therapist_days;
