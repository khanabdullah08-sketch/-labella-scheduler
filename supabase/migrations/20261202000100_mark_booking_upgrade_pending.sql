-- =====================================================================
-- Fix: "Session changed, but the balance could not be recorded: permission denied for table bookings"
--
-- Staff sessions may only UPDATE public.bookings.status directly (0008: grant update (status) ... to authenticated).
-- After Change Duration / Change Therapy-Time raises the price of an already-paid booking, the console must store the
-- amount already collected ([[PAID:amt:mode]] in notes) and flip payment_method to 'pending' so the row shows
-- "Paid X / Y Pending". That write now goes through this SECURITY DEFINER function, using the same authorization
-- pattern as update_booking_billing: logged-in staff (auth.uid()), booking found, private.staff_ok(tenant, branch),
-- booking still confirmed. Idempotent (create or replace; grants re-applied).
--
-- Returns: ok | no_booking | not_confirmed | membership_booking | invalid
--   membership_booking: a booking paid with a membership/gift certificate is never flipped to pending here
--                       (that would orphan the redeemed session); change it via Billing instead.
--   invalid: p_notes must carry a [[PAID:amt:mode]] tag with 1 <= amt <= the booking's net total.
-- =====================================================================
create or replace function public.mark_booking_upgrade_pending(
  p_booking_id uuid,
  p_notes      text
)
returns text
language plpgsql security definer
set search_path = public, pg_temp
as $$
declare
  b     public.bookings%rowtype;
  v_amt int;
  v_net int;
begin
  if auth.uid() is null then return 'no_booking'; end if;
  select * into b from public.bookings where id = p_booking_id and kind = 'booking' for update;
  if not found or not private.staff_ok(b.tenant_id, b.branch_id) then return 'no_booking'; end if;
  if b.status <> 'confirmed' then return 'not_confirmed'; end if;
  if b.payment_method = 'membership' then return 'membership_booking'; end if;

  if p_notes is null or length(p_notes) > 2000 then return 'invalid'; end if;
  v_amt := (regexp_match(p_notes, '\[\[PAID:([0-9]{1,9}):[A-Za-z0-9_]+\]\]'))[1]::int;
  v_net := b.price + coalesce(b.addon_amt, 0) - coalesce(b.discount_amt, 0);
  if v_amt is null or v_amt < 1 or v_amt > v_net then return 'invalid'; end if;

  update public.bookings set notes = p_notes, payment_method = 'pending' where id = p_booking_id;
  return 'ok';
end $$;

revoke all on function public.mark_booking_upgrade_pending(uuid, text) from public, anon;
grant execute on function public.mark_booking_upgrade_pending(uuid, text) to authenticated;
