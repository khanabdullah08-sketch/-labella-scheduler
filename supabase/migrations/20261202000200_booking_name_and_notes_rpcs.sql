-- =====================================================================
-- Staff sessions may only UPDATE public.bookings.status directly (0008). Two console features still wrote other
-- columns with a direct UPDATE and were therefore denied ("permission denied for table bookings"):
--   * inline guest-name edit (Day View table)            -> update_booking_guest_name
--   * Billing: split-payment tag [[SP:..]] / clearing the partial-payment tag [[PAID:..]] in notes -> update_booking_notes
-- Same authorization pattern as mark_booking_upgrade_pending / update_booking_billing: logged-in staff (auth.uid()),
-- booking found, private.staff_ok(tenant, branch). Idempotent (create or replace; grants re-applied).
-- Returns: ok | no_booking | invalid
-- =====================================================================
create or replace function public.update_booking_guest_name(
  p_booking_id uuid,
  p_name       text
)
returns text
language plpgsql security definer
set search_path = public, pg_temp
as $$
declare b public.bookings%rowtype; v_name text := trim(coalesce(p_name, ''));
begin
  if auth.uid() is null then return 'no_booking'; end if;
  select * into b from public.bookings where id = p_booking_id and kind = 'booking' for update;
  if not found or not private.staff_ok(b.tenant_id, b.branch_id) then return 'no_booking'; end if;
  if v_name = '' or length(v_name) > 100 then return 'invalid'; end if;
  update public.bookings set name = v_name where id = p_booking_id;
  return 'ok';
end $$;

create or replace function public.update_booking_notes(
  p_booking_id uuid,
  p_notes      text
)
returns text
language plpgsql security definer
set search_path = public, pg_temp
as $$
declare b public.bookings%rowtype; v_notes text := coalesce(nullif(trim(coalesce(p_notes, '')), ''), 'None');
begin
  if auth.uid() is null then return 'no_booking'; end if;
  select * into b from public.bookings where id = p_booking_id and kind = 'booking' for update;
  if not found or not private.staff_ok(b.tenant_id, b.branch_id) then return 'no_booking'; end if;
  if length(v_notes) > 2000 then return 'invalid'; end if;
  update public.bookings set notes = v_notes where id = p_booking_id;
  return 'ok';
end $$;

revoke all on function public.update_booking_guest_name(uuid, text) from public, anon;
revoke all on function public.update_booking_notes(uuid, text)      from public, anon;
grant execute on function public.update_booking_guest_name(uuid, text) to authenticated;
grant execute on function public.update_booking_notes(uuid, text)      to authenticated;
